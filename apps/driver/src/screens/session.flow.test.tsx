import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { AppRoot as App } from '../../App';
import { json, problem, type Seen } from '../api/testing';
import type { DriverSyncBatch } from '../api/types';
import { createSyncEngine, ForeignQueueError } from '../offline/sync';
import { SessionExpiredError } from '../api/errors';
import { arrive, otpAccepted, session, testApp, token, T0 } from '../session/testing';

/** เรียก controller/engine ตรง ๆ ระหว่างที่จอ render อยู่ — ห่อ act ให้ React อัปเดตครบก่อนตรวจ */
async function run<T>(f: () => Promise<T>): Promise<T> {
  let out!: T;
  await act(async () => {
    out = await f();
  });
  return out;
}

/**
 * P2D-ST3-T02 S5 เซสชันหมดอายุ + คิวค้าง (DRV-254 / DRV-104) — ชั้น API จริง + outbox จริง (node:sqlite) + fetch ปลอม
 * server ปลอม: ก่อน login ใหม่ refresh = invalid_grant (เครื่องถูกเพิกถอน) · events ด้วย token เก่า = 401
 */
function server(o: { reloginDriver?: string; upgradeAfterLogin?: boolean } = {}) {
  let loggedIn = false;
  const applied = new Set<string>();
  const handler = (r: Seen) => {
    // M2 ดึงงานวันนี้เองตอนเปิด (P2D-ST3-T03) — test นี้ดู outbox: ให้ /today ต่อไม่ได้ (ไม่ทำให้เกิด S5 ก่อนเวลา)
    // M9/M18 (P2D-ST6-T01/T02) ดึงโปรไฟล์/ข้อความตอนเปิดเหมือนกัน — ต่อไม่ได้เช่นกัน
    if (
      r.path === '/v1/driver/today' ||
      r.path === '/v1/driver/me' ||
      r.path === '/v1/driver/notifications'
    )
      throw new TypeError('offline');
    if (r.path === '/v1/oauth/otp') return otpAccepted();
    if (r.path === '/v1/oauth/revoke') return json(200, {});
    if (r.path === '/v1/oauth/token') {
      if (o.upgradeAfterLogin && (r.body as { grant_type: string }).grant_type === 'otp')
        return problem(426, 'upgrade_required', { storeUrl: 'https://play.google.com/x' });
      if ((r.body as { grant_type: string }).grant_type === 'otp') {
        loggedIn = true;
        return json(200, token(7, { driver: o.reloginDriver ?? 'd1' }));
      }
      return problem(400, 'invalid_grant');
    }
    if (!loggedIn) return problem(401, 'unauthorized');
    const events = (r.body as DriverSyncBatch).events ?? [];
    for (const e of events) applied.add(e.clientEventId);
    return json(207, {
      results: events.map((e) => ({
        kind: 'event',
        clientEventId: e.clientEventId,
        status: 'applied',
        serverId: `s-${e.clientEventId}`,
      })),
      serverTime: new Date().toISOString(),
    });
  };
  return { handler, applied };
}

async function expireWithQueue(o: Parameters<typeof server>[0] = {}) {
  const srv = server(o);
  const t = testApp(srv.handler, {
    session: session(),
    permDone: true,
    withEngine: true,
    lastPhone: '+66812345678',
  });
  await render(<App app={t.app} />);
  await screen.findByTestId('screen-home');
  const engine = t.app.engine()!;
  t.network.set(false); // บันทึกตอนออฟไลน์ แล้วเน็ตกลับมา → ส่ง → 401 → refresh ถูกปฏิเสธ → S5
  for (let i = 0; i < 5; i++) await engine.recordStopEvent(arrive(`stop-${i}`));
  await run(async () => {
    t.network.set(true);
    await engine.syncNow();
  });
  expect(await screen.findByTestId('dialog-sess')).toBeOnTheScreen();
  return { t, srv, engine };
}

