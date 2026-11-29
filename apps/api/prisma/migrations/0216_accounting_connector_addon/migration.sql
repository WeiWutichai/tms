-- P1-ST5-T06 (QA MAJOR-1) connector โปรแกรมบัญชี cloud (FlowAccount / PEAK) = add-on เท่านั้น ตาม docs/02 §3.1
-- ("API connector — โปรแกรมบัญชี cloud" 2,000 บาท/เดือน/connector · tier ขั้นต่ำ Growth) — ตาราง tier docs/02 §2 ไม่รวมในแพ็กเกจใด
-- → ฟีเจอร์ใหม่ `conn_acct` (ชนิด limit): Starter `not_available` · Growth / Business / Enterprise `addon` (ซื้อเพิ่ม, รวม 0 ตัว)
-- add-on `accounting_connector` เปลี่ยนไปเพิ่ม `conn_acct` (เดิมเพิ่ม `conn` — ฟีเจอร์รวมของ connector ERP/โครงการเชื่อมต่อทั้งหมด คงเดิม)
-- เพิ่มเซลล์ให้ทุก plan version (รวมที่ publish แล้ว) ในฐานะเจ้าของตาราง — แบบเดียวกับ 0177 S4 (ยังไม่มีลูกค้าจริง — D-76 · PO 22 พ.ย. 2569)
INSERT INTO "feature" (key, category, name_th, name_en, type, unit, is_basic, sort_order, show_on_web) VALUES
  ('conn_acct', 'บัญชี', 'Connector โปรแกรมบัญชี cloud (FlowAccount / PEAK)', 'Cloud accounting connector (FlowAccount / PEAK)', 'limit', 'ตัว', false, 111, true)
ON CONFLICT (key) DO NOTHING;

INSERT INTO "plan_entitlement" (plan_version_id, feature_key, mode, "limit")
  SELECT id, 'conn_acct', CASE WHEN plan_code = 'start' THEN 'not_available' ELSE 'addon' END, NULL
    FROM plan_version
   WHERE NOT EXISTS (SELECT 1 FROM plan_entitlement e WHERE e.plan_version_id = plan_version.id AND e.feature_key = 'conn_acct');

-- trigger add_on_guard ล็อก feature ของ add-on (0208) — ปิดชั่วคราวเฉพาะในฐานะเจ้าของตาราง (ยังไม่มีลูกค้าจริง)
ALTER TABLE "add_on" DISABLE TRIGGER add_on_guard;
UPDATE "add_on" SET feature_key = 'conn_acct' WHERE code = 'accounting_connector';
ALTER TABLE "add_on" ENABLE TRIGGER add_on_guard;

