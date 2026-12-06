/**
 * EXIF ของรูปจากแอปคนขับ (P2D-ST4-T01 · docs/04 E2.2 รูปภาพ "ฝัง EXIF" · DR-06) — เขียน/อ่านเองด้วย TS ล้วน (ไม่เพิ่มไลบรารี)
 * รูปที่ผ่านการย่อ/ลายน้ำ (expo-image-manipulator / view-shot) ไม่มี EXIF เดิมแล้ว → ใส่ APP1 ใหม่หลัง SOI (หรือหลัง APP0 JFIF)
 *
 * แท็กที่เขียน: IFD0 Make / Model / DateTime · Exif IFD DateTimeOriginal + OffsetTimeOriginal (เวลาท้องถิ่น +07:00) ·
 * GPS IFD VersionID / Latitude(Ref) / Longitude(Ref) / HPositioningError (เมื่อรู้ความแม่น)
 */

export interface ExifInput {
  /** เวลาที่ถ่าย (เวลาเครื่อง) */
  takenAt: Date;
  /** offset ของเวลาท้องถิ่นเป็นนาที (ไทย = 420) — ค่าเริ่ม = ของเครื่อง */
  offsetMin?: number;
  lat?: number | null;
  lng?: number | null;
  accuracyM?: number | null;
  make?: string;
  model?: string;
}

export interface ExifRead {
  make: string | null;
  model: string | null;
  dateTimeOriginal: string | null;
  offsetTimeOriginal: string | null;
  lat: number | null;
  lng: number | null;
}

const ASCII = 2;
const BYTE = 1;
const LONG = 4;
const RATIONAL = 5;
const EXIF_HEADER = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00]; // "Exif\0\0"

type Entry = { tag: number; type: number; count: number; data: number[] };

const pad2 = (n: number) => String(n).padStart(2, '0');

/** "YYYY:MM:DD HH:MM:SS" ตามเวลาท้องถิ่นของ offset ที่ให้ */
export function exifDateTime(d: Date, offsetMin: number): string {
  const x = new Date(d.getTime() + offsetMin * 60_000);
  return (
    `${x.getUTCFullYear()}:${pad2(x.getUTCMonth() + 1)}:${pad2(x.getUTCDate())} ` +
    `${pad2(x.getUTCHours())}:${pad2(x.getUTCMinutes())}:${pad2(x.getUTCSeconds())}`
  );
}

/** "+07:00" */
export function exifOffset(offsetMin: number): string {
  const a = Math.abs(offsetMin);
  return `${offsetMin < 0 ? '-' : '+'}${pad2(Math.floor(a / 60))}:${pad2(a % 60)}`;
}

function ascii(tag: number, s: string): Entry {
  const bytes = [...s].map((c) => c.charCodeAt(0) & 0x7f);
  bytes.push(0);
  return { tag, type: ASCII, count: bytes.length, data: bytes };
}

function u32(n: number): number[] {
  return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
}

function rationals(tag: number, parts: [number, number][]): Entry {
  return {
    tag,
    type: RATIONAL,
    count: parts.length,
    data: parts.flatMap(([a, b]) => [...u32(a), ...u32(b)]),
  };
}

/** องศาทศนิยม → [องศา, ลิปดา, ฟิลิปดา×1000] (RATIONAL 3 ตัว) */
function dms(v: number): [number, number][] {
  const a = Math.abs(v);
  const d = Math.floor(a);
  const mf = (a - d) * 60;
  const m = Math.floor(mf);
  const s = Math.round((mf - m) * 60 * 1000);
  return [
    [d, 1],
    [m, 1],
    [s, 1000],
  ];
}

const entryDataLen = (e: Entry) => (e.data.length > 4 ? e.data.length + (e.data.length % 2) : 0);
const ifdSize = (es: Entry[]) =>
  2 + es.length * 12 + 4 + es.reduce((a, e) => a + entryDataLen(e), 0);

