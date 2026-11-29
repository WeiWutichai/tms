import { createHash } from 'node:crypto';
import type { ErrorClass } from '../../modules/integration/outbox.types';
import type { ErpContext, Problem } from '../../modules/erp/erp-adapter';
import { safeHttpRequest, type SendOptions } from '../../modules/webhooks/webhook-http';
import {
  bearer,
  FLOWACCOUNT_BASE_URLS,
  FLOWACCOUNT_DEFAULT_EXPIRES_IN_S,
  FLOWACCOUNT_GRANT_TYPE,
  FLOWACCOUNT_REAL_HOST,
  FLOWACCOUNT_SCOPE,
  FLOWACCOUNT_TOKEN_EARLY_REFRESH_S,
  FLOWACCOUNT_TOKEN_PATH,
  type FlowAccountEnvelope,
  type FlowAccountEnvironment,
  PLAN_UNSUPPORTED_STATUS_UNVERIFIED,
  PLAN_UNSUPPORTED_TEXT_UNVERIFIED,
} from './flowaccount-api';

/**
 * HTTP ไป FlowAccount Open API (P1-ST5-T02) — OAuth2 `client_credentials` + token cache + แปลงผลเป็น ErrorClass กลาง (docs/01 §6.3)
 * ที่มาของทุกกติกา: `flowaccount-api.ts` (SPEC / MCP / README / DEV)
 *
 * - base URL เลือกจากช่อง `environment` (`sandbox` | `production`) เท่านั้น — ผู้ใช้กรอก URL เองไม่ได้ (กันส่ง credential ไปที่อื่น)
 * - credential (`clientId`, `clientSecret`) และ access token อยู่ในหน่วยความจำเท่านั้น: ไม่อยู่ใน URL / ข้อความ error / sync log
 *   (`onHttpCall` ของคำขอ token ส่ง body ที่ตัด `client_id`/`client_secret` แล้ว และไม่ส่ง access token กลับ)
 * - token cache ต่อ (tenant, connector, สภาพแวดล้อม, hash ของ credential) — เปลี่ยน key = cache ใหม่ · tenant อื่นใช้ร่วมไม่ได้
 *   ใช้ถึงก่อนหมดอายุ 60 วินาที · ได้ 401 = ทิ้ง token ขอใหม่แล้วลองซ้ำครั้งเดียว ([MCP] `async_auth_flow`)
 * - ErrorClass: เครือข่าย/timeout/429/5xx = TRANSIENT · 401 (หลังต่ออายุแล้ว) / token ถูกปฏิเสธ = AUTH `unauthorized` ·
 *   403 หรือข้อความแพ็กเกจ = AUTH `plan_unsupported` ([UNVERIFIED] — R-18) · 404 = NOT_FOUND · 400/422/อื่น = VALIDATION
 */
export const FA_TIMEOUT_MS = 30_000;
export const FA_HEALTH_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const TOKEN_CACHE_MAX = 1000;

export interface FlowAccountHttpOptions extends Pick<SendOptions, 'allowPrivate' | 'resolver'> {
  /** test: base URL แทนของจริงต่อสภาพแวดล้อม (mock) */
  baseUrls?: Partial<Record<FlowAccountEnvironment, string>>;
  /** test (conformance): อ่าน base URL จากค่าตั้งช่องนี้ (FaultProxy) — production ไม่ใช้ */
  baseUrlConfigKey?: string;
  /** test: นาฬิกา (ms) สำหรับอายุ token */
  now?: () => number;
}

export type FaFail = { ok: false; errorClass: ErrorClass; retryable: boolean; problem: Problem };
export type FaCallResult<T = unknown> = { ok: true; status: number; json: T } | FaFail;

export function fail(errorClass: ErrorClass, code: string, message: string): FaFail {
  return {
    ok: false,
    errorClass,
    retryable: errorClass === 'TRANSIENT' || errorClass === 'AMBIGUOUS',
    problem: { code, message: message.trim().slice(0, 300) },
  };
}

