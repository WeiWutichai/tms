-- P2D-ST2-T03 Sync batch + POD ของแอปคนขับ (docs/01 §3.9 `stop_event`, §5.5 `POST /driver/events` · docs/04 E1, E2.2, E2 Geofence)
-- · stop_event: คนขับ/เครื่อง/เวอร์ชันแอป/ระยะ geofence (docs/01 §3.9) + device_clock_offset_ms (นอก docs → DR-26 [OPEN — PO])
-- · ชนิด event DELAY / NOTE (docs/01 §3.9) = ข้อมูลประกอบ ไม่ขับสถานะจุด
-- · vehicle_odometer_reading: เลขไมล์ปิดเที่ยวจากแอป (DR-25 [OPEN — PO]) — idempotent ด้วย client_event_id
-- · driver_sync_stat: ตัวนับผล sync ต่อบริษัท×วัน (เกณฑ์ (ข) — ตารางนอก docs → DR-26 [OPEN — PO])
-- ค่าใหม่ของ enum ใช้ใน transaction เดียวกันไม่ได้ → CHECK เทียบแบบข้อความ (::text) เหมือน 0164

-- AlterEnum
ALTER TYPE "stop_event_type" ADD VALUE IF NOT EXISTS 'DELAY';
ALTER TYPE "stop_event_type" ADD VALUE IF NOT EXISTS 'NOTE';

-- AlterTable
ALTER TABLE "stop_event" ADD COLUMN     "app_version" VARCHAR(40),
ADD COLUMN     "device_clock_offset_ms" BIGINT,
ADD COLUMN     "driver_device_id" UUID,
ADD COLUMN     "driver_id" UUID,
ADD COLUMN     "geofence_distance_m" DECIMAL(10,1);

ALTER TABLE "stop_event" DROP CONSTRAINT "stop_event_outcome";
ALTER TABLE "stop_event" ADD CONSTRAINT "stop_event_outcome" CHECK (
  ("type"::text = 'COMPLETE' AND "outcome" IS NOT NULL AND "outcome" IN ('DELIVERED', 'PARTIAL', 'FAILED', 'UNDELIVERED_RETAIN'))
  OR ("type"::text = 'FAIL' AND ("outcome" IS NULL OR "outcome" IN ('FAILED', 'UNDELIVERED_RETAIN')))
  OR ("type"::text IN ('ARRIVE', 'DEPART', 'LOADED', 'DELAY', 'NOTE') AND "outcome" IS NULL));
-- แอปคนขับ (source APP) ต้องรู้ว่าใครกดจากเครื่องไหน · ช่องของแอปใช้กับ source APP เท่านั้น
ALTER TABLE "stop_event" ADD CONSTRAINT "stop_event_app_driver" CHECK (
  ("source" = 'APP') = ("driver_id" IS NOT NULL AND "driver_device_id" IS NOT NULL));
ALTER TABLE "stop_event" ADD CONSTRAINT "stop_event_geofence_distance_nonneg" CHECK (
  "geofence_distance_m" IS NULL OR "geofence_distance_m" >= 0);

-- AlterTable
ALTER TABLE "vehicle_odometer_reading" ADD COLUMN     "client_event_id" UUID,
ADD COLUMN     "photo_document_id" UUID,
ADD COLUMN     "trip_id" UUID;

-- CreateTable
CREATE TABLE "driver_sync_stat" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "day" DATE NOT NULL,
    "batches" INTEGER NOT NULL DEFAULT 0,
    "applied" INTEGER NOT NULL DEFAULT 0,
    "duplicate" INTEGER NOT NULL DEFAULT 0,
    "conflict" INTEGER NOT NULL DEFAULT 0,
    "rejected" INTEGER NOT NULL DEFAULT 0,
    "total_ms" BIGINT NOT NULL DEFAULT 0,
    "max_ms" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "driver_sync_stat_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "driver_sync_stat_counts_chk" CHECK (
      "batches" >= 0 AND "applied" >= 0 AND "duplicate" >= 0 AND "conflict" >= 0 AND "rejected" >= 0
      AND "total_ms" >= 0 AND "max_ms" >= 0)
);

-- CreateIndex
CREATE UNIQUE INDEX "driver_sync_stat_tenant_id_day_key" ON "driver_sync_stat"("tenant_id", "day");

-- CreateIndex
CREATE INDEX "stop_event_tenant_id_driver_id_received_at_idx" ON "stop_event"("tenant_id", "driver_id", "received_at");

-- CreateIndex
CREATE INDEX "vehicle_odometer_reading_tenant_id_trip_id_idx" ON "vehicle_odometer_reading"("tenant_id", "trip_id");

-- CreateIndex
CREATE UNIQUE INDEX "vehicle_odometer_reading_tenant_id_client_event_id_key" ON "vehicle_odometer_reading"("tenant_id", "client_event_id");

-- AddForeignKey
ALTER TABLE "vehicle_odometer_reading" ADD CONSTRAINT "vehicle_odometer_reading_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trip"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stop_event" ADD CONSTRAINT "stop_event_driver_id_fkey" FOREIGN KEY ("driver_id") REFERENCES "driver"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stop_event" ADD CONSTRAINT "stop_event_driver_device_id_fkey" FOREIGN KEY ("driver_device_id") REFERENCES "driver_device"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

SELECT tms_enable_tenant_rls('driver_sync_stat');
