-- P1-ST3-T09 วันใช้งานได้ถึง (PO สั่ง 29 พ.ย. 2569: เก็บเงินนอกระบบ — ระบุแค่ใช้งานได้ถึงเมื่อไหร่ สิ้นสุดแล้วเข้าระบบไม่ได้)
-- (1) subscription.service_until: วันสุดท้ายที่ใช้งานได้ เป็น DATE ตามปฏิทินไทย (รวมวันนั้น) — ไม่ใช่ instant
--     จึงไม่มีปัญหา "สิ้นวันคือกี่โมง" · หมดเมื่อ 00:00 ของวันถัดไปเวลาไทย (คำนวณที่ service)
-- (2) tenant.service_expired_at: เวลาที่ระบบปิดการใช้งานเพราะเลยวันนั้น (ด่าน login/ทุกคำขอ อ่านค่านี้)
-- ไม่มีตารางใหม่ (ตารางเดิมเปิด RLS อยู่แล้ว — subscription: แอปอ่านได้ของ tenant ตัวเอง · tenant: role platform)

ALTER TABLE "subscription" ADD COLUMN "service_until" DATE;
ALTER TABLE "tenant" ADD COLUMN "service_expired_at" TIMESTAMPTZ(6);
-- เวลาที่ทีมงานต่ออายุล่าสุด — dunning เริ่มนับวัน 0 ไม่ก่อนวันนี้ (ใบค้างเก่าไม่ดันไป read_only/suspended ทันที)
ALTER TABLE "tenant" ADD COLUMN "service_renewed_at" TIMESTAMPTZ(6);

-- worker กวาดหา subscription ที่เลยวัน (เฉพาะแถวที่ตั้งไว้)
CREATE INDEX "subscription_service_until_idx" ON "subscription"("service_until") WHERE "service_until" IS NOT NULL;
