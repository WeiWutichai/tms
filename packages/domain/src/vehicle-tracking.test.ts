import { describe, expect, it } from 'vitest';
import {
  deriveTracking,
  distanceToLineKm,
  fallbackEtaMinutes,
  haversineKm,
  type TrackInput,
  type TrackPoint,
  type TrackStop,
} from './vehicle-tracking';

const NOW = new Date('2026-12-05T03:00:00Z'); // 10:00 เวลาไทย
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000);
const later = (min: number) => new Date(NOW.getTime() + min * 60_000);

const stop = (o: Partial<TrackStop> & { id: string }): TrackStop => ({
  type: 'DELIVERY',
  status: 'PENDING',
  lat: null,
  lng: null,
  geofenceRadiusM: 200,
  windowEnd: null,
  plannedArrival: null,
  arrivedAt: null,
  legDistanceKm: null,
  ...o,
});
const pt = (
  min: number,
  lat: number,
  lng: number,
  extra: Partial<TrackPoint> = {},
): TrackPoint => ({
  lat,
  lng,
  speedKmh: 60,
  accuracyM: 10,
  occurredAt: ago(min),
  ...extra,
});

/** จุดรับที่บางนา (ปิดแล้ว) → จุดส่งที่ชลบุรี (~ 60 กม.) */
const PICK = stop({ id: 'p', type: 'PICKUP', status: 'COMPLETED', lat: 13.668, lng: 100.605 });
const DROP = stop({ id: 'd', lat: 13.361, lng: 100.984, windowEnd: later(120) });
const base = (o: Partial<TrackInput> = {}): TrackInput => ({
  tripStatus: 'IN_PROGRESS',
  stops: [PICK, DROP],
  points: [pt(1, 13.6, 100.7)],
  plannedRoute: null,
  now: NOW,
  ...o,
});

