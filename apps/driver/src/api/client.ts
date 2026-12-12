import { API_VERSION } from '@tms/contracts';
import { resolveApiBaseUrl } from '../config';
import {
  ApiProblemError,
  NetworkError,
  RefreshRefusedError,
  SessionExpiredError,
  SessionOwnerError,
  UpgradeRequiredError,
  toProblem,
} from './errors';
import type { DriverSession, TokenStore } from './session';
import type {
  DriverBatchEvent,
  DriverChangeVehicle,
  DriverDiscardItem,
  DriverDvirTemplate,
  DriverExpenses,
  DriverCreateDocument,
  DriverDocument,
  DriverLocationState,
  DriverLocationStateResult,
  DriverOtpRequestResult,
  DriverPositionBatch,
  DriverPrivacyAck,
  DriverPositionBatchResult,
  DriverSyncBatch,
  DriverSyncBatchResult,
  DriverSyncResult,
  DriverTenantChoice,
  DriverToday,
  DriverToken,
  DriverVehicleChangeResult,
} from './types';

/**
 * ชั้น API ของแอปคนขับ (P2D-ST1-T04) — เรียก `/v1` ชุดเดียวกับเว็บและลูกค้า (API-first: ไม่มี endpoint ลับ)
 *
 * ทุกคำขอ: `X-Api-Version` (พฤติกรรม API ล่าสุดของ schema), `X-App-Version` (docs/01 §5.5), `Accept-Language: th`
 * คำขอเขียน (POST/PATCH/PUT/DELETE ที่ต้อง login): `Idempotency-Key` — ส่งค่าเดิมเมื่อส่งซ้ำ
 * 426 upgrade_required → สถานะ `upgradeRequired` (จอบังคับอัปเดต) · 401 → refresh ครั้งเดียวแล้วลองซ้ำ
 * → refresh ไม่ผ่าน = `sessionExpired` (S5) · problem+json → `ApiProblemError.messageKey`
 */

export type ApiState =
  | { kind: 'signedOut' }
  | { kind: 'active' }
  | { kind: 'sessionExpired' }
  | { kind: 'upgradeRequired'; storeUrl: string | null };

export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export interface DriverApiOptions {
  tokens: TokenStore;
  /** ฐาน URL (ไม่รวม /v1) — ค่าเริ่มจาก src/config.ts */
  baseUrl?: string;
  /** เวอร์ชันแอป (`X-App-Version`) — ค่าเริ่มจาก app.json */
  appVersion: string;
  platform: 'android' | 'ios';
  /** ทับ fetch (test ใช้ transport ปลอม) */
  fetch?: (req: Request) => Promise<Response>;
  now?: () => number;
  /** รุ่นเครื่อง/OS — แนบตอนเข้าด้วย QR */
  device?: { model?: string; osVersion?: string };
  /** สร้าง Idempotency-Key (UUIDv4) */
  newId: () => string;
  /** timeout ต่อคำขอ (ms) — เกิน = NetworkError (เน็ตมือถือค้างไม่ตอบ) · ค่าเริ่ม 30 วิ */
  timeoutMs?: number;
  /** timeout ของคำขอ refresh (ms) — สั้นกว่าเพื่อให้ลองซ้ำได้ภายในช่วงผ่อนผันของ refresh token เก่า · ค่าเริ่ม 10 วิ */
  refreshTimeoutMs?: number;
}

export interface CallOptions {
  body?: unknown;
  query?: Record<string, string | undefined>;
  headers?: Record<string, string>;
  /** false = endpoint ที่ไม่ต้อง login (OTP / token) */
  auth?: boolean;
  /** ค่าเดิมเมื่อส่งซ้ำ — ไม่ส่ง = สร้างใหม่ทุกครั้ง (เฉพาะคำขอเขียนที่ต้อง login) */
  idempotencyKey?: string;
  /** ส่งเฉพาะเมื่อ token ที่จะใช้จริงเป็นของคนขับ + บริษัทนี้ (ไม่ใช่ = SessionOwnerError ไม่ส่ง) */
  owner?: SessionOwner;
}

