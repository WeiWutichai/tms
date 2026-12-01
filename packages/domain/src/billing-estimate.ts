/**
 * ประมาณการค่าบริการรายเดือนของแพลตฟอร์ม (P1-ST3-T01; docs/02 §2 + §5 "export CSV ออกบิลมือ", spec/01 PLT-090/091, plan/13 R-03 · D-40 · D-41)
 *
 * - รายเดือน: max(รถ active × ราคาตาม volume tier, ขั้นต่ำ/เดือน) + add-on − ส่วนลด (PLT-090)
 * - รายปี: ค่ารายปีจ่ายล่วงหน้า = committed × ราคา × 12 × (1 − ส่วนลดรายปี) — แสดงแยก ·
 *   ยอดของเดือน = รถ active ส่วนที่เกิน committed × ราคา × (1 − ส่วนลดรายปี) + add-on − ส่วนลด (PLT-091)
 * - รถ active = รถบริษัท + รถร่วม × `usage.subconWeight` (R-05 / D-41) — คิดเป็นหน่วย 1/100 คัน ไม่ใช้ float
 * - ยอดก่อน VAT · **ไม่ใช่การคำนวณภาษีของเอกสาร** (TMS ไม่ออกเอกสารภาษีค่าบริการของตัวเอง — R-03) —
 *   `vatEstimate` = 7% ของยอดก่อน VAT เพื่อแสดงเป็นประมาณการตามต้นแบบเท่านั้น
 *
 * [DECISION — lead 2026-11-28, ย้อนได้] ช่องว่างที่ docs/spec ไม่ระบุ (เลขข้อตรงกับแถว P1-ST3-T01 ใน spec/12 §3):
 * (2) volume tier แบบขั้นบันได: คันที่ k ได้ส่วนลดของ tier สูงสุดที่ `fromVehicle ≤ k` · ปัดเศษ half-up ครั้งเดียวที่ยอดค่ารถ ·
 *     ส่วนลดเกินยอด = 0 · ราคา null (ตกลงราคา) → `priced = false`
 * (3) รายปี: ไม่ใช้ขั้นต่ำ/เดือน และไม่ใช้ volume tier (PLT-091 ระบุแค่ราคา × ส่วนลดรายปี)
 * [OPEN — PO] ขั้นต่ำ/เดือนของ tenant ที่เริ่ม/เลิกกลางเดือนคิดเต็มเดือน (ไม่แต่งกฎ pro-rate — spec/12 §3)
 */
import { decimalFromSatang, mulRateHalfUp, satangFromDecimal, type Satang } from './money';
import type { VolumeTier } from './platform-plan';
import { VAT_RATE_7 } from './tax';

import type { BillingCycle } from './platform-plan';
export type { BillingCycle };

export interface BillingEstimateInput {
  cycle: BillingCycle;
  pricePerVehicleMonthly: string | null;
  minimumMonthly: string | null;
  annualDiscountPct: string;
  volumeTiers: readonly VolumeTier[];
  committedVehicles: number | null;
  ownVehicles: number;
  subcontractVehicles: number;
  /** "1.00" = เต็มราคา · "0.50" = ครึ่งราคา (ทศนิยม ≤ 2 ตำแหน่ง, 0–1) */
  subconWeight: string;
  /** ยอด add-on ต่อเดือน (บาท ก่อน VAT) */
  addons?: readonly string[];
  /** ส่วนลด/คูปองเป็นจำนวนเงิน (บาท ก่อน VAT) */
  discounts?: readonly string[];
}

export interface BillingEstimate {
  priced: boolean;
  /** รถ active ที่คิดเงิน (ทศนิยม 2 ตำแหน่ง เช่น "12.50" เมื่อรถร่วมคิดครึ่งราคา) */
  billableVehicles: string;
  /** ค่ารถก่อนเทียบขั้นต่ำ (รายปี = เฉพาะส่วนที่เกิน committed) */
  vehicleCharge: string | null;
  minimumMonthly: string | null;
  minimumApplied: boolean;
  /** ฐานของเดือน = max(ค่ารถ, ขั้นต่ำ) · รายปี = ค่ารถส่วนเกิน */
  baseCharge: string | null;
  /** รายปี: ค่ารายปีจ่ายล่วงหน้า (ข้อมูล ไม่รวมในยอดของเดือน) */
  annualPrepaid: string | null;
  overageVehicles: string | null;
  addons: string;
  discounts: string;
  /** ยอดก่อน VAT ของเดือน */
  subtotal: string | null;
  /** ประมาณการ VAT 7% — แสดงผลเท่านั้น */
  vatEstimate: string | null;
  totalEstimate: string | null;
}

const WEIGHT_RE = /^(0(\.\d{1,2})?|1(\.0{1,2})?)$/;

/** "0.5" → 50 (หน่วย 1/100) */
function hundredths(v: string): bigint {
  if (!WEIGHT_RE.test(v)) throw new RangeError(`invalid subconWeight: ${v}`);
  return satangFromDecimal(v);
}

/** เปอร์เซ็นต์ → basis point ×100 ("15.00" → 1500) */
const pctBp = (v: string) => satangFromDecimal(v);