/** IFD หนึ่งชุด (big-endian) ที่ตำแหน่ง `at` นับจากต้น TIFF */
function ifd(es: Entry[], at: number): number[] {
  const sorted = [...es].sort((a, b) => a.tag - b.tag);
  const out: number[] = [(sorted.length >> 8) & 0xff, sorted.length & 0xff];
  const data: number[] = [];
  let dataAt = at + 2 + sorted.length * 12 + 4;
  for (const e of sorted) {
    out.push(
      (e.tag >> 8) & 0xff,
      e.tag & 0xff,
      (e.type >> 8) & 0xff,
      e.type & 0xff,
      ...u32(e.count),
    );
    if (e.data.length <= 4) {
      out.push(...e.data, ...new Array<number>(4 - e.data.length).fill(0));
    } else {
      out.push(...u32(dataAt));
      data.push(...e.data);
      if (e.data.length % 2) data.push(0);
      dataAt += entryDataLen(e);
    }
  }
  out.push(0, 0, 0, 0); // ไม่มี IFD ถัดไป
  return [...out, ...data];
}

/** segment APP1 (FFE1 + ความยาว + "Exif\0\0" + TIFF big-endian) */
export function buildExif(x: ExifInput): Uint8Array {
  const off = x.offsetMin ?? -x.takenAt.getTimezoneOffset();
  const dt = exifDateTime(x.takenAt, off);
  const hasGps =
    typeof x.lat === 'number' &&
    typeof x.lng === 'number' &&
    Number.isFinite(x.lat) &&
    Number.isFinite(x.lng);
  const exifIfd: Entry[] = [ascii(0x9003, dt), ascii(0x9011, exifOffset(off))];
  const gpsIfd: Entry[] = hasGps
    ? [
        { tag: 0x0000, type: BYTE, count: 4, data: [2, 3, 0, 0] },
        ascii(0x0001, x.lat! >= 0 ? 'N' : 'S'),
        rationals(0x0002, dms(x.lat!)),
        ascii(0x0003, x.lng! >= 0 ? 'E' : 'W'),
        rationals(0x0004, dms(x.lng!)),
        ...(typeof x.accuracyM === 'number' && x.accuracyM >= 0
          ? [rationals(0x001f, [[Math.round(x.accuracyM * 10), 10]])]
          : []),
      ]
    : [];
  const ptr = (tag: number): Entry => ({ tag, type: LONG, count: 1, data: [0, 0, 0, 0] });
  const ifd0: Entry[] = [
    ascii(0x010f, x.make ?? ''),
    ascii(0x0110, x.model ?? ''),
    ascii(0x0132, dt),
    ptr(0x8769),
    ...(hasGps ? [ptr(0x8825)] : []),
  ];
  const ifd0At = 8;
  const exifAt = ifd0At + ifdSize(ifd0);
  const gpsAt = exifAt + ifdSize(exifIfd);
  for (const e of ifd0) {
    if (e.tag === 0x8769) e.data = u32(exifAt);
    if (e.tag === 0x8825) e.data = u32(gpsAt);
  }
  const tiff = [
    0x4d,
    0x4d,
    0x00,
    0x2a,
    ...u32(ifd0At),
    ...ifd(ifd0, ifd0At),
    ...ifd(exifIfd, exifAt),
    ...(hasGps ? ifd(gpsIfd, gpsAt) : []),
  ];
  const len = 2 + EXIF_HEADER.length + tiff.length;
  return Uint8Array.from([0xff, 0xe1, (len >> 8) & 0xff, len & 0xff, ...EXIF_HEADER, ...tiff]);
}

function isExifApp1(j: Uint8Array, i: number): boolean {
  return j[i + 1] === 0xe1 && EXIF_HEADER.every((b, k) => j[i + 4 + k] === b);
}

/**
 * ใส่ APP1 ใหม่ใน JPEG (ตัด APP1 Exif เดิมออก) — ไม่ใช่ JPEG (ไม่ขึ้นต้น FFD8) = throw
 * วางหลัง APP0 (JFIF) ถ้ามี ไม่งั้นหลัง SOI
 */
