import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { queryClient } from '../api';
import { I18nProvider } from '../i18n';

/**
 * P1-ST4-T04 หน้า "Add-on และคูปอง" (ต้นแบบ Platform Console `add`) + rows Add-on/คูปองในแท็บ Subscription ของ drawer
 * เกณฑ์ตรวจรับ (ฝั่ง UI): คูปอง 25% โดย sales (BILLING) → แจ้ง "ส่งให้ owner อนุมัติ" · owner เห็นปุ่มอนุมัติ/ปฏิเสธ
 */
type Call = { method: string; path: string; opts?: { body?: unknown; headers?: unknown } };
const calls: Call[] = [];
let role = 'SUPER_ADMIN';
const ok = (data: unknown) =>
  Promise.resolve({ data, response: new Response(null, { status: 200 }) });

const ADDONS = [
  {
    id: 'adn_1',
    code: 'accounting_connector',
    nameTh: 'Connector บัญชีเพิ่ม',
    nameEn: null,
    unit: 'ต่อตัว / เดือน',
    billing: 'monthly',
    price: '2000.00',
    featureKey: 'conn_acct',
    featureName: 'เชื่อมโปรแกรมบัญชี',
    featureQuantity: 1,
    planCodes: ['std', 'biz', 'ent'],
    status: 'active',
    tenantsUsing: 4,
    version: 1,
    updatedAt: '2026-11-01T00:00:00Z',
  },
  {
    id: 'adn_2',
    code: 'accounting_connector_setup',
    nameTh: 'Setup connector บัญชี',
    nameEn: null,
    unit: 'ครั้งเดียว',
    billing: 'one_time',
    price: '5000.00',
    featureKey: null,
    featureName: null,
    featureQuantity: 1,
    planCodes: [],
    status: 'active',
    tenantsUsing: 0,
    version: 1,
    updatedAt: '2026-11-01T00:00:00Z',
  },
];
const COUPONS = [
  {
    id: 'cpn_1',
    code: 'FLEET20',
    kind: 'percent',
    value: '20.00',
    cycles: 3,
    expiresAt: '2026-12-31T16:59:59Z',
    maxUses: null,
    usedCount: 6,
    planCodes: ['std', 'biz', 'ent'],
    status: 'active',
    state: 'active',
    disableReason: null,
    version: 1,
    createdAt: '2026-11-01T00:00:00Z',
  },
  {
    id: 'cpn_2',
    code: 'EARLY25',
    kind: 'percent',
    value: '25.00',
    cycles: 12,
    expiresAt: null,
    maxUses: 30,
    usedCount: 21,
    planCodes: [],
    status: 'disabled',
    state: 'disabled',
    disableReason: 'หมดแคมเปญแล้ว',
    version: 2,
    createdAt: '2026-09-01T00:00:00Z',
  },
];
let tenantCoupons: unknown[] = [];

vi.mock('./session', async (orig) => {
  const real = await orig<typeof import('./session')>();
  const handle = (method: string) => (path: string, opts?: Call['opts']) => {
    calls.push({ method, path, opts });
    if (path === '/v1/platform/add-ons' && method === 'GET') return ok(ADDONS);
    if (path === '/v1/platform/coupons' && method === 'GET') return ok(COUPONS);
    if (path === '/v1/platform/tenants/{id}/add-ons' && method === 'GET')
      return ok([
        {
          id: 'sadn_1',
          addOnId: 'adn_1',
          code: 'accounting_connector',
          nameTh: 'Connector บัญชีเพิ่ม',
          unit: 'ต่อตัว / เดือน',
          billing: 'monthly',
          quantity: 1,
          priceSnapshot: '2000.00',
          amount: '2000.00',
          startAt: '2026-11-02T00:00:00Z',
          endAt: null,
          active: true,
          period: '2026-11',
          endable: true,
          reason: 'ลูกค้าใช้ PEAK เพิ่มอีกบริษัท',
          createdBy: { id: 'stf_s', name: 'วรวุฒิ' },
          endReason: null,
          meteredUnits: null,
        },
        {
          id: 'sadn_2',
          addOnId: 'adn_2',
          code: 'driver_app',
          nameTh: 'Driver app (ePOD บนมือถือ)',
          unit: 'ต่อคนขับ active / เดือน',
          billing: 'metered',
          quantity: 1,
          priceSnapshot: '80.00',
          amount: '560.00',
          meteredUnits: 7,
          startAt: '2026-11-02T00:00:00Z',
          endAt: null,
          active: true,
          period: '2026-11',
          endable: true,
          reason: 'เปิดแอปคนขับ',
          createdBy: { id: 'stf_s', name: 'วรวุฒิ' },
          endReason: null,
        },
      ]);
    if (path === '/v1/platform/tenants/{id}/coupons' && method === 'GET') return ok(tenantCoupons);
    if (path === '/v1/platform/tenants/{id}/coupons' && method === 'POST')
      return ok({
        id: 'scpn_9',
        code: 'EARLY25',
        status: role === 'BILLING' ? 'pending' : 'active',
      });
    return ok({});
  };
  return {
    ...real,
    consoleApi: { GET: handle('GET'), POST: handle('POST'), PATCH: handle('PATCH') },
    useStaff: () => ({ data: { id: 'stf_me', role, name: 'ทีม', email: 's@i.th' } }),
  };
});

