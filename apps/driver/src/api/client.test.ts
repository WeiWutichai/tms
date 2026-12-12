import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { API_VERSION } from '@tms/contracts';
import { ConfigError, DEV_API_BASE_URL, resolveApiBaseUrl, resolveAppVersion } from '../config';
import { __catalogs } from '../i18n';
import { assertV1Path, createDriverApi, parseRetryAfter, type ApiState } from './client';
import {
  ApiProblemError,
  RefreshRefusedError,
  NetworkError,
  SessionExpiredError,
  UpgradeRequiredError,
  problemMessageKey,
} from './errors';
import {
  INSTALLATION_KEY,
  SESSION_KEY,
  createTokenStore,
  memoryKv,
  type DriverSession,
} from './session';
import { fakeFetch, json, problem, seqUuid, type Route } from './testing';

const th = __catalogs.th;

const BASE = 'https://api.example.com';
const T0 = Date.parse('2026-11-30T08:00:00+07:00');

function session(over: Partial<DriverSession> = {}): DriverSession {
  return {
    accessToken: 'acc-1',
    accessExpiresAt: T0 + 15 * 60_000,
    refreshToken: 'ref-1',
    refreshExpiresAt: '2026-12-30T01:00:00.000Z',
    tenantId: 't1',
    tenantName: 'บริษัททดสอบ',
    driverId: 'd1',
    serverDeviceId: 'dev-1',
    ...over,
  };
}

function setup(
  handler: Route,
  o: { signedIn?: boolean | DriverSession; now?: () => number; timeoutMs?: number } = {},
) {
  const kv = memoryKv();
  if (o.signedIn !== false) {
    kv.data.set(
      SESSION_KEY,
      JSON.stringify(o.signedIn && typeof o.signedIn === 'object' ? o.signedIn : session()),
    );
  }
  kv.data.set(INSTALLATION_KEY, 'inst-1');
  const tokens = createTokenStore(kv, seqUuid);
  const f = fakeFetch(handler);
  const api = createDriverApi({
    baseUrl: BASE,
    tokens,
    appVersion: '1.4.2',
    platform: 'android',
    fetch: f.fetch,
    now: o.now ?? (() => T0),
    newId: seqUuid,
    ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}),
  });
  const states: ApiState['kind'][] = [];
  api.onStateChange((s) => states.push(s.kind));
  return { api, kv, tokens, seen: f.seen, states };
}

const tokenBody = (n: number) => ({
  accessToken: `acc-${n}`,
  tokenType: 'Bearer',
  expiresIn: 900,
  refreshToken: `ref-${n}`,
  refreshExpiresAt: '2026-12-30T01:00:00.000Z',
  device: { id: 'dev-1', remembered: true, trustedUntil: '2026-12-30T01:00:00.000Z' },
  driver: { id: 'd1', code: 'DRV-001', name: 'สมชาย', phone: '0812345678' },
  tenant: { id: 't1', name: 'บริษัททดสอบ' },
});

const today = {
  serverTime: '2026-11-30T01:00:05.000Z',
  today: '2026-11-30',
  dates: ['2026-11-29', '2026-11-30', '2026-12-01'],
  dispatcherPhone: null,
  defaultVehicle: null,
  vehicleOptions: [],
  vehicleChangeReasons: [],
  trips: [],
};

describe('ค่าตั้ง', () => {
  it('ฐาน URL: env ก่อน → app.json extra → ค่า dev (เฉพาะ __DEV__) และตัด / ท้าย', () => {
    expect(resolveApiBaseUrl('https://api.example.com/', 'https://x')).toBe(
      'https://api.example.com',
    );
    expect(resolveApiBaseUrl(undefined, 'https://extra.example')).toBe('https://extra.example');
    expect(resolveApiBaseUrl('', null, true)).toBe(DEV_API_BASE_URL);
  });

  it('release ที่ไม่ได้ตั้งฐาน URL → ConfigError (ไม่ใช้ 10.0.2.2 นอก dev)', () => {
    expect(() => resolveApiBaseUrl(undefined, null, false)).toThrow(ConfigError);
    // release บังคับ https · dev ใช้ http ได้
    expect(() => resolveApiBaseUrl('http://api.example.com', null, false)).toThrow(ConfigError);
    expect(resolveApiBaseUrl('http://10.0.2.2:4410', null, true)).toBe('http://10.0.2.2:4410');
    expect(resolveApiBaseUrl(undefined, 'https://api.example.com', false)).toBe(
      'https://api.example.com',
    );
  });

  it('X-App-Version = expo.version ของ app.json', () => {
    expect(resolveAppVersion('2.0.1')).toBe('2.0.1');
    expect(resolveAppVersion(undefined)).toBe('0.0.0');
  });
});

