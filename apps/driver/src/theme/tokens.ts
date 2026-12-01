/**
 * Design tokens ของแอปคนขับ — ค่าทุกค่าคัดลอกจากต้นแบบ design/prototype/TMS Driver App.dc.html (ฉบับที่ใช้ — design/README.md)
 * ห้ามแก้ค่าเพื่อ "ให้สวยขึ้น" — ต้นแบบเปลี่ยน ให้แก้ที่นี่พร้อมอ้างตำแหน่งในต้นแบบ
 * ชื่อสีตรงกับ packages/ui/src/tokens.ts (เว็บ) เพื่อให้สองแอปพูดภาษาเดียวกัน
 */
export const color = {
  // พื้นและเส้น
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
} as const;

/** border-radius ที่ต้นแบบใช้ (px) */
export const radius = {
  xs: 6, // checkbox
  sm: 10, // ช่องค้นหา / แถบ URL
  md: 12, // ช่องกรอก / วงไอคอน / callout
  lg: 16, // การ์ดงาน
  pill: 999, // ปุ่ม / ป้ายสถานะ / แท็บ
} as const;

/** ระยะ (px) — ตามค่า padding/gap ที่พบบ่อยในต้นแบบ */
export const space = {
  2: 2,
  4: 4,
  6: 6,
  8: 8,
  10: 10,
  12: 12,
  14: 14,
  16: 16,
  20: 20,
  24: 24,
  28: 28,
  56: 56,
} as const;

/** ความสูงมาตรฐาน (px) */
export const size = {
  touch: 48, // ปุ่มไอคอน / ปุ่มข้อความ (min-height)
  input: 52, // ช่องกรอก / ปุ่มหลัก
  row: 56, // แถว list / OTP
  appBar: 56,
  iconBox: 40,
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
  badge: { fontSize: 13, fontFamily: fontFamily.semibold },
  tab: { fontSize: 13, fontFamily: fontFamily.medium },
} as const;

/** โทนของ callout / ป้ายสถานะ (KC ในต้นแบบ) */
export type Tone = 'ok' | 'warn' | 'err' | 'info' | 'off';
export const tone: Record<Tone, { c: string; bg: string }> = {
  ok: { c: color.ok, bg: color.okSoft },
  warn: { c: color.warn, bg: color.warnSoft },
  err: { c: color.err, bg: color.errSoft },
  info: { c: color.info, bg: color.infoSoft },
  off: { c: color.off, bg: color.offSoft },
};
