import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n';
import type { WorkOrder } from './useWorkOrders';

/**
 * P2D-ST5-T01 ใบสั่งซ่อม (ต้นแบบ TMS v4 `wo`): แท็บ ↔ สถานะ docs/01 §4.6 · drawer (ข้อมูล · รูปจากคนขับ · ใบเสร็จอู่ · ขั้นสถานะ) ·
 * ปุ่มตามสถานะ + สิทธิ์ · dialog อนุมัติ (เหตุผล ≥ 5 + อู่) / ปิดงาน (อู่ภายนอกต้องมีเลขที่ + ไฟล์)
 */
vi.mock('../../shell/AppShell', () => ({
  useMe: () => ({ data: { tenant: { yearStyle: 'BE' }, scopes: ['*'] } }),
}));
vi.mock('../master/HistoryTab', () => ({ HistoryTab: () => <div>history</div> }));
vi.mock('../settings/useReasonCodes', () => ({
  useReasonCodes: () => ({
    data: [
      {
        id: 'rsn_a',
        category: 'WORK_ORDER_REJECT',
        status: 'active',
        label: 'ตรวจแล้วไม่ต้องซ่อม',
        requiresNote: false,
      },
      {
        id: 'rsn_b',
        category: 'WORK_ORDER_REJECT',
        status: 'active',
        label: 'ค่าซ่อมไม่คุ้ม',
        requiresNote: true,
      },
      { id: 'rsn_c', category: 'CANCEL', status: 'active', label: 'สร้างซ้ำ', requiresNote: false },
    ],
  }),
}));
// PLAN §11.1 อู่ภายนอกเลือกจากทะเบียนผู้ขาย
vi.mock('../vendors/useVendors', async (orig) => ({
  ...(await orig<typeof import('../vendors/useVendors')>()),
  useWorkshopVendors: () => ({
    data: { data: [{ id: 'ven_1', name: 'อู่ ช.ทวีการช่าง', kinds: ['GARAGE'] }] },
  }),
}));
const { woQuery } = await import('./useWorkOrders');
const { WorkOrderDrawer } = await import('./WorkOrderDrawer');
const { ApproveDialog, CloseDialog, RejectDialog } = await import('./WorkOrderDialogs');
const { reportedByMe } = await import('./useWorkOrders');

const wrap = (ui: ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nProvider>
        <MemoryRouter>{ui}</MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );

const base = (over: Partial<WorkOrder> = {}): WorkOrder => ({
  id: 'wo_1',
  woNo: 'WO-6911-0025',
  vehicle: { id: 'veh_1', plate: '70-1234', plateProvince: 'TH-10' },
  status: 'REPORTED',
  origin: 'DRIVER_REPORT',
  workType: 'BREAKDOWN',
  incidentId: null,
  incidentNo: null,
  dvirReportId: null,
  priority: 'NORMAL',
  symptom: 'แอร์ไม่เย็น',
  photos: [
    { id: 'doc_1', filename: 'a.jpg', mime: 'image/jpeg', bytes: 1200 },
    { id: 'doc_2', filename: 'b.jpg', mime: 'image/jpeg', bytes: 1200 },
  ],
  reportedVia: 'APP',
  reportedAt: '2026-11-03T06:42:00.000Z',
  reportedBy: null,
  reportedByDriver: { id: 'drv_1', name: 'สมชาย ขับดี' },
  workshopType: null,
  workshopName: null,
  vendor: null,
  maintenancePlan: null,
  odometerKm: 182340,
  estimatedAmount: '4500.00',
  totalAmount: null,
  actualInAt: null,
  actualOutAt: null,
  approvedBy: null,
  approvedAt: null,
  approvalNote: null,
  rejectReason: null,
  cancelledReason: null,
  vendorInvoiceNo: null,
  vendorInvoice: null,
  closedBy: null,
  closedAt: null,
  actions: ['approve', 'reject', 'cancel'],
  version: 1,
  createdAt: '2026-11-03T06:42:00.000Z',
  updatedAt: '2026-11-03T06:42:00.000Z',
  ...over,
});

