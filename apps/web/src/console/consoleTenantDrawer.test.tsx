import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { queryClient } from '../api';
import { I18nProvider } from '../i18n';

/**
 * P1-ST4-T02 drawer ลูกค้า 8 แท็บ (ต้นแบบ Console `ten`) + การกระทำของทีมงาน
 * เกณฑ์ตรวจรับ: support → ปุ่ม "เปลี่ยนแพ็กเกจ" ไม่แสดง · สองคนแก้พร้อมกัน → "ข้อมูลถูกเปลี่ยนโดย …" ·
 * ทุกการกระทำส่ง If-Match (version) + เหตุผล ≥ 10 ตัว
 */
type Call = {
  method: string;
  path: string;
  opts?: { params?: unknown; body?: unknown; headers?: Record<string, string> };
};
const calls: Call[] = [];
let role = 'SUPER_ADMIN';
let conflict = false;
const ok = (data: unknown) =>
  Promise.resolve({ data, response: new Response(null, { status: 200 }) });

let detail: Record<string, unknown>;
let listRows: Record<string, unknown>[] = [];
let activateFailOnce = false;
const base = () => ({
  id: 'ten_1',
  name: 'ขนส่งดี',
  status: 'active',
  planCode: 'std',
  vehicleQuota: 30,
  users: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  version: 7,
  isInternal: false,
  trialEndsAt: null,
  currentPeriodEnd: '2026-12-01T00:00:00+07:00',
  manualSuspension: false,
  statusChangedAt: null,
  statusReason: null,
  pastDueSince: null,
  dataPurgeAt: null,
  statusHistory: [],
  members: [],
  activeVehicles: 12,
  taxId: '0105551234567',
  salesOwner: { id: 'stf_s', name: 'วรวุฒิ' },
  outstanding: '1234.50',
  mrr: '17700.00',
  subscription: {
    planCode: 'std',
    planVersion: 2,
    planVersionEffectiveFrom: '2026-10-01T00:00:00+07:00',
    pricePerVehicleMonthly: '590.00',
    billingCycle: 'monthly',
    status: 'active',
    committedVehicles: null,
    cancelAtPeriodEnd: false,
    nextPlanCode: null,
    nextPlanVersion: null,
  },
  discount: null,
  apiDisabled: false,
  rateLimitProfile: null,
});