describe('header ทุกคำขอ', () => {
  it('GET: token, X-Api-Version, X-App-Version, ภาษาไทย — ไม่มี Idempotency-Key', async () => {
    const { api, seen } = setup(() => json(200, today, { ETag: 'W/"a"' }));
    await api.today();
    const h = seen[0]!.headers;
    expect(seen[0]!.url).toBe(`${BASE}/v1/driver/today`);
    expect(h.get('Authorization')).toBe('Bearer acc-1');
    expect(h.get('X-Api-Version')).toBe(API_VERSION);
    expect(h.get('X-App-Version')).toBe('1.4.2');
    expect(h.get('Accept-Language')).toBe('th');
    expect(h.get('Idempotency-Key')).toBeNull();
  });

  it('POST เขียนข้อมูล: Idempotency-Key ที่ส่งมา (ค่าเดิมเมื่อส่งซ้ำ) + JSON body', async () => {
    const { api, seen } = setup(() => json(207, { results: [], serverTime: today.serverTime }));
    await api.syncBatch({ events: [] }, 'batch-key-1');
    await api.syncBatch({ events: [] }, 'batch-key-1');
    expect(seen.map((s) => s.headers.get('Idempotency-Key'))).toEqual([
      'batch-key-1',
      'batch-key-1',
    ]);
    expect(seen[0]!.headers.get('Content-Type')).toBe('application/json');
    expect(seen[0]!.body).toEqual({ events: [] });
  });

  it('คำขอเขียนที่ไม่ระบุ key → สร้าง UUIDv4 ใหม่ทุกครั้ง', async () => {
    const { api, seen } = setup(() => json(200, {}));
    await api.call('POST', '/v1/driver/events', { body: {} });
    await api.call('POST', '/v1/driver/events', { body: {} });
    const [a, b] = seen.map((s) => s.headers.get('Idempotency-Key'));
    expect(a).toMatch(/^[0-9a-f-]{36}$/);
    expect(a).not.toBe(b);
  });
});

