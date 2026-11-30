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
} as const;

export type MessageKey = keyof typeof th;
