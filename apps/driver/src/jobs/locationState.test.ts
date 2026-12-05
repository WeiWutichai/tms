import { ApiProblemError, NetworkError } from '../api/errors';
import type { DriverLocationState } from '../api/types';
import { fakeLocation } from './location';
import { createJobsStore } from './store';
import { today } from './testing';

/**
 * DRV-243 แอปรายงานสถานะตำแหน่งของเครื่อง (`PUT /v1/driver/location-state`) — ผู้จ่ายงานเห็นป้าย "คนขับปิดตำแหน่ง"
 * ส่งตอนเริ่มจอ + เมื่อสถานะเปลี่ยน (ตรวจซ้ำสถานะเดิมไม่ส่ง) · เน็ตหลุด = ส่งใหม่รอบถัดไป
 */
function setup() {
  const sent: DriverLocationState[] = [];
  let fail: Error | null = null;
  const location = fakeLocation({ status: 'on' });
  const store = createJobsStore({
    api: {
      today: async () => ({ data: today(), notModified: false, etag: null }),
      changeVehicle: async () => {
        throw new Error('unused');
      },
      locationState: async (state, occurredAt) => {
        expect(Number.isFinite(Date.parse(occurredAt))).toBe(true);
        if (fail) throw fail;
        sent.push(state);
        return { state, occurredAt, applied: true };
      },
    },
    workspace: () => null,
    location,
  });
  return { store, sent, location, failWith: (e: Error | null) => (fail = e) };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('DRV-243 รายงานสถานะตำแหน่งของเครื่อง', () => {
  it('ยังไม่เคยดึง /today สำเร็จ = ไม่ส่ง (ไม่เป็นคำขอแรกตอนเปิดแอป)', async () => {
    const s = setup();
    await s.store.checkGps();
    await flush();
    expect(s.sent).toEqual([]);
  });

  it('เริ่มจอ (หลัง /today สำเร็จ) = ส่ง ON · ตรวจซ้ำไม่ส่ง · ปิด GPS = SERVICE_OFF · ถอนสิทธิ์ = PERMISSION_DENIED', async () => {
    const s = setup();
    await s.store.start();
    await flush();
    expect(s.sent).toEqual(['ON']);
    await s.store.checkGps();
    await flush();
    expect(s.sent).toEqual(['ON']);
    s.location.set({ status: 'off' });
    await s.store.checkGps();
    s.location.set({ status: 'denied' });
    await s.store.checkGps();
    await flush();
    expect(s.sent).toEqual(['ON', 'SERVICE_OFF', 'PERMISSION_DENIED']);
    s.store.stop();
  });

  it('เน็ตหลุด → ส่งใหม่รอบตรวจถัดไป · ปัญหาอื่น (422) ไม่ส่งซ้ำจนกว่าสถานะเปลี่ยน', async () => {
    const s = setup();
    s.failWith(new NetworkError());
    await s.store.start();
    await flush();
    expect(s.sent).toEqual([]);
    s.failWith(null);
    await s.store.checkGps();
    await flush();
    expect(s.sent).toEqual(['ON']);

    s.failWith(
      new ApiProblemError({ status: 422, code: 'validation_failed', title: 'x' } as never),
    );
    s.location.set({ status: 'off' });
    await s.store.checkGps();
    await flush();
    s.failWith(null);
    await s.store.checkGps();
    await flush();
    expect(s.sent).toEqual(['ON']);
    s.location.set({ status: 'on' });
    await s.store.checkGps();
    await flush();
    expect(s.sent).toEqual(['ON', 'ON']);
  });
});
