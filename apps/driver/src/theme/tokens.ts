/**
 * Design tokens ของแอปคนขับ — ค่าทุกค่าคัดลอกจากต้นแบบ design/prototype/TMS Driver App.dc.html (ฉบับที่ใช้ — design/README.md)
 * ห้ามแก้ค่าเพื่อ "ให้สวยขึ้น" — ต้นแบบเปลี่ยน ให้แก้ที่นี่พร้อมอ้างตำแหน่งในต้นแบบ
 * ชื่อสีตรงกับ packages/ui/src/tokens.ts (เว็บ) เพื่อให้สองแอปพูดภาษาเดียวกัน
 */
export const color = {
  // พื้นและเส้น
  canvas: '#EBEDE8', // พื้นหน้าต้นแบบ (body) — จอ gallery (dev)
  screenBg: '#F4F5F2', // พื้นจอ (data-screen-label frame)
  surface: '#FFFFFF', // แถบบน / แถบปุ่มล่าง / แถว list / ช่องกรอก
  chip: '#EEF0EC', // วงไอคอนในแถว / แถบ URL / callout off
  line: '#D9DCD4', // กรอบช่องกรอก / การ์ด
  lineSoft: '#E4E6E0', // เส้นแบ่งแถว / เส้นบนแถบล่าง / ปุ่มหลักที่ยังกดไม่ได้
  muted: '#C9CDC3', // ไอคอน empty state
  // accent
  accent: '#2257C4',
  accentHover: '#1B479F',
  accentSoft: '#E9F0FA', // แท็บที่เลือก / ป้ายรหัสจอ
  accentFocus: '#9DB6E3', // กรอบปุ่มรอง / focus ring (box-shadow 0 0 0 3px)
  navy: '#13213F', // โลโก้ (M1)
  // ข้อความ
  text: '#101418',
  text2: '#3B424C',
  text3: '#59606B',
  onAccent: '#FFFFFF',
  // สถานะ (KC ในต้นแบบ: [สีตัวอักษร, สีพื้น])
  ok: '#17733F',
  okSoft: '#E6F4EC',
  warn: '#8F5500',
  warnSoft: '#FCF0DC',
  err: '#B3322A',
  errSoft: '#FBE9E7',
  info: '#2257C4',
  infoSoft: '#E9F0FA',
  off: '#3B424C',
  offSoft: '#EEF0EC',
  // ชั้นซ้อน
  scrim: 'rgba(16,20,24,.4)', // พื้นหลัง bottom sheet / dialog (f.sh / f.al)
  shadow: '#101418', // สีเงา rgba(16,20,24,…) — ความทึบอยู่ใน elevation ด้านล่าง
} as const;

/** border-radius ที่ต้นแบบใช้ (px) */
export const radius = {
  xs: 6, // checkbox
  sm: 10, // ช่องค้นหา / แถบ URL
  md: 12, // ช่องกรอก / วงไอคอน / callout
  lg: 16, // การ์ดงาน
  dialog: 20, // dialog ยืนยัน (f.al)
  sheet: 28, // มุมบนของ bottom sheet (28px 28px 0 0)
  label: 8, // ป้ายรหัสจอในโหมด gallery
  handle: 2, // ขีดจับของ bottom sheet
  pill: 999, // ปุ่ม / ป้ายสถานะ / แท็บ
} as const;

/** ระยะ (px) — ตามค่า padding/gap ที่พบบ่อยในต้นแบบ */
export const space = {
  2: 2,
  3: 3, // padding ของ segmented
  4: 4,
  5: 5, // ตัวเลขบน sync (right:5)
  6: 6,
  7: 7, // ตัวเลขบนกระดิ่ง (top/right:7) / ตัวเลขท้ายแถว (padding 0 7)
  8: 8,
  10: 10,
  12: 12,
  14: 14,
  16: 16,
  18: 18, // padding ข้างของ dialog (f.al: 20px 18px 16px)
  20: 20,
  24: 24,
  28: 28,
  36: 36, // ระยะข้างของ dialog จากขอบจอ (f.al padding:0 36px)
  56: 56,
} as const;

