/**
 * ถังน้ำมันบริษัท (spec/06 FLT-J · spec/10 `FuelTank`/`TankMovement` · ต้นแบบ TMS v4 `tank`)
 *
 * - รายการ (append-only): ยอดยกมา (OPENING) · รับเข้าถัง (RECEIVE) · จ่ายออก (DISPENSE → บันทึกน้ำมันของรถ source COMPANY_TANK)
 *   · วัดยอด (DIP — ยอดตามระบบ ณ เวลาวัด, วัดได้, ส่วนต่าง) · "ปรับยอดตามวัด" (FLT-183) = DIP ที่ `reconciled` → ส่วนต่างเข้ายอดตามระบบ
 * - ยอดตามระบบ (FLT-181) = Σ รับ/ยกมา − Σ จ่าย + Σ ส่วนต่างของการวัดที่ปรับยอดแล้ว (ไม่นับรายการที่ยกเลิก)
 * - ต้นทุนเฉลี่ย/ลิตร (FLT-180) แบบ moving average เมื่อรับเข้า · จ่ายออกคิดต้นทุนที่ค่าเฉลี่ย ณ เวลาจ่าย
 * - ส่วนต่างผิดปกติ (FLT-182): |ส่วนต่าง| > max(ค่าเผื่อลิตร, ค่าเผื่อ % × ลิตรที่จ่ายออกตั้งแต่วัดครั้งก่อน) — ค่าเริ่ม 20 ลิตร / 0.5 %
 *   (ต้นแบบใช้ 2 % ของยอดตามระบบ → ยึด spec [DECISION — lead 5 ธ.ค. 2569, ย้อนได้ spec/12 §3 แถว P2-FLEET-T03])
 *
 * ลิตรเก็บ numeric(10,2) · ราคา/ต้นทุนต่อลิตร numeric(14,4) · เงิน numeric(14,2) — คิดเป็นจำนวนเต็ม (bigint) ทั้งหมด ไม่ใช้ float
 */

export const TANK_MOVEMENT_TYPES = ['OPENING', 'RECEIVE', 'DISPENSE', 'DIP'] as const;
export type TankMovementType = (typeof TANK_MOVEMENT_TYPES)[number];

/** ค่าเผื่อเริ่มต้น (spec/06 FLT-182 "ค่าเริ่มต้น 20 ลิตร / 0.5%" [PROPOSED] — Q-E3/FLT-Q7) */
export const TANK_DEFAULT_TOLERANCE_L = '20.00';
export const TANK_DEFAULT_TOLERANCE_PCT = '0.50';
/** ความจุเริ่มต้นของฟอร์มตั้งค่าถัง (ต้นแบบ cfTank "เกินความจุถัง 20,000 ลิตร") */
export const TANK_DEFAULT_CAPACITY_L = '20000.00';
/** รับเข้าได้ไม่เกิน ความจุ − คงเหลือ + 2 % ของความจุ (spec/06 TankReceipt) */
export const TANK_OVERFILL_PCT = 2n;
/** มิเตอร์หัวจ่าย: หลัง − ก่อน = ลิตร ± 0.5 · ต่อเนื่องกับรายการก่อน ± 0.5 (FLT-185) */
export const TANK_METER_TOLERANCE_CL = 50n;
/** เหตุผลยกเลิก/ปรับยอด ≥ 10 ตัวอักษร (เกณฑ์เดียวกับตรวจบันทึกน้ำมัน) */
export const TANK_REASON_MIN = 10;

const L_RE = /^\d{1,10}(\.\d{1,2})?$/;
const P_RE = /^\d{1,10}(\.\d{1,4})?$/;

/** "1234.5" → 123450n (ลิตร × 100) · ผิดรูป = null */
export function litersToCl(s: string): bigint | null {
  const v = String(s).trim();
  if (!L_RE.test(v)) return null;
  const [w, f = ''] = v.split('.') as [string, string?];
  return BigInt(w) * 100n + BigInt((f + '00').slice(0, 2));
}

/** 123450n → "1234.50" (ติดลบได้ — ส่วนต่าง) */
export function clToLiters(v: bigint): string {
  const neg = v < 0n;
  const a = neg ? -v : v;
  return `${neg ? '-' : ''}${a / 100n}.${(a % 100n).toString().padStart(2, '0')}`;
}

/** "31.9425" → 319425n (บาท × 10⁴) · ผิดรูป = null */
export function priceToP4(s: string): bigint | null {
  const v = String(s).trim();
  if (!P_RE.test(v)) return null;
  const [w, f = ''] = v.split('.') as [string, string?];
  return BigInt(w) * 10000n + BigInt((f + '0000').slice(0, 4));
}

export function p4ToPrice(v: bigint): string {
  return `${v / 10000n}.${(v % 10000n).toString().padStart(4, '0')}`;
}

/** หารปัดครึ่งขึ้น (จำนวนบวก) */
function divHalfUp(n: bigint, d: bigint): bigint {
  if (d <= 0n) throw new RangeError('divisor must be > 0');
  const neg = n < 0n;
  const a = neg ? -n : n;
  const q = (a * 2n + d) / (2n * d);
  return neg ? -q : q;
}

