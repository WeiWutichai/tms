import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signPlatformToken } from '../src/auth/tokens';
import { ensureSystemRoles } from '../src/auth/system-roles';
import { encodeId } from '../src/common/ids';
import { resetPublicRateLimit } from '../src/http/public-rate-limit.middleware';
import { PlanChangeService } from '../src/modules/billing-account/plan-change.service';
import { PlanMigrationService } from '../src/platform/plan-migration.service';
import { api, bootApp, createTenant, platform, truncateAll } from './helpers';

/**
 * P1-ST4-T03 รอบแก้ตาม review: pre-check การย้าย, เผยแพร่ + ย้ายในธุรกรรมเดียว, ลดสิทธิ์ต้องแจ้งล่วงหน้า,
 * ลูกค้ารายปีย้ายตอนสิ้นรอบ (nextPlanVersionId) + remap, ยกเลิกได้ก่อนวันมีผล + อีเมล, trigger plan_migration,
 * ชื่อ/badge ของเวอร์ชันอนาคตไม่รั่ว, token preview ไม่สะท้อนใน problem
 */
describe('ย้ายลูกค้าเดิม — กติกาหลัง review (P1-ST4-T03)', () => {
  let app: NestExpressApplication;
  const db = platform();
  const owner = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
  let token = '';
  const TP = `tp_mr_${randomUUID().slice(0, 6)}`;
  const DAY = 864e5;
  let v1Id = '';
  const as = () => api(app, token);
  const svc = () => app.get(PlanMigrationService);
  const ver = (id: string) => encodeId('planVersion', id);
  const subOf = (tenantId: string) => db.subscription.findUniqueOrThrow({ where: { tenantId } });

  async function dropTemp() {
    const codes = (
      await owner.plan.findMany({
        where: { code: { startsWith: 'tp_mr_' } },
        select: { code: true },
      })
    ).map((p) => p.code);
    if (!codes.length) return;
    await owner.planMigration.deleteMany({ where: { planCode: { in: codes } } });
    const tids = (
      await owner.tenant.findMany({ where: { planCode: { in: codes } }, select: { id: true } })
    ).map((x) => x.id);
    await owner.subscriptionChange.deleteMany({ where: { tenantId: { in: tids } } });
    await owner.tenant.deleteMany({ where: { planCode: { in: codes } } });
    await owner.subscription.deleteMany({ where: { planVersion: { planCode: { in: codes } } } });
    await owner.planVersion.deleteMany({ where: { planCode: { in: codes } } });
    await owner.plan.deleteMany({ where: { code: { in: codes } } });
  }

  async function customer(name: string) {
    const t = await createTenant(db, name);
    const roles = await ensureSystemRoles(db, t.id);
    const u = await db.appUser.create({
      data: {
        tenantId: t.id,
        email: `owner-${randomUUID().slice(0, 6)}@rules.test`,
        name: 'เจ้าของ',
        status: 'ACTIVE',
      },
    });
    await db.userRole.create({ data: { tenantId: t.id, userId: u.id, roleId: roles.owner! } });
    await as()
      .patch(`/v1/platform/tenants/${encodeId('tenant', t.id)}/plan`)
      .send({ planCode: TP, reason: 'ย้ายแพ็กเกจระหว่างทดสอบ' })
      .expect(200);
    return t;
  }

  async function draft(body: Record<string, unknown>) {
    return (
      await as()
        .post(`/v1/platform/plans/${TP}/versions`)
        .send({ ...body, reason: 'ร่างระหว่างทดสอบกติกาการย้าย' })
        .expect(201)
    ).body as { id: string; version: number };
  }

  beforeAll(async () => {
    await truncateAll();
    await dropTemp();
    app = await bootApp();
    const u = await db.platformUser.create({
      data: {
        email: `owner-${randomUUID().slice(0, 6)}@innovera.test`,
        name: 'ทีม owner',
        role: 'SUPER_ADMIN',
        passwordHash: 'x',
        totpSecret: 'x',
      },
    });
    token = await signPlatformToken({ sub: u.id, role: 'SUPER_ADMIN', tv: u.tokenVersion });
    const std = await db.planVersion.findFirstOrThrow({
      where: { planCode: 'std', version: 1 },
      include: { entitlements: true },
    });
    await db.plan.create({
      data: { code: TP, nameTh: 'แพ็กเกจกติกา', sortOrder: 97, badge: 'นิยม' },
    });
    const v = await db.planVersion.create({
      data: {
        planCode: TP,
        version: 1,
        pricePerVehicleMonthly: '280.00',
        minimumMonthly: '4500.00',
        annualDiscountPct: '15.00',
        vehicleMin: 16,
        vehicleMax: 60,
        effectiveFrom: new Date(Date.now() - 60_000),
      },
    });
    await db.planEntitlement.createMany({
      data: std.entitlements.map((e) => ({
        ...e,
        planVersionId: v.id,
        ...(e.featureKey === 'webhook' ? { mode: 'included', limit: 20 } : {}),
      })),
    });
    await db.planVersion.update({
      where: { id: v.id },
      data: { status: 'published', publishedAt: new Date() },
    });
    v1Id = v.id;
  });
  afterAll(async () => {
    await app.close();
    await owner.platformSetting.deleteMany({ where: { key: 'pricing.publicVisible' } });
    await dropTemp();
    await owner.$disconnect();
    await db.$disconnect();
  });

  it('pre-check (ค่าบนจอ) · ลดสิทธิ์ = ต้องแจ้งล่วงหน้า · เผยแพร่ + ย้ายธุรกรรมเดียว (422 = ไม่เผยแพร่) · อีเมลไม่บอกว่าไม่ต้องทำอะไร', async () => {
    const c1 = await customer('ลูกค้าลดสิทธิ์');
    const cheaper = await as()
      .post(`/v1/platform/plans/${TP}/migration-check`)
      .send({ pricePerVehicleMonthly: '250.00' })
      .expect(200);
    expect(cheaper.body).toMatchObject({ noticeRequired: false, blocked: false, noticeDays: 30 });
    expect(cheaper.body.sources).toEqual([
      {
        versionId: ver(v1Id),
        version: 1,
        tenants: 1,
        priceIncrease: false,
        entitlementsReduced: [],
        noticeRequired: false,
        pendingMigrationId: null,
      },
    ]);
    const fewer = await as()
      .post(`/v1/platform/plans/${TP}/migration-check`)
      .send({
        pricePerVehicleMonthly: '250.00',
        entitlements: [{ featureKey: 'webhook', mode: 'included', limit: 10 }],
      })
      .expect(200);
    expect(fewer.body).toMatchObject({ noticeRequired: true });
    expect(fewer.body.sources[0].entitlementsReduced).toEqual(['webhook']);

    const d = await draft({
      pricePerVehicleMonthly: '250.00',
      entitlements: [{ featureKey: 'webhook', mode: 'included', limit: 10 }],
    });
    const bad = await as()
      .post(`/v1/platform/plan-versions/${d.id}/publish`)
      .send({ reason: 'ลดราคาแต่ลดสิทธิ์ webhook', migrateExisting: {} })
      .expect(422);
    expect(bad.body).toMatchObject({
      code: 'plan_migration_notice_too_short',
      priceIncrease: false,
      entitlementsReduced: ['webhook'],
    });
    // ไม่ค้างครึ่งทาง: ยังเป็นร่าง ไม่มีการย้าย
    expect((await as().get(`/v1/platform/plan-versions/${d.id}`).expect(200)).body.status).toBe(
      'draft',
    );
    expect(await db.planMigration.count({ where: { planCode: TP } })).toBe(0);

    const ok = await as()
      .post(`/v1/platform/plan-versions/${d.id}/publish`)
      .send({
        reason: 'ลดราคาแต่ลดสิทธิ์ webhook',
        migrateExisting: { effectiveFrom: new Date(Date.now() + 31 * DAY).toISOString() },
      })
      .expect(200);
    expect(ok.body.status).toBe('published');
    expect(ok.body.migrations).toHaveLength(1);
    expect(ok.body.migrations[0]).toMatchObject({
      status: 'scheduled',
      priceIncrease: false,
      entitlementReduction: true,
      tenants: 1,
    });
    const mail = await db.emailOutbox.findFirstOrThrow({
      where: { tenantId: c1.id, template: 'plan_migration_scheduled' },
    });
    expect(mail.textBody).toContain('สิทธิ์การใช้งานบางรายการในแพ็กเกจจะลดลง');
    expect(mail.textBody).not.toContain('ไม่ต้องดำเนินการ');

    // pre-check เห็นการย้ายที่รออยู่
    const blocked = await as()
      .post(`/v1/platform/plans/${TP}/migration-check`)
      .send({ versionId: ok.body.id })
      .expect(200);
    expect(blocked.body).toMatchObject({ blocked: true });
    expect(blocked.body.sources[0].pendingMigrationId).toBe(ok.body.migrations[0].id);

    // ยกเลิก: ถึงวันมีผลแล้ว → 409 · ก่อนวัน → ได้ + อีเมลแจ้งยกเลิก
    const mid = ok.body.migrations[0].id as string;
    const uuid = (await db.planMigration.findFirstOrThrow({ where: { planCode: TP } })).id;
    await expect(
      svc().cancel(uuid, 'ลูกค้าขอเลื่อนการปรับราคา', new Date(Date.now() + 32 * DAY)),
    ).rejects.toMatchObject({ code: 'conflict' });
    await as()
      .post(`/v1/platform/plan-migrations/${mid}/cancel`)
      .send({ reason: 'ลูกค้าขอเลื่อนการปรับราคา' })
      .expect(200);
    const cmail = await db.emailOutbox.findFirstOrThrow({
      where: { tenantId: c1.id, template: 'plan_migration_cancelled' },
    });
    expect(cmail.textBody).toContain('ถูกยกเลิกแล้ว');
    // trigger: สถานะสุดท้ายแก้ไม่ได้
    await expect(
      db.planMigration.update({ where: { id: uuid }, data: { status: 'scheduled' } }),
    ).rejects.toThrow(/plan_migration_final/);
  });

  it('ลูกค้ารายปีย้ายตอนสิ้นรอบ (nextPlanVersionId) · nextPlanVersionId ที่ชี้ต้นทาง remap · ถึงสิ้นรอบแล้วใช้ · audit ผู้กระทำ = ระบบ', async () => {
    const cur = (await db.planVersion.findFirstOrThrow({
      where: { planCode: TP, status: 'published' },
      orderBy: { version: 'desc' },
    }))!;
    const annual = await customer('ลูกค้ารายปี');
    const monthly = await customer('ลูกค้ารายเดือน');
    const remap = await customer('ลูกค้ารอย้ายมาเวอร์ชันต้นทาง');
    const periodEnd = new Date(Date.now() + 120 * DAY);
    await db.subscription.update({
      where: { tenantId: annual.id },
      data: { billingCycle: 'annual', currentPeriodEnd: periodEnd },
    });
    await db.subscription.update({
      where: { tenantId: remap.id },
      data: { planVersionId: v1Id, nextPlanVersionId: cur.id },
    });
    // v ใหม่ราคาลด สิทธิ์เท่าเดิม → ย้ายทันที
    const d = await draft({ pricePerVehicleMonthly: '200.00' });
    const pub = await as()
      .post(`/v1/platform/plan-versions/${d.id}/publish`)
      .send({ reason: 'ลดราคาให้ลูกค้าทุกราย' })
      .expect(200);
    const r = await as()
      .post(`/v1/platform/plan-versions/${pub.body.id}/migrations`)
      .send({ fromVersionIds: [ver(cur.id)], reason: 'ย้ายลูกค้าไปราคาที่ลดลง' })
      .expect(201);
    expect(r.body[0]).toMatchObject({ status: 'executed', movedCount: 1, deferredCount: 2 });
    const toId = (
      await db.planVersion.findFirstOrThrow({ where: { planCode: TP, version: d.version } })
    ).id;
    expect(await subOf(monthly.id)).toMatchObject({ planVersionId: toId, nextPlanVersionId: null });
    expect(await subOf(annual.id)).toMatchObject({
      planVersionId: cur.id,
      nextPlanVersionId: toId,
    });
    expect(await subOf(remap.id)).toMatchObject({ planVersionId: v1Id, nextPlanVersionId: toId });
    // อีเมลรายปีบอกวันสิ้นรอบ
    const mail = await db.emailOutbox.findFirstOrThrow({
      where: { tenantId: annual.id, template: 'plan_migration_scheduled' },
    });
    const bkk = new Intl.DateTimeFormat('th-TH', { dateStyle: 'long', timeZone: 'Asia/Bangkok' });
    expect(mail.textBody).toContain(bkk.format(periodEnd));
    const aud = await db.platformAuditLog.findFirstOrThrow({
      where: { action: 'platform.plan_migration_executed', entityId: r.body[0].id },
    });
    expect(aud.platformUserId).toBeNull();
    expect(aud.after).toMatchObject({ actor: 'system', moved: 1, deferred: 2 });
    expect(aud.reason).toContain(r.body[0].id);

    // ถึงสิ้นรอบ → ใช้ nextPlanVersionId (เฉพาะรายที่ถึง)
    await db.subscription.update({
      where: { tenantId: annual.id },
      data: {
        currentPeriodStart: new Date(Date.now() - 365 * DAY),
        currentPeriodEnd: new Date(Date.now() - 1000),
      },
    });
    // P1-ST3-T05: worker ตัวเดียวของ nextPlanVersionId ที่ถึงสิ้นรอบ = PlanChangeService.applyDue
    // (ลูกค้ารายปีจริงอยู่ในรอบบิล = active — fixture สร้างเป็นทดลองใช้)
    await db.tenant.update({ where: { id: annual.id }, data: { status: 'ACTIVE' } });
    await db.subscription.update({ where: { tenantId: annual.id }, data: { status: 'active' } });
    await app.get(PlanChangeService).applyDue(new Date());
    expect(await subOf(annual.id)).toMatchObject({ planVersionId: toId, nextPlanVersionId: null });
    expect(await subOf(remap.id)).toMatchObject({ planVersionId: v1Id, nextPlanVersionId: toId });
    // trigger: from/to ต้องเป็นแพ็กเกจเดียวกับ plan_code
    const stdV = await db.planVersion.findFirstOrThrow({ where: { planCode: 'std' } });
    await expect(
      db.planMigration.create({
        data: {
          planCode: TP,
          fromPlanVersionId: stdV.id,
          toPlanVersionId: toId,
          effectiveFrom: new Date(),
          notifiedAt: new Date(),
          priceIncrease: false,
          noticeDays: 30,
          reason: 'ทดสอบ trigger ข้ามแพ็กเกจ',
        },
      }),
    ).rejects.toThrow(/plan_migration_invalid/);
  });

  it('review รอบ 2: tenant นับกลุ่มเดียว (อีเมลฉบับเดียว) · next เป็นแพ็กเกจเดียวกัน = ล้างเมื่อย้ายทันที · การย้ายไม่ทับการเปลี่ยนแพ็กเกจที่เกิดพร้อมกัน', async () => {
    const pubs = await db.planVersion.findMany({
      where: { planCode: TP, status: 'published' },
      orderBy: { version: 'asc' },
    });
    const [, v2, v3] = pubs;
    const d1 = await customer('ลูกค้ารอย้ายเวอร์ชันอื่น');
    await db.subscription.update({
      where: { tenantId: d1.id },
      data: { planVersionId: v3!.id, nextPlanVersionId: v2!.id },
    });
    const d = await draft({ pricePerVehicleMonthly: '180.00' });
    const pub = await as()
      .post(`/v1/platform/plan-versions/${d.id}/publish`)
      .send({ reason: 'ลดราคาอีกรอบให้ลูกค้าเดิม' })
      .expect(200);
    const r = await as()
      .post(`/v1/platform/plan-versions/${pub.body.id}/migrations`)
      .send({ fromVersionIds: [ver(v2!.id), ver(v3!.id)], reason: 'ย้ายลูกค้าไปราคาที่ลดลง' })
      .expect(201);
    expect(r.body.map((m: { fromVersion: number }) => m.fromVersion)).toEqual([3]);
    expect(
      await db.emailOutbox.count({
        where: { tenantId: d1.id, template: 'plan_migration_scheduled' },
      }),
    ).toBe(1);
    const v4 = (
      await db.planVersion.findFirstOrThrow({ where: { planCode: TP, version: d.version } })
    ).id;
    expect(await subOf(d1.id)).toMatchObject({ planVersionId: v4, nextPlanVersionId: null });

    // ชนพร้อมกัน: ระหว่างย้าย มีอีกธุรกรรมเปลี่ยนเวอร์ชันของ e1 (ถือ lock แถวอยู่) → การย้ายต้องไม่ทับ
    const e1 = await customer('ลูกค้าเปลี่ยนแพ็กเกจพร้อมกัน');
    const d5 = await draft({ pricePerVehicleMonthly: '170.00' });
    const pub5 = await as()
      .post(`/v1/platform/plan-versions/${d5.id}/publish`)
      .send({ reason: 'ลดราคาอีกรอบให้ลูกค้าเดิม' })
      .expect(200);
    const sched = await as()
      .post(`/v1/platform/plan-versions/${pub5.body.id}/migrations`)
      .send({
        fromVersionIds: [ver(v4)],
        effectiveFrom: new Date(Date.now() + 2 * DAY).toISOString(),
        reason: 'ย้ายลูกค้าไปราคาที่ลดลงล่วงหน้า',
      })
      .expect(201);
    expect(sched.body[0]).toMatchObject({ status: 'scheduled' });
    const other = await db.planVersion.findFirstOrThrow({
      where: { planCode: 'std', status: 'published' },
    });
    let run: Promise<unknown> | undefined;
    await owner.$transaction(
      async (tx) => {
        await tx.subscription.update({
          where: { tenantId: e1.id },
          data: { planVersionId: other.id },
        });
        run = svc().executeDue(new Date(Date.now() + 3 * DAY));
        await new Promise((ok) => setTimeout(ok, 400));
      },
      { timeout: 10_000 },
    );
    // P1-ST3-T05: ลูกค้ารายปีที่ worker (PlanChangeService.applyDue) ใช้ next แล้ว ต่อรอบสัญญาใหม่ (+12 เดือน) → ย้ายตอนสิ้นรอบใหม่ (deferred)
    // แทนการย้ายทันทีด้วยรอบที่หมดไปแล้ว (applyDueNext เดิมไม่เลื่อนรอบ)
    expect(await run).toMatchObject({ executed: 1, moved: 2, deferred: 2 });
    expect((await subOf(e1.id)).planVersionId).toBe(other.id);
    expect((await subOf(d1.id)).planVersionId).not.toBe(v4);
  });

  it('ชื่อ/badge ของเวอร์ชันที่ตั้งวันมีผลอนาคตไม่รั่วไปหน้าราคา · หน้าราคาอ่าน planMeta ของเวอร์ชันที่มีผล · worker sync plan · token preview ไม่สะท้อนใน problem', async () => {
    resetPublicRateLimit();
    const d = await draft({ planMeta: { badge: 'อนาคต', nameTh: 'ชื่ออนาคต' } });
    await as()
      .post(`/v1/platform/plan-versions/${d.id}/publish`)
      .send({
        reason: 'เปลี่ยนชื่อแพ็กเกจล่วงหน้า',
        effectiveFrom: new Date(Date.now() + 2 * DAY).toISOString(),
      })
      .expect(200);
    expect(await db.plan.findUniqueOrThrow({ where: { code: TP } })).toMatchObject({
      badge: 'นิยม',
      nameTh: 'แพ็กเกจกติกา',
    });
    await owner.platformSetting.upsert({
      where: { key: 'pricing.publicVisible' },
      create: { key: 'pricing.publicVisible', value: true },
      update: { value: true },
    });
    // แก้ plan ตรง ๆ (ค่าเพี้ยน) — หน้าราคายังอ่าน planMeta ของเวอร์ชันที่มีผล
    await db.plan.update({ where: { code: TP }, data: { badge: 'ผิด' } });
    const live = await request(app.getHttpServer()).get('/v1/public/plans').expect(200);
    expect((live.body.plans as { code: string }[]).find((p) => p.code === TP)).toMatchObject({
      badge: 'นิยม',
      nameTh: 'แพ็กเกจกติกา',
    });
    expect(await svc().syncPlanMeta()).toBeGreaterThanOrEqual(1);
    expect((await db.plan.findUniqueOrThrow({ where: { code: TP } })).badge).toBe('นิยม');

    const bad = await request(app.getHttpServer())
      .get('/v1/public/plans')
      .query({ preview: 'secret-token-123' })
      .expect(401);
    expect(JSON.stringify(bad.body)).not.toContain('secret-token-123');
  });
});
