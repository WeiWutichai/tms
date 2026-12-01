import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n';
import type { FuelLog } from './useFuelLogs';

/** P2D-ST5-T06 หน้า "น้ำมันและค่าใช้จ่าย" (ต้นแบบ v4 `fuel`): ตัวช่วยตัวเลข + drawer ตามสถานะ (ตรวจแล้ว / แจ้งผิดปกติ + เหตุผล) */
const state: { x: FuelLog | null } = { x: null };
const decide = vi.fn();
vi.mock('./useFuelLogs', async (orig) => {
  const real = await orig<typeof import('./useFuelLogs')>();
  return {
    ...real,
    useFuelLog: () => ({ data: state.x, refetch: vi.fn(), isError: false }),
    useFuelDecision: () => ({ mutate: decide, isPending: false, error: null, reset: vi.fn() }),
  };
});
const {
  bangkokDateTime,
  calcAmount,
  litersText,
  lowPct,
  normMoney,
  shownSource,
  tabEntryTypes,
  vendorText,
} = await import('./fuel');
const { FuelDrawer } = await import('./FuelDrawer');

const base = {
  id: 'fuel_1',
  logNo: 'FX-6912-0001',
  entryType: 'FUEL',
  status: 'PENDING',
  source: 'MANUAL',
  vehicle: { id: 'veh_1', plate: '70-1234', plateProvince: 'TH-10', ownership: 'OWN' },
  driverId: 'drv_1',
  driverName: 'สมชาย ใจดี',
  tripId: null,
  tripNo: null,
  filledAt: '2026-11-20T00:00:00Z',
  liters: '62.00',
  pricePerLiter: '31.94',
  amount: '1980.28',
  fuelType: 'DIESEL',
  odometerKm: 125400,
  isFullTank: true,
  station: 'PTT สาขาบางนา กม.5',
  kmPerLiter: '5.50',
  vehicleAvgKmPerLiter: '7.40',
  anomalyFlag: true,
  anomalies: ['KMPL_LOW'],
  receipt: null,
  cashAdvanceId: null,
  cashAdvanceNo: null,
  note: null,
  createdByName: 'ผู้จ่ายงาน',
  createdAt: '2026-11-20T01:00:00Z',
  decidedAt: null,
  decidedByName: null,
  decisionReason: null,
  createdBySelf: false,
  version: 1,
} as unknown as FuelLog;

const drawer = (canApprove = true) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <I18nProvider>
          <FuelDrawer id="fuel_1" canApprove={canApprove} onClose={() => {}} onToast={() => {}} />
        </I18nProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );

beforeEach(() => decide.mockReset());

describe('fuel helpers', () => {
  it('ยอด = ลิตร × ราคา ปัดสตางค์ (ไม่ใช้ float) · เงินผิดรูป = null', () => {
    expect(calcAmount('62', '31.94')).toBe('1980.28');
    expect(calcAmount('182.40', '31.89')).toBe('5816.74');
    expect(calcAmount('', '31.94')).toBeNull();
    expect(normMoney('1,234.5')).toBe('1234.50');
    expect(normMoney('1.005')).toBeNull();
  });
  it('CSV วันเวลาไทย · ที่มาของรายการผูกเงินเบิก = เบิกเงิน', () => {
    expect(bangkokDateTime('2026-11-30T23:40:00Z')).toBe('2026-12-01 06:40');
    expect(shownSource({ source: 'DRIVER_APP', cashAdvanceId: 'cadv_1' })).toBe('CASH_ADVANCE');
    expect(shownSource({ source: 'MANUAL', cashAdvanceId: null })).toBe('MANUAL');
  });
  it('แท็บ → ประเภท · ลิตร 1 ตำแหน่งตามต้นแบบ · ต่ำกว่าเฉลี่ย > 20%', () => {
    expect(tabEntryTypes('FINE_PARKING')).toBe('FINE,PARKING');
    expect(tabEntryTypes('all')).toBe('');
    expect(litersText('62.00')).toBe('62.0');
    expect(litersText('15.66')).toBe('15.66');
    expect(lowPct({ kmPerLiter: '5.50', vehicleAvgKmPerLiter: '7.40' })).toBe(26);
    expect(lowPct({ kmPerLiter: '7.00', vehicleAvgKmPerLiter: '7.40' })).toBeNull();
    const t = ((k: string, v?: Record<string, unknown>) => `${k}:${v?.no ?? ''}`) as never;
    expect(vendorText(t, { station: null, cashAdvanceNo: 'ADV-1', entryType: 'TOLL' })).toBe(
      'fuel.vendor.adv.TOLL:ADV-1',
    );
  });
});