describe('S5 เซสชันหมดอายุ', () => {
  it('session หมดพร้อมคิว 5 รายการ → dialog ตามต้นแบบ → login เบอร์เดิม → ส่งคิวครบ', async () => {
    const { t, srv, engine } = await expireWithQueue();
    expect(screen.getByText('เซสชันหมดอายุ')).toBeOnTheScreen();
    expect(
      screen.getByText('เข้าสู่ระบบอีกครั้งเพื่อทำงานต่อ ข้อมูลที่บันทึกไว้ยังอยู่ในเครื่อง'),
    ).toBeOnTheScreen();
    expect(await engine.status()).toMatchObject({ pending: 5, paused: 'sessionExpired' });
    expect(srv.applied.size).toBe(0);

    await fireEvent.press(screen.getByTestId('dialog-sess-login'));
    // M1 ขั้น OTP ด้วยเบอร์เดิม — ขอรหัสให้ทันที (ต้นแบบ lstep: 'otp')
    expect(await screen.findByText('กรอกรหัส OTP')).toBeOnTheScreen();
    expect(screen.getByText('ส่งรหัสไปที่ +66 81 234 5678')).toBeOnTheScreen();
    await waitFor(() =>
      expect(t.seen.filter((r) => r.path === '/v1/oauth/otp').map((r) => r.body)).toEqual([
        { phone: '+66812345678' },
      ]),
    );
    expect(screen.queryByTestId('dialog-sess')).toBeNull();

    await fireEvent.changeText(screen.getByTestId('login-otp'), '246810');
    expect(await screen.findByTestId('screen-home')).toBeOnTheScreen(); // ผ่าน M10 แล้ว ไม่ถามซ้ำ
    // engine ใหม่ของ session ใหม่ (ตัวเดิมปิดตอน S5) ส่งคิวเดิมต่อ
    expect(t.app.engine()).not.toBe(engine);
    await waitFor(async () => expect((await t.app.engine()!.status()).pending).toBe(0));
    expect(srv.applied.size).toBe(5);
    expect(await t.app.engine()!.status()).toMatchObject({ paused: null, failed: 0 });
    expect(t.app.get().foreignQueue).toBe(0);
    expect(t.opened.map((x) => x.closed)).toEqual([true, false]); // ปิด handle เดิมก่อนเปิดใหม่
  });

  it('S5 → engine หยุดทันที: บันทึกเพิ่มหรือเน็ตกลับมาไม่ส่งอะไรจน login ใหม่', async () => {
    const { t, srv } = await expireWithQueue();
    expect(t.app.engine()).toBeNull();
    await run(async () => {
      t.network.set(false);
      t.network.set(true);
      await t.scheduler.tick();
    });
    expect(srv.applied.size).toBe(0);
    expect(t.opened[0]!.closed).toBe(true);
  });

  it('426 หลัง S5 (ตอน login ใหม่) → dialog บังคับอัปเดต · คิวยังอยู่ในฐาน ไม่ถูกส่ง', async () => {
    const { t, srv } = await expireWithQueue({ upgradeAfterLogin: true });
    await fireEvent.press(screen.getByTestId('dialog-sess-login'));
    await screen.findByText('กรอกรหัส OTP');
    await fireEvent.changeText(screen.getByTestId('login-otp'), '246810');
    expect(await screen.findByTestId('dialog-upgrade')).toBeOnTheScreen();
    expect(screen.queryByTestId('dialog-sess')).toBeNull();
    expect(screen.queryByTestId('callout-err')).toBeNull();
    expect(srv.applied.size).toBe(0);
    const n = await t.dbs
      .get('t1')!
      .getFirstAsync<{ n: number }>(`SELECT COUNT(*) AS n FROM outbox WHERE state != 'synced'`, []);
    expect(n?.n).toBe(5);
  });
});

/**
 * DRV-254: คิวของคนขับ A ห้ามถูกส่งด้วย token ของ B ไม่ว่าทางไหน (ฐาน review — scratchpad/rev-p2a4/foreign.test.ts)
 * A มีคิวค้าง → S5 → B login เครื่องเดียวกัน tenant เดียวกัน
 */