export function insertExif(jpeg: Uint8Array, app1: Uint8Array): Uint8Array {
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw new Error('not a JPEG');
  const segs: Uint8Array[] = [];
  let head: Uint8Array | null = null; // APP0 (JFIF) ที่อยู่ติด SOI
  let i = 2;
  // เดินเฉพาะ segment ส่วนหัว (APPn/COM) — เจอ marker อื่น = เริ่มข้อมูลภาพ หยุด
  while (i + 4 <= jpeg.length && jpeg[i] === 0xff) {
    const m = jpeg[i + 1]!;
    if (!((m >= 0xe0 && m <= 0xef) || m === 0xfe)) break;
    const end = i + 2 + ((jpeg[i + 2]! << 8) | jpeg[i + 3]!);
    const seg = jpeg.subarray(i, end);
    if (m === 0xe0 && i === 2) head = seg;
    else if (!isExifApp1(jpeg, i)) segs.push(seg); // APP1 Exif เดิม = ตัดทิ้ง
    i = end;
  }
  return concat([jpeg.subarray(0, 2), ...(head ? [head] : []), app1, ...segs, jpeg.subarray(i)]);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const n = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** อ่าน EXIF ที่ `buildExif` เขียน (big/little-endian) — ใช้ใน test และตรวจรูปก่อนส่ง */
export function readExif(jpeg: Uint8Array): ExifRead | null {
  let i = 2;
  while (i + 4 <= jpeg.length && jpeg[i] === 0xff) {
    const len = (jpeg[i + 2]! << 8) | jpeg[i + 3]!;
    if (isExifApp1(jpeg, i)) return parseTiff(jpeg.subarray(i + 10, i + 2 + len));
    if (jpeg[i + 1] === 0xda) break;
    i += 2 + len;
  }
  return null;
}

function parseTiff(t: Uint8Array): ExifRead {
  const le = t[0] === 0x49;
  const u16 = (o: number) => (le ? t[o]! | (t[o + 1]! << 8) : (t[o]! << 8) | t[o + 1]!);
  const u32r = (o: number) =>
    le
      ? (t[o]! | (t[o + 1]! << 8) | (t[o + 2]! << 16) | (t[o + 3]! << 24)) >>> 0
      : ((t[o]! << 24) | (t[o + 1]! << 16) | (t[o + 2]! << 8) | t[o + 3]!) >>> 0;
  const read = (at: number) => {
    const n = u16(at);
    const m = new Map<number, { type: number; count: number; off: number }>();
    for (let k = 0; k < n; k++) {
      const e = at + 2 + k * 12;
      m.set(u16(e), { type: u16(e + 2), count: u32r(e + 4), off: e + 8 });
    }
    return m;
  };
  const str = (e?: { type: number; count: number; off: number }) => {
    if (!e) return null;
    const at = e.count > 4 ? u32r(e.off) : e.off;
    let s = '';
    for (let k = 0; k < e.count - 1; k++) s += String.fromCharCode(t[at + k]!);
    return s;
  };
  const coord = (e?: { count: number; off: number }, ref?: string | null) => {
    if (!e) return null;
    const at = u32r(e.off);
    const r = (k: number) => u32r(at + k * 8) / u32r(at + k * 8 + 4);
    const v = r(0) + r(1) / 60 + r(2) / 3600;
    return ref === 'S' || ref === 'W' ? -v : v;
  };
  const i0 = read(u32r(4));
  const exifPtr = i0.get(0x8769);
  const gpsPtr = i0.get(0x8825);
  const ex = exifPtr ? read(u32r(exifPtr.off)) : new Map();
  const gp = gpsPtr ? read(u32r(gpsPtr.off)) : new Map();
  return {
    make: str(i0.get(0x010f)),
    model: str(i0.get(0x0110)),
    dateTimeOriginal: str(ex.get(0x9003)),
    offsetTimeOriginal: str(ex.get(0x9011)),
    lat: coord(gp.get(0x0002), str(gp.get(0x0001))),
    lng: coord(gp.get(0x0004), str(gp.get(0x0003))),
  };
}
