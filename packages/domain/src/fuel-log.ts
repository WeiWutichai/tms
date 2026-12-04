/**
 * น้ำมัน/ค่าใช้จ่ายเดินรถ (P2D-ST5-T06 — docs/04 B2 ส่วน 6, docs/01 §3.8 `fuel_log`)
 *
 * - กม./ลิตร คิดเฉพาะช่วง "เต็มถัง → เต็มถัง" (docs/01 `is_full_tank`): ระยะ = เลขไมล์ครั้งนี้ − เลขไมล์เต็มถังครั้งก่อน
 *   ÷ ลิตรที่เติมหลังเต็มถังครั้งก่อนจนถึงครั้งนี้ (รวมครั้งนี้) — ไม่ใช่เงิน จึงคิดเป็นทศนิยมปกติแล้วปัด 2 ตำแหน่ง
 * - เตือนผิดปกติ (docs/01 `anomaly_flag`, `anomaly_reason`; docs/04 "เบี่ยงจากค่าเฉลี่ยคันนั้นเกิน X %"):
 *   ลิตรเกินความจุถัง · เลขไมล์ถอยหลัง · ชนิดน้ำมันไม่ตรงกับรถ · กม./ลิตร ต่ำ/สูงกว่าค่าเฉลี่ยของรถเกิน X %
 *   X = 20 ตามต้นแบบ v4 `fuel` ("ต่ำกว่าค่าเฉลี่ยรถคันนี้ … เกิน 20%") [DECISION — lead 1 ธ.ค. 2569, ย้อนได้ spec/12 §3]
 * - ยอดเงินเก็บตามที่กรอก (ไม่แยก VAT/ภาษีซื้อ — plan/14 P2D-ST5-T06, X-07) · ลิตร × ราคา/ลิตร ใช้เป็นค่าเริ่มของช่องยอดเท่านั้น
 */
import { decimalFromSatang, mulRateHalfUp, satangFromDecimal } from './money';

/** ประเภทรายการ (docs/01 `fuel_log.entry_type`) — รายการที่ไม่ใช่น้ำมันใช้แค่ `amount` */
export const FUEL_ENTRY_TYPES = ['FUEL', 'TOLL', 'FINE', 'PARKING', 'OTHER'] as const;
export type FuelEntryType = (typeof FUEL_ENTRY_TYPES)[number];

/** ที่มา (docs/01 `fuel_log.source`) — เฟสนี้สร้างได้: MANUAL (เว็บ) · DRIVER_APP (แอป M15) · CASH_ADVANCE (อนุมัติเคลียร์เงินเบิก) */
export const FUEL_SOURCES = [
  'MANUAL',
  'DRIVER_APP',
  'DRIVER_LINK',
  'FLEET_CARD_IMPORT',
  'CASH_ADVANCE',
  'GPS_SENSOR',
  // ถังน้ำมันบริษัท (spec/06 FLT-166 `company_tank` · spec/10 FuelEntry.source) — จ่ายออกจากถังสร้างบันทึกนี้ [P2-FLEET-T03]
  'COMPANY_TANK',
] as const;
export type FuelSource = (typeof FUEL_SOURCES)[number];

/** สถานะตรวจ (docs/04 E2 M8 "รอตรวจ / อนุมัติ / ตีกลับ + เหตุผล") — อนุมัติแล้ว/ตีกลับแล้ว = จบ (แก้ไม่ได้) */
export const FUEL_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'] as const;
export type FuelStatus = (typeof FUEL_STATUSES)[number];

export const FUEL_ANOMALIES = [
  'OVER_TANK',
  'ODOMETER_BACKWARDS',
  'FUEL_TYPE_MISMATCH',
  'KMPL_LOW',
  'KMPL_HIGH',
] as const;
export type FuelAnomaly = (typeof FUEL_ANOMALIES)[number];

/** เกณฑ์เบี่ยงจากค่าเฉลี่ยของรถ (%) — ต้นแบบ v4 `fuel` (kmpl < avg × 0.8) */
export const FUEL_KMPL_DEVIATION_PCT = 20;

/** ลิตร × ราคา/ลิตร → ยอดเงิน (สตางค์ ปัด half-up) — "62.00" × "31.94" = "1980.28" */
export function fuelAmount(liters: string, pricePerLiter: string): string {
  return decimalFromSatang(mulRateHalfUp(satangFromDecimal(pricePerLiter), liters));
}

