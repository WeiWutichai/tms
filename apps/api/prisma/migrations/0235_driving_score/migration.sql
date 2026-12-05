-- P2-FLEET-DSCORE คะแนนการขับรายเดือน (spec/06 §13 FLT-M `DrivingScoreMonthly` · ต้นแบบ TMS v4 `dscore` · PLAN §11.1 — PO 5 ธ.ค. 2569 "ทำให้จบ")
-- snapshot ต่อคนขับต่อเดือน จาก job รายวัน 02:00 (FLT-243) ที่อ่านจุด GPS จริงใน vehicle_position (แอปคนขับ — P2D-ST6-T04)
-- เหตุที่เก็บ snapshot (ไม่คำนวณตอนอ่าน): จุดดิบถูกลบตามระยะเก็บ retention.gpsLogDays (ค่าเริ่ม 90 วัน) · เดือนที่ปิดแล้ว (FINAL)
-- ต้องคงที่ · คำนวณทั้งเดือนจากจุดหลักแสน/คนขับหนักเกินกว่าจะทำทุกครั้งที่เปิดหน้า
-- PROVISIONAL → FINAL วันที่ 3 ของเดือนถัดไป (FINAL ไม่คำนวณทับ — trigger) · ไม่มีการลบ
-- [DECISION — lead 5 ธ.ค. 2569, ย้อนได้ spec/12 §3 แถว P2-FLEET-DSCORE]

-- CreateTable
CREATE TABLE "driving_score_monthly" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "driver_id" UUID NOT NULL,
    "month" DATE NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PROVISIONAL',
    "source" TEXT NOT NULL DEFAULT 'driver_app',
    "km" DECIMAL(10,2) NOT NULL,
    "driving_minutes" INTEGER NOT NULL,
    "driving_days" INTEGER NOT NULL,
    "daily_exceeded" INTEGER NOT NULL,
    "speeding_events" INTEGER NOT NULL,
    "continuous_events" INTEGER NOT NULL,
    "trips" INTEGER NOT NULL,
    "points" INTEGER NOT NULL,
    "score" INTEGER,
    "params" JSONB NOT NULL,
    "computed_at" TIMESTAMPTZ(6) NOT NULL,
    "finalized_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "driving_score_monthly_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "driving_score_monthly_status_check" CHECK ("status" IN ('PROVISIONAL', 'FINAL')),
    CONSTRAINT "driving_score_monthly_source_check" CHECK ("source" IN ('driver_app')),
    CONSTRAINT "driving_score_monthly_month_check" CHECK (EXTRACT(DAY FROM "month") = 1),
    CONSTRAINT "driving_score_monthly_score_check" CHECK ("score" IS NULL OR "score" BETWEEN 0 AND 100),
    CONSTRAINT "driving_score_monthly_counts_check" CHECK (
      "km" >= 0 AND "driving_minutes" >= 0 AND "driving_days" >= 0 AND "daily_exceeded" >= 0
      AND "speeding_events" >= 0 AND "continuous_events" >= 0 AND "trips" >= 0 AND "points" >= 0),
    CONSTRAINT "driving_score_monthly_final_check" CHECK (("status" = 'FINAL') = ("finalized_at" IS NOT NULL))
);

-- CreateIndex
CREATE INDEX "driving_score_monthly_tenant_id_month_idx" ON "driving_score_monthly"("tenant_id", "month");

-- CreateIndex
CREATE UNIQUE INDEX "driving_score_monthly_tenant_id_driver_id_month_key" ON "driving_score_monthly"("tenant_id", "driver_id", "month");

-- AddForeignKey
ALTER TABLE "driving_score_monthly" ADD CONSTRAINT "driving_score_monthly_driver_id_fkey" FOREIGN KEY ("driver_id") REFERENCES "driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- เดือนที่ปิดแล้ว (FINAL) แก้ไม่ได้
CREATE FUNCTION tms_driving_score_final_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'FINAL' THEN
    RAISE EXCEPTION 'driving_score_monthly % is final', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER driving_score_monthly_final_guard BEFORE UPDATE ON "driving_score_monthly"
  FOR EACH ROW EXECUTE FUNCTION tms_driving_score_final_guard();

-- ไม่มีการลบ
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_app') THEN
    EXECUTE 'REVOKE DELETE, TRUNCATE ON driving_score_monthly FROM tms_app';
  END IF;
END $$;

SELECT tms_enable_tenant_rls('driving_score_monthly');
