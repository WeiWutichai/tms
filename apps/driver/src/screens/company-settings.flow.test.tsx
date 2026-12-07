import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { AppRoot as App } from '../../App';
import type { DriverToday } from '../api/types';
import { fakeLocation } from '../jobs/location';
import { AT_A, driverServer, today, trip } from '../jobs/testing';
import { json, type Seen } from '../api/testing';
import { PERM_KEY, PRIVACY_NOTICE_VERSION, ackKey } from '../session/prefs';
import { session, testApp, token } from '../session/testing';

/** ค่าตั้งของบริษัทที่แอปใช้จาก `GET /v1/driver/today`: ประกาศความเป็นส่วนตัว (DRV-241) · ออฟไลน์ (docs/04 E1, DR-22) · จำเครื่อง */
const notice = (version: string, o: Partial<NonNullable<DriverToday['privacyNotice']>> = {}) => ({
  version,
  controllerName: 'Srithai Transport PCL',
  dpoName: 'Khun Dpo',
  dpoContact: 'dpo@example.com',
  retention: '2 years',
  ...o,
});

async function run<T>(f: () => Promise<T>): Promise<T> {
  let out!: T;
  await act(async () => {
    out = await f();
  });
  return out;
}

type Device = { kv: ReturnType<typeof testApp>['kv']; dbs: ReturnType<typeof testApp>['dbs'] };

async function start(
  data: DriverToday,
  o: { permDone?: boolean; device?: Device; offline?: boolean; home?: boolean } = {},
) {
  const srv = driverServer(data);
  srv.state.etag = `W/"${Math.floor(Math.random() * 1e9)}"`;
  srv.state.offline = o.offline ?? false;
  const login = { tenant: 't1' };
  const handler = (r: Seen) =>
    r.path === '/v1/oauth/token' ? json(200, token(9, login)) : srv.handler(r);
  const t = testApp(handler, {
    ...(o.device ? { device: o.device } : { session: session() }),
    permDone: o.permDone ?? true,
    withEngine: true,
    perms: { loc: 'granted', cam: 'granted', noti: 'granted' },
    location: fakeLocation({ status: 'on', at: AT_A }),
  });
  if (o.offline) t.network.set(false);
  const ui = await render(<App app={t.app} />);
  if (o.home !== false) await screen.findByTestId('screen-home');
  return { t, srv, ui, login };
}

const ackOf = (t: ReturnType<typeof testApp>, tenant = 't1', driver = 'd1') => {
  const v = t.kv.data.get(ackKey({ tenantId: tenant, driverId: driver }));
  return v ? (JSON.parse(v) as Record<string, unknown>) : null;
};

/** กด "เริ่มใช้งาน" เมื่อ M10 พร้อม */
async function acknowledge() {
  await screen.findByTestId('screen-perm');
  await waitFor(() => expect(screen.getAllByText('อนุญาตแล้ว')).toHaveLength(3));
  await fireEvent.press(screen.getByTestId('perm-pdpa'));
  await fireEvent.press(screen.getByTestId('perm-start'));
  await screen.findByTestId('screen-home');
}

const refresh = (app: ReturnType<typeof testApp>) =>
  run(async () => {
    await screen.getByTestId('home-scroll').props.refreshControl.props.onRefresh();
    await app.app.engine()?.status();
  });

const waiting = (o: Partial<DriverToday> = {}) => today({ trips: [trip({ id: 't1' })], ...o });
const running = (o: Partial<DriverToday> = {}) =>
  today({ trips: [trip({ id: 't1', status: 'IN_PROGRESS' })], ...o });