describe('M1 เข้าสู่ระบบ (OTP) และ secure storage', () => {
  it('ขอ OTP: ไม่แนบ token / Idempotency-Key', async () => {
    const { api, seen } = setup(
      () => json(202, { accepted: true, expiresAt: 'x', resendAvailableAt: 'y' }),
      { signedIn: false },
    );
    const r = await api.requestOtp('0812345678');
    expect(r.accepted).toBe(true);
    expect(seen[0]!.path).toBe('/v1/oauth/otp');
    expect(seen[0]!.headers.get('Authorization')).toBeNull();
    expect(seen[0]!.headers.get('Idempotency-Key')).toBeNull();
    expect(seen[0]!.headers.get('X-App-Version')).toBe('1.4.2');
  });

  it('grant otp สำเร็จ → token เก็บใน secure storage (ไม่ใช่ที่อื่น) + สถานะ active', async () => {
    const { api, seen, kv, states } = setup(() => json(200, tokenBody(7)), { signedIn: false });
    const r = await api.login({ phone: '0812345678', otp: '123456', remember: true });
    expect(r.kind).toBe('signedIn');
    expect(seen[0]!.body).toMatchObject({
      grant_type: 'otp',
      phone: '0812345678',
      otp: '123456',
      deviceId: 'inst-1',
      platform: 'android',
      appVersion: '1.4.2',
    });
    const saved = JSON.parse(kv.data.get(SESSION_KEY)!) as DriverSession;
    expect(saved).toMatchObject({
      accessToken: 'acc-7',
      refreshToken: 'ref-7',
      accessExpiresAt: T0 + 900_000,
      tenantId: 't1',
      driverId: 'd1',
      serverDeviceId: 'dev-1',
    });
    expect(states).toEqual(['active']);
  });

  it('เบอร์อยู่หลายบริษัท → 300 รายการบริษัท (ยังไม่เก็บ token)', async () => {
    const tenants = [
      {
        id: 'a',
        name: 'A',
        tenantId: 'a',
        employmentType: 'EMPLOYEE_SALARIED',
        defaultVehiclePlate: null,
      },
    ];
    const { api, kv } = setup(() => json(300, { tenants }), { signedIn: false });
    const r = await api.login({ phone: '0812345678', otp: '123456' });
    expect(r).toEqual({ kind: 'chooseTenant', tenants });
    expect(kv.data.has(SESSION_KEY)).toBe(false);
  });

  it('installation id สร้างครั้งแรกแล้วคงที่', async () => {
    const kv = memoryKv();
    const tokens = createTokenStore(kv, () => 'gen-1');
    expect(await tokens.installationId()).toBe('gen-1');
    expect(await createTokenStore(kv, () => 'gen-2').installationId()).toBe('gen-1');
  });

  it('ค่าใน secure storage เสีย → ถือว่ายังไม่ login', async () => {
    const kv = memoryKv();
    kv.data.set(SESSION_KEY, '{oops');
    expect(await createTokenStore(kv, seqUuid).load()).toBeNull();
  });

  it('ออกจากระบบ: เพิกถอน refresh token แล้วลบในเครื่อง · ออฟไลน์ก็ยังลบ', async () => {
    const a = setup(() => json(200, {}));
    await a.api.logout();
    expect(a.seen[0]!.path).toBe('/v1/oauth/revoke');
    expect(a.seen[0]!.body).toEqual({ token: 'ref-1', deviceId: 'inst-1' });
    expect(a.kv.data.has(SESSION_KEY)).toBe(false);

    const b = setup(() => {
      throw new TypeError('Network request failed');
    });
    await b.api.logout();
    expect(b.kv.data.has(SESSION_KEY)).toBe(false);
    expect(b.api.state().kind).toBe('signedOut');
  });

  it('เปิดแอป: มี session ในเครื่อง = active โดยไม่ต้องต่อเน็ต', async () => {
    const { api, seen } = setup(() => json(500));
    expect(await api.restore()).not.toBeNull();
    expect(api.state().kind).toBe('active');
    expect(seen).toHaveLength(0);
  });

  it('ยังไม่ login แล้วเรียก endpoint ที่ต้อง login → SessionExpiredError ไม่ยิงเน็ต', async () => {
    const { api, seen } = setup(() => json(200, today), { signedIn: false });
    await expect(api.today()).rejects.toBeInstanceOf(SessionExpiredError);
    expect(seen).toHaveLength(0);
  });
});

describe('426 upgrade_required → จอบังคับอัปเดต', () => {
  it('ตั้งสถานะ upgradeRequired พร้อม URL store และคำขอถัดไปไม่ยิงเน็ต', async () => {
    const { api, seen, states } = setup(() =>
      problem(426, 'upgrade_required', {
        storeUrl: 'https://play.google.com/store/apps/details?id=x',
      }),
    );
    const e = await api.today().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(UpgradeRequiredError);
    expect((e as UpgradeRequiredError).messageKey).toBe('apiErr.upgrade_required');
    expect(api.state()).toEqual({
      kind: 'upgradeRequired',
      storeUrl: 'https://play.google.com/store/apps/details?id=x',
    });
    expect(states).toEqual(['upgradeRequired']);
    await expect(api.syncBatch({ events: [] }, 'k')).rejects.toBeInstanceOf(UpgradeRequiredError);
    expect(seen).toHaveLength(1);
  });

  it('426 ที่ body ไม่ใช่ problem+json ก็นับเป็นบังคับอัปเดต (storeUrl = null)', async () => {
    const { api } = setup(() => new Response('<html>', { status: 426 }));
    await expect(api.today()).rejects.toBeInstanceOf(UpgradeRequiredError);
    expect(api.state()).toEqual({ kind: 'upgradeRequired', storeUrl: null });
  });

  it('426 ตอน OTP (ยังไม่ login) ก็บังคับอัปเดต', async () => {
    const { api } = setup(() => problem(426, 'upgrade_required'), { signedIn: false });
    await expect(api.requestOtp('0812345678')).rejects.toBeInstanceOf(UpgradeRequiredError);
    expect(api.state().kind).toBe('upgradeRequired');
  });
});

