import type { Gps, NewFile } from '../offline/sync';
import { buildExif, insertExif } from './exif';

/**
 * รูปจากกล้อง → ไฟล์ที่เข้าคิว (P2D-ST4-T01 · docs/04 E2.2 รูปภาพ · J Mobile · DR-06)
 * ย่อด้านยาว ≤ 1600 px (เครื่องเหลือ < 200 MB → 1024 px + เตือน) · JPEG q≈0.8 · ≤ 1 MB · ลายน้ำเวลา/พิกัดมุมล่าง · EXIF
 * (DateTimeOriginal + GPS + อุปกรณ์) · เขียนลงที่เก็บของแอปก่อน (คิว outbox) — อัปโหลดทีหลังเมื่อ event sync แล้ว
 *
 * ส่วนที่ต้องใช้ native (ย่อ / วาดลายน้ำ / อ่าน-เขียนไฟล์) อยู่หลัง `PhotoCodec` — ของจริงใน `device.ts`, test ใช้ของปลอม
 */
export const MAX_SIDE = 1600;
export const LOW_STORAGE_SIDE = 1024;
export const LOW_STORAGE_BYTES = 200 * 1024 * 1024;
export const MAX_PHOTO_BYTES = 1024 * 1024;
/** คุณภาพ JPEG ที่ลองตามลำดับจนไฟล์ ≤ 1 MB (docs: q≈80) */
export const QUALITIES = [0.8, 0.7, 0.6, 0.5] as const;
/** ≤ 10 รูปต่อจุด (docs/04 J) */
export const MAX_PHOTOS_PER_STOP = 10;

/** + รูปแจ้งปัญหา (M6) / ตรวจรถ (M7) / ใบเสร็จ (M15) — lane mops */
export type DocKind =
  'POD_PHOTO' | 'POD_SIGNATURE' | 'ODOMETER_PHOTO' | 'ISSUE_PHOTO' | 'DVIR_PHOTO' | 'RECEIPT';

export interface Img {
  uri: string;
  width: number;
  height: number;
}

export interface PhotoCodec {
  /** ย่อด้านยาวไม่เกิน `maxSide` (เล็กกว่าอยู่แล้ว = ไม่ขยาย) → JPEG คุณภาพสูง (ไฟล์ชั่วคราว) */
  resize(img: Img, maxSide: number): Promise<Img>;
  /** วาดลายน้ำมุมล่างซ้าย แล้วบันทึกเป็น JPEG ตาม `quality` (ไฟล์ชั่วคราว) */
  stamp(img: Img, lines: readonly string[], quality: number): Promise<Img>;
  read(uri: string): Promise<Uint8Array>;
  /** เขียนลงที่เก็บถาวรของแอป (ไม่ใช่ cache — ระบบไม่ลบเอง) → uri */
  write(name: string, bytes: Uint8Array): Promise<string>;
  remove(uri: string): Promise<void>;
  /**
   * ลบต้นฉบับเต็มความละเอียดที่กล้อง/ตัวเลือกคลังภาพวางไว้ใน cache ของแอปหลังประมวลผลเสร็จ (review 12 ธ.ค. L-1)
   * ของจริงลบเฉพาะไฟล์ที่อยู่ใน cache ของแอป (ไม่แตะไฟล์ในคลังภาพของผู้ใช้) · ไม่มี = ไม่ลบ
   */
  discardOriginal?(uri: string): Promise<void>;
  /** พื้นที่ว่างของเครื่อง (byte) — อ่านไม่ได้ = null */
  freeBytes(): Promise<number | null>;
}

