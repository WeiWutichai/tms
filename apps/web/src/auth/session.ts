import { createTmsClient } from '@tms/contracts';

/**
 * Session ของ UI (ST1-T01, T04) — Authorization Code + PKCE (plan/02 T-04)
 * - access token เก็บในหน่วยความจำเท่านั้น (ไม่ลง localStorage — กัน XSS อ่าน)
 * - refresh token อยู่ใน cookie httpOnly `tms_rt` (path /v1/oauth) ที่ browser ส่งเอง
 * - reload หน้า → ขอ access token ใหม่ด้วย refresh cookie
 */
const raw = createTmsClient({ baseUrl: '', getToken: () => null });

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let access: { token: string; exp: number } | null = null;
/**
 * เข้าใช้งานแทน (ST1-T24): token อ่านอย่างเดียวจาก Platform Console อยู่ในหน่วยความจำของแท็บนี้เท่านั้น
 * ห้ามต่ออายุด้วย refresh cookie (อาจเป็น session จริงของผู้ใช้อื่นในเบราว์เซอร์เดียวกัน) — หมดอายุ = ออก
 */
let impersonating = false;
let inflight: Promise<string | null> | null = null;
/** unknown = ยังไม่ได้ลอง refresh ตั้งแต่โหลดหน้า */
export type SessionStatus = 'unknown' | 'in' | 'out';
let status: SessionStatus = 'unknown';
const listeners = new Set<() => void>();

/**
 * P1-ST2-T07 token ผูกบริษัทเดียว (claim `tid`) — refresh cookie ใช้ร่วมทุกแท็บ: สลับบริษัท (แท็บนี้ แท็บอื่น หรือผ่านหน้าเข้าสู่ระบบ/2FA)
 * แล้ว token ใหม่เป็นของบริษัทอื่น → แจ้งผู้ฟัง (AppShell) ให้ทิ้ง cache/หน้าของบริษัทเดิม
 * - `uiTid` = บริษัทที่ข้อมูลบนจอ (cache) เป็นของ — เลื่อนตามเมื่อแจ้งผู้ฟังแล้วเท่านั้น
 * - ไม่มีผู้ฟัง (อยู่หน้าเข้าสู่ระบบ) ตอน token เปลี่ยน → แจ้งทันทีที่ผู้ฟังสมัครใหม่ (AppShell mount — review B2)
 */
let currentTid: string | null = null;
let uiTid: string | null = null;
const tenantListeners = new Set<() => void>();
function notifyTenant() {
  if (currentTid === null) return;
  if (uiTid === null) {
    uiTid = currentTid;
    return;
  }
  if (uiTid === currentTid || tenantListeners.size === 0) return;
  uiTid = currentTid;
  tenantListeners.forEach((l) => l());
}
export function onTenantChange(fn: () => void): () => void {
  tenantListeners.add(fn);
  notifyTenant();
  return () => tenantListeners.delete(fn);
}
/** คำขอที่เริ่มตอนจอเป็นของบริษัทหนึ่ง แต่ token ที่ได้ (ต่ออายุแล้ว) เป็นของอีกบริษัท — ไม่ส่งต่อ (review S1) */
export class TenantChangedError extends Error {
  constructor() {
    super('tenant_changed');
  }
}
function jwtClaim(token: string, key: string): unknown {
  try {
    const part = token.split('.')[1] ?? '';
    return (
      JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/'))) as Record<string, unknown>
    )[key];
  } catch {
    return undefined;
  }
}

function set(token: string | null, expiresIn = 0) {
  clearBackoff();
  access = token ? { token, exp: Date.now() + expiresIn * 1000 } : null;
  const tid = token ? jwtClaim(token, 'tid') : null;
  if (typeof tid === 'string') {
    currentTid = tid;
    notifyTenant();
  }
  const next: SessionStatus = token ? 'in' : 'out';
  if (next !== status) {
    status = next;
    listeners.forEach((l) => l());
  }
}

export const sessionStore = {
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  get: (): SessionStatus => status,
};

