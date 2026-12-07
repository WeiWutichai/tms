import type { NestExpressApplication } from '@nestjs/platform-express';
import { ROLE_CODES, SYSTEM_ROLES } from '@tms/domain';
import pino from 'pino';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { purgeAuthData } from '../src/auth/maintenance';
import { sha256 } from '../src/auth/tokens';
import { Clock } from '../src/common/clock';
import { encodeId, tryDecodeId } from '../src/common/ids';
import { REDACT_PATHS } from '../src/common/logger';
import { RateLimitService } from '../src/http/rate-limit/rate-limit.service';
import { hashDriverLoginCode } from '../src/modules/driver-app/driver-login-code.service';
import { EntitlementService } from '../src/modules/entitlements/entitlement.service';
import {
  api,
  bootApp,
  createTenant,
  driverTokenFor,
  platform,
  tokenFor,
  truncateAll,
  validTaxId,
} from './helpers';

/** D-85 คนขับเข้าแอปด้วย QR ที่บริษัทออกให้ (plan/05 D-85 · spec/04 §8) */
const MIN = 60_000;
const DAY = 86_400_000;
let seq = 0;
const nextIp = () => `10.99.${Math.floor(++seq / 250)}.${seq % 250}`;

describe('D-85 QR เข้าแอปคนขับ', () => {
  let app: NestExpressApplication;
  const db = platform();

  beforeAll(async () => {
    await truncateAll();
    app = await bootApp();
  });
  afterAll(async () => {
    await app.close();
    await db.$disconnect();
  });
  beforeEach(() => app.get(RateLimitService).reset('drv:lc'));
  afterEach(() => {
    app.get(Clock).set(null);
    delete process.env.DRIVER_LOGIN_CODE_FAILS_PER_IP_HOUR;
    delete process.env.DRIVER_LOGIN_CODE_FAILS_PER_HOUR;
  });

  async function setup(o: { addon?: boolean; driver?: Record<string, unknown> } = {}) {
    const t = await createTenant(db, `บริษัท คิวอาร์ ${++seq}`);
    if (o.addon !== false)
      await db.tenantEntitlementOverride.create({
        data: { tenantId: t.id, featureKey: 'driver_app', mode: 'grant', reason: 'test add-on' },
      });
    app.get(EntitlementService).invalidate();
    const phone = `08${String(30_000_000 + ++seq)}`;
    const d = await db.driver.create({
      data: {
        tenantId: t.id,
        code: `QR-${seq}`,
        name: `คนขับ ${seq}`,
        phone,
        phoneNorm: phone,
        employmentType: 'EMPLOYEE_SALARIED',
        ...o.driver,
      },
    });
    const admin = api(app, await tokenFor(t.id, 'master:read master:write', 'admin-user'));
    const url = `/v1/drivers/${encodeId('driver', d.id)}/app-login-code`;
    const issue = async () => {
      const r = await admin.post(url);
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      const b = r.body as { id: string; qrPayload: string; loginCode: string; expiresAt: string };
      return { ...b, qrToken: b.qrPayload.replace(/^TMSDRV1:/, ''), headers: r.headers };
    };
    return { t, d, admin, url, issue };
  }
  const redeem = (
    x: { qrToken?: string; loginCode?: string },
    o: { deviceId?: string; ip?: string } = {},
  ) =>
    request(app.getHttpServer())
      .post('/v1/oauth/token')
      .set('X-Forwarded-For', o.ip ?? nextIp())
      .send({
        grant_type: 'driver_qr',
        ...x,
        deviceId: o.deviceId ?? `inst-qr-${++seq}`,
        platform: 'android',
        appVersion: '0.0.4',
        model: 'Samsung SM-A155F',
        osVersion: '14',
      });
  const refresh = (refreshToken: string, deviceId: string) =>
    request(app.getHttpServer())
      .post('/v1/oauth/token')
      .set('X-Forwarded-For', nextIp())
      .send({ grant_type: 'refresh_token', refreshToken, deviceId });
  const invalid = (r: request.Response) =>
    expect([r.status, r.body.code]).toEqual([422, 'driver_login_code_invalid']);
  const wrong = (good: string) => (good === '00000000' ? '00000001' : '00000000');

  it('ออก → สแกน → เข้าแอป 90 วัน · เก็บเฉพาะ hash · no-store · audit ครบ (ผู้ออก/คนขับ/เครื่อง) ไม่มีค่าลับ · ใช้ซ้ำไม่ได้', async () => {
    const s = await setup();
    const q = await s.issue();
    expect(q.headers['cache-control']).toBe('no-store');
    expect(q.qrPayload).toMatch(/^TMSDRV1:[A-Za-z0-9_-]{43}$/);
    expect(q.loginCode).toMatch(/^\d{8}$/);
    const ttl = Date.parse(q.expiresAt) - Date.now();
    expect(ttl).toBeGreaterThan(9.5 * MIN);
    expect(ttl).toBeLessThanOrEqual(10 * MIN);
    const row = await db.driverLoginCode.findFirstOrThrow({ where: { driverId: s.d.id } });
    expect(row).toMatchObject({
      tenantId: s.t.id,
      tokenHash: sha256(q.qrToken),
      codeHash: hashDriverLoginCode(q.loginCode),
      issuedBy: 'admin-user',
    });
    expect(row.codeHash).not.toBe(sha256(q.loginCode));
    expect((await s.admin.get(s.url)).body.latest).toMatchObject({ id: q.id, status: 'pending' });

    const r = await redeem({ qrToken: q.qrToken }, { deviceId: 'inst-first-1' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.body).toMatchObject({
      scope: 'driver',
      driver: { id: encodeId('driver', s.d.id) },
      tenant: { id: encodeId('tenant', s.t.id) },
    });
    const left = Date.parse(r.body.refreshExpiresAt) - Date.now();
    expect(Math.abs(left - 90 * DAY)).toBeLessThan(MIN);
    expect((await api(app, r.body.accessToken).get('/v1/driver/me')).status).toBe(200);
    expect(
      (await s.admin.get(`/v1/drivers/${encodeId('driver', s.d.id)}/devices`)).body.data[0],
    ).toMatchObject({ loginMethod: 'qr', model: 'Samsung SM-A155F', status: 'active' });
    const st = await s.admin.get(s.url);
    expect(st.headers['cache-control']).toBe('no-store');
    expect(st.body.latest).toMatchObject({
      id: q.id,
      status: 'used',
      deviceId: r.body.device.id,
      deviceModel: 'Samsung SM-A155F',
    });

    invalid(await redeem({ qrToken: q.qrToken }));
    invalid(await redeem({ loginCode: q.loginCode })); // QR ใช้แล้ว รหัสก็ใช้ไม่ได้
    invalid(await redeem({ qrToken: 'A'.repeat(43) })); // ไม่รู้จัก = ตอบเหมือนกัน

    const audits = await db.auditLog.findMany({ where: { tenantId: s.t.id } });
    expect(audits.find((a) => a.action === 'driver_login_code.issued')).toMatchObject({
      actorId: 'admin-user',
      entityType: 'driver_login_code',
      entityId: row.id,
      after: { driverId: encodeId('driver', s.d.id), replacedPrevious: false },
    });
    expect(audits.find((a) => a.action === 'driver.login')).toMatchObject({
      actorId: `driver:${s.d.id}`,
      entityId: tryDecodeId('driverDevice', r.body.device.id),
      after: { method: 'qr', issuedBy: 'admin-user', loginCodeId: q.id, model: 'Samsung SM-A155F' },
    });
    const all = JSON.stringify(
      [audits, await db.driverLoginCode.findMany(), await db.idempotencyKey.findMany()],
      (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v),
    );
    expect(all).not.toContain(q.qrToken);
    expect(all).not.toContain(q.loginCode);
  });

  it('รหัส 8 หลักเข้าได้ · audit method=code · QR ของใบเดียวกันใช้ไม่ได้แล้ว', async () => {
    const s = await setup();
    const q = await s.issue();
    const r = await redeem({ loginCode: q.loginCode });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    invalid(await redeem({ qrToken: q.qrToken }));
    const a = await db.auditLog.findFirstOrThrow({
      where: { tenantId: s.t.id, action: 'driver.login' },
    });
    expect(a.after).toMatchObject({ method: 'code' });
  });

  it('หมดอายุ 10 นาที · ออกใหม่ = ใบเดิมใช้ไม่ได้ทันที (audit บอกว่าแทนใบเดิม)', async () => {
    const s = await setup();
    const a = await s.issue();
    const b = await s.issue();
    invalid(await redeem({ qrToken: a.qrToken }));
    invalid(await redeem({ loginCode: a.loginCode }));
    const logs = await db.auditLog.findMany({
      where: { tenantId: s.t.id, action: 'driver_login_code.issued' },
      orderBy: { seq: 'asc' },
    });
    expect(logs.map((l) => (l.after as { replacedPrevious: boolean }).replacedPrevious)).toEqual([
      false,
      true,
    ]);
    app.get(Clock).set(new Date(Date.parse(b.expiresAt)));
    invalid(await redeem({ qrToken: b.qrToken }));
    invalid(await redeem({ loginCode: b.loginCode }));
    expect((await s.admin.get(s.url)).body.latest.status).toBe('expired');
    app.get(Clock).set(new Date(Date.parse(b.expiresAt) - 1000));
    expect((await redeem({ qrToken: b.qrToken })).status).toBe(200);
  });

  it('สแกนพร้อมกัน 8 เครื่อง → ผ่านเครื่องเดียว · ออกพร้อมกัน 5 ครั้ง → ค้างใบเดียว', async () => {
    const s = await setup();
    const q = await s.issue();
    const rs = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        redeem(i % 2 ? { qrToken: q.qrToken } : { loginCode: q.loginCode }),
      ),
    );
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    expect(
      rs.filter((r) => r.status === 422 && r.body.code === 'driver_login_code_invalid'),
    ).toHaveLength(7);
    expect(await db.driverDevice.count({ where: { driverId: s.d.id } })).toBe(1);

    const made = await Promise.all(Array.from({ length: 5 }, () => s.issue()));
    const open = await db.driverLoginCode.findMany({
      where: { driverId: s.d.id, usedAt: null, cancelledAt: null },
    });
    expect(open).toHaveLength(1);
    const st: number[] = [];
    for (const m of made) st.push((await redeem({ qrToken: m.qrToken })).status);
    expect(st.filter((x) => x === 200)).toHaveLength(1);
  });

  it('เดารหัส: ผิดครบเพดานต่อ IP → 429 · IP นั้นยังสแกน QR ได้ · IP อื่นพิมพ์รหัสได้ · รหัสถูกไม่กินโควตา', async () => {
    process.env.DRIVER_LOGIN_CODE_FAILS_PER_IP_HOUR = '3';
    const s = await setup();
    const q = await s.issue();
    const ip = nextIp();
    for (let i = 0; i < 3; i++) invalid(await redeem({ loginCode: wrong(q.loginCode) }, { ip }));
    const blocked = await redeem({ loginCode: q.loginCode }, { ip });
    expect([blocked.status, blocked.body.code]).toEqual([429, 'rate_limited']);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect((await redeem({ qrToken: q.qrToken }, { ip })).status).toBe(200);
    const ip2 = nextIp();
    for (let i = 0; i < 5; i++)
      expect((await redeem({ loginCode: (await s.issue()).loginCode }, { ip: ip2 })).status).toBe(
        200,
      );
  });

  it('เดารหัสจากหลาย IP (พร้อมกัน): เพดานรวมทั้งระบบ → พิมพ์รหัสพักหมด แต่สแกน QR ไม่กระทบ', async () => {
    process.env.DRIVER_LOGIN_CODE_FAILS_PER_HOUR = '4';
    const s = await setup();
    const q = await s.issue();
    const rs = await Promise.all(
      Array.from({ length: 12 }, () => redeem({ loginCode: wrong(q.loginCode) })),
    );
    expect(rs.filter((r) => r.status === 422)).toHaveLength(4);
    expect(rs.filter((r) => r.status === 429)).toHaveLength(8);
    expect((await redeem({ loginCode: q.loginCode })).status).toBe(429);
    expect((await redeem({ qrToken: q.qrToken })).status).toBe(200);
  });

  it('ตรวจซ้ำตอนใช้ และไม่ตัดใบเมื่อถูกกัน: add-on / บริษัทระงับ / รถร่วม — แก้แล้วใบเดิมยังใช้ได้', async () => {
    const s = await setup();
    const q = await s.issue();
    const ov = await db.tenantEntitlementOverride.findFirstOrThrow({ where: { tenantId: s.t.id } });
    await db.tenantEntitlementOverride.delete({ where: { id: ov.id } });
    app.get(EntitlementService).invalidate();
    let r = await redeem({ qrToken: q.qrToken });
    expect([r.status, r.body.code]).toEqual([403, 'driver_app_not_enabled']);
    const { id: _id, ...data } = ov;
    await db.tenantEntitlementOverride.create({ data: data as never });
    await db.tenant.update({ where: { id: s.t.id }, data: { status: 'SUSPENDED' } });
    app.get(EntitlementService).invalidate();
    r = await redeem({ loginCode: q.loginCode });
    expect([r.status, r.body.code]).toEqual([403, 'driver_tenant_unavailable']);
    await db.tenant.update({ where: { id: s.t.id }, data: { status: 'ACTIVE' } });
    app.get(EntitlementService).invalidate();
    expect(await db.driverLoginCode.count({ where: { driverId: s.d.id, usedAt: null } })).toBe(1);
    expect((await redeem({ qrToken: q.qrToken })).status).toBe(200);

    // คนขับเปลี่ยนเป็นรถร่วมหลังออกใบ
    const q2 = await s.issue();
    const car = await db.carrier.create({
      data: {
        tenantId: s.t.id,
        code: `CAR-${++seq}`,
        legalName: 'รถร่วม',
        entityType: 'JURISTIC',
        taxId: validTaxId(321),
      },
    });
    await db.driver.update({
      where: { id: s.d.id },
      data: { employmentType: 'CARRIER_DRIVER', carrierId: car.id },
    });
    r = await redeem({ qrToken: q2.qrToken });
    expect([r.status, r.body.code]).toEqual([403, 'driver_carrier_use_link']);
    expect((await s.admin.post(s.url)).body.code).toBe('driver_carrier_use_link');
  });

  it('ปิดใช้คนขับ / เพิกถอนเครื่อง / เปลี่ยนเบอร์ → ใบที่ค้างใช้ไม่ได้ (เปิดใช้คนขับกลับก็ไม่ฟื้น)', async () => {
    const s = await setup();
    const did = encodeId('driver', s.d.id);
    const status = (st: string) =>
      s.admin.post(`/v1/drivers/${did}/status`).send({ status: st, reason: 'ทดสอบเปลี่ยนสถานะ' });
    const q = await s.issue();
    expect((await status('inactive')).status).toBeLessThan(300);
    invalid(await redeem({ qrToken: q.qrToken }));
    const no = await s.admin.post(s.url);
    expect([no.status, no.body.code]).toEqual([409, 'invalid_state_transition']);
    expect((await status('active')).status).toBeLessThan(300);
    invalid(await redeem({ qrToken: q.qrToken }));

    const q2 = await s.issue();
    const { deviceId } = await driverTokenFor(db, s.t.id, s.d.id);
    expect(
      (
        await s.admin
          .delete(`/v1/drivers/${did}/devices/${encodeId('driverDevice', deviceId)}`)
          .send({ reason: 'คนขับแจ้งเครื่องหาย' })
      ).status,
    ).toBe(204);
    invalid(await redeem({ qrToken: q2.qrToken }));

    const q3 = await s.issue();
    const v = (await s.admin.get(`/v1/drivers/${did}`)).headers.etag;
    const p = await s.admin
      .patch(`/v1/drivers/${did}`)
      .set('If-Match', v ?? '*')
      .send({ phone: `09${String(40_000_000 + ++seq)}` });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    invalid(await redeem({ qrToken: q3.qrToken }));
    expect((await s.admin.get(s.url)).body.latest.status).toBe('cancelled');
  });

  it('ออกใบ: ต้องมี master:write + add-on · บริษัทอื่น 404 · ไม่รับ Idempotency-Key (ค่าลับต้องไม่ลงตาราง)', async () => {
    const s = await setup();
    const ro = api(app, await tokenFor(s.t.id, 'master:read', 'viewer'));
    expect((await ro.post(s.url)).status).toBe(403);
    expect((await ro.get(s.url)).body).toEqual({ latest: null });
    const o = await setup();
    expect((await o.admin.post(s.url)).status).toBe(404);
    expect((await o.admin.get(s.url)).status).toBe(404);
    const idem = await s.admin.post(s.url).set('Idempotency-Key', 'k-1');
    expect(idem.status).toBe(400);
    expect(await db.driverLoginCode.count({ where: { driverId: s.d.id } })).toBe(0);
    const n = await setup({ addon: false });
    const r = await n.admin.post(n.url);
    expect([r.status, r.body.code]).toEqual([403, 'feature_not_in_plan']);
  });

  it('สิทธิ์ตาม role: owner/admin/manager/planner/dispatcher ออก QR ได้ ที่เหลือ 403 · dispatcher แก้/เพิกถอน/ส่งลิงก์ไม่ได้', async () => {
    const s = await setup();
    const did = encodeId('driver', s.d.id);
    const as = async (perms: readonly string[]) =>
      api(app, await tokenFor(s.t.id, perms.join(' '), 'role-user'));
    const allowed: string[] = [];
    for (const role of ROLE_CODES) {
      const r = await (await as(SYSTEM_ROLES[role].permissions)).post(s.url);
      expect([role, [201, 403].includes(r.status)]).toEqual([role, true]);
      if (r.status === 201) allowed.push(role);
    }
    expect(allowed).toEqual(['owner', 'admin', 'manager', 'planner', 'dispatcher']);
    const drv = await driverTokenFor(db, s.t.id, s.d.id);
    expect((await api(app, drv.token).post(s.url)).status).toBe(403); // token แอปคนขับ

    const disp = await as(SYSTEM_ROLES.dispatcher.permissions);
    for (const u of [`/v1/drivers/${did}`, `/v1/drivers/${did}/devices`, s.url])
      expect([u, (await disp.get(u)).status]).toEqual([u, 200]);
    const o = await setup();
    expect((await disp.post(o.url)).status).toBe(404);
    const denied = [
      await disp.patch(`/v1/drivers/${did}`).send({ name: 'แก้ชื่อ' }),
      await disp
        .post(`/v1/drivers/${did}/status`)
        .send({ status: 'inactive', reason: 'ทดสอบเปลี่ยนสถานะ' }),
      await disp.post(`/v1/drivers/${did}/app-install-link`).send({ channel: 'sms' }),
      await disp
        .delete(`/v1/drivers/${did}/devices/${encodeId('driverDevice', drv.deviceId)}`)
        .send({ reason: 'คนขับแจ้งเครื่องหาย' }),
    ];
    expect(denied.map((r) => [r.status, r.body.code])).toEqual(
      denied.map(() => [403, 'permission_denied']),
    );
  });

  it('API key / OAuth client ที่มี trips:dispatch แต่ไม่มี master:write ออก QR ไม่ได้ · มี master:write ได้ (เดิม)', async () => {
    const s = await setup();
    const owner = api(app, await tokenFor(s.t.id));
    const key = async (name: string, scopes: string[]) => {
      const r = await owner.post('/v1/api-keys').send({ name, scopes });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return r.body as { clientId: string; secret: string };
    };
    const k = await key('dispatch', ['master:read', 'trips:read', 'trips:dispatch']);
    const oauth = await request(app.getHttpServer()).post('/v1/oauth/token').send({
      grant_type: 'client_credentials',
      client_id: k.clientId,
      client_secret: k.secret,
    });
    expect(oauth.status, JSON.stringify(oauth.body)).toBe(200);
    for (const tok of [k.secret, oauth.body.accessToken as string]) {
      const r = await api(app, tok).post(s.url);
      expect([r.status, r.body.code]).toEqual([403, 'permission_denied']);
    }
    expect(await db.driverLoginCode.count({ where: { driverId: s.d.id } })).toBe(0);
    const w = await key('master', ['master:read', 'master:write']);
    expect((await api(app, w.secret).post(s.url)).status).toBe(201);
  });

  it('validation: ต้องส่ง qrToken หรือ loginCode อย่างเดียว · ข้อมูลเครื่องบังคับ', async () => {
    for (const x of [{}, { qrToken: 'A'.repeat(43), loginCode: '12345678' }, { loginCode: '1234' }])
      expect((await redeem(x)).status).toBe(422);
    const r = await request(app.getHttpServer())
      .post('/v1/oauth/token')
      .send({ grant_type: 'driver_qr', loginCode: '12345678' });
    expect(r.body.errors.map((e: { field: string }) => e.field)).toEqual([
      'deviceId',
      'platform',
      'appVersion',
    ]);
  });

  it('QR เลื่อน 90 วันทุกครั้งที่ต่ออายุ · ไม่ใช้ครบ 90 วัน = เข้าใหม่ · ต่ออายุพร้อมกันไม่เพิกถอนเครื่อง · OTP วันคงเดิม', async () => {
    const s = await setup();
    const inst = 'inst-slide-1';
    const r = await redeem({ qrToken: (await s.issue()).qrToken }, { deviceId: inst });
    // เลื่อนเวลาโดยแก้วันหมดอายุในฐาน (เหลือ 10 วัน = ไม่ได้ใช้ 80 วัน)
    const expireAt = (ms: number) =>
      db.driverDevice.updateMany({
        where: { deviceId: inst },
        data: { trustedUntil: new Date(Date.now() + ms) },
      });
    await expireAt(10 * DAY);
    const pair = await Promise.all([
      refresh(r.body.refreshToken, inst),
      refresh(r.body.refreshToken, inst),
    ]);
    const ok = pair.filter((x) => x.status === 200);
    expect(ok.length, JSON.stringify(pair.map((x) => x.body))).toBeGreaterThanOrEqual(1);
    for (const x of pair) if (x.status !== 200) expect(x.body.code).toBe('invalid_grant');
    const cur = await db.driverDevice.findFirstOrThrow({ where: { driverId: s.d.id } });
    expect(cur.revokedAt).toBeNull();
    expect(Math.abs(cur.trustedUntil.getTime() - (Date.now() + 90 * DAY))).toBeLessThan(MIN);
    const live = ok.find((x) => sha256(x.body.refreshToken) === cur.refreshTokenHash)!;
    expect(live.body.refreshExpiresAt).toBe(cur.trustedUntil.toISOString());
    expect(live.body.device.trustedUntil).toBe(cur.trustedUntil.toISOString());
    await expireAt(-1000);
    const dead = await refresh(live.body.refreshToken, inst);
    expect([dead.status, dead.body.code]).toEqual([401, 'driver_reauth_required']);

    // แถวเดิม (OTP) ไม่เลื่อน
    const tok = `otp-refresh-${'x'.repeat(30)}`;
    const until = new Date(Date.now() + 5 * DAY);
    const dev = await db.driverDevice.create({
      data: {
        tenantId: s.t.id,
        driverId: s.d.id,
        deviceId: 'inst-otp-9',
        platform: 'ANDROID',
        appVersion: '0.0.3',
        refreshTokenHash: sha256(tok),
        trustedUntil: until,
      },
    });
    expect(dev.loginMethod).toBe('OTP');
    const o = await refresh(tok, 'inst-otp-9');
    expect(o.body.refreshExpiresAt).toBe(until.toISOString());
    // เครื่อง OTP สแกน QR → กลายเป็น QR (แถวเดิม)
    const up = await redeem({ qrToken: (await s.issue()).qrToken }, { deviceId: 'inst-otp-9' });
    expect(up.body.device.id).toBe(encodeId('driverDevice', dev.id));
    expect((await db.driverDevice.findUniqueOrThrow({ where: { id: dev.id } })).loginMethod).toBe(
      'QR',
    );
  });

  it('RLS: role แอปเห็น/สร้างเฉพาะของบริษัทตัวเอง · ลบไม่ได้ · งานบำรุงรักษาลบใบเก่า · log ปิดค่าลับ', async () => {
    const a = await setup();
    const b = await setup();
    await a.issue();
    const [priv] = await db.$queryRaw<{ d: boolean; rls: boolean; force: boolean }[]>`
      SELECT has_table_privilege('tms_app', 'driver_login_code', 'DELETE') AS d,
             relrowsecurity AS rls, relforcerowsecurity AS force
        FROM pg_class WHERE relname = 'driver_login_code'`;
    expect(priv).toEqual({ d: false, rls: true, force: true });
    expect((await b.admin.get(b.url)).body.latest).toBeNull();
    await db.driverLoginCode.updateMany({
      where: { driverId: a.d.id },
      data: { expiresAt: new Date(Date.now() - 31 * DAY) },
    });
    expect((await purgeAuthData(db)).driverLoginCodes).toBe(1);

    let line = '';
    pino({ redact: REDACT_PATHS }, { write: (x: string) => void (line += x) }).info({
      qrPayload: 'S1',
      body: { qrToken: 'S2', qr_token: 'S3', loginCode: 'S4', login_code: 'S5', qrPayload: 'S6' },
    });
    expect(line).not.toMatch(/S[1-6]/);
  });
});
