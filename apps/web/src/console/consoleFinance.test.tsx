import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { queryClient } from '../api';
import { I18nProvider } from '../i18n';

/** P1-ST3-T01 หน้า "การเงิน" (`fin`) ของ Platform Console — ประมาณการ + ส่งออก usage CSV */
type Call = { path: string; opts?: { params?: { query?: { period?: string } } } };
const calls: Call[] = [];
let role = 'BILLING';
const ok = (data: unknown) =>
  Promise.resolve({ data, response: new Response(null, { status: 200 }) });

const row = (x: Record<string, unknown>) => ({
  tenantId: 'ten_1',
  tenantName: 'ก ขนส่ง',
  subscriptionStatus: 'active',
  planCode: 'start',
  planName: 'Starter',
  planVersion: 1,
  billingCycle: 'monthly',
  committedVehicles: null,
  usageStatus: 'open',
  ownVehicles: 12,
  subcontractVehicles: 0,
  subconWeight: '1.00',
  billableVehicles: '12.00',
  pricePerVehicleMonthly: '350.00',
  minimumMonthly: '2500.00',
  minimumApplied: false,
  vehicleCharge: '4200.00',
  annualPrepaid: null,
  addons: '0.00',
  discounts: '0.00',
  subtotal: '4200.00',
  vatEstimate: '294.00',
  totalEstimate: '4494.00',
  ...x,
});

vi.mock('./session', async (orig) => {
  const real = await orig<typeof import('./session')>();
  const GET = (path: string, opts?: Call['opts']) => {
    calls.push({ path, opts });
    if (path === '/v1/platform/billing/estimates')
      return ok({
        period: opts?.params?.query?.period,
        subtotal: '6700.00',
        data: [
          row({}),
          row({
            tenantId: 'ten_2',
            tenantName: 'ข ขนส่ง',
            ownVehicles: 5,
            billableVehicles: '5.00',
            minimumApplied: true,
            subtotal: '2500.00',
            vatEstimate: '175.00',
          }),
          row({
            tenantId: 'ten_3',
            tenantName: 'ง ขนส่ง',
            planName: 'Enterprise',
            pricePerVehicleMonthly: null,
            minimumMonthly: null,
            subtotal: null,
            vatEstimate: null,
          }),
        ],
      });
    if (path === '/v1/platform/billing/usage-export') return ok(new Blob(['x']));
    return ok({});
  };
  return {
    ...real,
    consoleApi: { GET },
    useStaff: () => ({ data: { id: 'x', role, name: 'สุดา พึ่งทอง', email: 's@i.th' } }),
  };
});

const { FinancePage } = await import('./Finance');

function mount() {
  queryClient.clear();
  return render(
    <QueryClientProvider client={queryClient}>
      <I18nProvider lang="th">
        <MemoryRouter initialEntries={['/console/finance?tab=est']}>
          <FinancePage />
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

describe('Console: การเงิน (P1-ST3-T01)', () => {
  beforeEach(() => {
    calls.length = 0;
    role = 'BILLING';
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
  });

  it('ตารางประมาณการ: คอลัมน์ · ขั้นต่ำ · ตกลงราคา · รวมก่อน VAT', async () => {
    mount();
    expect(screen.getByRole('heading', { name: 'การเงิน' })).toBeTruthy();
    await screen.findByText('ก ขนส่ง');
    const head = within(screen.getByRole('table')).getAllByRole('row')[0]!;
    expect(head.textContent).toBe(
      'บริษัทแพ็กเกจรถ activeขั้นต่ำAdd-onส่วนลดยอดก่อน VATVAT 7% (ประมาณการ)',
    );
    expect(screen.getByText('ก ขนส่ง').closest('tr')!.textContent).toContain('฿4,200.00');
    expect(screen.getByText('ข ขนส่ง').closest('tr')!.textContent).toContain('(ใช้ขั้นต่ำ)');
    expect(screen.getByText('ง ขนส่ง').closest('tr')!.textContent).toContain('ตกลงราคา');
    expect(screen.getByText('3 บริษัท · รวมก่อน VAT ฿6,700.00')).toBeTruthy();
  });

  it('ส่งออก usage CSV ของเดือนที่เลือก', async () => {
    mount();
    await screen.findByText('ก ขนส่ง');
    const sel = screen.getByRole('combobox') as HTMLSelectElement;
    const prev = sel.options[1]!.value;
    fireEvent.change(sel, { target: { value: prev } });
    fireEvent.click(screen.getByRole('button', { name: /ส่งออก usage CSV/ }));
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/v1/platform/billing/usage-export')).toBeTruthy(),
    );
    const c = calls.find((x) => x.path === '/v1/platform/billing/usage-export')!;
    expect(c.opts?.params?.query?.period).toBe(prev);
    expect(await screen.findByRole('status')).toBeTruthy();
  });

  it('SUPPORT: ไม่โหลดข้อมูล · ปุ่มส่งออกปิด', () => {
    role = 'SUPPORT';
    mount();
    expect(screen.getByText('เฉพาะ owner และฝ่ายการเงิน')).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: /ส่งออก usage CSV/ }) as HTMLButtonElement).disabled,
    ).toBe(true);
    // ตัวเลขบนแท็บ "ค้างชำระ" โหลดทุกแท็บ (P1-ST3-T06) — ประมาณการไม่โหลด
    expect(calls.filter((c) => c.path !== '/v1/platform/dunning/aging')).toHaveLength(0);
  });
});
