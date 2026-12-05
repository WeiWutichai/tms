-- FLT-241 กลุ่ม "ไม่ทราบคนขับ" ของคะแนนการขับ (spec/06 §13 · follow-up ของ P2-FLEET-DSCORE — PO 5 ธ.ค. 2569 "ทำต่อ")
-- จุด GPS ของเที่ยวที่ไม่มีคนขับหลัก (เช่น ถอดคนขับหลักออกระหว่างเที่ยว — คนขับสำรองยังส่งจุดได้) เดิมถูกทิ้ง
-- → เก็บสรุปรายเดือนแยก 1 แถว/เดือน ที่ driver_id = NULL · ไม่นับเข้าคะแนนใคร (score ต้องเป็น NULL) · ไม่จัดอันดับ
-- [DECISION — lead 5 ธ.ค. 2569, ย้อนได้ spec/12 §3 แถว P2-FLEET-DSCORE]

ALTER TABLE "driving_score_monthly" ALTER COLUMN "driver_id" DROP NOT NULL;

-- 1 แถว "ไม่ทราบคนขับ" ต่อเดือน (unique เดิม (tenant, driver, month) ไม่กัน NULL ซ้ำ) — Prisma แสดง partial index ไม่ได้ อยู่ที่นี่เท่านั้น
CREATE UNIQUE INDEX "driving_score_monthly_unknown_driver_key"
  ON "driving_score_monthly"("tenant_id", "month") WHERE "driver_id" IS NULL;

-- ไม่ทราบคนขับ = ไม่มีคะแนน (FLT-241 "ไม่นับเข้าคะแนนใคร")
ALTER TABLE "driving_score_monthly" ADD CONSTRAINT "driving_score_monthly_unknown_no_score_check"
  CHECK ("driver_id" IS NOT NULL OR "score" IS NULL);
