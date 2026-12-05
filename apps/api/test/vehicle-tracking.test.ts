import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodeId, tryDecodeId } from '../src/common/ids';
import { priceFieldNames } from '../src/common/price-fields';
import { requestContext } from '../src/common/request-context';
import { DbService } from '../src/db/db.service';
import { DeliveryOrderService } from '../src/modules/delivery-orders/delivery-order.service';
import { EntitlementService } from '../src/modules/entitlements/entitlement.service';
import {
  OrderIntakeService,
  type UpsertOrderInput,
} from '../src/modules/orders/order-intake.service';
import { createTenantWithDefaults } from '../src/modules/tenants/bootstrap';
import { bangkokToday } from '../src/modules/vehicle-documents/expiry';
import {
  api,
  bootApp,
  driverTokenFor,
  platform,
  tokenFor,
  truncateAll,
  validTaxId,
} from './helpers';

/**
 * P2D-ST6-T04 (ส่วน server) + P2D-ST6-T05 หน้าติดตามรถ (spec/04 §1 EXE-A · plan/14)
 * - `POST /v1/driver/positions`: เฉพาะเที่ยวของตนที่กำลังวิ่ง · ผลต่อจุด 207 · ส่งซ้ำ = duplicate (1 แถว) · occurredAt + receivedAt
 * - `GET /v1/tracking/vehicles`: เที่ยววันนี้ + ตำแหน่งล่าสุด + สถานะ · ไม่มีพิกัด = สถานะล่าสุดจาก event · ไม่มีราคา · แพ็กเกจ `track`
 * - `GET /v1/trips/{id}/positions`: เส้นวิ่งจริงเรียงเวลา · บริษัทอื่น = 404
 */
