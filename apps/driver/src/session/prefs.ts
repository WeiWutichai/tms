import type { SecureKv } from '../api/session';
import { safeId } from '../offline/keys';

/**
 * ค่าที่จำต่อเครื่อง (P2D-ST3-T02) — เก็บใน secure storage เดียวกับ token (ไม่ใช่ข้อมูลลับ แต่ไม่อยากให้ backup ข้ามเครื่อง)
 * - เบอร์ล่าสุดที่เข้าสู่ระบบสำเร็จ → S5 กลับ M1 ด้วยเบอร์เดิม (DRV-254)
 * - ผล M10: เวอร์ชันประกาศความเป็นส่วนตัวที่รับทราบ + คำตอบสิทธิ์ (ต้นแบบ "ตั้งค่าครั้งเดียวต่อเครื่อง")
 * - เจ้าของคิวต่อ tenant: คนขับคนแรกที่ใช้ฐานของ tenant นั้นในเครื่องนี้ (login คนละคน → ไม่ส่งคิวเดิม — DRV-254)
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
  queueOwner(tenantId: string): Promise<string | null>;
  setQueueOwner(tenantId: string, driverId: string): Promise<void>;
}

export const LAST_PHONE_KEY = 'tms.driver.lastPhone';
export const PERM_KEY = 'tms.driver.perm';
export const queueOwnerKey = (tenantId: string) => `tms.driver.queueOwner.${safeId(tenantId)}`;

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
    queueOwner: (t) => kv.getItemAsync(queueOwnerKey(t)),
    setQueueOwner: (t, d) => kv.setItemAsync(queueOwnerKey(t), d),
  };
}

/** ผ่าน M10 แล้วด้วยประกาศเวอร์ชันปัจจุบัน */
export function permDone(r: PermRecord | null): boolean {
  return !!r && r.noticeVersion === PRIVACY_NOTICE_VERSION;
}