describe('401 → refresh → S5', () => {
  it('401 → refresh (หมุน token เก็บค่าใหม่) → ส่งซ้ำด้วย Idempotency-Key เดิม', async () => {
    let calls = 0;
    const { api, seen, kv } = setup((r) => {
      if (r.path === '/v1/oauth/token') return json(200, tokenBody(2));
      calls += 1;
      return calls === 1
        ? problem(401, 'unauthorized')
        : json(207, { results: [], serverTime: 'x' });
    });
    await api.syncBatch({ events: [] }, 'k-1');
    expect(seen.map((s) => s.path)).toEqual([
      '/v1/driver/events',
      '/v1/oauth/token',
      '/v1/driver/events',
    ]);
    expect(seen[1]!.body).toEqual({
      grant_type: 'refresh_token',
      refresh_token: 'ref-1',
      deviceId: 'inst-1',
      appVersion: '1.4.2',
    });
    expect(seen[1]!.headers.get('Authorization')).toBeNull();
    expect(seen[2]!.headers.get('Authorization')).toBe('Bearer acc-2');
    expect(seen[2]!.headers.get('Idempotency-Key')).toBe('k-1');
    expect(JSON.parse(kv.data.get(SESSION_KEY)!)).toMatchObject({
      accessToken: 'acc-2',
      refreshToken: 'ref-2',
    });
  });

  it('401 พร้อมกันหลายคำขอ → refresh ครั้งเดียว (refresh token หมุนทุกครั้ง)', async () => {
    const { api, seen } = setup((r) => {
      if (r.path === '/v1/oauth/token') return json(200, tokenBody(3));
      return r.headers.get('Authorization') === 'Bearer acc-3'
        ? json(200, today)
        : problem(401, 'unauthorized');
    });
    await Promise.all([api.today(), api.today(), api.today()]);
    expect(seen.filter((s) => s.path === '/v1/oauth/token')).toHaveLength(1);
  });

  it('refresh ถูกปฏิเสธ (invalid_grant) → SessionExpiredError + สถานะ sessionExpired + ลบ token', async () => {
    const { api, kv, states } = setup((r) =>
      r.path === '/v1/oauth/token' ? problem(400, 'invalid_grant') : problem(401, 'unauthorized'),
    );
    const e = await api.today().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(SessionExpiredError);
    expect((e as SessionExpiredError).messageKey).toBe('problem.invalid_grant');
    expect(api.state().kind).toBe('sessionExpired');
    expect(states).toEqual(['sessionExpired']);
    expect(kv.data.has(SESSION_KEY)).toBe(false);
    expect(kv.data.get(INSTALLATION_KEY)).toBe('inst-1'); // เครื่องเดิม — OTP ใหม่แล้วใช้ deviceId เดิม
  });

  it('refresh ต้อง OTP ใหม่ (driver_reauth_required 401) → S5', async () => {
    const { api } = setup((r) =>
      r.path === '/v1/oauth/token'
        ? problem(401, 'driver_reauth_required')
        : problem(401, 'unauthorized'),
    );
    await expect(api.today()).rejects.toBeInstanceOf(SessionExpiredError);
    expect(api.state().kind).toBe('sessionExpired');
  });

  it('refresh ผ่านแต่ยัง 401 (เครื่องถูกเพิกถอน) → S5', async () => {
    const { api } = setup((r) =>
      r.path === '/v1/oauth/token' ? json(200, tokenBody(4)) : problem(401, 'unauthorized'),
    );
    await expect(api.today()).rejects.toBeInstanceOf(SessionExpiredError);
    expect(api.state().kind).toBe('sessionExpired');
  });

  it('refresh ตอนไม่มีสัญญาณ → NetworkError และคง session ไว้ (ไม่ไป S5)', async () => {
    const { api, kv } = setup((r) => {
      if (r.path === '/v1/oauth/token') throw new TypeError('Network request failed');
      return problem(401, 'unauthorized');
    });
    await expect(api.today()).rejects.toBeInstanceOf(NetworkError);
    expect(api.state().kind).not.toBe('sessionExpired');
    expect(kv.data.has(SESSION_KEY)).toBe(true);
  });

  it('refresh ได้ 503 → ApiProblemError (ชั่วคราว) คง session ไว้', async () => {
    const { api, kv } = setup((r) =>
      r.path === '/v1/oauth/token' ? problem(503, 'service_busy') : problem(401, 'unauthorized'),
    );
    await expect(api.today()).rejects.toMatchObject({ status: 503, permanent: false });
    expect(kv.data.has(SESSION_KEY)).toBe(true);
  });

  it('review M-5: refresh ได้ 4xx ที่ไม่ได้บอกว่า session ตาย (บริษัทถูกระงับ 403 / proxy 403·404 / เวอร์ชัน API 400) → คง token ไว้ ไม่ไป S5', async () => {
    const cases: [number, string | null][] = [
      [403, 'driver_tenant_unavailable'],
      [403, 'driver_app_not_enabled'],
      [400, 'invalid_api_version'],
      [403, null], // HTML จาก proxy
      [404, null],
    ];
    for (const [status, code] of cases) {
      const { api, kv, states } = setup((r) =>
        r.path === '/v1/oauth/token'
          ? code
            ? problem(status, code)
            : new Response('<html>blocked</html>', { status })
          : problem(401, 'unauthorized'),
      );
      const e = await api.today().catch((x: unknown) => x);
      expect(e).toBeInstanceOf(ApiProblemError);
      expect(e).toBeInstanceOf(RefreshRefusedError); // คิวแยกจาก 400/422 ของรายการได้
      expect(e).not.toBeInstanceOf(SessionExpiredError);
      expect((e as ApiProblemError).status).toBe(status);
      expect(states).toEqual([]);
      expect(api.state().kind).not.toBe('sessionExpired');
      expect(JSON.parse(kv.data.get(SESSION_KEY)!)).toMatchObject({ refreshToken: 'ref-1' });
    }
  });

  it('review M-5: หลังบริษัทกลับมาใช้ได้ refresh ด้วย token เดิมผ่าน → ใช้งานต่อ (ไม่ต้อง OTP/QR ใหม่)', async () => {
    let blocked = true;
    const { api, seen } = setup((r) => {
      if (r.path === '/v1/oauth/token')
        return blocked ? problem(403, 'driver_tenant_unavailable') : json(200, tokenBody(6));
      return r.headers.get('Authorization') === 'Bearer acc-6'
        ? json(200, today)
        : problem(401, 'unauthorized');
    });
    await expect(api.today()).rejects.toMatchObject({ code: 'driver_tenant_unavailable' });
    blocked = false;
    await api.today();
    expect(
      seen
        .filter((s) => s.path === '/v1/oauth/token')
        .map((s) => (s.body as { refresh_token: string }).refresh_token),
    ).toEqual(['ref-1', 'ref-1']);
  });

  it('review M-5: invalid_grant ครั้งแรก (แพ้การแย่งหมุน token กับคำขอของตัวเองที่คำตอบหาย) → ลองอีกครั้งด้วย token เดิม ผ่าน = ไม่ไป S5', async () => {
    let n = 0;
    const { api, kv, seen } = setup((r) => {
      if (r.path === '/v1/oauth/token')
        return ++n === 1 ? problem(400, 'invalid_grant') : json(200, tokenBody(7));
      return r.headers.get('Authorization') === 'Bearer acc-7'
        ? json(200, today)
        : problem(401, 'unauthorized');
    });
    await api.today();
    expect(api.state().kind).not.toBe('sessionExpired');
    expect(JSON.parse(kv.data.get(SESSION_KEY)!)).toMatchObject({ refreshToken: 'ref-7' });
    expect(
      seen
        .filter((s) => s.path === '/v1/oauth/token')
        .map((s) => (s.body as { refresh_token: string }).refresh_token),
    ).toEqual(['ref-1', 'ref-1']);
  });

  it('access token ใกล้หมด → refresh ก่อนส่ง (ไม่ต้องรอ 401)', async () => {
    const { api, seen } = setup(
      (r) => (r.path === '/v1/oauth/token' ? json(200, tokenBody(5)) : json(200, today)),
      { signedIn: session({ accessExpiresAt: T0 + 10_000 }) },
    );
    await api.today();
    expect(seen.map((s) => s.path)).toEqual(['/v1/oauth/token', '/v1/driver/today']);
    expect(seen[1]!.headers.get('Authorization')).toBe('Bearer acc-5');
  });

  it('ไม่มี refresh token แล้วได้ 401 → S5', async () => {
    const { api } = setup(() => problem(401, 'unauthorized'), {
      signedIn: session({ refreshToken: null }),
    });
    await expect(api.today()).rejects.toBeInstanceOf(SessionExpiredError);
  });
});

