import { createHash, createHmac } from 'node:crypto';
import type { ErrorClass } from '../../modules/integration/outbox.types';
import type { ErpContext, Problem } from '../../modules/erp/erp-adapter';
import { safeHttpRequest, type SendOptions } from '../../modules/webhooks/webhook-http';
import {
  H_CLIENT_TOKEN,
  H_TIME_SIGNATURE,
  H_TIME_STAMP,
  H_USER_TOKEN,
  PEAK_BASE_URLS,
  PEAK_CLIENT_TOKEN_EARLY_REFRESH_S,
  PEAK_CLIENT_TOKEN_LIFETIME_S,
  PEAK_CLIENT_TOKEN_PATH,
  PEAK_REAL_HOSTS,
  type PeakEnvironment,
  type PeakResult,
  PLAN_UNSUPPORTED_TEXT_UNVERIFIED,
  RES_AUTH_UNVERIFIED,
  RES_NOT_FOUND,
  RES_OK,
  TIME_SIGNATURE_ENCODING_UNVERIFIED,
} from './peak-api';

/**
 * HTTP ไป PEAK Open API (P1-ST5-T07) — header 4 ตัว + Client Token cache + แปลงผลเป็น ErrorClass กลาง (docs/01 §6.3)
 * ที่มาของทุกกติกา: `peak-api.ts` ([CT-GUIDE] / [CT] / [GO-LIVE] / [RATE] …)
 *
 * - base URL เลือกจากช่อง `environment` (`uat` | `production`) เท่านั้น — ผู้ใช้กรอก URL เองไม่ได้ (กันส่ง credential ไปที่อื่น / SSRF)
 * - credential (`connectId`, `connectKey`, `userToken`) และ Client Token อยู่ในหน่วยความจำเท่านั้น: ไม่อยู่ใน URL / ข้อความ error / sync log
 *   (sync log ของคำขอ ClientToken ไม่มี body และตัด `token` ออกจากคำตอบ · header ไม่ส่งให้ core)
 * - Client Token cache ต่อ (tenant, connector, สภาพแวดล้อม, hash ของ connectId+connectKey) — อายุ 24 ชม. [CT-GUIDE] ต่ออายุก่อน 30 นาที ·
 *   คำขอซ้อนกันรอผลเดียว (ไม่ผูก abort signal ของผู้เรียกคนแรก) · ถูกปฏิเสธเรื่องสิทธิ์ = ทิ้งเฉพาะ token ที่โดน ขอใหม่แล้วลองซ้ำครั้งเดียว
 * - ErrorClass: เครือข่าย/timeout/429/5xx/`resCode` 500 = TRANSIENT · สายหลุดหลังส่งคำขอเขียน = AMBIGUOUS ·
 *   401/403/`resCode` 600 (หลังขอ token ใหม่แล้ว) = AUTH `unauthorized` (ข้อความแพ็กเกจ = `plan_unsupported` [UNVERIFIED] — R-18) ·
 *   404/`resCode` 311 = NOT_FOUND · 400/422/`resCode` 400/อื่น = VALIDATION
 */
export const PEAK_TIMEOUT_MS = 30_000;
export const PEAK_HEALTH_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const TOKEN_CACHE_MAX = 1000;

// ---------- Time-Stamp / Time-Signature ([CT-GUIDE §รูปแบบ Time-Stamp, §วิธีสร้าง Time-Signature]) ----------

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** `yyyyMMddHHmmss` ตามเวลา **UTC+0** ([CT-GUIDE] "ต้องเป็น UTC +0 เท่านั้น") */
export function peakTimeStamp(at: Date): string {
  return (
    pad(at.getUTCFullYear(), 4) +
    pad(at.getUTCMonth() + 1) +
    pad(at.getUTCDate()) +
    pad(at.getUTCHours()) +
    pad(at.getUTCMinutes()) +
    pad(at.getUTCSeconds())
  );
}

/** `Time-Signature = HMAC-SHA1(Time-Stamp, connectId)` — message = Time-Stamp, key = connectId · รูปแบบผลลัพธ์ [UNVERIFIED] */
export function peakTimeSignature(
  timeStamp: string,
  connectId: string,
  encoding: 'hex' | 'base64' = TIME_SIGNATURE_ENCODING_UNVERIFIED,
): string {
  return createHmac('sha1', connectId).update(timeStamp, 'utf8').digest(encoding);
}

