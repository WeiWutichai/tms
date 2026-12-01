import { describe, expect, it } from 'vitest';
import {
  cashAdvanceBalance,
  cashAdvanceNext,
  checkCashAdvanceMovement,
  type CashAdvanceLedgerInput,
} from './cash-advance';

const P = (amount: string, voided = false) => ({ kind: 'PAYOUT' as const, amount, voided });
const R = (amount: string, voided = false) => ({ kind: 'REFUND' as const, amount, voided });
const E = (
  amount: string,
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'VOIDED' = 'APPROVED',
) => ({
  amount,
  status,
});

/** P2D-ST5-T04 เกณฑ์ตรวจรับ: ตารางกรณียอดคงเหลือ (ทศนิยม 2 ตำแหน่ง, ตีกลับ, คืนบางส่วน) */
describe('cashAdvanceBalance — ยอดคงเหลือ = รับ − เคลียร์แล้ว − คืน', () => {
  const cases: {
    name: string;
    input: CashAdvanceLedgerInput;
    balance: string;
    used: string;
    diff: string;
    refundDue: string;
    topUpDue: string;
  }[] = [
    {
      name: 'เบิกแล้ว ยังไม่มีค่าใช้จ่าย',
      input: { movements: [P('3000.00')], expenses: [] },
      balance: '3000.00',
      used: '0.00',
      diff: '3000.00',
      refundDue: '3000.00',
      topUpDue: '0.00',
    },
    {
      name: 'ทศนิยม 2 ตำแหน่ง (0.10 + 0.20 ไม่เพี้ยนแบบ float)',
      input: { movements: [P('0.30')], expenses: [E('0.10'), E('0.20')] },
      balance: '0.00',
      used: '0.30',
      diff: '0.00',
      refundDue: '0.00',
      topUpDue: '0.00',
    },
    {
      name: 'เคลียร์แล้วใช้น้อยกว่าเบิก → คนขับคืน (ต้นแบบ ADV-2611-0021 3,000 / 2,860)',
      input: { movements: [P('3000.00')], expenses: [E('420.00'), E('2140.00'), E('300.00')] },
      balance: '140.00',
      used: '2860.00',
      diff: '140.00',
      refundDue: '140.00',
      topUpDue: '0.00',
    },
    {
      name: 'ใช้เกินเบิก → บริษัทจ่ายเพิ่ม (2,500 / 2,980.55)',
      input: { movements: [P('2500.00')], expenses: [E('2980.55')] },
      balance: '-480.55',
      used: '2980.55',
      diff: '-480.55',
      refundDue: '0.00',
      topUpDue: '480.55',
    },
    {
      name: 'รออนุมัติ: รอตรวจไม่ลดยอดคงเหลือ แต่นับใน "ใช้จริง"/ส่วนต่าง',
      input: { movements: [P('3000.00')], expenses: [E('1000.25', 'PENDING')] },
      balance: '3000.00',
      used: '1000.25',
      diff: '1999.75',
      refundDue: '1999.75',
      topUpDue: '0.00',
    },
    {
      name: 'ตีกลับ: รายการที่ถูกยกเลิก/ปฏิเสธไม่นับ',
      input: {
        movements: [P('2000.00')],
        expenses: [E('500.00', 'VOIDED'), E('300.00', 'REJECTED'), E('700.00', 'PENDING')],
      },
      balance: '2000.00',
      used: '700.00',
      diff: '1300.00',
      refundDue: '1300.00',
      topUpDue: '0.00',
    },
    {
      name: 'คืนบางส่วน 2 ครั้ง (40.00 + 60.50) จากที่ต้องคืน 140.00',
      input: {
        movements: [P('3000.00'), R('40.00'), R('60.50')],
        expenses: [E('2860.00')],
      },
      balance: '39.50',
      used: '2860.00',
      diff: '39.50',
      refundDue: '39.50',
      topUpDue: '0.00',
    },
    {
      name: 'คืนครบ → ปิดยอด 0.00',
      input: { movements: [P('3000.00'), R('140.00')], expenses: [E('2860.00')] },
      balance: '0.00',
      used: '2860.00',
      diff: '0.00',
      refundDue: '0.00',
      topUpDue: '0.00',
    },
    {
      name: 'จ่ายเพิ่มให้คนขับ (PAYOUT ครั้งที่ 2) ปิดยอดที่ใช้เกิน',
      input: { movements: [P('2500.00'), P('480.55')], expenses: [E('2980.55')] },
      balance: '0.00',
      used: '2980.55',
      diff: '0.00',
      refundDue: '0.00',
      topUpDue: '0.00',
    },
    {
      name: 'คืนเงินทอนก่อนเคลียร์ (แอป M16) แล้วค่อยส่งเคลียร์',
      input: { movements: [P('4000.00'), R('350.00')], expenses: [E('3650.00', 'PENDING')] },
      balance: '3650.00',
      used: '3650.00',
      diff: '0.00',
      refundDue: '0.00',
      topUpDue: '0.00',
    },
    {
      name: 'รายการเงินที่ถูกยกเลิกไม่นับ',
      input: { movements: [P('1000.00'), P('500.00', true), R('100.00', true)], expenses: [] },
      balance: '1000.00',
      used: '0.00',
      diff: '1000.00',
      refundDue: '1000.00',
      topUpDue: '0.00',
    },
    {
      name: 'ยอดใหญ่ใกล้เพดาน numeric(14,2)',
      input: { movements: [P('999999999999.99')], expenses: [E('0.01')] },
      balance: '999999999999.98',
      used: '0.01',
      diff: '999999999999.98',
      refundDue: '999999999999.98',
      topUpDue: '0.00',
    },
  ];
  for (const c of cases)
    it(c.name, () => {
      const b = cashAdvanceBalance(c.input);
      expect(b.balance).toBe(c.balance);
      expect(b.used).toBe(c.used);
      expect(b.diff).toBe(c.diff);
      expect(b.refundDue).toBe(c.refundDue);
      expect(b.topUpDue).toBe(c.topUpDue);
      // ทุกค่าเป็นทศนิยม 2 ตำแหน่ง
      for (const v of Object.values(b)) expect(v).toMatch(/^-?\d+\.\d{2}$/);
    });

  it('ยอดติดลบหรือผิดรูปแบบ → RangeError (ไม่เดา)', () => {
    expect(() => cashAdvanceBalance({ movements: [P('-1.00')], expenses: [] })).toThrow(RangeError);
    expect(() => cashAdvanceBalance({ movements: [P('1.005')], expenses: [] })).toThrow(RangeError);
  });
});

