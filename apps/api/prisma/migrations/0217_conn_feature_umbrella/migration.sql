-- P1-ST5-T06 re-review M2: `conn` = ฟีเจอร์รวมของการเชื่อมต่อ (connector ERP / ระบบภายนอก — ใช้ร่วมกับ add-on connector) ไม่ใช่ "connector บัญชี" อีกต่อไป
-- → เปลี่ยนชื่อ + ไม่แสดงบนหน้าราคา/ตารางแพ็กเกจสาธารณะ (กันขัดกับแถว `conn_acct` "ซื้อเพิ่ม")
UPDATE "feature" SET name_th = 'การเชื่อมต่อระบบภายนอก (ใช้ร่วมกับ add-on connector)',
                     name_en = 'External system connections (used with connector add-ons)',
                     show_on_web = false
 WHERE key = 'conn';
