// คำแปล EN/中文 ที่พจนานุกรมต้นแบบ (design/prototype/i18n.js) และเว็บไม่มี — scripts/build-i18n.mjs ใช้ก่อนแหล่งอื่น
// ไม่บังคับครบ (D-11, DR-07): key ที่ไม่มีคำแปลแสดงเป็นไทย · ข้อความจอ gallery (dev) อยู่ src/dev/i18n ไม่แปล
// ข้อที่พจนานุกรมมีหลายคำแปล / สอง key ได้คำแปลซ้ำ ต้องตัดสินที่นี่ (scripts/i18n-resolve.mjs ล้มถ้าไม่ตัดสิน — QA B2)
export const EXTRA = {
  // ค่าที่ไม่ขึ้นกับภาษา
  'login.phoneCc': { en: '+66', zh: '+66' },
  'login.phonePh': { en: '81 234 5678', zh: '81 234 5678' },
  'login.remember': { en: 'Remember this device', zh: '记住此设备' },
  // D-85 เข้าด้วย QR
  'qr.or': {
    en: 'Or use a QR from your dispatcher. No phone number needed.',
    zh: '或使用调度提供的二维码，无需手机号',
  },
  'qr.btn': { en: 'Scan QR', zh: '扫描二维码' },
  'qr.title': { en: 'Scan QR to sign in', zh: '扫码登录' },
  'qr.hint': {
    en: 'Place the QR on the dispatcher’s screen inside the frame',
    zh: '将调度屏幕上的二维码放入框内',
  },
  'qr.busy': { en: 'Signing in', zh: '正在登录' },
  'qr.useCode': { en: 'Cannot scan? Enter the 8-digit code', zh: '无法扫码？输入 8 位代码' },
  'qr.notOurs': { en: 'This is not a driver app QR', zh: '这不是司机应用二维码' },
  'qr.notOursDesc': { en: 'Ask your dispatcher for a sign-in QR', zh: '请向调度索取登录二维码' },
  'qr.newer': { en: 'This QR needs a newer app version', zh: '此二维码需要更新版本的应用' },
  'qr.newerDesc': { en: 'Update the app and try again', zh: '请更新应用后重试' },
  'qr.camDeniedDesc': {
    en: 'Allow the camera to scan, or enter the 8-digit code instead',
    zh: '请允许使用相机扫码，或改为输入 8 位代码',
  },
  'qr.codeTitle': { en: 'Enter the 8-digit code', zh: '输入 8 位代码' },
  'qr.codeLabel': { en: '8-digit sign-in code', zh: '8 位登录代码' },
  'qr.codeHint': {
    en: 'It is below the QR on the dispatcher’s screen. You can also call and ask for it.',
    zh: '代码在调度屏幕的二维码下方，也可以打电话询问',
  },
  'qr.codeIncomplete': { en: 'Enter all 8 digits', zh: '请输入完整的 8 位代码' },
  'logout.body': {
    en: 'You will need a QR or a phone OTP to sign in again',
    zh: '下次登录需要扫描二维码或手机验证码',
  },
  'sync.staleTitle': { en: 'No data sent for {h} hours', zh: '已 {h} 小时未发送数据' },
  'sync.staleDesc': { en: 'Please find a signal', zh: '请寻找信号' },
  'sync.offlineDisabled': {
    en: 'No internet. Your company requires a connection to accept or start jobs',
    zh: '无网络，公司要求联网后才能接受或开始任务',
  },
  'sync.offlineDisabledSub': {
    en: 'Reconnect and try again',
    zh: '请联网后重试',
  },
  'dvir.needCrit': {
    en: 'Check all critical items ({left} left)',
    zh: '请检查所有关键项（剩余 {left}）',
  },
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
  // ตัดสินตามบริบทของแอป (ป้ายสถานะ = คำคุณศัพท์/สถานะ ไม่ใช่คำสั่ง) — เลือกจากคำแปลที่พจนานุกรมต้นแบบมีเมื่อมี
  'tab.issue': { en: 'Report issue' },
  // M17 ชนิดรายการในคิว (P2D-ST3-T04) — พจนานุกรมมี 2 คำแปล
  'queue.kind.issue': { en: 'Report issue' },
  'badge.failed': { en: 'Delivery failed', zh: '送货失败' }, // ส่งของไม่สำเร็จ (จุดส่ง)
  'badge.sendFailed': { en: 'Send failed', zh: '发送失败' }, // ส่งข้อมูลในคิวไม่ได้
  'badge.approved': { en: 'Approved', zh: '已批准' },
  'badge.rejected': { en: 'Rejected', zh: '已拒绝' },
  'badge.paid': { en: 'Paid', zh: '已支付' },
  'badge.queued': { en: 'Queued', zh: '待发送' },
  'badge.awaitAccept': { en: 'Awaiting acceptance', zh: '待接受' }, // งานใหม่รอคนขับตอบรับ
  'badge.awaitReply': { en: 'Awaiting reply', zh: '待回复' },
  // M2 แถบหัว (P2D-ST3-T02) — พจนานุกรมมี 2 คำแปล
  'home.title': { en: "Today's jobs" },
  // M2/M3 (P2D-ST3-T03) — พจนานุกรมมีหลายคำแปล
  'home.section': { en: "Today's jobs" },
  'common.note': { en: 'Note' },
  // P2D-ST6-T04 การแจ้งเตือนของ foreground service
  'gps.serviceTitle': { en: 'Sharing location while on a trip', zh: '执行任务期间正在发送位置' },
  'gps.serviceBody': {
    en: 'Stops when the trip ends or you sign out',
    zh: '行程结束或退出登录时自动停止',
  },
  // lane mops (M6/M8/M15/M7/M11) — พจนานุกรมมีหลายคำแปล / สอง key ได้คำแปลซ้ำ
  'issue.title': { en: 'Report a problem' },
  'issue.DELAY': { en: 'Delay' },
  'issue.photoOpt': { zh: '可选' },
  'exp.notePh': { zh: '可选' },
  'issue.refWo': { en: 'Work order', zh: '维修单' },
  'nj.drop': { en: 'Drop-off', zh: '送货点' },
  'nj.reject': { en: 'Decline', zh: '拒绝' },
  'nj.accept': { en: 'Accept job', zh: '接受任务' },
  'issue.call': { en: 'Call dispatcher', zh: '致电调度员' },
  'dvir.callDispatcher': { en: 'Call dispatch', zh: '致电调度' },
  'issue.OTHER': { en: 'Other issue', zh: '其他问题' },
  'exp.OTHER': { en: 'Other expense', zh: '其他费用' },
  'nj.r.OTHER': { en: 'Other reason', zh: '其他原因' },
  'dvir.odoSection': { zh: '出车里程' },
  // P2D-ST4 งานหน้างาน — คำแปลซ้ำกับป้ายสถานะ (ตัดสินตามบริบท)
  'wait.arr': { en: 'Arrived at stop', zh: '到达站点' },
  'done.ok': { en: 'Delivered successfully', zh: '送货成功' },
  'done.delivered': { en: 'Delivered qty', zh: '送达数量' },
  'pod.qty': { en: 'Delivered quantity', zh: '实际送达数量' },
  'pod.note': { en: 'Note' },
  'fail.note': { en: 'Note' },
  'pod.fail': { zh: '送货失败' },
  'fail.modeFail': { zh: '送货失败' },
  'done.fail': { zh: '送货失败' },
  'end.failed': { zh: '送货失败' },
  'done.items': { en: 'Items' },
  'end.drops': { en: 'Drops', zh: '送货点' },
  'exp.noVehTitle': { en: 'No vehicle is linked to you yet', zh: '尚未为您绑定车辆' },
  'exp.noVehDesc': {
    en: 'Ask your dispatcher to assign your regular vehicle, or record expenses during a trip',
    zh: '请联系调度为您指定固定车辆，或在行程中记录费用',
  },
  'itemErr.vehicle_required': {
    en: 'No vehicle is linked to you yet. Ask your dispatcher to assign your regular vehicle, or record this during a trip',
    zh: '尚未为您绑定车辆。请联系调度为您指定固定车辆，或在行程中记录',
  },
  'date.months': {
    en: 'Jan,Feb,Mar,Apr,May,Jun,Jul,Aug,Sep,Oct,Nov,Dec',
    zh: '1月,2月,3月,4月,5月,6月,7月,8月,9月,10月,11月,12月',
  },
};
