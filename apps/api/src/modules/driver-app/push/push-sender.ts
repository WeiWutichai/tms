import { Injectable, Logger } from '@nestjs/common';
import { createSign } from 'node:crypto';

/**
 * P2D-ST2-T06 ช่องทาง push ถึงแอปคนขับ (docs/04 E2.2 Push · plan/14 §4.1 "ช่องทาง push")
 * [DECISION — lead 30 พ.ย. 2569, ย้อนได้] ส่ง **FCM HTTP v1 ตรง** ด้วย device token (`getDevicePushTokenAsync`) — ไม่ผ่าน Expo push service
 *
 * - payload มีแค่ id + ชนิด (+ tripId) — ไม่มีชื่อ/เบอร์/ที่อยู่ (แตะแล้วแอปดึง `/v1/driver/notifications` + `/v1/driver/today` เอง)
 * - service account อ่านจาก env เท่านั้น (`FCM_SERVICE_ACCOUNT_JSON` — JSON หรือ base64 ของ JSON) ไม่เก็บใน DB
 * - ไม่ได้ตั้ง = `NoopPushSender` (ไม่ส่ง ไม่ error — แอป poll เอง) · test/dev ใช้ `MemoryPushSender`
 */

export interface PushMessage {
  token: string;
  /** ข้อมูลที่ส่งถึงแอป (string ทั้งหมดตาม FCM) — id + ชนิดเท่านั้น */
  data: Record<string, string>;
  /** ข้อความบนแถบแจ้งเตือน (ทั่วไป ไม่มีข้อมูลส่วนบุคคล) */
  title: string;
  body: string;
  /** ช่องแจ้งเตือนของ Android (งานใหม่ใช้เสียงต่าง — DRV-120) */
  channelId: 'jobs' | 'messages';
}

/** ok = ส่งแล้ว · invalid_token = token ตาย (ล้างจากเครื่อง) · transient = ลองใหม่ได้ · permanent = ไม่ต้องลองซ้ำ */
export type PushResult =
  | { kind: 'ok'; id: string | null }
  | { kind: 'invalid_token'; error: string }
  | { kind: 'transient'; error: string }
  | { kind: 'permanent'; error: string };

export interface PushSender {
  readonly name: string;
  /** false = ไม่ได้ตั้งค่า (ไม่ส่ง — แถว push ถูกตั้ง SKIPPED) */
  readonly enabled: boolean;
  send(msg: PushMessage): Promise<PushResult>;
}

export class NoopPushSender implements PushSender {
  readonly name = 'none';
  readonly enabled = false;
  send(): Promise<PushResult> {
    return Promise.resolve({ kind: 'permanent', error: 'push_not_configured' });
  }
}

/** test/dev — เก็บข้อความที่ส่งไว้ตรวจ · ตั้งผลล่วงหน้าต่อ token ได้ */
export class MemoryPushSender implements PushSender {
  readonly name = 'memory';
  readonly enabled = true;
  readonly sent: PushMessage[] = [];
  readonly results = new Map<string, PushResult>();
  send(msg: PushMessage): Promise<PushResult> {
    const r = this.results.get(msg.token);
    if (!r || r.kind === 'ok') this.sent.push(msg);
    return Promise.resolve(r ?? { kind: 'ok', id: `mem-${this.sent.length}` });
  }
}

export interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
  token_uri?: string;
}

/** อ่าน service account จาก env (JSON ตรง หรือ base64) — ผิดรูปแบบ = throw ตอนบูต (ตั้งผิดต้องรู้ทันที) */
export function parseServiceAccount(raw: string): ServiceAccount {
  const text = raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
  const j = JSON.parse(text) as Partial<ServiceAccount>;
  if (!j.project_id || !j.client_email || !j.private_key)
    throw new Error('FCM_SERVICE_ACCOUNT_JSON must contain project_id, client_email, private_key');
  return {
    project_id: j.project_id,
    client_email: j.client_email,
    private_key: j.private_key,
    ...(j.token_uri ? { token_uri: j.token_uri } : {}),
  };
}

type Fetch = typeof fetch;
const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url');

/**
 * FCM HTTP v1 (`POST https://fcm.googleapis.com/v1/projects/{project}/messages:send`) + OAuth2 JWT bearer ของ service account
 * (scope `firebase.messaging`) — access token เก็บในหน่วยความจำจนเหลือ 60 วิ
 * ผล: 404 `UNREGISTERED` / 400 `INVALID_ARGUMENT` ที่ token = token ตาย · 429 / 5xx / เน็ต = ลองใหม่ · 401/403 = ตั้งค่าผิด (ลองใหม่ตามรอบ)
 */
export class FcmPushSender implements PushSender {
  readonly name = 'fcm';
  readonly enabled = true;
  private access: { token: string; until: number } | null = null;

