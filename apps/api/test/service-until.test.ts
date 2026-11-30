import type { NestExpressApplication } from '@nestjs/platform-express';
import type { TenantStatus } from '@prisma/client';
import { PERMISSIONS, TWO_FACTOR_SCOPES } from '@tms/domain';
import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hashPassword } from '../src/auth/password';
import { signAccessToken, signPlatformToken, pkceChallenge } from '../src/auth/tokens';
import { Clock } from '../src/common/clock';
import { encodeId } from '../src/common/ids';
import { createTenantWithDefaults } from '../src/modules/tenants/bootstrap';
import {
  effectiveServiceUntil,
  serviceDayPassed,
  serviceDaysLeft,
} from '../src/modules/tenants/service-until';
import { ServiceUntilService } from '../src/modules/tenants/service-until.service';
import { TenantLifecycleService } from '../src/modules/tenants/tenant-lifecycle.service';
import {
  api,
  bootApp,
  createTenant,
  platform,
  platformInvoiceWithPdf,
  tokenFor,
  truncateAll,
} from './helpers';

const NO_2FA: string[] = PERMISSIONS.filter(
  (p) => !(TWO_FACTOR_SCOPES as readonly string[]).includes(p),
);

/**
 * P1-ST3-T09 วันใช้งานได้ถึง (PO สั่ง 29 พ.ย. 2569 · D-84 — เก็บเงินนอกระบบ) — Console ตั้ง/ต่อ/ย่น (เหตุผล + audit + If-Match),
 * worker ระงับเมื่อเลยสิ้นวันเวลาไทย (idempotent), login/refresh/ทุกคำขอ 403 `tenant_service_expired`, บริษัทอื่นยังเข้าได้,
 * เข้าใช้งานแทนอ่านได้, ต่อวัน = กลับ active
 */
