import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { signPlatformToken } from '../src/auth/tokens';
import { encodeId, tryDecodeId } from '../src/common/ids';
import { EntitlementService } from '../src/modules/entitlements/entitlement.service';
import { ensureSubscription } from '../src/modules/entitlements/subscription';
import type { ConnectorConfigField, MasterCodeReadiness } from '../src/modules/erp/erp-adapter';
import { ErpAdapterRegistry } from '../src/modules/erp/erp-adapter.registry';
import { ERP_SINK } from '../src/modules/erp/erp-adapter.sink';
import { DocumentReconcileService } from '../src/modules/erp/document-reconcile.service';
import { PaymentStatusPullService } from '../src/modules/erp/payment-status-pull.service';
import { DbService } from '../src/db/db.service';
import { OutboxDispatcher } from '../src/modules/integration/outbox.dispatcher';
import { OutboxService } from '../src/modules/integration/outbox.service';
import { FakeErpAdapter, GOOD_KEY } from './fake-erp-adapter';
import { api, bootApp, platform, tokenFor, truncateAll } from './helpers';

/**
 * P1-ST5-T06 ขั้นตั้งค่า connector บัญชี (plan/13 · R-09 · docs/02 §5/§7 เกณฑ์ ข · docs/04 G3)
 * ใช้ adapter ทดสอบที่ประกาศ `entitlement` + ช่อง environment (รูปเดียวกับ FlowAccount) — FlowAccount/PEAK ตัวจริงยังไม่ลงทะเบียน (X-02/X-03)
 * เกณฑ์ตรวจรับ: ลูกค้าเปิดใช้ได้เองโดยไม่ต้องให้ Innovera ใส่ credential · Console แสดงเวลาตั้งค่าเป็นวันทำการ (ปฏิทินวันหยุด)
 */
class SetupAdapter extends FakeErpAdapter {
  readonly entitlement = { feature: 'conn_acct', minTier: 'growth' as const };
  override readonly configFields: readonly ConnectorConfigField[] = [
    {
      key: 'environment',
      secret: false,
      required: true,
      kind: 'string',
      options: ['sandbox', 'production'],
    },
    { key: 'apiKey', secret: true, required: true, kind: 'string' },
  ];
  /** ต้องมีผังสินค้า/บริการก่อนส่งเอกสาร — ยังไม่นำเข้า = ผังรหัสไม่ครบ (ไม่ขวางการเปิดใช้) */
  pushReadiness(): MasterCodeReadiness {
    return { refs: [], catalogues: ['ITEM'] };
  }
}

