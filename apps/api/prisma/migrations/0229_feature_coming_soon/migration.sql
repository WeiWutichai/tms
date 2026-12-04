-- PLAN §11 ข้อ 2 (PO 4–5 ธ.ค. 2569): ฟีเจอร์ในตารางแพ็กเกจที่ยังไม่มีโมดูลจริง → แสดง "เร็ว ๆ นี้" (ไม่ซ่อนแถว)
-- ธงแสดงผลอย่างเดียว — สิทธิ์แพ็กเกจ (plan_entitlement) / billing ไม่เปลี่ยน · เปิดโมดูลจริงเมื่อไร = migration ตั้งกลับเป็น false
-- feature เป็นตารางแคตตาล็อกระดับแพลตฟอร์ม (ไม่มี tenant_id) — ไม่ต้อง RLS
ALTER TABLE "feature" ADD COLUMN "coming_soon" BOOLEAN NOT NULL DEFAULT false;

-- [DECISION — lead 5 ธ.ค. 2569, ย้อนได้] ตรวจโค้ด 5 ธ.ค. 2569 — ไม่มีหน้า/route/API ของโมดูลเหล่านี้:
--   portal     = Customer portal (docs/04 C = P2)
--   report_adv = ส่งรายงานตามเวลา อีเมล / LINE (docs/04 H "ตั้งเวลาส่งรายงาน" P1 — หน้ารายงานแสดง "จะเปิดใช้ในเฟสถัดไป")
--   track      = หน้าติดตามรถบนแผนที่ / GPS (P2D-ST6-T05 ขวางโดย X-16) · ซ่อนจากเว็บอยู่แล้ว (0187) — ป้ายเห็นใน Console
--   fleetx     = ยาง อะไหล่ ถังน้ำมัน (docs/04 = P2) · ซ่อนจากเว็บอยู่แล้ว
--   cf         = ฟิลด์เพิ่มเติม (D-48 หลังเฟส 1) · ซ่อนจากเว็บอยู่แล้ว
--   conn_acct  = Connector FlowAccount / PEAK — adapter มีแล้วแต่ tenant ยังเชื่อมต่อจริงไม่ได้จนกว่าทดสอบ sandbox (X-02)
UPDATE "feature" SET coming_soon = true WHERE key IN ('portal', 'report_adv', 'track', 'fleetx', 'cf', 'conn_acct');
