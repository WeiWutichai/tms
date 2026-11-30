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

  // จอ gallery (dev เท่านั้น — ไม่อยู่ใน release) · ชื่อจอ/ตัวอย่างคัดจากต้นแบบ
  'gallery.title': 'ส่วนประกอบแอปคนขับ',
  'gallery.hdr': 'ภาพรวมส่วนประกอบพื้นฐาน แต่ละชิ้นกดต่อได้',
  'gallery.row.bars': 'แถบหัวและแถบล่าง',
  'gallery.row.content': 'เนื้อหา',
  'gallery.row.overlay': 'ชั้นซ้อน',
  'gallery.c.appBar': 'แถบหัว',
  'gallery.c.bottomBar': 'แถบปุ่มล่าง',
  'gallery.c.tabs': 'แท็บล่าง',
  'gallery.c.list': 'แถวรายการ',
  'gallery.c.callout': 'กล่องแจ้ง',
  'gallery.c.badge': 'ป้ายสถานะ',
  'gallery.c.seg': 'ตัวเลือกแบบแบ่งส่วน',
  'gallery.c.input': 'ช่องกรอก',
  'gallery.c.sheet': 'แผ่นเลือกด้านล่าง',
  'gallery.c.toast': 'ข้อความแจ้งชั่วคราว',
  'gallery.openSheet': 'เปิดแผ่นเลือก',
  'gallery.showToast': 'แสดงข้อความ',
  'gallery.demo.home': 'งานวันนี้',
  'gallery.demo.pod': 'ยืนยันการส่ง',
  'gallery.demo.accept': 'รับงาน',
  'gallery.demo.decline': 'ปฏิเสธ',
  'gallery.demo.reject': 'ยืนยันปฏิเสธ',
  'gallery.demo.rejectWhy': 'เลือกเหตุผล',
  'gallery.demo.resend': 'ส่งรหัสอีกครั้ง',
  'gallery.demo.docs': 'เอกสาร',
  'gallery.demo.settings': 'ตั้งค่า',
  'gallery.demo.license': 'ใบขับขี่ ท.2',
  'gallery.demo.licenseSub': 'เลขที่ 59004127 · หมด 28 พ.ย. 2569',
  'gallery.demo.perm': 'สิทธิ์ของแอป',
  'gallery.demo.gpsOff': 'GPS ปิดอยู่',
  'gallery.demo.gpsOffDesc': 'ต้องเปิดตำแหน่งเพื่อเริ่มงานและบันทึกเวลาถึงจุด',
  'gallery.demo.gpsOn': 'เปิด GPS',
  'gallery.demo.dvir': 'ยังไม่ได้ตรวจรถวันนี้',
  'gallery.demo.dvirDesc': 'ต้องตรวจก่อนเริ่มงานแรก ใช้เวลาประมาณ 3 นาที',
  'gallery.demo.dvirAct': 'ตรวจรถ',
  'gallery.demo.offline': 'ออฟไลน์',
  'gallery.demo.offlineDesc':
    'ข้อมูลบันทึกในเครื่องตามเวลาที่ทำจริง และจะส่งอัตโนมัติเมื่อมีสัญญาณ',
  'gallery.demo.ok': 'ปกติ',
  'gallery.demo.bad': 'ผิดปกติ',
  'gallery.demo.note': 'หมายเหตุ (บังคับ)',
  'gallery.demo.sheetTitle': 'เลือกรถวันนี้',
  'gallery.demo.sheetSub': 'รถที่ฝ่ายจัดรถมอบหมายให้คุณ',
  'gallery.demo.sheetOk': 'ใช้รถคันนี้',
  'gallery.demo.veh1': '70-1234 กทม.',
  'gallery.demo.veh1Sub': '10 ล้อ · รถประจำ',
  'gallery.demo.veh2': '81-3390 กทม.',
  'gallery.demo.veh2Sub': '10 ล้อ · รถสำรอง',
} as const;

export type MessageKey = keyof typeof th;
