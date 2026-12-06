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
    // P2D-ST5-T06: เคลียร์หมวดค่าใช้จ่ายเดินรถต้องหารถได้ → คนขับมีรถประจำ
    const vt = await db.vehicleType.create({
      data: { tenantId: tid, code: `ADVV-${n}`, nameTh: `ประเภท ${n}`, vehicleClass: '6W' },
    });
    const veh = await db.vehicle.create({
      data: {
        tenantId: tid,
        plate: `74-${3000 + n}`,
        plateProvince: 'TH-10',
        plateKey: `74${3000 + n}|TH-10`,
        plateNorm: `74${3000 + n}`,
        vehicleTypeId: vt.id,
        ownership: 'OWN',
      },
    });
    const d = await db.driver.create({
      data: {
        tenantId: tid,
        defaultVehicleId: veh.id,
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
      .send({ driverId, advanceDate: '2026-11-01', amount, method: 'CASH', ...extra });

  const audits = (id: string) =>
    db.auditLog.findMany({
      where: { tenantId, entityType: 'advance', entityId: tryDecodeId('cashAdvance', id)! },
      orderBy: { at: 'asc' },
    });

  it('บันทึกเบิก (บัญชี) → เบิกแล้ว + เลข ADV + จ่าย 1 รายการ · ยอด 2 ตำแหน่ง', async () => {
    const r = await create('3000').expect(201);
    expect(r.body).toMatchObject({
      status: 'PAID',
      advanceDate: '2026-11-01',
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
    // วันที่เบิกเกินวันนี้ (เวลาไทย) → in_future
    const fut = await create('100', acc, { advanceDate: '2099-01-01' }).expect(422);
    expect(fut.body.errors[0]).toMatchObject({ field: 'advanceDate', code: 'in_future' });
    await create('0').expect(422);
    await create('10.005').expect(422);
    await create('100', acc, { advanceDate: '2026-02-30' }).expect(422);
    const carrierDriver = await driver('CARRIER_DRIVER');
    const r = await api(app, acc)
      .post('/v1/cash-advances')
      .send({ driverId: carrierDriver, advanceDate: '2026-11-01', amount: '100', method: 'CASH' })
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
    // P2D-ST6-T02 คนขับได้ข้อความ "ผลตรวจค่าใช้จ่าย" (M18) + เข้าคิว push
    const note = await db.driverNotification.findFirst({
      where: { kind: 'EXPENSE_RESULT', vars: { path: ['no'], equals: ok.body.advanceNo } },
    });
    expect(note).toMatchObject({ pushStatus: 'QUEUED' });
    expect(note!.vars).toMatchObject({ decision: 'approved', reason: REASON });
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
      asApp(`DELETE FROM cash_advance WHERE id = '${tryDecodeId('cashAdvance', c.body.id)}'`),
    ).rejects.toThrow(/permission denied/);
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
      .send({ driverId, advanceDate: '2026-11-01', amount: '10', method: 'CASH' })
      .expect(422);
    expect(x.body.errors[0].field).toBe('driverId');
  });

  const runSvc = <T>(fn: () => Promise<T>) =>
    app
      .get(DbService)
      .withTenant(tenantId, (tx) =>
        requestContext.run(
          { requestId: randomUUID(), tenantId, actorId: 'user-app', locale: 'th', tx },
          fn,
        ),
      );
  /** รันคำสั่งด้วย role แอป (tms_app) ใน transaction เดียว */
  const asApp = (sql: string) =>
    db.$transaction([db.$executeRawUnsafe('SET LOCAL ROLE tms_app'), db.$executeRawUnsafe(sql)]);
  const refund = (id: string, amount: string, token = acc) =>
    api(app, token)
      .post(`/v1/cash-advances/${id}/movements`)
      .send({ kind: 'REFUND', amount, method: 'CASH' });

  it('ไม่มีชุดเลข ADV (tenant เก่า) → สร้างชุดเลขให้ ไม่ 500', async () => {
    await db.documentSeries.deleteMany({ where: { tenantId, docType: 'ADV' } });
    const r = await create('10').expect(201);
    expect(r.body.advanceNo).toMatch(/^ADV-\d{4}-\d{4}$/);
    expect(await db.documentSeries.count({ where: { tenantId, docType: 'ADV' } })).toBe(1);
  });

  it('ยกเลิกแล้ว → ยอดทุกตัว 0.00 (API/รายการ/สรุป)', async () => {
    const before = (await api(app, acc).get('/v1/cash-advances/summary').expect(200)).body;
    const c = await create('777.00').expect(201);
    const x = await api(app, acc)
      .post(`/v1/cash-advances/${c.body.id}/cancel`)
      .send({ reason: 'บันทึกผิดยอด ยกเลิก' })
      .expect(200);
    for (const k of ['received', 'balance', 'diff', 'refundDue', 'topUpDue', 'used'])
      expect(x.body.amounts[k], k).toBe('0.00');
    const row = (
      await api(app, acc).get('/v1/cash-advances?status=CANCELLED').expect(200)
    ).body.data.find((r: { id: string }) => r.id === c.body.id);
    expect(row.amounts.received).toBe('0.00');
    const after = (await api(app, acc).get('/v1/cash-advances/summary').expect(200)).body;
    expect(after.outstandingAmount).toBe(before.outstandingAmount);
  });

  it('เที่ยวต้องเป็นของคนขับคนนี้ · วันรับคืนก่อนวันเบิกไม่ได้', async () => {
    const t = await db.trip.create({
      data: {
        tenantId,
        tripNo: `TRP-ADV-${++seed}`,
        tripDate: new Date('2026-11-01'),
        status: 'PLANNING',
      },
    });
    const bad = await create('10', acc, { tripId: encodeId('trip', t.id) }).expect(422);
    expect(bad.body.errors[0]).toMatchObject({ field: 'tripId', code: 'trip_driver_mismatch' });
    await db.trip.update({
      where: { id: t.id },
      data: { driverId: tryDecodeId('driver', driverId)!, driverNameSnapshot: 'คนขับ' },
    });
    const ok = await create('10', acc, { tripId: encodeId('trip', t.id) }).expect(201);
    expect(ok.body.tripNo).toBe(t.tripNo);
    const r = await api(app, acc)
      .post(`/v1/cash-advances/${ok.body.id}/movements`)
      .send({ kind: 'REFUND', amount: '1.00', method: 'CASH', paidAt: '2026-10-31T10:00:00+07:00' })
      .expect(422);
    expect(r.body.errors[0]).toMatchObject({ field: 'paidAt', code: 'before_advance_date' });
  });

  it('รออนุมัติ: จ่ายเพิ่มไม่ได้ (409) แต่รับคืนได้ · If-Match เก่า 412 (ส่งเคลียร์/บันทึกเงิน)', async () => {
    const c = await create('1000.00').expect(201);
    await api(app, acc)
      .post(`/v1/cash-advances/${c.body.id}/submit`)
      .set('If-Match', '"9"')
      .send({ expenses: [{ category: 'TOLL', amount: '100' }] })
      .expect(412);
    const s = await api(app, acc)
      .post(`/v1/cash-advances/${c.body.id}/submit`)
      .send({ expenses: [{ category: 'TOLL', amount: '100' }] })
      .expect(200);
    await api(app, acc)
      .post(`/v1/cash-advances/${c.body.id}/movements`)
      .send({ kind: 'PAYOUT', amount: '1.00', method: 'CASH' })
      .expect(409);
    await api(app, acc)
      .post(`/v1/cash-advances/${c.body.id}/movements`)
      .set('If-Match', '"1"')
      .send({ kind: 'REFUND', amount: '1.00', method: 'CASH' })
      .expect(412);
    await api(app, acc)
      .post(`/v1/cash-advances/${c.body.id}/movements`)
      .set('If-Match', `"${s.body.version}"`)
      .send({ kind: 'REFUND', amount: '1.00', method: 'CASH' })
      .expect(200);
    // ผู้ส่งเคลียร์เห็นธง submittedBySelf · ผู้อื่นไม่เห็น
    expect(
      (await api(app, acc).get(`/v1/cash-advances/${c.body.id}`).expect(200)).body.submittedBySelf,
    ).toBe(true);
    expect(
      (await api(app, appr).get(`/v1/cash-advances/${c.body.id}`).expect(200)).body.submittedBySelf,
    ).toBe(false);
  });

  it('รับคืนพร้อมกันเกินเพดาน → สำเร็จรายการเดียว (ล็อกแถว)', async () => {
    const c = await create('150.00').expect(201);
    const res = await Promise.all([refund(c.body.id, '100.00'), refund(c.body.id, '100.00')]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 422]);
    const g = await api(app, acc).get(`/v1/cash-advances/${c.body.id}`).expect(200);
    expect(g.body.amounts).toMatchObject({ refunded: '100.00', refundDue: '50.00' });
  });

  it('ฐานข้อมูล: role แอปแก้/ลบการเงินเข้าออกและประวัติอนุมัติไม่ได้', async () => {
    for (const sql of [
      'UPDATE cash_advance_movement SET amount = 1',
      'DELETE FROM cash_advance_movement',
      'UPDATE cash_advance_review SET reason = $$x$$',
      'DELETE FROM cash_advance_review',
      'DELETE FROM cash_advance_expense',
    ]) {
      await expect(asApp(sql), sql).rejects.toThrow(/permission denied/);
    }
  });

  it('ใบเสร็จ: ชนิดผิด / ยังไม่อัปโหลด → 422 · รายการที่ถูกแทนที่ปลดไฟล์ให้ใช้ซ้ำได้', async () => {
    const c = await create('500').expect(201);
    const other = await api(app, acc)
      .post('/v1/documents')
      .send({ kind: 'OTHER', mime: 'image/png', bytes: PNG.length, filename: 'x.png' })
      .expect(201);
    const pending = await api(app, acc)
      .post('/v1/documents')
      .send({ kind: 'RECEIPT', mime: 'image/png', bytes: PNG.length, filename: 'y.png' })
      .expect(201);
    const sub = (docId: string) =>
      api(app, acc)
        .post(`/v1/cash-advances/${c.body.id}/submit`)
        .send({ expenses: [{ category: 'TOLL', amount: '50', receiptDocumentId: docId }] });
    expect((await sub(pending.body.id).expect(422)).body.errors[0].code).toBe('not_uploaded');
    // ชนิดผิด (อัปโหลดเสร็จ)
    const u = new URL(other.body.uploadUrl);
    await request(app.getHttpServer())
      .put(u.pathname + u.search)
      .set('Content-Type', 'application/octet-stream')
      .send(PNG)
      .expect(200);
    expect((await sub(other.body.id).expect(422)).body.errors[0].code).toBe('invalid_kind');
    // ส่งพร้อมใบเสร็จ → ตีกลับ → ส่งใหม่โดยไม่มีรายการเดิม → ไฟล์ว่าง → ใช้กับเงินเบิกอื่นได้
    const doc = await receipt();
    await sub(doc).expect(200);
    await api(app, appr)
      .post(`/v1/cash-advances/${c.body.id}/return`)
      .send({ reason: 'ขอแก้ประเภทค่าใช้จ่าย' })
      .expect(200);
    const re = await api(app, acc)
      .post(`/v1/cash-advances/${c.body.id}/submit`)
      .send({ expenses: [{ category: 'FUEL', amount: '60' }] })
      .expect(200);
    const voided = re.body.expenses.find((e: { status: string }) => e.status === 'VOIDED');
    expect(voided.receipt).toBeNull();
    const a = await audits(c.body.id);
    const last = a.filter((x) => x.action === 'cash_advance.submitted').at(-1)!;
    expect(
      (last.before as { expenses: { receiptDocumentId: string }[] }).expenses[0]!.receiptDocumentId,
    ).toBe(tryDecodeId('document', doc));
    const c2 = await create('100').expect(201);
    await api(app, acc)
      .post(`/v1/cash-advances/${c2.body.id}/submit`)
      .send({ expenses: [{ category: 'TOLL', amount: '50', receiptDocumentId: doc }] })
      .expect(200);
  });

  it('audit: ค้นด้วย cadv_ id · role บัญชี (อ่านของบัญชี) เห็น', async () => {
    const c = await create('20').expect(201);
    const accAudit = await tokenFor(tenantId, 'audit.accounting:read', 'user-acc-audit');
    const r = await api(app, accAudit)
      .get(`/v1/audit-logs?entityType=advance&entityId=${c.body.id}`)
      .expect(200);
    expect(r.body.data.map((x: { action: string }) => x.action)).toContain('cash_advance.created');
    expect(r.body.data[0].entityId).toBe(c.body.id);
  });

  it('อินเทอร์เฟซ T06: ใบเสร็จผิด → 422 · version เพิ่ม · หลังเคลียร์/รายการถูกแทนที่ → เปลี่ยนสถานะไม่ได้', async () => {
    const c = await create('300.00').expect(201);
    const id = tryDecodeId('cashAdvance', c.body.id)!;
    const svc = app.get(CashAdvancesService);
    const bad = await runSvc(() =>
      svc.linkExpense({
        cashAdvanceId: id,
        source: 'DRIVER_APP',
        sourceRefId: randomUUID(),
        category: 'TOLL',
        amount: '10.00',
        receiptDocumentId: randomUUID(),
      }),
    ).catch((e: { code?: string; errors?: { code: string }[] }) => e);
    expect(bad).toMatchObject({ code: 'validation_failed', errors: [{ code: 'not_found' }] });
    const ref = randomUUID();
    await runSvc(() =>
      svc.linkExpense({
        cashAdvanceId: id,
        source: 'DRIVER_APP',
        sourceRefId: ref,
        category: 'TOLL',
        amount: '10.00',
      }),
    );
    const g = await api(app, acc).get(`/v1/cash-advances/${c.body.id}`).expect(200);
    expect(g.body.version).toBe(2);
    // ปฏิเสธต้องมีเหตุผล ≥ 10 ตัวอักษร
    for (const r of [undefined, 'สั้น', '   x   '])
      await expect(
        runSvc(() => svc.setLinkedExpenseStatus('DRIVER_APP', ref, 'REJECTED', r)),
      ).rejects.toMatchObject({ code: 'validation_failed', errors: [{ field: 'reason' }] });
    await runSvc(() =>
      svc.setLinkedExpenseStatus('DRIVER_APP', ref, 'APPROVED', 'ตรวจใบเสร็จแล้ว'),
    );
    const g2 = await api(app, acc).get(`/v1/cash-advances/${c.body.id}`).expect(200);
    expect(g2.body.version).toBe(3);
    expect(g2.body.expenses[0]).toMatchObject({
      status: 'APPROVED',
      decisionReason: 'ตรวจใบเสร็จแล้ว',
    });
    await api(app, acc)
      .post(`/v1/cash-advances/${c.body.id}/submit`)
      .send({ expenses: [] })
      .expect(200);
    await api(app, appr)
      .post(`/v1/cash-advances/${c.body.id}/approve`)
      .send({ reason: REASON })
      .expect(200);
    // หลังเคลียร์แล้ว → 409 (แม้เหตุผลครบ)
    await expect(
      runSvc(() =>
        svc.setLinkedExpenseStatus('DRIVER_APP', ref, 'REJECTED', 'ใบเสร็จไม่ตรงกับยอดที่ส่ง'),
      ),
    ).rejects.toMatchObject({ code: 'invalid_state_transition' });
  });
});