describe('ประกาศความเป็นส่วนตัวของบริษัท (DRV-241 / NFR-301)', () => {
  it('M10 ครั้งแรก: แสดงข้อมูลของบริษัท · บันทึกเวอร์ชันที่แสดงจริง', async () => {
    const { t } = await start(waiting({ privacyNotice: notice('1.aaa') }), {
      permDone: false,
      home: false,
    });
    await screen.findByTestId('screen-perm');
    await waitFor(() => expect(t.app.get().notice?.version).toBe('1.aaa'));
    await fireEvent.press(screen.getByTestId('perm-policy'));
    for (const s of ['Srithai Transport PCL', 'Khun Dpo', 'dpo@example.com', '2 years'])
      expect(screen.getByTestId('policy-dialog')).toHaveTextContent(s, { exact: false });
    await fireEvent.press(screen.getByText('ปิด'));
    await acknowledge();
    expect(ackOf(t)).toMatchObject({
      noticeVersion: '1.aaa',
      templateVersion: PRIVACY_NOTICE_VERSION,
    });
  });

  it('ช่องที่บริษัทไม่ได้ตั้ง = ไม่แสดงแถว', async () => {
    const { t } = await start(
      waiting({
        privacyNotice: notice('1.a', { dpoName: null, dpoContact: null, retention: null }),
      }),
      { permDone: false, home: false },
    );
    await waitFor(() => expect(t.app.get().notice).not.toBeNull());
    await fireEvent.press(await screen.findByTestId('perm-policy'));
    expect(screen.getByTestId('policy-dialog')).not.toHaveTextContent('DPO', { exact: false });
  });

  it('เวอร์ชันเปลี่ยน → M10 ใหม่ครั้งเดียว ไม่วน (ดึงซ้ำ / เปิดแอปใหม่ ไม่ถามอีก)', async () => {
    const a = await start(waiting({ privacyNotice: notice('1.bbb') }), { home: false });
    await acknowledge();
    await refresh(a.t);
    expect(screen.getByTestId('screen-home')).toBeOnTheScreen();
    expect(a.t.app.get().noticeDue).toBe(false);
    await a.ui.unmount();
    const b = await start(waiting({ privacyNotice: notice('1.bbb') }), {
      permDone: false,
      device: { kv: a.t.kv, dbs: a.t.dbs },
    });
    await screen.findByTestId('job-card-t1');
    await refresh(b.t);
    expect(screen.queryByTestId('screen-perm')).toBeNull();
  });

  it('เก็บคำตอบลงเครื่องไม่ได้ → ยังเข้าใช้ได้ ไม่วน', async () => {
    const { t } = await start(waiting({ privacyNotice: notice('1.bbb') }), { home: false });
    await screen.findByTestId('screen-perm');
    t.kv.setItemAsync = async () => {
      throw new Error('keystore');
    };
    await acknowledge();
    await refresh(t);
    expect(screen.queryByTestId('screen-perm')).toBeNull();
  });

  it('ระหว่างเที่ยว → ไม่ขัดงาน แสดงหลังจบเที่ยว (spec/04 M10 ข้อ 8)', async () => {
    const { t, srv } = await start(running({ privacyNotice: notice('1.ccc') }));
    await screen.findByTestId('job-card-t1');
    await waitFor(() => expect(t.app.get().noticeDue).toBe(true));
    expect(screen.queryByTestId('screen-perm')).toBeNull();
    srv.update(today({ trips: [], privacyNotice: notice('1.ccc') }));
    await refresh(t);
    expect(await screen.findByTestId('screen-perm')).toBeOnTheScreen();
  });

  it('เริ่มงานแบบออฟไลน์ (ยังไม่ส่ง) แล้วเปิดแอปใหม่ → นับเป็นระหว่างเที่ยว', async () => {
    const a = await start(waiting());
    await screen.findByTestId('job-card-t1');
    a.t.network.set(false);
    a.srv.state.offline = true;
    await run(() =>
      a.t.app
        .engine()!
        .recordStopEvent({ tripId: 't1', tripStopId: 't1-p', type: 'DEPART', gps: null }),
    );
    await a.ui.unmount();
    // ประกาศใหม่อยู่ใน cache แล้ว (ดึงไว้ก่อนเน็ตหลุด)
    const db = a.t.dbs.get('t1')!;
    await db.runAsync('UPDATE today_cache SET body = ?', [
      JSON.stringify(waiting({ privacyNotice: notice('1.ddd') })),
    ]);
    const b = await start(waiting(), {
      permDone: false,
      device: { kv: a.t.kv, dbs: a.t.dbs },
      offline: true,
    });
    await waitFor(() => expect(b.t.app.get().noticeDue).toBe(true));
    await screen.findByText('ทำงานต่อ DO-t1');
    expect(screen.queryByTestId('screen-perm')).toBeNull();
  });

  it('ออฟไลน์และไม่มีประกาศใน cache → เข้าใช้ได้ (รุ่นเก่าที่เคยผ่าน M10 แล้ว รวมอยู่ด้วย)', async () => {
    const a = testApp(
      () => {
        throw new TypeError('offline');
      },
      { session: session(), withEngine: true },
    );
    // แอป 0.0.2: บันทึกต่อเครื่อง
    a.kv.data.set(
      PERM_KEY,
      JSON.stringify({ noticeVersion: PRIVACY_NOTICE_VERSION, ackAt: 'x', answers: {} }),
    );
    await render(<App app={a.app} />);
    expect(await screen.findByTestId('screen-home')).toBeOnTheScreen();
    expect(a.kv.data.has(PERM_KEY)).toBe(false);
    expect(ackOf(a)).not.toBeNull();
  });

  it('ออฟไลน์ครั้งแรกที่ M10 → ใช้แม่แบบได้ ไม่ค้าง · ได้ประกาศทีหลังจึงขอรับทราบ', async () => {
    const { t, srv } = await start(waiting({ privacyNotice: notice('1.eee') }), {
      permDone: false,
      offline: true,
      home: false,
    });
    await acknowledge();
    expect(ackOf(t)).toMatchObject({ noticeVersion: null });
    srv.state.offline = false;
    await refresh(t);
    await acknowledge();
    expect(ackOf(t)).toMatchObject({ noticeVersion: '1.eee' });
  });

  it('แยกต่อบริษัท: เข้าบริษัทที่สองบนเครื่องเดิม → M10 ของบริษัทนั้น ไม่ใช้ประกาศ/คำตอบของบริษัทแรก', async () => {
    const { t, srv, login } = await start(waiting({ privacyNotice: notice('1.fff') }), {
      home: false,
    });
    await acknowledge();
    await run(() => t.app.signOut());
    login.tenant = 't2';
    srv.update(waiting({ privacyNotice: notice('1.ggg', { controllerName: 'Other Co' }) }));
    await run(() => t.app.login({ phone: '+66812345678', otp: '111111', remember: true }));
    await screen.findByTestId('screen-perm');
    await waitFor(() => expect(t.app.get().notice?.controllerName).toBe('Other Co'));
    await acknowledge();
    expect(ackOf(t, 't2')).toMatchObject({ noticeVersion: '1.ggg' });
    expect(ackOf(t)).toMatchObject({ noticeVersion: '1.fff' });
  });

  it('ติ๊กแล้วประกาศเปลี่ยนบนจอ → ต้องติ๊กใหม่', async () => {
    const { t } = await start(waiting({ privacyNotice: notice('1.a') }), {
      permDone: false,
      home: false,
    });
    await waitFor(() => expect(t.app.get().notice?.version).toBe('1.a'));
    await fireEvent.press(await screen.findByTestId('perm-pdpa'));
    expect(screen.getByTestId('perm-pdpa')).toBeChecked();
    await run(async () => t.app.noteNotice(notice('1.b')));
    expect(screen.getByTestId('perm-pdpa')).not.toBeChecked();
  });
});

