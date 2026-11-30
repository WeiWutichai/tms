/**
 * ข้อความภาษาไทยของแอปคนขับ — ข้อความที่ผู้ใช้เห็นต้องอยู่ที่นี่เท่านั้น (scripts/lint-i18n.mjs ตรวจ)
 * คำตามต้นแบบ design/prototype/TMS Driver App.dc.html · ภาษาอื่นไม่บังคับ (D-11)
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
} as const;

export type MessageKey = keyof typeof th;
