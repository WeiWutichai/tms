import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodeId, tryDecodeId } from '../src/common/ids';
import { priceFieldNames } from '../src/common/price-fields';
import { requestContext } from '../src/common/request-context';
import { DbService } from '../src/db/db.service';
import { DeliveryOrderService } from '../src/modules/delivery-orders/delivery-order.service';
import { DriverScope } from '../src/modules/driver-app/driver-scope';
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
    const tmr = await assignedTrip({ vehicle: v1, driver: me, date: tomorrow });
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
    expect(by(tmr).vehicleId).toBe(uuid('vehicle', v1.id)); // พรุ่งนี้ไม่เปลี่ยน
    const audits = await db.auditLog.findMany({
      where: { action: 'driver.vehicle_changed', entityId: uuid('driver', me.id) },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actorId: `driver:${uuid('driver', me.id)}`,
      reason: `${rsn.label}: รถประจำยางแตก`,
    });
    // ผ่านบริการจัดรถเดิม (audit reassign ของเที่ยว)
    expect(
      await db.auditLog.count({
        where: { action: 'trip.reassigned', entityId: uuid('trip', open.trip.id) },
      }),
    ).toBe(1);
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
    await assignedTrip({ vehicle: await newVehicle(), driver: d2, dispatch: true });
    const t2 = await tokenOf(tenantId, d2.id);
    const none = await api(app, t2.token)
      .patch('/v1/driver/today/vehicle')
      .send({ vehicleId: v2.id, reasonCodeId: plain.id, note: plain.note })
      .expect(409);
    expect(none.body).toMatchObject({ code: 'driver_vehicle_change_unavailable' });
    expect(none.body.lockedTrips).toHaveLength(1);
  });

  it('PATCH vehicle: กฎ D-07 ยังบังคับ (ใบขับขี่หมดอายุ → 409 assignment_blocked ไม่เปลี่ยนอะไร) · บริษัท read_only เปลี่ยนรถไม่ได้แต่ยังอ่านงานได้', async () => {
    const v1 = await newVehicle();
    const v2 = await newVehicle();
    const me = await newDriver();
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
      expect(ro.body).toMatchObject({
        code: 'driver_tenant_unavailable',
        tenantStatus: 'read_only',
      });
    } finally {
      await db.tenant.update({ where: { id: tenantId }, data: { status: 'ACTIVE' } });
    }
  });
});
