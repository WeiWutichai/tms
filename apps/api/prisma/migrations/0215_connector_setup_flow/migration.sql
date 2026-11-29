-- P1-ST5-T06 ขั้นตั้งค่า connector บัญชี: เวลาที่ทดสอบ sandbox ผ่านครั้งแรก (เปิดใช้ production ต้องผ่าน sandbox ก่อน)
ALTER TABLE "connector" ADD COLUMN "sandbox_verified_at" TIMESTAMPTZ(6);
