import type { PrismaClient } from '@prisma/client';

/** ลบแถวที่หมดอายุเกินเท่านี้ (เผื่อนาฬิกาเครื่องต่างกัน/คำขอที่กำลังตอบ) */
export const IDEMPOTENCY_PURGE_GRACE_MS = 24 * 60 * 60 * 1000;
/** แถวต่อชุด — แต่ละชุด commit แยก (ล็อกสั้น ไม่ถือ transaction ยาว ไม่สร้าง WAL ก้อนใหญ่) */
export const IDEMPOTENCY_PURGE_BATCH = 5000;
/** เพดานชุดต่อรอบรายวัน (ที่เหลือทำรอบถัดไป) — 200 × 5000 = 1 ล้านแถว/วัน */
export const IDEMPOTENCY_PURGE_MAX_BATCHES = 200;

/**
 * M5 (review 12 ธ.ค. 2569) ลบแถว `idempotency_key` ที่หมดอายุ — เดิมไม่มีอะไรลบ (ลบเฉพาะตอน handler ล้ม) ตารางจึงโตตามจำนวน
 * POST ทั้งหมดตลอดไป และ `response_body` (สำเนาผลลัพธ์เต็ม รวมราคา) ค้างเลยอายุ 24 ชม.ของ key
 * แถวที่หมดอายุแล้ว interceptor ไม่ใช้ replay อยู่แล้ว (`expires_at > now` เท่านั้น) — ลบได้โดยไม่เปลี่ยนพฤติกรรม
 * role platform (ข้ามทุก tenant) · ใช้ index `idempotency_key(expires_at)` · `SKIP LOCKED` ไม่รอแถวที่คำขออื่นถืออยู่
 */
export async function purgeExpiredIdempotencyKeys(
  db: PrismaClient,
  now = new Date(),
  opts: { batch?: number; maxBatches?: number; graceMs?: number } = {},
): Promise<{ deleted: number; more: boolean }> {
  const batch = opts.batch ?? IDEMPOTENCY_PURGE_BATCH;
  const maxBatches = opts.maxBatches ?? IDEMPOTENCY_PURGE_MAX_BATCHES;
  const cutoff = new Date(now.getTime() - (opts.graceMs ?? IDEMPOTENCY_PURGE_GRACE_MS));
  let deleted = 0;
  for (let i = 0; i < maxBatches; i++) {
    const n = await db.$executeRaw`
      DELETE FROM idempotency_key
       WHERE (tenant_id, key, path) IN (
         SELECT tenant_id, key, path FROM idempotency_key
          WHERE expires_at < ${cutoff}::timestamptz
          ORDER BY expires_at
          LIMIT ${batch}::int
          FOR UPDATE SKIP LOCKED)`;
    deleted += n;
    if (n < batch) return { deleted, more: false };
  }
  return { deleted, more: true };
}
