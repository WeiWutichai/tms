-- lane mops (เฟส 2 แอปคนขับ: P2D-ST5-T03 แจ้งปัญหา · P2D-ST5-T05 ค่าใช้จ่าย · P2D-ST7-T02 DVIR · P2D-ST6-T03 รับ/ปฏิเสธงาน)
-- (1) driver_issue — เรื่องแจ้งปัญหาจาก M6 (docs/01 §5.5 `POST /driver/issues` ตอบ `issueId`) · เลขภายใน ISS-YYMM-NNNN
--     BREAKDOWN → work_order · ACCIDENT → incident · DELAY → stop_event · รูปที่ยังไม่อัปโหลด = pending_photo_refs (ผูกเมื่อ READY)
-- (2) driver_trip_response — รับ/ปฏิเสธงาน M11 (ค่าตั้ง driverApp.requireAcceptance — DR-03) ไม่เปลี่ยน state machine · ตอบครั้งแรกเป็นที่สุด
-- (3) fuel_log.receipt_client_document_id — ใบเสร็จจากแอปที่ยังไม่อัปโหลด (ผูกเมื่อ READY)
-- (4) doc_type ISS
-- ทุกตาราง: tenant_id + RLS · ไม่มี hard delete (REVOKE DELETE)

-- AlterEnum
ALTER TYPE "doc_type" ADD VALUE IF NOT EXISTS 'ISS';

-- AlterTable
ALTER TABLE "fuel_log" ADD COLUMN "receipt_client_document_id" TEXT;

-- CreateTable
CREATE TABLE "driver_issue" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "issue_no" TEXT NOT NULL,
    "driver_id" UUID NOT NULL,
    "driver_device_id" UUID,
    "vehicle_id" UUID,
    "trip_id" UUID,
    "trip_stop_id" UUID,
    "category" TEXT NOT NULL,
    "description" TEXT,
    "lat" DECIMAL(9,6),
    "lng" DECIMAL(9,6),
    "accuracy_m" DECIMAL(8,1),
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "device_clock_offset_ms" INTEGER,
    "client_event_id" UUID NOT NULL,
    "photo_document_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "pending_photo_refs" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "attachments_pending" INTEGER NOT NULL DEFAULT 0,
    "work_order_id" UUID,
    "incident_id" UUID,
    "stop_event_id" UUID,
    "created_by" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "driver_issue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_trip_response" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "trip_id" UUID NOT NULL,
    "driver_id" UUID NOT NULL,
    "driver_device_id" UUID,
    "response" TEXT NOT NULL,
    "reason_code" TEXT,
    "note" TEXT,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "client_event_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "driver_trip_response_pkey" PRIMARY KEY ("id")
);
-- CreateIndex
CREATE INDEX "driver_issue_tenant_id_driver_id_occurred_at_idx" ON "driver_issue"("tenant_id", "driver_id", "occurred_at");

-- CreateIndex
CREATE INDEX "driver_issue_tenant_id_id_idx" ON "driver_issue"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "driver_issue_tenant_id_issue_no_key" ON "driver_issue"("tenant_id", "issue_no");

-- CreateIndex
CREATE UNIQUE INDEX "driver_issue_tenant_id_client_event_id_key" ON "driver_issue"("tenant_id", "client_event_id");

-- CreateIndex
CREATE INDEX "driver_trip_response_tenant_id_id_idx" ON "driver_trip_response"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "driver_trip_response_tenant_id_client_event_id_key" ON "driver_trip_response"("tenant_id", "client_event_id");

-- CreateIndex
CREATE UNIQUE INDEX "driver_trip_response_tenant_id_trip_id_driver_id_key" ON "driver_trip_response"("tenant_id", "trip_id", "driver_id");

