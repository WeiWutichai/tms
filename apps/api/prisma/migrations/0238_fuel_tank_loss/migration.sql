-- P2-FLEET-T03 ต่อ (lane tank2 · PO 5 ธ.ค. 2569 "ทำต่อ"): ส่วนต่างที่ปรับยอดตามวัดแล้ว → ค่าใช้จ่ายน้ำมันสูญหาย (หรือ gain) ของเดือน (spec/06 FLT-183)
-- เก็บมูลค่า ณ ตอนปรับยอด (ต้นทุนเฉลี่ย ณ เวลาวัด × ลิตรส่วนต่าง) บนแถวการวัดเอง — เขียนได้ครั้งเดียวพร้อม reconciled (ไม่คิดใหม่ภายหลัง)
--   loss_amount > 0 = น้ำมันสูญหาย (ค่าใช้จ่าย) · < 0 = น้ำมันเกิน (gain) · = −(variance_l × loss_cost_per_liter) ปัดครึ่งขึ้น 2 ตำแหน่ง
--   เดือนของค่าใช้จ่าย = เดือน (เวลาไทย) ของเวลาวัด · ยกเลิกการวัดที่ปรับยอดแล้ว = ไม่นับ (กลับรายการ) — แถวเดิมคงไว้ (ไม่มีการลบ)
-- ไม่มีบัญชีค่าใช้จ่ายกลางของบริษัท (vehicle_cost ต้องมีรถ — docs/01 §3.8) → รายงานรวมต่อเดือนผ่าน GET /v1/fuel-tanks/losses
-- [DECISION — lead 5 ธ.ค. 2569, ย้อนได้ spec/12 §3 แถว "ถังน้ำมันบริษัท — ค่าใช้จ่ายน้ำมันสูญหาย"]
-- แถวที่ปรับยอดก่อน migration นี้ (ข้อมูลเดโม/ทดสอบ — ยังไม่มีลูกค้าจริง) คงค่า NULL

ALTER TABLE "fuel_tank_movement" ADD COLUMN "loss_cost_per_liter" DECIMAL(14,4);
ALTER TABLE "fuel_tank_movement" ADD COLUMN "loss_amount" DECIMAL(14,2);

ALTER TABLE "fuel_tank_movement" ADD CONSTRAINT "fuel_tank_movement_loss_chk" CHECK (
  ("loss_amount" IS NULL) = ("loss_cost_per_liter" IS NULL)
  AND ("loss_amount" IS NULL OR ("type" = 'DIP' AND "reconciled" AND "loss_cost_per_liter" >= 0))
);

-- ข้อมูลรายการแก้ไม่ได้ · มูลค่าส่วนต่างเขียนได้เฉพาะตอนปรับยอด (reconciled false → true) ครั้งเดียว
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
     OR ((NEW.loss_amount IS DISTINCT FROM OLD.loss_amount OR NEW.loss_cost_per_liter IS DISTINCT FROM OLD.loss_cost_per_liter)
         AND NOT (NOT OLD.reconciled AND NEW.reconciled))
     OR (OLD.voided_at IS NOT NULL AND (NEW.voided_at IS DISTINCT FROM OLD.voided_at
         OR NEW.voided_by IS DISTINCT FROM OLD.voided_by OR NEW.void_reason IS DISTINCT FROM OLD.void_reason)) THEN
    RAISE EXCEPTION 'fuel_tank_movement % is append-only', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

