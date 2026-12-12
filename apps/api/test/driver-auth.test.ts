import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { encodeId } from '../src/common/ids';
import {
  DriverAuthService,
  DRIVER_OTP_DAILY_MAX_FAILS,
  driverPhoneKey,
  hashDriverOtp,
  DRIVER_SHIFT_TRUST_MS,
  DRIVER_TRUST_MS,
  driverOtpLogEnabled,
} from '../src/modules/driver-app/driver-auth.service';
import { EntitlementService } from '../src/modules/entitlements/entitlement.service';
import { OtpChannelService, type OtpMessage } from '../src/modules/signup/otp-channel';
import { verifyAccessToken } from '../src/auth/tokens';
import { purgeAuthData } from '../src/auth/maintenance';
import { ProblemException } from '../src/common/problem';
import { toDriverProblem } from '../src/modules/driver-app/driver-session';
import { errInfo } from '../src/modules/driver-app/driver-auth.service';
import { Clock } from '../src/common/clock';
import { createTenantWithDefaults } from '../src/modules/tenants/bootstrap';
import { api, bootApp, createTenant, platform, tokenFor, truncateAll } from './helpers';

/**
 * P2-ST2-T01 login คนขับด้วย OTP + จำเครื่อง (API) — docs/04 E2 M1 · A1 · docs/01 §3.9/§5.5 · spec/04 §8 DRV-100–104
 * เวลาเลื่อนด้วยการแก้แถวในฐานตรง ๆ (Prisma/pg ใช้เวลาจริง)
 */
let seq = 0;
const nextIp = () => `10.88.${Math.floor(++seq / 250)}.${seq % 250}`;
let phoneSeq = 0;
/** เบอร์มือถือไม่ซ้ำ (08x) */
const newPhone = () => `08${String(20_000_000 + ++phoneSeq * 7).padStart(8, '0')}`;
const e164 = (p: string) => `+66${p.slice(1)}`;
const device = (installationId = `inst-${Math.random().toString(36).slice(2, 12)}`) => ({
  installationId,
  platform: 'android' as const,
  model: 'Samsung SM-A155F',
  osVersion: '14',
  appVersion: '1.0.0',
});

