-- P1-ST3-T01 tenant ทดสอบ/demo ของ Innovera (spec/01 §2 `isInternal`: "ไม่คิดเงิน ไม่นับ KPI")
-- ไม่อยู่ในไฟล์ usage CSV / ประมาณการบิลของ Console · ตั้งค่าจาก Console = P1-ST4-T02 (เมนู "ทำเครื่องหมาย isInternal")
-- role แอปไม่มีสิทธิ์ UPDATE คอลัมน์นี้ (column grants 0011 ไม่รวม)
ALTER TABLE "tenant" ADD COLUMN "is_internal" BOOLEAN NOT NULL DEFAULT false;