describe('P2D-ST6-T05 สถานะการติดตาม (spec/04 §1 EXE-A)', () => {
  it('ระยะ/ETA ทางสำรอง: เส้นตรง × 1.3 ÷ 50 กม./ชม. (EXE-003)', () => {
    expect(haversineKm({ lat: 13.7, lng: 100.5 }, { lat: 13.7, lng: 100.5 })).toBe(0);
    expect(haversineKm({ lat: 13.0, lng: 100.0 }, { lat: 14.0, lng: 100.0 })).toBeCloseTo(111.2, 0);
    expect(fallbackEtaMinutes(50)).toBeCloseTo(78, 5);
  });

  it('ระยะถึงเส้น: บนเส้น ≈ 0 · ห่างตั้งฉาก ≈ ระยะจริง', () => {
    const line: [number, number][] = [
      [100.0, 13.0],
      [100.0, 14.0],
    ];
    expect(distanceToLineKm({ lat: 13.5, lng: 100.0 }, line)).toBeCloseTo(0, 3);
    expect(distanceToLineKm({ lat: 13.5, lng: 100.03 }, line)).toBeCloseTo(3.25, 1);
    expect(distanceToLineKm({ lat: 13.5, lng: 100 }, [])).toBeNull();
  });

  it('กำลังวิ่ง: มีตำแหน่ง → ETA โดยประมาณ + ระยะที่เหลือ · จุดถัดไป = จุดแรกที่ยังไม่ปิด', () => {
    const r = deriveTracking(base());
    expect(r.state).toBe('RUNNING');
    expect(r.flags).toEqual([]);
    expect(r.nextStopId).toBe('d');
    expect(r.remainingKm).toBeGreaterThan(40);
    expect(r.etaAt!.getTime()).toBeGreaterThan(NOW.getTime());
  });

  it('ถึงจุดแล้ว: เที่ยว COMPLETED/COSTED/SETTLED', () => {
    for (const s of ['COMPLETED', 'COSTED', 'SETTLED'])
      expect(deriveTracking(base({ tripStatus: s })).state).toBe('ARRIVED');
  });

  it('ยังไม่ออก: DISPATCHED → ETA = เวลาตามแผนของจุด ไม่ติดธง', () => {
    const r = deriveTracking(
      base({
        tripStatus: 'DISPATCHED',
        points: [],
        stops: [{ ...PICK, status: 'PENDING', plannedArrival: later(30) }, DROP],
      }),
    );
    expect(r.state).toBe('NOT_STARTED');
    expect(r.nextStopId).toBe('p');
    expect(r.etaAt).toEqual(later(30));
    expect(r.flags).toEqual([]);
  });

  it('ล่าช้า (EXE-005): ETA เกินปลายช่วงนัด + 15 นาที → late + นาทีที่ช้า', () => {
    const r = deriveTracking(base({ stops: [PICK, { ...DROP, windowEnd: ago(10) }] }));
    expect(r.state).toBe('LATE');
    expect(r.flags).toContain('late');
    expect(r.lateMinutes).toBeGreaterThan(15);
    // เกินไม่ถึงค่าเผื่อ → ไม่ล่าช้า
    const ok = deriveTracking(
      base({ points: [pt(1, 13.362, 100.984)], stops: [PICK, { ...DROP, windowEnd: ago(10) }] }),
    );
    expect(ok.flags).not.toContain('late');
  });

  it('ล่าช้า: ไม่มีตำแหน่ง ใช้เวลานี้เทียบกับปลายช่วงนัด + ติดธงสัญญาณขาด', () => {
    const r = deriveTracking(base({ points: [], stops: [PICK, { ...DROP, windowEnd: ago(40) }] }));
    expect(r.state).toBe('LATE');
    expect(r.flags).toEqual(['late', 'no_signal']);
    expect(r.remainingKm).toBeNull();
  });

  it('สัญญาณขาด (EXE-008): ตำแหน่งล่าสุด ≥ 30 นาที', () => {
    expect(deriveTracking(base({ points: [pt(31, 13.6, 100.7)] })).flags).toContain('no_signal');
    expect(deriveTracking(base({ points: [pt(29, 13.6, 100.7)] })).flags).not.toContain(
      'no_signal',
    );
  });

  it('จอดนาน (EXE-007): ความเร็ว < 5 ต่อเนื่อง ≥ 30 นาที นอก geofence', () => {
    const still = [0, 10, 20, 32].map((m) => pt(m, 13.5, 100.8, { speedKmh: 0 }));
    const r = deriveTracking(base({ points: still }));
    expect(r.state).toBe('LONG_STOP');
    expect(r.stoppedMinutes).toBe(32);
    // ไม่ถึง 30 นาที
    expect(deriveTracking(base({ points: still.slice(0, 3) })).flags).not.toContain('long_stop');
    // จอดใน geofence ของจุดส่ง = รอลงของ ไม่ใช่จอดนาน
    const atDrop = [0, 10, 20, 32].map((m) => pt(m, 13.361, 100.984, { speedKmh: 0 }));
    expect(deriveTracking(base({ points: atDrop })).flags).not.toContain('long_stop');
    // ไม่มีความเร็ว: ใช้ระยะจากจุดล่าสุด
    const noSpeed = [0, 15, 31].map((m) => pt(m, 13.5, 100.8, { speedKmh: null }));
    expect(deriveTracking(base({ points: noSpeed })).flags).toContain('long_stop');
  });

  it('ออกนอกเส้นทาง (EXE-006): > 2 กม. ต่อเนื่อง ≥ 10 นาที · ไม่มีเส้นทางแผน = ไม่ตรวจ', () => {
    const route: [number, number][] = [
      [100.605, 13.668],
      [100.984, 13.361],
    ];
    const off = [0, 5, 11].map((m) => pt(m, 13.62, 100.75));
    const r = deriveTracking(base({ points: off, plannedRoute: route }));
    expect(r.state).toBe('OFF_ROUTE');
    expect(r.offRouteKm).toBeGreaterThan(2);
    expect(deriveTracking(base({ points: off, plannedRoute: null })).flags).not.toContain(
      'off_route',
    );
    // ไม่ครบ 10 นาที
    expect(
      deriveTracking(base({ points: off.slice(0, 2), plannedRoute: route })).flags,
    ).not.toContain('off_route');
    // accuracy > 200 ม. ไม่ใช้
    const fuzzy = off.map((p) => ({ ...p, accuracyM: 500 }));
    expect(deriveTracking(base({ points: fuzzy, plannedRoute: route })).flags).not.toContain(
      'off_route',
    );
  });
});
