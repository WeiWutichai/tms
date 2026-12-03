-- P2D-ST7-T01 ตรวจรถก่อนออก — DVIR (docs/01 §3.9 `dvir_report` / `dvir_item` · docs/04 E2 M7 + B2 ส่วน 9 · plan/14 DR-04)
-- idempotent ด้วย unique(tenant_id, client_event_id) · เวลา timestamptz (inspected_at = occurredAt, created_at = receivedAt)
-- ไม่มี hard delete · ผล/ข้อตรวจแก้ไม่ได้ — เปลี่ยนได้เฉพาะผูกใบสั่งซ่อม (ครั้งเดียว) และเหตุผลอนุญาตออกรถ (ครั้งเดียว)
-- driver_device_id / work_order_line_id ยังไม่มีตารางปลายทางในสาขานี้ → ไม่ผูก FK (OPEN ใน spec/12 §3)

-- CreateTable
CREATE TABLE "dvir_report" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "client_event_id" UUID NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "driver_id" UUID NOT NULL,
    "driver_device_id" UUID,
    "trip_id" UUID,
    "inspection_type" TEXT NOT NULL,
    "inspected_at" TIMESTAMPTZ(3) NOT NULL,
    "odometer_km" DECIMAL(10,1) NOT NULL,
    "lat" DECIMAL(9,6),
    "lng" DECIMAL(9,6),
    "result" TEXT NOT NULL,
    "defect_count" INTEGER NOT NULL,
    "critical_defect_count" INTEGER NOT NULL,
    "work_order_id" UUID,
    "override_reason" TEXT,
    "overridden_by" TEXT,
    "overridden_at" TIMESTAMPTZ(6),
    "signature_document_id" UUID,
    "signature_client_document_id" TEXT,
    "template_version" TEXT NOT NULL,
    "recorded_via" TEXT NOT NULL,
    "created_by" TEXT,
    "odometer_flag" TEXT,
    "attachments_pending" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dvir_report_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dvir_item" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "dvir_report_id" UUID NOT NULL,
    "sequence" INTEGER NOT NULL,
    "item_code" TEXT NOT NULL,
    "label_snapshot" TEXT NOT NULL,
    "is_critical" BOOLEAN NOT NULL,
    "status" TEXT NOT NULL,
    "note" TEXT,
    "photo_document_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
    "pending_client_document_ids" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "work_order_line_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dvir_item_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "dvir_report_tenant_id_inspected_at_id_idx" ON "dvir_report"("tenant_id", "inspected_at", "id");

-- CreateIndex
CREATE INDEX "dvir_report_tenant_id_vehicle_id_inspected_at_idx" ON "dvir_report"("tenant_id", "vehicle_id", "inspected_at");

-- CreateIndex
CREATE INDEX "dvir_report_tenant_id_driver_id_inspected_at_idx" ON "dvir_report"("tenant_id", "driver_id", "inspected_at");

-- CreateIndex
CREATE INDEX "dvir_report_tenant_id_work_order_id_idx" ON "dvir_report"("tenant_id", "work_order_id");

-- CreateIndex
CREATE INDEX "dvir_report_tenant_id_id_idx" ON "dvir_report"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "dvir_report_tenant_id_client_event_id_key" ON "dvir_report"("tenant_id", "client_event_id");

-- CreateIndex
CREATE INDEX "dvir_item_tenant_id_dvir_report_id_idx" ON "dvir_item"("tenant_id", "dvir_report_id");

-- CreateIndex
CREATE INDEX "dvir_item_tenant_id_id_idx" ON "dvir_item"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "dvir_item_dvir_report_id_item_code_key" ON "dvir_item"("dvir_report_id", "item_code");

