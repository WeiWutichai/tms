-- P2-FLEET-T03 ถังน้ำมันบริษัท (spec/06 FLT-J · spec/10 `FuelTank` / `TankMovement` · ต้นแบบ TMS v4 `tank` · PLAN §11.1 — PO 5 ธ.ค. 2569 "ทำให้จบ")
-- (1) fuel_tank: ชื่อ ความจุ ชนิดน้ำมัน ค่าเผื่อส่วนต่าง (ลิตร / %) — ยอดตามระบบ/ต้นทุนเฉลี่ยคำนวณจากรายการ (ไม่เก็บซ้ำ)
-- (2) fuel_tank_movement (append-only): ยอดยกมา · รับเข้าถัง · จ่ายออก (→ fuel_log source COMPANY_TANK) · วัดยอด
--     ข้อมูลรายการแก้ไม่ได้ (trigger) · ปรับยอดตามวัด (FLT-183) และยกเลิก เขียนได้ครั้งเดียว + เหตุผล ≥ 10 + audit · ไม่มีการลบ
-- (3) fuel_log.source เพิ่ม COMPANY_TANK (spec/06 FLT-166 · spec/10 FuelEntry.source `company_tank`)
-- ลิตร numeric(10,2) · ราคา/ต้นทุนต่อลิตร numeric(14,4) · เงิน numeric(14,2) · เวลา timestamptz (occurred_at = occurredAt, created_at = receivedAt)
-- [DECISION — lead 5 ธ.ค. 2569, ย้อนได้ spec/12 §3 แถว P2-FLEET-T03]

-- CreateTable
CREATE TABLE "fuel_tank" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "fuel_type" TEXT,
    "capacity_l" DECIMAL(10,2) NOT NULL,
    "tolerance_l" DECIMAL(10,2) NOT NULL DEFAULT 20,
    "tolerance_pct" DECIMAL(5,2) NOT NULL DEFAULT 0.5,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fuel_tank_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fuel_tank_movement" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "tank_id" UUID NOT NULL,
    "movement_no" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "liters" DECIMAL(10,2),
    "price_per_liter" DECIMAL(14,4),
    "amount" DECIMAL(14,2),
    "vendor_name" TEXT,
    "doc_no" TEXT,
    "vehicle_id" UUID,
    "driver_id" UUID,
    "odometer_km" DECIMAL(10,1),
    "meter_before" DECIMAL(12,2),
    "meter_after" DECIMAL(12,2),
    "meter_gap" BOOLEAN NOT NULL DEFAULT false,
    "fuel_log_id" UUID,
    "book_l" DECIMAL(10,2),
    "measured_l" DECIMAL(10,2),
    "variance_l" DECIMAL(10,2),
    "threshold_l" DECIMAL(10,2),
    "flagged" BOOLEAN NOT NULL DEFAULT false,
    "reconciled" BOOLEAN NOT NULL DEFAULT false,
    "reconciled_by" TEXT,
    "reconciled_at" TIMESTAMPTZ(6),
    "reconcile_reason" TEXT,
    "note" TEXT,
    "voided_by" TEXT,
    "voided_at" TIMESTAMPTZ(6),
    "void_reason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fuel_tank_movement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "fuel_tank_tenant_id_id_idx" ON "fuel_tank"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "fuel_tank_tenant_id_name_key" ON "fuel_tank"("tenant_id", "name");

-- CreateIndex
CREATE INDEX "fuel_tank_movement_tenant_id_tank_id_occurred_at_id_idx" ON "fuel_tank_movement"("tenant_id", "tank_id", "occurred_at", "id");

-- CreateIndex
CREATE INDEX "fuel_tank_movement_tenant_id_fuel_log_id_idx" ON "fuel_tank_movement"("tenant_id", "fuel_log_id");

-- CreateIndex
CREATE INDEX "fuel_tank_movement_tenant_id_id_idx" ON "fuel_tank_movement"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "fuel_tank_movement_tenant_id_movement_no_key" ON "fuel_tank_movement"("tenant_id", "movement_no");

-- AddForeignKey
ALTER TABLE "fuel_tank_movement" ADD CONSTRAINT "fuel_tank_movement_tank_id_fkey" FOREIGN KEY ("tank_id") REFERENCES "fuel_tank"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fuel_tank_movement" ADD CONSTRAINT "fuel_tank_movement_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicle"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fuel_tank_movement" ADD CONSTRAINT "fuel_tank_movement_driver_id_fkey" FOREIGN KEY ("driver_id") REFERENCES "driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fuel_tank_movement" ADD CONSTRAINT "fuel_tank_movement_fuel_log_id_fkey" FOREIGN KEY ("fuel_log_id") REFERENCES "fuel_log"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE "fuel_tank" ADD CONSTRAINT "fuel_tank_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "fuel_tank_movement" ADD CONSTRAINT "fuel_tank_movement_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "fuel_tank" ADD CONSTRAINT "fuel_tank_name_chk" CHECK (length(btrim("name")) > 0);
ALTER TABLE "fuel_tank" ADD CONSTRAINT "fuel_tank_capacity_chk" CHECK ("capacity_l" > 0);
ALTER TABLE "fuel_tank" ADD CONSTRAINT "fuel_tank_tolerance_chk" CHECK ("tolerance_l" >= 0 AND "tolerance_pct" >= 0 AND "tolerance_pct" <= 100);

ALTER TABLE "fuel_tank_movement" ADD CONSTRAINT "fuel_tank_movement_type_chk"
  CHECK ("type" IN ('OPENING', 'RECEIVE', 'DISPENSE', 'DIP'));