describe('refresh token หมุน / ช่วงผ่อนผัน / timeout (review M1, M2, m3)', () => {
  const stored = (kv: ReturnType<typeof memoryKv>) =>
    JSON.parse(kv.data.get(SESSION_KEY)!) as DriverSession;

  it('invalid_grant แต่ในเครื่องมี refresh token ใหม่กว่า (instance อื่นหมุนแล้ว) → ใช้ตัวใหม่ ไม่ไป S5', async () => {
    let kvRef: ReturnType<typeof memoryKv> | null = null;
    const { api, kv, seen } = setup((r) => {
      if (r.path === '/v1/oauth/token') {
        kvRef!.data.set(
          SESSION_KEY,
          JSON.stringify(session({ accessToken: 'acc-x', refreshToken: 'ref-x' })),
        );
        return problem(400, 'invalid_grant');
      }
      return r.headers.get('Authorization') === 'Bearer acc-x'
        ? json(200, today)
        : problem(401, 'unauthorized');
    });
    kvRef = kv;
    await api.today();
    expect(api.state().kind).not.toBe('sessionExpired');
    expect(stored(kv).refreshToken).toBe('ref-x');
    expect(seen.filter((s) => s.path === '/v1/oauth/token')).toHaveLength(1);
  });

  it('instance อื่นหมุนแล้วแต่ access ของตัวใหม่ก็หมด → refresh ด้วย refresh token ตัวใหม่', async () => {
    let kvRef: ReturnType<typeof memoryKv> | null = null;
    const { api, seen, kv } = setup((r) => {
      if (r.path === '/v1/oauth/token') {
        const body = r.body as { refresh_token: string };
        if (body.refresh_token === 'ref-1') {
          kvRef!.data.set(
            SESSION_KEY,
            JSON.stringify(
              session({ accessToken: 'acc-x', refreshToken: 'ref-x', accessExpiresAt: T0 - 1 }),
            ),
          );
          return problem(400, 'invalid_grant');
        }
        return json(200, tokenBody(8));
      }
      return r.headers.get('Authorization') === 'Bearer acc-8'
        ? json(200, today)
        : problem(401, 'unauthorized');
    });
    kvRef = kv;
    await api.today();
    expect(
      seen
        .filter((s) => s.path === '/v1/oauth/token')
        .map((s) => (s.body as { refresh_token: string }).refresh_token),
    ).toEqual(['ref-1', 'ref-x']);
    expect(stored(kv).refreshToken).toBe('ref-8');
  });

  it('refresh ล้มเพราะเน็ต → ลองซ้ำทันทีด้วยตัวเดิม (ภายในช่วงผ่อนผัน 30 วิ ของ server)', async () => {
    let n = 0;
    const { api, seen, kv } = setup((r) => {
      if (r.path === '/v1/oauth/token') {
        n += 1;
        if (n < 3) throw new TypeError('Network request failed');
        return json(200, tokenBody(6));
      }
      return r.headers.get('Authorization') === 'Bearer acc-6'
        ? json(200, today)
        : problem(401, 'unauthorized');
    });
    await api.today();
    const tokenReqs = seen.filter((s) => s.path === '/v1/oauth/token');
    expect(tokenReqs).toHaveLength(3);
    expect(
      tokenReqs.every((s) => (s.body as { refresh_token: string }).refresh_token === 'ref-1'),
    ).toBe(true);
    expect(stored(kv).refreshToken).toBe('ref-6');
  });

  it('refresh ลองซ้ำเฉพาะในช่วงผ่อนผัน — เลยช่วงแล้วหยุด (NetworkError คง session)', async () => {
    let t = T0;
    const { api, seen, kv } = setup(
      (r) => {
        if (r.path === '/v1/oauth/token') {
          t += 26_000;
          throw new TypeError('Network request failed');
        }
        return problem(401, 'unauthorized');
      },
      { now: () => t },
    );
    await expect(api.today()).rejects.toBeInstanceOf(NetworkError);
    expect(seen.filter((s) => s.path === '/v1/oauth/token')).toHaveLength(1);
    expect(kv.data.has(SESSION_KEY)).toBe(true);
  });

  it('คำขอไม่ตอบ (เน็ตมือถือค้าง) → หมดเวลา = NetworkError', async () => {
    const { api } = setup(() => new Promise<Response>(() => undefined), { timeoutMs: 20 });
    await expect(api.today()).rejects.toBeInstanceOf(NetworkError);
  });

  it('header มาแล้วแต่ body ค้าง → timeout คลุมการอ่าน body = NetworkError', async () => {
    const stuck = new ReadableStream<Uint8Array>({ start() {} });
    const { api } = setup(() => new Response(stuck, { status: 200 }), { timeoutMs: 20 });
    await expect(api.today()).rejects.toBeInstanceOf(NetworkError);
  });

  it('ออกจากระบบระหว่าง refresh → ผล refresh ถูกทิ้ง ไม่เขียน token กลับ', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { api, kv } = setup(async (r) => {
      if (r.path === '/v1/oauth/token') {
        await gate;
        return json(200, tokenBody(5));
      }
      if (r.path === '/v1/oauth/revoke') return json(200, {});
      return problem(401, 'unauthorized');
    });
    const p = api.today().catch((e: unknown) => e);
    await new Promise((r) => setTimeout(r, 0));
    await api.logout();
    release();
    expect(await p).toBeInstanceOf(SessionExpiredError);
    expect(kv.data.has(SESSION_KEY)).toBe(false);
    expect(api.state().kind).toBe('signedOut');
  });

  it('Retry-After แบบ HTTP-date', () => {
    expect(parseRetryAfter('120', T0)).toBe(120);
    expect(parseRetryAfter(new Date(T0 + 90_000).toUTCString(), T0)).toBe(90);
    expect(parseRetryAfter(new Date(T0 - 1000).toUTCString(), T0)).toBeNull();
    expect(parseRetryAfter('soon', T0)).toBeNull();
  });
});