/** header ของคำขอ — ClientToken ใช้แค่ Time-Stamp + Time-Signature ([CT] parameters) · อื่น ๆ ครบ 4 ตัว */
export function peakHeaders(
  at: Date,
  connectId: string,
  tokens?: { clientToken: string; userToken: string },
): Record<string, string> {
  const ts = peakTimeStamp(at);
  return {
    [H_TIME_STAMP]: ts,
    [H_TIME_SIGNATURE]: peakTimeSignature(ts, connectId),
    ...(tokens ? { [H_CLIENT_TOKEN]: tokens.clientToken, [H_USER_TOKEN]: tokens.userToken } : {}),
  };
}

// ---------- ผล ----------

export interface PeakHttpOptions extends Pick<SendOptions, 'allowPrivate' | 'resolver'> {
  /** test: base URL แทนของจริงต่อสภาพแวดล้อม (mock) */
  baseUrls?: Partial<Record<PeakEnvironment, string>>;
  /** test (conformance): อ่าน base URL จากค่าตั้งช่องนี้ (FaultProxy) — production ไม่ใช้ */
  baseUrlConfigKey?: string;
  /** test: นาฬิกา (ms) สำหรับ Time-Stamp และอายุ token */
  now?: () => number;
}

export type PeakFail = { ok: false; errorClass: ErrorClass; retryable: boolean; problem: Problem };
/** `envelope` = object ข้างใน `Peak<Resource>` ของคำตอบ (resCode ระดับบนเป็น "200" แล้ว) */
export type PeakCallResult =
  { ok: true; status: number; envelope: Record<string, unknown> } | PeakFail;

export function fail(errorClass: ErrorClass, code: string, message: string): PeakFail {
  return {
    ok: false,
    errorClass,
    retryable: errorClass === 'TRANSIENT' || errorClass === 'AMBIGUOUS',
    problem: { code, message: maskTaxIds(message).trim().slice(0, 300) },
  };
}

/** ตัวเลข 13 หลักติดกัน (เลขผู้เสียภาษี/เลขบัตรประชาชน ที่ PEAK อาจสะท้อนใน `resDesc`) → ปิดไว้ก่อนใส่ข้อความ error */
export function maskTaxIds(s: string): string {
  return s.replace(/(?<!\d)\d{13}(?!\d)/g, '[13-digit]');
}

/** [RATE] `retryAfterSeconds` ในคำตอบ 429 — เป็นข้อมูลในข้อความเท่านั้น: core ยังไม่มีช่องรับ retry-after (ใช้ backoff ของตัวเอง 1, 2, 5, 15 … นาที) */
export function retryAfterOf(j: unknown): number | null {
  const n = Number(pick(j, 'retryAfterSeconds'));
  return pick(j, 'retryAfterSeconds') == null || !Number.isFinite(n) || n < 0 ? null : n;
}

/** ค่าของ key แบบไม่สนตัวพิมพ์ — ตัวอย่างในเอกสารใช้ `PeakContacts` แต่ schema ใช้ `peakContacts` */
export function pick(o: unknown, key: string): unknown {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return undefined;
  const rec = o as Record<string, unknown>;
  if (key in rec) return rec[key];
  const k = Object.keys(rec).find((x) => x.toLowerCase() === key.toLowerCase());
  return k === undefined ? undefined : rec[k];
}

export const resCodeOf = (r: unknown): string => {
  const c = pick(r, 'resCode');
  return typeof c === 'number' || typeof c === 'string' ? String(c).trim() : '';
};
export const resDescOf = (r: unknown): string => {
  const d = pick(r, 'resDesc');
  return typeof d === 'string' ? d.trim().slice(0, 300) : '';
};

/** [UNVERIFIED — รอ X-03] ข้อความที่ถือว่า "แพ็กเกจไม่รองรับ API" (เรียกเฉพาะคำตอบที่เป็นเรื่องสิทธิ์) */
export function isPlanUnsupported(text: string): boolean {
  return PLAN_UNSUPPORTED_TEXT_UNVERIFIED.test(text);
}

const PLAN_MESSAGE =
  'the PEAK account is not allowed to use the API — the package must support PEAK Open API (Pro Plus or higher) and the credentials must belong to the chosen environment';

/**
 * `resCode` ของรายการ/ซองที่ไม่ใช่ "200" → ErrorClass (ทุก endpoint ใช้กติกาเดียวกัน — ดู `peak-api.ts` `RES_*`)
 * 500 = TRANSIENT · 311 = NOT_FOUND · 401/403/600 = AUTH · 429 = TRANSIENT · อื่น (400 …) = VALIDATION
 */
