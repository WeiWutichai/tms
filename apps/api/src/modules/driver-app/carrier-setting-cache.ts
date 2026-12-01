/**
 * cache ค่าตั้ง `driverApp.allowCarrierDrivers` ต่อบริษัท (P2D-ST2-T05 review) — AuthGuard ตรวจทุกคำขอของคนขับรถร่วม
 * ค่าใหม่มีผลภายใน ≤ 60 วิ ข้าม instance · instance ที่แก้ค่าล้างทันที (SettingsService) · ไฟล์นี้ไม่ import อะไร (กันวงจร import)
 */
export const CARRIER_SETTING_TTL_MS = 60_000;
const cache = new Map<string, { v: boolean; at: number }>();

export function cachedCarrierDrivers(tenantId: string, now = Date.now()): boolean | undefined {
  const hit = cache.get(tenantId);
  return hit && now - hit.at < CARRIER_SETTING_TTL_MS ? hit.v : undefined;
}
export function rememberCarrierDrivers(tenantId: string, v: boolean, now = Date.now()): void {
  cache.set(tenantId, { v, at: now });
}
export function invalidateCarrierDrivers(tenantId: string): void {
  cache.delete(tenantId);
}
