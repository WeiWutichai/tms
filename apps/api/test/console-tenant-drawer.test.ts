import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureSystemRoles } from '../src/auth/system-roles';
import { signPlatformToken } from '../src/auth/tokens';
import { Clock } from '../src/common/clock';
import { encodeId } from '../src/common/ids';
import { EntitlementService } from '../src/modules/entitlements/entitlement.service';
import { ensureSubscription } from '../src/modules/entitlements/subscription';
import { addMonths } from '../src/platform/platform-tenant-actions.controller';
import { billingEstimates } from '../src/platform/platform-billing.controller';
import { PlanChangeService } from '../src/modules/billing-account/plan-change.service';
import { api, bootApp, platform, tokenFor, truncateAll } from './helpers';

/**
 * P1-ST4-T02 Console ลูกค้า (`ten`) drawer 8 แท็บ + การกระทำของทีมงาน (spec/01 §10.2 PLT-101–103, §11.4 · plan/13)
 * เกณฑ์ตรวจรับ: support กด "เปลี่ยนแพ็กเกจ" → API 403 · สองคนแก้พร้อมกัน → 412 + "ข้อมูลถูกเปลี่ยนโดย …" (changedBy) ·
 * ทุกการกระทำมี audit + อีเมลลูกค้าตาม PLT-103 (เปลี่ยนแพ็กเกจ, ขยาย trial, ระงับ/ปลด, ปิด API)
 */
