import type { T } from '../../i18n';
import { formatDistance } from '../../jobs/geo';
import type { TripView } from '../../jobs/derive';

/** ตัวเลขแบบต้นแบบ `num()` (en-US มีจุลภาค) — จำนวนสินค้า/น้ำหนักเป็นทศนิยมได้ */
export function num(v: string | number): string {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return String(v);
  return n.toLocaleString('en-US', { maximumFractionDigits: 3 });
}

/** "1.2 กม." / "850 ม." */
export function dist(t: T, m: number): string {
  const d = formatDistance(m);
  return t(d.unit === 'km' ? 'dist.km' : 'dist.m', { v: d.value });
}

/** บรรทัดรองของการ์ด M2 (ต้นแบบ: "นัด 08:00 น. · 2 จุดส่ง · 8,600 กก.") */
export function cardMeta(t: T, v: TripView): string {
  return [
    v.time ? t('home.metaTime', { time: v.time }) : null,
    t('home.metaStops', { n: v.deliveries }),
    v.weightKg !== null ? t('home.metaKg', { kg: num(v.weightKg) }) : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** บรรทัดรองของหัว M3 (ต้นแบบ: "TRP-2611-0041 · 2 จุดส่ง · 8,600 กก.") */
export function jobMeta(t: T, v: TripView): string {
  return [
    v.trip.tripNo,
    t('home.metaStops', { n: v.deliveries }),
    v.weightKg !== null ? t('home.metaKg', { kg: num(v.weightKg) }) : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** เวลาตอนนี้ HH:MM (ข้อความ toast "ถึง … 09:12 น.") */
export function nowHhmm(ms: number = Date.now()): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
