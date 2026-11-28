/** ชนิดขั้นต่ำของ archiver@5 ที่ใช้ (P1-ST3-T07 zip ส่งออกทั้งบริษัท) — ไม่เพิ่ม @types/archiver */
declare module 'archiver' {
  import type { Readable, Transform } from 'node:stream';

  interface EntryData {
    name: string;
    date?: Date;
    /** เก็บแบบไม่บีบอัด */
    store?: boolean;
  }
  interface Archiver extends Transform {
    append(source: Readable | Buffer | string, data: EntryData): this;
    file(path: string, data: EntryData): this;
    finalize(): Promise<void>;
    abort(): this;
  }
  function archiver(format: 'zip', options?: { zlib?: { level?: number } }): Archiver;
  export default archiver;
}
