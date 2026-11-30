import type { SecureKv } from '../api/session';

/**
 * กุญแจเข้ารหัสฐานในเครื่อง แยกต่อ tenant (DRV-069, DRV-103) — สุ่ม 256 bit ครั้งแรกแล้วเก็บใน secure storage
 * (Android Keystore / iOS Keychain) · ไม่เคยเขียนลงไฟล์ธรรมดา · ลบแอป = กุญแจหาย = ฐานเปิดไม่ได้ (ตั้งใจ)
 */
export function dbFileName(tenantId: string): string {
  return `tms-driver-${safeId(tenantId)}.db`;
}

/** expo-secure-store รับ key เฉพาะ [A-Za-z0-9._-] */
export function safeId(s: string): string {
  return s.replace(/[^A-Za-z0-9._-]/g, '_');
}

export function dbKeyName(tenantId: string): string {
  return `tms.driver.dbkey.${safeId(tenantId)}`;
}

export async function dbKeyFor(
  tenantId: string,
  kv: SecureKv,
  randomBytes: (n: number) => Uint8Array,
): Promise<string> {
  const name = dbKeyName(tenantId);
  const existing = await kv.getItemAsync(name);
  if (existing && /^[0-9a-f]{64}$/.test(existing)) return existing;
  const hex = Array.from(randomBytes(32), (b) => b.toString(16).padStart(2, '0')).join('');
  if (hex.length !== 64) throw new Error('random key generation failed');
  await kv.setItemAsync(name, hex);
  return hex;
}
