import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { AppRoot as App } from '../../App';
import { problem, json, type Seen } from '../api/testing';
import { color } from '../theme';
import { today } from '../jobs/testing';
import { PERM_KEY, PRIVACY_NOTICE_VERSION } from '../session/prefs';
import { otpAccepted, session, testApp, token, INSTALLATION } from '../session/testing';
import { nationalDisplay, resendWaitMs, toE164 } from './LoginScreen';

/**
 * P2D-ST3-T02 flow test ของ M1 เข้าสู่ระบบ — ชั้น API จริง + fetch ปลอม (ไม่มีเครือข่าย)
 * server ปลอมตอบตามสัญญาของ branch p2/st1-t01-driver-otp-login (202 / 300 {tenants} / problem+json)
 */
const body = (r: Seen) => r.body as Record<string, unknown>;
const tokenCalls = (seen: Seen[]) =>
  seen.filter((r) => r.path === '/v1/oauth/token').map((r) => body(r));

async function start(t: ReturnType<typeof testApp>) {
  await render(<App app={t.app} />);
  await screen.findByTestId('screen-login');
}

async function toOtp() {
  await fireEvent.changeText(screen.getByTestId('login-phone'), '081 234 5678');
  await fireEvent.press(screen.getByTestId('login-request-otp'));
  await screen.findByText('กรอกรหัส OTP');
}

describe('M1 ตัวช่วย', () => {
  it('+66 คงที่ ตัด 0 นำหน้า · แสดงเบอร์เดิมตามรูปต้นแบบ', () => {
    expect(toE164('81 234 5678')).toBe('+66812345678');
    expect(toE164('0812345678')).toBe('+66812345678');
    expect(nationalDisplay('+66812345678')).toBe('81 234 5678');
  });
  it('ช่วงรอขอรหัสใหม่คิดจากเวลาของ server (ไม่ขึ้นกับนาฬิกาเครื่อง)', () => {
    expect(
      resendWaitMs({
        accepted: true,
        expiresAt: '2030-01-01T00:05:00Z',
        resendAvailableAt: '2030-01-01T00:01:00Z',
      }),
    ).toBe(60_000);
  });
});