/** ปัด num/den แบบ half-up (num ≥ 0) */
const divHalfUp = (num: bigint, den: bigint) => (num * 2n + den) / (den * 2n);

const nonNegInt = (n: number, f: string) => {
  if (!Number.isInteger(n) || n < 0) throw new RangeError(`invalid ${f}: ${n}`);
  return BigInt(n);
};

/** ค่ารถรายเดือนแบบขั้นบันได: units = หน่วย 1/100 คัน → สตางค์ */
function tieredCharge(units: bigint, price: Satang, tiers: readonly VolumeTier[]): Satang {
  const sorted = [...tiers].sort((a, b) => a.fromVehicle - b.fromVehicle);
  // ขอบเขต (หน่วย 1/100 คัน) ของแต่ละช่วง: [start, nextStart)
  const bands: { start: bigint; bp: bigint }[] = [{ start: 0n, bp: 0n }];
  for (const t of sorted) {
    if (!Number.isInteger(t.fromVehicle) || t.fromVehicle < 2)
      throw new RangeError(`invalid volume tier fromVehicle: ${t.fromVehicle}`);
    bands.push({ start: BigInt(t.fromVehicle - 1) * 100n, bp: pctBp(t.discountPct) });
  }
  let num = 0n;
  bands.forEach((b, i) => {
    const end = i + 1 < bands.length ? bands[i + 1]!.start : units;
    const seg = (end < units ? end : units) - b.start;
    if (seg > 0n) num += seg * price * (10000n - b.bp);
  });
  return divHalfUp(num, 100n * 10000n);
}

export function estimateMonthlyBill(i: BillingEstimateInput): BillingEstimate {
  const units =
    nonNegInt(i.ownVehicles, 'ownVehicles') * 100n +
    nonNegInt(i.subcontractVehicles, 'subcontractVehicles') * hundredths(i.subconWeight);
  const addons = (i.addons ?? []).reduce((s, a) => s + satangFromDecimal(a), 0n);
  const discounts = (i.discounts ?? []).reduce((s, a) => s + satangFromDecimal(a), 0n);
  if (addons < 0n || discounts < 0n) throw new RangeError('addons/discounts must be ≥ 0');
  const base: BillingEstimate = {
    priced: false,
    billableVehicles: decimalFromSatang(units),
    vehicleCharge: null,
    minimumMonthly: i.minimumMonthly,
    minimumApplied: false,
    baseCharge: null,
    annualPrepaid: null,
    overageVehicles: null,
    addons: decimalFromSatang(addons),
    discounts: decimalFromSatang(discounts),
    subtotal: null,
    vatEstimate: null,
    totalEstimate: null,
  };
  if (i.pricePerVehicleMonthly === null) return base;
  const price = satangFromDecimal(i.pricePerVehicleMonthly);
  let vehicle: Satang;
  let charge: Satang;
  let minimumApplied = false;
  let annualPrepaid: string | null = null;
  let overage: string | null = null;
  if (i.cycle === 'annual') {
    const keep = 10000n - pctBp(i.annualDiscountPct);
    const committed = nonNegInt(i.committedVehicles ?? 0, 'committedVehicles') * 100n;
    const over = units > committed ? units - committed : 0n;
    vehicle = divHalfUp(over * price * keep, 100n * 10000n);
    charge = vehicle;
    annualPrepaid = decimalFromSatang(divHalfUp(committed * price * 12n * keep, 100n * 10000n));
    overage = decimalFromSatang(over);
  } else {
    vehicle = tieredCharge(units, price, i.volumeTiers);
    const min = i.minimumMonthly === null ? 0n : satangFromDecimal(i.minimumMonthly);
    minimumApplied = min > vehicle;
    charge = minimumApplied ? min : vehicle;
  }
  const gross = charge + addons - discounts;
  const subtotal = gross > 0n ? gross : 0n;
  const vat = mulRateHalfUp(subtotal, VAT_RATE_7);
  return {
    ...base,
    priced: true,
    vehicleCharge: decimalFromSatang(vehicle),
    minimumApplied,
    baseCharge: decimalFromSatang(charge),
    annualPrepaid,
    overageVehicles: overage,
    subtotal: decimalFromSatang(subtotal),
    vatEstimate: decimalFromSatang(vat),
    totalEstimate: decimalFromSatang(subtotal + vat),
  };
}

/**
 * P2-ST2-T07 ยอดของ add-on แบบนับตามการใช้จริง (metered) ต่อเดือน = ราคาต่อหน่วย × จำนวนหน่วยที่ใช้จริง (เช่น คนขับ active)
 * docs/02 §3.3 "Driver app 80 บาท/คนขับ active/เดือน" · K1 — บาท ก่อน VAT (numeric 14,2 — คิดเป็นสตางค์ ไม่ใช้ float)
 * หน่วยที่ใช้ช่วงทดลองใช้ไม่ส่งมาที่นี่ (ผู้เรียกนับเฉพาะหน่วยที่คิดเงิน — trial นับแต่ไม่คิด)
 */
export function meteredAddOnCharge(unitPrice: string, units: number): string {
  const n = nonNegInt(units, 'units');
  return decimalFromSatang(satangFromDecimal(unitPrice) * n);
}
