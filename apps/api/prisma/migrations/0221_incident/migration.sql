-- P2D-ST5-T02 อุบัติเหตุ / เคลมประกัน (docs/01 §3.8 `incident` · docs/04 B2 ส่วน 8 · spec/06 FLT-K · plan/14 DR-23)
-- ส่วนที่แอปคนขับต้องใช้: เคลมเดียวต่อเคส (ตาม docs) · ไม่มีหักเงินคนขับ / สัญญาณ GPS / ลดหนี้ค่าสินค้าเสียหาย (OPEN)
-- เงิน numeric(14,2) เก็บได้ ไม่คำนวณเคลม · เวลา timestamptz · ไม่มี hard delete · RLS + test แยก tenant
-- สิทธิ์ใหม่ `incidents:read|write` อยู่ใน SYSTEM_ROLES ของ @tms/domain (ensureSystemRoles หลัง migrate) ·
--   ชุดเลข INC สร้างเมื่อเปิดเคสแรก (document_series มี FORCE RLS)

-- CreateEnum
CREATE TYPE "incident_status" AS ENUM ('OPEN', 'CLAIMING', 'CLOSED');
CREATE TYPE "incident_claim_status" AS ENUM ('NONE', 'FILED', 'UNDER_REVIEW', 'APPROVED', 'PAID', 'REJECTED');

