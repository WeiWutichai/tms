import { migrate } from '../offline/db';
import { nodeSqlite } from '../offline/testing';
import { fakePush, syncPushToken } from './push';

/** P2D-ST2-T06 ส่ง token ของเครื่องเมื่อเปลี่ยนเท่านั้น (ต่อ driver_device ของ server) */
describe('syncPushToken', () => {
  it('ครั้งแรกส่ง · ซ้ำไม่ส่ง · token หมุน/ให้สิทธิ์ภายหลังส่งใหม่ · ปิดสิทธิ์ส่ง null · login ใหม่ (เครื่องใหม่ฝั่ง server) ส่งใหม่', async () => {
    const db = nodeSqlite();
    await migrate(db);
    const sent: (string | null)[] = [];
    const api = {
      setPushToken: async (t: string | null) => {
        sent.push(t);
        return { registered: !!t, pushEnabled: true };
      },
    };
    const g = fakePush(null);
    const go = (dev = 'dev-1') => syncPushToken({ gateway: g, api, db, serverDeviceId: dev });
    expect(await go()).toBe('same'); // ไม่มี token ตั้งแต่แรก = ไม่ต้องเรียก server
    g.setToken('tok-1');
    expect(await go()).toBe('sent');
    expect(await go()).toBe('same');
    g.setToken('tok-2');
    expect(await go()).toBe('sent');
    g.setToken(null);
    expect(await go()).toBe('sent');
    g.setToken('tok-2');
    expect(await go('dev-2')).toBe('sent');
    expect(sent).toEqual(['tok-1', 'tok-2', null, 'tok-2']);
    expect(await syncPushToken({ gateway: g, api, db: null, serverDeviceId: 'x' })).toBe('skipped');
  });

  it('token() ล้ม (ไม่มี Firebase) = ถือว่าไม่มี token ไม่ error', async () => {
    const db = nodeSqlite();
    await migrate(db);
    const g = { ...fakePush(null), token: () => Promise.reject(new Error('no firebase')) };
    const api = { setPushToken: jest.fn() };
    expect(await syncPushToken({ gateway: g, api, db, serverDeviceId: 'd' })).toBe('same');
    expect(api.setPushToken).not.toHaveBeenCalled();
  });
});
