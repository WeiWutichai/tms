import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { AppRoot as App } from '../../App';
import { json, problem, type Seen } from '../api/testing';
import type { DriverSyncBatch } from '../api/types';
import { parseLoginQr, sanitizeLoginCode } from '../session/loginQr';
import { INSTALLATION, arrive, otpAccepted, session, testApp, token } from '../session/testing';

/** D-85 เข้าสู่ระบบด้วย QR ที่บริษัทออกให้ — ชั้น API จริง + fetch ปลอม + กล้องปลอม */
const TOKEN = 'Ab-_'.repeat(10) + 'xyz';
const QR = `TMSDRV1:${TOKEN}`;
const body = (r: Seen) => r.body as Record<string, unknown>;
const grants = (seen: Seen[]) => seen.filter((r) => r.path === '/v1/oauth/token').map(body);
const otps = (seen: Seen[]) => seen.filter((r) => r.path === '/v1/oauth/otp');

async function toQr(t: ReturnType<typeof testApp>) {
  await render(<App app={t.app} />);
  await fireEvent.press(await screen.findByTestId('login-scan-qr'));
  await screen.findByTestId('login-qr-step');
}
const scan = (t: ReturnType<typeof testApp>, data: string) =>
  act(async () => {
    t.media.scan(data);
  });

describe('parseLoginQr', () => {
  it('รับเฉพาะรูปแบบของแอป', () => {
    expect(parseLoginQr(QR)).toEqual({ kind: 'ok', qrToken: TOKEN });
    expect(parseLoginQr(`TMSDRV2:${TOKEN}`)).toEqual({ kind: 'newer' });
    for (const x of [
      '',
      TOKEN,
      'https://evil.example/TMSDRV1:abc',
      `${QR}x`,
      ` ${QR}`,
      'TMSDRV1:short',
      'tmsdrv1:' + TOKEN,
      `${QR}\n`,
    ])
      expect([x, parseLoginQr(x)]).toEqual([x, { kind: 'other' }]);
    expect(sanitizeLoginCode('4071-82 65 99')).toBe('40718265');
  });
});