describe('คิวของคนขับคนอื่น (foreignOwner)', () => {
  async function bOnADevice() {
    const r = await expireWithQueue({ reloginDriver: 'd2' });
    await fireEvent.press(screen.getByTestId('dialog-sess-login'));
    await screen.findByText('กรอกรหัส OTP');
    await fireEvent.changeText(screen.getByTestId('login-otp'), '246810');
    expect(await screen.findByTestId('screen-home')).toBeOnTheScreen();
    return r;
  }

  it('B login → ไม่ส่งคิวของ A · ไม่มี engine ให้ UI ของ B · foreignQueue = 5', async () => {
    const { srv, t } = await bOnADevice();
    expect(srv.applied.size).toBe(0);
    expect(t.app.get().foreignQueue).toBe(5);
    expect(t.app.engine()).toBeNull();
  });

  it('engine ตัวที่ติด foreignOwner: syncNow / resume / retryFailed / prepareSignOut / บันทึก — ไม่ส่งอะไร', async () => {
    const { srv, t } = await bOnADevice();
    // engine ของ B ตรง ๆ (UI ไม่ได้รับ — ทดสอบชั้นที่สองของ engine เอง)
    const e = createSyncEngine({
      db: t.dbs.get('t1')!,
      transport: {
        syncBatch: (b, k) => t.api.syncBatch(b, k),
        uploadFile: async () => ({ documentId: 'x' }),
      },
      clock: t.clock,
      network: t.network,
      scheduler: t.scheduler,
      newId: () => globalThis.crypto.randomUUID(),
      driverId: 'd2',
    });
    await e.start();
    expect((await e.status()).paused).toBe('foreignOwner');
    await e.syncNow();
    await e.resume();
    await e.retryFailed();
    expect((await e.prepareSignOut()).safe).toBe(false);
    await expect(e.recordStopEvent(arrive('b0'))).rejects.toBeInstanceOf(ForeignQueueError);
    t.network.set(false);
    t.network.set(true);
    await t.scheduler.tick();
    expect(srv.applied.size).toBe(0);
    expect((await e.status()).paused).toBe('foreignOwner');
    e.stop();
  });

  it('B ออกจากระบบได้ (คิวไม่ใช่ของ B) · ไม่ลบฐานของ A · ไม่ส่งคิวของ A', async () => {
    const { srv, t } = await bOnADevice();
    expect(await run(() => t.app.signOut())).toEqual({ ok: true });
    expect(srv.applied.size).toBe(0);
    expect(t.dbs.has('t1')).toBe(true);
  });

  it('เปิดแอปใหม่ด้วย session ของ B → ยังไม่ส่งคิวของ A', async () => {
    const { srv, t } = await bOnADevice();
    const t2 = testApp(srv.handler, {
      withEngine: true,
      device: { kv: t.kv, dbs: t.dbs },
    });
    await t2.app.boot();
    expect(t2.app.get().phase).toBe('ready');
    expect(t2.app.get().foreignQueue).toBe(5);
    expect(t2.app.engine()).toBeNull();
    await t2.scheduler.tick();
    expect(srv.applied.size).toBe(0);
  });

  it('A กลับมา login → ส่งคิวของ A ครบ', async () => {
    const { srv, t } = await bOnADevice();
    const t2 = testApp(server().handler, { withEngine: true, device: { kv: t.kv, dbs: t.dbs } });
    await t2.app.boot(); // session ของ B
    await t2.app.login({ phone: '+66812345678', otp: '111111', remember: true }); // driver d1
    await waitFor(async () => expect((await t2.app.engine()!.status()).pending).toBe(0));
    expect(t2.app.get().foreignQueue).toBe(0);
    expect(srv.applied.size).toBe(0); // server เดิม (ของรอบ B) ไม่ได้รับ
  });
});

describe('ออกจากระบบ (DRV-246 — ใช้จาก M9)', () => {
  it('มีคิวค้างส่งไม่ได้ → ไม่ออก บอกจำนวน (ไม่มีทางบังคับออกในแอป)', async () => {
    const t = testApp(
      () => {
        throw new TypeError('offline');
      },
      { session: session(), permDone: true, withEngine: true },
    );
    await render(<App app={t.app} />);
    await screen.findByTestId('screen-home');
    t.network.set(false);
    for (let i = 0; i < 2; i++) await t.app.engine()!.recordStopEvent(arrive(`s${i}`));
    const r = await run(() => t.app.signOut());
    expect(r).toEqual({
      ok: false,
      check: { safe: false, pending: 2, failed: 0, pendingFiles: 0, failedFiles: 0 },
    });
    expect(screen.getByTestId('screen-home')).toBeOnTheScreen();
    expect(t.kv.data.has('tms.driver.session')).toBe(true);
    expect(t.dbs.has('t1')).toBe(true);
  });

  it('ไม่มีคิวค้าง → ออกได้ · revoke · ลบฐานของ tenant + เบอร์ที่จำไว้', async () => {
    const seen: Seen[] = [];
    const t = testApp(
      (r) => {
        seen.push(r);
        return r.path === '/v1/oauth/revoke' ? json(200, {}) : json(207, { results: [] });
      },
      { session: session(), permDone: true, withEngine: true, lastPhone: '+66812345678' },
    );
    await render(<App app={t.app} />);
    await screen.findByTestId('screen-home');
    expect(await run(() => t.app.signOut())).toEqual({ ok: true });
    expect(seen.find((r) => r.path === '/v1/oauth/revoke')?.body).toEqual({
      token: 'ref-1',
      deviceId: 'inst-0001',
    });
    expect(await screen.findByTestId('screen-login')).toBeOnTheScreen();
    expect(t.dbs.has('t1')).toBe(false);
    expect(t.kv.data.has('tms.driver.lastPhone')).toBe(false);
    expect(t.opened[0]!.closed).toBe(true);
  });
});

