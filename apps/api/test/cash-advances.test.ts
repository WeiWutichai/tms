import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { SYSTEM_ROLES } from '@tms/domain';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodeId, tryDecodeId } from '../src/common/ids';
import { requestContext } from '../src/common/request-context';
import { DbService } from '../src/db/db.service';
import { CashAdvancesService } from '../src/modules/cash-advances/cash-advances.service';
import { createTenantWithDefaults } from '../src/modules/tenants/bootstrap';
import { api, bootApp, platform, tokenFor, truncateAll, validTaxId } from './helpers';

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(32, 7),
]);
const REASON = 'ตรวจใบเสร็จครบ ยอดถูกต้อง';

/**
 * P2D-ST5-T04 เงินเบิกคนขับ (docs/04 F7 Cash advance · ต้นแบบ v4 `adv`) — เกณฑ์ตรวจรับ:
 * จ่ายเบิก → ส่งเคลียร์ (ใบเสร็จ) → อนุมัติ/ตีกลับ + เหตุผล + audit → คืนส่วนต่าง (บางส่วน) · ยอด 2 ตำแหน่ง ·
 * สิทธิ์ตาม A3 (บัญชี/ผู้อนุมัติ) · ผู้ส่งเคลียร์อนุมัติเองไม่ได้ · แยก tenant · อินเทอร์เฟซผูกค่าใช้จ่ายจากแหล่งอื่น (T06)
 */