-- CreateTable
CREATE TABLE "incident" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "incident_no" TEXT NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "driver_id" UUID,
    "trip_id" UUID,
    "trip_stop_id" UUID,
    "source" TEXT NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "location_text" TEXT NOT NULL,
    "lat" DECIMAL(9,6),
    "lng" DECIMAL(9,6),
    "incident_type" TEXT NOT NULL,
    "severity" TEXT,
    "description" TEXT NOT NULL,
    "photo_document_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
    "police_report_no" TEXT,
    "police_station" TEXT,
    "police_report_document_id" UUID,
    "third_party" JSONB,
    "at_fault" TEXT,
    "insurance_document_id" UUID,
    "claim_type" TEXT,
    "claim_insurer" TEXT,
    "claim_policy_no" TEXT,
    "claim_no" TEXT,
    "claim_status" "incident_claim_status" NOT NULL DEFAULT 'NONE',
    "claim_filed_on" DATE,
    "claim_amount" DECIMAL(14,2),
    "claim_document_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
    "insurer_approved_amount" DECIMAL(14,2),
    "claim_rejected_reason" TEXT,
    "insurer_paid_amount" DECIMAL(14,2),
    "claim_paid_on" DATE,
    "claim_paid_ref" TEXT,
    "estimated_damage" DECIMAL(14,2),
    "own_expense_amount" DECIMAL(14,2),
    "deductible_amount" DECIMAL(14,2),
    "status" "incident_status" NOT NULL DEFAULT 'OPEN',
    "reported_by" TEXT,
    "client_event_id" TEXT,
    "closed_by" TEXT,
    "closed_at" TIMESTAMPTZ(6),
    "close_note" TEXT,
    "created_by" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "incident_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "incident_source_chk" CHECK ("source" IN ('WEB', 'DRIVER_APP', 'WORK_ORDER', 'DVIR')),
    CONSTRAINT "incident_type_chk" CHECK ("incident_type" IN ('COLLISION', 'THEFT', 'CARGO_DAMAGE', 'BREAKDOWN', 'OTHER')),
    CONSTRAINT "incident_severity_chk" CHECK ("severity" IS NULL OR "severity" IN ('MINOR', 'MODERATE', 'SEVERE', 'INJURY')),
    CONSTRAINT "incident_at_fault_chk" CHECK ("at_fault" IS NULL OR "at_fault" IN ('US', 'THIRD_PARTY', 'SHARED', 'UNKNOWN')),
    CONSTRAINT "incident_claim_type_chk" CHECK ("claim_type" IS NULL OR "claim_type" IN ('OWN_POLICY', 'THIRD_PARTY', 'CARGO')),
    CONSTRAINT "incident_text_chk" CHECK (length(btrim("description")) >= 1 AND length(btrim("location_text")) >= 1),
    CONSTRAINT "incident_latlng_chk" CHECK (
      ("lat" IS NULL) = ("lng" IS NULL) AND ("lat" IS NULL OR ("lat" BETWEEN -90 AND 90 AND "lng" BETWEEN -180 AND 180))),
    CONSTRAINT "incident_amount_chk" CHECK (
      ("claim_amount" IS NULL OR "claim_amount" >= 0) AND ("insurer_approved_amount" IS NULL OR "insurer_approved_amount" >= 0)
      AND ("insurer_paid_amount" IS NULL OR "insurer_paid_amount" >= 0) AND ("estimated_damage" IS NULL OR "estimated_damage" >= 0)
      AND ("own_expense_amount" IS NULL OR "own_expense_amount" >= 0) AND ("deductible_amount" IS NULL OR "deductible_amount" >= 0)),
    -- สถานะเคส ↔ สถานะเคลม (เคลมเดียวต่อเคส): OPEN = ยังไม่ยื่น · CLAIMING = ยื่นแล้ว · CLOSED = เคลมไม่ค้าง
    CONSTRAINT "incident_claim_state_chk" CHECK (
      ("status" = 'OPEN' AND "claim_status" = 'NONE')
      OR ("status" = 'CLAIMING' AND "claim_status" <> 'NONE')
      OR ("status" = 'CLOSED' AND "claim_status" IN ('NONE', 'PAID', 'REJECTED'))),
    CONSTRAINT "incident_claim_filed_chk" CHECK (
      "claim_status" = 'NONE'
      OR ("claim_type" IS NOT NULL AND "claim_insurer" IS NOT NULL AND "claim_filed_on" IS NOT NULL AND "claim_amount" IS NOT NULL)),
    CONSTRAINT "incident_claim_approved_chk" CHECK ("claim_status" NOT IN ('APPROVED', 'PAID') OR "insurer_approved_amount" IS NOT NULL),
    CONSTRAINT "incident_claim_paid_chk" CHECK ("claim_status" <> 'PAID' OR ("insurer_paid_amount" IS NOT NULL AND "claim_paid_on" IS NOT NULL)),
    -- ประกันปฏิเสธต้องมีเหตุผล (CLAUDE.md)
    CONSTRAINT "incident_claim_rejected_chk" CHECK ("claim_status" <> 'REJECTED' OR "claim_rejected_reason" IS NOT NULL),
    -- ปิดเคส = มี closed_at + ระบุฝ่ายผิดแล้ว (spec/06 FLT-206)
    CONSTRAINT "incident_closed_chk" CHECK (("status" = 'CLOSED') = ("closed_at" IS NOT NULL) AND ("status" <> 'CLOSED' OR "at_fault" IS NOT NULL))
);

-- CreateIndex
CREATE INDEX "incident_tenant_id_status_occurred_at_idx" ON "incident"("tenant_id", "status", "occurred_at");
CREATE INDEX "incident_tenant_id_vehicle_id_occurred_at_idx" ON "incident"("tenant_id", "vehicle_id", "occurred_at");
CREATE INDEX "incident_tenant_id_occurred_at_id_idx" ON "incident"("tenant_id", "occurred_at", "id");
CREATE INDEX "incident_tenant_id_id_idx" ON "incident"("tenant_id", "id");
CREATE UNIQUE INDEX "incident_tenant_id_incident_no_key" ON "incident"("tenant_id", "incident_no");
CREATE UNIQUE INDEX "incident_tenant_id_client_event_id_key" ON "incident"("tenant_id", "client_event_id");
-- ใบสั่งซ่อมของเคส (docs/01 §3.8 `work_order.incident_id`)
CREATE INDEX "work_order_tenant_id_incident_id_idx" ON "work_order"("tenant_id", "incident_id");

