import type { DriverTodayStop } from '../api/types';
import type { Gps } from '../offline/sync';

/**
 * geofence ของปุ่ม "ถึงจุด" (docs/04 E2 Geofence "เตือนไม่บล็อก" · spec/04 DRV-110 / DRV-243 / §9 ข้อ 8)
 * - ในรัศมี (`site.geofenceRadiusM` ของสถานที่ — ไม่ตั้ง/0 = `appSettings.geofenceDefaultM` หรือ 200) → บันทึกทันที
 * - นอกรัศมี → dialog เหตุผล + ระยะ "ห่างจุด 1.2 กม." แล้วบันทึกได้ (ไม่บล็อก)
 * - ไม่มีพิกัด GPS (ปิด GPS / ไม่ให้สิทธิ์) → ต้องใส่เหตุผลทุกครั้ง (DRV-243) · ระยะไม่ทราบ
 * - สถานที่ไม่มีพิกัด → กดได้ไม่ต้องเหตุผล (spec/04 §9 ข้อ 8 · plan/14 §4.1 DECISION) — server ไม่คำนวณระยะ
 */
/** ค่าเริ่มเดียวกับ server (site `geofenceRadiusM` ค่าเริ่ม 200 — spec/02 §2) · บริษัทตั้งเองได้ `appSettings.geofenceDefaultM` */
export const GEOFENCE_DEFAULT_M = 200;

const R = 6_371_000;
const rad = (d: number) => (d * Math.PI) / 180;

/** ระยะทางบนผิวโลก (เมตร) — haversine */
export function distanceM(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export type GeofenceCheck =
  | { kind: 'inside'; distanceM: number }
  | { kind: 'outside'; distanceM: number; radiusM: number }
  | { kind: 'noGps' }
  | { kind: 'noSite' };

export function checkGeofence(
  site: DriverTodayStop['site'],
  gps: Gps | null,
  defaultM?: number | null,
): GeofenceCheck {
  if (site.lat === null || site.lng === null) return { kind: 'noSite' };
  if (!gps) return { kind: 'noGps' };
  const d = distanceM(gps, { lat: site.lat, lng: site.lng });
  const fallback = defaultM && defaultM > 0 ? defaultM : GEOFENCE_DEFAULT_M;
  const radiusM = site.geofenceRadiusM > 0 ? site.geofenceRadiusM : fallback;
  return d <= radiusM
    ? { kind: 'inside', distanceM: d }
    : { kind: 'outside', distanceM: d, radiusM };
}

/** ระยะแบบอ่านง่าย: < 1 กม. = เมตร (ปัด 10) · ≥ 1 กม. = กม. ทศนิยม 1 ตำแหน่ง ("1.2") — หน่วยอยู่ใน catalog */
export function formatDistance(m: number): { value: string; unit: 'm' | 'km' } {
  if (m < 1000) return { value: String(Math.max(10, Math.round(m / 10) * 10)), unit: 'm' };
  const km = Math.round(m / 100) / 10;
  return {
    value: km.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
    unit: 'km',
  };
}