const { AddOnsPage } = await import('./AddOns');
const { SubscriptionTab } = await import('./TenantDrawerTabs');

function mount(path = '/console/add-ons') {
  queryClient.clear();
  return render(
    <QueryClientProvider client={queryClient}>
      <I18nProvider lang="th">
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/console/add-ons" element={<AddOnsPage />} />
          </Routes>
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}
const REASON = 'ลูกค้าขอผ่านทีมขาย ticket 77';

describe('Add-on และคูปอง (P1-ST4-T04)', () => {
  beforeEach(() => {
    calls.length = 0;
    role = 'SUPER_ADMIN';
    tenantCoupons = [];
  });

  it('แท็บ Add-on: หัวข้อ/คอลัมน์ตามต้นแบบ · ราคาจากแคตตาล็อก · ลูกค้าที่ซื้อ · ขายในแพ็กเกจ', async () => {
    mount();
    expect(screen.getByRole('heading', { name: 'Add-on และคูปอง' })).toBeTruthy();
    expect(screen.getByText('ราคา add-on ดึงจากข้อมูลแพ็กเกจชุดเดียวกับหน้าราคา')).toBeTruthy();
    const row = (await screen.findByText('Connector บัญชีเพิ่ม')).closest('tr')!;
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Add-on',
      'หน่วย',
      'ราคา',
      'ลูกค้าที่ซื้อ',
      'ขายในแพ็กเกจ',
    ]);
    expect(row.textContent).toContain('฿2,000.00');
    expect(row.textContent).toContain('4 บริษัท');
    expect(row.textContent).toContain('Growth ขึ้นไป');
    expect(screen.getByText('Setup connector บัญชี').closest('tr')!.textContent).toContain(
      'ทุกแพ็กเกจ',
    );
    expect(screen.getAllByRole('tab').map((x) => x.textContent)).toEqual(['Add-on2', 'คูปอง2']);
    expect(screen.getByRole('button', { name: 'เพิ่ม Add-on' })).toBeTruthy();
  });

  it('แท็บคูปอง: สิทธิประโยชน์ · เงื่อนไข · ใช้แล้ว · สถานะ · ไม่ใช่ owner กดสร้าง → "เฉพาะ owner"', async () => {
    role = 'BILLING';
    mount('/console/add-ons?tab=cp');
    const row = (await screen.findByText('FLEET20')).closest('tr')!;
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'รหัส',
      'สิทธิประโยชน์',
      'เงื่อนไข',
      'ใช้แล้ว',
      'สถานะ',
    ]);
    expect(row.textContent).toContain('ลด 20% 3 เดือน');
    expect(row.textContent).toContain('แพ็กเกจ Growth ขึ้นไป · ใช้ได้ถึง 31 ธ.ค. 2569');
    expect(row.textContent).toContain('6 ครั้ง');
    expect(row.textContent).toContain('ใช้งาน');
    expect(screen.getByText('EARLY25').closest('tr')!.textContent).toContain('ยกเลิก');
    fireEvent.click(screen.getByRole('button', { name: 'สร้างคูปอง' }));
    expect(await screen.findByRole('status')).toHaveProperty('textContent', 'เฉพาะ owner');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('owner สร้างคูปอง → POST /v1/platform/coupons + เหตุผล', async () => {
    mount('/console/add-ons?tab=cp');
    await screen.findByText('FLEET20');
    fireEvent.click(screen.getByRole('button', { name: 'สร้างคูปอง' }));
    const dlg = await screen.findByRole('dialog', { name: 'สร้างคูปอง' });
    fireEvent.change(within(dlg).getByLabelText('รหัสคูปอง'), { target: { value: 'early25' } });
    fireEvent.change(within(dlg).getByLabelText('ค่า'), { target: { value: '25' } });
    fireEvent.change(within(dlg).getByLabelText('จำนวนรอบบิลที่มีผล (เดือน)'), {
      target: { value: '3' },
    });
    fireEvent.change(within(dlg).getByLabelText('เหตุผล'), { target: { value: REASON } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'บันทึก' }));
    await waitFor(() =>
      expect(
        calls.find((c) => c.method === 'POST' && c.path === '/v1/platform/coupons'),
      ).toBeTruthy(),
    );
    expect(
      calls.find((c) => c.path === '/v1/platform/coupons' && c.method === 'POST')!.opts!.body,
    ).toEqual({
      code: 'EARLY25',
      kind: 'percent',
      value: '25',
      cycles: 3,
      planCodes: [],
      reason: REASON,
    });
  });

  it('drawer Subscription: rows Add-on (ราคา snapshot) · sales ใช้คูปอง 25% → "ส่งให้ owner อนุมัติ" · ไม่มีปุ่มอนุมัติ', async () => {
    role = 'BILLING';
    const toasts: string[] = [];
    queryClient.clear();
    render(
      <QueryClientProvider client={queryClient}>
        <I18nProvider lang="th">
          <SubscriptionTab
            x={{ id: 'ten_1', name: 'ขนส่งดี', version: 7, subscription: null } as never}
            onToast={(m) => toasts.push(m)}
          />
        </I18nProvider>
      </QueryClientProvider>,
    );
    const row = (await screen.findByText('Connector บัญชีเพิ่ม')).parentElement!.parentElement!;
    expect(row.textContent).toContain('฿2,000.00');
    // P2-ST2-T07 add-on นับตามการใช้จริง: ยอด = ราคา × คนขับ active เดือนนี้
    const drv = screen.getByText('Driver app (ePOD บนมือถือ)').parentElement!.parentElement!;
    expect(drv.textContent).toContain('ต่อคนขับ active / เดือน · เดือนนี้ 7 คน');
    expect(drv.textContent).toContain('฿560.00');
    fireEvent.click(screen.getByRole('button', { name: 'ใช้คูปอง' }));
    const dlg = await screen.findByRole('dialog', { name: 'ใช้คูปอง · ขนส่งดี' });
    fireEvent.change(within(dlg).getByLabelText('รหัสคูปอง'), { target: { value: 'early25' } });
    fireEvent.change(within(dlg).getByLabelText('เหตุผล'), { target: { value: REASON } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'ใช้คูปอง' }));
    await waitFor(() => expect(toasts).toEqual(['ส่งคูปอง EARLY25 ให้ owner อนุมัติแล้ว']));
    const post = calls.find(
      (c) => c.method === 'POST' && c.path === '/v1/platform/tenants/{id}/coupons',
    )!;
    expect(post.opts!.body).toEqual({ code: 'EARLY25', reason: REASON });
    expect(post.opts!.headers).toEqual({ 'If-Match': '"7"' });
    expect(screen.queryByRole('button', { name: 'อนุมัติ' })).toBeNull();
  });

  it('owner เห็นคูปองที่รออนุมัติพร้อมปุ่มอนุมัติ/ปฏิเสธ', async () => {
    tenantCoupons = [
      {
        id: 'scpn_1',
        couponId: 'cpn_2',
        code: 'EARLY25',
        kind: 'percent',
        value: '25.00',
        cycles: 3,
        fromPeriod: null,
        toPeriod: null,
        status: 'pending',
        reason: 'ลูกค้ารายใหญ่ ขอส่วนลดพิเศษ',
        requestedBy: { id: 'stf_s', name: 'วรวุฒิ' },
        decidedBy: null,
        decidedAt: null,
        decisionReason: null,
        endReason: null,
        createdAt: '2026-11-05T00:00:00Z',
      },
    ];
    queryClient.clear();
    render(
      <QueryClientProvider client={queryClient}>
        <I18nProvider lang="th">
          <SubscriptionTab
            x={{ id: 'ten_1', name: 'ขนส่งดี', version: 7, subscription: null } as never}
            onToast={() => undefined}
          />
        </I18nProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('EARLY25 · ลด 25% 3 เดือน')).toBeTruthy();
    expect(screen.getByText('รอ owner อนุมัติ')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'อนุมัติ' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'ปฏิเสธ' })).toBeTruthy();
  });

  it('owner แก้คูปอง + ยกเลิกในกล่องเดียว → PATCH (เฉพาะช่องที่เปลี่ยน) แล้วค่อย disable', async () => {
    mount('/console/add-ons?tab=cp');
    fireEvent.click((await screen.findByText('FLEET20')).closest('tr')!);
    const dlg = await screen.findByRole('dialog', { name: 'แก้ไขคูปอง · FLEET20' });
    fireEvent.change(within(dlg).getByLabelText('ใช้ได้สูงสุด (ครั้ง)'), {
      target: { value: '50' },
    });
    fireEvent.change(within(dlg).getByLabelText('สถานะ'), { target: { value: '1' } });
    fireEvent.change(within(dlg).getByLabelText('เหตุผล'), { target: { value: REASON } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'บันทึก' }));
    await waitFor(() =>
      expect(calls.some((c) => c.path === '/v1/platform/coupons/{id}/disable')).toBe(true),
    );
    const w = calls.filter((c) => c.method !== 'GET');
    expect(w.map((c) => c.path)).toEqual([
      '/v1/platform/coupons/{id}',
      '/v1/platform/coupons/{id}/disable',
    ]);
    expect(w[0]!.opts!.body).toEqual({ reason: REASON, maxUses: 50 });
  });
});
