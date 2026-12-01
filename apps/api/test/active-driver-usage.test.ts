import { Controller, HttpCode, Module, Post } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { signPlatformToken } from '../src/auth/tokens';
import { createApp } from '../src/bootstrap';
import { DriverApp, DriverQueueFlush } from '../src/common/decorators';
import { encodeId } from '../src/common/ids';
import { isMeteredInMonth, meteredWhere } from '../src/modules/entitlements/add-ons';
import { requestContext } from '../src/common/request-context';
import { DbService } from '../src/db/db.service';
import {
  ActiveDriverMeter,
  DRIVER_QUEUE_GRACE_MS,
} from '../src/modules/driver-app/active-driver-meter';
import { DriverAuthService } from '../src/modules/driver-app/driver-auth.service';
import { EntitlementService } from '../src/modules/entitlements/entitlement.service';
import { ensureSubscription } from '../src/modules/entitlements/subscription';
import { OtpChannelService, type OtpMessage } from '../src/modules/signup/otp-channel';
import {
  ACTIVE_DRIVERS_METRIC,
  readActiveDrivers,
  recordActiveDriver,
} from '../src/modules/usage/active-drivers';
import { bangkokPeriod } from '../src/modules/usage/active-vehicles';
import { UsageFinalizeService } from '../src/modules/usage/usage-finalize.service';
import { BILLING_USAGE_CSV_HEADER } from '../src/platform/platform-billing.controller';
import { driverTokenFor, platform, tokenFor, truncateAll } from './helpers';

/**
 * P2-ST2-T07 add-on Driver app + นับคนขับ active (plan/14 P2D-ST2-T07 · docs/02 §3.3 · K1 · D-84 · DR-18)
 * เกณฑ์ตรวจรับ: ตารางกรณี (0/1/n คนขับ, ข้ามเดือน, trial) · คนขับเดียวกันหลายเครื่อง = 1 · ปิด add-on กลางเดือน → login ใหม่ไม่ได้
 * แต่คิวค้างส่งได้ · isolation ของตารางใหม่ · แสดงใน usage / ประมาณการ / CSV / Console
 */

/** route ทดสอบที่รับคิวค้าง (ของจริง = POST /driver/events ของ P2D-ST2-T03) */
@Controller('driver/test-queue-flush')
class QueueFlushProbe {
  @Post()
  @HttpCode(200)
  @DriverApp()
  @DriverQueueFlush()
  flush() {
    return { ok: true };
  }
}
@Module({ imports: [AppModule], controllers: [QueueFlushProbe] })
class ProbeModule {}

let seq = 0;
const nextIp = () => `10.97.${Math.floor(++seq / 250)}.${seq % 250}`;
const newPhone = () => `08${String(30_000_000 + ++seq * 7).padStart(8, '0')}`;
const e164 = (p: string) => `+66${p.slice(1)}`;
const device = () => ({
  installationId: `inst-${randomUUID().slice(0, 12)}`,
  platform: 'android' as const,
  model: 'Samsung SM-A155F',
  osVersion: '14',
  appVersion: '1.0.0',
});

