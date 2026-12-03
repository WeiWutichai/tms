import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n';
import type { Incident } from './useIncidents';

/**
 * P2D-ST5-T02 อุบัติเหตุและเคลม (ต้นแบบ TMS v4 `acc`): แท็บ ↔ ขั้นของเคส · drawer (ข้อมูล · เคลมประกัน · ขั้นตอนเคส) ·
 * footer/ปุ่มตามสถานะ + สิทธิ์ · ฟอร์มผลเคลม (ยอดอนุมัติ ≤ ยอดเรียกร้อง · เหตุผลปฏิเสธ ≥ 5) · สรุปผล (ฝ่ายผิด + ใบสั่งซ่อม บังคับ)
 */
vi.mock('../../shell/AppShell', () => ({
  useMe: () => ({ data: { tenant: { yearStyle: 'BE' }, scopes: ['*'] } }),
}));
vi.mock('../master/HistoryTab', () => ({ HistoryTab: () => <div>history</div> }));
vi.mock('../../api', async (orig) => ({
  ...(await orig<typeof import('../../api')>()),
  api: { GET: vi.fn(async () => ({ data: { data: [] }, response: { ok: true } })) },
}));
const { accQuery } = await import('./useIncidents');
const { IncidentDrawer } = await import('./IncidentDrawer');
const { ClaimActDrawer, SummaryDrawer } = await import('./IncidentDialogs');

const wrap = (ui: ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nProvider>
        <MemoryRouter>{ui}</MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );

const claim = (over: Partial<Incident['claim']> = {}): Incident['claim'] => ({
  status: 'NONE',
  claimType: null,
  insurer: null,
  policyNo: null,
  insuranceDocumentId: null,
  claimNo: null,
  filedOn: null,
  claimAmount: null,
  deductibleAmount: null,
  approvedAmount: null,
  paidAmount: null,
  paidOn: null,
  paidRef: null,
  rejectedReason: null,
  documents: [],
  ...over,
});
const base = (over: Partial<Incident> = {}): Incident => ({
  id: 'inc_1',
  incidentNo: 'ACC-2611-0007',
  status: 'OPEN',
  stage: 'REPORTED',
  source: 'DRIVER_APP',
  vehicle: { id: 'veh_1', plate: '72-8803', plateProvince: 'TH-10', ownership: 'OWN' },
  driver: { id: 'drv_1', name: 'กิตติ ทองคำ' },
  trip: { id: 'trp_1', label: 'TRP-2611-0039' },
  occurredAt: '2026-11-02T07:20:00.000Z',
  locationText: 'ถ.บางนา-ตราด กม.42 ขาออก',
  lat: null,
  lng: null,
  incidentType: 'COLLISION',
  severity: 'MODERATE',
  description: 'เฉี่ยวท้ายรถเก๋ง ไม่มีผู้บาดเจ็บ',
  photos: [{ id: 'doc_1', filename: 'a.jpg', mime: 'image/jpeg', bytes: 1200 }],
  policeReportNo: '2611/0457',
  policeStation: 'บก.ทล.',
  policeReport: null,
  thirdParty: { name: 'นางสาวกนกพร ศรีสุข', plate: '6กข 4410', insurer: 'ไทยวิวัฒน์' },
  atFault: null,
  claim: claim(),
  estimatedDamage: null,
  ownExpenseAmount: null,
  workOrders: [],
  reportedBy: null,
  closedBy: null,
  closedAt: null,
  closeNote: null,
  actions: ['file_claim', 'summarize', 'close'],
  warnings: [],
  version: 1,
  createdAt: '2026-11-02T07:21:00.000Z',
  updatedAt: '2026-11-02T07:21:00.000Z',
  ...over,
});