-- AddForeignKey
ALTER TABLE "work_order" ADD CONSTRAINT "work_order_incident_id_fkey" FOREIGN KEY ("incident_id") REFERENCES "incident"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "incident" ADD CONSTRAINT "incident_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicle"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "incident" ADD CONSTRAINT "incident_driver_id_fkey" FOREIGN KEY ("driver_id") REFERENCES "driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "incident" ADD CONSTRAINT "incident_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "incident" ADD CONSTRAINT "incident_trip_stop_id_fkey" FOREIGN KEY ("trip_stop_id") REFERENCES "trip_stop"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "incident" ADD CONSTRAINT "incident_insurance_document_id_fkey" FOREIGN KEY ("insurance_document_id") REFERENCES "vehicle_document"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ต้นทุนรถจากเคส 1 แถวต่อเคส (docs/01 §3.8 "ส่วนที่เราจ่ายเอง → vehicle_cost category INCIDENT")
CREATE UNIQUE INDEX "vehicle_cost_incident_once" ON "vehicle_cost"("tenant_id", "source_type", "source_id")
  WHERE "source_type" = 'incident';

-- ปิดแล้วแก้ไม่ได้ · เลขเคส/รถ/บริษัทเปลี่ยนไม่ได้
CREATE OR REPLACE FUNCTION tms_incident_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'CLOSED' THEN
    RAISE EXCEPTION 'incident % is closed', OLD.incident_no USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.incident_no <> OLD.incident_no OR NEW.vehicle_id <> OLD.vehicle_id OR NEW.tenant_id <> OLD.tenant_id THEN
    RAISE EXCEPTION 'incident incident_no/vehicle_id are immutable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER incident_guard BEFORE UPDATE ON "incident" FOR EACH ROW EXECUTE FUNCTION tms_incident_guard();

-- ใบสั่งซ่อมที่จบแล้วยังผูกกับเคสอุบัติเหตุได้ (ต้นแบบ "ผูกกับ WO-…") — เปลี่ยนได้เฉพาะ incident_id จากว่างเป็นค่า + version+1 (ETag เปลี่ยน)
-- ช่องอื่นต้องเหมือนเดิม (updated_at ระบบตั้งเอง)
CREATE OR REPLACE FUNCTION tms_work_order_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  n work_order;
BEGIN
  IF OLD.status IN ('CLOSED', 'REJECTED', 'CANCELLED') THEN
    n := NEW;
    n.incident_id := NULL;
    n.updated_at := OLD.updated_at;
    n.version := OLD.version;
    IF NOT (OLD.incident_id IS NULL AND NEW.incident_id IS NOT NULL AND NEW.version = OLD.version + 1
            AND n IS NOT DISTINCT FROM OLD) THEN
      RAISE EXCEPTION 'work_order % is final (%)', OLD.wo_no, OLD.status USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.wo_no <> OLD.wo_no OR NEW.vehicle_id <> OLD.vehicle_id OR NEW.tenant_id <> OLD.tenant_id THEN
    RAISE EXCEPTION 'work_order wo_no/vehicle_id are immutable' USING ERRCODE = 'check_violation';
  END IF;
  -- ผูกเคสแล้วเปลี่ยน/ถอดไม่ได้ (ประวัติ — ผูกผิดให้ปิดเคสพร้อมหมายเหตุ)
  IF OLD.incident_id IS NOT NULL AND NEW.incident_id IS DISTINCT FROM OLD.incident_id THEN
    RAISE EXCEPTION 'work_order % incident link is immutable', OLD.wo_no USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- ไม่มี hard delete (แจ้งผิด = ปิดเคสพร้อมหมายเหตุ)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_app') THEN
    EXECUTE 'REVOKE DELETE, TRUNCATE ON incident FROM tms_app';
  END IF;
END $$;

SELECT tms_enable_tenant_rls('incident');