describe('เปิดฐานไม่ได้ / boot ล้ม (DECISION 6)', () => {
  it('login ได้ token แต่เปิดฐานไม่ได้ → ยังเข้าแอปได้ ไม่มีคิว + log error', async () => {
    const t = testApp((r) => (r.path === '/v1/oauth/otp' ? otpAccepted() : json(200, token(2))), {
      withEngine: true,
      openFails: true,
      permDone: true,
    });
    await t.app.boot();
    await t.app.login({ phone: '+66812345678', otp: '123456', remember: true });
    expect(t.app.get().phase).toBe('ready');
    expect(t.app.engine()).toBeNull();
    expect(String(t.errors[0])).toContain('SQLCipher');
  });

  it('session ไม่มี driverId → ไม่เปิดคิว (fail-safe)', async () => {
    const t = testApp(() => json(200, {}), {
      session: session({ driverId: null }),
      permDone: true,
      withEngine: true,
    });
    await t.app.boot();
    expect(t.app.get().phase).toBe('ready');
    expect(t.app.engine()).toBeNull();
    expect(t.opened).toHaveLength(0);
  });

  it('boot ล้มผิดคาด (secure storage อ่านไม่ได้) → M1 + log', async () => {
    const t = testApp(() => json(200, {}), { withEngine: true });
    t.kv.getItemAsync = async () => {
      throw new Error('keystore unavailable');
    };
    await t.app.boot();
    expect(t.app.get().phase).toBe('signedOut');
    expect(String(t.errors[0])).toContain('keystore');
  });
});

