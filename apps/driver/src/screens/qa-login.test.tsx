import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { AppState, BackHandler } from 'react-native';
import { AppRoot as App } from '../../App';
import { json, problem, type Seen } from '../api/testing';
import { otpAccepted, session, testApp, token } from '../session/testing';
import { PERM_KEY } from '../session/prefs';
import { phoneComplete, sanitizePhone, sanitizeOtp, toE164 } from './LoginScreen';

const body = (r: Seen) => r.body as Record<string, unknown>;
const otpCalls = (seen: Seen[]) => seen.filter((r) => r.path === '/v1/oauth/otp').map(body);
const tokenCalls = (seen: Seen[]) => seen.filter((r) => r.path === '/v1/oauth/token').map(body);

async function start(t: ReturnType<typeof testApp>) {
  await render(<App app={t.app} />);
  await screen.findByTestId('screen-login');
}
async function typePhone(v: string) {
  await fireEvent.changeText(screen.getByTestId('login-phone'), v);
}
async function toOtp(phone = '081 234 5678') {
  await typePhone(phone);
  await fireEvent.press(screen.getByTestId('login-request-otp'));
  await screen.findByText('กรอกรหัส OTP');
}

/** BackHandler: เก็บ handler ที่จอลงทะเบียน แล้วจำลองกดปุ่มย้อนกลับ (ล่าสุดก่อน) */
function backSpy() {
  type H = Parameters<typeof BackHandler.addEventListener>[1];
  const hs: H[] = [];
  const add = jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_e, h) => {
    hs.push(h);
    return { remove: () => hs.splice(hs.indexOf(h), 1) };
  });
  return {
    press: () => {
      for (let i = hs.length - 1; i >= 0; i--) if (hs[i]!({} as Parameters<H>[0])) return true;
      return false; // ไม่มีใครรับ = OS ปิด/พักแอป
    },
    count: () => hs.length,
    restore: () => add.mockRestore(),
  };
}

describe('QA เบอร์โทร — ตัวช่วย', () => {
  it.each([
    ['81 234 5678', true, '+66812345678'],
    ['812345678', true, '+66812345678'],
    ['0812345678', true, '+66812345678'],
    ['081-234-5678', true, '+66812345678'],
    ['(081) 234 5678', true, '+66812345678'],
    ['08123456789', false, null],
    ['8123456', false, null],
  ])('%s → ok=%s', (raw, ok, e164) => {
    const v = sanitizePhone(raw);
    expect(phoneComplete(v)).toBe(ok);
    if (e164) expect(toE164(v)).toBe(e164);
  });

  it.each(['+66 81 234 5678', '+66812345678', '66812345678', '+66-81-234-5678'])(
    'วางเบอร์มีรหัสประเทศ %s → ตัด 66 ได้เบอร์ถูก (QA B1/B2)',
    (raw) => {
      const v = sanitizePhone(raw);
      expect(phoneComplete(v)).toBe(true);
      expect(toE164(v)).toBe('+66812345678');
    },
  );
});

describe('QA OTP วาง', () => {
  it.each([
    ['123 456', '123456'],
    ['123-456', '123456'],
    ['รหัส OTP ของคุณคือ 482913 หมดอายุใน 5 นาที (TMS)', '482913'],
    ['<#> 482913 is your code', '482913'],
    ['12', '12'],
  ])('%s → %s (QA B6)', (raw, out) => {
    expect(sanitizeOtp(raw)).toBe(out);
  });
});

