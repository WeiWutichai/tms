import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodeId, tryDecodeId } from '../src/common/ids';
import { priceFieldNames } from '../src/common/price-fields';
import { requestContext } from '../src/common/request-context';
import { DbService } from '../src/db/db.service';
import { DeliveryOrderService } from '../src/modules/delivery-orders/delivery-order.service';
import { DriverScope } from '../src/modules/driver-app/driver-scope';
import { actorNames } from '../src/modules/stops/actor-names';
import { Clock } from '../src/common/clock';
import { EntitlementService } from '../src/modules/entitlements/entitlement.service';
import {
  OrderIntakeService,
  type UpsertOrderInput,
} from '../src/modules/orders/order-intake.service';
import { createTenantWithDefaults } from '../src/modules/tenants/bootstrap';
import { addDays, bangkokToday } from '../src/modules/vehicle-documents/expiry';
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
 * P2-ST2-T02 scope guard + `GET /v1/driver/today` + `PATCH /v1/driver/today/vehicle` (docs/01 §5.5 · docs/04 E2 M2/M3, A3 Driver)
 * เกณฑ์ตรวจรับ: response ไม่มี field ราคา · คนขับอื่น 404 · tenant อื่น 404 · 304 เมื่อไม่เปลี่ยน
 * token คนขับสร้างด้วย `driverTokenFor` (ไม่ผ่าน endpoint OTP — ทดสอบใน driver-auth.test.ts)
 */
