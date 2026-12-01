import { ApiError } from '../../api';
import type { T } from '../../i18n';
import { fieldErrors, problemText } from '../master/problems';
import { money } from '../rate-cards/rateFormat';
import type { MessageKey } from '../../i18n/th';
import type { CashAdvanceStatus, CashAdvanceSummary } from './useCashAdvances';

/** แท็บของต้นแบบ v4 `adv`: ทั้งหมด · เบิกแล้ว · รอเคลียร์ · รออนุมัติ · เคลียร์แล้ว (ยกเลิก = เฉพาะ "ทั้งหมด") */
export const TABS = ['all', 'PAID', 'CLEARING', 'SUBMITTED', 'CLEARED'] as const;
export type Tab = (typeof TABS)[number];
/** ตัวเลือกคอลัมน์ "สถานะ" (ต้นแบบมี 4 สถานะ + ยกเลิกที่ระบบเพิ่ม — [DECISION spec/12 §3 แถว P2D-ST5-T04]) */
export const ST_OPTS: CashAdvanceStatus[] = [
  'PAID',
  'CLEARING',
  'SUBMITTED',
  'CLEARED',
  'CANCELLED',
];
export const CATEGORIES = ['TOLL', 'FUEL', 'PARKING', 'FINE', 'ALLOWANCE', 'OTHER'] as const;
export type Category = (typeof CATEGORIES)[number];

export const statusLabel = (t: T, s: string) => t(`adv.st.${s}` as MessageKey);
export const categoryLabel = (t: T, c: string) => t(`adv.cat.${c}` as MessageKey);
export const isOpen = (s: CashAdvanceStatus) => s === 'PAID' || s === 'CLEARING';

/** ตัวกรอง `status` ที่ส่งให้ API = แท็บ ∩ คอลัมน์สถานะ · ไม่มีส่วนร่วม = null (ไม่ยิง) */
export function listStatus(tab: Tab, st: string): string | null {
  if (tab === 'all') return st;
  if (!st) return tab;
  return st === tab ? st : null;
}

export function countOf(s: CashAdvanceSummary | undefined, tab: Tab): number | undefined {
  if (!s) return undefined;
  if (tab === 'all') return Object.values(s.counts).reduce((a, b) => a + b, 0);
  return s.counts[tab];
}

/** บาท "1,234.50" / "1234.5" → สตางค์ bigint · ว่าง/ผิดรูป = null (ไม่ใช้ float) */
export function toSatang(v: string | null | undefined): bigint | null {
  const s = (v ?? '').replace(/,/g, '').trim();
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(s)) return null;
  const [i = '0', f = ''] = s.split('.');
  return BigInt(i) * 100n + BigInt((f + '00').slice(0, 2));
}

/** สตางค์ → "1234.50" (ติดลบได้) */
export function fromSatang(n: bigint): string {
  const neg = n < 0n;
  const a = neg ? -n : n;
  return `${neg ? '-' : ''}${a / 100n}.${String(a % 100n).padStart(2, '0')}`;
}

/**
 * พรีวิวยอดระหว่างกรอกรายการเคลียร์ (ก่อนส่ง) — สูตรเดียวกับ @tms/domain `cashAdvanceBalance`:
 * ใช้จริง = รายการที่กรอก + รายการที่ผูกจากแหล่งอื่น (ไม่รวมที่ถูกแทนที่/ปฏิเสธ) · ส่วนต่าง = รับ − ใช้จริง − คืน
 */
export function previewDiff(
  received: string,
  refunded: string,
  draft: (string | null | undefined)[],
  linked: string[],
): { used: string; diff: string } {
  let used = 0n;
  for (const v of [...draft, ...linked]) used += toSatang(v) ?? 0n;
  const diff = (toSatang(received) ?? 0n) - used - (toSatang(refunded) ?? 0n);
  return { used: fromSatang(used), diff: fromSatang(diff) };
}

export const abs = (v: string) => (v.startsWith('-') ? v.slice(1) : v);
export const isNeg = (v: string) => v.startsWith('-');
export const isZero = (v: string) => /^-?0+(\.0+)?$/.test(v);

/**
 * ข้อความ error ของการทำรายการเงินเบิก: error ระดับช่องก่อน (`field.{code}`) — คืน/จ่ายเพิ่มเกินบอกยอดที่ทำได้จาก `due`
 * · ไม่มี error ระดับช่อง = ข้อความของ problem
 */
export function advErrorText(err: unknown, t: T): string | null {
  if (!err) return null;
  if (err instanceof ApiError) {
    const first = err.problem.errors?.[0];
    const due = (err.problem as unknown as { due?: unknown }).due;
    if (first && typeof due === 'string') {
      if (first.code === 'refund_exceeds_due') return t('adv.err.refundDue', { n: money(due) });
      if (first.code === 'topup_exceeds_due') return t('adv.err.topUpDue', { n: money(due) });
    }
    const f = Object.values(fieldErrors(err, t))[0];
    if (f) return f;
  }
  return problemText(err, t);
}
