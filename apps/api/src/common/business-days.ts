/**
 * วันทำการ (จันทร์–ศุกร์ ตามเวลาไทย) — P1-ST2-T06 SLA คิวอนุมัติ 1 วันทำการ / owner ตอบคำขอเข้าร่วม 3 วันทำการ (spec/01 §10.3, PLT-107)
 * วันหยุดนักขัตฤกษ์ไม่นับ (ระบบยังไม่มีปฏิทินวันหยุด — แบบเดียวกับ document-reconcile "วันทำการสุดท้ายของเดือน") [OPEN — PO]
 */
const BKK_MS = 7 * 3600_000;
const DAY_MS = 86_400_000;

const isWeekendBkk = (ms: number) => {
  const d = new Date(ms + BKK_MS).getUTCDay();
  return d === 0 || d === 6;
};

/**
 * เวลา + n วันทำการ: เดินทีละวัน (เวลาเดิมของวัน) ข้ามเสาร์–อาทิตย์ · เริ่มในวันหยุด = นับจากเริ่มวันทำการถัดไป
 * เช่น ศุกร์ 10:00 + 1 = จันทร์ 10:00 · เสาร์ 10:00 + 1 = อังคาร 00:00 (เวลาไทย)
 */
export function addBusinessDays(from: Date, n: number): Date {
  let ms = from.getTime();
  if (isWeekendBkk(ms)) {
    // ไปเริ่มวันจันทร์ 00:00 เวลาไทย
    const startOfDay = Math.floor((ms + BKK_MS) / DAY_MS) * DAY_MS - BKK_MS;
    ms = startOfDay;
    while (isWeekendBkk(ms)) ms += DAY_MS;
  }
  let left = n;
  while (left > 0) {
    ms += DAY_MS;
    if (!isWeekendBkk(ms)) left--;
  }
  return new Date(ms);
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** วันที่ (YYYY-MM-DD) ตามเวลาไทยของ ms */
const bkkDate = (ms: number) => new Date(ms + BKK_MS).toISOString().slice(0, 10);

/**
 * P1-ST5-T06 เวลาที่ผ่านไปเป็น "วันทำการ" ระหว่าง `from` → `to` (เกณฑ์ ข "ตั้งค่า connector ≤ 3 วันทำการ" — plan/13 §6):
 * นับเฉพาะช่วงเวลาที่ตกในวันทำการตามเวลาไทย (จันทร์–ศุกร์ ที่ไม่อยู่ใน `holidays`) หาร 24 ชม. ปัดทศนิยม 1 ตำแหน่ง
 * เช่น ศุกร์ 10:00 → จันทร์ 10:00 = 1.0 · มีวันหยุดวันจันทร์ → อังคาร 10:00 = 1.0
 * `holidays` = วันหยุดนักขัตฤกษ์ YYYY-MM-DD (ค่าตั้งแพลตฟอร์ม `ops.holidays` — ทีม Innovera ดูแล ไม่เดาวันหยุดในโค้ด)
 * `to` ก่อน `from` = 0 · เพดาน 10 ปี (กันวนไม่จบ)
 */
export function businessDaysBetween(from: Date, to: Date, holidays: Iterable<string> = []): number {
  const off = new Set([...holidays].filter((d) => DATE_RE.test(d)));
  const a = from.getTime();
  const b = to.getTime();
  if (!(b > a)) return 0;
  let dayStart = Math.floor((a + BKK_MS) / DAY_MS) * DAY_MS - BKK_MS;
  let ms = 0;
  for (let i = 0; dayStart < b && i < 3660; i++, dayStart += DAY_MS) {
    if (isWeekendBkk(dayStart) || off.has(bkkDate(dayStart))) continue;
    const s = Math.max(a, dayStart);
    const e = Math.min(b, dayStart + DAY_MS);
    if (e > s) ms += e - s;
  }
  return Math.round((ms / DAY_MS) * 10) / 10;
}
