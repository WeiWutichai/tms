import type { SecureKv } from '../api/session';
import { migrate, setMeta, type SqlDb } from './db';
import { bumpDbGen, currentDbGen, dbFileName, lookupDbKey } from './keys';

/**
 * เปิดฐานเข้ารหัสของ tenant (SQLCipher) — แยกจาก expo-sqlite เพื่อ test ได้ใน node (device.ts ส่งของจริงเข้ามา)
 *
 * ฐานเปิดไม่ได้เพราะกุญแจหาย/เสีย/ไม่ตรง (เช่น ย้ายเครื่องแล้ว restore ไฟล์มาแต่ไม่มีกุญแจ) → **ไม่ลบ ไม่ล้มถาวร**:
 * กักไฟล์เดิมไว้ที่ช่องเดิม เริ่มฐานใหม่ช่องถัดไป แล้วคืน `recovery` ให้ UI แจ้งคนขับ (ข้อมูลที่ยังไม่ส่งในไฟล์เดิมกู้ไม่ได้)
 * build ที่ไม่มี SQLCipher → SqlCipherMissingError (ไม่เปิดฐานแบบไม่เข้ารหัส และไม่กักไฟล์)
 */
export interface RawDb extends SqlDb {
  closeAsync(): Promise<void>;
}

export interface OpenDeps {
  kv: SecureKv;
  randomBytes: (n: number) => Uint8Array;
  openDatabaseAsync: (name: string) => Promise<RawDb>;
  now: () => number;
}

export interface DbRecovery {
  reason: 'key_missing' | 'key_invalid' | 'key_mismatch';
  quarantinedFile: string;
  at: number;
}

export class SqlCipherMissingError extends Error {
  override name = 'SqlCipherMissingError';
}

class KeyMismatchError extends Error {}

async function tryOpen(deps: OpenDeps, file: string, key: string): Promise<RawDb> {
  const db = await deps.openDatabaseAsync(file);
  try {
    // raw key (hex) — ไม่ผ่าน KDF ของ passphrase · ต้องเป็นคำสั่งแรกหลังเปิดฐาน
    await db.execAsync(`PRAGMA key = "x'${key}'"`);
    const v = await db.getFirstAsync<{ cipher_version?: string }>('PRAGMA cipher_version', []);
    if (!v?.cipher_version) {
      throw new SqlCipherMissingError(
        'SQLCipher is not enabled in this build (expo-sqlite useSQLCipher)',
      );
    }
    // อ่านจริงหนึ่งครั้งก่อน migrate — กุญแจผิด = "file is not a database" ตรงนี้
    try {
      await db.getFirstAsync('SELECT count(*) AS n FROM sqlite_master', []);
    } catch (e) {
      throw new KeyMismatchError(String(e));
    }
    await db.execAsync('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    await migrate(db);
    return db;
  } catch (e) {
    await db.closeAsync().catch(() => undefined);
    throw e;
  }
}

export async function openEncryptedDb(
  tenantId: string,
  deps: OpenDeps,
): Promise<{ db: RawDb; file: string; recovery: DbRecovery | null }> {
  const gen = await currentDbGen(tenantId, deps.kv);
  const file = dbFileName(tenantId, gen);
  const k = await lookupDbKey(tenantId, deps.kv, deps.randomBytes, gen);
  let reason: DbRecovery['reason'];
  if (k.status === 'invalid') {
    reason = 'key_invalid';
  } else {
    try {
      return { db: await tryOpen(deps, file, k.key), file, recovery: null };
    } catch (e) {
      if (!(e instanceof KeyMismatchError)) throw e;
      // กุญแจเพิ่งสร้าง แต่มีไฟล์เดิมอยู่ = กุญแจของไฟล์นั้นหาย
      reason = k.status === 'created' ? 'key_missing' : 'key_mismatch';
    }
  }
  const next = await bumpDbGen(tenantId, deps.kv);
  const nk = await lookupDbKey(tenantId, deps.kv, deps.randomBytes, next);
  if (nk.status === 'invalid') throw new Error('db key slot is corrupt');
  const nf = dbFileName(tenantId, next);
  const db = await tryOpen(deps, nf, nk.key);
  const recovery: DbRecovery = { reason, quarantinedFile: file, at: deps.now() };
  await setMeta(db, 'recovery', JSON.stringify(recovery));
  return { db, file: nf, recovery };
}
