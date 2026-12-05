import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Clock } from '../src/common/clock';
import { DbService } from '../src/db/db.service';
import { encodeId } from '../src/common/ids';
import {
  bangkokDay,
  bangkokMonthStart,
  firstPaymentPending,
  periodEndFor,
  PlanChangeService,
} from '../src/modules/billing-account/plan-change.service';
import { EntitlementService } from '../src/modules/entitlements/entitlement.service';
import { createTenantWithDefaults } from '../src/modules/tenants/bootstrap';
import { TenantLifecycleService } from '../src/modules/tenants/tenant-lifecycle.service';
import { api, bootApp, platform, tokenFor, truncateAll } from './helpers';

const bkk = (s: string) => new Date(`${s}+07:00`);

describe('รอบบิลรายเดือน (pure)', () => {
  it('ต้นเดือน/วันที่ตามเวลาไทย · สิ้นรอบ: รายเดือน = ต้นเดือนถัดไป · ทดลองใช้ = trialEndsAt · รายปี = สิ้นสัญญา', () => {
    const now = bkk('2026-11-30T23:30:00');
    expect(bangkokMonthStart(now).toISOString()).toBe(bkk('2026-11-01T00:00:00').toISOString());
    expect(bangkokDay(bkk('2026-12-01T00:10:00'))).toBe(1);
    const sub = {
      billingCycle: 'monthly',
      trialEndsAt: bkk('2026-12-10T09:00:00'),
      currentPeriodEnd: bkk('2026-09-01T00:00:00'),
    };
    expect(periodEndFor('ACTIVE', sub, now)?.toISOString()).toBe(
      bkk('2026-12-01T00:00:00').toISOString(),
    );
    expect(periodEndFor('TRIALING', sub, now)).toEqual(sub.trialEndsAt);
    expect(periodEndFor('ACTIVE', { ...sub, billingCycle: 'annual' }, now)).toEqual(
      sub.currentPeriodEnd,
    );
  });
});

/**
 * P1-ST3-T05 เปลี่ยนแพ็กเกจ/ยกเลิก (spec/01 PLT-092, 093 · plan/13)
 * เกณฑ์ตรวจรับ: อัปเกรดวันที่ 16 ของเดือน 30 วัน → dialog แสดง 15/30 ต่อแพ็กเกจ + ฟีเจอร์ใหม่ใช้ได้ทันที ·
 * ดาวน์เกรด → `nextPlanVersion` มีผลวันที่ 1
 */
