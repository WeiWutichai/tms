import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n';
import type { MaintenancePlan, PmDue } from './useMaintenance';

/**
 * PLAN §11.1 ปฏิทินซ่อมบำรุง (ต้นแบบ TMS v4 vFCal) — docs/04 B2 ข้อ 3 · spec/06 FLT-D
 */
vi.mock('../../shell/AppShell', () => ({
  useMe: () => ({ data: { tenant: { yearStyle: 'BE' }, scopes: ['*'] } }),
}));
vi.mock('../work-orders/WorkOrderDialogs', () => ({
  CreateWorkOrderDrawer: (p: { pm: { name: string } }) => <div>WO-FORM {p.pm.name}</div>,
}));

const item = (over: Partial<PmDue> = {}): PmDue => ({
  vehicle: {
    id: 'veh_1',
    plate: '70-1234',
    plateProvince: 'TH-10',
    vehicleType: { id: 'vty_1', name: '10 ล้อ' },
    odometerKm: 119200,
    avgKmPerDay: 350,
    odometerStale: false,
  },
  plan: {
    id: 'mpl_1',
    name: 'เปลี่ยนน้ำมันเครื่อง',
    intervalKm: 20000,
    intervalDays: 180,
    leadKm: 1000,
    leadDays: 7,
  },
  status: 'DUE_SOON',
  lastDoneKm: 100000,
  lastDoneOn: '2026-06-01',
  lastDoneFromWorkOrder: false,
  odometerMissing: false,
  dueKm: 120000,
  dueDate: '2026-11-28',
  dueDateEstimated: '2026-12-07',
  effectiveDate: '2026-12-07',
  remainingKm: 800,
  remainingDays: 2,
  dueBy: 'km',
  workOrder: null,
  ...over,
});
const due = [
  item(),
  item({
    vehicle: { ...item().vehicle, id: 'veh_2', plate: '71-5555' },
    plan: { ...item().plan, id: 'mpl_2', name: 'ตรวจเบรก' },
    status: 'OVERDUE',
    effectiveDate: '2026-11-20',
    remainingDays: -15,
    remainingKm: -1200,
  }),
  item({
    vehicle: { ...item().vehicle, id: 'veh_3', plate: '72-7777' },
    plan: { ...item().plan, id: 'mpl_3', name: 'ตรวจสภาพ 6 เดือน' },
    status: 'SCHEDULED',
    dueBy: 'days',
    effectiveDate: '2026-12-10',
    remainingDays: 5,
    workOrder: { id: 'wo_9', woNo: 'WO-6912-0003', status: 'APPROVED' },
  }),
  item({
    vehicle: { ...item().vehicle, id: 'veh_5', plate: '74-9999', odometerKm: null },
    plan: { ...item().plan, id: 'mpl_5', name: 'เปลี่ยนไส้กรอง', intervalDays: null },
    status: 'OK',
    odometerMissing: true,
    dueKm: null,
    remainingKm: null,
    effectiveDate: null,
    remainingDays: null,
  }),
  item({
    vehicle: { ...item().vehicle, id: 'veh_4', plate: '73-8888' },
    status: 'OK',
    dueBy: 'days',
    effectiveDate: '2027-01-20',
    remainingDays: 46,
  }),
];
const plan = (over: Partial<MaintenancePlan> = {}): MaintenancePlan => ({
  id: 'mpl_1',
  name: 'เปลี่ยนน้ำมันเครื่อง',
  vehicleType: { id: 'vty_1', name: '10 ล้อ' },
  intervalKm: 15000,
  intervalDays: 180,
  leadKm: 1000,
  leadDays: 14,
  estimatedCost: null,
  sortOrder: 0,
  status: 'active',
  version: 1,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
  ...over,
});
const save = vi.fn();
const plansData = {
  data: [
    plan(),
    plan({ id: 'mpl_all', name: 'ตรวจสภาพ 6 เดือน', vehicleType: null, intervalKm: null }),
  ],
};
vi.mock('./useMaintenance', async (orig) => ({
  ...(await orig<typeof import('./useMaintenance')>()),
  usePmDue: () => ({ data: { today: '2026-12-05', data: due }, isLoading: false }),
  useActiveVehicleTypes: () => ({
    data: {
      data: [
        { id: 'vty_1', name: '10 ล้อ' },
        { id: 'vty_2', name: 'ห้องเย็น' },
      ],
    },
  }),
  usePlans: () => ({ data: plansData, isLoading: false }),
  useSavePlans: () => ({ mutate: save, isPending: false }),
}));