export interface SessionOwner {
  tenantId: string;
  driverId: string;
}

export interface CallResult<T> {
  status: number;
  headers: Headers;
  data: T;
}

export type SignedIn = { kind: 'signedIn'; session: DriverSession; token: DriverToken };
export type LoginResult = { kind: 'chooseTenant'; tenants: DriverTenantChoice[] } | SignedIn;

export type TodayResult =
  | { notModified: true; etag: string | null }
  | { notModified: false; etag: string | null; data: DriverToday };

/** access token ที่จะหมดในไม่กี่วินาที → refresh ก่อนส่ง (กันส่งแล้วได้ 401 ทุกครั้งหลังพักแอป) */
const REFRESH_SKEW_MS = 30_000;
/**
 * server ยอมรับ refresh token ตัวเก่าอีก 30 วิ หลังหมุน (ถ้าเกินแล้วยังใช้ตัวเก่า = ถือว่าถูกขโมย → เพิกถอนเครื่อง)
 * → refresh ที่ล้มเพราะเน็ต (คำขออาจถึง server แล้วแต่คำตอบหาย) ลองซ้ำทันทีภายในช่วงนี้เท่านั้น
 */
const REFRESH_GRACE_MS = 25_000;
const REFRESH_TRIES = 3;

/** `Retry-After` เป็นวินาที หรือ HTTP-date (RFC 9110 §10.2.3) → วินาที */
export function parseRetryAfter(v: string | null, nowMs: number): number | null {
  if (!v) return null;
  const n = Number(v);
  if (Number.isFinite(n)) return n > 0 ? n : null;
  const at = Date.parse(v);
  if (!Number.isFinite(at)) return null;
  const sec = Math.ceil((at - nowMs) / 1000);
  return sec > 0 ? sec : null;
}

/** path ต้องเป็น /v1/... บนฐาน URL เดียว — กัน endpoint นอก API สาธารณะ (ไม่มี endpoint ลับ) */
export function assertV1Path(path: string): void {
  if (!/^\/v1\/[A-Za-z0-9._~\-/{}%]+$/.test(path) || path.includes('..')) {
    throw new Error(`driver API path must be under /v1: ${path}`);
  }
}

