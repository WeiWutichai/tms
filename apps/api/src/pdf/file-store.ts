import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  appendFile,
  copyFile,
  constants,
  mkdir,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Readable } from 'node:stream';

export interface StoredFile {
  key: string; // tenantId/sha256.ext
  sha256: string;
  size: number;
}

/**
 * ที่เก็บไฟล์แบบเขียนครั้งเดียว (immutable) — key ผูกกับ sha256 ของเนื้อไฟล์
 * เขียนซ้ำเนื้อเดิม = ได้ key เดิม; ไม่มี API ลบ/เขียนทับ (PDF เอกสารภาษี ณ วันออก — docs/01 §1, J Retention)
 * production: S3-compatible + object lock (plan/02 T-09) — interface เดียวกัน
 */
export interface FileStore {
  put(tenantId: string, data: Buffer, ext: string): Promise<StoredFile>;
  get(key: string): Promise<Buffer>;
}

/** key ของเนื้อไฟล์ (คำนวณก่อนเขียนได้ — ใช้ล็อก key ก่อน put: ST9-T14) */
export function fileKeyFor(tenantId: string, data: Buffer, ext: string): string {
  return `${tenantId}/${createHash('sha256').update(data).digest('hex')}.${ext}`;
}

/** sha256 ของไฟล์บนดิสก์แบบ stream (P1-ST3-T07) */
export function sha256OfFile(path: string): Promise<string> {
  return new Promise((ok, fail) => {
    const h = createHash('sha256');
    createReadStream(path)
      .on('error', fail)
      .on('data', (c) => h.update(c))
      .on('end', () => ok(h.digest('hex')));
  });
}

export class LocalFileStore implements FileStore {
  constructor(private readonly root: string) {}

  async put(tenantId: string, data: Buffer, ext: string): Promise<StoredFile> {
    if (!/^[0-9a-f-]{36}$/.test(tenantId) || !/^[a-z0-9]{1,8}$/.test(ext))
      throw new Error('invalid tenant or ext');
    const sha256 = createHash('sha256').update(data).digest('hex');
    const key = `${tenantId}/${sha256}.${ext}`;
    const path = join(this.root, key);
    await mkdir(dirname(path), { recursive: true });
    try {
      await writeFile(path, data, { flag: 'wx', mode: 0o444 }); // wx = ห้ามทับไฟล์ที่มีอยู่
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      const existing = await readFile(path);
      if (createHash('sha256').update(existing).digest('hex') !== sha256)
        throw new Error(`immutable file corrupted: ${key}`);
    }
    return { key, sha256, size: data.length };
  }

  async get(key: string): Promise<Buffer> {
    if (key.includes('..')) throw new Error('invalid key');
    return readFile(join(this.root, key));
  }

  /**
   * P1-ST3-T07 อ่านไฟล์แบบ stream (ดาวน์โหลดไฟล์ใหญ่ เช่น zip ส่งออกทั้งบริษัท — ไม่โหลดทั้งไฟล์เข้าหน่วยความจำ)
   * ตรวจว่ามีไฟล์ก่อน (ไม่มี = throw ตอนเรียก ไม่ใช่กลางการส่ง)
   */
  /** มีไฟล์ของ key นี้ไหม */
  async exists(key: string): Promise<boolean> {
    if (key.includes('..')) throw new Error('invalid key');
    return stat(join(this.root, key)).then(
      () => true,
      () => false,
    );
  }

  async getStream(key: string): Promise<Readable> {
    if (key.includes('..')) throw new Error('invalid key');
    const path = join(this.root, key);
    await stat(path);
    return createReadStream(path);
  }

  /**
   * P1-ST3-T07 เขียนไฟล์ใหญ่จากไฟล์ชั่วคราวบนดิสก์ (ไม่โหลดทั้งไฟล์เข้าหน่วยความจำ — เช่น zip ส่งออกทั้งบริษัท)
   * `sha256` คำนวณไว้แล้ว (`sha256OfFile`) · กติกาเดียวกับ `put`: key ผูกกับเนื้อไฟล์ ไม่เขียนทับ
   */
  async putPath(tenantId: string, src: string, sha256: string, ext: string): Promise<StoredFile> {
    if (!/^[0-9a-f-]{36}$/.test(tenantId) || !/^[a-z0-9]{1,8}$/.test(ext))
      throw new Error('invalid tenant or ext');
    if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error('invalid sha256');
    const key = `${tenantId}/${sha256}.${ext}`;
    const path = join(this.root, key);
    await mkdir(dirname(path), { recursive: true });
    try {
      await copyFile(src, path, constants.COPYFILE_EXCL);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      if ((await sha256OfFile(path)) !== sha256)
        throw new Error(`immutable file corrupted: ${key}`);
    }
    return { key, sha256, size: (await stat(path)).size };
  }