/** รูปที่พร้อมเข้าคิว (แสดงในแถบรูปของจอได้ทันที) */
export interface Shot {
  clientDocumentId: string;
  kind: DocKind;
  uri: string;
  mime: 'image/jpeg' | 'image/png';
  bytes: number;
  /** เวลาที่ถ่าย ISO (มี offset ของเครื่อง) */
  takenAt: string;
  lat: number | null;
  lng: number | null;
  /** ย่อเหลือ 1024 px เพราะเครื่องเหลือที่น้อย (แจ้งคนขับ) */
  lowStorage?: boolean;
  /** เลือกจากคลังภาพ (ไม่ได้ถ่ายตอนนี้ — DRV-166) */
  fromGallery?: boolean;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** เวลาท้องถิ่นของเครื่องแบบ ISO มี offset (เช่น 2026-12-06T10:15:02+07:00) */
export function localIso(d: Date): string {
  const off = -d.getTimezoneOffset();
  const x = new Date(d.getTime() + off * 60_000);
  const a = Math.abs(off);
  return (
    `${x.getUTCFullYear()}-${pad(x.getUTCMonth() + 1)}-${pad(x.getUTCDate())}T` +
    `${pad(x.getUTCHours())}:${pad(x.getUTCMinutes())}:${pad(x.getUTCSeconds())}` +
    `${off < 0 ? '-' : '+'}${pad(Math.floor(a / 60))}:${pad(a % 60)}`
  );
}

/**
 * ข้อความลายน้ำ (ไม่ขึ้นกับภาษา — ตัวเลขล้วน): บรรทัด 1 วันเวลาท้องถิ่น + offset · บรรทัด 2 พิกัด 6 ตำแหน่ง (± ความแม่น) หรือ "GPS —"
 */
export function watermarkLines(at: Date, gps: Gps | null): string[] {
  const iso = localIso(at);
  const line1 = `${iso.slice(0, 10)} ${iso.slice(11, 19)} ${iso.slice(19)}`;
  const line2 = gps
    ? `${gps.lat.toFixed(6)}, ${gps.lng.toFixed(6)}${gps.accuracyM != null ? ` ±${Math.round(gps.accuracyM)}m` : ''}`
    : 'GPS —';
  return [line1, line2];
}

export interface ProcessContext {
  clientDocumentId: string;
  kind: DocKind;
  takenAt: Date;
  gps: Gps | null;
  device?: { make?: string; model?: string };
  /** รูปจากคลังภาพ: ไม่มีพิกัด (ไม่รู้ว่าถ่ายที่ไหน) + บรรทัดป้ายนี้ต่อท้ายลายน้ำ */
  galleryLabel?: string;
}

/**
 * ประมวลผลรูปหนึ่งใบ: ย่อ → (ลายน้ำ + JPEG q) ลดคุณภาพทีละขั้นจน ≤ 1 MB → ใส่ EXIF → เขียนลงที่เก็บของแอป
 * ยังเกินที่คุณภาพต่ำสุด = ย่อด้านยาวลงอีก 25% แล้วลองใหม่ (ไม่เกิน 3 รอบ) · ไฟล์ชั่วคราวลบทิ้งทุกกรณี
 */
export async function processPhoto(
  codec: PhotoCodec,
  raw: Img,
  ctx: ProcessContext,
): Promise<Shot> {
  const free = await codec.freeBytes().catch(() => null);
  const lowStorage = free !== null && free < LOW_STORAGE_BYTES;
  let side = lowStorage ? LOW_STORAGE_SIDE : MAX_SIDE;
  const gpsUse = ctx.galleryLabel ? null : ctx.gps;
  const lines = [
    ...watermarkLines(ctx.takenAt, gpsUse),
    ...(ctx.galleryLabel ? [ctx.galleryLabel] : []),
  ];
  const app1 = buildExif({
    takenAt: ctx.takenAt,
    lat: gpsUse?.lat ?? null,
    lng: gpsUse?.lng ?? null,
    accuracyM: gpsUse?.accuracyM ?? null,
    make: ctx.device?.make ?? '',
    model: ctx.device?.model ?? '',
  });
  const temps = new Set<string>();
  try {
    for (let round = 0; round < 3; round++) {
      const small = await codec.resize(raw, side);
      if (small.uri !== raw.uri) temps.add(small.uri);
      for (const q of QUALITIES) {
        const stamped = await codec.stamp(small, lines, q);
        temps.add(stamped.uri);
        const bytes = insertExif(await codec.read(stamped.uri), app1);
        if (bytes.length <= MAX_PHOTO_BYTES) {
          const uri = await codec.write(`${ctx.clientDocumentId}.jpg`, bytes);
          return {
            clientDocumentId: ctx.clientDocumentId,
            kind: ctx.kind,
            uri,
            mime: 'image/jpeg',
            bytes: bytes.length,
            takenAt: localIso(ctx.takenAt),
            lat: gpsUse?.lat ?? null,
            lng: gpsUse?.lng ?? null,
            ...(lowStorage ? { lowStorage: true } : {}),
            ...(ctx.galleryLabel ? { fromGallery: true } : {}),
          };
        }
      }
      side = Math.round(side * 0.75);
    }
    throw new Error('photo is still larger than 1 MB');
  } finally {
    for (const u of temps) await codec.remove(u).catch(() => undefined);
  }
}

/** ลายเซ็นบนจอ (PNG จาก react-native-svg) → ไฟล์ในที่เก็บของแอป (ไม่มี EXIF — PNG) */
export async function saveSignature(
  codec: Pick<PhotoCodec, 'write'>,
  png: Uint8Array,
  ctx: { clientDocumentId: string; takenAt: Date; gps: Gps | null },
): Promise<Shot> {
  const uri = await codec.write(`${ctx.clientDocumentId}.png`, png);
  return {
    clientDocumentId: ctx.clientDocumentId,
    kind: 'POD_SIGNATURE',
    uri,
    mime: 'image/png',
    bytes: png.length,
    takenAt: localIso(ctx.takenAt),
    lat: ctx.gps?.lat ?? null,
    lng: ctx.gps?.lng ?? null,
  };
}

/** รูป → ไฟล์ของ outbox (id เดียวกับที่หลักฐานอ้าง · EXIF ส่งเป็น metadata ของไฟล์ด้วย — docs/01 §5.5 `exif`) */
export function toNewFile(s: Shot): NewFile {
  return {
    clientDocumentId: s.clientDocumentId,
    kind: s.kind,
    uri: s.uri,
    mime: s.mime,
    bytes: s.bytes,
    meta: {
      filename: `${s.kind.toLowerCase()}-${s.clientDocumentId.slice(0, 8)}.${s.mime === 'image/png' ? 'png' : 'jpg'}`,
      exif: { takenAt: s.takenAt, lat: s.lat, lng: s.lng },
      ...(s.fromGallery ? { source: 'gallery' } : {}),
    },
  };
}

/**
 * ไฟล์อยู่ในโฟลเดอร์ cache ของแอปหรือไม่ (เทียบ path หลังตัด scheme `file://` และ `/` ซ้ำ) — ใช้ตัดสินก่อนลบต้นฉบับรูป (L-1)
 * path ที่มี `..` = ไม่ใช่ (ไม่เสี่ยงลบนอก cache)
 */
export function isInAppCache(uri: string, cacheUri: string): boolean {
  const norm = (u: string) => decodeURI(u.replace(/^file:\/\//, '')).replace(/\/+/g, '/');
  let file: string;
  let dir: string;
  try {
    file = norm(uri);
    dir = norm(cacheUri).replace(/\/$/, '');
  } catch {
    return false;
  }
  if (!uri.startsWith('file://') && !uri.startsWith('/')) return false;
  if (!dir || dir === '/' || file.split('/').includes('..')) return false;
  return file.startsWith(`${dir}/`);
}

/** base64 → byte (ลายเซ็นจาก `toDataURL` ของ react-native-svg) — ไม่พึ่ง atob */
export function fromBase64(b64: string): Uint8Array {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = b64.replace(/^data:[^,]*,/, '').replace(/[^A-Za-z0-9+/]/g, '');
  const out: number[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    const n = [0, 1, 2, 3].map((k) => (i + k < clean.length ? A.indexOf(clean[i + k]!) : -1));
    out.push((n[0]! << 2) | (n[1]! >> 4));
    if (n[2]! >= 0) out.push(((n[1]! & 15) << 4) | (n[2]! >> 2));
    if (n[3]! >= 0) out.push(((n[2]! & 3) << 6) | n[3]!);
  }
  return Uint8Array.from(out);
}