describe('QA M1 flow', () => {
  it('วาง "+66 81 234 5678" แล้วกดขอรหัส → ส่ง +66812345678 (QA B1)', async () => {
    const t = testApp(() => otpAccepted());
    await start(t);
    await typePhone('+66 81 234 5678');
    expect(screen.getByTestId('login-phone')).toHaveDisplayValue('81 234 5678');
    await fireEvent.press(screen.getByTestId('login-request-otp'));
    await act(async () => undefined);
    expect(otpCalls(t.seen)).toEqual([{ phone: '+66812345678' }]);
  });

  it('เบอร์มีขีด/ช่องว่าง/0 นำหน้า → ส่ง E.164 ถูก · ยาวเกิน = toast "กรอกเบอร์โทรให้ครบ 9 หลัก" ไม่เรียก API', async () => {
    const t = testApp(() => otpAccepted());
    await start(t);
    await typePhone('0812-345-6789'); // 11 หลัก
    await fireEvent.press(screen.getByTestId('login-request-otp'));
    expect(screen.getByTestId('toast')).toHaveTextContent('กรอกเบอร์โทรให้ครบ 9 หลัก');
    expect(otpCalls(t.seen)).toHaveLength(0);
    await typePhone('081-234-5678');
    expect(screen.getByTestId('login-phone')).toHaveDisplayValue('0812345678');
    await fireEvent.press(screen.getByTestId('login-request-otp'));
    await screen.findByText('กรอกรหัส OTP');
    expect(otpCalls(t.seen)).toEqual([{ phone: '+66812345678' }]);
    expect(screen.getByText('ส่งรหัสไปที่ +66 81 234 5678')).toBeOnTheScreen();
  });

  it('วาง OTP 6 หลักทีเดียว (รวมช่องว่าง/ขีด) → ยืนยันครั้งเดียว', async () => {
    const t = testApp((r) => (r.path === '/v1/oauth/otp' ? otpAccepted() : json(200, token(2))));
    await start(t);
    await toOtp();
    await fireEvent.changeText(screen.getByTestId('login-otp'), '123-456');
    expect(await screen.findByTestId('screen-perm')).toBeOnTheScreen();
    expect(tokenCalls(t.seen)).toHaveLength(1);
    expect(tokenCalls(t.seen)[0]).toMatchObject({ otp: '123456' });
  });

  it('otp_invalid attemptsLeft แบบนับลง + otp_expired + otp_locked (วินาที)', async () => {
    const seq = [
      problem(400, 'otp_invalid', { attemptsLeft: 1 }),
      problem(400, 'otp_expired'),
      problem(429, 'otp_locked', { retryAfter: 45 }),
    ];
    const t = testApp((r) => (r.path === '/v1/oauth/otp' ? otpAccepted() : seq.shift()!));
    await start(t);
    await toOtp();
    await fireEvent.changeText(screen.getByTestId('login-otp'), '000000');
    await waitFor(() =>
      expect(screen.getByTestId('callout-err')).toHaveTextContent('ใส่ได้อีก 1 ครั้ง', {
        exact: false,
      }),
    );
    await fireEvent.changeText(screen.getByTestId('login-otp'), '000001');
    await waitFor(() =>
      expect(screen.getByTestId('callout-err')).toHaveTextContent('รหัสหมดอายุแล้ว กดขอรหัสใหม่', {
        exact: false,
      }),
    );
    await fireEvent.changeText(screen.getByTestId('login-otp'), '000002');
    await waitFor(() =>
      expect(screen.getByTestId('callout-err')).toHaveTextContent('ลองใหม่ได้ในอีก 45 วินาที', {
        exact: false,
      }),
    );
    expect(screen.getByTestId('callout-err')).toHaveTextContent('ใส่รหัสผิดครบ 5 ครั้ง', {
      exact: false,
    });
  });

  it('ขอ OTP เกินโควตา/ชม. (429 rate_limited retryAfter 1800) → ยังอยู่ขั้นเบอร์ + เวลารอ', async () => {
    const t = testApp(() => problem(429, 'rate_limited', { retryAfter: 1800 }));
    await start(t);
    await typePhone('812345678');
    await fireEvent.press(screen.getByTestId('login-request-otp'));
    const c = await screen.findByTestId('callout-err');
    expect(c).toHaveTextContent('ลองใหม่ได้ในอีก 30 นาที', { exact: false });
    expect(screen.queryByText('กรอกรหัส OTP')).toBeNull();
  });

  it('นับถอยหลังขอรหัสใหม่ลดลงทุกวินาที', async () => {
    const t = testApp(() => otpAccepted());
    await start(t);
    const base = Date.now();
    await toOtp();
    expect(screen.getByTestId('login-resend-note')).toHaveTextContent('ขอรหัสใหม่ได้ใน 60 วินาที');
    const spy = jest.spyOn(Date, 'now').mockReturnValue(base + 15_400);
    try {
      await waitFor(
        () =>
          expect(screen.getByTestId('login-resend-note')).toHaveTextContent(
            /ขอรหัสใหม่ได้ใน 4[45] วินาที/,
          ),
        { timeout: 3000 },
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('300 → 3 บริษัท: หัว "ผูกกับ 3 บริษัท" · 3 แถว (รถร่วม/คนขับประจำ) · เลือกตัวที่ 3 + จำเครื่อง (ค่าเริ่ม)', async () => {
    const tenants = [
      {
        id: 'd1',
        tenantId: 't1',
        name: 'บริษัท ก',
        employmentType: 'EMPLOYEE_SALARIED',
        defaultVehiclePlate: '70-1 กทม.',
      },
      {
        id: 'd2',
        tenantId: 't2',
        name: 'บริษัท ข',
        employmentType: 'CARRIER_DRIVER',
        defaultVehiclePlate: null,
      },
      {
        id: 'd3',
        tenantId: 't3',
        name: 'บริษัท ค',
        employmentType: 'EMPLOYEE_PER_TRIP',
        defaultVehiclePlate: null,
      },
    ];
    const t = testApp((r) => {
      if (r.path === '/v1/oauth/otp') return otpAccepted();
      if (!body(r).tenantId) return json(300, { tenants });
      return json(200, token(3, { tenant: 't3', driver: 'd3' }));
    });
    await start(t);
    await toOtp();
    await fireEvent.changeText(screen.getByTestId('login-otp'), '654321');
    expect(
      await screen.findByText('เบอร์นี้ผูกกับ 3 บริษัท เลือกบริษัทที่จะทำงานวันนี้'),
    ).toBeOnTheScreen();
    expect(screen.getByTestId('login-tenant-2')).toBeOnTheScreen();
    expect(screen.getByText('รถร่วม · สังกัดผู้รับเหมา')).toBeOnTheScreen();
    expect(screen.getAllByText('คนขับประจำ')).toHaveLength(1); // ไม่มีทะเบียน = แค่ "คนขับประจำ"
    expect(screen.getByText('คนขับประจำ · 70-1 กทม.')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('login-tenant-2'));
    expect(screen.getByTestId('login-tenant-2')).toBeSelected();
    expect(screen.getByTestId('login-tenant-0')).not.toBeSelected();
    await fireEvent.press(screen.getByTestId('login-sign-in'));
    expect(await screen.findByTestId('screen-perm')).toBeOnTheScreen();
    expect(tokenCalls(t.seen)[1]).toMatchObject({ tenantId: 't3', remember: true, otp: '654321' });
  });

  it('ขั้นเลือกบริษัท: รหัสหมดอายุ → กลับขั้น OTP พร้อมข้อความ', async () => {
    const t = testApp((r) => {
      if (r.path === '/v1/oauth/otp') return otpAccepted();
      if (!body(r).tenantId)
        return json(300, {
          tenants: [
            {
              id: 'd1',
              tenantId: 't1',
              name: 'A',
              employmentType: 'EMPLOYEE_SALARIED',
              defaultVehiclePlate: null,
            },
            {
              id: 'd2',
              tenantId: 't2',
              name: 'B',
              employmentType: 'EMPLOYEE_SALARIED',
              defaultVehiclePlate: null,
            },
          ],
        });
      return problem(400, 'otp_expired');
    });
    await start(t);
    await toOtp();
    await fireEvent.changeText(screen.getByTestId('login-otp'), '654321');
    await screen.findByText('เลือกบริษัท');
    await fireEvent.press(screen.getByTestId('login-sign-in'));
    expect(await screen.findByText('กรอกรหัส OTP')).toBeOnTheScreen();
    expect(screen.getByTestId('callout-err')).toHaveTextContent('รหัสหมดอายุแล้ว', {
      exact: false,
    });
  });

  it('เครื่องเคยเข้าสู่ระบบแล้ว + ไม่มีเน็ต → ข้อความทั่วไป (ไม่ใช่ "ครั้งแรก") (QA B5)', async () => {
    const t = testApp(() => {
      throw new TypeError('Network request failed');
    });
    t.kv.data.set('tms.driver.knownDevice', '1');
    await render(<App app={t.app} />);
    await screen.findByTestId('screen-login');
    await typePhone('812345678');
    await fireEvent.press(screen.getByTestId('login-request-otp'));
    const c = await screen.findByTestId('callout-err');
    expect(c).toHaveTextContent('ต้องเชื่อมต่ออินเทอร์เน็ตเพื่อเข้าสู่ระบบ');
  });

  it('วางข้อความ SMS ทั้งก้อนในช่อง OTP → ยืนยันด้วยรหัส 6 หลัก (QA B6)', async () => {
    const t = testApp((r) => (r.path === '/v1/oauth/otp' ? otpAccepted() : json(200, token(2))));
    await start(t);
    await toOtp();
    await fireEvent.changeText(
      screen.getByTestId('login-otp'),
      'รหัส OTP ของคุณคือ 482913 หมดอายุใน 5 นาที',
    );
    expect(await screen.findByTestId('screen-perm')).toBeOnTheScreen();
    expect(tokenCalls(t.seen)[0]).toMatchObject({ otp: '482913' });
  });

  it('ไม่มีเน็ตตอนยืนยัน OTP → ข้อความต้องต่อเน็ต · ยังอยู่ขั้น OTP', async () => {
    let off = false;
    const t = testApp((r) => {
      if (off) throw new TypeError('Network request failed');
      return otpAccepted();
    });
    await start(t);
    await toOtp();
    off = true;
    await fireEvent.changeText(screen.getByTestId('login-otp'), '123456');
    expect(await screen.findByTestId('callout-err')).toHaveTextContent(
      'ต้องเชื่อมต่ออินเทอร์เน็ตเพื่อเข้าสู่ระบบครั้งแรก',
      { exact: false },
    );
    expect(screen.getByText('กรอกรหัส OTP')).toBeOnTheScreen();
  });

  it('426 ตอนยืนยัน OTP → dialog บังคับอัปเดต ไม่มี callout · ปุ่มย้อนกลับปิด dialog ไม่ได้', async () => {
    const b = backSpy();
    try {
      const t = testApp((r) =>
        r.path === '/v1/oauth/otp'
          ? otpAccepted()
          : problem(426, 'upgrade_required', { storeUrl: 'https://play.google.com/x' }),
      );
      await start(t);
      await toOtp();
      await fireEvent.changeText(screen.getByTestId('login-otp'), '123456');
      expect(await screen.findByTestId('dialog-upgrade')).toBeOnTheScreen();
      expect(screen.queryByTestId('callout-err')).toBeNull();
      expect(b.press()).toBe(true);
      expect(screen.getByTestId('dialog-upgrade')).toBeOnTheScreen();
    } finally {
      b.restore();
    }
  });

  it('S5 → M1 ขั้น OTP เบอร์เดิม · "เปลี่ยนเบอร์" → ช่องเบอร์มีเบอร์เดิมกรอกไว้', async () => {
    const t = testApp(
      (r) => {
        if (r.path === '/v1/oauth/otp') return otpAccepted();
        if (r.path === '/v1/oauth/token') return problem(400, 'invalid_grant');
        return problem(401, 'unauthorized');
      },
      { session: session(), permDone: true, lastPhone: '+66898765432' },
    );
    await render(<App app={t.app} />);
    // M2 ดึงงานวันนี้เองตอนเปิด (P2D-ST3-T03) → 401 + refresh ไม่ผ่าน → S5 · เรียกซ้ำจากที่นี่ก็ได้ S5 เดิม
    await act(async () => {
      await t.api.today().catch((e: unknown) => t.app.noteError(e));
    });
    expect(await screen.findByTestId('dialog-sess')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('dialog-sess-login'));
    expect(await screen.findByText('ส่งรหัสไปที่ +66 89 876 5432')).toBeOnTheScreen();
    await waitFor(() => expect(otpCalls(t.seen)).toEqual([{ phone: '+66898765432' }]));
    await fireEvent.press(screen.getByTestId('login-change-phone'));
    expect(screen.getByTestId('login-phone')).toHaveDisplayValue('89 876 5432');
  });

  it('S5 ไม่มีเบอร์ที่จำไว้ → M1 ขั้นเบอร์ (ไม่ค้าง)', async () => {
    const t = testApp(
      (r) =>
        r.path === '/v1/oauth/token' ? problem(400, 'invalid_grant') : problem(401, 'unauthorized'),
      { session: session(), permDone: true },
    );
    await render(<App app={t.app} />);
    // M2 ดึงงานวันนี้เองตอนเปิด (P2D-ST3-T03) → 401 + refresh ไม่ผ่าน → S5 · เรียกซ้ำจากที่นี่ก็ได้ S5 เดิม
    await act(async () => {
      await t.api.today().catch((e: unknown) => t.app.noteError(e));
    });
    await fireEvent.press(await screen.findByTestId('dialog-sess-login'));
    expect(await screen.findByText('เบอร์โทรศัพท์มือถือ')).toBeOnTheScreen();
    expect(otpCalls(t.seen)).toHaveLength(0);
  });

  it('ปุ่มย้อนกลับ Android ขั้น OTP → กลับขั้นเบอร์ (QA B3)', async () => {
    const b = backSpy();
    try {
      const t = testApp(() => otpAccepted());
      await start(t);
      await toOtp();
      let consumed = false;
      await act(async () => {
        consumed = b.press();
      });
      expect(consumed).toBe(true);
      expect(screen.getByText('เบอร์โทรศัพท์มือถือ')).toBeOnTheScreen();
      expect(screen.queryByText('กรอกรหัส OTP')).toBeNull();
    } finally {
      b.restore();
    }
  });
});

describe('QA M10', () => {
  async function open(o: Parameters<typeof testApp>[1] = {}) {
    const t = testApp(() => json(200, {}), { session: session(), ...o });
    await render(<App app={t.app} />);
    await screen.findByTestId('screen-perm');
    return t;
  }

  it('denied (ถามซ้ำได้) → "เปิดในการตั้งค่า" → กด = เปิดหน้าตั้งค่า (ไม่ถามซ้ำ) · กลับเข้าแอปหลังเปิดสิทธิ์ → "อนุญาตแล้ว"', async () => {
    const listeners: ((s: string) => void)[] = [];
    const sub = jest.spyOn(AppState, 'addEventListener').mockImplementation((_t, h) => {
      listeners.push(h as (s: string) => void);
      return { remove: () => undefined } as ReturnType<typeof AppState.addEventListener>;
    });
    try {
      const t = await open({ answers: { loc: 'denied' } });
      await fireEvent.press(screen.getByTestId('perm-allow-loc'));
      expect(await screen.findByTestId('perm-settings-loc')).toHaveTextContent('เปิดในการตั้งค่า');
      await fireEvent.press(screen.getByTestId('perm-settings-loc'));
      expect(t.perms.settingsOpened()).toBe(1);
      expect(t.perms.requested).toEqual(['loc']);
      t.perms.state.loc = 'granted'; // คนขับเปิดในหน้าตั้งค่าเครื่อง
      await act(async () => {
        for (const l of listeners) l('active');
      });
      expect(await screen.findByTestId('perm-ok-loc')).toHaveTextContent('อนุญาตแล้ว');
    } finally {
      // ไม่ restore: AppState ของ jest-expo หลัง restore คืน undefined (ทำให้ unmount ของเทสต์ถัดไปล้ม)
      sub.mockImplementation(
        () => ({ remove: () => undefined }) as ReturnType<typeof AppState.addEventListener>,
      );
    }
  });

  it('ทุกสิทธิ์ blocked + ติ๊ก PDPA → เริ่มใช้งานได้ · คำตอบบันทึก denied', async () => {
    const t = await open({ perms: { loc: 'blocked', cam: 'blocked', noti: 'blocked' } });
    await waitFor(() => expect(screen.getAllByText('เปิดในการตั้งค่า')).toHaveLength(3));
    await fireEvent.press(screen.getByTestId('perm-pdpa'));
    await fireEvent.press(screen.getByTestId('perm-start'));
    expect(await screen.findByTestId('screen-home')).toBeOnTheScreen();
    expect(JSON.parse(t.kv.data.get(PERM_KEY)!)).toMatchObject({
      answers: { loc: 'denied', cam: 'denied', noti: 'denied' },
    });
  });

  it('ติ๊ก PDPA แล้วยกเลิกติ๊ก → กลับมากดไม่ได้', async () => {
    await open({ perms: { loc: 'granted', cam: 'granted' } });
    await waitFor(() => expect(screen.getAllByText('อนุญาตแล้ว')).toHaveLength(2));
    await fireEvent.press(screen.getByTestId('perm-pdpa'));
    await fireEvent.press(screen.getByTestId('perm-pdpa'));
    await fireEvent.press(screen.getByTestId('perm-start'));
    expect(screen.getByTestId('toast')).toHaveTextContent('ยอมรับการเก็บข้อมูลก่อน');
    expect(screen.queryByTestId('screen-home')).toBeNull();
  });

  it('ปุ่มย้อนกลับ Android ใน dialog นโยบาย → ปิด dialog (QA B4) · เนื้อหาเลื่อนได้', async () => {
    const b = backSpy();
    try {
      await open();
      await fireEvent.press(screen.getByTestId('perm-policy'));
      expect(screen.getByTestId('policy-dialog')).toBeOnTheScreen();
      expect(screen.getByTestId('policy-dialog-scroll')).toBeOnTheScreen();
      let consumed = false;
      await act(async () => {
        consumed = b.press();
      });
      expect(consumed).toBe(true);
      expect(screen.queryByTestId('policy-dialog')).toBeNull();
    } finally {
      b.restore();
    }
  });
});