describe('cashAdvanceNext — state machine', () => {
  it.each([
    ['PAID', 'submit', 'SUBMITTED'],
    ['CLEARING', 'submit', 'SUBMITTED'],
    ['SUBMITTED', 'approve', 'CLEARED'],
    ['SUBMITTED', 'return', 'CLEARING'],
    ['PAID', 'cancel', 'CANCELLED'],
    ['CLEARING', 'cancel', 'CANCELLED'],
    ['PAID', 'link_expense', 'CLEARING'],
  ] as const)('%s --%s--> %s', (from, action, to) => {
    expect(cashAdvanceNext(from, action)).toBe(to);
  });
  it.each([
    ['SUBMITTED', 'submit'],
    ['CLEARED', 'submit'],
    ['PAID', 'approve'],
    ['CLEARING', 'approve'],
    ['CLEARED', 'approve'],
    ['CLEARING', 'return'],
    ['SUBMITTED', 'cancel'],
    ['CLEARED', 'cancel'],
    ['CANCELLED', 'submit'],
    ['CLEARED', 'link_expense'],
    ['CANCELLED', 'link_expense'],
  ] as const)('%s --%s--> ไม่ได้', (from, action) => {
    expect(cashAdvanceNext(from, action)).toBeNull();
  });
});

describe('checkCashAdvanceMovement — คืน/จ่ายเพิ่ม', () => {
  const led = (input: CashAdvanceLedgerInput) => cashAdvanceBalance(input);
  it('คืนบางส่วนได้ · คืนเกินส่วนต่างไม่ได้', () => {
    const l = led({ movements: [P('3000.00')], expenses: [E('2860.00')] });
    expect(checkCashAdvanceMovement('CLEARED', l, 'REFUND', '100.00')).toBeNull();
    expect(checkCashAdvanceMovement('CLEARED', l, 'REFUND', '140.00')).toBeNull();
    expect(checkCashAdvanceMovement('CLEARED', l, 'REFUND', '140.01')).toBe('refund_exceeds_due');
  });
  it('จ่ายเพิ่มหลังเคลียร์ไม่เกินยอดที่ต้องจ่าย · ก่อนเคลียร์เบิกเพิ่มได้', () => {
    const l = led({ movements: [P('2500.00')], expenses: [E('2980.55')] });
    expect(checkCashAdvanceMovement('CLEARED', l, 'PAYOUT', '480.55')).toBeNull();
    expect(checkCashAdvanceMovement('CLEARED', l, 'PAYOUT', '480.56')).toBe('topup_exceeds_due');
    const open = led({ movements: [P('1000.00')], expenses: [] });
    expect(checkCashAdvanceMovement('PAID', open, 'PAYOUT', '5000.00')).toBeNull();
  });
  it('รออนุมัติ: จ่ายเพิ่มไม่ได้ (ต้องตีกลับก่อน) · รับคืนได้', () => {
    const l = led({ movements: [P('1000.00')], expenses: [E('400.00', 'PENDING')] });
    expect(checkCashAdvanceMovement('SUBMITTED', l, 'PAYOUT', '1.00')).toBe('invalid_state');
    expect(checkCashAdvanceMovement('SUBMITTED', l, 'REFUND', '600.00')).toBeNull();
  });
  it('ยอด 0 / ยกเลิกแล้ว ไม่ได้', () => {
    const l = led({ movements: [P('1000.00')], expenses: [] });
    expect(checkCashAdvanceMovement('PAID', l, 'REFUND', '0.00')).toBe('amount_not_positive');
    expect(checkCashAdvanceMovement('CANCELLED', l, 'REFUND', '1.00')).toBe('invalid_state');
  });
});