/** ข้อความจากซองคำตอบ (`message` / `error`) — FlowAccount ไม่สะท้อน header กลับ · ตัดยาว */
function messageOf(body: string): string {
  try {
    const j = JSON.parse(body) as {
      message?: unknown;
      error?: unknown;
      error_description?: unknown;
    };
    for (const m of [j?.message, j?.error_description, j?.error])
      if (typeof m === 'string' && m.trim()) return m.trim().slice(0, 300);
  } catch {
    /* ไม่ใช่ JSON */
  }
  return '';
}

const PLAN_MESSAGE =
  'the FlowAccount account is not allowed to use Open API — the package must support Open API (Pro Business per flowaccount.com/developers) and the key must belong to the chosen environment';

/** [UNVERIFIED — รอ sandbox X-02] ข้อความ/สถานะที่ถือว่า "แพ็กเกจไม่รองรับ API" */
export function isPlanUnsupported(status: number | null, text: string): boolean {
  return (
    status === PLAN_UNSUPPORTED_STATUS_UNVERIFIED || PLAN_UNSUPPORTED_TEXT_UNVERIFIED.test(text)
  );
}

/**
 * จบการอ่านแบบแบ่งหน้าหรือยัง — [SPEC] ไม่ระบุเพดาน `pageSize` (ปลายทางอาจตอบน้อยกว่าที่ขอ เช่น ค่าเริ่ม 20) จึง**ไม่ถือหน้าสั้นเป็นหน้าสุดท้าย**
 * เมื่อ `total` ใช้ได้: จบเมื่อหน้าว่าง หรืออ่านครบ `total` · ไม่มี `total`: จบเมื่อหน้าว่าง หรือหน้าสั้นกว่าที่ขอ
 */
export function pagingDone(
  listLen: number,
  seen: number,
  total: number,
  requested: number,
): boolean {
  if (!listLen) return true;
  if (Number.isFinite(total) && total >= 0) return seen >= total;
  return listLen < requested;
}

interface CachedToken {
  token: string;
  expiresAt: number;
}

export class FlowAccountHttp {
  private readonly tokens = new Map<string, CachedToken>();
  private readonly inflight = new Map<string, Promise<CachedToken | FaFail>>();
  private readonly now: () => number;

  constructor(private readonly opts: FlowAccountHttpOptions = {}) {
    this.now = opts.now ?? Date.now;
  }

  environmentOf(ctx: ErpContext): FlowAccountEnvironment | null {
    const e = (ctx.config.environment ?? '').trim();
    return e === 'sandbox' || e === 'production' ? e : null;
  }

  baseOf(ctx: ErpContext): string | null {
    const env = this.environmentOf(ctx);
    if (!env) return null;
    const k = this.opts.baseUrlConfigKey;
    const raw = (k && ctx.config[k]) || this.opts.baseUrls?.[env] || FLOWACCOUNT_BASE_URLS[env];
    return raw.trim().replace(/\/+$/, '');
  }

  /** key ของ cache — hash ของ credential (ไม่เก็บค่าจริงเป็น key) */
  private cacheKey(ctx: ErpContext, base: string): string {
    const h = createHash('sha256')
      .update(`${base}\n${ctx.config.clientId ?? ''}\n${ctx.config.clientSecret ?? ''}`)
      .digest('hex');
    return `${ctx.tenantId}:${ctx.connectorId ?? '-'}:${h}`;
  }

  /** ทิ้ง token ของ connector (ยกเลิกการเชื่อม — `ErpAdapter.forget`) */
  forget(tenantId: string, connectorId: string): void {
    const p = `${tenantId}:${connectorId}:`;
    for (const k of [...this.tokens.keys()]) if (k.startsWith(p)) this.tokens.delete(k);
  }

  /** test: จำนวน token ใน cache */
  cachedTokens(): number {
    return this.tokens.size;
  }

