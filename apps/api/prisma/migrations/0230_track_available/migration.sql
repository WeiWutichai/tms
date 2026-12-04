-- P2D-ST6-T05 หน้าติดตามรถ (2D + 3D) มีโมดูลจริงแล้ว (PO 5 ธ.ค. 2569 — DR-28 ไม่ตัด) → เลิกป้าย "เร็ว ๆ นี้" ของ track (ตั้งใน 0229)
-- ธงแสดงผลอย่างเดียว — สิทธิ์แพ็กเกจ / billing ไม่เปลี่ยน · show_on_web คง false ([OPEN — PO] spec/12 §3) · ตารางแพลตฟอร์ม ไม่มี RLS
UPDATE "feature" SET coming_soon = false WHERE key = 'track';