-- AddForeignKey
ALTER TABLE "dvir_report" ADD CONSTRAINT "dvir_report_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicle"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dvir_report" ADD CONSTRAINT "dvir_report_driver_id_fkey" FOREIGN KEY ("driver_id") REFERENCES "driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dvir_report" ADD CONSTRAINT "dvir_report_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dvir_report" ADD CONSTRAINT "dvir_report_work_order_id_fkey" FOREIGN KEY ("work_order_id") REFERENCES "work_order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dvir_item" ADD CONSTRAINT "dvir_item_dvir_report_id_fkey" FOREIGN KEY ("dvir_report_id") REFERENCES "dvir_report"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ผล/ข้อมูลตรวจแก้ไม่ได้ · ผูกใบสั่งซ่อม/เหตุผลอนุญาตออกรถ เขียนได้ครั้งเดียว (ประวัติ)
CREATE OR REPLACE FUNCTION tms_dvir_report_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.client_event_id <> OLD.client_event_id
     OR NEW.vehicle_id <> OLD.vehicle_id OR NEW.driver_id <> OLD.driver_id
     OR NEW.driver_device_id IS DISTINCT FROM OLD.driver_device_id
     OR NEW.trip_id IS DISTINCT FROM OLD.trip_id
     OR NEW.inspection_type <> OLD.inspection_type OR NEW.inspected_at <> OLD.inspected_at
     OR NEW.odometer_km <> OLD.odometer_km OR NEW.odometer_flag IS DISTINCT FROM OLD.odometer_flag
     OR NEW.lat IS DISTINCT FROM OLD.lat OR NEW.lng IS DISTINCT FROM OLD.lng
     OR NEW.result <> OLD.result OR NEW.defect_count <> OLD.defect_count
     OR NEW.critical_defect_count <> OLD.critical_defect_count
     -- ลายเซ็นจากแอปที่มาทีหลัง: ผูกได้ครั้งเดียว (ว่าง → ค่า) และ clientDocumentId ล้างได้อย่างเดียว
     OR (OLD.signature_document_id IS NOT NULL AND NEW.signature_document_id IS DISTINCT FROM OLD.signature_document_id)
     OR (NEW.signature_client_document_id IS NOT NULL AND NEW.signature_client_document_id IS DISTINCT FROM OLD.signature_client_document_id)
     OR NEW.template_version <> OLD.template_version OR NEW.recorded_via <> OLD.recorded_via THEN
    RAISE EXCEPTION 'dvir_report % inspection data is immutable', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.work_order_id IS NOT NULL AND NEW.work_order_id IS DISTINCT FROM OLD.work_order_id THEN
    RAISE EXCEPTION 'dvir_report % work order link is immutable', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.override_reason IS NOT NULL AND (NEW.override_reason IS DISTINCT FROM OLD.override_reason
     OR NEW.overridden_by IS DISTINCT FROM OLD.overridden_by OR NEW.overridden_at IS DISTINCT FROM OLD.overridden_at) THEN
    RAISE EXCEPTION 'dvir_report % override is immutable', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER dvir_report_guard BEFORE UPDATE ON "dvir_report"
  FOR EACH ROW EXECUTE FUNCTION tms_dvir_report_guard();

-- ข้อตรวจแก้ไม่ได้ ยกเว้นผูกรูปที่มาทีหลัง (แอป offline — ไฟล์ส่งหลังใบเสมอ docs/01 §5.5): ย้ายจาก pending → photo_document_ids
CREATE OR REPLACE FUNCTION tms_dvir_item_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.dvir_report_id <> OLD.dvir_report_id
     OR NEW.sequence <> OLD.sequence OR NEW.item_code <> OLD.item_code
     OR NEW.label_snapshot <> OLD.label_snapshot OR NEW.is_critical <> OLD.is_critical
     OR NEW.status <> OLD.status OR NEW.note IS DISTINCT FROM OLD.note
     OR NEW.work_order_line_id IS DISTINCT FROM OLD.work_order_line_id
     OR NOT (OLD.photo_document_ids <@ NEW.photo_document_ids)
     OR NOT (NEW.pending_client_document_ids <@ OLD.pending_client_document_ids) THEN
    RAISE EXCEPTION 'dvir_item is immutable (photos can only be attached)' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER dvir_item_guard BEFORE UPDATE ON "dvir_item"
  FOR EACH ROW EXECUTE FUNCTION tms_dvir_item_guard();

ALTER TABLE "dvir_report" ADD CONSTRAINT "dvir_report_result_chk"
  CHECK ("result" IN ('PASS', 'PASS_WITH_DEFECTS', 'FAIL'));
ALTER TABLE "dvir_report" ADD CONSTRAINT "dvir_report_type_chk"
  CHECK ("inspection_type" IN ('PRE_TRIP', 'POST_TRIP'));
ALTER TABLE "dvir_report" ADD CONSTRAINT "dvir_report_via_chk"
  CHECK ("recorded_via" IN ('APP', 'WEB'));
ALTER TABLE "dvir_report" ADD CONSTRAINT "dvir_report_odometer_chk" CHECK ("odometer_km" >= 0);
ALTER TABLE "dvir_report" ADD CONSTRAINT "dvir_report_odometer_flag_chk"
  CHECK ("odometer_flag" IS NULL OR "odometer_flag" IN ('BACKWARDS', 'AFTER_LATER'));
ALTER TABLE "dvir_report" ADD CONSTRAINT "dvir_report_attachments_chk" CHECK ("attachments_pending" >= 0);
ALTER TABLE "dvir_item" ADD CONSTRAINT "dvir_item_status_chk" CHECK ("status" IN ('PASS', 'FAIL', 'NA'));

-- docs/01 §3.9 "เพิ่ม `vehicle.odometer_source` ค่า `DVIR`"
ALTER TABLE "vehicle" DROP CONSTRAINT "vehicle_odometer_source";
ALTER TABLE "vehicle" ADD CONSTRAINT "vehicle_odometer_source" CHECK ("odometer_source" IS NULL OR "odometer_source" IN ('MANUAL', 'TRIP', 'GPS', 'FUEL_LOG', 'WORK_ORDER', 'DVIR'));

-- ไม่มี hard delete
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_app') THEN
    EXECUTE 'REVOKE DELETE, TRUNCATE ON dvir_report FROM tms_app';
    EXECUTE 'REVOKE DELETE, TRUNCATE ON dvir_item FROM tms_app';
  END IF;
END $$;

SELECT tms_enable_tenant_rls('dvir_report');
SELECT tms_enable_tenant_rls('dvir_item');