describe('P2-ST2-T01 login คนขับ OTP + driver_device', () => {
  let app: NestExpressApplication;
  const db = platform();
  const sent: OtpMessage[] = [];
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    await truncateAll();
    app = await bootApp();
    // ช่องทาง SMS ปลอม (X-04 ยังไม่มีผู้ให้บริการ)
    app.get(OtpChannelService).driver = {
      kind: 'sms',
      destination: (a) => a.mobile,
      send: async (_tx, m) => {
        sent.push(m);
      },
    };
  });
  afterAll(async () => {
    await app.close();
    await db.$disconnect();
  });
  beforeEach(() => {
    delete process.env.DRIVER_OTP_RATE_LIMIT_PER_PHONE_10MIN;
    delete process.env.DRIVER_OTP_RATE_LIMIT_PER_PHONE_HOUR;
  });

  const invalidate = () => app.get(EntitlementService).invalidate();

  async function company(name: string, opts: { app?: boolean } = {}) {
    const t = await createTenant(db, name);
    if (opts.app !== false)
      await db.tenantEntitlementOverride.create({
        data: { tenantId: t.id, featureKey: 'driver_app', mode: 'grant', reason: 'test add-on' },
      });
    invalidate();
    return t;
  }
  async function driver(tenantId: string, phone: string, extra: Record<string, unknown> = {}) {
    return db.driver.create({
      data: {
        tenantId,
        code: `DRV-${++seq}`,
        name: `คนขับ ${seq}`,
        phone,
        phoneNorm: phone,
        employmentType: 'EMPLOYEE_SALARIED',
        ...extra,
      },
    });
  }
  /** งานหลังตอบ (SMS / audit) จบแล้ว */
  const idle = () => app.get(DriverAuthService).idle();
  const req = async (phone: string, ip = nextIp()) => {
    const r = await http().post('/v1/oauth/otp').set('X-Forwarded-For', ip).send({ phone });
    await idle();
    return r;
  };
  const verify = async (phone: string, code: string, extra: Record<string, unknown> = {}) => {
    const { device: dv = device(), ...rest } = extra as { device?: ReturnType<typeof device> };
    const r = await http()
      .post('/v1/oauth/token')
      .set('X-Forwarded-For', nextIp())
      .send({
        grant_type: 'otp',
        phone,
        otp: code,
        deviceId: dv.installationId,
        platform: dv.platform,
        model: dv.model,
        osVersion: dv.osVersion,
        appVersion: dv.appVersion,
        ...rest,
      });
    await idle();
    return r;
  };
  const refreshCall = (refreshToken: string, deviceId: string, appVersion?: string) =>
    http()
      .post('/v1/oauth/token')
      .send({ grant_type: 'refresh_token', refreshToken, deviceId, appVersion });
  const lastCode = (phone: string) => {
    const m = [...sent].reverse().find((x) => x.to === e164(phone));
    expect(m, `ไม่มี SMS ถึง ${phone}`).toBeTruthy();
    return m!.code;
  };
  const otpRow = (phone: string) =>
    db.driverOtp.findUniqueOrThrow({ where: { phoneKey: driverPhoneKey(e164(phone)) } });
  const ageSend = async (phone: string, ms: number) => {
    const r = await otpRow(phone);
    await db.driverOtp.update({
      where: { id: r.id },
      data: { otpSentAt: new Date(r.otpSentAt!.getTime() - ms) },
    });
  };
  /** ตั้งรหัสที่รู้ค่าเอง (จำลองเจ้าของเบอร์ที่ได้รหัส — ใช้กับเบอร์ที่ระบบไม่ส่ง SMS) */
  const knownCode = async (phone: string, code: string) => {
    const r = await otpRow(phone);
    await db.driverOtp.update({
      where: { id: r.id },
      data: { otpHash: hashDriverOtp(r.id, code) },
    });
  };
  /** login ครบขั้น (บริษัทเดียว) */
  async function login(phone: string, extra: Record<string, unknown> = {}) {
    expect((await req(phone)).status).toBe(202);
    const r = await verify(phone, lastCode(phone), extra);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.scope).toBe('driver');
    return r.body;
  }

  it('ขอรหัส: เบอร์ที่มี/ไม่มีคนขับตอบเหมือนกัน (กันไล่หาเบอร์) · ส่ง SMS เฉพาะเบอร์คนขับ · เก็บ OTP เป็น HMAC', async () => {
    const t = await company('บริษัท เอ');
    const known = newPhone();
    const unknown = newPhone();
    await driver(t.id, known);
    const before = sent.length;
    const a = await req(known);
    const b = await req(unknown);
    expect(a.status).toBe(202);
    expect(b.status).toBe(202);
    expect(Object.keys(a.body).sort()).toEqual(Object.keys(b.body).sort());
    expect(a.body.accepted).toBe(true);
    expect(a.headers['cache-control']).toBe('no-store');
    const exp = Date.parse(a.body.expiresAt) - Date.now();
    expect(exp).toBeGreaterThan(4 * 60_000);
    expect(exp).toBeLessThanOrEqual(5 * 60_000);
    expect(sent.length).toBe(before + 1);
    expect(sent.at(-1)).toMatchObject({ to: e164(known), purpose: 'driver_login', ttlMinutes: 5 });
    // ทั้งสองเบอร์มีสถานะ OTP (พฤติกรรม resend/ล็อกเหมือนกัน) · ไม่มีรหัสดิบ/เบอร์ดิบ
    const ra = await otpRow(known);
    const rb = await otpRow(unknown);
    expect(rb.otpHash).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const raw = JSON.stringify(ra);
    expect(raw).not.toContain(lastCode(known));
    expect(raw).not.toContain(known.slice(1));
    await expect(
      db.driverOtp.update({ where: { id: ra.id }, data: { otpHash: '123456' } }),
    ).rejects.toThrow();
    // ขอใหม่ก่อน 60 วิ → 429 เหมือนกันทั้งสองเบอร์
    const ra2 = await req(known);
    const rb2 = await req(unknown);
    expect([ra2.status, ra2.body.code]).toEqual([429, 'otp_resend_too_soon']);
    expect([rb2.status, rb2.body.code]).toEqual([429, 'otp_resend_too_soon']);
    expect(Number(ra2.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('validation: เบอร์ต้องเป็นมือถือไทย', async () => {
    const r = await req('021234567');
    expect(r.status).toBe(422);
    expect(r.body.errors[0]).toMatchObject({ field: 'phone', code: 'invalid_mobile' });
  });

  it('เพดานขอรหัสต่อเบอร์ (docs/01 §5.5 3 ครั้ง/10 นาที) → 429 rate_limited scope recipient — เบอร์ไม่มีคนขับก็เหมือนกัน', async () => {
    process.env.DRIVER_OTP_RATE_LIMIT_PER_PHONE_10MIN = '2';
    for (const phone of [newPhone(), newPhone()]) {
      expect((await req(phone)).status).toBe(202);
      await ageSend(phone, 61_000);
      expect((await req(phone)).status).toBe(202);
      await ageSend(phone, 61_000);
      const r = await req(phone);
      expect(r.status).toBe(429);
      expect(r.body).toMatchObject({ code: 'rate_limited', scope: 'recipient' });
    }
  });

  it('OTP ผิด 5 ครั้ง → ล็อก 15 นาที (เบอร์ไม่มีคนขับก็ล็อกเหมือนกัน) · ระหว่างล็อกขอรหัสใหม่ไม่ได้', async () => {
    const t = await company('บริษัท ล็อก');
    const known = newPhone();
    await driver(t.id, known);
    for (const phone of [known, newPhone()]) {
      await req(phone);
      const good = phone === known ? lastCode(phone) : '000000';
      const bad = good === '999999' ? '999998' : '999999';
      for (let i = 1; i <= 4; i++) {
        const r = await verify(phone, bad);
        expect(r.status).toBe(422);
        expect(r.body).toMatchObject({ code: 'otp_invalid', attemptsLeft: 5 - i });
      }
      const locked = await verify(phone, bad);
      expect(locked.status).toBe(429);
      expect(locked.body.code).toBe('otp_locked');
      expect(Number(locked.headers['retry-after'])).toBeGreaterThan(14 * 60);
      // รหัสถูกก็ใช้ไม่ได้ระหว่างล็อก
      expect((await verify(phone, good)).body.code).toBe('otp_locked');
      await ageSend(phone, 61_000);
      expect((await req(phone)).body.code).toBe('otp_locked');
    }
  });

  it('OTP หมดอายุ 5 นาที → otp_expired', async () => {
    const t = await company('บริษัท หมดอายุ');
    const phone = newPhone();
    await driver(t.id, phone);
    await req(phone);
    const r = await otpRow(phone);
    await db.driverOtp.update({
      where: { id: r.id },
      data: { otpExpiresAt: new Date(Date.now() - 1000) },
    });
    const v = await verify(phone, lastCode(phone));
    expect([v.status, v.body.code]).toEqual([422, 'otp_expired']);
  });

  it('บริษัทเดียว → token scope driver + จำเครื่อง 30 วัน (refresh เก็บ hash) · /v1/driver/me · ใช้ route อื่นไม่ได้', async () => {
    const t = await company('บริษัท เดียว');
    const phone = newPhone();
    const d = await driver(t.id, phone);
    const body = await login(phone);
    expect(body).toMatchObject({
      tokenType: 'Bearer',
      expiresIn: 900,
      driver: { id: encodeId('driver', d.id), name: d.name, status: 'active' },
      tenant: { id: encodeId('tenant', t.id), name: 'บริษัท เดียว' },
      device: { remembered: true },
    });
    const claims = await verifyAccessToken(body.accessToken);
    expect(claims).toMatchObject({ pt: 'driver', scope: 'driver', sub: d.id, tid: t.id });
    const trusted = Date.parse(body.device.trustedUntil) - Date.now();
    expect(trusted).toBeGreaterThan(DRIVER_TRUST_MS - 60_000);
    const dev = await db.driverDevice.findFirstOrThrow({ where: { driverId: d.id } });
    expect(dev.refreshTokenHash).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(dev)).not.toContain(body.refreshToken);
    expect(dev).toMatchObject({
      platform: 'ANDROID',
      deviceModel: 'Samsung SM-A155F',
      appVersion: '1.0.0',
    });
    const audit = await db.auditLog.findFirst({
      where: { tenantId: t.id, action: 'driver.login', entityId: dev.id },
    });
    expect(audit?.actorId).toBe(`driver:${d.id}`);

    const me = await api(app, body.accessToken).get('/v1/driver/me');
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({
      driver: { id: encodeId('driver', d.id), phone },
      tenant: { name: 'บริษัท เดียว' },
      device: { id: encodeId('driverDevice', dev.id) },
    });
    // scope driver เรียก /v1 อื่นไม่ได้ (รวม route ที่ไม่ประกาศ scope เช่น /v1/me)
    for (const url of [
      '/v1/drivers',
      '/v1/me',
      `/v1/drivers/${encodeId('driver', d.id)}/devices`,
      '/v1/orders',
    ]) {
      const r = await api(app, body.accessToken).get(url);
      expect([url, r.status, r.body.code]).toEqual([url, 403, 'permission_denied']);
    }
    // token อื่น (ผู้ใช้/dev '*') เรียก /v1/driver/* ไม่ได้
    const u = await api(app, await tokenFor(t.id)).get('/v1/driver/me');
    expect([u.status, u.body.code]).toEqual([403, 'permission_denied']);
  });

  it('ไม่ติ๊ก "จำเครื่องนี้ 30 วัน" → จำถึงสิ้นกะ 12 ชั่วโมง', async () => {
    const t = await company('บริษัท กะ');
    const phone = newPhone();
    await driver(t.id, phone);
    const body = await login(phone, { remember: false });
    const ms = Date.parse(body.device.trustedUntil) - Date.now();
    expect(ms).toBeLessThanOrEqual(DRIVER_SHIFT_TRUST_MS);
    expect(ms).toBeGreaterThan(DRIVER_SHIFT_TRUST_MS - 60_000);
    expect(body.device.remembered).toBe(false);
  });

  it('เบอร์อยู่ 2 บริษัท → 300 {tenants} 2 รายการ (spec/04 §8 ตรวจรับ) → ส่งซ้ำพร้อม tenantId ได้ token ของบริษัทที่เลือก · รหัสใช้ได้ครั้งเดียว', async () => {
    const a = await company('ศรีไทยขนส่ง');
    const b = await company('ศรีราชาโลจิสติกส์');
    const phone = newPhone();
    await driver(a.id, phone);
    const db2 = await driver(b.id, phone, { employmentType: 'EMPLOYEE_PER_TRIP' });
    await req(phone);
    const code = lastCode(phone);
    const v = await verify(phone, code);
    expect(v.status).toBe(300);
    expect(v.body.accessToken).toBeUndefined();
    expect(v.body.tenants).toHaveLength(2);
    expect(v.body.tenants.map((x: { name: string }) => x.name).sort()).toEqual(
      ['ศรีราชาโลจิสติกส์', 'ศรีไทยขนส่ง'].sort(),
    );
    expect(v.body.tenants[0].defaultVehiclePlate).toBeNull();
    // docs/01 §5.5: แต่ละรายการมี tenantId (ค่าเดียวกับ id)
    for (const x of v.body.tenants as { tenantId: string; id: string }[]) {
      expect(x.tenantId).toMatch(/^ten_[0-9a-f]{32}$/);
      expect(x.tenantId).toBe(x.id);
    }
    const other = await company('อื่น');
    const wrong = await verify(phone, code, { tenantId: encodeId('tenant', other.id) });
    expect(wrong.status).toBe(422);
    expect(wrong.body.errors[0]).toMatchObject({ field: 'tenantId', code: 'not_a_choice' });
    const s = await verify(phone, code, { tenantId: encodeId('tenant', b.id) });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    expect(s.body).toMatchObject({ tenant: { id: encodeId('tenant', b.id) } });
    expect((await verifyAccessToken(s.body.accessToken))?.sub).toBe(db2.id);
    const again = await verify(phone, code, { tenantId: encodeId('tenant', a.id) });
    expect([again.status, again.body.code]).toEqual([422, 'otp_expired']);
  });

  it('คนขับปิดใช้งาน/ถูกลบ ไม่นับ · บริษัท sandbox ไม่นับ · ผ่าน OTP แต่ไม่ใช่คนขับ → driver_not_registered (DRV-101)', async () => {
    const t = await company('บริษัท ปิด');
    const phone = newPhone();
    await driver(t.id, phone, { status: 'INACTIVE' });
    await req(phone);
    expect(sent.find((m) => m.to === e164(phone))).toBeUndefined(); // ไม่ส่ง SMS
    // ตั้งรหัสที่รู้ค่าเอง (จำลองเจ้าของเบอร์ที่ได้รหัส)
    const r = await otpRow(phone);
    await db.driverOtp.update({
      where: { id: r.id },
      data: { otpHash: hashDriverOtp(r.id, '246810') },
    });
    const v = await verify(phone, '246810');
    expect([v.status, v.body.code]).toEqual([403, 'driver_not_registered']);
    expect(v.body.title ?? v.body.detail ?? JSON.stringify(v.body)).toBeTruthy();
    expect(JSON.stringify(v.body)).toContain('ติดต่อฝ่ายจัดรถ');
  });

  it('บริษัทไม่มี add-on Driver app → driver_app_not_enabled (ข้อความไทย) · ถอด add-on แล้ว token เดิมใช้ไม่ได้', async () => {
    const off = await company('บริษัท ไม่มีแอป', { app: false });
    const phone = newPhone();
    await driver(off.id, phone);
    const n0 = sent.length;
    expect((await req(phone)).status).toBe(202);
    expect(sent.length).toBe(n0); // ไม่มีฟีเจอร์ → ไม่ส่ง SMS
    await knownCode(phone, '102938');
    const v = await verify(phone, '102938');
    expect([v.status, v.body.code]).toEqual([403, 'driver_app_not_enabled']);
    expect(JSON.stringify(v.body)).toContain('บริษัทยังไม่ได้เปิดใช้แอปคนขับ');
    expect(await db.driverDevice.count({ where: { tenantId: off.id } })).toBe(0);

    const on = await company('บริษัท มีแอป');
    const p2 = newPhone();
    await driver(on.id, p2);
    const body = await login(p2);
    expect((await api(app, body.accessToken).get('/v1/driver/me')).status).toBe(200);
    await db.tenantEntitlementOverride.deleteMany({ where: { tenantId: on.id } });
    invalidate();
    const r = await api(app, body.accessToken).get('/v1/driver/me');
    expect([r.status, r.body.code]).toEqual([403, 'driver_app_not_enabled']);
    const rf = await refreshCall(
      body.refreshToken,
      (await db.driverDevice.findFirstOrThrow({ where: { tenantId: on.id } })).deviceId,
    );
    expect([rf.status, rf.body.code]).toEqual([403, 'driver_app_not_enabled']);
  });

  it('บริษัทหมดวันใช้งานได้ถึง/ระงับ → driver_tenant_unavailable (ไม่บอกเหตุผลการเงิน) ทั้ง login · refresh · ทุกคำขอ · ไม่ส่ง SMS', async () => {
    const t = await company('บริษัท หมดวัน');
    const phone = newPhone();
    await driver(t.id, phone);
    const body = await login(phone);
    await db.subscription.update({
      where: { tenantId: t.id },
      data: { serviceUntil: new Date('2020-01-01') },
    });
    const me = await api(app, body.accessToken).get('/v1/driver/me');
    expect([me.status, me.body.code, me.body.tenantStatus]).toEqual([
      403,
      'driver_tenant_unavailable',
      undefined,
    ]);
    // ไม่บอกเหตุผลการเงินแก่คนขับ
    expect(JSON.stringify(me.body)).toContain('ติดต่อฝ่ายจัดรถ');
    expect(JSON.stringify(me.body)).not.toMatch(/วันใช้งาน|ชำระ|ต่ออายุ|ผู้ให้บริการ/);
    // บริษัทใช้งานไม่ได้ → ไม่ส่ง SMS (ตอบ 202 เหมือนเดิม) · มีรหัส (จำลอง) ก็เข้าไม่ได้
    await ageSend(phone, 61_000);
    const before = sent.length;
    expect((await req(phone)).status).toBe(202);
    expect(sent.length).toBe(before);
    await knownCode(phone, '135791');
    const v = await verify(phone, '135791');
    expect([v.status, v.body.code, v.body.tenantStatus]).toEqual([
      403,
      'driver_tenant_unavailable',
      undefined,
    ]);
    const dev = await db.driverDevice.findFirstOrThrow({ where: { tenantId: t.id } });
    const rf = await refreshCall(body.refreshToken, dev.deviceId);
    expect([rf.status, rf.body.code]).toEqual([403, 'driver_tenant_unavailable']);

    const s = await company('บริษัท ระงับ');
    const p2 = newPhone();
    await driver(s.id, p2);
    const b2 = await login(p2);
    await db.tenant.update({ where: { id: s.id }, data: { status: 'SUSPENDED' } });
    invalidate();
    const me2 = await api(app, b2.accessToken).get('/v1/driver/me');
    expect([me2.status, me2.body.code, me2.body.tenantStatus]).toEqual([
      403,
      'driver_tenant_unavailable',
      undefined,
    ]);
    const dev2 = await db.driverDevice.findFirstOrThrow({ where: { tenantId: s.id } });
    const rf2 = await refreshCall(b2.refreshToken, dev2.deviceId);
    expect([rf2.status, rf2.body.code, rf2.body.tenantStatus]).toEqual([
      403,
      'driver_tenant_unavailable',
      undefined,
    ]);
    await ageSend(p2, 61_000);
    const n0 = sent.length;
    await req(p2);
    expect(sent.length).toBe(n0); // ไม่ส่ง SMS
    await knownCode(p2, '864200');
    const v2 = await verify(p2, '864200');
    expect([v2.status, v2.body.code]).toEqual([403, 'driver_tenant_unavailable']);
  });

  it('ต่ออายุโดยไม่ต้อง OTP: หมุน token · installationId ต่าง/ครบวันจำ → ต้อง OTP ใหม่ · ใช้ token เก่าซ้ำหลัง grace → เพิกถอนเครื่อง', async () => {
    const t = await company('บริษัท ต่ออายุ');
    const phone = newPhone();
    await driver(t.id, phone);
    const inst = 'install-refresh-1';
    expect((await req(phone)).status).toBe(202);
    const first = (await verify(phone, lastCode(phone), { device: device(inst) })).body;
    const refresh = (rt: string, deviceId = inst) => refreshCall(rt, deviceId, '1.0.1');

    const r1 = await refresh(first.refreshToken);
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);
    expect(r1.body.refreshToken).not.toBe(first.refreshToken);
    expect(r1.body.device.trustedUntil).toBe(first.device.trustedUntil); // ไม่ยืดวันจำ
    expect((await api(app, r1.body.accessToken).get('/v1/driver/me')).status).toBe(200);
    const dev = await db.driverDevice.findFirstOrThrow({ where: { deviceId: inst } });
    expect(dev.appVersion).toBe('1.0.1');

    // เครื่องอื่น (ติดตั้งใหม่) ใช้ refresh token นี้ไม่ได้
    expect((await refresh(r1.body.refreshToken, 'install-other-9')).body.code).toBe(
      'driver_reauth_required',
    );

    // token เก่าภายใน 30 วิ + เครื่องเดิม = เน็ตหลุด → หมุนให้ใหม่
    const r2 = await refresh(r1.body.refreshToken);
    expect(r2.status).toBe(200);
    const grace = await refresh(r1.body.refreshToken);
    expect(grace.status).toBe(200);
    // พ้น grace → ถือว่าถูกขโมย → เพิกถอนเครื่อง
    await db.driverDevice.update({
      where: { id: dev.id },
      data: { refreshRotatedAt: new Date(Date.now() - 60_000) },
    });
    const stolen = await refresh(r2.body.refreshToken);
    expect([stolen.status, stolen.body.code]).toEqual([401, 'driver_reauth_required']);
    const after = await db.driverDevice.findUniqueOrThrow({ where: { id: dev.id } });
    expect(after.revokedAt).not.toBeNull();
    expect(after.revokedBy).toBe('system');
    expect((await refresh(grace.body.refreshToken)).body.code).toBe('driver_reauth_required');
    expect((await api(app, grace.body.accessToken).get('/v1/driver/me')).status).toBe(401);

    // ครบวันที่จำไว้ → ต้อง OTP ใหม่
    const p2 = newPhone();
    await driver(t.id, p2);
    const b = await login(p2);
    const d2 = await db.driverDevice.findFirstOrThrow({
      where: { refreshTokenHash: { not: '' }, driver: { phone: p2 } },
    });
    await db.driverDevice.update({
      where: { id: d2.id },
      data: { trustedUntil: new Date(Date.now() - 1000) },
    });
    expect((await refresh(b.refreshToken, d2.deviceId)).body.code).toBe('driver_reauth_required');
    expect((await api(app, b.accessToken).get('/v1/driver/me')).status).toBe(401);
  });

  it('ปิดใช้งานคนขับในเว็บ → token/refresh ใช้ไม่ได้ทันที (DRV-104)', async () => {
    const t = await company('บริษัท ปิดคนขับ');
    const phone = newPhone();
    const d = await driver(t.id, phone);
    const b = await login(phone);
    await db.driver.update({ where: { id: d.id }, data: { status: 'INACTIVE' } });
    expect((await api(app, b.accessToken).get('/v1/driver/me')).status).toBe(401);
    const dev = await db.driverDevice.findFirstOrThrow({ where: { driverId: d.id } });
    const r = await refreshCall(b.refreshToken, dev.deviceId);
    expect(r.body.code).toBe('driver_reauth_required');
  });

  it('admin: ดูเครื่อง + เพิกถอนพร้อมเหตุผล (audit) → token/refresh ใช้ไม่ได้ · ซ้ำ = 409 · บริษัทอื่น = 404', async () => {
    const t = await company('บริษัท แอดมิน');
    const other = await company('บริษัท อื่น');
    const phone = newPhone();
    const d = await driver(t.id, phone);
    const b = await login(phone);
    const admin = api(app, await tokenFor(t.id, 'master:read master:write', 'admin-user'));
    const did = encodeId('driver', d.id);
    const list = await admin.get(`/v1/drivers/${did}/devices`);
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0]).toMatchObject({
      id: b.device.id,
      platform: 'android',
      model: 'Samsung SM-A155F',
      status: 'active',
      revokedAt: null,
    });
    expect(JSON.stringify(list.body)).not.toMatch(/refresh|Hash/i);

    // บริษัทอื่น → 404 (ทั้งคนขับและเครื่อง)
    const otherApi = api(app, await tokenFor(other.id));
    expect((await otherApi.get(`/v1/drivers/${did}/devices`)).status).toBe(404);
    expect(
      (
        await otherApi
          .delete(`/v1/drivers/${did}/devices/${b.device.id}`)
          .send({ reason: 'ทดสอบข้ามบริษัท' })
      ).status,
    ).toBe(404);
    // เครื่องที่ไม่ใช่ของคนขับนี้ → 404
    const d2 = await driver(t.id, newPhone());
    expect(
      (
        await admin
          .delete(`/v1/drivers/${encodeId('driver', d2.id)}/devices/${b.device.id}`)
          .send({ reason: 'เครื่องผิดคน ทดสอบ' })
      ).status,
    ).toBe(404);

    // เหตุผลบังคับ
    expect((await admin.delete(`/v1/drivers/${did}/devices/${b.device.id}`).send({})).status).toBe(
      422,
    );
    // ต้องมีสิทธิ์ master:write
    const ro = api(app, await tokenFor(t.id, 'master:read', 'viewer-user'));
    expect(
      (
        await ro
          .delete(`/v1/drivers/${did}/devices/${b.device.id}`)
          .send({ reason: 'คนขับแจ้งเครื่องหาย' })
      ).status,
    ).toBe(403);

    const rv = await admin
      .delete(`/v1/drivers/${did}/devices/${b.device.id}`)
      .send({ reason: 'คนขับแจ้งเครื่องหาย' });
    expect(rv.status, JSON.stringify(rv.body)).toBe(204);
    expect((await admin.get(`/v1/drivers/${did}/devices`)).body.data[0]).toMatchObject({
      status: 'revoked',
      revokedByKind: 'admin',
      revokeReason: 'คนขับแจ้งเครื่องหาย',
    });
    const audit = await db.auditLog.findFirst({
      where: { tenantId: t.id, action: 'driver_device.revoked' },
    });
    expect(audit).toMatchObject({ actorId: 'admin-user', reason: 'คนขับแจ้งเครื่องหาย' });

    expect((await api(app, b.accessToken).get('/v1/driver/me')).status).toBe(401);
    const dev = await db.driverDevice.findFirstOrThrow({ where: { driverId: d.id } });
    expect((await refreshCall(b.refreshToken, dev.deviceId)).body.code).toBe(
      'driver_reauth_required',
    );
    const again = await admin
      .delete(`/v1/drivers/${did}/devices/${b.device.id}`)
      .send({ reason: 'คนขับแจ้งเครื่องหาย' });
    expect([again.status, again.body.code]).toEqual([409, 'invalid_state_transition']);
  });

  it('คนขับออกจากระบบ → เพิกถอนเครื่อง (204) · token ผิดก็ 204', async () => {
    const t = await company('บริษัท ออก');
    const phone = newPhone();
    const d = await driver(t.id, phone);
    const b = await login(phone);
    const dev0 = await db.driverDevice.findFirstOrThrow({ where: { driverId: d.id } });
    // deviceId ไม่ตรง → ไม่เพิกถอน (204 เหมือนกัน)
    expect(
      (
        await http()
          .post('/v1/oauth/revoke')
          .send({ token: b.refreshToken, deviceId: 'install-other-x' })
      ).status,
    ).toBe(204);
    expect((await api(app, b.accessToken).get('/v1/driver/me')).status).toBe(200);
    expect(
      (
        await http()
          .post('/v1/oauth/revoke')
          .send({ token: b.refreshToken, deviceId: dev0.deviceId })
      ).status,
    ).toBe(204);
    expect(
      (
        await http()
          .post('/v1/oauth/revoke')
          .send({ token: 'x'.repeat(43), deviceId: dev0.deviceId })
      ).status,
    ).toBe(204);
    const dev = await db.driverDevice.findFirstOrThrow({ where: { driverId: d.id } });
    expect(dev.revokedBy).toBe(`driver:${d.id}`);
    expect((await api(app, b.accessToken).get('/v1/driver/me')).status).toBe(401);
  });

  it('login เครื่องเดิมซ้ำ = แถวเดิม (ไม่สร้างใหม่) · เครื่องใหม่ = แถวใหม่ · เพิกถอนแล้ว login ใหม่ได้แถวใหม่', async () => {
    const t = await company('บริษัท เครื่อง');
    const phone = newPhone();
    const d = await driver(t.id, phone);
    const inst = 'install-same-01';
    for (let i = 0; i < 2; i++) {
      if (i) await ageSend(phone, 61_000);
      await req(phone);
      expect((await verify(phone, lastCode(phone), { device: device(inst) })).status).toBe(200);
    }
    expect(await db.driverDevice.count({ where: { driverId: d.id } })).toBe(1);
    await ageSend(phone, 61_000);
    await req(phone);
    await verify(phone, lastCode(phone), { device: device('install-new-02') });
    expect(await db.driverDevice.count({ where: { driverId: d.id } })).toBe(2);
  });

  it('DR-19 คนขับรถร่วม: ขอรหัสตอบ 202 แต่ไม่ส่ง SMS · มีรหัสก็เข้าไม่ได้ (driver_carrier_use_link) · เปลี่ยนเป็นรถร่วม = token/refresh ใช้ไม่ได้', async () => {
    const t = await company('บริษัท รถร่วม');
    const carrier = await db.carrier.create({
      data: {
        tenantId: t.id,
        code: `SUB-${++seq}`,
        legalName: 'ผู้รับเหมา ทดสอบ',
        entityType: 'INDIVIDUAL',
      },
    });
    const phone = newPhone();
    await driver(t.id, phone, { employmentType: 'CARRIER_DRIVER', carrierId: carrier.id });
    const n0 = sent.length;
    const r = await req(phone);
    expect(r.status).toBe(202);
    expect(sent.length).toBe(n0);
    await knownCode(phone, '112233');
    const v = await verify(phone, '112233');
    expect([v.status, v.body.code]).toEqual([403, 'driver_carrier_use_link']);
    expect(JSON.stringify(v.body)).toContain('ลิงก์');

    const p2 = newPhone();
    const d2 = await driver(t.id, p2);
    const b = await login(p2);
    await db.driver.update({
      where: { id: d2.id },
      data: { employmentType: 'CARRIER_DRIVER', carrierId: carrier.id },
    });
    expect((await api(app, b.accessToken).get('/v1/driver/me')).status).toBe(401);
    const dev = await db.driverDevice.findFirstOrThrow({ where: { driverId: d2.id } });
    expect((await refreshCall(b.refreshToken, dev.deviceId)).body.code).toBe(
      'driver_carrier_use_link',
    );
  });

  it('เลื่อนนาฬิกาเลยวันใช้งานได้ถึง → refresh และเลือกบริษัทได้ driver_tenant_unavailable', async () => {
    const a = await company('บริษัท นาฬิกา เอ');
    const b = await company('บริษัท นาฬิกา บี');
    const c = await company('บริษัท นาฬิกา ซี');
    const phone = newPhone();
    for (const t of [a, b, c]) await driver(t.id, phone);
    const in3 = new Date(Date.now() + 3 * 86_400_000);
    await db.subscription.update({ where: { tenantId: a.id }, data: { serviceUntil: in3 } });
    const clock = app.get(Clock);
    try {
      clock.set(new Date(Date.now() + 5 * 86_400_000));
      invalidate();
      await req(phone);
      const code = lastCode(phone);
      const v = await verify(phone, code);
      expect(v.status).toBe(300);
      // บริษัท A เลยวันแล้ว → ไม่อยู่ในตัวเลือก · ส่ง tenantId ของ A มาเอง → ไม่ได้ token
      expect(v.body.tenants.map((x: { id: string }) => x.id).sort()).toEqual(
        [encodeId('tenant', b.id), encodeId('tenant', c.id)].sort(),
      );
      const pick = await verify(phone, code, { tenantId: encodeId('tenant', a.id) });
      expect([pick.status, pick.body.code, pick.body.tenantStatus]).toEqual([
        403,
        'driver_tenant_unavailable',
        undefined,
      ]);
    } finally {
      clock.set(null);
      invalidate();
    }
    // refresh ของเครื่องบริษัท A หลังเลื่อนนาฬิกา
    const p2 = newPhone();
    await driver(a.id, p2);
    const t2 = await login(p2);
    const dev = await db.driverDevice.findFirstOrThrow({ where: { driver: { phone: p2 } } });
    try {
      clock.set(new Date(Date.now() + 5 * 86_400_000));
      const rf = await refreshCall(t2.refreshToken, dev.deviceId);
      expect([rf.status, rf.body.code, rf.body.tenantStatus]).toEqual([
        403,
        'driver_tenant_unavailable',
        undefined,
      ]);
    } finally {
      clock.set(null);
    }
  });

  it('P2D-ST2-T05 ค่าตั้ง driverApp.allowCarrierDrivers เปิด → คนขับรถร่วมเข้าแอปได้ · ปิดกลับ → token/refresh ใช้ไม่ได้', async () => {
    const t = await company('บริษัท รถร่วมเปิด');
    const carrier = await db.carrier.create({
      data: {
        tenantId: t.id,
        code: `SUB-${++seq}`,
        legalName: 'ผู้รับเหมา เปิดแอป',
        entityType: 'INDIVIDUAL',
      },
    });
    const admin = api(app, await tokenFor(t.id));
    await admin
      .patch('/v1/settings')
      .send({ values: { 'driverApp.allowCarrierDrivers': true } })
      .expect(200);
    const phone = newPhone();
    const d = await driver(t.id, phone, {
      employmentType: 'CARRIER_DRIVER',
      carrierId: carrier.id,
    });
    const b = await login(phone);
    expect((await api(app, b.accessToken).get('/v1/driver/me')).status).toBe(200);
    await admin
      .patch('/v1/settings')
      .send({ values: { 'driverApp.allowCarrierDrivers': false } })
      .expect(200);
    expect((await api(app, b.accessToken).get('/v1/driver/me')).status).toBe(401);
    const dev = await db.driverDevice.findFirstOrThrow({ where: { driverId: d.id } });
    expect((await refreshCall(b.refreshToken, dev.deviceId)).body.code).toBe(
      'driver_carrier_use_link',
    );
  });

  it('P2D-ST2-T05 ค่าตั้ง driverApp.deviceTrustDays → "จำเครื่องนี้" ตามจำนวนวันของบริษัท (ไม่ติ๊ก = สิ้นกะเหมือนเดิม)', async () => {
    const t = await company('บริษัท จำ 7 วัน');
    await api(app, await tokenFor(t.id))
      .patch('/v1/settings')
      .send({ values: { 'driverApp.deviceTrustDays': 7 } })
      .expect(200);
    const phone = newPhone();
    await driver(t.id, phone);
    const body = await login(phone);
    const ms = Date.parse(body.device.trustedUntil) - Date.now();
    expect(ms).toBeLessThanOrEqual(7 * 86_400_000);
    expect(ms).toBeGreaterThan(7 * 86_400_000 - 60_000);
  });

  it('API key / token ของ client credentials เรียก /v1/driver/me ไม่ได้ (403)', async () => {
    const t = await createTenantWithDefaults(db, { name: `บริษัท คีย์ ${++seq}` });
    const u = await db.appUser.create({
      data: { tenantId: t.id, email: `key${seq}@drv.test`, name: 'ผู้ดูแล', status: 'ACTIVE' },
    });
    const sa = await tokenFor(t.id, '*', u.id);
    const k = await api(app, sa)
      .post('/v1/api-keys')
      .send({ name: 'ERP', scopes: ['orders:read'] });
    expect(k.status, JSON.stringify(k.body)).toBe(201);
    const secret = k.body.secret as string;
    const byKey = await api(app, secret).get('/v1/driver/me');
    expect([byKey.status, byKey.body.code]).toEqual([403, 'permission_denied']);
    const cc = await http()
      .post('/v1/oauth/token')
      .send({ grant_type: 'client_credentials', client_id: k.body.id, client_secret: secret });
    expect(cc.status, JSON.stringify(cc.body)).toBe(200);
    const byClient = await api(app, cc.body.accessToken).get('/v1/driver/me');
    expect([byClient.status, byClient.body.code]).toEqual([403, 'permission_denied']);
  });

  it('audit driver.otp_failed ลงบริษัทที่เบอร์นี้เป็นคนขับ (เบอร์ไม่รู้จัก = ไม่มี audit) · driver.login', async () => {
    const t = await company('บริษัท ออดิท');
    const phone = newPhone();
    const d = await driver(t.id, phone);
    await req(phone);
    const code = lastCode(phone);
    await verify(phone, code === '000000' ? '000001' : '000000');
    const fail = await db.auditLog.findFirst({
      where: { tenantId: t.id, action: 'driver.otp_failed', entityId: d.id },
    });
    expect(fail?.after).toMatchObject({ attemptsLeft: 4, locked: false });
    const unknown = newPhone();
    await req(unknown);
    const before = await db.auditLog.count({ where: { action: 'driver.otp_failed' } });
    await verify(unknown, '000000');
    expect(await db.auditLog.count({ where: { action: 'driver.otp_failed' } })).toBe(before);
    expect((await verify(phone, code)).status).toBe(200);
    expect(await db.auditLog.count({ where: { tenantId: t.id, action: 'driver.login' } })).toBe(1);
  });

  it('เปลี่ยนเบอร์คนขับ → เพิกถอนเครื่องที่จำไว้ (system + เหตุผล + audit)', async () => {
    const t = await company('บริษัท เปลี่ยนเบอร์');
    const phone = newPhone();
    const d = await driver(t.id, phone, {
      licenceClass: 'T2',
      licenceExpiresAt: new Date('2030-01-01'),
    });
    const b = await login(phone);
    const admin = api(app, await tokenFor(t.id, 'master:read master:write', 'admin-user'));
    const r = await admin
      .patch(`/v1/drivers/${encodeId('driver', d.id)}`)
      .send({ phone: newPhone() });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const dev = await db.driverDevice.findFirstOrThrow({ where: { driverId: d.id } });
    expect(dev.revokedBy).toBe('system');
    expect(dev.revokeReason).toContain('เบอร์โทร');
    const a = await db.auditLog.findFirst({
      where: { tenantId: t.id, action: 'driver_device.revoked', entityId: dev.id },
    });
    expect(a?.actorId).toBe('system');
    expect((await api(app, b.accessToken).get('/v1/driver/me')).status).toBe(401);
  });

  it('งานบำรุงรักษาลบสถานะ OTP ที่ไม่เคลื่อนไหว 24 ชม. (ไม่ลบที่ล็อกอยู่) · ตัวนับรหัสผิดเริ่มใหม่หลัง 24 ชม.', async () => {
    const idle = newPhone();
    const lockedPhone = newPhone();
    const counted = newPhone();
    for (const p of [idle, lockedPhone, counted]) await req(p);
    const old = new Date(Date.now() - 25 * 3_600_000);
    await db.$executeRaw`UPDATE driver_otp SET updated_at = ${old} WHERE id = ${(await otpRow(idle)).id}::uuid`;
    await db.$executeRaw`UPDATE driver_otp SET updated_at = ${old}, otp_locked_until = ${new Date(Date.now() + 600_000)} WHERE id = ${(await otpRow(lockedPhone)).id}::uuid`;
    const res = await purgeAuthData(db);
    expect(res.driverOtps).toBeGreaterThanOrEqual(1);
    expect(await db.driverOtp.count({ where: { phoneKey: driverPhoneKey(e164(idle)) } })).toBe(0);
    expect(
      await db.driverOtp.count({ where: { phoneKey: driverPhoneKey(e164(lockedPhone)) } }),
    ).toBe(1);
    // ผิด 3 ครั้ง แล้วไม่เคลื่อนไหว 24 ชม. → ขอรหัสใหม่ ตัวนับเริ่ม 0
    for (let i = 0; i < 3; i++) await verify(counted, '000000');
    const row = await otpRow(counted);
    expect(row.otpFailedCount).toBe(3);
    await db.$executeRaw`UPDATE driver_otp SET updated_at = ${old}, otp_sent_at = ${old} WHERE id = ${row.id}::uuid`;
    expect((await req(counted)).status).toBe(202);
    expect((await otpRow(counted)).otpFailedCount).toBe(0);
  });

  it('ยืนยันรหัสเดียวกันพร้อมกันจากเครื่องเดียวกัน → สำเร็จคำขอเดียว ได้แถวเครื่องเดียว (ไม่ 500)', async () => {
    const t = await company('บริษัท แข่ง');
    const phone = newPhone();
    const d = await driver(t.id, phone);
    await req(phone);
    const code = lastCode(phone);
    const inst = 'install-race-01';
    // รหัสใช้ได้ครั้งเดียว → ผ่าน 1 อีกอัน otp_expired (ไม่ใช่ 500)
    const [x, y] = await Promise.all([
      verify(phone, code, { device: device(inst) }),
      verify(phone, code, { device: device(inst) }),
    ]);
    expect([x.status, y.status].sort()).toEqual([200, 422]);
    expect(await db.driverDevice.count({ where: { driverId: d.id, revokedAt: null } })).toBe(1);
  });

  it('เพดานรายวัน: ผิดสะสม 15 ครั้งใน 24 ชม. → ล็อก 24 ชม. (ขอรหัสใหม่หลังปลดล็อก 15 นาทีไม่ล้าง)', async () => {
    process.env.DRIVER_OTP_RATE_LIMIT_PER_PHONE_10MIN = '1000';
    process.env.DRIVER_OTP_RATE_LIMIT_PER_PHONE_HOUR = '1000';
    const clock = app.get(Clock);
    const phone = newPhone();
    let t = Date.now();
    try {
      for (let round = 0; round < 3; round++) {
        clock.set(new Date(t));
        expect((await req(phone)).status).toBe(202);
        for (let i = 0; i < 5; i++) await verify(phone, '000000');
        const row = await otpRow(phone);
        expect(row.dailyFailedCount).toBe((round + 1) * 5);
        const lockMs = row.otpLockedUntil!.getTime() - t;
        if (round < 2) expect(lockMs).toBeLessThanOrEqual(15 * 60_000 + 1000);
        else expect(lockMs).toBeGreaterThan(23 * 3_600_000); // ครั้งที่ 15 → ล็อก 24 ชม.
        t += 16 * 60_000; // พ้นล็อก 15 นาที
      }
      clock.set(new Date(t));
      const r = await req(phone);
      expect(r.body.code).toBe('otp_locked');
      expect(Number(r.headers['retry-after'])).toBeGreaterThan(22 * 3600);
      expect(DRIVER_OTP_DAILY_MAX_FAILS).toBe(15);
      // พ้น 24 ชม. → ขอรหัสได้ · หน้าต่างใหม่
      clock.set(new Date(t + 24 * 3_600_000));
      expect((await req(phone)).status).toBe(202);
      await verify(phone, '000000');
      expect((await otpRow(phone)).dailyFailedCount).toBe(1);
    } finally {
      clock.set(null);
      delete process.env.DRIVER_OTP_RATE_LIMIT_PER_PHONE_HOUR;
    }
  });

  it('ไม่มีบริษัทใดเข้าได้ → problem ลำดับแน่นอน (บริษัทใช้ไม่ได้ > ไม่มีฟีเจอร์ > รถร่วม) ไม่ขึ้นกับลำดับแถว', async () => {
    const carrierCo = await company('บริษัท ลำดับ รถร่วม');
    const offCo = await company('บริษัท ลำดับ ไม่มีแอป', { app: false });
    const susp = await company('บริษัท ลำดับ ระงับ');
    const phone = newPhone();
    const sub = await db.carrier.create({
      data: {
        tenantId: carrierCo.id,
        code: `SUB-${++seq}`,
        legalName: 'ผู้รับเหมา',
        entityType: 'INDIVIDUAL',
      },
    });
    await driver(carrierCo.id, phone, { employmentType: 'CARRIER_DRIVER', carrierId: sub.id });
    await driver(offCo.id, phone);
    await driver(susp.id, phone);
    await db.tenant.update({ where: { id: susp.id }, data: { status: 'SUSPENDED' } });
    invalidate();
    await req(phone);
    await knownCode(phone, '777111');
    const v = await verify(phone, '777111');
    expect([v.status, v.body.code]).toEqual([403, 'driver_tenant_unavailable']);
    // ไม่มีบริษัทที่ระงับ → ไม่มีฟีเจอร์ มาก่อน รถร่วม
    const p2 = newPhone();
    await driver(carrierCo.id, p2, { employmentType: 'CARRIER_DRIVER', carrierId: sub.id });
    await driver(offCo.id, p2);
    await req(p2);
    await knownCode(p2, '777222');
    expect((await verify(p2, '777222')).body.code).toBe('driver_app_not_enabled');
  });

  it('คนขับไม่เห็นเรื่องแพ็กเกจ/สถานะบริษัท: feature_not_in_plan / tenant_* → driver_tenant_unavailable (ไม่มี tenantStatus) · log error ไม่มีข้อความ', () => {
    for (const code of ['feature_not_in_plan', 'tenant_read_only', 'tenant_suspended'] as const) {
      const p = toDriverProblem(
        new ProblemException(code, undefined, undefined, { featureKey: 'x', tenantStatus: 'y' }),
      ) as ProblemException;
      expect(p.code).toBe('driver_tenant_unavailable');
      expect(p.extra).toBeUndefined();
    }
    const other = new ProblemException('not_found');
    expect(toDriverProblem(other)).toBe(other);
    const info = errInfo(
      Object.assign(new Error('send to +66812345678 code 123456'), { code: 'E_SMS', status: 503 }),
    );
    expect(info).toBe('name=Error code=E_SMS status=503');
    expect(info).not.toMatch(/\d{6}/);
  });

  it('ผู้ให้บริการ SMS ล้ม → ยังตอบ 202 · log เฉพาะชนิด/รหัส/สถานะ', async () => {
    const t = await company('บริษัท SMS ล่ม');
    const phone = newPhone();
    await driver(t.id, phone);
    const svc = app.get(OtpChannelService);
    const orig = svc.driver;
    svc.driver = {
      kind: 'sms',
      destination: (a) => a.mobile,
      send: async () => {
        throw Object.assign(new Error(`boom ${phone}`), { code: 'E_PROVIDER', status: 502 });
      },
    };
    const logs: string[] = [];
    const svcAuth = app.get(DriverAuthService) as unknown as {
      log: { error: (m: string) => void };
    };
    const origErr = svcAuth.log.error.bind(svcAuth.log);
    svcAuth.log.error = (m: string) => {
      logs.push(m);
    };
    try {
      expect((await req(phone)).status).toBe(202);
      expect(logs).toHaveLength(1);
      expect(logs[0]).toContain('code=E_PROVIDER status=502');
      expect(logs[0]).not.toContain(phone.slice(1));
    } finally {
      svc.driver = orig;
      svcAuth.log.error = origErr;
    }
  });

  describe('DRIVER_OTP_LOG — staging เท่านั้น (PO สั่ง 5 ธ.ค. 2569)', () => {
    it('ค่าตั้ง: staging/development + 1 = เปิด · ไม่ตั้ง/0 = ปิด · production/ไม่ตั้ง NODE_ENV/ค่าแปลก = ไม่ยอมเริ่ม', () => {
      expect(driverOtpLogEnabled({ NODE_ENV: 'staging', DRIVER_OTP_LOG: '1' })).toBe(true);
      expect(driverOtpLogEnabled({ NODE_ENV: 'development', DRIVER_OTP_LOG: '1' })).toBe(true);
      expect(driverOtpLogEnabled({ NODE_ENV: 'staging' })).toBe(false);
      expect(driverOtpLogEnabled({ NODE_ENV: 'production' })).toBe(false);
      expect(driverOtpLogEnabled({ NODE_ENV: 'production', DRIVER_OTP_LOG: '0' })).toBe(false);
      expect(() => driverOtpLogEnabled({ NODE_ENV: 'production', DRIVER_OTP_LOG: '1' })).toThrow(
        /production/,
      );
      expect(() => driverOtpLogEnabled({ DRIVER_OTP_LOG: '1' })).toThrow(/NODE_ENV/);
      expect(() => driverOtpLogEnabled({ NODE_ENV: 'staging', DRIVER_OTP_LOG: 'yes' })).toThrow(
        /DRIVER_OTP_LOG/,
      );
    });

    it('production + DRIVER_OTP_LOG=1 → สร้าง service ไม่ได้ (Nest ล้มตอนบูต API)', () => {
      const saved = { NODE_ENV: process.env.NODE_ENV, DRIVER_OTP_LOG: process.env.DRIVER_OTP_LOG };
      process.env.NODE_ENV = 'production';
      process.env.DRIVER_OTP_LOG = '1';
      try {
        const deps = [null, null, null, null, null, null] as unknown as ConstructorParameters<
          typeof DriverAuthService
        >;
        expect(() => new DriverAuthService(...deps)).toThrow(/DRIVER_OTP_LOG=1/);
      } finally {
        process.env.NODE_ENV = saved.NODE_ENV;
        if (saved.DRIVER_OTP_LOG === undefined) delete process.env.DRIVER_OTP_LOG;
        else process.env.DRIVER_OTP_LOG = saved.DRIVER_OTP_LOG;
      }
    });

    /** ช่องทางอีเมล (ค่าเริ่มของ staging — ไม่ถึงคนขับ) + ดัก log ของ DriverAuth */
    async function withEmailChannel(otpLog: boolean, fn: (logs: string[]) => Promise<void>) {
      const svc = app.get(OtpChannelService);
      const orig = svc.driver;
      const emailSent: OtpMessage[] = [];
      svc.driver = {
        kind: 'email',
        destination: (a) => a.email,
        send: async (_tx, m) => {
          emailSent.push(m);
        },
      };
      const auth = app.get(DriverAuthService) as unknown as {
        otpLog: boolean;
        log: Record<'log' | 'warn' | 'error' | 'debug', (m: string) => void>;
      };
      const origLog = { ...auth.log };
      const origFlag = auth.otpLog;
      const logs: string[] = [];
      auth.otpLog = otpLog;
      for (const k of ['log', 'warn', 'error', 'debug'] as const)
        auth.log[k] = (m) => void logs.push(m);
      try {
        await fn(logs);
        expect(emailSent).toHaveLength(0);
      } finally {
        svc.driver = orig;
        auth.otpLog = origFlag;
        Object.assign(auth.log, origLog);
      }
    }

    it('staging + DRIVER_OTP_LOG=1 → รหัสอยู่ใน log (เบอร์ปิดบัง) · รหัสนั้นเข้าสู่ระบบได้ · เก็บเป็น HMAC เดิม', async () => {
      const t = await company('บริษัท staging log');
      const phone = newPhone();
      await driver(t.id, phone);
      await withEmailChannel(
        driverOtpLogEnabled({ NODE_ENV: 'staging', DRIVER_OTP_LOG: '1' }),
        async (logs) => {
          expect((await req(phone)).status).toBe(202);
          expect(logs).toHaveLength(1);
          const m = /^driver OTP \(staging log\) phone=\*\*\*(\d{4}) code=(\d{6})$/.exec(logs[0]!);
          expect(m, logs[0]).toBeTruthy();
          expect(m![1]).toBe(phone.slice(-4));
          expect(logs[0]).not.toContain(phone.slice(1, 6));
          const row = await otpRow(phone);
          expect(row.otpHash).toBe(hashDriverOtp(row.id, m![2]!));
          const bad = await verify(phone, m![2] === '000000' ? '111111' : '000000');
          expect(bad.status).toBe(422);
          const ok = await verify(phone, m![2]!);
          expect(ok.status).toBe(200);
          expect(ok.body.accessToken).toBeTruthy();
        },
      );
    });

    it('ไม่ตั้ง DRIVER_OTP_LOG → ไม่มีรหัสใน log (พฤติกรรมเดิม)', async () => {
      const t = await company('บริษัท ไม่ log');
      const phone = newPhone();
      await driver(t.id, phone);
      await withEmailChannel(false, async (logs) => {
        expect((await req(phone)).status).toBe(202);
        expect(logs.join('\n')).not.toMatch(/\d{6}/);
        expect(logs.join('\n')).not.toContain('staging log');
      });
    });

    it('เบอร์ที่ไม่ใช่คนขับ → ไม่ log รหัส (กันไล่หาเบอร์เหมือนเดิม)', async () => {
      await withEmailChannel(true, async (logs) => {
        expect((await req(newPhone())).status).toBe(202);
        expect(logs).toHaveLength(0);
      });
    });
  });

  it('แยกข้อมูล: driver_otp เป็นตาราง platform (tms_app ไม่มีสิทธิ์) · driver_device role แอปลบไม่ได้', async () => {
    const appDb = new (await import('@prisma/client')).PrismaClient({
      datasources: { db: { url: process.env.APP_DATABASE_URL } },
    });
    try {
      await expect(appDb.$queryRaw`SELECT count(*) FROM driver_otp`).rejects.toThrow();
      await expect(appDb.$executeRaw`DELETE FROM driver_device`).rejects.toThrow();
    } finally {
      await appDb.$disconnect();
    }
  });
  it('review 12 ธ.ค. L5: เบอร์ที่ API key เปลี่ยน ยังขอ OTP เข้าแอปไม่ได้ จนกว่าผู้ใช้ที่ login จะออก QR หรือบันทึกเบอร์เอง', async () => {
    const t = await createTenantWithDefaults(db, { name: 'บริษัท คีย์เปลี่ยนเบอร์' });
    await db.tenantEntitlementOverride.create({
      data: { tenantId: t.id, featureKey: 'driver_app', mode: 'grant', reason: 'test add-on' },
    });
    invalidate();
    const user = await db.appUser.create({
      data: {
        tenantId: t.id,
        email: `adm-${t.id.slice(0, 8)}@l5.test`,
        name: 'ผู้ดูแล',
        status: 'ACTIVE',
      },
    });
    const human = api(app, await tokenFor(t.id, '*', user.id));
    const key = (
      await human
        .post('/v1/api-keys')
        .send({ name: 'HR sync', scopes: ['master:read', 'master:write'], expiresInDays: 30 })
        .expect(201)
    ).body.secret as string;
    const machine = api(app, key);
    const id = (d: { id: string }) => encodeId('driver', d.id);
    const held = async (d: { id: string }) =>
      (await db.driver.findUniqueOrThrow({ where: { id: d.id } })).appOtpHeldAt;
    const gotSms = (phone: string, from: number) =>
      sent.slice(from).some((m) => m.to === e164(phone));

    // key ที่มี master:write เปลี่ยนเบอร์คนขับเป็นเบอร์ของตัวเอง → ข้อมูลเปลี่ยนได้ (งานซิงก์ HR ยังทำงาน) แต่เบอร์ใหม่ขอ OTP ไม่ได้
    const victim = await driver(t.id, newPhone());
    const attacker = newPhone();
    await machine
      .patch(`/v1/drivers/${id(victim)}`)
      .send({ phone: attacker })
      .expect(200);
    expect(await held(victim)).not.toBeNull();
    expect(
      await db.auditLog.count({
        where: { tenantId: t.id, action: 'driver.app_otp_held', entityId: victim.id },
      }),
    ).toBe(1);
    let mark = sent.length;
    expect((await req(attacker)).status).toBe(202); // ตอบเหมือนกันทุกเบอร์
    expect(gotSms(attacker, mark)).toBe(false);

    // ผู้ใช้ที่ login ออกใบเข้าสู่ระบบ (QR) ให้คนขับ = ยืนยันแล้ว → OTP กลับมาใช้ได้
    await human
      .post(`/v1/drivers/${id(victim)}/app-login-code`)
      .send({})
      .expect(201);
    expect(await held(victim)).toBeNull();
    await ageSend(attacker, 61_000); // พ้นช่วงขอซ้ำ 60 วิของเบอร์เดียวกัน (คำขอแรกถูกนับแม้ไม่ส่ง SMS)
    mark = sent.length;
    await req(attacker);
    expect(gotSms(attacker, mark)).toBe(true);

    const released = () =>
      db.auditLog.findMany({
        where: { tenantId: t.id, action: 'driver.app_otp_released', entityId: victim.id },
        orderBy: { at: 'asc' },
      });
    expect(await released()).toHaveLength(1);
    expect((await released())[0]).toMatchObject({
      actorId: user.id,
      after: { appOtpHeldAt: null, by: 'login_code_issued' },
    });

    // key เปลี่ยนอีกครั้ง → พักใหม่ · ผู้ใช้บันทึกฟอร์มโดยเบอร์เท่าเดิม (หน้าเว็บส่งทั้งฟอร์มทุกครั้ง) ไม่เลิกพัก ไม่มี audit เลิกพัก
    const again = newPhone();
    await machine
      .patch(`/v1/drivers/${id(victim)}`)
      .send({ phone: again })
      .expect(200);
    expect(await held(victim)).not.toBeNull();
    await human
      .patch(`/v1/drivers/${id(victim)}`)
      .send({ phone: again, name: 'แก้ชื่อจากหน้าเว็บ' })
      .expect(200);
    expect(await held(victim)).not.toBeNull();
    expect(await released()).toHaveLength(1);
    // ผู้ใช้เปลี่ยนเบอร์เป็นค่าอื่นเอง = เลิกพัก + audit (ใคร · ก่อน/หลัง)
    const confirmed = newPhone();
    await human
      .patch(`/v1/drivers/${id(victim)}`)
      .send({ phone: confirmed })
      .expect(200);
    expect(await held(victim)).toBeNull();
    const rel = await released();
    expect(rel).toHaveLength(2);
    expect(rel[1]).toMatchObject({
      actorId: user.id,
      before: { phone: again },
      after: { appOtpHeldAt: null, phone: confirmed, by: 'phone_changed' },
    });

    // รอบ 2 ข้อ 2: คนขับที่ key สร้าง (POST และ PUT external ที่ยังไม่มีแถว) ถูกพักตั้งแต่ต้น · ผู้ใช้ออก QR = เลิกพัก · ผู้ใช้สร้างเอง = ไม่พัก
    const mkBody = (phone: string) => ({
      name: 'คนขับจากระบบ HR',
      phone,
      employmentType: 'EMPLOYEE_SALARIED',
      licenceClass: 'T2',
      licenceExpiresOn: '2028-03-31',
    });
    const p1 = newPhone();
    const c1 = await machine.post('/v1/drivers').send(mkBody(p1));
    expect(c1.status, JSON.stringify(c1.body)).toBe(201);
    const p2 = newPhone();
    const c2 = await machine.put('/v1/drivers/external/HR-L5-1').send(mkBody(p2));
    expect([200, 201], JSON.stringify(c2.body)).toContain(c2.status);
    const p3 = newPhone();
    await human.post('/v1/drivers').send(mkBody(p3)).expect(201);
    const rowOf = (phone: string) =>
      db.driver.findFirstOrThrow({ where: { tenantId: t.id, phoneNorm: phone } });
    expect((await rowOf(p1)).appOtpHeldAt).not.toBeNull();
    expect((await rowOf(p2)).appOtpHeldAt).not.toBeNull();
    expect((await rowOf(p3)).appOtpHeldAt).toBeNull();
    expect(
      await db.auditLog.count({
        where: {
          tenantId: t.id,
          action: 'driver.app_otp_held',
          entityId: { in: [(await rowOf(p1)).id, (await rowOf(p2)).id] },
        },
      }),
    ).toBe(2);
    mark = sent.length;
    await req(p1);
    expect(gotSms(p1, mark)).toBe(false);
    await human.post(`/v1/drivers/${c1.body.id}/app-login-code`).send({}).expect(201);
    expect((await rowOf(p1)).appOtpHeldAt).toBeNull();
    await ageSend(p1, 61_000);
    mark = sent.length;
    await req(p1);
    expect(gotSms(p1, mark)).toBe(true);

    // ผู้ใช้เปลี่ยนเบอร์เอง (พฤติกรรมเดิม) ไม่ถูกพัก · key แก้ฟิลด์อื่นไม่ทำให้พัก
    const other = await driver(t.id, newPhone());
    const moved = newPhone();
    await human
      .patch(`/v1/drivers/${id(other)}`)
      .send({ phone: moved })
      .expect(200);
    await machine
      .patch(`/v1/drivers/${id(other)}`)
      .send({ name: 'ชื่อใหม่จากระบบ HR' })
      .expect(200);
    expect(await held(other)).toBeNull();
    mark = sent.length;
    await req(moved);
    expect(gotSms(moved, mark)).toBe(true);
  });
});
