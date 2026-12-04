import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n';

/**
 * P1-ST3-T03 หน้า "แพ็กเกจและการเรียกเก็บเงิน" (ต้นแบบ TMS v4 `is.billing`)
 * เกณฑ์ตรวจรับ: แพ็กเกจ 20 คัน ใช้ 12 → แถบ 12/20 + drawer 12 ทะเบียน · ไม่มี billing.view → ไม่เห็นเมนู (API 403 — billing-account.test.ts)
 */
const ok = (data: unknown, headers: Record<string, string> = {}) =>
  Promise.resolve({ data, response: new Response(null, { status: 200, headers }) });

const SUMMARY = {
  status: 'trialing',
  plan: {
    code: 'start',
    name: 'Starter',
    version: 1,
    effectiveFrom: '2026-10-01T00:00:00.000Z',
    pricePerVehicleMonthly: '350.00',
    minimumMonthly: '2500.00',
    isContactSales: false,
    keptPrice: false,
    currentVersion: 1,
    currentPricePerVehicleMonthly: '350.00',
  },
  billingCycle: 'monthly',
  committedVehicles: null,
  trialEndsAt: '2026-12-10T00:00:00.000Z',
  trialDaysLeft: 12,
  currentPeriodEnd: '2026-12-10T00:00:00.000Z',
  cancelAtPeriodEnd: false,
  pendingPlan: null,
  planSelected: false,
  serviceUntil: '2026-12-10',
  serviceUntilSet: false,
  serviceDaysLeft: 12,
  serviceWarnDays: 7,
  usage: {
    period: '2026-11',
    activeVehicles: 12,
    ownVehicles: 10,
    subcontractVehicles: 2,
    vehicleLimit: 20,
    podStorageGb: 1.25,
    connectors: 0,
    connectorEnabled: false,
    connectorLimit: 0,
    apiCalls: 0,
    apiEnabled: false,
    apiRateLimit: null,
    driverAppEnabled: false,
    activeDrivers: 0,
  },
  estimate: {
    priced: true,
    billableVehicles: '12.00',
    vehicleCharge: '4200.00',
    minimumMonthly: '2500.00',
    minimumApplied: false,
    annualPrepaid: null,
    addons: '0.00',
    discounts: '0.00',
    subtotal: '4200.00',
    vatEstimate: '294.00',
    totalEstimate: '4494.00',
  },
  modules: [
    {
      key: 'so',
      category: 'ปฏิบัติการ',
      nameTh: 'ใบสั่งขนส่ง (SO) / ใบส่งของ (DO)',
      nameEn: null,
      type: 'boolean',
      state: 'included',
      limit: null,
      planName: null,
    },
    {
      key: 'report',
      category: 'รายงานและลูกค้า',
      nameTh: 'รายงาน',
      nameEn: null,
      type: 'boolean',
      state: 'locked',
      limit: null,
      planName: 'Growth',
    },
    {
      key: 'portal',
      category: 'รายงานและลูกค้า',
      nameTh: 'Customer portal',
      nameEn: null,
      type: 'boolean',
      comingSoon: true,
      state: 'included',
      limit: null,
      planName: null,
    },
    {
      key: 'webhook',
      category: 'เชื่อมต่อ',
      nameTh: 'Webhook (endpoint)',
      nameEn: null,
      type: 'limit',
      state: 'grant',
      limit: 3,
      planName: null,
    },
    {
      key: 'conn',
      category: 'บัญชี',
      nameTh: 'เชื่อมโปรแกรมบัญชี (connector)',
      nameEn: null,
      type: 'limit',
      state: 'addon_available',
      limit: null,
      planName: null,
    },
  ],
  paymentMethods: ['transfer'],
  canManage: true,
};
const DOCS = {
  data: [
    {
      id: 'pinv_1',
      number: 'INV-2611-0001',
      period: '2026-10',
      description: null,
      issueDate: '2026-11-01',
      dueDate: '2026-11-08',
      subtotal: '4200.00',
      vatAmount: '294.00',
      total: '4494.00',
      paidAmount: '0.00',
      status: 'open',
      overdue: true,
      hasPdf: true,
    },
    {
      id: 'pinv_2',
      number: 'INV-2610-0001',
      period: '2026-09',
      description: 'Onboarding มีคนช่วย',
      issueDate: '2026-10-01',
      dueDate: '2026-10-08',
      subtotal: '15000.00',
      vatAmount: '1050.00',
      total: '16050.00',
      paidAmount: '16050.00',
      status: 'paid',
      overdue: false,
      hasPdf: false,
    },
  ],
};
const CONTACT = {
  name: 'บริษัท ศรีไทยขนส่ง จำกัด',
  taxId: '0105561234567',
  branchCode: '00000',
  address: '99 ถ.สุขุมวิท',
  emails: ['owner@example.co.th'],
  isDefault: true,
  updatedAt: null,
};
const ROWS = Array.from({ length: 12 }, (_, i) => ({
  plate: `70-${1000 + i}`,
  plateMissing: false,
  subcontract: i >= 10,
  vehicleType: 'หกล้อ',
  carrierName: i >= 10 ? 'รถร่วม ก' : null,
  trips: 3,
  firstTripId: `trp_${i}`,
  firstTripNo: `TRP-2611-${String(i + 1).padStart(4, '0')}`,
  firstCountedAt: '2026-11-05T03:00:00.000Z',
  adjusted: false,
}));