const drawer = (
  w: WorkOrder,
  can: { write: boolean; approve: boolean; self?: boolean } = { write: true, approve: true },
  onAct = vi.fn(),
) => {
  wrap(
    <WorkOrderDrawer
      w={w}
      tab="sum"
      onTab={() => {}}
      can={can}
      busy={false}
      onClose={() => {}}
      onAct={onAct}
      onVehicle={() => {}}
    />,
  );
  return onAct;
};
const foot = () => document.querySelector('.tms-drawer__foot') as HTMLElement;

describe('ใบสั่งซ่อม — แท็บ/ตัวกรอง', () => {
  const f = { woNo: '', plate: '', workType: '', symptom: '', workshop: '', status: '' };
  it('แท็บ = สถานะ · ตัวกรองสถานะขัดกับแท็บ = ตารางว่าง · การ์ดเดือนนี้', () => {
    expect(woQuery('all', f, '')).toEqual({});
    expect(woQuery('REPORTED', f, '')).toEqual({ status: 'REPORTED' });
    expect(woQuery('all', { ...f, status: 'REJECTED', plate: '70' }, '')).toEqual({
      status: 'REJECTED',
      plate: '70',
    });
    expect(woQuery('REPORTED', { ...f, status: 'DONE' }, '')).toBeNull();
    expect(woQuery('all', f, 'cost_month')).toEqual({ period: 'cost_month' });
  });
});

describe('ใบสั่งซ่อม — drawer', () => {
  it('ใบจากคนขับ (รออนุมัติ): หัว/ข้อมูล/รูปจากคนขับ/ขั้นสถานะ · ปุ่ม ยกเลิก + ไม่อนุมัติ + อนุมัติ', () => {
    const onAct = drawer(base());
    expect(screen.getByText('ใบสั่งซ่อม · แจ้งเสีย')).toBeTruthy();
    expect(screen.getByText('WO-6911-0025')).toBeTruthy();
    expect(screen.getAllByText('รออนุมัติ').length).toBeGreaterThan(0);
    expect(screen.getByText('สมชาย ขับดี · แอปคนขับ')).toBeTruthy();
    expect(screen.getByText('182,340 กม.')).toBeTruthy();
    expect(screen.getByText('รูปจากคนขับ 1')).toBeTruthy();
    expect(screen.getByText('รูปจากคนขับ 2')).toBeTruthy();
    expect(screen.getByText('สถานะใบสั่งซ่อม')).toBeTruthy();
    // footer: ประเมินค่าใช้จ่าย + ปุ่ม
    expect(within(foot()).getByText('ประเมินค่าใช้จ่าย')).toBeTruthy();
    expect(within(foot()).getByText('฿4,500.00')).toBeTruthy();
    fireEvent.click(within(foot()).getByText('อนุมัติ'));
    fireEvent.click(within(foot()).getByText('ไม่อนุมัติ'));
    fireEvent.click(within(foot()).getByText('ยกเลิกใบสั่งซ่อม'));
    expect(onAct.mock.calls.map((c) => c[0])).toEqual(['approve', 'reject', 'cancel']);
  });

  it('ผู้แจ้งเอง (มีสิทธิ์อนุมัติ) → ไม่มีปุ่มอนุมัติ แต่ไม่อนุมัติได้ (docs/01 §4.6 ผู้อนุมัติ ≠ ผู้แจ้ง)', () => {
    drawer(base(), { write: true, approve: true, self: true });
    expect(within(foot()).queryByText('อนุมัติ')).toBeNull();
    expect(within(foot()).getByText('ไม่อนุมัติ')).toBeTruthy();
  });

  it('ไม่มีสิทธิ์อนุมัติ → ไม่มีปุ่มอนุมัติ/ไม่อนุมัติ · ไม่มีสิทธิ์เขียน → ไม่มียกเลิก', () => {
    drawer(base(), { write: true, approve: false });
    expect(within(foot()).queryByText('อนุมัติ')).toBeNull();
    expect(within(foot()).queryByText('ไม่อนุมัติ')).toBeNull();
    expect(within(foot()).getByText('ยกเลิกใบสั่งซ่อม')).toBeTruthy();
  });

  it('อนุมัติแล้ว → เริ่มซ่อม · กำลังซ่อม → ซ่อมเสร็จ · เสร็จ (อู่ภายนอกยังไม่มีใบเสร็จ) → แนบใบเสร็จ / ส่งกลับซ่อมต่อ / ปิดงาน', () => {
    const a = drawer(
      base({
        status: 'APPROVED',
        actions: ['start', 'cancel'],
        approvedAt: '2026-11-03T08:00:00Z',
      }),
    );
    fireEvent.click(within(foot()).getByText('เริ่มซ่อม'));
    expect(a).toHaveBeenLastCalledWith('start');
    document.body.innerHTML = '';
    const b = drawer(base({ status: 'IN_PROGRESS', actions: ['complete'] }));
    fireEvent.click(within(foot()).getByText('ซ่อมเสร็จ'));
    expect(b).toHaveBeenLastCalledWith('complete');
    document.body.innerHTML = '';
    const c = drawer(
      base({
        status: 'DONE',
        actions: ['rework', 'close'],
        workshopType: 'EXTERNAL',
        workshopName: 'อู่ ช.ทวีการช่าง',
      }),
    );
    expect(screen.getByText('ใบเสร็จอู่')).toBeTruthy();
    expect(screen.getByText('แนบใบเสร็จอู่ (บังคับก่อนปิดงาน)')).toBeTruthy();
    expect(within(foot()).getByText('ค่าใช้จ่ายรวม')).toBeTruthy();
    fireEvent.click(within(foot()).getByText('ส่งกลับซ่อมต่อ'));
    fireEvent.click(within(foot()).getByText('ปิดงาน'));
    fireEvent.click(within(foot()).getByText('แนบใบเสร็จอู่'));
    expect(c.mock.calls.map((x) => x[0])).toEqual(['rework', 'close', 'close']);
  });

  it('ไม่อนุมัติ: ป้าย + เหตุผล · ไม่มีปุ่มดำเนินการ (มีแต่ดูโปรไฟล์รถ)', () => {
    drawer(
      base({
        status: 'REJECTED',
        actions: [],
        rejectReason: {
          reasonCodeId: 'rsn_1',
          code: 'NOT_WORTH',
          label: 'ค่าซ่อมไม่คุ้ม',
          note: 'รถจะขาย',
        },
      }),
    );
    expect(screen.getAllByText('ไม่อนุมัติ').length).toBeGreaterThan(0);
    expect(screen.getByText('ค่าซ่อมไม่คุ้ม — รถจะขาย')).toBeTruthy();
    expect(within(foot()).getByText('ดูโปรไฟล์รถ')).toBeTruthy();
    expect(within(foot()).queryByText('อนุมัติ')).toBeNull();
  });
});

