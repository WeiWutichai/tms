import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { AppRoot as App } from '../../App';
import { json, problem, type Seen } from '../api/testing';
import type { DriverSyncBatch } from '../api/types';
import { arrive, otpAccepted, session, testApp, token } from '../session/testing';

/**
 * P2D-ST3-T02 S5 เซสชันหมดอายุ + คิวค้าง (DRV-254 / DRV-104) — ชั้น API จริง + outbox จริง (node:sqlite) + fetch ปลอม
 * server ปลอม: ก่อน login ใหม่ refresh = invalid_grant (เครื่องถูกเพิกถอน) · events ด้วย token เก่า = 401
 */
function server(o: { reloginDriver?: string } = {}) {
  let loggedIn = false;
  const applied = new Set<string>();
  const handler = (r: Seen) => {
    if (r.path === '/v1/oauth/otp') return otpAccepted();
    if (r.path === '/v1/oauth/revoke') return json(200, {});
    if (r.path === '/v1/oauth/token') {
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

async function expireWithQueue(o: { reloginDriver?: string } = {}) {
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
  for (let i = 0; i < 5; i++) await engine.recordStopEvent(arrive(`stop-${i}`));
  await engine.syncNow();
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
    await waitFor(async () => expect((await engine.status()).pending).toBe(0));
    expect(srv.applied.size).toBe(5);
    expect(await engine.status()).toMatchObject({ paused: null, failed: 0 });
    expect(t.app.get().foreignQueue).toBe(0);
  });

  it('login คนละคนใน tenant เดียวกัน → ไม่ส่งคิวเดิม (DRV-254)', async () => {
    const { srv, t } = await expireWithQueue({ reloginDriver: 'd2' });
    await fireEvent.press(screen.getByTestId('dialog-sess-login'));
    await screen.findByText('กรอกรหัส OTP');
    await fireEvent.changeText(screen.getByTestId('login-otp'), '246810');
    expect(await screen.findByTestId('screen-home')).toBeOnTheScreen();
    expect(srv.applied.size).toBe(0);
    expect(t.app.get().foreignQueue).toBe(5);
  });
});

describe('ออกจากระบบ (DRV-246 — ใช้จาก M9)', () => {
  it('มีคิวค้างส่งไม่ได้ → ไม่ออก บอกจำนวน · force → เพิกถอน token แล้วกลับ M1', async () => {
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
    const r = await t.app.signOut();
    expect(r).toEqual({
      ok: false,
      check: { safe: false, pending: 2, failed: 0, pendingFiles: 0, failedFiles: 0 },
    });
    expect(screen.getByTestId('screen-home')).toBeOnTheScreen();
    expect(await t.app.signOut({ force: true })).toEqual({ ok: true });
    expect(await screen.findByTestId('screen-login')).toBeOnTheScreen();
    expect(t.kv.data.has('tms.driver.session')).toBe(false);
  });

  it('ไม่มีคิวค้าง → ออกได้ · revoke refresh token ของเครื่องนี้', async () => {
    const seen: Seen[] = [];
    const t = testApp(
      (r) => {
        seen.push(r);
        return r.path === '/v1/oauth/revoke' ? json(200, {}) : json(207, { results: [] });
      },
      { session: session(), permDone: true, withEngine: true },
    );
    await render(<App app={t.app} />);
    await screen.findByTestId('screen-home');
    expect(await t.app.signOut()).toEqual({ ok: true });
    expect(seen.find((r) => r.path === '/v1/oauth/revoke')?.body).toEqual({
      token: 'ref-1',
      deviceId: 'inst-0001',
    });
    expect(await screen.findByTestId('screen-login')).toBeOnTheScreen();
  });
});
