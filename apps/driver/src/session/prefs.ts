import type { SecureKv } from '../api/session';
import type { DriverPrivacyAck, DriverPrivacyNotice } from '../api/types';
import { safeId } from '../offline/keys';

/**
 * ค่าที่จำต่อเครื่อง (P2D-ST3-T02) — เก็บใน secure storage เดียวกับ token (ไม่ใช่ข้อมูลลับ แต่ไม่อยากให้ backup ข้ามเครื่อง)
 * - เบอร์ล่าสุดที่เข้าสู่ระบบสำเร็จ → S5 กลับ M1 ด้วยเบอร์เดิม (DRV-254)
 * - ผล M10 ต่อบริษัท + คนขับ: เวอร์ชันประกาศความเป็นส่วนตัวที่รับทราบ + คำตอบสิทธิ์ (DRV-241)
 * (เจ้าของคิวเก็บในฐานของ tenant เอง — `meta.ownerDriverId` + `outbox.driver_id` ดู src/offline/sync.ts)
 */

/** เวอร์ชันข้อความประกาศ (แม่แบบในแอป — ร่าง รอทนาย X-17) · เปลี่ยนข้อความ = เปลี่ยนเวอร์ชัน (test prefs.test.ts บังคับ — เวอร์ชันนี้เป็นหลักฐานว่าแสดงอะไร) → คนขับต้องผ่าน M10 ใหม่ */
export const PRIVACY_NOTICE_VERSION = 'draft-2026-12-01';

export type PermKind = 'loc' | 'cam' | 'noti';
export type PermAnswer = 'granted' | 'denied';

export interface AckOwner {
  tenantId: string;
  driverId: string;
}

export interface PermRecord {
  /** เวอร์ชันข้อความแม่แบบในแอป (`PRIVACY_NOTICE_VERSION`) ที่แสดงตอนรับทราบ */
  templateVersion: string;
  /** เวอร์ชันประกาศของบริษัท (`privacyNotice.version`) ที่แสดงตอนรับทราบ — null = ยังไม่ได้จาก server ตอนนั้น */
  noticeVersion: string | null;
  /** ISO เวลาที่กด "เริ่มใช้งาน" */
  ackAt: string;
  answers: Partial<Record<PermKind, PermAnswer>>;
  /** id ของการรับทราบนี้ที่ส่ง server (แอป ≥ 0.0.5) — ไม่มี = รุ่นก่อน ยังไม่เคยส่ง */
  ackId?: string;
  /** การรับทราบที่ยังไม่ถึง server (เก็บในค่าเดียวกัน — เขียนครั้งเดียวไม่หลุดครึ่งทาง) */
  pending?: DriverPrivacyAck[];
}

export interface Prefs {
  lastPhone(): Promise<string | null>;
  setLastPhone(phone: string): Promise<void>;
  perm(o: AckOwner): Promise<PermRecord | null>;
  setPerm(o: AckOwner, r: PermRecord): Promise<void>;
  /** แอป ≤ 0.0.2 เก็บต่อเครื่อง (ย้ายตอนเปิดแอป / ทิ้งตอน login ใหม่) */
  legacyPerm(): Promise<PermRecord | null>;
  clearLegacyPerm(): Promise<void>;
  clearLastPhone(): Promise<void>;
  /** เครื่องนี้เคยเข้าสู่ระบบสำเร็จ (ไม่ลบตอนออกจากระบบ — ใช้เลือกข้อความไม่มีเน็ต "ครั้งแรก") */
  knownDevice(): Promise<boolean>;
  setKnownDevice(): Promise<void>;
  /** P2D-ST6-T01 จำนวนบริษัทที่เบอร์นี้เข้าได้ (จากขั้นเลือกบริษัทของ M1) — > 1 = M9 แสดง "สลับบริษัท" */
  tenantCount?(): Promise<number>;
  setTenantCount?(n: number): Promise<void>;
}

export const LAST_PHONE_KEY = 'tms.driver.lastPhone';
/** แอป ≤ 0.0.2 (ต่อเครื่อง) */
export const PERM_KEY = 'tms.driver.perm';
export const ackKey = (o: AckOwner): string =>
  `tms.driver.ack.${safeId(o.tenantId)}.${safeId(o.driverId)}`;
export const KNOWN_DEVICE_KEY = 'tms.driver.knownDevice';
export const TENANT_COUNT_KEY = 'tms.driver.tenantCount';

export function createPrefs(kv: SecureKv): Prefs {
  return {
    lastPhone: () => kv.getItemAsync(LAST_PHONE_KEY),
    setLastPhone: (p) => kv.setItemAsync(LAST_PHONE_KEY, p),
    async perm(o) {
      const raw = await kv.getItemAsync(ackKey(o));
      try {
        return raw ? (JSON.parse(raw) as PermRecord) : null;
      } catch {
        return null; // ค่าเสีย = ผ่าน M10 ใหม่
      }
    },
    setPerm: (o, r) => kv.setItemAsync(ackKey(o), JSON.stringify(r)),
    clearLegacyPerm: () => kv.deleteItemAsync(PERM_KEY),
    async legacyPerm() {
      const raw = await kv.getItemAsync(PERM_KEY);
      if (!raw) return null;
      try {
        const r = JSON.parse(raw) as { noticeVersion: string; ackAt: string };
        return {
          templateVersion: r.noticeVersion,
          noticeVersion: null,
          ackAt: r.ackAt,
          answers: (r as Partial<PermRecord>).answers ?? {},
        };
      } catch {
        return null;
      }
    },
    clearLastPhone: () => kv.deleteItemAsync(LAST_PHONE_KEY),
    knownDevice: async () => (await kv.getItemAsync(KNOWN_DEVICE_KEY)) === '1',
    setKnownDevice: () => kv.setItemAsync(KNOWN_DEVICE_KEY, '1'),
    tenantCount: async () => Number((await kv.getItemAsync(TENANT_COUNT_KEY)) ?? '1') || 1,
    setTenantCount: (n) => kv.setItemAsync(TENANT_COUNT_KEY, String(n)),
  };
}

/** รับทราบประกาศชุดปัจจุบันแล้ว · ยังไม่รู้ประกาศของบริษัท (ออฟไลน์ / server รุ่นเก่า) = ดูแค่แม่แบบในแอป */
export function ackCurrent(r: PermRecord, notice: DriverPrivacyNotice | null): boolean {
  return (
    r.templateVersion === PRIVACY_NOTICE_VERSION && (!notice || r.noticeVersion === notice.version)
  );
}