describe('ค่าตั้งออฟไลน์ของบริษัท', () => {
  const depart = () => ({
    tripId: 't1',
    tripStopId: 't1-p',
    type: 'DEPART' as const,
    gps: null,
  });

  it('offlineMaxHours: ค้างเกินที่ตั้ง → แถบเตือนใน M2 และ M17 · ยังบันทึกได้ · ส่งครบแล้วแถบหาย (DRV-074)', async () => {
    const { t, srv } = await start(waiting({ appSettings: { offlineMaxHours: 24 } }));
    await screen.findByTestId('job-card-t1');
    t.network.set(false);
    srv.state.offline = true;
    await run(() => t.app.engine()!.recordStopEvent(depart()));
    t.clock.advance(23 * 3600_000);
    await refresh(t);
    expect(screen.queryByTestId('callout-warn')).toBeNull();
    t.clock.advance(2 * 3600_000);
    await refresh(t);
    const co = await screen.findByTestId('callout-warn');
    expect(within(co).getByText('ไม่ได้ส่งข้อมูลมา 25 ชม.')).toBeOnTheScreen();
    expect(within(co).getByText('กรุณาหาสัญญาณ')).toBeOnTheScreen();
    await run(() => t.app.engine()!.recordStopEvent({ ...depart(), type: 'ARRIVE' }));
    expect((await t.app.engine()!.status()).pending).toBe(2);
    await fireEvent.press(screen.getByTestId('app-bar-sync'));
    const q = await screen.findByTestId('screen-queue');
    expect(await within(q).findByText('ไม่ได้ส่งข้อมูลมา 25 ชม.')).toBeOnTheScreen();
    srv.state.offline = false;
    await run(async () => {
      t.network.set(true);
      await t.app.engine()!.syncNow();
    });
    await waitFor(() => expect(screen.queryByText(/ไม่ได้ส่งข้อมูลมา/)).toBeNull());
    expect(srv.state.events).toHaveLength(2);
  });

  it('offlineMaxHours จำไว้ในเครื่อง: เปิดแอปใหม่ตอนออฟไลน์ใช้ค่าเดิม', async () => {
    const a = await start(waiting({ appSettings: { offlineMaxHours: 24 } }));
    await screen.findByTestId('job-card-t1');
    a.t.network.set(false);
    a.srv.state.offline = true;
    await run(() => a.t.app.engine()!.recordStopEvent(depart()));
    await a.ui.unmount();
    const b = await start(waiting(), {
      permDone: false,
      device: { kv: a.t.kv, dbs: a.t.dbs },
      offline: true,
    });
    b.t.clock.advance(25 * 3600_000);
    expect(await b.t.app.engine()!.status()).toMatchObject({ offlineWarning: true });
  });

  const REFUSED = 'ไม่มีอินเทอร์เน็ต บริษัทให้รับหรือเริ่มงานเมื่อออนไลน์เท่านั้น';
  const off = { offlineEnabled: false };
  const goOffline = (x: Awaited<ReturnType<typeof start>>) => {
    x.t.network.set(false);
    x.srv.state.offline = true;
  };

  it('ไฟล์ที่ยังไม่ขึ้น (event ส่งแล้ว) นับเป็นข้อมูลค้างของแถบเตือน', async () => {
    const x = await start(waiting({ appSettings: { offlineMaxHours: 24 } }));
    await screen.findByTestId('job-card-t1');
    goOffline(x);
    const e = x.t.app.engine()!;
    await run(() =>
      e.recordStopEvent({
        ...depart(),
        files: [{ kind: 'POD_PHOTO', uri: 'file:///a.jpg', mime: 'image/jpeg', bytes: 1 }],
      }),
    );
    await x.t.dbs.get('t1')!.runAsync(`UPDATE outbox SET state = 'synced'`, []);
    x.t.clock.advance(25 * 3600_000);
    expect(await e.status()).toMatchObject({ offlineWarning: true, unsentHours: 25 });
  });

  it('offlineEnabled ปิด + ออฟไลน์: เริ่มงานไม่ได้ (บอกเหตุผล) · ออนไลน์เริ่มได้', async () => {
    const x = await start(waiting({ appSettings: off }));
    await screen.findByTestId('job-card-t1');
    goOffline(x);
    await fireEvent.press(screen.getByTestId('home-primary'));
    expect(await screen.findByText(REFUSED)).toBeOnTheScreen();
    expect(screen.getByTestId('screen-home')).toBeOnTheScreen();
    expect((await x.t.app.engine()!.status()).pending).toBe(0);
    x.srv.state.offline = false;
    await run(async () => x.t.network.set(true));
    await fireEvent.press(screen.getByTestId('home-primary'));
    expect(await screen.findByTestId('screen-job')).toBeOnTheScreen();
    await waitFor(() => expect(x.srv.state.events.map((e) => e.type)).toEqual(['DEPART']));
  });

  it('offlineEnabled ปิด + ออฟไลน์: รับงานไม่ได้ · แจ้งปัญหา/ค่าใช้จ่าย/ตรวจรถ/เลขไมล์/หลักฐานของเที่ยว เข้าคิวตามปกติ', async () => {
    const x = await start(waiting({ appSettings: off }));
    await screen.findByTestId('job-card-t1');
    goOffline(x);
    const e = x.t.app.engine()!;
    await expect(e.recordItem({ kind: 'tripResponse', body: () => ({}) as never })).rejects.toThrow(
      'offline',
    );
    await run(async () => {
      for (const kind of ['issue', 'expense', 'dvirReport', 'dvirOverride'] as const)
        await e.recordItem({ kind, body: () => ({}) as never });
      await e.recordOdometer({ tripId: 't1', vehicleId: 'veh-1', readingKm: 10 });
      await e.recordStopEvent({ ...depart(), type: 'COMPLETE', outcome: 'DELIVERED' });
    });
    expect((await e.status()).pending).toBe(6);
  });

  it('offlineEnabled ปิด: เที่ยวที่เริ่มแล้ว (ออฟไลน์ ยังไม่ส่ง) ทำต่อได้ — ถึงจุดจาก M3 เข้าคิว', async () => {
    const x = await start(waiting({ appSettings: off }));
    await screen.findByTestId('job-card-t1');
    goOffline(x);
    await run(() => x.t.app.engine()!.recordStopEvent(depart())); // เริ่มไว้แล้วในเครื่อง
    await fireEvent.press(await screen.findByText('ทำงานต่อ DO-t1'));
    await screen.findByTestId('screen-job');
    await fireEvent.press(screen.getByTestId('bottom-bar-primary'));
    await waitFor(async () => expect((await x.t.app.engine()!.status()).pending).toBe(2));
    expect(screen.queryByText(REFUSED)).toBeNull();
  });

  it('อ่านสถานะเน็ตไม่ได้ → เริ่มงานได้', async () => {
    const x = await start(waiting({ appSettings: off }));
    await screen.findByTestId('job-card-t1');
    goOffline(x);
    x.t.network.isOnline = async () => {
      throw new Error('os');
    };
    const e = x.t.app.engine()!;
    await run(() => e.recordStopEvent({ ...depart(), startsWork: true }).catch(() => undefined));
    const st = await x.t.dbs
      .get('t1')!
      .getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM outbox', []);
    expect(st?.n).toBe(1);
  });

  it('เปิดแอปด้วยค่าที่จำไว้ = เปิด · server เป็นปิดระหว่าง session → session นี้ยังเริ่มงานออฟไลน์ได้ · เปิดแอปใหม่จึงมีผล · คิวเดิมไม่หาย', async () => {
    const a = await start(waiting({ appSettings: { offlineEnabled: true } }));
    await screen.findByTestId('job-card-t1');
    goOffline(a);
    await a.ui.unmount();
    const dev = { kv: a.t.kv, dbs: a.t.dbs };
    const b = await start(waiting({ appSettings: off }), {
      permDone: false,
      device: dev,
      offline: true,
    });
    b.srv.state.offline = false;
    await run(async () => b.t.network.set(true));
    await refresh(b.t);
    goOffline(b);
    const start2 = { ...depart(), startsWork: true };
    await run(() => b.t.app.engine()!.recordStopEvent(start2));
    await b.ui.unmount();
    const c = await start(waiting({ appSettings: off }), {
      permDone: false,
      device: dev,
      offline: true,
    });
    const e = c.t.app.engine()!;
    await expect(e.recordStopEvent({ ...start2, tripId: 't2' })).rejects.toThrow('offline');
    expect((await e.status()).pending).toBe(1);
    c.srv.state.offline = false;
    // ปิด → เปิด มีผลทันที
    c.srv.update(waiting({ appSettings: { offlineEnabled: true } }));
    await run(async () => {
      c.t.network.set(true);
      await e.syncNow();
    });
    expect(c.srv.state.events.map((x) => x.type)).toEqual(['DEPART']);
    await refresh(c.t);
    goOffline(c);
    await run(() => e.recordStopEvent({ ...start2, tripId: 't2' }));
    expect((await e.status()).pending).toBe(1);
  });
});