export function resCodeFail(code: string, desc: string, what: string): PeakFail {
  if (code === '500' || code === '429' || code === '503')
    return fail('TRANSIENT', `rescode_${code}`, `PEAK ${what}: ${desc || `resCode ${code}`}`);
  if (RES_NOT_FOUND.has(code)) return fail('NOT_FOUND', 'not_found', `PEAK ${what}: ${desc}`);
  if (RES_AUTH_UNVERIFIED.has(code))
    return isPlanUnsupported(desc)
      ? fail('AUTH', 'plan_unsupported', `${PLAN_MESSAGE} (resCode ${code}) ${desc}`)
      : fail('AUTH', 'unauthorized', `PEAK rejected the credentials (resCode ${code}) ${desc}`);
  return fail(
    'VALIDATION',
    code === '400' ? 'rejected' : `rescode_${code || 'missing'}`,
    `PEAK ${what}: ${desc || `resCode ${code || '(none)'}`}`,
  );
}

/**
 * จบการอ่านแบบแบ่งหน้าหรือยัง — ปลายทางอาจตอบน้อยกว่าที่ขอ ([C-LIST] "each page will show 10 entries") จึง**ไม่ถือหน้าสั้นเป็นหน้าสุดท้าย**
 * `total` ใช้ได้ (อ่านแบบไม่กรอง): จบเมื่อหน้าว่าง หรืออ่านครบ `total` · อ่านแบบกรอง / ไม่มี `total`: จบเมื่อหน้าว่างเท่านั้น
 * ([C-LIST] ตัวอย่าง not found: `totalContact` เป็นจำนวนทั้งหมด ไม่ใช่จำนวนที่กรอง)
 */
export function pagingDone(listLen: number, seen: number, total: number | null): boolean {
  if (!listLen) return true;
  return total !== null && Number.isFinite(total) && total >= 0 && seen >= total;
}

interface CachedToken {
  token: string;
  expiresAt: number;
}

interface CallOptions {
  /** ชื่อซองคำตอบ เช่น `PeakContacts` */
  envelope: string;
  /** query (ค่าดิบ — encode ที่นี่) · ไม่อยู่ใน sync log */
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  /** body ที่ส่งให้ sync log (ตัดเลขภาษี/ข้อมูลส่วนบุคคลแล้ว) — ไม่ระบุ = ไม่ส่ง body */
  logBody?: unknown;
  /** สรุปคำตอบสำหรับ sync log (ไม่ระบุ = resCode/resDesc ของซองเท่านั้น — ไม่มีรายการผู้ติดต่อ/เลขภาษี) */
  logResponse?: (json: unknown) => unknown;
  timeoutMs?: number;
}

export class PeakHttp {
  private readonly tokens = new Map<string, CachedToken>();
  private readonly inflight = new Map<string, Promise<CachedToken | PeakFail>>();
  private readonly now: () => number;

  constructor(private readonly opts: PeakHttpOptions = {}) {
    this.now = opts.now ?? Date.now;
  }

  environmentOf(ctx: ErpContext): PeakEnvironment | null {
    const e = (ctx.config.environment ?? '').trim();
    return e === 'uat' || e === 'production' ? e : null;
  }

  baseOf(ctx: ErpContext): string | null {
    const env = this.environmentOf(ctx);
    if (!env) return null;
    const k = this.opts.baseUrlConfigKey;
    const raw = (k && ctx.config[k]) || this.opts.baseUrls?.[env] || PEAK_BASE_URLS[env];
    return raw.trim().replace(/\/+$/, '');
  }

  /** key ของ cache — hash ของ credential (ไม่เก็บค่าจริงเป็น key) */
  private cacheKey(ctx: ErpContext, base: string): string {
    const h = createHash('sha256')
      .update(`${base}\n${ctx.config.connectId ?? ''}\n${ctx.config.connectKey ?? ''}`)
      .digest('hex');
    return `${ctx.tenantId}:${ctx.connectorId ?? '-'}:${h}`;
  }

  /** ทิ้ง Client Token ของ connector (ยกเลิกการเชื่อม — `ErpAdapter.forget`) */
  forget(tenantId: string, connectorId: string): void {
    const p = `${tenantId}:${connectorId}:`;
    for (const k of [...this.tokens.keys()]) if (k.startsWith(p)) this.tokens.delete(k);
  }