/**
 * กม./ลิตร รอบนี้ (เต็มถัง → เต็มถัง) — คืน null เมื่อคิดไม่ได้ (ไม่มีเต็มถังครั้งก่อน, ไม่มีเลขไมล์, ระยะ ≤ 0, ลิตรรวม ≤ 0)
 * `litersSince` = ลิตรของทุกครั้งที่เติมหลังเต็มถังครั้งก่อน รวมครั้งนี้
 */
export function kmPerLiter(
  prevFullOdometerKm: number | null,
  odometerKm: number | null,
  litersSince: number,
): number | null {
  if (prevFullOdometerKm === null || odometerKm === null) return null;
  const km = odometerKm - prevFullOdometerKm;
  if (!(km > 0) || !(litersSince > 0)) return null;
  return Math.round((km / litersSince) * 100) / 100;
}

/**
 * ค่าเฉลี่ย กม./ลิตร แบบถ่วงน้ำหนัก = Σ ระยะ ÷ Σ ลิตร ของรอบเต็มถัง (ไม่ใช่ค่าเฉลี่ยของอัตรา) — ไม่มีข้อมูล = null
 */
export function weightedKmPerLiter(distanceKm: number, liters: number): number | null {
  if (!(distanceKm > 0) || !(liters > 0)) return null;
  return Math.round((distanceKm / liters) * 100) / 100;
}

/** แทนที่รหัส KMPL_LOW/KMPL_HIGH ตาม กม./ลิตร ใหม่ (คำนวณรอบใหม่ — รหัสอื่นคงเดิม) */
export function withKmplAnomaly(
  current: readonly FuelAnomaly[],
  kmpl: number | null,
  avg: number | null,
): FuelAnomaly[] {
  const rest: FuelAnomaly[] = current.filter((a) => a !== 'KMPL_LOW' && a !== 'KMPL_HIGH');
  if (kmpl !== null && avg && avg > 0) {
    const pct = ((kmpl - avg) / avg) * 100;
    if (pct < -FUEL_KMPL_DEVIATION_PCT) rest.push('KMPL_LOW');
    else if (pct > FUEL_KMPL_DEVIATION_PCT) rest.push('KMPL_HIGH');
  }
  return rest;
}

export interface FuelAnomalyInput {
  entryType: FuelEntryType;
  liters: number | null;
  tankCapacityL: number | null;
  odometerKm: number | null;
  /** เลขไมล์จริงล่าสุดของรถก่อนเวลาที่เติม (null = ไม่มี) */
  odometerFloorKm: number | null;
  fuelType: string | null;
  vehicleFuelType: string | null;
  kmPerLiter: number | null;
  /** ค่าเฉลี่ย กม./ลิตร ของรถ (รายการก่อนหน้าที่ไม่ถูกตีกลับ) — null = ยังไม่มี */
  vehicleAvgKmPerLiter: number | null;
}

/** รหัสความผิดปกติ (ว่าง = ปกติ) — ไม่บล็อกการบันทึก ผู้ตรวจตัดสินเอง */
export function fuelAnomalies(x: FuelAnomalyInput): FuelAnomaly[] {
  const out: FuelAnomaly[] = [];
  if (x.entryType === 'FUEL' && x.liters !== null && x.tankCapacityL && x.liters > x.tankCapacityL)
    out.push('OVER_TANK');
  if (x.odometerKm !== null && x.odometerFloorKm !== null && x.odometerKm < x.odometerFloorKm)
    out.push('ODOMETER_BACKWARDS');
  if (x.entryType === 'FUEL' && x.fuelType && x.vehicleFuelType && x.fuelType !== x.vehicleFuelType)
    out.push('FUEL_TYPE_MISMATCH');
  if (x.kmPerLiter !== null && x.vehicleAvgKmPerLiter && x.vehicleAvgKmPerLiter > 0) {
    const pct = ((x.kmPerLiter - x.vehicleAvgKmPerLiter) / x.vehicleAvgKmPerLiter) * 100;
    if (pct < -FUEL_KMPL_DEVIATION_PCT) out.push('KMPL_LOW');
    else if (pct > FUEL_KMPL_DEVIATION_PCT) out.push('KMPL_HIGH');
  }
  return out;
}
