/**
 * เงินเบิกล่วงหน้าคนขับ (P2D-ST5-T04 — docs/04 F7 "Cash advance", E2 M8 "ยอดเงินเบิกคงเหลือ", E2.3 F7)
 *
 * ยอดคงเหลือ = รับ − เคลียร์แล้ว − คืน (plan/14 P2D-ST5-T04) — คำนวณเป็นสตางค์ (bigint) ไม่ใช้ float
 * - รับ (received) = Σ การจ่ายให้คนขับ (PAYOUT: จ่ายตอนเบิก + จ่ายเพิ่ม) ที่ยังไม่ถูกยกเลิก
 * - เคลียร์แล้ว (cleared) = Σ ค่าใช้จ่ายที่อนุมัติแล้ว (APPROVED) — จากการเคลียร์ในเว็บ หรือรายการที่ผูกจากที่อื่น (fuel_log ของ T06)
 * - คืน (refunded) = Σ เงินที่คนขับคืน (REFUND — รวม "คืนเงินทอน" จากแอป M16) ที่ยังไม่ถูกยกเลิก
 * - รอตรวจ (pending) = Σ ค่าใช้จ่ายที่ส่งแล้วแต่ยังไม่อนุมัติ (PENDING) — ไม่ลดยอดคงเหลือจนกว่าจะอนุมัติ
 * - ใช้จริง (used) = เคลียร์แล้ว + รอตรวจ (คอลัมน์ "ใช้จริง" ของต้นแบบ v4 `adv`)
 * - ส่วนต่าง (diff) = รับ − ใช้จริง − คืน: > 0 คนขับต้องคืน · < 0 บริษัทต้องจ่ายเพิ่ม (ต้นแบบ "คืน / จ่ายเพิ่ม")
 *
 * การหักจากค่าเที่ยวคนขับ = ไม่ทำ (plan/14 DR-17 — ยังไม่มีโมดูลค่าเที่ยว) — ส่วนต่างปิดด้วยการบันทึกรับคืน/จ่ายเพิ่มเท่านั้น
 */
import { decimalFromSatang, satangFromDecimal, type Satang } from './money';

/** สถานะเงินเบิก (ป้ายตามต้นแบบ v4 `adv`): เบิกแล้ว · รอเคลียร์ · รออนุมัติ · เคลียร์แล้ว · ยกเลิก */
export const CASH_ADVANCE_STATUSES = [
  'PAID',
  'CLEARING',
  'SUBMITTED',
  'CLEARED',
  'CANCELLED',
] as const;
export type CashAdvanceStatus = (typeof CASH_ADVANCE_STATUSES)[number];

/** สถานะที่ยังแก้รายการค่าใช้จ่าย/ส่งเคลียร์ได้ (ต้นแบบ `open = เบิกแล้ว | รอเคลียร์`) */
export const CASH_ADVANCE_OPEN: readonly CashAdvanceStatus[] = ['PAID', 'CLEARING'];

export type CashAdvanceAction = 'submit' | 'approve' | 'return' | 'cancel' | 'link_expense';

/**
 * state machine ของเงินเบิก — docs ไม่ได้กำหนด (docs/01 ไม่มีตาราง cash_advance) → ประกอบจากต้นแบบ v4 `adv`
 * [DECISION — lead 30 พ.ย. 2569, ย้อนได้] (spec/12 §3 แถว P2D-ST5-T04)
 * - เบิกแล้ว/รอเคลียร์ → ส่งเคลียร์ → รออนุมัติ
 * - รออนุมัติ → อนุมัติ → เคลียร์แล้ว · ตีกลับ → รอเคลียร์ (เหตุผลบังคับทั้งคู่)
 * - เบิกแล้ว → มีค่าใช้จ่ายผูกเข้ามา (แอป/น้ำมัน T06) → รอเคลียร์
 * - เบิกแล้ว/รอเคลียร์ → ยกเลิก (บันทึกผิด — ต้องยังไม่มีค่าใช้จ่ายและการคืนเงิน; ตรวจที่ service)
 */
const NEXT: Record<CashAdvanceAction, Partial<Record<CashAdvanceStatus, CashAdvanceStatus>>> = {
  submit: { PAID: 'SUBMITTED', CLEARING: 'SUBMITTED' },
  approve: { SUBMITTED: 'CLEARED' },
  return: { SUBMITTED: 'CLEARING' },
  cancel: { PAID: 'CANCELLED', CLEARING: 'CANCELLED' },
  link_expense: { PAID: 'CLEARING', CLEARING: 'CLEARING', SUBMITTED: 'SUBMITTED' },
};

/** สถานะถัดไป หรือ null เมื่อทำไม่ได้ */
export function cashAdvanceNext(
  from: CashAdvanceStatus,
  action: CashAdvanceAction,
): CashAdvanceStatus | null {
  return NEXT[action][from] ?? null;
}

