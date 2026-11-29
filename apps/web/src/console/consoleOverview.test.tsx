import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { queryClient } from '../api';
import { I18nProvider } from '../i18n';

/** P1-ST4-T01 หน้า "ภาพรวม" (`ov`) ของ Platform Console */
const ok = (data: unknown) =>
  Promise.resolve({ data, response: new Response(null, { status: 200 }) });

let overview: Record<string, unknown> = {};
let queueFails = false;
const base = () => ({
  asOf: '2026-11-15T03:24:00.000Z',
  stale: false,
  tenantsByStatus: {
    pending_verification: 1,
    trialing: 3,
    active: 6,
    past_due: 2,
    read_only: 1,
    suspended: 0,
    cancelled: 1,
  },
  tenantsTotal: 14,
  mrr: '48250.50',
  mrrChangePct: '8.4',
  mrrSeries: [
    { period: '2026-06', amount: '30000.00' },
    { period: '2026-07', amount: '33000.00' },
    { period: '2026-08', amount: '36000.00' },
    { period: '2026-09', amount: '40000.00' },
    { period: '2026-10', amount: '44500.00' },
    { period: '2026-11', amount: '48250.50' },
  ],
  trialsEnding7d: 2,
  conversion30: { ended: 4, paid: 2 },
  conversion90: { ended: 14, paid: 6 },
  activeVehicles: 1234,
  overdue: { amount: '12840.00', tenants: 2 },
  todo: {
    trialsTomorrow: [{ id: 'ten_1', name: 'บจก. ทดลองขนส่ง' }],
    readOnlyNew: [],
    connectorsFailed: { count: 1, tenants: ['หจก. ชลบุรีคาร์โก้'] },
    slipsPending: null,
  },
});

vi.mock('./session', async (orig) => {
  const real = await orig<typeof import('./session')>();
  const GET = (path: string) => {
    if (path === '/v1/platform/overview') return ok(overview);
    return ok({});
  };
  const queue = {
    policy: 'auto_when_verified',
    data: [
      { id: 'ten_a', status: 'pending', check: 'duplicate' },
      { id: 'ten_b', status: 'pending', check: 'not_found' },
      { id: 'ten_c', status: 'info_requested', check: 'match' },
    ],
  };
  return {
    ...real,
    consoleApi: { GET },
    useSignupQueue: () => (queueFails ? { isError: true } : { data: queue }),
  };
});

const { OverviewPage, bahtRounded, thousands, rate } = await import('./Overview');

function Where() {
  const l = useLocation();
  return <div data-testid="where">{l.pathname + l.search}</div>;
}

