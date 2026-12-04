-- P2D-ST6-T04 (ส่วน server) / P2D-ST6-T05 หน้าติดตามรถ — ตาราง vehicle_position มีแล้ว (0004 + RLS + retention 0108)
-- ใช้ตารางนี้แทน `driver_location` ที่ backlog เสนอ (DR-26) — ฟิลด์ตรง spec/04 §1 §4 `VehiclePosition` และ docs/01 T-18

-- เส้นวิ่งจริงต่อเที่ยว (GET /v1/trips/{id}/positions) + ตำแหน่งล่าสุดต่อเที่ยว (GET /v1/tracking/vehicles)
CREATE INDEX "vehicle_position_tenant_id_trip_id_occurred_at_idx" ON "vehicle_position"("tenant_id", "trip_id", "occurred_at");

-- กันจุดซ้ำจากคิวออฟไลน์ของแอป (ส่งซ้ำ = duplicate ไม่เพิ่มแถว) — เฉพาะแหล่ง driver_app (แหล่งอื่นยังไม่มีตัวป้อน)
CREATE UNIQUE INDEX "vehicle_position_driver_app_dedupe_key" ON "vehicle_position"("tenant_id", "vehicle_id", "source", "occurred_at") WHERE "source" = 'driver_app';