describe('ใบสั่งซ่อม — dialog', () => {
  it('ไม่อนุมัติ: เลือกเหตุผลหมวด WORK_ORDER_REJECT เท่านั้น · เหตุผลที่ต้องมีหมายเหตุกดไม่ได้จนกรอก', () => {
    const ok = vi.fn();
    wrap(<RejectDialog w={base()} busy={false} error={null} onClose={() => {}} onOk={ok} />);
    const sel = screen.getByRole('combobox') as HTMLSelectElement;
    expect([...sel.options].map((o) => o.value)).toEqual(['', 'rsn_a', 'rsn_b']);
    const btn = () => screen.getAllByText('ไม่อนุมัติ').at(-1)!.closest('button')!;
    expect(btn().disabled).toBe(true);
    fireEvent.change(sel, { target: { value: 'rsn_b' } });
    expect(btn().disabled).toBe(true);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'รถจะขาย' } });
    expect(btn().disabled).toBe(false);
    fireEvent.click(btn());
    expect(ok).toHaveBeenCalledWith({ reasonCodeId: 'rsn_b', note: 'รถจะขาย' });
  });

  it('ผู้แจ้ง = ผู้ใช้ปัจจุบัน เทียบ id สาธารณะกับ actorId', () => {
    const w = base({ reportedBy: { id: 'usr_00000000000040008000000000000a01', name: 'x' } });
    expect(reportedByMe(w, '00000000-0000-4000-8000-000000000a01')).toBe(true);
    expect(reportedByMe(w, '00000000-0000-4000-8000-000000000a02')).toBe(false);
    expect(reportedByMe(base(), '00000000-0000-4000-8000-000000000a01')).toBe(false);
  });

  it('อนุมัติ: ยอดประเมิน · ต้องเลือกอู่ (ภายใน หรือผู้ขายในทะเบียน) + เหตุผล ≥ 5', () => {
    const ok = vi.fn();
    wrap(<ApproveDialog w={base()} busy={false} error={null} onClose={() => {}} onOk={ok} />);
    expect(screen.getByText('฿4,500.00')).toBeTruthy();
    const btn = screen.getAllByText('อนุมัติ').at(-1)!.closest('button')!;
    expect(btn.disabled).toBe(true);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'ตรวจแล้ว' } });
    expect(btn.disabled).toBe(true);
    // ตัวเลือกอู่ = ยังไม่ระบุ · ภายใน · ผู้ขาย (ไม่มีช่องพิมพ์ชื่ออู่เองแล้ว)
    const sel = screen.getByRole('combobox') as HTMLSelectElement;
    expect([...sel.options].map((o) => o.textContent)).toEqual([
      'ยังไม่ระบุ',
      'ภายใน',
      'อู่ ช.ทวีการช่าง',
    ]);
    fireEvent.change(sel, { target: { value: 'ven_1' } });
    expect(screen.getAllByRole('textbox')).toHaveLength(1);
    expect(btn.disabled).toBe(false);
    fireEvent.click(btn);
    expect(ok).toHaveBeenCalledWith({
      reason: 'ตรวจแล้ว',
      workshopType: 'EXTERNAL',
      vendorId: 'ven_1',
    });
  });

  it('อนุมัติใบที่เลือกผู้ขายไว้แล้ว → ค่าเริ่ม = ผู้ขายนั้น · อู่ภายใน = ไม่ส่งผู้ขาย', () => {
    const ok = vi.fn();
    const r = wrap(
      <ApproveDialog
        w={base({
          workshopType: 'EXTERNAL',
          workshopName: 'อู่ ช.ทวีการช่าง',
          vendor: { id: 'ven_1', code: 'VEN-0001', name: 'อู่ ช.ทวีการช่าง' },
        })}
        busy={false}
        error={null}
        onClose={() => {}}
        onOk={ok}
      />,
    );
    expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('ven_1');
    r.unmount();
    wrap(<ApproveDialog w={base()} busy={false} error={null} onClose={() => {}} onOk={ok} />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'ซ่อมเองได้' } });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'INTERNAL' } });
    fireEvent.click(screen.getAllByText('อนุมัติ').at(-1)!.closest('button')!);
    expect(ok).toHaveBeenCalledWith({ reason: 'ซ่อมเองได้', workshopType: 'INTERNAL' });
  });

  it('ปิดงาน: อู่ภายนอกต้องมีเลขที่ + ไฟล์ · อู่ภายในกรอกยอดอย่างเดียว · ยอดเงินผิดรูปแบบกดไม่ได้', () => {
    const ok = vi.fn();
    const ext = base({ status: 'DONE', workshopType: 'EXTERNAL', workshopName: 'อู่ ก' });
    const r = wrap(<CloseDialog w={ext} busy={false} error={null} onClose={() => {}} onOk={ok} />);
    const btn = () => screen.getAllByText('ปิดงาน').at(-1)!.closest('button')!;
    expect(btn().disabled).toBe(true);
    r.unmount();
    wrap(
      <CloseDialog
        w={base({ status: 'DONE', workshopType: 'INTERNAL' })}
        busy={false}
        error={null}
        onClose={() => {}}
        onOk={ok}
      />,
    );
    const [total] = screen.getAllByRole('textbox');
    fireEvent.change(total!, { target: { value: '1,234.567' } });
    expect(btn().disabled).toBe(true);
    fireEvent.change(total!, { target: { value: '1,234.50' } });
    expect(btn().disabled).toBe(false);
    fireEvent.click(btn());
    expect(ok).toHaveBeenCalledWith({ totalAmount: '1234.50' });
  });
});
