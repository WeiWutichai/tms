-- P2D-ST2-T04 ไฟล์จากแอปคนขับ (docs/01 §3.9 `attachments_pending`, §5.5 `POST /documents` scope driver · docs/04 E2.2 รูปภาพ)
-- · stop_event.pods_state: เพิ่ม WAITING = บันทึกหลักฐานลง DO แล้วด้วยไฟล์ที่มาถึง (PARTIAL) และรอไฟล์ที่เหลือ —
--   ไฟล์ครบ → บันทึกฉบับใหม่อัตโนมัติ → APPLIED · ไม่มีหมดเวลาเป็น FAILED (ค้าง > 24 ชม. = ธงให้ผู้จัดรถ — [DECISION — lead 1 ธ.ค. 2569, ย้อนได้])
-- · attachments_pending: server นับใหม่เมื่อไฟล์ที่อ้างอัปโหลดเสร็จ (เดิม tms_app แก้ไม่ได้ — append-only trigger ยกเว้นคอลัมน์นี้อยู่แล้ว)
-- ไม่มีตารางใหม่ (ไฟล์ใช้ stored_document เดิม · EXIF เก็บใน stored_document.metadata ตาม docs/01 §5.5)

ALTER TABLE "stop_event" DROP CONSTRAINT "stop_event_pods_state";
ALTER TABLE "stop_event" ADD CONSTRAINT "stop_event_pods_state" CHECK (
  "pods_state" IS NULL OR "pods_state" IN ('PENDING', 'WAITING', 'APPLIED', 'FAILED'));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_app') THEN
    EXECUTE 'GRANT UPDATE (attachments_pending) ON stop_event TO tms_app';
  END IF;
END $$;

-- ฉบับหลักฐานที่สร้างจาก event ของแอป (review P2D-ST2-T04 M2) — ไฟล์มาครบภายหลังเติมได้เฉพาะเมื่อฉบับล่าสุดยังเป็นฉบับของ event นี้
-- (ผู้จัดรถ/ช่องทางอื่นบันทึกฉบับใหม่กว่าแล้ว = ไม่ทับ) · ไม่มี FK (stop_event เป็นตาราง append-only ของตัวเอง)
ALTER TABLE "delivery_order_pod" ADD COLUMN "stop_event_id" UUID;
CREATE INDEX "delivery_order_pod_tenant_id_stop_event_id_idx" ON "delivery_order_pod"("tenant_id", "stop_event_id");

-- ธงไฟล์ค้าง > 24 ชม. (ศูนย์ข้อยกเว้น — `attachmentsOverdue`) + หา event ที่รอไฟล์ตอนอัปโหลดเสร็จ: แถวที่ยังรอไฟล์เท่านั้น (partial)
CREATE INDEX "stop_event_attachments_pending_idx" ON "stop_event"("tenant_id", "received_at") WHERE "attachments_pending" > 0;