describe('P2-ST2-T07 คนขับ active + add-on Driver app', () => {
  let app: NestExpressApplication;
  const db = platform();
  const owner = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
  const sent: OtpMessage[] = [];
  const staff: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const R = 'เหตุผลทดสอบ add-on แอปคนขับ';
  const NOW_PERIOD = () => bangkokPeriod(new Date());

  beforeAll(async () => {
    await truncateAll();
    process.env.DRIVER_OTP_RATE_LIMIT_PER_PHONE_10MIN = '50';
    process.env.DRIVER_OTP_RATE_LIMIT_PER_PHONE_HOUR = '50';
    app = await createApp(ProbeModule);
    app.get(OtpChannelService).channel = {
      kind: 'sms',
      destination: (a) => a.mobile,
      send: async (_tx, m) => {
        sent.push(m);
      },
    };
    for (const role of ['SUPER_ADMIN', 'BILLING'] as const) {
      const u = await db.platformUser.create({
        data: {
          email: `${role.toLowerCase()}-${randomUUID().slice(0, 6)}@innovera.test`,
          name: `ทีม ${role}`,
          role,
          passwordHash: 'x',
          totpSecret: 'x',
        },
      });
      staff[role] = await signPlatformToken({ sub: u.id, role, tv: u.tokenVersion });
    }
  });
  afterAll(async () => {
    delete process.env.DRIVER_OTP_RATE_LIMIT_PER_PHONE_10MIN;
    delete process.env.DRIVER_OTP_RATE_LIMIT_PER_PHONE_HOUR;
    await owner.platformSetting.deleteMany({ where: { key: 'usage.activeDriverRule' } });
    await app.close();
    await db.$disconnect();
    await owner.$disconnect();
  });
  beforeEach(() => app.get(ActiveDriverMeter).reset());

  const ent = () => app.get(EntitlementService);
  const as = (role: string) => ({
    get: (p: string) => http().get(p).set('Authorization', `Bearer ${staff[role]!}`),
    post: (p: string, b: object) =>
      http().post(p).set('Authorization', `Bearer ${staff[role]!}`).send(b),
  });

  async function company(name: string, status: 'ACTIVE' | 'TRIALING' = 'ACTIVE') {
    const t = await db.$transaction(async (tx) => {
      const t = await tx.tenant.create({ data: { name, planCode: 'std', status } });
      await ensureSubscription(tx, t.id);
      return t;
    });
    await owner.subscription.update({
      where: { tenantId: t.id },
      data: { status: status === 'ACTIVE' ? 'active' : 'trialing' },
    });
    ent().invalidate(t.id);
    return t;
  }
  let dseq = 0;
  async function driver(tenantId: string, phone = newPhone()) {
    return db.driver.create({
      data: {
        tenantId,
        code: `DRV-${++dseq}`,
        name: `คนขับ ${dseq}`,
        phone,
        phoneNorm: phone,
        employmentType: 'EMPLOYEE_SALARIED',
      },
    });
  }
  const addOnId = async () =>
    encodeId('addOn', (await db.addOn.findUniqueOrThrow({ where: { code: 'driver_app' } })).id);
  const idle = () => app.get(DriverAuthService).idle();
  /** ขอรหัส → คืนรหัสล่าสุดที่ส่งถึงเบอร์นี้ (ไม่มี SMS = null — เช่น บริษัทไม่มี add-on) */
  async function requestOtp(phone: string): Promise<string | null> {
    const before = sent.length;
    await http().post('/v1/oauth/otp').set('X-Forwarded-For', nextIp()).send({ phone });
    await idle();
    return sent.slice(before).find((m) => m.to === e164(phone))?.code ?? null;
  }
  async function verify(phone: string, code: string, dv = device()) {
    const r = await http().post('/v1/oauth/token').set('X-Forwarded-For', nextIp()).send({
      grant_type: 'otp',
      phone,
      otp: code,
      deviceId: dv.installationId,
      platform: dv.platform,
      model: dv.model,
      osVersion: dv.osVersion,
      appVersion: dv.appVersion,
    });
    await idle();
    return { r, dv };
  }
  async function login(phone: string) {
    const code = await requestOtp(phone);
    expect(code, `ไม่มี SMS ถึง ${phone}`).toBeTruthy();
    return verify(phone, code!);
  }
  const refresh = (refreshToken: string, deviceId: string) =>
    http().post('/v1/oauth/token').send({ grant_type: 'refresh_token', refreshToken, deviceId });
  const today = (token: string) =>
    http().get('/v1/driver/today').set('Authorization', `Bearer ${token}`);
  const flush = (token: string) =>
    http().post('/v1/driver/test-queue-flush').set('Authorization', `Bearer ${token}`).send({});
  const rows = (tenantId: string, period = NOW_PERIOD()) =>
    owner.activeDriverUsage.findMany({
      where: { tenantId, period },
      orderBy: { createdAt: 'asc' },
    });

  it('ตารางกรณี: 0 / 1 / n คนขับ · คนเดียวหลายเครื่อง = 1 · ข้ามเดือน (เวลาไทย) · sandbox ไม่นับ', async () => {
    const t = await company('นับคนขับ ขนส่ง');
    const [d1, d2, d3] = [await driver(t.id), await driver(t.id), await driver(t.id)];
    expect(await readActiveDrivers(db, t.id, '2026-11')).toMatchObject({
      count: 0,
      trial: 0,
      items: [],
    });
    const rec = (driverId: string, at: string, deviceId: string | null = null) =>
      recordActiveDriver(db, {
        tenantId: t.id,
        driverId,
        deviceId,
        rule: 'app_sync',
        at: new Date(at),
      });
    expect(await rec(d1.id, '2026-11-03T08:00:00+07:00', randomUUID())).toBe('billable');
    expect((await readActiveDrivers(db, t.id, '2026-11')).count).toBe(1);
    // เครื่องที่ 2 ของคนเดิม + ซ้ำในเดือน = ยัง 1 แถว (เครื่องแรกที่นับคงไว้)
    expect(await rec(d1.id, '2026-11-10T08:00:00+07:00', randomUUID())).toBe('billable');
    expect(await rec(d1.id, '2026-11-20T08:00:00+07:00')).toBe('billable');
    const r1 = await rows(t.id, '2026-11');
    expect(r1).toHaveLength(1);
    expect(r1[0]!.firstCountedAt.toISOString()).toBe('2026-11-03T01:00:00.000Z');
    expect(r1[0]!.driverDeviceId).not.toBeNull();
    await rec(d2.id, '2026-11-15T08:00:00+07:00');
    await rec(d3.id, '2026-11-30T23:59:59+07:00'); // 30 พ.ย. 23:59 ไทย = เดือน 11
    await rec(d3.id, '2026-12-01T00:00:00+07:00'); // 1 ธ.ค. 00:00 ไทย (17:00Z 30 พ.ย.) = เดือน 12
    const nov = await readActiveDrivers(db, t.id, '2026-11');
    expect([nov.count, nov.trial, nov.items.length]).toEqual([3, 0, 3]);
    expect(nov.items.map((i) => i.driverId)).toEqual(
      [d1, d2, d3].map((d) => encodeId('driver', d.id)),
    );
    expect((await readActiveDrivers(db, t.id, '2026-12')).count).toBe(1);
    // sandbox (mode test) ไม่นับ
    const sb = await owner.tenant.create({
      data: { name: 'sandbox x', mode: 'test', liveTenantId: t.id },
    });
    expect(
      await recordActiveDriver(db, {
        tenantId: sb.id,
        driverId: d1.id,
        deviceId: null,
        rule: 'app_sync',
        at: new Date('2026-11-05T08:00:00+07:00'),
      }),
    ).toBeNull();
    expect(await owner.activeDriverUsage.count({ where: { tenantId: sb.id } })).toBe(0);
  });

  it('trial นับแต่ไม่คิด · ใช้ในช่วงทดลองแล้วเปลี่ยนเป็นจ่ายเงินกลางเดือนแล้วใช้อีก = คิดเงิน · ปิดยอดแล้วไม่เพิ่มแถว', async () => {
    const t = await company('ทดลอง ขนส่ง', 'TRIALING');
    const [d1, d2] = [await driver(t.id), await driver(t.id)];
    const rec = (driverId: string, at: string) =>
      recordActiveDriver(db, {
        tenantId: t.id,
        driverId,
        deviceId: null,
        rule: 'app_sync',
        at: new Date(at),
      });
    expect(await rec(d1.id, '2026-10-05T08:00:00+07:00')).toBe('trial');
    expect(await rec(d2.id, '2026-10-06T08:00:00+07:00')).toBe('trial');
    expect(await readActiveDrivers(db, t.id, '2026-10')).toMatchObject({ count: 0, trial: 2 });
    await owner.tenant.update({ where: { id: t.id }, data: { status: 'ACTIVE' } });
    expect(await rec(d1.id, '2026-10-20T08:00:00+07:00')).toBe('billable');
    const oct = await readActiveDrivers(db, t.id, '2026-10');
    expect([oct.count, oct.trial]).toEqual([1, 1]);
    const r = (await rows(t.id, '2026-10')).find((x) => x.driverId === d1.id)!;
    expect(r.firstCountedAt.toISOString()).toBe('2026-10-05T01:00:00.000Z');
    expect(r.billableAt?.toISOString()).toBe('2026-10-20T01:00:00.000Z');
    // ปิดยอด → usage_record drivers.active (ค่า = ที่คิดเงิน, detail.trial) · หลังปิดยอดไม่เพิ่มแถวในเดือนนั้น
    await app
      .get(UsageFinalizeService)
      .finalize(t.id, '2026-10', new Date('2026-11-01T03:00:00+07:00'));
    const fin = await owner.usageRecord.findUniqueOrThrow({
      where: {
        tenantId_metric_period: {
          tenantId: t.id,
          metric: ACTIVE_DRIVERS_METRIC,
          period: '2026-10',
        },
      },
    });
    expect([Number(fin.value), fin.status, fin.detail]).toEqual([
      1,
      'finalized',
      { trial: 1, rule: 'app_sync', byRule: { app_sync: 1 } },
    ]);
    expect(await rec(d2.id, '2026-10-31T08:00:00+07:00')).toBe('trial'); // แถวเดิม (ช่วงทดลอง) ไม่เปลี่ยน
    const d3 = await driver(t.id);
    expect(await rec(d3.id, '2026-10-31T09:00:00+07:00')).toBeNull();
    expect(await readActiveDrivers(db, t.id, '2026-10')).toMatchObject({
      status: 'finalized',
      count: 1,
      trial: 1,
    });
  });

  it('isolation: role แอปเห็นเฉพาะแถวของบริษัทตัวเอง และเขียน/ลบไม่ได้', async () => {
    const a = await company('แยก A');
    const b = await company('แยก B');
    const da = await driver(a.id);
    await recordActiveDriver(db, {
      tenantId: a.id,
      driverId: da.id,
      deviceId: null,
      rule: 'app_sync',
      at: new Date(),
    });
    const dbs = app.get(DbService);
    expect(await dbs.withTenant(b.id, (tx) => tx.activeDriverUsage.count())).toBe(0);
    expect(await dbs.withTenant(a.id, (tx) => tx.activeDriverUsage.count())).toBe(1);
    await expect(
      dbs.withTenant(a.id, (tx) => tx.activeDriverUsage.deleteMany({ where: { tenantId: a.id } })),
    ).rejects.toThrow();
    await expect(
      dbs.withTenant(b.id, (tx) =>
        tx.activeDriverUsage.create({
          data: {
            tenantId: b.id,
            period: '2026-11',
            driverId: da.id,
            rule: 'app_sync',
            firstCountedAt: new Date(),
          },
        }),
      ),
    ).rejects.toThrow();
    // ลูกค้า B ดู usage ของตัวเอง = 0 (ไม่เห็นคนขับของ A)
    const m = await http()
      .get('/v1/usage/metrics')
      .set('Authorization', `Bearer ${await tokenFor(b.id)}`)
      .expect(200);
    expect(m.body.activeDrivers).toBe(0);
  });

  it('Console: add-on Driver app แบบนับตามการใช้จริง (จำนวน = 1 · เปิดซ้ำ 409) · login + ดึงงาน → นับ · แสดง usage/ประมาณการ/CSV', async () => {
    const t = await company('แอปคนขับ ขนส่ง');
    const key = encodeId('tenant', t.id);
    const cat = (await as('BILLING').get('/v1/platform/add-ons').expect(200)).body as {
      code: string;
      billing: string;
      meter: string | null;
      price: string;
      unit: string;
    }[];
    expect(cat.find((a) => a.code === 'driver_app')).toMatchObject({
      billing: 'metered',
      meter: 'drivers.active',
      price: '80.00',
      unit: 'ต่อคนขับ active / เดือน',
    });
    const aid = await addOnId();
    const bad = await as('BILLING')
      .post(`/v1/platform/tenants/${key}/add-ons`, { addOnId: aid, quantity: 3, reason: R })
      .expect(422);
    expect(bad.body.errors[0]).toMatchObject({ field: 'quantity', code: 'max' });
    await as('BILLING')
      .post(`/v1/platform/tenants/${key}/add-ons`, { addOnId: aid, reason: R })
      .expect(201);
    const dup = await as('BILLING')
      .post(`/v1/platform/tenants/${key}/add-ons`, { addOnId: aid, reason: R })
      .expect(409);
    expect(dup.body.code).toBe('duplicate');

    // ไม่มีคนขับใช้ = 0 บาท
    const list0 = (await as('BILLING').get(`/v1/platform/tenants/${key}/add-ons`).expect(200)).body;
    expect(list0[0]).toMatchObject({
      billing: 'metered',
      quantity: 1,
      meteredUnits: 0,
      amount: '0.00',
    });

    const phone = newPhone();
    const d = await driver(t.id, phone);
    const a = await login(phone);
    expect(a.r.status, JSON.stringify(a.r.body)).toBe(200);
    // กติกาเริ่มต้น app_sync: login อย่างเดียวยังไม่นับ
    expect(await rows(t.id)).toHaveLength(0);
    await today(a.r.body.accessToken).expect(200);
    // เครื่องที่ 2 ของคนเดิม + ดึงงานซ้ำ = ยัง 1
    const b = await driverTokenFor(db, t.id, d.id, { grantApp: false });
    await today(b.token).expect(200);
    await today(a.r.body.accessToken).expect(200);
    const r = await rows(t.id);
    expect(r.map((x) => [x.driverId, x.rule, !!x.billableAt])).toEqual([[d.id, 'app_sync', true]]);

    const cust = await http()
      .get('/v1/usage/metrics')
      .set('Authorization', `Bearer ${await tokenFor(t.id)}`)
      .expect(200);
    expect([cust.body.activeDrivers, cust.body.activeDriversTrial]).toEqual([1, 0]);
    const bill = await http()
      .get('/v1/billing/summary')
      .set('Authorization', `Bearer ${await tokenFor(t.id)}`)
      .expect(200);
    expect(bill.body.usage).toMatchObject({ driverAppEnabled: true, activeDrivers: 1 });
    const con = await as('BILLING').get(`/v1/platform/tenants/${key}/usage/metrics`).expect(200);
    expect([con.body.activeDrivers, con.body.activeDriverRule]).toEqual([1, 'app_sync']);
    expect(cust.body.activeDriverRule).toBeNull(); // ค่าตั้งแพลตฟอร์ม — Console เท่านั้น
    const list1 = (await as('BILLING').get(`/v1/platform/tenants/${key}/add-ons`).expect(200)).body;
    expect(list1[0]).toMatchObject({ meteredUnits: 1, amount: '80.00' });

    const est = await as('BILLING')
      .get(`/v1/platform/billing/estimates?period=${NOW_PERIOD()}`)
      .expect(200);
    const row = est.body.data.find((x: { tenantId: string }) => x.tenantId === key);
    expect(row).toMatchObject({ activeDrivers: 1, addons: '80.00' });
    const csv = await as('BILLING')
      .get(`/v1/platform/billing/usage-export?period=${NOW_PERIOD()}`)
      .buffer(true)
      .parse((res, cb) => {
        let s = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => (s += c));
        res.on('end', () => cb(null, s));
      })
      .expect(200);
    const lines = (csv.body as string).replace(/^﻿/, '').trim().split('\r\n');
    expect(lines[0]).toBe(BILLING_USAGE_CSV_HEADER.join(','));
    const mine = lines.find((l) => l.startsWith(key))!.split(',');
    expect(mine[BILLING_USAGE_CSV_HEADER.indexOf('คนขับ active (Driver app)')]).toBe('1');
    expect(mine[BILLING_USAGE_CSV_HEADER.indexOf('Add-on')]).toBe('80.00');

    // กติกา app_login: ต่ออายุ token = นับ (คนขับคนที่ 2 ไม่เคยดึงงาน)
    await owner.platformSetting.upsert({
      where: { key: 'usage.activeDriverRule' },
      create: { key: 'usage.activeDriverRule', value: 'app_login' },
      update: { value: 'app_login' },
    });
    app.get(ActiveDriverMeter).reset(); // ค่าตั้งถูก cache 60 วิ
    try {
      const p2 = newPhone();
      const d2 = await driver(t.id, p2);
      await owner.platformSetting.update({
        where: { key: 'usage.activeDriverRule' },
        data: { value: 'app_sync' },
      });
      app.get(ActiveDriverMeter).reset();
      const l2 = await login(p2);
      expect((await rows(t.id)).map((x) => x.driverId)).not.toContain(d2.id);
      await owner.platformSetting.update({
        where: { key: 'usage.activeDriverRule' },
        data: { value: 'app_login' },
      });
      app.get(ActiveDriverMeter).reset();
      const rf = await refresh(l2.r.body.refreshToken, l2.dv.installationId);
      expect(rf.status, JSON.stringify(rf.body)).toBe(200);
      const x = (await rows(t.id)).find((y) => y.driverId === d2.id);
      expect(x?.rule).toBe('app_login');
    } finally {
      await owner.platformSetting.deleteMany({ where: { key: 'usage.activeDriverRule' } });
      app.get(ActiveDriverMeter).reset();
    }
  });

  it('ปิด add-on กลางเดือน → OTP ใหม่ไม่ได้ (driver_app_not_enabled) · เครื่องเดิมต่ออายุได้และส่งคิวค้างได้ใน 72 ชม. · route อื่นไม่ได้ · เดือนนั้นยังคิดตามคนขับที่นับได้', async () => {
    const t = await company('ปิดแอปกลางเดือน ขนส่ง');
    const key = encodeId('tenant', t.id);
    const aid = await addOnId();
    const added = await as('BILLING')
      .post(`/v1/platform/tenants/${key}/add-ons`, { addOnId: aid, reason: R })
      .expect(201);
    const phone = newPhone();
    await driver(t.id, phone);
    const a = await login(phone);
    expect(a.r.status).toBe(200);
    await today(a.r.body.accessToken).expect(200);
    await flush(a.r.body.accessToken).expect(200);
    // ขอรหัสไว้ก่อนปิด (เครื่องใหม่กำลัง login พอดี) — เลื่อนเวลาส่งล่าสุดให้พ้นช่วงห้ามส่งซ้ำ
    await owner.driverOtp.updateMany({ data: { otpSentAt: new Date(Date.now() - 3_600_000) } });
    const pending = await requestOtp(phone);
    expect(pending).toBeTruthy();

    await as('BILLING')
      .post(`/v1/platform/tenants/${key}/add-ons/${added.body.id}/end`, { reason: R })
      .expect(200);
    ent().invalidate(t.id);

    // login ใหม่ (OTP) ไม่ได้: รหัสที่ขอไว้ก่อนปิด → driver_app_not_enabled · ขอรหัสใหม่ = ไม่ส่ง SMS (กันไล่หาเบอร์ — P2-ST2-T01)
    const again = await verify(phone, pending!);
    expect([again.r.status, again.r.body.code]).toEqual([403, 'driver_app_not_enabled']);
    await owner.driverOtp.updateMany({ data: { otpSentAt: new Date(Date.now() - 3_600_000) } });
    expect(await requestOtp(phone)).toBeNull();
    // token เดิม: งานวันนี้ไม่ได้ · ส่งคิวค้างได้
    expect((await today(a.r.body.accessToken)).body.code).toBe('driver_app_not_enabled');
    await flush(a.r.body.accessToken).expect(200);
    // ต่ออายุได้ (ช่วงผ่อนผัน) → token ใหม่ส่งคิวได้ แต่ดึงงานไม่ได้
    const rf = await refresh(a.r.body.refreshToken, a.dv.installationId);
    expect(rf.status, JSON.stringify(rf.body)).toBe(200);
    await flush(rf.body.accessToken).expect(200);
    expect((await today(rf.body.accessToken)).status).toBe(403);

    // ประมาณการเดือนนี้ยังคิดคนขับที่นับได้ (add-on มีผลบางช่วงของเดือน)
    const est = await as('BILLING')
      .get(`/v1/platform/billing/estimates?period=${NOW_PERIOD()}`)
      .expect(200);
    const row = est.body.data.find((x: { tenantId: string }) => x.tenantId === key);
    expect(row).toMatchObject({ activeDrivers: 1, addons: '80.00' });

    // พ้น 72 ชม. หลังสิ้นสุด → ต่ออายุไม่ได้ · ส่งคิวไม่ได้
    const past = new Date(Date.now() - DRIVER_QUEUE_GRACE_MS - 60_000);
    await owner.subscriptionAddOn.updateMany({
      where: { tenantId: t.id },
      data: { startAt: new Date(past.getTime() - 86_400_000), endAt: past },
    });
    await owner.driverDevice.updateMany({
      where: { tenantId: t.id },
      data: { createdAt: new Date(past.getTime() - 3_600_000) },
    });
    const late = await refresh(rf.body.refreshToken, a.dv.installationId);
    expect([late.status, late.body.code]).toEqual([403, 'driver_app_not_enabled']);
    expect((await flush(rf.body.accessToken)).body.code).toBe('driver_app_not_enabled');

    // เครื่องที่จำไว้หลัง add-on สิ้นสุด (ไม่ควรเกิด — login ถูกปิด) ไม่ได้ช่วงผ่อนผัน
    await owner.subscriptionAddOn.updateMany({
      where: { tenantId: t.id },
      data: { endAt: new Date(Date.now() - 60_000) },
    });
    await owner.driverDevice.updateMany({
      where: { tenantId: t.id },
      data: { createdAt: new Date() },
    });
    expect((await flush(rf.body.accessToken)).body.code).toBe('driver_app_not_enabled');
  });

  it('review B1: ปิดแล้วเปิดใหม่ในเดือนเดียวกัน = คิดครั้งเดียว (ราคาแถวล่าสุด) ทั้งประมาณการ / CSV / MRR · แถวเก่าไม่มียอด', async () => {
    const t = await company('เปิดปิดเปิด ขนส่ง');
    const key = encodeId('tenant', t.id);
    const aid = await addOnId();
    const first = await as('BILLING')
      .post(`/v1/platform/tenants/${key}/add-ons`, { addOnId: aid, reason: R })
      .expect(201);
    await as('BILLING')
      .post(`/v1/platform/tenants/${key}/add-ons/${first.body.id}/end`, { reason: R })
      .expect(200);
    await as('BILLING')
      .post(`/v1/platform/tenants/${key}/add-ons`, { addOnId: aid, reason: R })
      .expect(201);
    ent().invalidate(t.id);
    const [d1, d2] = [await driver(t.id), await driver(t.id)];
    for (const d of [d1, d2])
      await recordActiveDriver(db, {
        tenantId: t.id,
        driverId: d.id,
        deviceId: null,
        rule: 'app_sync',
        at: new Date(),
      });
    expect(await owner.subscriptionAddOn.count({ where: { tenantId: t.id } })).toBe(2);
    const est = await as('BILLING')
      .get(`/v1/platform/billing/estimates?period=${NOW_PERIOD()}`)
      .expect(200);
    const row = est.body.data.find((x: { tenantId: string }) => x.tenantId === key);
    expect(row).toMatchObject({ activeDrivers: 2, addons: '160.00' });
    const csv = await as('BILLING')
      .get(`/v1/platform/billing/usage-export?period=${NOW_PERIOD()}`)
      .buffer(true)
      .parse((res, cb) => {
        let s = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => (s += c));
        res.on('end', () => cb(null, s));
      })
      .expect(200);
    const mine = (csv.body as string)
      .split('\r\n')
      .find((l) => l.startsWith(key))!
      .split(',');
    expect(mine[BILLING_USAGE_CSV_HEADER.indexOf('Add-on')]).toBe('160.00');
    expect(mine[BILLING_USAGE_CSV_HEADER.length - 1]).toBe('2'); // คอลัมน์ใหม่อยู่ท้าย
    const detail = await as('BILLING').get(`/v1/platform/tenants/${key}`).expect(200);
    expect(detail.body.mrr).toBe(row.subtotal);
    const list = (await as('BILLING').get(`/v1/platform/tenants/${key}/add-ons`).expect(200))
      .body as { id: string; amount: string | null; meteredUnits: number | null }[];
    const old = list.find((a) => a.id === first.body.id)!;
    const cur = list.find((a) => a.id !== first.body.id)!;
    expect([old.amount, old.meteredUnits]).toEqual([null, null]);
    expect([cur.amount, cur.meteredUnits]).toEqual(['160.00', 2]);
    // นิยามกลาง: เงื่อนไขฐาน (meteredWhere) = ในหน่วยความจำ (isMeteredInMonth) ทุกเดือนรอบ ๆ
    const all = await owner.subscriptionAddOn.findMany({ where: { billing: 'metered' } });
    for (const p of ['2026-10', '2026-11', '2026-12', '2027-01', NOW_PERIOD()]) {
      const viaDb = await owner.subscriptionAddOn.findMany({
        where: meteredWhere(p),
        select: { id: true },
      });
      expect(viaDb.map((r) => r.id).sort(), p).toEqual(
        all
          .filter((r) => isMeteredInMonth(r, p))
          .map((r) => r.id)
          .sort(),
      );
    }
  });

  it('review M1: คำขอที่ผ่านด้วยช่วงผ่อนผันไม่นับคนขับ active', async () => {
    const t = await company('ผ่อนผันไม่นับ ขนส่ง');
    const d = await driver(t.id);
    const meter = app.get(ActiveDriverMeter);
    const base = {
      requestId: randomUUID(),
      tenantId: t.id,
      actorId: `driver:${d.id}`,
      locale: 'th',
    } as Parameters<typeof requestContext.run>[0];
    await requestContext.run({ ...base, driverQueueGrace: true }, () =>
      meter.record({ tenantId: t.id, driverId: d.id, deviceRowId: null }, 'app_sync'),
    );
    expect(await rows(t.id)).toHaveLength(0);
    await requestContext.run(base, () =>
      meter.record({ tenantId: t.id, driverId: d.id, deviceRowId: null }, 'app_sync'),
    );
    expect(await rows(t.id)).toHaveLength(1);
  });

  it('ไม่เคยมี add-on → login ไม่ได้ (driver_app_not_enabled) และไม่นับ', async () => {
    const t = await company('ไม่มีแอป ขนส่ง');
    const phone = newPhone();
    const d = await driver(t.id, phone);
    expect(await requestOtp(phone)).toBeNull(); // ไม่ส่ง SMS
    // token ที่ออกไว้ก่อน (เช่น add-on ถูกถอดโดย override) → ทุกคำขอ driver_app_not_enabled และไม่นับ
    const tk = await driverTokenFor(db, t.id, d.id, { grantApp: false });
    expect((await today(tk.token)).body.code).toBe('driver_app_not_enabled');
    expect((await flush(tk.token)).body.code).toBe('driver_app_not_enabled');
    expect(await rows(t.id)).toHaveLength(0);
  });
});
