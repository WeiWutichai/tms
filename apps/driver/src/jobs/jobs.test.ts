import { deriveTrip, hasOpenJob, homeTrips, localEvents, planSignature } from './derive';
import { checkGeofence, distanceM, formatDistance } from './geo';
import { addressText, mapsUrl, telUrl } from './links';
import { AT_A, NEAR_A_1200, SITE_A, stop, today, trip } from './testing';

const ev = (
  tripStopId: string,
  type: 'DEPART' | 'ARRIVE' | 'LOADED' | 'COMPLETE' | 'FAIL',
  outcome?: 'DELIVERED' | 'PARTIAL',
) => ({
  tripStopId,
  type,
  outcome: outcome ?? null,
  occurredAt: '2026-12-01T01:00:00.000Z',
});

describe('geofence (docs/04 E2 Geofence · DRV-110 / DRV-243 · spec/04 §9 ข้อ 8)', () => {
  it('ระยะ haversine ≈ 1.2 กม. และรูปแบบ "1.2 กม." / "850 ม."', () => {
    expect(Math.round(distanceM(SITE_A, NEAR_A_1200))).toBeGreaterThan(1190);
    expect(Math.round(distanceM(SITE_A, NEAR_A_1200))).toBeLessThan(1210);
    expect(formatDistance(1201)).toEqual({ value: '1.2', unit: 'km' });
    expect(formatDistance(12_345)).toEqual({ value: '12.3', unit: 'km' });
    expect(formatDistance(846)).toEqual({ value: '850', unit: 'm' });
    expect(formatDistance(2)).toEqual({ value: '10', unit: 'm' });
  });

  it('ในรัศมี / นอกรัศมี / ไม่มี GPS / สถานที่ไม่มีพิกัด', () => {
    const site = trip({ id: 'x' }).stops[0]!.site;
    expect(checkGeofence(site, AT_A).kind).toBe('inside');
    const out = checkGeofence(site, NEAR_A_1200);
    expect(out.kind).toBe('outside');
    expect(out.kind === 'outside' && out.radiusM).toBe(300);
    expect(checkGeofence(site, null).kind).toBe('noGps');
    expect(checkGeofence({ ...site, lat: null, lng: null }, null).kind).toBe('noSite');
    // รัศมี 0 / ไม่ตั้ง → ค่าเริ่ม 200 ม. (เท่า server) หรือ appSettings.geofenceDefaultM ของบริษัท
    const at250 = { lat: SITE_A.lat + 0.00225, lng: SITE_A.lng, accuracyM: 5 };
    expect(checkGeofence({ ...site, geofenceRadiusM: 0 }, AT_A).kind).toBe('inside');
    expect(checkGeofence({ ...site, geofenceRadiusM: 0 }, at250).kind).toBe('outside');
    expect(checkGeofence({ ...site, geofenceRadiusM: 0 }, at250, 300).kind).toBe('inside');
    expect(checkGeofence(site, at250, 100).kind).toBe('inside'); // สถานที่ตั้งรัศมีเอง (300) ชนะค่าเริ่ม
  });
});

describe('ลิงก์นำทาง / โทร', () => {
  it('Google Maps URL ด้วยพิกัด · ไม่มีพิกัด → ที่อยู่ข้อความ · ไม่มีที่อยู่ → ชื่อสถานที่', () => {
    const site = trip({ id: 'x' }).stops[0]!.site;
    expect(mapsUrl(site)).toBe(
      'https://www.google.com/maps/dir/?api=1&destination=13.7%2C100.5&travelmode=driving',
    );
    expect(mapsUrl({ ...site, lat: null, lng: null })).toBe(
      'https://www.google.com/maps/dir/?api=1&destination=88%2F12%20Bangna%20Bangkok&travelmode=driving',
    );
    expect(mapsUrl({ ...site, lat: null, lng: null, address: null })).toContain('Bangna%20DC');
    expect(addressText({ line1: ' a ', district: 'b', province: '' })).toBe('a b');
  });
  it('dialer: เก็บตัวเลข/+ · ไม่มีเบอร์ = null', () => {
    expect(telUrl('02-300-4100')).toBe('tel:023004100');
    expect(telUrl('+66 81 234 5678')).toBe('tel:+66812345678');
    expect(telUrl(null)).toBeNull();
    expect(telUrl('—')).toBeNull();
  });
});