  constructor(
    private readonly sa: ServiceAccount,
    private readonly http: Fetch = fetch,
    private readonly now: () => number = Date.now,
    private readonly timeoutMs = 15_000,
  ) {}

  private assertion(): string {
    const iat = Math.floor(this.now() / 1000);
    const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const body = b64url(
      JSON.stringify({
        iss: this.sa.client_email,
        scope: 'https://www.googleapis.com/auth/firebase.messaging',
        aud: this.sa.token_uri ?? 'https://oauth2.googleapis.com/token',
        iat,
        exp: iat + 3600,
      }),
    );
    const sig = createSign('RSA-SHA256').update(`${head}.${body}`).sign(this.sa.private_key);
    return `${head}.${body}.${b64url(sig)}`;
  }

  private async token(): Promise<string> {
    if (this.access && this.access.until > this.now()) return this.access.token;
    const res = await this.http(this.sa.token_uri ?? 'https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: this.assertion(),
      }).toString(),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new FcmAuthError(`oauth ${res.status}`);
    const j = (await res.json()) as { access_token: string; expires_in?: number };
    this.access = {
      token: j.access_token,
      until: this.now() + ((j.expires_in ?? 3600) - 60) * 1000,
    };
    return j.access_token;
  }

  async send(msg: PushMessage): Promise<PushResult> {
    let bearer: string;
    try {
      bearer = await this.token();
    } catch (e) {
      return { kind: 'transient', error: e instanceof Error ? e.message : 'oauth_failed' };
    }
    let res: Response;
    try {
      res = await this.http(
        `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(this.sa.project_id)}/messages:send`,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            message: {
              token: msg.token,
              data: msg.data,
              notification: { title: msg.title, body: msg.body },
              android: {
                priority: 'high',
                notification: { channel_id: msg.channelId },
              },
            },
          }),
          signal: AbortSignal.timeout(this.timeoutMs),
        },
      );
    } catch (e) {
      return { kind: 'transient', error: e instanceof Error ? e.name : 'network' };
    }
    if (res.ok) {
      const j = (await res.json().catch(() => ({}))) as { name?: string };
      return { kind: 'ok', id: j.name ?? null };
    }
    const j = (await res.json().catch(() => ({}))) as {
      error?: { status?: string; details?: { errorCode?: string }[] };
    };
    const code = j.error?.details?.find((d) => d.errorCode)?.errorCode ?? j.error?.status ?? '';
    if (res.status === 404 || code === 'UNREGISTERED')
      return { kind: 'invalid_token', error: code || 'UNREGISTERED' };
    if (res.status === 400 && code === 'INVALID_ARGUMENT')
      return { kind: 'invalid_token', error: code };
    if (res.status === 401) this.access = null;
    if (res.status === 429 || res.status >= 500 || res.status === 401 || res.status === 403)
      return { kind: 'transient', error: `${res.status} ${code}`.trim() };
    return { kind: 'permanent', error: `${res.status} ${code}`.trim() };
  }
}

class FcmAuthError extends Error {}

/** เลือกตัวส่งจาก env ตอนบูต — `PUSH_PROVIDER=fcm|none|memory` (ไม่ตั้ง: มี `FCM_SERVICE_ACCOUNT_JSON` = fcm, test = memory, นอกนั้น none) */
export function pushSenderFromEnv(env: NodeJS.ProcessEnv = process.env): PushSender {
  const p =
    env.PUSH_PROVIDER ??
    (env.FCM_SERVICE_ACCOUNT_JSON ? 'fcm' : env.NODE_ENV === 'test' ? 'memory' : 'none');
  if (p === 'fcm') {
    if (!env.FCM_SERVICE_ACCOUNT_JSON)
      throw new Error('PUSH_PROVIDER=fcm requires FCM_SERVICE_ACCOUNT_JSON');
    return new FcmPushSender(parseServiceAccount(env.FCM_SERVICE_ACCOUNT_JSON));
  }
  if (p === 'memory') {
    if (env.NODE_ENV !== 'test' && env.NODE_ENV !== 'development')
      throw new Error('PUSH_PROVIDER=memory is for dev/test only');
    return new MemoryPushSender();
  }
  if (p !== 'none') throw new Error(`PUSH_PROVIDER '${p}' is not supported (fcm | none)`);
  return new NoopPushSender();
}

/** ตัวส่งของ process (สลับใน test ได้ด้วย `use()`) */
@Injectable()
export class DriverPushSender {
  private readonly logger = new Logger('DriverPushSender');
  private current: PushSender;
  constructor() {
    this.current = pushSenderFromEnv();
    if (!this.current.enabled)
      this.logger.log(
        'push ถึงแอปคนขับปิดอยู่ (ไม่ได้ตั้ง FCM_SERVICE_ACCOUNT_JSON) — แอป poll เอง',
      );
  }
  get sender(): PushSender {
    return this.current;
  }
  use(s: PushSender): void {
    this.current = s;
  }
}
