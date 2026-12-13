import { describe, expect, it, vi } from 'vitest';

/**
 * review 12 ธ.ค. C-2: ต่ออายุ session ไม่ได้ชั่วคราว → คำขอล้มเป็น ApiError `internal_error` (503)
 * — ทุกหน้าแสดงผ่านทางข้อความเดิม ("ระบบขัดข้อง") ไม่ออกจากระบบ
 */
const captured: { getToken?: () => unknown } = {};
vi.mock('@tms/contracts', () => ({
  createTmsClient: (opts: { getToken: () => unknown }) => {
    captured.getToken = opts.getToken;
    return { use: vi.fn(), GET: vi.fn(), POST: vi.fn() };
  },
}));
const getRequestToken = vi.fn();
const drop = vi.fn();
vi.mock('./auth/session', () => ({
  dropAccessToken: () => drop(),
  getRequestToken: () => getRequestToken(),
  onTenantChange: () => () => undefined,
}));
const { ApiError } = await import('./api');
const { problemText } = await import('./features/master/problems');

describe('api: token ของคำขอ', () => {
  it('session_unavailable → ApiError internal_error 503 (ข้อความกลางเดิม) · ไม่ทิ้ง token', async () => {
    getRequestToken.mockRejectedValueOnce(new Error('session_unavailable'));
    const err = await Promise.resolve(captured.getToken!()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as InstanceType<typeof ApiError>).problem).toMatchObject({
      code: 'internal_error',
      status: 503,
    });
    expect(problemText(err, ((k: string) => `th:${k}`) as never)).toBe('th:problem.internal_error');
    expect(drop).not.toHaveBeenCalled();
  });

  it('error อื่น (เช่น เปลี่ยนบริษัท) ส่งต่อตามเดิม · ปกติคืน token', async () => {
    getRequestToken.mockRejectedValueOnce(new Error('tenant_changed'));
    await expect(Promise.resolve(captured.getToken!())).rejects.toThrow('tenant_changed');
    getRequestToken.mockResolvedValueOnce('tok');
    expect(await captured.getToken!()).toBe('tok');
  });
});
