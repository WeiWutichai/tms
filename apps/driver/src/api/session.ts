/**
 * session ของคนขับ (P2D-ST1-T04) — token เก็บใน secure storage ของเครื่องเท่านั้น
 * (Android Keystore / iOS Keychain ผ่าน expo-secure-store — ไม่เก็บใน AsyncStorage/SQLite/ไฟล์ธรรมดา)
 *
 * access JWT 15 นาที + refresh token ผูก `driver_device` (docs/01 §5.5 — OTP: วันตามบริษัทตั้ง · QR: 90 วันนับจากใช้ล่าสุด D-85) · refresh หมุนทุกครั้ง (DRV-102)
 */

export interface DriverSession {
  accessToken: string;
  /** epoch ms ที่ access token หมดอายุ (คิดจาก `expiresIn` ตอนได้ token) */
  accessExpiresAt: number;
  refreshToken: string | null;
  refreshExpiresAt: string | null;
  tenantId: string | null;
  tenantName: string | null;
  driverId: string | null;
  /** `driver_device.id` ฝั่ง server (ไม่ใช่ installation id) */
  serverDeviceId: string | null;
}

/** ที่เก็บแบบ key/value ที่ปลอดภัย — interface เดียวกับ expo-secure-store (แทนด้วยของปลอมใน test) */
export interface SecureKv {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
}

export interface TokenStore {
  /** `fresh` = อ่าน secure store ใหม่ (ไม่ใช้ cache) — ใช้ก่อน refresh เพราะ refresh token อาจถูกหมุนโดย instance อื่น */
  load(o?: { fresh?: boolean }): Promise<DriverSession | null>;
  save(s: DriverSession): Promise<void>;
  clear(): Promise<void>;
  /** installation id ของแอป (ส่งเป็น `deviceId` ตอน OTP/refresh) — สร้างครั้งแรกแล้วคงที่จนลบแอป */
  installationId(): Promise<string>;
}

export const SESSION_KEY = 'tms.driver.session';
export const INSTALLATION_KEY = 'tms.driver.installationId';

export function createTokenStore(kv: SecureKv, newId: () => string): TokenStore {
  let cache: DriverSession | null | undefined;
  return {
    async load(o) {
      if (cache !== undefined && !o?.fresh) return cache;
      const raw = await kv.getItemAsync(SESSION_KEY);
      try {
        cache = raw ? (JSON.parse(raw) as DriverSession) : null;
      } catch {
        cache = null; // ค่าเสีย → ถือว่ายังไม่ login (ต้อง OTP ใหม่) ไม่ล้มทั้งแอป
      }
      return cache;
    },
    async save(s) {
      // เขียนลงเครื่องก่อน แล้วค่อยตั้ง cache — เขียนไม่สำเร็จ = cache ยังเป็นค่าเดิม (ไม่ใช้ token ที่ไม่ได้เก็บจริง)
      await kv.setItemAsync(SESSION_KEY, JSON.stringify(s));
      cache = s;
    },
    async clear() {
      await kv.deleteItemAsync(SESSION_KEY);
      cache = null;
    },
    async installationId() {
      const v = await kv.getItemAsync(INSTALLATION_KEY);
      if (v) return v;
      const id = newId();
      await kv.setItemAsync(INSTALLATION_KEY, id);
      return id;
    },
  };
}

/** ที่เก็บในหน่วยความจำ — ใช้ใน test เท่านั้น */
export function memoryKv(): SecureKv & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    async getItemAsync(k) {
      return data.get(k) ?? null;
    },
    async setItemAsync(k, v) {
      data.set(k, v);
    },
    async deleteItemAsync(k) {
      data.delete(k);
    },
  };
}