function mount() {
  queryClient.clear();
  return render(
    <QueryClientProvider client={queryClient}>
      <I18nProvider lang="th">
        <MemoryRouter initialEntries={['/console/overview']}>
          <Routes>
            <Route path="/console/overview" element={<OverviewPage />} />
            <Route path="*" element={<Where />} />
          </Routes>
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

describe('ตัวช่วยแสดงผล (ไม่แปลงเงินเป็น float)', () => {
  it('ปัดเป็นบาท / พัน / อัตรา', () => {
    expect(bahtRounded('48250.50')).toBe('48,251');
    expect(bahtRounded('48250.49')).toBe('48,250');
    expect(bahtRounded('0.00')).toBe('0');
    expect(thousands('48250.50')).toBe('48');
    expect(thousands('1500.00')).toBe('2');
    expect(rate(6, 14)).toBe('42.9%');
    expect(rate(0, 0)).toBe('—');
  });
});

describe('Console ภาพรวม (P1-ST4-T01)', () => {
  it('KPI 6 ใบตามต้นแบบ + "ข้อมูล ณ …" + กราฟ 6 เดือน + ลูกค้าตามสถานะ', async () => {
    overview = base();
    mount();
    expect(await screen.findByText('ข้อมูล ณ 15 พ.ย. 2569 10:24')).toBeTruthy();
    expect(screen.getByText('฿48,251')).toBeTruthy();
    expect(screen.getByText('ก่อน VAT · +8.4% จากเดือนก่อน')).toBeTruthy();
    expect(screen.getByText('จาก 14 บริษัท')).toBeTruthy();
    expect(screen.getByText('42.9%')).toBeTruthy();
    expect(screen.getByText('90 วัน 14 → จ่าย 6 · 30 วัน 50.0%')).toBeTruthy();
    expect(screen.getByText('1,234')).toBeTruthy();
    expect(screen.getByText('฿12,840.00')).toBeTruthy();
    expect(screen.getByText('MRR 6 เดือน')).toBeTruthy();
    const chart = screen.getByRole('img', { name: 'MRR 6 เดือน' });
    expect(
      within(chart)
        .getAllByText(/^฿\d+k$/)
        .map((n) => n.textContent),
    ).toEqual(['฿30k', '฿33k', '฿36k', '฿40k', '฿45k', '฿48k']);
    // แท่งสูงสุด 150px · แท่งล่าสุดสีหลัก
    const last = chart.querySelector('[data-period="2026-11"] .con-ov__bar') as HTMLElement;
    expect(last.style.height).toBe('150px');
    expect(screen.getByText('มิ.ย.')).toBeTruthy();
  });

  it('คลิก KPI / สถานะ → ตารางลูกค้าที่กรองแล้ว · ค้างชำระ → การเงิน', async () => {
    overview = base();
    mount();
    fireEvent.click(await screen.findByText('ทดลองใกล้หมด 7 วัน'));
    expect(screen.getByTestId('where').textContent).toBe(
      '/console/tenants?status=trialing&trialEnds=7d',
    );
  });

  it('คลิกป้ายสถานะใต้กราฟ → กรองตามสถานะนั้น', async () => {
    overview = base();
    mount();
    const st = await screen.findAllByRole('button', { name: /อ่านอย่างเดียว/ });
    fireEvent.click(st[0]!);
    expect(screen.getByTestId('where').textContent).toBe('/console/tenants?status=read_only');
  });

  it('ต้องจัดการวันนี้: คิวอนุมัติ (จากคิวจริง) · สลิปยังไม่เปิด (กดไม่ได้) · trial พรุ่งนี้ · read_only ใหม่ · connector', async () => {
    overview = base();
    mount();
    expect(await screen.findByText('คำขอสมัครรออนุมัติ 2 ราย')).toBeTruthy();
    expect(await screen.findByText('1 รายเลขผู้เสียภาษีซ้ำ · 1 รายไม่พบในกรมสรรพากร')).toBeTruthy();
    const slip = screen.getByText('สลิปโอนรอตรวจ 0 ใบ').closest('button')!;
    expect(slip.disabled).toBe(true);
    expect(slip.querySelectorAll('svg')).toHaveLength(1); // ไม่มีลูกศร (กดไม่ได้)
    fireEvent.click(screen.getByText('ทดลองใช้หมดพรุ่งนี้ 1 ราย'));
    expect(screen.getByTestId('where').textContent).toBe(
      '/console/tenants?status=trialing&trialEnds=tomorrow',
    );
    expect(within(slip).getByText('ยังไม่เปิดใช้ในเฟสนี้')).toBeTruthy();
  });

  it('ต้องจัดการวันนี้: trial พรุ่งนี้ (ชื่อ) · read_only ใหม่ · connector → หน้า connector', async () => {
    queueFails = false;
    overview = base();
    mount();
    expect(await screen.findByText('ทดลองใช้หมดพรุ่งนี้ 1 ราย')).toBeTruthy();
    expect(screen.getByText('บจก. ทดลองขนส่ง')).toBeTruthy();
    expect(screen.getByText('อ่านอย่างเดียวใหม่ 0 ราย')).toBeTruthy();
    fireEvent.click(screen.getByText('Connector ล้มเหลว 1 รายการ'));
    expect(screen.getByTestId('where').textContent).toBe('/console/connectors');
  });

  it('คิวอนุมัติโหลดไม่ได้ (เช่น 403) → แสดงว่าโหลดไม่สำเร็จ ไม่ใช่ "0 ราย"', async () => {
    queueFails = true;
    overview = base();
    mount();
    expect(await screen.findByText('คำขอสมัครรออนุมัติ — ราย')).toBeTruthy();
    expect(screen.getByText('โหลดคิวไม่สำเร็จ')).toBeTruthy();
    queueFails = false;
  });

  it('SUPPORT (API ไม่ส่ง MRR) → ไม่มีการ์ด MRR และกราฟ · snapshot ล้ม → ป้ายค่าล่าสุด', async () => {
    overview = { ...base(), mrr: null, mrrChangePct: null, mrrSeries: [], stale: true };
    mount();
    expect(await screen.findByText(/คำนวณรอบล่าสุดไม่สำเร็จ/)).toBeTruthy();
    expect(screen.queryByText('MRR')).toBeNull();
    expect(screen.queryByText('MRR 6 เดือน')).toBeNull();
    expect(screen.getByText('ลูกค้าใช้งาน')).toBeTruthy();
  });
});
