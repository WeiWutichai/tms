import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n';
import { CompanyMenu } from './CompanyMenu';

/** P1-ST2-T07 เมนูบริษัทหัว sidebar — ต้นแบบ TMS v4 `vCo()` + `COS` (toast "สลับไปใช้งาน …") */
const ok = (data: unknown) => Promise.resolve({ data, response: { ok: true, status: 200 } });
const LIST = [
  {
    id: 'ten_a',
    name: 'บริษัท ศรีไทยขนส่ง จำกัด',
    branchLabel: 'สำนักงานใหญ่',
    status: 'trialing',
    planCode: 'std',
    planName: 'Growth',
    current: true,
  },
  {
    id: 'ten_b',
    name: 'บริษัท ศรีไทยโลจิสติกส์ จำกัด',
    branchLabel: 'สาขาที่ 00001',
    status: 'active',
    planCode: 'ent',
    planName: 'Enterprise',
    current: false,
  },
];
const GET = vi.fn((_p: string) => ok({ data: LIST }));
const POST = vi.fn((_p: string) => ok({ token: 'tok_resume_0123456789abcdefghij', session: {} }));
vi.mock('../api', async (orig) => ({
  ...(await orig<typeof import('../api')>()),
  api: { GET: (p: string) => GET(p), POST: (p: string) => POST(p) },
}));
const switchTenant = vi.fn();
vi.mock('../auth/session', async (orig) => ({
  ...(await orig<typeof import('../auth/session')>()),
  switchTenant: (id: string) => switchTenant(id),
  isImpersonating: () => false,
}));

function LoginProbe() {
  const loc = useLocation();
  return <div data-testid="login">หน้าเข้าสู่ระบบ{loc.search}</div>;
}

function show() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <I18nProvider lang="th">
        <MemoryRouter initialEntries={['/']}>
          <Routes>
            <Route path="/" element={<CompanyMenu tenantName="…" />} />
            <Route path="/login" element={<LoginProbe />} />
          </Routes>
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

describe('เมนูบริษัท (P1-ST2-T07)', () => {
  beforeEach(() => {
    GET.mockClear();
    POST.mockClear();
    switchTenant.mockReset();
    sessionStorage.clear();
  });

  it('หัวเมนู = ชื่อบริษัทปัจจุบัน + "TMS · {สาขา}" · เปิดแล้วเห็นบริษัทที่เป็นสมาชิก ป้ายสถานะ และ "สร้างบริษัทใหม่"', async () => {
    show();
    const btn = await screen.findByTitle('สลับบริษัท');
    await waitFor(() => expect(btn).toHaveTextContent('บริษัท ศรีไทยขนส่ง จำกัด'));
    expect(btn).toHaveTextContent('TMS · สำนักงานใหญ่');
    expect(GET).toHaveBeenCalledWith('/v1/me/tenants');
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(btn);
    const menu = screen.getByRole('menu');
    expect(menu).toHaveStyle({ width: '264px', borderRadius: '12px', left: '-48px' });
    expect(within(menu).getByText('บริษัทที่คุณเป็นสมาชิก')).toBeInTheDocument();
    const items = within(menu).getAllByRole('menuitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveStyle({ background: '#E9F0FA' });
    expect(items[0]).toHaveTextContent('สำนักงานใหญ่ · Growth');
    expect(items[0]).toHaveTextContent('ทดลองใช้');
    expect(items[1]).toHaveStyle({ background: 'transparent' });
    expect(items[1]).toHaveTextContent('สาขาที่ 00001 · Enterprise');
    expect(items[1]).toHaveTextContent('ใช้งาน');
    expect(within(menu).getByText('สร้างบริษัทใหม่')).toBeInTheDocument();
    // คลิกนอกเมนู = ปิด
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('เลือกบริษัทอื่น → token ใหม่ของบริษัทนั้น + toast "สลับไปใช้งาน …" · เลือกบริษัทปัจจุบัน = ปิดเมนูเฉย ๆ', async () => {
    switchTenant.mockResolvedValue({ ok: true });
    show();
    fireEvent.click(await screen.findByTitle('สลับบริษัท'));
    const items = await screen.findAllByRole('menuitem');
    fireEvent.click(items[0]!);
    expect(switchTenant).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(screen.getByTitle('สลับบริษัท'));
    fireEvent.click(screen.getAllByRole('menuitem')[1]!);
    await waitFor(() => expect(switchTenant).toHaveBeenCalledWith('ten_b'));
    expect(await screen.findByRole('status')).toHaveTextContent(
      'สลับไปใช้งาน บริษัท ศรีไทยโลจิสติกส์ จำกัด',
    );
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('บริษัทปลายทางบังคับ 2FA → ส่งต่อไปขั้น 2FA ที่หน้าเข้าสู่ระบบ · สลับไม่สำเร็จ → toast แจ้ง', async () => {
    switchTenant.mockResolvedValueOnce({ ok: false, code: 'not_found' });
    show();
    fireEvent.click(await screen.findByTitle('สลับบริษัท'));
    fireEvent.click((await screen.findAllByRole('menuitem'))[1]!);
    expect(await screen.findByRole('status')).toHaveTextContent('สลับบริษัทไม่สำเร็จ');

    switchTenant.mockResolvedValueOnce({
      ok: false,
      code: 'mfa_required',
      mfa: { mfaToken: 'mfa_1', verifier: 'v'.repeat(43) },
      enroll: false,
    });
    fireEvent.click(screen.getByTitle('สลับบริษัท'));
    fireEvent.click(screen.getAllByRole('menuitem')[1]!);
    expect(await screen.findByTestId('login')).toHaveTextContent('?from=switch');
    const h = JSON.parse(sessionStorage.getItem('tms.signupSignIn')!);
    expect(h.signIn).toEqual({ kind: 'mfa', mfaToken: 'mfa_1', purpose: 'verify' });
  });

  it('"สร้างบริษัทใหม่" → เริ่มการสมัครด้วยบัญชีเดิม แล้วเปิดหน้าสมัคร (แท็บใหม่) พร้อม token ทำต่อใน fragment', async () => {
    const tab = { location: { href: '' }, close: vi.fn() };
    const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    (tab as { opener?: unknown }).opener = window;
    show();
    fireEvent.click(await screen.findByTitle('สลับบริษัท'));
    fireEvent.click(screen.getByText('สร้างบริษัทใหม่'));
    expect(open).toHaveBeenCalledWith('', '_blank');
    await waitFor(() =>
      expect(tab.location.href).toBe('/signup#resume=tok_resume_0123456789abcdefghij'),
    );
    expect(POST).toHaveBeenCalledWith('/v1/me/tenants/signup');
    expect((tab as { opener?: unknown }).opener).toBeNull(); // noopener
    open.mockRestore();
  });

  it('รหัสผ่านของบริษัทปลายทางต่างกัน / ต้องตั้ง 2FA → ไปหน้าเข้าสู่ระบบพร้อมเหตุผล', async () => {
    switchTenant.mockResolvedValueOnce({ ok: false, code: 'switch_password_required' });
    show();
    fireEvent.click(await screen.findByTitle('สลับบริษัท'));
    fireEvent.click((await screen.findAllByRole('menuitem'))[1]!);
    expect(await screen.findByTestId('login')).toHaveTextContent(
      '?from=switch&reason=switch_password_required',
    );
  });
});