describe('FuelDrawer', () => {
  it('รอตรวจ: ข้อมูล + ยอดเงิน + คำเตือน กม./ลิตร ต่ำ · ตรวจแล้ว ต้องมีเหตุผล', () => {
    state.x = base;
    drawer();
    expect(screen.getByText('FX-6912-0001')).toBeTruthy();
    expect(screen.getByText('น้ำมัน · ใบเสร็จ')).toBeTruthy();
    expect(screen.getByText('PTT สาขาบางนา กม.5')).toBeTruthy();
    expect(screen.getByText('1,980.28')).toBeTruthy();
    expect(screen.getByText(/ต่ำกว่าค่าเฉลี่ยรถคันนี้ \(7.40\) เกิน 20%/)).toBeTruthy();
    expect(screen.getByText('ยังไม่แนบ')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /ตรวจแล้ว/ }));
    const box = screen.getByRole('textbox');
    fireEvent.change(box, { target: { value: 'ตรวจใบเสร็จแล้ว ยอดตรง' } });
    fireEvent.click(screen.getAllByRole('button', { name: /ตรวจแล้ว/ }).at(-1)!);
    expect(decide).toHaveBeenCalledWith(
      { id: 'fuel_1', version: 1, action: 'approve', reason: 'ตรวจใบเสร็จแล้ว ยอดตรง' },
      expect.anything(),
    );
  });

  it('แจ้งผิดปกติ = ตีกลับพร้อมเหตุผล', () => {
    state.x = base;
    drawer();
    fireEvent.click(screen.getByRole('button', { name: 'แจ้งผิดปกติ' }));
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'ใบเสร็จไม่ตรงกับรถคันนี้' },
    });
    fireEvent.click(screen.getAllByRole('button', { name: /แจ้งผิดปกติ/ }).at(-1)!);
    expect(decide).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'reject', reason: 'ใบเสร็จไม่ตรงกับรถคันนี้' }),
      expect.anything(),
    );
  });

  it('ผู้บันทึก: ปุ่มตรวจปิด · ไม่มีสิทธิ์ตรวจ/ตรวจแล้ว: เหลือ "ดูโปรไฟล์รถ"', () => {
    state.x = { ...base, createdBySelf: true };
    const a = drawer();
    const btn = screen.getByRole('button', { name: /ตรวจแล้ว/ }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'แจ้งผิดปกติ' })).toBeNull();
    a.unmount();
    state.x = { ...base, status: 'APPROVED', decidedAt: '2026-11-21T01:00:00Z' };
    drawer();
    expect(screen.queryByRole('button', { name: /ตรวจแล้ว/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'ดูโปรไฟล์รถ' })).toBeTruthy();
  });

  it('ผิดปกติ (ตีกลับ): แสดงเหตุผล · รายการน้ำมันจากเงินเบิก แสดงเลข ADV ในที่มา', () => {
    state.x = {
      ...base,
      status: 'REJECTED',
      decisionReason: 'ใบเสร็จซ้ำกับรายการเดิม',
      decidedAt: '2026-11-21T01:00:00Z',
      source: 'CASH_ADVANCE',
      cashAdvanceId: 'cadv_1',
      cashAdvanceNo: 'ADV-6911-0021',
      anomalies: [],
      kmPerLiter: null,
    } as FuelLog;
    drawer();
    expect(screen.getByText('แจ้งผิดปกติ: ใบเสร็จซ้ำกับรายการเดิม')).toBeTruthy();
    expect(screen.getByText('เบิกเงิน · ADV-6911-0021')).toBeTruthy();
  });
});