-- AddForeignKey
ALTER TABLE "driver_issue" ADD CONSTRAINT "driver_issue_driver_id_fkey" FOREIGN KEY ("driver_id") REFERENCES "driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_issue" ADD CONSTRAINT "driver_issue_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicle"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_issue" ADD CONSTRAINT "driver_issue_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_issue" ADD CONSTRAINT "driver_issue_trip_stop_id_fkey" FOREIGN KEY ("trip_stop_id") REFERENCES "trip_stop"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_issue" ADD CONSTRAINT "driver_issue_work_order_id_fkey" FOREIGN KEY ("work_order_id") REFERENCES "work_order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_issue" ADD CONSTRAINT "driver_issue_incident_id_fkey" FOREIGN KEY ("incident_id") REFERENCES "incident"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_trip_response" ADD CONSTRAINT "driver_trip_response_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_trip_response" ADD CONSTRAINT "driver_trip_response_driver_id_fkey" FOREIGN KEY ("driver_id") REFERENCES "driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE "driver_issue" ADD CONSTRAINT "driver_issue_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "driver_trip_response" ADD CONSTRAINT "driver_trip_response_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "driver_issue" ADD CONSTRAINT "driver_issue_stop_event_id_fkey" FOREIGN KEY ("stop_event_id") REFERENCES "stop_event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "driver_issue" ADD CONSTRAINT "driver_issue_category_check"
  CHECK ("category" IN ('BREAKDOWN', 'ACCIDENT', 'DELAY', 'CUSTOMER', 'OTHER'));
ALTER TABLE "driver_issue" ADD CONSTRAINT "driver_issue_attachments_pending_check" CHECK ("attachments_pending" >= 0);
ALTER TABLE "driver_trip_response" ADD CONSTRAINT "driver_trip_response_response_check"
  CHECK ("response" IN ('ACCEPT', 'REJECT'));
ALTER TABLE "driver_trip_response" ADD CONSTRAINT "driver_trip_response_reason_check"
  CHECK (("response" = 'ACCEPT' AND "reason_code" IS NULL)
      OR ("response" = 'REJECT' AND "reason_code" IN ('NOT_AVAILABLE', 'TOO_FAR', 'WRONG_VEHICLE', 'OTHER')));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_app') THEN
    EXECUTE 'REVOKE DELETE, TRUNCATE ON driver_issue FROM tms_app';
    EXECUTE 'REVOKE DELETE, TRUNCATE ON driver_trip_response FROM tms_app';
  END IF;
END $$;

SELECT tms_enable_tenant_rls('driver_issue');
SELECT tms_enable_tenant_rls('driver_trip_response');

-- (5) review lead 6 ธ.ค. 2569 (P2D-ST6-T03 ข้อยกเว้นหมดเวลา): driver_trip_response.late = ตอบหลังเวลาที่ต้องตอบ (ยังรับได้)
--     + driver_trip_response_timeout = แจ้งผู้จ่ายงานแล้วว่าคนขับไม่ตอบภายในเวลา (1 ครั้งต่อเที่ยว × คนขับ — idempotent)
ALTER TABLE "driver_trip_response" ADD COLUMN "late" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "driver_trip_response_timeout" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "trip_id" UUID NOT NULL,
    "driver_id" UUID NOT NULL,
    "respond_by" TIMESTAMPTZ(3) NOT NULL,
    "notified_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "driver_trip_response_timeout_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "driver_trip_response_timeout_tenant_id_trip_id_driver_id_key" ON "driver_trip_response_timeout"("tenant_id", "trip_id", "driver_id");
CREATE INDEX "driver_trip_response_timeout_tenant_id_id_idx" ON "driver_trip_response_timeout"("tenant_id", "id");
ALTER TABLE "driver_trip_response_timeout" ADD CONSTRAINT "driver_trip_response_timeout_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "driver_trip_response_timeout" ADD CONSTRAINT "driver_trip_response_timeout_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "driver_trip_response_timeout" ADD CONSTRAINT "driver_trip_response_timeout_driver_id_fkey" FOREIGN KEY ("driver_id") REFERENCES "driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_app') THEN
    EXECUTE 'REVOKE DELETE, TRUNCATE ON driver_trip_response_timeout FROM tms_app';
  END IF;
END $$;
SELECT tms_enable_tenant_rls('driver_trip_response_timeout');
