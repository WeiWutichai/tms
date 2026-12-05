/**
 * P2D-ST6-T05 หน้าติดตามรถ — กฎคำนวณสถานะการติดตาม (spec/04 §1 EXE-A: EXE-003/005/006/007/008, §6 trackingState)
 * ฟังก์ชันบริสุทธิ์ (ไม่มี I/O) ใช้ทั้ง API (`GET /v1/tracking/vehicles`) และ test
 *
 * ขอบเขตตอนนี้ (ยังไม่มี routing provider / map matching / worker ส่ง event ธง):
 * - ETA = ระยะเส้นตรง × 1.3 ÷ 50 กม./ชม. (EXE-003 ทางสำรอง — ติดป้าย "โดยประมาณ" เสมอ) · ไม่มีตำแหน่ง = เวลาตามแผนของจุด
 * - ออกนอกเส้นทาง (EXE-006) ตรวจเฉพาะเที่ยวที่มี `trip.planned_route` — ไม่มี = ไม่ตรวจ (ไม่เดาจากเส้นตรง)
 * - คำนวณตอนอ่าน (ไม่เก็บธง/ไม่สร้างข้อยกเว้น `LATE_ETA` — EXE-020 อยู่นอกงานนี้)
 */

export const TRACKING_STATES = [
  'NOT_STARTED',
  'RUNNING',
  'LATE',
  'OFF_ROUTE',
  'LONG_STOP',
  'ARRIVED',
] as const;
export type TrackingState = (typeof TRACKING_STATES)[number];

export const TRACKING_FLAGS = ['late', 'off_route', 'long_stop', 'no_signal'] as const;
export type TrackingFlag = (typeof TRACKING_FLAGS)[number];

/** ค่าเกณฑ์ตาม spec/04 §1 (ค่าเริ่มต้น — ตั้งต่อ tenant ภายหลัง) */
export const TRACKING_RULES = {
  /** EXE-005 ค่าเผื่อหลังปลายช่วงนัด (นาที) */
  lateGraceMin: 15,
  /** EXE-006 ห่างเส้นทางแผน (กม.) ต่อเนื่อง (นาที) */
  offRouteKm: 2,
  offRouteMin: 10,
  /** EXE-006 accuracy เกินนี้ไม่ใช้คำนวณ */
  maxAccuracyM: 200,
  /** EXE-007 ความเร็วต่ำกว่า (กม./ชม.) ต่อเนื่อง (นาที) */
  longStopKmh: 5,
  longStopMin: 30,
  /** จุดที่ถือว่า "ไม่ขยับ" เมื่อไม่มีความเร็ว — ห่างจุดล่าสุดไม่เกิน (กม.) */
  stillKm: 0.15,
  /** EXE-008 ไม่มีตำแหน่งใหม่ (นาที) */
  noSignalMin: 30,
  /** EXE-003 ทางสำรอง: เส้นตรง × 1.3 ÷ 50 กม./ชม. */
  etaDetour: 1.3,
  etaKmh: 50,
  /** ช่วงตำแหน่งย้อนหลังที่ใช้ตรวจธง (นาที) — ≥ longStopMin + ส่วนเผื่อ */
  windowMin: 90,
} as const;

/** สถานะ stop ที่ปิดแล้ว (ไม่ใช่จุดถัดไป) */
const CLOSED_STOP = new Set(['COMPLETED', 'FAILED', 'SKIPPED']);
/** เที่ยวที่จบงานวิ่งแล้ว → "ถึงจุดแล้ว" */
const FINISHED_TRIP = new Set(['COMPLETED', 'COSTED', 'SETTLED']);

export interface LatLng {
  lat: number;
  lng: number;
}

export interface TrackPoint extends LatLng {
  speedKmh: number | null;
  accuracyM: number | null;
  occurredAt: Date;
}

export interface TrackStop {
  id: string;
  type: string;
  status: string;
  lat: number | null;
  lng: number | null;
  geofenceRadiusM: number | null;
  windowEnd: Date | null;
  plannedArrival: Date | null;
  arrivedAt: Date | null;
  /** ระยะช่วงวิ่งจากจุดก่อนหน้า (ST3-T16) — ไม่ทราบ = null */
  legDistanceKm: number | null;
}

export interface TrackInput {
  tripStatus: string;
  /** เรียงตามลำดับจุด (เฉพาะจุดที่ยังใช้) */
  stops: TrackStop[];
  /** ตำแหน่งของเที่ยว (ลำดับใดก็ได้) — ใช้ช่วง `windowMin` ล่าสุด */
  points: TrackPoint[];
  /** GeoJSON LineString coordinates [lng, lat][] — ไม่มี = ไม่ตรวจออกนอกเส้นทาง */
  plannedRoute: [number, number][] | null;
  now: Date;
}