describe('problem+json → ข้อความไทย', () => {
  it('code ที่รู้จัก → problem.<code> (key เดียวกับเว็บ)', async () => {
    const { api } = setup(() => problem(403, 'driver_app_not_enabled'));
    const e = (await api.today().catch((x: unknown) => x)) as ApiProblemError;
    expect(e).toBeInstanceOf(ApiProblemError);
    expect(e.code).toBe('driver_app_not_enabled');
    expect(e.messageKey).toBe('problem.driver_app_not_enabled');
    expect(th[e.messageKey]).toContain('ติดต่อฝ่ายจัดรถ');
    expect(e.permanent).toBe(true);
  });

  it('code ที่ไม่รู้จัก → ข้อความกลางตามช่วง status', () => {
    expect(problemMessageKey({ code: 'something_new', status: 409 })).toBe('apiErr.generic');
    expect(problemMessageKey({ code: 'something_new', status: 502 })).toBe('apiErr.server');
  });

  it('body ไม่ใช่ JSON (HTML ของ proxy) → code ตาม status', async () => {
    const { api } = setup(() => new Response('<html>Bad gateway</html>', { status: 502 }));
    const e = (await api.today().catch((x: unknown) => x)) as ApiProblemError;
    expect(e.code).toBe('server_error');
    expect(e.messageKey).toBe('apiErr.server');
  });

  it('429 / 408 ไม่ถาวร (ลองใหม่ได้) · Retry-After อ่านจาก header', async () => {
    const { api } = setup(() =>
      json(
        429,
        { code: 'rate_limited', status: 429, title: 'x', type: 'x' },
        { 'Retry-After': '17' },
      ),
    );
    const e = (await api.today().catch((x: unknown) => x)) as ApiProblemError;
    expect(e.permanent).toBe(false);
    expect(e.retryAfterSec).toBe(17);
    expect(e.messageKey).toBe('problem.rate_limited');
    expect(
      new ApiProblemError({ type: 'x', title: 'x', status: 408, code: 'timeout' }).permanent,
    ).toBe(false);
    expect(
      new ApiProblemError({ type: 'x', title: 'x', status: 422, code: 'validation_failed' })
        .permanent,
    ).toBe(true);
  });

  it('ไม่มีสัญญาณ → NetworkError (apiErr.network)', async () => {
    const { api } = setup(() => {
      throw new TypeError('Network request failed');
    });
    const e = (await api.today().catch((x: unknown) => x)) as NetworkError;
    expect(e).toBeInstanceOf(NetworkError);
    expect(e.messageKey).toBe('apiErr.network');
  });

  it('ทุก key apiErr.* ที่ชั้น API อาจคืนมีข้อความไทย', () => {
    for (const k of [
      'apiErr.generic',
      'apiErr.network',
      'apiErr.server',
      'apiErr.upgrade_required',
    ] as const) {
      expect(th[k]).toMatch(/[฀-๿]/);
    }
  });
});

