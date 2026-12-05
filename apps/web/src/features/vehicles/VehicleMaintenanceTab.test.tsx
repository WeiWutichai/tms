import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n';
import type { PmDue } from '../maintenance/useMaintenance';
import type { WorkOrder } from '../work-orders/useWorkOrders';
import type { Vehicle } from './useVehicles';

/**
 * โปรไฟล์รถ → แท็บซ่อมบำรุง (ต้นแบบ TMS v4 vFProf `pr.is.pm`): แผน PM ของรถคันนี้ (รอบ · ป้าย · แถบ · ใช้ไป · อีก N) +
 * สร้างใบสั่งซ่อมจากงาน (ไม่มีปุ่มเมื่อวางแผนแล้ว/ไม่มีสิทธิ์) · ประวัติใบสั่งซ่อม (คลิก = เปิดใบ) · รถร่วม/ปลดระวาง = ข้อความต้นแบบ
 */
let scopes = ['*'];
vi.mock('../../shell/AppShell', () => ({
  useMe: () => ({ data: { tenant: { yearStyle: 'BE' }, scopes } }),
}));
vi.mock('../work-orders/WorkOrderDialogs', () => ({
  CreateWorkOrderDrawer: (p: { pm: { name: string }; vehicleId: string }) => (
    <div>
      WO-FORM {p.vehicleId} {p.pm.name}
    </div>
  ),
}));
const GET = vi.fn();
vi.mock('../../api', async (orig) => ({
  ...(await orig<typeof import('../../api')>()),
  api: { GET: (...a: unknown[]) => GET(...a) },
}));
const { VehicleMaintenanceTab, pmProgress } = await import('./VehicleMaintenanceTab');

const ok = (data: unknown) => ({ data, response: { ok: true, status: 200 } });
const veh = (over: Partial<Vehicle> = {}) =>
  ({ id: 'veh_1', ownership: 'OWN', status: 'ready', ...over }) as Vehicle;