/**
 * review 12 ธ.ค. 2569 (C-2) [DECISION — lead 12 ธ.ค. 2569 · spec/12 §3]: ออกจากระบบเฉพาะเมื่อ endpoint ต่ออายุ**ตอบชัดเจน**ว่าไม่ได้
 * (400 หลังลองซ้ำ / 401 / 403 / 4xx อื่น) · เน็ตหลุด, 5xx, 429, 408 = ชั่วคราว → คง session + หน้าเดิมไว้ (ไม่เด้งไปหน้าเข้าสู่ระบบ
 * ฟอร์มที่กรอกค้างไม่หาย) คำขอนั้นล้มด้วย `SessionUnavailableError` แล้วลองต่ออายุใหม่แบบเว้นระยะ (2 → 30 วินาที)
 */
export class SessionUnavailableError extends Error {
  constructor() {
    super('session_unavailable');
  }
}
const isTransient = (httpStatus: number) =>
  httpStatus >= 500 || httpStatus === 429 || httpStatus === 408;
const BACKOFF_MS = [2000, 4000, 8000, 16000, 30000];
/** header `Retry-After` (วินาที หรือวันที่) → มิลลิวินาที · อ่านไม่ได้ = 0 */
function retryAfterMs(res: Response): number {
  const v = res.headers.get('Retry-After');
  if (!v) return 0;
  const sec = Number(v);
  if (Number.isFinite(sec)) return Math.max(0, sec * 1000);
  const at = Date.parse(v);
  return Number.isNaN(at) ? 0 : Math.max(0, at - Date.now());
}
/** ต่ออายุล้มแบบชั่วคราวติดกันกี่รอบ + ห้ามลองใหม่ก่อนเวลานี้ (กันยิงซ้ำรัว ๆ ตอน API ล่ม/ติด rate limit) */
let transientFails = 0;
let nextAttemptAt = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
/** ผลการต่ออายุรอบล่าสุดเป็นความล้มเหลวชั่วคราว (ยังไม่รู้ว่า session ใช้ได้ไหม) */
let unavailable = false;
function clearBackoff() {
  transientFails = 0;
  nextAttemptAt = 0;
  unavailable = false;
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
}
/** `minMs` = เวลาที่ server ขอให้รอ (Retry-After ของ 429) — รอไม่น้อยกว่านั้น (เพดาน 5 นาที) */
function scheduleBackoff(minMs = 0) {
  const ms = Math.max(
    BACKOFF_MS[Math.min(transientFails, BACKOFF_MS.length - 1)]!,
    Math.min(minMs, 300_000),
  );
  transientFails++;
  nextAttemptAt = Date.now() + ms;
  unavailable = true;
  // ยังไม่รู้สถานะตั้งแต่โหลดหน้า (โครง shell ค้างอยู่) → ลองใหม่เองจนได้คำตอบ · เข้าระบบอยู่แล้ว = คำขอถัดไปลองเอง
  if (status === 'unknown' && !retryTimer)
    retryTimer = setTimeout(() => {
      retryTimer = null;
      // ถึงรอบแล้ว — เปิดทางให้ลองเสมอ (timer ที่ยิงเร็วกว่า `nextAttemptAt` เล็กน้อยต้องไม่ถูกข้าม แล้วค้างที่โครง shell)
      nextAttemptAt = 0;
      void getAccessToken();
    }, ms);
}

