import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n';
import type { DvirReport, DvirRow } from './useDvir';

/**
 * P2D-ST7-T01 ผลตรวจรถก่อนออก (ต้นแบบ TMS v4 `dvr`): แท็บ/ตัวกรอง (ผ่าน · ไม่ผ่าน · ข้อบกพร่องค้าง · ยังไม่ตรวจ) ·
 * drawer (แถบเตือนแบบไม่บล็อก · ปุ่มตามการกระทำ + สิทธิ์) · อนุญาตออกรถต้องมีเหตุผล ≥ 5 ตัวอักษร
 */
vi.mock('../../shell/AppShell', () => ({
  useMe: () => ({ data: { tenant: { yearStyle: 'BE' }, scopes: ['*'] } }),
}));
vi.mock('../master/HistoryTab', () => ({ HistoryTab: () => <div>history</div> }));
vi.mock('../../api', async (orig) => ({
  ...(await orig<typeof import('../../api')>()),
  api: { GET: vi.fn(async () => ({ data: { data: [] }, response: { ok: true } })) },
}));
const { dvrFilter, resOf } = await import('./useDvir');
const { DvirDrawer } = await import('./DvirDrawer');
const { OverrideDialog } = await import('./DvirDialogs');

const wrap = (ui: ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nProvider>
        <MemoryRouter>{ui}</MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );

const report = (over: Partial<DvirReport> = {}): DvirReport => ({
  id: 'dvir_1',
  clientEventId: '00000000-0000-4000-8000-000000000001',
  vehicle: { id: 'veh_1', plate: '70-1234', plateProvince: 'TH-10' },
  driver: { id: 'drv_1', name: 'สมศักดิ์ ตรวจดี' },
  tripId: null,
  inspectionType: 'PRE_TRIP',
  inspectedAt: '2026-12-01T00:12:00.000Z',
  receivedAt: '2026-12-01T00:12:05.000Z',
  odometerKm: 182450,
  odometerFlag: null,
  attachmentsPending: 0,
  warnings: [],
  lat: null,
  lng: null,
  result: 'FAIL',
  defectCount: 2,
  criticalDefectCount: 1,
  defectsOpen: true,
  photoCount: 2,
  items: [
    {
      sequence: 3,
      itemCode: 'BRAKES',
      label: 'เบรกและเบรกมือ',
      isCritical: true,
      status: 'FAIL',
      note: 'เบรกต่ำ',
      photos: [{ id: 'doc_1', filename: 'a.jpg', mime: 'image/jpeg', bytes: 1200 }],
    },
    {
      sequence: 6,
      itemCode: 'HORN',
      label: 'แตร',
      isCritical: false,
      status: 'FAIL',
      note: 'แตรไม่ดัง',
      photos: [{ id: 'doc_2', filename: 'b.jpg', mime: 'image/jpeg', bytes: 1200 }],
    },
  ],
  workOrder: { id: 'wo_1', woNo: 'WO-6912-0003', status: 'REPORTED' },
  overrideReason: null,
  overriddenBy: null,
  overriddenAt: null,
  signatureDocumentId: null,
  templateVersion: 'v-1',
  recordedVia: 'APP',
  recordedBy: null,
  actions: ['override'],
  version: 2,
  createdAt: '2026-12-01T00:12:05.000Z',
  updatedAt: '2026-12-01T00:12:05.000Z',
  ...over,
});
const row = (r: DvirReport | null, plate = '70-1234'): DvirRow => ({
  vehicle: { id: `veh_${plate}`, plate, plateProvince: 'TH-10' },
  driver: r ? r.driver : { id: 'drv_9', name: 'ประจำรถ' },
  report: r,
});

describe('ผลตรวจรถก่อนออก — แท็บ/ตัวกรอง', () => {
  const rows = [
    row(report(), '70-1111'),
    row(
      report({ result: 'PASS_WITH_DEFECTS', criticalDefectCount: 0, workOrder: null }),
      '70-2222',
    ),
    row(report({ result: 'PASS', defectCount: 0, criticalDefectCount: 0, defectsOpen: false })),
    row(null, '70-4444'),
  ];
  const f = { plate: '', driver: '', res: '' };
  it('ผล: FAIL = ไม่ผ่าน · มีข้อบกพร่องไม่วิกฤต = ผ่าน · ไม่มีใบ = ยังไม่ตรวจ', () => {
    expect(rows.map(resOf)).toEqual(['FAIL', 'PASS', 'PASS', 'NONE']);
  });
  it('แท็บ + ตัวกรองคอลัมน์', () => {
    expect(dvrFilter(rows, 'all', f)).toHaveLength(4);
    expect(dvrFilter(rows, 'fail', f).map((r) => r.vehicle.plate)).toEqual(['70-1111']);
    expect(dvrFilter(rows, 'open', f)).toHaveLength(2);
    expect(dvrFilter(rows, 'nd', f).map((r) => r.vehicle.plate)).toEqual(['70-4444']);
    expect(dvrFilter(rows, 'ok', f)).toHaveLength(2);
    expect(dvrFilter(rows, 'all', { ...f, plate: '702222' })).toHaveLength(1);
    expect(dvrFilter(rows, 'all', { ...f, driver: 'ประจำ' })).toHaveLength(1);
    expect(dvrFilter(rows, 'all', { ...f, res: 'NONE' })).toHaveLength(1);
  });
});

