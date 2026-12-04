import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaClient } from '@prisma/client';
import {
  API_KEY_SCOPES,
  BILLING_MANAGE_SCOPE,
  BILLING_VIEW_SCOPE,
  estimateMonthlyBill,
  SYSTEM_ROLES,
} from '@tms/domain';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Clock } from '../src/common/clock';
import { encodeId } from '../src/common/ids';
import { moduleState } from '../src/modules/billing-account/billing-account.service';
import { EntitlementService } from '../src/modules/entitlements/entitlement.service';
import { ensureSubscription } from '../src/modules/entitlements/subscription';
import { createTenantWithDefaults } from '../src/modules/tenants/bootstrap';
import {
  api,
  bootApp,
  platform,
  platformInvoiceWithPdf,
  tokenFor,
  truncateAll,
  validTaxId,
} from './helpers';

/**
 * P1-ST3-T03 หน้า "แพ็กเกจและการเรียกเก็บเงิน" ฝั่งลูกค้า (spec/01 §8 · docs/02 §5 · ต้นแบบ v4 `billing`)
 * เกณฑ์ตรวจรับ: แพ็กเกจ 20 คัน ใช้ 12 → 12/20 + รายการ 12 ทะเบียน · ผู้ใช้ไม่มี `billing.view` → 403
 * (เมนู/หน้าเว็บ: apps/web/src/features/billing-account/BillingAccountPage.test.tsx)
 */
describe('สิทธิ์ billing (pure)', () => {
  it('billing.view = owner/admin/accounting · billing.manage = owner/admin · key ได้แค่ดู', () => {
    expect(BILLING_VIEW_SCOPE).toBe('billing:read');
    expect(BILLING_MANAGE_SCOPE).toBe('billing:write');
    const has = (r: keyof typeof SYSTEM_ROLES, p: string) =>
      (SYSTEM_ROLES[r].permissions as string[]).includes(p);
    expect(
      (Object.keys(SYSTEM_ROLES) as (keyof typeof SYSTEM_ROLES)[]).filter((r) =>
        has(r, 'billing:read'),
      ),
    ).toEqual(['owner', 'admin', 'accounting']);
    expect(
      (Object.keys(SYSTEM_ROLES) as (keyof typeof SYSTEM_ROLES)[]).filter((r) =>
        has(r, 'billing:write'),
      ),
    ).toEqual(['owner', 'admin']);
    expect(API_KEY_SCOPES).toContain('billing:read');
    expect(API_KEY_SCOPES).not.toContain('billing:write');
  });
  it('สถานะแถวโมดูล: ✓ / add-on / สิทธิ์พิเศษ / ซื้อเพิ่มได้ / 🔒 / ปิดโดยผู้ให้บริการ', () => {
    expect(moduleState(true, 'included', false)).toBe('included');
    expect(moduleState(true, 'included', true)).toBe('included');
    expect(moduleState(true, 'not_available', true)).toBe('grant');
    expect(moduleState(true, 'addon', false)).toBe('addon');
    expect(moduleState(false, 'addon', false)).toBe('addon_available');
    expect(moduleState(false, 'not_available', false)).toBe('locked');
    expect(moduleState(false, undefined, false)).toBe('locked');
    expect(moduleState(false, 'included', false)).toBe('revoked');
  });
});

