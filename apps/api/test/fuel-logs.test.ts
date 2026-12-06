import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { SYSTEM_ROLES, VEHICLE_COST_CATEGORIES } from '@tms/domain';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodeId, tryDecodeId } from '../src/common/ids';
import { requestContext } from '../src/common/request-context';
import { DbService } from '../src/db/db.service';
import { FuelLogsService } from '../src/modules/fuel-logs/fuel-logs.service';
import { createTenantWithDefaults } from '../src/modules/tenants/bootstrap';
import { api, bootApp, platform, tokenFor, truncateAll } from './helpers';

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(32, 7),
]);
const REASON = 'ตรวจใบเสร็จแล้ว ยอดถูกต้อง';

/**
 * P2D-ST5-T06 น้ำมัน/ค่าใช้จ่ายเดินรถ (docs/04 B2 ส่วน 6 · docs/01 §3.8 `fuel_log` · ต้นแบบ v4 `fuel`) — เกณฑ์ตรวจรับ:
 * อนุมัติแล้วมี vehicle_cost 1 แถว (อนุมัติซ้ำไม่สร้างเพิ่ม) · ตีกลับไม่มี vehicle_cost · ผูกเงินเบิกแล้วยอดคงเหลือลด ·
 * เลขไมล์ → ประวัติ source FUEL_LOG · เหตุผล + audit · สิทธิ์ · ผู้บันทึกตรวจเองไม่ได้ · แอปคนขับ (service)
 */
