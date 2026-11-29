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
import { PlanMigrationService } from '../src/platform/plan-migration.service';
import { bootApp, platform, truncateAll } from './helpers';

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

  async function tenant(name: string, planCode: string, sub: Record<string, unknown>) {
    const t = await db.$transaction(async (tx) => {
      const t = await tx.tenant.create({
        data: { name, planCode, status: sub.status === 'trialing' ? 'TRIALING' : 'ACTIVE' },
      });
      await ensureSubscription(tx, t.id);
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

  it('ขยายทดลองใช้: ≤ 30 วัน · support ≤ 14 · เฉพาะทดลองใช้ · audit + อีเมล', async () => {
    await as('SUPPORT')
      .post(`/v1/platform/tenants/${trial.key}/trial/extend`, { days: 15, reason: R })
      .expect(403);
    await as('SUPER_ADMIN')
      .post(`/v1/platform/tenants/${trial.key}/trial/extend`, { days: 31, reason: R })
      .expect(422);
    await as('SUPER_ADMIN')
      .post(`/v1/platform/tenants/${trial.key}/trial/extend`, { days: 7, reason: 'สั้น' })
      .expect(422);
    const r = await as('SUPPORT')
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
    // finance-only ไม่มีในบทบาท → BILLING (ทำหน้าที่ฝ่ายขาย) ขยายได้
    await as('BILLING')
      .post(`/v1/platform/tenants/${trial.key}/trial/extend`, { days: 30, reason: R })
      .expect(200);
  });

  it('ให้ส่วนลด: billing ≤ 20% · owner ≤ 50% · ให้ใหม่แทนอันเดิม · มีผลในประมาณการ', async () => {
    await as('SUPPORT')
      .post(`/v1/platform/tenants/${act.key}/discount`, { percent: '10', months: 3, reason: R })
      .expect(403);
    await as('BILLING')
      .post(`/v1/platform/tenants/${act.key}/discount`, { percent: '25', months: 3, reason: R })
      .expect(403);
    await as('SUPER_ADMIN')
      .post(`/v1/platform/tenants/${act.key}/discount`, { percent: '51', months: 3, reason: R })
      .expect(422);
    await as('SUPER_ADMIN')
      .post(`/v1/platform/tenants/${act.key}/discount`, { percent: '10', months: 2, reason: R })
      .expect(422);
    // ไม่มีส่วนลด → ประมาณการเดิม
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
    await as('BILLING')
      .post(`/v1/platform/tenants/${act.key}/discount`, { percent: '20', months: 3, reason: R })
      .expect(200);
    await as('SUPER_ADMIN')
      .post(`/v1/platform/tenants/${act.key}/discount`, { percent: '12.5', months: 1, reason: R })
      .expect(200);
    const rows = await db.tenantDiscount.findMany({
      where: { tenantId: act.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(rows).toHaveLength(2);
    expect(rows[0]!.cancelledAt).not.toBeNull();
    expect(rows[1]).toMatchObject({
      fromPeriod: '2026-11',
      toPeriod: '2026-11',
      cancelledAt: null,
    });
    const [after] = await billingEstimates(db, '2026-11', act.id);
    // 12.5% ของค่าบริการรายเดือน (baseCharge) ก่อน VAT — ปัดสตางค์ half-up
    const base = Number(after!.minimumApplied ? after!.minimumMonthly : after!.vehicleCharge);
    expect(after!.discounts).toBe((Math.round(base * 12.5) / 100).toFixed(2));
    expect(Number(after!.subtotal)).toBeCloseTo(
      Number(before!.subtotal) - Number(after!.discounts),
      2,
    );
    const [dec] = await billingEstimates(db, '2026-12', act.id);
    expect(dec!.discounts).toBe('0.00');
    const d = await as('SUPPORT').get(`/v1/platform/tenants/${act.key}`).expect(200);
    expect(d.body.discount).toMatchObject({ percent: '12.50', months: 1, toPeriod: '2026-11' });
    expect(addMonths('2026-11', 2)).toBe('2027-01');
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
    await as('SUPPORT')
      .post(base, {
        featureKey: feature.key,
        action: 'set',
        mode: 'grant',
        reason: R,
        approverId: encodeId('platformUser', staffId.BILLING!),
      })
      .expect(422);
    const req = await as('SUPPORT')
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
      requestedBy: { name: 'ทีม SUPPORT' },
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
        approvedBy: staffId.SUPER_ADMIN,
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
      where: { entityId: act.id, action: { startsWith: 'platform.entitlement_override_' } },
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
      where: { action: 'platform.tenant_profile_updated', entityId: act.id },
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

  it('เปลี่ยนแพ็กเกจ "รอบถัดไป" → nextPlanVersionId · ถึงสิ้นรอบ worker เปลี่ยนแพ็กเกจ', async () => {
    await as('BILLING')
      .patch(`/v1/platform/tenants/${trial.key}/plan`, {
        planCode: 'biz',
        effective: 'next_period',
        reason: R,
      })
      .expect(422);
    await as('BILLING')
      .patch(`/v1/platform/tenants/${act.key}/plan`, {
        planCode: 'biz',
        effective: 'next_period',
        reason: R,
      })
      .expect(200);
    let t = await db.tenant.findUniqueOrThrow({ where: { id: act.id } });
    expect(t.planCode).toBe('std');
    const sub = await db.subscription.findUniqueOrThrow({
      where: { tenantId: act.id },
      include: { nextPlanVersion: true },
    });
    expect(sub.nextPlanVersion?.planCode).toBe('biz');
    const d = await as('SUPPORT').get(`/v1/platform/tenants/${act.key}`).expect(200);
    expect(d.body.subscription).toMatchObject({ planCode: 'std', nextPlanCode: 'biz' });
    // ยังไม่ถึงสิ้นรอบ → ไม่เปลี่ยน · ถึงแล้ว → เปลี่ยน
    const svc = app.get(PlanMigrationService);
    expect(await svc.applyDueNext(new Date('2026-11-25T00:00:00+07:00'))).toBe(0);
    expect(await svc.applyDueNext(new Date('2026-12-01T00:00:01+07:00'))).toBe(1);
    t = await db.tenant.findUniqueOrThrow({ where: { id: act.id } });
    expect(t.planCode).toBe('biz');
    const s2 = await db.subscription.findUniqueOrThrow({
      where: { tenantId: act.id },
      include: { planVersion: true },
    });
    expect(s2).toMatchObject({ nextPlanVersionId: null });
    expect(s2.planVersion.planCode).toBe('biz');
    const mails = await db.emailOutbox.count({
      where: { tenantId: act.id, template: 'plan_changed_by_platform' },
    });
    expect(mails).toBe(2);
  });
});