export type CashAdvanceMovementKind = 'PAYOUT' | 'REFUND';
export type CashAdvanceExpenseStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'VOIDED';

export interface CashAdvanceLedgerInput {
  /** การจ่าย/รับคืนเงินสด — `voided` = ยกเลิกแล้ว (ไม่นับ) */
  movements: readonly { kind: CashAdvanceMovementKind; amount: string; voided?: boolean }[];
  /** ค่าใช้จ่ายที่ใช้เคลียร์ (ทุกแหล่ง) */
  expenses: readonly { amount: string; status: CashAdvanceExpenseStatus }[];
}

export interface CashAdvanceBalance {
  received: string;
  cleared: string;
  pending: string;
  refunded: string;
  /** ใช้จริง = เคลียร์แล้ว + รอตรวจ */
  used: string;
  /** ยอดคงเหลือ = รับ − เคลียร์แล้ว − คืน (เงินที่ยังอยู่กับคนขับและยังไม่ได้อนุมัติเคลียร์) */
  balance: string;
  /** ส่วนต่าง = รับ − ใช้จริง − คืน (> 0 คนขับคืน · < 0 จ่ายเพิ่มให้คนขับ · 0 ปิดยอด) */
  diff: string;
  /** เงินที่คนขับต้องคืน (diff > 0) — 0.00 เมื่อไม่ต้องคืน */
  refundDue: string;
  /** เงินที่บริษัทต้องจ่ายเพิ่ม (diff < 0) — 0.00 เมื่อไม่ต้องจ่าย */
  topUpDue: string;
}

/** รวมยอดเป็นสตางค์ — ยอดติดลบไม่รับ (ทุกบรรทัดเป็นค่าบวก ทิศทางอยู่ที่ชนิด) */
function sum(values: readonly string[]): Satang {
  let total = 0n;
  for (const v of values) {
    const s = satangFromDecimal(v);
    if (s < 0n) throw new RangeError(`cash advance amount must be >= 0: ${v}`);
    total += s;
  }
  return total;
}

export function cashAdvanceBalance(input: CashAdvanceLedgerInput): CashAdvanceBalance {
  const live = input.movements.filter((m) => !m.voided);
  const received = sum(live.filter((m) => m.kind === 'PAYOUT').map((m) => m.amount));
  const refunded = sum(live.filter((m) => m.kind === 'REFUND').map((m) => m.amount));
  const cleared = sum(input.expenses.filter((e) => e.status === 'APPROVED').map((e) => e.amount));
  const pending = sum(input.expenses.filter((e) => e.status === 'PENDING').map((e) => e.amount));
  const balance = received - cleared - refunded;
  const diff = balance - pending;
  const d = decimalFromSatang;
  return {
    received: d(received),
    cleared: d(cleared),
    pending: d(pending),
    refunded: d(refunded),
    used: d(cleared + pending),
    balance: d(balance),
    diff: d(diff),
    refundDue: d(diff > 0n ? diff : 0n),
    topUpDue: d(diff < 0n ? -diff : 0n),
  };
}

/**
 * ตรวจการบันทึกเงินเข้า/ออกครั้งใหม่ (คืนเป็นรหัส error หรือ null)
 * - รับคืน (REFUND) ≤ ส่วนต่างที่คนขับต้องคืน ณ ตอนนี้ (กันคืนเกิน — คืนบางส่วนได้หลายครั้ง)
 * - จ่ายเพิ่ม (PAYOUT) หลังเคลียร์แล้ว ≤ ยอดที่บริษัทต้องจ่ายเพิ่ม · เบิกแล้ว/รอเคลียร์ = เบิกเพิ่มได้ไม่จำกัด · รออนุมัติ = ไม่ได้ (ตีกลับก่อน)
 * - ยอดต้อง > 0
 */
export function checkCashAdvanceMovement(
  status: CashAdvanceStatus,
  ledger: CashAdvanceBalance,
  kind: CashAdvanceMovementKind,
  amount: string,
): 'amount_not_positive' | 'refund_exceeds_due' | 'topup_exceeds_due' | 'invalid_state' | null {
  if (status === 'CANCELLED') return 'invalid_state';
  // รออนุมัติ: จ่ายเพิ่มไม่ได้ (ยอดยังไม่ถูกตรวจ — ต้องตีกลับก่อน แล้วค่อยเบิกเพิ่ม) · รับคืนได้ (คืนเงินทอน)
  if (status === 'SUBMITTED' && kind === 'PAYOUT') return 'invalid_state';
  const a = satangFromDecimal(amount);
  if (a <= 0n) return 'amount_not_positive';
  if (kind === 'REFUND' && a > satangFromDecimal(ledger.refundDue)) return 'refund_exceeds_due';
  if (kind === 'PAYOUT' && status === 'CLEARED' && a > satangFromDecimal(ledger.topUpDue))
    return 'topup_exceeds_due';
  return null;
}
