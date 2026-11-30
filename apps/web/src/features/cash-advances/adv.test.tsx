import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n';
import type { CashAdvance } from './useCashAdvances';

/** P2D-ST5-T04 หน้า "เงินเบิกคนขับ" (ต้นแบบ v4 `adv`): ตัวช่วยยอด + drawer ตามสถานะ (เคลียร์ / อนุมัติ-ตีกลับ + เหตุผล / รับคืน) */
const state: { a: CashAdvance | null } = { a: null };
const submit = vi.fn();
const decide = vi.fn();
vi.mock('./useCashAdvances', async (orig) => {
  const real = await orig<typeof import('./useCashAdvances')>();
  return {
    ...real,
    useCashAdvance: () => ({ data: state.a, refetch: vi.fn(), isError: false }),
    useSubmitCashAdvance: () => ({ mutate: submit, isPending: false, error: null }),
    useCashAdvanceDecision: () => ({
      mutate: decide,
      isPending: false,
      error: null,
      reset: vi.fn(),
    }),
    useCashAdvanceMovement: () => ({ mutate: vi.fn(), isPending: false, error: null }),
  };
});
const { listStatus, previewDiff, toSatang, fromSatang, countOf } = await import('./adv');
const { CashAdvanceDrawer } = await import('./CashAdvanceDrawer');

const base = {
  id: 'cadv_1',
  advanceNo: 'ADV-6911-0021',
  status: 'PAID',
  driverId: 'drv_1',
  driverName: 'สมชาย ใจดี',
  tripId: 'trp_1',
  tripNo: 'TRP-2611-0041',
  advanceDate: '2026-11-30',
  purpose: null,
  amounts: {
    received: '3000.00',
    cleared: '0.00',
    pending: '0.00',
    refunded: '0.00',
    used: '0.00',
    balance: '3000.00',
    diff: '3000.00',
    refundDue: '3000.00',
    topUpDue: '0.00',
  },
  missingReceipts: 0,
  createdAt: '2026-11-30T01:00:00Z',
  version: 1,
  expenses: [],
  movements: [
    {
      id: 'cadm_1',
      kind: 'PAYOUT',
      amount: '3000.00',
      method: 'CASH',
      paidAt: '2026-11-30T01:00:00Z',
      reference: null,
      note: null,
      source: 'MANUAL',
      createdByName: 'บัญชี',
      createdAt: '2026-11-30T01:00:00Z',
    },
  ],
  reviews: [],
  createdByName: 'บัญชี',
  submittedAt: null,
  submittedByName: null,
  decidedAt: null,
  decisionReason: null,
  cancelledAt: null,
  cancelReason: null,
  warnings: [],
} as unknown as CashAdvance;

const wrap = (n: ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nProvider>{n}</I18nProvider>
    </QueryClientProvider>,
  );
const drawer = (p: { canWrite?: boolean; canApprove?: boolean } = {}) =>
  wrap(
    <CashAdvanceDrawer
      id="cadv_1"
      canWrite={p.canWrite ?? true}
      canApprove={p.canApprove ?? true}
      onClose={() => {}}
      onToast={() => {}}
    />,
  );

beforeEach(() => {
  submit.mockReset();
  decide.mockReset();
});