describe('วันใช้งานได้ถึง (P1-ST3-T09)', () => {
  let app: NestExpressApplication;
  let clock: Clock;
  let svc: ServiceUntilService;
  const db = platform();
  const PW = 'correct horse battery staple';
  const staff: Record<string, string> = {};
  const staffId: Record<string, string> = {};
  const R = 'ลูกค้าโอนค่าบริการรอบใหม่แล้ว';
  const srv = () => app.getHttpServer();
  let ipSeq = 0;
  const nextIp = () => `10.9.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}`;
  const bkk = (s: string) => new Date(`${s.replace(' ', 'T')}:00+07:00`);

  const as = (role: string, ifMatch?: number) => ({
    get: (p: string) => request(srv()).get(p).set('Authorization', `Bearer ${staff[role]!}`),
    put: (p: string, b: object) => {
      const r = request(srv()).put(p).set('Authorization', `Bearer ${staff[role]!}`);
      if (ifMatch !== undefined) r.set('If-Match', `"${ifMatch}"`);
      return r.send(b);
    },
  });

  async function tenant(status: TenantStatus, sub: Record<string, unknown> = {}) {
    const n = randomUUID().slice(0, 6);
    const t = await createTenantWithDefaults(db, { name: `บริษัท วันใช้งาน ${n} จำกัด`, status });
    if (Object.keys(sub).length)
      await db.subscription.update({ where: { tenantId: t.id }, data: sub });
    return { id: t.id, key: encodeId('tenant', t.id) };
  }
  async function user(tenantId: string, email: string) {
    const u = await db.appUser.create({
      data: {
        tenantId,
        email,
        name: 'ผู้ใช้ทดสอบ',
        status: 'ACTIVE',
        passwordHash: await hashPassword(PW),
      },
    });
    const role = await db.role.upsert({
      where: { tenantId_code: { tenantId, code: 'tester' } },
      create: { tenantId, code: 'tester', nameTh: 'tester', permissions: NO_2FA, isSystem: true },
      update: {},
    });
    await db.userRole.create({ data: { tenantId, userId: u.id, roleId: role.id } });
    return u;
  }
  function login(email: string, extra: Record<string, unknown> = {}) {
    const v = randomBytes(32).toString('base64url');
    return {
      v,
      r: request(srv())
        .post('/v1/auth/login')
        .set('X-Forwarded-For', nextIp())
        .send({ email, password: PW, codeChallenge: pkceChallenge(v), ...extra }),
    };
  }
  async function fullLogin(email: string, extra: Record<string, unknown> = {}) {
    const { v, r } = login(email, extra);
    const r1 = await r;
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);
    const r2 = await request(srv())
      .post('/v1/oauth/token')
      .send({ grantType: 'authorization_code', code: r1.body.code, codeVerifier: v });
    expect(r2.status, JSON.stringify(r2.body)).toBe(200);
    const cookie = (r2.headers['set-cookie'] as unknown as string[])
      .find((c) => c.startsWith('tms_rt='))!
      .split(';')[0]!;
    return { access: r2.body.accessToken as string, cookie };
  }
  const me = (token: string) =>
    request(srv()).get('/v1/me').set('Authorization', `Bearer ${token}`);
  const version = async (id: string) =>
    (await db.tenant.findUniqueOrThrow({ where: { id } })).version;
  const put = async (id: string, key: string, serviceUntil: string | null, role = 'BILLING') =>
    as(role, await version(id)).put(`/v1/platform/tenants/${key}/service-until`, {
      serviceUntil,
      reason: R,
    });

  beforeAll(async () => {
    await truncateAll();
    app = await bootApp();
    clock = app.get(Clock);
    svc = app.get(ServiceUntilService);
    for (const role of ['SUPER_ADMIN', 'SUPPORT', 'BILLING'] as const) {
      const u = await db.platformUser.create({
        data: {
          email: `${role.toLowerCase()}-${randomUUID().slice(0, 6)}@innovera.test`,
          name: `ทีม ${role}`,
          role,
          passwordHash: 'x',
          totpSecret: 'x',
        },
      });
      staffId[role] = u.id;
      staff[role] = await signPlatformToken({ sub: u.id, role, tv: u.tokenVersion });
    }
  });
  beforeEach(() => clock.set(null));
  afterAll(async () => {
    clock.set(null);
    await app.close();
    await db.$disconnect();
  });

  describe('กติกาวัน (pure)', () => {
    const sub = (o: Partial<Parameters<typeof effectiveServiceUntil>[0]['sub'] & object>) => ({
      serviceUntil: null,
      trialEndsAt: null,
      planSelectedAt: null,
      cancelAtPeriodEnd: false,
      ...o,
    });
    it('ตั้งไว้ = ค่านั้นทุกสถานะ · ไม่ตั้ง + ทดลองใช้ = วันหมดทดลอง (วันที่ไทย) · อื่น = ไม่จำกัด', () => {
      expect(
        effectiveServiceUntil({
          status: 'ACTIVE',
          sub: sub({ serviceUntil: new Date('2026-12-31T00:00:00Z') }),
        }),
      ).toEqual({ day: '2026-12-31', source: 'set' });
      // 2026-12-01 20:00 UTC = 2 ธ.ค. 03:00 เวลาไทย
      expect(
        effectiveServiceUntil({
          status: 'TRIALING',
          sub: sub({ trialEndsAt: new Date('2026-12-01T20:00:00Z') }),
        }),
      ).toEqual({ day: '2026-12-02', source: 'trial' });
      // lead 29 พ.ย. 2569: เลือกแพ็กเกจ/ขอยกเลิกระหว่างทดลองใช้ หรือ active แล้ว — ไม่ได้ตั้งวัน = ยังหมดที่วันหมดทดลอง
      for (const [status, o] of [
        ['TRIALING', { planSelectedAt: new Date() }],
        ['TRIALING', { cancelAtPeriodEnd: true }],
        ['ACTIVE', { planSelectedAt: new Date() }],
      ] as const)
        expect(
          effectiveServiceUntil({
            status,
            sub: sub({ trialEndsAt: new Date('2026-12-01T20:00:00Z'), ...o }),
          }),
        ).toEqual({ day: '2026-12-02', source: 'trial' });
      // ไม่มีทั้งวันที่ตั้งและวันหมดทดลอง (tenant เดิม/seed) = ไม่จำกัด
      expect(effectiveServiceUntil({ status: 'ACTIVE', sub: sub({}) })).toBeNull();
    });
    it('ขอบเที่ยงคืนเวลาไทย: วันนั้นใช้ได้ทั้งวัน · 00:00 วันถัดไป = หมด', () => {
      expect(serviceDayPassed('2026-12-31', bkk('2026-12-31 23:59'))).toBe(false);
      expect(serviceDayPassed('2026-12-31', bkk('2027-01-01 00:00'))).toBe(true);
      expect(serviceDaysLeft('2026-12-31', bkk('2026-12-24 09:00'))).toBe(7);
      expect(serviceDaysLeft('2026-12-31', bkk('2026-12-31 23:00'))).toBe(0);
    });
  });

  it('สิทธิ์: SUPPORT 403 · BILLING/SUPER_ADMIN ได้ · ไม่มีเหตุผล/วันผิด 422 · If-Match เก่า 412 · tenant ไม่มี 404', async () => {
    const t = await tenant('ACTIVE');
    const P = `/v1/platform/tenants/${t.key}/service-until`;
    await as('SUPPORT').put(P, { serviceUntil: '2026-12-31', reason: R }).expect(403);
    await as('BILLING').put(P, { serviceUntil: '2026-12-31', reason: 'สั้น' }).expect(422);
    await as('BILLING').put(P, { serviceUntil: '2026-02-31', reason: R }).expect(422);
    await as('BILLING').put(P, { serviceUntil: '31/12/2026', reason: R }).expect(422);
    const v = await version(t.id);
    await as('BILLING', v + 5)
      .put(P, { serviceUntil: '2026-12-31', reason: R })
      .expect(412);
    await as('BILLING')
      .put(`/v1/platform/tenants/${encodeId('tenant', randomUUID())}/service-until`, {
        serviceUntil: '2026-12-31',
        reason: R,
      })
      .expect(404);
    // token ของลูกค้าใช้ route Console ไม่ได้
    const c = await signAccessToken({ sub: randomUUID(), tid: t.id, scope: '*', pt: 'dev' });
    await request(srv())
      .put(P)
      .set('Authorization', `Bearer ${c}`)
      .send({ serviceUntil: '2026-12-31', reason: R })
      .expect(401);
    clock.set(bkk('2026-11-29 10:00'));
    const ok = await put(t.id, t.key, '2026-12-31', 'SUPER_ADMIN');
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({
      serviceUntil: '2026-12-31',
      effectiveServiceUntil: '2026-12-31',
      serviceExpired: false,
      status: 'active',
      effect: 'none',
    });
    expect(ok.body.version).toBe(v + 1);
    // ค่าเดิม → 422 nothing_to_change
    expect((await put(t.id, t.key, '2026-12-31')).status).toBe(422);
    const a = await db.auditLog.findFirstOrThrow({
      where: { tenantId: t.id, action: 'platform.service_until_set' },
    });
    expect(a).toMatchObject({
      actorId: `platform:${staffId.SUPER_ADMIN}`,
      reason: R,
      before: { serviceUntil: null },
      after: { serviceUntil: '2026-12-31' },
    });
    // drawer + รายการแสดงวัน
    const d = await as('SUPPORT').get(`/v1/platform/tenants/${t.key}`).expect(200);
    expect(d.body).toMatchObject({
      serviceUntil: '2026-12-31',
      serviceUntilSet: '2026-12-31',
      serviceExpired: false,
    });
    const l = await as('SUPPORT').get('/v1/platform/tenants').expect(200);
    expect(l.body.find((x: { id: string }) => x.id === t.key)?.serviceUntil).toBe('2026-12-31');
  });

  it('worker: เลยสิ้นวัน (เวลาไทย) → suspended + เข้าระบบไม่ได้ · รันซ้ำไม่เปลี่ยน · ต่อวัน → active', async () => {
    const t = await tenant('ACTIVE', { serviceUntil: new Date('2026-12-31T00:00:00Z') });
    const other = await tenant('ACTIVE', { serviceUntil: new Date('2027-01-01T00:00:00Z') });
    const u = await user(t.id, `w-${randomUUID().slice(0, 6)}@svc.test`);
    const s1 = await fullLogin(u.email);
    expect((await me(s1.access)).status).toBe(200);

    // 31 ธ.ค. 23:59 เวลาไทย — ยังใช้ได้
    await svc.expireDue(bkk('2026-12-31 23:59'));
    expect((await db.tenant.findUniqueOrThrow({ where: { id: t.id } })).status).toBe('ACTIVE');
    expect((await me(s1.access)).status).toBe(200);

    // 1 ม.ค. 00:00 → หมด
    const r = await svc.expireDue(bkk('2027-01-01 00:00'));
    expect(r.expired).toBeGreaterThanOrEqual(1);
    expect(r.failed).toBe(0);
    const x = await db.tenant.findUniqueOrThrow({ where: { id: t.id } });
    expect(x.status).toBe('SUSPENDED');
    expect(x.serviceExpiredAt).not.toBeNull();
    expect(x.dunningKind).toBeNull();
    expect((await db.tenant.findUniqueOrThrow({ where: { id: other.id } })).status).toBe('ACTIVE');
    const h = await db.tenantStatusHistory.findFirstOrThrow({
      where: { tenantId: t.id, toStatus: 'SUSPENDED' },
    });
    expect(h.actorType).toBe('system');
    expect(
      await db.auditLog.count({ where: { tenantId: t.id, action: 'tenant.service_expired' } }),
    ).toBe(1);

    // idempotent
    expect((await svc.expireDue(bkk('2027-01-01 00:10'))).expired).toBe(0);
    expect(
      await db.auditLog.count({ where: { tenantId: t.id, action: 'tenant.service_expired' } }),
    ).toBe(1);

    // session เดิมหยุดที่คำขอถัดไป (รวม /me และ /billing) · refresh ไม่ได้ · login ไม่ได้
    const m = await me(s1.access);
    expect(m.status).toBe(403);
    expect(m.body.code).toBe('tenant_service_expired');
    expect(
      (await request(srv()).get('/v1/billing/summary').set('Authorization', `Bearer ${s1.access}`))
        .body.code,
    ).toBe('tenant_service_expired');
    const rf = await request(srv())
      .post('/v1/oauth/token')
      .set('Cookie', s1.cookie)
      .send({ grantType: 'refresh_token' });
    expect(rf.status).toBe(403);
    expect(rf.body.code).toBe('tenant_service_expired');
    const lg = await login(u.email).r;
    expect(lg.status).toBe(403);
    expect(lg.body.code).toBe('tenant_service_expired');
    // รหัสผิด → ยังเป็น invalid_credentials (ไม่บอกสถานะบริษัทกับคนที่ไม่รู้รหัส)
    const bad = await request(srv())
      .post('/v1/auth/login')
      .set('X-Forwarded-For', nextIp())
      .send({
        email: u.email,
        password: 'wrong password 2569',
        codeChallenge: pkceChallenge('x'.repeat(43)),
      });
    expect(bad.body.code).toBe('invalid_credentials');

    // "บันทึกว่าชำระแล้ว" / ปลดระงับ ไม่ปลดการหมดอายุ — ต้องต่อวัน
    await request(srv())
      .post(`/v1/platform/tenants/${t.key}/activate`)
      .set('Authorization', `Bearer ${staff.BILLING!}`)
      .send({ reason: R })
      .expect(409);
    await request(srv())
      .post(`/v1/platform/tenants/${t.key}/reactivate`)
      .set('Authorization', `Bearer ${staff.SUPER_ADMIN!}`)
      .send({ reason: R })
      .expect(409);

    // ต่อวัน → active + เข้าระบบได้
    clock.set(bkk('2027-01-02 09:00'));
    const ext = await put(t.id, t.key, '2027-01-31');
    expect(ext.status, JSON.stringify(ext.body)).toBe(200);
    expect(ext.body).toMatchObject({ effect: 'renewed', status: 'active', serviceExpired: false });
    expect(
      await db.auditLog.count({
        where: { tenantId: t.id, action: 'platform.tenant_service_renewed' },
      }),
    ).toBe(1);
    const s2 = await fullLogin(u.email);
    expect((await me(s2.access)).status).toBe(200);
  });

  it('ย่นวันไปก่อนวันนี้ → หมดอายุทันที · ล้างวันของบริษัทที่ไม่ได้ทดลองใช้ = ไม่จำกัด (กลับ active)', async () => {
    clock.set(bkk('2026-11-29 10:00'));
    const t = await tenant('ACTIVE');
    const r = await put(t.id, t.key, '2026-11-28');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ effect: 'expired', status: 'suspended', serviceExpired: true });
    const h = await db.tenantStatusHistory.findFirstOrThrow({
      where: { tenantId: t.id, toStatus: 'SUSPENDED' },
    });
    expect(h).toMatchObject({ actorType: 'platform_user', actorId: staffId.BILLING });
    // วันนี้ยังใช้ได้ทั้งวัน → ต่อเป็นวันนี้ = กลับมา
    const back = await put(t.id, t.key, '2026-11-29');
    expect(back.body).toMatchObject({ effect: 'renewed', status: 'active' });
    const exp = await put(t.id, t.key, '2026-11-01');
    expect(exp.body.effect).toBe('expired');
    const clr = await put(t.id, t.key, null);
    expect(clr.body).toMatchObject({
      effect: 'renewed',
      status: 'active',
      effectiveServiceUntil: null,
    });
  });

  it('ไม่ได้ตั้งวัน: หมดทดลอง (หลังสิ้นวัน) → suspended — รวมเลือกแพ็กเกจระหว่างทดลอง (active แล้ว) · ไม่มีวันหมดทดลอง = ไม่จำกัด', async () => {
    const t = await tenant('TRIALING', { trialEndsAt: bkk('2026-12-10 15:00') });
    const sel = await tenant('ACTIVE', {
      trialEndsAt: bkk('2026-12-10 15:00'),
      planSelectedAt: bkk('2026-12-01 10:00'),
    });
    expect((await svc.expireDue(bkk('2026-12-10 23:50'))).expired).toBe(0);
    await svc.expireDue(bkk('2026-12-11 00:05'));
    expect((await db.tenant.findUniqueOrThrow({ where: { id: t.id } })).status).toBe('SUSPENDED');
    // เลือกแพ็กเกจระหว่างทดลอง + PlanChangeService เปลี่ยนเป็น active เมื่อครบทดลองแล้ว — ทีมงานไม่ได้ตั้งวัน = ยังหมดอายุ
    expect((await db.tenant.findUniqueOrThrow({ where: { id: sel.id } })).status).toBe('SUSPENDED');
    const legacy = await tenant('ACTIVE', { trialEndsAt: null });
    await svc.expireDue(bkk('2027-06-01 00:05'));
    expect((await db.tenant.findUniqueOrThrow({ where: { id: legacy.id } })).status).toBe('ACTIVE');
    // วงจรเดิมไม่ดึงไป read_only (ไม่ใช่ trialing แล้ว) และ dunning ไม่ปลด/เดินต่อ
    const lc = app.get(TenantLifecycleService);
    await lc.sweep(bkk('2026-12-11 00:40'));
    await lc.sweep(bkk('2027-03-01 00:40'));
    expect((await db.tenant.findUniqueOrThrow({ where: { id: t.id } })).status).toBe('SUSPENDED');
  });

  it('สมาชิกหลายบริษัท: บริษัทที่หมดอายุไม่อยู่ในตัวเลือก · เลือกบริษัทนั้นตรง ๆ → 403 · สลับไปบริษัทนั้น → 403', async () => {
    clock.set(bkk('2026-11-29 10:00'));
    const a = await tenant('ACTIVE');
    const b = await tenant('ACTIVE');
    const c = await tenant('ACTIVE');
    const email = `multi-${randomUUID().slice(0, 6)}@svc.test`;
    await user(a.id, email);
    await user(b.id, email);
    await user(c.id, email);
    await put(a.id, a.key, '2026-11-01');
    const r = await login(email).r;
    expect(r.body.code).toBe('tenant_selection_required');
    expect(r.body.tenants.map((x: { id: string }) => x.id).sort()).toEqual([b.key, c.key].sort());
    const direct = await login(email, { tenantId: a.key }).r;
    expect(direct.status).toBe(403);
    expect(direct.body.code).toBe('tenant_service_expired');
    const s = await fullLogin(email, { tenantId: b.key });
    expect((await me(s.access)).status).toBe(200);
    const v = randomBytes(32).toString('base64url');
    const sw = await request(srv())
      .post('/v1/auth/switch-tenant')
      .set('Authorization', `Bearer ${s.access}`)
      .send({ tenantId: a.key, codeChallenge: pkceChallenge(v) });
    expect(sw.status).toBe(403);
    expect(sw.body.code).toBe('tenant_service_expired');
    // เหลือบริษัทเดียวที่ใช้ได้ → เข้าบริษัทนั้นเลย
    await put(c.id, c.key, '2026-11-01');
    expect((await login(email).r).status).toBe(200);
  });

  it('ทีมงานเข้าใช้งานแทน (อ่านอย่างเดียว) ยังอ่านได้ · API key / dev token ของบริษัทที่หมดอายุ 403', async () => {
    clock.set(bkk('2026-11-29 10:00'));
    const t = await tenant('ACTIVE');
    const u = await user(t.id, `imp-${randomUUID().slice(0, 6)}@svc.test`);
    await put(t.id, t.key, '2026-11-01');
    const s = await db.impersonationSession.create({
      data: {
        platformUserId: staffId.SUPPORT!,
        tenantId: t.id,
        asUserId: u.id,
        reason: 'ช่วยลูกค้าตรวจข้อมูลก่อนต่ออายุ',
        expiresAt: new Date(Date.now() + 30 * 60_000),
      },
    });
    const imp = await signAccessToken({
      sub: u.id,
      tid: t.id,
      scope: '*',
      pt: 'imp',
      act: staffId.SUPPORT!,
      sid: s.id,
    });
    expect((await me(imp)).status).toBe(200);
    const dev = await signAccessToken({ sub: u.id, tid: t.id, scope: '*', pt: 'dev' });
    const r = await me(dev);
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('tenant_service_expired');
  });

  it('ลูกค้าเห็น "ใช้งานได้ถึง" ใน /me และหน้าแพ็กเกจ + จำนวนวันเตือน (ค่าตั้ง)', async () => {
    clock.set(bkk('2026-12-26 10:00'));
    const t = await tenant('ACTIVE', { serviceUntil: new Date('2026-12-31T00:00:00Z') });
    const u = await user(t.id, `see-${randomUUID().slice(0, 6)}@svc.test`);
    const tok = await signAccessToken({ sub: u.id, tid: t.id, scope: '*', pt: 'dev' });
    const m = await me(tok).expect(200);
    expect(m.body.account).toMatchObject({
      serviceUntil: '2026-12-31',
      serviceUntilSet: true,
      serviceDaysLeft: 5,
      serviceWarnDays: 7,
    });
    const b = await request(srv())
      .get('/v1/billing/summary')
      .set('Authorization', `Bearer ${tok}`)
      .expect(200);
    expect(b.body).toMatchObject({
      serviceUntil: '2026-12-31',
      serviceUntilSet: true,
      serviceDaysLeft: 5,
    });
    // cross-tenant: tenant อื่นไม่เห็นวันของบริษัทนี้ (RLS — ได้ของตัวเอง = ไม่จำกัด)
    // วันหมดทดลองใช้ของ tenant อื่นตั้งให้ชัด — ค่าเริ่มต้นมาจากเวลาเครื่อง +30 วัน ซึ่งวันที่ 1 ธ.ค. (ไทย) ตกวันที่ 31 ธ.ค. พอดี
    const o = await createTenant(db);
    await db.subscription.update({
      where: { tenantId: o.id },
      data: { serviceUntil: null, trialEndsAt: bkk('2027-01-15 12:00') },
    });
    const ot = await signAccessToken({ sub: randomUUID(), tid: o.id, scope: '*', pt: 'dev' });
    const ob = await request(srv())
      .get('/v1/billing/summary')
      .set('Authorization', `Bearer ${ot}`)
      .expect(200);
    expect(ob.body.serviceUntilSet).toBe(false);
    expect(ob.body.serviceUntil).toBe('2027-01-15'); // ของตัวเอง (วันหมดทดลองใช้)
    expect(ob.body.serviceUntil).not.toBe('2026-12-31');
  });

  describe('แก้ตาม review', () => {
    it('R-M2: เลยวันแล้วแต่ worker ยังไม่รัน → login / คำขอ 403 ทันที (คำนวณสด)', async () => {
      clock.set(bkk('2026-12-31 23:00'));
      const t = await tenant('ACTIVE', { serviceUntil: new Date('2026-12-31T00:00:00Z') });
      const u = await user(t.id, `live-${randomUUID().slice(0, 6)}@svc.test`);
      const s1 = await fullLogin(u.email);
      expect((await me(s1.access)).status).toBe(200);
      clock.set(bkk('2027-01-01 00:00'));
      expect(
        (await db.tenant.findUniqueOrThrow({ where: { id: t.id } })).serviceExpiredAt,
      ).toBeNull();
      expect((await me(s1.access)).body.code).toBe('tenant_service_expired');
      expect((await login(u.email).r).body.code).toBe('tenant_service_expired');
    });

    it('R-M1: หมดอายุแล้วถูกยกเลิก → ล้างธง · ใช้กติกา cancelled (เข้าได้ — ส่งออกได้ถึงวันครบระยะเก็บ)', async () => {
      clock.set(bkk('2026-11-29 10:00'));
      const t = await tenant('ACTIVE');
      const u = await user(t.id, `cx-${randomUUID().slice(0, 6)}@svc.test`);
      await put(t.id, t.key, '2026-11-01');
      expect((await login(u.email).r).status).toBe(403);
      await app.get(TenantLifecycleService).transition({
        tenantId: t.id,
        to: 'CANCELLED',
        reason: 'ค้างชำระเกินระยะระงับ',
        actor: { type: 'system' },
      });
      const x = await db.tenant.findUniqueOrThrow({ where: { id: t.id } });
      expect(x.status).toBe('CANCELLED');
      expect(x.serviceExpiredAt).toBeNull();
      const s = await fullLogin(u.email);
      expect((await me(s.access)).status).toBe(200);
    });

    it('Q-M1: ทีมงานออกจากการเข้าใช้งานแทนได้แม้บริษัทหมดอายุ', async () => {
      clock.set(bkk('2026-11-29 10:00'));
      const t = await tenant('ACTIVE');
      const u = await user(t.id, `end-${randomUUID().slice(0, 6)}@svc.test`);
      await put(t.id, t.key, '2026-11-01');
      const s = await db.impersonationSession.create({
        data: {
          platformUserId: staffId.SUPPORT!,
          tenantId: t.id,
          asUserId: u.id,
          reason: 'ช่วยลูกค้าตรวจข้อมูลก่อนต่ออายุ',
          expiresAt: new Date(Date.now() + 30 * 60_000),
        },
      });
      const imp = await signAccessToken({
        sub: u.id,
        tid: t.id,
        scope: '*',
        pt: 'imp',
        act: staffId.SUPPORT!,
        sid: s.id,
      });
      const r = await request(srv())
        .post('/v1/me/impersonation/end')
        .set('Authorization', `Bearer ${imp}`)
        .send({});
      expect(r.status).not.toBe(403);
      expect(r.status).toBeLessThan(300);
    });

    it('ข้อ 1: ต่อวันคืนสถานะก่อนหมดอายุ (ทดลองใช้ที่ยังไม่ครบทดลอง = trialing)', async () => {
      clock.set(bkk('2026-11-29 10:00'));
      const t = await tenant('TRIALING', { trialEndsAt: bkk('2026-12-20 10:00') });
      await put(t.id, t.key, '2026-11-10');
      expect((await db.tenant.findUniqueOrThrow({ where: { id: t.id } })).status).toBe('SUSPENDED');
      const r = await put(t.id, t.key, '2027-01-31');
      expect(r.body).toMatchObject({ effect: 'renewed', status: 'trialing' });
      expect((await db.subscription.findUniqueOrThrow({ where: { tenantId: t.id } })).status).toBe(
        'trialing',
      );
    });

    it('ข้อ 2: ต่อวันแล้ว ใบค้างเก่าเริ่มนับ dunning จากวันที่ต่อ (ไม่ข้ามไป read_only/suspended)', async () => {
      // audit_log.at = เวลาจริงของ DB → ใช้นาฬิกาจริง
      clock.set(null);
      const day = (n: number) =>
        new Date(Date.now() + 7 * 3600_000 + n * 86_400_000).toISOString().slice(0, 10);
      const t = await tenant('ACTIVE', { serviceUntil: new Date(`${day(-5)}T00:00:00Z`) });
      await platformInvoiceWithPdf(
        db as never,
        t.id,
        1,
        {
          issueDate: new Date(`${day(-45)}T00:00:00Z`),
          dueDate: new Date(`${day(-40)}T00:00:00Z`),
          createdAt: new Date(`${day(-45)}T00:00:00Z`),
        },
        false,
      );
      await svc.expireDue(new Date());
      expect((await db.tenant.findUniqueOrThrow({ where: { id: t.id } })).status).toBe('SUSPENDED');
      await put(t.id, t.key, day(60));
      expect((await db.tenant.findUniqueOrThrow({ where: { id: t.id } })).status).toBe('ACTIVE');
      await app.get(TenantLifecycleService).sweep(bkk(`${day(1)} 00:40`));
      const x = await db.tenant.findUniqueOrThrow({ where: { id: t.id } });
      expect(x.status).toBe('PAST_DUE');
      expect(x.pastDueSince?.toISOString().slice(0, 10)).toBe(day(0));
    });

    it('ข้อ 6: ปี พ.ศ. (2569) / นอก 2000–2100 → 422', async () => {
      const t = await tenant('ACTIVE');
      for (const d of ['2569-12-31', '1999-12-31', '2101-01-01']) {
        const r = await put(t.id, t.key, d);
        expect(r.status, d).toBe(422);
      }
    });

    it('ข้อ 10 + 15: เมนูสลับบริษัทไม่แสดงบริษัทที่หมดอายุ · ทดลองใช้ที่ขอยกเลิกไม่ถูกระงับก่อนการยกเลิก', async () => {
      clock.set(bkk('2026-11-29 10:00'));
      const a = await tenant('ACTIVE');
      const b = await tenant('ACTIVE');
      const email = `menu-${randomUUID().slice(0, 6)}@svc.test`;
      await user(a.id, email);
      const ub = await user(b.id, email);
      await put(a.id, a.key, '2026-11-01');
      const tok = await signAccessToken({ sub: ub.id, tid: b.id, scope: '*', pt: 'dev' });
      const m = await request(srv()).get('/v1/me/tenants').set('Authorization', `Bearer ${tok}`);
      expect(m.status).toBe(200);
      expect(m.body.data.map((x: { id: string }) => x.id)).toEqual([b.key]);

      const cx = await tenant('TRIALING', {
        trialEndsAt: bkk('2026-12-10 15:00'),
        cancelAtPeriodEnd: true,
      });
      await svc.expireDue(bkk('2026-12-11 00:05'));
      expect((await db.tenant.findUniqueOrThrow({ where: { id: cx.id } })).status).toBe('TRIALING');
    });

    it('ข้อ 13: API key / client credentials ของบริษัทหมดอายุ → 403 tenant_service_expired · ต่อวันแล้วใช้ได้', async () => {
      clock.set(bkk('2026-11-29 10:00'));
      // แพ็กเกจเริ่มต้นของ createTenantWithDefaults มี Open API (แบบ api-keys.test.ts)
      const tn = await createTenantWithDefaults(db, {
        name: `บริษัท API ${randomUUID().slice(0, 6)} จำกัด`,
      });
      const key = encodeId('tenant', tn.id);
      const u = await db.appUser.create({
        data: {
          tenantId: tn.id,
          email: `api-${randomUUID().slice(0, 6)}@svc.test`,
          name: 'ผู้ดูแล',
          status: 'ACTIVE',
        },
      });
      const admin = await tokenFor(tn.id, '*', u.id);
      const k = await api(app, admin)
        .post('/v1/api-keys')
        .send({ name: 'ERP sync', scopes: ['orders:read'] });
      expect(k.status, JSON.stringify(k.body)).toBe(201);
      const { secret, clientId } = k.body as { secret: string; clientId: string };
      const viaKey = () =>
        request(srv()).get('/v1/orders').set('Authorization', `Bearer ${secret}`);
      const cc = () =>
        request(srv())
          .post('/v1/oauth/token')
          .send({ grantType: 'client_credentials', clientId, clientSecret: secret });
      await viaKey().expect(200);
      const jwt = (await cc().expect(200)).body.accessToken as string;
      const viaJwt = () => request(srv()).get('/v1/orders').set('Authorization', `Bearer ${jwt}`);
      await viaJwt().expect(200);

      // key ที่จะถูกเพิกถอน (สร้างก่อนหมดอายุ)
      const k2 = await api(app, admin)
        .post('/v1/api-keys')
        .send({ name: 'เพิกถอนแล้ว', scopes: ['orders:read'] });
      expect(k2.status).toBe(201);
      await db.apiKey.updateMany({
        where: { prefix: (k2.body.secret as string).slice(0, 12) },
        data: { revokeAt: new Date(Date.now() - 1000), revokeReason: 'ทดสอบเพิกถอน key' },
      });
      await put(tn.id, key, '2026-11-01');
      // re-review ข้อ 1: key ที่เพิกถอนแล้วตอบ key_revoked (ไม่บอกสถานะบริษัท)
      const rv = await request(srv())
        .get('/v1/orders')
        .set('Authorization', `Bearer ${k2.body.secret as string}`);
      expect(rv.status).toBe(401);
      expect(rv.body.code).toBe('key_revoked');
      for (const r of [await viaKey(), await viaJwt(), await cc()]) {
        expect(r.status, JSON.stringify(r.body)).toBe(403);
        expect(r.body.code).toBe('tenant_service_expired');
      }

      const renew = await put(tn.id, key, '2027-01-31');
      expect(renew.body.effect).toBe('renewed');
      await viaKey().expect(200);
      await viaJwt().expect(200);
      await cc().expect(200);
    });

    it('re-review: ต่อวัน → serviceRenewedAt · รอยืนยันบริษัทคืนรอยืนยันแม้ครบทดลอง · key ที่เพิกถอนไม่บอกสถานะบริษัท · ลิงก์ใช้ไม่ได้', async () => {
      clock.set(bkk('2026-11-29 10:00'));
      const pv = await tenant('PENDING_VERIFICATION', { trialEndsAt: bkk('2026-11-20 10:00') });
      await svc.expireDue(clock.now());
      expect((await db.tenant.findUniqueOrThrow({ where: { id: pv.id } })).status).toBe(
        'SUSPENDED',
      );
      const r = await put(pv.id, pv.key, '2027-01-31');
      expect(r.body).toMatchObject({ effect: 'renewed', status: 'pending_verification' });
      expect(
        (await db.tenant.findUniqueOrThrow({ where: { id: pv.id } })).serviceRenewedAt,
      ).not.toBeNull();
      // Console แสดงหมดอายุแบบคำนวณสด (ไม่รอ worker)
      const live = await tenant('ACTIVE', { serviceUntil: new Date('2026-11-01T00:00:00Z') });
      const d = await as('SUPPORT').get(`/v1/platform/tenants/${live.key}`).expect(200);
      expect(d.body.serviceExpired).toBe(true);
    });
  });
});
