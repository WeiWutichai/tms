import { describe, expect, it } from 'vitest';
import {
  DRIVING_SCORE_DEFAULTS,
  drivingMetrics,
  drivingScore,
  rankScores,
  scoreMonthOf,
  scoreMonthRange,
  scoreTier,
  shiftScoreMonth,
  type DrivingPoint,
} from './driving-score';

/** 1 องศาละติจูด ≈ 111.19 กม. — เดินทางขึ้นเหนือด้วยความเร็วคงที่ */
const KM_PER_DEG = 111.19;
const T0 = Date.UTC(2026, 10, 2, 0, 0, 0); // 2 พ.ย. 2569 07:00 น. ไทย

/** จุดทุก `stepS` วินาที ความเร็ว `kmh` นาน `minutes` นาที เริ่มที่ (at, lat) */
function drive(
  o: { at: number; lat: number; kmh: number; minutes: number; stepS?: number; trip?: string },
  deviceSpeed = true,
): DrivingPoint[] {
  const step = o.stepS ?? 30;
  const n = Math.round((o.minutes * 60) / step);
  const out: DrivingPoint[] = [];
  for (let i = 0; i <= n; i++) {
    const t = o.at + i * step * 1000;
    out.push({
      tripId: o.trip ?? 'T1',
      at: t,
      lat: o.lat + (o.kmh * ((i * step) / 3600)) / KM_PER_DEG,
      lng: 100.5,
      speedKmh: deviceSpeed ? o.kmh : null,
      accuracyM: 10,
    });
  }
  return out;
}
const last = (p: DrivingPoint[]) => p[p.length - 1]!;
const min = (m: number) => m * 60_000;

