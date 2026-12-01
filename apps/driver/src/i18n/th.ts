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

  // S5 เซสชันหมดอายุ (ต้นแบบ is.s_sess — alert kind 'sess')
  'sess.title': 'เซสชันหมดอายุ',
  'sess.body': 'เข้าสู่ระบบอีกครั้งเพื่อทำงานต่อ ข้อมูลที่บันทึกไว้ยังอยู่ในเครื่อง',
  'sess.login': 'เข้าสู่ระบบ',
  // บังคับอัปเดต (426 upgrade_required — ต้นแบบไม่มีจอนี้: [DECISION — lead 30 พ.ย. 2569] ใช้รูปแบบ alert ของ S5)
  'upgrade.title': 'ต้องอัปเดตแอป',
  'upgrade.body':
    'แอปเวอร์ชันนี้ใช้ต่อไม่ได้แล้ว อัปเดตแอปเพื่อทำงานต่อ ข้อมูลที่บันทึกไว้ยังอยู่ในเครื่อง',
  'upgrade.open': 'อัปเดตแอป',

  // problem+json → ข้อความไทย (code เดียวกับ apps/api/src/common/problem.ts — ข้อความเดียวกับเว็บ)
  'problem.generic': 'ทำรายการไม่สำเร็จ ลองใหม่อีกครั้ง',
  'problem.network': 'ยังไม่มีสัญญาณ จะส่งอัตโนมัติเมื่อกลับมาออนไลน์',
  'problem.server': 'เซิร์ฟเวอร์ไม่ตอบสนอง ลองใหม่อีกครั้ง',
  'problem.upgrade_required': 'แอปเวอร์ชันนี้ใช้ต่อไม่ได้แล้ว อัปเดตแอปเพื่อทำงานต่อ',
  'problem.unauthorized': 'ต้องเข้าสู่ระบบ',
  'problem.invalid_grant': 'การเข้าสู่ระบบหมดเวลา ลองใหม่อีกครั้ง',
  'problem.driver_reauth_required': 'ต้องยืนยันเบอร์โทรด้วย OTP อีกครั้ง',
  'problem.forbidden': 'ไม่มีสิทธิ์ทำรายการนี้',
  'problem.permission_denied': 'ไม่มีสิทธิ์ทำรายการนี้',
  'problem.not_found': 'ไม่พบข้อมูล',
  'problem.validation_failed': 'ข้อมูลไม่ถูกต้อง',
  'problem.rate_limited': 'เรียกถี่เกินไป',
  'problem.service_busy': 'ระบบกำลังมีผู้ใช้งานมาก กรุณาลองใหม่อีกครั้ง',
  'problem.otp_invalid': 'รหัสไม่ถูกต้อง',
  'problem.otp_expired': 'รหัสหมดอายุแล้ว กดขอรหัสใหม่',
  'problem.otp_locked': 'ใส่รหัสผิดครบ 5 ครั้ง ลองใหม่ภายหลัง',
  'problem.otp_resend_too_soon': 'ขอรหัสใหม่ได้หลังครบ 60 วินาที',
  'problem.invalid_otp': 'รหัสยืนยันไม่ถูกต้องหรือหมดอายุ',
  'problem.driver_not_registered': 'เบอร์นี้ยังไม่ได้ลงทะเบียน ติดต่อฝ่ายจัดรถของบริษัท',
  'problem.driver_app_not_enabled': 'บริษัทยังไม่ได้เปิดใช้แอปคนขับ ติดต่อฝ่ายจัดรถของบริษัท',
  'problem.driver_tenant_unavailable':
    'ตอนนี้ใช้แอปคนขับกับบริษัทนี้ไม่ได้ ติดต่อฝ่ายจัดรถของบริษัท',
  'problem.driver_carrier_use_link':
    'คนขับรถร่วมใช้ลิงก์งานที่ฝ่ายจัดรถส่งให้ ติดต่อฝ่ายจัดรถของบริษัท',
  'problem.feature_not_in_plan': 'แพ็กเกจปัจจุบันยังไม่มีฟีเจอร์นี้',
  'problem.tenant_read_only': 'บัญชีเป็นอ่านอย่างเดียว สร้างงานใหม่ไม่ได้ ดูและ export ได้',
  'problem.tenant_service_expired':
    'การใช้งานระบบของบริษัทนี้สิ้นสุดแล้ว (เลยวันใช้งานได้ถึง) กรุณาติดต่อผู้ให้บริการ TMS เพื่อต่ออายุการใช้งาน',
  'problem.driver_vehicle_change_unavailable':
    'ไม่มีงานวันนี้ที่เปลี่ยนรถได้ งานที่ปล่อยรถแล้วให้ฝ่ายจัดรถเปลี่ยนให้',
  'problem.driver_event_expired':
    'รายการนี้ค้างในเครื่องนานเกินกว่าที่ระบบรับได้ — แจ้งฝ่ายจัดรถให้บันทึกแทน',
  'problem.trip_not_in_progress': 'บันทึกสถานะหน้างานได้เฉพาะเที่ยวที่ปล่อยรถแล้วและยังไม่จบ',
  'problem.stop_event_duplicate': 'clientEventId นี้ถูกใช้กับ event อื่นแล้ว',
  'problem.pod_exists': 'ส่ง POD ของใบส่งของนี้แล้ว',
  'problem.invalid_state_transition': 'ทำรายการนี้ไม่ได้ในสถานะปัจจุบัน',
} as const;

export type MessageKey = keyof typeof th;
