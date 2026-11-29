-- P1-ST4-T01 Console ภาพรวม (spec/01 §10.1 PLT-100): KPI คำนวณจาก snapshot รายชั่วโมง (ไม่ query สด) และแสดงเวลาที่คำนวณ
-- platform_kpi_snapshot: 1 แถว/ชั่วโมง (worker สร้างเมื่อชั่วโมงใหม่เริ่ม — หลาย process แข่งกันได้ ON CONFLICT ไม่ซ้ำ)
--   data = ตัวเลข KPI ทั้งชุด (เงินเป็นสตริงทศนิยม 2 ตำแหน่ง — คำนวณด้วย numeric ใน SQL ไม่ใช้ float)
--   ตารางระดับแพลตฟอร์ม (ไม่มี tenant_id → ไม่ใช้ RLS; role แอปไม่มีสิทธิ์) · append-only (snapshot ล้ม = แสดงแถวล่าสุด + "ข้อมูล ณ …")
-- ย้อนกลับ: DROP TABLE "platform_kpi_snapshot";

-- CreateTable
CREATE TABLE "platform_kpi_snapshot" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "hour" TIMESTAMPTZ(6) NOT NULL,
    "computed_at" TIMESTAMPTZ(6) NOT NULL,
    "data" JSONB NOT NULL,

    CONSTRAINT "platform_kpi_snapshot_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "platform_kpi_snapshot_data_check" CHECK (jsonb_typeof("data") = 'object')
);

-- CreateIndex
CREATE UNIQUE INDEX "platform_kpi_snapshot_hour_key" ON "platform_kpi_snapshot"("hour");

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_app') THEN
    -- Console เท่านั้น (แอปลูกค้าไม่อ่าน/เขียน)
    EXECUTE 'REVOKE ALL ON platform_kpi_snapshot FROM tms_app';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_platform') THEN
    -- append-only
    EXECUTE 'REVOKE UPDATE, DELETE, TRUNCATE ON platform_kpi_snapshot FROM tms_platform';
  END IF;
END $$;
