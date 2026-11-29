import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signPlatformToken, signPricingPreviewToken } from '../src/auth/tokens';
import { ensureSystemRoles } from '../src/auth/system-roles';
import { encodeId } from '../src/common/ids';
import { resetPublicRateLimit } from '../src/http/public-rate-limit.middleware';
import { EntitlementService } from '../src/modules/entitlements/entitlement.service';
import { PlanMigrationService } from '../src/platform/plan-migration.service';
import { api, bootApp, createTenant, platform, truncateAll } from './helpers';

/**
 * P1-ST4-T03 Console แพ็กเกจ (spec/01 §10.4 — PLT-060, 061, 108, 109)
 * เกณฑ์ตรวจรับ (plan/13): แก้ limit Growth 20 → 30 → เกิดเวอร์ชันใหม่, preview แสดง 30, ลูกค้าเดิมยัง 20 ·
 * ย้ายลูกค้าที่ขึ้นราคาโดยวันมีผล < 30 วัน (planMigration.noticeDays) → 422
 * แคตตาล็อกเป็นข้อมูลอ้างอิง → แพ็กเกจชั่วคราว (`tp_mx_`) = สำเนา Growth v1 ลบด้วย role เจ้าของตารางตอนจบ
 */
describe('Console แพ็กเกจ: feature matrix + preview + ย้ายลูกค้าเดิม (P1-ST4-T03)', () => {
  let app: NestExpressApplication;
  const db = platform();
  const owner = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
  const staff: Record<string, string> = {};
  const staffIds: Record<string, string> = {};
  const TP = `tp_mx_${randomUUID().slice(0, 6)}`;
  const DAY = 864e5;
  let v1 = '';
  let v1Id = '';
  const as = (role: string) => api(app, staff[role]!);
  const pub = (preview?: string) =>
    request(app.getHttpServer())
      .get('/v1/public/plans')
      .query(preview === undefined ? {} : { preview });

  async function dropTemp() {
    const codes = (
      await owner.plan.findMany({
        where: { code: { startsWith: 'tp_mx_' } },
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

  /** tenant บนแพ็กเกจชั่วคราว v1 + owner (รับอีเมลแจ้งย้าย) */
  async function customer(name: string, cycle: 'monthly' | 'annual' = 'monthly') {
    const t = await createTenant(db, name);
    const roles = await ensureSystemRoles(db, t.id);
    const u = await db.appUser.create({
      data: {
        tenantId: t.id,
        email: `owner-${randomUUID().slice(0, 6)}@matrix.test`,
        name: 'เจ้าของ',
        status: 'ACTIVE',
      },
    });
    await db.userRole.create({ data: { tenantId: t.id, userId: u.id, roleId: roles.owner! } });
    await as('SUPER_ADMIN')
      .patch(`/v1/platform/tenants/${encodeId('tenant', t.id)}/plan`)
      .send({ planCode: TP, reason: 'ย้ายแพ็กเกจระหว่างทดสอบ' })
      .expect(200);
    if (cycle === 'annual')
      await db.subscription.update({ where: { tenantId: t.id }, data: { billingCycle: 'annual' } });
    return t;
  }

  /** ร่าง → เผยแพร่ ของแพ็กเกจชั่วคราว */
  async function publishDraft(body: Record<string, unknown>) {
    const d = await as('SUPER_ADMIN')
      .post(`/v1/platform/plans/${TP}/versions`)
      .send({ ...body, reason: 'ปรับแพ็กเกจระหว่างทดสอบ' })
      .expect(201);
    const p = await as('SUPER_ADMIN')
      .post(`/v1/platform/plan-versions/${d.body.id}/publish`)
      .send({ reason: 'เผยแพร่ระหว่างทดสอบ matrix' })
      .expect(200);
    return p.body as { id: string; version: number };
  }

  beforeAll(async () => {
    await truncateAll();
    await dropTemp();
    app = await bootApp();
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
      staffIds[role] = u.id;
      staff[role] = await signPlatformToken({ sub: u.id, role, tv: u.tokenVersion });
    }
    const std = await db.planVersion.findFirstOrThrow({
      where: { planCode: 'std', version: 1 },
      include: { entitlements: true },
    });
    await db.plan.create({
      data: { code: TP, nameTh: 'แพ็กเกจทดสอบ', nameEn: 'Test', sortOrder: 98, badge: 'นิยม' },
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
        // Growth: ฟิลด์เพิ่มเติม 20 ต่อ entity (PLT-064)
        ...(e.featureKey === 'cf' || e.featureKey === 'webhook'
          ? { mode: 'included', limit: 20 }
          : {}),
      })),
    });
    await db.planVersion.update({
      where: { id: v.id },
      data: { status: 'published', publishedAt: new Date() },
    });
    v1Id = v.id;
    v1 = encodeId('planVersion', v.id);
  });
  afterAll(async () => {
    await app.close();
    await owner.platformSetting.deleteMany({ where: { key: 'planMigration.noticeDays' } });
    await dropTemp();
    await owner.$disconnect();
    await db.$disconnect();
  });

  it('เกณฑ์ตรวจรับ: แก้ limit 20 → 30 → เกิดเวอร์ชันใหม่ · preview (endpoint เดียวกับหน้าราคา อ่านร่าง) แสดง 30 · ลูกค้าเดิมยัง 20', async () => {
    resetPublicRateLimit();
    const old = await customer('ลูกค้าเดิม matrix');
    const ent = app.get(EntitlementService);
    expect((await ent.resolve(old.id)).cf?.limit).toBe(20);

    const d = await as('SUPER_ADMIN')
      .post(`/v1/platform/plans/${TP}/versions`)
      .send({
        entitlements: [
          { featureKey: 'cf', mode: 'included', limit: 30 },
          { featureKey: 'webhook', mode: 'included', limit: 30 },
        ],
        planMeta: { badge: 'ใหม่' },
        reason: 'เพิ่มฟิลด์เพิ่มเติมเป็น 30',
      })
      .expect(201);
    expect(d.body).toMatchObject({ version: 2, status: 'draft' });
    expect(d.body.planMeta).toEqual({
      nameTh: 'แพ็กเกจทดสอบ',
      nameEn: 'Test',
      badge: 'ใหม่',
      showOnWeb: true,
    });

    // preview: token จาก Console → GET /v1/public/plans?preview= (หน้าราคาปิดอยู่ก็ดูได้ — pricing.publicVisible = false)
    await pub().expect(404);
    const tok = await as('BILLING').post('/v1/platform/pricing-preview').expect(200);
    expect(tok.body.path).toBe(`/pricing?preview=${encodeURIComponent(tok.body.token)}`);
    const pv = await pub(tok.body.token).expect(200);
    expect(pv.body.preview).toBe(true);
    const i = (pv.body.plans as { code: string }[]).findIndex((p) => p.code === TP);
    expect(pv.body.plans[i]).toMatchObject({ version: 2, badge: 'ใหม่' });
    // ฟิลด์เพิ่มเติม (cf) ไม่แสดงบนหน้าราคา (0187 — R-11) → preview เห็นเท่าหน้าจริง: ตรวจด้วย webhook ที่แสดงบนเว็บ
    const feats = pv.body.features as { key: string; cells: unknown[] }[];
    expect(feats.find((f) => f.key === 'webhook')?.cells[i]).toEqual({ kind: 'limit', limit: 30 });
    expect(feats.some((f) => f.key === 'cf')).toBe(false);

    // บันทึกเป็นเวอร์ชันใหม่ (publish) → v2 เผยแพร่, badge มีผลกับแพ็กเกจ, ลูกค้าเดิมยังอยู่ v1 (limit 20)
    await as('SUPER_ADMIN')
      .post(`/v1/platform/plan-versions/${d.body.id}/publish`)
      .send({ reason: 'เผยแพร่ฟิลด์เพิ่มเติม 30' })
      .expect(200);
    expect((await db.plan.findUniqueOrThrow({ where: { code: TP } })).badge).toBe('ใหม่');
    const sub = await db.subscription.findUniqueOrThrow({ where: { tenantId: old.id } });
    expect(sub.planVersionId).toBe(v1Id);
    ent.invalidate();
    expect((await ent.resolve(old.id)).cf?.limit).toBe(20);
    expect((await ent.resolve(old.id)).webhook?.limit).toBe(20);
    const plans = await as('SUPPORT').get('/v1/platform/plans').expect(200);
    const tp = (
      plans.body as { code: string; current: { version: number; subscribers: number } }[]
    ).find((p) => p.code === TP)!;
    expect(tp.current).toMatchObject({ version: 2, subscribers: 0 });
    // audit การสร้าง/เผยแพร่ เก็บค่าแพ็กเกจ (planMeta) ด้วย
    const aud = await db.platformAuditLog.findMany({
      where: { entityId: d.body.id },
      orderBy: { seq: 'asc' },
    });
    expect(aud.map((a) => a.action)).toEqual([
      'platform.plan_version_created',
      'platform.plan_version_published',
    ]);
  });

  it('preview: ร่างซ่อนแพ็กเกจ (showOnWeb false) → preview ไม่แสดง · token ผิด/ทีมงานถูกปิด → 401 · หน้าจริงไม่อ่านร่าง', async () => {
    resetPublicRateLimit();
    const d = await as('SUPER_ADMIN')
      .post(`/v1/platform/plans/${TP}/versions`)
      .send({
        planMeta: { showOnWeb: false, nameTh: 'ชื่อใหม่' },
        reason: 'ซ่อนแพ็กเกจจากหน้าราคา',
      })
      .expect(201);
    const tok = (await as('SUPPORT').post('/v1/platform/pricing-preview').expect(200)).body.token;
    const pv = await pub(tok).expect(200);
    expect((pv.body.plans as { code: string }[]).some((p) => p.code === TP)).toBe(false);
    // แก้ร่างกลับเป็นแสดง → preview เห็นชื่อใหม่จากร่าง
    await as('SUPER_ADMIN')
      .patch(`/v1/platform/plan-versions/${d.body.id}`)
      .send({ planMeta: { showOnWeb: true }, reason: 'แสดงแพ็กเกจกลับบนหน้าราคา' })
      .expect(200);
    const pv2 = await pub(tok).expect(200);
    expect(
      (pv2.body.plans as { code: string; nameTh: string }[]).find((p) => p.code === TP)?.nameTh,
    ).toBe('ชื่อใหม่');
    // หน้าจริง (เปิดหน้าราคา) อ่านเวอร์ชันที่มีผล + ค่าใน plan — ไม่เห็นร่าง
    await owner.platformSetting.upsert({
      where: { key: 'pricing.publicVisible' },
      create: { key: 'pricing.publicVisible', value: true },
      update: { value: true },
    });
    try {
      const live = await pub().expect(200);
      expect(live.body.preview).toBe(false);
      const p = (live.body.plans as { code: string; nameTh: string; version: number }[]).find(
        (x) => x.code === TP,
      );
      expect(p).toMatchObject({ nameTh: 'แพ็กเกจทดสอบ', version: 2 });
    } finally {
      await owner.platformSetting.deleteMany({ where: { key: 'pricing.publicVisible' } });
    }
    await pub('not-a-token').expect(401);
    // ทีมงานออกจากระบบทุกเครื่อง (tokenVersion +1) → token preview เดิมใช้ไม่ได้
    await db.platformUser.update({
      where: { id: staffIds.SUPPORT! },
      data: { tokenVersion: { increment: 1 } },
    });
    await pub(tok).expect(401);
    const u = await db.platformUser.findUniqueOrThrow({ where: { id: staffIds.SUPPORT! } });
    staff.SUPPORT = await signPlatformToken({ sub: u.id, role: 'SUPPORT', tv: u.tokenVersion });
    expect(await signPricingPreviewToken(u.id, u.tokenVersion)).toBeTruthy();
    // ทิ้งร่างนี้ด้วยการเผยแพร่ (ชื่อใหม่มีผลกับแพ็กเกจ)
    await as('SUPER_ADMIN')
      .post(`/v1/platform/plan-versions/${d.body.id}/publish`)
      .send({ reason: 'เผยแพร่ชื่อใหม่ของแพ็กเกจ' })
      .expect(200);
    expect((await db.plan.findUniqueOrThrow({ where: { code: TP } })).nameTh).toBe('ชื่อใหม่');
  });

  it('เกณฑ์ตรวจรับ: ย้ายลูกค้าที่ขึ้นราคา วันมีผล < 30 วัน → 422 · ≥ 30 วัน → ตั้งได้ + อีเมล · ถึงวัน → ย้าย', async () => {
    const t = await customer('ลูกค้ารอขึ้นราคา');
    const fromId = (await db.subscription.findUniqueOrThrow({ where: { tenantId: t.id } }))
      .planVersionId;
    const up = await publishDraft({ pricePerVehicleMonthly: '300.00' });
    const now = Date.now();

    // บทบาทอื่นตั้งย้ายไม่ได้ (แก้แพ็กเกจ = owner)
    await as('BILLING')
      .post(`/v1/platform/plan-versions/${up.id}/migrations`)
      .send({
        effectiveFrom: new Date(now + 40 * DAY).toISOString(),
        reason: 'ย้ายลูกค้าเดิมขึ้นราคา',
      })
      .expect(403);
    const short = await as('SUPER_ADMIN')
      .post(`/v1/platform/plan-versions/${up.id}/migrations`)
      .send({
        effectiveFrom: new Date(now + 29 * DAY).toISOString(),
        reason: 'ย้ายลูกค้าเดิมขึ้นราคา',
      })
      .expect(422);
    expect(short.body).toMatchObject({ code: 'plan_migration_notice_too_short', noticeDays: 30 });
    // ไม่ส่งวัน = ทันที → ขึ้นราคา = 422 เช่นกัน
    await as('SUPER_ADMIN')
      .post(`/v1/platform/plan-versions/${up.id}/migrations`)
      .send({ reason: 'ย้ายลูกค้าเดิมทันที' })
      .expect(422);

    const at = new Date(now + 31 * DAY);
    const ok = await as('SUPER_ADMIN')
      .post(`/v1/platform/plan-versions/${up.id}/migrations`)
      .send({
        fromVersionIds: [encodeId('planVersion', fromId)],
        effectiveFrom: at.toISOString(),
        message: 'ปรับราคาตามต้นทุนน้ำมัน',
        reason: 'ย้ายลูกค้าเดิมขึ้นราคา',
      })
      .expect(201);
    expect(ok.body).toHaveLength(1);
    expect(ok.body[0]).toMatchObject({
      status: 'scheduled',
      priceIncrease: true,
      noticeDays: 30,
      tenants: 1,
      toVersion: up.version,
      fromVersionId: encodeId('planVersion', fromId),
    });
    const mails = await db.emailOutbox.findMany({
      where: { tenantId: t.id, template: 'plan_migration_scheduled' },
    });
    expect(mails).toHaveLength(1);
    // ยอดต่อเดือนก่อน VAT ที่ใช้ตัดสิน — ไม่มีรถ active/สัญญา → ขั้นต่ำของช่วงรถ (16 คัน: เดิมขั้นต่ำ 4,500 · ใหม่ 16 × 300)
    expect(mails[0]!.textBody).toContain(
      'ยอดค่าบริการต่อเดือนก่อน VAT ที่ 16 คัน: เดิม ฿4,500.00 · ใหม่ ฿4,800.00',
    );
    expect(mails[0]!.textBody).not.toContain('ไม่ต้องดำเนินการ');
    expect(mails[0]!.textBody).toContain('ปรับราคาตามต้นทุนน้ำมัน');
    // ตั้งซ้ำขณะรอมีผล → 409
    await as('SUPER_ADMIN')
      .post(`/v1/platform/plan-versions/${up.id}/migrations`)
      .send({ effectiveFrom: at.toISOString(), reason: 'ย้ายลูกค้าเดิมซ้ำอีกรอบ' })
      .expect(409);

    // ยังไม่ถึงวัน → ไม่ย้าย · ถึงวัน → ย้าย (worker) + ล้าง cache สิทธิ์
    const svc = app.get(PlanMigrationService);
    expect(await svc.executeDue(new Date(now + 30 * DAY))).toEqual({
      executed: 0,
      moved: 0,
      deferred: 0,
    });
    expect(await svc.executeDue(new Date(at.getTime() + 1000))).toEqual({
      executed: 1,
      moved: 1,
      deferred: 0,
    });
    expect(await svc.executeDue(new Date(at.getTime() + 2000))).toEqual({
      executed: 0,
      moved: 0,
      deferred: 0,
    });
    const sub = await db.subscription.findUniqueOrThrow({ where: { tenantId: t.id } });
    expect(sub.planVersionId).not.toBe(fromId);
    expect(encodeId('planVersion', sub.planVersionId)).toBe(up.id);
    const list = await as('SUPPORT').get('/v1/platform/plan-migrations').expect(200);
    expect(list.body[0]).toMatchObject({ id: ok.body[0].id, status: 'executed', movedCount: 1 });
    const aud = await db.platformAuditLog.findMany({
      where: { entityId: ok.body[0].id },
      orderBy: { seq: 'asc' },
    });
    expect(aud.map((a) => a.action)).toEqual([
      'platform.plan_migration_scheduled',
      'platform.plan_migration_executed',
    ]);
  });

  it('ลดราคา → ย้ายทันทีได้ · noticeDays อ่านจากค่าตั้ง · ส่วนลดรายปีลด = ขึ้นราคาเฉพาะลูกค้ารายปี · ยกเลิกต้องมีเหตุผล', async () => {
    const cheap = await customer('ลูกค้ารอลดราคา');
    const down = await publishDraft({ pricePerVehicleMonthly: '250.00' });
    const r = await as('SUPER_ADMIN')
      .post(`/v1/platform/plan-versions/${down.id}/migrations`)
      .send({ reason: 'ย้ายลูกค้าเดิมลดราคาทันที' })
      .expect(201);
    // ต้นทาง = ทุกเวอร์ชันก่อนหน้าที่มีลูกค้า (ลูกค้าเดิม v1 จากข้อแรก + ลูกค้าของข้อก่อน/ข้อนี้) — ลดราคาทุกราย → ย้ายทันที
    expect(r.body.length).toBeGreaterThanOrEqual(2);
    for (const m of r.body) expect(m).toMatchObject({ status: 'executed', priceIncrease: false });
    expect(r.body.reduce((n: number, m: { movedCount: number }) => n + m.movedCount, 0)).toBe(3);
    expect(
      encodeId(
        'planVersion',
        (await db.subscription.findUniqueOrThrow({ where: { tenantId: cheap.id } })).planVersionId,
      ),
    ).toBe(down.id);

    // ลูกค้ารายปี + ส่วนลดรายปีลด 15 → 10 = ขึ้นราคา · ค่าตั้ง noticeDays = 45
    await owner.platformSetting.upsert({
      where: { key: 'planMigration.noticeDays' },
      create: { key: 'planMigration.noticeDays', value: 45 },
      update: { value: 45 },
    });
    // ลูกค้ารายเดือนทั้งหมด: ส่วนลดรายปีลด 15 → 10 ไม่กระทบ → ย้ายทันทีได้
    const monthlyOnly = await publishDraft({ annualDiscountPct: '10.00' });
    const m = await as('SUPER_ADMIN')
      .post(`/v1/platform/plan-versions/${monthlyOnly.id}/migrations`)
      .send({ reason: 'ย้ายลูกค้ารายเดือนลดส่วนลดรายปี' })
      .expect(201);
    expect(m.body).toHaveLength(1);
    expect(m.body[0]).toMatchObject({ status: 'executed', priceIncrease: false, movedCount: 3 });
    // ลูกค้ารายปี: ส่วนลดรายปีลด 10 → 5 = ขึ้นราคา → ต้องแจ้งล่วงหน้า 45 วัน
    const yearly = await customer('ลูกค้ารายปี', 'annual');
    const less = await publishDraft({ annualDiscountPct: '5.00' });
    const now = Date.now();
    const no = await as('SUPER_ADMIN')
      .post(`/v1/platform/plan-versions/${less.id}/migrations`)
      .send({
        effectiveFrom: new Date(now + 31 * DAY).toISOString(),
        reason: 'ย้ายลูกค้ารายปีลดส่วนลด',
      })
      .expect(422);
    expect(no.body.noticeDays).toBe(45);
    const ok = await as('SUPER_ADMIN')
      .post(`/v1/platform/plan-versions/${less.id}/migrations`)
      .send({
        effectiveFrom: new Date(now + 46 * DAY).toISOString(),
        reason: 'ย้ายลูกค้ารายปีลดส่วนลด',
      })
      .expect(201);
    expect(ok.body[0]).toMatchObject({ priceIncrease: true, noticeDays: 45, tenants: 4 });

    // ยกเลิก: SUPPORT ไม่ได้ · เหตุผลสั้น 422 · owner ยกเลิกได้ · ยกเลิกซ้ำ 409 · ลูกค้าไม่ถูกย้าย
    const id = ok.body[0].id as string;
    await as('SUPPORT')
      .post(`/v1/platform/plan-migrations/${id}/cancel`)
      .send({ reason: 'ลูกค้าขอเลื่อนการปรับราคา' })
      .expect(403);
    await as('SUPER_ADMIN')
      .post(`/v1/platform/plan-migrations/${id}/cancel`)
      .send({ reason: 'สั้น' })
      .expect(422);
    const c = await as('SUPER_ADMIN')
      .post(`/v1/platform/plan-migrations/${id}/cancel`)
      .send({ reason: 'ลูกค้าขอเลื่อนการปรับราคา' })
      .expect(200);
    expect(c.body).toMatchObject({
      status: 'cancelled',
      cancelReason: 'ลูกค้าขอเลื่อนการปรับราคา',
    });
    await as('SUPER_ADMIN')
      .post(`/v1/platform/plan-migrations/${id}/cancel`)
      .send({ reason: 'ลูกค้าขอเลื่อนการปรับราคา' })
      .expect(409);
    expect(await app.get(PlanMigrationService).executeDue(new Date(now + 47 * DAY))).toEqual({
      executed: 0,
      moved: 0,
      deferred: 0,
    });
    // แจ้งยกเลิกถึงลูกค้าที่ได้รับอีเมลแจ้งย้าย
    expect(
      await db.emailOutbox.count({
        where: { tenantId: yearly.id, template: 'plan_migration_cancelled' },
      }),
    ).toBe(1);
    expect(
      encodeId(
        'planVersion',
        (await db.subscription.findUniqueOrThrow({ where: { tenantId: yearly.id } })).planVersionId,
      ),
    ).not.toBe(less.id);
  });

  it('validation: ปลายทางยังเป็นร่าง → 422 · ต้นทางไม่ใช่เวอร์ชันก่อนหน้าของแพ็กเกจ → 422 · ไม่มีลูกค้า → []', async () => {
    const d = await as('SUPER_ADMIN')
      .post(`/v1/platform/plans/${TP}/versions`)
      .send({ reason: 'ร่างไว้ทดสอบการย้าย' })
      .expect(201);
    const r1 = await as('SUPER_ADMIN')
      .post(`/v1/platform/plan-versions/${d.body.id}/migrations`)
      .send({ reason: 'ย้ายไปเวอร์ชันร่าง' })
      .expect(422);
    expect(r1.body.errors[0]).toMatchObject({ field: 'id', code: 'not_published' });
    const plans = await as('SUPER_ADMIN').get('/v1/platform/plans').expect(200);
    const tp = (
      plans.body as { code: string; current: { id: string }; versions: { id: string }[] }[]
    ).find((p) => p.code === TP)!;
    const stdV = (plans.body as { code: string; current: { id: string } }[]).find(
      (p) => p.code === 'std',
    )!.current.id;
    const r2 = await as('SUPER_ADMIN')
      .post(`/v1/platform/plan-versions/${tp.current.id}/migrations`)
      .send({ fromVersionIds: [stdV], reason: 'ย้ายข้ามแพ็กเกจไม่ได้' })
      .expect(422);
    expect(r2.body.errors[0].code).toBe('invalid_from_version');
    // v1 ไม่มีลูกค้าเหลือแล้ว (ย้ายไปหมด) → ระบุต้นทาง = 422 no_subscribers · ไม่ระบุ = []
    await as('SUPER_ADMIN')
      .post(`/v1/platform/plan-versions/${tp.current.id}/migrations`)
      .send({ fromVersionIds: [v1], reason: 'ย้ายลูกค้า v1 ที่ไม่มีแล้ว' })
      .expect(422);
    await as('SUPER_ADMIN')
      .post(`/v1/platform/plan-versions/${encodeId('planVersion', randomUUID())}/migrations`)
      .send({ reason: 'ย้ายไปเวอร์ชันที่ไม่มีอยู่' })
      .expect(404);
  });
});