describe('P2-ST2-T02 งานวันนี้ของแอปคนขับ', () => {
  let app: NestExpressApplication;
  const db = platform();
  let tenantId: string;
  let otherId: string;
  let admin: string;
  let other: string;
  let seed = 0;
  let unitTon: string;
  let vt6: string;
  const today = bangkokToday();
  const tomorrow = addDays(today, 1);
  const uuid = (kind: Parameters<typeof tryDecodeId>[0], id: string) => tryDecodeId(kind, id)!;
  const ADDR = { line1: '1 ถ.ทดสอบ', district: 'เมือง', province: 'ชลบุรี', postcode: '20000' };
  /** ราคา/ต้นทุนที่ฝังไว้ในฐาน — ต้องไม่โผล่ใน response ของคนขับ */
  const SECRET_PRICE = '98765.43';
  const SECRET_ADDR = 'ถนนลับของลูกค้า 999';

  const run = <T>(fn: () => Promise<T>, tid: string, driver?: { id: string; deviceId: string }) =>
    app.get(DbService).withTenant(tid, (tx) =>
      requestContext.run(
        {
          requestId: randomUUID(),
          tenantId: tid,
          actorId: driver ? `driver:${driver.id}` : 'user-test',
          locale: 'th',
          tx,
          ...(driver ? { driver, principalType: 'driver' as const, scopes: ['driver'] } : {}),
        },
        fn,
      ),
    );

  async function company(tid: string) {
    const c = await db.company.create({
      data: {
        tenantId: tid,
        legalName: `บริษัท ผู้ออกบิล ${++seed}`,
        taxId: validTaxId(800 + seed),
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
    tenantId = (await createTenantWithDefaults(db, { name: 'บริษัท แอปคนขับ' })).id;
    otherId = (await createTenantWithDefaults(db, { name: 'บริษัท อื่น' })).id;
    await company(tenantId);
    await company(otherId);
    admin = await tokenFor(tenantId);
    other = await tokenFor(otherId);
    const us = (await api(app, admin).get('/v1/units?limit=50').expect(200)).body.data as {
      id: string;
      code: string;
    }[];
    unitTon = uuid('unit', us.find((u) => u.code === 'TON')!.id);
    const types = (await api(app, admin).get('/v1/vehicle-types?limit=50').expect(200)).body
      .data as { id: string; code: string }[];
    vt6 = types.find((t) => t.code === '6W')!.id;
    await api(app, admin)
      .patch('/v1/settings')
      .send({ values: { 'tracking.contactPhone': '02-118-4400' } })
      .expect(200);
  });
  afterAll(async () => {
    await app.close();
    await db.$disconnect();
  });

  const newSite = async (token: string, extra: object = {}) =>
    (
      await api(app, token)
        .post('/v1/customer-sites')
        .send({ name: `จุด ${++seed}`, kind: 'DROPOFF', address: ADDR, ...extra })
        .expect(201)
    ).body.id as string;
  const newCustomer = async (token: string) =>
    (
      await api(app, token)
        .post('/v1/customers')
        .send({ legalName: `ลูกค้า ${++seed}`, taxId: validTaxId(9300 + seed) })
        .expect(201)
    ).body.id as string;
  const vtOf = async (token: string) =>
    token === admin
      ? vt6
      : (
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
          plate: `8${++seed % 10}-${String(2000 + seed)}`,
          plateProvince: 'TH-10',
          vehicleTypeId: await vtOf(token),
          ownership: 'OWN',
        })
        .expect(201)
    ).body as { id: string; plate: string };
  const newDriver = async (token = admin, extra: object = {}) => {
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
          ...extra,
        })
        .expect(201)
    ).body as { id: string; name: string };
  };
  const unitOf = async (token: string) =>
    token === admin
      ? unitTon
      : uuid(
          'unit',
          (
            (await api(app, token).get('/v1/units?limit=50').expect(200)).body.data as {
              id: string;
              code: string;
            }[]
          ).find((u) => u.code === 'TON')!.id,
        );
  /** SO → DO ใหม่ (จุดรับ → จุดส่ง) */
  const newDo = async (tid: string, token: string, date = today) => {
    const unit = await unitOf(token);
    const customer = uuid('customer', await newCustomer(token));
    const origin = uuid('site', await newSite(token, { kind: 'PICKUP' }));
    const dest = uuid(
      'site',
      await newSite(token, {
        lat: 13.4291,
        lng: 101.0198,
        geofenceRadiusM: 300,
        contact: { name: 'คุณวิไล', phone: '02-300-4100' },
        notes: 'ลงของที่ dock 2',
      }),
    );
    const input: UpsertOrderInput = {
      source: 'MANUAL',
      customer: { id: customer },
      requestedDate: date,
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
    return { id: encodeId('deliveryOrder', d!.id), uuid: d!.id, customer };
  };
  /** เที่ยว 1 DO จัดรถให้คนขับ (+ คนขับสำรอง) · dispatch = ปล่อยรถด้วย */
  const assignedTrip = async (o: {
    vehicle: { id: string };
    driver: { id: string };
    relief?: { id: string };
    date?: string;
    dispatch?: boolean;
    tid?: string;
    token?: string;
  }) => {
    const tid = o.tid ?? tenantId;
    const token = o.token ?? admin;
    const d = await newDo(tid, token, o.date ?? today);
    const t = (
      await api(app, token)
        .post('/v1/trips')
        .send({ tripDate: o.date ?? today, deliveryOrderIds: [d.id], vehicleId: o.vehicle.id })
        .expect(201)
    ).body;
    const body = {
      vehicleId: o.vehicle.id,
      driverId: o.driver.id,
      ...(o.relief ? { reliefDriverId: o.relief.id } : {}),
      ...(o.dispatch ? { dispatch: true } : {}),
    };
    let a = await api(app, token).post(`/v1/trips/${t.id}/assign`).send(body);
    // ปล่อยรถ: คำเตือนรถ/คนขับซ้อนเวลาของ fixture → ยืนยันพร้อมเหตุผล (ST3-T14)
    if (a.status === 409 && a.body.code === 'assignment_warnings')
      a = await api(app, token)
        .post(`/v1/trips/${t.id}/assign`)
        .send({
          ...body,
          ruleKeys: a.body.warnings.map((w: { key: string }) => w.key),
          overrideReason: 'ทดสอบ fixture หลายเที่ยวในวันเดียว',
        });
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    return { trip: a.body as { id: string; tripNo: string; version: number }, do: d };
  };
  const tokenOf = async (tid: string, driverPublicId: string) => {
    const r = await driverTokenFor(db, tid, uuid('driver', driverPublicId));
    app.get(EntitlementService).invalidate();
    return r;
  };
  const getToday = (token: string, q = '') => api(app, token).get(`/v1/driver/today${q}`);

  it('เกณฑ์ตรวจรับ: เห็นเฉพาะเที่ยวของตน (คนขับหลัก/สำรอง) ±1 วัน พร้อมจุดแวะ สถานที่ DO checklist POD · ไม่มี field ราคา/ที่อยู่ลูกค้า', async () => {
    const v1 = await newVehicle();
    const me = await newDriver(admin, { defaultVehicleId: v1.id });
    const mate = await newDriver();
    const stranger = await newDriver();
    const v2 = await newVehicle();
    const v3 = await newVehicle();
    const a = await assignedTrip({ vehicle: v1, driver: me });
    const b = await assignedTrip({ vehicle: v2, driver: mate, relief: me, date: tomorrow });
    // ไม่เห็น: คนขับอื่น / เลย +1 วัน / ยังไม่จัดรถ (PLANNING)
    const notMine = await assignedTrip({ vehicle: v3, driver: stranger });
    const far = await assignedTrip({ vehicle: v1, driver: me, date: addDays(today, 2) });
    const dPlan = await newDo(tenantId, admin);
    await api(app, admin)
      .post('/v1/trips')
      .send({ tripDate: today, deliveryOrderIds: [dPlan.id], vehicleId: v1.id })
      .expect(201);
    // ราคา/ต้นทุน/ที่อยู่ลูกค้าในฐาน — ห้ามรั่ว
    await db.deliveryOrder.update({
      where: { id: a.do.uuid },
      data: { revenueAmount: SECRET_PRICE, allocatedCostAmount: SECRET_PRICE },
    });
    await db.customer.update({
      where: { id: a.do.customer },
      data: { billingAddress: { line1: SECRET_ADDR, province: 'กรุงเทพมหานคร' } },
    });

    const { token } = await tokenOf(tenantId, me.id);
    const r = await getToday(token).expect(200);
    expect(r.headers['cache-control']).toBe('private, no-cache');
    expect(r.headers.etag).toMatch(/^"t-/);
    expect(r.body).toMatchObject({
      today,
      dates: [addDays(today, -1), today, tomorrow],
      dispatcherPhone: '02-118-4400',
      defaultVehicle: { id: v1.id, plate: v1.plate },
    });
    expect(Math.abs(Date.parse(r.body.serverTime) - Date.now())).toBeLessThan(60_000);
    expect(r.body.vehicleChangeReasons.length).toBeGreaterThan(0);
    const ids = r.body.trips.map((t: { id: string }) => t.id);
    expect(ids).toEqual([a.trip.id, b.trip.id]);
    expect(ids).not.toContain(notMine.trip.id);
    expect(ids).not.toContain(far.trip.id);
    const [ta, tb] = r.body.trips;
    expect(ta).toMatchObject({
      tripNo: a.trip.tripNo,
      tripDate: today,
      status: 'ASSIGNED',
      role: 'PRIMARY',
      vehicle: { id: v1.id, plate: v1.plate },
      vehicleChangeable: true,
      partnerName: null,
    });
    expect(tb).toMatchObject({
      role: 'RELIEF',
      partnerName: mate.name,
      vehicleChangeable: false,
      tripDate: tomorrow,
    });
    expect(ta.stops.map((s: { type: string }) => s.type)).toEqual(['PICKUP', 'DELIVERY']);
    const drop = ta.stops[1];
    expect(drop.site).toMatchObject({
      lat: 13.4291,
      lng: 101.0198,
      geofenceRadiusM: 300,
      contact: { name: 'คุณวิไล', phone: '02-300-4100' },
      notes: 'ลงของที่ dock 2',
      address: { line1: ADDR.line1 },
    });
    expect(drop.deliveryOrders).toHaveLength(1);
    expect(drop.deliveryOrders[0]).toMatchObject({
      id: a.do.id,
      lines: [{ lineNo: 1, description: 'ปูนซีเมนต์', qtyPlanned: '2', qtyActual: null }],
    });
    expect(drop.deliveryOrders[0].podRequirements.success.length).toBeGreaterThan(0);
    // จุดรับ: DO เดียวกัน (ขึ้นของ) ไม่มี checklist POD
    expect(ta.stops[0].deliveryOrders[0]).toMatchObject({ id: a.do.id, podRequirements: null });

    // field-level: ไม่มีชื่อ field ราคาที่ลงทะเบียนไว้ / ราคา-ต้นทุนในฐาน / ที่อยู่ลูกค้า / เลขภาษี
    const raw = JSON.stringify(r.body);
    const keys = new Set<string>();
    const walk = (x: unknown) => {
      if (Array.isArray(x)) x.forEach(walk);
      else if (x && typeof x === 'object')
        for (const [k, v] of Object.entries(x)) {
          keys.add(k);
          walk(v);
        }
    };
    walk(r.body);
    for (const name of priceFieldNames().keys()) expect(keys.has(name), name).toBe(false);
    for (const k of keys)
      expect(k, k).not.toMatch(/^(sell|buy)|revenue|cost|price|margin|rate|taxId/i);
    expect(raw).not.toContain(SECRET_PRICE);
    expect(raw).not.toContain('98765');
    expect(raw).not.toContain(SECRET_ADDR);

    // ?date= เฉพาะวันนั้น · นอก ±1 วัน → 422
    const only = await getToday(token, `?date=${tomorrow}`).expect(200);
    expect(only.body.dates).toEqual([tomorrow]);
    expect(only.body.trips.map((t: { id: string }) => t.id)).toEqual([b.trip.id]);
    const bad = await getToday(token, `?date=${addDays(today, 2)}`).expect(422);
    expect(bad.body.errors[0]).toMatchObject({ field: 'date', code: 'out_of_range' });
    await getToday(token, '?date=30-11-2026').expect(422);
  });

  it('P2D-ST4 เหตุผลหน้างาน (DELIVERY_FAILED / REJECTED_BY_RECEIVER) + เลขไมล์เริ่ม/ปิดของเที่ยว (M16 — DR-16)', async () => {
    const v = await newVehicle();
    const me = await newDriver();
    const a = await assignedTrip({ vehicle: v, driver: me });
    const vid = tryDecodeId('vehicle', v.id)!;
    const tid = tryDecodeId('trip', a.trip.id)!;
    const reading = (km: string, min: number, o: object = {}) =>
      db.vehicleOdometerReading.create({
        data: {
          tenantId,
          vehicleId: vid,
          readingKm: km,
          readAt: new Date(Date.now() + min * 60_000),
          source: 'MANUAL',
          ...o,
        },
      });
    await reading('245000', -300);
    await reading('245180', -120);
    await reading('245100', -60, { status: 'SUPERSEDED' }); // ถูกแทนแล้ว ไม่นับ
    const { token } = await tokenOf(tenantId, me.id);
    let r = await getToday(token).expect(200);
    const cats = (r.body.stopReasons as { category: string }[]).map((x) => x.category);
    expect(new Set(cats)).toEqual(new Set(['DELIVERY_FAILED', 'REJECTED_BY_RECEIVER']));
    expect(r.body.stopReasons[0]).toEqual({
      id: expect.stringMatching(/^rsn_/),
      category: 'DELIVERY_FAILED',
      label: expect.any(String),
      requiresNote: expect.any(Boolean),
      requiresPhoto: expect.any(Boolean),
      autoReschedule: expect.any(Boolean),
    });
    expect(r.body.trips[0].odometer).toEqual({ startKm: 245180, endKm: null });
    // ปิดเที่ยวแล้ว (TRIP ของเที่ยวนี้) → endKm · เริ่ม = ค่าก่อนเวลาปิดที่ไม่ใช่ของเที่ยวนี้
    await reading('245366', -5, { source: 'TRIP', tripId: tid });
    await reading('245500', 0); // หลังปิด (เที่ยวถัดไป) ไม่ใช่เลขไมล์เริ่มของเที่ยวนี้
    r = await getToday(token).expect(200);
    expect(r.body.trips[0].odometer).toEqual({ startKm: 245180, endKm: 245366 });
  });

  it('ETag/If-None-Match: ไม่เปลี่ยน → 304 ไม่มี body · ข้อมูลเปลี่ยน → 200 + ETag ใหม่', async () => {
    const v = await newVehicle();
    const me = await newDriver();
    const a = await assignedTrip({ vehicle: v, driver: me, dispatch: true });
    const { token } = await tokenOf(tenantId, me.id);
    const first = await getToday(token).expect(200);
    const etag = first.headers.etag as string;
    const again = await getToday(token).set('If-None-Match', etag).expect(304);
    expect(again.text ?? '').toBe('');
    expect(again.headers.etag).toBe(etag);
    // แบบ weak / หลายค่า ก็ตรงได้
    await getToday(token).set('If-None-Match', `"x", W/${etag}`).expect(304);
    // ฝ่ายจัดรถเลื่อนเวลานัด → เนื้อหาเปลี่ยน
    await db.tripStop.updateMany({
      where: { tripId: uuid('trip', a.trip.id) },
      data: { plannedArrival: new Date(Date.now() + 3_600_000) },
    });
    const changed = await getToday(token).set('If-None-Match', etag).expect(200);
    expect(changed.headers.etag).not.toBe(etag);
    expect(changed.body.trips[0]).toMatchObject({ status: 'DISPATCHED', vehicleChangeable: false });
  });

  it('เที่ยวที่ถูกยกเลิกยังแสดง (CANCELLED + cancelledAt) และ ETag เปลี่ยน · ?date= เมื่อวาน · ขอบเที่ยงคืนเวลาไทย (16:59Z / 17:01Z)', async () => {
    const v = await newVehicle();
    const me = await newDriver();
    const a = await assignedTrip({ vehicle: v, driver: me });
    const y = await assignedTrip({ vehicle: v, driver: me, date: addDays(today, -1) });
    const d2 = await assignedTrip({ vehicle: v, driver: me, date: addDays(today, 2) });
    const { token } = await tokenOf(tenantId, me.id);
    const first = await getToday(token).expect(200);
    const etag = first.headers.etag as string;
    await api(app, admin)
      .post(`/v1/trips/${a.trip.id}/cancel`)
      .send({ reason: 'ลูกค้ายกเลิกทั้งเที่ยว' })
      .expect(200);
    const after = await getToday(token).set('If-None-Match', etag).expect(200);
    expect(after.headers.etag).not.toBe(etag);
    const ca = after.body.trips.find((t: { id: string }) => t.id === a.trip.id);
    expect(ca).toMatchObject({ status: 'CANCELLED', vehicleChangeable: false });
    expect(ca.cancelledAt).toBeTruthy();

    const yd = await getToday(token, `?date=${addDays(today, -1)}`).expect(200);
    expect(yd.body.trips.map((t: { id: string }) => t.id)).toEqual([y.trip.id]);

    // ขอบวัน: วันไทยเปลี่ยนตอน 17:00Z — ก่อนเที่ยงคืนเห็นเมื่อวาน ไม่เห็น +2 · หลังเที่ยงคืนกลับกัน
    const clock = app.get(Clock);
    try {
      clock.set(new Date(`${today}T16:59:00Z`));
      const before = await getToday(token).expect(200);
      expect(before.body.today).toBe(today);
      const ids0 = before.body.trips.map((t: { id: string }) => t.id);
      expect(ids0).toContain(y.trip.id);
      expect(ids0).not.toContain(d2.trip.id);
      clock.set(new Date(`${today}T17:01:00Z`));
      const next = await getToday(token).expect(200);
      expect(next.body.today).toBe(addDays(today, 1));
      const ids1 = next.body.trips.map((t: { id: string }) => t.id);
      expect(ids1).not.toContain(y.trip.id);
      expect(ids1).toContain(d2.trip.id);
    } finally {
      clock.set(null);
    }
  });

  it('scope guard: token ผู้ใช้เรียก /driver/today ไม่ได้ · token คนขับเรียก route อื่นไม่ได้ · คนขับอื่น/บริษัทอื่น = 404', async () => {
    await getToday(admin).expect(403);
    const v = await newVehicle();
    const me = await newDriver();
    const someone = await newDriver();
    const mine = await assignedTrip({ vehicle: v, driver: me });
    const theirs = await assignedTrip({ vehicle: await newVehicle(), driver: someone });
    const { token, deviceId } = await tokenOf(tenantId, me.id);
    const t403 = await api(app, token).get(`/v1/trips/${mine.trip.id}`).expect(403);
    expect(t403.body.code).toBe('permission_denied');

    // DriverScope (ใช้กับ route `:id` ของแอป): ของตน = ผ่าน · คนขับอื่น = 404
    const who = { id: uuid('driver', me.id), deviceId };
    const scope = app.get(DriverScope);
    await expect(
      run(() => scope.requireTrip(uuid('trip', mine.trip.id)), tenantId, who),
    ).resolves.toMatchObject({ id: uuid('trip', mine.trip.id) });
    // writable: เฉพาะเที่ยวที่ปล่อยรถแล้วและยังไม่จบ — เที่ยว ASSIGNED อ่านได้แต่บันทึกหน้างานไม่ได้ (404)
    await expect(
      run(() => scope.requireTrip(uuid('trip', mine.trip.id), { writable: true }), tenantId, who),
    ).rejects.toMatchObject({ code: 'not_found' });
    const stops = await db.tripStop.findMany({ where: { tripId: uuid('trip', theirs.trip.id) } });
    const myStops = await db.tripStop.findMany({ where: { tripId: uuid('trip', mine.trip.id) } });
    await expect(run(() => scope.requireStop(myStops[0]!.id), tenantId, who)).resolves.toBeTruthy();
    for (const fn of [
      (): Promise<unknown> => scope.requireTrip(uuid('trip', theirs.trip.id)),
      () => scope.requireStop(stops[0]!.id),
    ])
      await expect(run(fn, tenantId, who)).rejects.toMatchObject({ code: 'not_found' });

    // บริษัทอื่น: คนขับของ B ไม่เห็นเที่ยวของ A (RLS) และ requireTrip ของ A = 404
    const ob = await newDriver(other);
    const oTok = await tokenOf(otherId, ob.id);
    const ot = await assignedTrip({
      vehicle: await newVehicle(other),
      driver: ob,
      tid: otherId,
      token: other,
    });
    const seenB = await getToday(oTok.token).expect(200);
    expect(seenB.body.trips.map((t: { id: string }) => t.id)).toEqual([ot.trip.id]);
    await expect(
      run(() => scope.requireTrip(uuid('trip', mine.trip.id)), otherId, {
        id: uuid('driver', ob.id),
        deviceId: oTok.deviceId,
      }),
    ).rejects.toMatchObject({ code: 'not_found' });
    // token ที่อ้าง tenant A แต่คนขับ/เครื่องเป็นของ B → 401 (ไม่มีเครื่องนี้ใน A)
    const { signAccessToken } = await import('../src/auth/tokens');
    const forged = await signAccessToken({
      sub: uuid('driver', ob.id),
      tid: tenantId,
      scope: 'driver',
      pt: 'driver',
      dev: oTok.deviceId,
    });
    await getToday(forged).expect(401);
  });

  it('PATCH /driver/today/vehicle: เปลี่ยนเฉพาะเที่ยววันนี้ที่ยังไม่ปล่อยรถ (คนขับเดิม) + audit เหตุผล · ปล่อยแล้ว = LOCKED · ตรวจเหตุผล/รถ', async () => {
    const v1 = await newVehicle();
    const v2 = await newVehicle();
    const me = await newDriver(admin, { defaultVehicleId: v1.id });
    const relief = await newDriver();
    const open = await assignedTrip({ vehicle: v1, driver: me, relief });
    const sent = await assignedTrip({ vehicle: v1, driver: me, dispatch: true });
    // รถคันที่ 2 อยู่ในรายการของคนขับเพราะเป็นรถของเที่ยวพรุ่งนี้ของตัวเอง
    const tmr = await assignedTrip({ vehicle: v2, driver: me, date: tomorrow });
    const { token } = await tokenOf(tenantId, me.id);
    const reasons = (await getToday(token).expect(200)).body.vehicleChangeReasons as {
      id: string;
      label: string;
      requiresNote: boolean;
    }[];
    // หมวด OVERRIDE ค่าเริ่มต้น: ทุกข้อบังคับหมายเหตุ
    const rsn = reasons.find((r) => r.requiresNote)!;
    const plain = { id: rsn.id, note: 'รถประจำเข้าอู่' };
    const patch = (body: object) => api(app, token).patch('/v1/driver/today/vehicle').send(body);
    const opts = async () =>
      ((await getToday(token).expect(200)).body.vehicleOptions as { id: string }[]).map(
        (o) => o.id,
      );
    // รายการรถ = รถประจำก่อน แล้วรถของเที่ยวตัวเอง
    expect(await opts()).toEqual([v1.id, v2.id]);

    // review M1: นอกรายการ = 422 invalid_reference (ไม่บอกว่ามีอยู่)
    const strangerVeh = await newVehicle();
    await assignedTrip({ vehicle: strangerVeh, driver: await newDriver(), date: tomorrow });
    const reject = async (vehicleId: string) =>
      expect(
        (await patch({ vehicleId, reasonCodeId: plain.id, note: plain.note }).expect(422)).body
          .errors[0],
      ).toMatchObject({ field: 'vehicleId', code: 'invalid_reference' });
    await reject(strangerVeh.id); // รถของเที่ยวคนขับอื่น
    // รถของเที่ยวตัวเองแต่ซ่อมอยู่ / รถร่วม / หาง → ไม่อยู่ในรายการ
    const vm = await newVehicle();
    await assignedTrip({ vehicle: vm, driver: me, date: addDays(today, -1) });
    expect(await opts()).toContain(vm.id);
    await db.vehicle.update({
      where: { id: uuid('vehicle', vm.id) },
      data: { status: 'MAINTENANCE' },
    });
    expect(await opts()).not.toContain(vm.id);
    await reject(vm.id);
    const carrier = await db.carrier.create({
      data: {
        tenantId,
        code: `SUB-${++seed}`,
        legalName: `รถร่วม ${seed}`,
        entityType: 'JURISTIC',
      },
    });
    const vs = await newVehicle();
    await db.vehicle.update({
      where: { id: uuid('vehicle', vs.id) },
      data: { ownership: 'SUBCONTRACT', carrierId: carrier.id },
    });
    const vt = await newVehicle();
    await db.vehicle.update({
      where: { id: uuid('vehicle', vt.id) },
      data: { unitRole: 'TRAILER' },
    });
    for (const x of [vs, vt]) {
      await db.driver.update({
        where: { id: uuid('driver', me.id) },
        data: { defaultVehicleId: uuid('vehicle', x.id) },
      });
      expect(await opts()).not.toContain(x.id);
      await reject(x.id);
    }
    await db.driver.update({
      where: { id: uuid('driver', me.id) },
      data: { defaultVehicleId: uuid('vehicle', v1.id) },
    });

    // ตรวจข้อมูล
    expect(
      (await patch({ vehicleId: v2.id, reasonCodeId: rsn.id }).expect(422)).body.errors[0],
    ).toMatchObject({ field: 'note', code: 'required' });
    expect(
      (await patch({ vehicleId: v2.id, reasonCodeId: `rsn_${'0'.repeat(32)}` }).expect(422)).body
        .errors[0],
    ).toMatchObject({ field: 'reasonCodeId' });
    expect(
      (
        await patch({
          vehicleId: `veh_${'0'.repeat(32)}`,
          reasonCodeId: plain.id,
          note: plain.note,
        }).expect(422)
      ).body.errors[0],
    ).toMatchObject({ field: 'vehicleId', code: 'invalid_reference' });
    // รถของบริษัทอื่น = ไม่พบ
    const ov = await newVehicle(other);
    await patch({ vehicleId: ov.id, reasonCodeId: plain.id, note: plain.note }).expect(422);
    await patch({
      vehicleId: v2.id,
      reasonCodeId: plain.id,
      note: plain.note,
      sellAmount: '1',
    }).expect(422);

    const r = await patch({ vehicleId: v2.id, reasonCodeId: rsn.id, note: 'รถประจำยางแตก' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.vehicle).toMatchObject({ id: v2.id, plate: v2.plate });
    expect(r.body.trips).toEqual([
      { id: open.trip.id, tripNo: open.trip.tripNo, result: 'CHANGED' },
      { id: sent.trip.id, tripNo: sent.trip.tripNo, result: 'LOCKED' },
    ]);
    const rows = await db.trip.findMany({
      where: { id: { in: [open, sent, tmr].map((x) => uuid('trip', x.trip.id)) } },
    });
    const by = (x: { trip: { id: string } }) => rows.find((t) => t.id === uuid('trip', x.trip.id))!;
    expect(by(open)).toMatchObject({
      vehicleId: uuid('vehicle', v2.id),
      vehiclePlateSnapshot: v2.plate,
      driverId: uuid('driver', me.id),
      reliefDriverId: uuid('driver', relief.id),
      status: 'ASSIGNED',
    });
    expect(by(sent).vehicleId).toBe(uuid('vehicle', v1.id));
    expect(by(tmr).vehicleId).toBe(uuid('vehicle', v2.id)); // พรุ่งนี้ไม่ถูกแตะ
    const audits = await db.auditLog.findMany({
      where: { action: 'driver.vehicle_changed', entityId: uuid('driver', me.id) },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actorId: `driver:${uuid('driver', me.id)}`,
      reason: `${rsn.label}: รถประจำยางแตก`,
    });
    // ผ่านบริการจัดรถเดิม (audit reassign ของเที่ยว + เหตุผล) · ชื่อผู้ทำใน audit read model = ชื่อคนขับ
    const ra = await db.auditLog.findMany({
      where: { action: 'trip.reassigned', entityId: uuid('trip', open.trip.id) },
    });
    expect(ra).toHaveLength(1);
    expect(ra[0]!.reason).toBe(`${rsn.label}: รถประจำยางแตก`);
    const names = await run(
      () => actorNames(app.get(DbService).tx, [`driver:${uuid('driver', me.id)}`]),
      tenantId,
    );
    expect(names.get(`driver:${uuid('driver', me.id)}`)).toBe(me.name);
    // ซ้ำด้วยรถเดิม = UNCHANGED ไม่มี audit ใหม่
    const same = await patch({ vehicleId: v2.id, reasonCodeId: plain.id, note: plain.note }).expect(
      200,
    );
    expect(same.body.trips[0].result).toBe('UNCHANGED');
    expect(
      await db.auditLog.count({
        where: { action: 'driver.vehicle_changed', entityId: uuid('driver', me.id) },
      }),
    ).toBe(1);

    // คนขับที่มีแต่เที่ยวที่ปล่อยรถแล้ว → 409
    const d2 = await newDriver();
    const vd2 = await newVehicle();
    await assignedTrip({ vehicle: vd2, driver: d2, dispatch: true });
    const t2 = await tokenOf(tenantId, d2.id);
    const none = await api(app, t2.token)
      .patch('/v1/driver/today/vehicle')
      .send({ vehicleId: vd2.id, reasonCodeId: plain.id, note: plain.note })
      .expect(409);
    expect(none.body).toMatchObject({ code: 'driver_vehicle_change_unavailable' });
    expect(none.body.lockedTrips).toHaveLength(1);

    // คนขับสำรอง (ไม่ใช่คนขับหลัก) เปลี่ยนรถของเที่ยวไม่ได้ → 409
    const rt = await tokenOf(tenantId, relief.id);
    expect(
      (
        await api(app, rt.token)
          .patch('/v1/driver/today/vehicle')
          .send({ vehicleId: v2.id, reasonCodeId: plain.id, note: plain.note })
          .expect(409)
      ).body.code,
    ).toBe('driver_vehicle_change_unavailable');

    // คนขับสำรองของเที่ยวถูกปิดใช้งาน → ข้อความที่คนขับเข้าใจ (ไม่ใช่ 422 reliefDriverId)
    await db.driver.update({
      where: { id: uuid('driver', relief.id) },
      data: { status: 'INACTIVE' },
    });
    const bad = await patch({ vehicleId: v1.id, reasonCodeId: plain.id, note: plain.note }).expect(
      409,
    );
    expect(bad.body).toMatchObject({
      code: 'driver_vehicle_change_unavailable',
      tripId: open.trip.id,
    });
  });

  it('PATCH vehicle: รถซ้อนเวลากับเที่ยวของคนขับอื่น = บล็อกสำหรับคนขับ (ไม่มีเลขเที่ยว/ข้อความของคนอื่นใน 409) · ไม่เปลี่ยนอะไร', async () => {
    const v1 = await newVehicle();
    const shared = await newVehicle();
    const me = await newDriver();
    const mine = await assignedTrip({ vehicle: v1, driver: me });
    // รถ shared อยู่ในรายการของฉัน (เที่ยวพรุ่งนี้) แต่วันนี้คนขับอื่นใช้อยู่
    await assignedTrip({ vehicle: shared, driver: me, date: tomorrow });
    const theirs = await assignedTrip({ vehicle: shared, driver: await newDriver() });
    const { token } = await tokenOf(tenantId, me.id);
    const reason = (await getToday(token).expect(200)).body.vehicleChangeReasons[0];
    const r = await api(app, token)
      .patch('/v1/driver/today/vehicle')
      .send({ vehicleId: shared.id, reasonCodeId: reason.id, note: 'รถประจำเข้าอู่' })
      .expect(409);
    expect(r.body).toMatchObject({
      code: 'assignment_blocked',
      blocks: [{ code: 'vehicle_overlap' }],
    });
    expect(r.body.warnings).toBeUndefined();
    expect(JSON.stringify(r.body)).not.toContain(theirs.trip.tripNo);
    expect(
      (await db.trip.findUniqueOrThrow({ where: { id: uuid('trip', mine.trip.id) } })).vehicleId,
    ).toBe(uuid('vehicle', v1.id));
  });

  it('PATCH vehicle: กฎ D-07 ยังบังคับ (ใบขับขี่หมดอายุ → 409 assignment_blocked ไม่เปลี่ยนอะไร) · บริษัท read_only เปลี่ยนรถไม่ได้แต่ยังอ่านงานได้', async () => {
    const v1 = await newVehicle();
    const v2 = await newVehicle();
    const me = await newDriver(admin, { defaultVehicleId: v2.id });
    const t = await assignedTrip({ vehicle: v1, driver: me });
    const { token } = await tokenOf(tenantId, me.id);
    const reason = (await getToday(token).expect(200)).body.vehicleChangeReasons[0];
    await db.driver.update({
      where: { id: uuid('driver', me.id) },
      data: { licenceExpiresAt: new Date(`${addDays(today, -1)}T00:00:00Z`) },
    });
    const blocked = await api(app, token)
      .patch('/v1/driver/today/vehicle')
      .send({ vehicleId: v2.id, reasonCodeId: reason.id, note: 'รถประจำเข้าอู่' })
      .expect(409);
    expect(blocked.body.code).toBe('assignment_blocked');
    // คนขับเห็นแค่รหัสกฎ (ไม่มี key/params/ข้อความ)
    expect(blocked.body.blocks).toEqual([{ code: 'DRIVER_LICENCE_EXPIRED' }]);
    expect(blocked.body.warnings).toBeUndefined();
    expect(
      (await db.trip.findUniqueOrThrow({ where: { id: uuid('trip', t.trip.id) } })).vehicleId,
    ).toBe(uuid('vehicle', v1.id));
    expect(
      await db.auditLog.count({
        where: { action: 'driver.vehicle_changed', entityId: uuid('driver', me.id) },
      }),
    ).toBe(0);

    await db.driver.update({
      where: { id: uuid('driver', me.id) },
      data: { licenceExpiresAt: new Date('2030-03-31T00:00:00Z') },
    });
    await db.tenant.update({ where: { id: tenantId }, data: { status: 'READ_ONLY' } });
    try {
      await getToday(token).expect(200);
      const ro = await api(app, token)
        .patch('/v1/driver/today/vehicle')
        .send({ vehicleId: v2.id, reasonCodeId: reason.id, note: 'รถประจำเข้าอู่' })
        .expect(403);
      // guard กลางตอบ tenant_read_only → แบบของคนขับ (P2-ST2-T01: ไม่บอกเหตุผลการเงิน)
      expect(ro.body.code).toBe('driver_tenant_unavailable');
      expect(ro.body.tenantStatus).toBeUndefined();
    } finally {
      await db.tenant.update({ where: { id: tenantId }, data: { status: 'ACTIVE' } });
    }
  });
});
