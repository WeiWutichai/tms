import { memoryKv } from '../api/session';
import { getMeta } from './db';
import { dbFileName, dbGenName, dbKeyName } from './keys';
import {
  QUARANTINE_KEEP_MS,
  SqlCipherMissingError,
  cleanupQuarantine,
  isNotADatabase,
  openEncryptedDb,
  quarantineListName,
  type OpenDeps,
  type RawDb,
} from './open';
import { nodeSqlite } from './testing';

/**
 * SQLCipher จำลอง: ไฟล์จำกุญแจที่สร้างไว้ · เปิดด้วยกุญแจผิด → อ่านครั้งแรก "file is not a database"
 * (พฤติกรรมเดียวกับ SQLCipher จริง) · `cipher: false` = build ที่ไม่ได้เปิด SQLCipher
 */
function fakeSqlCipher(o: { cipher?: boolean } = {}) {
  /** error ครั้งถัดไปของการอ่าน (จำลอง SQLITE_BUSY / IOERR) */
  const failNext: { err: Error | null } = { err: null };
  const deleted: string[] = [];
  const files = new Map<string, { key: string | null; db: ReturnType<typeof nodeSqlite> }>();
  const opened: string[] = [];
  const closed: string[] = [];
  async function openDatabaseAsync(name: string): Promise<RawDb> {
    opened.push(name);
    let f = files.get(name);
    if (!f) {
      f = { key: null, db: nodeSqlite() };
      files.set(name, f);
    }
    const file = f;
    let key: string | null = null;
    const check = () => {
      if (failNext.err) {
        const e = failNext.err;
        failNext.err = null;
        throw e;
      }
      if (file.key === null && key !== null) file.key = key; // ไฟล์ใหม่ เข้ารหัสด้วยกุญแจแรก
      if (file.key !== key) throw new Error('file is not a database');
    };
    return {
      async execAsync(sql) {
        const m = /PRAGMA key = "x'([0-9a-f]+)'"/.exec(sql);
        if (m) {
          key = m[1]!;
          return;
        }
        check();
        return file.db.execAsync(sql);
      },
      async runAsync(sql, p) {
        check();
        return file.db.runAsync(sql, p);
      },
      async getAllAsync(sql, p) {
        check();
        return file.db.getAllAsync(sql, p);
      },
      async getFirstAsync<T>(sql: string, p: (string | number | null)[]) {
        if (sql === 'PRAGMA cipher_version')
          return (o.cipher === false ? null : { cipher_version: '4.6.1' }) as T;
        check();
        return file.db.getFirstAsync<T>(sql, p);
      },
      async withTransactionAsync(t) {
        check();
        return file.db.withTransactionAsync(t);
      },
      async closeAsync() {
        closed.push(name);
      },
    };
  }
  async function deleteDatabaseAsync(name: string) {
    deleted.push(name);
    files.delete(name);
  }
  return { files, opened, closed, deleted, failNext, openDatabaseAsync, deleteDatabaseAsync };
}

let clockMs = 1_000;
beforeEach(() => {
  clockMs = 1_000;
});

function deps(
  kv = memoryKv(),
  sc = fakeSqlCipher(),
): OpenDeps & { kv: ReturnType<typeof memoryKv>; sc: typeof sc } {
  let n = 1;
  return {
    kv,
    sc,
    randomBytes: (len) => Uint8Array.from({ length: len }, () => (n++ * 53) % 256),
    openDatabaseAsync: sc.openDatabaseAsync,
    deleteDatabaseAsync: sc.deleteDatabaseAsync,
    now: () => clockMs,
  };
}

