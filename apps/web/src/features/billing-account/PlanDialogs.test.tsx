import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n';

/**
 * P1-ST3-T05 dialog เปลี่ยนแพ็กเกจ / ยกเลิก (ต้นแบบ TMS v4 `vBl` m=plan / m=cancel)
 * เกณฑ์ตรวจรับ: อัปเกรดวันที่ 16 ของเดือน 30 วัน → dialog แสดง 15/30 ต่อแพ็กเกจ (API: apps/api/test/plan-change.test.ts)
 */
const ok = (data: unknown) =>
  Promise.resolve({ data, response: new Response(null, { status: 200 }) });

const share = (planCode: string, planName: string, monthly: string, amount: string) => ({
  planCode,
  planName,
  days: 15,
  daysInMonth: 30,
  monthly,
  amount,
});
const opt = (o: Record<string, unknown>) => ({
  pricePerVehicleMonthly: '350.00',
  minimumMonthly: '2500.00',
  vehicleMin: 1,
  vehicleMax: 15,
  isContactSales: false,
  isCurrent: false,
  isFirst: false,
  addedFeatures: [],
  addedFeaturesComingSoon: [],
  direction: 'upgrade',
  effective: 'immediate',
  effectiveAt: '2026-11-16T03:00:00.000Z',
  monthlyEstimate: null,
  proration: null,
  lostFeatures: [],
  overQuota: [],
  ...o,
});
const OPTIONS = {
  currentPlanCode: 'std',
  status: 'active',
  billingCycle: 'monthly',
  trial: false,
  planSelected: false,
  billableVehicles: '12',
  blockedReason: null,
  pendingPlan: null,
  periodEnd: '2026-11-30T17:00:00.000Z',
  retentionDays: 90,
  plans: [
    opt({
      code: 'start',
      name: 'Starter',
      isFirst: true,
      direction: 'downgrade',
      effective: 'next_period',
      effectiveAt: '2026-11-30T17:00:00.000Z',
      lostFeatures: [
        {
          key: 'conn',
          nameTh: 'เชื่อมโปรแกรมบัญชี (connector)',
          kind: 'removed',
          fromLimit: 1,
          toLimit: null,
        },
        { key: 'veh', nameTh: 'รถ active / เดือน', kind: 'limit', fromLimit: 80, toLimit: 20 },
      ],
      overQuota: [{ key: 'veh', nameTh: 'รถ active / เดือน', used: 24, limit: 20, over: 4 }],
    }),
    opt({
      code: 'std',
      name: 'Growth',
      pricePerVehicleMonthly: '280.00',
      vehicleMin: 16,
      vehicleMax: 60,
      isCurrent: true,
      direction: 'current',
      effective: null,
      addedFeatures: ['จ่ายงานรถร่วม'],
    }),
    opt({
      code: 'biz',
      name: 'Business',
      pricePerVehicleMonthly: '220.00',
      vehicleMin: 61,
      vehicleMax: 200,
      addedFeatures: ['หลายนิติบุคคล', 'Customer portal'],
      addedFeaturesComingSoon: ['Customer portal'],
      proration: {
        period: '2026-11',
        day: 16,
        daysInMonth: 30,
        from: share('std', 'Growth', '4500.00', '2250.00'),
        to: share('biz', 'Business', '13500.00', '6750.00'),
        subtotal: '9000.00',
        difference: '4500.00',
        vatEstimate: '630.00',
        totalEstimate: '9630.00',
      },
    }),
    opt({
      code: 'ent',
      name: 'Enterprise',
      pricePerVehicleMonthly: null,
      vehicleMin: 201,
      vehicleMax: null,
      isContactSales: true,
      direction: 'contact_sales',
      effective: null,
    }),
  ],
};

let options: Record<string, unknown> = OPTIONS;
const GET = vi.fn((p: string) => {
  if (p === '/v1/billing/plan-options') return ok(options);
  return ok({ data: [] });
});
const POST = vi.fn((p: string, _o: unknown) => {
  if (p === '/v1/billing/plan-change')
    return ok({
      kind: 'upgrade',
      planCode: 'biz',
      effective: 'immediate',
      effectiveAt: '2026-11-16T03:00:00.000Z',
      proration: null,
    });
  if (p === '/v1/billing/cancel')
    return ok({
      cancelAtPeriodEnd: true,
      effectiveAt: '2026-11-30T17:00:00.000Z',
      retentionDays: 90,
    });
  return ok({ cancelAtPeriodEnd: false, effectiveAt: null, retentionDays: 90 });
});
vi.mock('../../api', async (orig) => ({
  ...(await orig<typeof import('../../api')>()),
  api: {
    GET: (p: string) => GET(p),
    POST: (p: string, o: unknown) => POST(p, o),
  },
}));

