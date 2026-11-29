/**
 * เปลี่ยนแพ็กเกจกลางเดือน — ประมาณการแบ่งตามวัน (P1-ST3-T05; spec/01 PLT-092)
 *
 * PLT-092: "อัปเกรด มีผลทันที ค่าบริการเดือนนั้นแบ่งตามวัน (`วันในแพ็กเกจ/วันในเดือน` × ราคาของแต่ละแพ็กเกจ × รถ active)"
 * - วันในเดือน = จำนวนวันของเดือนปฏิทิน (เวลาไทย) · เปลี่ยนวันที่ d → แพ็กเกจเดิม d − 1 วัน (วันที่ 1…d−1) ·
 *   แพ็กเกจใหม่ dim − d + 1 วัน (วันที่ d…สิ้นเดือน — วันที่เปลี่ยนนับเป็นของแพ็กเกจใหม่) เช่น วันที่ 16 ของเดือน 30 วัน = 15/30 + 15/30
 * - ยอดต่อแพ็กเกจ = ยอดเต็มเดือนของแพ็กเกจนั้น (ก่อน VAT) × วัน / วันในเดือน ปัด half-up ครั้งเดียวต่อแพ็กเกจ
 * - **ประมาณการเท่านั้น** (ฝ่ายการเงินออกบิลเองจากระบบบัญชี — plan/13 R-03) · VAT เป็นประมาณการเพื่อแสดงผล
 *
 * [DECISION — lead 29 พ.ย. 2569, ย้อนได้] "ราคาของแต่ละแพ็กเกจ × รถ active" = ยอดต่อเดือนของแพ็กเกจนั้นที่รถ active เดือนนี้
 * (ฐาน max(ค่ารถตาม tier, ขั้นต่ำ/เดือน) จาก `estimateMonthlyBill` ตัวเดียวกับหน้าแพ็กเกจ) แล้วแบ่งตามวัน
 */
import { decimalFromSatang, mulRateHalfUp, satangFromDecimal } from './money';
import { VAT_RATE_7 } from './tax';

export interface ProrationShare {
  /** จำนวนวันที่อยู่ในแพ็กเกจนี้ในเดือน */
  days: number;
  daysInMonth: number;
  /** ยอดเต็มเดือนของแพ็กเกจนี้ (ก่อน VAT) — null = ตกลงราคา */
  monthly: string | null;
  /** ยอดตามสัดส่วนวัน (ก่อน VAT) — null = ตกลงราคา */
  amount: string | null;
}

export interface PlanChangeProration {
  /** วันที่ของเดือน (1–31) ที่เปลี่ยน (เวลาไทย) */
  day: number;
  daysInMonth: number;
  from: ProrationShare;
  to: ProrationShare;
  /** ยอดเดือนนี้รวม (ก่อน VAT) = from.amount + to.amount — null เมื่อฝั่งใดตกลงราคา */
  subtotal: string | null;
  /** ผลต่างเทียบกับอยู่แพ็กเกจเดิมทั้งเดือน (บวก = จ่ายเพิ่ม · ลบ = ลดลง) */
  difference: string | null;
  vatEstimate: string | null;
  totalEstimate: string | null;
}

/** จำนวนวันของเดือน (YYYY-MM) */
export function daysInMonth(period: string): number {
  const m = /^(\d{4})-(\d{2})$/.exec(period);
  if (!m) throw new RangeError(`invalid period: ${period}`);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate();
}

/** ยอด × วัน / วันในเดือน ปัด half-up (สตางค์) */
export function prorateByDays(amount: string, days: number, dim: number): string {
  if (!Number.isInteger(dim) || dim < 28 || dim > 31) throw new RangeError(`invalid daysInMonth`);
  if (!Number.isInteger(days) || days < 0 || days > dim) throw new RangeError(`invalid days`);
  const a = satangFromDecimal(amount);
  if (a < 0n) throw new RangeError('amount must be ≥ 0');
  const num = a * BigInt(days);
  const den = BigInt(dim);
  return decimalFromSatang((num * 2n + den) / (den * 2n));
}

/**
 * ประมาณการเดือนที่เปลี่ยนแพ็กเกจ ณ วันที่ `day` ของเดือน `period` — `fromMonthly`/`toMonthly` = ยอดเต็มเดือนก่อน VAT
 * ของแต่ละแพ็กเกจ (null = ตกลงราคา)
 */
export function planChangeProration(i: {
  period: string;
  day: number;
  fromMonthly: string | null;
  toMonthly: string | null;
}): PlanChangeProration {
  const dim = daysInMonth(i.period);
  if (!Number.isInteger(i.day) || i.day < 1 || i.day > dim) throw new RangeError('invalid day');
  const share = (days: number, monthly: string | null): ProrationShare => ({
    days,
    daysInMonth: dim,
    monthly,
    amount: monthly === null ? null : prorateByDays(monthly, days, dim),
  });
  const from = share(i.day - 1, i.fromMonthly);
  const to = share(dim - i.day + 1, i.toMonthly);
  if (from.amount === null || to.amount === null || i.fromMonthly === null)
    return {
      day: i.day,
      daysInMonth: dim,
      from,
      to,
      subtotal: null,
      difference: null,
      vatEstimate: null,
      totalEstimate: null,
    };
  const sub = satangFromDecimal(from.amount) + satangFromDecimal(to.amount);
  const vat = mulRateHalfUp(sub, VAT_RATE_7);
  return {
    day: i.day,
    daysInMonth: dim,
    from,
    to,
    subtotal: decimalFromSatang(sub),
    difference: decimalFromSatang(sub - satangFromDecimal(i.fromMonthly)),
    vatEstimate: decimalFromSatang(vat),
    totalEstimate: decimalFromSatang(sub + vat),
  };
}