  /**
   * ลบไฟล์ — ใช้ได้เฉพาะ retention job (ST9-T14 `RetentionService`) ภายใต้ advisory lock ของ key หลังตรวจแล้วว่าไม่มี stored_document ใดอ้าง key นี้อีก
   * (key ผูกกับเนื้อไฟล์ — เนื้อเดียวกัน 2 แถวใช้ไฟล์เดียวกัน) · ไม่อยู่ใน interface `FileStore` ที่ส่วนอื่นใช้
   * ไม่มีไฟล์ = ไม่ error (ลบซ้ำได้)
   */
  async remove(key: string): Promise<void> {
    if (!/^[0-9a-f-]{36}\/[0-9a-f]{64}\.[a-z0-9]{1,8}$/.test(key)) throw new Error('invalid key');
    await rm(join(this.root, key), { force: true });
    await this.recordPurge('F', key);
  }

  /**
   * รายการไฟล์ที่ระบบ**ตั้งใจลบ** (review 12 ธ.ค. 2569 H2) → `<root>/.purged/<วัน UTC>.log` บรรทัดละ "F <key>" / "D <namespace>"
   * สำเนาสำรอง (`scripts/backup/files-sync.sh` — files-mirror และปลายทางนอกเครื่อง) ลบตามรายการนี้เท่านั้น: ไฟล์ที่หมดระยะเก็บ/ลบตาม
   * คำขอ PDPA จึงไม่ค้างใน backup และไม่กลับมาตอนกู้คืน ส่วนไฟล์ที่หายเพราะดิสก์เสีย/ลบผิด (ไม่มีรายการ) backup ยังเก็บไว้
   * เขียนหลังลบสำเร็จ (ล้มระหว่างทาง = ไม่มีรายการ → backup ยังเก็บไฟล์ไว้ ซึ่งปลอดภัยกว่าลบเกิน) · เขียนรายการไม่ได้ = โยน error
   * ให้ผู้เรียกลองใหม่รอบหน้า (ลบซ้ำได้) — ไม่ปล่อยให้การลบสำเร็จแต่ backup ไม่รู้
   */
  private async recordPurge(kind: 'F' | 'D', path: string): Promise<void> {
    const dir = join(this.root, PURGE_LOG_DIR);
    await mkdir(dir, { recursive: true });
    await appendFile(
      join(dir, `${new Date().toISOString().slice(0, 10)}.log`),
      `${kind} ${path}\n`,
    );
  }

  /**
   * ลบทั้งโฟลเดอร์ของ namespace — ใช้เฉพาะไฟล์ของการสมัคร (P1-ST2-T04: โฟลเดอร์ = id ของ signup_session ไม่ใช้ร่วมกับ tenant)
   * วันลบข้อมูลส่วนบุคคล (วันที่ 30) · ไม่มีโฟลเดอร์ = ไม่ error
   */
  async removeNamespace(ns: string): Promise<void> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(ns))
      throw new Error('invalid namespace');
    await rm(join(this.root, ns), { recursive: true, force: true });
    await this.recordPurge('D', ns);
  }
}

/** โฟลเดอร์รายการลบใต้ FILES_ROOT (ไม่ใช่ไฟล์ของ tenant — backup ไม่สำเนา, อ่านเพื่อรู้ว่าต้องลบอะไรจากสำเนา) */
export const PURGE_LOG_DIR = '.purged';

/** ที่เก็บไฟล์ของระบบ (`FILES_ROOT`) — ใช้ร่วมกับ worker อีเมล (ไฟล์แนบ ST5-T21) โดยไม่ต้อง import controller */
export const defaultFileStore = () =>
  new LocalFileStore(process.env.FILES_ROOT ?? join(process.cwd(), '.data', 'files'));

/** namespace ของ advisory lock ต่อ key ไฟล์ (ST9-T14 — retention job ใช้ค่าเดียวกัน) */
export const FILE_KEY_LOCK_NS = 0x7f11e;

/**
 * เขียนไฟล์ + ล็อก key ใน transaction ที่จะสร้าง/อัปเดตแถว stored_document (ST9-T14 review)
 * retention job ลบไฟล์ภายใต้ล็อกเดียวกันหลังตรวจว่าไม่มีแถวอ้าง — ล็อกก่อนเขียน (เขียนซ้ำเนื้อเดิมได้) ทำให้ไฟล์ที่เนื้อซ้ำกับไฟล์ที่กำลังถูกลบไม่หาย
 */
export async function putFileLocked(
  tx: { $queryRaw: (q: TemplateStringsArray, ...v: unknown[]) => PromiseLike<unknown> },
  tenantId: string,
  data: Buffer,
  ext: string,
): Promise<StoredFile> {
  const key = fileKeyFor(tenantId, data, ext);
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(${FILE_KEY_LOCK_NS}::int, hashtext(${key}))::text`;
  return defaultFileStore().put(tenantId, data, ext);
}