describe('เปิดฐานเข้ารหัส (SQLCipher) ต่อ tenant', () => {
  it('ครั้งแรก: สร้างกุญแจใน secure store + ฐานใหม่ + migration · เปิดซ้ำใช้กุญแจเดิม', async () => {
    const d = deps();
    const a = await openEncryptedDb('t1', d);
    expect(a.recovery).toBeNull();
    expect(a.file).toBe(dbFileName('t1'));
    expect(d.kv.data.get(dbKeyName('t1'))).toMatch(/^[0-9a-f]{64}$/);
    await a.db.runAsync(`INSERT INTO meta (k, v) VALUES ('x', '1')`, []);
    const b = await openEncryptedDb('t1', d);
    expect(b.recovery).toBeNull();
    expect(await getMeta(b.db, 'x')).toBe('1');
  });

  it('build ไม่มี SQLCipher → SqlCipherMissingError (ไม่เปิดฐานแบบไม่เข้ารหัส ไม่กักไฟล์)', async () => {
    const d = deps(memoryKv(), fakeSqlCipher({ cipher: false }));
    await expect(openEncryptedDb('t1', d)).rejects.toBeInstanceOf(SqlCipherMissingError);
    expect(d.sc.closed).toEqual([dbFileName('t1')]);
    expect(d.kv.data.has(dbGenName('t1'))).toBe(false);
  });

  it('กุญแจหาย (ไฟล์เดิมยังอยู่) → กักไฟล์เดิม เริ่มฐานใหม่ช่องถัดไป + แจ้ง recovery (ไม่ล้มถาวร)', async () => {
    const d = deps();
    const a = await openEncryptedDb('t1', d);
    await a.db.runAsync(`INSERT INTO meta (k, v) VALUES ('x', '1')`, []);
    d.kv.data.delete(dbKeyName('t1')); // เช่น restore แอปจาก backup โดยไม่มี Keystore
    const b = await openEncryptedDb('t1', d);
    expect(b.recovery).toEqual({
      reason: 'key_missing',
      quarantinedFile: dbFileName('t1'),
      at: 1_000,
    });
    expect(b.file).toBe(dbFileName('t1', 1));
    expect(await getMeta(b.db, 'x')).toBeNull();
    expect(JSON.parse((await getMeta(b.db, 'recovery'))!)).toMatchObject({ reason: 'key_missing' });
    expect(d.sc.files.has(dbFileName('t1'))).toBe(true); // ไฟล์เดิมไม่ถูกลบ
    // กุญแจที่สร้างแทนตอนลองเปิดไฟล์เดิม ไม่ถูกเขียนทับไฟล์เดิมจนเปิดไม่ได้อีก — เปิดครั้งถัดไปได้ช่องใหม่ตรง ๆ
    const c = await openEncryptedDb('t1', d);
    expect(c).toMatchObject({ file: dbFileName('t1', 1), recovery: null });
  });

  it('กุญแจไม่ตรงกับไฟล์ → key_mismatch กักไว้', async () => {
    const d = deps();
    await openEncryptedDb('t1', d);
    d.kv.data.set(dbKeyName('t1'), 'f'.repeat(64));
    const b = await openEncryptedDb('t1', d);
    expect(b.recovery?.reason).toBe('key_mismatch');
    expect(d.kv.data.get(dbKeyName('t1'))).toBe('f'.repeat(64)); // ไม่เขียนทับกุญแจเดิม
  });

  it('กุญแจในเครื่องเสีย (รูปผิด) → ไม่เขียนทับ · key_invalid กักไฟล์เดิม', async () => {
    const d = deps();
    await openEncryptedDb('t1', d);
    d.kv.data.set(dbKeyName('t1'), 'not-hex');
    const b = await openEncryptedDb('t1', d);
    expect(b.recovery?.reason).toBe('key_invalid');
    expect(d.kv.data.get(dbKeyName('t1'))).toBe('not-hex');
    expect(d.kv.data.get(dbKeyName('t1', 1))).toMatch(/^[0-9a-f]{64}$/);
  });

  it('secure store เก็บกุญแจไม่ได้จริง → ล้ม (ไม่เข้ารหัสด้วยกุญแจที่จะหายไป)', async () => {
    const kv = memoryKv();
    kv.setItemAsync = async () => undefined; // เขียนแล้วไม่ติด
    await expect(openEncryptedDb('t1', deps(kv))).rejects.toThrow(/did not persist/);
  });

  it('tenant แยกไฟล์และกุญแจ', async () => {
    const d = deps();
    const a = await openEncryptedDb('t1', d);
    const b = await openEncryptedDb('t2', d);
    expect(a.file).not.toBe(b.file);
    expect(d.kv.data.get(dbKeyName('t1'))).not.toBe(d.kv.data.get(dbKeyName('t2')));
  });

  it('error อื่นที่ไม่ใช่ SQLITE_NOTADB (BUSY / IOERR / FULL) → throw ต่อ ไม่กักไฟล์ ไม่ขยับช่อง', async () => {
    const d = deps();
    await openEncryptedDb('t1', d);
    for (const msg of [
      'database is locked (SQLITE_BUSY)',
      'disk I/O error',
      'database or disk is full',
    ]) {
      d.sc.failNext.err = Object.assign(new Error(msg), { code: 5 });
      await expect(openEncryptedDb('t1', d)).rejects.toThrow(msg);
      expect(d.kv.data.has(dbGenName('t1'))).toBe(false);
      expect(d.kv.data.has(quarantineListName('t1'))).toBe(false);
    }
    expect((await openEncryptedDb('t1', d)).recovery).toBeNull();
  });

  it('isNotADatabase: เฉพาะ code 26 / SQLITE_NOTADB / "file is not a database"', () => {
    expect(isNotADatabase(new Error('file is not a database'))).toBe(true);
    expect(isNotADatabase(Object.assign(new Error('x'), { code: 26 }))).toBe(true);
    expect(isNotADatabase(Object.assign(new Error('x'), { code: 'SQLITE_NOTADB' }))).toBe(true);
    expect(isNotADatabase(Object.assign(new Error('database is locked'), { code: 5 }))).toBe(false);
    expect(isNotADatabase(new Error('disk I/O error'))).toBe(false);
  });

  it('ไฟล์ที่ถูกกักลบหลัง 30 วัน (พร้อมกุญแจของช่องนั้น) — เปิดฐานครั้งถัดไปลบเอง', async () => {
    const d = deps();
    await openEncryptedDb('t1', d);
    d.kv.data.delete(dbKeyName('t1'));
    await openEncryptedDb('t1', d); // กัก gen 0
    expect(JSON.parse(d.kv.data.get(quarantineListName('t1'))!)).toEqual([
      { file: dbFileName('t1'), gen: 0, at: 1_000 },
    ]);
    clockMs = 1_000 + QUARANTINE_KEEP_MS - 1;
    await openEncryptedDb('t1', d);
    expect(d.sc.deleted).toEqual([]);
    clockMs = 1_000 + QUARANTINE_KEEP_MS;
    await openEncryptedDb('t1', d);
    expect(d.sc.deleted).toEqual([dbFileName('t1')]);
    expect(d.kv.data.has(dbKeyName('t1'))).toBe(false);
    expect(JSON.parse(d.kv.data.get(quarantineListName('t1'))!)).toEqual([]);
    // ฐานช่องปัจจุบันไม่ถูกแตะ
    expect(d.sc.files.has(dbFileName('t1', 1))).toBe(true);
  });

  it('คนขับรับทราบแจ้งเตือน recovery → ลบไฟล์ที่กักได้ทันที · ลบไม่สำเร็จเก็บไว้ลองใหม่', async () => {
    const d = deps();
    await openEncryptedDb('t1', d);
    d.kv.data.set(dbKeyName('t1'), 'bad');
    await openEncryptedDb('t1', d);
    const failing = { ...d, deleteDatabaseAsync: async () => Promise.reject(new Error('busy')) };
    expect(await cleanupQuarantine('t1', failing, { acknowledged: true })).toEqual([]);
    expect(JSON.parse(d.kv.data.get(quarantineListName('t1'))!)).toHaveLength(1);
    expect(await cleanupQuarantine('t1', d, { acknowledged: true })).toEqual([dbFileName('t1')]);
  });
});