const m = await import('./useMaintenance');
const { MaintenanceCalendarPage, dueText } = await import('./MaintenanceCalendarPage');

const wrap = (ui: ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nProvider>
        <MemoryRouter>{ui}</MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );

describe('ปฏิทินซ่อมบำรุง — ตรรกะ', () => {
  it('ช่องเดือนเริ่มวันอาทิตย์ ครบสัปดาห์ · สัปดาห์ อา.–ส. ของวันนี้', () => {
    const c = m.monthCells('2026-12-05');
    expect(c[0]).toEqual({ day: '2026-11-29', inMonth: false });
    expect(c.length % 7).toBe(0);
    expect(c.filter((x) => x.inMonth)).toHaveLength(31);
    expect(m.weekDays('2026-12-05')).toEqual([
      '2026-11-29',
      '2026-11-30',
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
      '2026-12-04',
      '2026-12-05',
    ]);
  });
  it('วางบนปฏิทิน: เกินกำหนดก่อนช่วง → วันแรก · ประมาณวันไม่ได้ → ไม่วาง', () => {
    expect(m.placeOn(due[1]!, '2026-12-01')).toBe('2026-12-01');
    expect(m.placeOn(due[0]!, '2026-12-01')).toBe('2026-12-07');
    expect(m.placeOn(item({ effectiveDate: null }), '2026-12-01')).toBeNull();
  });
  it('ตรวจแถวแผน PM ตามขอบเขต spec (กม. 500–500,000 · วัน 7–1,825 · อย่างน้อยหนึ่งช่อง)', () => {
    const r = { id: null, version: 0, name: 'งาน', km: '10000', days: '', warn: '7' };
    expect(m.planRowError(r)).toBeNull();
    expect(m.planRowError({ ...r, km: '' })).toBe('fcal.v.interval');
    expect(m.planRowError({ ...r, km: '100' })).toBe('fcal.v.km');
    expect(m.planRowError({ ...r, days: '3' })).toBe('fcal.v.days');
    expect(m.planRowError({ ...r, name: ' ' })).toBe('fcal.v.name');
    expect(m.planRowError({ ...r, warn: '' })).toBe('fcal.v.warn');
  });
});