describe('P2D-ST6-T04/T05 ตำแหน่งรถ + หน้าติดตามรถ', () => {
  let app: NestExpressApplication;
  const db = platform();
  let tenantId: string;
  let otherId: string;
  let admin: string;
  let other: string;
  let seed = 0;
  const today = bangkokToday();
  const uuid = (kind: Parameters<typeof tryDecodeId>[0], id: string) => tryDecodeId(kind, id)!;
  const ADDR = { line1: '1 ถ.ทดสอบ', district: 'เมือง', province: 'ชลบุรี', postcode: '20000' };
  const PICK = { lat: 13.668, lng: 100.605 };
  const DROP = { lat: 13.361, lng: 100.984 };

  const run = <T>(fn: () => Promise<T>, tid: string) =>
    app
      .get(DbService)
      .withTenant(tid, (tx) =>
        requestContext.run(
          { requestId: randomUUID(), tenantId: tid, actorId: 'user-test', locale: 'th', tx },
          fn,
        ),
      );

  async function company(tid: string) {
    const c = await db.company.create({
      data: { tenantId: tid, legalName: `บริษัท ${++seed}`, taxId: validTaxId(700 + seed) },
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
  const grant = async (tid: string, featureKey: string, mode = 'grant') => {
    await db.tenantEntitlementOverride.deleteMany({ where: { tenantId: tid, featureKey } });
    await db.tenantEntitlementOverride.create({
      data: { tenantId: tid, featureKey, mode, reason: 'ทดสอบโมดูลติดตามรถ' },
    });
    app.get(EntitlementService).invalidate();
  };

  beforeAll(async () => {
    await truncateAll();
    app = await bootApp();
    tenantId = (await createTenantWithDefaults(db, { name: 'บริษัท ติดตามรถ' })).id;
    otherId = (await createTenantWithDefaults(db, { name: 'บริษัท อื่น' })).id;
    await company(tenantId);
    await company(otherId);
    await grant(tenantId, 'track');
    await grant(otherId, 'track');
    admin = await tokenFor(tenantId);
    other = await tokenFor(otherId);
  });
  afterAll(async () => {
    await app.close();
    await db.$disconnect();
  });

  const vt = async (token: string) =>
    (
      (await api(app, token).get('/v1/vehicle-types?limit=50').expect(200)).body.data as {
        id: string;
        code: string;
      }[]
    ).find((t) => t.code === '6W')!.id;
  const newVehicle = async (token = admin) =>
    (
      await api(app, token)
        .post('/v1/vehicles')
        .send({
          plate: `8${++seed % 10}-${String(3000 + seed)}`,
          plateProvince: 'TH-10',
          vehicleTypeId: await vt(token),
          ownership: 'OWN',
        })
        .expect(201)
    ).body as { id: string; plate: string };
  const newDriver = async (token = admin) => {
    const n = ++seed;
    return (
      await api(app, token)
        .post('/v1/drivers')
        .send({
          name: `คนขับ ${n}`,
          phone: `086-${String(n).padStart(3, '0')}-${String(n).padStart(4, '0')}`,
          employmentType: 'EMPLOYEE_SALARIED',
          licenceClass: 'T2',
          licenceExpiresOn: '2030-03-31',
        })
        .expect(201)
    ).body as { id: string; name: string };
  };
  const newDo = async (tid: string, token: string) => {
    const units = (await api(app, token).get('/v1/units?limit=50').expect(200)).body.data as {
      id: string;
      code: string;
    }[];
    const unit = uuid('unit', units.find((x) => x.code === 'TON')!.id);
    const customer = uuid(
      'customer',
      (
        await api(app, token)
          .post('/v1/customers')
          .send({ legalName: `ลูกค้า ติดตาม ${++seed}`, taxId: validTaxId(9500 + seed) })
          .expect(201)
      ).body.id,
    );
    const site = async (extra: object) =>
      uuid(
        'site',
        (
          await api(app, token)
            .post('/v1/customer-sites')
            .send({ name: `จุด ${++seed}`, kind: 'DROPOFF', address: ADDR, ...extra })
            .expect(201)
        ).body.id,
      );
    const origin = await site({ kind: 'PICKUP', ...PICK });
    const dest = await site({ ...DROP, geofenceRadiusM: 300 });
    const input: UpsertOrderInput = {
      source: 'MANUAL',
      customer: { id: customer },
      requestedDate: today,
      stops: [
        { type: 'PICKUP', siteId: origin },
        { type: 'DELIVERY', siteId: dest },
      ],
      lines: [{ description: 'ปูนซีเมนต์', qty: '2', unitId: unit, weightKg: '2000' }],
    };
    const { order } = await run(
      () => app.get(OrderIntakeService).upsertOrder(input, app.get(DbService).tx),
      tid,
    );
    const [d] = await run(
      () => app.get(DeliveryOrderService).listForOrder(order.id, {}, app.get(DbService).tx),
      tid,
    );
    return encodeId('deliveryOrder', d!.id);
  };
  /** เที่ยวที่ปล่อยรถแล้วของคนขับ + token แอป */
  const setup = async (o: { tid?: string; token?: string } = {}) => {
    const tid = o.tid ?? tenantId;
    const token = o.token ?? admin;
    const vehicle = await newVehicle(token);
    const driver = await newDriver(token);
    const doId = await newDo(tid, token);
    const t = (
      await api(app, token)
        .post('/v1/trips')
        .send({ tripDate: today, deliveryOrderIds: [doId], vehicleId: vehicle.id })
        .expect(201)
    ).body;
    const body = { vehicleId: vehicle.id, driverId: driver.id, dispatch: true };
    let a = await api(app, token).post(`/v1/trips/${t.id}/assign`).send(body);
    if (a.status === 409 && a.body.code === 'assignment_warnings')
      a = await api(app, token)
        .post(`/v1/trips/${t.id}/assign`)
        .send({
          ...body,
          ruleKeys: a.body.warnings.map((w: { key: string }) => w.key),
          overrideReason: 'ทดสอบ fixture หลายเที่ยวในวันเดียว',
        });
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    const stops = await db.tripStop.findMany({
      where: { tripId: uuid('trip', t.id) },
      orderBy: { sequence: 'asc' },
    });
    const { token: dtoken } = await driverTokenFor(db, tid, uuid('driver', driver.id));
    app.get(EntitlementService).invalidate();
    return {
      tripId: t.id as string,
      vehicle,
      driver,
      token: dtoken,
      pickup: encodeId('tripStop', stops[0]!.id),
    };
  };
  const at = (min: number) => new Date(Date.now() + min * 60_000).toISOString();
  /** ปล่อยรถเมื่อชั่วโมงก่อน + ถึงจุดรับ → เที่ยว IN_PROGRESS */
  const start = async (token: string, pickup: string) => {
    await db.trip.updateMany({
      where: { stops: { some: { id: uuid('tripStop', pickup) } } },
      data: { dispatchedAt: new Date(Date.now() - 60 * 60_000) },
    });
    return api(app, token)
      .post('/v1/driver/events')
      .send({
        events: [
          { clientEventId: randomUUID(), tripStopId: pickup, type: 'ARRIVE', occurredAt: at(-50) },
        ],
      })
      .expect(207);
  };
  const post = (token: string, positions: unknown[]) =>
    api(app, token).post('/v1/driver/positions').send({ positions });
  const p = (tripId: string, min: number, extra: object = {}) => ({
    tripId,
    occurredAt: at(min),
    lat: 13.6,
    lng: 100.7,
    speedKmh: 62.4,
    heading: 135,
    accuracyM: 8,
    ...extra,
  });

  it('รับตำแหน่ง: เที่ยวของตนที่กำลังวิ่ง → applied · ส่งซ้ำ = duplicate (1 แถว) · รถจากเที่ยว + occurredAt/receivedAt', async () => {
    const s = await setup();
    await start(s.token, s.pickup);
    const pts = [p(s.tripId, -6), p(s.tripId, -4, { lat: 13.55, lng: 100.75 })];
    const r = await post(s.token, pts).expect(207);
    expect(r.body).toMatchObject({ applied: 2, duplicate: 0, rejected: 0 });
    expect(r.body.results).toEqual([
      { index: 0, status: 'applied', error: null },
      { index: 1, status: 'applied', error: null },
    ]);
    // ส่งซ้ำ 2 ครั้ง (คิวออฟไลน์) + จุดซ้ำในคำขอเดียว
    await post(s.token, pts).expect(207);
    const again = await post(s.token, [pts[0], p(s.tripId, -2), p(s.tripId, -2)]).expect(207);
    expect(again.body.results.map((x: { status: string }) => x.status)).toEqual([
      'duplicate',
      'applied',
      'duplicate',
    ]);
    const rows = await db.vehiclePosition.findMany({
      where: { tripId: uuid('trip', s.tripId) },
      orderBy: { occurredAt: 'asc' },
    });
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      tenantId,
      vehicleId: uuid('vehicle', s.vehicle.id),
      source: 'driver_app',
      heading: 135,
      accuracyM: 8,
    });
    expect(Number(rows[0]!.speedKmh)).toBe(62.4);
    expect(Number(rows[1]!.lat)).toBe(13.55);
    expect(rows[0]!.occurredAt.toISOString()).toBe(new Date(pts[0]!.occurredAt).toISOString());
    expect(rows[0]!.receivedAt.getTime()).toBeGreaterThan(rows[0]!.occurredAt.getTime());
  });

  it('ปฏิเสธต่อจุด: ยังไม่ออกวิ่ง / ไม่ใช่เที่ยวของตน / บริษัทอื่น / อนาคต / รูปแบบผิด — จุดที่ผ่านยังบันทึก', async () => {
    const s = await setup();
    const notStarted = await setup();
    const stranger = await setup();
    const foreign = await setup({ tid: otherId, token: other });
    await start(s.token, s.pickup);
    const r = await post(s.token, [
      p(notStarted.tripId, -3), // ไม่ใช่ของตน (และยังไม่ออก)
      p(stranger.tripId, -3),
      p(foreign.tripId, -3),
      p(s.tripId, 10), // อนาคตเกิน 5 นาที
      { ...p(s.tripId, -3), lat: 91 },
      { ...p(s.tripId, -3), vehicleId: 'veh_x' }, // ช่องที่ไม่รู้จัก
      42,
      p(s.tripId, -3),
    ]).expect(207);
    expect(r.body.results.map((x: { status: string }) => x.status)).toEqual([
      'rejected',
      'rejected',
      'rejected',
      'rejected',
      'rejected',
      'rejected',
      'rejected',
      'applied',
    ]);
    expect(r.body.results[0].error).toMatchObject({ code: 'not_found', status: 404 });
    expect(r.body.results[2].error).toMatchObject({ code: 'not_found' });
    expect(r.body.results[3].error.errors[0]).toMatchObject({
      field: 'positions.3.occurredAt',
      code: 'in_future',
    });
    expect(r.body.results[4].error.errors[0].field).toBe('positions.4.lat');
    expect(r.body.results[6].error.errors[0].field).toBe('positions.6');
    // คนขับของเที่ยวที่ยังไม่ออกวิ่ง (DISPATCHED) → trip_not_in_progress
    const ns = await post(notStarted.token, [p(notStarted.tripId, -1)]).expect(207);
    expect(ns.body.results[0].error).toMatchObject({
      code: 'trip_not_in_progress',
      status: 409,
    });
    expect(
      await db.vehiclePosition.count({ where: { tripId: uuid('trip', notStarted.tripId) } }),
    ).toBe(0);
  });

  it('คิวมาหลังเที่ยวจบ: จุดที่เกิดก่อนเวลาจบรับได้ · หลังจบไม่รับ', async () => {
    const s = await setup();
    await start(s.token, s.pickup);
    await db.trip.update({
      where: { id: uuid('trip', s.tripId) },
      data: { status: 'COMPLETED', completedAt: new Date(Date.now() - 10 * 60_000) },
    });
    const r = await post(s.token, [p(s.tripId, -20), p(s.tripId, -5)]).expect(207);
    expect(r.body.results.map((x: { status: string }) => x.status)).toEqual([
      'applied',
      'rejected',
    ]);
    expect(r.body.results[1].error.code).toBe('trip_not_in_progress');
  });

  it('body ทั้งก้อน: เกิน 100 จุด / ว่าง → 422 · token ผู้ใช้เว็บ → 403 · ไม่มี add-on แอปคนขับ → 403', async () => {
    const s = await setup();
    await post(
      s.token,
      Array.from({ length: 101 }, (_, i) => p(s.tripId, -i)),
    ).expect(422);
    await post(s.token, []).expect(422);
    const web = await post(admin, [p(s.tripId, -1)]).expect(403);
    expect(web.body.code).toBe('permission_denied');
    await grant(tenantId, 'driver_app', 'revoke');
    try {
      const r = await post(s.token, [p(s.tripId, -1)]).expect(403);
      expect(r.body.code).toBe('driver_app_not_enabled');
    } finally {
      await grant(tenantId, 'driver_app');
    }
  });

  it('กระดานติดตาม: ตำแหน่งล่าสุด + ETA + สถานะ · ไม่มีพิกัด = สถานะจาก event · ไม่มีราคา · แยกบริษัท', async () => {
    const running = await setup();
    await start(running.token, running.pickup);
    await post(running.token, [
      p(running.tripId, -8, { lat: 13.62, lng: 100.66 }),
      p(running.tripId, -1, { lat: 13.5, lng: 100.8 }),
    ]).expect(207);
    const noGps = await setup();
    await start(noGps.token, noGps.pickup);
    const waiting = await setup();
    // ล่าช้า: จุดรับปิดแล้ว · จุดส่งเลยปลายช่วงนัด 60 นาที
    const late = await setup();
    await start(late.token, late.pickup);
    await db.tripStop.update({
      where: { id: uuid('tripStop', late.pickup) },
      data: { status: 'COMPLETED' },
    });
    await db.tripStop.updateMany({
      where: { tripId: uuid('trip', late.tripId), type: 'DELIVERY' },
      data: { windowEnd: new Date(Date.now() - 60 * 60_000) },
    });
    const foreign = await setup({ tid: otherId, token: other });

    const r = await api(app, admin).get('/v1/tracking/vehicles').expect(200);
    expect(r.body.date).toBe(today);
    const byId = (id: string) =>
      r.body.items.find((x: { tripId: string }) => x.tripId === id) as Record<string, any>;
    expect(byId(foreign.tripId)).toBeUndefined();

    const a = byId(running.tripId);
    expect(a).toMatchObject({
      tripStatus: 'IN_PROGRESS',
      trackingState: 'RUNNING',
      flags: [],
      vehicle: { id: running.vehicle.id, plate: running.vehicle.plate, ownership: 'OWN' },
      driver: { id: running.driver.id, name: running.driver.name },
      weightKg: 2000,
      lastEventType: 'ARRIVE',
      plannedRoute: null,
    });
    expect(a.position).toMatchObject({ lat: 13.5, lng: 100.8, source: 'driver_app', heading: 135 });
    expect(a.stops).toHaveLength(2);
    expect(a.stops[0]).toMatchObject({ type: 'PICKUP', status: 'ARRIVED', lat: PICK.lat });
    expect(a.nextStopId).toBe(a.stops[0].id);
    expect(a.customers[0]).toMatch(/^ลูกค้า ติดตาม/);

    // ไม่มีพิกัด: ไม่มี position แต่มี event ล่าสุด + ธงสัญญาณขาด
    const b = byId(noGps.tripId);
    expect(b.position).toBeNull();
    expect(b).toMatchObject({ trackingState: 'RUNNING', lastEventType: 'ARRIVE' });
    expect(b.flags).toContain('no_signal');
    expect(b.lastEventAt).toBeTruthy();

    expect(byId(waiting.tripId)).toMatchObject({
      tripStatus: 'DISPATCHED',
      trackingState: 'NOT_STARTED',
      position: null,
      lastEventType: null,
    });
    const l = byId(late.tripId);
    expect(l).toMatchObject({ trackingState: 'LATE', nextStopId: l.stops[1].id });
    expect(l.lateMinutes).toBeGreaterThanOrEqual(60);
    expect(r.body.summary.total).toBe(r.body.items.length);
    expect(r.body.truncated).toBe(false);
    expect(r.body.summary.late).toBeGreaterThanOrEqual(1);
    // badge เมนูติดตามรถ = ล่าช้า + ออกนอกเส้นทาง/จอดนาน (ต้นแบบ counts().track)
    const badges = (await api(app, admin).get('/v1/me/badges').expect(200)).body.data as {
      key: string;
      count: number;
    }[];
    expect(badges.find((x) => x.key === 'track')?.count).toBe(
      r.body.summary.late + r.body.summary.alert,
    );
    expect(r.body.summary.notStarted).toBeGreaterThanOrEqual(1);

    // ไม่มีราคา/ต้นทุนในคำตอบ
    const keys = new Set<string>();
    JSON.stringify(r.body, (k, v) => (keys.add(k), v));
    for (const f of priceFieldNames().keys()) expect(keys.has(f), f).toBe(false);

    // ตัวกรองรถร่วม — ไม่มีรถร่วมในชุดนี้
    const sub = await api(app, admin)
      .get('/v1/tracking/vehicles?ownership=SUBCONTRACT')
      .expect(200);
    expect(
      sub.body.items.find((x: { tripId: string }) => x.tripId === running.tripId),
    ).toBeUndefined();
    await api(app, admin).get('/v1/tracking/vehicles?date=2026-02-30').expect(422);
  });

  it('เส้นวิ่งจริง: เรียงเวลา + cursor มาตรฐาน + ส่วนเพิ่ม receivedAfter · บริษัทอื่น 404 · แพ็กเกจไม่มี track → 403 feature_not_in_plan', async () => {
    const s = await setup();
    await start(s.token, s.pickup);
    await post(s.token, [p(s.tripId, -3), p(s.tripId, -9), p(s.tripId, -6)]).expect(207);
    const r = await api(app, admin).get(`/v1/trips/${s.tripId}/positions`).expect(200);
    expect(r.body).toMatchObject({
      tripId: s.tripId,
      plannedRoute: null,
      hasMore: false,
      nextCursor: null,
    });
    const times = r.body.data.map((x: { occurredAt: string }) => Date.parse(x.occurredAt));
    expect(times).toEqual([...times].sort((x, y) => x - y));
    expect(times).toHaveLength(3);
    // pagination มาตรฐาน: limit/cursor → data/nextCursor/hasMore (cursor = occurredAt + ลำดับแถว)
    const pg1 = await api(app, admin).get(`/v1/trips/${s.tripId}/positions?limit=2`).expect(200);
    expect(pg1.body.data).toHaveLength(2);
    expect(pg1.body.hasMore).toBe(true);
    const pg2 = await api(app, admin)
      .get(`/v1/trips/${s.tripId}/positions?limit=2&cursor=${pg1.body.nextCursor}`)
      .expect(200);
    expect(pg2.body).toMatchObject({ hasMore: false, nextCursor: null });
    expect([...pg1.body.data, ...pg2.body.data]).toEqual(r.body.data);
    const bad = await api(app, admin).get(`/v1/trips/${s.tripId}/positions?cursor=xyz`).expect(422);
    expect(bad.body.errors[0]).toMatchObject({ field: 'cursor', code: 'invalid_cursor' });
    // ส่วนเพิ่มตามเวลาที่ server รับ: จุดจากคิวที่เกิดก่อนหน้าแต่มาทีหลังก็ได้
    const mark = r.body.data[2].receivedAt;
    await new Promise((ok) => setTimeout(ok, 20));
    await post(s.token, [p(s.tripId, -12)]).expect(207);
    const inc = await api(app, admin)
      .get(`/v1/trips/${s.tripId}/positions?receivedAfter=${encodeURIComponent(mark)}`)
      .expect(200);
    expect(inc.body.data).toHaveLength(1);
    await api(app, other).get(`/v1/trips/${s.tripId}/positions`).expect(404);

    // เส้นทางแผน (T-18) ส่งกลับเมื่อมี
    await db.trip.update({
      where: { id: uuid('trip', s.tripId) },
      data: {
        plannedRoute: {
          type: 'LineString',
          coordinates: [
            [100.605, 13.668],
            [100.984, 13.361],
          ],
        },
      },
    });
    const r3 = await api(app, admin).get(`/v1/trips/${s.tripId}/positions`).expect(200);
    expect(r3.body.plannedRoute.coordinates).toHaveLength(2);

    await grant(tenantId, 'track', 'revoke');
    try {
      const f = await api(app, admin).get('/v1/tracking/vehicles').expect(403);
      expect(f.body).toMatchObject({ code: 'feature_not_in_plan', featureKey: 'track' });
      await api(app, admin).get(`/v1/trips/${s.tripId}/positions`).expect(403);
    } finally {
      await grant(tenantId, 'track');
    }
  });
  it('DRV-243 สถานะตำแหน่งของเครื่อง: PUT /v1/driver/location-state → ป้าย "คนขับปิดตำแหน่ง" บนกระดาน · ค่าเก่าไม่ทับ · บริษัทอื่นไม่เห็น', async () => {
    const s = await setup();
    const put = (body: object, token = s.token) =>
      api(app, token).put('/v1/driver/location-state').send(body);
    const itemOf = async (token = admin) =>
      (
        (await api(app, token).get('/v1/tracking/vehicles').expect(200)).body.items as {
          tripId: string;
          driverLocation: { state: string; since: string } | null;
        }[]
      ).find((x) => x.tripId === s.tripId);
    expect((await itemOf())!.driverLocation).toBeNull();

    const off = await put({ state: 'SERVICE_OFF', occurredAt: at(-2) }).expect(200);
    expect(off.body).toMatchObject({ state: 'SERVICE_OFF', applied: true });
    expect((await itemOf())!.driverLocation).toMatchObject({
      state: 'SERVICE_OFF',
      since: expect.any(String),
    });
    const dev = await db.driverDevice.findFirst({
      where: { driverId: uuid('driver', s.driver.id) },
    });
    expect(dev).toMatchObject({ tenantId, locationState: 'SERVICE_OFF' });
    expect(dev!.locationStateReceivedAt!.getTime()).toBeGreaterThan(
      dev!.locationStateAt!.getTime(),
    );

    // คิวส่งช้า: รายงานที่เก่ากว่าไม่ทับ
    const old = await put({ state: 'ON', occurredAt: at(-5) }).expect(200);
    expect(old.body).toMatchObject({ state: 'SERVICE_OFF', applied: false });
    expect((await itemOf())!.driverLocation!.state).toBe('SERVICE_OFF');
    // เปิดกลับ → ON (หน้าเว็บไม่แสดงป้าย)
    await put({ state: 'ON', occurredAt: at(-1) }).expect(200);
    expect((await itemOf())!.driverLocation!.state).toBe('ON');
    await put({ state: 'PERMISSION_DENIED', occurredAt: at(0) }).expect(200);
    expect((await itemOf())!.driverLocation!.state).toBe('PERMISSION_DENIED');

    // ตรวจรูปแบบ / อนาคต / ไม่ใช่ token แอปคนขับ
    const bad = await put({ state: 'OFF', occurredAt: at(0) }).expect(422);
    expect(bad.body.errors[0].field).toBe('state');
    const fut = await put({ state: 'ON', occurredAt: at(10) }).expect(422);
    expect(fut.body.errors[0]).toMatchObject({ field: 'occurredAt', code: 'in_future' });
    await put({ state: 'ON', occurredAt: at(0) }, admin).expect(403);
    // บริษัทปิดแอปคนขับ (add-on) → 403 driver_app_not_enabled
    await db.tenantEntitlementOverride.updateMany({
      where: { tenantId, featureKey: 'driver_app' },
      data: { mode: 'revoke' },
    });
    app.get(EntitlementService).invalidate();
    try {
      const off = await put({ state: 'ON', occurredAt: at(0) }).expect(403);
      expect(off.body.code).toBe('driver_app_not_enabled');
    } finally {
      await db.tenantEntitlementOverride.updateMany({
        where: { tenantId, featureKey: 'driver_app' },
        data: { mode: 'grant' },
      });
      app.get(EntitlementService).invalidate();
    }
    // เที่ยวจบแล้ว → ไม่แสดงสถานะ (ป้ายเฉพาะเที่ยวที่ยังไม่จบ)
    await put({ state: 'SERVICE_OFF', occurredAt: at(1) }).expect(200);
    expect((await itemOf())!.driverLocation!.state).toBe('SERVICE_OFF');
    await db.trip.update({
      where: { id: uuid('trip', s.tripId) },
      data: { status: 'COMPLETED', completedAt: new Date() },
    });
    expect((await itemOf())!.driverLocation).toBeNull();
    await db.trip.update({
      where: { id: uuid('trip', s.tripId) },
      data: { status: 'DISPATCHED', completedAt: null },
    });

    // เครื่องที่ถูกเพิกถอนไม่นับ
    await db.driverDevice.updateMany({
      where: { driverId: uuid('driver', s.driver.id) },
      data: { revokedAt: new Date(), revokedBy: 'system', revokeReason: 'ทดสอบเพิกถอนเครื่อง' },
    });
    expect((await itemOf())!.driverLocation).toBeNull();
    // บริษัทอื่นไม่เห็นเที่ยว/สถานะ
    expect(await itemOf(other)).toBeUndefined();
  });
});