describe('adv helpers', () => {
  it('แท็บ ∩ ตัวกรองสถานะ · ไม่มีส่วนร่วม = null', () => {
    expect(listStatus('all', '')).toBe('');
    expect(listStatus('all', 'CANCELLED')).toBe('CANCELLED');
    expect(listStatus('SUBMITTED', '')).toBe('SUBMITTED');
    expect(listStatus('SUBMITTED', 'PAID')).toBeNull();
  });
  it('เงินเป็นสตางค์ (ไม่ใช้ float) · พรีวิวส่วนต่าง = รับ − ใช้จริง − คืน', () => {
    expect(toSatang('1,234.5')).toBe(123450n);
    expect(toSatang('1.005')).toBeNull();
    expect(fromSatang(-48055n)).toBe('-480.55');
    expect(previewDiff('3000.00', '0.00', ['420', '2140.00', '300', ''], [])).toEqual({
      used: '2860.00',
      diff: '140.00',
    });
    expect(previewDiff('2500.00', '0.00', ['0.10', '0.20'], ['2980.25'])).toEqual({
      used: '2980.55',
      diff: '-480.55',
    });
    expect(previewDiff('3000.00', '140.00', [], ['2860.00']).diff).toBe('0.00');
  });
  it('จำนวนแท็บ "ทั้งหมด" = รวมทุกสถานะ', () => {
    const s = {
      counts: { PAID: 2, CLEARING: 1, SUBMITTED: 3, CLEARED: 4, CANCELLED: 1 },
      outstandingAmount: '0.00',
    };
    expect(countOf(s, 'all')).toBe(11);
    expect(countOf(s, 'SUBMITTED')).toBe(3);
    expect(countOf(undefined, 'all')).toBeUndefined();
  });
});

describe('CashAdvanceDrawer', () => {
  it('เบิกแล้ว: รายการเริ่มต้น (ทางด่วน + น้ำมัน) กรอกยอด → "เคลียร์ค่าใช้จ่าย" ส่งเฉพาะรายการที่มียอด (สตริง 2 ตำแหน่ง)', () => {
    state.a = base;
    drawer();
    expect(screen.getByText('ค่าใช้จ่ายระหว่างเที่ยว')).toBeTruthy();
    const inputs = screen.getAllByPlaceholderText('0.00');
    expect(inputs).toHaveLength(2);
    fireEvent.change(inputs[0]!, { target: { value: '420' } });
    // ส่วนต่างพรีวิว (ต้นแบบ "คนขับคืนเงิน")
    expect(screen.getAllByText('คนขับคืนเงิน').length).toBeGreaterThan(0);
    expect(screen.getByText('฿2,580.00')).toBeTruthy();
    expect(screen.getByText('1 รายการยังไม่มีใบเสร็จ ต้องให้ผู้อนุมัติยืนยัน')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /เคลียร์ค่าใช้จ่าย/ }));
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[0]![0]).toEqual({
      id: 'cadv_1',
      version: 1,
      expenses: [{ category: 'TOLL', amount: '420.00' }],
    });
  });

  it('ไม่มีรายการที่มียอด → ไม่ส่ง + ข้อความเตือน', () => {
    state.a = base;
    drawer();
    fireEvent.click(screen.getByRole('button', { name: /เคลียร์ค่าใช้จ่าย/ }));
    expect(submit).not.toHaveBeenCalled();
    expect(screen.getByText('กรอกค่าใช้จ่ายอย่างน้อย 1 รายการ')).toBeTruthy();
  });

  it('รออนุมัติ: "ตีกลับ" + "อนุมัติเคลียร์" → กล่องเหตุผลบังคับ ≥ 10 ตัวอักษร', () => {
    state.a = {
      ...base,
      status: 'SUBMITTED',
      version: 2,
      amounts: { ...base.amounts, pending: '2860.00', used: '2860.00', diff: '140.00' },
      expenses: [
        {
          id: 'cadx_1',
          category: 'TOLL',
          amount: '2860.00',
          status: 'PENDING',
          source: 'MANUAL',
          receipt: null,
          note: null,
          createdAt: '2026-11-30T02:00:00Z',
          voidedAt: null,
          voidReason: null,
        },
      ],
    } as unknown as CashAdvance;
    drawer();
    expect(screen.getByRole('button', { name: 'ตีกลับ' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /อนุมัติเคลียร์/ }));
    const dlg = screen.getByRole('dialog', { name: /อนุมัติเคลียร์ ADV-6911-0021/ });
    const box = dlg.querySelector('textarea')!;
    fireEvent.change(box, { target: { value: 'สั้น' } });
    const ok = screen.getAllByRole('button', { name: /อนุมัติเคลียร์/ }).at(-1)!;
    expect((ok as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(box, { target: { value: 'ตรวจใบเสร็จครบ ยอดถูกต้อง' } });
    fireEvent.click(ok);
    expect(decide.mock.calls[0]![0]).toEqual({
      id: 'cadv_1',
      version: 2,
      action: 'approve',
      reason: 'ตรวจใบเสร็จครบ ยอดถูกต้อง',
    });
  });

  it('ผู้ส่งเคลียร์เอง: ปุ่มอนุมัติปิด + เหตุผล · ไม่มีปุ่มตีกลับ · เมนู ⋯ มีเสมอ', () => {
    state.a = { ...base, status: 'SUBMITTED', submittedBySelf: true } as unknown as CashAdvance;
    drawer();
    const ok = screen.getByRole('button', { name: /อนุมัติเคลียร์/ }) as HTMLButtonElement;
    expect(ok.disabled).toBe(true);
    expect(ok.title).toBe('คุณเป็นผู้ส่งเคลียร์รายการนี้ ต้องให้ผู้อื่นอนุมัติหรือตีกลับ');
    expect(screen.queryByRole('button', { name: 'ตีกลับ' })).toBeNull();
    expect(screen.getByRole('button', { name: 'เพิ่มเติม' })).toBeTruthy();
  });

  it('รออนุมัติ แต่ไม่มีสิทธิ์อนุมัติ → ไม่มีปุ่ม', () => {
    state.a = { ...base, status: 'SUBMITTED' } as unknown as CashAdvance;
    drawer({ canApprove: false });
    expect(screen.queryByRole('button', { name: 'ตีกลับ' })).toBeNull();
  });

  it('เคลียร์แล้วมีส่วนต่าง → "บันทึกรับคืน" · ตีกลับล่าสุดแสดงเหตุผลเมื่อรอเคลียร์', () => {
    state.a = {
      ...base,
      status: 'CLEARED',
      amounts: {
        ...base.amounts,
        cleared: '2860.00',
        used: '2860.00',
        balance: '140.00',
        diff: '140.00',
        refundDue: '140.00',
      },
    } as unknown as CashAdvance;
    const { unmount } = drawer();
    expect(screen.getByRole('button', { name: /บันทึกรับคืน/ })).toBeTruthy();
    unmount();
    state.a = {
      ...base,
      status: 'CLEARING',
      reviews: [
        {
          decision: 'RETURN',
          reason: 'ใบเสร็จน้ำมันไม่ชัด',
          decidedByName: 'ผู้อนุมัติ',
          decidedAt: '2026-11-30T03:00:00Z',
        },
      ],
    } as unknown as CashAdvance;
    drawer();
    expect(screen.getByText('ตีกลับให้แก้ไข: ใบเสร็จน้ำมันไม่ชัด')).toBeTruthy();
  });
});