/** ความสูงมาตรฐาน (px) */
export const size = {
  touch: 48, // ปุ่มไอคอน / ปุ่มข้อความ (min-height)
  input: 52, // ช่องกรอก
  // ปุ่มหลัก: ต้นแบบ 52 แต่ DR-05 (plan/14 §3) ตัดสิน "ตาม docs" = docs/04 E2.2 ปุ่มหลัก 56 — ข้อยกเว้นด้านขนาดที่ลงใน spec/12 §3
  primary: 56,
  row: 56, // แถว list / OTP
  rowTall: 64, // แถว list สองบรรทัด
  appBar: 56,
  tab: 56, // ปุ่มแท็บล่าง (min-height)
  tabPill: { w: 64, h: 32 }, // พื้นไอคอนแท็บที่เลือก
  iconBox: 40,
  avatar: 52, // วงชื่อย่อใน M9 (me: 52×52)
  badge: 26, // ป้ายสถานะ (BM)
  count: 18, // ตัวเลขบนกระดิ่ง / sync
  countRow: 22, // ตัวเลขท้ายแถว list
  seg: 42, // ปุ่มใน segmented (min-height)
  segMin: 64, // ปุ่มใน segmented (min-width)
  calloutAct: 40, // ปุ่มข้อความใน callout (min-height)
  radio: 22,
  checkbox: 24, // ช่องติ๊ก chk() (จำเครื่องนี้ / PDPA) มุม 6 กรอบ 2
  permRow: 72, // แถวสิทธิ์ใน M10 (min-height:72px)
  radioDot: 12,
  handle: { w: 36, h: 4 },
  sheetMax: '86%', // max-height ของ bottom sheet
  focusRing: 3, // box-shadow 0 0 0 3px accentFocus
  frame: { w: 390, h: 844 }, // กรอบจอในต้นแบบ
  // stepper จุดใน M3 (jb.stops): คอลัมน์ 32 · วงจุด 28 กรอบ 2 · เส้นเชื่อม กว้าง 2 สูงอย่างน้อย 12
  stepCol: 32,
  stepDot: 28,
  stepLine: 2,
  stepLineMin: 12,
  // งานหน้างาน (P2D-ST4 — ld/wt/pd/fl/dn/en ของต้นแบบ): วงเลขขั้น 24 · รูปย่อ 72 · ตัวเลขจำนวน min-width 44 · กรอบลายเซ็นสูง 160
  // · กล่องกล้องสแกนสูง 200 กรอบเล็ง 200×120 เส้น 3 (sheet kind 'scan')
  stepNum: 24,
  thumb: 72,
  qtyNum: 44,
  sigBox: 160,
  scanBox: 200,
  scanFrame: { w: 200, h: 120 },
  scanFrameLine: 3,
  weightInput: 130, // ช่องน้ำหนักชั่งใน M4 (pd.w width:130px)
  // lane mops — รูปย่อ (ph: 72×72 มุม 10 padding 5) · แถบความคืบหน้า M7 (dv.pct: สูง 4 มุม 2)
  progress: 4,
} as const;

/**
 * ฟอนต์: ต้นแบบใช้ 'IBM Plex Sans Thai Looped','IBM Plex Sans' (Google Fonts, OFL-1.1) — bundle ไว้ในแอปผ่าน
 * @expo-google-fonts (ทำงาน offline) · React Native เลือกน้ำหนักจาก fontFamily ไม่ใช่ fontWeight จึงแยกชื่อต่อน้ำหนัก
 * (Thai Looped มีอักษรละตินในตัว จึงไม่ต้อง bundle IBM Plex Sans แยก)
 */
export const fontFamily = {
  regular: 'IBMPlexSansThaiLooped_400Regular',
  medium: 'IBMPlexSansThaiLooped_500Medium',
  semibold: 'IBMPlexSansThaiLooped_600SemiBold',
} as const;

