import { distanceM } from '../jobs/geo';

/**
 * GPS adaptive ของแอปคนขับ (P2D-ST6-T04 — docs/04 E2.2 "GPS adaptive" · spec/04 DRV-062 · K8) — ฟังก์ชันล้วน test ได้ใน node
 *
 * โหมด (เลือกตามลำดับ):
 * - `parked` จอด ≥ 3 นาที (อยู่ในรัศมี 100 ม. จากจุดเริ่มจอด และความเร็ว < 5 กม./ชม. ถ้ามี) → เก็บทุก 5 นาที
 * - `near` ห่างจุดถัดไป < 2 กม. → เก็บทุก 15 วิ (docs: 15–30 วิ)
 * - `far` นอกนั้น → เก็บทุก 2 นาที หรือเมื่อเคลื่อนที่ ≥ 1 กม. จากจุดที่เก็บล่าสุด (docs: "ทุก 2–5 นาที หรือตามระยะเคลื่อนที่")
 *
 * [DECISION — lead 5 ธ.ค. 2569, ย้อนได้] docs/04 (far = 2–5 นาที) ชนะ spec/04 DRV-062 (moving = 60 วิ) ตามลำดับเอกสาร
 * · จอดชนะใกล้จุด (รอลงของที่ลูกค้าไม่ต้องเก็บถี่) · fix ที่ความแม่นยำแย่กว่า 1 กม. ทิ้ง (สัญญาณเสา — ใช้อะไรไม่ได้)
 *
 * ขอตำแหน่งจากระบบ (OS) 2 แบบ: ใกล้จุด = แม่นยำสูงทุก 15 วิ · ห่าง/จอด = balanced ทุก 30 วิ — Android เปลี่ยนค่าที่ขอได้
 * เฉพาะตอนแอปอยู่หน้าจอ (foreground service เริ่ม/แก้ได้เมื่อแอปอยู่หน้าจอ) จึงไม่ใช้ช่วงห่างกว่า 30 วิ: ถ้าค้างแบบ
 * "ห่าง" ตอนอยู่เบื้องหลังแล้วเข้าใกล้จุด ยังได้จุดทุก 30 วิ (อยู่ในช่วง 15–30 วิ ของ docs) · ส่วนที่เหลือคัดในแอป
 */
export type GpsMode = 'near' | 'far' | 'parked';

export const NEAR_STOP_M = 2_000;
export const PARK_RADIUS_M = 100;
export const PARK_AFTER_MS = 3 * 60_000;
export const PARK_SPEED_KMH = 5;
export const KEEP_EVERY_MS: Record<GpsMode, number> = {
  near: 15_000,
  far: 120_000,
  parked: 300_000,
};
export const FAR_KEEP_DISTANCE_M = 1_000;
/** ค่าเผื่อเวลาที่ระบบส่ง fix คลาดจากช่วงที่ขอ */
export const JITTER_MS = 2_000;
export const MAX_ACCURACY_M = 1_000;

export interface OsProfile {
  accuracy: 'high' | 'balanced';
  /** ช่วงที่ขอจากระบบ (ms) */
  intervalMs: number;
}

export const PROFILES: Record<GpsMode, OsProfile> = {
  near: { accuracy: 'high', intervalMs: 15_000 },
  far: { accuracy: 'balanced', intervalMs: 30_000 },
  parked: { accuracy: 'balanced', intervalMs: 30_000 },
};
/** ตอนอยู่เบื้องหลัง ระบบส่ง fix มาเป็นชุดไม่ถี่กว่านี้ (ปลุก JS น้อยลง — เวลาแต่ละจุดยังเป็นเวลาจริง) */
export const BACKGROUND_DEFER_MS = 60_000;

export const sameProfile = (a: OsProfile | null, b: OsProfile) =>
  !!a && a.accuracy === b.accuracy && a.intervalMs === b.intervalMs;

/** fix หนึ่งจุดจากระบบ */
export interface RawFix {
  lat: number;
  lng: number;
  accuracyM: number | null;
  /** เมตร/วินาที (null / ค่าลบ = ไม่มี) */
  speedMps: number | null;
  /** องศา (null / ค่าลบ = ไม่มี) */
  heading: number | null;
  /** เวลาที่เครื่องจับตำแหน่ง (epoch ms) */
  atMs: number;
}

interface Pt {
  lat: number;
  lng: number;
  atMs: number;
}

export interface SamplerState {
  /** จุดเริ่มของช่วงที่ไม่เคลื่อนที่ (ตัดสินว่าจอด) */
  anchor: Pt | null;
  /** จุดที่เก็บล่าสุด */
  lastKept: Pt | null;
  mode: GpsMode | null;
}

export const initialSampler = (): SamplerState => ({ anchor: null, lastKept: null, mode: null });

export const speedKmh = (f: RawFix): number | null =>
  f.speedMps === null || !Number.isFinite(f.speedMps) || f.speedMps < 0 ? null : f.speedMps * 3.6;

export function usable(f: RawFix): boolean {
  return (
    Number.isFinite(f.lat) &&
    Number.isFinite(f.lng) &&
    Math.abs(f.lat) <= 90 &&
    Math.abs(f.lng) <= 180 &&
    !(f.lat === 0 && f.lng === 0) &&
    Number.isFinite(f.atMs) &&
    (f.accuracyM === null || f.accuracyM <= MAX_ACCURACY_M)
  );
}

/**
 * ป้อน fix หนึ่งจุด (เรียงตามเวลา) → โหมดใหม่ + เก็บจุดนี้หรือไม่
 * `nextStop` = พิกัดจุดถัดไปของเที่ยว (ไม่มี = ไม่รู้ระยะ → ถือว่าห่าง)
 */
export function step(
  s: SamplerState,
  f: RawFix,
  nextStop: { lat: number; lng: number } | null,
): { state: SamplerState; mode: GpsMode; keep: boolean } {
  if (!usable(f) || (s.lastKept && f.atMs <= s.lastKept.atMs)) {
    return { state: s, mode: s.mode ?? 'far', keep: false };
  }
  const p: Pt = { lat: f.lat, lng: f.lng, atMs: f.atMs };
  const v = speedKmh(f);
  const still =
    !!s.anchor &&
    distanceM(s.anchor, p) <= PARK_RADIUS_M &&
    (v === null || v < PARK_SPEED_KMH) &&
    p.atMs >= s.anchor.atMs;
  const anchor = still ? s.anchor! : p;
  const parked = still && p.atMs - anchor.atMs >= PARK_AFTER_MS;
  const near = !!nextStop && distanceM(p, nextStop) < NEAR_STOP_M;
  const mode: GpsMode = parked ? 'parked' : near ? 'near' : 'far';

  let keep: boolean;
  if (!s.lastKept) keep = true;
  else {
    const dt = p.atMs - s.lastKept.atMs;
    // เพิ่งเข้าเขตใกล้จุด / ออกจากที่จอด = เก็บทันที (ผู้จัดรถเห็นว่าใกล้ถึง / รถออกแล้ว)
    if (mode === 'near' && s.mode !== 'near') keep = true;
    else if (s.mode === 'parked' && mode !== 'parked') keep = true;
    else if (mode === 'far')
      keep =
        dt >= KEEP_EVERY_MS.far - JITTER_MS ||
        (dt >= KEEP_EVERY_MS.near - JITTER_MS && distanceM(s.lastKept, p) >= FAR_KEEP_DISTANCE_M);
    else keep = dt >= KEEP_EVERY_MS[mode] - JITTER_MS;
  }
  return { state: { anchor, lastKept: keep ? p : s.lastKept, mode }, mode, keep };
}