describe('P2D-ST5-T06 รายการที่ผูกจากบันทึกน้ำมัน', () => {
  it('รายการที่ถูกตีกลับแยกแสดง (ป้าย + เหตุผล) ไม่นับในคำเตือนใบเสร็จ · เตือนคีย์ซ้ำ', () => {
    state.a = {
      ...base,
      status: 'CLEARING',
      warnings: ['possible_duplicate_fuel'],
      expenses: [
        {
          id: 'cadx_1',
          category: 'FUEL',
          amount: '500.00',
          status: 'REJECTED',
          source: 'FUEL_LOG',
          receipt: null,
          note: null,
          createdAt: '2026-11-30T02:00:00Z',
          voidedAt: null,
          voidReason: null,
          decisionReason: 'ใบเสร็จไม่ตรงกับรถ',
        },
      ],
    } as unknown as CashAdvance;
    drawer();
    expect(screen.getByText('ตีกลับ')).toBeTruthy();
    expect(screen.getByText(/ตีกลับ: ใบเสร็จไม่ตรงกับรถ/)).toBeTruthy();
    expect(screen.queryByText(/ยังไม่มีใบเสร็จ/)).toBeNull();
    expect(screen.getByText(/ตรวจว่าไม่ได้คีย์ซ้ำ/)).toBeTruthy();
  });
});
