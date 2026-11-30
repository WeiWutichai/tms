-- P2-ST2-T07 (plan/14 P2D-ST2-T07): add-on Driver app แบบนับตามการใช้จริง + นับคนขับ active
-- docs/02 §3.3 "Driver app (ePOD บนมือถือ) 80 บาท/คนขับ active/เดือน" · K1 (คิดตามรถ/คนขับ active จริง) · D-84 (เก็บเงินนอกระบบ)
-- นิยาม active (DR-18 [DECISION — lead 30 พ.ย. 2569, ย้อนได้] · [OPEN — PO]): คนขับที่ sync จากแอปสำเร็จ ≥ 1 ครั้งในเดือนปฏิทินเวลาไทย
--   ค่าตั้งแพลตฟอร์ม usage.activeDriverRule = app_sync (ค่าเริ่ม) | app_login
-- ตารางนอก docs/01 §3.9 → DR-26 [OPEN — PO] (แบบเดียวกับ active_vehicle_usage)

-- ───────── add-on: billing แบบ metered (ไม่เปลี่ยนของเดิม: monthly / one_time คงความหมายเดิม) ─────────
ALTER TABLE "add_on" ADD COLUMN "meter" VARCHAR(40);
ALTER TABLE "add_on" DROP CONSTRAINT "add_on_billing_chk";
ALTER TABLE "add_on" ADD CONSTRAINT "add_on_billing_chk" CHECK ("billing" IN ('monthly', 'one_time', 'metered'));
ALTER TABLE "add_on" ADD CONSTRAINT "add_on_meter_chk" CHECK (
  ("billing" = 'metered') = ("meter" IS NOT NULL) AND ("meter" IS NULL OR "meter" IN ('drivers.active')));
ALTER TABLE "subscription_add_on" DROP CONSTRAINT "subscription_add_on_billing_chk";
ALTER TABLE "subscription_add_on" ADD CONSTRAINT "subscription_add_on_billing_chk" CHECK ("billing" IN ('monthly', 'one_time', 'metered'));
-- metered: จำนวน = 1 เสมอ (ยอดมาจากตัวนับ ไม่ใช่จำนวนที่ซื้อ)
ALTER TABLE "subscription_add_on" ADD CONSTRAINT "subscription_add_on_metered_qty_chk" CHECK ("billing" <> 'metered' OR "quantity" = 1);

-- trigger กันแก้ code/billing/feature (0208) — เพิ่ม meter เป็นค่าที่แก้ไม่ได้ด้วย · ปิดชั่วคราวเฉพาะการแปลง driver_app ข้างล่าง
CREATE OR REPLACE FUNCTION tms_add_on_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.feature_key IS DISTINCT FROM OLD.feature_key OR NEW.feature_quantity <> OLD.feature_quantity
     OR NEW.code <> OLD.code OR NEW.billing <> OLD.billing OR NEW.meter IS DISTINCT FROM OLD.meter THEN
    RAISE EXCEPTION 'add_on code/billing/feature are immutable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- add-on Driver app (migration 0218 ใส่เป็น monthly × จำนวนคนขับที่ทีมงานตั้ง — [OPEN] ของ 0218 ปิดที่นี่) → metered ตามคนขับ active
-- ยังไม่มีลูกค้าจริง (PO 22 พ.ย. 2569 — D-76) → แปลงแถวที่ซื้อไว้แล้วตรง ๆ ได้
ALTER TABLE "add_on" DISABLE TRIGGER add_on_guard;
UPDATE "add_on"
   SET "billing" = 'metered', "meter" = 'drivers.active', "unit" = 'ต่อคนขับ active / เดือน',
       "version" = "version" + 1, "updated_at" = now()
 WHERE "code" = 'driver_app' AND "billing" <> 'metered';
ALTER TABLE "add_on" ENABLE TRIGGER add_on_guard;
UPDATE "subscription_add_on" s SET "billing" = 'metered', "quantity" = 1
  FROM "add_on" a
 WHERE a.id = s.add_on_id AND a.billing = 'metered' AND s.billing <> 'metered';

-- แถว driver_app ที่เปิดซ้อนกันอยู่ (0218 ใส่ซ้ำได้) → ปิดแถวเก่า คงแถวที่เริ่มล่าสุด (ไม่ลบ — ประวัติ + เหตุผล) ก่อนสร้าง unique
UPDATE "subscription_add_on" s
   SET "end_at" = greatest(now(), s.start_at), "ended_by" = s.created_by,
       "end_reason" = 'migration 0227: add-on นับตามการใช้จริงเปิดได้ครั้งละแถว — ปิดแถวที่ซ้อนกัน (คงแถวล่าสุด)'
 WHERE s.billing = 'metered' AND s.end_at IS NULL
   AND EXISTS (SELECT 1 FROM "subscription_add_on" o
                WHERE o.tenant_id = s.tenant_id AND o.add_on_id = s.add_on_id AND o.billing = 'metered'
                  AND o.end_at IS NULL AND (o.start_at, o.created_at, o.id) > (s.start_at, s.created_at, s.id));

-- เปิดได้ครั้งละแถวต่อบริษัท × add-on แบบ metered (กันคิดซ้ำ) — แถวที่สิ้นสุดแล้วคงเป็นประวัติ
CREATE UNIQUE INDEX "subscription_add_on_metered_open" ON "subscription_add_on"("tenant_id", "add_on_id")
  WHERE "billing" = 'metered' AND "end_at" IS NULL;

-- ───────── คนขับ active ต่อเดือน ─────────
CREATE TABLE "active_driver_usage" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "period" CHAR(7) NOT NULL,
    "driver_id" UUID NOT NULL,
    "driver_device_id" UUID,
    "rule" VARCHAR(16) NOT NULL,
    "first_counted_at" TIMESTAMPTZ(6) NOT NULL,
    "billable_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "active_driver_usage_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "active_driver_usage_period_check" CHECK ("period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    CONSTRAINT "active_driver_usage_rule_check" CHECK ("rule" IN ('app_sync', 'app_login')),
    CONSTRAINT "active_driver_usage_billable_check" CHECK ("billable_at" IS NULL OR "billable_at" >= "first_counted_at")
);

CREATE UNIQUE INDEX "active_driver_usage_tenant_id_period_driver_id_key" ON "active_driver_usage"("tenant_id", "period", "driver_id");
CREATE INDEX "active_driver_usage_period_idx" ON "active_driver_usage"("period");
ALTER TABLE "active_driver_usage" ADD CONSTRAINT "active_driver_usage_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE;

-- ───────── สิทธิ์: ระบบนับ (role platform) · role แอปอ่านอย่างเดียว · ไม่มี hard delete ─────────
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_app') THEN
    EXECUTE 'REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON active_driver_usage FROM tms_app';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_platform') THEN
    EXECUTE 'REVOKE DELETE, TRUNCATE ON active_driver_usage FROM tms_platform';
  END IF;
END $$;

SELECT tms_enable_tenant_rls('active_driver_usage');
