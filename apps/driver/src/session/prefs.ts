import type { SecureKv } from '../api/session';

/**
 * ค่าที่จำต่อเครื่อง (P2D-ST3-T02) — เก็บใน secure storage เดียวกับ token (ไม่ใช่ข้อมูลลับ แต่ไม่อยากให้ backup ข้ามเครื่อง)
 * - เบอร์ล่าสุดที่เข้าสู่ระบบสำเร็จ → S5 กลับ M1 ด้วยเบอร์เดิม (DRV-254)
 * - ผล M10: เวอร์ชันประกาศความเป็นส่วนตัวที่รับทราบ + คำตอบสิทธิ์ (ต้นแบบ "ตั้งค่าครั้งเดียวต่อเครื่อง")
 * (เจ้าของคิวเก็บในฐานของ tenant เอง — `meta.ownerDriverId` + `outbox.driver_id` ดู src/offline/sync.ts)
 */

/** เวอร์ชันข้อความประกาศ (แม่แบบในแอป — ร่าง รอทนาย X-17) · เปลี่ยนข้อความ = เปลี่ยนเวอร์ชัน → คนขับต้องผ่าน M10 ใหม่ */
export const PRIVACY_NOTICE_VERSION = 'draft-2026-12-01';

export type PermKind = 'loc' | 'cam' | 'noti';
export type PermAnswer = 'granted' | 'denied';

export interface PermRecord {
  noticeVersion: string;
  /** ISO เวลาที่กด "เริ่มใช้งาน" */
  ackAt: string;
  answers: Partial<Record<PermKind, PermAnswer>>;
}

export interface Prefs {
  lastPhone(): Promise<string | null>;
  setLastPhone(phone: string): Promise<void>;
  perm(): Promise<PermRecord | null>;
  setPerm(r: PermRecord): Promise<void>;
  clearLastPhone(): Promise<void>;
  /** เครื่องนี้เคยเข้าสู่ระบบสำเร็จ (ไม่ลบตอนออกจากระบบ — ใช้เลือกข้อความไม่มีเน็ต "ครั้งแรก") */
  knownDevice(): Promise<boolean>;
  setKnownDevice(): Promise<void>;
  /** P2D-ST6-T01 จำนวนบริษัทที่เบอร์นี้เข้าได้ (จากขั้นเลือกบริษัทของ M1) — > 1 = M9 แสดง "สลับบริษัท" */
  tenantCount?(): Promise<number>;
  setTenantCount?(n: number): Promise<void>;
}

export const LAST_PHONE_KEY = 'tms.driver.lastPhone';
export const PERM_KEY = 'tms.driver.perm';
export const KNOWN_DEVICE_KEY = 'tms.driver.knownDevice';
export const TENANT_COUNT_KEY = 'tms.driver.tenantCount';

export function createPrefs(kv: SecureKv): Prefs {
  return {
    lastPhone: () => kv.getItemAsync(LAST_PHONE_KEY),
    setLastPhone: (p) => kv.setItemAsync(LAST_PHONE_KEY, p),
    async perm() {
      const raw = await kv.getItemAsync(PERM_KEY);
      try {
        return raw ? (JSON.parse(raw) as PermRecord) : null;
      } catch {
        return null; // ค่าเสีย = ผ่าน M10 ใหม่
      }
    },
    setPerm: (r) => kv.setItemAsync(PERM_KEY, JSON.stringify(r)),
    clearLastPhone: () => kv.deleteItemAsync(LAST_PHONE_KEY),
    knownDevice: async () => (await kv.getItemAsync(KNOWN_DEVICE_KEY)) === '1',
    setKnownDevice: () => kv.setItemAsync(KNOWN_DEVICE_KEY, '1'),
    tenantCount: async () => Number((await kv.getItemAsync(TENANT_COUNT_KEY)) ?? '1') || 1,
    setTenantCount: (n) => kv.setItemAsync(TENANT_COUNT_KEY, String(n)),
  };
}

/** ผ่าน M10 แล้วด้วยประกาศเวอร์ชันปัจจุบัน */
export function permDone(r: PermRecord | null): boolean {
  return !!r && r.noticeVersion === PRIVACY_NOTICE_VERSION;
}
