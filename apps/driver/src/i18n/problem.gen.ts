// สร้างอัตโนมัติโดย scripts/build-i18n.mjs — อย่าแก้มือ (แหล่งเดียวคือ apps/web/src/i18n/th.ts — แก้ที่เว็บแล้วรัน pnpm --filter @tms/driver i18n:build)
/** ข้อความ error ของ API (`problem.<code>`) — key เดียวกับเว็บ */
export const PROBLEM_TH = {
  'problem.import_has_errors': 'ไฟล์มีแถวที่ตรวจไม่ผ่าน — แก้ไฟล์หรือเลือกนำเข้าเฉพาะแถวที่ผ่าน',
  'problem.import_expired': 'ผลตรวจไฟล์หมดอายุแล้ว (24 ชั่วโมง) อัปโหลดไฟล์ใหม่',
  'problem.mfa_expired': 'หมดเวลายืนยันตัวตน เข้าสู่ระบบใหม่อีกครั้ง',
  'problem.invalid_otp': 'รหัสยืนยันไม่ถูกต้องหรือหมดอายุ',
  'problem.mfa_required': 'กรอกรหัสยืนยันตัวตน 2 ชั้นจากแอป Authenticator',
  'problem.mfa_enrollment_required': 'บัญชีนี้ต้องตั้งการยืนยันตัวตน 2 ชั้นก่อนเข้าใช้งาน',
  'problem.step_up_required': 'ยืนยันตัวตน 2 ชั้นอีกครั้งก่อนทำรายการนี้',
  'problem.two_factor_enrolment_required': 'บัญชีนี้ต้องตั้งการยืนยันตัวตน 2 ชั้นก่อนใช้งาน',
  'problem.bank_change_requires_user':
    'แก้หรือดูบัญชีธนาคารผู้รับเหมาผ่าน API key ไม่ได้ ต้องให้ผู้ใช้ทำในระบบ',
  'problem.two_factor_not_enabled': 'ยังไม่ได้ตั้งการยืนยันตัวตน 2 ชั้น',
  'problem.invalid_credentials': 'อีเมลหรือรหัสผ่านไม่ถูกต้อง',
  'problem.account_locked': 'ใส่รหัสผ่านผิดหลายครั้ง ลองใหม่อีกครั้งใน 15 นาที',
  'problem.invalid_grant': 'การเข้าสู่ระบบหมดเวลา ลองใหม่อีกครั้ง',
  'problem.tenant_selection_required': 'อีเมลนี้เป็นสมาชิกหลายบริษัท เลือกบริษัทที่ต้องการเข้า',
  'problem.webhook_not_retryable': 'ส่งซ้ำรายการนี้ไม่ได้ (event ทดสอบ) ใช้ "ส่ง event ทดสอบ" แทน',
  'problem.webhook_event_expired': 'event เกิน 30 วันแล้ว ส่งซ้ำไม่ได้',
  'problem.webhook_event_not_subscribed': 'endpoint นี้ไม่ได้สมัคร event ชนิดนี้',
  'problem.payload_too_large': 'ไฟล์หรือข้อมูลมีขนาดใหญ่เกินกำหนด',
  'problem.rate_limited': 'เรียกถี่เกินไป',
  'problem.bot_check_failed': 'ยืนยันว่าไม่ใช่บอทไม่สำเร็จ กรุณาลองใหม่อีกครั้ง',
  'problem.service_busy': 'ระบบกำลังมีผู้ใช้งานมาก กรุณาลองใหม่อีกครั้ง',
  'problem.invitation_invalid':
    'ลิงก์คำเชิญไม่ถูกต้อง หมดอายุ หรือใช้ไปแล้ว ขอให้ผู้ดูแลส่งคำเชิญใหม่',
  'problem.already_member': 'อีเมลนี้เป็นสมาชิกของบริษัทแล้ว',
  'problem.account_exists': 'อีเมลนี้มีบัญชีแล้ว เข้าสู่ระบบเพื่อเพิ่มบริษัทใหม่',
  'problem.switch_password_required':
    'บริษัทนี้ใช้รหัสผ่านต่างจากบริษัทปัจจุบัน เข้าสู่ระบบด้วยรหัสผ่านของบริษัทนั้น',
  'problem.switch_login_required':
    'บริษัทนี้ต้องตั้งการยืนยันตัวตน 2 ชั้นก่อน เข้าสู่ระบบด้วยรหัสผ่านเพื่อตั้งค่า',
  'problem.signup_in_progress': 'อีเมลนี้กำลังสมัครอยู่ เข้าสู่ระบบเพื่อทำต่อจากขั้นที่ค้างไว้',
  'problem.signup_incomplete': 'การสมัครยังไม่เสร็จ ทำต่อจากขั้นที่ค้างไว้',
  'problem.signup_session_invalid': 'ไม่พบการสมัครนี้หรือหมดอายุแล้ว เริ่มสมัครใหม่',
  'problem.otp_invalid': 'รหัสไม่ถูกต้อง',
  'problem.otp_expired': 'รหัสหมดอายุแล้ว กดขอรหัสใหม่',
  'problem.otp_locked': 'ใส่รหัสผิดครบ 5 ครั้ง ลองใหม่ภายหลัง',
  'problem.otp_resend_too_soon': 'ขอรหัสใหม่ได้หลังครบ 60 วินาที',
  'problem.driver_not_registered': 'เบอร์นี้ยังไม่ได้ลงทะเบียน ติดต่อฝ่ายจัดรถของบริษัท',
  'problem.driver_app_not_enabled': 'บริษัทยังไม่ได้เปิดใช้แอปคนขับ ติดต่อฝ่ายจัดรถของบริษัท',
  'problem.driver_tenant_unavailable':
    'ตอนนี้ใช้แอปคนขับกับบริษัทนี้ไม่ได้ ติดต่อฝ่ายจัดรถของบริษัท',
  'problem.driver_carrier_use_link':
    'คนขับรถร่วมใช้ลิงก์งานที่ฝ่ายจัดรถส่งให้ ติดต่อฝ่ายจัดรถของบริษัท',
  'problem.driver_reauth_required': 'ต้องเข้าสู่ระบบอีกครั้ง',
  'problem.driver_login_code_invalid':
    'QR หรือรหัสนี้ใช้ไม่ได้ อาจหมดอายุหรือใช้ไปแล้ว ขอใหม่จากฝ่ายจัดรถ',
  'problem.driver_vehicle_change_unavailable':
    'ไม่มีงานวันนี้ที่เปลี่ยนรถได้ งานที่ปล่อยรถแล้วให้ฝ่ายจัดรถเปลี่ยนให้',
  'problem.company_exists': 'บริษัทนี้ใช้ TMS อยู่แล้ว ส่งคำขอเข้าร่วมบริษัทหรือติดต่อเรา',
  'problem.signup_lookup_limit': 'ค้นหาเลขผู้เสียภาษีครบจำนวนครั้งแล้ว กรอกข้อมูลบริษัทเองได้',
  'problem.seat_limit_reached': 'จำนวนผู้ใช้ครบตามแพ็กเกจแล้ว',
  'problem.reset_link_invalid':
    'ลิงก์ตั้งรหัสผ่านไม่ถูกต้อง หมดอายุ หรือใช้ไปแล้ว ขอลิงก์ใหม่อีกครั้ง',
  'problem.feature_not_in_plan': 'แพ็กเกจปัจจุบันยังไม่มีฟีเจอร์นี้',
  'problem.routing_not_configured':
    'บริษัทมีหลายนิติบุคคลแต่ยังไม่ได้กำหนดนิติบุคคลออกบิล — ส่ง billingCompanyId (จาก GET /v1/companies) หรือตั้ง "ออกบิลในนาม" ที่ลูกค้า/ค่าตั้งต้นของบริษัท',
  'problem.company_unavailable': 'นิติบุคคลออกบิลไม่พบหรือปิดใช้อยู่',
  'problem.branch_unavailable': 'นิติบุคคลออกบิลยังไม่มีสาขาที่ออกเอกสาร',
  'problem.validation_failed': 'ข้อมูลไม่ถูกต้อง',
  'problem.duplicate': 'ข้อมูลซ้ำกับที่มีอยู่',
  'problem.precondition_failed': 'ข้อมูลถูกแก้ไขโดยผู้อื่นแล้ว กรุณาโหลดใหม่',
  'problem.invalid_state_transition': 'ทำรายการนี้ไม่ได้ในสถานะปัจจุบัน',
  'problem.unauthorized': 'ต้องเข้าสู่ระบบ',
  'problem.forbidden': 'ไม่มีสิทธิ์ทำรายการนี้',
  'problem.permission_denied': 'ไม่มีสิทธิ์ทำรายการนี้',
  'problem.not_found': 'ไม่พบข้อมูล',
  'problem.internal_error': 'ระบบขัดข้อง',
  'problem.next_plan_pending':
    'ลูกค้ารายนี้มีการเปลี่ยนแพ็กเกจที่รอมีผลรอบบิลถัดไปอยู่แล้ว — ให้ owner เป็นผู้เปลี่ยน',
  'problem.api_disabled_by_platform':
    'ผู้ให้บริการปิดการใช้งาน API ของบริษัทนี้ชั่วคราว กรุณาติดต่อผู้ให้บริการ',
  'problem.staff_deactivate_not_allowed': 'ปิดบัญชีตัวเองหรือผู้ดูแลสูงสุดคนสุดท้ายไม่ได้',
  'problem.tenant_read_only': 'บัญชีเป็นอ่านอย่างเดียว สร้างงานใหม่ไม่ได้ ดูและ export ได้',
  'problem.tenant_suspended': 'บัญชีบริษัทถูกระงับ ใช้ได้เฉพาะการชำระเงินและขอส่งออกข้อมูล',
  'problem.tenant_cancelled': 'บัญชีบริษัทถูกยกเลิก ขอส่งออกข้อมูลได้จนถึงวันครบระยะเก็บข้อมูล',
  'problem.no_subscription':
    'บริษัทนี้ยังไม่มีข้อมูลแพ็กเกจ (subscription) จึงตั้งวันใช้งานได้ถึงไม่ได้',
  'problem.tenant_service_expired':
    'การใช้งานระบบของบริษัทนี้สิ้นสุดแล้ว (เลยวันใช้งานได้ถึง) กรุณาติดต่อผู้ให้บริการ TMS เพื่อต่ออายุการใช้งาน',
  'problem.tenant_export_in_progress':
    'มีการส่งออกข้อมูลทั้งบริษัทที่กำลังทำอยู่ รอให้เสร็จก่อนแล้วสั่งใหม่',
  'problem.impersonation_read_only': 'กำลังเข้าใช้งานแทนแบบอ่านอย่างเดียว — แก้ไขข้อมูลไม่ได้',
  'problem.in_use': 'ลบไม่ได้ เพราะมีเอกสารหรือข้อมูลอื่นอ้างถึงแล้ว — ใช้ "ปิดใช้" แทน',
  'problem.in_use_active': 'ปิดใช้ไม่ได้ เพราะยังมีข้อมูลที่ใช้งานอยู่อ้างถึง',
  'problem.sample_data_not_allowed': 'ใส่ข้อมูลตัวอย่างได้เฉพาะช่วงทดลองใช้หรือใน sandbox',
  'problem.sample_data_loaded': 'มีข้อมูลตัวอย่างอยู่แล้ว — ล้างข้อมูลตัวอย่างก่อนจึงใส่ใหม่ได้',
  'problem.conflict': 'ข้อมูลขัดแย้งกับที่มีอยู่',
  'problem.concurrent_update': 'มีการแก้ไขข้อมูลเดียวกันพร้อมกัน กรุณาลองใหม่อีกครั้ง',
  'problem.secret_unreadable':
    'อ่านข้อมูลลับเดิมไม่ได้ (กุญแจเข้ารหัสเดิมถูกถอดออกแล้ว) — กรอกเลขใหม่แทน',
  'problem.vehicle_under_work_order':
    'รถคันนี้มีใบสั่งซ่อมที่ยังไม่ปิด — ปิดงานใบสั่งซ่อมแล้วระบบจะคืนสถานะรถให้เอง',
  'problem.alias_conflict':
    'รหัสหรือชื่อลูกค้าตามต้นทางนี้เคยจับคู่กับลูกค้ารายอื่นไว้แล้ว — ยืนยันการย้ายพร้อมเหตุผล',
  'problem.order_locked_for_update':
    'แก้ข้อมูลนี้ของใบสั่งขนส่งไม่ได้ในสถานะปัจจุบัน (วางแผน ออกรถ ปิดงาน หรือยกเลิกแล้ว)',
  'problem.order_source_change_pending':
    'ต้นทางแก้ใบสั่งขนส่งนี้หลังวางแผน — เลือกรับค่าต้นทางหรือใช้ค่า TMS ก่อนจัดลงเที่ยว',
  'problem.assignment_blocked':
    'รถหรือคนขับติดกฎห้ามจ่ายงาน — แก้เอกสารให้ครบ หรือให้ผู้จัดการยกเว้นพร้อมเหตุผล',
  'problem.assignment_warnings': 'เที่ยวนี้มีคำเตือนที่ยังไม่ได้ยืนยัน — ยืนยันพร้อมเหตุผลก่อน',
  'problem.order_on_trip': 'ใบสั่งขนส่งนี้มีใบส่งของอยู่ในเที่ยวรถ — ถอดออกจากเที่ยวก่อน',
  'problem.source_change_not_pending':
    'การเปลี่ยนแปลงจากต้นทางชุดนี้ถูกตัดสินไปแล้ว หรือมีชุดใหม่มาแทน — โหลดใหม่',
  'problem.order_locked_by_user': 'ใบสั่งขนส่งนี้กำลังถูกแก้ไขโดยผู้ใช้อื่น',
  'problem.edit_lock_user_required': 'การล็อกเพื่อแก้ไขใช้ได้เฉพาะผู้ใช้ในระบบ',
  'problem.order_lock_released': 'การแก้ไขของคุณถูกปลดล็อกโดยผู้อื่นแล้ว — โหลดใหม่ก่อนแก้ต่อ',
  'problem.stop_order_invalid':
    'ลำดับจุดไม่ถูกต้อง — จุดส่งของใบส่งของต้องอยู่หลังจุดรับของใบเดียวกัน',
  'problem.stop_not_ready': 'ปิดงานจุดก่อนหน้าก่อน',
  'problem.stop_already_closed': 'จุดนี้ถูกปิดแล้ว — ส่ง POD ของ DO นี้ได้',
  'problem.pod_exists': 'ส่ง POD ของใบส่งของนี้แล้ว',
  'problem.pod_event_ignored': 'ฝ่ายจัดรถไม่ใช้การปิดงานนี้ หลักฐานส่งจึงไม่ถูกบันทึก',
  'problem.stop_not_arrived': 'ยังไม่ได้บันทึกถึงจุดนี้',
  'problem.stop_skipped':
    'จุดนี้ไม่มีใบส่งของแล้ว (นัดส่งใหม่ไปเที่ยวอื่น) — ไม่ต้องบันทึกที่จุดนี้',
  'problem.offer_not_timed_out': 'รถร่วมรายนี้ยังอยู่ในเวลาตอบรับ — ส่งรายถัดไปได้เมื่อครบเวลา',
  'problem.carrier_change_not_allowed':
    'เปลี่ยนผู้รับเหมาได้เฉพาะเที่ยวที่รอรถร่วมตอบ หรือรถร่วมรับงานแล้วแต่ยังไม่ปล่อยรถ',
  'problem.pod_not_allowed': 'บันทึกหลักฐานส่งของใบส่งของนี้ไม่ได้ในสถานะปัจจุบัน',
  'problem.pod_incomplete': 'หลักฐานการส่ง (POD) ยังไม่ครบตามที่ลูกค้ากำหนด',
  'problem.key_revoked': 'API key ถูกเพิกถอนแล้ว',
  'problem.invalid_api_version': 'X-Api-Version ไม่ถูกต้อง (ต้องเป็นวันที่ YYYY-MM-DD)',
  'problem.key_expired': 'API key หมดอายุแล้ว',
  'problem.sandbox_only': 'ใช้ได้เฉพาะโหมด Sandbox (key tk_test_ หรือสลับเป็น Sandbox)',
  'problem.billing_sandbox_unavailable':
    'แพ็กเกจและค่าบริการ TMS ดูได้เฉพาะบริษัทจริง ไม่ใช่ Sandbox — ใช้ key tk_live_ หรือสลับกลับเป็นโหมดใช้งานจริง',
  'problem.sandbox_unsupported': 'ใช้ใน Sandbox ไม่ได้ (เชื่อมระบบภายนอกจริง)',
  'problem.plan_change_unavailable': 'เปลี่ยนแพ็กเกจเองไม่ได้ในขณะนี้ — ติดต่อผู้ให้บริการระบบ',
  'problem.subscription_cancel_pending': 'บริษัทขอยกเลิกเมื่อครบรอบไว้แล้ว — ยกเลิกการยกเลิกก่อน',
  'problem.ip_not_allowed': 'IP นี้ไม่ได้รับอนุญาตให้ใช้ API key นี้',
  'problem.saved_view_limit': 'บันทึกได้สูงสุด 50 มุมมองต่อหน้า',
  'problem.master_sync_not_supported': 'ระบบบัญชีนี้ดึงผังรหัสอัตโนมัติไม่ได้ นำเข้าจากไฟล์แทน',
  'problem.master_sync_failed': 'ดึงผังรหัสจากระบบบัญชีไม่สำเร็จ ตรวจการเชื่อมต่อแล้วลองใหม่',
  'problem.bad_request': 'คำขอไม่ถูกต้อง',
  'problem.method_not_allowed': 'ไม่รองรับวิธีเรียกนี้',
  'problem.idempotency_in_progress': 'คำขอเดียวกันกำลังประมวลผลอยู่',
  'problem.idempotency_mismatch': 'Idempotency-Key นี้เคยใช้กับข้อมูลอื่น',
  'problem.self_approval_forbidden':
    'ยืนยันหรือปฏิเสธรายการที่ตัวเองบันทึกไม่ได้ ต้องให้ผู้อื่นตรวจ',
  'problem.pdf_render_timeout': 'สร้าง PDF ไม่ทันเวลา กรุณาลองใหม่อีกครั้ง',
  'problem.role_grant_exceeds_own':
    'มอบบทบาทที่มีสิทธิ์มากกว่าสิทธิ์ของคุณไม่ได้ ให้เจ้าของบริษัทเป็นผู้กำหนด',
  'problem.role_self_change_forbidden': 'แก้บทบาทของตัวเองไม่ได้ ให้เจ้าของบริษัทเป็นผู้กำหนด',
  'problem.connector_limit_reached': 'จำนวนการเชื่อมระบบบัญชีครบตามแพ็กเกจแล้ว',
  'problem.connector_scope_taken': 'นิติบุคคลนี้เชื่อมระบบบัญชีอยู่แล้ว ยกเลิกการเชื่อมเดิมก่อน',
  'problem.tax_document_owned_by_erp':
    'นิติบุคคลนี้ให้ระบบบัญชีเป็นผู้ออกใบกำกับภาษี — TMS ออกได้เฉพาะใบแจ้งหนี้/ใบวางบิล',
  'problem.sor_locked':
    'เปลี่ยนเจ้าของเอกสารไม่ได้ เพราะมีเอกสารส่งหรือรอส่งเข้าระบบบัญชีแล้ว — ยกเลิกการเชื่อมแล้วตั้งใหม่',
  'problem.sor_not_chosen': 'เลือก "ใครออกเลขเอกสาร" ก่อนเปิดการส่งเอกสารเข้าระบบบัญชี',
  'problem.sor_fixed': 'ระบบบัญชีนี้เป็นผู้ออกเอกสารภาษีเสมอ เปลี่ยนไม่ได้',
  'problem.inbound_not_supported': 'ระบบบัญชีนี้ไม่รองรับการส่งข้อมูลเข้ามาทาง webhook',
  'problem.queue_action_not_allowed':
    'ทำรายการนี้กับคำสั่งนี้ไม่ได้ (จัดการไปแล้ว หรือไม่ใช่รายการที่ล้มเหลว หรือต้องทำในระบบบัญชีเอง)',
  'problem.connector_health_failed':
    'ทดสอบการเชื่อมต่อไม่ผ่าน ตรวจค่าตั้งและ credential แล้วลองใหม่',
  'problem.sandbox_test_required': 'ต้องทดสอบการเชื่อมต่อกับ sandbox ให้ผ่านก่อนเปิดใช้ production',
  'problem.webhook_limit_reached': 'จำนวน webhook endpoint ครบตามแพ็กเกจแล้ว',
  'problem.external_id_conflict': 'เลขอ้างอิงต้นทางนี้ถูกใช้กับใบสั่งขนส่งจากช่องทางอื่นแล้ว',
  'problem.order_not_ready_for_delivery':
    'ยังสร้างใบส่งของจากใบสั่งขนส่งนี้ไม่ได้ (ร่าง ยกเลิก วางแผนแล้ว หรือยังจับคู่ลูกค้า/สถานที่ไม่ครบ)',
  'problem.trip_has_loaded_orders':
    'ยกเลิกเที่ยวไม่ได้ — มีใบส่งของที่รับของขึ้นรถหรือส่งแล้ว (ปิดเที่ยวบางส่วนแล้วเปิดเที่ยวใหม่แทน)',
  'problem.offer_required': 'รถคันนี้เป็นรถร่วม — ต้องเสนองานให้รถร่วมก่อน แล้วจึงบันทึกการรับงาน',
  'problem.offer_closed': 'ข้อเสนองานนี้ปิดแล้ว (ตอบไปแล้วหรือถูกยกเลิก)',
  'problem.carrier_change_requires_cancel':
    'เปลี่ยนรถร่วมหรือสลับรถร่วม/รถบริษัทไม่ได้ — ยกเลิกการจ้างเดิมก่อน',
  'problem.trip_empty': 'เที่ยวนี้ยังไม่มีใบส่งของ',
  'problem.trip_stops_open':
    'ยังมีจุดแวะที่ยังไม่จบ — ปิดเที่ยวได้เมื่อทุกจุดส่งสำเร็จ/ไม่สำเร็จ/ข้าม',
  'problem.trip_costing_unavailable': 'ปิดต้นทุนเที่ยวถูกปิดใช้ชั่วคราวโดยผู้ดูแลระบบ',
  'problem.trip_cost_allocation_failed':
    'ปันต้นทุนเที่ยวลงใบส่งของไม่ลงตัว — ยังไม่ปิดต้นทุน กรุณาแจ้งผู้ดูแลระบบ',
  'problem.not_ready_to_bill': 'ใบส่งของนี้ยังไม่พร้อมวางบิล',
  'problem.do_already_drafted': 'ใบส่งของนี้อยู่ในใบแจ้งหนี้อื่นแล้ว',
  'problem.invoice_not_finalizable': 'ยังออกเอกสารใบแจ้งหนี้นี้ไม่ได้',
  'problem.invoice_already_billed': 'ใบแจ้งหนี้นี้อยู่ในใบวางบิลอื่นแล้ว',
  'problem.invoice_has_payments': 'ใบแจ้งหนี้นี้รับชำระแล้ว ยกเลิกไม่ได้ — กลับรายการรับชำระก่อน',
  'problem.invoice_on_billing_note':
    'ใบแจ้งหนี้นี้อยู่ในใบวางบิลที่ออกแล้ว ยกเลิกไม่ได้ — ยกเลิกใบวางบิลก่อน',
  'problem.invoice_sent_to_customer': 'ใบแจ้งหนี้นี้ส่งลูกค้าแล้ว ยกเลิกไม่ได้',
  'problem.document_email_no_recipient':
    'ลูกค้ายังไม่มีอีเมลผู้ติดต่อ — เพิ่มอีเมลในข้อมูลลูกค้า หรือดาวน์โหลด PDF แล้วส่งเอง',
  'problem.document_email_pending':
    'เอกสารนี้กำลังรอส่งถึงผู้รับเดิมอยู่ — รอสักครู่แล้วตรวจสถานะการส่ง',
  'problem.email_attachment_too_large': 'ไฟล์ใหญ่เกินกว่าจะส่งทางอีเมล — ดาวน์โหลด PDF แล้วส่งเอง',
  'problem.invoice_not_billable': 'ใบแจ้งหนี้นี้ยังไม่ออกหรือไม่มียอดค้าง ใส่ในใบวางบิลไม่ได้',
  'problem.invoice_self_finalize':
    'ผู้สร้างหรือผู้แก้ร่างใบแจ้งหนี้ ออกเอกสารใบนั้นเองไม่ได้ ต้องให้ผู้อื่นออก',
  'problem.invoice_pdf_template_changed':
    'แม่แบบเอกสารเปลี่ยนหลังวันออก สร้าง PDF ของใบนี้ใหม่ไม่ได้ — ติดต่อผู้ดูแลระบบ',
  'problem.invoice_not_payable': 'ใบแจ้งหนี้นี้รับชำระไม่ได้ในสถานะปัจจุบัน',
  'problem.payment_exceeds_outstanding': 'ยอดตัดหนี้เกินยอดคงค้าง',
  'problem.payment_difference_over_limit':
    'ยอดตัดจำหน่าย (ส่วนต่าง + ค่าธรรมเนียม + หัก ณ ที่จ่ายส่วนที่เกินจากที่คาด) เกินวงเงินที่ตั้งไว้ ต้องให้ผู้จัดการบันทึก',
  'problem.sandbox_finalize_disabled': 'โหมดทดสอบ (sandbox) ยังออกเลขใบแจ้งหนี้ไม่ได้',
  'problem.do_in_invoice':
    'ใบส่งของนี้อยู่ในใบแจ้งหนี้แล้ว — แก้ที่ใบแจ้งหนี้ หรือถอดออกจากร่างก่อน',
  'problem.do_released':
    'ใบส่งของนี้ส่งบัญชีแล้ว — แก้จุดแวะ/ยอดส่งจริงไม่ได้ ให้ฝ่ายวางบิลย้อนการส่งบัญชีก่อน',
  'problem.trip_costs_incomplete':
    'ต้นทุนเที่ยวยังไม่ครบ — ยืนยัน/ปฏิเสธค่าใช้จ่ายหน้างานที่รอ ตรวจค่าจ้างรถร่วม และรายได้ของใบส่งของ (ใช้ปันต้นทุน) ก่อนปิดต้นทุน',
  'problem.trip_cost_already_settled': 'บรรทัดต้นทุนนี้อยู่ในใบสำคัญจ่ายอื่นแล้ว — จ่ายซ้ำไม่ได้',
  'problem.erp_replace_self_approval':
    'ผู้ขอแทนที่เอกสารในระบบบัญชี (ผู้ออกใบใหม่ ผู้ยกเลิกใบเดิม หรือผู้สั่งส่งซ้ำ) อนุมัติเองไม่ได้ ต้องให้ผู้อนุมัติคนอื่น',
  'problem.settlement_self_approval':
    'ผู้เตรียมใบสำคัญจ่าย (สร้างใบ เพิ่มหรือนำรายการออก) อนุมัติใบนั้นไม่ได้ ต้องให้ผู้อนุมัติคนอื่น',
  'problem.settlement_self_payment':
    'ผู้อนุมัติใบสำคัญจ่าย บันทึกจ่ายใบนั้นเองไม่ได้ ต้องให้ผู้อื่นบันทึกจ่าย',
  'problem.settlement_carrier_type_missing':
    'ข้อมูลรถร่วมในใบสำคัญจ่ายไม่มีประเภท (บุคคลธรรมดา/นิติบุคคล) คำนวณหัก ณ ที่จ่ายไม่ได้ — ยกเลิกใบแล้วสร้างใหม่',
  'problem.settlement_empty': 'ใบสำคัญจ่ายยังไม่มีรายการเที่ยว อนุมัติไม่ได้',
  'problem.settlement_net_negative':
    'ยอดสุทธิ (หรือยอดจ่ายหลังหัก ณ ที่จ่าย) ติดลบ อนุมัติไม่ได้ — นำรายการหักส่วนเกินออกแล้วยกไปงวดถัดไป',
  'problem.settlement_disputed':
    'มีรายการโต้แย้งที่ยังไม่เคลียร์ อนุมัติไม่ได้ — ยืนยันยอดเดิมพร้อมเหตุผล หรือเรียกใบกลับมาแก้รายการ',
  'problem.settlement_line_resolved': 'บริษัทยืนยันยอดของรายการนี้แล้ว ตอบรายการนี้ไม่ได้อีก',
  'problem.settlement_review_required': 'ต้องส่งให้รถร่วมตรวจก่อนอนุมัติ (ตั้งค่าบริษัท)',
  'problem.trip_cost_not_payable':
    'เที่ยวหรือบรรทัดต้นทุนนี้ยังไม่อยู่ในคิวจ่ายของรถร่วมรายนี้ (ต้องปิดต้นทุนแล้ว หลักฐานส่งครบตามเงื่อนไข และเป็นของรถร่วมรายนี้)',
  'problem.trip_not_in_progress': 'บันทึกสถานะหน้างานได้เฉพาะเที่ยวที่ปล่อยรถแล้วและยังไม่จบ',
  'problem.stop_event_duplicate': 'clientEventId นี้ถูกใช้กับ event อื่นแล้ว',
  'problem.stop_event_not_flagged': 'เหตุการณ์นี้ไม่มีข้อขัดแย้งให้ตัดสิน',
  'problem.stop_event_already_resolved': 'เหตุการณ์นี้ถูกตัดสินไปแล้ว',
  'problem.delivery_order_on_trip': 'ใบส่งของนี้อยู่ในเที่ยวรถแล้ว — ถอดออกจากเที่ยวก่อน',
  'problem.channel_unavailable': 'ส่งทางช่องทางนี้ไม่ได้ตอนนี้ คัดลอกลิงก์ไปส่งเองได้',
  'problem.invalid_client': 'client_id หรือ client_secret ไม่ถูกต้อง',
  'problem.invalid_scope': 'ขอ scope ที่ API key นี้ไม่มี',
  'problem.basic_feature_locked':
    'ฟีเจอร์พื้นฐานต้องรวมอยู่ในทุกแพ็กเกจ — ตั้งเป็นซื้อเพิ่มหรือไม่มีไม่ได้',
  'problem.plan_version_immutable': 'เวอร์ชันนี้เผยแพร่แล้วแก้ไขไม่ได้ — สร้างเวอร์ชันใหม่แทน',
  'problem.plan_migration_notice_too_short':
    'เวอร์ชันใหม่ราคาสูงขึ้นหรือสิทธิ์ลดลง ต้องแจ้งลูกค้าล่วงหน้าตามจำนวนวันที่กำหนดก่อนย้าย',
  'problem.signup_join_limit': 'ส่งคำขอเข้าร่วมบริษัทครบจำนวนแล้ว ติดต่อเราหากต้องการความช่วยเหลือ',
} as const;

export type ProblemKey = keyof typeof PROBLEM_TH;

export const PROBLEM_EN: Partial<Record<ProblemKey, string>> = {
  'problem.invalid_credentials': 'Incorrect email or password',
  'problem.otp_expired': 'Code expired, request a new one',
};

export const PROBLEM_ZH: Partial<Record<ProblemKey, string>> = {
  'problem.invalid_credentials': '邮箱或密码错误',
  'problem.otp_expired': '验证码已过期,请重新获取',
};