const { PlanChangeDialog, CancelDialog } = await import('./PlanDialogs');

const wrap = (ui: React.ReactNode) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <I18nProvider lang="th">
        <MemoryRouter>{ui}</MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );

describe('dialog เปลี่ยนแพ็กเกจ (P1-ST3-T05)', () => {
  beforeEach(() => {
    options = OPTIONS;
    GET.mockClear();
    POST.mockClear();
  });

  it('อัปเกรด: การ์ดแพ็กเกจ + ยอดตามสัดส่วน 15/30 ต่อแพ็กเกจ → ยืนยันส่ง planCode', async () => {
    const done = vi.fn();
    wrap(<PlanChangeDialog onClose={() => {}} onDone={done} />);
    await screen.findByTestId('bla-pl-pro');
    const dlg = screen.getByTestId('bla-pl');
    expect(within(dlg).getByText('คิดตามรถ active 12 คันในเดือนนี้')).toBeInTheDocument();
    expect(within(screen.getByTestId('bla-pl-card-std')).getByText('ปัจจุบัน')).toBeInTheDocument();
    // PLAN §11 ข้อ 2: ฟีเจอร์ที่ยังไม่มีโมดูลจริงต่อท้าย "(เร็ว ๆ นี้)"
    expect(screen.getByTestId('bla-pl-card-biz')).toHaveTextContent(
      '+ หลายนิติบุคคล, Customer portal (เร็ว ๆ นี้)',
    );
    // แพ็กเกจปัจจุบันเลือกอยู่ = ปุ่มหลักกดไม่ได้
    expect(screen.getByTestId('bla-pl-ok')).toBeDisabled();
    fireEvent.click(screen.getByTestId('bla-pl-card-biz'));
    expect(screen.getByTestId('bla-pl-pro-head')).toHaveTextContent(
      'ยอดเพิ่มตามสัดส่วนรอบนี้ (15 จาก 30 วัน) ฿4,500.00 + VAT เรียกเก็บในบิลถัดไป',
    );
    expect(screen.getByTestId('bla-pl-share-std')).toHaveTextContent(
      'Growth: 15/30 วัน × ฿4,500.00 = ฿2,250.00',
    );
    expect(screen.getByTestId('bla-pl-share-biz')).toHaveTextContent(
      'Business: 15/30 วัน × ฿13,500.00 = ฿6,750.00',
    );
    const okBtn = screen.getByTestId('bla-pl-ok');
    expect(okBtn).toHaveTextContent('เปลี่ยนเป็นBusiness');
    fireEvent.click(okBtn);
    await waitFor(() =>
      expect(POST).toHaveBeenCalledWith('/v1/billing/plan-change', { body: { planCode: 'biz' } }),
    );
    await waitFor(() => expect(done).toHaveBeenCalledWith('เปลี่ยนเป็นแพ็กเกจBusinessแล้ว'));
  });

  it('ดาวน์เกรด: มีผลรอบถัดไป + ฟีเจอร์/โควตาที่จะเสีย + รายการเกินโควตา', async () => {
    wrap(<PlanChangeDialog preselect="start" onClose={() => {}} onDone={() => {}} />);
    await screen.findByTestId('bla-pl-pro');
    expect(screen.getByTestId('bla-pl-pro')).toHaveTextContent(
      'มีผลรอบบิลถัดไป 1 ธ.ค. 2569 · ระหว่างนี้ใช้แพ็กเกจGrowthตามเดิม',
    );
    expect(screen.getByTestId('bla-pl-lost-conn')).toHaveTextContent(
      'เชื่อมโปรแกรมบัญชี (connector) — ไม่มีในแพ็กเกจStarter',
    );
    expect(screen.getByTestId('bla-pl-lost-veh')).toHaveTextContent('รถ active / เดือน: 80 → 20');
    expect(screen.getByTestId('bla-pl-over-veh')).toHaveTextContent(
      'รถ active / เดือน ใช้อยู่ 24 · โควตาใหม่ 20 — เกิน 4',
    );
    expect(screen.getByTestId('bla-pl-ok')).toBeEnabled();
  });

  it('ตกลงราคา → ติดต่อฝ่ายขาย · สัญญารายปี → กดไม่ได้พร้อมเหตุผล · มีดาวน์เกรดรอ → "คงแพ็กเกจ"', async () => {
    const done = vi.fn();
    const v = wrap(<PlanChangeDialog preselect="ent" onClose={() => {}} onDone={done} />);
    await screen.findByTestId('bla-pl-pro');
    expect(screen.getByTestId('bla-pl-pro')).toHaveTextContent(
      'แพ็กเกจองค์กรต้องตกลงราคากับฝ่ายขาย',
    );
    fireEvent.click(screen.getByTestId('bla-pl-ok'));
    expect(POST).not.toHaveBeenCalled();
    expect(done).toHaveBeenCalled();
    v.unmount();

    options = { ...OPTIONS, blockedReason: 'annual' };
    const v2 = wrap(<PlanChangeDialog preselect="biz" onClose={() => {}} onDone={() => {}} />);
    await screen.findByText('สัญญารายปี — เปลี่ยนแพ็กเกจได้ผ่านทีมผู้ให้บริการระบบ');
    expect(screen.getByTestId('bla-pl-ok')).toBeDisabled();
    v2.unmount();

    options = {
      ...OPTIONS,
      pendingPlan: { code: 'start', name: 'Starter', effectiveAt: '2026-11-30T17:00:00.000Z' },
    };
    wrap(<PlanChangeDialog onClose={() => {}} onDone={() => {}} />);
    await screen.findByTestId('bla-pl-pro');
    expect(screen.getByTestId('bla-pl-ok')).toHaveTextContent('คงแพ็กเกจGrowth');
    expect(screen.getByTestId('bla-pl-ok')).toBeEnabled();
  });
});