describe('สถานะงาน = /today ทับด้วย event ในเครื่อง (optimistic)', () => {
  it('รอเริ่ม → DEPART = กำลังไปจุดแรก → ARRIVE = ถึงแล้ว → LOADED = ขึ้นของแล้ว ไปจุดส่ง', () => {
    const t = trip({ id: 't1' });
    let v = deriveTrip(t, []);
    expect([v.phase, v.badge, v.cur, v.stops[0]!.phase]).toEqual([
      'waitStart',
      'waitStart',
      0,
      'waiting',
    ]);
    v = deriveTrip(t, [ev('t1-p', 'DEPART')]);
    expect([v.phase, v.badge, v.stops[0]!.badge]).toEqual(['active', 'enRoute', 'enRoute']);
    v = deriveTrip(t, [ev('t1-p', 'DEPART'), ev('t1-p', 'ARRIVE')]);
    expect([v.badge, v.stops[0]!.badge]).toEqual(['arrived', 'arrived']);
    v = deriveTrip(t, [ev('t1-p', 'DEPART'), ev('t1-p', 'ARRIVE'), ev('t1-p', 'LOADED')]);
    expect([v.cur, v.stops[0]!.badge, v.stops[1]!.phase, v.badge]).toEqual([
      1,
      'loaded',
      'waiting',
      'enRoute',
    ]);
    v = deriveTrip(t, [ev('t1-p', 'LOADED'), ev('t1-d', 'COMPLETE', 'PARTIAL')]);
    expect([v.phase, v.badge, v.cur, v.stops[1]!.badge]).toEqual(['done', 'sent', -1, 'partial']);
  });

  it('server ก้าวหน้ากว่า event ในเครื่อง → ใช้ของ server (ไม่ย้อน) · IN_PROGRESS ไม่มี DEPART ในเครื่อง = กำลังไปจุดแรก', () => {
    const t = trip({ id: 't1', status: 'IN_PROGRESS' });
    expect(deriveTrip(t, []).stops[0]!.phase).toBe('enRoute');
    const arrived = trip({
      id: 't1',
      status: 'IN_PROGRESS',
      stops: [
        stop({ id: 't1-p', sequence: 1, type: 'PICKUP', status: 'ARRIVED' }),
        stop({ id: 't1-d', sequence: 2 }),
      ],
    });
    expect(deriveTrip(arrived, [ev('t1-p', 'DEPART')]).stops[0]!.phase).toBe('arrived');
    const failed = trip({
      id: 't1',
      stops: [
        stop({ id: 'a', sequence: 1, type: 'PICKUP', status: 'COMPLETED' }),
        stop({ id: 'b', sequence: 2, status: 'FAILED' }),
        stop({ id: 'c', sequence: 3, status: 'SKIPPED' }),
      ],
    });
    expect(deriveTrip(failed, []).stops.map((s) => s.badge)).toEqual([
      'loaded',
      'failed',
      'skipped',
    ]);
  });

  it('ยกเลิก / ยังไม่ปล่อยรถ · เลขงาน ลูกค้า เส้นทาง เวลา จุดส่ง น้ำหนัก', () => {
    expect(deriveTrip(trip({ id: 't1', status: 'CANCELLED' }), []).badge).toBe('cancelled');
    expect(deriveTrip(trip({ id: 't1', status: 'ASSIGNED' }), []).phase).toBe('assigned');
    const v = deriveTrip(trip({ id: 't1' }), []);
    expect([v.no, v.customer, v.from, v.to, v.time, v.deliveries, v.weightKg]).toEqual([
      'DO-t1',
      'Siam Plastic',
      'Bangkok',
      'Chonburi',
      '08:00',
      1,
      8600,
    ]);
  });

  it('M2: วันนี้ + เมื่อวานที่ยังไม่จบ · ไม่แสดงพรุ่งนี้ · ยกเลิกที่รับทราบแล้วหาย · เรียง กำลังทำ → รอเริ่ม → จบ', () => {
    const d = today({
      trips: [
        trip({ id: 'done', status: 'COMPLETED' }),
        trip({ id: 'later', plannedStartAt: '2026-12-01T13:00:00+07:00' }),
        trip({ id: 'run', status: 'IN_PROGRESS', plannedStartAt: '2026-12-01T15:00:00+07:00' }),
        trip({ id: 'y-open', tripDate: '2026-11-30' }),
        trip({ id: 'y-done', tripDate: '2026-11-30', status: 'COMPLETED' }),
        trip({ id: 'tomorrow', tripDate: '2026-12-02' }),
        trip({ id: 'cx', status: 'CANCELLED' }),
        trip({ id: 'cx-acked', status: 'CANCELLED' }),
      ],
    });
    const list = homeTrips(d, [], new Set(['cx-acked']));
    expect(list.map((v) => v.trip.id)).toEqual(['run', 'y-open', 'later', 'done', 'cx']);
    expect(hasOpenJob(list)).toBe(true);
    expect(
      hasOpenJob(
        homeTrips(today({ trips: [trip({ id: 'd', status: 'COMPLETED' })] }), [], new Set()),
      ),
    ).toBe(false);
  });

  it('localEvents ข้ามรายการที่ server ปฏิเสธ / ส่งไม่ได้ถาวร · planSignature เปลี่ยนเมื่อแผนเปลี่ยน', () => {
    const body = { tripStopId: 's', type: 'ARRIVE', occurredAt: 'x' };
    expect(
      localEvents([
        { kind: 'event', state: 'synced', resultStatus: 'applied', body },
        { kind: 'event', state: 'synced', resultStatus: 'rejected', body },
        { kind: 'event', state: 'failed', resultStatus: null, body },
        { kind: 'odometerReading', state: 'pending', resultStatus: null, body },
      ]),
    ).toHaveLength(1);
    const a = trip({ id: 't1' });
    expect(planSignature(a)).toBe(planSignature(trip({ id: 't1' })));
    expect(planSignature(a)).not.toBe(
      planSignature(trip({ id: 't1', plannedStartAt: '2026-12-01T09:00:00+07:00' })),
    );
    // สถานะ/เวลาถึงจริงไม่ใช่ "แผน" — ไม่นับเป็นงานถูกแก้
    expect(planSignature(a)).toBe(planSignature(trip({ id: 't1', status: 'IN_PROGRESS' })));
  });
});