-- ช่องตามชนิดรายการ: รับ/ยกมา = ลิตร + ราคา + มูลค่า · จ่าย = ลิตร + รถ + เลขไมล์ + บันทึกน้ำมัน · วัด = ยอดระบบ/วัดได้/ส่วนต่าง/เกณฑ์
ALTER TABLE "fuel_tank_movement" ADD CONSTRAINT "fuel_tank_movement_shape_chk" CHECK (
  ("type" IN ('OPENING', 'RECEIVE') AND "liters" > 0 AND "price_per_liter" > 0 AND "amount" IS NOT NULL
     AND "measured_l" IS NULL AND "vehicle_id" IS NULL AND NOT "reconciled")
  OR ("type" = 'DISPENSE' AND "liters" > 0 AND "vehicle_id" IS NOT NULL AND "odometer_km" IS NOT NULL
     AND "measured_l" IS NULL AND NOT "reconciled")
  OR ("type" = 'DIP' AND "liters" IS NULL AND "measured_l" >= 0 AND "book_l" IS NOT NULL
     AND "variance_l" IS NOT NULL AND "threshold_l" IS NOT NULL AND "vehicle_id" IS NULL)
);
ALTER TABLE "fuel_tank_movement" ADD CONSTRAINT "fuel_tank_movement_reconcile_chk"
  CHECK (NOT "reconciled" OR ("reconciled_at" IS NOT NULL AND "reconciled_by" IS NOT NULL AND length(btrim(coalesce("reconcile_reason", ''))) >= 10));
ALTER TABLE "fuel_tank_movement" ADD CONSTRAINT "fuel_tank_movement_void_chk"
  CHECK ("voided_at" IS NULL OR ("voided_by" IS NOT NULL AND length(btrim(coalesce("void_reason", ''))) >= 10));

-- ข้อมูลรายการแก้ไม่ได้ · ปรับยอด/ยกเลิก เขียนได้ครั้งเดียว (ประวัติ)
CREATE OR REPLACE FUNCTION tms_fuel_tank_movement_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.tank_id <> OLD.tank_id OR NEW.movement_no <> OLD.movement_no
     OR NEW.type <> OLD.type OR NEW.occurred_at <> OLD.occurred_at
     OR NEW.liters IS DISTINCT FROM OLD.liters OR NEW.price_per_liter IS DISTINCT FROM OLD.price_per_liter
     OR NEW.amount IS DISTINCT FROM OLD.amount OR NEW.vendor_name IS DISTINCT FROM OLD.vendor_name
     OR NEW.doc_no IS DISTINCT FROM OLD.doc_no OR NEW.vehicle_id IS DISTINCT FROM OLD.vehicle_id
     OR NEW.driver_id IS DISTINCT FROM OLD.driver_id OR NEW.odometer_km IS DISTINCT FROM OLD.odometer_km
     OR NEW.meter_before IS DISTINCT FROM OLD.meter_before OR NEW.meter_after IS DISTINCT FROM OLD.meter_after
     OR NEW.meter_gap <> OLD.meter_gap
     -- บันทึกน้ำมันของรายการจ่าย: ผูกได้ครั้งเดียว (ว่าง → ค่า)
     OR (OLD.fuel_log_id IS NOT NULL AND NEW.fuel_log_id IS DISTINCT FROM OLD.fuel_log_id)
     OR NEW.book_l IS DISTINCT FROM OLD.book_l OR NEW.measured_l IS DISTINCT FROM OLD.measured_l
     OR NEW.variance_l IS DISTINCT FROM OLD.variance_l OR NEW.threshold_l IS DISTINCT FROM OLD.threshold_l
     OR NEW.flagged <> OLD.flagged OR NEW.note IS DISTINCT FROM OLD.note
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at <> OLD.created_at
     OR (OLD.reconciled AND (NOT NEW.reconciled OR NEW.reconciled_at IS DISTINCT FROM OLD.reconciled_at
         OR NEW.reconciled_by IS DISTINCT FROM OLD.reconciled_by OR NEW.reconcile_reason IS DISTINCT FROM OLD.reconcile_reason))
     OR (OLD.voided_at IS NOT NULL AND (NEW.voided_at IS DISTINCT FROM OLD.voided_at
         OR NEW.voided_by IS DISTINCT FROM OLD.voided_by OR NEW.void_reason IS DISTINCT FROM OLD.void_reason)) THEN
    RAISE EXCEPTION 'fuel_tank_movement % is append-only', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER fuel_tank_movement_guard BEFORE UPDATE ON "fuel_tank_movement"
  FOR EACH ROW EXECUTE FUNCTION tms_fuel_tank_movement_guard();

-- fuel_log: ที่มาจากถังบริษัท (คงค่าเดิมทั้งหมด)
ALTER TABLE "fuel_log" DROP CONSTRAINT "fuel_log_source_check";
ALTER TABLE "fuel_log" ADD CONSTRAINT "fuel_log_source_check"
  CHECK ("source" IN ('MANUAL', 'DRIVER_APP', 'DRIVER_LINK', 'FLEET_CARD_IMPORT', 'CASH_ADVANCE', 'GPS_SENSOR', 'COMPANY_TANK'));

-- ไม่มีการลบ (ยกเลิก = voided_at + เหตุผล)
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_app') THEN
    EXECUTE 'REVOKE DELETE, TRUNCATE ON fuel_tank FROM tms_app';
    EXECUTE 'REVOKE DELETE, TRUNCATE ON fuel_tank_movement FROM tms_app';
  END IF;
END $$;

SELECT tms_enable_tenant_rls('fuel_tank');
SELECT tms_enable_tenant_rls('fuel_tank_movement');