describe('ปฏิทินซ่อมบำรุง — หน้า', () => {
  it('หัวเดือนไทย · คำอธิบายสี · งานบนปฏิทิน · ครบกำหนดใน 14 วัน (สร้างใบสั่งซ่อม / มีใบสั่งซ่อมแล้ว)', () => {
    wrap(<MaintenanceCalendarPage />);
    expect(screen.getByText('ธันวาคม 2569')).toBeTruthy();
    for (const l of ['เกินกำหนด', 'ครบกำหนด', 'วางแผนแล้ว / ตามแผน', 'เดือน', 'สัปดาห์', 'รายการ'])
      expect(screen.getAllByText(l).length).toBeGreaterThan(0);
    const month = screen.getByTestId('fcal-month');
    expect(within(month).getAllByText(/^70-1234/).length).toBe(1);
    // งานเกินกำหนดก่อนต้นเดือน วางที่วันที่ 1
    expect(within(month).getByText(/^71-5555/)).toBeTruthy();
    const panel = screen.getByTestId('fcal-due');
    expect(within(panel).getByText(/^70-1234/)).toBeTruthy();
    expect(within(panel).getByText('อีก 800 กม. · 7 ธ.ค. 2569 · อีก 2 วัน')).toBeTruthy();
    expect(within(panel).getByText('เกิน 1,200 กม. · เกินกำหนด 15 วัน')).toBeTruthy();
    expect(within(panel).getByText('มีใบสั่งซ่อมแล้ว')).toBeTruthy();
    // งานนับ กม. ที่รถไม่มีเลขไมล์ = ป้าย "ไม่มีเลขไมล์" ในแผง (ไม่ใช่ตามแผนเงียบ)
    expect(within(panel).getByText(/^74-9999/)).toBeTruthy();
    expect(within(panel).getByText('ไม่มีเลขไมล์')).toBeTruthy();
    // ตามแผน (อีก 46 วัน) ไม่อยู่ในแผงครบกำหนด
    expect(within(panel).queryByText(/^73-8888/)).toBeNull();
    fireEvent.click(within(panel).getAllByText('สร้างใบสั่งซ่อม')[0]!);
    expect(screen.getByText('WO-FORM เปลี่ยนน้ำมันเครื่อง')).toBeTruthy();
  });

  it('มุมมองรายการ = 60 วันข้างหน้า พร้อมป้ายสถานะ', () => {
    wrap(<MaintenanceCalendarPage />);
    fireEvent.click(screen.getByRole('tab', { name: 'รายการ' }));
    expect(screen.getByText('60 วันข้างหน้า')).toBeTruthy();
    expect(screen.getByText(/^73-8888/)).toBeTruthy();
    expect(screen.getAllByText('ตามแผน').length).toBeGreaterThan(0);
  });

  it('แผน PM ต่อประเภทรถ: แท็บประเภท · แก้ค่าแล้วบันทึก · ค่าผิดขอบเขตไม่ส่ง · เพิ่มงาน', () => {
    save.mockReset();
    wrap(<MaintenanceCalendarPage />);
    expect(screen.getByText('แผน PM ต่อประเภทรถ')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'ห้องเย็น' })).toBeTruthy();
    const km = screen.getByLabelText('เปลี่ยนน้ำมันเครื่อง ทุก N กม.') as HTMLInputElement;
    expect(km.value).toBe('15000');
    fireEvent.change(km, { target: { value: '100' } });
    fireEvent.click(screen.getByText('บันทึกแผน PM'));
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('รอบ กม. ต้องอยู่ระหว่าง 500–500,000');
    fireEvent.change(km, { target: { value: '20000' } });
    fireEvent.click(screen.getByText('เพิ่มงาน'));
    fireEvent.change(screen.getByPlaceholderText('ชื่องาน'), { target: { value: 'ตรวจเบรก' } });
    fireEvent.change(screen.getByLabelText('ตรวจเบรก ทุก N กม.'), { target: { value: '40000' } });
    fireEvent.click(screen.getByText('บันทึกแผน PM'));
    expect(save).toHaveBeenCalledTimes(1);
    // แถว "ทุกประเภท" อ่านอย่างเดียว
    expect(screen.getByText('ทุกประเภท')).toBeTruthy();
    expect((screen.getByLabelText('ตรวจสภาพ 6 เดือน ทุก N วัน') as HTMLInputElement).disabled).toBe(
      true,
    );
    const arg = save.mock.calls[0]![0];
    expect(arg.vehicleTypeId).toBe('vty_1');
    expect(arg.rows.map((r: { name: string; km: string }) => [r.name, r.km])).toEqual([
      ['เปลี่ยนน้ำมันเครื่อง', '20000'],
      ['ตรวจสภาพ 6 เดือน', ''],
      ['ตรวจเบรก', '40000'],
    ]);
    // บันทึกไม่สำเร็จบางแถว → แจ้งชื่อแถว
    act(() => save.mock.calls[0]![1].onSuccess({ failed: ['ตรวจเบรก'] }));
    expect(screen.getByRole('alert').textContent).toBe(
      'บันทึกไม่สำเร็จ: ตรวจเบรก — แถวอื่นบันทึกแล้ว ลองอีกครั้ง',
    );
  });

  it('ข้อความครบกำหนดตามเงื่อนไขที่ถึงก่อน', async () => {
    const { th } = await import('../../i18n/th');
    const t = ((k: keyof typeof th, p?: Record<string, unknown>) =>
      th[k].replace(/\{(\w+)\}/g, (_, x: string) => String(p?.[x]))) as never;
    expect(dueText(t, due[0]!)).toBe('อีก 800 กม.');
    expect(dueText(t, due[2]!)).toBe('อีก 5 วัน');
    expect(dueText(t, item({ dueBy: 'days', remainingDays: -3 }))).toBe('เกิน 3 วัน');
  });
});
