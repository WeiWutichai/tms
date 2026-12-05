-- P2-FLEET-T03 ต่อ (lead 5 ธ.ค. 2569 หลัง fleet2 merge): รับน้ำมันเข้าถังเลือกผู้ขายจากทะเบียน `vendor` (ประเภท FUEL_STATION)
-- ตามต้นแบบ cfTank('in') "ผู้ขาย" select · `vendor_name` คงไว้เป็น snapshot ชื่อ ณ ตอนบันทึก (แถวเดิมที่พิมพ์ชื่อเองยังอ่านได้)
-- vendor_id แก้ไม่ได้ (เพิ่มใน trigger กันแก้)

ALTER TABLE "fuel_tank_movement" ADD COLUMN "vendor_id" UUID;
ALTER TABLE "fuel_tank_movement" ADD CONSTRAINT "fuel_tank_movement_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "fuel_tank_movement_tenant_id_vendor_id_idx" ON "fuel_tank_movement"("tenant_id", "vendor_id");
-- ผู้ขายใช้ได้เฉพาะรับเข้า
ALTER TABLE "fuel_tank_movement" ADD CONSTRAINT "fuel_tank_movement_vendor_chk" CHECK ("vendor_id" IS NULL OR "type" = 'RECEIVE');

CREATE OR REPLACE FUNCTION tms_fuel_tank_movement_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.tank_id <> OLD.tank_id OR NEW.movement_no <> OLD.movement_no
     OR NEW.type <> OLD.type OR NEW.occurred_at <> OLD.occurred_at
     OR NEW.liters IS DISTINCT FROM OLD.liters OR NEW.price_per_liter IS DISTINCT FROM OLD.price_per_liter
     OR NEW.amount IS DISTINCT FROM OLD.amount OR NEW.vendor_name IS DISTINCT FROM OLD.vendor_name
     OR NEW.vendor_id IS DISTINCT FROM OLD.vendor_id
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