const drawer = (i: Incident, canWrite = true) => {
  const fns = { onClaim: vi.fn(), onClaimAct: vi.fn(), onSummary: vi.fn(), onWo: vi.fn() };
  wrap(
    <IncidentDrawer
      i={i}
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
const foot = () => document.querySelector('.tms-drawer__foot') as HTMLElement;

describe('อุบัติเหตุ — แท็บ/ตัวกรอง', () => {
  const f = { incidentNo: '', source: '', plate: '', driver: '', stage: '' };
  it('แท็บ = ขั้นของเคส · ตัวกรองสถานะขัดกับแท็บ = ตารางว่าง', () => {
    expect(accQuery('all', f)).toEqual({});
    expect(accQuery('REPAIRING', f)).toEqual({ stage: 'REPAIRING' });
    expect(accQuery('all', { ...f, stage: 'CLOSED', source: 'DRIVER_APP' })).toEqual({
      stage: 'CLOSED',
      source: 'DRIVER_APP',
    });
    expect(accQuery('REPORTED', { ...f, stage: 'CLOSED' })).toBeNull();
  });
});

describe('อุบัติเหตุ — drawer', () => {
  it('แจ้งเหตุจากแอปคนขับ: หัว/ข้อมูล/ยังไม่ยื่นเคลม · footer สรุปผล + ยื่นเคลม', () => {
    const fns = drawer(base());
    expect(screen.getByText('อุบัติเหตุ · ที่มา: แอปคนขับ')).toBeTruthy();
    expect(screen.getByText('ACC-2611-0007')).toBeTruthy();
    expect(screen.getAllByText('แจ้งเหตุ').length).toBeGreaterThan(0);
    expect(screen.getByText('ชน / เฉี่ยวชน · ปานกลาง')).toBeTruthy();
    expect(screen.getByText('นางสาวกนกพร ศรีสุข 6กข 4410 · ไทยวิวัฒน์')).toBeTruthy();
    expect(screen.getByText('บก.ทล. 2611/0457')).toBeTruthy();
    expect(screen.getByText('รอสรุป')).toBeTruthy();
    expect(screen.getByText('ยังไม่ได้ยื่นเคลม')).toBeTruthy();
    expect(screen.getByText('ขั้นตอนเคส')).toBeTruthy();
    // ต้นแบบ: footer ไม่มีข้อความซ้ายเมื่อยังไม่ยื่นเคลม
    expect(foot().textContent).not.toContain('ยังไม่ยื่นเคลม');
    fireEvent.click(screen.getByRole('button', { name: 'สรุปผล / ปิดเคส' }));
    expect(fns.onSummary).toHaveBeenCalled();
    const claimBtns = screen.getAllByRole('button', { name: /ยื่นเคลม/ });
    fireEvent.click(claimBtns[claimBtns.length - 1]!);
    expect(fns.onClaim).toHaveBeenCalled();
  });

  it('เคลมยื่นแล้ว: การ์ดเคลม + ปุ่ม ประกันอนุมัติ/ปฏิเสธ · footer ยอดเรียกร้องรวม + เปิด WO', () => {
    const fns = drawer(
      base({
        status: 'CLAIMING',
        stage: 'REPAIRING',
        claim: claim({
          status: 'FILED',
          claimType: 'OWN_POLICY',
          insurer: 'วิริยะประกันภัย',
          policyNo: 'POL-1',
          filedOn: '2026-11-03',
          claimAmount: '48500.00',
          deductibleAmount: '5000.00',
        }),
        workOrders: [{ id: 'wo_1', woNo: 'WO-2611-0024', status: 'IN_PROGRESS' }],
        actions: ['claim_review', 'claim_approve', 'claim_reject', 'summarize'],
      }),
    );
    expect(screen.getAllByText('ซ่อม').length).toBeGreaterThan(0);
    expect(screen.getByText('ประกันเรา')).toBeTruthy();
    expect(screen.getByTestId('acc-claim-status').textContent).toBe('ยื่นแล้ว');
    expect(screen.getByText('ค่าเสียหายส่วนแรก ฿5,000.00')).toBeTruthy();
    expect(foot().textContent).toContain('ยอดเรียกร้องรวม');
    expect(foot().textContent).toContain('฿48,500.00');
    fireEvent.click(screen.getByRole('button', { name: 'ประกันอนุมัติ' }));
    expect(fns.onClaimAct).toHaveBeenCalledWith('appr');
    fireEvent.click(screen.getByRole('button', { name: 'ปฏิเสธ' }));
    expect(fns.onClaimAct).toHaveBeenCalledWith('rej');
    fireEvent.click(screen.getByRole('button', { name: 'เปิด WO-2611-0024' }));
    expect(fns.onWo).toHaveBeenCalledWith('wo_1');
  });

  it('ไม่มีสิทธิ์เขียน = ไม่มีปุ่มดำเนินการ · ปิดแล้ว = รับเงินเคลมแล้ว', () => {
    drawer(
      base({
        status: 'CLOSED',
        stage: 'CLOSED',
        atFault: 'THIRD_PARTY',
        claim: claim({
          status: 'PAID',
          claimAmount: '4600.00',
          paidAmount: '4600.00',
          paidOn: '2026-11-01',
        }),
        actions: [],
      }),
      false,
    );
    expect(foot().textContent).toContain('รับเงินเคลมแล้ว');
    expect(foot().textContent).toContain('฿4,600.00');
    expect(screen.queryByRole('button', { name: 'สรุปผล / ปิดเคส' })).toBeNull();
    expect(screen.getByText('คู่กรณีผิด')).toBeTruthy();
  });
});

describe('อุบัติเหตุ — ฟอร์ม', () => {
  const filed = base({
    status: 'CLAIMING',
    stage: 'CLAIM_FILED',
    claim: claim({
      status: 'FILED',
      claimType: 'OWN_POLICY',
      insurer: 'วิริยะประกันภัย',
      claimAmount: '48500.00',
      deductibleAmount: '5000.00',
    }),
  });

  it('ประกันอนุมัติ: เติมยอดเรียกร้อง − ส่วนแรก · เกินยอดเรียกร้อง/ไม่มีเลขเคลม = ส่งไม่ได้', () => {
    const onOk = vi.fn();
    wrap(
      <ClaimActDrawer
        i={filed}
        act="appr"
        busy={false}
        error={null}
        onClose={() => {}}
        onOk={onOk}
      />,
    );
    const amt = document.querySelector('input[name=approvedAmount]') as HTMLInputElement;
    expect(amt.value).toBe('43,500.00');
    fireEvent.change(amt, { target: { value: '50000' } });
    fireEvent.click(screen.getByRole('button', { name: 'บันทึก' }));
    expect(onOk).not.toHaveBeenCalled();
    expect(screen.getByText('เกินยอดเรียกร้อง ฿48,500.00')).toBeTruthy();
    fireEvent.change(amt, { target: { value: '43500' } });
    fireEvent.change(document.querySelector('input[name=claimNo]')!, {
      target: { value: 'CL-26-88412' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'บันทึก' }));
    expect(onOk).toHaveBeenCalledWith(
      'claim-approve',
      { approvedAmount: '43500', claimNo: 'CL-26-88412' },
      expect.stringContaining('CL-26-88412'),
    );
  });

  it('ประกันปฏิเสธ: เหตุผล ≥ 5 ตัวอักษร', () => {
    const onOk = vi.fn();
    wrap(
      <ClaimActDrawer
        i={filed}
        act="rej"
        busy={false}
        error={null}
        onClose={() => {}}
        onOk={onOk}
      />,
    );
    const why = document.querySelector('textarea[name=reason]') as HTMLTextAreaElement;
    fireEvent.change(why, { target: { value: 'ไม่' } });
    fireEvent.click(screen.getByRole('button', { name: 'บันทึก' }));
    expect(onOk).not.toHaveBeenCalled();
    expect(screen.getByText('ระบุเหตุผลอย่างน้อย 5 ตัวอักษร')).toBeTruthy();
    fireEvent.change(why, { target: { value: 'อยู่นอกความคุ้มครอง' } });
    fireEvent.click(screen.getByRole('button', { name: 'บันทึก' }));
    expect(onOk).toHaveBeenCalledWith(
      'claim-reject',
      { reason: 'อยู่นอกความคุ้มครอง' },
      expect.any(String),
    );
  });

  it('สรุปผล: ฝ่ายผิด + ใบสั่งซ่อมบังคับ · ส่วนที่เราจ่ายเอง · บันทึกและปิดเคส', () => {
    const onOk = vi.fn();
    wrap(
      <SummaryDrawer i={base()} canWo busy={false} error={null} onClose={() => {}} onOk={onOk} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'บันทึกและปิดเคส' }));
    expect(onOk).not.toHaveBeenCalled();
    fireEvent.change(document.querySelector('select[name=atFault]')!, {
      target: { value: 'SHARED' },
    });
    fireEvent.change(document.querySelector('input[name=ownExpenseAmount]')!, {
      target: { value: '3,000.00' },
    });
    fireEvent.change(document.querySelector('select[name=workOrderId]')!, {
      target: { value: 'none' },
    });
    // ไม่มีเคลม + ไม่ต้องซ่อม → หมายเหตุบังคับ
    fireEvent.click(screen.getByRole('button', { name: 'บันทึกและปิดเคส' }));
    expect(onOk).not.toHaveBeenCalled();
    expect(screen.getByText('ระบุหมายเหตุอย่างน้อย 5 ตัวอักษร')).toBeTruthy();
    fireEvent.change(document.querySelector('textarea[name=note]')!, {
      target: { value: 'แจ้งผิดคัน' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'บันทึกและปิดเคส' }));
    expect(onOk).toHaveBeenCalledWith(true, {
      atFault: 'SHARED',
      ownExpenseAmount: '3000.00',
      note: 'แจ้งผิดคัน',
    });
    // เปิดใบสั่งซ่อมใหม่ = openWorkOrder
    fireEvent.change(document.querySelector('select[name=workOrderId]')!, {
      target: { value: 'new' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'บันทึกสรุป' }));
    expect(onOk).toHaveBeenLastCalledWith(false, {
      atFault: 'SHARED',
      ownExpenseAmount: '3000.00',
      openWorkOrder: true,
    });
  });

  it('รับเงิน: ทศนิยมเกิน 2 ตำแหน่ง = ข้อความที่ถูกต้อง · เกินยอดอนุมัติ = เตือนแล้วยืนยัน', () => {
    const onOk = vi.fn();
    const appr = base({
      status: 'CLAIMING',
      stage: 'INSURER_APPROVED',
      claim: claim({ status: 'APPROVED', claimAmount: '48500.00', approvedAmount: '43500.00' }),
    });
    wrap(
      <ClaimActDrawer
        i={appr}
        act="got"
        busy={false}
        error={null}
        onClose={() => {}}
        onOk={onOk}
      />,
    );
    const amt = document.querySelector('input[name=paidAmount]') as HTMLInputElement;
    fireEvent.change(amt, { target: { value: '100.123' } });
    fireEvent.click(screen.getByRole('button', { name: 'บันทึก' }));
    expect(screen.getByText('ตัวเลขไม่เกินทศนิยม 2 ตำแหน่ง')).toBeTruthy();
    expect(onOk).not.toHaveBeenCalled();
    // เกินยอดอนุมัติ → เตือนก่อน (ไม่บล็อก) กดบันทึกอีกครั้ง = ยืนยัน (spec/06 FLT-K ข้อ 8)
    fireEvent.change(amt, { target: { value: '50000' } });
    fireEvent.click(screen.getByRole('button', { name: 'บันทึก' }));
    expect(screen.getByTestId('acc-over-appr').textContent).toContain('฿43,500.00');
    expect(onOk).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'บันทึก' }));
    expect(onOk).toHaveBeenCalledWith(
      'claim-pay',
      { paidAmount: '50000', paidOn: expect.any(String) },
      expect.any(String),
    );
  });
});