describe('fuel logs (P2D-ST5-T06)', () => {
  let app: NestExpressApplication;
  const db = platform();
  let tenantId: string;
  let otherId: string;
  let acc: string;
  let appr: string;
  let viewer: string;
  let dispatcher: string;
  let other: string;
  let seed = 0;
  const as = (role: keyof typeof SYSTEM_ROLES, sub = `user-${role}`, tid = tenantId) =>
    tokenFor(tid, SYSTEM_ROLES[role].permissions.join(' '), sub);

  beforeAll(async () => {
    process.env.FILES_ROOT = mkdtempSync(join(tmpdir(), 'tms-fuel-'));
    await truncateAll();
    app = await bootApp();
    tenantId = (await createTenantWithDefaults(db, { name: 'บริษัท น้ำมัน' })).id;
    otherId = (await createTenantWithDefaults(db, { name: 'บริษัท อื่น' })).id;
    acc = await as('accounting');
    appr = await as('approver');
    viewer = await as('viewer');
    dispatcher = await as('dispatcher');
    other = await tokenFor(otherId);
  });
  afterAll(async () => {
    await app.close();
    await db.$disconnect();
  });

  async function vehicle(
    opts: { ownership?: 'OWN' | 'SUBCONTRACT'; tank?: number; odo?: number } = {},
  ) {
    const n = ++seed;
    const vt = await db.vehicleType.create({
      data: { tenantId, code: `FX-${n}`, nameTh: `ประเภท ${n}`, vehicleClass: '6W' },
    });
    let carrierId: string | undefined;
    if (opts.ownership === 'SUBCONTRACT')
      carrierId = (
        await db.carrier.create({
          data: {
            tenantId,
            code: `CAR-FX${n}`,
            legalName: `รถร่วม ${n}`,
            taxId: `0105${String(560000000 + n).padStart(9, '0')}`,
            entityType: 'JURISTIC',
          },
        })
      ).id;
    const v = await db.vehicle.create({
      data: {
        tenantId,
        plate: `72-${2000 + n}`,
        plateProvince: 'TH-10',
        plateKey: `72${2000 + n}|TH-10`,
        plateNorm: `72${2000 + n}`,
        vehicleTypeId: vt.id,
        ownership: opts.ownership ?? 'OWN',
        ...(carrierId ? { carrierId } : {}),
        fuelType: 'DIESEL',
        tankCapacityL: opts.tank ?? 200,
      },
    });
    if (opts.odo !== undefined)
      await db.vehicleOdometerReading.create({
        data: {
          tenantId,
          vehicleId: v.id,
          readingKm: opts.odo,
          readAt: new Date('2026-11-01T00:00:00Z'),
          source: 'MANUAL',
        },
      });
    return { uuid: v.id, id: encodeId('vehicle', v.id) };
  }

  async function driver(defaultVehicleId?: string) {
    const n = ++seed;
    const d = await db.driver.create({
      data: {
        tenantId,
        code: `FXD-${n}`,
        name: `คนขับน้ำมัน ${n}`,
        phone: `08${String(40_000_000 + n).padStart(8, '0')}`,
        phoneNorm: `08${String(40_000_000 + n).padStart(8, '0')}`,
        employmentType: 'EMPLOYEE_PER_TRIP',
        ...(defaultVehicleId ? { defaultVehicleId } : {}),
      },
    });
    return { uuid: d.id, id: encodeId('driver', d.id) };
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

  const create = (body: object, token = acc) => api(app, token).post('/v1/fuel-logs').send(body);
  const fuel = (vehicleId: string, extra: object = {}, token = acc) =>
    create(
      {
        vehicleId,
        entryType: 'FUEL',
        filledAt: '2026-11-20T06:42:00+07:00',
        liters: '62.00',
        pricePerLiter: '31.94',
        amount: '1980.28',
        fuelType: 'DIESEL',
        station: 'PTT สาขาบางนา กม.5',
        ...extra,
      },
      token,
    );
  const costs = (id: string) =>
    db.vehicleCost.findMany({
      where: { tenantId, sourceType: 'fuel_log', sourceId: tryDecodeId('fuelLog', id)! },
    });
  const audits = (id: string) =>
    db.auditLog.findMany({
      where: { tenantId, entityType: 'fuel_log', entityId: tryDecodeId('fuelLog', id)! },
      orderBy: { at: 'asc' },
    });

  it('บันทึกด้วยมือ → รอตรวจ + เลข FX + ยอด 2 ตำแหน่ง + audit', async () => {
    const v = await vehicle();
    const r = await fuel(v.id).expect(201);
    expect(r.body).toMatchObject({
      status: 'PENDING',
      source: 'MANUAL',
      entryType: 'FUEL',
      liters: '62.00',
      pricePerLiter: '31.94',
      amount: '1980.28',
      station: 'PTT สาขาบางนา กม.5',
      anomalyFlag: false,
      anomalies: [],
      kmPerLiter: null,
      vehicle: { id: v.id, plate: expect.any(String), ownership: 'OWN' },
      createdBySelf: true,
    });
    expect(r.body.logNo).toMatch(/^FX-\d{4}-\d{4}$/);
    expect(r.headers.etag).toBe('"1"');
    const a = await audits(r.body.id);
    expect(a.map((x) => x.action)).toEqual(['fuel_log.created']);
    // ยังไม่ตรวจ = ยังไม่มีต้นทุนรถ
    expect(await costs(r.body.id)).toHaveLength(0);
  });

  it('ตรวจแล้ว → vehicle_cost 1 แถว (หมวด FUEL, วันที่เติม) · อนุมัติซ้ำ 409 ไม่สร้างเพิ่ม · เหตุผล + audit', async () => {
    const v = await vehicle();
    const r = await fuel(v.id).expect(201);
    await api(app, appr)
      .post(`/v1/fuel-logs/${r.body.id}/approve`)
      .send({ reason: 'สั้น' })
      .expect(422);
    const ok = await api(app, appr)
      .post(`/v1/fuel-logs/${r.body.id}/approve`)
      .set('If-Match', '"1"')
      .send({ reason: REASON })
      .expect(200);
    expect(ok.body).toMatchObject({ status: 'APPROVED', decisionReason: REASON, version: 2 });
    const c = await costs(r.body.id);
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ category: 'FUEL', vehicleId: v.uuid });
    expect(c[0]!.amount.toFixed(2)).toBe('1980.28');
    expect(c[0]!.occurredOn.toISOString().slice(0, 10)).toBe('2026-11-20');
    await api(app, appr)
      .post(`/v1/fuel-logs/${r.body.id}/approve`)
      .send({ reason: REASON })
      .expect(409);
    await api(app, appr)
      .post(`/v1/fuel-logs/${r.body.id}/reject`)
      .send({ reason: REASON })
      .expect(409);
    expect(await costs(r.body.id)).toHaveLength(1);
    const a = await audits(r.body.id);
    expect(a.map((x) => x.action)).toEqual(['fuel_log.created', 'fuel_log.approved']);
    expect(a[1]!.reason).toBe(REASON);
  });

  it('แจ้งผิดปกติ (ตีกลับ) → ไม่มี vehicle_cost · เหตุผลบังคับ · If-Match ไม่ตรง 412', async () => {
    const v = await vehicle();
    const r = await create({
      vehicleId: v.id,
      entryType: 'TOLL',
      filledAt: '2026-11-21T08:00:00+07:00',
      amount: '60.00',
      station: 'ด่านบางนา',
    }).expect(201);
    await api(app, appr)
      .post(`/v1/fuel-logs/${r.body.id}/reject`)
      .set('If-Match', '"9"')
      .send({ reason: 'ไม่มีใบเสร็จแนบมาด้วยครับ' })
      .expect(412);
    const x = await api(app, appr)
      .post(`/v1/fuel-logs/${r.body.id}/reject`)
      .send({ reason: 'ไม่มีใบเสร็จแนบมาด้วยครับ' })
      .expect(200);
    expect(x.body).toMatchObject({ status: 'REJECTED', anomalyFlag: false });
    expect(await costs(r.body.id)).toHaveLength(0);
    const a = await audits(r.body.id);
    expect(a.at(-1)).toMatchObject({
      action: 'fuel_log.rejected',
      reason: 'ไม่มีใบเสร็จแนบมาด้วยครับ',
    });
  });

  it('รถร่วม: ตรวจแล้วไม่ลงต้นทุนรถของเรา · ทางด่วน/ค่าปรับ/จอด ลงหมวดตามประเภท', async () => {
    const sub = await vehicle({ ownership: 'SUBCONTRACT' });
    const r = await fuel(sub.id).expect(201);
    await api(app, appr).post(`/v1/fuel-logs/${r.body.id}/approve`).send({ reason: REASON });
    expect(await costs(r.body.id)).toHaveLength(0);
    const own = await vehicle();
    for (const t of ['TOLL', 'FINE', 'PARKING', 'OTHER'] as const) {
      const y = await create({
        vehicleId: own.id,
        entryType: t,
        filledAt: '2026-11-22T08:00:00+07:00',
        amount: '100.00',
      }).expect(201);
      await api(app, appr)
        .post(`/v1/fuel-logs/${y.body.id}/approve`)
        .send({ reason: REASON })
        .expect(200);
      const c = await costs(y.body.id);
      expect(c.map((x) => x.category)).toEqual([t]);
    }
  });

  it('validation: ไม่ใช่น้ำมันห้ามมีลิตร · ยอด > 0 · อนาคตไม่ได้ · รถ/ใบเสร็จต้องมีจริง', async () => {
    const v = await vehicle();
    const bad = await create({
      vehicleId: v.id,
      entryType: 'TOLL',
      filledAt: '2026-11-22T08:00:00+07:00',
      amount: '0.00',
      liters: '5',
    }).expect(422);
    const fields = bad.body.errors.map((e: { field: string }) => e.field).sort();
    expect(fields).toEqual(['amount', 'liters']);
    await fuel(v.id, { filledAt: '2099-01-01T00:00:00Z' }).expect(422);
    await fuel(encodeId('vehicle', randomUUID())).expect(422);
    await fuel(v.id, { receiptDocumentId: encodeId('document', randomUUID()) }).expect(422);
    await fuel(v.id, { amount: '12.345' }).expect(422);
  });

  it('ใบเสร็จผูกกับรายการ · ใช้ไฟล์ซ้ำไม่ได้', async () => {
    const v = await vehicle();
    const doc = await receipt();
    const r = await fuel(v.id, { receiptDocumentId: doc }).expect(201);
    expect(r.body.receipt).toMatchObject({ id: doc, mime: 'image/png' });
    expect(r.body.receipt.downloadUrl).toContain('/v1/documents/');
    const again = await fuel(v.id, { receiptDocumentId: doc }).expect(422);
    expect(again.body.errors[0]).toMatchObject({ code: 'document_in_use' });
  });

  it('กม./ลิตร เต็มถัง → เต็มถัง + ผิดปกติ (ต่ำกว่าเฉลี่ยเกิน 20% · ลิตรเกินถัง · เลขไมล์ถอยหลัง · ชนิดน้ำมัน)', async () => {
    const v = await vehicle({ tank: 150 });
    const base = { liters: '50.00', pricePerLiter: '30.00', amount: '1500.00', isFullTank: true };
    await fuel(v.id, { ...base, filledAt: '2026-11-01T08:00:00+07:00', odometerKm: 10_000 }).expect(
      201,
    );
    const second = await fuel(v.id, {
      ...base,
      filledAt: '2026-11-05T08:00:00+07:00',
      odometerKm: 10_400,
    }).expect(201);
    expect(second.body.kmPerLiter).toBe('8.00');
    // เติมไม่เต็ม (ไม่คิด) แล้วเต็มถัง: ลิตรรวม 20 + 50 = 70 · ระยะ 300 → 4.29 (ต่ำกว่า 8 เกิน 20%)
    await fuel(v.id, {
      liters: '20.00',
      pricePerLiter: '30.00',
      amount: '600.00',
      filledAt: '2026-11-07T08:00:00+07:00',
      odometerKm: 10_550,
    }).expect(201);
    const third = await fuel(v.id, {
      ...base,
      filledAt: '2026-11-09T08:00:00+07:00',
      odometerKm: 10_700,
    }).expect(201);
    expect(third.body.kmPerLiter).toBe('4.29');
    expect(third.body.anomalies).toEqual(['KMPL_LOW']);
    expect(third.body.anomalyFlag).toBe(true);
    // ค่าเฉลี่ย ณ ตอนบันทึก (ค่าที่ใช้ตัดสิน) = Σ ระยะ ÷ Σ ลิตร ของรอบก่อนหน้า = 400 ÷ 50
    expect(third.body.vehicleAvgKmPerLiter).toBe('8.00');
    const weird = await fuel(v.id, {
      liters: '160.00',
      amount: '4800.00',
      fuelType: 'GASOLINE',
      filledAt: '2026-11-10T08:00:00+07:00',
      odometerKm: 9_000,
    }).expect(201);
    expect(weird.body.anomalies.sort()).toEqual(['FUEL_TYPE_MISMATCH', 'OVER_TANK'].sort());
    // เลขไมล์ถอยหลังเทียบประวัติเลขไมล์ของรถ (ยังไม่มีประวัติ = ไม่เทียบ)
    const v2 = await vehicle({ odo: 50_000 });
    const back = await fuel(v2.id, { odometerKm: 49_000 }).expect(201);
    expect(back.body.anomalies).toEqual(['ODOMETER_BACKWARDS']);
    // ตรวจแล้วได้ (ไม่บล็อก) แต่ไม่ลงประวัติเลขไมล์
    await api(app, appr)
      .post(`/v1/fuel-logs/${back.body.id}/approve`)
      .send({ reason: REASON })
      .expect(200);
    const rd = await db.vehicleOdometerReading.findMany({ where: { vehicleId: v2.uuid } });
    expect(rd).toHaveLength(1);
  });

  it('ตรวจแล้ว + เลขไมล์ → ประวัติเลขไมล์ source FUEL_LOG และเลขไมล์รถ', async () => {
    const v = await vehicle({ odo: 20_000 });
    const r = await fuel(v.id, { odometerKm: 20_350 }).expect(201);
    await api(app, appr)
      .post(`/v1/fuel-logs/${r.body.id}/approve`)
      .send({ reason: REASON })
      .expect(200);
    const veh = await db.vehicle.findUniqueOrThrow({ where: { id: v.uuid } });
    expect(Number(veh.odometerKm)).toBe(20_350);
    expect(veh.odometerSource).toBe('FUEL_LOG');
    const rd = await db.vehicleOdometerReading.findFirst({
      where: { vehicleId: v.uuid, source: 'FUEL_LOG' },
    });
    expect(rd).toMatchObject({ note: r.body.logNo });
  });

  it('สิทธิ์: viewer อ่านได้บันทึกไม่ได้ · ผู้จ่ายงานบันทึกได้ตรวจไม่ได้ · ผู้บันทึกตรวจรายการตัวเองไม่ได้', async () => {
    const v = await vehicle();
    await api(app, viewer).get('/v1/fuel-logs').expect(200);
    await fuel(v.id).set('Authorization', `Bearer ${viewer}`).expect(403);
    const d = await create(
      {
        vehicleId: v.id,
        entryType: 'PARKING',
        filledAt: '2026-11-22T08:00:00+07:00',
        amount: '40.00',
      },
      dispatcher,
    ).expect(201);
    await api(app, dispatcher)
      .post(`/v1/fuel-logs/${d.body.id}/approve`)
      .send({ reason: REASON })
      .expect(403);
    const mine = await fuel(v.id).expect(201);
    const self = await api(app, acc)
      .post(`/v1/fuel-logs/${mine.body.id}/approve`)
      .send({ reason: REASON })
      .expect(403);
    expect(self.body.code).toBe('self_approval_forbidden');
    // บัญชีตรวจรายการของผู้จ่ายงานได้
    await api(app, acc)
      .post(`/v1/fuel-logs/${d.body.id}/approve`)
      .send({ reason: REASON })
      .expect(200);
  });

  it('ผูกเงินเบิก: ค่าใช้จ่ายของเงินเบิกรอตรวจ → ตรวจแล้วยอดคงเหลือลด · ตีกลับ = ปฏิเสธพร้อมเหตุผล', async () => {
    const v = await vehicle();
    const d = await driver();
    const adv = await api(app, acc)
      .post('/v1/cash-advances')
      .send({ driverId: d.id, advanceDate: '2026-11-20', amount: '3000.00', method: 'CASH' })
      .expect(201);
    const other = await driver();
    // เงินเบิกของคนขับอื่น → 422
    const mis = await fuel(v.id, { driverId: other.id, cashAdvanceId: adv.body.id }).expect(422);
    expect(mis.body.errors[0]).toMatchObject({ code: 'advance_driver_mismatch' });
    // ไม่ระบุคนขับ = ใช้คนขับของเงินเบิก
    const r = await fuel(v.id, { cashAdvanceId: adv.body.id }).expect(201);
    expect(r.body).toMatchObject({
      driverId: d.id,
      cashAdvanceId: adv.body.id,
      cashAdvanceNo: adv.body.advanceNo,
    });
    let a = await api(app, acc).get(`/v1/cash-advances/${adv.body.id}`).expect(200);
    expect(a.body).toMatchObject({
      status: 'CLEARING',
      amounts: { pending: '1980.28', cleared: '0.00', balance: '3000.00' },
    });
    expect(a.body.expenses[0]).toMatchObject({ source: 'FUEL_LOG', status: 'PENDING' });
    await api(app, appr)
      .post(`/v1/fuel-logs/${r.body.id}/approve`)
      .send({ reason: REASON })
      .expect(200);
    a = await api(app, acc).get(`/v1/cash-advances/${adv.body.id}`).expect(200);
    expect(a.body.amounts).toMatchObject({ cleared: '1980.28', balance: '1019.72' });
    expect(a.body.expenses[0]).toMatchObject({ status: 'APPROVED' });
    const t = await create({
      vehicleId: v.id,
      entryType: 'TOLL',
      filledAt: '2026-11-20T09:00:00+07:00',
      amount: '120.00',
      cashAdvanceId: adv.body.id,
    }).expect(201);
    await api(app, appr)
      .post(`/v1/fuel-logs/${t.body.id}/reject`)
      .send({ reason: 'ใบเสร็จไม่ตรงเส้นทางที่วิ่ง' })
      .expect(200);
    a = await api(app, acc).get(`/v1/cash-advances/${adv.body.id}`).expect(200);
    expect(a.body.amounts).toMatchObject({ cleared: '1980.28', pending: '0.00' });
    expect(a.body.expenses[1]).toMatchObject({
      status: 'REJECTED',
      decisionReason: 'ใบเสร็จไม่ตรงเส้นทางที่วิ่ง',
    });
  });

  it('อนุมัติเคลียร์เงินเบิก: บันทึกที่ผูกไว้ตรวจแล้ว + รายการเคลียร์หมวดน้ำมัน/ทางด่วน → fuel_log CASH_ADVANCE + vehicle_cost (ไม่คีย์ซ้ำ)', async () => {
    const v = await vehicle();
    const d = await driver(v.uuid);
    const adv = await api(app, acc)
      .post('/v1/cash-advances')
      .send({ driverId: d.id, advanceDate: '2026-11-20', amount: '3000.00', method: 'CASH' })
      .expect(201);
    const linked = await fuel(v.id, { cashAdvanceId: adv.body.id }).expect(201);
    // ผู้ส่งเคลียร์ = บัญชี (ทางด่วน + เบี้ยเลี้ยง) · ผู้อนุมัติ = approver
    const g = await api(app, acc).get(`/v1/cash-advances/${adv.body.id}`).expect(200);
    const s = await api(app, acc)
      .post(`/v1/cash-advances/${adv.body.id}/submit`)
      .set('If-Match', `"${g.body.version}"`)
      .send({
        expenses: [
          { category: 'TOLL', amount: '140.00' },
          { category: 'ALLOWANCE', amount: '200.00' },
        ],
      })
      .expect(200);
    await api(app, appr)
      .post(`/v1/cash-advances/${adv.body.id}/approve`)
      .set('If-Match', `"${s.body.version}"`)
      .send({ reason: REASON })
      .expect(200);
    const l = await api(app, viewer).get(`/v1/fuel-logs/${linked.body.id}`).expect(200);
    expect(l.body).toMatchObject({ status: 'APPROVED', decisionReason: REASON });
    expect(await costs(linked.body.id)).toHaveLength(1);
    const fromAdv = await api(app, viewer)
      .get(`/v1/fuel-logs?cashAdvanceId=${adv.body.id}&source=CASH_ADVANCE`)
      .expect(200);
    expect(fromAdv.body.data).toHaveLength(1);
    expect(fromAdv.body.data[0]).toMatchObject({
      entryType: 'TOLL',
      amount: '140.00',
      status: 'APPROVED',
      source: 'CASH_ADVANCE',
      vehicle: { id: v.id },
      driverId: d.id,
    });
    const c = await costs(fromAdv.body.data[0].id);
    expect(c.map((x) => [x.category, x.amount.toFixed(2)])).toEqual([['TOLL', '140.00']]);
    const a = await api(app, acc).get(`/v1/cash-advances/${adv.body.id}`).expect(200);
    expect(a.body).toMatchObject({
      status: 'CLEARED',
      amounts: { cleared: '2320.28', pending: '0.00' },
    });
  });

  it('แอปคนขับ (service recordFromDriver): idempotent · ใบเสร็จบังคับ · รถประจำ · ผูกเงินเบิกที่เปิดอยู่อัตโนมัติ', async () => {
    const v = await vehicle();
    const d = await driver(v.uuid);
    const adv = await api(app, acc)
      .post('/v1/cash-advances')
      .send({ driverId: d.id, advanceDate: '2026-11-20', amount: '1000.00', method: 'CASH' })
      .expect(201);
    const svc = app.get(FuelLogsService);
    const run = <T>(fn: () => Promise<T>) =>
      app
        .get(DbService)
        .withTenant(tenantId, (tx) =>
          requestContext.run(
            { requestId: randomUUID(), tenantId, actorId: 'driver-app', locale: 'th', tx },
            fn,
          ),
        );
    // P2D-ST5-T05 ใบเสร็จต้องเป็นไฟล์ของคนขับคนนั้น (จองด้วย token แอป)
    const mine = async (driverUuid: string) => {
      const id = await receipt();
      await db.storedDocument.update({
        where: { id: tryDecodeId('document', id)! },
        data: { createdBy: `driver:${driverUuid}` },
      });
      return id;
    };
    const doc = await mine(d.uuid);
    const input = {
      clientEventId: randomUUID(),
      entryType: 'FUEL' as const,
      amount: '500.00',
      liters: '15.66',
      pricePerLiter: '31.94',
      odometerKm: 120500,
      isFullTank: false,
      stationName: 'บางจาก วังน้อย',
      gps: { lat: 14.21, lng: 100.7 },
      receiptDocumentId: doc,
      occurredAt: '2026-11-20T10:00:00+07:00',
    };
    const a = await run(() => svc.recordFromDriver(d.uuid, input, 'http://x'));
    expect(a).toMatchObject({
      source: 'DRIVER_APP',
      status: 'PENDING',
      vehicle: { id: v.id },
      cashAdvanceId: adv.body.id,
    });
    const b = await run(() => svc.recordFromDriver(d.uuid, input, 'http://x'));
    expect(b.id).toBe(a.id);
    await expect(
      run(() =>
        svc.recordFromDriver(
          d.uuid,
          { ...input, clientEventId: randomUUID(), receiptDocumentId: '' },
          'http://x',
        ),
      ),
    ).rejects.toThrow();
    // id ผิดรูป = 422 (ไม่ใช่ 500)
    await expect(
      run(() =>
        svc.recordFromDriver(
          d.uuid,
          { ...input, clientEventId: randomUUID(), tripId: 'trp_nope' },
          'http://x',
        ),
      ),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    // event id เดียวกันของคนขับอื่น = คนละรายการ (idempotent ต่อคนขับ)
    const d2 = await driver(v.uuid);
    const doc2 = await mine(d2.uuid);
    // ใบเสร็จของคนขับอื่น = ไม่พบ
    await expect(
      run(() =>
        svc.recordFromDriver(
          d2.uuid,
          { ...input, clientEventId: randomUUID(), receiptDocumentId: doc },
          'http://x',
        ),
      ),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    const c = await run(() =>
      svc.recordFromDriver(d2.uuid, { ...input, receiptDocumentId: doc2 }, 'http://x'),
    );
    expect(c.id).not.toBe(a.id);
    const g = await api(app, acc).get(`/v1/cash-advances/${adv.body.id}`).expect(200);
    expect(g.body.amounts.pending).toBe('500.00');
    expect(g.body.expenses[0].receipt).not.toBeNull();
  });

  it('รายการ + ตัวกรอง + สรุป KPI/แท็บ', async () => {
    const list = await api(app, viewer).get('/v1/fuel-logs?limit=2').expect(200);
    expect(list.body.data).toHaveLength(2);
    expect(list.body.hasMore).toBe(true);
    const next = await api(app, viewer)
      .get(`/v1/fuel-logs?limit=2&cursor=${list.body.nextCursor}`)
      .expect(200);
    expect(next.body.data[0].id).not.toBe(list.body.data[1].id);
    const tolls = await api(app, viewer).get('/v1/fuel-logs?entryType=TOLL').expect(200);
    expect(tolls.body.data.every((x: { entryType: string }) => x.entryType === 'TOLL')).toBe(true);
    const bad = await api(app, viewer).get('/v1/fuel-logs?anomaly=true').expect(200);
    expect(
      bad.body.data.every(
        (x: { anomalyFlag: boolean; status: string }) => x.anomalyFlag || x.status === 'REJECTED',
      ),
    ).toBe(true);
    const st = await api(app, viewer).get('/v1/fuel-logs?station=บางนา').expect(200);
    expect(st.body.data.length).toBeGreaterThan(0);
    await api(app, viewer).get('/v1/fuel-logs?status=NOPE').expect(422);
    const s = await api(app, viewer).get('/v1/fuel-logs/summary').expect(200);
    expect(s.body).toMatchObject({
      month: expect.stringMatching(/^\d{4}-\d{2}$/),
      litersThisMonth: expect.stringMatching(/^\d+\.\d{2}$/),
      amountThisMonth: expect.stringMatching(/^\d+\.\d{2}$/),
      counts: {
        FUEL: expect.any(Number),
        TOLL: expect.any(Number),
        FINE_PARKING: expect.any(Number),
        OTHER: expect.any(Number),
      },
    });
    // รายการผิดปกติ = ช่วงเดียวกับการ์ดอื่น (เดือนนี้) — รายการเดือนก่อนไม่นับ
    expect(s.body.from < s.body.to).toBe(true);
    const before = s.body.anomalyCount;
    const v = await vehicle();
    const now = await create({
      vehicleId: v.id,
      entryType: 'FINE',
      filledAt: new Date().toISOString(),
      amount: '500.00',
    }).expect(201);
    await api(app, appr)
      .post(`/v1/fuel-logs/${now.body.id}/reject`)
      .send({ reason: 'ค่าปรับคนขับรับผิดชอบเอง' })
      .expect(200);
    const s2 = await api(app, viewer).get('/v1/fuel-logs/summary').expect(200);
    expect(s2.body.anomalyCount).toBe(before + 1);
    const inMonth = await api(app, viewer)
      .get(`/v1/fuel-logs?anomaly=true&filledFrom=${s2.body.from}&filledTo=${s2.body.to}`)
      .expect(200);
    expect(inMonth.body.data.map((x: { id: string }) => x.id)).toContain(now.body.id);
    expect(s.body.counts.FINE_PARKING).toBeGreaterThan(0);
  });

  it('กม./ลิตร คิดรอบถัดไปใหม่: บันทึกย้อนหลัง · ตีกลับรายการเต็มถัง', async () => {
    const v = await vehicle();
    const full = { pricePerLiter: '30.00', isFullTank: true };
    await fuel(v.id, {
      ...full,
      liters: '50.00',
      amount: '1500.00',
      filledAt: '2026-10-01T08:00:00+07:00',
      odometerKm: 1000,
    }).expect(201);
    const mid = await fuel(v.id, {
      ...full,
      liters: '50.00',
      amount: '1500.00',
      filledAt: '2026-10-05T08:00:00+07:00',
      odometerKm: 1400,
    }).expect(201);
    const last = await fuel(v.id, {
      ...full,
      liters: '50.00',
      amount: '1500.00',
      filledAt: '2026-10-09T08:00:00+07:00',
      odometerKm: 1800,
    }).expect(201);
    expect(last.body.kmPerLiter).toBe('8.00');
    // เติมไม่เต็มย้อนหลังระหว่าง mid กับ last → last = 400 ÷ (30 + 50)
    await fuel(v.id, {
      liters: '30.00',
      pricePerLiter: '30.00',
      amount: '900.00',
      filledAt: '2026-10-07T08:00:00+07:00',
    }).expect(201);
    let g = await api(app, viewer).get(`/v1/fuel-logs/${last.body.id}`).expect(200);
    expect(g.body.kmPerLiter).toBe('5.00');
    // ตีกลับ mid (เต็มถัง) → last เทียบเต็มถังครั้งแรก: 800 ÷ (30 + 50) = 10.00
    await api(app, appr)
      .post(`/v1/fuel-logs/${mid.body.id}/reject`)
      .send({ reason: 'ใบเสร็จซ้ำกับรายการอื่น' })
      .expect(200);
    g = await api(app, viewer).get(`/v1/fuel-logs/${last.body.id}`).expect(200);
    expect(g.body.kmPerLiter).toBe('10.00');
  });

  it('maker-checker ผ่านอนุมัติเคลียร์: ผู้อนุมัติเคลียร์บันทึกน้ำมันที่ผูกไว้เอง → 403 · ผูกเงินเบิกที่รออนุมัติไม่ได้', async () => {
    const v = await vehicle();
    const d = await driver(v.uuid);
    const acc2 = await as('accounting', 'user-accounting-2');
    const adv = await api(app, acc)
      .post('/v1/cash-advances')
      .send({ driverId: d.id, advanceDate: '2026-11-20', amount: '3000.00', method: 'CASH' })
      .expect(201);
    await fuel(v.id, { cashAdvanceId: adv.body.id }, acc2).expect(201);
    const g = await api(app, acc).get(`/v1/cash-advances/${adv.body.id}`).expect(200);
    await api(app, acc)
      .post(`/v1/cash-advances/${adv.body.id}/submit`)
      .set('If-Match', `"${g.body.version}"`)
      .send({ expenses: [] })
      .expect(200);
    // รออนุมัติ: เพิ่มบันทึกผูกไม่ได้
    const sub = await fuel(v.id, { cashAdvanceId: adv.body.id }).expect(422);
    expect(sub.body.errors[0]).toMatchObject({ field: 'cashAdvanceId', code: 'advance_submitted' });
    const self = await api(app, acc2)
      .post(`/v1/cash-advances/${adv.body.id}/approve`)
      .send({ reason: REASON })
      .expect(403);
    expect(self.body.code).toBe('self_approval_forbidden');
    const a = await api(app, acc).get(`/v1/cash-advances/${adv.body.id}`).expect(200);
    expect(a.body.status).toBe('SUBMITTED');
  });

  it('เคลียร์หมวดค่าใช้จ่ายเดินรถแต่หารถไม่ได้ → 422 vehicle_required (ไม่ข้ามเงียบ) · เบี้ยเลี้ยงอย่างเดียวผ่าน · เตือนคีย์ซ้ำ', async () => {
    const d = await driver();
    const mk = () =>
      api(app, acc)
        .post('/v1/cash-advances')
        .send({ driverId: d.id, advanceDate: '2026-11-20', amount: '1000.00', method: 'CASH' })
        .expect(201);
    const a1 = await mk();
    const bad = await api(app, acc)
      .post(`/v1/cash-advances/${a1.body.id}/submit`)
      .send({ expenses: [{ category: 'TOLL', amount: '60.00' }] })
      .expect(422);
    expect(bad.body.errors[0]).toMatchObject({ field: 'expenses', code: 'vehicle_required' });
    await api(app, acc)
      .post(`/v1/cash-advances/${a1.body.id}/submit`)
      .send({ expenses: [{ category: 'ALLOWANCE', amount: '200.00' }] })
      .expect(200);
    // คีย์ซ้ำ: รายการเคลียร์ FUEL ยอดเท่ากับบันทึกน้ำมันที่ผูกอยู่ → warnings
    const v = await vehicle();
    const d2 = await driver(v.uuid);
    const a2 = await api(app, acc)
      .post('/v1/cash-advances')
      .send({ driverId: d2.id, advanceDate: '2026-11-20', amount: '3000.00', method: 'CASH' })
      .expect(201);
    await fuel(v.id, { cashAdvanceId: a2.body.id }).expect(201);
    const s = await api(app, acc)
      .post(`/v1/cash-advances/${a2.body.id}/submit`)
      .send({ expenses: [{ category: 'FUEL', amount: '1980.28' }] })
      .expect(200);
    expect(s.body.warnings).toEqual(['possible_duplicate_fuel']);
  });

  it('หมวด vehicle_cost ใน CHECK ของฐาน = รายการใน @tms/domain', async () => {
    const [r] = await db.$queryRaw<{ def: string }[]>`
      SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'vehicle_cost_category'`;
    const inDb = [...(r?.def ?? '').matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]).sort();
    expect(inDb).toEqual([...VEHICLE_COST_CATEGORIES].sort());
  });

  it('แยก tenant: tenant อื่นมองไม่เห็น (404) และรายการว่าง', async () => {
    const v = await vehicle();
    const r = await fuel(v.id).expect(201);
    await api(app, other).get(`/v1/fuel-logs/${r.body.id}`).expect(404);
    await api(app, other)
      .post(`/v1/fuel-logs/${r.body.id}/approve`)
      .send({ reason: REASON })
      .expect(404);
    const l = await api(app, other).get('/v1/fuel-logs').expect(200);
    expect(l.body.data).toHaveLength(0);
  });
});