describe('Console ลูกค้า drawer + การกระทำ (P1-ST4-T02)', () => {
  let app: NestExpressApplication;
  const db = platform();
  const owner = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
  const NOW = new Date('2026-11-20T10:00:00+07:00');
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
      put: (p: string, b: object) => h(request(srv()).put(p)).send(b),
    };
  };
  const R = 'เหตุผลทดสอบการกระทำของทีมงาน';
  const TP = 'tp_dr_next';
  async function dropTemp() {
    const ids = (
      await owner.tenant.findMany({ where: { planCode: TP }, select: { id: true } })
    ).map((x) => x.id);
    await owner.subscriptionChange.deleteMany({ where: { tenantId: { in: ids } } });
    await owner.tenant.deleteMany({ where: { planCode: TP } });
    await owner.subscription.deleteMany({ where: { planVersion: { planCode: TP } } });
    await owner.subscription.updateMany({
      where: { nextPlanVersion: { planCode: TP } },
      data: { nextPlanVersionId: null },
    });
    await owner.planVersion.deleteMany({ where: { planCode: TP } });
    await owner.plan.deleteMany({ where: { code: TP } });
  }

  async function tenant(name: string, planCode: string, sub: Record<string, unknown>) {
    const t = await db.$transaction(async (tx) => {
      const t = await tx.tenant.create({
        data: { name, planCode, status: sub.status === 'trialing' ? 'TRIALING' : 'ACTIVE' },
      });
      // รอบแรกเริ่มที่ NOW (เวลาเดียวกับ Clock ของ test) — ไม่ใช่เวลาเครื่อง: ใกล้ขอบเดือนเวลาจริงอาจเลย currentPeriodEnd
      // ที่ test ตั้ง (1 ธ.ค. 00:00 ไทย) แล้วชน subscription_period_check
      await ensureSubscription(tx, t.id, NOW);
      return t;
    });
    await owner.subscription.update({ where: { tenantId: t.id }, data: sub });
    const roles = await ensureSystemRoles(db, t.id);
    const u = await db.appUser.create({
      data: {
        tenantId: t.id,
        email: `owner-${randomUUID().slice(0, 6)}@drawer.test`,
        name: 'เจ้าของ',
        status: 'ACTIVE',
      },
    });
    await db.userRole.create({ data: { tenantId: t.id, userId: u.id, roleId: roles.owner! } });
    app.get(EntitlementService).invalidate(t.id);
    return { id: t.id, key: encodeId('tenant', t.id), owner: u.email };
  }
  const version = async (key: string) =>
    (await as('SUPER_ADMIN').get(`/v1/platform/tenants/${key}`).expect(200)).body.version as number;

  let act: Awaited<ReturnType<typeof tenant>>;
  let trial: Awaited<ReturnType<typeof tenant>>;

  beforeAll(async () => {
    await truncateAll();
    await dropTemp();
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
    act = await tenant('บริษัท ลูกค้าจริง จำกัด', 'start', {
      status: 'active',
      currentPeriodStart: new Date('2026-11-01T00:00:00+07:00'),
      currentPeriodEnd: new Date('2026-12-01T00:00:00+07:00'),
    });
    trial = await tenant('บริษัท ทดลองใช้ จำกัด', 'start', {
      status: 'trialing',
      trialEndsAt: new Date('2026-11-25T00:00:00+07:00'),
    });
  });
  afterAll(async () => {
    await dropTemp();
    app.get(Clock).set(null);
    await app.close();
    await db.$disconnect();
    await owner.$disconnect();
  });

  it('support เปลี่ยนแพ็กเกจ → 403 · billing เปลี่ยนได้ + audit + อีเมล owner (PLT-103)', async () => {
    await as('SUPPORT')
      .patch(`/v1/platform/tenants/${act.key}/plan`, { planCode: 'std', reason: R })
      .expect(403);
    const v = await version(act.key);
    const r = await as('BILLING', v)
      .patch(`/v1/platform/tenants/${act.key}/plan`, { planCode: 'std', reason: R })
      .expect(200);
    expect(r.body).toMatchObject({ planCode: 'std', version: v + 1 });
    const audit = await db.auditLog.findFirstOrThrow({
      where: { tenantId: act.id, action: 'platform.plan_changed' },
    });
    expect(audit).toMatchObject({ actorId: `platform:${staffId.BILLING}`, reason: R });
    const mail = await db.emailOutbox.findFirstOrThrow({
      where: { tenantId: act.id, template: 'plan_changed_by_platform' },
    });
    expect(mail.toAddress).toBe(act.owner);
  });

  it('สองคนแก้พร้อมกัน → คนที่สองได้ 412 + ชื่อคนที่เปลี่ยน (optimistic lock)', async () => {
    const v = await version(act.key);
    await as('SUPER_ADMIN', v)
      .post(`/v1/platform/tenants/${act.key}/rate-limit`, { profile: 'high', reason: R })
      .expect(200);
    const late = await as('BILLING', v)
      .patch(`/v1/platform/tenants/${act.key}/plan`, { vehicleQuota: 40, reason: R })
      .expect(412);
    expect(late.body).toMatchObject({
      code: 'precondition_failed',
      changedBy: 'ทีม SUPER_ADMIN',
      currentVersion: v + 1,
    });
    // ไม่ส่ง If-Match = ไม่บังคับ · ส่งค่าปัจจุบัน = ผ่าน
    await as('BILLING', v + 1)
      .patch(`/v1/platform/tenants/${act.key}/plan`, { vehicleQuota: 40, reason: R })
      .expect(200);
    // คำขอที่ผิด validation ไม่ทำให้ version ขยับ
    const v2 = await version(act.key);
    await as('SUPER_ADMIN', v2)
      .post(`/v1/platform/tenants/${act.key}/rate-limit`, { profile: 'high', reason: R })
      .expect(422);
    expect(await version(act.key)).toBe(v2);
    // ระงับ (บริการสถานะ) ก็ล็อกด้วย
    await as('SUPER_ADMIN', v2 - 1)
      .post(`/v1/platform/tenants/${act.key}/suspend`, { reason: R })
      .expect(412);
  });

  it('ตารางสิทธิ์ตาม docs/04 A6: support อ่านอย่างเดียว · billing = แพ็กเกจ + ขอ override · ที่เหลือ owner', async () => {
    const T = `/v1/platform/tenants/${trial.key}`;
    const A = `/v1/platform/tenants/${act.key}`;
    for (const role of ['SUPPORT', 'BILLING']) {
      await as(role).post(`${T}/trial/extend`, { days: 7, reason: R }).expect(403);
      await as(role).post(`${A}/discount`, { percent: '10', months: 3, reason: R }).expect(403);
      await as(role).post(`${A}/rate-limit`, { profile: 'high', reason: R }).expect(403);
      await as(role).patch(A, { isInternal: true, reason: R }).expect(403);
      await as(role).post(`${A}/api/disable`, { reason: R }).expect(403);
      await as(role).post(`${A}/suspend`, { reason: R }).expect(403);
    }
    await as('SUPPORT').patch(`${A}/plan`, { vehicleQuota: 30, reason: R }).expect(403);
    await as('SUPPORT')
      .post(`${A}/entitlement-override-requests`, {
        featureKey: 'report',
        action: 'set',
        mode: 'grant',
        reason: R,
        approverId: encodeId('platformUser', staffId.SUPER_ADMIN!),
      })
      .expect(403);
  });

  it('ขยายทดลองใช้ (owner): ≤ 30 วัน · เฉพาะทดลองใช้ · audit + อีเมล', async () => {
    await as('SUPER_ADMIN')
      .post(`/v1/platform/tenants/${trial.key}/trial/extend`, { days: 31, reason: R })
      .expect(422);
    await as('SUPER_ADMIN')
      .post(`/v1/platform/tenants/${trial.key}/trial/extend`, { days: 7, reason: 'สั้น' })
      .expect(422);
    const r = await as('SUPER_ADMIN')
      .post(`/v1/platform/tenants/${trial.key}/trial/extend`, { days: 14, reason: R })
      .expect(200);
    expect(r.body.trialEndsAt).toBe(new Date('2026-12-09T00:00:00+07:00').toISOString());
    const sub = await db.subscription.findUniqueOrThrow({ where: { tenantId: trial.id } });
    expect(sub.trialEndsAt?.toISOString()).toBe(r.body.trialEndsAt);
    expect(
      await db.auditLog.count({ where: { tenantId: trial.id, action: 'platform.trial_extended' } }),
    ).toBe(1);
    expect(
      await db.emailOutbox.count({ where: { tenantId: trial.id, template: 'trial_extended' } }),
    ).toBe(1);
    // ไม่ได้ทดลองใช้ → 409
    await as('SUPER_ADMIN')
      .post(`/v1/platform/tenants/${act.key}/trial/extend`, { days: 7, reason: R })
      .expect(409);
  });

  it('ให้ส่วนลด (owner): > 0–50% · เริ่มเดือนที่ยังไม่ปิดยอด · ให้ใหม่ตัดช่วงอันเดิม · รายปีไม่ได้ · มีผลในประมาณการ', async () => {
    const D = `/v1/platform/tenants/${act.key}/discount`;
    await as('SUPER_ADMIN').post(D, { percent: '51', months: 3, reason: R }).expect(422);
    await as('SUPER_ADMIN').post(D, { percent: '0', months: 3, reason: R }).expect(422);
    await as('SUPER_ADMIN').post(D, { percent: '10', months: 2, reason: R }).expect(422);
    await owner.activeVehicleUsage.createMany({
      data: Array.from({ length: 12 }, (_, i) => ({
        tenantId: act.id,
        period: '2026-11',
        plateNormalized: `D${i}`,
        plate: `D${i}`,
        rule: 'trip_started',
        firstCountedAt: new Date('2026-11-05T10:00:00+07:00'),
      })),
    });
    const [before] = await billingEstimates(db, '2026-11', act.id);
    expect(before!.discounts).toBe('0.00');
    await as('SUPER_ADMIN').post(D, { percent: '20', months: 3, reason: R }).expect(200);
    // ปิดยอด พ.ย. แล้ว → ส่วนลดใหม่เริ่ม ธ.ค. · อันเดิมคงไว้เฉพาะ พ.ย. (เดือนที่ปิดแล้วไม่เปลี่ยน)
    await owner.usageRecord.create({
      data: {
        tenantId: act.id,
        metric: 'vehicles.active',
        period: '2026-11',
        value: 12,
        status: 'finalized',
        finalizedAt: new Date(),
      },
    });
    await as('SUPER_ADMIN').post(D, { percent: '12.5', months: 1, reason: R }).expect(200);
    const rows = await db.tenantDiscount.findMany({
      where: { tenantId: act.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(rows.map((r) => [r.fromPeriod, r.toPeriod, r.months, !!r.cancelledAt])).toEqual([
      ['2026-11', '2026-11', 1, false],
      ['2026-12', '2026-12', 1, false],
    ]);
    const [nov] = await billingEstimates(db, '2026-11', act.id);
    const base = Number(nov!.minimumApplied ? nov!.minimumMonthly : nov!.vehicleCharge);
    expect(nov!.discounts).toBe((Math.round(base * 20) / 100).toFixed(2));
    const [jan] = await billingEstimates(db, '2027-01', act.id);
    expect(jan!.discounts).toBe('0.00');
    const d = await as('SUPPORT').get(`/v1/platform/tenants/${act.key}`).expect(200);
    // ส่วนลด "ปัจจุบัน" ของ drawer = อันที่มีผลเดือนนี้ (อันใหม่เริ่ม ธ.ค.)
    expect(d.body.discount).toMatchObject({
      percent: '20.00',
      fromPeriod: '2026-11',
      toPeriod: '2026-11',
    });
    expect(addMonths('2026-11', 2)).toBe('2027-01');
    expect(addMonths('2027-01', -1)).toBe('2026-12');
    // รอบบิลรายปี → 422
    await owner.subscription.update({
      where: { tenantId: act.id },
      data: { billingCycle: 'annual' },
    });
    const an = await as('SUPER_ADMIN').post(D, { percent: '5', months: 1, reason: R }).expect(422);
    expect(an.body.errors[0].code).toBe('annual_cycle');
    await owner.subscription.update({
      where: { tenantId: act.id },
      data: { billingCycle: 'monthly' },
    });
  });

  it('สิทธิ์พิเศษ: support ขอ → owner อนุมัติ → มีผล · ปฏิเสธ · ผู้อนุมัติต้องเป็น owner', async () => {
    const base = `/v1/platform/tenants/${act.key}/entitlement-override-requests`;
    const feature = await db.feature.findFirstOrThrow({
      where: { isBasic: false, type: 'boolean' },
    });
    // owner ตั้งเองได้ทันที (PUT) — support/billing ตั้งตรงไม่ได้
    await as('SUPPORT')
      .put(`/v1/platform/tenants/${act.key}/entitlement-overrides/${feature.key}`, {
        mode: 'grant',
        reason: R,
      })
      .expect(403);
    await as('SUPER_ADMIN').post(base, { featureKey: feature.key, action: 'set' }).expect(403);
    await as('BILLING')
      .post(base, {
        featureKey: feature.key,
        action: 'set',
        mode: 'grant',
        reason: R,
        approverId: encodeId('platformUser', staffId.BILLING!),
      })
      .expect(422);
    const req = await as('BILLING')
      .post(base, {
        featureKey: feature.key,
        action: 'set',
        mode: 'grant',
        reason: R,
        approverId: encodeId('platformUser', staffId.SUPER_ADMIN!),
      })
      .expect(201);
    expect(req.body).toMatchObject({
      status: 'pending',
      requestedBy: { name: 'ทีม BILLING' },
      approver: { name: 'ทีม SUPER_ADMIN' },
    });
    expect(
      await db.tenantEntitlementOverride.count({
        where: { tenantId: act.id, featureKey: feature.key },
      }),
    ).toBe(0);
    await as('BILLING')
      .post(base, {
        featureKey: feature.key,
        action: 'set',
        mode: 'revoke',
        reason: R,
        approverId: encodeId('platformUser', staffId.SUPER_ADMIN!),
      })
      .expect(409);
    await as('SUPPORT').post(`${base}/${req.body.id}/approve`, { reason: R }).expect(403);
    const ok = await as('SUPER_ADMIN')
      .post(`${base}/${req.body.id}/approve`, { reason: 'อนุมัติตามที่ขอมา ok' })
      .expect(200);
    expect(ok.body).toMatchObject({ status: 'approved', decidedBy: { name: 'ทีม SUPER_ADMIN' } });
    await as('SUPER_ADMIN')
      .post(`${base}/${req.body.id}/approve`, { reason: 'อนุมัติซ้ำอีกครั้ง' })
      .expect(409);
    const ov = await as('SUPPORT')
      .get(`/v1/platform/tenants/${act.key}/entitlement-overrides`)
      .expect(200);
    expect(ov.body).toEqual([
      expect.objectContaining({
        featureKey: feature.key,
        mode: 'grant',
        reason: R,
        approvedBy: encodeId('platformUser', staffId.SUPER_ADMIN!),
        approvedByName: 'ทีม SUPER_ADMIN',
      }),
    ]);
    // ขอลบ → ปฏิเสธ → override ยังอยู่
    const rm = await as('BILLING')
      .post(base, {
        featureKey: feature.key,
        action: 'remove',
        reason: R,
        approverId: encodeId('platformUser', staffId.SUPER_ADMIN!),
      })
      .expect(201);
    await as('SUPER_ADMIN')
      .post(`${base}/${rm.body.id}/reject`, { reason: 'ยังต้องใช้ฟีเจอร์นี้อยู่' })
      .expect(200);
    expect(
      await db.tenantEntitlementOverride.count({
        where: { tenantId: act.id, featureKey: feature.key },
      }),
    ).toBe(1);
    const list = await as('SUPPORT').get(base).expect(200);
    expect(list.body.map((x: { status: string }) => x.status)).toEqual(['rejected', 'approved']);
    const pa = await db.platformAuditLog.findMany({
      where: { entityId: act.key, action: { startsWith: 'platform.entitlement_override_' } },
    });
    expect(pa.map((x) => x.action).sort()).toEqual([
      'platform.entitlement_override_approved',
      'platform.entitlement_override_rejected',
      'platform.entitlement_override_requested',
      'platform.entitlement_override_requested',
      'platform.entitlement_override_set',
    ]);
    // แท็บ log: แถว platform ของลูกค้ารายนี้อยู่ในตัวกรอง tenantId
    const log = await as('SUPPORT')
      .get(`/v1/platform/audit-logs?tenantId=${act.key}&limit=200`)
      .expect(200);
    const acts = log.body.data.map((x: { action: string }) => x.action);
    expect(acts).toContain('platform.entitlement_override_requested');
    expect(acts).toContain('platform.plan_changed');
  });

  it('rate limit (owner) · isInternal + sales ผู้ดูแล (owner) → platform audit', async () => {
    await as('SUPPORT')
      .post(`/v1/platform/tenants/${act.key}/rate-limit`, { profile: null, reason: R })
      .expect(403);
    await as('SUPER_ADMIN')
      .post(`/v1/platform/tenants/${act.key}/rate-limit`, { profile: 'nope', reason: R })
      .expect(422);
    await as('SUPER_ADMIN')
      .post(`/v1/platform/tenants/${act.key}/rate-limit`, { profile: null, reason: R })
      .expect(200);
    await as('BILLING')
      .patch(`/v1/platform/tenants/${act.key}`, { isInternal: true, reason: R })
      .expect(403);
    const r = await as('SUPER_ADMIN')
      .patch(`/v1/platform/tenants/${act.key}`, {
        isInternal: true,
        salesOwnerId: encodeId('platformUser', staffId.BILLING!),
        reason: R,
      })
      .expect(200);
    expect(r.body.isInternal).toBe(true);
    const d = await as('SUPPORT').get(`/v1/platform/tenants/${act.key}`).expect(200);
    expect(d.body).toMatchObject({
      isInternal: true,
      salesOwner: { name: 'ทีม BILLING' },
      rateLimitProfile: null,
      apiDisabled: false,
      outstanding: '0.00',
      subscription: { planCode: 'std', billingCycle: 'monthly', status: 'active' },
    });
    const pa = await db.platformAuditLog.findFirstOrThrow({
      where: { action: 'platform.tenant_profile_updated', entityId: act.key },
    });
    expect(pa.reason).toBe(R);
    // ลูกค้าไม่เห็นข้อมูลภายใน (ไม่มีแถวใน audit_log ของบริษัท)
    expect(
      await db.auditLog.count({
        where: { tenantId: act.id, action: 'platform.tenant_profile_updated' },
      }),
    ).toBe(0);
    await as('SUPER_ADMIN')
      .patch(`/v1/platform/tenants/${act.key}`, {
        isInternal: false,
        salesOwnerId: null,
        reason: R,
      })
      .expect(200);
  });

  it('เปลี่ยนแพ็กเกจ "รอบถัดไป" → nextPlanVersionId · ซ้ำโดยไม่ใช่ owner = 409 · สิ้นรอบใช้เวอร์ชันที่มีผลจริง', async () => {
    const std = await db.planVersion.findFirstOrThrow({
      where: { planCode: 'std', status: 'published' },
      orderBy: { version: 'desc' },
      include: { entitlements: true },
    });
    const mkVersion = async (version: number) => {
      const v = await owner.planVersion.create({
        data: {
          planCode: TP,
          version,
          pricePerVehicleMonthly: version === 1 ? '300.00' : '320.00',
          minimumMonthly: '3000.00',
          annualDiscountPct: '10.00',
          effectiveFrom: new Date(Date.now() - 60_000),
        },
      });
      await owner.planEntitlement.createMany({
        data: std.entitlements.map((e) => ({ ...e, planVersionId: v.id })),
      });
      await owner.planVersion.update({
        where: { id: v.id },
        data: { status: 'published', publishedAt: new Date() },
      });
      return v;
    };
    await owner.plan.create({ data: { code: TP, nameTh: 'แพ็กเกจทดสอบ drawer', sortOrder: 98 } });
    await mkVersion(1);
    await as('BILLING')
      .patch(`/v1/platform/tenants/${trial.key}/plan`, {
        planCode: TP,
        effective: 'next_period',
        reason: R,
      })
      .expect(422);
    await as('BILLING')
      .patch(`/v1/platform/tenants/${act.key}/plan`, {
        planCode: TP,
        effective: 'next_period',
        reason: R,
      })
      .expect(200);
    let t = await db.tenant.findUniqueOrThrow({ where: { id: act.id } });
    expect(t.planCode).toBe('std');
    const d = await as('SUPPORT').get(`/v1/platform/tenants/${act.key}`).expect(200);
    expect(d.body.subscription).toMatchObject({ planCode: 'std', nextPlanCode: TP });
    // มีการเปลี่ยนรอบถัดไปค้างอยู่ → billing ทับไม่ได้ (owner ทับได้)
    const dup = await as('BILLING')
      .patch(`/v1/platform/tenants/${act.key}/plan`, { planCode: 'biz', reason: R })
      .expect(409);
    expect(dup.body.code).toBe('next_plan_pending');
    // เผยแพร่ v2 ระหว่างรอ → ถึงสิ้นรอบได้ v2 (เวอร์ชันที่มีผล) ไม่ใช่ v1 ที่จดไว้
    await mkVersion(2);
    const vBefore = t.version;
    // P1-ST3-T05: worker ตัวเดียว (PlanChangeService.applyDue) — ก่อนสิ้นรอบไม่เปลี่ยน · ถึงแล้วเปลี่ยน + ประวัติ 1 แถว + version +1 ครั้งเดียว
    const worker = app.get(PlanChangeService);
    await worker.applyDue(new Date('2026-11-25T00:00:00+07:00'));
    expect((await db.tenant.findUniqueOrThrow({ where: { id: act.id } })).planCode).toBe('std');
    await worker.applyDue(new Date('2026-12-01T00:00:01+07:00'));
    t = await db.tenant.findUniqueOrThrow({ where: { id: act.id } });
    expect(t).toMatchObject({ planCode: TP, versionBy: null });
    expect(t.version).toBe(vBefore + 1);
    const s2 = await db.subscription.findUniqueOrThrow({
      where: { tenantId: act.id },
      include: { planVersion: true },
    });
    expect(s2).toMatchObject({ nextPlanVersionId: null });
    expect(s2.planVersion).toMatchObject({ planCode: TP, version: 2 });
    // Console ตั้ง (1 แถว actor platform_user) + worker ใช้ (1 แถว next_plan_applied)
    const changes = await db.subscriptionChange.findMany({
      where: { tenantId: act.id },
      orderBy: { createdAt: 'asc' },
    });
    // (แถวก่อนหน้า = การเปลี่ยนทันทีของ Console ในการทดสอบก่อน — มีประวัติด้วยแล้ว)
    expect(changes.slice(-2).map((c) => [c.kind, c.actorType])).toEqual([
      ['upgrade', 'platform_user'],
      ['next_plan_applied', 'system'],
    ]);
    const au = await db.auditLog.findFirstOrThrow({
      where: { tenantId: act.id, action: 'subscription.next_plan_applied' },
    });
    expect(au.after).toMatchObject({ planCode: TP, version: 2 });
    expect(
      await db.platformAuditLog.count({
        where: { action: 'subscription.next_plan_applied', entityId: act.key },
      }),
    ).toBe(1);
    // รันซ้ำไม่บันทึกซ้ำ
    const nRows = changes.length;
    await worker.applyDue(new Date('2026-12-01T00:15:00+07:00'));
    expect(await db.subscriptionChange.count({ where: { tenantId: act.id } })).toBe(nRows);
    const mails = await db.emailOutbox.count({
      where: { tenantId: act.id, template: 'plan_changed_by_platform' },
    });
    expect(mails).toBe(2);
  });

  it('P1-ST3-T05: "รอบถัดไป" ขณะลูกค้าขอยกเลิกอยู่ → 409 subscription_cancel_pending · ลูกค้าเปลี่ยนเองทับการตั้งของทีมงานไม่ได้ · firstPaymentPending', async () => {
    const c = await tenant(`บริษัท ยกเลิกรอ ${randomUUID().slice(0, 4)}`, 'std', {
      status: 'active',
      currentPeriodEnd: new Date('2026-12-01T00:00:00+07:00'),
      cancelAtPeriodEnd: true,
      cancelRequestedAt: NOW,
      cancelReasonCode: 'price',
    });
    const r = await as('BILLING')
      .patch(`/v1/platform/tenants/${c.key}/plan`, {
        planCode: 'start',
        effective: 'next_period',
        reason: R,
      })
      .expect(409);
    expect(r.body.code).toBe('subscription_cancel_pending');

    const d = await tenant(`บริษัท ทีมงานตั้ง ${randomUUID().slice(0, 4)}`, 'std', {
      status: 'active',
      currentPeriodEnd: new Date('2026-12-01T00:00:00+07:00'),
    });
    await as('BILLING')
      .patch(`/v1/platform/tenants/${d.key}/plan`, {
        planCode: 'start',
        effective: 'next_period',
        reason: R,
      })
      .expect(200);
    const tok = await tokenFor(d.id, 'billing:read billing:write');
    const o = await api(app, tok).get('/v1/billing/plan-options').expect(200);
    expect(o.body.blockedReason).toBe('platform_change_pending');
    const x = await api(app, tok)
      .post('/v1/billing/plan-change')
      .send({ planCode: 'std' })
      .expect(409);
    expect(x.body).toMatchObject({
      code: 'plan_change_unavailable',
      reason: 'platform_change_pending',
    });

    // ป้ายในรายละเอียดลูกค้า: เลือกแพ็กเกจจากทดลองใช้ + active + ยังไม่เคยชำระ
    await owner.subscription.update({ where: { tenantId: d.id }, data: { planSelectedAt: NOW } });
    const det = await as('SUPPORT').get(`/v1/platform/tenants/${d.key}`).expect(200);
    expect(det.body).toMatchObject({ firstPaymentPending: true });
    expect(det.body.planSelectedAt).toBe(NOW.toISOString());
  });

  it('P1-ST3-T05 re-review: "รอบถัดไป" หลังสิ้นรอบแต่ก่อน worker → การเปลี่ยนที่ถึงกำหนดมีผลก่อน + next ใหม่วันที่อนาคต · เลื่อนรอบอย่างเดียว version +1 · remap ยังนับว่าทีมงานตั้ง', async () => {
    const startV = await db.planVersion.findFirstOrThrow({
      where: { planCode: 'start', status: 'published' },
      orderBy: { version: 'desc' },
    });
    const e = await tenant(`บริษัท ข้ามเดือน ${randomUUID().slice(0, 4)}`, 'std', {
      status: 'active',
      currentPeriodStart: new Date('2026-11-01T00:00:00+07:00'),
      currentPeriodEnd: new Date('2026-12-01T00:00:00+07:00'),
      nextPlanVersionId: startV.id,
    });
    const clock = app.get(Clock);
    clock.set(new Date('2026-12-01T00:03:00+07:00'));
    try {
      await as('BILLING')
        .patch(`/v1/platform/tenants/${e.key}/plan`, {
          planCode: 'biz',
          effective: 'next_period',
          reason: R,
        })
        .expect(200);
    } finally {
      clock.set(NOW);
    }
    const te = await db.tenant.findUniqueOrThrow({ where: { id: e.id } });
    expect(te.planCode).toBe('start'); // ดาวน์เกรดของ พ.ย. มีผลก่อน ไม่ถูกทับ
    const se = await db.subscription.findUniqueOrThrow({
      where: { tenantId: e.id },
      include: { nextPlanVersion: true },
    });
    expect(se.nextPlanVersion?.planCode).toBe('biz');
    expect(se.currentPeriodStart?.toISOString()).toBe(
      new Date('2026-12-01T00:00:00+07:00').toISOString(),
    );
    expect(se.currentPeriodEnd?.toISOString()).toBe(
      new Date('2027-01-01T00:00:00+07:00').toISOString(),
    );
    const ch = await db.subscriptionChange.findMany({
      where: { tenantId: e.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(ch.map((c) => c.kind)).toEqual(['next_plan_applied', 'upgrade']);
    expect(ch[1]!.effectiveAt.toISOString()).toBe(
      new Date('2027-01-01T00:00:00+07:00').toISOString(),
    );

    // เลื่อนรอบอย่างเดียว (ไม่มี next) → version +1 ครั้งเดียว
    const f = await tenant(`บริษัท เลื่อนรอบ ${randomUUID().slice(0, 4)}`, 'std', {
      status: 'active',
      currentPeriodEnd: new Date('2026-12-01T00:00:00+07:00'),
    });
    const v0 = (await db.tenant.findUniqueOrThrow({ where: { id: f.id } })).version;
    await app.get(PlanChangeService).applyDue(new Date('2026-12-01T00:05:00+07:00'));
    expect((await db.tenant.findUniqueOrThrow({ where: { id: f.id } })).version).toBe(v0 + 1);
    expect(await db.subscriptionChange.count({ where: { tenantId: f.id } })).toBe(0);

    // ทีมงานตั้งรอบถัดไป → การย้ายเวอร์ชันราคา remap next ไปเวอร์ชันอื่นของแพ็กเกจเดียวกัน → ยังนับว่าทีมงานตั้ง
    const g = await tenant(`บริษัท remap ${randomUUID().slice(0, 4)}`, 'std', {
      status: 'active',
      currentPeriodEnd: new Date('2026-12-01T00:00:00+07:00'),
    });
    await as('BILLING')
      .patch(`/v1/platform/tenants/${g.key}/plan`, {
        planCode: 'start',
        effective: 'next_period',
        reason: R,
      })
      .expect(200);
    const alt = await owner.planVersion.create({
      data: {
        planCode: 'start',
        version: 900 + Math.floor(Math.random() * 90),
        status: 'published',
        publishedAt: new Date(),
        pricePerVehicleMonthly: '340.00',
        effectiveFrom: new Date('2030-01-01T00:00:00+07:00'),
      },
    });
    try {
      await owner.subscription.update({
        where: { tenantId: g.id },
        data: { nextPlanVersionId: alt.id },
      });
      const tok = await tokenFor(g.id, 'billing:read billing:write');
      const o = await api(app, tok).get('/v1/billing/plan-options').expect(200);
      expect(o.body.blockedReason).toBe('platform_change_pending');
    } finally {
      await owner.subscription.update({
        where: { tenantId: g.id },
        data: { nextPlanVersionId: null },
      });
      await owner.planVersion.delete({ where: { id: alt.id } });
    }
  });

  it('แยกข้อมูล: role แอปของ tenant อื่นอ่านส่วนลดของ A ไม่ได้ · เขียนส่วนลดไม่ได้ · คำขอสิทธิ์พิเศษเข้าไม่ได้เลย', async () => {
    const appDb = new PrismaClient({ datasources: { db: { url: process.env.APP_DATABASE_URL } } });
    try {
      expect(await db.tenantDiscount.count({ where: { tenantId: act.id } })).toBeGreaterThan(0);
      const as = <T>(tid: string, fn: (tx: PrismaClient) => Promise<T>) =>
        appDb.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tid}, true)`;
          return fn(tx as unknown as PrismaClient);
        });
      // tenant ตัวเองเห็น · tenant อื่นไม่เห็น
      expect(await as(act.id, (tx) => tx.tenantDiscount.count())).toBeGreaterThan(0);
      expect(
        await as(trial.id, (tx) => tx.tenantDiscount.count({ where: { tenantId: act.id } })),
      ).toBe(0);
      await expect(
        as(act.id, (tx) =>
          tx.tenantDiscount.create({
            data: {
              tenantId: act.id,
              percent: '5',
              months: 1,
              fromPeriod: '2026-11',
              toPeriod: '2026-11',
              reason: 'แอปพยายามเขียนเอง',
              createdBy: staffId.SUPER_ADMIN!,
            },
          }),
        ),
      ).rejects.toThrow(/permission denied/);
      await expect(as(act.id, (tx) => tx.entitlementOverrideRequest.count())).rejects.toThrow(
        /permission denied/,
      );
    } finally {
      await appDb.$disconnect();
    }
  });
});