  private precheck(ctx: ErpContext): { base: string } | FaFail {
    const base = this.baseOf(ctx);
    if (!base)
      return fail('VALIDATION', 'config_missing', "environment must be 'sandbox' or 'production'");
    if (!(ctx.config.clientId ?? '').trim() || !(ctx.config.clientSecret ?? '').trim())
      return fail('AUTH', 'credentials_missing', 'clientId / clientSecret are not set');
    // ห้าม test ยิง FlowAccount จริง (ไม่มี credential จริง — X-02) · production/dev ใช้ได้ตามปกติ
    if (process.env.VITEST && base.includes(FLOWACCOUNT_REAL_HOST))
      return fail('VALIDATION', 'url_not_allowed', 'tests must not call the real FlowAccount API');
    return { base };
  }

  private async send(
    ctx: ErpContext,
    method: 'GET' | 'POST' | 'PUT',
    url: string,
    headers: Record<string, string>,
    body: string,
    logBody: unknown,
    timeoutMs: number,
    logResponse: (raw: string) => unknown = (raw) => raw,
  ) {
    const started = Date.now();
    const at = new Date();
    const r = await safeHttpRequest(method, url, headers, body, {
      timeoutMs,
      signal: ctx.signal,
      maxResponseBytes: MAX_RESPONSE_BYTES,
      allowPrivate: this.opts.allowPrivate,
      resolver: this.opts.resolver,
    });
    // ST7-T16 sync log 1 แถวต่อ 1 HTTP call — ไม่ส่ง header (Authorization) · core ตัด credential ซ้ำอีกชั้น
    try {
      ctx.onHttpCall?.({
        method,
        // ไม่ส่ง query (เช่น `searchString` = เลขผู้เสียภาษี/เลขบัตร) — core ตัด query อีกชั้น (`scrubUrl`)
        url: url.split('?')[0] ?? url,
        requestBody: logBody,
        status: r.status,
        responseBody: r.status === null ? null : logResponse(r.body),
        errorCode: r.status === null ? (r.errorCode ?? 'network') : null,
        durationMs: Date.now() - started,
        at,
      });
    } catch {
      /* ตัวบันทึกล้ม = ไม่กระทบผล */
    }
    return r;
  }

  private networkFail(
    errorCode: string | undefined,
    msg: string | undefined,
    timeoutMs: number,
    write = false,
    notSent = false,
  ) {
    // คำขอเขียนที่อาจถึงปลายทางแล้ว (timeout / สายหลุดหลังต่อติด) = AMBIGUOUS — core ค้นก่อนส่งซ้ำ (connector kit README §3)
    if (write && !notSent && (errorCode === 'timeout' || errorCode === 'network'))
      return fail(
        'AMBIGUOUS',
        errorCode === 'timeout' ? 'timeout' : 'unreachable',
        `FlowAccount may have saved the request before the connection failed (${errorCode}) — search before sending again`,
      );
    switch (errorCode) {
      case 'timeout':
        return fail('TRANSIENT', 'timeout', `FlowAccount did not answer within ${timeoutMs} ms`);
      case 'network':
      case 'aborted':
        return fail('TRANSIENT', 'unreachable', `FlowAccount unreachable: ${msg ?? ''}`);
      case 'ssrf_blocked':
        return fail('VALIDATION', 'url_not_allowed', msg ?? 'destination not allowed');
      default:
        return fail('VALIDATION', 'invalid_request', msg ?? 'cannot build request');
    }
  }