describe('dialog ยกเลิกแพ็กเกจ (P1-ST3-T05 · PLT-093)', () => {
  beforeEach(() => {
    options = OPTIONS;
    POST.mockClear();
  });

  it('ข้อเท็จจริง (90 วัน + ส่งออก) · เหตุผลบังคับ · "อื่น ๆ" ต้องมีข้อความ → ส่งเหตุผล', async () => {
    const done = vi.fn();
    wrap(<CancelDialog canExport onClose={() => {}} onDone={done} />);
    const dlg = await screen.findByTestId('bla-cx');
    await within(dlg).findByText('มีผลเมื่อครบรอบ 30 พ.ย. 2569 · ใช้งานได้ตามปกติจนถึงวันนั้น');
    expect(
      within(dlg).getByText('หลังยกเลิกเป็นอ่านอย่างเดียว เก็บข้อมูลไว้ 90 วัน (ถึง 1 มี.ค. 2570)'),
    ).toBeInTheDocument();
    expect(within(dlg).getByText('ส่งออกข้อมูล')).toBeInTheDocument();
    const okBtn = screen.getByTestId('bla-cx-ok');
    expect(okBtn).toBeDisabled();
    fireEvent.click(screen.getByTestId('bla-cx-why-other'));
    expect(okBtn).toBeDisabled();
    fireEvent.change(screen.getByTestId('bla-cx-note'), { target: { value: 'ย้ายไปใช้ระบบแม่' } });
    expect(okBtn).toBeEnabled();
    fireEvent.click(okBtn);
    await waitFor(() =>
      expect(POST).toHaveBeenCalledWith('/v1/billing/cancel', {
        body: { reasonCode: 'other', reason: 'ย้ายไปใช้ระบบแม่' },
      }),
    );
    await waitFor(() =>
      expect(done).toHaveBeenCalledWith('บันทึกการยกเลิกแล้ว · มีผล 30 พ.ย. 2569'),
    );
  });

  it('ไม่ใช่เจ้าของ → ไม่มีลิงก์ส่งออก · เลือกเหตุผลตัวเลือกพอ', async () => {
    wrap(<CancelDialog canExport={false} onClose={() => {}} onDone={() => {}} />);
    await screen.findByTestId('bla-cx');
    expect(screen.queryByText('ส่งออกข้อมูล')).toBeNull();
    fireEvent.click(screen.getByTestId('bla-cx-why-price'));
    expect(screen.getByTestId('bla-cx-ok')).toBeEnabled();
  });
});
