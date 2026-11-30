-- P2D-ST5-T01 ใบสั่งซ่อม (docs/01 §3.8 `work_order` + §4.6 state machine · docs/04 B2 ส่วน 4 · spec/06 FLT-E · plan/14 DR-23)
-- ส่วนที่แอปคนขับต้องใช้: ยังไม่มี work_order_line / วงเงินอนุมัติ / PM / vendor / AP (ภายหลัง)
-- เงิน numeric(14,2) · เวลา timestamptz · ไม่มี hard delete · RLS + test แยก tenant
-- สิทธิ์ใหม่ `work-orders:read|write|approve` อยู่ใน SYSTEM_ROLES ของ @tms/domain — role ระบบของ tenant เดิมได้จาก `tenants:bootstrap`
--   (ensureSystemRoles รันต่อจาก migrate ทุกครั้ง) · ชุดเลข WO สร้างเมื่อเปิดใบแรก (ไม่ INSERT ที่นี่ — document_series มี FORCE RLS)

-- AlterEnum (docs/01 §4.6 REJECTED + reason_code WORK_ORDER_REJECT) — ค่าใหม่ยังไม่ถูกใช้ใน migration นี้
ALTER TYPE "reason_category" ADD VALUE IF NOT EXISTS 'WORK_ORDER_REJECT';

-- CreateEnum
CREATE TYPE "work_order_status" AS ENUM ('REPORTED', 'APPROVED', 'IN_PROGRESS', 'DONE', 'CLOSED', 'REJECTED', 'CANCELLED');

-- CreateTable
CREATE TABLE "work_order" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "wo_no" TEXT NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "origin" TEXT NOT NULL,
    "work_type" TEXT NOT NULL,
    "incident_id" UUID,
    "reported_by_driver_id" UUID,
    "reported_via" TEXT,
    "reported_by" TEXT,
    "reported_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "client_event_id" TEXT,
    "symptom" TEXT NOT NULL,
    "symptom_photo_document_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
    "priority" TEXT NOT NULL DEFAULT 'NORMAL',
    "workshop_type" TEXT,
    "workshop_name" TEXT,
    "odometer_km" DECIMAL(10,1),
    "estimated_amount" DECIMAL(14,2),
    "total_amount" DECIMAL(14,2),
    "scheduled_in_at" TIMESTAMPTZ(6),
    "actual_in_at" TIMESTAMPTZ(6),
    "expected_out_at" TIMESTAMPTZ(6),
    "actual_out_at" TIMESTAMPTZ(6),
    "approved_by" TEXT,
    "approved_at" TIMESTAMPTZ(6),
    "approval_note" TEXT,
    "rejected_reason_code_id" UUID,
    "rejected_reason_snapshot" JSONB,
    "rejected_reason" TEXT,
    "cancelled_reason" TEXT,
    "vendor_invoice_no" TEXT,
    "vendor_invoice_document_id" UUID,
    "vehicle_status_before" "vehicle_status",
    "status" "work_order_status" NOT NULL DEFAULT 'REPORTED',
    "closed_by" TEXT,
    "closed_at" TIMESTAMPTZ(6),
    "created_by" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "work_order_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "work_order_origin_chk" CHECK ("origin" IN ('PM', 'DRIVER_REPORT', 'INCIDENT', 'DVIR', 'MANUAL')),
    CONSTRAINT "work_order_work_type_chk" CHECK ("work_type" IN ('BREAKDOWN', 'PM', 'ACCIDENT', 'INSPECTION', 'OTHER')),
    CONSTRAINT "work_order_reported_via_chk" CHECK ("reported_via" IS NULL OR "reported_via" IN ('APP', 'LINK', 'WEB')),
    CONSTRAINT "work_order_priority_chk" CHECK ("priority" IN ('LOW', 'NORMAL', 'URGENT')),
    CONSTRAINT "work_order_workshop_chk" CHECK (
      ("workshop_type" IS NULL OR "workshop_type" IN ('INTERNAL', 'EXTERNAL'))
      AND ("workshop_type" = 'EXTERNAL' OR "workshop_name" IS NULL)),
    CONSTRAINT "work_order_symptom_chk" CHECK (length(btrim("symptom")) >= 5),
    CONSTRAINT "work_order_amount_chk" CHECK (
      ("estimated_amount" IS NULL OR "estimated_amount" >= 0) AND ("total_amount" IS NULL OR "total_amount" >= 0)),
    CONSTRAINT "work_order_odometer_chk" CHECK ("odometer_km" IS NULL OR "odometer_km" >= 0),
    -- เหตุผลบังคับตามสถานะ (CLAUDE.md: ยกเลิก/อนุมัติ ต้องมีเหตุผล)
    CONSTRAINT "work_order_rejected_chk" CHECK (
      "status" <> 'REJECTED' OR ("rejected_reason_code_id" IS NOT NULL AND "rejected_reason_snapshot" IS NOT NULL)),
    CONSTRAINT "work_order_cancelled_chk" CHECK ("status" <> 'CANCELLED' OR "cancelled_reason" IS NOT NULL),
    CONSTRAINT "work_order_approved_chk" CHECK (
      "status" NOT IN ('APPROVED', 'IN_PROGRESS', 'DONE', 'CLOSED') OR ("approved_at" IS NOT NULL AND "approval_note" IS NOT NULL)),
    CONSTRAINT "work_order_closed_chk" CHECK (("status" = 'CLOSED') = ("closed_at" IS NOT NULL))
);