describe('ผลตรวจรถก่อนออก — drawer', () => {
  const drawer = (r: DvirReport, canWrite = true) => {
    const fns = { onOpenWo: vi.fn(), onOverride: vi.fn(), onWo: vi.fn() };
    wrap(
      <DvirDrawer
        r={r}
        tab="sum"
        onTab={() => {}}
        canWrite={canWrite}
        busy={false}
        onClose={() => {}}
        onVehicle={() => {}}
        {...fns}
      />,
    );
    return fns;
  };
  it('ข้อวิกฤต: แถบเตือนแบบไม่บล็อก (ไม่ใช่ "ห้ามจ่ายงาน") · ข้อบกพร่องรายข้อ · ดู WO + อนุญาตออกรถ', () => {
    const fns = drawer(report());
    expect(screen.getByRole('alert').textContent).toContain('ออกรถได้เมื่อระบุเหตุผล');
    expect(document.body.textContent).not.toContain('ห้ามจ่ายงาน');
    expect(screen.getByText('ข้อบกพร่อง 1 · วิกฤต')).toBeTruthy();
    expect(screen.getByText('เบรกและเบรกมือ · เบรกต่ำ')).toBeTruthy();
    expect(screen.getByText('182,450 กม.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'อนุญาตออกรถ' }));
    expect(fns.onOverride).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'ดู WO-6912-0003' }));
    expect(fns.onWo).toHaveBeenCalledWith('wo_1');
    expect(screen.queryByRole('button', { name: 'เปิดใบสั่งซ่อม' })).toBeNull();
  });
  it('ไม่วิกฤต ยังไม่มีใบ → เปิดใบสั่งซ่อม · ไม่มีสิทธิ์ = ไม่มีปุ่ม', () => {
    const r = report({
      result: 'PASS_WITH_DEFECTS',
      criticalDefectCount: 0,
      workOrder: null,
      actions: ['open_work_order'],
    });
    const fns = drawer(r);
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'เปิดใบสั่งซ่อม' }));
    expect(fns.onOpenWo).toHaveBeenCalled();
  });
  it('เลขไมล์ติดธง → แสดงในข้อมูล · รอรูปจากแอป', () => {
    drawer(report({ odometerFlag: 'BACKWARDS', attachmentsPending: 1 }));
    expect(document.body.textContent).toContain('น้อยกว่าเลขไมล์ก่อนหน้า');
    expect(document.body.textContent).toContain('รอรูปจากแอป 1 รูป');
  });
  it('ไม่มีสิทธิ์เขียน = ไม่มีปุ่มเปิดใบ/อนุญาต · บันทึกแทนแสดงผู้บันทึก', () => {
    drawer(
      report({ recordedVia: 'WEB', recordedBy: { id: 'usr_1', name: 'พรทิพย์ ศรีวงศ์' } }),
      false,
    );
    expect(screen.queryByRole('button', { name: 'อนุญาตออกรถ' })).toBeNull();
    expect(screen.getByText('สมศักดิ์ ตรวจดี (บันทึกแทนโดย พรทิพย์ ศรีวงศ์)')).toBeTruthy();
  });
});

describe('อนุญาตออกรถ', () => {
  it('เหตุผล ≥ 10 ตัวอักษรจึงกดได้ (เกณฑ์ override ของระบบ)', () => {
    const onOk = vi.fn();
    wrap(<OverrideDialog r={report()} busy={false} error={null} onClose={() => {}} onOk={onOk} />);
    const ok = screen.getAllByRole('button', { name: 'อนุญาตออกรถ' }).at(-1)!;
    expect((ok as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'ช่างตรวจ' } });
    expect((ok as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'ช่างตรวจเบรกแล้ว' } });
    expect((ok as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(ok);
    expect(onOk).toHaveBeenCalledWith('ช่างตรวจเบรกแล้ว');
  });
});