let summary: Record<string, unknown> = SUMMARY;
let contact: Record<string, unknown> = CONTACT;
let contactEtag = '"0"';
const GET = vi.fn((p: string) => {
  if (p === '/v1/billing/summary') return ok(summary);
  if (p === '/v1/billing/invoices') return ok(DOCS);
  if (p === '/v1/billing/contact') return ok(contact, { etag: contactEtag });
  if (p === '/v1/usage/active-vehicles')
    return ok({
      period: '2026-11',
      status: 'open',
      finalizedAt: null,
      activeVehicles: 12,
      own: 10,
      subcontract: 2,
      limit: 20,
      data: ROWS,
    });
  return ok({ data: [] });
});
const PUT = vi.fn((_p: string, _o: unknown) =>
  ok({ ...CONTACT, isDefault: false }, { etag: '"1"' }),
);
vi.mock('../../api', async (orig) => ({
  ...(await orig<typeof import('../../api')>()),
  api: { GET: (p: string) => GET(p), PUT: (p: string, o: unknown) => PUT(p, o) },
}));

const { BillingAccountPage, usageTone } = await import('./BillingAccountPage');
const { Sidebar } = await import('../../shell/Sidebar');

const mount = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <I18nProvider lang="th">
        <MemoryRouter>
          <BillingAccountPage />
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );

describe('หน้าแพ็กเกจและการเรียกเก็บเงิน (P1-ST3-T03)', () => {
  beforeEach(() => {
    summary = SUMMARY;
    contact = CONTACT;
    contactEtag = '"0"';
    GET.mockClear();
    PUT.mockClear();
  });

  it('การ์ดแพ็กเกจ: ชื่อ ราคาตามเวอร์ชัน รอบบิล ทดลองใช้เหลือ X วัน ประมาณการ · ป้ายสถานะ', async () => {
    mount();
    expect(await screen.findByText('Starter')).toBeInTheDocument();
    expect(screen.getByText('฿350 / รถ / เดือน')).toBeInTheDocument();
    expect(screen.getByTestId('bla-status')).toHaveTextContent('ทดลองใช้');
    expect(screen.getByTestId('bla-ver')).toHaveTextContent('เวอร์ชันราคา v1 · 1 ต.ค. 2569');
    expect(screen.getByText('รายเดือน · ตัดรอบวันที่ 1')).toBeInTheDocument();
    expect(screen.getByTestId('bla-renew')).toHaveTextContent(
      'ใช้งานได้ถึง 10 ธ.ค. 2569 · ทดลองใช้เหลือ 12 วัน',
    );
    expect(screen.getByText('ประมาณการเดือนนี้ (12 คัน × ฿350 ก่อน VAT)')).toBeInTheDocument();
    expect(screen.getByTestId('bla-est')).toHaveTextContent('฿4,200.00');
    // เปลี่ยนแพ็กเกจ/ยกเลิก = P1-ST3-T05 (PlanDialogs.test.tsx) · Add-on/ชำระเงิน ยังไม่เปิด — แสดงตามต้นแบบแต่กดไม่ได้
    const acts = screen.getByTestId('bla-actions');
    expect(within(acts).getByText('เปลี่ยนแพ็กเกจ')).toBeEnabled();
    expect(within(acts).getByText('ยกเลิกเมื่อครบรอบ')).toBeEnabled();
    const addon = within(acts).getByText('ซื้อ Add-on');
    expect(addon).toBeDisabled();
    expect(addon).toHaveAttribute('title', 'ยังไม่เปิดใช้ในเฟสนี้');
    expect(within(acts).queryByText('ชำระเงิน')).toBeNull(); // trial ไม่มีปุ่มชำระเงิน
  });

  it('ราคาเดิม (grandfathered): บอกราคาใหม่สำหรับลูกค้าใหม่', async () => {
    summary = {
      ...SUMMARY,
      status: 'active',
      // ไม่มีวันใช้งานได้ถึง (tenant เดิม — ไม่จำกัด) → ช่องต่ออายุตามรอบบิล
      serviceUntil: null,
      serviceDaysLeft: null,
      plan: {
        ...SUMMARY.plan,
        keptPrice: true,
        currentVersion: 2,
        currentPricePerVehicleMonthly: '390.00',
      },
    };
    mount();
    expect(await screen.findByTestId('bla-ver')).toHaveTextContent(
      'คงราคาเดิม (ราคาใหม่สำหรับลูกค้าใหม่ ฿390 · v2)',
    );
    expect(screen.getByTestId('bla-renew')).toHaveTextContent('ต่ออายุ 10 ธ.ค. 2569');
  });

  it('แพ็กเกจ 20 คัน ใช้ 12 → แถบ 12/20 คัน (60%) · คลิก → drawer ทะเบียน 12 รายการ', async () => {
    mount();
    const row = await screen.findByTestId('bla-use-veh');
    expect(row).toHaveTextContent('รถ active เดือนนี้12 / 20 คัน');
    expect(screen.getByTestId('bla-use-veh-bar')).toHaveStyle({
      width: '60%',
      background: '#2257C4',
    });
    fireEvent.click(within(row).getByRole('button', { name: 'รถ active เดือนนี้' }));
    const dlg = await screen.findByRole('dialog');
    expect(dlg).toHaveTextContent('รถ active พ.ย. 2569');
    await waitFor(() => expect(within(dlg).getByTestId('usage-list').children).toHaveLength(12));
    expect(screen.getByTestId('bla-use-conn')).toHaveTextContent(
      'แพ็กเกจนี้ส่งออกไฟล์ให้นักบัญชีได้',
    );
    expect(screen.getByTestId('bla-use-api')).toHaveTextContent('ไม่รวมในแพ็กเกจนี้');
  });

  it('P2-ST2-T07 แถวคนขับ active (แอปคนขับ) เฉพาะบริษัทที่มี add-on', async () => {
    mount();
    await screen.findByTestId('bla-use-veh');
    expect(screen.queryByTestId('bla-use-drv')).toBeNull();
    cleanup();
    summary = { ...SUMMARY, usage: { ...SUMMARY.usage, driverAppEnabled: true, activeDrivers: 7 } };
    mount();
    const row = await screen.findByTestId('bla-use-drv');
    expect(row).toHaveTextContent('คนขับ active (แอปคนขับ)7 คน');
    expect(row).toHaveTextContent('ค่า add-on คิดตามจำนวนนี้');
  });

  it('สีแถบตาม spec/01 §8: < 80% สีหลัก · 80–99% รอ · ≥ 100% ผิดพลาด', () => {
    expect(usageTone(79)).toBe('#2257C4');
    expect(usageTone(80)).toBe('#8F5500');
    expect(usageTone(99)).toBe('#8F5500');
    expect(usageTone(100)).toBe('#B3322A');
  });

  it('ตารางโมดูล ✓ / 🔒 ในแพ็กเกจ X + ดูรายละเอียด / สิทธิ์พิเศษ / ซื้อเพิ่มได้', async () => {
    mount();
    expect(await screen.findByTestId('bla-mod-so')).toHaveTextContent('มี');
    const rep = screen.getByTestId('bla-mod-report');
    expect(rep).toHaveTextContent('ในแพ็กเกจ Growth');
    expect(within(rep).getByRole('button', { name: 'ดูรายละเอียด' })).toBeEnabled();
    expect(screen.getByTestId('bla-mod-webhook')).toHaveTextContent('สิทธิ์พิเศษ');
    const conn = screen.getByTestId('bla-mod-conn');
    expect(conn).toHaveTextContent('ซื้อเพิ่มได้');
    expect(within(conn).getByRole('button', { name: 'ซื้อเพิ่ม' })).toBeDisabled();
  });

  it('PLAN §11 ข้อ 2: โมดูลที่ยังไม่มีจริง (comingSoon) → ป้าย "เร็ว ๆ นี้" · สถานะสิทธิ์คงเดิม · โมดูลอื่นไม่มีป้าย', async () => {
    mount();
    const portal = await screen.findByTestId('bla-mod-portal');
    expect(within(portal).getByTestId('bla-mod-soon-portal')).toHaveTextContent('เร็ว ๆ นี้');
    expect(portal).toHaveTextContent('มี');
    expect(screen.queryByTestId('bla-mod-soon-so')).toBeNull();
    expect(screen.queryByTestId('bla-mod-soon-report')).toBeNull();
  });

  it('วิธีชำระแสดงเฉพาะช่องทางที่เปิด (R-04: โอน + แนบสลิป)', async () => {
    mount();
    expect(await screen.findByTestId('bla-pm-transfer')).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByTestId('bla-pm-card')).toBeNull();
    expect(screen.queryByTestId('bla-pm-promptpay')).toBeNull();
  });

  it('เอกสารจากผู้ให้บริการระบบ: เลขที่ รายการ ยอด สถานะ PDF (ไม่มีไฟล์ = ปุ่มปิด)', async () => {
    mount();
    expect(await screen.findByText('เอกสารจากผู้ให้บริการระบบ')).toBeInTheDocument();
    const rows = await screen.findAllByTestId('bla-doc');
    expect(rows[0]).toHaveTextContent(
      'INV-2611-0001ค่าบริการ TMS ต.ค. 25691 พ.ย. 25694,494.00เกินกำหนดชำระ',
    );
    expect(rows[1]).toHaveTextContent('Onboarding มีคนช่วย');
    expect(rows[1]).toHaveTextContent('ชำระแล้ว');
    expect(within(rows[0]!).getByRole('button', { name: 'ดาวน์โหลด PDF' })).toBeEnabled();
    expect(within(rows[1]!).getByRole('button', { name: 'ดาวน์โหลด PDF' })).toBeDisabled();
  });

  it('ข้อมูลผู้ซื้อ: ค่าเริ่ม · แก้ไข (billing.manage) → PUT พร้อม If-Match', async () => {
    mount();
    const ct = await screen.findByTestId('bla-ct');
    expect(ct).toHaveTextContent('สำนักงานใหญ่');
    expect(ct).toHaveTextContent('ค่าเริ่มจากข้อมูลบริษัท');
    fireEvent.click(screen.getByTestId('bla-ct-edit'));
    const dlg = await screen.findByRole('dialog');
    fireEvent.change(within(dlg).getByLabelText(/^อีเมลรับเอกสาร/), {
      target: { value: 'a@x.co, b@x.co' },
    });
    fireEvent.click(within(dlg).getByRole('button', { name: 'บันทึก' }));
    await waitFor(() => expect(PUT).toHaveBeenCalled());
    const [path, opts] = PUT.mock.calls[0]!;
    expect(path).toBe('/v1/billing/contact');
    expect(opts).toMatchObject({
      body: { emails: ['a@x.co', 'b@x.co'], branchCode: '00000' },
      headers: { 'If-Match': '"0"' },
    });
    expect(await screen.findByRole('status')).toHaveTextContent('บันทึกข้อมูลผู้ซื้อแล้ว');
  });

  it('412 ข้อมูลผู้ซื้อถูกแก้โดยผู้อื่น → ฟอร์มแสดงข้อมูลล่าสุด (ทิ้งค่าที่พิมพ์) + บันทึกครั้งถัดไปใช้ ETag ใหม่', async () => {
    PUT.mockImplementationOnce(() => {
      // คนอื่นบันทึกไปแล้ว
      contact = { ...CONTACT, name: 'ชื่อที่ผู้อื่นแก้', isDefault: false };
      contactEtag = '"1"';
      return Promise.resolve({
        data: undefined,
        error: { code: 'precondition_failed', status: 412, title: '', type: '' },
        response: new Response(null, { status: 412 }),
      } as never);
    });
    mount();
    await screen.findByTestId('bla-ct');
    fireEvent.click(screen.getByTestId('bla-ct-edit'));
    const dlg = await screen.findByRole('dialog');
    const name = within(dlg).getByLabelText('ชื่อผู้ซื้อ') as HTMLInputElement;
    fireEvent.change(name, { target: { value: 'ค่าที่ฉันพิมพ์' } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'บันทึก' }));
    expect(await within(dlg).findByRole('alert')).toHaveTextContent(
      'ข้อมูลถูกแก้ไขโดยผู้อื่น — แสดงข้อมูลล่าสุดแล้ว',
    );
    await waitFor(() => expect(name.value).toBe('ชื่อที่ผู้อื่นแก้'));
    fireEvent.click(within(dlg).getByRole('button', { name: 'บันทึก' }));
    await waitFor(() => expect(PUT).toHaveBeenCalledTimes(2));
    expect(PUT.mock.calls[1]![1]).toMatchObject({
      body: { name: 'ชื่อที่ผู้อื่นแก้' },
      headers: { 'If-Match': '"1"' },
    });
  });

  it('รอยืนยันตัวตน = ข้อความทดลองใช้ · วันสุดท้ายของทดลองใช้ = "หมดวันนี้"', async () => {
    summary = { ...SUMMARY, status: 'pending_verification', trialDaysLeft: null };
    const a = mount();
    expect(await screen.findByTestId('bla-renew')).toHaveTextContent('ใช้งานได้ถึง 10 ธ.ค. 2569');
    expect(screen.getByTestId('bla-renew')).not.toHaveTextContent('ต่ออายุ');
    a.unmount();
    summary = { ...SUMMARY, trialDaysLeft: 0 };
    mount();
    expect(await screen.findByTestId('bla-renew')).toHaveTextContent(
      'ใช้งานได้ถึง 10 ธ.ค. 2569 · ทดลองใช้หมดวันนี้',
    );
  });

  it('P1-ST3-T09 ทีมงานตั้งวันใช้งานได้ถึง → "ใช้งานได้ถึง {วันที่}" (เหลือ ≤ 7 วันบอกจำนวน) · ค้างชำระไม่มีปุ่ม "ชำระเงิน"', async () => {
    summary = {
      ...SUMMARY,
      status: 'active',
      trialDaysLeft: null,
      serviceUntil: '2027-03-31',
      serviceUntilSet: true,
      serviceDaysLeft: 120,
    };
    const a = mount();
    expect(await screen.findByTestId('bla-renew')).toHaveTextContent('ใช้งานได้ถึง 31 มี.ค. 2570');
    expect(screen.getByTestId('bla-renew')).not.toHaveTextContent('เหลือ');
    a.unmount();
    summary = {
      ...SUMMARY,
      status: 'past_due',
      trialDaysLeft: null,
      serviceUntil: '2026-12-03',
      serviceUntilSet: true,
      serviceDaysLeft: 5,
    };
    mount();
    expect(await screen.findByTestId('bla-renew')).toHaveTextContent(
      'ใช้งานได้ถึง 3 ธ.ค. 2569 · เหลือ 5 วัน',
    );
    expect(within(screen.getByTestId('bla-actions')).queryByText('ชำระเงิน')).toBeNull();
  });

  it('ระหว่างโหลดแสดงโครงการ์ด (skeleton)', () => {
    GET.mockImplementationOnce(() => new Promise(() => {}) as never);
    mount();
    expect(screen.getByTestId('bla-loading')).toHaveAttribute('aria-busy', 'true');
  });

  it('ผู้ใช้ billing.view อย่างเดียว: ไม่มีปุ่มจัดการและไม่มีปุ่มแก้ข้อมูลผู้ซื้อ', async () => {
    summary = { ...SUMMARY, canManage: false };
    mount();
    await screen.findByTestId('bla-ct');
    expect(screen.queryByTestId('bla-actions')).toBeNull();
    expect(screen.queryByTestId('bla-ct-edit')).toBeNull();
  });
});

describe('เมนู "แพ็กเกจและการเรียกเก็บเงิน" ตามสิทธิ์ billing.view', () => {
  const side = (scopes: string[]) =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <I18nProvider lang="th">
          <MemoryRouter initialEntries={['/billing']}>
            <Sidebar
              mini={false}
              onToggle={() => {}}
              tenantName="ศรีไทยขนส่ง"
              actor="ทดสอบ"
              scopes={scopes}
              features={[]}
              onLogout={() => {}}
            />
          </MemoryRouter>
        </I18nProvider>
      </QueryClientProvider>,
    );
  it('มี billing:read → เห็นเมนู · ไม่มี → ซ่อน', () => {
    const a = side(['billing:read']);
    expect(screen.getByTitle('แพ็กเกจและการเรียกเก็บเงิน')).toBeInTheDocument();
    a.unmount();
    side(['orders:read', 'settings:write']);
    expect(screen.queryByTitle('แพ็กเกจและการเรียกเก็บเงิน')).toBeNull();
  });
});