describe('งานวันนี้ (ETag) และ sync batch', () => {
  it('ส่ง If-None-Match → 304 = notModified (ใช้ cache เดิม)', async () => {
    const { api, seen } = setup((r) =>
      r.headers.get('If-None-Match') === 'W/"a"'
        ? new Response(null, { status: 304, headers: { ETag: 'W/"a"' } })
        : json(200, today, { ETag: 'W/"a"' }),
    );
    const first = await api.today({ date: '2026-11-30' });
    expect(first).toMatchObject({
      notModified: false,
      etag: 'W/"a"',
      data: { today: '2026-11-30' },
    });
    expect(seen[0]!.url).toBe(`${BASE}/v1/driver/today?date=2026-11-30`);
    const second = await api.today({ date: '2026-11-30', etag: 'W/"a"' });
    expect(second).toEqual({ notModified: true, etag: 'W/"a"' });
  });

  it('207 → ผลต่อรายการ', async () => {
    const results = [
      { kind: 'event', clientEventId: 'e1', status: 'applied', serverId: 's1' },
      {
        kind: 'event',
        clientEventId: 'e2',
        status: 'rejected',
        serverId: null,
        error: { code: 'validation_failed', status: 422, title: 'x' },
      },
    ];
    const { api } = setup(() => json(207, { results, serverTime: today.serverTime }));
    const r = await api.syncBatch({ events: [] }, 'k');
    expect(r.results.map((x) => x.status)).toEqual(['applied', 'rejected']);
  });
});

