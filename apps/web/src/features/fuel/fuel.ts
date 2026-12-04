import { ApiError } from '../../api';
import type { T } from '../../i18n';
import type { MessageKey } from '../../i18n/th';
import { fieldErrors, problemText } from '../master/problems';
import type { FuelLog } from './useFuelLogs';

/**
 * แท็บของต้นแบบ v4 `fuel` (ไม่มี "ทั้งหมด" — ค่าเริ่ม "น้ำมัน"): น้ำมัน · ทางด่วน · ค่าปรับ/จอด · อื่นๆ
 * `all` = ไม่กรองประเภท (ตอนกดการ์ด "รายการผิดปกติ" — ต้นแบบ kf ตั้งแท็บเป็น all)
 */
export const TABS = ['FUEL', 'TOLL', 'FINE_PARKING', 'OTHER'] as const;
export type Tab = (typeof TABS)[number] | 'all';
export const tabEntryTypes = (tab: Tab): string =>
  tab === 'all' ? '' : tab === 'FINE_PARKING' ? 'FINE,PARKING' : tab;

/** ตัวเลือกคอลัมน์ "ที่มา" (ต้นแบบ: บัตรฟลีท / ใบเสร็จ / เบิกเงิน — + แอปคนขับ ที่ระบบเพิ่ม) */
export const SOURCE_OPTS = [
  'FLEET_CARD_IMPORT',
  'MANUAL',
  'CASH_ADVANCE',
  'DRIVER_APP',
  // P2-FLEET-T03 จ่ายจากถังบริษัท (spec/06 FLT-I แหล่ง "ถังบริษัท")
  'COMPANY_TANK',
] as const;
/** ตัวเลือกคอลัมน์ "สถานะ" (ต้นแบบ: ตรวจแล้ว / รอตรวจ / ผิดปกติ) */
export const STATUS_OPTS = ['APPROVED', 'PENDING', 'REJECTED'] as const;

export const statusLabel = (t: T, s: string) => t(`fuel.st.${s}` as MessageKey);
export const sourceLabel = (t: T, s: string) => t(`fuel.src.${s}` as MessageKey);
export const typeLabel = (t: T, s: string) => t(`fuel.type.${s}` as MessageKey);

/** ปั๊ม / ผู้ขาย — รายการจากเงินเบิกที่ไม่มีชื่อปั๊ม = "ปั๊มระหว่างทาง · ADV-…" (ต้นแบบ fxRows) */
export function vendorText(t: T, x: Pick<FuelLog, 'station' | 'cashAdvanceNo' | 'entryType'>) {
  if (x.station) return x.station;
  if (x.cashAdvanceNo)
    return t(`fuel.vendor.adv.${x.entryType}` as MessageKey, { no: x.cashAdvanceNo });
  return '—';
}

/** ป้ายที่มา: รายการที่ผูก/มาจากเงินเบิก = "เบิกเงิน" (ต้นแบบ fxRows src 'เบิกเงิน') · อื่น ๆ = ที่มาจริง */
export const shownSource = (x: Pick<FuelLog, 'source' | 'cashAdvanceId'>) =>
  x.cashAdvanceId ? 'CASH_ADVANCE' : x.source;

/** วันเวลาไทย "YYYY-MM-DD HH:mm" (Asia/Bangkok — UTC+7 ไม่มี DST) สำหรับไฟล์ CSV */
export function bangkokDateTime(iso: string): string {
  const d = new Date(new Date(iso).getTime() + 7 * 3600_000).toISOString();
  return `${d.slice(0, 10)} ${d.slice(11, 16)}`;
}

/** ลิตร: ต้นแบบแสดงทศนิยม 1 ตำแหน่ง — ค่าที่มีสตางค์ลิตร (ทศนิยมที่ 2 ≠ 0) แสดงครบ 2 ตำแหน่ง (ไม่ปัดทิ้ง) */
export function litersText(v: string | null): string {
  if (v === null) return '—';
  return v.endsWith('0') ? v.slice(0, -1) : v;
}

/** เลขไมล์ "125,400" */
export const kmText = (v: number | null) =>
  v === null ? '—' : v.toLocaleString('en-US', { maximumFractionDigits: 1 });

/** ต่ำกว่าค่าเฉลี่ยของรถเกิน 20% → % ที่ต่ำกว่า (ต้นแบบ low = kmpl < avg × 0.8) · ไม่ต่ำ = null */
export function lowPct(x: Pick<FuelLog, 'kmPerLiter' | 'vehicleAvgKmPerLiter'>): number | null {
  if (x.kmPerLiter === null || x.vehicleAvgKmPerLiter === null) return null;
  const k = Number(x.kmPerLiter);
  const avg = Number(x.vehicleAvgKmPerLiter);
  if (!(avg > 0) || !(k < avg * 0.8)) return null;
  return Math.round((1 - k / avg) * 100);
}

/** บาท "1,234.50" / "1234.5" → "1234.50" · ว่าง/ผิดรูป = null (ไม่ใช้ float) */
export function normMoney(v: string): string | null {
  const s = v.replace(/,/g, '').trim();
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(s)) return null;
  const [i = '0', f = ''] = s.split('.');
  return `${BigInt(i)}.${(f + '00').slice(0, 2)}`;
}

/** ลิตร × ราคา/ลิตร → ยอด (สตางค์ bigint ปัด half-up — สูตรเดียวกับ @tms/domain `fuelAmount`) */
export function calcAmount(liters: string, ppl: string): string | null {
  const l = normMoney(liters);
  const p = normMoney(ppl);
  if (!l || !p) return null;
  const toInt = (x: string) => BigInt(x.replace('.', ''));
  const raw = toInt(l) * toInt(p); // สเกล 10^4
  const q = raw / 100n;
  const r = raw % 100n;
  const sat = r * 2n >= 100n ? q + 1n : q;
  return `${sat / 100n}.${String(sat % 100n).padStart(2, '0')}`;
}

export function fuelErrorText(err: unknown, t: T): string | null {
  if (!err) return null;
  if (err instanceof ApiError) {
    const f = Object.values(fieldErrors(err, t))[0];
    if (f) return f;
  }
  return problemText(err, t);
}
