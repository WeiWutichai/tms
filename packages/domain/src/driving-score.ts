/**
 * คะแนนการขับรายเดือน (spec/06 §13 FLT-M · ต้นแบบ TMS v4 `dscore`) — คำนวณจากจุด GPS จริงใน `vehicle_position` เท่านั้น
 *
 * แหล่งข้อมูล [DECISION — lead 5 ธ.ค. 2569, ย้อนได้ spec/12 §3 แถว P2-FLEET-DSCORE]: spec เขียน "P2 ต้องมี GPS connector" —
 * ตอนนี้มีจุด GPS จากแอปคนขับ (P2D-ST6-T04, `source = driver_app`) จึงใช้เป็นแหล่งข้อมูล; ตาม spec FLT-M §8
 * "ข้อมูลจากมือถือคนขับเท่านั้น → คำนวณเฉพาะขับเร็ว/ขับต่อเนื่อง และติดป้าย ข้อมูลจากมือถือ ความแม่นต่ำกว่า"
 * - เบรกแรง/เร่งแรง (ต้องใช้ event จาก GPS provider — FLT-240 ห้ามคำนวณเองจากจุด) และจอดติดเครื่อง (ต้องมี ignition)
 *   **ไม่มีข้อมูล** → ไม่คำนวณ ไม่หักคะแนน แสดง "—" (ห้ามแต่งตัวเลข) — [OPEN] รอ GPS connector
 *
 * กติกา (FLT-240/242 — ทุกค่าตั้งได้ `drivingScore.*`; ตัวเลข 80 กม./ชม., 4 ชม./30 นาที/8 ชม. = [OPEN] FLT-Q5 รอตรวจตัวบท):
 * - ช่วง (segment) = จุดติดกันของ**เที่ยวเดียวกัน** ห่างกัน ≤ 5 นาที · ความเร็วช่วง = ระยะเส้นตรง ÷ เวลา
 *   ตัดจุดที่ความแม่น > 100 ม. และจุดที่กระโดดเกิน 160 กม./ชม. (GPS เพี้ยน)
 * - กม. = Σ ระยะเส้นตรงระหว่างจุดติดกันของเที่ยวเดียวกัน (ช่องว่างข้อมูล > 5 นาทีนับเส้นตรง = ค่าต่ำสุดที่แน่ใจได้)
 * - ขับ = ช่วงที่ความเร็ว ≥ 5 กม./ชม. · ช่องว่างข้อมูล/ระหว่างเที่ยว = ไม่นับเป็นเวลาขับ และนับเป็นการพัก (เข้าข้างคนขับ — ไม่กล่าวหาเกินข้อมูล)
 * - ขับเร็วเกิน = จุดติดกันที่ความเร็ว (ของเครื่อง หรือของช่วงเมื่อเครื่องไม่ส่ง) > เพดาน ต่อเนื่อง ≥ 30 วินาที = 1 ครั้ง
 *   (ต้องมี ≥ 2 จุด — จุดเดียวยืนยันระยะเวลาไม่ได้)
 * - ขับต่อเนื่องเกินกำหนด = เวลาขับสะสมเกิน 4 ชม. โดยไม่มีช่วงไม่ขับต่อเนื่อง ≥ 30 นาที = 1 ครั้ง (นับใหม่หลังพักครบ)
 * - ชั่วโมงขับต่อวัน (เวลาไทย) เกิน 8 ชม. = นับวัน (แสดงอย่างเดียว — FLT-242 ไม่มีน้ำหนัก)
 * - คะแนน = max(0, 100 − น้ำหนักขับเร็ว × ครั้งต่อ 100 กม. − น้ำหนักขับต่อเนื่อง × ครั้ง) ปัดเป็นจำนวนเต็ม (FLT-242)
 *   ไม่มีระยะ = ไม่มีคะแนน · จัดอันดับเมื่อ ≥ 300 กม./เดือน
 * - ข้อมูลเพื่อโค้ช/จูงใจเท่านั้น (spec/08 "ไม่ตัดสินลงโทษอัตโนมัติ") — ระบบไม่ผูกผลใด ๆ กับคะแนน
 */
import { haversineKm } from './vehicle-tracking';

export interface DrivingScoreParams {
  /** เพดานความเร็ว (กม./ชม.) — FLT-240 ค่าเริ่ม 80 สำหรับรถบรรทุก */
  speedLimitKmh: number;
  /** ขับเร็วเกินต้องต่อเนื่องอย่างน้อย (วินาที) */
  speedingMinSeconds: number;
  /** ขับต่อเนื่องได้ไม่เกิน (นาที) */
  continuousMaxMinutes: number;
  /** พักต่อเนื่องอย่างน้อย (นาที) จึงเริ่มนับใหม่ */
  restMinMinutes: number;
  /** ชั่วโมงขับต่อวันไม่เกิน */
  dailyMaxHours: number;
  /** น้ำหนักขับเร็ว (ต่อครั้งต่อ 100 กม.) */
  weightSpeeding: number;
  /** น้ำหนักขับต่อเนื่องเกิน (ต่อครั้ง ไม่หารกม.) */
  weightContinuous: number;
  /** กม./เดือนขั้นต่ำเพื่อจัดอันดับ */
  minRankKm: number;
}