vi.mock('./session', async (orig) => {
  const real = await orig<typeof import('./session')>();
  const handle = (method: string) => (path: string, opts?: Call['opts']) => {
    calls.push({ method, path, opts });
    if (path === '/v1/platform/auth/me') return ok({ role, name: 'ทีม', email: 's@i.th' });
    if (path === '/v1/platform/tenants') return ok(listRows);
    if (path === '/v1/platform/tenants/{id}' && method === 'GET') return ok(detail);
    if (path === '/v1/platform/team')
      return ok([
        { id: 'stf_o', name: 'กิตติ', role: 'SUPER_ADMIN', status: 'active' },
        { id: 'stf_s', name: 'วรวุฒิ', role: 'BILLING', status: 'active' },
      ]);
    if (path === '/v1/platform/features')
      return ok([
        { key: 'core', nameTh: 'พื้นฐาน', nameEn: 'Core', type: 'boolean', isBasic: true },
        { key: 'report', nameTh: 'รายงาน', nameEn: 'Reports', type: 'boolean', isBasic: false },
      ]);
    if (path === '/v1/platform/tenants/{id}/entitlement-overrides')
      return ok([
        {
          featureKey: 'report',
          featureName: 'รายงาน',
          mode: 'grant',
          limit: null,
          reason: 'ทดลองฟีเจอร์รายงานให้ลูกค้า',
          approvedBy: 'u',
          approvedByName: 'กิตติ',
          expiresAt: null,
          expired: false,
          createdAt: '2026-11-04T00:00:00Z',
        },
      ]);
    if (path === '/v1/platform/tenants/{id}/entitlement-override-requests' && method === 'GET')
      return ok([
        {
          id: 'ovq_1',
          featureKey: 'report',
          featureName: 'รายงาน',
          action: 'remove',
          mode: null,
          limit: null,
          expiresAt: null,
          reason: 'ลูกค้าไม่ใช้แล้ว ขอลบ',
          status: 'pending',
          requestedBy: { id: 'stf_p', name: 'มาลี' },
          approver: { id: 'stf_o', name: 'กิตติ' },
          decidedBy: null,
          decidedAt: null,
          decisionReason: null,
          createdAt: '2026-11-05T00:00:00Z',
        },
      ]);
    if (path === '/v1/platform/audit-logs')
      return ok({
        data: [
          {
            id: 'a1',
            at: '2026-11-04T03:24:00Z',
            staff: { id: 'stf_o', name: 'กิตติ', role: 'SUPER_ADMIN' },
            onBehalfOf: null,
            action: 'platform.trial_extended',
            tenant: { id: 'ten_1', name: 'ขนส่งดี' },
            entityType: 'tenant',
            entityId: null,
            before: null,
            after: null,
            reason: 'ลูกค้าขอเวลาทดสอบเพิ่ม',
            ip: null,
            impersonationSessionId: null,
          },
        ],
        nextCursor: null,
        hasMore: false,
      });
    if (path === '/v1/platform/api-usage') return ok({ rows: [] });
    if (path === '/v1/platform/tenants/{id}/activate' && activateFailOnce) {
      activateFailOnce = false;
      return Promise.resolve({
        error: { code: 'internal_error', status: 500, title: '', type: '' },
        response: new Response(null, { status: 500 }),
      });
    }
    if (path === '/v1/platform/tenants/{id}/service-until')
      return ok({
        tenantId: 'ten_1',
        serviceUntil: '2027-02-28',
        effectiveServiceUntil: '2027-02-28',
        serviceExpired: false,
        status: 'trialing',
        effect: 'none',
        version: 9,
      });
    // P1-ST4-T04 แท็บ Subscription: add-on / คูปองของลูกค้า
    if (
      method === 'GET' &&
      (path === '/v1/platform/tenants/{id}/add-ons' || path === '/v1/platform/tenants/{id}/coupons')
    )
      return ok([]);
    if (conflict && method !== 'GET')
      return Promise.resolve({
        error: {
          code: 'precondition_failed',
          status: 412,
          changedBy: 'ศิริพร',
          title: '',
          type: '',
        },
        response: new Response(null, { status: 412 }),
      });
    return ok({ ...detail, version: 8 });
  };
  return {
    ...real,
    consoleApi: {
      GET: handle('GET'),
      POST: handle('POST'),
      PUT: handle('PUT'),
      PATCH: handle('PATCH'),
    },
    useStaff: () => ({ data: { id: 'stf_me', role, name: 'ทีม', email: 's@i.th' } }),
  };
});

const { TenantsPage } = await import('./Tenants');

