import {
  KEEP_EVERY_MS,
  PROFILES,
  initialSampler,
  step,
  type RawFix,
  type SamplerState,
} from './policy';

/** P2D-ST6-T04 GPS adaptive (docs/04 E2.2 · spec/04 DRV-062) — ตัดสินโหมด + จุดที่เก็บ */
const T0 = Date.parse('2026-12-05T08:00:00+07:00');
const STOP = { lat: 13.36, lng: 100.98 };
/** ละติจูด 0.001° ≈ 111 ม. */
const fix = (s: number, lat: number, lng: number, o: Partial<RawFix> = {}): RawFix => ({
  lat,
  lng,
  accuracyM: 8,
  speedMps: null,
  heading: null,
  atMs: T0 + s * 1000,
  ...o,
});

function run(fixes: RawFix[], next: { lat: number; lng: number } | null = STOP) {
  let st: SamplerState = initialSampler();
  const kept: number[] = [];
  const modes: string[] = [];
  for (const f of fixes) {
    const r = step(st, f, next);
    st = r.state;
    modes.push(r.mode);
    if (r.keep) kept.push((f.atMs - T0) / 1000);
  }
  return { kept, modes, st };
}

describe('GPS adaptive — policy', () => {
  it('ห่างจุดถัดไป (≥ 2 กม.) ขับช้า → เก็บทุก 2 นาที (docs/04 "ห่าง ทุก 2–5 นาที")', () => {
    // ทุก 30 วิ เคลื่อน 100 ม. (12 กม./ชม. — ไม่ใช่จอด) ห่างจุด ~ 60 กม.
    const fs = Array.from({ length: 21 }, (_, i) => fix(i * 30, 13.9 + i * 0.0009, 100.5));
    const r = run(fs);
    expect(r.kept).toEqual([0, 120, 240, 360, 480, 600]);
    expect(new Set(r.modes)).toEqual(new Set(['far']));
  });

  it('ห่างแต่วิ่งเร็ว → เก็บตามระยะ (≥ 1 กม. จากจุดล่าสุด) ไม่ต้องรอ 2 นาที', () => {
    // ทุก 30 วิ เคลื่อน ~1.1 กม. (130 กม./ชม.)
    const fs = Array.from({ length: 5 }, (_, i) => fix(i * 30, 13.9 + i * 0.01, 100.5));
    expect(run(fs).kept).toEqual([0, 30, 60, 90, 120]);
  });

  it('ใกล้จุดถัดไป < 2 กม. → เก็บทุก 15 วิ และเข้าเขตใกล้ = เก็บทันที', () => {
    const far = fix(0, 13.9, 100.98);
    const enter = fix(40, 13.375, 100.98); // ~1.67 กม. จากจุด — ยังไม่ครบ 2 นาทีจากจุดแรก
    const fs = [
      far,
      enter,
      ...Array.from({ length: 8 }, (_, i) => fix(55 + i * 15, 13.374 - i * 0.0005, 100.98)),
    ];
    const r = run(fs);
    expect(r.modes.slice(1)).toEqual(Array(9).fill('near'));
    expect(r.kept).toEqual([0, 40, 55, 70, 85, 100, 115, 130, 145, 160]);
    expect(KEEP_EVERY_MS.near).toBeGreaterThanOrEqual(15_000);
    expect(KEEP_EVERY_MS.near).toBeLessThanOrEqual(30_000);
  });

  it('จอด ≥ 3 นาที (แม้อยู่ใกล้จุด) → เก็บทุก 5 นาที · ออกจากที่จอด = เก็บทันที', () => {
    const still = Array.from({ length: 25 }, (_, i) =>
      fix(i * 30, 13.365 + (i % 2) * 0.0002, 100.98, { speedMps: 0 }),
    );
    const leave = fix(25 * 30, 13.375, 100.98, { speedMps: 8 });
    const r = run([...still, leave]);
    // 0–150 วิ ยังไม่ครบ 3 นาที = ใกล้จุด (เก็บทุก 15 วิ แต่ fix มาทุก 30 วิ) → 180 วิขึ้นไป จอด
    expect(r.modes[6]).toBe('parked');
    expect(r.kept).toEqual([0, 30, 60, 90, 120, 150, 450, 750]);
    expect(r.modes[25]).toBe('near');
  });

  it('ความเร็วเกิน 5 กม./ชม. ไม่นับเป็นจอดแม้ยังอยู่ในรัศมี 100 ม.', () => {
    const fs = Array.from({ length: 10 }, (_, i) => fix(i * 30, 13.9, 100.5, { speedMps: 3 }));
    expect(run(fs).modes.includes('parked')).toBe(false);
  });

  it('ไม่รู้พิกัดจุดถัดไป = ถือว่าห่าง · fix เสีย (0,0 / แม่นยำแย่กว่า 1 กม. / ย้อนเวลา) ทิ้ง', () => {
    const r = run(
      [
        fix(0, 13.37, 100.98),
        fix(10, 0, 0),
        fix(20, 13.37, 100.98, { accuracyM: 1500 }),
        fix(-5, 13.37, 100.98),
        fix(130, 13.372, 100.98),
      ],
      null,
    );
    expect(r.kept).toEqual([0, 130]);
    expect(r.modes[4]).toBe('far');
  });

  it('ค่าที่ขอจากระบบ: ใกล้ = แม่นยำสูง 15 วิ · ห่าง/จอด = balanced 30 วิ (ไม่เกิน 30 วิ — ค้างตอนอยู่เบื้องหลังยังได้ 15–30 วิ)', () => {
    expect(PROFILES.near).toEqual({ accuracy: 'high', intervalMs: 15_000 });
    expect(PROFILES.far).toEqual({ accuracy: 'balanced', intervalMs: 30_000 });
    expect(PROFILES.parked).toEqual({ accuracy: 'balanced', intervalMs: 30_000 });
  });
});
