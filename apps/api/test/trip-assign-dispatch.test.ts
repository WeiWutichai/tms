import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaClient } from '@prisma/client';
import { SYSTEM_ROLES } from '@tms/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodeId, tryDecodeId } from '../src/common/ids';
import { requestContext } from '../src/common/request-context';
import { DbService, type Tx } from '../src/db/db.service';
import { DeliveryOrderService } from '../src/modules/delivery-orders/delivery-order.service';
import { TripService } from '../src/modules/trips/trip.service';
import {
  OrderIntakeService,
  type UpsertOrderInput,
} from '../src/modules/orders/order-intake.service';
import { createTenantWithDefaults } from '../src/modules/tenants/bootstrap';
import { bangkokToday } from '../src/modules/vehicle-documents/expiry';
import { api, bootApp, platform, tokenFor, truncateAll, validTaxId } from './helpers';

/**
 * ST3-T17 ปุ่ม Assign แยกจาก Assign & dispatch + bulk (docs/04 D2; spec/03 PLN-047/048) — เกณฑ์ตรวจรับ:
 * Assign แล้วสถานะ ASSIGNED ยังไม่ส่งงาน · Dispatch แล้ว DO ทุกใบในเที่ยวเป็น DISPATCHED
 * + จัดรถและปล่อยในคำขอเดียว (atomic) · เปลี่ยนรถของเที่ยว ASSIGNED ผ่านกระดาน (reassign) · bulk ผลต่อรายการ
 *
 * (ชุดเตรียมข้อมูลเดียวกับ trips.test.ts — ST3-T11 เที่ยวรถ (trip + trip_stop): สร้างจาก DO, จุดแวะ, snapshot รถ/คนขับต่อเที่ยว (เกณฑ์ตรวจรับ: เปลี่ยนคนขับประจำ
 * หลังสร้างเที่ยวแล้วเที่ยวเดิมไม่เปลี่ยน), state machine + action API (transition ผิด → 409), ยกเลิกปล่อย DO/SO,
 * หลาย SO ลูกค้าเดียวในเที่ยวเดียว, เพิ่ม/ถอด DO, รถร่วม (offer → assign), พร้อมกัน, สิทธิ์, แยก tenant, constraint
 */