describe('หน้าแพ็กเกจและการเรียกเก็บเงิน — /v1/billing/* (P1-ST3-T03)', () => {
  let app: NestExpressApplication;
  const db = platform();
  const owner = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
  let ent: EntitlementService;
  const NOW = new Date('2026-11-20T10:00:00+07:00');
  let a: string;
  let b: string;
  let tokA: string;
  let tokB: string;
  const TP = `tp_${randomUUID().slice(0, 8)}`;
  /** แพ็กเกจชั่วคราวที่ค้างจากรอบก่อน — ลบก่อนเริ่มและตอนจบ (แบบ platform-plans.test.ts) */
  async function dropTempPlans() {
    const temp = {
      OR: [{ code: { startsWith: 'tp_' } }, { code: { startsWith: 't' }, nameTh: 'แพ็กเกจทดสอบ' }],
    };
    const codes = (await owner.plan.findMany({ where: temp, select: { code: true } })).map(
      (p) => p.code,
    );
    if (!codes.length) return;
    await owner.tenant.deleteMany({ where: { planCode: { in: codes } } });
    await owner.subscription.deleteMany({ where: { planVersion: { planCode: { in: codes } } } });
    await owner.planVersion.deleteMany({ where: { planCode: { in: codes } } });
    await owner.plan.deleteMany({ where: { code: { in: codes } } });
  }

  async function vehicles(tenantId: string, own: number, sub: number) {
    const rows = [
      ...Array.from({ length: own }, (_, i) => ({ k: `70-${1000 + i}`, sub: false })),
      ...Array.from({ length: sub }, (_, i) => ({ k: `71-${2000 + i}`, sub: true })),
    ];
    await owner.activeVehicleUsage.createMany({
      data: rows.map((r) => ({
        tenantId,
        period: '2026-11',
        plateNormalized: r.k.replace('-', ''),
        plate: r.k,
        subcontract: r.sub,
        rule: 'trip_started',
        firstCountedAt: new Date('2026-11-05T10:00:00+07:00'),
      })),
    });
  }

  beforeAll(async () => {
    await truncateAll();
    await dropTempPlans();
    app = await bootApp();
    app.get(Clock).set(NOW);
    ent = app.get(EntitlementService);
    a = (
      await createTenantWithDefaults(db, {
        name: `บริษัท แพ็กเกจ ${randomUUID().slice(0, 6)} จำกัด`,
        status: 'ACTIVE',
      })
    ).id;
    b = (await createTenantWithDefaults(db, { name: 'บริษัท อื่น จำกัด', status: 'ACTIVE' })).id;
    // Starter (เพดานรถ 20 ตามสัญญา) · ใช้ 12 คัน (รถบริษัท 10 + รถร่วม 2)
    await db.tenant.update({ where: { id: a }, data: { planCode: 'start', vehicleQuota: 20 } });
    const v = await db.planVersion.findFirstOrThrow({
      where: { planCode: 'start', status: 'published' },
      orderBy: { version: 'desc' },
    });
    await owner.subscription.update({
      where: { tenantId: a },
      data: { planVersionId: v.id, status: 'active' },
    });
    await vehicles(a, 10, 2);
    ent.invalidate(a);
    tokA = await tokenFor(a, 'billing:read master:read');
    tokB = await tokenFor(b, 'billing:read');
  });
  afterAll(async () => {
    app.get(Clock).set(null);
    await app.close();
    await dropTempPlans();
    await owner.$disconnect();
    await db.$disconnect();
  });

  it('แพ็กเกจ 20 คัน ใช้ 12 → แถบ 12/20 · รายการทะเบียน 12 คันด้วยสิทธิ์ billing:read', async () => {
    const r = await api(app, tokA).get('/v1/billing/summary').expect(200);
    expect(r.body.usage).toMatchObject({
      period: '2026-11',
      activeVehicles: 12,
      ownVehicles: 10,
      subcontractVehicles: 2,
      vehicleLimit: 20,
      connectorEnabled: false,
      apiEnabled: false,
    });
    expect(r.body.plan).toMatchObject({ code: 'start', name: 'Starter', keptPrice: false });
    expect(r.body).toMatchObject({ status: 'active', billingCycle: 'monthly', canManage: false });
    expect(r.body.paymentMethods).toEqual(['transfer']);
    // ดูรายการทะเบียนได้ด้วย billing:read อย่างเดียว (ไม่ต้องมี master:read)
    const list = await api(app, await tokenFor(a, 'billing:read'))
      .get('/v1/usage/active-vehicles')
      .expect(200);
    expect(list.body.activeVehicles).toBe(12);
    expect(list.body.data).toHaveLength(12);
  });

  it('ประมาณการ = estimateMonthlyBill ของ domain (ตัวเดียวกับ Console) จากราคาเวอร์ชันของบริษัท', async () => {
    const r = await api(app, tokA).get('/v1/billing/summary').expect(200);
    const v = await db.planVersion.findFirstOrThrow({
      where: { planCode: 'start', version: r.body.plan.version },
    });
    const weight = (await db.platformSetting.findUnique({ where: { key: 'usage.subconWeight' } }))
      ?.value as string | undefined;
    const e = estimateMonthlyBill({
      cycle: 'monthly',
      pricePerVehicleMonthly: v.pricePerVehicleMonthly?.toFixed(2) ?? null,
      minimumMonthly: v.minimumMonthly?.toFixed(2) ?? null,
      annualDiscountPct: v.annualDiscountPct.toFixed(2),
      volumeTiers: (v.volumeTiers as never) ?? [],
      committedVehicles: null,
      ownVehicles: 10,
      subcontractVehicles: 2,
      subconWeight: weight ?? '1.00',
    });
    expect(r.body.estimate).toMatchObject({
      priced: true,
      billableVehicles: e.billableVehicles,
      subtotal: e.subtotal,
      vatEstimate: e.vatEstimate,
      minimumApplied: e.minimumApplied,
    });
    expect(r.body.plan.pricePerVehicleMonthly).toBe(v.pricePerVehicleMonthly!.toFixed(2));
  });

  it('ตารางโมดูล: ✓ ในแพ็กเกจ · 🔒 พร้อมแพ็กเกจแรกที่มี · override grant = สิทธิ์พิเศษ · ไม่มีหมวดโควตา/ฟีเจอร์นอกเฟส', async () => {
    await db.tenantEntitlementOverride.create({
      data: {
        tenantId: a,
        featureKey: 'webhook',
        mode: 'grant',
        reason: 'ทดลอง webhook ให้ลูกค้า',
      },
    });
    ent.invalidate(a);
    const r = await api(app, tokA).get('/v1/billing/summary').expect(200);
    const m = Object.fromEntries(
      (r.body.modules as { key: string; state: string; planName: string | null }[]).map((x) => [
        x.key,
        x,
      ]),
    );
    expect(m.so).toMatchObject({ state: 'included', comingSoon: false });
    expect(m.report).toMatchObject({ state: 'included', comingSoon: false });
    // PLAN §11 ข้อ 2: ยังไม่มีโมดูลจริง → ป้าย "เร็ว ๆ นี้" · state ตามสิทธิ์แพ็กเกจเดิม (ไม่เปลี่ยน)
    expect(m.portal).toMatchObject({ comingSoon: true });
    expect(m.report_adv).toMatchObject({ comingSoon: true });
    // P1-ST5-T06 (0217): `conn` = ฟีเจอร์รวม ไม่แสดง · connector บัญชี (`conn_acct`) = ซื้อเพิ่ม
    expect(m.conn).toBeUndefined();
    expect(m.conn_acct).toMatchObject({ state: 'locked', comingSoon: true }); // รอ X-02 (DECISION lead 5 ธ.ค.)
    expect(m.multi).toMatchObject({ state: 'locked', planName: 'Business' });
    expect(m.webhook).toMatchObject({ state: 'grant' });
    // R-11: หมวดโควตา + ฟีเจอร์ที่ไม่ขายในเฟส 1 ไม่อยู่ในตาราง
    for (const k of ['veh', 'users', 'track', 'cf', 'fleet', 'fleetx'])
      expect(m[k]).toBeUndefined();
  });

  it('ราคาเดิม: มีเวอร์ชันใหม่ของแพ็กเกจแต่บริษัทยังอยู่เวอร์ชันเดิม → keptPrice + ราคาใหม่สำหรับลูกค้าใหม่', async () => {
    // แพ็กเกจชั่วคราว (สำเนา Business v1) — ไม่แตะแคตตาล็อกจริง · ลบใน afterAll (dropTempPlans)
    const biz = await db.planVersion.findFirstOrThrow({
      where: { planCode: 'biz', version: 1 },
      include: { entitlements: true },
    });
    await db.plan.create({ data: { code: TP, nameTh: 'แพ็กเกจทดสอบ', sortOrder: 99 } });
    const mk = async (version: number, price: string, effectiveFrom: Date) => {
      const v = await db.planVersion.create({
        data: {
          planCode: TP,
          version,
          pricePerVehicleMonthly: price,
          minimumMonthly: biz.minimumMonthly,
          annualDiscountPct: biz.annualDiscountPct,
          vehicleMin: biz.vehicleMin,
          vehicleMax: biz.vehicleMax,
          effectiveFrom,
        },
      });
      await db.planEntitlement.createMany({
        data: biz.entitlements.map((e) => ({ ...e, planVersionId: v.id })),
      });
      return db.planVersion.update({
        where: { id: v.id },
        data: { status: 'published', publishedAt: new Date() },
      });
    };
    const v1 = await mk(1, '220.00', new Date(Date.now() - 120_000));
    const c = await db.$transaction(async (tx) => {
      const t = await tx.tenant.create({ data: { name: 'บริษัท ราคาเดิม จำกัด', planCode: TP } });
      await ensureSubscription(tx, t.id);
      return t.id;
    });
    await mk(2, '240.00', new Date(Date.now() - 60_000));
    ent.invalidate(c);
    const r = await api(app, await tokenFor(c, 'billing:read'))
      .get('/v1/billing/summary')
      .expect(200);
    expect(r.body.plan).toMatchObject({
      code: TP,
      version: v1.version,
      pricePerVehicleMonthly: '220.00',
      keptPrice: true,
      currentVersion: 2,
      currentPricePerVehicleMonthly: '240.00',
    });
  });

  it('ผู้ใช้ไม่มี billing.view → 403 ทุก endpoint · billing.view แก้ข้อมูลผู้ซื้อไม่ได้ (ต้อง billing.manage)', async () => {
    const no = await tokenFor(a, 'orders:read master:read settings:write');
    for (const p of ['/v1/billing/summary', '/v1/billing/invoices', '/v1/billing/contact']) {
      const r = await api(app, no).get(p);
      expect(r.status, p).toBe(403);
    }
    await api(app, tokA)
      .put('/v1/billing/contact')
      .send({
        name: 'x',
        taxId: validTaxId(1),
        branchCode: '00000',
        address: 'x',
        emails: ['a@b.co'],
      })
      .expect(403);
    // ผู้จัดการแพ็กเกจเห็น canManage
    const mg = await api(app, await tokenFor(a, 'billing:read billing:write'))
      .get('/v1/billing/summary')
      .expect(200);
    expect(mg.body.canManage).toBe(true);
  });

  it('เอกสารจากผู้ให้บริการระบบ: ของบริษัทตัวเองเท่านั้น · ไม่รวมใบ void · PDF ดาวน์โหลดได้ · บริษัทอื่น 404', async () => {
    const withPdf = await platformInvoiceWithPdf(db, a, 1, {
      issueDate: new Date('2026-11-01T00:00:00Z'),
      dueDate: new Date('2026-11-08T00:00:00Z'),
    });
    await platformInvoiceWithPdf(
      db,
      a,
      2,
      {
        period: '2026-09',
        issueDate: new Date('2026-10-01T00:00:00Z'),
        dueDate: new Date('2026-10-08T00:00:00Z'),
        status: 'paid',
        paidAmount: '1070.00',
        paidAt: new Date('2026-10-05T00:00:00Z'),
      },
      false,
    );
    await platformInvoiceWithPdf(
      db,
      a,
      3,
      {
        status: 'void',
        voidedAt: new Date(),
        voidReason: 'บันทึกยอดผิด บันทึกใหม่แทน',
      },
      false,
    );
    await platformInvoiceWithPdf(db, b, 4);

    const r = await api(app, tokA).get('/v1/billing/invoices').expect(200);
    expect(r.body.data.map((x: { status: string }) => x.status)).toEqual(['open', 'paid']);
    expect(r.body.data[0]).toMatchObject({
      id: encodeId('platformInvoice', withPdf),
      total: '1070.00',
      overdue: true, // ครบกำหนด 8 พ.ย. < วันนี้ 20 พ.ย.
      hasPdf: true,
    });
    expect(r.body.data[1]).toMatchObject({ hasPdf: false, overdue: false });

    const pdf = await api(app, tokA)
      .get(`/v1/billing/invoices/${encodeId('platformInvoice', withPdf)}/pdf`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect((pdf.body as Buffer).subarray(0, 5).toString('latin1')).toBe('%PDF-');
    // บริษัทอื่น → 404 (ไม่ใช่ 403) · ใบไม่มี PDF → 404
    await api(app, tokB)
      .get(`/v1/billing/invoices/${encodeId('platformInvoice', withPdf)}/pdf`)
      .expect(404);
    const listB = await api(app, tokB).get('/v1/billing/invoices').expect(200);
    expect(listB.body.data).toHaveLength(1);
    // ใบที่มี PDF แล้วถูก void ภายหลัง → ดาวน์โหลดไม่ได้ (404) และไม่อยู่ในรายการ
    const voided = await platformInvoiceWithPdf(db, a, 5);
    await db.platformInvoice.update({
      where: { id: voided },
      data: { status: 'void', voidedAt: new Date(), voidReason: 'บันทึกยอดผิด บันทึกใหม่แทน' },
    });
    await api(app, tokA)
      .get(`/v1/billing/invoices/${encodeId('platformInvoice', voided)}/pdf`)
      .expect(404);
    expect(
      (await api(app, tokA).get('/v1/billing/invoices').expect(200)).body.data.map(
        (x: { id: string }) => x.id,
      ),
    ).not.toContain(encodeId('platformInvoice', voided));
  });

  it('Sandbox (key tk_test_) → 403 billing_sandbox_unavailable · UI ไม่สลับโหมด · API key ขอ billing:write ไม่ได้', async () => {
    const u = await db.appUser.create({
      data: {
        tenantId: b,
        email: `owner-${randomUUID().slice(0, 6)}@bill.test`,
        name: 'เจ้าของ',
        status: 'ACTIVE',
      },
    });
    // บริษัท b (แพ็กเกจที่มี Open API — Starter ของ a ออก API key ไม่ได้)
    const admin = await tokenFor(b, '*', u.id);
    const k = await api(app, admin)
      .post('/v1/api-keys')
      .set('X-Tms-Mode', 'test')
      .send({ name: 'sandbox อ่านแพ็กเกจ', mode: 'test', scopes: ['billing:read'] })
      .expect(201);
    // ผู้ใช้ (UI): route นี้ไม่ใช่ @SandboxAware → header X-Tms-Mode ไม่มีผล ได้ข้อมูลบริษัทจริงเสมอ
    const ui = await api(app, admin)
      .get('/v1/billing/summary')
      .set('X-Tms-Mode', 'test')
      .expect(200);
    expect(ui.body.plan.code).toBeTruthy();
    const viaKey = await request(app.getHttpServer())
      .get('/v1/billing/summary')
      .set('Authorization', `Bearer ${k.body.secret}`);
    expect(viaKey.status).toBe(403);
    expect(viaKey.body.code).toBe('billing_sandbox_unavailable');
    // billing:write ให้ API key ไม่ได้ (แบบ settings:write) · billing:read ได้
    const w = await api(app, admin)
      .post('/v1/api-keys')
      .send({ name: 'ห้าม billing:write', scopes: ['billing:write'] });
    expect(w.status).toBe(422);
    expect(w.body.errors[0].code).toBe('unknown_scope');
    await api(app, admin)
      .post('/v1/api-keys')
      .send({ name: 'อ่านแพ็กเกจ', scopes: ['billing:read'] })
      .expect(201);
  });

  it('ข้อมูลผู้ซื้อ: ค่าเริ่มจากนิติบุคคล · บันทึก (billing.manage) + audit · ตรวจเลขผู้เสียภาษี/อีเมล · If-Match เก่า → 412', async () => {
    const mg = await tokenFor(
      a,
      'billing:read billing:write',
      '0000a11c-0000-4000-8000-00000000b111',
    );
    const g = await api(app, mg).get('/v1/billing/contact').expect(200);
    expect(g.body).toMatchObject({ isDefault: true, branchCode: '00000' });
    expect(g.headers.etag).toBe('"0"');

    const bad = await api(app, mg)
      .put('/v1/billing/contact')
      .send({
        name: 'บจก. ก',
        taxId: '1234567890123',
        branchCode: '0',
        address: 'x',
        emails: ['ok@x.co', 'OK@x.co', 'nope'],
      })
      .expect(422);
    expect(bad.body.errors.map((e: { field: string }) => e.field).sort()).toEqual(
      ['branchCode', 'emails[2]', 'taxId'].sort(),
    );

    const body = {
      name: 'บริษัท แพ็กเกจ จำกัด',
      taxId: validTaxId(42),
      branchCode: '00001',
      address: '99 ถ.สุขุมวิท คลองเตย กรุงเทพมหานคร 10110',
      emails: ['Billing@Example.co.th', 'acc@example.co.th', 'billing@example.co.th'],
    };
    const p = await api(app, mg)
      .put('/v1/billing/contact')
      .set('If-Match', '"0"')
      .send(body)
      .expect(200);
    expect(p.body).toMatchObject({
      isDefault: false,
      branchCode: '00001',
      emails: ['billing@example.co.th', 'acc@example.co.th'],
    });
    expect(p.headers.etag).toBe('"1"');
    await api(app, mg).put('/v1/billing/contact').set('If-Match', '"0"').send(body).expect(412);
    const audit = await owner.auditLog.findFirstOrThrow({
      where: { tenantId: a, entityType: 'billing_contact' },
    });
    expect(audit.action).toBe('billing_contact.created');
    // บริษัทอื่นไม่เห็นข้อมูลของ A
    const gb = await api(app, tokB).get('/v1/billing/contact').expect(200);
    expect(gb.body.isDefault).toBe(true);
    expect(gb.body.taxId).not.toBe(body.taxId);
  });
});
