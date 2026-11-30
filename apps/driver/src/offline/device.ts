import { getRandomBytes } from 'expo-crypto';
import * as Network from 'expo-network';
import * as SQLite from 'expo-sqlite';
import { secureKv } from '../api/platform';
import { migrate, type SqlDb } from './db';
import { dbFileName, dbKeyFor } from './keys';
import type { NetworkMonitor, Scheduler } from './sync';

/**
 * ต่อ outbox เข้ากับของจริงบนเครื่อง (test ไม่ใช้ไฟล์นี้ — ใช้ testing.ts)
 *
 * [DECISION — lead 30 พ.ย. 2569, ย้อนได้] ฐานเข้ารหัส = expo-sqlite (Expo SDK 58) + SQLCipher ที่ bundle มากับ
 * expo-sqlite (`app.json` plugin `["expo-sqlite", { "useSQLCipher": true }]`) — คอมไพล์เข้าแอป ไม่ต้องต่อเน็ตตอนใช้งาน
 * ไม่ต้องเพิ่ม native lib อื่น · กุญแจ 256 bit ต่อ tenant ใน Keystore ผ่าน expo-secure-store (keys.ts)
 */
export async function openTenantDb(tenantId: string): Promise<SqlDb> {
  const key = await dbKeyFor(tenantId, secureKv, getRandomBytes);
  const db = await SQLite.openDatabaseAsync(dbFileName(tenantId));
  // raw key (hex) — ไม่ผ่าน KDF ของ passphrase · ต้องเป็นคำสั่งแรกหลังเปิดฐาน
  await db.execAsync(`PRAGMA key = "x'${key}'"`);
  // build ที่ลืมเปิด SQLCipher จะไม่มี cipher_version → ไม่ยอมเก็บข้อมูลคนขับแบบไม่เข้ารหัส
  const v = await db.getFirstAsync<{ cipher_version?: string }>('PRAGMA cipher_version');
  if (!v?.cipher_version) {
    await db.closeAsync();
    throw new Error('SQLCipher is not enabled in this build (expo-sqlite useSQLCipher)');
  }
  await db.execAsync('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  await migrate(db);
  return db;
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
