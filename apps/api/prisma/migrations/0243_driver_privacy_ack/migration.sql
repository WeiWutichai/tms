-- spec/04 §21 M10 (DRV-241) หลักฐานว่าคนขับรับทราบประกาศความเป็นส่วนตัว — event `driver.privacy_acknowledged`
-- เพิ่มอย่างเดียว (append-only): trigger ปฏิเสธ UPDATE/DELETE ทุก role · เป็นบันทึก "รับทราบ" ไม่ใช่ความยินยอม (DRV-240)
-- acknowledged_at = เวลาเครื่อง (null = เครื่องไม่รู้เวลา — ไม่แต่งเวลา) · received_at = เวลา server

CREATE TABLE "driver_privacy_acknowledgement" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "driver_id" UUID NOT NULL,
    "driver_device_id" UUID NOT NULL,
    "client_ack_id" UUID NOT NULL,
    "notice_version" VARCHAR(32),
    "template_version" VARCHAR(40) NOT NULL,
    "notice_snapshot" JSONB,
    "current_version" VARCHAR(32) NOT NULL,
    "source" VARCHAR(10) NOT NULL,
    "locale" VARCHAR(5),
    "app_version" VARCHAR(40),
    "acknowledged_at" TIMESTAMPTZ(3),
    "received_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "driver_privacy_acknowledgement_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "driver_privacy_acknowledgement_source_chk" CHECK ("source" IN ('LIVE', 'STORED')),
    CONSTRAINT "driver_privacy_acknowledgement_snapshot_chk" CHECK ("notice_version" IS NOT NULL OR "notice_snapshot" IS NULL)
);

CREATE UNIQUE INDEX "driver_privacy_acknowledgement_tenant_id_driver_id_client_a_key" ON "driver_privacy_acknowledgement"("tenant_id", "driver_id", "client_ack_id");
CREATE INDEX "driver_privacy_acknowledgement_tenant_id_driver_id_received_idx" ON "driver_privacy_acknowledgement"("tenant_id", "driver_id", "received_at");

ALTER TABLE "driver_privacy_acknowledgement" ADD CONSTRAINT "driver_privacy_acknowledgement_driver_id_fkey" FOREIGN KEY ("driver_id") REFERENCES "driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "driver_privacy_acknowledgement" ADD CONSTRAINT "driver_privacy_acknowledgement_driver_device_id_fkey" FOREIGN KEY ("driver_device_id") REFERENCES "driver_device"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "driver_privacy_acknowledgement" ADD CONSTRAINT "driver_privacy_acknowledgement_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION tms_driver_privacy_ack_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'driver_privacy_acknowledgement is append-only' USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER driver_privacy_ack_append_only BEFORE UPDATE OR DELETE ON "driver_privacy_acknowledgement"
  FOR EACH ROW EXECUTE FUNCTION tms_driver_privacy_ack_append_only();

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_app') THEN
    EXECUTE 'REVOKE UPDATE, DELETE, TRUNCATE ON driver_privacy_acknowledgement FROM tms_app';
  END IF;
END $$;

SELECT tms_enable_tenant_rls('driver_privacy_acknowledgement');