export interface TrackResult {
  state: TrackingState;
  flags: TrackingFlag[];
  /** จุดถัดไป (ยังไม่ปิด) — ไม่มี = ปิดครบแล้ว */
  nextStopId: string | null;
  /** เวลาถึงจุดถัดไปโดยประมาณ — ไม่มีข้อมูลพอ = null */
  etaAt: Date | null;
  /** ช้ากว่าปลายช่วงนัด (นาที, ปัดขึ้น) เมื่อติดธง late */
  lateMinutes: number | null;
  /** ระยะเส้นตรงที่เหลือ (ตำแหน่ง → จุดถัดไป → จุดที่เหลือ) — ไม่มีตำแหน่ง/พิกัด = null */
  remainingKm: number | null;
  /** จอดนิ่งต่อเนื่อง (นาที) เมื่อติดธง long_stop */
  stoppedMinutes: number | null;
  /** ห่างเส้นทางแผน (กม.) เมื่อติดธง off_route */
  offRouteKm: number | null;
}

export function haversineKm(a: LatLng, b: LatLng): number {
  const r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r;
  const dLng = (b.lng - a.lng) * r;
  const x =
    Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(x)));
}

/** ระยะจากจุดถึงเส้น (กม.) — ฉายแบบ equirectangular ต่อช่วง (แม่นพอสำหรับเกณฑ์ 2 กม.) */
export function distanceToLineKm(p: LatLng, line: readonly [number, number][]): number | null {
  if (line.length === 0) return null;
  if (line.length === 1) return haversineKm(p, { lng: line[0]![0], lat: line[0]![1] });
  const kx = 111.32 * Math.cos((p.lat * Math.PI) / 180);
  const ky = 110.57;
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = [(line[i - 1]![0] - p.lng) * kx, (line[i - 1]![1] - p.lat) * ky];
    const [bx, by] = [(line[i]![0] - p.lng) * kx, (line[i]![1] - p.lat) * ky];
    const dx = bx - ax;
    const dy = by - ay;
    const len = dx * dx + dy * dy;
    const t = len === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len));
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}

/** EXE-003 ทางสำรอง: นาทีวิ่งจากระยะเส้นตรง */
export function fallbackEtaMinutes(km: number): number {
  return (km * TRACKING_RULES.etaDetour * 60) / TRACKING_RULES.etaKmh;
}

const hasCoord = (s: { lat: number | null; lng: number | null }): s is TrackStop & LatLng =>
  s.lat !== null && s.lng !== null;

/** ตำแหน่งใช้ได้ทางพิกัด (accuracy ไม่เกินเกณฑ์ / ไม่ระบุ) */
const accurate = (p: TrackPoint) =>
  p.accuracyM === null || p.accuracyM <= TRACKING_RULES.maxAccuracyM;

const minutes = (ms: number) => ms / 60_000;

/**
 * สถานะการติดตามของเที่ยว (spec/04 §1 §6) — ลำดับความสำคัญ: ถึงแล้ว > ยังไม่ออก > ออกนอกเส้นทาง > จอดนาน > ล่าช้า > กำลังวิ่ง
 * (ป้ายเดียวต่อเที่ยวตามต้นแบบ — ธงทั้งหมดอยู่ใน `flags`)
 */
