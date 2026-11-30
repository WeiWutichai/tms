import type { SecureKv } from '../api/session';
import { migrate, setMeta, type SqlDb } from './db';
import { bumpDbGen, currentDbGen, dbFileName, dbKeyName, lookupDbKey, safeId } from './keys';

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
  /** ลบไฟล์ฐานที่ถูกกักเมื่อครบกำหนด (expo-sqlite `deleteDatabaseAsync`) — ไม่ส่ง = ไม่ลบ */
  deleteDatabaseAsync?: (name: string) => Promise<void>;
  now: () => number;
}

/** ไฟล์ฐานที่ถูกกักเก็บไว้ 30 วัน (หรือจนคนขับรับทราบ) แล้วลบ — ข้อมูลในนั้นอ่านไม่ได้แล้ว (ไม่มีกุญแจที่ถูก) */
export const QUARANTINE_KEEP_MS = 30 * 24 * 3600_000;

interface QuarantineEntry {
  file: string;
  gen: number;
  at: number;
}

export function quarantineListName(tenantId: string): string {
  return `tms.driver.dbquarantine.${safeId(tenantId)}`;
}

async function readQuarantine(tenantId: string, deps: OpenDeps): Promise<QuarantineEntry[]> {
  const raw = await deps.kv.getItemAsync(quarantineListName(tenantId));
  try {
    return raw ? (JSON.parse(raw) as QuarantineEntry[]) : [];
  } catch {
    return [];
  }
}

/**
 * ลบไฟล์ฐานที่ถูกกัก: ครบ 30 วัน หรือ `acknowledged` (คนขับกดรับทราบแจ้งเตือน recovery แล้ว) → ลบไฟล์ + กุญแจของช่องนั้น
 * เรียกอัตโนมัติทุกครั้งที่เปิดฐาน · ลบไม่สำเร็จ = เก็บรายการไว้ลองใหม่ครั้งหน้า
 */
export async function cleanupQuarantine(
  tenantId: string,
  deps: OpenDeps,
  o: { acknowledged?: boolean } = {},
): Promise<string[]> {
  const list = await readQuarantine(tenantId, deps);
  if (!list.length || !deps.deleteDatabaseAsync) return [];
  const keep: QuarantineEntry[] = [];
  const deleted: string[] = [];
  for (const q of list) {
    if (!o.acknowledged && deps.now() - q.at < QUARANTINE_KEEP_MS) {
      keep.push(q);
      continue;
    }
    try {
      await deps.deleteDatabaseAsync(q.file);
      await deps.kv.deleteItemAsync(dbKeyName(tenantId, q.gen));
      deleted.push(q.file);
    } catch {
      keep.push(q);
    }
  }
  await deps.kv.setItemAsync(quarantineListName(tenantId), JSON.stringify(keep));
  return deleted;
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

/** กุญแจผิด/ไฟล์ไม่ใช่ฐานที่เปิดด้วยกุญแจนี้ได้ = SQLITE_NOTADB (26) เท่านั้น — BUSY / IOERR / FULL ฯลฯ ไม่ใช่เหตุให้กักไฟล์ */
export function isNotADatabase(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code;
  if (code === 26 || code === 'SQLITE_NOTADB' || code === 'ERR_SQLITE_NOTADB') return true;
  return /file is not a database|SQLITE_NOTADB/i.test(String((e as Error)?.message ?? e));
}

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
      if (isNotADatabase(e)) throw new KeyMismatchError(String(e));
      throw e; // ปัญหาอื่น (ฐานไม่ว่าง / ดิสก์ / I/O) — ไม่กัก ไม่ขยับช่อง ให้ผู้เรียกลองใหม่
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
  await cleanupQuarantine(tenantId, deps).catch(() => []);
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
  const list = await readQuarantine(tenantId, deps);
  list.push({ file, gen, at: recovery.at });
  await deps.kv.setItemAsync(quarantineListName(tenantId), JSON.stringify(list));
  await setMeta(db, 'recovery', JSON.stringify(recovery));
  return { db, file: nf, recovery };
}

/**
 * ออกจากระบบสำเร็จ (คิวว่าง — DRV-246 "ลบข้อมูลในเครื่องของ tenant นั้น"): ลบไฟล์ฐานช่องปัจจุบัน + กุญแจ (ต้องปิด handle ก่อน)
 * ไฟล์ที่ถูกกักไว้ (recovery) ลบตามรอบของ cleanupQuarantine
 */
export async function wipeTenantDb(tenantId: string, deps: OpenDeps): Promise<void> {
  const gen = await currentDbGen(tenantId, deps.kv);
  await deps.deleteDatabaseAsync?.(dbFileName(tenantId, gen));
  await deps.kv.deleteItemAsync(dbKeyName(tenantId, gen));
}