describe('D-85 เข้าด้วย QR', () => {
  it('สแกน → เข้าแอปทันที · ส่ง grant driver_qr ครั้งเดียวแม้กล้องอ่านซ้ำ · ไม่ขอ OTP · ไม่จำเบอร์', async () => {
    const t = testApp(() => json(200, token(2)), {
      perms: { cam: 'granted' },
      lastPhone: '+66811111111',
    });
    await toQr(t);
    await act(async () => {
      t.media.scan(QR);
      t.media.scan(QR);
      t.media.scan(QR);
    });
    expect(await screen.findByTestId('screen-perm')).toBeOnTheScreen();
    expect(grants(t.seen)).toEqual([
      {
        grant_type: 'driver_qr',
        qrToken: TOKEN,
        deviceId: INSTALLATION,
        platform: 'android',
        appVersion: '1.0.0',
      },
    ]);
    expect(otps(t.seen)).toEqual([]);
    expect(t.kv.data.get('tms.driver.session')).toContain('acc-2');
    expect(t.kv.data.has('tms.driver.lastPhone')).toBe(false);
  });

  it('QR อื่น → บอกชัด และไม่ส่งอะไรไป server · QR รุ่นใหม่กว่า → ให้อัปเดต · แล้วสแกนใบถูกได้ต่อ', async () => {
    const t = testApp(() => json(200, token(2)), { perms: { cam: 'granted' } });
    await toQr(t);
    await scan(t, 'https://example.com/?secret=1');
    expect(screen.getByTestId('callout-err')).toHaveTextContent('ไม่ใช่ QR เข้าแอปคนขับ', {
      exact: false,
    });
    await scan(t, `TMSDRV9:${TOKEN}`);
    expect(screen.getByTestId('callout-err')).toHaveTextContent('QR นี้ต้องใช้แอปรุ่นใหม่กว่า', {
      exact: false,
    });
    expect(t.seen).toEqual([]);
    await scan(t, QR);
    expect(await screen.findByTestId('screen-perm')).toBeOnTheScreen();
  });

  it('ใบใช้ไม่ได้ → ข้อความขอใหม่ · ไม่ยิงใบเดิมซ้ำ · ใบใหม่เข้าได้', async () => {
    let n = 0;
    const t = testApp(
      () => (++n === 1 ? problem(422, 'driver_login_code_invalid') : json(200, token(2))),
      { perms: { cam: 'granted' } },
    );
    await toQr(t);
    await scan(t, QR);
    expect(await screen.findByTestId('callout-err')).toHaveTextContent(
      'QR หรือรหัสนี้ใช้ไม่ได้ อาจหมดอายุหรือใช้ไปแล้ว ขอใหม่จากฝ่ายจัดรถ',
      { exact: false },
    );
    await scan(t, QR);
    expect(grants(t.seen)).toHaveLength(1);
    await scan(t, `TMSDRV1:${'n'.repeat(43)}`);
    expect(await screen.findByTestId('screen-perm')).toBeOnTheScreen();
  });

  it('QR หลายใบในกรอบสลับกัน → ใบที่ถูกปฏิเสธส่งครั้งเดียว · ใบที่ล้มเพราะเน็ตลองใหม่ได้', async () => {
    const [bad, good] = ['b', 'g'].map((c) => c.repeat(43));
    let on = false;
    const t = testApp(
      (r) => {
        if (body(r).qrToken === bad) return problem(422, 'driver_login_code_invalid');
        if (!on) throw new TypeError('offline');
        return json(200, token(2));
      },
      { perms: { cam: 'granted' } },
    );
    await toQr(t);
    for (let i = 0; i < 3; i++)
      for (const x of [`TMSDRV1:${bad}`, 'https://example.com', `TMSDRV1:${good}`])
        await scan(t, x);
    expect(grants(t.seen).map((g) => g.qrToken)).toEqual([bad, good]);
    on = true;
    const spy = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 4000);
    try {
      await scan(t, `TMSDRV1:${bad}`);
      await scan(t, `TMSDRV1:${good}`);
    } finally {
      spy.mockRestore();
    }
    expect(await screen.findByTestId('screen-perm')).toBeOnTheScreen();
    expect(grants(t.seen).map((g) => g.qrToken)).toEqual([bad, good, good]);
  });

  it('ไม่มีเน็ต → บอกให้ต่อเน็ต · สแกนใบเดิมซ้ำได้หลัง 3 วินาที', async () => {
    let on = false;
    const t = testApp(
      () => {
        if (!on) throw new TypeError('offline');
        return json(200, token(2));
      },
      { perms: { cam: 'granted' } },
    );
    await toQr(t);
    await scan(t, QR);
    expect(await screen.findByTestId('callout-err')).toHaveTextContent(
      'ต้องเชื่อมต่ออินเทอร์เน็ต',
      {
        exact: false,
      },
    );
    on = true;
    await scan(t, QR);
    expect(grants(t.seen)).toHaveLength(1);
    const real = Date.now();
    const spy = jest.spyOn(Date, 'now').mockReturnValue(real + 4000);
    try {
      await scan(t, QR);
    } finally {
      spy.mockRestore();
    }
    expect(await screen.findByTestId('screen-perm')).toBeOnTheScreen();
  });

  it('ไม่ให้สิทธิ์กล้อง → กรอกรหัส 8 หลักได้ · ยังไม่ครบกดไม่ได้ · ครบแล้วเข้าแอป', async () => {
    const t = testApp(() => json(200, token(2)), { answers: { cam: 'denied' } });
    await toQr(t);
    expect(await screen.findByText('ไม่ได้ให้สิทธิ์กล้อง')).toBeOnTheScreen();
    expect(screen.queryByTestId('camera-surface-scan')).toBeNull();
    expect(t.perms.requested).toEqual(['cam']);
    await fireEvent.press(screen.getByTestId('bottom-bar-secondary'));
    await fireEvent.changeText(screen.getByTestId('login-code'), '4071 82');
    await fireEvent.press(screen.getByTestId('login-code-submit'));
    expect(screen.getByTestId('toast')).toHaveTextContent('กรอกรหัสให้ครบ 8 หลัก');
    await fireEvent.changeText(screen.getByTestId('login-code'), '4071-8265');
    expect(screen.getByTestId('login-code')).toHaveDisplayValue('4071 8265');
    await fireEvent.press(screen.getByTestId('login-code-submit'));
    expect(await screen.findByTestId('screen-perm')).toBeOnTheScreen();
    expect(grants(t.seen)).toMatchObject([{ grant_type: 'driver_qr', loginCode: '40718265' }]);
  });

  it('สิทธิ์กล้องถูกปิดถาวร → ปุ่มเปิดการตั้งค่า (ไม่ถามซ้ำ)', async () => {
    const t = testApp(() => json(200, token(2)), { perms: { cam: 'blocked' } });
    await toQr(t);
    await fireEvent.press(await screen.findByText('เปิดการตั้งค่า'));
    expect(t.perms.settingsOpened()).toBe(1);
    expect(t.perms.requested).toEqual([]);
  });

  it('พิมพ์รหัสผิดถี่ → เวลารอ · ย้อนกลับไปสแกน → ย้อนกลับไปขั้นเบอร์', async () => {
    const t = testApp(() => problem(429, 'rate_limited', { retryAfter: 600 }), {
      perms: { cam: 'granted' },
    });
    await toQr(t);
    await fireEvent.press(screen.getByTestId('bottom-bar-secondary'));
    await fireEvent.changeText(screen.getByTestId('login-code'), '00000000');
    await fireEvent.press(screen.getByTestId('login-code-submit'));
    expect(await screen.findByTestId('callout-err')).toHaveTextContent('ลองใหม่ได้ในอีก 10 นาที', {
      exact: false,
    });
    await fireEvent.press(screen.getByTestId('app-bar-back'));
    expect(screen.getByTestId('login-qr-step')).toBeOnTheScreen();
    expect(screen.queryByTestId('callout-err')).toBeNull();
    await fireEvent.press(screen.getByTestId('app-bar-back'));
    expect(screen.getByTestId('login-phone')).toBeOnTheScreen();
  });

  describe('S5 เซสชันหมดอายุ', () => {
    function server(driver = 'd1', otp: Promise<void> = Promise.resolve()) {
      let loggedIn = false;
      const applied: string[] = [];
      const handler = (r: Seen) => {
        if (r.path.startsWith('/v1/driver/') && r.method === 'GET') throw new TypeError('offline');
        if (r.path === '/v1/oauth/otp') return otp.then(otpAccepted);
        if (r.path === '/v1/oauth/token') {
          if (body(r).grant_type !== 'driver_qr') return problem(400, 'invalid_grant');
          loggedIn = true;
          return json(200, token(7, { driver }));
        }
        if (!loggedIn) return problem(401, 'unauthorized');
        const events = (r.body as DriverSyncBatch).events ?? [];
        applied.push(...events.map((e) => e.clientEventId));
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
    async function expire(t: ReturnType<typeof testApp>) {
      await render(<App app={t.app} />);
      await screen.findByTestId('screen-home');
      await act(async () => {
        const e = t.app.engine()!;
        t.network.set(false);
        for (let i = 0; i < 3; i++) await e.recordStopEvent(arrive(`stop-${i}`));
        t.network.set(true);
        await e.syncNow();
      });
      await fireEvent.press(await screen.findByTestId('dialog-sess-login'));
    }

    it('คนที่เข้าด้วย QR (ไม่มีเบอร์ที่จำไว้) → M1 ไม่ส่ง SMS เอง · สแกน QR คนเดิม → คิวค้างส่งครบ', async () => {
      const s = server();
      const t = testApp(s.handler, {
        session: session(),
        permDone: true,
        withEngine: true,
        perms: { cam: 'granted' },
      });
      await expire(t);
      expect(await screen.findByTestId('login-phone')).toBeOnTheScreen();
      await fireEvent.press(screen.getByTestId('login-scan-qr'));
      await screen.findByTestId('camera-surface-scan');
      await scan(t, QR);
      await screen.findByTestId('screen-home');
      await waitFor(() => expect(s.applied).toHaveLength(3));
      expect(otps(t.seen)).toEqual([]);
    });

    it('คนที่เข้าด้วย OTP → ขั้น OTP เดิมมีปุ่มสแกน QR · คำตอบ OTP ที่มาช้าไม่ดึงออกจากจอสแกน', async () => {
      let answer = () => {};
      const s = server('d1', new Promise((ok) => (answer = ok)));
      const t = testApp(s.handler, {
        session: session(),
        permDone: true,
        withEngine: true,
        lastPhone: '+66812345678',
        perms: { cam: 'granted' },
      });
      await expire(t);
      await fireEvent.press(await screen.findByTestId('login-scan-qr'));
      await waitFor(() => expect(otps(t.seen)).toHaveLength(1));
      await screen.findByTestId('camera-surface-scan');
      await act(async () => answer());
      expect(screen.getByTestId('camera-surface-scan')).toBeOnTheScreen();
      await scan(t, QR);
      expect(await screen.findByTestId('screen-home')).toBeOnTheScreen();
    });

    it('QR ของคนขับคนอื่น → ไม่ส่งคิวของคนเดิม คิวยังอยู่ (เหมือน OTP — DRV-254)', async () => {
      const s = server('d2');
      const t = testApp(s.handler, {
        session: session(),
        permDone: true,
        withEngine: true,
        perms: { cam: 'granted' },
      });
      await expire(t);
      await fireEvent.press(await screen.findByTestId('login-scan-qr'));
      await screen.findByTestId('camera-surface-scan');
      await scan(t, QR);
      await screen.findByTestId('screen-home');
      await waitFor(() => expect(t.app.get().foreignQueue).toBe(3));
      expect(t.app.engine()).toBeNull();
      expect(s.applied).toEqual([]);
      const rows = await t.dbs
        .get('t1')!
        .getAllAsync<{ driver_id: string; state: string }>(
          'SELECT driver_id, state FROM outbox',
          [],
        );
      expect(rows).toHaveLength(3);
      expect(rows.every((r) => r.driver_id === 'd1' && r.state === 'pending')).toBe(true);
    });
  });
});