/** ค่าเริ่ม FLT-240/242 [PROPOSED/OPEN FLT-Q5] */
export const DRIVING_SCORE_DEFAULTS: DrivingScoreParams = {
  speedLimitKmh: 80,
  speedingMinSeconds: 30,
  continuousMaxMinutes: 240,
  restMinMinutes: 30,
  dailyMaxHours: 8,
  weightSpeeding: 5,
  weightContinuous: 10,
  minRankKm: 300,
};

/** "ขับ" = ความเร็ว ≥ 5 กม./ชม. (FLT-240) */
export const DRIVING_MIN_KMH = 5;
/** จุดห่างกันเกินนี้ = ช่องว่างข้อมูล (แอปส่งทุก 15–30 วินาที) */
export const DRIVING_MAX_GAP_MS = 5 * 60_000;
/** ตัดจุดที่ความแม่นแย่กว่านี้ (เมตร) */
export const DRIVING_MAX_ACCURACY_M = 100;
/** ความเร็วช่วงเกินนี้ = จุดเพี้ยน (ตัดจุดนั้น) */
export const DRIVING_MAX_PLAUSIBLE_KMH = 160;
/**
 * จุดถัดไปกระโดดจากจุดอ้างอิงติดกันครบเท่านี้ = จุดอ้างอิงเองที่เพี้ยน (เช่น จุดแรกของเที่ยวผิด)
 * → ทิ้งจุดอ้างอิง เริ่มนับใหม่จากจุดปัจจุบัน (ไม่นับระยะ/เวลาช่วงนั้น) — review 5 ธ.ค. 2569
 */
export const DRIVING_GLITCH_RESET = 2;

/** ระดับตามต้นแบบ specDs(): ดีมาก ≥ 85 · ปกติ 70–84 · ต้องปรับปรุง < 70 */
export const SCORE_TIERS = ['good', 'normal', 'poor'] as const;
export type ScoreTier = (typeof SCORE_TIERS)[number];
export function scoreTier(score: number): ScoreTier {
  return score >= 85 ? 'good' : score >= 70 ? 'normal' : 'poor';
}

export interface DrivingPoint {
  tripId: string;
  /** occurredAt (ms) */
  at: number;
  lat: number;
  lng: number;
  speedKmh: number | null;
  accuracyM: number | null;
}

export interface DrivingMetrics {
  km: number;
  drivingMinutes: number;
  drivingDays: number;
  dailyExceeded: number;
  speedingEvents: number;
  continuousEvents: number;
  trips: number;
  points: number;
}

/** วันที่เวลาไทย (UTC+7 ไม่มี DST) */
export const scoreDate = (ms: number): string =>
  new Date(ms + 7 * 3600_000).toISOString().slice(0, 10);

/**
 * ตัวชี้วัดของคนขับหนึ่งคนจากจุดของทุกเที่ยวในเดือน (ไม่ต้องเรียงมา — เรียงตามเวลาให้เอง)
 */