export function deriveTracking(input: TrackInput): TrackResult {
  const R = TRACKING_RULES;
  const now = input.now.getTime();
  const pts = [...input.points].sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime());
  const last = pts[0] ?? null;
  const next = input.stops.find((s) => !CLOSED_STOP.has(s.status)) ?? null;
  const flags: TrackingFlag[] = [];
  const base: TrackResult = {
    state: 'RUNNING',
    flags,
    nextStopId: next?.id ?? null,
    etaAt: null,
    lateMinutes: null,
    remainingKm: null,
    stoppedMinutes: null,
    offRouteKm: null,
  };

  if (FINISHED_TRIP.has(input.tripStatus)) return { ...base, state: 'ARRIVED', nextStopId: null };

  // ระยะที่เหลือ: ตำแหน่ง → จุดถัดไป → จุดที่เหลือ (ใช้ระยะช่วงวิ่งที่ทราบ ไม่ทราบ = เส้นตรง)
  if (last && next && hasCoord(next)) {
    let km = haversineKm(last, next);
    let prev: TrackStop = next;
    for (const s of input.stops.slice(input.stops.indexOf(next) + 1)) {
      if (CLOSED_STOP.has(s.status)) continue;
      const leg = s.legDistanceKm ?? (hasCoord(prev) && hasCoord(s) ? haversineKm(prev, s) : null);
      if (leg === null) break;
      km += leg;
      prev = s;
    }
    base.remainingKm = Math.round(km * 10) / 10;
  }

  // ETA ของจุดถัดไป: ถึงแล้ว (ARRIVED) = เวลาถึง · มีตำแหน่ง + พิกัด = เส้นตรง (EXE-003) · ไม่มี = เวลาตามแผน
  if (next) {
    if (next.status === 'ARRIVED' && next.arrivedAt) base.etaAt = next.arrivedAt;
    else if (last && hasCoord(next) && input.tripStatus === 'IN_PROGRESS')
      base.etaAt = new Date(
        Math.max(now, last.occurredAt.getTime()) +
          fallbackEtaMinutes(haversineKm(last, next)) * 60_000,
      );
    else base.etaAt = next.plannedArrival;
  }

  if (input.tripStatus !== 'IN_PROGRESS') return { ...base, state: 'NOT_STARTED' };

  // EXE-005 ล่าช้า: ETA (หรือเวลานี้ถ้ายังไม่ถึง) เกินปลายช่วงนัด (ไม่มี = เวลาถึงตามแผน) + ค่าเผื่อ
  if (next && next.status !== 'ARRIVED') {
    const due = next.windowEnd ?? next.plannedArrival;
    if (due) {
      const expect = Math.max(now, base.etaAt?.getTime() ?? now);
      const over = minutes(expect - due.getTime());
      if (over > R.lateGraceMin) {
        flags.push('late');
        base.lateMinutes = Math.ceil(over);
      }
    }
  }

  // EXE-008 สัญญาณขาด (ธงอย่างเดียว — ไม่มีป้ายในต้นแบบ)
  if (!last || minutes(now - last.occurredAt.getTime()) >= R.noSignalMin) flags.push('no_signal');

  const recent = pts.filter((p) => minutes(now - p.occurredAt.getTime()) <= R.windowMin);

  // EXE-006 ออกนอกเส้นทาง: จุดล่าสุดต่อเนื่องที่ห่างเส้นแผน > 2 กม. ครอบช่วง ≥ 10 นาที
  if (input.plannedRoute && input.plannedRoute.length > 1) {
    const usable = recent.filter(accurate);
    let firstOff: TrackPoint | null = null;
    let lastKm: number | null = null;
    for (const p of usable) {
      const d = distanceToLineKm(p, input.plannedRoute);
      if (d === null || d <= R.offRouteKm) break;
      if (lastKm === null) lastKm = d;
      firstOff = p;
    }
    if (
      firstOff &&
      usable[0] &&
      minutes(usable[0].occurredAt.getTime() - firstOff.occurredAt.getTime()) >= R.offRouteMin
    ) {
      flags.push('off_route');
      base.offRouteKm = Math.round(lastKm! * 10) / 10;
    }
  }

  // EXE-007 จอดนาน: จุดล่าสุดต่อเนื่องที่ความเร็ว < 5 (ไม่มีความเร็ว = ไม่ขยับจากจุดล่าสุด) ครอบ ≥ 30 นาที นอก geofence ของจุดแวะ
  if (recent[0]) {
    const head = recent[0];
    let firstStill: TrackPoint | null = null;
    for (const p of recent) {
      const still =
        p.speedKmh !== null ? p.speedKmh < R.longStopKmh : haversineKm(p, head) <= R.stillKm;
      if (!still || haversineKm(p, head) > R.stillKm * 4) break;
      firstStill = p;
    }
    const span = firstStill
      ? minutes(head.occurredAt.getTime() - firstStill.occurredAt.getTime())
      : 0;
    const atStop = input.stops.some(
      (s) => hasCoord(s) && haversineKm(head, s) * 1000 <= (s.geofenceRadiusM ?? 200),
    );
    if (span >= R.longStopMin && !atStop) {
      flags.push('long_stop');
      base.stoppedMinutes = Math.floor(span);
    }
  }

  const state: TrackingState = flags.includes('off_route')
    ? 'OFF_ROUTE'
    : flags.includes('long_stop')
      ? 'LONG_STOP'
      : flags.includes('late')
        ? 'LATE'
        : 'RUNNING';
  return { ...base, state };
}