export function createDriverApi(opts: DriverApiOptions) {
  const baseUrl = (opts.baseUrl ?? resolveApiBaseUrl()).replace(/\/+$/, '');
  const doFetch = opts.fetch ?? ((req: Request) => fetch(req));
  const now = opts.now ?? Date.now;
  let state: ApiState = { kind: 'signedOut' };
  const listeners = new Set<(s: ApiState) => void>();
  let refreshing: Promise<DriverSession> | null = null;
  /** เพิ่มทุกครั้งที่ login / logout — ผล refresh ที่ค้างจากรอบก่อนถูกทิ้ง (ไม่เขียนทับ session ใหม่) */
  let epoch = 0;
  const timeoutMs = opts.timeoutMs ?? 30_000;

  function setState(s: ApiState) {
    // upgradeRequired ค้างไว้จนติดตั้งเวอร์ชันใหม่ (เปิดแอปใหม่ = สร้าง client ใหม่)
    if (state.kind === 'upgradeRequired' && s.kind !== 'upgradeRequired') return;
    if (state.kind === s.kind) return;
    state = s;
    for (const l of listeners) l(s);
  }

  async function rawSend<T>(
    method: HttpMethod,
    path: string,
    o: CallOptions,
    session: DriverSession | null,
    idemKey: string | undefined,
    timeout: number = timeoutMs,
  ): Promise<CallResult<T>> {
    assertV1Path(path);
    const qs = o.query
      ? Object.entries(o.query)
          .filter((e): e is [string, string] => e[1] !== undefined)
          .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
          .join('&')
      : '';
    const headers = new Headers({
      Accept: 'application/json, application/problem+json',
      'X-Api-Version': API_VERSION,
      'X-App-Version': opts.appVersion,
      'Accept-Language': 'th',
      ...o.headers,
    });
    if (o.body !== undefined) headers.set('Content-Type', 'application/json');
    if (session) headers.set('Authorization', `Bearer ${session.accessToken}`);
    if (idemKey) headers.set('Idempotency-Key', idemKey);
    const ac = new AbortController();
    const req = new Request(`${baseUrl}${path}${qs ? `?${qs}` : ''}`, {
      method,
      headers,
      signal: ac.signal,
      ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {}),
    });
    let res: Response;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // timeout เดียวคลุมทั้งรอ header และอ่าน body (เน็ตค้างกลาง body ก็หมดเวลา)
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        ac.abort();
        reject(new Error('request timeout'));
      }, timeout);
    });
    let text = '';
    try {
      res = await Promise.race([doFetch(req), expired]);
      if (res.status !== 204 && res.status !== 304)
        text = await Promise.race([res.text(), expired]);
    } catch (e) {
      throw new NetworkError(e);
    } finally {
      clearTimeout(timer);
      expired.catch(() => undefined);
    }
    let body: unknown = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = null; // เช่น HTML จาก proxy — ใช้ status แทน
      }
    }
    if (res.status === 426) {
      const err = new UpgradeRequiredError(toProblem(426, body));
      setState({ kind: 'upgradeRequired', storeUrl: err.storeUrl });
      throw err;
    }
    if (res.status >= 400) {
      throw new ApiProblemError(
        toProblem(res.status, body),
        parseRetryAfter(res.headers.get('Retry-After'), now()),
      );
    }
    return { status: res.status, headers: res.headers, data: body as T };
  }

  async function expire(err: ApiProblemError): Promise<never> {
    await opts.tokens.clear();
    setState({ kind: 'sessionExpired' });
    throw new SessionExpiredError(err.problem);
  }

  function sessionFromToken(t: DriverToken, prev: DriverSession | null): DriverSession {
    return {
      accessToken: t.accessToken,
      accessExpiresAt: now() + t.expiresIn * 1000,
      refreshToken: t.refreshToken ?? prev?.refreshToken ?? null,
      refreshExpiresAt: t.refreshExpiresAt ?? prev?.refreshExpiresAt ?? null,
      tenantId: t.tenant?.id ?? prev?.tenantId ?? null,
      tenantName: t.tenant?.name ?? prev?.tenantName ?? null,
      driverId: t.driver?.id ?? prev?.driverId ?? null,
      serverDeviceId: t.device?.id ?? prev?.serverDeviceId ?? null,
    };
  }

  /** ได้ token จากการเข้าสู่ระบบ (OTP / QR) → เก็บ + active */
  async function startSession(token: DriverToken): Promise<SignedIn> {
    const session = sessionFromToken(token, null);
    epoch += 1; // refresh ที่ค้างของ session ก่อนหน้าห้ามเขียนทับ
    refreshing = null;
    await opts.tokens.save(session);
    setState({ kind: 'active' });
    return { kind: 'signedIn', session, token };
  }

  async function doRefresh(): Promise<DriverSession> {
    const myEpoch = epoch;
    const unauth = new ApiProblemError(toProblem(401, null));
    // อ่านจาก secure store ใหม่ — refresh token อาจถูกหมุนโดย instance อื่นของแอป (เช่น งานเบื้องหลัง)
    let prev = await opts.tokens.load({ fresh: true });
    if (!prev?.refreshToken) return expire(unauth);
    const started = now();
    let tries = 0;
    let followedRotation = false;
    let retriedGrant = false;
    for (;;) {
      tries += 1;
      try {
        const r = await rawSend<DriverToken>(
          'POST',
          '/v1/oauth/token',
          {
            body: {
              grant_type: 'refresh_token',
              refresh_token: prev.refreshToken,
              deviceId: await opts.tokens.installationId(),
              appVersion: opts.appVersion,
            },
          },
          null,
          undefined,
          opts.refreshTimeoutMs ?? 10_000,
        );
        if (epoch !== myEpoch) throw new SessionExpiredError(unauth.problem); // logout/login ระหว่างรอ — ทิ้งผล
        const s = sessionFromToken(r.data, prev);
        await opts.tokens.save(s);
        setState({ kind: 'active' });
        return s;
      } catch (e) {
        if (e instanceof SessionExpiredError) throw e;
        // เน็ตหลุด/หมดเวลา: คำขออาจถึง server แล้ว (token หมุนแล้ว) — ลองซ้ำทันทีด้วยตัวเดิมภายในช่วงผ่อนผัน
        if (
          e instanceof NetworkError &&
          tries < REFRESH_TRIES &&
          now() - started < REFRESH_GRACE_MS
        ) {
          continue;
        }
        if (e instanceof ApiProblemError && !(e instanceof UpgradeRequiredError) && e.permanent) {
          // invalid_grant อาจเพราะ instance อื่นหมุน token ไปแล้ว → ใช้ตัวล่าสุดในเครื่อง ไม่ไป S5
          const cur = await opts.tokens.load({ fresh: true });
          if (!followedRotation && cur?.refreshToken && cur.refreshToken !== prev.refreshToken) {
            followedRotation = true;
            if (cur.accessExpiresAt - REFRESH_SKEW_MS > now()) {
              setState({ kind: 'active' });
              return cur;
            }
            prev = cur;
            continue;
          }
          if (epoch !== myEpoch) throw new SessionExpiredError(e.problem);
          // review 12 ธ.ค. M-5: ทิ้ง refresh token เฉพาะเมื่อ server ตอบชัดว่า session ตายแล้ว
          if (e.code === 'driver_reauth_required') return expire(e);
          if (e.code === 'invalid_grant') {
            // server ตอบ invalid_grant เมื่อแพ้การแย่งหมุน token กับคำขอของเราเองที่มาก่อน (คำตอบแรกหาย/ช้า) — ไม่ได้เพิกถอน
            // token ตัวเดิมยังใช้ได้ในช่วงผ่อนผัน → ลองอีกครั้งเดียว · ยังได้ invalid_grant = ใช้ไม่ได้จริง → S5
            if (!retriedGrant && now() - started < REFRESH_GRACE_MS) {
              retriedGrant = true;
              continue;
            }
            return expire(e);
          }
          // 4xx อื่น (บริษัทถูกระงับชั่วคราว 403 / proxy ตอบ 403·404 ที่ไม่ใช่ problem / เวอร์ชัน API ไม่ตรง 400 ฯลฯ) ไม่ได้แปลว่า
          // session ตาย → คง token ไว้ ส่ง error ชนิดเฉพาะให้ผู้เรียก (คิวหยุดแบบ `blocked` แล้วลองใหม่ตาม backoff —
          // ไม่ตีความ status 400/413/422 ของคำตอบ refresh เป็นความผิดของรายการที่กำลังส่ง)
          throw new RefreshRefusedError(e.problem, e.retryAfterSec);
        }
        // ไม่มีสัญญาณ / 5xx / 429 → คง session ไว้ (ลองใหม่ภายหลัง)
        throw e;
      }
    }
  }

  /**
   * refresh แบบ single-flight — คำขอที่ได้ 401 พร้อมกันรอ refresh ครั้งเดียว (refresh หมุนทุกครั้ง ส่งซ้อนจะ invalid_grant)
   * `usedAccessToken` = token ที่คำขอนั้นใช้ — ถ้าในเครื่องมีตัวใหม่แล้ว (refresh รอบก่อนเสร็จระหว่างคำขอช้า) ใช้ตัวใหม่ ไม่ refresh ซ้ำ
   */
  async function refresh(usedAccessToken?: string): Promise<DriverSession> {
    if (usedAccessToken && !refreshing) {
      const cur = await opts.tokens.load();
      if (
        cur &&
        cur.accessToken !== usedAccessToken &&
        cur.accessExpiresAt - REFRESH_SKEW_MS > now()
      ) {
        return cur;
      }
    }
    refreshing ??= doRefresh().finally(() => {
      refreshing = null;
    });
    return refreshing;
  }

  async function call<T>(
    method: HttpMethod,
    path: string,
    o: CallOptions = {},
  ): Promise<CallResult<T>> {
    if (state.kind === 'upgradeRequired') {
      throw new UpgradeRequiredError(
        toProblem(426, { code: 'upgrade_required', storeUrl: state.storeUrl }),
      );
    }
    const assertOwner = (s: DriverSession) => {
      if (o.owner && (s.tenantId !== o.owner.tenantId || s.driverId !== o.owner.driverId))
        throw new SessionOwnerError('session belongs to another driver');
    };
    const auth = o.auth !== false;
    const idemKey = auth && method !== 'GET' ? (o.idempotencyKey ?? opts.newId()) : undefined;
    if (!auth) return rawSend<T>(method, path, o, null, undefined);
    let session = await opts.tokens.load();
    if (!session) {
      const p = toProblem(401, null);
      setState({ kind: state.kind === 'sessionExpired' ? 'sessionExpired' : 'signedOut' });
      throw new SessionExpiredError(p);
    }
    if (session.refreshToken && session.accessExpiresAt - REFRESH_SKEW_MS <= now()) {
      session = await refresh();
    }
    assertOwner(session);
    try {
      return await rawSend<T>(method, path, o, session, idemKey);
    } catch (e) {
      if (!(e instanceof ApiProblemError) || e.status !== 401) throw e;
      // 401 → refresh ครั้งเดียวแล้วส่งซ้ำด้วย Idempotency-Key เดิม · ยัง 401 = token ถูกเพิกถอน → S5
      session = await refresh(session.accessToken);
      assertOwner(session);
      try {
        return await rawSend<T>(method, path, o, session, idemKey);
      } catch (e2) {
        if (e2 instanceof ApiProblemError && e2.status === 401) return expire(e2);
        throw e2;
      }
    }
  }

  return {
    baseUrl,
    state: (): ApiState => state,
    onStateChange(cb: (s: ApiState) => void): () => void {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    /** เปิดแอป: มี session ในเครื่อง = active (ยังไม่ต้องต่อเน็ต) */
    async restore(): Promise<DriverSession | null> {
      const s = await opts.tokens.load();
      setState(s ? { kind: 'active' } : { kind: 'signedOut' });
      return s;
    },
    call,
    refresh,
    /** tenant ของ session ในเครื่อง (outbox ใช้ตรวจว่าตรงกับฐานของ tenant ที่เปิดอยู่ — DRV-103) */
    async sessionTenant(): Promise<string | null> {
      return (await opts.tokens.load())?.tenantId ?? null;
    },

    // ---------- M1 เข้าสู่ระบบ ----------
    async requestOtp(phone: string): Promise<DriverOtpRequestResult> {
      return (
        await call<DriverOtpRequestResult>('POST', '/v1/oauth/otp', {
          auth: false,
          body: { phone },
        })
      ).data;
    },
    /** `grant_type=otp` — เบอร์อยู่หลายบริษัท → 300 ให้เลือกแล้วส่งซ้ำพร้อม `tenantId` */
    async login(input: {
      phone: string;
      otp: string;
      tenantId?: string;
      remember?: boolean;
      pushToken?: string;
      osVersion?: string;
      model?: string;
    }): Promise<LoginResult> {
      const r = await call<DriverToken | { tenants: DriverTenantChoice[] }>(
        'POST',
        '/v1/oauth/token',
        {
          auth: false,
          body: {
            grant_type: 'otp',
            ...input,
            deviceId: await opts.tokens.installationId(),
            platform: opts.platform,
            appVersion: opts.appVersion,
          },
        },
      );
      if (r.status === 300) {
        return {
          kind: 'chooseTenant',
          tenants: (r.data as { tenants: DriverTenantChoice[] }).tenants,
        };
      }
      return startSession(r.data as DriverToken);
    },
    /** D-85 `grant_type=driver_qr` — QR หรือรหัส 8 หลักที่บริษัทออกให้ (QR ระบุบริษัทและคนขับเอง) */
    async loginQr(input: { qrToken: string } | { loginCode: string }): Promise<SignedIn> {
      const r = await call<DriverToken>('POST', '/v1/oauth/token', {
        auth: false,
        body: {
          grant_type: 'driver_qr',
          ...input,
          ...opts.device,
          deviceId: await opts.tokens.installationId(),
          platform: opts.platform,
          appVersion: opts.appVersion,
        },
      });
      return startSession(r.data);
    },
    /** ออกจากระบบ: เพิกถอน refresh token (ถ้าต่อเน็ตได้) แล้วลบ token ในเครื่องเสมอ */
    async logout(): Promise<void> {
      epoch += 1; // ยกเลิกผล refresh ที่ค้าง
      const s = await opts.tokens.load();
      try {
        if (s?.refreshToken) {
          await call('POST', '/v1/oauth/revoke', {
            auth: false,
            body: { token: s.refreshToken, deviceId: await opts.tokens.installationId() },
          });
        }
      } catch {
        // ออฟไลน์ / server ปฏิเสธ — ลบในเครื่องต่อ (server หมดอายุเอง หรือ admin เพิกถอน)
      } finally {
        epoch += 1;
        refreshing = null;
        await opts.tokens.clear();
        setState({ kind: 'signedOut' });
      }
    },

    // ---------- M2/M3 งานวันนี้ ----------
    /** `GET /v1/driver/today` + `If-None-Match` → 304 = ใช้ cache เดิม */
    async today(o: { date?: string; etag?: string | null } = {}): Promise<TodayResult> {
      const r = await call<DriverToday>('GET', '/v1/driver/today', {
        query: { date: o.date },
        headers: o.etag ? { 'If-None-Match': o.etag } : {},
      });
      const etag = r.headers.get('ETag');
      if (r.status === 304) return { notModified: true, etag: etag ?? o.etag ?? null };
      return { notModified: false, etag, data: r.data };
    },

    /**
     * `PATCH /v1/driver/today/vehicle` — เปลี่ยนรถของเที่ยววันนี้ (คนขับหลัก + ยังไม่ปล่อยรถ) + เหตุผลหมวด OVERRIDE
     * ต้องออนไลน์ (กฎจัดรถ D-07 ตรวจที่ server ตอนนั้น — ไม่เข้า outbox: spec/12 §3 P2D-ST3-T03)
     */
    async changeVehicle(
      body: DriverChangeVehicle,
      idempotencyKey?: string,
    ): Promise<DriverVehicleChangeResult> {
      return (
        await call<DriverVehicleChangeResult>('PATCH', '/v1/driver/today/vehicle', {
          body,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        })
      ).data;
    },

    /**
     * `PUT /v1/driver/location-state` (DRV-243) — รายงานสถานะสิทธิ์/ระบบตำแหน่งของเครื่อง · ส่งซ้ำได้ปลอดภัย
     * (server เก็บค่าล่าสุดตาม `occurredAt` — รายงานเก่าไม่ทับ)
     */
    async locationState(
      state: DriverLocationState,
      occurredAt: string,
    ): Promise<DriverLocationStateResult> {
      return (
        await call<DriverLocationStateResult>('PUT', '/v1/driver/location-state', {
          body: { state, occurredAt },
        })
      ).data;
    },

    /** `GET /v1/driver/expenses?month=YYYY-MM` — M8 เงินเบิกคงเหลือ + ค่าใช้จ่ายที่ส่ง (P2D-ST5-T05) */
    async expenses(month?: string): Promise<DriverExpenses> {
      return (await call<DriverExpenses>('GET', '/v1/driver/expenses', { query: { month } })).data;
    },

    /** `GET /v1/driver/dvir/template?vehicleId=` — M7 checklist ของรถ (P2D-ST7-T02) */
    async dvirTemplate(vehicleId?: string | null): Promise<DriverDvirTemplate> {
      return (
        await call<DriverDvirTemplate>('GET', '/v1/driver/dvir/template', {
          query: { vehicleId: vehicleId ?? undefined },
        })
      ).data;
    },

    // ---------- outbox ----------
    /** `POST /v1/driver/events` — 207 ผลต่อรายการ (applied / duplicate / conflict / rejected) */
    async syncBatch(
      batch: DriverSyncBatch,
      idempotencyKey: string,
      owner?: SessionOwner,
    ): Promise<DriverSyncBatchResult> {
      return (
        await call<DriverSyncBatchResult>('POST', '/v1/driver/events', {
          body: batch,
          idempotencyKey,
          ...(owner ? { owner } : {}),
        })
      ).data;
    },
    /**
     * `POST /v1/driver/positions` (P2D-ST6-T04) — ตำแหน่งเป็นชุด ≤ 100 จุด · 207 ผลต่อจุด (applied / duplicate / rejected)
     * server ตัดซ้ำด้วย (รถ + occurredAt) จึงส่งซ้ำได้ปลอดภัย
     */
    async positions(
      batch: DriverPositionBatch,
      idempotencyKey: string,
      owner?: SessionOwner,
    ): Promise<DriverPositionBatchResult> {
      return (
        await call<DriverPositionBatchResult>('POST', '/v1/driver/positions', {
          body: batch,
          idempotencyKey,
          ...(owner ? { owner } : {}),
        })
      ).data;
    },
    /**
     * `POST /v1/documents` (P2D-ST2-T04) — จองไฟล์ด้วย `clientDocumentId` (ส่งซ้ำได้ ได้แถวเดิม) → `uploadUrl` สำหรับ PUT เนื้อไฟล์
     * (ลิงก์มีลายเซ็น อายุ 15 นาที — ไม่ใช้ token) · ไฟล์ที่อัปโหลดเสร็จแล้ว = status ready (ไม่ต้อง PUT ซ้ำ)
     */
    async createDocument(
      body: DriverCreateDocument,
      owner?: SessionOwner,
    ): Promise<DriverDocument> {
      return (
        // Idempotency-Key ใหม่ทุกครั้ง (ค่าเริ่ม) — ตอบซ้ำจาก cache ของ key เดิมจะได้ uploadUrl ที่หมดอายุแล้ว
        // การกันซ้ำใช้ `clientDocumentId` (server คืนแถวเดิม + URL ใหม่)
        (await call<DriverDocument>('POST', '/v1/documents', { body, ...(owner ? { owner } : {}) }))
          .data
      );
    },
    /** M10 รับทราบประกาศ — ส่งในนามคนขับที่กดเท่านั้น · server กันซ้ำด้วย clientAckId */
    async privacyAck(body: DriverPrivacyAck, owner: SessionOwner): Promise<void> {
      await call('POST', '/v1/driver/privacy-acknowledgements', { body, owner });
    },
    /** M17 คนขับยืนยันไม่ส่งรายการที่ server ไม่รับ — server เก็บรายการเดิม + เหตุผล (ส่งซ้ำได้) */
    async discardItem(body: DriverDiscardItem, owner: SessionOwner): Promise<void> {
      await call('POST', '/v1/driver/discarded-items', { body, owner });
    },
    /** `POST /v1/driver/stops/{id}/events` — event เดียวทันทีเมื่อออนไลน์ (body/ผลเหมือน batch 1 รายการ) */
    async stopEvent(
      stopId: string,
      event: Omit<DriverBatchEvent, 'tripStopId'>,
      idempotencyKey: string,
    ): Promise<DriverSyncResult> {
      const path = `/v1/driver/stops/${encodeURIComponent(stopId)}/events`;
      return (await call<DriverSyncResult>('POST', path, { body: event, idempotencyKey })).data;
    },
  };
}

export type DriverApi = ReturnType<typeof createDriverApi>;
