import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signPlatformToken } from '../src/auth/tokens';
import { Clock } from '../src/common/clock';
import { encodeId, tryDecodeId } from '../src/common/ids';
import { EntitlementService } from '../src/modules/entitlements/entitlement.service';
import { ensureSubscription } from '../src/modules/entitlements/subscription';
import { ACTIVE_VEHICLES_METRIC } from '../src/modules/usage/active-vehicles';
import { billingEstimates } from '../src/platform/platform-billing.controller';
import { bootApp, platform, truncateAll } from './helpers';

/**
 * P1-ST4-T04 Add-on และคูปอง (spec/01 §10.5 PLT-110/111 · docs/02 §3.1 · plan/13)
 * เกณฑ์ตรวจรับ: add-on connector ใส่ให้ tenant → entitlement connector บัญชี (feature `conn_acct` — P1-ST5-T06 migration 0216) +1 ·
 * คูปอง 25% โดย sales (BILLING) → รออนุมัติ owner (SUPER_ADMIN)
 */
describe('Add-on และคูปอง (P1-ST4-T04)', () => {
  let app: NestExpressApplication;
  const db = platform();
  const owner = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
  const NOW = new Date('2026-11-20T10:00:00+07:00');
  const PERIOD = '2026-11';
  const staff: Record<string, string> = {};
  const staffId: Record<string, string> = {};
  const srv = () => app.getHttpServer();
  const as = (role: string, ifMatch?: number) => {
    const h = (r: request.Test) => {
      r.set('Authorization', `Bearer ${staff[role]!}`);
      if (ifMatch !== undefined) r.set('If-Match', `"${ifMatch}"`);
      return r;
    };
    return {
      get: (p: string) => h(request(srv()).get(p)),
      post: (p: string, b: object) => h(request(srv()).post(p)).send(b),
      patch: (p: string, b: object) => h(request(srv()).patch(p)).send(b),
    };
  };
  const R = 'เหตุผลทดสอบ add-on และคูปอง';
  const ent = () => app.get(EntitlementService);

  async function tenant(name: string, planCode: string, cycle: 'monthly' | 'annual' = 'monthly') {
    const t = await db.$transaction(async (tx) => {
      const t = await tx.tenant.create({ data: { name, planCode, status: 'ACTIVE' } });
      await ensureSubscription(tx, t.id);
      return t;
    });
    await owner.subscription.update({
      where: { tenantId: t.id },
      data: {
        status: 'active',
        billingCycle: cycle,
        committedVehicles: cycle === 'annual' ? 10 : null,
        currentPeriodStart: new Date('2026-11-01T00:00:00+07:00'),
        currentPeriodEnd: new Date('2026-12-01T00:00:00+07:00'),
      },
    });
    ent().invalidate(t.id);
    return { id: t.id, key: encodeId('tenant', t.id) };
  }
  const estimate = async (tenantId: string) => (await billingEstimates(db, PERIOD, tenantId))[0]!;
  let connAddOn: string;
  let setupAddOn: string;

  beforeAll(async () => {
    await truncateAll();
    await owner.addOn.deleteMany({ where: { code: { startsWith: 't_' } } });
    app = await bootApp();
    app.get(Clock).set(NOW);
    for (const role of ['SUPER_ADMIN', 'SUPPORT', 'BILLING'] as const) {
      const p = await db.platformUser.create({
        data: {
          email: `${role.toLowerCase()}-${randomUUID().slice(0, 6)}@innovera.test`,
          name: `ทีม ${role}`,
          role,
          passwordHash: 'x',
          totpSecret: 'x',
        },
      });
      staffId[role] = p.id;
      staff[role] = await signPlatformToken({ sub: p.id, role, tv: p.tokenVersion });
    }
    const list = (await as('SUPPORT').get('/v1/platform/add-ons').expect(200)).body as {
      id: string;
      code: string;
    }[];
    connAddOn = list.find((a) => a.code === 'accounting_connector')!.id;
    setupAddOn = list.find((a) => a.code === 'accounting_connector_setup')!.id;
  });
  afterAll(async () => {
    await owner.subscriptionAddOn.deleteMany({});
    await owner.addOn.deleteMany({ where: { code: { startsWith: 't_' } } });
    await owner.addOn.updateMany({
      where: { code: 'accounting_connector' },
      data: { price: '2000.00' },
    });
    app.get(Clock).set(null);
    await app.close();
    await db.$disconnect();
    await owner.$disconnect();
  });

  it('แคตตาล็อกตั้งต้นตาม docs/02 §3.1 (ราคาเป็นข้อมูล) · ทุก role ดูได้ · เพิ่ม/แก้ = owner เท่านั้น', async () => {
    const list = (await as('BILLING').get('/v1/platform/add-ons').expect(200)).body;
    expect(list).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'accounting_connector',
          price: '2000.00',
          billing: 'monthly',
          featureKey: 'conn_acct', // P1-ST5-T06 migration 0216 (docs/02 §3.1)
          planCodes: ['std', 'biz', 'ent'],
        }),
        expect.objectContaining({
          code: 'accounting_connector_setup',
          price: '5000.00',
          billing: 'one_time',
          featureKey: null,
        }),
      ]),
    );
    const body = {
      code: 't_sms',
      nameTh: 'SMS แจ้งลูกค้าเกินโควตา',
      unit: 'ต่อ 1,000 ข้อความ',
      billing: 'monthly',
      price: '350',
      reason: R,
    };
    await as('BILLING').post('/v1/platform/add-ons', body).expect(403);
    await as('SUPPORT').post('/v1/platform/add-ons', body).expect(403);
    const c = await as('SUPER_ADMIN').post('/v1/platform/add-ons', body).expect(201);
    expect(c.body).toMatchObject({ code: 't_sms', price: '350.00', tenantsUsing: 0 });
    await as('SUPER_ADMIN').post('/v1/platform/add-ons', body).expect(409);
    await as('SUPER_ADMIN')
      .post('/v1/platform/add-ons', { ...body, code: 't_basic', featureKey: 'nope' })
      .expect(422);
  });

  it('เกณฑ์ตรวจรับ: add-on connector ให้ tenant → `conn_acct` +1 ทันที · ยกเลิก → กลับเท่าเดิม · ราคา snapshot', async () => {
    const t = await tenant('บริษัท ต่อบัญชี จำกัด', 'std');
    // P1-ST5-T06 (migration 0216 — docs/02 §3.1): connector โปรแกรมบัญชีไม่รวมในแพ็กเกจ = ซื้อเพิ่ม (Growth ขึ้นไป)
    expect((await ent().resolve(t.id)).conn_acct).toEqual({ enabled: false, limit: null });
    await as('SUPPORT')
      .post(`/v1/platform/tenants/${t.key}/add-ons`, { addOnId: connAddOn, reason: R })
      .expect(403);
    const r = await as('BILLING')
      .post(`/v1/platform/tenants/${t.key}/add-ons`, { addOnId: connAddOn, reason: R })
      .expect(201);
    expect(r.body).toMatchObject({
      code: 'accounting_connector',
      priceSnapshot: '2000.00',
      active: true,
    });
    expect((await ent().resolve(t.id)).conn_acct).toEqual({ enabled: true, limit: 1 });
    // usage metric `connectors.accounting` อ่าน limit จาก entitlement `conn` (P1-ST1-T07)
    const audit = await db.auditLog.findFirstOrThrow({
      where: { tenantId: t.id, action: 'platform.addon_added' },
    });
    expect(audit).toMatchObject({ actorId: `platform:${staffId.BILLING}`, reason: R });
    // ซ้ำขณะที่ยังมีผล → 409
    await as('BILLING')
      .post(`/v1/platform/tenants/${t.key}/add-ons`, { addOnId: connAddOn, reason: R })
      .expect(409);
    // แก้ราคาแคตตาล็อก → ของเดิมคง priceSnapshot (PLT-111) + audit addon.price_changed
    await as('SUPER_ADMIN')
      .patch(`/v1/platform/add-ons/${connAddOn}`, { price: '2500', reason: R })
      .expect(200);
    const pa = await db.platformAuditLog.findFirstOrThrow({
      where: { action: 'addon.price_changed' },
    });
    expect(pa.before).toMatchObject({ price: '2000.00' });
    expect(pa.after).toMatchObject({ price: '2500.00' });
    await as('BILLING')
      .post(`/v1/platform/tenants/${t.key}/add-ons`, { addOnId: setupAddOn, reason: R })
      .expect(201);
    const est = await estimate(t.id);
    expect(est.addons).toBe('7000.00'); // 2,000 (snapshot) + setup 5,000 ครั้งเดียวในเดือนที่ซื้อ
    const cat = (await as('SUPPORT').get('/v1/platform/add-ons').expect(200)).body as {
      code: string;
      tenantsUsing: number;
    }[];
    expect(cat.find((a) => a.code === 'accounting_connector')!.tenantsUsing).toBe(1);
    // ยกเลิก → สิทธิ์หลุดทันที
    const rows = (await as('SUPPORT').get(`/v1/platform/tenants/${t.key}/add-ons`).expect(200))
      .body as { id: string; code: string }[];
    const row = rows.find((x) => x.code === 'accounting_connector')!;
    const end = await as('BILLING')
      .post(`/v1/platform/tenants/${t.key}/add-ons/${row.id}/end`, { reason: R })
      .expect(200);
    expect(end.body).toMatchObject({ active: false, endReason: R });
    expect((await ent().resolve(t.id)).conn_acct).toEqual({ enabled: false, limit: null });
    await as('BILLING')
      .post(`/v1/platform/tenants/${t.key}/add-ons/${row.id}/end`, { reason: R })
      .expect(409);
    // ใส่ใหม่ได้ราคาใหม่
    const again = await as('SUPER_ADMIN')
      .post(`/v1/platform/tenants/${t.key}/add-ons`, { addOnId: connAddOn, quantity: 2, reason: R })
      .expect(201);
    expect(again.body).toMatchObject({ priceSnapshot: '2500.00', quantity: 2, amount: '5000.00' });
    expect((await ent().resolve(t.id)).conn_acct).toEqual({ enabled: true, limit: 2 });
  });

  it('add-on นอกแพ็กเกจที่ซื้อได้ → 422 addon_not_in_plan', async () => {
    const t = await tenant('บริษัท เริ่มต้น จำกัด', 'start');
    const r = await as('SUPER_ADMIN')
      .post(`/v1/platform/tenants/${t.key}/add-ons`, { addOnId: connAddOn, reason: R })
      .expect(422);
    expect(r.body.errors[0]).toMatchObject({ field: 'addOnId', code: 'addon_not_in_plan' });
  });

  it('เกณฑ์ตรวจรับ: คูปอง 25% โดย sales (BILLING) → รออนุมัติ owner · owner อนุมัติ → ลดก่อน VAT ใน ประมาณการ', async () => {
    await as('BILLING')
      .post('/v1/platform/coupons', {
        code: 'X25',
        kind: 'percent',
        value: '25',
        cycles: 3,
        reason: R,
      })
      .expect(403);
    const cp = await as('SUPER_ADMIN')
      .post('/v1/platform/coupons', {
        code: 'early25',
        kind: 'percent',
        value: '25',
        cycles: 3,
        maxUses: 2,
        reason: R,
      })
      .expect(201);
    expect(cp.body).toMatchObject({
      code: 'EARLY25',
      value: '25.00',
      state: 'active',
      usedCount: 0,
    });
    const t = await tenant('บริษัท คูปองใหญ่ จำกัด', 'std');
    const before = await estimate(t.id);
    const req = await as('BILLING')
      .post(`/v1/platform/tenants/${t.key}/coupons`, { code: 'EARLY25', reason: R })
      .expect(201);
    expect(req.body).toMatchObject({ status: 'pending', fromPeriod: null, code: 'EARLY25' });
    expect((await estimate(t.id)).discounts).toBe(before.discounts);
    expect(await db.auditLog.count({ where: { tenantId: t.id, action: 'coupon.applied' } })).toBe(
      0,
    );
    // ใบที่สองระหว่างรอ → 409 (PLT-111 1 ใบต่อ subscription)
    await as('SUPER_ADMIN')
      .post(`/v1/platform/tenants/${t.key}/coupons`, { code: 'EARLY25', reason: R })
      .expect(409);
    await as('BILLING')
      .post(`/v1/platform/tenants/${t.key}/coupons/${req.body.id}/approve`, { reason: R })
      .expect(403);
    const ok = await as('SUPER_ADMIN')
      .post(`/v1/platform/tenants/${t.key}/coupons/${req.body.id}/approve`, { reason: R })
      .expect(200);
    expect(ok.body).toMatchObject({
      status: 'active',
      fromPeriod: PERIOD,
      toPeriod: '2027-01',
      decidedBy: { name: 'ทีม SUPER_ADMIN' },
    });
    const est = await estimate(t.id);
    // Growth ไม่มีรถ active → ขั้นต่ำ 4,500 (baseCharge) × 25% = 1,125 ก่อน VAT
    expect(est).toMatchObject({
      minimumApplied: true,
      minimumMonthly: '4500.00',
      discounts: '1125.00',
    });
    expect(est.subtotal).toBe('3375.00');
    const applied = await db.auditLog.findFirstOrThrow({
      where: { tenantId: t.id, action: 'coupon.applied' },
    });
    expect(applied.after).toMatchObject({
      code: 'EARLY25',
      fromPeriod: PERIOD,
      toPeriod: '2027-01',
    });
    expect((await db.coupon.findUniqueOrThrow({ where: { code: 'EARLY25' } })).usedCount).toBe(1);
    // ตัดสินแล้ว → 409
    await as('SUPER_ADMIN')
      .post(`/v1/platform/tenants/${t.key}/coupons/${req.body.id}/reject`, { reason: R })
      .expect(409);
    // ยกเลิกก่อนเดือนที่ปิดยอด (ยังไม่เริ่ม — เดือนนี้ยังเปิด) → cancelled + คืนจำนวนครั้ง
    const c = await as('SUPER_ADMIN')
      .post(`/v1/platform/tenants/${t.key}/coupons/${req.body.id}/cancel`, { reason: R })
      .expect(200);
    expect(c.body.status).toBe('cancelled');
    expect((await estimate(t.id)).discounts).toBe(before.discounts);
    expect((await db.coupon.findUniqueOrThrow({ where: { code: 'EARLY25' } })).usedCount).toBe(0);
  });

  it('sales ≤ 20% มีผลทันที · คูปองจำนวนเงินโดย sales → รออนุมัติ · owner ปฏิเสธได้ · support ใช้ไม่ได้', async () => {
    await as('SUPER_ADMIN')
      .post('/v1/platform/coupons', {
        code: 'FLEET20',
        kind: 'percent',
        value: '20',
        cycles: 1,
        reason: R,
      })
      .expect(201);
    await as('SUPER_ADMIN')
      .post('/v1/platform/coupons', {
        code: 'MINUS500',
        kind: 'amount',
        value: '500',
        cycles: 2,
        reason: R,
      })
      .expect(201);
    const a = await tenant('บริษัท ส่วนลดเล็ก จำกัด', 'std');
    await as('SUPPORT')
      .post(`/v1/platform/tenants/${a.key}/coupons`, { code: 'FLEET20', reason: R })
      .expect(403);
    const r = await as('BILLING')
      .post(`/v1/platform/tenants/${a.key}/coupons`, { code: 'fleet20', reason: R })
      .expect(201);
    expect(r.body).toMatchObject({ status: 'active', fromPeriod: PERIOD, toPeriod: PERIOD });
    const b = await tenant('บริษัท ส่วนลดบาท จำกัด', 'std');
    const p = await as('BILLING')
      .post(`/v1/platform/tenants/${b.key}/coupons`, { code: 'MINUS500', reason: R })
      .expect(201);
    expect(p.body.status).toBe('pending');
    const rj = await as('SUPER_ADMIN')
      .post(`/v1/platform/tenants/${b.key}/coupons/${p.body.id}/reject`, { reason: R })
      .expect(200);
    expect(rj.body).toMatchObject({ status: 'rejected', decisionReason: R });
    // owner ใช้คูปองจำนวนเงินเอง → มีผลทันที ลด 500 ก่อน VAT
    const before = await estimate(b.id);
    await as('SUPER_ADMIN')
      .post(`/v1/platform/tenants/${b.key}/coupons`, { code: 'MINUS500', reason: R })
      .expect(201);
    const est = await estimate(b.id);
    expect(est.discounts).toBe('500.00');
    expect(before.subtotal).toBe('4500.00');
    expect(est.subtotal).toBe('4000.00');
  });

  it('คูปองหมดอายุ / ใช้ครบ / ปิดใช้ / นอกแพ็กเกจ / รายปี → 422 · หมดอายุไม่กระทบรอบที่ใช้ไปแล้ว', async () => {
    await as('SUPER_ADMIN')
      .post('/v1/platform/coupons', {
        code: 'SOON',
        kind: 'percent',
        value: '10',
        cycles: 2,
        maxUses: 1,
        expiresAt: '2026-11-25T00:00:00+07:00',
        planCodes: ['std'],
        reason: R,
      })
      .expect(201);
    const a = await tenant('บริษัท ใช้ก่อน จำกัด', 'std');
    await as('SUPER_ADMIN')
      .post(`/v1/platform/tenants/${a.key}/coupons`, { code: 'SOON', reason: R })
      .expect(201);
    const b = await tenant('บริษัท ใช้ทีหลัง จำกัด', 'std');
    const ex = await as('SUPER_ADMIN')
      .post(`/v1/platform/tenants/${b.key}/coupons`, { code: 'SOON', reason: R })
      .expect(422);
    expect(ex.body.errors[0].code).toBe('coupon_exhausted');
    const s = await tenant('บริษัท แพ็กเกจอื่น จำกัด', 'start');
    await as('SUPER_ADMIN')
      .patch(
        `/v1/platform/coupons/${encodeId('coupon', (await db.coupon.findUniqueOrThrow({ where: { code: 'SOON' } })).id)}`,
        {
          maxUses: 5,
          reason: R,
        },
      )
      .expect(200);
    const np = await as('SUPER_ADMIN')
      .post(`/v1/platform/tenants/${s.key}/coupons`, { code: 'SOON', reason: R })
      .expect(422);
    expect(np.body.errors[0].code).toBe('coupon_not_in_plan');
    const y = await tenant('บริษัท รายปี จำกัด', 'std', 'annual');
    const an = await as('SUPER_ADMIN')
      .post(`/v1/platform/tenants/${y.key}/coupons`, { code: 'SOON', reason: R })
      .expect(422);
    expect(an.body.errors[0].code).toBe('annual_cycle');
    const nf = await as('SUPER_ADMIN')
      .post(`/v1/platform/tenants/${b.key}/coupons`, { code: 'NOPE', reason: R })
      .expect(422);
    expect(nf.body.errors[0].code).toBe('coupon_invalid');
    // เลยวันหมดอายุ → ใช้ใหม่ไม่ได้ · ลูกค้าที่ใช้แล้วยังได้ส่วนลดครบรอบ
    app.get(Clock).set(new Date('2026-12-02T10:00:00+07:00'));
    try {
      const e = await as('SUPER_ADMIN')
        .post(`/v1/platform/tenants/${b.key}/coupons`, { code: 'SOON', reason: R })
        .expect(422);
      expect(e.body.errors[0].code).toBe('coupon_expired');
      const list = (await as('SUPPORT').get('/v1/platform/coupons').expect(200)).body as {
        code: string;
        state: string;
      }[];
      expect(list.find((c) => c.code === 'SOON')!.state).toBe('expired');
      const dec = (await billingEstimates(db, '2026-12', a.id))[0]!;
      expect(Number(dec.discounts)).toBeGreaterThan(0);
    } finally {
      app.get(Clock).set(NOW);
    }
    // ปิดใช้ → ใช้ไม่ได้
    const id = encodeId(
      'coupon',
      (await db.coupon.findUniqueOrThrow({ where: { code: 'FLEET20' } })).id,
    );
    await as('BILLING').post(`/v1/platform/coupons/${id}/disable`, { reason: R }).expect(403);
    await as('SUPER_ADMIN').post(`/v1/platform/coupons/${id}/disable`, { reason: R }).expect(200);
    const d = await as('SUPER_ADMIN')
      .post(`/v1/platform/tenants/${b.key}/coupons`, { code: 'FLEET20', reason: R })
      .expect(422);
    expect(d.body.errors[0].code).toBe('coupon_invalid');
  });

  it('ตารางใหม่: role แอปอ่าน add-on/ที่ซื้อ/คูปองที่ใช้ได้แต่เขียนไม่ได้ · แคตตาล็อกคูปองเข้าไม่ได้', async () => {
    const t = await tenant('บริษัท เขียนตรง จำกัด', 'std');
    const sub = await db.subscription.findUniqueOrThrow({ where: { tenantId: t.id } });
    const app2 = new PrismaClient({ datasources: { db: { url: process.env.APP_DATABASE_URL } } });
    try {
      const priv = await owner.$queryRaw<{ t: string; ins: boolean; sel: boolean }[]>`
        SELECT t, has_table_privilege('tms_app', t, 'INSERT') AS ins, has_table_privilege('tms_app', t, 'SELECT') AS sel
          FROM unnest(ARRAY['add_on', 'subscription_add_on', 'coupon', 'subscription_coupon']) AS t`;
      expect(priv).toEqual([
        { t: 'add_on', ins: false, sel: true },
        { t: 'subscription_add_on', ins: false, sel: true },
        { t: 'coupon', ins: false, sel: false },
        { t: 'subscription_coupon', ins: false, sel: true },
      ]);
      await expect(
        app2.subscriptionAddOn.create({
          data: {
            tenantId: t.id,
            subscriptionId: sub.id,
            addOnId: (await db.addOn.findFirstOrThrow()).id,
            priceSnapshot: '0',
            billing: 'monthly',
            startAt: NOW,
            period: PERIOD,
            reason: R,
            createdBy: staffId.SUPER_ADMIN!,
          },
        }),
      ).rejects.toThrow();
    } finally {
      await app2.$disconnect();
    }
  });
  const version = async (key: string) =>
    (await as('SUPPORT').get(`/v1/platform/tenants/${key}`).expect(200)).body.version as number;
  const coupon = (code: string, value: string, cycles = 1, kind = 'percent') =>
    as('SUPER_ADMIN')
      .post('/v1/platform/coupons', { code, kind, value, cycles, reason: R })
      .expect(201);

  it('ส่วนลดทีมงาน + คูปอง รวมกันไม่เกินค่าบริการรายเดือน — ไม่กินค่า add-on', async () => {
    const t = await tenant('บริษัท ลดซ้อน จำกัด', 'std');
    await as('SUPER_ADMIN')
      .post(`/v1/platform/tenants/${t.key}/add-ons`, { addOnId: connAddOn, reason: R })
      .expect(201);
    await as('SUPER_ADMIN')
      .post(`/v1/platform/tenants/${t.key}/discount`, { percent: '50', months: 1, reason: R })
      .expect(200);
    await coupon('STACK60', '60');
    await as('SUPER_ADMIN')
      .post(`/v1/platform/tenants/${t.key}/coupons`, { code: 'STACK60', reason: R })
      .expect(201);
    const est = await estimate(t.id);
    // ขั้นต่ำ 4,500 · ลด 50% (2,250) + 60% (2,700) = 4,950 → ตัดที่ 4,500 · add-on 2,500 (ราคาที่แก้ในเคสก่อน) คงอยู่
    expect(est).toMatchObject({ discounts: '4500.00' });
    expect(est.subtotal).toBe(est.addons);
    expect(Number(est.addons)).toBeGreaterThan(0);
  });

  it('add-on ครั้งเดียว: ซื้อซ้ำเดือนเดียวกัน 409 · ยกเลิกได้เฉพาะเดือนที่ซื้อ (ไม่คิดเงิน) · หลังจากนั้นคงยอดเดือนที่ซื้อ', async () => {
    const t = await tenant('บริษัท ตั้งค่าครั้งเดียว จำกัด', 'std');
    const a = await as('BILLING')
      .post(`/v1/platform/tenants/${t.key}/add-ons`, { addOnId: setupAddOn, reason: R })
      .expect(201);
    expect(a.body).toMatchObject({
      billing: 'one_time',
      active: true,
      endable: true,
      period: PERIOD,
    });
    await as('BILLING')
      .post(`/v1/platform/tenants/${t.key}/add-ons`, { addOnId: setupAddOn, reason: R })
      .expect(409);
    await as('BILLING')
      .post(`/v1/platform/tenants/${t.key}/add-ons/${a.body.id}/end`, { reason: R })
      .expect(200);
    expect((await estimate(t.id)).addons).toBe('0.00');
    const b = await as('BILLING')
      .post(`/v1/platform/tenants/${t.key}/add-ons`, { addOnId: setupAddOn, reason: R })
      .expect(201);
    app.get(Clock).set(new Date('2026-12-03T10:00:00+07:00'));
    try {
      const rows = (await as('SUPPORT').get(`/v1/platform/tenants/${t.key}/add-ons`).expect(200))
        .body as { id: string; active: boolean; endable: boolean }[];
      expect(rows.find((r) => r.id === b.body.id)).toMatchObject({ active: false, endable: false });
      await as('BILLING')
        .post(`/v1/platform/tenants/${t.key}/add-ons/${b.body.id}/end`, { reason: R })
        .expect(409);
      expect((await estimate(t.id)).addons).toBe('5000.00');
      expect((await billingEstimates(db, '2026-12', t.id))[0]!.addons).toBe('0.00');
    } finally {
      app.get(Clock).set(NOW);
    }
  });

  it('อนุมัติตรวจซ้ำ: รอบบิลรายปี 422 · ลูกค้ายกเลิก 409 · ไม่นับการใช้เมื่อล้ม', async () => {
    await coupon('RECHECK30', '30', 2);
    const t = await tenant('บริษัท ตรวจซ้ำ จำกัด', 'std');
    const p = await as('BILLING')
      .post(`/v1/platform/tenants/${t.key}/coupons`, { code: 'RECHECK30', reason: R })
      .expect(201);
    await owner.subscription.update({
      where: { tenantId: t.id },
      data: { billingCycle: 'annual', committedVehicles: 10 },
    });
    const a = await as('SUPER_ADMIN')
      .post(`/v1/platform/tenants/${t.key}/coupons/${p.body.id}/approve`, { reason: R })
      .expect(422);
    expect(a.body.errors[0].code).toBe('annual_cycle');
    await owner.subscription.update({
      where: { tenantId: t.id },
      data: { billingCycle: 'monthly', committedVehicles: null },
    });
    await owner.tenant.update({ where: { id: t.id }, data: { status: 'CANCELLED' } });
    await as('SUPER_ADMIN')
      .post(`/v1/platform/tenants/${t.key}/coupons/${p.body.id}/approve`, { reason: R })
      .expect(409);
    expect((await db.coupon.findUniqueOrThrow({ where: { code: 'RECHECK30' } })).usedCount).toBe(0);
    expect(
      (
        await db.subscriptionCoupon.findUniqueOrThrow({
          where: { id: tryDecodeId('subscriptionCoupon', p.body.id)! },
        })
      ).status,
    ).toBe('pending');
  });

  it('ผู้ขอถอนคำขอของตัวเองได้ · คนอื่นถอนไม่ได้ · ถอนแล้วขอใหม่ได้', async () => {
    await coupon('WD40', '40', 1);
    const t = await tenant('บริษัท ถอนคำขอ จำกัด', 'std');
    const p = await as('BILLING')
      .post(`/v1/platform/tenants/${t.key}/coupons`, { code: 'WD40', reason: R })
      .expect(201);
    await as('SUPPORT')
      .post(`/v1/platform/tenants/${t.key}/coupons/${p.body.id}/withdraw`, { reason: R })
      .expect(403);
    await as('SUPER_ADMIN')
      .post(`/v1/platform/tenants/${t.key}/coupons/${p.body.id}/withdraw`, { reason: R })
      .expect(403);
    const w = await as('BILLING')
      .post(`/v1/platform/tenants/${t.key}/coupons/${p.body.id}/withdraw`, { reason: R })
      .expect(200);
    expect(w.body).toMatchObject({ status: 'withdrawn', decisionReason: R, fromPeriod: null });
    expect(
      await db.platformAuditLog.count({ where: { action: 'platform.coupon_withdrawn' } }),
    ).toBe(1);
    await as('BILLING')
      .post(`/v1/platform/tenants/${t.key}/coupons`, { code: 'WD40', reason: R })
      .expect(201);
  });

  it('อนุมัติคำขอของตัวเองไม่ได้ (ผู้ขอที่ภายหลังเป็น owner) → 403', async () => {
    await coupon('SELF35', '35', 1);
    const u = await db.platformUser.create({
      data: {
        email: `self-${randomUUID().slice(0, 6)}@innovera.test`,
        name: 'ทีม เปลี่ยนบทบาท',
        role: 'BILLING',
        passwordHash: 'x',
        totpSecret: 'x',
      },
    });
    staff.SELF = await signPlatformToken({ sub: u.id, role: 'BILLING', tv: u.tokenVersion });
    const t = await tenant('บริษัท อนุมัติเอง จำกัด', 'std');
    const p = await as('SELF')
      .post(`/v1/platform/tenants/${t.key}/coupons`, { code: 'SELF35', reason: R })
      .expect(201);
    await db.platformUser.update({ where: { id: u.id }, data: { role: 'SUPER_ADMIN' } });
    staff.SELF = await signPlatformToken({ sub: u.id, role: 'SUPER_ADMIN', tv: u.tokenVersion });
    await as('SELF')
      .post(`/v1/platform/tenants/${t.key}/coupons/${p.body.id}/approve`, { reason: R })
      .expect(403);
  });

  it('ยกเลิกคูปองที่มีผลครบรอบแล้ว → ปิดเป็น ended (ไม่ 409)', async () => {
    await coupon('ONEMONTH', '10', 1);
    const t = await tenant('บริษัท ครบรอบ จำกัด', 'std');
    const r = await as('SUPER_ADMIN')
      .post(`/v1/platform/tenants/${t.key}/coupons`, { code: 'ONEMONTH', reason: R })
      .expect(201);
    app.get(Clock).set(new Date('2026-12-03T10:00:00+07:00'));
    try {
      const c = await as('SUPER_ADMIN')
        .post(`/v1/platform/tenants/${t.key}/coupons/${r.body.id}/cancel`, { reason: R })
        .expect(200);
      expect(c.body).toMatchObject({ status: 'ended', toPeriod: PERIOD });
    } finally {
      app.get(Clock).set(NOW);
    }
  });

  it('id ของแถวบริษัทอื่นใต้ path บริษัทนี้ → 404 · If-Match เก่า → 412 (ลูกค้า / add-on / คูปอง) · ปฏิเสธเพิ่ม version', async () => {
    await coupon('XTEN50', '50', 1);
    const a = await tenant('บริษัท เอ จำกัด', 'std');
    const b = await tenant('บริษัท บี จำกัด', 'std');
    const row = await as('BILLING')
      .post(`/v1/platform/tenants/${a.key}/add-ons`, { addOnId: setupAddOn, reason: R })
      .expect(201);
    const cp = await as('BILLING')
      .post(`/v1/platform/tenants/${a.key}/coupons`, { code: 'XTEN50', reason: R })
      .expect(201);
    await as('BILLING')
      .post(`/v1/platform/tenants/${b.key}/add-ons/${row.body.id}/end`, { reason: R })
      .expect(404);
    for (const act of ['approve', 'reject', 'cancel'])
      await as('SUPER_ADMIN')
        .post(`/v1/platform/tenants/${b.key}/coupons/${cp.body.id}/${act}`, { reason: R })
        .expect(404);
    await as('BILLING')
      .post(`/v1/platform/tenants/${b.key}/coupons/${cp.body.id}/withdraw`, { reason: R })
      .expect(404);
    const v = await version(a.key);
    const stale = await as('BILLING', v - 1)
      .post(`/v1/platform/tenants/${a.key}/add-ons`, { addOnId: connAddOn, reason: R })
      .expect(412);
    expect(stale.body.changedBy).toBe('ทีม BILLING');
    await as('SUPER_ADMIN', v)
      .post(`/v1/platform/tenants/${a.key}/coupons/${cp.body.id}/reject`, { reason: R })
      .expect(200);
    expect(await version(a.key)).toBe(v + 1);
    const ad = (await as('SUPPORT').get('/v1/platform/add-ons').expect(200)).body as {
      id: string;
      version: number;
    }[];
    const cur = ad.find((x) => x.id === connAddOn)!;
    await as('SUPER_ADMIN', cur.version + 5)
      .patch(`/v1/platform/add-ons/${connAddOn}`, { unit: 'ต่อตัว/เดือน', reason: R })
      .expect(412);
    const cpRow = await db.coupon.findUniqueOrThrow({ where: { code: 'XTEN50' } });
    await as('SUPER_ADMIN', cpRow.version + 5)
      .patch(`/v1/platform/coupons/${encodeId('coupon', cpRow.id)}`, { maxUses: 9, reason: R })
      .expect(412);
  });

  it('ซื้อ add-on หลังปิดยอดเดือนนี้ → เริ่มคิดเดือนถัดไป (ยอดเดือนที่ปิดไม่เปลี่ยน) · ครั้งเดียวยังยกเลิกได้', async () => {
    const t = await tenant('บริษัท ปิดยอดแล้ว จำกัด', 'std');
    await owner.usageRecord.create({
      data: {
        tenantId: t.id,
        metric: ACTIVE_VEHICLES_METRIC,
        period: PERIOD,
        status: 'finalized',
        value: '0',
        finalizedAt: NOW,
      },
    });
    const s1 = await as('BILLING')
      .post(`/v1/platform/tenants/${t.key}/add-ons`, { addOnId: setupAddOn, reason: R })
      .expect(201);
    expect(s1.body).toMatchObject({ period: '2026-12', active: true, endable: true });
    const m1 = await as('BILLING')
      .post(`/v1/platform/tenants/${t.key}/add-ons`, { addOnId: connAddOn, reason: R })
      .expect(201);
    expect(m1.body).toMatchObject({ period: '2026-12', active: true, endable: true });
    expect((await estimate(t.id)).addons).toBe('0.00');
    const dec = (await billingEstimates(db, '2026-12', t.id))[0]!;
    expect(Number(dec.addons)).toBe(5000 + Number(m1.body.amount));
    // สิทธิ์จาก add-on รายเดือนมีผลทันที
    expect((await ent().resolve(t.id)).conn_acct!.limit).toBe(1); // P1-ST5-T06 migration 0216
    await as('BILLING')
      .post(`/v1/platform/tenants/${t.key}/add-ons/${s1.body.id}/end`, { reason: R })
      .expect(200);
    expect((await billingEstimates(db, '2026-12', t.id))[0]!.addons).toBe(m1.body.amount);
  });

  it('คูปองหมดอายุ / ปิดใช้ / ใช้ครบ ระหว่างรออนุมัติ → อนุมัติ 422 · usedCount ไม่เปลี่ยน', async () => {
    const mk = async (code: string, extra: object = {}) =>
      as('SUPER_ADMIN')
        .post('/v1/platform/coupons', {
          code,
          kind: 'percent',
          value: '30',
          cycles: 1,
          reason: R,
          ...extra,
        })
        .expect(201);
    await mk('PEXP30', { expiresAt: '2026-11-22T00:00:00+07:00' });
    const dis = await mk('PDIS30');
    await mk('PMAX30', { maxUses: 1 });
    const req = async (code: string) => {
      const t = await tenant(`บริษัท รอ ${code} จำกัด`, 'std');
      const p = await as('BILLING')
        .post(`/v1/platform/tenants/${t.key}/coupons`, { code, reason: R })
        .expect(201);
      return { t, id: p.body.id as string };
    };
    const e = await req('PEXP30');
    const d = await req('PDIS30');
    const m = await req('PMAX30');
    // ใช้ครบ: owner ใช้ใบสุดท้ายกับบริษัทอื่น
    const other = await tenant('บริษัท ใช้ใบสุดท้าย จำกัด', 'std');
    await as('SUPER_ADMIN')
      .post(`/v1/platform/tenants/${other.key}/coupons`, { code: 'PMAX30', reason: R })
      .expect(201);
    await as('SUPER_ADMIN')
      .post(`/v1/platform/coupons/${dis.body.id}/disable`, { reason: R })
      .expect(200);
    const check = async (x: { t: { key: string }; id: string }, code: string, err: string) => {
      const r = await as('SUPER_ADMIN')
        .post(`/v1/platform/tenants/${x.t.key}/coupons/${x.id}/approve`, { reason: R })
        .expect(422);
      expect(r.body.errors[0].code).toBe(err);
      return (await db.coupon.findUniqueOrThrow({ where: { code } })).usedCount;
    };
    expect(await check(d, 'PDIS30', 'coupon_invalid')).toBe(0);
    expect(await check(m, 'PMAX30', 'coupon_exhausted')).toBe(1);
    app.get(Clock).set(new Date('2026-11-23T10:00:00+07:00'));
    try {
      expect(await check(e, 'PEXP30', 'coupon_expired')).toBe(0);
    } finally {
      app.get(Clock).set(NOW);
    }
  });

  it('ยกเลิกคูปองที่ครบรอบ: จดผู้ยกเลิก/เหตุผล + audit', async () => {
    const r = await db.auditLog.findFirst({
      where: { action: 'platform.coupon_cancelled', after: { path: ['finished'], equals: true } },
    });
    expect(r).toMatchObject({ reason: R });
    const row = await db.subscriptionCoupon.findFirstOrThrow({
      where: { coupon: { code: 'ONEMONTH' } },
    });
    expect(row).toMatchObject({ status: 'ended', endReason: R });
    expect(row.endedBy).toBe(staffId.SUPER_ADMIN);
  });
});