  /** [SPEC POST /token] [MCP `_store`] — ไม่ใช้ cache */
  private async requestToken(ctx: ErpContext, base: string, timeoutMs: number) {
    const form = new URLSearchParams({
      grant_type: FLOWACCOUNT_GRANT_TYPE,
      scope: FLOWACCOUNT_SCOPE,
      client_id: ctx.config.clientId ?? '',
      client_secret: ctx.config.clientSecret ?? '',
    }).toString();
    const r = await this.send(
      ctx,
      'POST',
      `${base}${FLOWACCOUNT_TOKEN_PATH}`,
      { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      form,
      // sync log: ไม่มี client_id/client_secret
      { grant_type: FLOWACCOUNT_GRANT_TYPE, scope: FLOWACCOUNT_SCOPE },
      timeoutMs,
      // sync log: ไม่มี access token
      (raw) => {
        try {
          const j = JSON.parse(raw) as Record<string, unknown>;
          return { token_type: j.token_type, expires_in: j.expires_in, error: j.error };
        } catch {
          return null;
        }
      },
    );
    if (r.status === null) return this.networkFail(r.errorCode, r.errorMessage, timeoutMs);
    const text = messageOf(r.body);
    if (r.status === 429 || r.status >= 500)
      return fail(
        'TRANSIENT',
        `http_${r.status}`,
        `FlowAccount token endpoint answered HTTP ${r.status}`,
      );
    if (isPlanUnsupported(r.status, r.status === 200 ? '' : text))
      return fail('AUTH', 'plan_unsupported', `${PLAN_MESSAGE} (HTTP ${r.status}) ${text}`);
    let j: { access_token?: unknown; expires_in?: unknown; error?: unknown } = {};
    try {
      j = JSON.parse(r.body) as typeof j;
    } catch {
      /* ด้านล่าง */
    }
    // [MCP] client ผิด = HTTP 200 + {"error":"invalid_client"} · 400/401 = ถูกปฏิเสธเช่นกัน
    if (r.status !== 200 || typeof j.access_token !== 'string' || !j.access_token) {
      const reason = typeof j.error === 'string' ? j.error.slice(0, 60) : `HTTP ${r.status}`;
      if (typeof j.error === 'string' && isPlanUnsupported(null, j.error))
        return fail('AUTH', 'plan_unsupported', `${PLAN_MESSAGE} (${reason})`);
      if (r.status === 200 && !j.error)
        return fail(
          'TRANSIENT',
          'invalid_response',
          'FlowAccount token response has no access_token',
        );
      return fail(
        'AUTH',
        'unauthorized',
        `FlowAccount rejected the client credentials (${reason}) — check clientId / clientSecret and the environment (sandbox vs production)`,
      );
    }
    const exp = Number(j.expires_in);
    const life = Number.isFinite(exp) && exp > 0 ? exp : FLOWACCOUNT_DEFAULT_EXPIRES_IN_S;
    return {
      token: j.access_token,
      expiresAt: this.now() + Math.max(0, life - FLOWACCOUNT_TOKEN_EARLY_REFRESH_S) * 1000,
    } satisfies CachedToken;
  }

  /** token จาก cache หรือขอใหม่ (คำขอซ้อนกันของ key เดียวกันรอผลเดียว) */
  private async token(ctx: ErpContext, base: string, timeoutMs: number, stale: string | null) {
    const key = this.cacheKey(ctx, base);
    const hit = this.tokens.get(key);
    // ได้ 401 ด้วย token `stale` = ทิ้งเฉพาะ token นั้น (คำขออื่นอาจต่ออายุไปแล้ว — ใช้ตัวใหม่ได้เลย)
    if (hit && stale !== null && hit.token === stale) this.tokens.delete(key);
    else if (hit && hit.expiresAt > this.now()) return hit;
    let p = this.inflight.get(key);
    if (!p) {
      // คำขอ token ใช้ร่วมหลายผู้เรียก — ไม่ผูก abort signal ของผู้เรียกคนแรก (timeout ของคำขอเองยังมี)
      const shared: ErpContext = { ...ctx, signal: undefined };
      p = this.requestToken(shared, base, timeoutMs).finally(() => this.inflight.delete(key));
      this.inflight.set(key, p);
    }
    const t = await p;
    if ('token' in t) {
      if (this.tokens.size >= TOKEN_CACHE_MAX) {
        const oldest = this.tokens.keys().next().value;
        if (oldest !== undefined) this.tokens.delete(oldest);
      }
      this.tokens.set(key, t);
    }
    return t;
  }

  /** ขอ token อย่างเดียว (healthCheck ขั้นแรก) */
  async authenticate(ctx: ErpContext, timeoutMs = FA_TIMEOUT_MS): Promise<{ ok: true } | FaFail> {
    const pre = this.precheck(ctx);
    if ('ok' in pre) return pre;
    const t = await this.token(ctx, pre.base, timeoutMs, null);
    return 'token' in t ? { ok: true } : t;
  }

  /**
   * เรียก API 1 ครั้ง (+ ขอ token ใหม่แล้วลองซ้ำครั้งเดียวเมื่อ 401) · คืน `data` ของซองคำตอบใน `json`
   * `path` รวม query แล้ว (ค่าใน query ต้อง encode โดยผู้เรียก)
   */
  async call<T = unknown>(
    ctx: ErpContext,
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    body?: unknown,
    timeoutMs = FA_TIMEOUT_MS,
  ): Promise<FaCallResult<FlowAccountEnvelope<T>>> {
    const pre = this.precheck(ctx);
    if ('ok' in pre) return pre;
    const url = `${pre.base}${path}`;
    let retried = false;
    let stale: string | null = null;
    for (;;) {
      const t = await this.token(ctx, pre.base, timeoutMs, stale);
      if (!('token' in t)) return t;
      const payload = body === undefined ? '' : JSON.stringify(body);
      const r = await this.send(
        ctx,
        method,
        url,
        {
          Authorization: bearer(t.token),
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        payload,
        body,
        timeoutMs,
      );
      if (r.status === null)
        return this.networkFail(
          r.errorCode,
          r.errorMessage,
          timeoutMs,
          method !== 'GET',
          !!r.notSent,
        );
      // [MCP async_auth_flow] 401 = token หมด/ถูกเพิกถอน → ขอใหม่แล้วลองซ้ำครั้งเดียว
      if (r.status === 401 && !retried) {
        retried = true;
        stale = t.token;
        continue;
      }
      const text = messageOf(r.body);
      if (r.status >= 200 && r.status < 300) {
        let j: FlowAccountEnvelope<T> | null = null;
        try {
          j = r.body ? (JSON.parse(r.body) as FlowAccountEnvelope<T>) : null;
        } catch {
          return fail('TRANSIENT', 'invalid_response', 'FlowAccount returned a non-JSON response');
        }
        if (!j || typeof j !== 'object')
          return fail('TRANSIENT', 'invalid_response', 'FlowAccount returned an empty response');
        // [UNVERIFIED] HTTP 2xx + status:false = ถูกปฏิเสธ
        if (j.status === false) {
          return fail('VALIDATION', 'rejected', text || 'FlowAccount rejected the request');
        }
        return { ok: true, status: r.status, json: j };
      }
      // [UNVERIFIED] "แพ็กเกจไม่รองรับ API" ตรวจเฉพาะ 401/403 (และที่ endpoint token) — 4xx อื่นไม่ใช่เรื่องสิทธิ์
      if (
        r.status === PLAN_UNSUPPORTED_STATUS_UNVERIFIED ||
        (r.status === 401 && isPlanUnsupported(null, text))
      )
        return fail('AUTH', 'plan_unsupported', `${PLAN_MESSAGE} (HTTP ${r.status}) ${text}`);
      if (r.status === 401)
        return fail(
          'AUTH',
          'unauthorized',
          `FlowAccount rejected the access token (HTTP 401) ${text}`,
        );
      if (r.status === 429 || r.status >= 500)
        return fail('TRANSIENT', `http_${r.status}`, `FlowAccount answered HTTP ${r.status}`);
      if (r.status === 404)
        return fail('NOT_FOUND', 'not_found', text || `FlowAccount: ${method} ${path} not found`);
      return fail(
        'VALIDATION',
        r.status === 400 || r.status === 422 ? 'rejected' : `http_${r.status}`,
        text || `FlowAccount answered HTTP ${r.status}`,
      );
    }
  }
}
