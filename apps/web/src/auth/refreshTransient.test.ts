import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * review 12 ธ.ค. 2569 (C-2): ต่ออายุ token เงียบ ๆ ล้มชั่วคราว (เน็ตหลุด / 5xx / 429) → ไม่ออกจากระบบ ไม่เด้งหน้า
 * ออกจากระบบเฉพาะเมื่อ endpoint ตอบชัดเจน (400 หลังลองซ้ำ / 401 / 403)
 */
const POST = vi.fn();
vi.mock('@tms/contracts', () => ({
  createTmsClient: () => ({ POST, GET: vi.fn(), use: vi.fn() }),
}));

const b64 = (o: unknown) =>
  btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const jwt = (n: string) =>
  `${b64({ alg: 'HS256' })}.${b64({ tid: 'A', n, exp: 9_999_999_999 })}.sig`;
const ok = (data: unknown) => ({ data, response: new Response(null, { status: 200 }) });
const fail = (code: string, status: number) => ({
  error: { code },
  response: new Response(null, { status }),
});
type Opts = { body?: Record<string, unknown> };

describe('ต่ออายุ token: ล้มชั่วคราว ≠ ออกจากระบบ (C-2)', () => {
  /** ผลของ refresh ครั้งถัดไป (ตามลำดับ) — หมดแล้ว = สำเร็จ */
  let refreshResults: (() => unknown)[];
  let refreshCalls: number;

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-12T03:00:00Z'));
    POST.mockReset();
    refreshResults = [];
    refreshCalls = 0;
    POST.mockImplementation(async (path: string, o: Opts = {}) => {
      if (path === '/v1/auth/login') return ok({ code: 'c1', expiresIn: 60 });
      if (path === '/v1/oauth/token' && o.body?.grantType === 'authorization_code')
        return ok({ accessToken: jwt('first'), expiresIn: 900 });
      if (path === '/v1/oauth/token') {
        refreshCalls++;
        const next = refreshResults.shift();
        return next ? next() : ok({ accessToken: jwt('renewed'), expiresIn: 900 });
      }
      return fail('not_found', 404);
    });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** login แล้วเลื่อนเวลาไปจน token เหลือ < 60 วินาที (นาทีที่ 14+) หรือหมดอายุ */
  const signedIn = async (advanceMs: number) => {
    const s = await import('./session');
    expect((await s.login('a@x.co.th', 'pw')).ok).toBe(true);
    vi.setSystemTime(Date.now() + advanceMs);
    return s;
  };
  const netDown = () => {
    throw new TypeError('Failed to fetch');
  };

  it('เน็ตหลุดตอนต่ออายุ: ยังเข้าระบบอยู่ · token เดิมที่ยังไม่หมดอายุใช้ต่อได้ · ไม่ยิงซ้ำรัว ๆ · กลับมาแล้วต่ออายุได้', async () => {
    const s = await signedIn(14.5 * 60_000);
    refreshResults = [netDown, netDown, netDown, netDown];
    const p = s.getRequestToken();
    await vi.advanceTimersByTimeAsync(4000);
    expect(await p).toBe(jwt('first')); // เหลืออีก ~26 วินาที
    expect(refreshCalls).toBe(4); // ครั้งแรก + ลองซ้ำ 3
    expect(s.sessionStore.get()).toBe('in');
    // ระหว่างเว้นระยะ: ไม่เรียก endpoint ซ้ำ
    expect(await s.getRequestToken()).toBe(jwt('first'));
    expect(refreshCalls).toBe(4);
    // พ้นระยะเว้น → ลองใหม่ สำเร็จ
    await vi.advanceTimersByTimeAsync(2100);
    expect(await s.getRequestToken()).toBe(jwt('renewed'));
    expect(s.sessionStore.get()).toBe('in');
  });

  it('5xx / 429 จน token หมดอายุ: คำขอล้มด้วย SessionUnavailableError แต่ไม่ออกจากระบบ → API กลับมาแล้วใช้ต่อได้', async () => {
    const s = await signedIn(16 * 60_000); // token หมดอายุแล้ว
    refreshResults = [
      () => fail('internal_error', 503),
      () => fail('internal_error', 504),
      () => fail('internal_error', 502),
      () => fail('internal_error', 500),
    ];
    const p = s.getRequestToken();
    const caught = p.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(4000);
    expect(await caught).toBeInstanceOf(s.SessionUnavailableError);
    expect(s.sessionStore.get()).toBe('in');
    await vi.advanceTimersByTimeAsync(2100);
    expect(await s.getRequestToken()).toBe(jwt('renewed'));
  });

  it('429: ไม่ยิงซ้ำทันที · รอตาม Retry-After ก่อนลองรอบถัดไป · ไม่ออกจากระบบ', async () => {
    const s = await signedIn(16 * 60_000);
    refreshResults = [
      () => ({
        error: { code: 'rate_limited' },
        response: new Response(null, { status: 429, headers: { 'Retry-After': '60' } }),
      }),
    ];
    await expect(s.getRequestToken()).rejects.toBeInstanceOf(s.SessionUnavailableError);
    expect(refreshCalls).toBe(1); // ไม่มีลองซ้ำ 3 ครั้ง
    expect(s.sessionStore.get()).toBe('in');
    // ยังไม่ครบ 60 วินาที → ไม่เรียก endpoint
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(s.getRequestToken()).rejects.toBeInstanceOf(s.SessionUnavailableError);
    expect(refreshCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(await s.getRequestToken()).toBe(jwt('renewed'));
    expect(refreshCalls).toBe(2);
  });

  it('หน้าที่ไม่มี session (เข้าสู่ระบบ/สมัคร/ตั้งรหัสผ่าน) ตอน API ล่ม: คำขอยังส่งได้แบบไม่มี token (ไม่โยน error)', async () => {
    const s = await import('./session');
    refreshResults = Array.from({ length: 4 }, () => netDown);
    const p = s.getRequestToken();
    await vi.advanceTimersByTimeAsync(4000);
    expect(await p).toBeNull();
    expect(s.sessionStore.get()).toBe('unknown');
    // ระหว่างเว้นระยะก็เช่นกัน
    expect(await s.getRequestToken()).toBeNull();
  });

  it('คำตอบชัดเจน: 401 → ออกจากระบบทันที · 400 → ลองซ้ำ 3 ครั้งแล้วออก · 403 tenant_service_expired → ออก + แจ้งเหตุ', async () => {
    let s = await signedIn(16 * 60_000);
    refreshResults = [() => fail('unauthorized', 401)];
    expect(await s.getRequestToken()).toBeNull();
    expect(refreshCalls).toBe(1);
    expect(s.sessionStore.get()).toBe('out');

    vi.resetModules();
    refreshCalls = 0;
    s = await signedIn(16 * 60_000);
    refreshResults = Array.from({ length: 4 }, () => () => fail('invalid_grant', 400));
    const p = s.getRequestToken();
    await vi.advanceTimersByTimeAsync(4000);
    expect(await p).toBeNull();
    expect(refreshCalls).toBe(4);
    expect(s.sessionStore.get()).toBe('out');

    vi.resetModules();
    s = await signedIn(16 * 60_000);
    refreshResults = [() => fail('tenant_service_expired', 403)];
    expect(await s.getRequestToken()).toBeNull();
    expect(s.sessionStore.get()).toBe('out');
    expect(s.peekLoginNotice()).toBe('tenant_service_expired');
  });

  it('โหลดหน้าใหม่ตอน API ล่ม: สถานะยัง unknown (โครง shell) แล้วลองเองแบบเว้นระยะจนได้คำตอบ', async () => {
    const s = await import('./session');
    refreshResults = Array.from({ length: 8 }, () => netDown);
    const p = s.getAccessToken();
    await vi.advanceTimersByTimeAsync(4000);
    expect(await p).toBeNull();
    expect(s.sessionStore.get()).toBe('unknown');
    expect(refreshCalls).toBe(4);
    // รอบที่ 2 (หลัง 2 วินาที) ยังล่ม → รอบที่ 3 (หลังอีก 4 วินาที) สำเร็จ
    await vi.advanceTimersByTimeAsync(2000 + 3400);
    expect(refreshCalls).toBe(8);
    expect(s.sessionStore.get()).toBe('unknown');
    await vi.advanceTimersByTimeAsync(4100);
    expect(s.sessionStore.get()).toBe('in');
  });

  it('timer ลองใหม่ยิงเร็วกว่ากำหนดเล็กน้อย (นาฬิกาเลื่อน) ก็ยังลอง — ไม่ค้างที่โครง shell', async () => {
    const s = await import('./session');
    refreshResults = Array.from({ length: 4 }, () => netDown);
    const p = s.getAccessToken();
    await vi.advanceTimersByTimeAsync(4000);
    expect(await p).toBeNull();
    expect(refreshCalls).toBe(4);
    // นาฬิการะบบถอยหลัง 10 วินาที: ตอน timer (2 วินาที) ยิง Date.now() ยังน้อยกว่า nextAttemptAt
    vi.setSystemTime(Date.now() - 10_000);
    await vi.advanceTimersByTimeAsync(2100);
    expect(refreshCalls).toBe(5);
    expect(s.sessionStore.get()).toBe('in');
  });
});
