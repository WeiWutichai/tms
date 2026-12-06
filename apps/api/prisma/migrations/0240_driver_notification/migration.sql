-- P2D-ST6-T02 M18 ข้อความจากฝ่ายจัดรถ + P2D-ST2-T06 push (spec/04 §20 DRV-230/231/232 · docs/04 E2.2 Push)
-- ตารางใหม่ driver_notification (tenant_id + RLS) — push ส่งโดย worker จากคอลัมน์ push_* (outbox ในตารางเดียวกัน)
-- token ของเครื่องอยู่ที่ driver_device.push_token (มีแล้ว) · ไม่มีการลบจาก role แอป (DRV-232 เก็บ 180 วัน = OPEN — ยังไม่มี job ลบ)
-- ไม่มี backfill (ยังไม่มีบริษัทใช้งานจริง)

CREATE TYPE "DriverNotificationKind" AS ENUM ('NEW_JOB', 'TRIP_CHANGED', 'TRIP_CANCELLED', 'MESSAGE', 'EXPENSE_RESULT', 'DOC_EXPIRING');

CREATE TABLE "driver_notification" (
    "id" UUID NOT NULL,
    "seq" BIGSERIAL NOT NULL,
    "tenant_id" UUID NOT NULL,
    "driver_id" UUID NOT NULL,
    "kind" "DriverNotificationKind" NOT NULL,
    "trip_id" UUID,
    "vars" JSONB NOT NULL DEFAULT '{}',
    "body" VARCHAR(500),
    "sender_id" TEXT,
    "dedupe_key" TEXT,
    "delivered_at" TIMESTAMPTZ(6),
    "read_at" TIMESTAMPTZ(6),
    "push_status" TEXT NOT NULL DEFAULT 'NONE',
    "push_attempts" INTEGER NOT NULL DEFAULT 0,
    "push_run_at" TIMESTAMPTZ(6),
    "push_locked_until" TIMESTAMPTZ(6),
    "push_error" TEXT,
    "pushed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "driver_notification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "driver_notification_tenant_id_driver_id_created_at_seq_idx" ON "driver_notification"("tenant_id", "driver_id", "created_at", "seq");

-- CreateIndex
CREATE INDEX "driver_notification_tenant_id_trip_id_driver_id_created_at__idx" ON "driver_notification"("tenant_id", "trip_id", "driver_id", "created_at", "seq");

-- CreateIndex
CREATE INDEX "driver_notification_push_status_push_run_at_idx" ON "driver_notification"("push_status", "push_run_at");

-- CreateIndex
CREATE UNIQUE INDEX "driver_notification_tenant_id_dedupe_key_key" ON "driver_notification"("tenant_id", "dedupe_key");

-- AddForeignKey
ALTER TABLE "driver_notification" ADD CONSTRAINT "driver_notification_driver_id_fkey" FOREIGN KEY ("driver_id") REFERENCES "driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_notification" ADD CONSTRAINT "driver_notification_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "driver_notification" ADD CONSTRAINT "driver_notification_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "driver_notification" ADD CONSTRAINT "driver_notification_push_status_check"
  CHECK ("push_status" IN ('NONE', 'QUEUED', 'SENDING', 'SENT', 'SKIPPED', 'FAILED'));
ALTER TABLE "driver_notification" ADD CONSTRAINT "driver_notification_body_check"
  CHECK ("kind" <> 'MESSAGE' OR ("body" IS NOT NULL AND length(btrim("body")) > 0));

-- ไม่มีการลบ (DRV-232)
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_app') THEN
    EXECUTE 'REVOKE DELETE, TRUNCATE ON driver_notification FROM tms_app';
  END IF;
END $$;

SELECT tms_enable_tenant_rls('driver_notification');
