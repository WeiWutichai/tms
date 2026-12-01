import { getRandomBytes } from 'expo-crypto';
import * as Network from 'expo-network';
import * as SQLite from 'expo-sqlite';
import { secureKv } from '../api/platform';
import { openEncryptedDb, wipeTenantDb, type OpenDeps } from './open';
import type { NetworkMonitor, Scheduler } from './sync';

/**
 * ต่อ outbox เข้ากับของจริงบนเครื่อง (test ไม่ใช้ไฟล์นี้ — ใช้ testing.ts)
 *
 * [DECISION — lead 30 พ.ย. 2569, ย้อนได้] ฐานเข้ารหัส = expo-sqlite (Expo SDK 58) + SQLCipher ที่ bundle มากับ
 * expo-sqlite (`app.json` plugin `["expo-sqlite", { "useSQLCipher": true }]`) — คอมไพล์เข้าแอป ไม่ต้องต่อเน็ตตอนใช้งาน
 * ไม่ต้องเพิ่ม native lib อื่น · กุญแจ 256 bit ต่อ tenant ใน Keystore ผ่าน expo-secure-store (keys.ts)
 * ตรวจ SQLCipher / กุญแจ / กักฐานที่เปิดไม่ได้ อยู่ใน open.ts
 */
const openDeps: OpenDeps = {
  kv: secureKv,
  randomBytes: getRandomBytes,
  openDatabaseAsync: (name) => SQLite.openDatabaseAsync(name),
  deleteDatabaseAsync: (name) => SQLite.deleteDatabaseAsync(name),
  now: Date.now,
};

export async function openTenantDb(tenantId: string) {
  return openEncryptedDb(tenantId, openDeps);
}

/** ลบฐาน + กุญแจของ tenant (ออกจากระบบสำเร็จ — DRV-246) · ต้องปิดฐานก่อน */
export function wipeDeviceTenantDb(tenantId: string): Promise<void> {
  return wipeTenantDb(tenantId, openDeps);
}

/** ออนไลน์ = เชื่อมต่อแล้วและ OS ไม่ได้บอกว่าออกเน็ตไม่ได้ (isInternetReachable = undefined ถือว่าได้ — ส่งจริงแล้วค่อยรู้) */
export const deviceNetwork: NetworkMonitor = {
  async isOnline() {
    const s = await Network.getNetworkStateAsync();
    return !!s.isConnected && s.isInternetReachable !== false;
  },
  subscribe(cb) {
    const sub = Network.addNetworkStateListener((s) =>
      cb(!!s.isConnected && s.isInternetReachable !== false),
    );
    return () => sub.remove();
  },
};

export const deviceScheduler: Scheduler = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};
