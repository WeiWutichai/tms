-- P2 fleet-alerts follow-ups (lead 5 ธ.ค. 2569): DRV-243 "dispatcher เห็นป้าย 'คนขับปิดตำแหน่ง'"
-- แอปคนขับรายงานสถานะสิทธิ์/ระบบตำแหน่งของเครื่อง (`PUT /v1/driver/location-state`) → เก็บค่าล่าสุดต่อเครื่อง (driver_device มี tenant_id + RLS แล้ว)
-- ไม่มีตารางใหม่ · ไม่มี backfill (ยังไม่มีบริษัทใช้งานจริง)

CREATE TYPE "DriverLocationState" AS ENUM ('ON', 'PERMISSION_DENIED', 'SERVICE_OFF');

ALTER TABLE "driver_device" ADD COLUMN "location_state" "DriverLocationState",
ADD COLUMN "location_state_at" TIMESTAMPTZ(6),
ADD COLUMN "location_state_received_at" TIMESTAMPTZ(6);

-- spec/06 FLT-064 สรุปครบกำหนดซ่อมบำรุง (PM) รายวัน — สมุดเตือนต่อผู้รับต่อวัน (entity TENANT) ระดับ PM_DAILY
ALTER TABLE "expiry_reminder" DROP CONSTRAINT "expiry_reminder_level_chk";
ALTER TABLE "expiry_reminder" ADD CONSTRAINT "expiry_reminder_level_chk"
  CHECK ("level" IN ('D60', 'D30', 'D7', 'EXPIRED', 'DUE_IN_3', 'DUE_TODAY', 'OVERDUE_7', 'OVERDUE_30', 'UNBILLED', 'UNBILLED_DAILY', 'PM_DAILY'));
