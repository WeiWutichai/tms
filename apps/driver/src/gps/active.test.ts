import { SITE_A, SITE_B, today, trip } from '../jobs/testing';
import { activeTrip } from './active';

/** เที่ยวที่ต้องส่งตำแหน่ง (DRV-242) จาก /today + event ในเครื่อง */
describe('activeTrip', () => {
  it('ไม่มีข้อมูล / เที่ยวยังไม่เริ่ม / รอปล่อยรถ / จบ / ยกเลิก → null', () => {
    expect(activeTrip(null, [])).toBeNull();
    for (const status of ['DISPATCHED', 'ASSIGNED', 'COMPLETED', 'CANCELLED'] as const)
      expect(activeTrip(today({ trips: [trip({ id: 't1', status })] }), [])).toBeNull();
  });

  it('server บอก IN_PROGRESS → จุดถัดไป = จุดแรกที่ยังไม่จบ', () => {
    const d = today({ trips: [trip({ id: 't1', status: 'IN_PROGRESS' })] });
    expect(activeTrip(d, [])).toMatchObject({ tripId: 't1', nextStop: SITE_A });
    expect(activeTrip(d, [])).toMatchObject({
      serverInProgress: true,
      asOf: Date.parse('2026-12-01T01:00:00.000Z'),
    });
    const ev = [{ tripStopId: 't1-p', type: 'LOADED' as const, occurredAt: 'x' }];
    expect(activeTrip(d, ev)).toMatchObject({ tripId: 't1', nextStop: SITE_B });
  });

  it('กด "เริ่มงาน" ในเครื่อง (DEPART ยังไม่ถึง server) → นับว่ากำลังวิ่ง (offline-first)', () => {
    const d = today({ trips: [trip({ id: 't1', status: 'DISPATCHED' })] });
    const ev = [{ tripStopId: 't1-p', type: 'DEPART' as const, occurredAt: 'x' }];
    expect(activeTrip(d, ev)?.tripId).toBe('t1');
  });

  it('ทุกจุดจบในเครื่องแล้ว (server ยังไม่ปิด) → หยุด', () => {
    const d = today({ trips: [trip({ id: 't1', status: 'IN_PROGRESS' })] });
    const ev = [
      { tripStopId: 't1-p', type: 'LOADED' as const, occurredAt: 'x' },
      {
        tripStopId: 't1-d',
        type: 'COMPLETE' as const,
        outcome: 'DELIVERED' as const,
        occurredAt: 'y',
      },
    ];
    expect(activeTrip(d, ev)).toBeNull();
  });

  it('สถานที่ไม่มีพิกัด → nextStop null (ถือว่าห่าง)', () => {
    const t1 = trip({ id: 't1', status: 'IN_PROGRESS' });
    t1.stops[0]!.site.lat = null;
    t1.stops[0]!.site.lng = null;
    expect(activeTrip(today({ trips: [t1] }), [])).toMatchObject({ tripId: 't1', nextStop: null });
  });
});
