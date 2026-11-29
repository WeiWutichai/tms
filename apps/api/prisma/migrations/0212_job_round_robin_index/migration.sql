-- P1-ST6-T06 ทดสอบขนาด 100 tenant: JobQueue.claim เลือก tenant ที่ถูกหยิบล่าสุดนานที่สุด (max(started_at) ต่อ tenant ใน LATERAL)
-- เดิมไล่งานทั้งหมดของ tenant (index tenant_id, created_at) ต่อผู้สมัครแต่ละแถว → tenant ที่มีงานค้าง 1,000 + ประวัติ 1,200
-- = claim ละ ~400 ms · index นี้ทำให้ max เป็น index-only scan 1 แถว (EXPLAIN: 34 ms → 3 ms ที่ 1,000 งานค้าง)
-- ตารางเดิม (ไม่ใช่ตารางใหม่) — RLS ของ job ตั้งไว้แล้ว
CREATE INDEX "job_tenant_id_started_at_idx" ON "job"("tenant_id", "started_at");
