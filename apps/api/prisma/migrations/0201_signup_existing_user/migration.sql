-- P1-ST2-T07 ผู้ใช้เดิมสร้างบริษัทที่สอง (spec/01 §3 PLT-035, docs/04 A2 "User เข้าได้หลาย tenant")
-- การสมัครที่เริ่มจากผู้ใช้ที่ login อยู่ (ข้ามขั้น 1 — บัญชี/อีเมลยืนยันแล้ว) → ผู้ใช้ต้นทาง
-- ไม่ผูก FK: signup_session เป็นตาราง platform (ไม่มี tenant_id / RLS) และแถวผู้ใช้อยู่ใน tenant อื่น
ALTER TABLE "signup_session" ADD COLUMN "existing_user_id" UUID;
CREATE INDEX "signup_session_existing_user_id_idx" ON "signup_session"("existing_user_id");
