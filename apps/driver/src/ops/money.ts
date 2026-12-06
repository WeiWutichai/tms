/**
 * เงิน / ลิตร / เลขไมล์ในแอปคนขับ (P2D-ST5-T05) — เก็บและส่งเป็น string ทศนิยม (ไม่มี float ใน payload — plan/14)
 * คำนวณด้วยจำนวนเต็มของหน่วยย่อย (สตางค์ / 0.01 ลิตร) จึงไม่มีปัดเศษผิด
 */

const DEC = /^(\d{1,12})(?:\.(\d{1,2}))?$/;

/** ข้อความที่คนขับพิมพ์ ("5,731.01" / "85." / มีสัญลักษณ์บาท) → "5731.01" · ว่าง/ผิดรูป/≤ 0 = null */
export function parseDecimal(input: string): string | null {
  const v = input.replace(/[,\s\u0E3F]/g, '').replace(/\.$/, '');
  const m = DEC.exec(v);
  if (!m) return null;
  const int = m[1]!.replace(/^0+(?=\d)/, '');
  const out = m[2] ? `${int}.${m[2]}` : int;
  return units(out) > 0 ? out : null;
}

/** "5731.01" → 573101 (หน่วย 0.01) */
export function units(s: string): number {
  const [i, f = ''] = s.split('.');
  return Number(i) * 100 + Number((f + '00').slice(0, 2));
}

/** 573101 → "5731.01" */
export function fromUnits(u: number): string {
  const neg = u < 0;
  const a = Math.abs(Math.round(u));
  const s = `${Math.floor(a / 100)}.${String(a % 100).padStart(2, '0')}`;
  return neg ? `-${s}` : s;
}

/** ตัวเลขเงินแบบต้นแบบ `fmtB()` (ไม่รวมสัญลักษณ์บาท — ใส่ด้วย t('money.baht')): "1,980.28" */
export function moneyNum(s: string): string {
  const neg = s.startsWith('-');
  const [i, f = ''] = (neg ? s.slice(1) : s).split('.');
  const int = Number(i).toLocaleString('en-US');
  return `${neg ? '-' : ''}${int}.${(f + '00').slice(0, 2)}`;
}

/** เลขไมล์ (กม. จำนวนเต็ม) จากข้อความ "245,180" → 245180 · ว่าง/ผิด = null */
export function parseKm(input: string): number | null {
  const v = input.replace(/[,\s]/g, '');
  if (!/^\d{1,8}$/.test(v)) return null;
  return Number(v);
}

/** ลิตร × ราคา/ลิตร (หน่วย 0.0001) → ยอดหน่วย 0.01 ปัดครึ่งขึ้น */
export function litersTimesPrice(liters: string, price: string): string {
  return fromUnits(Math.round((units(liters) * units(price)) / 100));
}

/** plan/14 P2D-ST5-T05: ยอด ≈ ลิตร × ราคา ± 1.00 — เกิน = ไม่ตรง */
export function amountMismatch(liters: string, price: string, amount: string): boolean {
  const product = units(liters) * units(price); // หน่วย 0.0001
  return Math.abs(product - units(amount) * 100) > 100 * 100;
}

/** plan/14 P2D-ST5-T05: ลิตร ≤ ความจุถัง × 1.05 — เกิน = ส่งไม่ได้ */
export function exceedsTank(liters: string, tankCapacityL: string | null | undefined): boolean {
  if (!tankCapacityL) return false;
  const cap = parseDecimal(tankCapacityL);
  if (!cap) return false;
  return units(liters) * 100 > units(cap) * 105;
}