it('อ่านสถานะเน็ตไม่ได้ตอนเปิดแอป → outbox ยังเปิดและส่งได้', async () => {
  const srv = driverServer(waiting());
  const t = testApp(srv.handler, { session: session(), permDone: true, withEngine: true });
  t.network.isOnline = async () => {
    throw new Error('os');
  };
  await t.app.boot();
  const e = t.app.engine()!;
  expect(e).not.toBeNull();
  await e.recordStopEvent({ tripId: 't1', tripStopId: 't1-p', type: 'DEPART', gps: null });
  await e.syncNow();
  expect(srv.state.events.map((x) => x.type)).toEqual(['DEPART']);
});

describe('ที่เก็บคำตอบ M10 ในเครื่องมีปัญหา', () => {
  const legacy = JSON.stringify({
    noticeVersion: PRIVACY_NOTICE_VERSION,
    ackAt: 'x',
    answers: {},
  });
  const make = (bad: 'get' | 'set' | 'delete', match: RegExp) => {
    const t = testApp(
      () => {
        throw new TypeError('offline');
      },
      { session: session() },
    );
    t.kv.data.set(PERM_KEY, legacy);
    const real = { ...t.kv };
    const fail = async () => {
      throw new Error('keystore');
    };
    if (bad === 'get') t.kv.getItemAsync = (k) => (match.test(k) ? fail() : real.getItemAsync(k));
    if (bad === 'set')
      t.kv.setItemAsync = (k, v) => (match.test(k) ? fail() : real.setItemAsync(k, v));
    if (bad === 'delete')
      t.kv.deleteItemAsync = (k) => (match.test(k) ? fail() : real.deleteItemAsync(k));
    return t;
  };

  it('อ่านไม่ได้ทั้งหมด → M10 ไม่ใช่ออกจากระบบ', async () => {
    const t = make('get', /\.(ack|perm)/);
    await t.app.boot();
    expect(t.app.get()).toMatchObject({ phase: 'perm', session: { tenantId: 't1' } });
    expect(t.kv.data.has(PERM_KEY)).toBe(true); // ยังอ่านไม่ได้ = ไม่ลบ
  });
  it('เขียนแบบใหม่ไม่ได้ → ใช้ต่อได้ และไม่ลบของเดิม', async () => {
    const t = make('set', /\.ack/);
    await t.app.boot();
    expect(t.app.get().phase).toBe('ready');
    expect(t.kv.data.has(PERM_KEY)).toBe(true);
  });
  it('ลบของเดิมไม่ได้ → ใช้ต่อได้', async () => {
    const t = make('delete', /\.perm/);
    await t.app.boot();
    expect(t.app.get().phase).toBe('ready');
    expect(ackOf(t)).not.toBeNull();
  });

  it('กด "เริ่มใช้งาน" ก่อนประกาศโหลดเสร็จ → รอแล้วให้ติ๊กของจริงใน M10 เดิม (ไม่ถามซ้ำ)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const data = waiting({ privacyNotice: notice('1.z') });
    const t = testApp(
      (async (r: Seen) => {
        if (r.path !== '/v1/driver/today') return json(200, {});
        await gate;
        return json(200, data);
      }) as unknown as Parameters<typeof testApp>[0],
      { session: session() },
    );
    await t.app.boot();
    const done = t.app.completePerm({}, null);
    release();
    expect(await done).toBe(false);
    expect(t.app.get()).toMatchObject({ phase: 'perm', notice: { version: '1.z' } });
    expect(await t.app.completePerm({}, t.app.get().notice)).toBe(true);
    expect(ackOf(t)).toMatchObject({ noticeVersion: '1.z' });
    expect(t.app.get().noticeDue).toBe(false);
  });
});
