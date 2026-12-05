import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { AppRoot as App } from '../../App';
import { SessionExpiredError } from '../api/errors';
import { json } from '../api/testing';
import { fakeBackgroundLocation } from '../gps/background';
import { PROFILES, type RawFix } from '../gps/policy';
import { SEND_AFTER_MS } from '../gps/tracker';
import { fakeLocation } from '../jobs/location';
import { AT_A, driverServer, today, trip } from '../jobs/testing';
import { T0, session, testApp } from '../session/testing';

/**
 * P2D-ST6-T04 ส่วนแอป — flow ทั้งแอป: ชั้น API จริง + outbox จริง (node:sqlite) + ตำแหน่งต่อเนื่อง/server/นาฬิกาปลอม
 * ส่งตำแหน่งเฉพาะช่วงมีเที่ยวที่กำลังวิ่ง (DRV-242) · หยุดเมื่อจบเที่ยว / ออกจากระบบ / S5
 */
async function run<T>(f: () => Promise<T>): Promise<T> {
  let out!: T;
  await act(async () => {
    out = await f();
  });
  return out;
}

const fix = (s: number, i = 0): RawFix => ({
  lat: 13.75 + i * 0.002,
  lng: 100.6,
  accuracyM: 9,
  speedMps: 10,
  heading: 90,
  atMs: T0 + s * 1000,
});

async function boot(data = today()) {
  const srv = driverServer(data);
  const gps = fakeBackgroundLocation();
  const t = testApp((r) => (r.path === '/v1/oauth/revoke' ? json(200, {}) : srv.handler(r)), {
    session: session(),
    permDone: true,
    withEngine: true,
    location: fakeLocation({ status: 'on', at: AT_A }),
    gps,
  });
  await render(<App app={t.app} />);
  await screen.findByTestId('screen-home');
  await screen.findByTestId('job-card-t1');
  /** ระบบส่ง fix แล้วนาฬิกาเดินตาม */
  const emit = (f: RawFix) =>
    run(async () => {
      t.clock.set(f.atMs);
      gps.emit([f]);
      for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
    });
  const tick = (ms: number) =>
    run(async () => {
      t.clock.advance(ms);
      await t.scheduler.tick();
      for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
    });
  return { t, srv, gps, emit, tick };
}

describe('ตำแหน่งระหว่างมีเที่ยว (P2D-ST6-T04)', () => {
  it('ยังไม่เริ่มงาน → ไม่ขอตำแหน่ง · กด "เริ่มงาน" → เริ่ม (การแจ้งเตือนค้าง) · ส่งจุดเป็นชุดหลัง event เริ่มงาน', async () => {
    const { t, srv, gps, emit, tick } = await boot();
    expect(gps.running).toBe(false);
    await fireEvent.press(screen.getByTestId('home-primary')); // เริ่มงาน = DEPART จุดแรก
    await waitFor(() => expect(gps.running).toBe(true));
    expect(gps.notice).toEqual({ title: 'gps-title', body: 'gps-body' });
    expect(gps.starts[0]).toEqual(PROFILES.far);
    await waitFor(() => expect(srv.state.events.map((e) => e.type)).toEqual(['DEPART']));
    for (let i = 0; i <= 4; i++) await emit(fix(i * 30, i * 10));
    await tick(SEND_AFTER_MS);
    await waitFor(() => expect(srv.state.positions.flat().length).toBeGreaterThan(0));
    const sent = srv.state.positions.flat();
    expect(new Set(sent.map((p) => p.tripId))).toEqual(new Set(['t1']));
    const req = t.seen.find((r) => r.path === '/v1/driver/positions')!;
    expect(req.method).toBe('POST');
    expect(req.headers.get('Idempotency-Key')).toBeTruthy();
    expect(req.headers.get('X-App-Version')).toBe('1.0.0');
  });

  it('เที่ยว IN_PROGRESS บน server → เริ่มตั้งแต่เปิดแอป · ฝ่ายจัดรถ/เครื่องอื่นปิดเที่ยว → หยุด', async () => {
    const data = today({ trips: [trip({ id: 't1', status: 'IN_PROGRESS' })] });
    const { gps, srv, t } = await boot(data);
    await waitFor(() => expect(gps.running).toBe(true));
    srv.update(today({ trips: [trip({ id: 't1', status: 'COMPLETED' })] }));
    await run(async () => {
      await screen.getByTestId('home-scroll').props.refreshControl.props.onRefresh();
    });
    await waitFor(() => expect(gps.running).toBe(false));
    expect(t.app.gps()!.status().tracking).toBe(false);
  });

  it('ออกจากระบบ → หยุดขอตำแหน่งทันที (DRV-242)', async () => {
    const data = today({ trips: [trip({ id: 't1', status: 'IN_PROGRESS' })] });
    const { gps, t } = await boot(data);
    await waitFor(() => expect(gps.running).toBe(true));
    expect(await run(() => t.app.signOut())).toEqual({ ok: true });
    expect(gps.running).toBe(false);
    expect(gps.hasSink()).toBe(false);
    expect(t.app.gps()).toBeNull();
  });

  it('S5 เซสชันหมดอายุ → หยุดขอตำแหน่ง', async () => {
    const data = today({ trips: [trip({ id: 't1', status: 'IN_PROGRESS' })] });
    const { gps, t } = await boot(data);
    await waitFor(() => expect(gps.running).toBe(true));
    await run(async () => {
      t.app.noteError(
        new SessionExpiredError({ type: 'x', title: 'x', status: 401, code: 'invalid_grant' }),
      );
    });
    await waitFor(() => expect(gps.running).toBe(false));
    expect(t.app.gps()).toBeNull();
  });

  it('เปิดแอปโดยไม่มี session แต่ระบบยังขอตำแหน่งค้างจากรอบก่อน → หยุดทันที', async () => {
    const gps = fakeBackgroundLocation();
    gps.running = true;
    const t = testApp(() => json(200, {}), { gps });
    await run(() => t.app.boot());
    expect(t.app.get().phase).toBe('signedOut');
    expect(gps.running).toBe(false);
  });
});
