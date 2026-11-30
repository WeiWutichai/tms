/**
 * ข้อความภาษาไทยของแอปคนขับ (ภาษาหลัก — ทุก key ต้องมี) — ข้อความที่ผู้ใช้เห็นต้องอยู่ที่นี่เท่านั้น (scripts/lint-i18n.mjs ตรวจ)
 * คำตามต้นแบบ design/prototype/TMS Driver App.dc.html · EN/中文 สร้างด้วย scripts/build-i18n.mjs (ไม่บังคับครบ — D-11, DR-07)
 * ข้อความ error ของ API (`problem.*`) ไม่อยู่ที่นี่ — ใช้ key เดียวกับเว็บผ่าน problem.gen.ts
 * รูปแบบ: หนึ่งบรรทัดต่อ key `'key': 'ข้อความ',` (สคริปต์อ่านด้วย regex)
 */
export const th = {
  // M1 เข้าสู่ระบบ (is.login — ขั้นกรอกเบอร์)
  'app.brand': 'TMS · คนขับ',
  'login.title': 'เข้าสู่ระบบ',
  'login.sub': 'กรอกเบอร์โทรที่ลงทะเบียนกับบริษัท ระบบจะส่งรหัส 6 หลักทาง SMS',
  'login.phone': 'เบอร์โทรศัพท์มือถือ',
  'login.phoneCc': '+66',
  'login.phonePh': '81 234 5678',
  'login.phoneHint': 'ไม่ต้องใส่ 0 นำหน้า',
  'login.requestOtp': 'ขอรหัส OTP',
  'login.phoneIncomplete': 'กรอกเบอร์โทรให้ครบ 9 หลัก',

  // ส่วนกลาง: แถบหัว (AB — title ของปุ่ม) / P() เหตุผลเริ่มต้น / bottom sheet
  'common.back': 'ย้อนกลับ',
  'common.notifications': 'ข้อความ',
  'common.syncQueue': 'คิวส่งข้อมูล',
  'common.fillRequired': 'กรอกข้อมูลให้ครบ',
  'common.cancel': 'ยกเลิก',
  'sync.savedOffline': 'บันทึกแล้ว จะส่งเมื่อมีสัญญาณ',

  // แท็บล่าง (TABS)
  'tab.home': 'งาน',
  'tab.issue': 'แจ้งปัญหา',
  'tab.adv': 'เบิกเงิน',
  'tab.me': 'ของฉัน',

  // ภาษา (จอ M9 ของฉัน → ตั้งค่า)
  'me.lang': 'ภาษา',
  'lang.th': 'TH',
  'lang.en': 'EN',
  'lang.zh': '中文',

  // ป้ายสถานะ (BM)
  'badge.waitStart': 'รอเริ่ม',
  'badge.enRoute': 'กำลังไป',
  'badge.arrived': 'ถึงแล้ว',
  'badge.sent': 'ส่งแล้ว',
  'badge.failed': 'ส่งไม่สำเร็จ',
  'badge.partial': 'ส่งบางส่วน',
  'badge.waiting': 'รอ',
  'badge.loaded': 'ขึ้นของแล้ว',
  'badge.review': 'รอตรวจ',
  'badge.approved': 'อนุมัติ',
  'badge.rejected': 'ปฏิเสธ',
  'badge.paid': 'จ่ายแล้ว',
  'badge.awaitAccept': 'รอตอบรับ',
  'badge.queued': 'รอส่ง',
  'badge.sendFailed': 'ส่งไม่ได้',
  'badge.expiresIn': 'หมดใน {n} วัน',
  'badge.accepted': 'รับงานแล้ว',
  'badge.awaitReply': 'รอตอบ',

  // S5 เซสชันหมดอายุ (ต้นแบบ is.s_sess — alert kind 'sess')
  'sess.title': 'เซสชันหมดอายุ',
  'sess.body': 'เข้าสู่ระบบอีกครั้งเพื่อทำงานต่อ ข้อมูลที่บันทึกไว้ยังอยู่ในเครื่อง',
  'sess.login': 'เข้าสู่ระบบ',
  // บังคับอัปเดต (426 upgrade_required — ต้นแบบไม่มีจอนี้: [DECISION — lead 30 พ.ย. 2569] ใช้รูปแบบ alert ของ S5)
  'upgrade.title': 'ต้องอัปเดตแอป',
  'upgrade.body':
    'แอปเวอร์ชันนี้ใช้ต่อไม่ได้แล้ว อัปเดตแอปเพื่อทำงานต่อ ข้อมูลที่บันทึกไว้ยังอยู่ในเครื่อง',
  'upgrade.open': 'อัปเดตแอป',

  // error ของชั้น API ที่ไม่มีใน problem.* ของเว็บ (problem.gen.ts): err.generic/network/server = ข้อความกลางของแอป
  // err.<code> = code ฝั่ง API ของคนขับที่เว็บยังไม่มีข้อความ (src/api/errors.ts ดู problem.<code> ก่อน แล้วจึง err.<code>)
  'err.generic': 'ทำรายการไม่สำเร็จ ลองใหม่อีกครั้ง',
  'err.network': 'ยังไม่มีสัญญาณ จะส่งอัตโนมัติเมื่อกลับมาออนไลน์',
  'err.server': 'เซิร์ฟเวอร์ไม่ตอบสนอง ลองใหม่อีกครั้ง',
  'err.upgrade_required': 'แอปเวอร์ชันนี้ใช้ต่อไม่ได้แล้ว อัปเดตแอปเพื่อทำงานต่อ',
  'err.driver_reauth_required': 'ต้องยืนยันเบอร์โทรด้วย OTP อีกครั้ง',
  'err.driver_not_registered': 'เบอร์นี้ยังไม่ได้ลงทะเบียน ติดต่อฝ่ายจัดรถของบริษัท',
  'err.driver_app_not_enabled': 'บริษัทยังไม่ได้เปิดใช้แอปคนขับ ติดต่อฝ่ายจัดรถของบริษัท',
  'err.driver_tenant_unavailable': 'ตอนนี้ใช้แอปคนขับกับบริษัทนี้ไม่ได้ ติดต่อฝ่ายจัดรถของบริษัท',
  'err.driver_carrier_use_link':
    'คนขับรถร่วมใช้ลิงก์งานที่ฝ่ายจัดรถส่งให้ ติดต่อฝ่ายจัดรถของบริษัท',
  'err.driver_vehicle_change_unavailable':
    'ไม่มีงานวันนี้ที่เปลี่ยนรถได้ งานที่ปล่อยรถแล้วให้ฝ่ายจัดรถเปลี่ยนให้',
  'err.driver_event_expired':
    'รายการนี้ค้างในเครื่องนานเกินกว่าที่ระบบรับได้ — แจ้งฝ่ายจัดรถให้บันทึกแทน',
} as const;

export type MessageKey = keyof typeof th;