const item = (over: Partial<PmDue> = {}): PmDue => ({
  vehicle: {
    id: 'veh_1',
    plate: '70-1234',
    plateProvince: 'TH-10',
    vehicleType: { id: 'vty_1', name: '10 ล้อ' },
    odometerKm: 115000,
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
  status: 'OK',
  lastDoneKm: 100000,
  lastDoneOn: '2026-10-06',
  lastDoneFromWorkOrder: true,
  odometerMissing: false,
  dueKm: 120000,
  dueDate: '2027-04-04',
  dueDateEstimated: '2026-12-19',
  effectiveDate: '2026-12-19',
  remainingKm: 5000,
  remainingDays: 14,
  dueBy: 'km',
  workOrder: null,
  ...over,
});
const wo = (over: Partial<WorkOrder> = {}) =>
  ({
    id: 'wo_1',
    woNo: 'WO-6911-0007',
    status: 'CLOSED',
    symptom: 'เปลี่ยนผ้าเบรกหน้า',
    reportedAt: '2026-11-02T03:00:00.000Z',
    actualInAt: '2026-11-03T03:00:00.000Z',
    estimatedAmount: '4500.00',
    totalAmount: '4820.00',
    ...over,
  }) as WorkOrder;

function Where() {
  const l = useLocation();
  return <div data-testid="where">{l.pathname + l.search}</div>;
}
const show = (v: Vehicle) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <I18nProvider lang="th">
        <MemoryRouter initialEntries={['/fleet/vehicles/veh_1?tab=pm']}>
          <Routes>
            <Route path="*" element={<VehicleMaintenanceTab v={v} today="2026-12-05" />} />
          </Routes>
          <Where />
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
const routeApi = (pm: PmDue[], wos: WorkOrder[]) =>
  GET.mockImplementation((path: string) =>
    Promise.resolve(
      path === '/v1/maintenance-schedules/due'
        ? ok({ today: '2026-12-05', data: pm })
        : ok({ data: wos, nextCursor: null }),
    ),
  );

beforeEach(() => {
  scopes = ['*'];
  GET.mockReset();
});

describe('โปรไฟล์รถ → แท็บซ่อมบำรุง', () => {
  it('แผน PM ของรถคันนี้: ชื่อ · รอบ · ป้าย · ใช้ไป · อีก N กม. · เรียก API ด้วย vehicleId', async () => {
    routeApi(
      [
        item({ status: 'OVERDUE', remainingKm: -1200, lastDoneKm: 94800 }),
        item({
          plan: { ...item().plan, id: 'mpl_2', name: 'ตรวจสภาพ 6 เดือน', intervalKm: null },
          status: 'SCHEDULED',
          dueBy: 'days',
          remainingDays: 5,
          lastDoneOn: '2026-06-13',
          workOrder: { id: 'wo_9', woNo: 'WO-6912-0003', status: 'APPROVED' },
        }),
      ],
      [],
    );
    show(veh());
    const cards = await screen.findAllByTestId('vprof-pm');
    expect(cards).toHaveLength(2);
    const [a, b] = cards as [HTMLElement, HTMLElement];
    expect(within(a).getByText('เปลี่ยนน้ำมันเครื่อง')).toBeTruthy();
    expect(within(a).getByText('ทุก 20,000 กม. หรือ ทุก 180 วัน')).toBeTruthy();
    expect(within(a).getByText('เกินกำหนด')).toBeTruthy();
    expect(within(a).getByText('ใช้ไป 20,200 / 20,000 กม.')).toBeTruthy();
    expect(within(a).getByText('เกิน 1,200 กม.')).toBeTruthy();
    expect(within(a).getByRole('button', { name: 'สร้างใบสั่งซ่อม' })).toBeTruthy();
    expect(within(b).getByText('ทุก 180 วัน')).toBeTruthy();
    expect(within(b).getByText('วางแผนแล้ว')).toBeTruthy();
    expect(within(b).getByText('ผ่านมา 175 / 180 วัน')).toBeTruthy();
    // ต้นแบบ `can`: วางแผนแล้ว = ไม่มีปุ่ม
    expect(within(b).queryByRole('button', { name: 'สร้างใบสั่งซ่อม' })).toBeNull();
    const call = GET.mock.calls.find((c) => c[0] === '/v1/maintenance-schedules/due')!;
    expect(call[1].params.query).toEqual({ vehicleId: 'veh_1' });
    expect(screen.getByText('ยังไม่มีใบสั่งซ่อม')).toBeTruthy();
  });

  it('สร้างใบสั่งซ่อมจากงาน = ฟอร์มใบสั่งซ่อม PM ของรถคันนี้ · ไม่มีสิทธิ์เขียน = ไม่มีปุ่ม', async () => {
    routeApi([item({ status: 'DUE_SOON' })], []);
    const r = show(veh());
    fireEvent.click(await screen.findByRole('button', { name: 'สร้างใบสั่งซ่อม' }));
    expect(screen.getByText('WO-FORM veh_1 เปลี่ยนน้ำมันเครื่อง')).toBeTruthy();
    r.unmount();
    scopes = ['work-orders:read'];
    show(veh());
    await screen.findByTestId('vprof-pm');
    expect(screen.queryByRole('button', { name: 'สร้างใบสั่งซ่อม' })).toBeNull();
  });

  it('ประวัติใบสั่งซ่อม: เลข · วันที่เข้าอู่ · ยอด · งาน · สถานะ · คลิก = เปิดใบในหน้าใบสั่งซ่อม', async () => {
    routeApi(
      [item()],
      [
        wo(),
        wo({
          id: 'wo_2',
          woNo: 'WO-6911-0002',
          status: 'REPORTED',
          totalAmount: null,
          estimatedAmount: null,
          actualInAt: null,
        }),
      ],
    );
    show(veh());
    const rows = await screen.findAllByTestId('vprof-wo');
    expect(rows).toHaveLength(2);
    const [x, y] = rows as [HTMLElement, HTMLElement];
    expect(within(x).getByText('WO-6911-0007')).toBeTruthy();
    expect(within(x).getByText('3 พ.ย. 2569')).toBeTruthy();
    expect(within(x).getByText('4,820.00')).toBeTruthy();
    expect(within(x).getByText('เปลี่ยนผ้าเบรกหน้า')).toBeTruthy();
    expect(within(x).getByText('ปิดแล้ว')).toBeTruthy();
    // ต้นแบบ this.fmt(woCost) — ไม่มียอด = 0.00
    expect(within(y).getByText('0.00')).toBeTruthy();
    const call = GET.mock.calls.find((c) => c[0] === '/v1/vehicles/{id}/work-orders')!;
    expect(call[1].params).toEqual({ path: { id: 'veh_1' }, query: { limit: 100 } });
    fireEvent.click(x);
    await waitFor(() =>
      expect(screen.getByTestId('where').textContent).toBe('/fleet/work-orders?wo=wo_1'),
    );
  });

  it('รถร่วม / ปลดระวาง = ข้อความต้นแบบ ไม่เรียกแผน PM · ประเภทรถไม่มีแผน = ชี้ไปปฏิทินซ่อมบำรุง', async () => {
    routeApi([], []);
    const r1 = show(veh({ ownership: 'SUBCONTRACT' }));
    expect(await screen.findByText('รถร่วม · ผู้รับเหมาดูแลการซ่อมบำรุงเอง')).toBeTruthy();
    r1.unmount();
    const r2 = show(veh({ status: 'retired' }));
    expect(await screen.findByText('รถปลดระวางแล้ว ไม่มีแผน PM')).toBeTruthy();
    r2.unmount();
    expect(GET.mock.calls.some((c) => c[0] === '/v1/maintenance-schedules/due')).toBe(false);
    show(veh());
    expect(await screen.findByText(/ประเภทรถนี้ยังไม่มีแผน PM/)).toBeTruthy();
  });
});

describe('pmProgress (ต้นแบบ pmItems pct/prog)', () => {
  const t = ((k: string, p: Record<string, string>) => `${k}|${JSON.stringify(p)}`) as never;
  it('ค่ามากกว่าระหว่าง กม. กับวัน · ไม่มีเลขไมล์ = ใช้รอบวัน', () => {
    expect(pmProgress(t, item(), '2026-12-05').pct).toBeCloseTo(0.75, 2);
    const noOdo = item({ vehicle: { ...item().vehicle, odometerKm: null } });
    const r = pmProgress(t, noOdo, '2026-12-05');
    expect(r.pct).toBeCloseTo(60 / 180, 2);
    expect(r.prog).toContain('vprof.pm.usedDays');
  });
});
