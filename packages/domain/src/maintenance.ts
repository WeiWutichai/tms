/**
 * ผู้ขาย / อู่ซ่อม + แผนซ่อมบำรุงตามระยะ (PM) — กฎล้วน ไม่มี I/O
 * ที่มา: docs/04 B2 ข้อ 3–4, docs/01 §3.8 `maintenance_plan` / `maintenance_schedule` / `work_order.vendor_id`,
 * spec/02 §7 (Vendor), spec/06 FLT-D (FLT-060–064)
 */

/** ประเภทผู้ขาย (spec/02 §7 `types` — หน้าเว็บเลือกได้ 5 แบบตามต้นแบบ cfVend: อู่ ร้านยาง ร้านอะไหล่ ปั๊ม ประกัน) */
export const VENDOR_KINDS = [
  'GARAGE',
  'TYRE_SHOP',
  'PARTS_SHOP',
  'FUEL_STATION',
  'INSURER',
  'TOWING',
  'OTHER',
] as const;
export type VendorKind = (typeof VENDOR_KINDS)[number];

/** ผู้ขายที่เลือกเป็นอู่ของใบสั่งซ่อมได้ (spec/06 FLT-E "ต้องเป็นผู้ขายประเภทอู่/ร้านยาง/ร้านอะไหล่") */
export const WORK_ORDER_VENDOR_KINDS: readonly VendorKind[] = ['GARAGE', 'TYRE_SHOP', 'PARTS_SHOP'];

/** เครดิตเทอม (spec/02 §7 `creditTermDays` 0–180) */
export const VENDOR_CREDIT_MAX = 180;

/** ขอบเขตรอบ PM (spec/06 FLT-D ฟิลด์ `intervalKm` 500–500,000 · `intervalDays` 7–1,825) */
export const PM_INTERVAL_KM = { min: 500, max: 500_000 } as const;
export const PM_INTERVAL_DAYS = { min: 7, max: 1_825 } as const;
/** ค่าเริ่มต้นเตือนล่วงหน้า (spec/06 FLT-D `leadKm, leadDays` ค่าเริ่มต้น 1,000 กม. / 7 วัน) */
export const PM_DEFAULT_LEAD_KM = 1_000;
export const PM_DEFAULT_LEAD_DAYS = 7;
/** เลขไมล์ไม่อัปเดตเกินกี่วัน → ป้าย "เลขไมล์ล่าสุดเก่า" (spec/06 FLT-D ข้อ 8) */
export const PM_ODOMETER_STALE_DAYS = 14;
/** ช่วงที่ใช้หา กม./วัน เฉลี่ยของรถ (spec/06 FLT-D "คาดจากกม.เฉลี่ยต่อวันของรถ 30 วัน") */
export const PM_AVG_WINDOW_DAYS = 30;

/**
 * สถานะกำหนดการ PM ต่อคัน (คำนวณทุกครั้งที่อ่าน — แนวเดียวกับ vehicle_document EXPIRING · D-81)
 * OK = ตามแผน · DUE_SOON = ครบกำหนด (เข้าช่วงเตือน) · OVERDUE = เกินกำหนด · SCHEDULED = มีใบสั่งซ่อมที่ยังไม่ปิดแล้ว (วางแผนแล้ว)
 */
export const PM_DUE_STATUSES = ['OK', 'DUE_SOON', 'OVERDUE', 'SCHEDULED'] as const;
export type PmDueStatus = (typeof PM_DUE_STATUSES)[number];

/** สถานะที่เก็บในตาราง maintenance_schedule (docs/01 §3.8 — DUE_SOON/OVERDUE คำนวณตอนอ่าน ไม่เก็บ) */
export const PM_SCHEDULE_STATUSES = ['PENDING', 'DONE', 'SKIPPED'] as const;
export type PmScheduleStatus = (typeof PM_SCHEDULE_STATUSES)[number];

export interface PmRule {
  intervalKm: number | null;
  intervalDays: number | null;
  leadKm: number;
  leadDays: number;
}

export interface PmDueInput {
  rule: PmRule;
  /** รอบก่อน (หรือจุดเริ่มนับ) — กม. null = ไม่รู้ (ยังไม่เคยมีเลขไมล์) */
  lastDoneKm: number | null;
  /** วันที่รอบก่อน (YYYY-MM-DD เวลาไทย) */
  lastDoneOn: string;
  /** เลขไมล์ปัจจุบันของรถ (null = ไม่มี) */
  currentKm: number | null;
  /** กม./วัน เฉลี่ย (null/0 = ประมาณวันจาก กม. ไม่ได้) */
  avgKmPerDay: number | null;
  /** วันนี้ (YYYY-MM-DD เวลาไทย) */
  today: string;
  /** มีใบสั่งซ่อมที่ยังไม่ปิดของรอบนี้ */
  scheduled: boolean;
}