/** ขนาดตัวอักษร (px) + line-height ตามต้นแบบ (เนื้อหาจอ 16px / 1.6) */
export const text = {
  h1: { fontSize: 22, lineHeight: 22 * 1.35, fontFamily: fontFamily.semibold }, // หัวข้อจอ
  appBar: { fontSize: 18, lineHeight: 18 * 1.35, fontFamily: fontFamily.semibold },
  brand: { fontSize: 17, fontFamily: fontFamily.semibold },
  title: { fontSize: 17, lineHeight: 17 * 1.45, fontFamily: fontFamily.semibold }, // ชื่อในการ์ด
  body: { fontSize: 16, lineHeight: 16 * 1.6, fontFamily: fontFamily.regular },
  button: { fontSize: 16, fontFamily: fontFamily.semibold },
  textButton: { fontSize: 15, fontFamily: fontFamily.semibold },
  label: { fontSize: 14, fontFamily: fontFamily.medium }, // ป้ายช่องกรอก
  section: { fontSize: 14, fontFamily: fontFamily.semibold }, // หัวกลุ่ม (สี text3)
  caption: { fontSize: 14, lineHeight: 14 * 1.6, fontFamily: fontFamily.regular }, // 22.4
  toast: { fontSize: 16, lineHeight: 16 * 1.5, fontFamily: fontFamily.medium },
  toastSub: { fontSize: 14, lineHeight: 14 * 1.5, fontFamily: fontFamily.regular }, // สี accentFocus
  badge: { fontSize: 13, fontFamily: fontFamily.semibold },
  // ป้ายแท็บสืบ line-height 1.6 จากกรอบจอ (QA)
  tab: { fontSize: 13, lineHeight: 13 * 1.6, fontFamily: fontFamily.medium },
  tabOn: { fontSize: 13, lineHeight: 13 * 1.6, fontFamily: fontFamily.semibold },
  count: { fontSize: 12, fontFamily: fontFamily.semibold }, // ตัวเลขบนกระดิ่ง / sync
  sheetTitle: { fontSize: 18, lineHeight: 18 * 1.35, fontFamily: fontFamily.semibold },
  sheetSub: { fontSize: 16, lineHeight: 16 * 1.5, fontFamily: fontFamily.regular },
  // dialog (f.al): หัว 17/600 1.35 · เนื้อ 15 1.5 · ปุ่ม 16 (600 = ปุ่มหลัก / 500)
  dialogTitle: { fontSize: 17, lineHeight: 17 * 1.35, fontFamily: fontFamily.semibold },
  dialogBody: { fontSize: 15, lineHeight: 15 * 1.5, fontFamily: fontFamily.regular },
  dialogBtn: { fontSize: 16, fontFamily: fontFamily.semibold },
  dialogBtnSoft: { fontSize: 16, fontFamily: fontFamily.medium },
  otpDigit: { fontSize: 22, fontFamily: fontFamily.semibold }, // ช่องรหัส OTP (M1)
  checkLabel: { fontSize: 16, lineHeight: 16 * 1.5, fontFamily: fontFamily.regular }, // ข้อความข้างช่องติ๊ก
  calloutTitle: { fontSize: 16, lineHeight: 16 * 1.5, fontFamily: fontFamily.semibold },
  calloutDesc: { fontSize: 15, lineHeight: 15 * 1.5, fontFamily: fontFamily.regular },
  rowTitle: { fontSize: 16, lineHeight: 16 * 1.45, fontFamily: fontFamily.medium },
  rowSub: { fontSize: 14, lineHeight: 14 * 1.4, fontFamily: fontFamily.regular },
  optDesc: { fontSize: 14, lineHeight: 14 * 1.45, fontFamily: fontFamily.regular }, // คำอธิบายตัวเลือกใน sheet (line-height 1.45)
  seg: { fontSize: 15, fontFamily: fontFamily.semibold },
  galleryH2: { fontSize: 15, fontFamily: fontFamily.semibold }, // หัวกลุ่มในโหมด gallery
  galleryName: { fontSize: 16, fontFamily: fontFamily.semibold },
  galleryCode: { fontSize: 14, fontFamily: fontFamily.semibold },
  // M2/M3 (P2D-ST3-T03) — การ์ดงาน (hm.cards) / stepper จุด (jb.stops) / S1 (hm.empty) / แถวรถวันนี้
  cardNo: { fontSize: 16, lineHeight: 16 * 1.6, fontFamily: fontFamily.medium }, // เลขงาน accent / เส้นทาง a → b (500)
  plate: { fontSize: 17, lineHeight: 17 * 1.45, fontFamily: fontFamily.medium }, // ทะเบียนรถวันนี้ (17/500)
  stopName: { fontSize: 17, lineHeight: 17 * 1.35, fontFamily: fontFamily.semibold }, // ชื่อจุด (17/600 1.35)
  addr: { fontSize: 15, lineHeight: 15 * 1.6, fontFamily: fontFamily.regular }, // ที่อยู่ / รายการสินค้า / ผู้ติดต่อ
  addrStrong: { fontSize: 15, lineHeight: 15 * 1.6, fontFamily: fontFamily.semibold }, // จำนวนสินค้า (600)
  emptyTitle: { fontSize: 17, lineHeight: 17 * 1.6, fontFamily: fontFamily.semibold }, // S1 "ไม่มีงานวันนี้"
  // P2D-ST4 งานหน้างาน: ตัวเลขจำนวน (18/600) · เวลารอลงของ (34/600 1.35) · เวลาบนรูปย่อ (12 1.3)
  qty: { fontSize: 18, fontFamily: fontFamily.semibold },
  timer: { fontSize: 34, lineHeight: 34 * 1.35, fontFamily: fontFamily.semibold },
  thumb: { fontSize: 12, lineHeight: 12 * 1.3, fontFamily: fontFamily.regular },
  stat: { fontSize: 20, fontFamily: fontFamily.semibold }, // M9 สรุปเดือนนี้ (20/600)
  // lane mops — M8 ยอดคงเหลือ (ad.remain 28/600 1.35) · M11 เส้นทาง (nj 20/600) · ป้ายเวลาบนรูป (ph.t 12/1.3)
  balance: { fontSize: 28, lineHeight: 28 * 1.35, fontFamily: fontFamily.semibold },
  route: { fontSize: 20, lineHeight: 20 * 1.6, fontFamily: fontFamily.semibold },
} as const;

