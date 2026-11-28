import { beforeEach, describe, expect, it, vi } from 'vitest';

/** P1-ST2-T07 สลับบริษัทฝั่งเว็บ: code ของบริษัทปลายทาง → token ใหม่ · token เปลี่ยน `tid` → แจ้ง onTenantChange (ทิ้งข้อมูลบริษัทเดิม) */
const POST = vi.fn();
vi.mock('@tms/contracts', () => ({ createTmsClient: () => ({ POST, GET: vi.fn() }) }));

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
});