describe('cash advances (P2D-ST5-T04)', () => {
  let app: NestExpressApplication;
  const db = platform();
  let tenantId: string;
  let otherId: string;
  let acc: string;
  let acc2: string;
  let appr: string;
  let viewer: string;
  let dispatcher: string;
  let other: string;
  let driverId: string;
  let seed = 0;
  const as = (role: keyof typeof SYSTEM_ROLES, sub = `user-${role}`, tid = tenantId) =>
    tokenFor(tid, SYSTEM_ROLES[role].permissions.join(' '), sub);

  beforeAll(async () => {
    process.env.FILES_ROOT = mkdtempSync(join(tmpdir(), 'tms-adv-'));
    await truncateAll();
    app = await bootApp();
    tenantId = (await createTenantWithDefaults(db, { name: 'บริษัท เงินเบิก' })).id;
    otherId = (await createTenantWithDefaults(db, { name: 'บริษัท อื่น' })).id;
    acc = await as('accounting');
    acc2 = await as('accounting', 'user-accounting-2');
    appr = await as('approver');
    viewer = await as('viewer');
    dispatcher = await as('dispatcher');
    other = await tokenFor(otherId);
    driverId = await driver();
  });
  afterAll(async () => {
    await app.close();
    await db.$disconnect();
  });

  async function driver(
    employmentType: 'EMPLOYEE_PER_TRIP' | 'CARRIER_DRIVER' = 'EMPLOYEE_PER_TRIP',
    tid = tenantId,
  ) {
    const n = ++seed;
    let carrierId: string | undefined;
    if (employmentType === 'CARRIER_DRIVER')
      carrierId = (
        await db.carrier.create({
          data: {
            tenantId: tid,
            code: `CAR-ADV${n}`,
            legalName: `รถร่วม ${n}`,
            taxId: validTaxId(9100 + n),
            entityType: 'JURISTIC',
          },
        })
      ).id;
    const d = await db.driver.create({
      data: {
        tenantId: tid,
        code: `ADV-${n}`,
        name: `คนขับ ${n}`,
        phone: `08${String(20_000_000 + n).padStart(8, '0')}`,
        phoneNorm: `08${String(20_000_000 + n).padStart(8, '0')}`,
        employmentType,
        ...(carrierId ? { carrierId } : {}),
      },
    });
    return encodeId('driver', d.id);
  }

  async function receipt(token = acc): Promise<string> {
    const r = await api(app, token)
      .post('/v1/documents')
      .send({ kind: 'RECEIPT', mime: 'image/png', bytes: PNG.length, filename: 'rc.png' })
      .expect(201);
    const u = new URL(r.body.uploadUrl);
    await request(app.getHttpServer())
      .put(u.pathname + u.search)
      .set('Content-Type', 'application/octet-stream')
      .send(PNG)
      .expect(200);
    return r.body.id as string;
  }

  const create = (amount = '3000.00', token = acc, extra: object = {}) =>
    api(app, token)
      .post('/v1/cash-advances')
      .send({ driverId, advanceDate: '2026-11-30', amount, method: 'CASH', ...extra });

  const audits = (id: string) =>
    db.auditLog.findMany({
      where: { tenantId, entityType: 'advance', entityId: tryDecodeId('cashAdvance', id)! },
      orderBy: { at: 'asc' },
    });

  it('บันทึกเบิก (บัญชี) → เบิกแล้ว + เลข ADV + จ่าย 1 รายการ · ยอด 2 ตำแหน่ง', async () => {
    const r = await create('3000').expect(201);
    expect(r.body).toMatchObject({
      status: 'PAID',
      advanceDate: '2026-11-30',
      driverName: expect.stringMatching(/^คนขับ /),
      amounts: {
        received: '3000.00',
        cleared: '0.00',
        refunded: '0.00',
        balance: '3000.00',
        diff: '3000.00',
      },
      expenses: [],
    });
    expect(r.body.advanceNo).toMatch(/^ADV-\d{4}-\d{4}$/);
    expect(r.body.movements).toHaveLength(1);
    expect(r.body.movements[0]).toMatchObject({
      kind: 'PAYOUT',
      amount: '3000.00',
      method: 'CASH',
    });
    expect(r.headers.etag).toBe('"1"');
    const a = await audits(r.body.id);
    expect(a.map((x) => x.action)).toEqual(['cash_advance.created']);
    // เงินเก็บเป็น numeric(14,2)
    const [col] = await db.$queryRaw<{ t: string }[]>`
      SELECT format_type(atttypid, atttypmod) AS t FROM pg_attribute
       WHERE attrelid = 'cash_advance_movement'::regclass AND attname = 'amount'`;
    expect(col!.t).toBe('numeric(14,2)');
  });

  it('validation: ยอด 0 / ทศนิยม 3 ตำแหน่ง / คนขับรถร่วม / วันที่ผิด → 422', async () => {
    await create('0').expect(422);
    await create('10.005').expect(422);
    await create('100', acc, { advanceDate: '2026-02-30' }).expect(422);
    const carrierDriver = await driver('CARRIER_DRIVER');
    const r = await api(app, acc)
      .post('/v1/cash-advances')
      .send({ driverId: carrierDriver, advanceDate: '2026-11-30', amount: '100', method: 'CASH' })
      .expect(422);
    expect(r.body.errors[0]).toMatchObject({ field: 'driverId', code: 'driver_not_employee' });
  });

  it('สิทธิ์ตาม A3: ผู้ดูอ่านได้แต่บันทึกไม่ได้ · ผู้จ่ายงานอ่านได้ · ผู้อนุมัติบันทึกจ่ายไม่ได้', async () => {
    const r = await create('500').expect(201);
    await api(app, viewer).get(`/v1/cash-advances/${r.body.id}`).expect(200);
    await api(app, dispatcher).get('/v1/cash-advances').expect(200);
    await create('500', viewer).expect(403);
    await create('500', dispatcher).expect(403);
    await create('500', appr).expect(403);
    await api(app, appr)
      .post(`/v1/cash-advances/${r.body.id}/movements`)
      .send({ kind: 'REFUND', amount: '1.00', method: 'CASH' })
      .expect(403);
    // ผู้จ่ายงานอนุมัติไม่ได้
    await api(app, dispatcher)
      .post(`/v1/cash-advances/${r.body.id}/approve`)
      .send({ reason: REASON })
      .expect(403);
  });

  it('ส่งเคลียร์ → อนุมัติ (ผู้อื่น + เหตุผล + audit) → คืนบางส่วน 2 ครั้ง → ปิดยอด', async () => {
    const c = await create('3000.00').expect(201);
    const id = c.body.id as string;
    const doc = await receipt();
    const s = await api(app, acc)
      .post(`/v1/cash-advances/${id}/submit`)
      .set('If-Match', '"1"')
      .send({
        expenses: [
          { category: 'TOLL', amount: '420', receiptDocumentId: doc },
          { category: 'FUEL', amount: '2140.00' },
          { category: 'PARKING', amount: '300.00' },
        ],
      })
      .expect(200);
    expect(s.body).toMatchObject({
      status: 'SUBMITTED',
      missingReceipts: 2,
      amounts: {
        received: '3000.00',
        pending: '2860.00',
        used: '2860.00',
        balance: '3000.00',
        diff: '140.00',
      },
    });
    expect(s.body.expenses[0].receipt.downloadUrl).toContain(`/v1/documents/${doc}/content?`);
    const ver = s.body.version as number;

    // ผู้ส่งเคลียร์อนุมัติเองไม่ได้ (บัญชีมีสิทธิ์อนุมัติ แต่ maker-checker)
    const self = await api(app, acc)
      .post(`/v1/cash-advances/${id}/approve`)
      .send({ reason: REASON })
      .expect(403);
    expect(self.body.code).toBe('self_approval_forbidden');
    // เหตุผลบังคับ ≥ 10
    await api(app, appr)
      .post(`/v1/cash-advances/${id}/approve`)
      .send({ reason: 'สั้น' })
      .expect(422);
    await api(app, appr).post(`/v1/cash-advances/${id}/approve`).send({}).expect(422);
    // If-Match เก่า → 412
    await api(app, appr)
      .post(`/v1/cash-advances/${id}/approve`)
      .set('If-Match', '"1"')
      .send({ reason: REASON })
      .expect(412);
    const ok = await api(app, appr)
      .post(`/v1/cash-advances/${id}/approve`)
      .set('If-Match', `"${ver}"`)
      .send({ reason: REASON })
      .expect(200);
    expect(ok.body).toMatchObject({
      status: 'CLEARED',
      decisionReason: REASON,
      amounts: { cleared: '2860.00', pending: '0.00', balance: '140.00', refundDue: '140.00' },
    });
    expect(ok.body.reviews).toEqual([
      expect.objectContaining({ decision: 'APPROVE', reason: REASON }),
    ]);
    // อนุมัติซ้ำ → 409
    await api(app, appr)
      .post(`/v1/cash-advances/${id}/approve`)
      .send({ reason: REASON })
      .expect(409);

    // คืนเกิน → 422 พร้อมยอดที่ต้องคืน
    const over = await api(app, acc)
      .post(`/v1/cash-advances/${id}/movements`)
      .send({ kind: 'REFUND', amount: '140.01', method: 'CASH' })
      .expect(422);
    expect(over.body.errors[0]).toMatchObject({ field: 'amount', code: 'refund_exceeds_due' });
    expect(over.body.due).toBe('140.00');
    // จ่ายเพิ่มหลังเคลียร์ทั้งที่คนขับต้องคืน → 422
    await api(app, acc)
      .post(`/v1/cash-advances/${id}/movements`)
      .send({ kind: 'PAYOUT', amount: '1.00', method: 'CASH' })
      .expect(422);
    // คืนบางส่วน 2 ครั้ง
    await api(app, acc)
      .post(`/v1/cash-advances/${id}/movements`)
      .send({ kind: 'REFUND', amount: '100.50', method: 'TRANSFER', reference: 'KBANK-1' })
      .expect(200);
    const last = await api(app, acc)
      .post(`/v1/cash-advances/${id}/movements`)
      .send({ kind: 'REFUND', amount: '39.50', method: 'CASH' })
      .expect(200);
    expect(last.body.amounts).toMatchObject({ refunded: '140.00', balance: '0.00', diff: '0.00' });
    // วันอนาคต → 422
    await api(app, acc)
      .post(`/v1/cash-advances/${id}/movements`)
      .send({ kind: 'REFUND', amount: '1.00', method: 'CASH', paidAt: '2099-01-01T00:00:00Z' })
      .expect(422);

    const a = await audits(id);
    expect(a.map((x) => x.action)).toEqual([
      'cash_advance.created',
      'cash_advance.submitted',
      'cash_advance.approved',
      'cash_advance.refunded',
      'cash_advance.refunded',
    ]);
    expect(a[2]).toMatchObject({ reason: REASON, actorId: 'user-approver' });
    // ใบเสร็จผูกกับรายการ → ใช้ซ้ำกับเงินเบิกอื่นไม่ได้
    const c2 = await create('100').expect(201);
    const reuse = await api(app, acc)
      .post(`/v1/cash-advances/${c2.body.id}/submit`)
      .send({ expenses: [{ category: 'TOLL', amount: '50', receiptDocumentId: doc }] })
      .expect(422);
    expect(reuse.body.errors[0].code).toBe('document_in_use');
  });

  it('ใช้เกินเบิก → อนุมัติ → จ่ายเพิ่มให้คนขับไม่เกินยอดที่ต้องจ่าย', async () => {
    const c = await create('2500.00').expect(201);
    const id = c.body.id as string;
    await api(app, acc)
      .post(`/v1/cash-advances/${id}/submit`)
      .send({ expenses: [{ category: 'FUEL', amount: '2980.55' }] })
      .expect(200);
    const ok = await api(app, appr)
      .post(`/v1/cash-advances/${id}/approve`)
      .send({ reason: REASON })
      .expect(200);
    expect(ok.body.amounts).toMatchObject({
      diff: '-480.55',
      topUpDue: '480.55',
      refundDue: '0.00',
    });
    await api(app, acc)
      .post(`/v1/cash-advances/${id}/movements`)
      .send({ kind: 'PAYOUT', amount: '480.56', method: 'CASH' })
      .expect(422);
    const done = await api(app, acc)
      .post(`/v1/cash-advances/${id}/movements`)
      .send({ kind: 'PAYOUT', amount: '480.55', method: 'TRANSFER' })
      .expect(200);
    expect(done.body.amounts).toMatchObject({ received: '2980.55', diff: '0.00' });
    expect((await audits(id)).map((x) => x.action)).toContain('cash_advance.paid');
  });

  it('ตีกลับ (เหตุผล + audit) → รอเคลียร์ → แก้รายการแล้วส่งใหม่ (รายการเดิมเป็น VOIDED ไม่ถูกลบ)', async () => {
    const c = await create('2000.00').expect(201);
    const id = c.body.id as string;
    const s = await api(app, acc)
      .post(`/v1/cash-advances/${id}/submit`)
      .send({
        expenses: [
          { category: 'TOLL', amount: '500.00' },
          { category: 'OTHER', amount: '300.00' },
        ],
      })
      .expect(200);
    await api(app, appr).post(`/v1/cash-advances/${id}/return`).send({}).expect(422);
    const back = await api(app, appr)
      .post(`/v1/cash-advances/${id}/return`)
      .send({ reason: 'ค่าอื่น ๆ ไม่มีใบเสร็จ ขอแก้' })
      .expect(200);
    expect(back.body).toMatchObject({ status: 'CLEARING' });
    expect(back.body.reviews[0]).toMatchObject({ decision: 'RETURN' });
    // ตีกลับซ้ำ → 409
    await api(app, appr)
      .post(`/v1/cash-advances/${id}/return`)
      .send({ reason: 'ค่าอื่น ๆ ไม่มีใบเสร็จ ขอแก้' })
      .expect(409);
    const keep = s.body.expenses[0].id as string;
    const re = await api(app, acc2)
      .post(`/v1/cash-advances/${id}/submit`)
      .send({
        expenses: [
          { id: keep, category: 'TOLL', amount: '450.00' },
          { category: 'PARKING', amount: '80' },
        ],
      })
      .expect(200);
    expect(re.body.status).toBe('SUBMITTED');
    const live = re.body.expenses.filter((e: { status: string }) => e.status !== 'VOIDED');
    expect(live.map((e: { amount: string }) => e.amount)).toEqual(['450.00', '80.00']);
    expect(re.body.expenses.filter((e: { status: string }) => e.status === 'VOIDED')).toHaveLength(
      1,
    );
    expect(re.body.amounts).toMatchObject({ used: '530.00', diff: '1470.00' });
    // id ของเงินเบิกอื่น/ไม่พบ → 422
    await api(app, acc)
      .post(`/v1/cash-advances/${id}/submit`)
      .send({ expenses: [{ id: `cadx_${'0'.repeat(32)}`, category: 'TOLL', amount: '1' }] })
      .expect(409); // รออนุมัติอยู่ → ส่งซ้ำไม่ได้ก่อน
    // ผู้ส่งเคลียร์รอบล่าสุด (acc2) อนุมัติเองไม่ได้ · acc (ส่งรอบแรก) อนุมัติได้
    await api(app, acc2)
      .post(`/v1/cash-advances/${id}/approve`)
      .send({ reason: REASON })
      .expect(403);
    await api(app, acc)
      .post(`/v1/cash-advances/${id}/approve`)
      .send({ reason: REASON })
      .expect(200);
    const acts = (await audits(id)).map((x) => [x.action, x.reason]);
    expect(acts).toContainEqual(['cash_advance.returned', 'ค่าอื่น ๆ ไม่มีใบเสร็จ ขอแก้']);
    expect(
      await db.cashAdvanceExpense.count({
        where: { cashAdvanceId: tryDecodeId('cashAdvance', id)! },
      }),
    ).toBe(3);
  });

  it('ส่งเคลียร์ไม่มีรายการ → 422 · id รายการที่ไม่พบ → 422', async () => {
    const c = await create('100').expect(201);
    const r = await api(app, acc)
      .post(`/v1/cash-advances/${c.body.id}/submit`)
      .send({ expenses: [] })
      .expect(422);
    expect(r.body.errors[0].code).toBe('expenses_required');
    await api(app, acc)
      .post(`/v1/cash-advances/${c.body.id}/submit`)
      .send({ expenses: [{ id: `cadx_${'0'.repeat(32)}`, category: 'TOLL', amount: '1' }] })
      .expect(422);
  });

  it('ยกเลิก (เหตุผล + audit) เฉพาะที่ยังไม่มีความเคลื่อนไหว · ยกเลิกแล้วรับคืน/ส่งเคลียร์ไม่ได้', async () => {
    const c = await create('100').expect(201);
    await api(app, acc)
      .post(`/v1/cash-advances/${c.body.id}/cancel`)
      .send({ reason: 'สั้น' })
      .expect(422);
    const x = await api(app, acc)
      .post(`/v1/cash-advances/${c.body.id}/cancel`)
      .send({ reason: 'บันทึกผิดคน ยกเลิก' })
      .expect(200);
    expect(x.body).toMatchObject({ status: 'CANCELLED', cancelReason: 'บันทึกผิดคน ยกเลิก' });
    await api(app, acc)
      .post(`/v1/cash-advances/${c.body.id}/movements`)
      .send({ kind: 'REFUND', amount: '1.00', method: 'CASH' })
      .expect(409);
    await api(app, acc)
      .post(`/v1/cash-advances/${c.body.id}/submit`)
      .send({ expenses: [{ category: 'TOLL', amount: '1' }] })
      .expect(409);
    // มีการคืนเงินแล้ว → ยกเลิกไม่ได้
    const c2 = await create('100').expect(201);
    await api(app, acc)
      .post(`/v1/cash-advances/${c2.body.id}/movements`)
      .send({ kind: 'REFUND', amount: '100.00', method: 'CASH' })
      .expect(200);
    await api(app, acc)
      .post(`/v1/cash-advances/${c2.body.id}/cancel`)
      .send({ reason: 'บันทึกผิดคน ยกเลิก' })
      .expect(409);
    const a = await audits(c.body.id);
    expect(a.at(-1)).toMatchObject({
      action: 'cash_advance.cancelled',
      reason: 'บันทึกผิดคน ยกเลิก',
    });
    // ไม่มีการลบ (role แอป)
    await expect(
      db.$executeRawUnsafe(
        `SET ROLE tms_app; DELETE FROM cash_advance WHERE id = '${tryDecodeId('cashAdvance', c.body.id)}'`,
      ),
    ).rejects.toThrow();
    await db.$executeRawUnsafe('RESET ROLE');
  });

  it('อินเทอร์เฟซผูกค่าใช้จ่ายจากแหล่งอื่น (T06): เบิกแล้ว → รอเคลียร์ · อนุมัติที่ต้นทาง → ยอดคงเหลือลด · ผูกซ้ำไม่ได้', async () => {
    const c = await create('1000.00').expect(201);
    const id = tryDecodeId('cashAdvance', c.body.id)!;
    const svc = app.get(CashAdvancesService);
    const ref = randomUUID();
    const run = <T>(fn: () => Promise<T>) =>
      app
        .get(DbService)
        .withTenant(tenantId, (tx) =>
          requestContext.run(
            { requestId: randomUUID(), tenantId, actorId: 'user-app', locale: 'th', tx },
            fn,
          ),
        );
    await run(() =>
      svc.linkExpense({
        cashAdvanceId: id,
        source: 'FUEL_LOG',
        sourceRefId: ref,
        category: 'FUEL',
        amount: '650.25',
      }),
    );
    let g = await api(app, acc).get(`/v1/cash-advances/${c.body.id}`).expect(200);
    expect(g.body).toMatchObject({
      status: 'CLEARING',
      amounts: { pending: '650.25', balance: '1000.00', diff: '349.75' },
    });
    expect(g.body.expenses[0]).toMatchObject({ source: 'FUEL_LOG', status: 'PENDING' });
    await run(() => svc.setLinkedExpenseStatus('FUEL_LOG', ref, 'APPROVED'));
    g = await api(app, acc).get(`/v1/cash-advances/${c.body.id}`).expect(200);
    expect(g.body.amounts).toMatchObject({ cleared: '650.25', balance: '349.75' });
    await expect(
      run(() =>
        svc.linkExpense({
          cashAdvanceId: id,
          source: 'FUEL_LOG',
          sourceRefId: ref,
          category: 'FUEL',
          amount: '1.00',
        }),
      ),
    ).rejects.toThrow();
    // ส่งเคลียร์ได้แม้ไม่มีรายการเว็บ (มีรายการผูก) และรายการผูกไม่ถูกแตะ
    const s = await api(app, acc)
      .post(`/v1/cash-advances/${c.body.id}/submit`)
      .send({ expenses: [] })
      .expect(200);
    expect(s.body.expenses).toHaveLength(1);
    expect(
      await run(() => svc.setLinkedExpenseStatus('FUEL_LOG', randomUUID(), 'APPROVED')),
    ).toBeNull();
  });

  it('รายการ + ตัวกรอง + สรุป (KPI/แท็บ) + badge เมนู', async () => {
    const list = await api(app, viewer).get('/v1/cash-advances?limit=2').expect(200);
    expect(list.body.data).toHaveLength(2);
    expect(list.body.hasMore).toBe(true);
    const next = await api(app, viewer)
      .get(`/v1/cash-advances?limit=2&cursor=${list.body.nextCursor}`)
      .expect(200);
    expect(next.body.data[0].id).not.toBe(list.body.data[1].id);
    const cleared = await api(app, viewer).get('/v1/cash-advances?status=CLEARED').expect(200);
    expect(cleared.body.data.every((x: { status: string }) => x.status === 'CLEARED')).toBe(true);
    await api(app, viewer).get('/v1/cash-advances?status=NOPE').expect(422);
    await api(app, viewer).get('/v1/cash-advances?cursor=xx').expect(422);
    const byDriver = await api(app, viewer)
      .get(`/v1/cash-advances?driverId=${driverId}`)
      .expect(200);
    expect(byDriver.body.data.length).toBeGreaterThan(0);

    const sum = await api(app, viewer).get('/v1/cash-advances/summary').expect(200);
    const rows = await db.cashAdvance.groupBy({
      by: ['status'],
      where: { tenantId },
      _count: { _all: true },
    });
    for (const r of rows) expect(sum.body.counts[r.status]).toBe(r._count._all);
    expect(sum.body.outstandingAmount).toMatch(/^\d+\.\d{2}$/);
    const badges = await api(app, viewer).get('/v1/me/badges').expect(200);
    const adv = badges.body.data.find((b: { key: string }) => b.key === 'adv');
    expect(adv.count).toBe(
      (sum.body.counts.CLEARING as number) + (sum.body.counts.SUBMITTED as number),
    );
  });

  it('แยก tenant: tenant อื่นเห็น 404 / รายการว่าง · ใช้คนขับของ tenant อื่นไม่ได้', async () => {
    const c = await create('10').expect(201);
    const r = await api(app, other).get(`/v1/cash-advances/${c.body.id}`).expect(404);
    expect(r.body.code).toBe('not_found');
    await api(app, other)
      .post(`/v1/cash-advances/${c.body.id}/cancel`)
      .send({ reason: 'isolation test reason' })
      .expect(404);
    expect((await api(app, other).get('/v1/cash-advances').expect(200)).body.data).toEqual([]);
    const x = await api(app, other)
      .post('/v1/cash-advances')
      .send({ driverId, advanceDate: '2026-11-30', amount: '10', method: 'CASH' })
      .expect(422);
    expect(x.body.errors[0].field).toBe('driverId');
  });
});