function mount() {
  queryClient.clear();
  return render(
    <QueryClientProvider client={queryClient}>
      <I18nProvider lang="th">
        <MemoryRouter initialEntries={['/console/tenants/ten_1']}>
          <Routes>
            <Route path="/console/tenants/:id" element={<TenantsPage />} />
          </Routes>
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}
const REASON = 'ลูกค้าขอผ่านทีมขาย ticket 77';
async function reasonAndOk(dlg: HTMLElement, ok: string) {
  fireEvent.change(within(dlg).getByLabelText('เหตุผล'), { target: { value: REASON } });
  fireEvent.click(within(dlg).getByRole('button', { name: ok }));
}

describe('Console drawer ลูกค้า 8 แท็บ (P1-ST4-T02)', () => {
  // fixture ตั้งรอบบิลสิ้นสุด 1 ธ.ค. 2569 และวันทดลอง/วันใช้งานได้ถึงรอบ พ.ย.–ธ.ค. 2569 — ตรึงวันที่ให้อยู่กลางรอบ
  // (คอมโพเนนต์เทียบกับ Date.now() ถูกต้องแล้ว · test เดิมล้มเมื่อเวลาจริงข้าม 1 ธ.ค.) · ตรึงเฉพาะ Date ให้ waitFor ยังเดินได้
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-15T03:00:00Z') });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  beforeEach(() => {
    calls.length = 0;
    role = 'SUPER_ADMIN';
    conflict = false;
    detail = base();
    listRows = [];
    activateFailOnce = false;
  });

  it('8 แท็บตามต้นแบบ + ภาพรวม: เลขผู้เสียภาษี / MRR / ยอดค้าง / Sales ผู้ดูแล + แถบค้างชำระ', async () => {
    mount();
    const drawer = await screen.findByRole('dialog', { name: 'ขนส่งดี' });
    const tabs = within(drawer).getAllByRole('tab');
    expect(tabs.map((x) => x.textContent)).toEqual([
      'ภาพรวม',
      'Subscription',
      'การใช้งาน',
      'ผู้ใช้',
      'สิทธิ์พิเศษ',
      'ใบแจ้งหนี้',
      'API / AI',
      'log',
    ]);
    expect(await screen.findByText('0105551234567')).toBeTruthy();
    expect(screen.getByText('฿17,700.00')).toBeTruthy();
    expect(screen.getByText('฿1,234.50')).toBeTruthy();
    expect(screen.getByText('ค้างชำระ ฿1,234.50')).toBeTruthy();
    expect(screen.getByText('วรวุฒิ')).toBeTruthy();
    expect(screen.getByText('Growth · รถ active 12 คัน · 1 ผู้ใช้')).toBeTruthy();
    for (const b of ['เปลี่ยนแพ็กเกจ', 'ให้ส่วนลด', 'ปิด API · rate limit', 'แก้ข้อมูลภายใน'])
      expect(screen.getAllByRole('button', { name: b }).length).toBeGreaterThan(0);
  });

  it('P1-ST3-T05 ป้าย "รอชำระงวดแรก" เมื่อ firstPaymentPending · ไม่มีเมื่อ false', async () => {
    detail = { ...base(), firstPaymentPending: true, planSelectedAt: '2026-11-10T03:00:00.000Z' };
    const v = mount();
    await screen.findByRole('dialog', { name: 'ขนส่งดี' });
    expect(await screen.findByTestId('con-first-payment')).toHaveTextContent('รอชำระงวดแรก');
    v.unmount();
    detail = base();
    mount();
    await screen.findByRole('dialog', { name: 'ขนส่งดี' });
    expect(screen.queryByTestId('con-first-payment')).toBeNull();
  });

  it('support อ่านอย่างเดียว (docs/04 A6): ไม่มีปุ่มการกระทำ · owner ขยายทดลองใช้ +7/+14/+30', async () => {
    role = 'SUPPORT';
    detail = { ...base(), status: 'trialing', trialEndsAt: '2026-11-25T00:00:00+07:00' };
    mount();
    await screen.findByText('0105551234567');
    for (const b of [
      'เปลี่ยนแพ็กเกจ',
      'ให้ส่วนลด',
      'ขยายทดลองใช้',
      'ปิด API · rate limit',
      'แก้ข้อมูลภายใน',
      'ระงับบัญชี',
    ])
      expect(screen.queryByRole('button', { name: b })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'สิทธิ์พิเศษ' }));
    await screen.findByText('รายงาน = เปิด');
    expect(screen.queryByRole('button', { name: 'เพิ่มสิทธิ์พิเศษ' })).toBeNull();
  });

  it('owner ขยายทดลองใช้: +7/+14/+30 วัน ส่ง If-Match', async () => {
    detail = { ...base(), status: 'trialing', trialEndsAt: '2026-11-25T00:00:00+07:00' };
    mount();
    await screen.findByText('0105551234567');
    fireEvent.click(screen.getByRole('button', { name: 'ขยายทดลองใช้' }));
    const dlg = await screen.findByRole('dialog', { name: /ขยายทดลองใช้ · ขนส่งดี/ });
    const sel = within(dlg).getByLabelText('ขยายเพิ่ม (วัน)') as HTMLSelectElement;
    expect([...sel.options].map((o) => o.textContent)).toEqual(['+7 วัน', '+14 วัน', '+30 วัน']);
    fireEvent.change(sel, { target: { value: '14' } });
    await reasonAndOk(dlg, 'ขยายทดลองใช้');
    await waitFor(() =>
      expect(
        calls.find((c) => c.path === '/v1/platform/tenants/{id}/trial/extend')?.opts,
      ).toMatchObject({
        params: { path: { id: 'ten_1' } },
        headers: { 'If-Match': '"7"' },
        body: { days: 14, reason: REASON },
      }),
    );
  });

  it('เปลี่ยนแพ็กเกจ "รอบบิลถัดไป" ส่ง If-Match · คนอื่นแก้ก่อน → "ข้อมูลถูกเปลี่ยนโดย …"', async () => {
    role = 'BILLING';
    mount();
    await screen.findByText('0105551234567');
    fireEvent.click(screen.getAllByRole('button', { name: 'เปลี่ยนแพ็กเกจ' })[0]!);
    const dlg = await screen.findByRole('dialog', { name: /เปลี่ยนแพ็กเกจ · ขนส่งดี/ });
    fireEvent.change(within(dlg).getByLabelText('แพ็กเกจ'), { target: { value: 'biz' } });
    fireEvent.change(within(dlg).getByLabelText('มีผล'), { target: { value: 'next_period' } });
    conflict = true;
    await reasonAndOk(dlg, 'เปลี่ยนแพ็กเกจ');
    expect(
      await within(dlg).findByText(
        'ข้อมูลถูกเปลี่ยนโดย ศิริพร — โหลดข้อมูลล่าสุดแล้ว กรุณาตรวจอีกครั้ง',
      ),
    ).toBeTruthy();
    expect(calls.find((c) => c.path === '/v1/platform/tenants/{id}/plan')?.opts).toMatchObject({
      headers: { 'If-Match': '"7"' },
      body: { planCode: 'biz', effective: 'next_period', reason: REASON },
    });
  });

  it('ให้ส่วนลด (owner): เกิน 50% กดไม่ได้ · 15% ส่งได้ · billing ไม่มีปุ่ม', async () => {
    mount();
    await screen.findByText('0105551234567');
    fireEvent.click(screen.getByRole('button', { name: 'ให้ส่วนลด' }));
    const dlg = await screen.findByRole('dialog', { name: /ให้ส่วนลด · ขนส่งดี/ });
    fireEvent.change(within(dlg).getByLabelText('ส่วนลด (%)'), { target: { value: '55' } });
    fireEvent.change(within(dlg).getByLabelText('เหตุผล'), { target: { value: REASON } });
    expect(within(dlg).getByText('ส่วนลดต้องมากกว่า 0 และไม่เกิน 50%')).toBeTruthy();
    expect(
      (within(dlg).getByRole('button', { name: 'ให้ส่วนลด' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.change(within(dlg).getByLabelText('ส่วนลด (%)'), { target: { value: '15' } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'ให้ส่วนลด' }));
    await waitFor(() =>
      expect(
        calls.find((c) => c.path === '/v1/platform/tenants/{id}/discount')?.opts,
      ).toMatchObject({
        body: { percent: '15', months: 3, reason: REASON },
        headers: { 'If-Match': '"7"' },
      }),
    );
  });

  it('สิทธิ์พิเศษ: billing ส่งคำขอพร้อมผู้อนุมัติ (owner) · ไม่มีปุ่มอนุมัติ', async () => {
    role = 'BILLING';
    mount();
    fireEvent.click(await screen.findByRole('tab', { name: 'สิทธิ์พิเศษ' }));
    expect(await screen.findByText('รายงาน = เปิด')).toBeTruthy();
    expect(screen.getByText('ทดลองฟีเจอร์รายงานให้ลูกค้า · อนุมัติโดย กิตติ')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'อนุมัติ' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'เพิ่มสิทธิ์พิเศษ' }));
    const dlg = await screen.findByRole('dialog', { name: /เพิ่มสิทธิ์พิเศษ · ขนส่งดี/ });
    const feat = within(dlg).getByLabelText('Feature / limit') as HTMLSelectElement;
    expect([...feat.options].map((o) => o.value)).toEqual(['report']); // ฟีเจอร์พื้นฐานตั้งไม่ได้
    await waitFor(() =>
      expect(
        [...(within(dlg).getByLabelText('ผู้อนุมัติ') as HTMLSelectElement).options].map(
          (o) => o.textContent,
        ),
      ).toEqual(['กิตติ (owner)']),
    );
    fireEvent.change(within(dlg).getByLabelText('ค่าใหม่'), { target: { value: 'ปิด' } });
    await reasonAndOk(dlg, 'ส่งขออนุมัติ');
    await waitFor(() =>
      expect(
        calls.find(
          (c) =>
            c.method === 'POST' &&
            c.path === '/v1/platform/tenants/{id}/entitlement-override-requests',
        )?.opts,
      ).toMatchObject({
        body: {
          featureKey: 'report',
          action: 'set',
          mode: 'revoke',
          approverId: 'stf_o',
          reason: REASON,
        },
      }),
    );
  });

  it('owner: อนุมัติคำขอ → POST approve พร้อม If-Match · แท็บ log แสดง audit ของลูกค้า', async () => {
    mount();
    fireEvent.click(await screen.findByRole('tab', { name: 'สิทธิ์พิเศษ' }));
    expect(await screen.findByText('รายงาน · ลบ')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'อนุมัติ' }));
    const dlg = await screen.findByRole('dialog', { name: /อนุมัติสิทธิ์พิเศษ · รายงาน/ });
    await reasonAndOk(dlg, 'อนุมัติ');
    await waitFor(() =>
      expect(calls.find((c) => c.path.endsWith('/{requestId}/approve'))?.opts).toMatchObject({
        params: { path: { id: 'ten_1', requestId: 'ovq_1' } },
        headers: { 'If-Match': '"7"' },
      }),
    );
    fireEvent.click(screen.getByRole('tab', { name: 'log' }));
    expect(await screen.findByText('ขยายทดลองใช้')).toBeTruthy();
    expect(screen.getByText(/ลูกค้าขอเวลาทดสอบเพิ่ม/)).toBeTruthy();
    expect(calls.find((c) => c.path === '/v1/platform/audit-logs')?.opts).toMatchObject({
      params: { query: { tenantId: 'ten_1' } },
    });
  });

  it('Subscription + API / AI: kv ตามต้นแบบ (ส่วน AI ไม่แสดง — นอกเฟส)', async () => {
    mount();
    fireEvent.click(await screen.findByRole('tab', { name: 'Subscription' }));
    expect(await screen.findByText('฿590.00 / รถ / เดือน')).toBeTruthy();
    expect(screen.getByText('Growth (v2 · 1 ต.ค. 2569)')).toBeTruthy();
    expect(screen.getByText('รายเดือน · วันที่ 1')).toBeTruthy();
    expect(screen.getByText('โอนตรงถึง Innovera (นอกระบบ)')).toBeTruthy();
    expect(screen.getByText('ยังไม่ได้ซื้อ add-on')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'API / AI' }));
    expect(await screen.findByText('Open API (REST)')).toBeTruthy();
    expect(screen.queryByText(/AI credit/)).toBeNull();
    expect(screen.getByRole('button', { name: 'ปรับ rate limit' })).toBeTruthy();
  });

  describe('P1-ST3-T09 ใช้งานได้ถึง (PO 29 พ.ย. 2569)', () => {
    it('รายการ: คอลัมน์ "วันต่ออายุ" = วันใช้งานได้ถึง (หมดอายุสีแดง) · Subscription kv "ใช้งานได้ถึง"', async () => {
      listRows = [
        { ...base(), serviceUntil: '2026-12-31', serviceExpired: false },
        {
          ...base(),
          id: 'ten_2',
          name: 'ขนส่งช้า',
          serviceUntil: '2026-11-01',
          serviceExpired: true,
        },
      ];
      detail = {
        ...base(),
        serviceUntil: '2026-12-31',
        serviceUntilSet: '2026-12-31',
        serviceExpired: false,
      };
      mount();
      expect(await screen.findByRole('columnheader', { name: 'วันต่ออายุ' })).toBeTruthy();
      const cells = await screen.findAllByTestId('con-ten-renew');
      expect(cells.map((c) => c.textContent)).toEqual(['31 ธ.ค. 2569', '1 พ.ย. 2569']);
      expect(cells[1]!.style.color).toBe('rgb(179, 50, 42)');
      fireEvent.click(await screen.findByRole('tab', { name: 'Subscription' }));
      expect(await screen.findByText('ใช้งานได้ถึง')).toBeTruthy();
      expect(screen.getAllByText('31 ธ.ค. 2569').length).toBeGreaterThan(1);
    });

    it('billing ตั้งวัน: เลือกวันที่ + เหตุผล → PUT service-until พร้อม If-Match · support ไม่มีปุ่ม', async () => {
      role = 'BILLING';
      detail = { ...base(), serviceUntil: null, serviceUntilSet: null, serviceExpired: false };
      mount();
      await screen.findByText('0105551234567');
      fireEvent.click(screen.getByRole('button', { name: 'ตั้งวันใช้งานได้ถึง' }));
      const dlg = await screen.findByRole('dialog', { name: /ตั้งวันใช้งานได้ถึง · ขนส่งดี/ });
      const date = within(dlg).getByLabelText('ใช้งานได้ถึงวันที่') as HTMLInputElement;
      expect(date.type).toBe('date');
      fireEvent.change(date, { target: { value: '2027-01-31' } });
      await reasonAndOk(dlg, 'บันทึก');
      await waitFor(() =>
        expect(
          calls.find((c) => c.path === '/v1/platform/tenants/{id}/service-until')?.opts,
        ).toMatchObject({
          params: { path: { id: 'ten_1' } },
          headers: { 'If-Match': '"7"' },
          body: { serviceUntil: '2027-01-31', reason: REASON },
        }),
      );
    });

    it('หมดอายุแล้ว: ภาพรวมบอก "หมดอายุแล้ว" · ไม่มีปุ่ม "บันทึกว่าชำระแล้ว" (ต่อวันเท่านั้น) · ล้างวันส่ง null', async () => {
      detail = {
        ...base(),
        status: 'suspended',
        serviceUntil: '2026-11-01',
        serviceUntilSet: '2026-11-01',
        serviceExpired: true,
      };
      mount();
      expect(await screen.findByText('1 พ.ย. 2569 · หมดอายุแล้ว')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'เปิดใช้งาน (ชำระแล้ว)' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'ตั้งวันใช้งานได้ถึง' }));
      const dlg = await screen.findByRole('dialog', { name: /ตั้งวันใช้งานได้ถึง/ });
      expect(within(dlg).getByText(/หมดวันใช้งานได้ถึงแล้ว/)).toBeTruthy();
      fireEvent.change(within(dlg).getByLabelText('วันใช้งานได้ถึง'), {
        target: { value: 'clear' },
      });
      expect(within(dlg).queryByLabelText('ใช้งานได้ถึงวันที่')).toBeNull();
      await reasonAndOk(dlg, 'บันทึก');
      await waitFor(() =>
        expect(
          calls.find((c) => c.path === '/v1/platform/tenants/{id}/service-until')?.opts?.body,
        ).toEqual({ serviceUntil: null, reason: REASON }),
      );
    });

    it('review: ยังไม่เปลี่ยนค่า = ปุ่มบันทึกกดไม่ได้ (ไม่มีข้อความแดง) · แสดงวันที่แบบไทย · หมดอายุไม่มีปุ่มปลดระงับ', async () => {
      detail = {
        ...base(),
        status: 'suspended',
        manualSuspension: true,
        serviceUntil: '2026-11-01',
        serviceUntilSet: '2026-11-01',
        serviceExpired: true,
      };
      mount();
      await screen.findByText('0105551234567');
      expect(screen.queryByRole('button', { name: 'ปลดระงับ' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'ตั้งวันใช้งานได้ถึง' }));
      const dlg = await screen.findByRole('dialog', { name: /ตั้งวันใช้งานได้ถึง/ });
      fireEvent.change(within(dlg).getByLabelText('เหตุผล'), { target: { value: REASON } });
      expect(within(dlg).getByRole('button', { name: 'บันทึก' })).toBeDisabled();
      expect(within(dlg).queryByText('ยังไม่ได้เปลี่ยนค่า')).toBeNull();
      fireEvent.change(within(dlg).getByLabelText('ใช้งานได้ถึงวันที่'), {
        target: { value: '2027-01-31' },
      });
      expect(within(dlg).getByText(/31 ม\.ค\. 2570/)).toBeTruthy();
      expect(within(dlg).getByRole('button', { name: 'บันทึก' })).toBeEnabled();
    });

    it('review: "เปิดใช้งาน (ชำระแล้ว)" ระหว่างทดลองที่ยังไม่ตั้งวัน → ต้องเลือกวัน · PUT service-until ก่อน แล้ว activate', async () => {
      detail = {
        ...base(),
        status: 'trialing',
        trialEndsAt: '2026-12-10T00:00:00+07:00',
        serviceUntil: '2026-12-10',
        serviceUntilSet: null,
        serviceExpired: false,
      };
      mount();
      await screen.findByText('0105551234567');
      fireEvent.click(screen.getByRole('button', { name: 'เปิดใช้งาน (ชำระแล้ว)' }));
      const dlg = await screen.findByRole('dialog', { name: 'เปิดใช้งาน · ขนส่งดี' });
      fireEvent.change(within(dlg).getByLabelText('เหตุผล'), { target: { value: REASON } });
      const ok = within(dlg).getByRole('button', { name: 'เปิดใช้งาน (ชำระแล้ว)' });
      expect(ok).toBeDisabled();
      fireEvent.change(within(dlg).getByLabelText('ใช้งานได้ถึงวันที่'), {
        target: { value: '2027-02-28' },
      });
      fireEvent.click(ok);
      await waitFor(() =>
        expect(calls.find((c) => c.path === '/v1/platform/tenants/{id}/activate')).toBeTruthy(),
      );
      const i = calls.findIndex((c) => c.path === '/v1/platform/tenants/{id}/service-until');
      const j = calls.findIndex((c) => c.path === '/v1/platform/tenants/{id}/activate');
      expect(i).toBeGreaterThanOrEqual(0);
      expect(i).toBeLessThan(j);
      expect(calls[i]!.opts?.body).toEqual({ serviceUntil: '2027-02-28', reason: REASON });
    });

    it('re-review: ตั้งวันสำเร็จแต่เปิดใช้งานล้ม → ลองใหม่ไม่ตั้งวันซ้ำ และส่ง version ใหม่', async () => {
      activateFailOnce = true;
      detail = {
        ...base(),
        status: 'trialing',
        trialEndsAt: '2026-12-10T00:00:00+07:00',
        serviceUntil: '2026-12-10',
        serviceUntilSet: null,
        serviceExpired: false,
      };
      mount();
      await screen.findByText('0105551234567');
      fireEvent.click(screen.getByRole('button', { name: 'เปิดใช้งาน (ชำระแล้ว)' }));
      const dlg = await screen.findByRole('dialog', { name: 'เปิดใช้งาน · ขนส่งดี' });
      fireEvent.change(within(dlg).getByLabelText('เหตุผล'), { target: { value: REASON } });
      fireEvent.change(within(dlg).getByLabelText('ใช้งานได้ถึงวันที่'), {
        target: { value: '2027-02-28' },
      });
      const ok = within(dlg).getByRole('button', { name: 'เปิดใช้งาน (ชำระแล้ว)' });
      fireEvent.click(ok);
      await waitFor(() => expect(within(dlg).getByRole('alert')).toBeTruthy());
      await waitFor(() => expect(ok).toBeEnabled());
      fireEvent.click(ok);
      await waitFor(() =>
        expect(calls.filter((c) => c.path === '/v1/platform/tenants/{id}/activate').length).toBe(2),
      );
      expect(calls.filter((c) => c.path === '/v1/platform/tenants/{id}/service-until').length).toBe(
        1,
      );
      expect(
        calls.filter((c) => c.path === '/v1/platform/tenants/{id}/activate')[1]!.opts?.headers,
      ).toEqual({ 'If-Match': '"9"' });
    });

    it('review: ขยายทดลองใช้เมื่อตั้งวันใช้งานได้ถึงแล้ว → บอกว่าการเข้าระบบใช้วันนั้น', async () => {
      detail = {
        ...base(),
        status: 'trialing',
        trialEndsAt: '2026-11-25T00:00:00+07:00',
        serviceUntil: '2027-01-31',
        serviceUntilSet: '2027-01-31',
      };
      mount();
      await screen.findByText('0105551234567');
      fireEvent.click(screen.getByRole('button', { name: 'ขยายทดลองใช้' }));
      const dlg = await screen.findByRole('dialog', { name: /ขยายทดลองใช้/ });
      expect(within(dlg).getByText(/การเข้าระบบใช้วันนั้น/)).toBeTruthy();
    });

    it('support: ไม่มีปุ่มตั้งวันใช้งานได้ถึง', async () => {
      role = 'SUPPORT';
      mount();
      await screen.findByText('0105551234567');
      expect(screen.queryByRole('button', { name: 'ตั้งวันใช้งานได้ถึง' })).toBeNull();
    });
  });
});