-- CreateIndex
CREATE INDEX "work_order_tenant_id_status_reported_at_idx" ON "work_order"("tenant_id", "status", "reported_at");
CREATE INDEX "work_order_tenant_id_vehicle_id_status_idx" ON "work_order"("tenant_id", "vehicle_id", "status");
CREATE INDEX "work_order_tenant_id_reported_at_id_idx" ON "work_order"("tenant_id", "reported_at", "id");
CREATE INDEX "work_order_tenant_id_id_idx" ON "work_order"("tenant_id", "id");
CREATE UNIQUE INDEX "work_order_tenant_id_wo_no_key" ON "work_order"("tenant_id", "wo_no");
CREATE UNIQUE INDEX "work_order_tenant_id_client_event_id_key" ON "work_order"("tenant_id", "client_event_id");

-- AddForeignKey
ALTER TABLE "work_order" ADD CONSTRAINT "work_order_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicle"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "work_order" ADD CONSTRAINT "work_order_reported_by_driver_id_fkey" FOREIGN KEY ("reported_by_driver_id") REFERENCES "driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "work_order" ADD CONSTRAINT "work_order_rejected_reason_code_id_fkey" FOREIGN KEY ("rejected_reason_code_id") REFERENCES "reason_code"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ต้นทุนรถจากใบสั่งซ่อม 1 แถวต่อใบ (docs/01 §3.8 · ledger append-only — แถวกลับรายการภายหลังใช้ source_type อื่น)
CREATE UNIQUE INDEX "vehicle_cost_work_order_once" ON "vehicle_cost"("tenant_id", "source_type", "source_id")
  WHERE "source_type" = 'work_order';

-- ปิดแล้วแก้ไม่ได้ (docs/01 §4.6 CLOSED immutable — แก้ด้วย WO ใหม่หรือแถวกลับรายการใน vehicle_cost)
CREATE OR REPLACE FUNCTION tms_work_order_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('CLOSED', 'REJECTED', 'CANCELLED') THEN
    RAISE EXCEPTION 'work_order % is final (%)', OLD.wo_no, OLD.status USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.wo_no <> OLD.wo_no OR NEW.vehicle_id <> OLD.vehicle_id OR NEW.tenant_id <> OLD.tenant_id THEN
    RAISE EXCEPTION 'work_order wo_no/vehicle_id are immutable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER work_order_guard BEFORE UPDATE ON "work_order" FOR EACH ROW EXECUTE FUNCTION tms_work_order_guard();

-- ไม่มี hard delete (ไม่ซ่อม = REJECTED · แจ้งผิด = CANCELLED + เหตุผล)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_app') THEN
    EXECUTE 'REVOKE DELETE, TRUNCATE ON work_order FROM tms_app';
  END IF;
END $$;

SELECT tms_enable_tenant_rls('work_order');