/** ขนาดไอคอน lucide ที่ต้นแบบใช้ (`<lu-i s="…">`) */
export const iconSize = {
  badge: 14, // ป้ายสถานะ
  xs: 16, // เครื่องหมายถูกในช่องติ๊ก
  sm: 18, // "อนุญาตแล้ว" ใน M10
  md: 20, // ในปุ่ม / ลูกศรท้ายแถว
  lg: 22, // แถบหัว / แท็บ / callout / วงไอคอน
  xl: 24, // ปุ่มย้อนกลับ
  empty: 40, // ไอคอน empty state (S1 calendar-check)
} as const;

/** ตัวเลขที่ต้นแบบใช้คำนวณตำแหน่ง toast (`toastB`): 16 + แถบปุ่มล่าง + แท็บล่าง */
export const toastGap = 16;

/** โทนของ callout / ป้ายสถานะ (KC ในต้นแบบ) */
export type Tone = 'ok' | 'warn' | 'err' | 'info' | 'off';
export const tone: Record<Tone, { c: string; bg: string }> = {
  ok: { c: color.ok, bg: color.okSoft },
  warn: { c: color.warn, bg: color.warnSoft },
  err: { c: color.err, bg: color.errSoft },
  info: { c: color.info, bg: color.infoSoft },
  off: { c: color.off, bg: color.offSoft },
};

/** เงา (box-shadow ของต้นแบบ) — RN ใช้ shadow* บน iOS/web และ elevation บน Android */
export const shadow = {
  toast: {
    shadowColor: color.shadow,
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.24,
    shadowRadius: 12,
    elevation: 8,
  }, // 0 8px 24px .24
  seg: {
    shadowColor: color.shadow,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.16,
    shadowRadius: 1.5,
    elevation: 1,
  }, // 0 1px 3px .16
} as const;