export function drivingMetrics(
  input: readonly DrivingPoint[],
  params: DrivingScoreParams = DRIVING_SCORE_DEFAULTS,
): DrivingMetrics {
  const pts = input
    .filter((p) => p.accuracyM == null || p.accuracyM <= DRIVING_MAX_ACCURACY_M)
    .slice()
    .sort((a, b) => a.at - b.at || (a.tripId < b.tripId ? -1 : a.tripId > b.tripId ? 1 : 0));
  const contMaxMs = params.continuousMaxMinutes * 60_000;
  const restMs = params.restMinMinutes * 60_000;
  const speedMinMs = params.speedingMinSeconds * 1000;
  let km = 0;
  let drivingMs = 0;
  const perDay = new Map<string, number>();
  let cont = 0;
  let contFlagged = false;
  let stop = 0;
  let continuousEvents = 0;
  let speedingEvents = 0;
  let run: { start: number; last: number; counted: boolean } | null = null;
  const trips = new Set<string>();
  let used = 0;
  let prev: DrivingPoint | null = null;
  let rejects = 0;

  for (const p of pts) {
    if (prev && p.at === prev.at && p.tripId === prev.tripId) continue; // ซ้ำ
    let segKmh: number | null = null;
    let contiguous = false;
    if (prev) {
      const dt = p.at - prev.at;
      if (prev.tripId === p.tripId && dt > 0) {
        const d = haversineKm(prev, p);
        const v = d / (dt / 3_600_000);
        if (v > DRIVING_MAX_PLAUSIBLE_KMH) {
          rejects += 1;
          // จุดเพี้ยน — ข้าม (prev คงเดิม) · กระโดดติดกันครบ N = prev เพี้ยนเอง → p เป็นจุดอ้างอิงใหม่
          if (rejects < DRIVING_GLITCH_RESET) continue;
          rejects = 0;
          prev = p;
          run = null;
          trips.add(p.tripId);
          used += 1;
          continue;
        }
        rejects = 0;
        km += d;
        if (dt <= DRIVING_MAX_GAP_MS) {
          contiguous = true;
          segKmh = v;
        }
      }
      // "ขับ" = ความเร็ว ≥ 5 (FLT-240): ความเร็วของเครื่องก่อน · ไม่ส่ง = ความเร็วของช่วง
      const moveKmh = contiguous ? (p.speedKmh ?? segKmh!) : null;
      if (moveKmh != null && moveKmh >= DRIVING_MIN_KMH) {
        drivingMs += dt;
        const day = scoreDate(p.at);
        perDay.set(day, (perDay.get(day) ?? 0) + dt);
        cont += dt;
        stop = 0;
        if (cont > contMaxMs && !contFlagged) {
          continuousEvents += 1;
          contFlagged = true;
        }
      } else if (dt > 0) {
        // จอด / ช่องว่างข้อมูล / ระหว่างเที่ยว = ไม่ขับ
        stop += dt;
        if (stop >= restMs) {
          cont = 0;
          contFlagged = false;
        }
      }
    }
    // ขับเร็วเกิน: ความเร็วของเครื่องก่อน · ไม่ส่ง = ความเร็วของช่วง
    const sp = p.speedKmh ?? segKmh;
    if (sp != null && sp > params.speedLimitKmh) {
      if (run && contiguous) run.last = p.at;
      else run = { start: p.at, last: p.at, counted: false };
      if (!run.counted && run.last - run.start >= speedMinMs && run.last > run.start) {
        speedingEvents += 1;
        run.counted = true;
      }
    } else run = null;
    trips.add(p.tripId);
    used += 1;
    prev = p;
  }

  const dailyMaxMs = params.dailyMaxHours * 3_600_000;
  return {
    km: Math.round(km * 100) / 100,
    drivingMinutes: Math.round(drivingMs / 60_000),
    drivingDays: [...perDay.values()].filter((ms) => ms > 0).length,
    dailyExceeded: [...perDay.values()].filter((ms) => ms > dailyMaxMs).length,
    speedingEvents,
    continuousEvents,
    trips: trips.size,
    points: used,
  };
}

export interface ScoreBreakdown {
  /** null = ไม่มีระยะ (ไม่มีคะแนน) */
  score: number | null;
  speedingPer100Km: number | null;
  /** คะแนนที่หักต่อหมวด (ทศนิยม 1 ตำแหน่ง) */
  speedingPenalty: number;
  continuousPenalty: number;
}

/** FLT-242 */
export function drivingScore(
  m: Pick<DrivingMetrics, 'km' | 'speedingEvents' | 'continuousEvents'>,
  params: DrivingScoreParams = DRIVING_SCORE_DEFAULTS,
): ScoreBreakdown {
  const continuousPenalty = params.weightContinuous * m.continuousEvents;
  if (!(m.km > 0))
    return { score: null, speedingPer100Km: null, speedingPenalty: 0, continuousPenalty };
  const per100 = (m.speedingEvents * 100) / m.km;
  const speedingPenalty = params.weightSpeeding * per100;
  const score = Math.max(0, Math.round(100 - speedingPenalty - continuousPenalty));
  return {
    score,
    speedingPer100Km: Math.round(per100 * 100) / 100,
    speedingPenalty: Math.round(speedingPenalty * 10) / 10,
    continuousPenalty,
  };
}

/**
 * อันดับ (FLT-242 ≥ minRankKm) — คะแนนมากก่อน, เท่ากันได้อันดับเดียวกัน (1, 1, 3) · ไม่ถึงเกณฑ์ = null
 */
export function rankScores<T extends { km: number; score: number | null }>(
  rows: readonly T[],
  minRankKm: number,
): Map<T, number> {
  const eligible = rows
    .filter((r) => r.score != null && r.km >= minRankKm)
    .slice()
    .sort((a, b) => b.score! - a.score!);
  const out = new Map<T, number>();
  eligible.forEach((r, i) => {
    const prev = eligible[i - 1];
    out.set(r, prev && prev.score === r.score ? out.get(prev)! : i + 1);
  });
  return out;
}

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
export const isScoreMonth = (s: string): boolean => MONTH_RE.test(s);
/** เดือนเวลาไทยของเวลา `ms` (YYYY-MM) */
export const scoreMonthOf = (ms: number): string => scoreDate(ms).slice(0, 7);
/** ช่วงเวลา [start, end) ของเดือน (เวลาไทย) เป็น ms */
export function scoreMonthRange(month: string): { start: number; end: number } {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const start = Date.UTC(y, m - 1, 1) - 7 * 3600_000;
  const end = Date.UTC(y, m, 1) - 7 * 3600_000;
  return { start, end };
}
export function shiftScoreMonth(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}