describe('M1 เข้าสู่ระบบ (flow)', () => {
  it('เบอร์ → OTP → บริษัทเดียว → M10 · ส่ง deviceId/remember ตามสัญญา API', async () => {
    const t = testApp((r) => (r.path === '/v1/oauth/otp' ? otpAccepted() : json(200, token(2))));
    await start(t);
    await toOtp();
    expect(body(t.seen[0]!)).toEqual({ phone: '+66812345678' });
    expect(screen.getByTestId('toast')).toHaveTextContent('ส่งรหัส OTP แล้ว');
    expect(screen.getByText('ส่งรหัสไปที่ +66 81 234 5678')).toBeOnTheScreen();
    expect(screen.getByTestId('login-resend-note')).toHaveTextContent('ขอรหัสใหม่ได้ใน 60 วินาที');
    expect(screen.getByText('เปลี่ยนเบอร์')).toBeOnTheScreen();
    expect(screen.getByText('ส่งรหัสอีกครั้ง')).toBeOnTheScreen();
    // ปุ่มยืนยันกดไม่ได้จนครบ 6 หลัก (P() ของต้นแบบ — กดแล้วบอกเหตุผล)
    await fireEvent.changeText(screen.getByTestId('login-otp'), '12a3');
    expect(screen.getByTestId('login-otp')).toHaveDisplayValue('123');
    expect(screen.getByTestId('otp-digit-3')).toHaveStyle({ borderColor: color.accent });
    await fireEvent.press(screen.getByTestId('login-verify'));
    expect(screen.getByTestId('toast')).toHaveTextContent('กรอกรหัส 6 หลัก');
    // ครบ 6 หลัก = ยืนยันทันที
    await fireEvent.changeText(screen.getByTestId('login-otp'), '123456');
    expect(await screen.findByTestId('screen-perm')).toBeOnTheScreen();
    expect(tokenCalls(t.seen)).toEqual([
      {
        grant_type: 'otp',
        phone: '+66812345678',
        otp: '123456',
        remember: true,
        deviceId: INSTALLATION,
        platform: 'android',
        appVersion: '1.0.0',
      },
    ]);
    // token เก็บใน secure storage · เบอร์จำไว้ใช้กับ S5
    expect(t.kv.data.get('tms.driver.session')).toContain('acc-2');
    expect(t.kv.data.get('tms.driver.lastPhone')).toBe('+66812345678');
  });

  it('เบอร์อยู่ 2 บริษัท → 300 → จอเลือกบริษัท 2 รายการ → เลือก + ไม่จำเครื่อง → ส่ง tenantId', async () => {
    const t = testApp((r) => {
      if (r.path === '/v1/oauth/otp') return otpAccepted();
      if (!body(r).tenantId)
        return json(300, {
          tenants: [
            {
              id: 'd1',
              tenantId: 't1',
              name: 'บริษัท ก ขนส่ง',
              employmentType: 'EMPLOYEE_SALARIED',
              defaultVehiclePlate: '70-1234 กทม.',
            },
            {
              id: 'd9',
              tenantId: 't2',
              name: 'บริษัท ข โลจิสติกส์',
              employmentType: 'EMPLOYEE_PER_TRIP',
              defaultVehiclePlate: null,
            },
          ],
        });
      return json(200, token(3, { tenant: 't2', driver: 'd9' }));
    });
    await start(t);
    await toOtp();
    await fireEvent.changeText(screen.getByTestId('login-otp'), '654321');
    expect(await screen.findByText('เลือกบริษัท')).toBeOnTheScreen();
    expect(
      screen.getByText('เบอร์นี้ผูกกับ 2 บริษัท เลือกบริษัทที่จะทำงานวันนี้'),
    ).toBeOnTheScreen();
    expect(screen.getByText('บริษัท ก ขนส่ง')).toBeOnTheScreen();
    expect(screen.getByText('คนขับประจำ · 70-1234 กทม.')).toBeOnTheScreen();
    expect(screen.getByText('บริษัท ข โลจิสติกส์')).toBeOnTheScreen();
    expect(screen.getByTestId('login-tenant-0')).toBeSelected();
    expect(screen.getByTestId('login-remember')).toBeChecked();
    await fireEvent.press(screen.getByTestId('login-tenant-1'));
    await fireEvent.press(screen.getByTestId('login-remember'));
    expect(screen.getByTestId('login-remember')).not.toBeChecked();
    await fireEvent.press(screen.getByTestId('login-sign-in'));
    expect(await screen.findByTestId('screen-perm')).toBeOnTheScreen();
    const calls = tokenCalls(t.seen);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({ otp: '654321', tenantId: 't2', remember: false });
    expect(t.app.get().session).toMatchObject({ tenantId: 't2', driverId: 'd9' });
  });

  it('OTP ผิด → บอกครั้งที่เหลือ · ผิดครบ 5 ครั้ง → ข้อความล็อก + เวลารอ', async () => {
    let n = 0;
    const t = testApp((r) => {
      if (r.path === '/v1/oauth/otp') return otpAccepted();
      n += 1;
      if (n < 5) return problem(400, 'otp_invalid', { attemptsLeft: 5 - n });
      return problem(429, 'otp_locked', { retryAfter: 900 });
    });
    await start(t);
    await toOtp();
    for (let i = 0; i < 4; i++) {
      await fireEvent.changeText(screen.getByTestId('login-otp'), '000000');
      await waitFor(() =>
        expect(screen.getByTestId('callout-err')).toHaveTextContent(`ใส่ได้อีก ${4 - i} ครั้ง`, {
          exact: false,
        }),
      );
      expect(screen.getByTestId('callout-err')).toHaveTextContent('รหัสไม่ถูกต้อง', {
        exact: false,
      });
      expect(screen.getByTestId('login-otp')).toHaveDisplayValue(''); // ล้างให้กรอกใหม่
    }
    await fireEvent.changeText(screen.getByTestId('login-otp'), '000000');
    await waitFor(() =>
      expect(screen.getByTestId('callout-err')).toHaveTextContent(
        'ใส่รหัสผิดครบ 5 ครั้ง ลองใหม่ภายหลัง',
        { exact: false },
      ),
    );
    expect(screen.getByTestId('callout-err')).toHaveTextContent('ลองใหม่ได้ในอีก 15 นาที', {
      exact: false,
    });
    expect(screen.getByTestId('screen-login')).toBeOnTheScreen();
  });

  it('ไม่มีเน็ตตอนเข้าครั้งแรก → ข้อความต้องต่ออินเทอร์เน็ต (spec/04 §8)', async () => {
    const t = testApp(() => {
      throw new TypeError('Network request failed');
    });
    await start(t);
    await fireEvent.changeText(screen.getByTestId('login-phone'), '812345678');
    await fireEvent.press(screen.getByTestId('login-request-otp'));
    expect(await screen.findByTestId('callout-err')).toHaveTextContent(
      'ต้องเชื่อมต่ออินเทอร์เน็ตเพื่อเข้าสู่ระบบครั้งแรก',
      { exact: false },
    );
    expect(screen.queryByText('กรอกรหัส OTP')).toBeNull();
  });

  it('เบอร์ไม่ได้ลงทะเบียน → ข้อความ DRV-101 (ไม่บอกว่ามีบริษัทไหน)', async () => {
    const t = testApp((r) =>
      r.path === '/v1/oauth/otp' ? otpAccepted() : problem(404, 'driver_not_registered'),
    );
    await start(t);
    await toOtp();
    await fireEvent.changeText(screen.getByTestId('login-otp'), '111111');
    expect(await screen.findByTestId('callout-err')).toHaveTextContent(
      'เบอร์นี้ยังไม่ได้ลงทะเบียน ติดต่อฝ่ายจัดรถของบริษัท',
      { exact: false },
    );
  });

  it('ขอรหัสใหม่: ก่อนครบ 60 วิ = บอกเหตุผล · ครบแล้ว = ส่งใหม่ · เปลี่ยนเบอร์กลับขั้นแรก', async () => {
    const t = testApp(() => otpAccepted());
    await start(t);
    const base = Date.now();
    await toOtp();
    await fireEvent.press(screen.getByTestId('bottom-bar-secondary'));
    expect(screen.getByTestId('toast')).toHaveTextContent(/ขอรหัสใหม่ได้ใน (59|60) วินาที/);
    expect(t.seen.filter((r) => r.path === '/v1/oauth/otp')).toHaveLength(1);
    const spy = jest.spyOn(Date, 'now').mockReturnValue(base + 61_000);
    try {
      await waitFor(
        () =>
          expect(screen.getByTestId('login-resend-note')).toHaveTextContent(
            'ยังไม่ได้รับรหัส กดส่งรหัสอีกครั้ง',
          ),
        { timeout: 3000 },
      );
      await fireEvent.press(screen.getByTestId('bottom-bar-secondary'));
      await waitFor(() => expect(screen.getByTestId('toast')).toHaveTextContent('ส่งรหัสใหม่แล้ว'));
    } finally {
      spy.mockRestore();
    }
    expect(t.seen.filter((r) => r.path === '/v1/oauth/otp')).toHaveLength(2);
    await fireEvent.press(screen.getByTestId('login-change-phone'));
    expect(screen.getByText('เบอร์โทรศัพท์มือถือ')).toBeOnTheScreen();
  });

  it('server ตอบ otp_resend_too_soon → ไปขั้น OTP และนับถอยหลังตาม Retry-After', async () => {
    const t = testApp(() => problem(429, 'otp_resend_too_soon', { retryAfter: 42 }));
    await start(t);
    await fireEvent.changeText(screen.getByTestId('login-phone'), '812345678');
    await fireEvent.press(screen.getByTestId('login-request-otp'));
    expect(await screen.findByText('กรอกรหัส OTP')).toBeOnTheScreen();
    expect(screen.getByTestId('login-resend-note')).toHaveTextContent('ขอรหัสใหม่ได้ใน 42 วินาที');
    expect(screen.getByTestId('callout-err')).toHaveTextContent('ขอรหัสใหม่ได้ใน 42 วินาที');
  });

  it('เปิดแอปที่มี token + ผ่าน M10 แล้ว → M2 ทันที ไม่ต้องต่อเน็ต', async () => {
    const t = testApp(
      () => {
        throw new TypeError('offline');
      },
      { session: session(), permDone: true },
    );
    await render(<App app={t.app} />);
    expect(await screen.findByTestId('screen-home')).toBeOnTheScreen();
    expect(screen.getByText('งานวันนี้')).toBeOnTheScreen();
    // ไม่ต้องรอเน็ตก่อนเห็น M2 — เรียกแค่ดึงงานวันนี้เบื้องหลัง (P2D-ST3-T03) ซึ่งล้มเงียบเมื่อออฟไลน์
    // + โปรไฟล์ M9 / ข้อความ M18 (P2D-ST6-T01/T02) — GET เบื้องหลังเหมือนกัน
    const bg = new Set(['/v1/driver/today', '/v1/driver/me', '/v1/driver/notifications']);
    expect(t.seen.every((r) => r.method === 'GET' && bg.has(r.path))).toBe(true);
  });

  it('แม่แบบประกาศในแอปเวอร์ชันใหม่ → ต้องผ่าน M10 อีกครั้ง', async () => {
    const t = testApp((r) => json(200, r.path === '/v1/driver/today' ? today({ trips: [] }) : {}), {
      session: session(),
    });
    t.kv.data.set(PERM_KEY, JSON.stringify({ noticeVersion: 'old', ackAt: 'x', answers: {} }));
    await render(<App app={t.app} />);
    expect(await screen.findByTestId('screen-perm')).toBeOnTheScreen();
    expect(PRIVACY_NOTICE_VERSION).not.toBe('old');
  });

  it('426 ตอนขอ OTP → dialog บังคับอัปเดต ปิดไม่ได้ · ปุ่มเปิด store', async () => {
    const { Linking } = require('react-native') as typeof import('react-native');
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    const t = testApp(() =>
      problem(426, 'upgrade_required', { storeUrl: 'https://play.google.com/store/apps/x' }),
    );
    await start(t);
    await fireEvent.changeText(screen.getByTestId('login-phone'), '812345678');
    await fireEvent.press(screen.getByTestId('login-request-otp'));
    expect(await screen.findByTestId('dialog-upgrade')).toBeOnTheScreen();
    expect(screen.getByText('ต้องอัปเดตแอป')).toBeOnTheScreen();
    expect(screen.queryByTestId('callout-err')).toBeNull();
    await fireEvent.press(screen.getByTestId('dialog-upgrade-open'));
    expect(open).toHaveBeenCalledWith('https://play.google.com/store/apps/x');
    expect(screen.getByTestId('dialog-upgrade')).toBeOnTheScreen();
    open.mockRestore();
    await act(async () => undefined);
  });
});