describe('คะแนนการขับ FLT-M (domain)', () => {
  it('กม. จากระยะระหว่างจุด + ชั่วโมงขับ (ความเร็ว ≥ 5)', () => {
    const a = drive({ at: T0, lat: 13, kmh: 60, minutes: 60 });
    const m = drivingMetrics(a);
    expect(m.km).toBeGreaterThan(59.5);
    expect(m.km).toBeLessThan(60.5);
    expect(m.drivingMinutes).toBe(60);
    expect(m.drivingDays).toBe(1);
    expect(m.trips).toBe(1);
    expect(m.speedingEvents).toBe(0);
    expect(m.continuousEvents).toBe(0);
  });

  it('เกณฑ์ตรวจรับ: ขับต่อเนื่อง 4 ชม. 20 นาที พัก 15 นาที แล้วขับต่อ → continuous_driving 1 ครั้ง', () => {
    const a = drive({ at: T0, lat: 13, kmh: 60, minutes: 260 });
    const restEnd = last(a).at + min(15);
    const rest = [
      { ...last(a), at: last(a).at + min(5) },
      { ...last(a), at: last(a).at + min(10) },
      { ...last(a), at: restEnd },
    ].map((p) => ({ ...p, speedKmh: 0 }));
    const b = drive({ at: restEnd + 30_000, lat: last(a).lat, kmh: 60, minutes: 60 });
    const m = drivingMetrics([...a, ...rest, ...b]);
    expect(m.continuousEvents).toBe(1);
  });

  it('พักครบ 30 นาทีแล้วขับเกินอีก = นับใหม่ (2 ครั้ง) · ขับ 4 ชม. พอดีไม่นับ', () => {
    const a = drive({ at: T0, lat: 13, kmh: 60, minutes: 250 });
    const restEnd = last(a).at + min(30);
    const rest = [0, 5, 10, 15, 20, 25, 30].map((x) => ({
      ...last(a),
      at: last(a).at + min(x),
      speedKmh: 0,
    }));
    const b = drive({ at: restEnd, lat: last(a).lat, kmh: 60, minutes: 250 });
    expect(drivingMetrics([...a, ...rest.slice(1), ...b.slice(1)]).continuousEvents).toBe(2);
    expect(drivingMetrics(drive({ at: T0, lat: 13, kmh: 60, minutes: 240 })).continuousEvents).toBe(
      0,
    );
  });

  it('ช่องว่างข้อมูล ≥ 30 นาที = นับเป็นการพัก (ไม่กล่าวหาเกินข้อมูล) และไม่นับเป็นเวลาขับ', () => {
    const a = drive({ at: T0, lat: 13, kmh: 60, minutes: 200 });
    const b = drive({ at: last(a).at + min(40), lat: last(a).lat + 0.3, kmh: 60, minutes: 100 });
    const m = drivingMetrics([...a, ...b]);
    expect(m.continuousEvents).toBe(0);
    expect(m.drivingMinutes).toBe(300);
    // ระยะเส้นตรงในช่องว่างยังนับเป็นกม. (ค่าต่ำสุดที่แน่ใจได้)
    expect(m.km).toBeGreaterThan(330);
  });

  it('ขับเร็วเกิน 80 ต่อเนื่อง ≥ 30 วินาที = 1 ครั้งต่อช่วง · จุดเดียวไม่นับ', () => {
    const a = drive({ at: T0, lat: 13, kmh: 70, minutes: 10 });
    const fast = drive({ at: last(a).at + 30_000, lat: last(a).lat, kmh: 95, minutes: 2 });
    const slow = drive({ at: last(fast).at + 30_000, lat: last(fast).lat, kmh: 70, minutes: 10 });
    const once = drivingMetrics([...a, ...fast, ...slow]);
    expect(once.speedingEvents).toBe(1);
    // จุดเดียวเกินเพดาน (ไม่มีจุดถัดไปที่ยังเกิน) = ยืนยัน 30 วินาทีไม่ได้
    const spike = [...a];
    spike[5] = { ...spike[5]!, speedKmh: 120 };
    expect(drivingMetrics(spike).speedingEvents).toBe(0);
    // เพดานตั้งได้
    expect(
      drivingMetrics([...a, ...fast, ...slow], { ...DRIVING_SCORE_DEFAULTS, speedLimitKmh: 100 })
        .speedingEvents,
    ).toBe(0);
  });

  it('เครื่องไม่ส่งความเร็ว → ใช้ความเร็วของช่วงจากระยะ/เวลา', () => {
    const fast = drive({ at: T0, lat: 13, kmh: 100, minutes: 3 }, false);
    expect(drivingMetrics(fast).speedingEvents).toBe(1);
  });

  it('ตัดจุดความแม่นต่ำ (> 100 ม.) และจุดกระโดด (> 160 กม./ชม.) · จุดต่างเที่ยวไม่ต่อระยะ', () => {
    const a = drive({ at: T0, lat: 13, kmh: 60, minutes: 10 });
    const bad = [...a];
    bad[3] = { ...bad[3]!, lat: 14, accuracyM: 500 };
    bad[6] = { ...bad[6]!, lat: 13.5 };
    const m = drivingMetrics(bad);
    expect(m.km).toBeGreaterThan(9.5);
    expect(m.km).toBeLessThan(10.5);
    const t2 = drive({ at: last(a).at + 60_000, lat: 15, kmh: 60, minutes: 10, trip: 'T2' });
    const two = drivingMetrics([...a, ...t2]);
    expect(two.trips).toBe(2);
    expect(two.km).toBeLessThan(21);
  });

  it('ชั่วโมงขับต่อวันเกิน 8 ชม. นับวัน (เวลาไทย)', () => {
    const p = { ...DRIVING_SCORE_DEFAULTS, continuousMaxMinutes: 10_000 };
    const day1 = drive({ at: T0, lat: 13, kmh: 50, minutes: 9 * 60, stepS: 60 });
    const day2 = drive({
      at: T0 + 86_400_000,
      lat: 13,
      kmh: 50,
      minutes: 2 * 60,
      stepS: 60,
      trip: 'T9',
    });
    const m = drivingMetrics([...day1, ...day2], p);
    expect(m.drivingDays).toBe(2);
    expect(m.dailyExceeded).toBe(1);
  });

  it('สูตรคะแนน FLT-242: 100 − 5 × ขับเร็ว/100 กม. − 10 × ขับต่อเนื่อง · ไม่มีระยะ = ไม่มีคะแนน · ไม่ติดลบ', () => {
    expect(drivingScore({ km: 1000, speedingEvents: 4, continuousEvents: 1 })).toEqual({
      score: 88,
      speedingPer100Km: 0.4,
      speedingPenalty: 2,
      continuousPenalty: 10,
    });
    expect(drivingScore({ km: 0, speedingEvents: 0, continuousEvents: 0 }).score).toBeNull();
    expect(drivingScore({ km: 10, speedingEvents: 5, continuousEvents: 3 }).score).toBe(0);
    // น้ำหนักตั้งได้
    expect(
      drivingScore(
        { km: 500, speedingEvents: 5, continuousEvents: 0 },
        { ...DRIVING_SCORE_DEFAULTS, weightSpeeding: 2 },
      ).score,
    ).toBe(98);
  });

  it('ระดับตามต้นแบบ + อันดับเฉพาะ ≥ 300 กม. (คะแนนเท่ากันอันดับเดียวกัน)', () => {
    expect([scoreTier(85), scoreTier(84), scoreTier(70), scoreTier(69)]).toEqual([
      'good',
      'normal',
      'normal',
      'poor',
    ]);
    const a = { km: 1200, score: 90 };
    const b = { km: 800, score: 90 };
    const c = { km: 400, score: 75 };
    const d = { km: 200, score: 99 }; // เกณฑ์ตรวจรับ: 200 กม. มีคะแนนแต่ไม่อยู่ใน ranking
    const r = rankScores([c, d, a, b], 300);
    expect([r.get(a), r.get(b), r.get(c), r.get(d)]).toEqual([1, 1, 3, undefined]);
  });

  it('เดือนเวลาไทย', () => {
    expect(scoreMonthOf(Date.UTC(2026, 10, 30, 17, 30))).toBe('2026-12');
    const r = scoreMonthRange('2026-11');
    expect(new Date(r.start).toISOString()).toBe('2026-10-31T17:00:00.000Z');
    expect(new Date(r.end).toISOString()).toBe('2026-11-30T17:00:00.000Z');
    expect(shiftScoreMonth('2026-01', -1)).toBe('2025-12');
  });
  it('จุดแรกของเที่ยวเพี้ยน: จุดถัดไปกระโดดจากจุดนั้นติดกัน 2 จุด → ทิ้งจุดแรก นับต่อจากจุดที่ถูก (review)', () => {
    const a = drive({ at: T0, lat: 13, kmh: 60, minutes: 30 });
    const bad = [{ ...a[0]!, lat: 14.5 }, ...a.slice(1)];
    const m = drivingMetrics(bad);
    // เดิม: ทุกจุดถูกตัดเพราะกระโดดจากจุดแรก → 0 กม.
    expect(m.km).toBeGreaterThan(27);
    expect(m.km).toBeLessThan(30.5);
    expect(m.drivingMinutes).toBeGreaterThanOrEqual(27);
  });

  it('"ขับ" ใช้ความเร็วของเครื่องก่อน (≥ 5) แล้วจึงใช้ความเร็วของช่วง (review)', () => {
    // GPS จอดนิ่งแต่จุดไหล ~ 10 กม./ชม. — เครื่องบอก 0 = ไม่ขับ
    const drift = drive({ at: T0, lat: 13, kmh: 10, minutes: 60 }).map((p) => ({
      ...p,
      speedKmh: 0,
    }));
    expect(drivingMetrics(drift).drivingMinutes).toBe(0);
    // เครื่องบอก 20 แม้จุดแทบไม่ขยับ = ขับ
    const slow = drive({ at: T0, lat: 13, kmh: 1, minutes: 30 }).map((p) => ({
      ...p,
      speedKmh: 20,
    }));
    expect(drivingMetrics(slow).drivingMinutes).toBe(30);
    // เครื่องไม่ส่ง = ความเร็วของช่วง
    expect(
      drivingMetrics(drive({ at: T0, lat: 13, kmh: 1, minutes: 30 }, false)).drivingMinutes,
    ).toBe(0);
  });
});