describe('ขั้นตั้งค่า connector บัญชี (P1-ST5-T06)', () => {
  let app: NestExpressApplication;
  const plat = platform();
  const owner = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
  const adapter = new SetupAdapter('fake-acct', ['pushInvoice', 'fetchDocument']);
  const plain = new FakeErpAdapter('fake-plain', ['pushInvoice', 'fetchDocument']);
  const staff: Record<string, string> = {};
  const R = 'เปิด add-on การเชื่อมต่อบัญชีให้ลูกค้า';
  let connAddOn: string;
  let tenantId: string;
  let tenantKey: string;
  let token: string;
  let readToken: string;
  let starterToken: string;

  const as = (role: string) => {
    const h = (r: request.Test) => r.set('Authorization', `Bearer ${staff[role]!}`);
    const srv = () => app.getHttpServer();
    return {
      get: (p: string) => h(request(srv()).get(p)),
      post: (p: string, b: object) => h(request(srv()).post(p)).send(b),
    };
  };

  async function tenant(name: string, planCode: string) {
    const t = await plat.$transaction(async (tx) => {
      const t = await tx.tenant.create({ data: { name, planCode, status: 'ACTIVE' } });
      await ensureSubscription(tx, t.id);
      return t;
    });
    app.get(EntitlementService).invalidate(t.id);
    return t.id;
  }

  async function user(tid: string, scope = '*') {
    const u = await plat.appUser.create({
      data: {
        tenantId: tid,
        email: `u-${randomUUID().slice(0, 8)}@setup.test`,
        name: 'ผู้ดูแล ทดสอบ',
        status: 'ACTIVE',
      },
    });
    return tokenFor(tid, scope, u.id);
  }

  const get = async (id: string) =>
    (await api(app, token).get(`/v1/connectors/${id}`).expect(200)).body as {
      version: number;
      status: string;
      sandboxVerifiedAt: string | null;
    };

  beforeAll(async () => {
    await truncateAll();
    app = await bootApp();
    const reg = app.get(ErpAdapterRegistry);
    reg.replace(adapter);
    reg.replace(plain);
    for (const role of ['SUPER_ADMIN', 'BILLING', 'SUPPORT'] as const) {
      const p = await plat.platformUser.create({
        data: {
          email: `${role.toLowerCase()}-${randomUUID().slice(0, 6)}@innovera.test`,
          name: `ทีม ${role}`,
          role,
          passwordHash: 'x',
          totpSecret: 'x',
        },
      });
      staff[role] = await signPlatformToken({ sub: p.id, role, tv: p.tokenVersion });
    }
    connAddOn = (
      (await as('SUPPORT').get('/v1/platform/add-ons').expect(200)).body as {
        id: string;
        code: string;
      }[]
    ).find((a) => a.code === 'accounting_connector')!.id;
    tenantId = await tenant('บริษัท ตั้งค่าบัญชีเอง จำกัด', 'std');
    tenantKey = encodeId('tenant', tenantId);
    token = await user(tenantId);
    readToken = await user(tenantId, 'settings:read');
    starterToken = await user(await tenant('บริษัท แพ็กเกจเริ่มต้น จำกัด', 'start'));
  });
  afterAll(async () => {
    await owner.subscriptionAddOn.deleteMany({});
    await owner.platformSetting.deleteMany({ where: { key: 'ops.holidays' } });
    await app.close();
    await plat.$disconnect();
    await owner.$disconnect();
  });

  it('การ์ด: แพ็กเกจที่ไม่มีการเชื่อมต่อ = 403 (ไม่มีการ์ด) · ทีมงานเปิด add-on แล้วลูกค้าเห็นการ์ด + ป้ายขั้นตั้งค่า · COMING_SOON คงเดิม', async () => {
    await api(app, starterToken).get('/v1/connectors/adapters').expect(403);
    // QA MAJOR-1 (docs/02 §3.1): Growth ไม่รวม connector โปรแกรมบัญชี — ยังไม่ซื้อ add-on = ไม่มีการ์ด · สร้างไม่ได้
    const before = (await api(app, token).get('/v1/connectors/adapters').expect(200)).body.data as {
      key: string;
      entitled: boolean;
    }[];
    expect(before.find((a) => a.key === 'fake-acct')!.entitled).toBe(false);
    expect(before.find((a) => a.key === 'fake-plain')!.entitled).toBe(true);
    const denied = await api(app, token)
      .post('/v1/connectors')
      .send({
        adapterKey: 'fake-acct',
        settings: { environment: 'sandbox' },
        credentials: { apiKey: GOOD_KEY },
      });
    expect(denied.status, JSON.stringify(denied.body)).toBe(403);
    expect(denied.body.code).toBe('feature_not_in_plan');
    await as('BILLING')
      .post(`/v1/platform/tenants/${tenantKey}/add-ons`, { addOnId: connAddOn, reason: R })
      .expect(201);
    const list = (await api(app, token).get('/v1/connectors/adapters').expect(200)).body.data as {
      key: string;
      entitled: boolean;
      setupFlow: boolean;
      sandboxFirst: boolean;
      availability: string;
    }[];
    expect(list.find((a) => a.key === 'fake-acct')).toMatchObject({
      availability: 'AVAILABLE',
      entitled: true,
      setupFlow: true,
      sandboxFirst: true,
    });
    // adapter เดิมไม่ใช้ขั้นตั้งค่า · FlowAccount/PEAK ยังเป็น "เร็ว ๆ นี้"
    expect(list.find((a) => a.key === 'fake-plain')).toMatchObject({
      setupFlow: false,
      sandboxFirst: false,
    });
    expect(list.find((a) => a.key === 'demo')).toMatchObject({ setupFlow: false });
    for (const k of ['flowaccount', 'peak'])
      expect(list.find((a) => a.key === k)).toMatchObject({ availability: 'COMING_SOON' });
  });

  let conId: string;

  it('ลูกค้า (owner/admin) ใส่ credential เอง — ผู้มีสิทธิ์อ่านอย่างเดียวทำไม่ได้ · credential ไม่ส่งกลับ', async () => {
    await api(app, readToken)
      .post('/v1/connectors')
      .send({
        adapterKey: 'fake-acct',
        settings: { environment: 'production' },
        credentials: { apiKey: GOOD_KEY },
      })
      .expect(403);
    const r = await api(app, token)
      .post('/v1/connectors')
      .send({
        adapterKey: 'fake-acct',
        taxDocumentOwner: 'TMS',
        settings: { environment: 'production' },
        credentials: { apiKey: GOOD_KEY },
      });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    conId = r.body.id;
    expect(r.body).toMatchObject({
      status: 'PAUSED',
      credentialKeys: ['apiKey'],
      sandboxVerifiedAt: null,
    });
    expect(JSON.stringify(r.body)).not.toContain(GOOD_KEY);
    const row = await plat.connector.findUniqueOrThrow({
      where: { id: tryDecodeId('connector', conId)! },
    });
    expect(row.credentialsEnc).not.toContain(GOOD_KEY); // เข้ารหัส
    // ไม่มีการกระทำของทีม Innovera บน connector นี้
    expect(
      await plat.auditLog.count({
        where: { tenantId, entityType: 'connector', actorId: { startsWith: 'platform:' } },
      }),
    ).toBe(0);
  });

  it('เปิดใช้: ไม่มี syncFromDate → 422 (ไม่เรียกปลายทาง) · production ก่อนผ่าน sandbox → 409 sandbox_test_required', async () => {
    const checks = vi.spyOn(adapter, 'healthCheck');
    let c = await get(conId);
    let r = await api(app, token)
      .post(`/v1/connectors/${conId}/resume`)
      .set('If-Match', `"${c.version}"`)
      .send({});
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    expect(r.body.errors[0]).toMatchObject({ field: 'syncFromDate', code: 'required' });
    const setup0 = (await api(app, readToken).get(`/v1/connectors/${conId}/setup`).expect(200))
      .body;
    expect(setup0.blockers).toEqual(['sandbox_test_required', 'sync_from_date_required']);

    // วันที่เริ่มซิงก์ในอนาคต = 422 เดิม
    await api(app, token)
      .patch(`/v1/connectors/${conId}`)
      .set('If-Match', `"${c.version}"`)
      .send({ syncFromDate: '2999-01-01' })
      .expect(422);
    await api(app, token)
      .patch(`/v1/connectors/${conId}`)
      .set('If-Match', `"${c.version}"`)
      .send({ syncFromDate: '2026-11-01' })
      .expect(200);
    c = await get(conId);
    r = await api(app, token)
      .post(`/v1/connectors/${conId}/resume`)
      .set('If-Match', `"${c.version}"`)
      .send({});
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(r.body.code).toBe('sandbox_test_required');
    expect(checks).not.toHaveBeenCalled();
    checks.mockRestore();
    expect((await get(conId)).status).toBe('PAUSED');
  });

  it('sandbox ก่อน production: ทดสอบ production ผ่านไม่นับ · ตั้ง sandbox แล้วทดสอบผ่าน → จำเวลา · ผังรหัสไม่ครบ = warn ไม่ขวาง → เปิดใช้ production ได้ + audit', async () => {
    let h = await api(app, token).post(`/v1/connectors/${conId}/health`).expect(200);
    expect(h.body.ok).toBe(true);
    expect((await get(conId)).sandboxVerifiedAt).toBeNull();

    let c = await get(conId);
    await api(app, token)
      .patch(`/v1/connectors/${conId}`)
      .set('If-Match', `"${c.version}"`)
      .send({ settings: { environment: 'sandbox' } })
      .expect(200)
      .expect((x) => expect(x.body.capabilitiesEnabled).toEqual([])); // QA MAJOR-2: sandbox ไม่ส่ง/ไม่ดึงเอกสาร
    c = await get(conId);
    const off = await api(app, token)
      .patch(`/v1/connectors/${conId}`)
      .set('If-Match', `"${c.version}"`)
      .send({ capabilitiesEnabled: ['fetchDocument'] });
    expect(off.status).toBe(422);
    expect(off.body.errors[0]).toMatchObject({ code: 'sandbox_capabilities_off' });
    // sandbox key ผิด → ไม่ผ่าน ไม่จำ
    c = await get(conId);
    await api(app, token)
      .put(`/v1/connectors/${conId}/credentials`)
      .set('If-Match', `"${c.version}"`)
      .send({ credentials: { apiKey: 'wrong-sandbox-key' } })
      .expect(200);
    h = await api(app, token).post(`/v1/connectors/${conId}/health`).expect(200);
    expect(h.body.ok).toBe(false);
    expect((await get(conId)).sandboxVerifiedAt).toBeNull();
    c = await get(conId);
    await api(app, token)
      .put(`/v1/connectors/${conId}/credentials`)
      .set('If-Match', `"${c.version}"`)
      .send({ credentials: { apiKey: GOOD_KEY } })
      .expect(200);
    h = await api(app, token).post(`/v1/connectors/${conId}/health`).expect(200);
    expect(h.body.ok).toBe(true);
    const verified = (await get(conId)).sandboxVerifiedAt;
    expect(verified).not.toBeNull();

    const setup = (await api(app, token).get(`/v1/connectors/${conId}/setup`).expect(200)).body as {
      setupFlow: boolean;
      environment: string;
      blockers: string[];
      steps: { key: string; state: string; at: string | null }[];
      masterCodeGaps: { kind: string; status: string }[];
    };
    expect(setup).toMatchObject({ setupFlow: true, environment: 'sandbox', blockers: [] });
    expect(Object.fromEntries(setup.steps.map((s) => [s.key, s.state]))).toEqual({
      credentials: 'done',
      sandbox_test: 'done',
      test: 'done',
      mapping: 'warn',
      sync_from_date: 'done',
      enabled: 'todo',
    });
    expect(setup.steps.find((s) => s.key === 'sandbox_test')!.at).toBe(verified);
    expect(setup.masterCodeGaps).toEqual([
      expect.objectContaining({ kind: 'ITEM', status: 'NO_CATALOGUE' }),
    ]);

    // ไป production (credential ชุด production) แล้วเปิดใช้ — ผ่าน sandbox แล้ว
    c = await get(conId);
    await api(app, token)
      .patch(`/v1/connectors/${conId}`)
      .set('If-Match', `"${c.version}"`)
      .send({ settings: { environment: 'production' } })
      .expect(200)
      // กลับ production = capability ค่าเริ่มต้น (การส่งเอกสารปิดไว้จนผังรหัสครบ — ST8-T06)
      .expect((x) => expect(x.body.capabilitiesEnabled).toEqual(['fetchDocument']));
    c = await get(conId);
    const r = await api(app, token)
      .post(`/v1/connectors/${conId}/resume`)
      .set('If-Match', `"${c.version}"`)
      .send({});
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ status: 'ACTIVE', sandboxVerifiedAt: verified });
    const audit = await plat.auditLog.findMany({
      where: { tenantId, entityType: 'connector', entityId: tryDecodeId('connector', conId)! },
      orderBy: { at: 'asc' },
      select: { action: true },
    });
    expect(audit.map((a) => a.action)).toEqual(
      expect.arrayContaining([
        'connector.created',
        'connector.health_checked',
        'connector.resumed',
      ]),
    );
    expect(
      JSON.stringify(
        await plat.auditLog.findMany({
          where: { tenantId },
          select: { before: true, after: true, reason: true },
        }),
      ),
    ).not.toContain(GOOD_KEY);
    const done = (await api(app, token).get(`/v1/connectors/${conId}/setup`).expect(200)).body;
    expect(done.steps.find((s: { key: string }) => s.key === 'enabled').state).toBe('done');
  });

  it('ปิดใช้ต้องมีเหตุผล (audit) — ไม่มีเหตุผล 422', async () => {
    const c = await get(conId);
    await api(app, token)
      .post(`/v1/connectors/${conId}/disconnect`)
      .set('If-Match', `"${c.version}"`)
      .send({})
      .expect(422);
  });

  it('review: ล้าง syncFromDate ของ connector บัญชีไม่ได้ (422) แม้เปิดอยู่', async () => {
    const c = await get(conId);
    expect(c.status).toBe('ACTIVE');
    const r = await api(app, token)
      .patch(`/v1/connectors/${conId}`)
      .set('If-Match', `"${c.version}"`)
      .send({ syncFromDate: null });
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    expect(r.body.errors[0]).toMatchObject({ field: 'syncFromDate', code: 'required' });
    expect(
      (await plat.connector.findUniqueOrThrow({ where: { id: tryDecodeId('connector', conId)! } }))
        .syncFromDate,
    ).not.toBeNull();
  });

  it('review: เปลี่ยน environment ของ connector ที่เปิดอยู่ = หยุดเป็น PAUSED (audit) ต้องเปิดใช้ใหม่ · credential sandbox ใหม่ล้างผลทดสอบ sandbox เดิม', async () => {
    const uuid = tryDecodeId('connector', conId)!;
    // credential + environment ในคำขอเดียว
    let c = await get(conId);
    let r = await api(app, token)
      .put(`/v1/connectors/${conId}/credentials`)
      .set('If-Match', `"${c.version}"`)
      .send({
        credentials: { apiKey: GOOD_KEY },
        environment: 'sandbox',
        reason: 'กลับไปทดสอบ sandbox',
      });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({
      status: 'PAUSED',
      statusReason: 'environment_changed',
      settings: { environment: 'sandbox' },
      sandboxVerifiedAt: null,
    });
    expect(
      await plat.auditLog.count({
        where: { entityId: uuid, action: 'connector.paused', reason: 'environment_changed' },
      }),
    ).toBe(1);
    // ไป production ทั้งที่ sandbox ชุดใหม่ยังไม่ผ่าน → 409
    c = await get(conId);
    await api(app, token)
      .patch(`/v1/connectors/${conId}`)
      .set('If-Match', `"${c.version}"`)
      .send({ settings: { environment: 'production' } })
      .expect(200);
    c = await get(conId);
    r = await api(app, token)
      .post(`/v1/connectors/${conId}/resume`)
      .set('If-Match', `"${c.version}"`)
      .send({});
    expect(r.body.code).toBe('sandbox_test_required');
    // sandbox → เปิดใช้ (ทดสอบผ่าน = ยืนยัน sandbox) → PATCH ไป production ขณะ ACTIVE = PAUSED อีกครั้ง → เปิดใช้ได้
    c = await get(conId);
    await api(app, token)
      .patch(`/v1/connectors/${conId}`)
      .set('If-Match', `"${c.version}"`)
      .send({ settings: { environment: 'sandbox' } })
      .expect(200);
    c = await get(conId);
    await api(app, token)
      .post(`/v1/connectors/${conId}/resume`)
      .set('If-Match', `"${c.version}"`)
      .send({})
      .expect(200);
    expect((await get(conId)).sandboxVerifiedAt).not.toBeNull();
    // เปิดใช้กับ sandbox ไม่นับเป็นขั้น "เปิดใช้"
    const sx = (await api(app, token).get(`/v1/connectors/${conId}/setup`).expect(200)).body;
    expect(sx.steps.find((x: { key: string }) => x.key === 'enabled').state).toBe('todo');
    c = await get(conId);
    r = await api(app, token)
      .patch(`/v1/connectors/${conId}`)
      .set('If-Match', `"${c.version}"`)
      .send({ settings: { environment: 'production' } });
    expect(r.body).toMatchObject({ status: 'PAUSED', statusReason: 'environment_changed' });
    c = await get(conId);
    await api(app, token)
      .post(`/v1/connectors/${conId}/resume`)
      .set('If-Match', `"${c.version}"`)
      .send({})
      .expect(200);
    expect((await get(conId)).status).toBe('ACTIVE');
  });

  it('review: add-on ถูกถอน → เปิดใช้ใหม่/ตั้ง credential ไม่ได้ (403 feature_not_in_plan) · ซื้อใหม่ = ใช้ได้', async () => {
    let c = await get(conId);
    await api(app, token)
      .post(`/v1/connectors/${conId}/pause`)
      .set('If-Match', `"${c.version}"`)
      .send({})
      .expect(200);
    const rows = (await as('SUPPORT').get(`/v1/platform/tenants/${tenantKey}/add-ons`).expect(200))
      .body as { id: string; code: string; active: boolean }[];
    const row = rows.find((x) => x.code === 'accounting_connector' && x.active)!;
    await as('BILLING')
      .post(`/v1/platform/tenants/${tenantKey}/add-ons/${row.id}/end`, {
        reason: 'ลูกค้ายกเลิก add-on',
      })
      .expect((x) => expect(x.status, JSON.stringify(x.body)).toBeLessThan(300));
    c = await get(conId);
    const r = await api(app, token)
      .post(`/v1/connectors/${conId}/resume`)
      .set('If-Match', `"${c.version}"`)
      .send({});
    expect(r.status, JSON.stringify(r.body)).toBe(403);
    await api(app, token)
      .put(`/v1/connectors/${conId}/credentials`)
      .set('If-Match', `"${c.version}"`)
      .send({ credentials: { apiKey: GOOD_KEY } })
      .expect(403);
    const cat = (await api(app, token).get('/v1/connectors/adapters').expect(200)).body.data as {
      key: string;
      entitled: boolean;
    }[];
    expect(cat.find((a) => a.key === 'fake-acct')!.entitled).toBe(false);
    await as('BILLING')
      .post(`/v1/platform/tenants/${tenantKey}/add-ons`, { addOnId: connAddOn, reason: R })
      .expect(201);
    c = await get(conId);
    await api(app, token)
      .post(`/v1/connectors/${conId}/resume`)
      .set('If-Match', `"${c.version}"`)
      .send({})
      .expect(200);
  });

  it('re-review M1: ยกเลิก add-on ขณะเปิดใช้อยู่ → คำสั่งส่งพัก `feature_off` · รอบดึงสถานะ/เทียบเอกสารข้าม', async () => {
    const id = tryDecodeId('connector', conId)!;
    expect((await get(conId)).status).toBe('ACTIVE');
    const rows = (await as('SUPPORT').get(`/v1/platform/tenants/${tenantKey}/add-ons`).expect(200))
      .body as { id: string; code: string; active: boolean }[];
    const row = rows.find((x) => x.code === 'accounting_connector' && x.active)!;
    await as('BILLING')
      .post(`/v1/platform/tenants/${tenantKey}/add-ons/${row.id}/end`, {
        reason: 'ลูกค้ายกเลิก add-on',
      })
      .expect(200);
    const ent = app.get(EntitlementService);
    expect(await ent.connectorEnabled(tenantId, adapter)).toBe(false);
    expect(await ent.connectorEnabled(tenantId, plain)).toBe(true);
    const localId = randomUUID();
    const { id: cmdId } = await app.get(DbService).withTenant(tenantId, (tx) =>
      app.get(OutboxService).enqueueCommand(tx, {
        tenantId,
        kind: 'ADAPTER',
        sink: ERP_SINK,
        targetId: id,
        operation: 'PUSH_INVOICE',
        entityType: 'invoice',
        localId,
        payload: { document: { id: localId, number: 'INV-00000-2611-0009' } },
      }),
    );
    await plat.$executeRaw`UPDATE integration_outbox SET next_run_at = now() - interval '1 second' WHERE id = ${cmdId}::uuid`;
    adapter.calls = [];
    await app.get(OutboxDispatcher).drain();
    const cmd = await plat.integrationOutbox.findUniqueOrThrow({ where: { id: cmdId } });
    expect(cmd.status).not.toBe('DONE');
    expect(cmd.lastError).toMatchObject({ code: 'feature_off' });
    expect(adapter.calls).toHaveLength(0);
    // รอบดึงสถานะรับชำระ / เทียบเอกสาร: ข้ามด้วยเหตุ feature_off (scheduler ใช้ตัวตรวจเดียวกัน)
    const conRow = await plat.connector.findUniqueOrThrow({ where: { id } });
    expect(await app.get(PaymentStatusPullService).whyNot(tenantId, conRow)).toBe('feature_off');
    expect(await app.get(DocumentReconcileService).whyNot(tenantId, conRow)).toBe('feature_off');
    // ซื้อ add-on ใหม่ไว้สำหรับ test ถัดไป
    await as('BILLING')
      .post(`/v1/platform/tenants/${tenantKey}/add-ons`, { addOnId: connAddOn, reason: R })
      .expect(201);
  });

  it('re-review m4: override grant `conn_acct` ไม่ระบุ limit = 1 (ไม่ใช่ไม่จำกัด) · m2 หน้าแพ็กเกจนับ connector บัญชีเทียบ `conn_acct`', async () => {
    const t3 = await tenant('บริษัท ได้สิทธิ์พิเศษ จำกัด', 'std');
    await owner.tenantEntitlementOverride.create({
      data: {
        tenantId: t3,
        featureKey: 'conn_acct',
        mode: 'grant',
        limit: null,
        reason: 'ทดลองให้ลูกค้า',
      },
    });
    const ent = app.get(EntitlementService);
    ent.invalidate(t3);
    expect((await ent.resolve(t3)).conn_acct).toEqual({ enabled: true, limit: 1 });
    // ผู้เช่าหลัก: add-on 1 ตัว + connector บัญชี 1 ตัว ACTIVE → 1/1
    const b = (await api(app, token).get('/v1/billing/summary').expect(200)).body;
    expect(b.usage).toMatchObject({ connectors: 1, connectorEnabled: true, connectorLimit: 1 });
  });

  it('re-review m3: audit การเปลี่ยน credential บอก environment + capability ก่อน/หลัง (ไม่มีค่า credential)', async () => {
    const id = tryDecodeId('connector', conId)!;
    const a = await plat.auditLog.findFirstOrThrow({
      where: {
        entityId: id,
        action: 'connector.credentials_changed',
        after: { path: ['environment'], equals: 'sandbox' },
      },
      orderBy: { at: 'desc' },
    });
    expect(a.before).toMatchObject({ environment: 'production', credentialKeys: ['apiKey'] });
    expect(a.after).toMatchObject({ environment: 'sandbox', capabilitiesEnabled: [] });
    expect(JSON.stringify([a.before, a.after])).not.toContain(GOOD_KEY);
  });

  it('adapter เดิม (ไม่ประกาศ entitlement) ไม่เปลี่ยนพฤติกรรม: เปิดใช้ได้โดยไม่มี syncFromDate', async () => {
    const t2 = await tenant('บริษัท ระบบเดิม จำกัด', 'ent');
    const tok = await user(t2);
    const r = await api(app, tok)
      .post('/v1/connectors')
      .send({
        adapterKey: 'fake-plain',
        taxDocumentOwner: 'TMS',
        settings: { baseUrl: 'https://erp.example.com' },
        credentials: { apiKey: GOOD_KEY },
      })
      .expect(201);
    await api(app, tok)
      .post(`/v1/connectors/${r.body.id}/resume`)
      .set('If-Match', `"${r.body.version}"`)
      .send({})
      .expect(200);
    // adapter ที่ไม่มีช่อง environment ส่ง environment มา = 422
    const cur = (await api(app, tok).get(`/v1/connectors/${r.body.id}`).expect(200)).body;
    await api(app, tok)
      .put(`/v1/connectors/${r.body.id}/credentials`)
      .set('If-Match', `"${cur.version}"`)
      .send({ credentials: { apiKey: GOOD_KEY }, environment: 'production' })
      .expect(422);
    const s = (await api(app, tok).get(`/v1/connectors/${r.body.id}/setup`).expect(200)).body;
    expect(s).toMatchObject({ setupFlow: false, blockers: [] });
    expect(s.steps.find((x: { key: string }) => x.key === 'sandbox_test').state).toBe('not_needed');
  });

  it('Console: เวลาตั้งค่า = เปิด add-on → ส่งสำเร็จใบแรก เป็นวันทำการ · วันหยุดในปฏิทิน (`ops.holidays`) ไม่นับ · ยังไม่ส่ง = กำลังนับ', async () => {
    const id = tryDecodeId('connector', conId)!;
    // พฤหัส 22 ต.ค. 2569 10:00 เปิด add-on → สร้าง connector วันเดียวกัน → ใบแรกสำเร็จ อังคาร 27 ต.ค. 10:00
    await owner.subscriptionAddOn.updateMany({
      where: { tenantId },
      data: { startAt: new Date('2026-10-22T10:00:00+07:00') },
    });
    await owner.connector.update({
      where: { id },
      data: { createdAt: new Date('2026-10-22T13:00:00+07:00') },
    });
    const row = (rows: { id: string; setupTime: unknown }[]) =>
      rows.find((x) => x.id === conId)!.setupTime;

    let list = (await as('SUPPORT').get('/v1/platform/connectors').expect(200)).body.data;
    expect(row(list)).toMatchObject({
      startedAt: new Date('2026-10-22T10:00:00+07:00').toISOString(),
      startSource: 'add_on',
      firstPushAt: null,
    });
    expect((row(list) as { businessDays: number }).businessDays).toBeGreaterThan(0);

    await owner.externalMapping.create({
      data: {
        tenantId,
        connectorId: id,
        entityType: 'CUSTOMER', // ผู้ติดต่อไม่นับเป็นเอกสาร
        localId: randomUUID(),
        externalId: 'C-1',
        createdAt: new Date('2026-10-26T09:00:00+07:00'),
      },
    });
    await owner.externalMapping.create({
      data: {
        tenantId,
        connectorId: id,
        entityType: 'INVOICE',
        localId: randomUUID(),
        externalId: 'IV-0001',
        createdAt: new Date('2026-10-27T10:00:00+07:00'),
      },
    });
    list = (await as('SUPPORT').get('/v1/platform/connectors').expect(200)).body.data;
    // ไม่มีปฏิทินวันหยุด: พฤหัส 14 ชม. + ศุกร์ 24 + จันทร์ 24 + อังคาร 10 = 3.0 วันทำการ (เสาร์–อาทิตย์ไม่นับ)
    expect(row(list)).toMatchObject({
      firstPushAt: new Date('2026-10-27T10:00:00+07:00').toISOString(),
      businessDays: 3,
    });

    // วันปิยมหาราช ศุกร์ 23 ต.ค. 2569 — owner Console ใส่ในค่าตั้ง (เหตุผล + audit)
    await request(app.getHttpServer())
      .put('/v1/platform/settings/ops.holidays')
      .set('Authorization', `Bearer ${staff.SUPPORT!}`)
      .send({ value: ['2026-10-23'], reason: 'วันหยุดตามประกาศ ครม.' })
      .expect(403);
    const put = await request(app.getHttpServer())
      .put('/v1/platform/settings/ops.holidays')
      .set('Authorization', `Bearer ${staff.SUPER_ADMIN!}`)
      .send({ value: ['2026-12-31', '2026-10-23'], reason: 'วันหยุดตามประกาศ ครม.' });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body.value).toEqual(['2026-10-23', '2026-12-31']);
    await request(app.getHttpServer())
      .put('/v1/platform/settings/ops.holidays')
      .set('Authorization', `Bearer ${staff.SUPER_ADMIN!}`)
      .send({ value: ['2026-02-30'], reason: 'วันที่ไม่มีจริงต้องไม่ผ่าน' })
      .expect(422);
    list = (await as('SUPPORT').get('/v1/platform/connectors').expect(200)).body.data;
    expect((row(list) as { businessDays: number }).businessDays).toBe(2);
  });
});