describe('ไม่มี URL นอก /v1 (API-first — ไม่มี endpoint ลับ)', () => {
  it('ทุก method ของชั้น API ยิงเฉพาะ <base>/v1/...', async () => {
    const { api, seen } = setup((r) => {
      if (r.path === '/v1/oauth/token') return json(200, tokenBody(9));
      if (r.path === '/v1/driver/today') return json(200, today);
      return json(200, { results: [], serverTime: 'x' });
    });
    await api.requestOtp('0812345678');
    await api.login({ phone: '0812345678', otp: '123456' });
    await api.today();
    await api.syncBatch({ events: [] }, 'k');
    await api.stopEvent(
      'stop/1',
      {
        clientEventId: 'e',
        type: 'ARRIVE',
        occurredAt: 'x',
        lat: null,
        lng: null,
        accuracyM: null,
      },
      'k2',
    );
    await api.refresh();
    await api.logout();
    expect(seen.length).toBeGreaterThanOrEqual(7);
    for (const s of seen) expect(s.url.startsWith(`${BASE}/v1/`)).toBe(true);
    expect(seen.find((s) => s.path.includes('/stops/'))!.path).toBe(
      '/v1/driver/stops/stop%2F1/events',
    );
  });

  it('path นอก /v1 ถูกปฏิเสธก่อนยิง', async () => {
    for (const p of [
      '/internal/x',
      '/v2/driver/today',
      '/v1/../admin',
      'https://evil.example/v1/x',
      '//evil/v1',
      '/v1',
    ]) {
      expect(() => assertV1Path(p)).toThrow();
    }
    const { api, seen } = setup(() => json(200, {}));
    await expect(api.call('GET', '/internal/debug')).rejects.toThrow(/under \/v1/);
    expect(seen).toHaveLength(0);
  });

  it('ซอร์สของแอปไม่มี URL/path นอก /v1 (นอกจากฐาน URL ใน config)', () => {
    const root = join(__dirname, '..');
    const files: string[] = [];
    (function walk(d: string) {
      for (const f of readdirSync(d)) {
        const p = join(d, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.tsx?$/.test(p) && !/\.test\.tsx?$/.test(p) && !p.endsWith('testing.ts'))
          files.push(p);
      }
    })(root);
    const bad: string[] = [];
    for (const f of files) {
      const src = readFileSync(f, 'utf8').replace(/^\s*(\/\/|\*|\/\*).*$/gm, '');
      for (const m of src.matchAll(/['"`](https?:\/\/[^'"`]*|\/[a-z][\w-]*\/[^'"`]*)['"`]/g)) {
        const lit = m[1]!;
        if (lit.startsWith('/v1/')) continue;
        if (f.endsWith('config.ts') && lit === DEV_API_BASE_URL) continue;
        // ปุ่ม "นำทาง" เปิดแอป Google Maps (deep link นอกแอป ไม่ใช่ API ของระบบ — P2D-ST3-T03)
        if (
          f.endsWith(join('jobs', 'links.ts')) &&
          lit.startsWith('https://www.google.com/maps/dir/')
        )
          continue;
        bad.push(`${f}: ${lit}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