export interface PmDue {
  dueKm: number | null;
  /** ครบกำหนดตามรอบวัน (last + intervalDays) */
  dueDate: string | null;
  /** วันที่คาดว่าครบตาม กม. (จาก กม./วัน เฉลี่ย) */
  dueDateEstimated: string | null;
  /** วันครบกำหนดที่ใช้แสดงบนปฏิทิน = ค่าที่ถึงก่อน (null = ประมาณไม่ได้) */
  effectiveDate: string | null;
  remainingKm: number | null;
  /** จำนวนวันถึงวันครบกำหนดที่ใช้แสดง (ติดลบ = เกินแล้ว) */
  remainingDays: number | null;
  /** เงื่อนไขที่ถึงก่อน — ใช้เลือกข้อความ "อีก N กม." / "อีก N วัน" (ต้นแบบ pmItems `byKm`) */
  dueBy: 'km' | 'days';
  status: PmDueStatus;
}

const DAY = 86_400_000;
const toUtc = (d: string) => Date.parse(`${d}T00:00:00Z`);
export const addDays = (d: string, n: number) =>
  new Date(toUtc(d) + n * DAY).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) =>
  Math.round((toUtc(to) - toUtc(from)) / DAY);

/**
 * คำนวณกำหนดครบของ PM 1 รายการต่อคัน
 * - ครบกำหนด = เงื่อนไขที่ถึงก่อน (docs/04 B2 ข้อ 3 "ใช้เงื่อนไขไหนถึงก่อน")
 * - FLT-060: เข้าช่วงเตือน = กม.ปัจจุบัน ≥ dueKm − leadKm **หรือ** วันนี้ ≥ dueDate − leadDays
 * - เกินกำหนด = กม.ปัจจุบัน ≥ dueKm หรือ วันนี้ > dueDate (หรือวันที่คาดจาก กม. ผ่านไปแล้ว)
 * - วันคาดจาก กม. = วันนี้ + (dueKm − กม.ปัจจุบัน) ÷ กม./วัน เฉลี่ย (docs/04 "เลขไมล์จริง + อัตรา กม./วัน เฉลี่ย")
 */
export function computePmDue(i: PmDueInput): PmDue {
  const { rule } = i;
  const dueKm =
    rule.intervalKm !== null && i.lastDoneKm !== null ? i.lastDoneKm + rule.intervalKm : null;
  const dueDate = rule.intervalDays !== null ? addDays(i.lastDoneOn, rule.intervalDays) : null;
  const remainingKm =
    dueKm !== null && i.currentKm !== null ? Math.round((dueKm - i.currentKm) * 10) / 10 : null;
  let dueDateEstimated: string | null = null;
  if (remainingKm !== null) {
    if (remainingKm <= 0) dueDateEstimated = i.today;
    else if (i.avgKmPerDay && i.avgKmPerDay > 0)
      dueDateEstimated = addDays(i.today, Math.floor(remainingKm / i.avgKmPerDay));
  }
  const candidates = [dueDate, dueDateEstimated].filter((d): d is string => d !== null);
  const effectiveDate = candidates.length ? candidates.sort()[0]! : null;
  const remainingDays = effectiveDate ? daysBetween(i.today, effectiveDate) : null;
  // ต้นแบบ pmItems: byKm เมื่อวันที่ถึงจาก กม. ≤ วันที่ถึงจากวัน (ไม่มีรอบวัน = กม. เสมอ)
  const dueBy: 'km' | 'days' =
    dueKm !== null &&
    (dueDate === null || (dueDateEstimated !== null && dueDateEstimated <= dueDate))
      ? 'km'
      : 'days';
  const overKm = remainingKm !== null && remainingKm <= 0;
  const overDays = dueDate !== null && i.today > dueDate;
  const soonKm = remainingKm !== null && remainingKm <= rule.leadKm;
  const soonDays =
    (dueDate !== null && i.today >= addDays(dueDate, -rule.leadDays)) ||
    (dueDateEstimated !== null && i.today >= addDays(dueDateEstimated, -rule.leadDays));
  const status: PmDueStatus = i.scheduled
    ? 'SCHEDULED'
    : overKm || overDays
      ? 'OVERDUE'
      : soonKm || soonDays
        ? 'DUE_SOON'
        : 'OK';
  return {
    dueKm,
    dueDate,
    dueDateEstimated,
    effectiveDate,
    remainingKm,
    remainingDays,
    dueBy,
    status,
  };
}

/**
 * กม./วัน เฉลี่ย จากเลขไมล์ที่ยอมรับในช่วง (ใหม่สุด − เก่าสุด) ÷ จำนวนวัน — ต้องมี ≥ 2 ค่าที่ห่างกัน ≥ 1 วัน ไม่งั้น null
 */
export function avgKmPerDay(readings: { km: number; at: Date }[]): number | null {
  if (readings.length < 2) return null;
  const s = [...readings].sort((a, b) => a.at.getTime() - b.at.getTime());
  const first = s[0]!;
  const last = s[s.length - 1]!;
  const days = (last.at.getTime() - first.at.getTime()) / DAY;
  if (days < 1 || last.km <= first.km) return null;
  return Math.round(((last.km - first.km) / days) * 10) / 10;
}
