import { API_VERSION } from '@tms/contracts';
import { resolveApiBaseUrl } from '../config';
import {
  ApiProblemError,
  NetworkError,
  SessionExpiredError,
  UpgradeRequiredError,
  toProblem,
} from './errors';
import type { DriverSession, TokenStore } from './session';
import type {
  DriverBatchEvent,
  DriverOtpRequestResult,
  DriverSyncBatch,
  DriverSyncBatchResult,
  DriverSyncResult,
  DriverTenantChoice,
  DriverToday,
  DriverToken,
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
  /** สร้าง Idempotency-Key (UUIDv4) */
  newId: () => string;
}

export interface CallOptions {
  body?: unknown;
  query?: Record<string, string | undefined>;
  headers?: Record<string, string>;
  /** false = endpoint ที่ไม่ต้อง login (OTP / token) */
  auth?: boolean;
  /** ค่าเดิมเมื่อส่งซ้ำ — ไม่ส่ง = สร้างใหม่ทุกครั้ง (เฉพาะคำขอเขียนที่ต้อง login) */
  idempotencyKey?: string;
}

export interface CallResult<T> {
  status: number;
  headers: Headers;
  data: T;
}

export type LoginResult =
  | { kind: 'chooseTenant'; tenants: DriverTenantChoice[] }
  | { kind: 'signedIn'; session: DriverSession; token: DriverToken };

export type TodayResult =
  | { notModified: true; etag: string | null }
  | { notModified: false; etag: string | null; data: DriverToday };

/** access token ที่จะหมดในไม่กี่วินาที → refresh ก่อนส่ง (กันส่งแล้วได้ 401 ทุกครั้งหลังพักแอป) */
const REFRESH_SKEW_MS = 30_000;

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
    const req = new Request(`${baseUrl}${path}${qs ? `?${qs}` : ''}`, {
      method,
      headers,
      ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {}),
    });
    let res: Response;
    try {
      res = await doFetch(req);
    } catch (e) {
      throw new NetworkError(e);
    }
    let body: unknown = null;
    if (res.status !== 204 && res.status !== 304) {
      const text = await res.text().catch(() => '');
      if (text) {
        try {
          body = JSON.parse(text);
        } catch {
          body = null; // เช่น HTML จาก proxy — ใช้ status แทน
        }
      }
    }
    if (res.status === 426) {
      const err = new UpgradeRequiredError(toProblem(426, body));
      setState({ kind: 'upgradeRequired', storeUrl: err.storeUrl });
      throw err;
    }
    if (res.status >= 400) {
      const ra = Number(res.headers.get('Retry-After'));
      throw new ApiProblemError(
        toProblem(res.status, body),
        Number.isFinite(ra) && ra > 0 ? ra : null,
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

  /** refresh แบบ single-flight — คำขอที่ได้ 401 พร้อมกันรอ refresh ครั้งเดียว (refresh หมุนทุกครั้ง ส่งซ้อนจะ invalid_grant) */
  function refresh(): Promise<DriverSession> {
    refreshing ??= (async () => {
      const prev = await opts.tokens.load();
      const unauth: ApiProblemError = new ApiProblemError(toProblem(401, null));
      if (!prev?.refreshToken) return expire(unauth);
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
        );
        const s = sessionFromToken(r.data, prev);
        await opts.tokens.save(s);
        setState({ kind: 'active' });
        return s;
      } catch (e) {
        // ไม่มีสัญญาณ / 5xx / 429 → คง session ไว้ (ลองใหม่ภายหลัง) — หมดอายุเฉพาะเมื่อ server ปฏิเสธ refresh token
        if (e instanceof ApiProblemError && !(e instanceof UpgradeRequiredError) && e.permanent) {
          return expire(e);
        }
        throw e;
      }
    })().finally(() => {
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
    try {
      return await rawSend<T>(method, path, o, session, idemKey);
    } catch (e) {
      if (!(e instanceof ApiProblemError) || e.status !== 401) throw e;
      // 401 → refresh ครั้งเดียวแล้วส่งซ้ำด้วย Idempotency-Key เดิม · ยัง 401 = token ถูกเพิกถอน → S5
      session = await refresh();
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
      const token = r.data as DriverToken;
      const session = sessionFromToken(token, null);
      await opts.tokens.save(session);
      state = { kind: 'active' };
      for (const l of listeners) l(state);
      return { kind: 'signedIn', session, token };
    },
    /** ออกจากระบบ: เพิกถอน refresh token (ถ้าต่อเน็ตได้) แล้วลบ token ในเครื่องเสมอ */
    async logout(): Promise<void> {
      const s = await opts.tokens.load();
      try {
        if (s?.refreshToken) {
          await call('POST', '/v1/oauth/revoke', {
            auth: false,
            body: { token: s.refreshToken, deviceId: await opts.tokens.installationId() },
          });
        }
      } catch {
        // ออฟไลน์ / server ปฏิเสธ — ลบในเครื่องต่อ (server หมดอายุเองใน 30 วัน หรือ admin เพิกถอน)
      } finally {
        await opts.tokens.clear();
        state = { kind: 'signedOut' };
        for (const l of listeners) l(state);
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

    // ---------- outbox ----------
    /** `POST /v1/driver/events` — 207 ผลต่อรายการ (applied / duplicate / conflict / rejected) */
    async syncBatch(
      batch: DriverSyncBatch,
      idempotencyKey: string,
    ): Promise<DriverSyncBatchResult> {
      return (
        await call<DriverSyncBatchResult>('POST', '/v1/driver/events', {
          body: batch,
          idempotencyKey,
        })
      ).data;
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