describe('review รอบ 2', () => {
  it('R1 เปิดแอปแล้ว token หมดอายุ + refresh ถูกปฏิเสธระหว่าง boot → S5 และ engine ปิด', async () => {
    const first = testApp(
      () => {
        throw new TypeError('offline');
      },
      { session: session(), permDone: true, withEngine: true },
    );
    await first.app.boot();
    first.network.set(false);
    for (let i = 0; i < 2; i++) await first.app.engine()!.recordStopEvent(arrive(`a${i}`));
    const t = testApp(
      (r) =>
        r.path === '/v1/oauth/token' ? problem(400, 'invalid_grant') : problem(401, 'unauthorized'),
      {
        session: session({ accessExpiresAt: T0 - 1 }),
        permDone: true,
        withEngine: true,
        device: { kv: first.kv, dbs: first.dbs },
      },
    );
    await t.app.boot();
    await waitFor(() => expect(t.app.get().overlay).toEqual({ kind: 'sess' }));
    expect(t.app.get().phase).toBe('ready');
    await waitFor(() => expect(t.app.engine()).toBeNull());
  });

  it('R1 คำขอที่ได้ SessionExpiredError ซ้ำ (สถานะ API ไม่เปลี่ยนแล้ว) ขณะไม่มี dialog → S5', async () => {
    const t = testApp(() => json(200, {}), { session: session(), permDone: true });
    await t.app.boot();
    expect(t.app.get().overlay).toBeNull();
    t.app.noteError(
      new SessionExpiredError({ type: 'x', title: 'x', status: 401, code: 'invalid_grant' }),
    );
    expect(t.app.get().overlay).toEqual({ kind: 'sess' });
  });

  it('R2 signOut: มีรายการเข้าคิวระหว่างรอ revoke → ไม่ลบฐาน คืน ok:false (ออกแล้ว) · engine ไม่ให้ UI ระหว่างรอ', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const t = testApp(
      async (r) => {
        if (r.path === '/v1/oauth/revoke') {
          await gate;
          return json(200, {});
        }
        return json(207, { results: [], serverTime: new Date(T0).toISOString() });
      },
      { session: session(), permDone: true, withEngine: true },
    );
    await t.app.boot();
    const held = t.app.engine()!; // UI ที่ถือ engine ไว้ก่อนกดออก
    const p = t.app.signOut();
    await waitFor(() => expect(t.app.engine()).toBeNull());
    t.network.set(false);
    await held.recordStopEvent(arrive('late'));
    release();
    const r = await p;
    expect(r).toMatchObject({ ok: false, signedOut: true, check: { safe: false, pending: 1 } });
    expect(t.dbs.has('t1')).toBe(true);
    expect(t.app.get().phase).toBe('signedOut');
  });

  it('เปลี่ยนเจ้าของฐาน (คิวของคนก่อนว่าง) → ล้าง today_cache / trip_seen / แถวที่ส่งแล้วของคนก่อน', async () => {
    const t = testApp(
      (r) =>
        r.path === '/v1/oauth/token'
          ? json(200, token(5, { driver: 'd2' }))
          : json(207, {
              results: ((r.body as DriverSyncBatch).events ?? []).map((e) => ({
                kind: 'event',
                clientEventId: e.clientEventId,
                status: 'applied',
                serverId: 's',
              })),
              serverTime: new Date(T0).toISOString(),
            }),
      { session: session(), permDone: true, withEngine: true },
    );
    await t.app.boot();
    await t.app.engine()!.recordStopEvent(arrive('a0'));
    await t.app.engine()!.syncNow();
    const db = t.dbs.get('t1')!;
    await db.runAsync(
      `INSERT INTO today_cache (k, etag, body, fetched_ms) VALUES ('x', null, '{}', 1)`,
      [],
    );
    await db.runAsync(
      `INSERT INTO trip_seen (trip_id, status, last_seen_ms) VALUES ('trip-1', 'IN_PROGRESS', 1)`,
      [],
    );
    await t.app.login({ phone: '+66800000002', otp: '111111', remember: true }); // คนขับ d2
    const n = async (tb: string) =>
      (await db.getFirstAsync<{ n: number }>(`SELECT COUNT(*) AS n FROM ${tb}`, []))?.n;
    expect(t.app.engine()).not.toBeNull();
    expect(await n('outbox')).toBe(0);
    expect(await n('today_cache')).toBe(0);
    expect(await n('trip_seen')).toBe(0);
  });

  it('N1 event ของ A ส่งแล้วแต่รูปยังค้าง → B login = foreignOwner (รูปไม่หาย) · A กลับมา → อัปโหลดรูปได้', async () => {
    const a = testApp(
      () => {
        throw new TypeError('offline');
      },
      { session: session(), permDone: true, withEngine: true },
    );
    await a.app.boot();
    a.network.set(false);
    await a.app.engine()!.recordStopEvent({
      ...arrive('a0'),
      files: [{ kind: 'POD_PHOTO', uri: 'file:///a.jpg', mime: 'image/jpeg', bytes: 10 }],
    });
    const db = a.dbs.get('t1')!;
    await db.runAsync(`UPDATE outbox SET state = 'synced', server_id = 's1'`, []); // event ถึง server แล้ว รูปยังไม่ขึ้น
    a.kv.data.delete('tms.driver.session');
    let driver = 'd2';
    const t = testApp(
      (r) => {
        if (r.path === '/v1/oauth/token') return json(200, token(8, { driver }));
        if (r.path === '/v1/oauth/revoke') return json(200, {});
        // P2D-ST4-T01 อัปโหลดรูปจริง: จอง → PUT
        if (r.path === '/v1/documents')
          return json(201, {
            id: 'doc_a',
            status: 'pending',
            uploadUrl: 'https://api.example.com/v1/documents/doc_a/content?sig=x',
          });
        if (r.path === '/v1/documents/doc_a/content') return json(200, { id: 'doc_a' });
        return json(207, { results: [], serverTime: new Date(T0).toISOString() });
      },
      { permDone: true, withEngine: true, device: { kv: a.kv, dbs: a.dbs } },
    );
    await t.app.boot();
    await t.app.login({ phone: '+66800000002', otp: '111111', remember: true });
    expect(t.app.get().foreignQueue).toBe(1);
    expect(t.app.engine()).toBeNull();
    const files = () => db.getAllAsync<{ state: string }>(`SELECT state FROM files`, []);
    expect(await files()).toEqual([{ state: 'queued' }]);
    expect((await db.getFirstAsync<{ n: number }>(`SELECT COUNT(*) AS n FROM outbox`, []))?.n).toBe(
      1,
    );
    expect(await t.app.signOut()).toEqual({ ok: true }); // B ออกได้ (ไม่ใช่คิวของ B) ไม่ลบฐาน
    expect(t.dbs.has('t1')).toBe(true);
    driver = 'd1';
    await t.app.login({ phone: '+66812345678', otp: '111111', remember: true });
    expect(t.app.engine()).not.toBeNull();
    await waitFor(async () => expect(await files()).toEqual([{ state: 'uploaded' }]));
  });
});
