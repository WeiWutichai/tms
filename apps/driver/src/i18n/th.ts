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
  'login.otpSent': 'ส่งรหัส OTP แล้ว',
  // M1 ขั้นกรอกรหัส (lg.otpStep) — P2D-ST3-T02
  'login.otpTitle': 'กรอกรหัส OTP',
  'login.sentTo': 'ส่งรหัสไปที่ +66 {phone}',
  'login.otpLabel': 'รหัส OTP',
  'login.changePhone': 'เปลี่ยนเบอร์',
  'login.verify': 'ยืนยันรหัส',
  'login.otpIncomplete': 'กรอกรหัส 6 หลัก',
  'login.resend': 'ส่งรหัสอีกครั้ง',
  'login.otpResent': 'ส่งรหัสใหม่แล้ว',
  // ต้นแบบเขียน "ใส่ตัวเลขใดก็ได้ 6 หลัก" (คำอธิบายเดโม) — ของจริงแสดงเวลานับถอยหลังขอรหัสใหม่ (spec/04 §8 นับถอยหลัง 60 วิ)
  'login.resendIn': 'ขอรหัสใหม่ได้ใน {s} วินาที',
  'login.resendReady': 'ยังไม่ได้รับรหัส กดส่งรหัสอีกครั้ง',
  'login.attemptsLeft': 'ใส่ได้อีก {n} ครั้ง',
  'login.retryInMin': 'ลองใหม่ได้ในอีก {n} นาที',
  'login.retryInSec': 'ลองใหม่ได้ในอีก {n} วินาที',
  // spec/04 §8 ข้อ 8 (ต้นแบบไม่มี)
  'login.offline': 'ต้องเชื่อมต่ออินเทอร์เน็ตเพื่อเข้าสู่ระบบครั้งแรก',
  // เคยเข้าสู่ระบบในเครื่องนี้แล้ว — ข้อความทั่วไป (ประกอบจาก login.offline; ต้นแบบ/spec ไม่มี)
  'login.offlineAgain': 'ต้องเชื่อมต่ออินเทอร์เน็ตเพื่อเข้าสู่ระบบ',
  // M1 ขั้นเลือกบริษัท (lg.tenStep)
  'login.tenantTitle': 'เลือกบริษัท',
  'login.tenantSub': 'เบอร์นี้ผูกกับ {n} บริษัท เลือกบริษัทที่จะทำงานวันนี้',
  'login.tenantEmployee': 'คนขับประจำ',
  'login.tenantCarrier': 'รถร่วม · สังกัดผู้รับเหมา',
  'login.remember': 'จำเครื่องนี้ 30 วัน',
  'login.signIn': 'เข้าสู่ระบบ',

  // M10 สิทธิ์และ PDPA (is.perm)
  'perm.title': 'ตั้งค่าก่อนเริ่มงาน',
  'perm.intro': 'ตั้งค่าครั้งเดียวต่อเครื่อง เพื่อบันทึกเวลาถึงจุด ถ่ายรูปหลักฐาน และรับงานใหม่',
  'perm.section': 'สิทธิ์ของแอป',
  'perm.loc': 'ตำแหน่ง · จำเป็น',
  'perm.locDesc': 'บันทึกเวลาถึงจุดและเส้นทางระหว่างปฏิบัติงาน',
  'perm.cam': 'กล้อง · จำเป็น',
  'perm.camDesc': 'ถ่ายรูปสินค้า ใบส่งของ และใบเสร็จ',
  'perm.noti': 'การแจ้งเตือน',
  'perm.notiDesc': 'รับงานใหม่และข้อความจากฝ่ายจัดรถ',
  'perm.allow': 'อนุญาต',
  'perm.allowed': 'อนุญาตแล้ว',
  'perm.openSettings': 'เปิดในการตั้งค่า',
  'perm.pdpaSection': 'ความเป็นส่วนตัว (PDPA)',
  // DR-27 [OPEN — PO/ทนาย] "รับทราบ" หรือ "ยินยอม" — คงถ้อยคำต้นแบบไว้จนกว่า X-17 (แก้ที่นี่ไม่ต้องแก้โค้ด)
  'perm.pdpaAck':
    'ยินยอมให้บริษัทเก็บตำแหน่งระหว่างปฏิบัติงาน และรูปถ่ายหลักฐานการส่ง ตาม พ.ร.บ. คุ้มครองข้อมูลส่วนบุคคล',
  'perm.policy': 'อ่านนโยบายความเป็นส่วนตัว',
  'perm.start': 'เริ่มใช้งาน',
  // ต้นแบบ: "ต้องอนุญาตตำแหน่งก่อนเริ่มงาน" — DRV-243 ไม่ให้ตำแหน่งยังใช้แอปได้ จึงบังคับแค่ "ตอบ" (รูปแบบเดียวกับข้อความกล้องของต้นแบบ)
  'perm.needLoc': 'ตอบเรื่องสิทธิ์ตำแหน่งก่อน',
  'perm.needCam': 'ตอบเรื่องสิทธิ์กล้องก่อน',
  'perm.needPdpa': 'ยอมรับการเก็บข้อมูลก่อน',
  // ประกาศความเป็นส่วนตัว (DRV-241 แม่แบบของบริษัท) — ร่าง รอทนาย X-17
  'policy.title': 'นโยบายความเป็นส่วนตัว (ร่าง — รอทนาย)',
  'policy.body':
    '{company} เป็นผู้ควบคุมข้อมูล เก็บตำแหน่งเฉพาะช่วงปฏิบัติงาน รูปถ่ายหลักฐานการส่ง และข้อมูลใบขับขี่ เพื่อบริหารงานขนส่งตามสัญญาจ้าง ติดต่อเจ้าหน้าที่คุ้มครองข้อมูลส่วนบุคคลของบริษัทเพื่อขอดูหรือแก้ไขข้อมูล',
  'policy.company': 'บริษัท',
  'policy.close': 'ปิด',

  // M2 งานวันนี้ (is.home — P2D-ST3-T03)
  'home.title': 'งานวันนี้',
  'home.change': 'เปลี่ยน',
  'home.section': 'งานวันนี้',
  'home.sum': 'ส่งแล้ว {done}/{total}',
  'home.metaTime': 'นัด {time} น.',
  'home.metaStops': '{n} จุดส่ง',
  'home.metaKg': '{kg} กก.',
  'home.start': 'เริ่มงาน {no}',
  'home.continue': 'ทำงานต่อ {no}',
  // ไม่มีรถของงานวันนี้และไม่มีรถประจำ (ต้นแบบไม่มี — ประกอบ)
  'home.noVehicle': 'ยังไม่ได้จัดรถ',
  // S1 ไม่มีงานวันนี้ (hm.empty)
  'home.emptyTitle': 'ไม่มีงานวันนี้',
  'home.emptyDesc': 'ฝ่ายจัดรถจะแจ้งเตือนเมื่อมีงานใหม่เข้า',
  // S2 GPS ปิด (CO err ของต้นแบบ) — คำอธิบายตาม spec/04 DRV-251 (ต้นแบบ "ต้องเปิดตำแหน่งเพื่อเริ่มงาน…" ขัด DRV-243 ที่ยังใช้งานได้)
  'gps.title': 'GPS ปิดอยู่',
  'gps.desc': 'เปิด GPS เพื่อบันทึกการถึงจุดอัตโนมัติ',
  'gps.enable': 'เปิด GPS',
  // sheet เลือกรถวันนี้ (sheet kind 'veh') + ขั้นเหตุผล (docs/04 E2 M2 "เปลี่ยนได้ + เหตุผล" — ต้นแบบไม่มีขั้นนี้)
  'veh.title': 'เลือกรถวันนี้',
  'veh.sub': 'รถที่ฝ่ายจัดรถมอบหมายให้คุณ',
  'veh.default': 'รถประจำ',
  'veh.spare': 'รถสำรอง',
  'veh.use': 'ใช้รถคันนี้',
  'veh.reasonTitle': 'เหตุผลที่เปลี่ยนรถ',
  'veh.reasonSub': 'เปลี่ยนเป็น {plate}',
  'veh.changed': 'เปลี่ยนรถเป็น {plate}',
  'veh.needOnline': 'ต้องต่ออินเทอร์เน็ตเพื่อเปลี่ยนรถ',
  // งานถูกยกเลิก (spec/04 §9 ข้อ 8) — dialog เมื่อกดการ์ด
  'cancel.title': 'งานถูกยกเลิก',
  'cancel.body': '{no} ยกเลิกโดยฝ่ายจัดรถ',
  'cancel.ack': 'รับทราบ',

  // M3 รายละเอียดงาน (is.job — P2D-ST3-T03)
  'job.pickup': 'ต้นทาง',
  'job.delivery': 'ปลายทาง {n}',
  'job.nav': 'นำทาง',
  'job.call': 'โทร',
  'job.noPhone': 'ไม่มีเบอร์ผู้ติดต่อ',
  // บรรทัดตำแหน่งใต้หัวงาน (ต้นแบบ jb.geoL เป็นปุ่มจำลองตำแหน่ง — ของจริงแสดงระยะจริง)
  'job.geoIn': 'อยู่ในพื้นที่จุดหมาย',
  'job.geoOut': 'ห่างจุดหมาย {d}',
  'job.geoUnknown': 'ไม่ทราบตำแหน่ง',
  'job.geoNoSite': 'จุดหมายยังไม่มีพิกัด',
  'dist.km': '{v} กม.',
  'dist.m': '{v} ม.',
  'job.start': 'เริ่มงาน',
  'job.departPickup': 'ออกเดินทางไปต้นทาง',
  'job.depart': 'ออกเดินทาง',
  'job.arrivePickup': 'ถึงต้นทางแล้ว',
  'job.arriveDrop': 'ถึงจุดส่งแล้ว',
  'job.load': 'ขึ้นของ',
  'job.unload': 'ลงของ',
  'job.end': 'จบเที่ยว',
  // เที่ยว ASSIGNED (ยังไม่ปล่อยรถ) บันทึกหน้างานไม่ได้ (server DRIVER_WRITABLE_TRIP_STATUSES) — ประกอบ
  'job.waitDispatch': 'รอฝ่ายจัดรถปล่อยรถ',
  // บริษัทตั้ง allowArriveOutsideGeofence = false (P2D-ST2-T05) — ประกอบ
  'job.mustBeInside': 'ต้องอยู่ในพื้นที่จุดหมายก่อนบันทึกถึงจุด',
  'job.recordFailed': 'บันทึกในเครื่องนี้ไม่ได้ ติดต่อฝ่ายจัดรถ',
  'job.cancelledDesc': 'งานนี้ไม่ต้องทำต่อ',
  // DRV-070 งานถูกแก้ (ต้นแบบแจ้งทาง M18 — ระหว่างรอ M18 แสดงที่ callout ของ M3)
  'job.changedTitle': 'ฝ่ายจัดรถแก้ไขงานนี้',
  'job.changedDesc': 'ตรวจเวลา ที่อยู่ และรายการสินค้าอีกครั้ง',
  // ข้อความ toast ของการกระทำ (act() ของต้นแบบ)
  'act.start': 'เริ่มงาน {no}',
  'act.depart': 'ออกเดินทางไป {place}',
  'act.arrive': 'ถึง {place} {time} น.',
  'act.arriveOut': 'ถึง {place} {time} น. · นอกพื้นที่: {reason}',
  // sheet นอก geofence (sheet kind 'geo') — เหตุผลจาก reason master หมวด OVERRIDE (docs/04 E2 Geofence)
  'geo.title': 'คุณอยู่ห่างจุด {d} ยืนยันหรือไม่',
  'geo.titleNoGps': 'ไม่ทราบตำแหน่งของคุณ ยืนยันหรือไม่',
  'geo.sub': 'ระบบจะบันทึกพิกัดจริงพร้อมเหตุผลให้ฝ่ายจัดรถตรวจ',
  'geo.ok': 'ยืนยันถึงจุด',

  // จอที่ยังไม่เปิดในรุ่นนี้ (M17 / M18 / M12 / M14 / M16 / แท็บอื่น — งานถัดไปใน plan/14)
  'ph.load': 'ขึ้นของที่ต้นทาง',
  'ph.wait': 'ลงของ · {label}',
  'ph.body': 'ยังไม่เปิดใช้ในรุ่นนี้',

  // ส่วนกลาง: แถบหัว (AB — title ของปุ่ม) / P() เหตุผลเริ่มต้น / bottom sheet
  'common.back': 'ย้อนกลับ',
  'common.notifications': 'ข้อความ',
  'common.syncQueue': 'คิวส่งข้อมูล',
  'common.fillRequired': 'กรอกข้อมูลให้ครบ',
  'common.cancel': 'ยกเลิก',
  'common.ack': 'รับทราบ',
  'common.note': 'หมายเหตุ',
  'common.noteOptional': 'หมายเหตุ (ไม่บังคับ)',
  'common.pickReason': 'เลือกเหตุผล',
  'common.needNote': 'กรอกหมายเหตุ',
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
  'badge.cancelled': 'ยกเลิกโดยฝ่ายจัดรถ',
  'badge.changed': 'มีการแก้ไข',
  'badge.skipped': 'ข้ามจุด',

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
