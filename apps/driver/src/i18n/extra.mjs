// คำแปล EN/中文 ที่พจนานุกรมต้นแบบ (design/prototype/i18n.js) และเว็บไม่มี — scripts/build-i18n.mjs ใช้ก่อนแหล่งอื่น
// ไม่บังคับครบ (D-11, DR-07): key ที่ไม่มีคำแปลแสดงเป็นไทย · ข้อความ dev (gallery.*) ไม่แปล
export const EXTRA = {
  // ค่าที่ไม่ขึ้นกับภาษา
  'login.phoneCc': { en: '+66', zh: '+66' },
  'login.phonePh': { en: '81 234 5678', zh: '81 234 5678' },
  'lang.th': { en: 'TH', zh: 'TH' },
  'lang.en': { en: 'EN', zh: 'EN' },
  'lang.zh': { en: '中文', zh: '中文' },
  // เว็บแปล 'กรอกข้อมูลให้ครบ' แบบมีหัวข้อรายการต่อท้าย (Complete the required fields:) — แอปใช้เป็นประโยคเดี่ยว
  'common.fillRequired': { en: 'Complete all required fields', zh: '请填写完整' },
  'login.phoneIncomplete': {
    en: 'Enter all 9 digits of the phone number',
    zh: '请输入完整的 9 位手机号码',
  },
  'badge.waiting': { en: 'Waiting', zh: '等待' },
  'badge.expiresIn': { en: 'Expires in {n} days', zh: '{n} 天后到期' },
};
