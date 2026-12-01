import type { DriverTodayStop, SiteAddress } from '../api/types';

/** ที่อยู่เป็นบรรทัดเดียว (ตามลำดับของ SiteAddressDto) — ไม่มี = '' */
export function addressText(a: SiteAddress | null | undefined): string {
  if (!a) return '';
  return [a.line1, a.line2, a.subdistrict, a.district, a.province, a.postcode]
    .map((x) => (x ?? '').trim())
    .filter(Boolean)
    .join(' ');
}

/**
 * ปุ่ม "นำทาง" (docs/04 E2 M3 · plan/14 X-16 ค่าเริ่ม): Google Maps URL แบบ universal (ไม่ใช้ API key — เปิดแอป Google Maps ถ้ามี
 * ไม่มีก็เปิดเบราว์เซอร์) ด้วยพิกัดของสถานที่ · ไม่มีพิกัด → ค้นด้วยที่อยู่ข้อความ (spec/04 §9 ข้อ 8) · ไม่มีทั้งคู่ → ชื่อสถานที่
 */
export function mapsUrl(site: DriverTodayStop['site']): string {
  const dest =
    site.lat !== null && site.lng !== null
      ? `${site.lat},${site.lng}`
      : addressText(site.address) || site.name;
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(dest)}&travelmode=driving`;
}

/** ปุ่ม "โทร" → dialer ของเครื่อง (เก็บเฉพาะตัวเลขและ +) · ไม่มีเบอร์ = null */
export function telUrl(phone: string | null | undefined): string | null {
  const p = (phone ?? '').replace(/[^\d+]/g, '');
  return p ? `tel:${p}` : null;
}
