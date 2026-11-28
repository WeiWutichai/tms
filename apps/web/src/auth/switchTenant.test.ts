import { beforeEach, describe, expect, it, vi } from 'vitest';

/** P1-ST2-T07 สลับบริษัทฝั่งเว็บ: code ของบริษัทปลายทาง → token ใหม่ · token เปลี่ยน `tid` → แจ้ง onTenantChange (ทิ้งข้อมูลบริษัทเดิม) */
const POST = vi.fn();
vi.mock('@tms/contracts', () => ({
  createTmsClient: () => ({ POST, GET: vi.fn(), use: vi.fn() }),
}));

const b64 = (o: unknown) =>
  btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const jwt = (tid: string) => `${b64({ alg: 'HS256' })}.${b64({ tid, exp: 9_999_999_999 })}.sig`;
const ok = (data: unknown) => ({ data, response: new Response(null, { status: 200 }) });
const fail = (code: string, status = 404) => ({
  error: { code },
  response: new Response(null, { status }),
});

type Opts = { body?: Record<string, unknown>; headers?: Record<string, string> };

describe('switchTenant + onTenantChange', () => {
  beforeEach(() => {
    vi.resetModules();
    POST.mockReset();
  });

  it('สลับสำเร็จ: ส่ง token เดิม → แลก code → token ใหม่ของบริษัท B และแจ้งผู้ฟัง', async () => {
    const s = await import('./session');
    POST.mockImplementation(async (path: string, o: Opts = {}) => {
      if (path === '/v1/auth/login') return ok({ code: 'c1', expiresIn: 60 });
      if (path === '/v1/oauth/token')
        return ok({ accessToken: jwt(o.body?.code === 'c1' ? 'A' : 'B'), expiresIn: 900 });
      if (path === '/v1/auth/switch-tenant') return ok({ kind: 'code', code: 'c2' });
      return fail('not_found');
    });
    expect((await s.login('a@x.co.th', 'pw')).ok).toBe(true);
    const changed = vi.fn();
    s.onTenantChange(changed);
    expect(await s.switchTenant('ten_b')).toEqual({ ok: true });
    expect(changed).toHaveBeenCalledTimes(1);
    const sw = POST.mock.calls.find((c) => c[0] === '/v1/auth/switch-tenant')!;
    expect((sw[1] as Opts).headers).toEqual({ Authorization: `Bearer ${jwt('A')}` });
    expect((sw[1] as Opts).body).toMatchObject({ tenantId: 'ten_b' });
    expect(await s.getAccessToken()).toBe(jwt('B'));
  });

  it('บริษัทปลายทางบังคับ 2FA → คืน mfa (ยังไม่เปลี่ยน token) · ไม่ใช่สมาชิก → code ของ problem', async () => {
    const s = await import('./session');
    POST.mockImplementation(async (path: string) => {
      if (path === '/v1/auth/login') return ok({ code: 'c1', expiresIn: 60 });
      if (path === '/v1/oauth/token') return ok({ accessToken: jwt('A'), expiresIn: 900 });
      return ok({ kind: 'mfa', mfaToken: 'm1', purpose: 'enroll' });
    });
    await s.login('a@x.co.th', 'pw');
    const changed = vi.fn();
    s.onTenantChange(changed);
    expect(await s.switchTenant('ten_b')).toMatchObject({
      ok: false,
      code: 'mfa_required',
      enroll: true,
      mfa: { mfaToken: 'm1' },
    });
    expect(changed).not.toHaveBeenCalled();
    POST.mockImplementation(async () => fail('not_found'));
    expect(await s.switchTenant('ten_c')).toEqual({ ok: false, code: 'not_found' });
    expect(await s.getAccessToken()).toBe(jwt('A'));
  });

  it('B2: token เปลี่ยนบริษัทตอนไม่มีผู้ฟัง (หน้าเข้าสู่ระบบ/2FA) → แจ้งทันทีที่ AppShell สมัครฟัง', async () => {
    const s = await import('./session');
    let n = 0;
    POST.mockImplementation(async (path: string) => {
      if (path === '/v1/auth/login') return ok({ code: `c${++n}`, expiresIn: 60 });
      if (path === '/v1/oauth/token')
        return ok({ accessToken: jwt(n === 1 ? 'A' : 'B'), expiresIn: 900 });
      return fail('not_found');
    });
    await s.login('a@x.co.th', 'pw'); // จอ = A
    await s.login('a@x.co.th', 'pw', 'ten_b'); // หน้า login (ไม่มีผู้ฟัง) → token B
    const changed = vi.fn();
    s.onTenantChange(changed);
    expect(changed).toHaveBeenCalledTimes(1);
    const again = vi.fn();
    s.onTenantChange(again); // แจ้งแล้ว — ไม่ซ้ำ
    expect(again).not.toHaveBeenCalled();
  });

  it('S1: ต่ออายุแล้วได้ token ของบริษัทอื่น (แท็บอื่นสลับ) → คำขอที่รออยู่ไม่ถูกส่งด้วยบริษัทใหม่ (TenantChangedError)', async () => {
    const s = await import('./session');
    POST.mockImplementation(async (path: string, o: Opts = {}) => {
      if (path === '/v1/auth/login') return ok({ code: 'c1', expiresIn: 60 });
      if (path === '/v1/oauth/token')
        return o.body?.grantType === 'refresh_token'
          ? ok({ accessToken: jwt('B'), expiresIn: 900 })
          : ok({ accessToken: jwt('A'), expiresIn: 30 }); // ใกล้หมด → ครั้งถัดไปต่ออายุ
      return fail('not_found');
    });
    await s.login('a@x.co.th', 'pw');
    await expect(s.getRequestToken()).rejects.toBeInstanceOf(s.TenantChangedError);
    // ผู้ฟัง (AppShell) รับรู้แล้วโหลดใหม่ → คำขอถัดไปใช้บริษัทใหม่ได้
    const changed = vi.fn();
    s.onTenantChange(changed);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(await s.getRequestToken()).toBe(jwt('B'));
  });

  it('B2: แอปมีผู้ฟังถาวร (api.ts) → token เปลี่ยนบริษัทที่หน้าเข้าสู่ระบบ/2FA แล้ว cache ของบริษัทเดิมถูกล้างทันที', async () => {
    const s = await import('./session');
    const { queryClient } = await import('../api');
    POST.mockImplementation(async (path: string, o: Opts = {}) => {
      if (path === '/v1/auth/login') return ok({ code: 'c1', expiresIn: 60 });
      if (path === '/v1/oauth/token')
        return ok({ accessToken: jwt(o.body?.code === 'c1' ? 'A' : 'B'), expiresIn: 900 });
      return fail('not_found');
    });
    await s.login('a@x.co.th', 'pw');
    queryClient.setQueryData(['me'], { tenant: { name: 'บริษัทเดิม' } });
    await s.loginWithCode('c2', 'v'.repeat(43)); // หลัง 2FA ของบริษัทปลายทาง
    await new Promise((r) => setTimeout(r, 0));
    expect(queryClient.getQueryData(['me'])).toBeUndefined();
  });
});