describe('trips: assign / dispatch / bulk (ST3-T17)', () => {
  let app: NestExpressApplication;
  const db = platform();
  let tenantId: string;
  let otherId: string;
  let admin: string;
  let planner: string;
  let dispatcher: string;
  let viewer: string;
  let other: string;
  let seed = 0;
  let unitTon: string;
  let vt6: string;
  let vtTrl: string;
  const today = bangkokToday();
  const uuid = (kind: Parameters<typeof tryDecodeId>[0], id: string) => tryDecodeId(kind, id)!;
  const ADDR = { line1: '1 ถ.ทดสอบ', district: 'เมือง', province: 'ชลบุรี', postcode: '20000' };
  const yymm = () => {
    const [y, m] = today.split('-');
    return `${String(Number(y) + 543).slice(-2)}${m}`;
  };

  async function company(tid: string) {
    const c = await db.company.create({
      data: {
        tenantId: tid,
        legalName: `บริษัท ผู้ออกบิล ${++seed}`,
        taxId: validTaxId(900 + seed),
      },
    });
    await db.branch.create({
      data: {
        tenantId: tid,
        companyId: c.id,
        branchCode: '00000',
        branchLabel: 'สำนักงานใหญ่',
        address: ADDR,
        isDefaultIssuer: true,
      },
    });
  }

  beforeAll(async () => {
    await truncateAll();
    app = await bootApp();
    tenantId = (await createTenantWithDefaults(db, { name: 'บริษัท เที่ยวรถ' })).id;
    otherId = (await createTenantWithDefaults(db, { name: 'บริษัท อื่น' })).id;
    await company(tenantId);
    await company(otherId);
    admin = await tokenFor(tenantId);
    planner = await tokenFor(tenantId, SYSTEM_ROLES.planner.permissions.join(' '), 'u-planner');
    dispatcher = await tokenFor(tenantId, SYSTEM_ROLES.dispatcher.permissions.join(' '), 'u-disp');
    viewer = await tokenFor(tenantId, SYSTEM_ROLES.viewer.permissions.join(' '), 'u-view');
    other = await tokenFor(otherId);
    const us = (await api(app, admin).get('/v1/units?limit=50').expect(200)).body.data as {
      id: string;
      code: string;
    }[];
    unitTon = uuid('unit', us.find((u) => u.code === 'TON')!.id);
    const types = (await api(app, admin).get('/v1/vehicle-types?limit=50').expect(200)).body
      .data as { id: string; code: string }[];
    vt6 = types.find((t) => t.code === '6W')!.id;
    vtTrl = types.find((t) => t.code === 'TRL')!.id;
  });
  afterAll(async () => {
    await app.close();
    await db.$disconnect();
  });

  const run = <T>(fn: (tx: Tx) => Promise<T>, tid = tenantId) =>
    app
      .get(DbService)
      .withTenant(tid, (tx) =>
        requestContext.run(
          { requestId: randomUUID(), tenantId: tid, actorId: 'user-test', locale: 'th', tx },
          () => fn(tx),
        ),
      );
  const upsert = (input: UpsertOrderInput, tid = tenantId) =>
    run((tx) => app.get(OrderIntakeService).upsertOrder(input, tx), tid);

  const newSite = async (token = admin) =>
    uuid(
      'site',
      (
        await api(app, token)
          .post('/v1/customer-sites')
          .send({ name: `จุดรับส่ง ${++seed}`, kind: 'DROPOFF', address: ADDR })
          .expect(201)
      ).body.id,
    );
  const newCustomer = async (token = admin) =>
    uuid(
      'customer',
      (
        await api(app, token)
          .post('/v1/customers')
          .send({ legalName: `ลูกค้า ${++seed}`, taxId: validTaxId(9700 + seed) })
          .expect(201)
      ).body.id,
    );
  type Key = { customer: string; origin: string; dest: string };
  const key = async (): Promise<Key> => ({
    customer: await newCustomer(),
    origin: await newSite(),
    dest: await newSite(),
  });
  const order = (k: Key, window?: [string, string]): UpsertOrderInput => ({
    source: 'MANUAL',
    customer: { id: k.customer },
    requestedDate: today,
    stops: [
      { type: 'PICKUP', siteId: k.origin },
      {
        type: 'DELIVERY',
        siteId: k.dest,
        ...(window ? { windowStart: window[0], windowEnd: window[1] } : {}),
      },
    ],
    lines: [{ description: 'ปูนซีเมนต์', qty: '2', unitId: unitTon, weightKg: '2000' }],
  });
  /** SO ใหม่ → DO (public id) + uuid SO */
  const newDo = async (k?: Key, tid = tenantId, window?: [string, string]) => {
    const kk = k ?? (await key());
    const { order: so } = await upsert(order(kk, window), tid);
    const [d] = await run((tx) => app.get(DeliveryOrderService).listForOrder(so.id, {}, tx), tid);
    return { id: encodeId('deliveryOrder', d!.id), uuid: d!.id, soId: so.id, key: kk };
  };
  const soStatus = async (id: string) =>
    await db.salesOrder.findUniqueOrThrow({ where: { id }, include: { holdReasonCode: true } });
  const doRow = (id: string) => db.deliveryOrder.findUniqueOrThrow({ where: { id } });

  const newVehicle = async (extra: object = {}) =>
    (
      await api(app, admin)
        .post('/v1/vehicles')
        .send({
          plate: `7${++seed % 10}-${String(1000 + seed)}`,
          plateProvince: 'TH-10',
          vehicleTypeId: vt6,
          ownership: 'OWN',
          ...extra,
        })
        .expect(201)
    ).body as { id: string; plate: string; version: number };
  const newDriver = async (extra: object = {}) => {
    const n = ++seed;
    return (
      await api(app, admin)
        .post('/v1/drivers')
        .send({
          name: `คนขับ ${n}`,
          phone: `089-${String(n).padStart(3, '0')}-${String(n).padStart(4, '0')}`,
          employmentType: 'EMPLOYEE_SALARIED',
          licenceClass: 'T2',
          licenceExpiresOn: '2030-03-31',
          ...extra,
        })
        .expect(201)
    ).body as { id: string; name: string; version: number };
  };
  const createTrip = (deliveryOrderIds: string[], extra: object = {}, token = admin) =>
    api(app, token)
      .post('/v1/trips')
      .send({ tripDate: today, deliveryOrderIds, ...extra });
  const act = (id: string, verb: string, body: object = {}, token = admin) =>
    api(app, token).post(`/v1/trips/${id}/${verb}`).send(body);

  const audit = (id: string, action: string) =>
    db.auditLog.findMany({ where: { entityId: uuid('trip', id), action } });
  const hist = (id: string) =>
    db.docStatusHistory
      .findMany({ where: { docType: 'trip', docId: uuid('trip', id) }, orderBy: { at: 'asc' } })
      .then((h) => h.map((x) => x.event));
  /** เที่ยว PLANNING 2 DO บนรถที่มีคนขับประจำ */
  const planned = async () => {
    const v = await newVehicle();
    const d = await newDriver({ defaultVehicleId: v.id });
    const k = await key();
    const a = await newDo(k);
    const b = await newDo(k);
    const t = (await createTrip([a.id, b.id], { vehicleId: v.id }).expect(201)).body;
    return { v, d, a, b, t };
  };

  it('เกณฑ์ตรวจรับ: Assign → ASSIGNED ยังไม่ส่งงาน (DO PLANNED, ไม่มี dispatchedAt) · Dispatch → DO ทุกใบ DISPATCHED + SO IN_TRANSIT', async () => {
    const { v, d, a, b, t } = await planned();
    expect(t.status).toBe('PLANNING');
    const r = await act(t.id, 'assign', { vehicleId: v.id }).set('If-Match', `"${t.version}"`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'ASSIGNED', dispatchedAt: null, driver: { id: d.id } });
    expect(r.body.deliveryOrders.map((x: { status: string }) => x.status)).toEqual([
      'PLANNED',
      'PLANNED',
    ]);
    expect((await doRow(a.uuid)).status).toBe('PLANNED');
    expect((await soStatus(a.soId)).status).toBe('PLANNED');
    const disp = await act(t.id, 'dispatch', {}, dispatcher)
      .set('If-Match', `"${r.body.version}"`)
      .expect(200);
    expect(disp.body.status).toBe('DISPATCHED');
    expect(disp.body.dispatchedAt).toBeTruthy();
    for (const x of [a, b]) {
      expect((await doRow(x.uuid)).status).toBe('DISPATCHED');
      expect((await soStatus(x.soId)).status).toBe('IN_TRANSIT');
    }
    expect(await hist(t.id)).toEqual(['create', 'assign', 'dispatch']);
    expect(await audit(t.id, 'trip.dispatched')).toHaveLength(1);
    const ev = await db.domainEvent.findMany({
      where: { localId: uuid('trip', t.id), type: 'trip.dispatched' },
    });
    expect(ev).toHaveLength(1);
  });

  it('Assign & dispatch ในคำขอเดียว: DISPATCHED + DO ทุกใบ DISPATCHED · ต้องมี trips:dispatch (planner 403 ไม่มีอะไรเปลี่ยน) · คำเตือนค้าง → 409 ทั้งคำขอย้อน', async () => {
    const { v, a, b, t } = await planned();
    // planner มี trips:assign แต่ไม่มี trips:dispatch
    const denied = await act(t.id, 'assign', { vehicleId: v.id, dispatch: true }, planner);
    expect(denied.status).toBe(403);
    expect(denied.body).toMatchObject({ code: 'permission_denied', required: ['trips:dispatch'] });
    expect((await api(app, admin).get(`/v1/trips/${t.id}`).expect(200)).body.status).toBe(
      'PLANNING',
    );
    const r = await act(t.id, 'assign', { vehicleId: v.id, dispatch: true }, dispatcher)
      .set('If-Match', `"${t.version}"`)
      .expect(200);
    expect(r.body).toMatchObject({ status: 'DISPATCHED' });
    expect(r.body.assignedAt).toBeTruthy();
    expect(r.body.dispatchedAt).toBeTruthy();
    for (const x of [a, b]) expect((await doRow(x.uuid)).status).toBe('DISPATCHED');
    expect(await hist(t.id)).toEqual(['create', 'assign', 'dispatch']);

    // คำเตือนค้าง (น้ำหนักเกิน) → 409 assignment_warnings และเที่ยว/DO ไม่เปลี่ยน (atomic)
    const v2 = await newVehicle();
    await newDriver({ defaultVehicleId: v2.id });
    const k = await key();
    const heavy = await upsert({
      ...order(k),
      lines: [{ description: 'เหล็ก', qty: '20', unitId: unitTon, weightKg: '20000' }],
    });
    const [hd] = await run((tx) =>
      app.get(DeliveryOrderService).listForOrder(heavy.order.id, {}, tx),
    );
    const hid = encodeId('deliveryOrder', hd!.id);
    const t2 = (await createTrip([hid], { vehicleId: v2.id }).expect(201)).body;
    const w = await act(t2.id, 'assign', { vehicleId: v2.id, dispatch: true }, dispatcher);
    expect(w.status).toBe(409);
    expect(w.body.code).toBe('assignment_warnings');
    const still = (await api(app, admin).get(`/v1/trips/${t2.id}`).expect(200)).body;
    expect(still).toMatchObject({ status: 'PLANNING', driver: null, version: t2.version });
    expect((await doRow(hd!.id)).status).toBe('DRAFT');
    const ok = await act(
      t2.id,
      'assign',
      {
        vehicleId: v2.id,
        dispatch: true,
        ruleKeys: w.body.warnings.map((x: { key: string }) => x.key),
        overrideReason: 'ลูกค้ายืนยันแยกส่งไม่ได้',
      },
      dispatcher,
    ).expect(200);
    expect(ok.body.status).toBe('DISPATCHED');
    expect((await doRow(hd!.id)).status).toBe('DISPATCHED');
    expect(await audit(t2.id, 'trip.rules_overridden')).toHaveLength(1);
  });

  it('เปลี่ยนรถของเที่ยว ASSIGNED ผ่าน /schedule = จัดรถใหม่ในคำขอเดียว: คงคนขับ/คนขับสำรองเดิมถ้าผ่านกฎใบขับขี่ของรถใหม่ · ไม่ผ่าน → คนขับประจำรถใหม่ · ไม่มี → 422 ไทย · ถอดรถ → 409 · version +1', async () => {
    const { v, d, t } = await planned();
    const relief = await newDriver();
    const asg = await act(t.id, 'assign', { vehicleId: v.id, reliefDriverId: relief.id }).expect(
      200,
    );
    // ถอดรถของเที่ยวที่จัดแล้ว — docs/01 §4.2 ไม่มี ASSIGNED → PLANNING
    const un = await act(t.id, 'schedule', { vehicleId: null });
    expect(un.status).toBe(409);
    expect(un.body).toMatchObject({ code: 'invalid_state_transition', event: 'unassign' });
    // รถ 6 ล้อคันอื่น (มีคนขับประจำของตัวเอง): คนขับเดิม (ท.2) ผ่าน → คงเดิมทั้งคนขับและคนขับสำรอง
    const v2 = await newVehicle();
    await newDriver({ defaultVehicleId: v2.id });
    const mv = await act(t.id, 'schedule', {
      vehicleId: v2.id,
      plannedStartAt: `${today}T13:00:00+07:00`,
      plannedEndAt: `${today}T15:00:00+07:00`,
    })
      .set('If-Match', `"${asg.body.version}"`)
      .expect(200);
    expect(mv.body).toMatchObject({
      status: 'ASSIGNED',
      vehicle: { id: v2.id, plate: v2.plate },
      driver: { id: d.id },
      reliefDriver: { id: relief.id },
      trailer: null,
    });
    // QA: 1 คำขอ = version +1 (ย้ายเวลา + จัดรถใหม่ + ตรวจกฎ)
    expect(mv.body.version).toBe(asg.body.version + 1);
    expect(await hist(t.id)).toEqual(['create', 'assign', 'reassign']);
    expect(await audit(t.id, 'trip.reassigned')).toHaveLength(1);
    expect(await audit(t.id, 'trip.rescheduled')).toHaveLength(1);
    // รถพ่วง (ต้อง ท.3) ไม่มีคนขับประจำ: คนขับเดิม ท.2 ไม่ผ่าน → 422 ข้อความไทย ไม่มีอะไรเปลี่ยน
    const trlLone = await newVehicle({ vehicleTypeId: vtTrl });
    const nd = await act(t.id, 'schedule', { vehicleId: trlLone.id });
    expect(nd.status).toBe(422);
    expect(nd.body.errors[0]).toMatchObject({ field: 'driverId', code: 'required' });
    expect(nd.body.detail).toContain('ใช้กับรถคันนี้ไม่ได้');
    // รถพ่วงที่มีคนขับประจำ ท.3 → เปลี่ยนเป็นคนขับประจำ · คนขับสำรอง ท.2 ไม่ผ่าน → ล้าง
    const trl = await newVehicle({ vehicleTypeId: vtTrl });
    const d3 = await newDriver({ defaultVehicleId: trl.id, licenceClass: 'T3' });
    const mv2 = await act(t.id, 'schedule', { vehicleId: trl.id }).expect(200);
    expect(mv2.body).toMatchObject({ driver: { id: d3.id }, reliefDriver: null });
    // หลังปล่อยรถ เปลี่ยนรถไม่ได้
    await act(t.id, 'dispatch', {}, dispatcher).expect(200);
    expect((await act(t.id, 'schedule', { vehicleId: v.id })).status).toBe(409);
  });

  it('bulk ทำตามลำดับ id เที่ยว: สองคำขอชุดเดียวกันสลับลำดับพร้อมกัน → 207 ทั้งคู่ ไม่ deadlock', async () => {
    const xs = await Promise.all([planned(), planned(), planned()]);
    const ids = xs.map((x) => x.t.id);
    const send = (items: string[]) =>
      api(app, dispatcher)
        .post('/v1/trips/bulk-assign')
        .send({ items: items.map((tripId) => ({ tripId })), dispatch: true });
    const [r1, r2] = await Promise.all([send(ids), send([...ids].reverse())]);
    expect(r1.status).toBe(207);
    expect(r2.status).toBe(207);
    // คำขอแรกที่ได้ล็อกปล่อยครบ · อีกคำขอเห็นปล่อยแล้ว (409 ต่อรายการ) — ผลเรียงตามคำขอ
    const all = [...r1.body.results, ...r2.body.results];
    expect(all.filter((x: { outcome: string }) => x.outcome === 'DISPATCHED')).toHaveLength(3);
    expect(r1.body.results.map((x: { tripId: string }) => x.tripId)).toEqual(ids);
    expect(r2.body.results.map((x: { tripId: string }) => x.tripId)).toEqual([...ids].reverse());
  });

  it('bulk: ผลต่อรายการ (207) — สำเร็จบางรายการ ไม่ใช่ all-or-nothing · 409 กฎพร้อม key · 412/404/422 ต่อรายการ · สิทธิ์ · รายการซ้ำ', async () => {
    const p1 = await planned(); // PLANNING + รถ + คนขับประจำ → จัดรถและปล่อย
    const p2 = await planned(); // ASSIGNED → ปล่อยอย่างเดียว
    await act(p2.t.id, 'assign', { vehicleId: p2.v.id }).expect(200);
    const noVeh = (await createTrip([(await newDo()).id]).expect(201)).body; // ไม่มีรถ → 422
    const p4 = await planned(); // version เก่า → 412
    const p5 = await planned(); // ปล่อยแล้ว → 409
    await act(p5.t.id, 'assign', { vehicleId: p5.v.id, dispatch: true }).expect(200);
    // คำเตือนค้าง (คนขับประจำใบขับขี่หมดอายุ = บล็อก) → 409 assignment_blocked พร้อม key
    const v6 = await newVehicle();
    await newDriver({ defaultVehicleId: v6.id, licenceExpiresOn: '2020-01-01' });
    const t6 = (await createTrip([(await newDo()).id], { vehicleId: v6.id }).expect(201)).body;
    const items = [
      { tripId: p1.t.id, version: p1.t.version },
      { tripId: p2.t.id },
      { tripId: noVeh.id },
      { tripId: p4.t.id, version: p4.t.version + 5 },
      { tripId: p5.t.id },
      { tripId: t6.id },
    ];
    expect(
      (await api(app, planner).post('/v1/trips/bulk-assign').send({ items, dispatch: true }))
        .status,
    ).toBe(403);
    const dup = await api(app, dispatcher)
      .post('/v1/trips/bulk-assign')
      .send({ items: [{ tripId: p1.t.id }, { tripId: p1.t.id }] });
    expect(dup.status).toBe(422);
    const r = await api(app, dispatcher)
      .post('/v1/trips/bulk-assign')
      .send({ items, dispatch: true })
      .expect(207);
    expect(r.body).toMatchObject({ succeeded: 2, unchanged: 0, failed: 4 });
    const by = r.body.results as {
      tripId: string;
      status: number;
      trip: { status: string } | null;
      problem: { code: string; blocks?: { key: string }[]; errors?: { field: string }[] } | null;
    }[];
    expect(by.map((x) => x.tripId)).toEqual(items.map((i) => i.tripId));
    expect(by.map((x) => x.status)).toEqual([200, 200, 422, 412, 409, 409]);
    expect(by[0]!.trip!.status).toBe('DISPATCHED');
    expect(by[1]!.trip!.status).toBe('DISPATCHED');
    expect(by[2]!.problem!.errors![0]!.field).toBe('vehicleId');
    expect(by[4]!.problem!.code).toBe('invalid_state_transition');
    expect(by[5]!.problem!.code).toBe('assignment_blocked');
    expect(by[5]!.problem!.blocks!.length).toBeGreaterThan(0);
    for (const x of [p1.a, p1.b, p2.a]) expect((await doRow(x.uuid)).status).toBe('DISPATCHED');
    // รายการที่ไม่ผ่านย้อนเฉพาะของตัวเอง (บล็อกหลังจัดรถ → ไม่จัดรถ)
    const t6now = (await api(app, admin).get(`/v1/trips/${t6.id}`).expect(200)).body;
    expect(t6now).toMatchObject({ status: 'PLANNING', driver: null });
    // review L4: รายการที่ไม่ผ่านไม่ทิ้ง audit/domain event/ประวัติสถานะ
    for (const id of [t6.id, p4.t.id]) {
      expect(
        await db.auditLog.count({
          where: { entityId: uuid('trip', id), action: { not: 'trip.created' } },
        }),
      ).toBe(0);
      expect(
        await db.domainEvent.count({
          where: { localId: uuid('trip', id), type: { not: 'trip.created' } },
        }),
      ).toBe(0);
      expect(await hist(id)).toEqual(['create']);
    }
    expect((await api(app, admin).get(`/v1/trips/${p4.t.id}`).expect(200)).body.status).toBe(
      'PLANNING',
    );
    // บริษัทอื่นเห็นเป็น 404 ต่อรายการ (ไม่เปลี่ยน)
    const x = await api(app, other)
      .post('/v1/trips/bulk-assign')
      .send({ items: [{ tripId: p4.t.id }] })
      .expect(207);
    expect(x.body.results[0]).toMatchObject({ status: 404, problem: { code: 'not_found' } });
    expect((await api(app, admin).get(`/v1/trips/${p4.t.id}`).expect(200)).body.status).toBe(
      'PLANNING',
    );
    // ยกเว้นบล็อก (ผู้มี trips:override) ด้วย key จากผลรายการ
    const ovr = await api(app, admin)
      .post('/v1/trips/bulk-assign')
      .send({
        items: [{ tripId: t6.id, ruleKeys: by[5]!.problem!.blocks!.map((b) => b.key) }],
        overrideReason: 'ผู้จัดการอนุมัติ ใบขับขี่กำลังต่ออายุ',
      })
      .expect(207);
    expect(ovr.body.results[0]).toMatchObject({ status: 200, trip: { status: 'ASSIGNED' } });
    // ไม่ dispatch: เที่ยว ASSIGNED อยู่แล้ว = สำเร็จ ไม่เปลี่ยน version
    const same = await api(app, planner)
      .post('/v1/trips/bulk-assign')
      .send({ items: [{ tripId: t6.id }] })
      .expect(207);
    expect(same.body.results[0]).toMatchObject({ status: 200, outcome: 'UNCHANGED' });
    expect(same.body).toMatchObject({ succeeded: 0, unchanged: 1, failed: 0 });
    expect(same.body.results[0].trip.version).toBe(ovr.body.results[0].trip.version);
  });

  it('review 12 ธ.ค. L2: คนขับ (หลัก/สำรอง) บนเที่ยวก่อนปล่อยรถ และหางบนเที่ยวยังไม่จบ → ลบ/ปิดใช้/ปลดระวางไม่ได้ (409) · ปล่อยรถแล้วปิดใช้งานคนขับได้ · เที่ยวยกเลิกแล้วทำได้', async () => {
    const { v, d, t } = await planned();
    const relief = await newDriver();
    const trailer = await newVehicle({ unitRole: 'TRAILER' });
    const asg = await act(t.id, 'assign', { vehicleId: v.id, reliefDriverId: relief.id }).expect(
      200,
    );
    // หางของเที่ยว (ตั้งตรงในฐาน — ไม่ขึ้นกับกฎความเข้ากันได้ของหัว-หางตอนจัดรถ)
    await db.trip.update({
      where: { id: uuid('trip', t.id) },
      data: { trailerId: uuid('vehicle', trailer.id), trailerPlateSnapshot: trailer.plate },
    });
    expect(asg.body.status).toBe('ASSIGNED');
    const post = (path: string, body: object) => api(app, admin).post(path).send(body);
    // คนขับสำรอง: ลบไม่ได้ (ถูกอ้างถึง) · ปิดใช้งานไม่ได้ (เที่ยวยังไม่จบ)
    const del = await post(`/v1/drivers/${relief.id}/delete`, {
      reason: 'ทดสอบลบคนขับสำรองที่มีเที่ยว',
    });
    expect(del.status).toBe(409);
    expect(del.body).toMatchObject({ code: 'in_use', references: { trips: 1 } });
    for (const who of [relief, d]) {
      const off = await post(`/v1/drivers/${who.id}/status`, {
        status: 'inactive',
        reason: 'ทดสอบปิดใช้งานคนขับที่มีเที่ยวค้าง',
      });
      expect(off.status, JSON.stringify(off.body)).toBe(409);
      expect(off.body).toMatchObject({ code: 'in_use_active', references: { trips: 1 } });
    }
    // เที่ยวที่ปล่อยรถแล้ว (เปลี่ยนคนขับตามปกติไม่ได้แล้ว) ไม่บล็อก — ปิดใช้งาน = ตัดสิทธิ์เข้าแอปทันที (D-85) ต้องทำได้กลางเที่ยว
    const run = await planned();
    await act(run.t.id, 'assign', { vehicleId: run.v.id, dispatch: true }, dispatcher).expect(200);
    const cut = await post(`/v1/drivers/${run.d.id}/status`, {
      status: 'inactive',
      reason: 'ทดสอบปิดใช้งานคนขับระหว่างเที่ยว',
    });
    expect(cut.status, JSON.stringify(cut.body)).toBe(200);
    expect(cut.body.status).toBe('inactive');
    // ลาได้ตามเดิม (ไม่ใช่การปิดใช้งาน)
    await post(`/v1/drivers/${relief.id}/status`, {
      status: 'on_leave',
      reason: 'ลาป่วยหนึ่งวัน',
    }).expect(200);
    // หาง: ปลดระวางไม่ได้ · ลบไม่ได้
    const ret = await post(`/v1/vehicles/${trailer.id}/status`, {
      status: 'retired',
      reason: 'ทดสอบปลดระวางหางที่มีเที่ยวค้าง',
    });
    expect(ret.status).toBe(409);
    expect(ret.body).toMatchObject({ code: 'in_use_active', references: { trips: 1 } });
    const delT = await post(`/v1/vehicles/${trailer.id}/delete`, {
      reason: 'ทดสอบลบหางที่มีเที่ยว',
    });
    expect(delT.status).toBe(409);
    expect(delT.body).toMatchObject({ code: 'in_use', references: { trips: 1 } });
    // เที่ยวยกเลิกแล้ว → ปิดใช้งานคนขับ / ปลดระวางหางได้ (ลบยังไม่ได้ — เคยถูกอ้างถึง)
    const cur = (await api(app, admin).get(`/v1/trips/${t.id}`).expect(200)).body;
    const cancel = await act(t.id, 'cancel', {
      reason: 'ทดสอบยกเลิกเที่ยวเพื่อปล่อยรถและคนขับ',
    }).set('If-Match', `"${cur.version}"`);
    expect(cancel.status, JSON.stringify(cancel.body)).toBe(200);
    await post(`/v1/drivers/${relief.id}/status`, {
      status: 'inactive',
      reason: 'ทดสอบปิดใช้งานหลังเที่ยวยกเลิก',
    }).expect(200);
    await post(`/v1/vehicles/${trailer.id}/status`, {
      status: 'retired',
      reason: 'ทดสอบปลดระวางหลังเที่ยวยกเลิก',
    }).expect(200);
    expect(
      (await post(`/v1/drivers/${relief.id}/delete`, { reason: 'ทดสอบลบหลังเที่ยวยกเลิก' })).status,
    ).toBe(409);
  });

  it('review 12 ธ.ค. L3: จัดรถ กับ ลบ/ปลดระวาง/ปิดใช้ ถือล็อกชุดเดียวกัน — ฝั่งหนึ่งรออีกฝั่งจบก่อน (ไม่ commit ทั้งคู่)', async () => {
    const { v, d, t } = await planned();
    const held = platform();
    /** ถือล็อกของ id (แทนอีกคำขอที่ยังไม่ commit) จน release ถูกเรียก */
    const hold = (publicId: string, kind: 'vehicle' | 'driver') => {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let locked!: () => void;
      const ready = new Promise<void>((r) => (locked = r));
      const done = held.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(12, hashtext(${uuid(kind, publicId)}))`;
          locked();
          await gate;
        },
        { timeout: 20_000 },
      );
      return { ready, release: () => (release(), done) };
    };
    const settled = (p: PromiseLike<unknown>) => {
      let s = false;
      void Promise.resolve(p).then(
        () => (s = true),
        () => (s = true),
      );
      return () => s;
    };
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    try {
      // 1) มีคนถือล็อกคนขับ (เช่น กำลังปิดใช้งาน) → จัดรถที่ใช้คนขับคนนี้ต้องรอ
      const h1 = hold(d.id, 'driver');
      await h1.ready;
      const assigning = act(t.id, 'assign', { vehicleId: v.id }).then((r) => r);
      const assignDone = settled(assigning);
      await wait(400);
      expect(assignDone()).toBe(false);
      await h1.release();
      expect((await assigning).status).toBe(200);
      // 2) มีคนถือล็อกรถ (เช่น กำลังจัดรถ) → ปลดระวาง/ลบรถ และปิดใช้งาน/ลบคนขับ ต้องรอ แล้วเห็นเที่ยวที่เพิ่ง commit → 409
      const h2 = hold(v.id, 'vehicle');
      const h3 = hold(d.id, 'driver');
      await Promise.all([h2.ready, h3.ready]);
      const post = (path: string, body: object) =>
        api(app, admin)
          .post(path)
          .send(body)
          .then((r) => r);
      const retire = post(`/v1/vehicles/${v.id}/status`, {
        status: 'retired',
        reason: 'ทดสอบปลดระวางชนกับการจัดรถ',
      });
      const delV = post(`/v1/vehicles/${v.id}/delete`, { reason: 'ทดสอบลบรถชนกับการจัดรถ' });
      const off = post(`/v1/drivers/${d.id}/status`, {
        status: 'inactive',
        reason: 'ทดสอบปิดใช้งานชนกับการจัดรถ',
      });
      const delD = post(`/v1/drivers/${d.id}/delete`, { reason: 'ทดสอบลบคนขับชนกับการจัดรถ' });
      const all = [retire, delV, off, delD].map(settled);
      await wait(400);
      expect(all.map((f) => f())).toEqual([false, false, false, false]);
      await h2.release();
      await h3.release();
      expect((await retire).body.code).toBe('in_use_active');
      expect((await delV).body.code).toBe('in_use');
      expect((await off).body.code).toBe('in_use_active');
      expect((await delD).body.code).toBe('in_use');
    } finally {
      await held.$disconnect();
    }
  });
});