  /** test: จำนวน token ใน cache */
  cachedTokens(): number {
    return this.tokens.size;
  }

  private precheck(ctx: ErpContext): { base: string; connectId: string } | PeakFail {
    const base = this.baseOf(ctx);
    if (!base)
      return fail('VALIDATION', 'config_missing', "environment must be 'uat' or 'production'");
    const connectId = (ctx.config.connectId ?? '').trim();
    if (!connectId || !(ctx.config.connectKey ?? '').trim() || !(ctx.config.userToken ?? '').trim())
      return fail('AUTH', 'credentials_missing', 'connectId / connectKey / userToken are not set');
    // ห้าม test ยิง PEAK จริง (ไม่มี credential จริง — X-03) · production/dev ใช้ได้ตามปกติ
    if (process.env.VITEST && PEAK_REAL_HOSTS.some((h) => base.includes(h)))
      return fail('VALIDATION', 'url_not_allowed', 'tests must not call the real PEAK API');
    return { base, connectId };
  }

  private async send(
    ctx: ErpContext,
    method: 'GET' | 'POST',
    url: string,
    headers: Record<string, string>,
    body: string,
    logBody: unknown,
    timeoutMs: number,
    logResponse: (raw: string) => unknown,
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
    // ST7-T16 sync log 1 แถวต่อ 1 HTTP call — ไม่ส่ง header (Client-Token / User-Token / Time-Signature)
    try {
      ctx.onHttpCall?.({
        method,
        // ไม่ส่ง query (`taxId` = เลขผู้เสียภาษี/เลขบัตร, `searchText` = ชื่อบุคคล) — core ตัด query อีกชั้น (`scrubUrl`)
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
    // คำขอเขียนที่อาจถึงปลายทางแล้ว (timeout / สายหลุดหลังต่อติด) = AMBIGUOUS — ค้นก่อนส่งซ้ำ (connector kit README §3)
    if (write && !notSent && (errorCode === 'timeout' || errorCode === 'network'))
      return fail(
        'AMBIGUOUS',
        errorCode === 'timeout' ? 'timeout' : 'unreachable',
        `PEAK may have saved the request before the connection failed (${errorCode}) — search before sending again`,
      );
    switch (errorCode) {
      case 'timeout':
        return fail('TRANSIENT', 'timeout', `PEAK did not answer within ${timeoutMs} ms`);
      case 'network':
      case 'aborted':
        return fail('TRANSIENT', 'unreachable', `PEAK unreachable: ${msg ?? ''}`);
      case 'ssrf_blocked':
        return fail('VALIDATION', 'url_not_allowed', msg ?? 'destination not allowed');
      default:
        return fail('VALIDATION', 'invalid_request', msg ?? 'cannot build request');
    }
  }

  /** HTTP ที่ไม่ใช่ 2xx → ErrorClass (ใช้ทั้ง ClientToken และ endpoint อื่น) */
  private httpFail(status: number, text: string, what: string, json?: unknown): PeakFail {
    if (status === 401 || status === 403)
      return isPlanUnsupported(text)
        ? fail('AUTH', 'plan_unsupported', `${PLAN_MESSAGE} (HTTP ${status}) ${text}`)
        : fail('AUTH', 'unauthorized', `PEAK rejected the request (HTTP ${status}) ${text}`);
    // [RATE] HTTP 429 `{error: "RATE_LIMITED", retryAfterSeconds}` — รอแล้วลองใหม่ (core backoff)
    // [UNVERIFIED] header `Retry-After` — safeHttpRequest ไม่คืน header ให้ adapter จึงอ่านจาก body เท่านั้น
    if (status === 429 || status >= 500) {
      const ra = status === 429 ? retryAfterOf(json) : null;
      return fail(
        'TRANSIENT',
        `http_${status}`,
        `PEAK ${what} answered HTTP ${status}${ra !== null ? ` (retry after ${ra} s)` : ''} ${text}`,
      );
    }
    if (status === 404) return fail('NOT_FOUND', 'not_found', `PEAK ${what}: not found`);
    return fail(
      'VALIDATION',
      status === 400 || status === 422 ? 'rejected' : `http_${status}`,
      `PEAK ${what} answered HTTP ${status} ${text}`,
    );
  }

  /** [CT] `POST /ClientToken` — ไม่ใช้ cache */
  private async requestToken(
    ctx: ErpContext,
    base: string,
    connectId: string,
    timeoutMs: number,
  ): Promise<CachedToken | PeakFail> {
    const payload = JSON.stringify({
      PeakClientToken: { connectId, connectKey: ctx.config.connectKey ?? '' },
    });
    const r = await this.send(
      ctx,
      'POST',
      `${base}${PEAK_CLIENT_TOKEN_PATH}`,
      {
        ...peakHeaders(new Date(this.now()), connectId),
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      payload,
      // sync log: ไม่มี connectId/connectKey
      { PeakClientToken: '[credentials]' },
      timeoutMs,
      // sync log: ไม่มี token
      (raw) => {
        try {
          const t = pick(JSON.parse(raw), 'PeakClientToken');
          return { resCode: resCodeOf(t), resDesc: resDescOf(t) };
        } catch {
          return null;
        }
      },
    );
    if (r.status === null) return this.networkFail(r.errorCode, r.errorMessage, timeoutMs);
    let j: unknown = null;
    try {
      j = r.body ? JSON.parse(r.body) : null;
    } catch {
      /* ด้านล่าง */
    }
    const t = pick(j, 'PeakClientToken');
    const code = resCodeOf(t);
    const desc = resDescOf(t) || resDescOf(j) || String(pick(j, 'message') ?? '').slice(0, 200);
    if (r.status < 200 || r.status >= 300) return this.httpFail(r.status, desc, 'ClientToken', j);
    const token = pick(t, 'token');
    // [CT-GUIDE §วิธีตรวจสอบ] สำเร็จ = HTTP 200 + มี token + resCode "200"
    if (code === RES_OK && typeof token === 'string' && token.trim())
      return {
        token: token.trim(),
        expiresAt:
          this.now() + (PEAK_CLIENT_TOKEN_LIFETIME_S - PEAK_CLIENT_TOKEN_EARLY_REFRESH_S) * 1000,
      };
    if (!t || typeof t !== 'object')
      return fail(
        'TRANSIENT',
        'invalid_response',
        'PEAK ClientToken response has no PeakClientToken',
      );
    if (code === RES_OK)
      return fail('TRANSIENT', 'invalid_response', 'PEAK ClientToken response has no token');
    // [CT] 600 "Validate User Failed" / "TimeSignature Unauthorized" · 400 header ขาด — ทุกกรณีที่ endpoint นี้ = key/ลายเซ็นใช้ไม่ได้
    if (code === '500' || code === '429') return resCodeFail(code, desc, 'ClientToken');
    if (isPlanUnsupported(desc))
      return fail('AUTH', 'plan_unsupported', `${PLAN_MESSAGE} (resCode ${code}) ${desc}`);
    return fail(
      'AUTH',
      'unauthorized',
      `PEAK rejected the client credentials (resCode ${code || '(none)'}: ${desc}) — check connectId / connectKey, the clock (UTC) and the environment (UAT vs production)`,
    );
  }

  /** Client Token จาก cache หรือขอใหม่ (คำขอซ้อนกันของ key เดียวกันรอผลเดียว) */
  private async token(
    ctx: ErpContext,
    base: string,
    connectId: string,
    timeoutMs: number,
    stale: string | null,
  ) {
    const key = this.cacheKey(ctx, base);
    const hit = this.tokens.get(key);
    // ถูกปฏิเสธด้วย token `stale` = ทิ้งเฉพาะ token นั้น (คำขออื่นอาจต่ออายุไปแล้ว — ใช้ตัวใหม่ได้เลย)
    if (hit && stale !== null && hit.token === stale) this.tokens.delete(key);
    else if (hit && hit.expiresAt > this.now()) return hit;
    let p = this.inflight.get(key);
    if (!p) {
      // คำขอ token ใช้ร่วมหลายผู้เรียก — ไม่ผูก abort signal ของผู้เรียกคนแรก (timeout ของคำขอเองยังมี)
      const shared: ErpContext = { ...ctx, signal: undefined };
      p = this.requestToken(shared, base, connectId, timeoutMs).finally(() =>
        this.inflight.delete(key),
      );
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

  /** ขอ Client Token อย่างเดียว (healthCheck ขั้นแรก) */
  async authenticate(
    ctx: ErpContext,
    timeoutMs = PEAK_TIMEOUT_MS,
  ): Promise<{ ok: true } | PeakFail> {
    const pre = this.precheck(ctx);
    if ('ok' in pre) return pre;
    const t = await this.token(ctx, pre.base, pre.connectId, timeoutMs, null);
    return 'token' in t ? { ok: true } : t;
  }

  /**
   * เรียก API 1 ครั้ง (+ ขอ Client Token ใหม่แล้วลองซ้ำครั้งเดียวเมื่อถูกปฏิเสธเรื่องสิทธิ์) · คืน object ในซอง `opts.envelope`
   * (resCode ระดับซองต้องเป็น "200" — ไม่ใช่ = แปลงด้วย `resCodeFail`) · resCode ระดับรายการผู้เรียกตรวจเอง
   */
  async call(
    ctx: ErpContext,
    method: 'GET' | 'POST',
    path: string,
    opts: CallOptions,
  ): Promise<PeakCallResult> {
    const pre = this.precheck(ctx);
    if ('ok' in pre) return pre;
    const timeoutMs = opts.timeoutMs ?? PEAK_TIMEOUT_MS;
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(opts.query ?? {}))
      if (v !== undefined && v !== '') q.set(k, String(v));
    const url = `${pre.base}${path}${q.size ? `?${q.toString()}` : ''}`;
    const what = `${method} ${path}`;
    const logResponse = (raw: string) => {
      try {
        const j = JSON.parse(raw) as unknown;
        if (opts.logResponse) return opts.logResponse(j);
        const env = pick(j, opts.envelope);
        return { resCode: resCodeOf(env), resDesc: resDescOf(env) };
      } catch {
        return null;
      }
    };
    let retried = false;
    let stale: string | null = null;
    for (;;) {
      const t = await this.token(ctx, pre.base, pre.connectId, timeoutMs, stale);
      if (!('token' in t)) return t;
      const payload = opts.body === undefined ? '' : JSON.stringify(opts.body);
      const r = await this.send(
        ctx,
        method,
        url,
        {
          ...peakHeaders(new Date(this.now()), pre.connectId, {
            clientToken: t.token,
            userToken: (ctx.config.userToken ?? '').trim(),
          }),
          Accept: 'application/json',
          ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        payload,
        opts.logBody,
        timeoutMs,
        logResponse,
      );
      if (r.status === null)
        return this.networkFail(
          r.errorCode,
          r.errorMessage,
          timeoutMs,
          method !== 'GET',
          !!r.notSent,
        );
      let j: unknown = null;
      let parsed = true;
      try {
        j = r.body ? JSON.parse(r.body) : null;
      } catch {
        parsed = false;
      }
      const env = pick(j, opts.envelope);
      const code = resCodeOf(env) || resCodeOf(j);
      const desc = resDescOf(env) || resDescOf(j) || String(pick(j, 'message') ?? '').slice(0, 200);
      const authRejected =
        r.status === 401 ||
        r.status === 403 ||
        (r.status >= 200 && r.status < 300 && RES_AUTH_UNVERIFIED.has(code));
      // [UNVERIFIED] Client Token หมดอายุ/ถูกเพิกถอน → ขอใหม่แล้วลองซ้ำครั้งเดียว (คำขอถูกปฏิเสธก่อนทำงาน — ส่งซ้ำปลอดภัย)
      if (authRejected && !retried) {
        retried = true;
        stale = t.token;
        continue;
      }
      if (r.status < 200 || r.status >= 300) return this.httpFail(r.status, desc, what, j);
      if (!parsed || !j || typeof j !== 'object')
        return fail('TRANSIENT', 'invalid_response', `PEAK ${what} returned a non-JSON response`);
      if (code !== RES_OK) return resCodeFail(code, desc, what);
      if (!env || typeof env !== 'object' || Array.isArray(env))
        return fail(
          'TRANSIENT',
          'invalid_response',
          `PEAK ${what} response has no ${opts.envelope}`,
        );
      return { ok: true, status: r.status, envelope: env as Record<string, unknown> };
    }
  }
}

/** รายการ (array) ในซอง เช่น `contacts` — ไม่ใช่ array = [] */
export function listIn<T = PeakResult>(env: Record<string, unknown>, key: string): T[] {
  const l = pick(env, key);
  return Array.isArray(l) ? (l.filter((x) => x && typeof x === 'object') as T[]) : [];
}

/** จำนวนทั้งหมดในซอง (`totalContact` ฯลฯ) — ไม่มี/ไม่ใช่ตัวเลข = null */
export function totalIn(env: Record<string, unknown>, key: string): number | null {
  const n = Number(pick(env, key));
  return pick(env, key) === undefined || !Number.isFinite(n) ? null : n;
}