/** มูลค่า (สตางค์) = ลิตร × ราคา/ลิตร ปัดครึ่งขึ้น — cl × p4 = 10⁻⁶ บาท = 10⁻⁴ สตางค์ */
export function tankAmountSatang(cl: bigint, p4: bigint): bigint {
  return divHalfUp(cl * p4, 10000n);
}

export interface TankReplayRow {
  type: TankMovementType;
  /** ลิตร × 100 (DIP = 0) */
  cl: bigint;
  /** ราคา/ลิตร × 10⁴ ของ OPENING/RECEIVE */
  p4: bigint | null;
  /** DIP: ส่วนต่าง × 100 · นับเข้ายอดเมื่อ reconciled */
  varianceCl: bigint;
  reconciled: boolean;
  voided: boolean;
  /** เวลาเกิด (ms) — ใช้กับ `replayTankAt` */
  atMs?: number;
}

/**
 * ยอดตามระบบ + ต้นทุนเฉลี่ย (FLT-180/181) — รายการเรียงตามเวลาเกิดแล้ว · รายการยกเลิกไม่นับ
 * ค่าเฉลี่ยใหม่ = (คงเหลือ × เฉลี่ยเดิม + ลิตรรับ × ราคา) ÷ (คงเหลือ + ลิตรรับ) · คงเหลือ ≤ 0 = ใช้ราคารับครั้งนี้
 */
export function replayTank(rows: readonly TankReplayRow[]): {
  bookCl: bigint;
  avgP4: bigint | null;
} {
  let book = 0n;
  let avg: bigint | null = null;
  for (const r of rows) {
    if (r.voided) continue;
    if (r.type === 'OPENING' || r.type === 'RECEIVE') {
      const p = r.p4 ?? 0n;
      avg = book > 0n && avg !== null ? divHalfUp(book * avg + r.cl * p, book + r.cl) : p;
      book += r.cl;
    } else if (r.type === 'DISPENSE') book -= r.cl;
    else if (r.type === 'DIP' && r.reconciled) book += r.varianceCl;
  }
  return { bookCl: book, avgP4: avg };
}

/** ยอด/ต้นทุนเฉลี่ย ณ เวลา `atMs` (รวมรายการที่เกิด ≤ เวลานั้น — แถวต้องมี `atMs` และเรียงตามเวลาแล้ว) */
export function replayTankAt(
  rows: readonly TankReplayRow[],
  atMs: number,
): { bookCl: bigint; avgP4: bigint | null } {
  return replayTank(rows.filter((r) => (r.atMs ?? 0) <= atMs));
}

/**
 * คงเหลือต่ำสุด/สูงสุดตลอดเส้นเวลา (หลังแต่ละรายการ — เริ่มที่ 0) · ใช้ตรวจว่าการแทรกรายการย้อนเวลา/ยกเลิก
 * ไม่ทำให้คงเหลือ ณ จุดใดติดลบ (FLT-184) หรือเกินความจุ (TankReceipt)
 */
export function tankBalanceRange(rows: readonly TankReplayRow[]): { minCl: bigint; maxCl: bigint } {
  let book = 0n;
  let min = 0n;
  let max = 0n;
  for (const r of rows) {
    if (r.voided) continue;
    if (r.type === 'OPENING' || r.type === 'RECEIVE') book += r.cl;
    else if (r.type === 'DISPENSE') book -= r.cl;
    else if (r.type === 'DIP' && r.reconciled) book += r.varianceCl;
    else continue;
    if (book < min) min = book;
    if (book > max) max = book;
  }
  return { minCl: min, maxCl: max };
}

/** ความจุสูงสุดที่ยอมได้ (ลิตร × 100) = ความจุ × 102 % */
export function tankMaxCl(capacityCl: bigint): bigint {
  return (capacityCl * (100n + TANK_OVERFILL_PCT)) / 100n;
}

/**
 * เกณฑ์ส่วนต่าง (FLT-182) = max(ค่าเผื่อลิตร, ค่าเผื่อ % × ลิตรที่จ่ายออกตั้งแต่วัดครั้งก่อน) — ลิตร × 100
 * @param pct ค่าเผื่อ % เป็นข้อความทศนิยม ≤ 2 ตำแหน่ง (เช่น "0.50")
 */
export function tankVarianceThresholdCl(
  toleranceCl: bigint,
  pct: string,
  dispensedCl: bigint,
): bigint {
  const p = litersToCl(pct) ?? 0n; // % × 100
  const byPct = divHalfUp(dispensedCl * p, 10000n);
  return byPct > toleranceCl ? byPct : toleranceCl;
}

export function tankVarianceFlagged(varianceCl: bigint, thresholdCl: bigint): boolean {
  return (varianceCl < 0n ? -varianceCl : varianceCl) > thresholdCl;
}

/** รับเข้าได้สูงสุด (ลิตร × 100) = ความจุ × 102 % − คงเหลือ */
export function tankReceiveRoomCl(capacityCl: bigint, bookCl: bigint): bigint {
  return (capacityCl * (100n + TANK_OVERFILL_PCT)) / 100n - bookCl;
}