/** access token ที่ยังใช้ได้ (ต่ออายุด้วย refresh cookie เมื่อเหลือ < 60 วินาที) — null = ต้อง login หรือต่ออายุไม่ได้ชั่วคราว */
export async function getAccessToken(): Promise<string | null> {
  if (impersonating) {
    if (access && access.exp > Date.now()) return access.token;
    set(null);
    return null;
  }
  if (access && access.exp - Date.now() > 60_000) return access.token;
  /** token เดิมที่ยังไม่หมดอายุ (เหลือ < 60 วินาที) — ใช้ต่อได้ระหว่างที่ต่ออายุไม่ได้ชั่วคราว */
  const stillValid = () => (access && access.exp > Date.now() ? access.token : null);
  if (!inflight && Date.now() < nextAttemptAt) return stillValid();
  type Res = Awaited<ReturnType<typeof once>>;
  const once = () => raw.POST('/v1/oauth/token', { body: { grantType: 'refresh_token' } });
  /** null = เรียกไม่ถึง server (เน็ตหลุด) */
  const attempt = (): Promise<Res | null> => once().catch(() => null);
  inflight ??= attempt()
    // 400: อีกแท็บ/หน้าก่อนเพิ่งหมุน refresh token (อาจยังทำไม่เสร็จ — API ให้ grace 30 วินาที) · ชั่วคราว: เน็ต/5xx/429
    // → ลองซ้ำสูงสุด 3 ครั้ง
    .then(async (r) => {
      for (const ms of [400, 1000, 2000]) {
        if (r?.data) break;
        if (r && r.response.status !== 400 && !isTransient(r.response.status)) break;
        // 429: server บอกให้ชะลอ — ไม่ยิงซ้ำทันที (รอตาม Retry-After ในรอบเว้นระยะ)
        if (r?.response.status === 429) break;
        await wait(ms);
        r = await attempt();
      }
      return r;
    })
    .then((r) => {
      if (!r?.data && (!r || isTransient(r.response.status))) {
        // ชั่วคราว: ไม่แตะสถานะ session (ไม่ออกจากระบบ) — เว้นระยะแล้วลองใหม่
        scheduleBackoff(r?.response.status === 429 ? retryAfterMs(r.response) : 0);
        return stillValid();
      }
      clearBackoff();
      const { data, error } = r;
      // P1-ST3-T09 ต่ออายุ session ไม่ได้เพราะบริษัทเลยวันใช้งานได้ถึง → หน้าเข้าสู่ระบบบอกเหตุ
      if ((error as { code?: string } | undefined)?.code === 'tenant_service_expired')
        loginNotice = 'tenant_service_expired';
      set(data?.accessToken ?? null, data?.expiresIn);
      return data?.accessToken ?? null;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/**
 * token สำหรับคำขอของแอป: ต่ออายุแล้วได้ token ของบริษัทอื่นจากที่จอแสดงอยู่ (อีกแท็บสลับบริษัท) → โยน TenantChangedError
 * แทนการส่งคำขอนั้นด้วยบริษัทใหม่ (AppShell ล้าง cache แล้วโหลดใหม่ด้วยบริษัทใหม่เอง)
 * เข้าระบบอยู่ แต่ต่ออายุไม่ได้ชั่วคราวและไม่มี token ที่ยังใช้ได้ → โยน SessionUnavailableError (ไม่ส่งคำขอแบบไม่มี token — ไม่งั้น
 * API ตอบ 401 แล้วหน้าเว็บออกจากระบบเอง) · `api.ts` แปลงเป็น ApiError `internal_error` ให้ทุกหน้าแสดงข้อความ "ระบบขัดข้อง" เดิม
 */
export async function getRequestToken(): Promise<string | null> {
  const before = uiTid;
  const t = await getAccessToken();
  // เฉพาะเมื่อเข้าระบบอยู่ — หน้าที่ไม่มี session (เข้าสู่ระบบ / สมัคร / ตั้งรหัสผ่าน) ส่งคำขอแบบไม่มี token ได้ตามเดิม
  if (!t && unavailable && status === 'in') throw new SessionUnavailableError();
  if (t && before !== null && jwtClaim(t, 'tid') !== before) throw new TenantChangedError();
  return t;
}

/** API ตอบ 401 (token ถูกเพิกถอน/tokenVersion เปลี่ยน) → ทิ้ง token แล้วให้ guard พาไปหน้า login */
export function dropAccessToken() {
  set(null);
}

/**
 * D-78 (PO 23 พ.ย. 2569): ผู้ใช้ที่ถือสิทธิ์สำคัญแต่ยังไม่ตั้ง 2FA — API ตอบ 403 `two_factor_enrolment_required` ทุกหน้า
 * → ออกจากระบบ (เพิกถอน refresh token) แล้วพากลับหน้าเข้าสู่ระบบพร้อมข้อความ · login ใหม่ = ขั้นตั้ง 2FA เดิม (MfaEnroll)
 * ต้นแบบไม่มีหน้า "ต้องตั้ง 2FA" — ใช้หน้าเข้าสู่ระบบ + หน้าตั้ง 2FA เดิม [spec/12 §3 แถว D-78]
 */
export type LoginNotice = 'two_factor_enrolment_required' | 'tenant_service_expired';
let loginNotice: LoginNotice | null = null;
let enrolling: Promise<void> | null = null;
export function requireTwoFactorEnrolment(): Promise<void> {
  return signOutWithNotice('two_factor_enrolment_required');
}
/**
 * P1-ST3-T09 (PO 29 พ.ย. 2569): บริษัทเลยวันใช้งานได้ถึง — API ตอบ 403 `tenant_service_expired` ทุกคำขอ
 * → ออกจากระบบแล้วพากลับหน้าเข้าสู่ระบบพร้อมข้อความให้ติดต่อ Innovera (แบบเดียวกับ D-78)
 */
export function requireServiceRenewal(): Promise<void> {
  return signOutWithNotice('tenant_service_expired');
}
function signOutWithNotice(notice: LoginNotice): Promise<void> {
  if (impersonating) return Promise.resolve();
  loginNotice = notice;
  enrolling ??= raw
    .POST('/v1/oauth/revoke')
    .catch(() => undefined)
    .then(() => {
      enrolling = null;
      set(null);
    });
  return enrolling;
}
/** ข้อความที่หน้าเข้าสู่ระบบต้องแสดง — ล้างเมื่อเริ่ม login ใหม่ (อ่านซ้ำได้ — StrictMode เรียก initializer 2 รอบ) */
export function peekLoginNotice(): LoginNotice | null {
  return loginNotice;
}

function base64url(bytes: Uint8Array): string {
  let s = '';
  bytes.forEach((b) => (s += String.fromCharCode(b)));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function createPkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, challenge: base64url(new Uint8Array(digest)) };
}

export interface TenantChoice {
  id: string;
  name: string;
  status: string;
}

export type LoginResult =
  | { ok: true }
  | {
      ok: false;
      code: string;
      tenants?: TenantChoice[];
      /** ขั้นที่ 2 (ST1-T05): ใช้ต่อกับ verifyMfa / startEnroll / confirmEnroll */
      mfa?: MfaStep;
      /** P1-ST2-T03 `signup_incomplete`: อีเมล/รหัสของการสมัครที่ยังไม่เสร็จ → ทำต่อที่ /signup */
      signupToken?: string;
    };

export interface MfaStep {
  mfaToken: string;
  verifier: string;
}

/** login → code → token; ผลลัพธ์ผิดคืน code ของ problem+json ให้หน้าจอแปลเป็นข้อความ */
export async function login(
  email: string,
  password: string,
  tenantId?: string,
): Promise<LoginResult> {
  loginNotice = null;
  const { verifier, challenge } = await createPkce();
  const r1 = await raw.POST('/v1/auth/login', {
    body: { email, password, codeChallenge: challenge, ...(tenantId ? { tenantId } : {}) },
  });
  if (!r1.data) {
    const p = (r1.error ?? {}) as {
      code?: string;
      tenants?: TenantChoice[];
      mfaToken?: string;
      signupToken?: string;
    };
    return {
      ok: false,
      code: p.code ?? 'internal_error',
      tenants: p.tenants,
      ...(p.signupToken ? { signupToken: p.signupToken } : {}),
      ...(p.mfaToken ? { mfa: { mfaToken: p.mfaToken, verifier } } : {}),
    };
  }
  return exchange(r1.data.code, verifier);
}

/** P1-ST2-T05 หลังสมัครเสร็จ — แลก authorization code ที่ได้จาก `POST /v1/public/signup/session/complete` */
export function loginWithCode(code: string, verifier: string): Promise<LoginResult> {
  loginNotice = null;
  return exchange(code, verifier);
}

async function exchange(code: string, verifier: string): Promise<LoginResult> {
  const r2 = await raw.POST('/v1/oauth/token', {
    body: { grantType: 'authorization_code', code, codeVerifier: verifier },
  });
  if (!r2.data)
    return { ok: false, code: (r2.error as { code?: string })?.code ?? 'internal_error' };
  impersonating = false;
  set(r2.data.accessToken, r2.data.expiresIn);
  return { ok: true };
}

const problemCode = (e: unknown) => (e as { code?: string } | undefined)?.code ?? 'internal_error';

/** ขั้นที่ 2: รหัสจากแอป หรือ backup code */
export async function verifyMfa(
  step: MfaStep,
  input: { otp?: string; backupCode?: string; rememberDevice?: boolean },
): Promise<LoginResult> {
  const r = await raw.POST('/v1/auth/2fa/verify', {
    body: { mfaToken: step.mfaToken, ...input, rememberDevice: input.rememberDevice ?? false },
  });
  if (!r.data) return { ok: false, code: problemCode(r.error) };
  return exchange(r.data.code, step.verifier);
}

export async function startEnroll(
  step: MfaStep,
): Promise<{ secret: string; otpauthUri: string } | { error: string }> {
  const r = await raw.POST('/v1/auth/2fa/enroll', { body: { mfaToken: step.mfaToken } });
  return r.data ?? { error: problemCode(r.error) };
}

/** ยืนยันรหัสแรก → ได้ backup code (ยังไม่เข้าระบบจนกว่าผู้ใช้กด "ดำเนินการต่อ" → finishEnroll) */
export async function confirmEnroll(
  step: MfaStep,
  otp: string,
): Promise<{ code: string; backupCodes: string[] } | { error: string }> {
  const r = await raw.POST('/v1/auth/2fa/enroll/confirm', {
    body: { mfaToken: step.mfaToken, otp },
  });
  return r.data ?? { error: problemCode(r.error) };
}

export function finishEnroll(step: MfaStep, code: string): Promise<LoginResult> {
  return exchange(code, step.verifier);
}

export async function logout(): Promise<void> {
  if (impersonating) return endImpersonation();
  await raw.POST('/v1/oauth/revoke').catch(() => undefined);
  set(null);
}

/** วันหมดอายุจาก claim `exp` ของ JWT (ใช้แค่ตั้งเวลาฝั่ง UI — server ตรวจเอง) */
function jwtExp(token: string): number | null {
  const exp = jwtClaim(token, 'exp');
  return typeof exp === 'number' ? exp * 1000 : null;
}

/** เริ่มเข้าใช้งานแทนด้วย token จากลิงก์ของ Console (#token=…) — false = token ใช้ไม่ได้/หมดอายุ */
export function startImpersonation(token: string): boolean {
  const exp = jwtExp(token);
  if (!exp || exp <= Date.now()) return false;
  impersonating = true;
  access = { token, exp };
  if (status !== 'in') {
    status = 'in';
    listeners.forEach((l) => l());
  }
  return true;
}

/** ปุ่ม "ออก" บนแถบส้ม: ปิด session ฝั่ง server แล้วทิ้ง token (ยังไม่ใช้ refresh cookie ในแท็บนี้) */
export async function endImpersonation(): Promise<void> {
  const token = access?.token;
  if (token)
    await raw
      .POST('/v1/me/impersonation/end', { headers: { Authorization: `Bearer ${token}` } })
      .catch(() => undefined);
  set(null);
}

/** กำลังเข้าใช้งานแทน (อ่านอย่างเดียว — ST1-T24) — UI เลี่ยงขั้นที่ทำไม่ได้ เช่น ยืนยัน 2FA ของลูกค้า */
export function isImpersonating(): boolean {
  return impersonating;
}

export type SwitchTenantResult =
  | { ok: true }
  | { ok: false; code: string }
  /** บริษัทปลายทางต้องผ่าน 2FA — ทำต่อที่หน้าเข้าสู่ระบบ (ขั้น 2FA เดิม) */
  | { ok: false; code: 'mfa_required'; mfa: MfaStep; enroll: boolean };

/**
 * P1-ST2-T07 สลับบริษัท (spec/01 PLT-030: token ต่อ tenant) — ขอ code ของบริษัทปลายทาง → แลก token ใหม่
 * (refresh cookie ใหม่ผูกบริษัทปลายทาง ทับ cookie เดิม — ไม่เพิกถอนก่อน: คำขออื่นที่กำลังต่ออายุจะไม่หลุดออกจากระบบกลางทาง;
 * refresh token เดิมไม่มีใครถือแล้ว หมดตามเวลาไม่ใช้งาน) · ผู้ฟัง `onTenantChange` ทิ้ง cache ของบริษัทเดิม
 */
export async function switchTenant(tenantId: string): Promise<SwitchTenantResult> {
  const token = await getAccessToken();
  if (!token || impersonating) return { ok: false, code: 'forbidden' };
  const { verifier, challenge } = await createPkce();
  const r = await raw.POST('/v1/auth/switch-tenant', {
    body: { tenantId, codeChallenge: challenge },
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!r.data) return { ok: false, code: problemCode(r.error) };
  if (r.data.kind === 'mfa' && r.data.mfaToken)
    return {
      ok: false,
      code: 'mfa_required',
      mfa: { mfaToken: r.data.mfaToken, verifier },
      enroll: r.data.purpose === 'enroll',
    };
  if (!r.data.code) return { ok: false, code: 'internal_error' };
  return exchange(r.data.code, verifier);
}