describe('เปลี่ยนแพ็กเกจ/ยกเลิก — /v1/billing/plan-* · /v1/billing/cancel (P1-ST3-T05)', () => {
  let app: NestExpressApplication;
  const db = platform();
  const owner = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
  let ent: EntitlementService;
  let svc: PlanChangeService;
  let clock: Clock;
  const D16 = bkk('2026-11-16T10:00:00');
  let a: string;
  let tokA: string;

  async function vehicles(tenantId: string, own: number) {
    await owner.activeVehicleUsage.deleteMany({ where: { tenantId } });
    await owner.activeVehicleUsage.createMany({
      data: Array.from({ length: own }, (_, i) => ({
        tenantId,
        period: '2026-11',
        plateNormalized: `70${1000 + i}`,
        plate: `70-${1000 + i}`,
        subcontract: false,
        rule: 'trip_started',
        firstCountedAt: bkk('2026-11-05T10:00:00'),
      })),
    });
  }

  /** tenant active รายเดือนบนแพ็กเกจ `plan` (เวอร์ชันที่มีผล) */
  async function activeTenant(plan: string, status: 'ACTIVE' | 'TRIALING' = 'ACTIVE') {
    const id = (
      await createTenantWithDefaults(db, {
        name: `บริษัท เปลี่ยนแพ็กเกจ ${randomUUID().slice(0, 6)} จำกัด`,
        status,
      })
    ).id;
    await db.tenant.update({ where: { id }, data: { planCode: plan } });
    const v = await db.planVersion.findFirstOrThrow({
      where: { planCode: plan, status: 'published' },
      orderBy: { version: 'desc' },
    });
    await owner.subscription.update({
      where: { tenantId: id },
      data: {
        planVersionId: v.id,
        status: status === 'ACTIVE' ? 'active' : 'trialing',
        currentPeriodStart: bkk('2026-11-01T00:00:00'),
        currentPeriodEnd:
          status === 'ACTIVE' ? bkk('2026-12-01T00:00:00') : bkk('2026-11-20T09:00:00'),
        trialEndsAt: status === 'TRIALING' ? bkk('2026-11-20T09:00:00') : null,
      },
    });
    ent.invalidate(id);
    return id;
  }

  beforeAll(async () => {
    await truncateAll();
    app = await bootApp();
    clock = app.get(Clock);
    clock.set(D16);
    ent = app.get(EntitlementService);
    svc = app.get(PlanChangeService);
    a = await activeTenant('start');
    await vehicles(a, 12);
    tokA = await tokenFor(a, 'billing:read billing:write');
  });
  beforeEach(() => clock.set(D16));
  afterAll(async () => {
    clock.set(null);
    await app.close();
    await owner.$disconnect();
    await db.$disconnect();
  });

  it('dialog: อัปเกรดวันที่ 16 ของเดือน 30 วัน → 15/30 ต่อแพ็กเกจ · ดาวน์เกรด/ตกลงราคา ไม่มี proration', async () => {
    const r = await api(app, tokA).get('/v1/billing/plan-options').expect(200);
    expect(r.body).toMatchObject({
      currentPlanCode: 'start',
      status: 'active',
      trial: false,
      blockedReason: null,
      pendingPlan: null,
      billableVehicles: '12',
      retentionDays: 90,
      periodEnd: bkk('2026-12-01T00:00:00').toISOString(),
    });
    const by = Object.fromEntries(
      (r.body.plans as { code: string }[]).map((p) => [p.code, p]),
    ) as Record<string, Record<string, unknown>>;
    expect(Object.keys(by)).toEqual(['start', 'std', 'biz', 'ent']);
    expect(by.start).toMatchObject({ direction: 'current', effective: null, isFirst: true });
    expect(by.ent).toMatchObject({ direction: 'contact_sales', effective: null, proration: null });
    expect(by.std).toMatchObject({ direction: 'upgrade', effective: 'immediate' });
    const p = by.std!.proration as Record<string, Record<string, unknown> | unknown>;
    // Starter 12 × 350 = 4,200 · Growth 12 × 280 = 3,360 < ขั้นต่ำ 4,500 → 4,500
    expect(p).toMatchObject({
      period: '2026-11',
      day: 16,
      daysInMonth: 30,
      from: { planCode: 'start', days: 15, daysInMonth: 30, monthly: '4200.00', amount: '2100.00' },
      to: { planCode: 'std', days: 15, daysInMonth: 30, monthly: '4500.00', amount: '2250.00' },
      subtotal: '4350.00',
      difference: '150.00',
    });
    expect((by.std!.addedFeatures as string[]).length).toBeGreaterThan(0);
    // PLAN §11 ข้อ 2: Growth เพิ่ม Customer portal / ส่งรายงานตามเวลา (ยังไม่มีโมดูล) → ชื่ออยู่ใน addedFeaturesComingSoon ด้วย
    expect(by.std!.addedFeaturesComingSoon).toEqual(
      expect.arrayContaining(['Customer portal', 'ส่งรายงานตามเวลา (อีเมล / LINE)']),
    );
    for (const n of by.std!.addedFeaturesComingSoon as string[])
      expect(by.std!.addedFeatures).toContain(n);
  });

  it('อัปเกรดมีผลทันที: แพ็กเกจ + ฟีเจอร์ใหม่ใช้ได้ทันที + ประวัติ/audit พร้อมประมาณการ', async () => {
    expect(await ent.enabled(a, 'api')).toBe(false);
    const r = await api(app, tokA)
      .post('/v1/billing/plan-change')
      .send({ planCode: 'std' })
      .expect(200);
    expect(r.body).toMatchObject({
      kind: 'upgrade',
      planCode: 'std',
      effective: 'immediate',
      effectiveAt: D16.toISOString(),
    });
    expect(r.body.proration).toMatchObject({ from: { days: 15 }, to: { days: 15 } });
    expect((await db.tenant.findUniqueOrThrow({ where: { id: a } })).planCode).toBe('std');
    const sub = await db.subscription.findUniqueOrThrow({
      where: { tenantId: a },
      include: { planVersion: true },
    });
    expect(sub.planVersion.planCode).toBe('std');
    // ฟีเจอร์ของ Growth (Open API / connector) ใช้ได้ทันที — ไม่ต้องรอ cache หมดอายุ
    expect(await ent.enabled(a, 'api')).toBe(true);
    expect(await ent.enabled(a, 'conn')).toBe(true);
    const sum = await api(app, tokA).get('/v1/billing/summary').expect(200);
    expect(sum.body.plan.code).toBe('std');
    const ch = await db.subscriptionChange.findFirstOrThrow({
      where: { tenantId: a, kind: 'upgrade' },
    });
    expect(ch).toMatchObject({
      fromPlanCode: 'start',
      toPlanCode: 'std',
      actorType: 'tenant_user',
    });
    expect(ch.proration).toMatchObject({ subtotal: '4350.00', billableVehicles: '12' });
    const log = await db.auditLog.findFirstOrThrow({
      where: { tenantId: a, action: 'subscription.upgrade' },
    });
    expect(log).toMatchObject({ actorId: 'user-test', entityType: 'subscription' });
  });

  it('ดาวน์เกรด: dialog แสดงฟีเจอร์/โควตาที่จะเสีย + รายการเกินโควตา · ตั้ง nextPlanVersion มีผลวันที่ 1', async () => {
    await vehicles(a, 24);
    const o = await api(app, tokA).get('/v1/billing/plan-options').expect(200);
    const start = (o.body.plans as Record<string, unknown>[]).find((p) => p.code === 'start')!;
    expect(start).toMatchObject({
      direction: 'downgrade',
      effective: 'next_period',
      effectiveAt: bkk('2026-12-01T00:00:00').toISOString(),
      proration: null,
    });
    const lost = Object.fromEntries(
      (start.lostFeatures as { key: string }[]).map((x) => [x.key, x]),
    );
    expect(lost.conn).toBeUndefined(); // P1-ST5-T06 (0217) ฟีเจอร์รวม ไม่แสดง
    expect(lost.api).toMatchObject({ kind: 'removed' });
    expect(lost.veh).toMatchObject({ kind: 'limit', fromLimit: 80, toLimit: 20 });
    expect(start.overQuota).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'veh', used: 24, limit: 20, over: 4 }),
      ]),
    );

    const r = await api(app, tokA)
      .post('/v1/billing/plan-change')
      .send({ planCode: 'start' })
      .expect(200);
    expect(r.body).toMatchObject({
      kind: 'downgrade',
      effective: 'next_period',
      effectiveAt: bkk('2026-12-01T00:00:00').toISOString(),
    });
    // ยังเป็น Growth จนสิ้นรอบ
    expect((await db.tenant.findUniqueOrThrow({ where: { id: a } })).planCode).toBe('std');
    const sub = await db.subscription.findUniqueOrThrow({
      where: { tenantId: a },
      include: { nextPlanVersion: true },
    });
    expect(sub.nextPlanVersion?.planCode).toBe('start');
    const sum = await api(app, tokA).get('/v1/billing/summary').expect(200);
    expect(sum.body.pendingPlan).toMatchObject({
      code: 'start',
      name: 'Starter',
      effectiveAt: bkk('2026-12-01T00:00:00').toISOString(),
    });

    // ก่อนวันที่ 1 ไม่เปลี่ยน · ตั้งแต่ 00:00 วันที่ 1 (เวลาไทย) มีผล + เลื่อนรอบบิลเป็นเดือน ธ.ค.
    await svc.applyDue(bkk('2026-11-30T23:59:00'));
    expect((await db.tenant.findUniqueOrThrow({ where: { id: a } })).planCode).toBe('std');
    await svc.applyDue(bkk('2026-12-01T00:05:00'));
    expect((await db.tenant.findUniqueOrThrow({ where: { id: a } })).planCode).toBe('start');
    const after = await db.subscription.findUniqueOrThrow({
      where: { tenantId: a },
      include: { planVersion: true },
    });
    expect(after.planVersion.planCode).toBe('start');
    expect(after.nextPlanVersionId).toBeNull();
    expect(after.currentPeriodStart?.toISOString()).toBe(bkk('2026-12-01T00:00:00').toISOString());
    expect(after.currentPeriodEnd?.toISOString()).toBe(bkk('2027-01-01T00:00:00').toISOString());
    expect(await ent.enabled(a, 'api')).toBe(false);
    expect(
      await db.subscriptionChange.count({ where: { tenantId: a, kind: 'next_plan_applied' } }),
    ).toBe(1);
    // รันซ้ำไม่เปลี่ยนอะไร
    expect((await svc.applyDue(bkk('2026-12-01T00:15:00'))).applied).toBe(0);
  });

  it('เลือกแพ็กเกจปัจจุบันระหว่างรอดาวน์เกรด = ยกเลิกดาวน์เกรด · ไม่มีอะไรรอ → 422', async () => {
    const t = await activeTenant('biz');
    const tok = await tokenFor(t, 'billing:read billing:write');
    await api(app, tok).post('/v1/billing/plan-change').send({ planCode: 'std' }).expect(200);
    const r = await api(app, tok)
      .post('/v1/billing/plan-change')
      .send({ planCode: 'biz' })
      .expect(200);
    expect(r.body.kind).toBe('downgrade_cancelled');
    expect(
      (await db.subscription.findUniqueOrThrow({ where: { tenantId: t } })).nextPlanVersionId,
    ).toBeNull();
    const again = await api(app, tok)
      .post('/v1/billing/plan-change')
      .send({ planCode: 'biz' })
      .expect(422);
    expect(again.body.errors[0]).toMatchObject({ field: 'planCode', code: 'nothing_to_change' });
    await api(app, tok).post('/v1/billing/plan-change').send({ planCode: 'nope' }).expect(422);
  });

  it('ตกลงราคา / สัญญารายปี / ค้างชำระ → 409 plan_change_unavailable · ผู้ไม่มี billing:write → 403', async () => {
    const t = await activeTenant('std');
    const tok = await tokenFor(t, 'billing:read billing:write');
    const ent1 = await api(app, tok)
      .post('/v1/billing/plan-change')
      .send({ planCode: 'ent' })
      .expect(409);
    expect(ent1.body).toMatchObject({ code: 'plan_change_unavailable', reason: 'contact_sales' });
    await owner.subscription.update({ where: { tenantId: t }, data: { billingCycle: 'annual' } });
    const ann = await api(app, tok)
      .post('/v1/billing/plan-change')
      .send({ planCode: 'biz' })
      .expect(409);
    expect(ann.body.reason).toBe('annual');
    const o = await api(app, tok).get('/v1/billing/plan-options').expect(200);
    expect(o.body.blockedReason).toBe('annual');
    await owner.subscription.update({ where: { tenantId: t }, data: { billingCycle: 'monthly' } });
    await owner.tenant.update({ where: { id: t }, data: { status: 'PAST_DUE' } });
    const pd = await api(app, tok)
      .post('/v1/billing/plan-change')
      .send({ planCode: 'biz' })
      .expect(409);
    expect(pd.body.reason).toBe('status');
    const ro = await tokenFor(t, 'billing:read');
    await api(app, ro).post('/v1/billing/plan-change').send({ planCode: 'biz' }).expect(403);
    await api(app, ro).post('/v1/billing/cancel').send({ reasonCode: 'price' }).expect(403);
    await api(app, ro).post('/v1/billing/cancel/undo').send({}).expect(403);
  });

  it('ยกเลิกเมื่อครบรอบ: เหตุผลบังคับ · ซ้ำ 409 · เปลี่ยนแพ็กเกจระหว่างรอ 409 · ยกเลิกการยกเลิก + audit', async () => {
    const t = await activeTenant('std');
    const tok = await tokenFor(t, 'billing:read billing:write');
    await api(app, tok).post('/v1/billing/cancel').send({}).expect(422);
    await api(app, tok).post('/v1/billing/cancel').send({ reasonCode: 'nope' }).expect(422);
    const other = await api(app, tok)
      .post('/v1/billing/cancel')
      .send({ reasonCode: 'other' })
      .expect(422);
    expect(other.body.errors[0]).toMatchObject({ field: 'reason', code: 'required' });
    const r = await api(app, tok)
      .post('/v1/billing/cancel')
      .send({ reasonCode: 'other_system', reason: 'ย้ายไประบบของบริษัทแม่' })
      .expect(200);
    expect(r.body).toEqual({
      cancelAtPeriodEnd: true,
      effectiveAt: bkk('2026-12-01T00:00:00').toISOString(),
      retentionDays: 90,
    });
    const sub = await db.subscription.findUniqueOrThrow({ where: { tenantId: t } });
    expect(sub).toMatchObject({
      cancelAtPeriodEnd: true,
      cancelReasonCode: 'other_system',
      cancelReason: 'ย้ายไประบบของบริษัทแม่',
    });
    expect(
      (
        await db.auditLog.findFirstOrThrow({
          where: { tenantId: t, action: 'subscription.cancel_requested' },
        })
      ).reason,
    ).toBe('ย้ายไปใช้ระบบอื่น: ย้ายไประบบของบริษัทแม่');
    const dup = await api(app, tok)
      .post('/v1/billing/cancel')
      .send({ reasonCode: 'price' })
      .expect(409);
    expect(dup.body.code).toBe('subscription_cancel_pending');
    const chg = await api(app, tok)
      .post('/v1/billing/plan-change')
      .send({ planCode: 'biz' })
      .expect(409);
    expect(chg.body.code).toBe('subscription_cancel_pending');
    const sum = await api(app, tok).get('/v1/billing/summary').expect(200);
    expect(sum.body.cancelAtPeriodEnd).toBe(true);

    await api(app, tok).post('/v1/billing/cancel/undo').send({}).expect(200);
    const s2 = await db.subscription.findUniqueOrThrow({ where: { tenantId: t } });
    expect(s2).toMatchObject({ cancelAtPeriodEnd: false, cancelReasonCode: null });
    expect(
      (
        await db.auditLog.findFirstOrThrow({
          where: { tenantId: t, action: 'subscription.cancel_undone' },
        })
      ).reason,
    ).toBe('ลูกค้ายกเลิกคำขอยกเลิก — ต่ออายุตามปกติ');
    const undo2 = await api(app, tok).post('/v1/billing/cancel/undo').send({}).expect(409);
    expect(undo2.body.code).toBe('invalid_state_transition');
    // ครบรอบโดยไม่ได้ขอยกเลิก = ต่ออายุ (เลื่อนรอบ)
    await svc.applyDue(bkk('2026-12-01T00:05:00'));
    expect((await db.tenant.findUniqueOrThrow({ where: { id: t } })).status).toBe('ACTIVE');
  });

  it('ครบรอบหลังขอยกเลิก → cancelled + เก็บข้อมูล 90 วัน · ค้างชำระอยู่ = ยังไม่ปิด (เดินตาม dunning)', async () => {
    const t = await activeTenant('std');
    const tok = await tokenFor(t, 'billing:read billing:write');
    await api(app, tok).post('/v1/billing/cancel').send({ reasonCode: 'price' }).expect(200);
    await svc.applyDue(bkk('2026-11-30T23:00:00'));
    expect((await db.tenant.findUniqueOrThrow({ where: { id: t } })).status).toBe('ACTIVE');
    await svc.applyDue(bkk('2026-12-01T00:05:00'));
    const tt = await db.tenant.findUniqueOrThrow({ where: { id: t } });
    expect(tt.status).toBe('CANCELLED');
    expect(tt.cancelledAt?.toISOString()).toBe(bkk('2026-12-01T00:00:00').toISOString());
    expect(tt.dataPurgeAt?.toISOString()).toBe(bkk('2027-03-01T00:00:00').toISOString());
    const hist = await db.tenantStatusHistory.findFirstOrThrow({
      where: { tenantId: t, toStatus: 'CANCELLED' },
    });
    expect(hist).toMatchObject({ actorType: 'system', fromStatus: 'ACTIVE' });
    expect(hist.reason).toContain('ราคาสูงเกินไป');
    expect(await db.subscriptionChange.count({ where: { tenantId: t, kind: 'cancelled' } })).toBe(
      1,
    );

    const p = await activeTenant('std');
    const tp = await tokenFor(p, 'billing:read billing:write');
    await api(app, tp).post('/v1/billing/cancel').send({ reasonCode: 'closing' }).expect(200);
    await owner.tenant.update({ where: { id: p }, data: { status: 'PAST_DUE' } });
    await owner.subscription.update({ where: { tenantId: p }, data: { status: 'past_due' } });
    await svc.applyDue(bkk('2026-12-01T00:05:00'));
    expect((await db.tenant.findUniqueOrThrow({ where: { id: p } })).status).toBe('PAST_DUE');
    // ค้างชำระ → ขอยกเลิกใหม่ไม่ได้
    await api(app, tp).post('/v1/billing/cancel/undo').send({}).expect(200);
    const no = await api(app, tp)
      .post('/v1/billing/cancel')
      .send({ reasonCode: 'closing' })
      .expect(409);
    expect(no.body.code).toBe('invalid_state_transition');
  });

  it('ทดลองใช้ "เลือกแพ็กเกจ": มีผลทันที (ยังไม่คิดเงิน) → ครบทดลองใช้ = active (รอชำระงวดแรก) ไม่ใช่ read_only', async () => {
    const t = await activeTenant('start', 'TRIALING');
    const tok = await tokenFor(t, 'billing:read billing:write');
    const o = await api(app, tok).get('/v1/billing/plan-options').expect(200);
    expect(o.body).toMatchObject({ trial: true, planSelected: false, blockedReason: null });
    const std = (o.body.plans as Record<string, unknown>[]).find((p) => p.code === 'std')!;
    expect(std).toMatchObject({ direction: 'upgrade', effective: 'immediate', proration: null });
    const biz = (o.body.plans as Record<string, unknown>[]).find((p) => p.code === 'biz')!;
    expect(biz.effective).toBe('immediate');
    const r = await api(app, tok)
      .post('/v1/billing/plan-change')
      .send({ planCode: 'biz' })
      .expect(200);
    expect(r.body).toMatchObject({
      kind: 'plan_selected',
      effective: 'immediate',
      proration: null,
    });
    expect((await db.tenant.findUniqueOrThrow({ where: { id: t } })).planCode).toBe('biz');
    expect(await ent.enabled(t, 'multi')).toBe(true);
    const sum = await api(app, tok).get('/v1/billing/summary').expect(200);
    expect(sum.body).toMatchObject({ status: 'trialing', planSelected: true });
    // ระหว่างทดลองใช้ ลดแพ็กเกจก็มีผลทันที
    await api(app, tok).post('/v1/billing/plan-change').send({ planCode: 'std' }).expect(200);
    expect((await db.tenant.findUniqueOrThrow({ where: { id: t } })).planCode).toBe('std');

    // cron วงจรสถานะไม่ทำ read_only ให้ tenant ที่เลือกแพ็กเกจแล้ว
    const lifecycle = app.get(TenantLifecycleService);
    await lifecycle.sweep(bkk('2026-11-22T01:00:00'));
    expect((await db.tenant.findUniqueOrThrow({ where: { id: t } })).status).toBe('TRIALING');
    await svc.applyDue(bkk('2026-11-20T09:05:00'));
    const tt = await db.tenant.findUniqueOrThrow({ where: { id: t } });
    expect(tt.status).toBe('ACTIVE');
    const sub = await db.subscription.findUniqueOrThrow({ where: { tenantId: t } });
    expect(sub).toMatchObject({ status: 'active' });
    expect(sub.currentPeriodStart?.toISOString()).toBe(bkk('2026-11-20T09:00:00').toISOString());
    expect(sub.currentPeriodEnd?.toISOString()).toBe(bkk('2026-12-01T00:00:00').toISOString());

    // ทดลองใช้ + ขอยกเลิก → ครบทดลองใช้ = cancelled · ไม่เลือก/ไม่ยกเลิก = read_only ตามเดิม
    const c = await activeTenant('start', 'TRIALING');
    const tc = await tokenFor(c, 'billing:read billing:write');
    const cr = await api(app, tc)
      .post('/v1/billing/cancel')
      .send({ reasonCode: 'features' })
      .expect(200);
    expect(cr.body.effectiveAt).toBe(bkk('2026-11-20T09:00:00').toISOString());
    const n = await activeTenant('start', 'TRIALING');
    await svc.applyDue(bkk('2026-11-20T09:05:00'));
    expect((await db.tenant.findUniqueOrThrow({ where: { id: c } })).status).toBe('CANCELLED');
    await lifecycle.sweep(bkk('2026-11-21T01:00:00'));
    expect((await db.tenant.findUniqueOrThrow({ where: { id: n } })).status).toBe('READ_ONLY');
  });

  it('review: ข้ามเดือนก่อน worker — คำขอแรกของเดือนใหม่ปิดรอบเดิมก่อน · ยกเลิกล้างดาวน์เกรด · ดาวน์เกรดซ้ำ 422 · ไม่มีวันสิ้นรอบ 409', async () => {
    const t = await activeTenant('biz');
    const tok = await tokenFor(t, 'billing:read billing:write');
    await api(app, tok).post('/v1/billing/plan-change').send({ planCode: 'std' }).expect(200);
    // (8) ดาวน์เกรดไปแพ็กเกจเดิมที่รออยู่แล้ว → 422
    const dup = await api(app, tok)
      .post('/v1/billing/plan-change')
      .send({ planCode: 'std' })
      .expect(422);
    expect(dup.body.errors[0]).toMatchObject({ code: 'nothing_to_change' });
    // (3) 1 ธ.ค. 00:03 ก่อน worker: ขอยกเลิก → ดาวน์เกรดของ พ.ย. มีผลก่อน แล้วยกเลิกมีผลสิ้น ธ.ค.
    clock.set(bkk('2026-12-01T00:03:00'));
    const r = await api(app, tok)
      .post('/v1/billing/cancel')
      .send({ reasonCode: 'price' })
      .expect(200);
    expect(r.body.effectiveAt).toBe(bkk('2027-01-01T00:00:00').toISOString());
    expect((await db.tenant.findUniqueOrThrow({ where: { id: t } })).planCode).toBe('std');
    expect(
      await db.subscriptionChange.count({ where: { tenantId: t, kind: 'next_plan_applied' } }),
    ).toBe(1);

    // (4) ยกเลิกล้างดาวน์เกรดที่รอ
    clock.set(D16);
    const u = await activeTenant('biz');
    const tu = await tokenFor(u, 'billing:read billing:write');
    await api(app, tu).post('/v1/billing/plan-change').send({ planCode: 'start' }).expect(200);
    await api(app, tu).post('/v1/billing/cancel').send({ reasonCode: 'closing' }).expect(200);
    expect(
      (await db.subscription.findUniqueOrThrow({ where: { tenantId: u } })).nextPlanVersionId,
    ).toBeNull();

    // (7) ทดลองใช้ที่ไม่มีวันหมดทดลอง → 409 no_period_end (ไม่ค้างคำขอที่ไม่มีวันปิด)
    const n = await activeTenant('start', 'TRIALING');
    await owner.subscription.update({ where: { tenantId: n }, data: { trialEndsAt: null } });
    const tn = await tokenFor(n, 'billing:read billing:write');
    const no = await api(app, tn)
      .post('/v1/billing/cancel')
      .send({ reasonCode: 'price' })
      .expect(409);
    expect(no.body).toMatchObject({ code: 'invalid_state_transition', reason: 'no_period_end' });
  });

  it('review: trial เลือกแพ็กเกจ → active ยังไม่เคยชำระ — platform_audit_log + firstPaymentPending + /v1/me planSelected', async () => {
    const t = await activeTenant('std', 'TRIALING');
    const tok = await tokenFor(t, 'billing:read billing:write');
    await api(app, tok).post('/v1/billing/plan-change').send({ planCode: 'std' }).expect(200);
    const me = await api(app, tok).get('/v1/me').expect(200);
    expect(me.body.account.planSelected).toBe(true);
    // ยังทดลองใช้อยู่ = ยังไม่ถึงรอบบิล → ไม่ใช่ "รอชำระงวดแรก"
    expect((await firstPaymentPending(db, [t])).has(t)).toBe(false);
    await svc.applyDue(bkk('2026-11-20T09:05:00'));
    expect((await db.tenant.findUniqueOrThrow({ where: { id: t } })).status).toBe('ACTIVE');
    const log = await db.platformAuditLog.findFirstOrThrow({
      where: { action: 'subscription.first_invoice_due', entityId: encodeId('tenant', t) },
    });
    expect(log.after).toMatchObject({ actor: 'system', planCode: 'std' });
    expect((await firstPaymentPending(db, [t, a])).has(t)).toBe(true);
    expect((await firstPaymentPending(db, [t, a])).has(a)).toBe(false);
  });

  it('review: ทดลองใช้ครบแล้วก่อน worker — คำขอปิดทดลองใช้ก่อน (ไม่ตอบวันมีผลย้อนหลัง) · ไม่ได้เลือกแพ็กเกจ = 409 trial_ended', async () => {
    const t = await activeTenant('std', 'TRIALING');
    const tok = await tokenFor(t, 'billing:read billing:write');
    await api(app, tok).post('/v1/billing/plan-change').send({ planCode: 'std' }).expect(200);
    // trialEndsAt = 20 พ.ย. 09:00 · ขอยกเลิก 20 พ.ย. 09:02 ก่อน worker
    clock.set(bkk('2026-11-20T09:02:00'));
    const r = await api(app, tok)
      .post('/v1/billing/cancel')
      .send({ reasonCode: 'price' })
      .expect(200);
    expect(r.body.effectiveAt).toBe(bkk('2026-12-01T00:00:00').toISOString());
    expect((await db.tenant.findUniqueOrThrow({ where: { id: t } })).status).toBe('ACTIVE');
    expect(
      await db.platformAuditLog.count({
        where: { action: 'subscription.first_invoice_due', entityId: encodeId('tenant', t) },
      }),
    ).toBe(1);
    // ยกเลิกแล้ว → ไม่นับเป็นรอชำระงวดแรก
    await svc.applyDue(bkk('2026-12-01T00:05:00'));
    expect((await db.tenant.findUniqueOrThrow({ where: { id: t } })).status).toBe('CANCELLED');
    expect((await firstPaymentPending(db, [t])).has(t)).toBe(false);

    clock.set(D16);
    const n = await activeTenant('start', 'TRIALING');
    const tn = await tokenFor(n, 'billing:read billing:write');
    clock.set(bkk('2026-11-20T09:02:00'));
    const no = await api(app, tn)
      .post('/v1/billing/cancel')
      .send({ reasonCode: 'price' })
      .expect(409);
    expect(no.body).toMatchObject({ code: 'invalid_state_transition', reason: 'trial_ended' });
  });

  it('แยก tenant (RLS): role แอปเห็นประวัติเฉพาะของตัวเองและเขียนไม่ได้ · append-only', async () => {
    const mine = await db.subscriptionChange.findFirstOrThrow({ where: { tenantId: a } });
    const other = (await createTenantWithDefaults(db, { name: 'บริษัท แยก จำกัด' })).id;
    const dbs = app.get(DbService);
    expect(await dbs.withTenant(a, (tx) => tx.subscriptionChange.count())).toBeGreaterThan(0);
    expect(await dbs.withTenant(other, (tx) => tx.subscriptionChange.count())).toBe(0);
    expect(
      await dbs.withTenant(other, (tx) => tx.subscriptionChange.count({ where: { id: mine.id } })),
    ).toBe(0);
    const priv = await db.$queryRaw<
      { ins: boolean; upd: boolean; del: boolean; pupd: boolean; pdel: boolean }[]
    >`
      SELECT has_table_privilege('tms_app', 'subscription_change', 'INSERT') AS ins,
             has_table_privilege('tms_app', 'subscription_change', 'UPDATE') AS upd,
             has_table_privilege('tms_app', 'subscription_change', 'DELETE') AS del,
             has_table_privilege('tms_platform', 'subscription_change', 'UPDATE') AS pupd,
             has_table_privilege('tms_platform', 'subscription_change', 'DELETE') AS pdel`;
    expect(priv[0]).toEqual({ ins: false, upd: false, del: false, pupd: false, pdel: false });
    // ตัวเลือก dialog ของ tenant อื่นไม่ปนกัน
    const tokO = await tokenFor(other, 'billing:read');
    const o = await api(app, tokO).get('/v1/billing/plan-options').expect(200);
    expect(o.body.pendingPlan).toBeNull();
  });
});
