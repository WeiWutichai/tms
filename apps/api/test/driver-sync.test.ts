import { randomUUID } from 'node:crypto';
import type { ReasonCategory } from '@prisma/client';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodeId, tryDecodeId } from '../src/common/ids';
import { priceFieldNames } from '../src/common/price-fields';
import { requestContext } from '../src/common/request-context';
import { DbService } from '../src/db/db.service';
import { appQueryStats } from '../src/db/prisma.service';
import { DeliveryOrderService } from '../src/modules/delivery-orders/delivery-order.service';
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
 * P2D-ST2-T03 sync batch + POD ของแอปคนขับ (docs/01 §3.9, §5.5 · docs/04 E1 Idempotent server, E2.2 Offline-first, E2 Geofence)
 * เกณฑ์ตรวจรับ (plan/14): ซ้ำ 3 ครั้ง = 1 แถว · id เดิมคนละจุด → 409 `stop_event_duplicate` · มาสลับลำดับ → `sequence_conflict`
 * · มาหลังยกเลิก DO (จุดถูกถอด) → เก็บ + ธง LATE · นาฬิกาเพี้ยน → `clock_skew` ไม่แก้เวลา · batch 100 รายการ < 5 วิ
 */
describe('P2D-ST2-T03 sync ของแอปคนขับ', () => {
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
  const uuid = (kind: Parameters<typeof tryDecodeId>[0], id: string) => tryDecodeId(kind, id)!;
  const ADDR = { line1: '1 ถ.ทดสอบ', district: 'เมือง', province: 'ชลบุรี', postcode: '20000' };
  /** พิกัดจุดส่ง (รัศมี 300 ม.) — จุดในรัศมี / ห่างราว 1.2 กม. */
  const SITE = { lat: 13.4291, lng: 101.0198 };
  const NEAR = { lat: 13.4292, lng: 101.0199 };
  const FAR = { lat: 13.4399, lng: 101.0198 };
  const SECRET_PRICE = '98765.43';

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
    // นับ query ของ client app (งบ query ของชุดวัดประสิทธิภาพ) — ต้องตั้งก่อนสร้างแอป
    process.env.TMS_QUERY_COUNT = '1';
    await truncateAll();
    app = await bootApp();
    tenantId = (await createTenantWithDefaults(db, { name: 'บริษัท แอปคนขับ' })).id;
    otherId = (await createTenantWithDefaults(db, { name: 'บริษัท อื่น' })).id;
    await company(tenantId);
    await company(otherId);
    admin = await tokenFor(tenantId);
    other = await tokenFor(otherId);
  });
  afterAll(async () => {
    await app.close();
    await db.$disconnect();
  });

  const unitOf = async (token: string) => {
    if (token === admin && unitTon) return unitTon;
    const us = (await api(app, token).get('/v1/units?limit=50').expect(200)).body.data as {
      id: string;
      code: string;
    }[];
    const u = uuid('unit', us.find((x) => x.code === 'TON')!.id);
    if (token === admin) unitTon = u;
    return u;
  };
  const vtOf = async (token: string) => {
    if (token === admin && vt6) return vt6;
    const types = (await api(app, token).get('/v1/vehicle-types?limit=50').expect(200)).body
      .data as { id: string; code: string }[];
    const v = types.find((t) => t.code === '6W')!.id;
    if (token === admin) vt6 = v;
    return v;
  };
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
  const newDriver = async (token = admin) => {
    const n = ++seed;
    return (
      await api(app, token)
        .post('/v1/drivers')
        .send({
          name: `คนขับ ${n}`,
          phone: `087-${String(n).padStart(3, '0')}-${String(n).padStart(4, '0')}`,
          employmentType: 'EMPLOYEE_SALARIED',
          licenceClass: 'T2',
          licenceExpiresOn: '2030-03-31',
        })
        .expect(201)
    ).body as { id: string; name: string };
  };
  const newDo = async (tid: string, token: string, date = today) => {
    const unit = await unitOf(token);
    const customer = uuid(
      'customer',
      (
        await api(app, token)
          .post('/v1/customers')
          .send({ legalName: `ลูกค้า ${++seed}`, taxId: validTaxId(9300 + seed) })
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
    const origin = await site({ kind: 'PICKUP' });
    const dest = await site({ ...SITE, geofenceRadiusM: 300 });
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
    return { id: encodeId('deliveryOrder', d!.id), uuid: d!.id };
  };
  /** เที่ยวที่ปล่อยรถแล้ว 1 DO (จุดรับ → จุดส่ง) ของคนขับ */
  const dispatched = async (o: {
    vehicle: { id: string };
    driver: { id: string };
    tid?: string;
    token?: string;
    date?: string;
    dispatch?: boolean;
  }) => {
    const tid = o.tid ?? tenantId;
    const token = o.token ?? admin;
    const date = o.date ?? today;
    const d = await newDo(tid, token, date);
    const t = (
      await api(app, token)
        .post('/v1/trips')
        .send({ tripDate: date, deliveryOrderIds: [d.id], vehicleId: o.vehicle.id })
        .expect(201)
    ).body;
    const body = {
      vehicleId: o.vehicle.id,
      driverId: o.driver.id,
      ...(o.dispatch === false ? {} : { dispatch: true }),
    };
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
    // fixture: ปล่อยรถไว้ก่อนแล้ว 6 ชม. — event ทดสอบย้อนเวลา (ถึง ~3 ชม. 20 นาที) จึงเกิดหลังปล่อยรถ
    // (review 12 ธ.ค. M2: event ของแอปที่เกิดก่อนเวลาปล่อยรถ = ธง CLOCK_SKEW)
    if (o.dispatch !== false)
      await db.trip.update({
        where: { id: uuid('trip', t.id) },
        data: { dispatchedAt: new Date(Date.now() - 6 * 3600_000) },
      });
    const stops = await db.tripStop.findMany({
      where: { tripId: uuid('trip', t.id) },
      orderBy: { sequence: 'asc' },
    });
    const pickup = encodeId('tripStop', stops.find((s) => s.type === 'PICKUP')!.id);
    const drop = encodeId('tripStop', stops.find((s) => s.type === 'DELIVERY')!.id);
    return { tripId: t.id as string, do: d, pickup, drop };
  };
  const tokenOf = async (tid: string, driverPublicId: string) => {
    const r = await driverTokenFor(db, tid, uuid('driver', driverPublicId));
    app.get(EntitlementService).invalidate();
    return r;
  };
  /** คนขับ + รถ + เที่ยวที่ปล่อยแล้ว + token */
  const setup = async () => {
    const vehicle = await newVehicle();
    const driver = await newDriver();
    const t = await dispatched({ vehicle, driver });
    const { token, deviceId } = await tokenOf(tenantId, driver.id);
    return { ...t, vehicle, driver, token, deviceId };
  };
  const at = (min: number) => new Date(Date.now() + min * 60_000).toISOString();
  const ev = (tripStopId: string, type: string, extra: object = {}) => ({
    clientEventId: randomUUID(),
    tripStopId,
    type,
    occurredAt: at(-30),
    ...extra,
  });
  const sync = (token: string, body: object) =>
    api(app, token).post('/v1/driver/events').set('X-App-Version', '1.4.2').send(body);
  const reason = async (category: ReasonCategory) =>
    encodeId(
      'reasonCode',
      (await db.reasonCode.findFirstOrThrow({ where: { tenantId, category } })).id,
    );
  const rowOf = (cid: string) =>
    db.stopEvent.findFirstOrThrow({ where: { tenantId, clientEventId: cid } });
  /** ไฟล์ที่อัปโหลดเสร็จแล้วของคนขับ `driverId` (P2D-ST2-T04: หลักฐานอ้างได้เฉพาะไฟล์ของตนเอง) */
  const doc = async (kind: string, driverId: string) =>
    encodeId(
      'document',
      (
        await db.storedDocument.create({
          data: {
            tenantId,
            status: 'READY',
            kind,
            mimeType: 'image/jpeg',
            sizeBytes: 1234,
            filename: `${kind.toLowerCase()}-${++seed}.jpeg`,
            createdBy: `driver:${uuid('driver', driverId)}`,
            fileKey: `k/${seed}`,
            sha256: 'x'.repeat(64),
          },
        })
      ).id,
    );

  it('เกณฑ์ตรวจรับ: batch 207 ต่อรายการ · ซ้ำ 3 ครั้ง = 1 แถว (duplicate) · source APP + คนขับ/เครื่อง/เวอร์ชัน + occurredAt/receivedAt · ไม่ใช่ transaction เดียว', async () => {
    const s = await setup();
    const arrive = ev(s.pickup, 'ARRIVE', { occurredAt: at(-40) });
    const loaded = ev(s.pickup, 'LOADED', { occurredAt: at(-35) });
    const r1 = await sync(s.token, { events: [arrive, loaded] }).expect(207);
    expect(r1.body.results).toMatchObject([
      { kind: 'event', clientEventId: arrive.clientEventId, status: 'applied', flags: [] },
      { kind: 'event', clientEventId: loaded.clientEventId, status: 'applied' },
    ]);
    expect(r1.body.results[0].serverId).toMatch(/^evt_[0-9a-f]{32}$/);
    expect(Math.abs(Date.parse(r1.body.serverTime) - Date.now())).toBeLessThan(60_000);
    // ส่งซ้ำอีก 2 ครั้ง (รวม 3) = แถวเดียว ผลเดิม
    for (let k = 0; k < 2; k++) {
      const again = await sync(s.token, { events: [arrive] }).expect(207);
      expect(again.body.results[0]).toMatchObject({
        status: 'duplicate',
        serverId: r1.body.results[0].serverId,
      });
    }
    expect(await db.stopEvent.count({ where: { clientEventId: arrive.clientEventId } })).toBe(1);
    const row = await rowOf(arrive.clientEventId);
    expect(row).toMatchObject({
      source: 'APP',
      type: 'ARRIVE',
      driverId: uuid('driver', s.driver.id),
      driverDeviceId: s.deviceId,
      appVersion: '1.4.2',
      actor: `driver:${uuid('driver', s.driver.id)}`,
    });
    expect(row.occurredAt.toISOString()).toBe(new Date(arrive.occurredAt).toISOString());
    expect(row.receivedAt.getTime()).toBeGreaterThan(row.occurredAt.getTime());
    // จุดรับปิดแล้ว (projection เดิม)
    expect(
      await db.tripStop.findUniqueOrThrow({ where: { id: uuid('tripStop', s.pickup) } }),
    ).toMatchObject({ status: 'COMPLETED' });

    // รายการผิดรูปแบบ/ไม่ใช่ของตน/clientEventId เดิมคนละจุด = rejected — รายการอื่นใน batch ยังมีผล
    const stranger = await setup();
    const okDepart = ev(s.drop, 'DEPART', { occurredAt: at(-30) });
    const r2 = await sync(s.token, {
      events: [
        { ...ev(s.drop, 'ARRIVE'), occurredAt: 'เมื่อวาน' },
        ev(stranger.drop, 'ARRIVE'),
        { ...ev(s.drop, 'ARRIVE'), clientEventId: arrive.clientEventId },
        { ...ev(s.drop, 'ARRIVE'), extra: 1 },
        okDepart,
        42,
      ],
    }).expect(207);
    expect(r2.body.results.map((r: { status: string }) => r.status)).toEqual([
      'rejected',
      'rejected',
      'rejected',
      'rejected',
      'applied',
      'rejected',
    ]);
    // รายการที่ไม่ใช่ object = rejected เฉพาะรายการ (ไม่ 422 ทั้งก้อน)
    expect(r2.body.results[5].error.errors[0]).toMatchObject({
      field: 'events.5',
      code: 'isObject',
    });
    expect(r2.body.results[0].error).toMatchObject({ code: 'validation_failed', status: 422 });
    expect(r2.body.results[0].error.errors[0].field).toBe('events.0.occurredAt');
    expect(r2.body.results[1].error).toMatchObject({ code: 'not_found', status: 404 });
    // id เดิมคนละจุด → 409 stop_event_duplicate (ไม่บอก id ของ event เดิม)
    expect(r2.body.results[2].error).toMatchObject({ code: 'stop_event_duplicate', status: 409 });
    expect(JSON.stringify(r2.body.results[2])).not.toContain(r1.body.results[0].serverId);
    expect(r2.body.results[3].error.errors[0].field).toBe('events.3.extra');
    expect(await db.stopEvent.count({ where: { clientEventId: okDepart.clientEventId } })).toBe(1);
    expect(
      await db.stopEvent.count({ where: { tripStopId: uuid('tripStop', stranger.drop) } }),
    ).toBe(0);

    // ตัวนับต่อบริษัท × วัน (เกณฑ์ (ข)) + audit ต่อ batch
    const stat = await db.driverSyncStat.findFirstOrThrow({ where: { tenantId } });
    expect(stat).toMatchObject({ batches: 4, applied: 3, duplicate: 2, rejected: 5, conflict: 0 });
    expect(await db.auditLog.count({ where: { tenantId, action: 'driver.events_synced' } })).toBe(
      4,
    );

    // เกิน 100 รายการรวม → 422 ทั้งคำขอ · body ว่างได้
    const many = Array.from({ length: 60 }, () => ev(s.drop, 'NOTE'));
    const tooMany = await sync(s.token, {
      events: many,
      odometerReadings: many.map(() => ({})),
    }).expect(422);
    expect(tooMany.body.errors[0]).toMatchObject({ field: 'events', code: 'too_many_items' });
    await sync(s.token, { events: Array.from({ length: 101 }, () => ({})) }).expect(422);
    expect((await sync(s.token, {}).expect(207)).body.results).toEqual([]);
  });

  it('มาสลับลำดับ → conflict (sequence_conflict) · นาฬิกาเพี้ยน → clock_skew ไม่แก้เวลา · มาหลังยกเลิก DO (จุดถูกถอด) → เก็บ + ธง LATE', async () => {
    const s = await setup();
    // ปิดงาน (เวลาเครื่อง 10 นาทีก่อน) มาถึงก่อน "ถึงจุด" (5 นาทีก่อน) — เรียงตาม occurredAt แล้ว ปิดงานก่อนถึง = ขัดลำดับ
    await sync(s.token, {
      events: [
        ev(s.pickup, 'ARRIVE', { occurredAt: at(-60) }),
        ev(s.pickup, 'LOADED', { occurredAt: at(-55) }),
      ],
    }).expect(207);
    const complete = ev(s.drop, 'COMPLETE', { outcome: 'DELIVERED', occurredAt: at(-10) });
    const arrive = ev(s.drop, 'ARRIVE', { occurredAt: at(-5) });
    const r = await sync(s.token, { events: [complete, arrive] }).expect(207);
    expect(r.body.results[0]).toMatchObject({ status: 'conflict', flags: ['SEQUENCE_CONFLICT'] });
    expect(r.body.results[1]).toMatchObject({ status: 'applied' });
    expect(await rowOf(complete.clientEventId)).toMatchObject({ sequenceConflict: true });

    // นาฬิกาเครื่องเพี้ยน (ย้อน 3 วัน) → ธง ไม่แก้ occurredAt · deviceClockOffsetMs เก็บเป็นข้อมูลประกอบ
    const s2 = await setup();
    const skewAt = new Date(Date.now() - 3 * 86_400_000).toISOString();
    const skew = ev(s2.pickup, 'ARRIVE', { occurredAt: skewAt, deviceClockOffsetMs: -259_200_000 });
    const k = await sync(s2.token, { events: [skew] }).expect(207);
    expect(k.body.results[0]).toMatchObject({ status: 'conflict', flags: ['CLOCK_SKEW'] });
    const kr = await rowOf(skew.clientEventId);
    expect(kr.clockSkew).toBe(true);
    expect(kr.occurredAt.toISOString()).toBe(skewAt);
    expect(kr.deviceClockOffsetMs).toBe(BigInt(-259_200_000));

    // review 12 ธ.ค. M2: event ของแอปที่ "เกิด" ก่อนเวลาปล่อยรถของเที่ยว (คนขับยังไม่ได้งาน) → ธง CLOCK_SKEW แม้อยู่ในช่วง 24 ชม.
    // (เผื่อ 5 นาที — หลังปล่อยรถเล็กน้อย/ก่อนไม่เกิน 5 นาที = นับปกติ)
    const s4 = await setup();
    const dispatchedAt = (
      await db.trip.findUniqueOrThrow({ where: { id: uuid('trip', s4.tripId) } })
    ).dispatchedAt!;
    const before = ev(s4.pickup, 'ARRIVE', {
      occurredAt: new Date(dispatchedAt.getTime() - 60 * 60_000).toISOString(),
    });
    const kb = await sync(s4.token, { events: [before] }).expect(207);
    expect(kb.body.results[0]).toMatchObject({ status: 'conflict', flags: ['CLOCK_SKEW'] });
    expect(await rowOf(before.clientEventId)).toMatchObject({ clockSkew: true });
    const near = ev(s4.pickup, 'ARRIVE', {
      occurredAt: new Date(dispatchedAt.getTime() - 4 * 60_000).toISOString(),
    });
    const kn = await sync(s4.token, { events: [near] }).expect(207);
    expect(kn.body.results[0]).toMatchObject({ status: 'applied' });
    expect(await rowOf(near.clientEventId)).toMatchObject({ clockSkew: false });

    // DO ถูกยกเลิก/ย้าย → จุดถูกถอดจากเที่ยว แต่ event ที่ค้างในคิวยังรับเก็บ + ธง LATE (DRV-072)
    const s3 = await setup();
    await db.tripStop.update({
      where: { id: uuid('tripStop', s3.drop) },
      data: { removedAt: new Date() },
    });
    const late = ev(s3.drop, 'ARRIVE');
    const l = await sync(s3.token, { events: [late] }).expect(207);
    expect(l.body.results[0]).toMatchObject({ status: 'conflict', flags: ['LATE'] });
    expect(await rowOf(late.clientEventId)).toMatchObject({ lateReason: 'STOP_REMOVED' });
  });

  it('geofence (เตือนไม่บล็อก): ส่งทันทีนอกรัศมีต้องมีเหตุผล (422) · จากคิวรับเก็บ + geofence_warning + ระยะ (นับผล) · ในรัศมี/ไม่มีพิกัด ไม่บังคับ · DELAY/NOTE ไม่เปลี่ยนสถานะจุด', async () => {
    const s = await setup();
    // ออนไลน์ (endpoint เดี่ยว) — คนขับเลือกเหตุผลได้ → บังคับ · field อ้างตาม body
    const one = await api(app, s.token)
      .post(`/v1/driver/stops/${s.drop}/events`)
      .send({ clientEventId: randomUUID(), type: 'ARRIVE', occurredAt: at(-1), ...FAR })
      .expect(422);
    expect(one.body.errors[0]).toMatchObject({ field: 'reasonCodeId', code: 'outside_geofence' });
    expect(one.body.errors[0].message).not.toMatch(/ {2}/);
    // จากคิว — ไม่ทิ้งเหตุการณ์ที่เกิดไปแล้ว: นับผล + ธงเตือน
    const queued = ev(s.drop, 'ARRIVE', { ...FAR, occurredAt: at(-3) });
    const far = await sync(s.token, { events: [queued] }).expect(207);
    expect(far.body.results[0]).toMatchObject({ status: 'applied', geofenceWarning: true });
    expect(await rowOf(queued.clientEventId)).toMatchObject({ geofenceWarning: true });
    expect(
      await db.tripStop.findUniqueOrThrow({ where: { id: uuid('tripStop', s.drop) } }),
    ).toMatchObject({ status: 'ARRIVED' });
    const tl = await api(app, admin).get(`/v1/stops/${s.drop}/events`).expect(200);
    expect(tl.body.data[0]).toMatchObject({ source: 'APP', geofenceWarning: true });
    const withReason = ev(s.drop, 'ARRIVE', {
      ...FAR,
      reasonCodeId: await reason('OVERRIDE'),
      note: 'ลูกค้าให้จอดรอหน้าซอย',
    });
    const ok = await sync(s.token, { events: [withReason] }).expect(207);
    expect(ok.body.results[0].status).toBe('applied'); // ถึงซ้ำ = ไม่ขัดลำดับ
    const d = ok.body.results[0].geofenceDistanceM as number;
    expect(d).toBeGreaterThan(1100);
    expect(d).toBeLessThan(1300);
    expect(Number((await rowOf(withReason.clientEventId)).geofenceDistanceM)).toBe(d);

    const s2 = await setup();
    const near = ev(s2.pickup, 'ARRIVE', NEAR); // จุดรับไม่มีพิกัด = ไม่ตรวจ
    const near2 = ev(s2.drop, 'DEPART', FAR); // ออกเดินทาง = ไม่ตรวจ
    const r = await sync(s2.token, { events: [near, near2] }).expect(207);
    expect(r.body.results.map((x: { status: string }) => x.status)).toEqual(['applied', 'applied']);
    expect(r.body.results[0].geofenceDistanceM).toBeNull();

    // DELAY / NOTE: เก็บเป็นข้อมูลประกอบ — ไม่เปลี่ยนสถานะจุด ไม่อยู่ในลำดับ event ของจุด
    const delay = ev(s2.drop, 'DELAY', {
      reasonCodeId: await reason('DELAY'),
      payload: { etaMinutes: 30 },
      ...NEAR,
    });
    const note = ev(s2.drop, 'NOTE', { payload: { marker: 'WORK_START' } });
    const bad = ev(s2.drop, 'NOTE', { payload: { etaMinutes: 5 } });
    const i = await sync(s2.token, { events: [delay, note, bad] }).expect(207);
    expect(i.body.results.map((x: { status: string }) => x.status)).toEqual([
      'applied',
      'applied',
      'rejected',
    ]);
    expect((await rowOf(note.clientEventId)).payload).toMatchObject({ marker: 'WORK_START' });
    expect((await rowOf(delay.clientEventId)).payload).toMatchObject({ etaMinutes: 30 });
    expect(
      await db.tripStop.findUniqueOrThrow({ where: { id: uuid('tripStop', s2.drop) } }),
    ).toMatchObject({ status: 'PENDING' });
    const seq = await api(app, admin).get(`/v1/stops/${s2.drop}/events`).expect(200);
    expect(seq.body.data.map((e: { type: string }) => e.type)).toEqual(['DEPART']);
    // ซ้ำ = duplicate
    expect((await sync(s2.token, { events: [note] }).expect(207)).body.results[0].status).toBe(
      'duplicate',
    );
  });

  it('POST /driver/stops/{id}/pod: ขาด checklist → 422 pod_incomplete (ไม่บันทึกอะไร) · attachmentsPending > 0 → PARTIAL · ครบ → UNBILLED · ซ้ำ 200 · มีแล้ว 409', async () => {
    const s = await setup();
    await sync(s.token, {
      events: [
        ev(s.pickup, 'ARRIVE', { occurredAt: at(-60) }),
        ev(s.pickup, 'LOADED', { occurredAt: at(-55) }),
        ev(s.drop, 'ARRIVE', { occurredAt: at(-20), ...NEAR }),
      ],
    }).expect(207);
    const photo = await doc('POD_PHOTO', s.driver.id);
    const body = {
      clientEventId: randomUUID(),
      type: 'COMPLETE',
      outcome: 'DELIVERED',
      occurredAt: at(-10),
      ...NEAR,
      pods: [{ deliveryOrderId: s.do.id, photoDocumentIds: [photo], receiverName: 'สมศรี' }],
    };
    const pod = (b: object, stop = s.drop, token = s.token) =>
      api(app, token).post(`/v1/driver/stops/${stop}/pod`).send(b);
    const miss = await pod(body).expect(422);
    expect(miss.body).toMatchObject({ code: 'pod_incomplete' });
    expect(miss.body.missing.map((m: { key: string }) => m.key)).toEqual(['signature']);
    expect(await db.stopEvent.count({ where: { clientEventId: body.clientEventId } })).toBe(0);
    expect(await db.deliveryOrderPod.count({ where: { deliveryOrderId: s.do.uuid } })).toBe(0);
    // DO ของจุดอื่น / ไม่ใช่ COMPLETE-FAIL → 422
    await pod({
      ...body,
      pods: [{ ...body.pods[0], deliveryOrderId: encodeId('deliveryOrder', randomUUID()) }],
    }).expect(422);
    await pod({ ...body, type: 'ARRIVE', outcome: undefined }).expect(422);

    // ค่า attachmentsPending จากแอปไม่ใช้แล้ว (P2D-ST2-T04 — server นับเอง) → ยังขาด checklist = 422
    await pod({ ...body, attachmentsPending: 1 }).expect(422);
    // ไฟล์ลายเซ็นตามมาทีหลัง (อ้างด้วย clientDocumentId) → PARTIAL (DO รอ POD)
    const later = { ...body, pods: [{ ...body.pods[0]!, signatureDocumentId: randomUUID() }] };
    const partial = await pod(later).expect(201);
    expect(partial.body).toMatchObject({
      status: 'applied',
      podsState: 'WAITING',
      pods: [{ deliveryOrderId: s.do.id, podStatus: 'PARTIAL', doStatus: 'POD_PENDING' }],
    });
    const row = await rowOf(body.clientEventId);
    // P2D-ST2-T04: ค่าที่เก็บ = ไฟล์ที่ pods[] อ้างแต่ยังไม่มา (server นับเอง)
    expect(row).toMatchObject({ attachmentsPending: 1, source: 'APP' });
    expect((row.payload as { pods: unknown[] }).pods).toHaveLength(1);
    const pr = await db.deliveryOrderPod.findFirstOrThrow({
      where: { deliveryOrderId: s.do.uuid },
    });
    expect(pr).toMatchObject({ source: 'APP', createdBy: `driver:${uuid('driver', s.driver.id)}` });
    // ส่งซ้ำ = 200 ผลเดิม ไม่มีฉบับใหม่
    const again = await pod(later).expect(200);
    expect(again.body).toMatchObject({ status: 'duplicate', serverId: partial.body.serverId });
    expect(await db.deliveryOrderPod.count({ where: { deliveryOrderId: s.do.uuid } })).toBe(1);

    // เที่ยวใหม่: ครบ checklist → UNBILLED · คนขับอื่น 404 · token ผู้ใช้ 403
    const s2 = await setup();
    await sync(s2.token, {
      events: [
        ev(s2.pickup, 'ARRIVE', { occurredAt: at(-60) }),
        ev(s2.pickup, 'LOADED', { occurredAt: at(-55) }),
        ev(s2.drop, 'ARRIVE', { occurredAt: at(-20) }),
      ],
    }).expect(207);
    const full = {
      ...body,
      clientEventId: randomUUID(),
      pods: [
        {
          deliveryOrderId: s2.do.id,
          photoDocumentIds: [await doc('POD_PHOTO', s2.driver.id)],
          signatureDocumentId: await doc('POD_SIGNATURE', s2.driver.id),
          pin: '1234',
        },
      ],
    };
    await pod(full, s2.drop, s.token).expect(404);
    await api(app, admin).post(`/v1/driver/stops/${s2.drop}/pod`).send(full).expect(403);
    const done = await pod(full, s2.drop, s2.token).expect(201);
    expect(done.body.pods[0]).toMatchObject({ podStatus: 'COMPLETE', doStatus: 'UNBILLED' });
    // PIN ไม่เก็บดิบใน event
    const evRow = await rowOf(full.clientEventId);
    expect(JSON.stringify(evRow.payload)).not.toContain('1234');
    // ไม่มี field ราคาในคำตอบ
    await db.deliveryOrder.update({
      where: { id: s2.do.uuid },
      data: { revenueAmount: SECRET_PRICE },
    });
    const dup = await pod(full, s2.drop, s2.token).expect(200);
    const keys = JSON.stringify(dup.body);
    expect(keys).not.toContain('98765');
    for (const name of priceFieldNames().keys()) expect(keys).not.toContain(`"${name}"`);
    // ฉบับใหม่ทางแอปไม่ได้ (แก้ = ผู้จัดรถในเว็บ)
    const second = await pod({ ...full, clientEventId: randomUUID() }, s2.drop, s2.token);
    expect(second.status).toBe(201); // ปิดซ้ำ = ขัดลำดับ → conflict (เก็บหลักฐานใน event ไม่บันทึก POD)
    expect(second.body).toMatchObject({ status: 'conflict', podsState: 'PENDING' });
    expect(await db.deliveryOrderPod.count({ where: { deliveryOrderId: s2.do.uuid } })).toBe(1);

    // batch: หลักฐานบันทึกไม่ได้ (ไฟล์ผิดชนิด) → การปิดงานยังมีผล + podsState FAILED + เหตุผล (ไม่ย้อน COMPLETE)
    // (ไฟล์ที่ยังอัปโหลดไม่เสร็จ = WAITING ไม่ใช่ FAILED — P2D-ST2-T04 ดู driver-files.test.ts)
    const s3 = await setup();
    const wrongKind = await doc('POD_SIGNATURE', s3.driver.id);
    const close = ev(s3.drop, 'COMPLETE', {
      outcome: 'DELIVERED',
      occurredAt: at(-10),
      pods: [{ deliveryOrderId: s3.do.id, photoDocumentIds: [wrongKind] }],
    });
    const b3 = await sync(s3.token, {
      events: [
        ev(s3.pickup, 'ARRIVE', { occurredAt: at(-60) }),
        ev(s3.pickup, 'LOADED', { occurredAt: at(-55) }),
        ev(s3.drop, 'ARRIVE', { occurredAt: at(-20) }),
        close,
      ],
    }).expect(207);
    expect(b3.body.results[3]).toMatchObject({
      status: 'applied',
      podsState: 'FAILED',
      podsError: { code: 'validation_failed' },
    });
    expect(b3.body.results[3].podsError.errors[0]).toMatchObject({
      field: 'pods.0.photoDocumentIds.0',
      code: 'invalid_kind',
    });
    expect(await db.deliveryOrder.findUniqueOrThrow({ where: { id: s3.do.uuid } })).toMatchObject({
      status: 'POD_PENDING',
    });
    expect(await rowOf(close.clientEventId)).toMatchObject({ podsState: 'FAILED' });
    // ส่งซ้ำ = ผลเดิม รวมเหตุผลที่บันทึกหลักฐานไม่ได้
    const dupFailed = await sync(s3.token, { events: [close] }).expect(207);
    expect(dupFailed.body.results[0]).toMatchObject({
      status: 'duplicate',
      podsState: 'FAILED',
      podsError: { code: 'validation_failed' },
    });
    expect(await db.auditLog.count({ where: { tenantId, action: 'pod.app_failed' } })).toBe(1);
    // ไฟล์ที่ไม่มีในบริษัท → rejected ตั้งแต่รับ (field อ้างตำแหน่งใน body)
    const s4 = await setup();
    const bad = await sync(s4.token, {
      events: [
        ev(s4.drop, 'COMPLETE', {
          outcome: 'DELIVERED',
          pods: [
            { deliveryOrderId: s4.do.id, photoDocumentIds: [encodeId('document', randomUUID())] },
          ],
        }),
      ],
    }).expect(207);
    expect(bad.body.results[0].error.errors[0]).toMatchObject({
      field: 'events.0.pods.0.photoDocumentIds.0',
      code: 'not_found',
    });
  });

  it('B1: หลักฐานใน event ที่ยังไม่มีผล → บันทึกลง DO อัตโนมัติเมื่อ (ก) event มาครบลำดับ (ข) ผู้จัดรถกด "ใช้"', async () => {
    // (ก) ปิดงาน + หลักฐานมาก่อนถึงจุด (ส่งทีละรายการ) → conflict/PENDING → ถึงจุด (เวลาก่อนหน้า) มาทีหลัง → มีผล → POD
    const s = await setup();
    const pods = async (d: { id: string }, by: { id: string }) => [
      {
        deliveryOrderId: d.id,
        photoDocumentIds: [await doc('POD_PHOTO', by.id)],
        signatureDocumentId: await doc('POD_SIGNATURE', by.id),
        pin: '4321',
      },
    ];
    const one = (stop: string, b: object) =>
      api(app, s.token).post(`/v1/driver/stops/${stop}/events`).send(b);
    await one(s.pickup, {
      clientEventId: randomUUID(),
      type: 'ARRIVE',
      occurredAt: at(-60),
    }).expect(201);
    await one(s.pickup, {
      clientEventId: randomUUID(),
      type: 'LOADED',
      occurredAt: at(-55),
    }).expect(201);
    const close = {
      clientEventId: randomUUID(),
      type: 'COMPLETE',
      outcome: 'DELIVERED',
      occurredAt: at(-10),
      pods: await pods(s.do, s.driver),
    };
    const c = await one(s.drop, close).expect(201);
    expect(c.body).toMatchObject({ status: 'conflict', podsState: 'PENDING' });
    expect(await db.deliveryOrderPod.count({ where: { deliveryOrderId: s.do.uuid } })).toBe(0);
    await one(s.drop, { clientEventId: randomUUID(), type: 'ARRIVE', occurredAt: at(-20) }).expect(
      201,
    );
    expect(await rowOf(close.clientEventId)).toMatchObject({ podsState: 'APPLIED' });
    const p1 = await db.deliveryOrderPod.findFirstOrThrow({
      where: { deliveryOrderId: s.do.uuid },
    });
    expect(p1).toMatchObject({
      source: 'APP',
      podStatus: 'COMPLETE',
      createdBy: `driver:${uuid('driver', s.driver.id)}`,
    });
    expect(p1.pinEnc).toBeTruthy(); // PIN จากหลักฐานที่เข้ารหัสไว้
    expect((await db.deliveryOrder.findUniqueOrThrow({ where: { id: s.do.uuid } })).status).toBe(
      'UNBILLED',
    );

    // (ข) นาฬิกาเพี้ยน (ย้อน 2 วัน) → CLOCK_SKEW ไม่นับ หลักฐานรอ → ผู้จัดรถ "ใช้" → บันทึก POD (ผู้บันทึกยังเป็นคนขับ)
    const s2 = await setup();
    await sync(s2.token, {
      events: [
        ev(s2.pickup, 'ARRIVE', { occurredAt: at(-60) }),
        ev(s2.pickup, 'LOADED', { occurredAt: at(-55) }),
        ev(s2.drop, 'ARRIVE', { occurredAt: at(-20) }),
      ],
    }).expect(207);
    const skewed = ev(s2.drop, 'COMPLETE', {
      outcome: 'DELIVERED',
      occurredAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
      pods: await pods(s2.do, s2.driver),
    });
    const r = await sync(s2.token, { events: [skewed] }).expect(207);
    expect(r.body.results[0]).toMatchObject({ status: 'conflict', podsState: 'PENDING' });
    const flags = await api(app, admin).get(`/v1/stops/${s2.drop}/events`).expect(200);
    const evRow = flags.body.data.find(
      (x: { clientEventId: string }) => x.clientEventId === skewed.clientEventId,
    );
    expect(evRow.podsState).toBe('PENDING');
    expect(evRow.flags).toContain('CLOCK_SKEW');
    await api(app, admin)
      .post(`/v1/stop-event-flags/${evRow.id}/resolve`)
      .send({ decision: 'ACCEPT', reason: 'คนขับยืนยันเวลาจริงทางโทรศัพท์' })
      .expect(200);
    expect(await rowOf(skewed.clientEventId)).toMatchObject({ podsState: 'APPLIED' });
    const p2 = await db.deliveryOrderPod.findFirstOrThrow({
      where: { deliveryOrderId: s2.do.uuid },
    });
    expect(p2.createdBy).toBe(`driver:${uuid('driver', s2.driver.id)}`);

    // (ค) เที่ยวจบแล้ว (projection ไม่ไล่ต่อ): ปิดงานซ้ำพร้อมหลักฐานมาช้า → PENDING · ผู้จัดรถ "ใช้" → บันทึก POD ตามกฎ · "ไม่ใช้" → FAILED
    for (const decision of ['ACCEPT', 'IGNORE'] as const) {
      const t = await setup();
      await sync(t.token, {
        events: [
          ev(t.pickup, 'ARRIVE', { occurredAt: at(-60) }),
          ev(t.pickup, 'LOADED', { occurredAt: at(-55) }),
          ev(t.drop, 'ARRIVE', { occurredAt: at(-20) }),
          ev(t.drop, 'COMPLETE', { outcome: 'DELIVERED', occurredAt: at(-15) }),
        ],
      }).expect(207);
      expect(
        (await db.trip.findUniqueOrThrow({ where: { id: uuid('trip', t.tripId) } })).status,
      ).toBe('COMPLETED');
      const e = ev(t.drop, 'COMPLETE', {
        outcome: 'DELIVERED',
        occurredAt: at(-14),
        pods: await pods(t.do, t.driver),
      });
      const r = await sync(t.token, { events: [e] }).expect(207);
      expect(r.body.results[0]).toMatchObject({ status: 'conflict', podsState: 'PENDING' });
      const row = await rowOf(e.clientEventId);
      await api(app, admin)
        .post(`/v1/stop-event-flags/${encodeId('event', row.id)}/resolve`)
        .send({ decision, reason: 'ตรวจกับคนขับแล้ว — ตัดสินหลักฐานที่ส่งมาช้า' })
        .expect(200);
      const after = await rowOf(e.clientEventId);
      const n = await db.deliveryOrderPod.count({ where: { deliveryOrderId: t.do.uuid } });
      expect([after.podsState, n]).toEqual(decision === 'ACCEPT' ? ['APPLIED', 1] : ['FAILED', 0]);
    }
  });

  it('POST /driver/stops/{id}/events: 201 applied · 200 duplicate · บริษัทอื่น/คนขับอื่น 404 · token ผู้ใช้ 403', async () => {
    const s = await setup();
    const b = { clientEventId: randomUUID(), type: 'ARRIVE', occurredAt: at(-5) };
    const r = await api(app, s.token)
      .post(`/v1/driver/stops/${s.pickup}/events`)
      .send(b)
      .expect(201);
    expect(r.body).toMatchObject({
      kind: 'event',
      status: 'applied',
      clientEventId: b.clientEventId,
    });
    await api(app, s.token).post(`/v1/driver/stops/${s.pickup}/events`).send(b).expect(200);
    const o = await setup();
    await api(app, s.token)
      .post(`/v1/driver/stops/${o.pickup}/events`)
      .send({ ...b, clientEventId: randomUUID() })
      .expect(404);
    // บริษัทอื่น: จุดของ tenant อื่น (RLS) = 404 เหมือนไม่มี
    const ov = await newVehicle(other);
    const od = await newDriver(other);
    const ot = await dispatched({ vehicle: ov, driver: od, tid: otherId, token: other });
    await api(app, s.token)
      .post(`/v1/driver/stops/${ot.pickup}/events`)
      .send({ ...b, clientEventId: randomUUID() })
      .expect(404);
    const res = await sync(s.token, { events: [{ ...ev(ot.pickup, 'ARRIVE') }] }).expect(207);
    expect(res.body.results[0].error.code).toBe('not_found');
    await api(app, admin)
      .post(`/v1/driver/stops/${s.pickup}/events`)
      .send({ ...b, clientEventId: randomUUID() })
      .expect(403);
    await api(app, admin).post('/v1/driver/events').send({}).expect(403);
    // เว็บยังบันทึกแทนได้ตามเดิม (source WEB)
    const w = await api(app, admin)
      .post(`/v1/stops/${s.drop}/depart`)
      .send({ clientEventId: randomUUID(), occurredAt: at(-1) })
      .expect(201);
    expect(w.body.source).toBe('WEB');

    // read_only (spec/01 ตาราง 1.6 "แอปคนขับปิดงานที่จ่ายไปแล้ว + POD"): เที่ยวที่ออกวิ่งก่อนเปลี่ยนสถานะยังบันทึกได้
    // · เที่ยวที่ยังไม่เริ่ม → `driver_tenant_unavailable` (ไม่บอกสถานะบริษัทแก่คนขับ)
    const fresh = await setup();
    const before = await db.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    await db.tenant.update({
      where: { id: tenantId },
      data: { status: 'READ_ONLY', statusChangedAt: new Date() },
    });
    try {
      await api(app, s.token)
        .post(`/v1/driver/stops/${s.drop}/events`)
        .send({ clientEventId: randomUUID(), type: 'ARRIVE', occurredAt: at(0) })
        .expect(201);
      const ro = await sync(fresh.token, { events: [ev(fresh.pickup, 'ARRIVE')] }).expect(207);
      expect(ro.body.results[0].error.code).toBe('driver_tenant_unavailable');
      const one = await api(app, fresh.token)
        .post(`/v1/driver/stops/${fresh.pickup}/events`)
        .send({ clientEventId: randomUUID(), type: 'ARRIVE', occurredAt: at(0) })
        .expect(403);
      expect(one.body.code).toBe('driver_tenant_unavailable');
    } finally {
      await db.tenant.update({
        where: { id: tenantId },
        data: { status: before.status, statusChangedAt: before.statusChangedAt },
      });
    }
  });

  it('เลขไมล์ปิดเที่ยว (odometerReadings — DR-25): บันทึก source TRIP · ซ้ำ = duplicate · ถอยหลัง/รถไม่ตรง/เที่ยวคนอื่น = rejected', async () => {
    const s = await setup();
    const vid = uuid('vehicle', s.vehicle.id);
    await api(app, admin)
      .post(`/v1/vehicles/${s.vehicle.id}/odometer`)
      .send({ readingKm: 150000, readAt: at(-120) })
      .expect(201);
    const reading = {
      clientEventId: randomUUID(),
      vehicleId: s.vehicle.id,
      tripId: s.tripId,
      readingKm: 150120.5,
      occurredAt: at(-1),
    };
    const r = await sync(s.token, { odometerReadings: [reading] }).expect(207);
    expect(r.body.results[0]).toMatchObject({ kind: 'odometerReading', status: 'applied' });
    expect(r.body.results[0].serverId).toMatch(/^odo_/);
    const row = await db.vehicleOdometerReading.findFirstOrThrow({
      where: { clientEventId: reading.clientEventId },
    });
    expect(row).toMatchObject({ source: 'TRIP', tripId: uuid('trip', s.tripId), vehicleId: vid });
    expect(Number(row.readingKm)).toBe(150120.5);
    expect(Number((await db.vehicle.findUniqueOrThrow({ where: { id: vid } })).odometerKm)).toBe(
      150120.5,
    );
    const again = await sync(s.token, { odometerReadings: [reading] }).expect(207);
    expect(again.body.results[0]).toMatchObject({
      status: 'duplicate',
      serverId: r.body.results[0].serverId,
    });
    expect(
      await db.vehicleOdometerReading.count({ where: { clientEventId: reading.clientEventId } }),
    ).toBe(1);

    const other1 = await setup();
    const bad = await sync(s.token, {
      odometerReadings: [
        { ...reading, clientEventId: randomUUID(), readingKm: 149000 },
        { ...reading, clientEventId: randomUUID(), vehicleId: other1.vehicle.id },
        {
          ...reading,
          clientEventId: randomUUID(),
          tripId: other1.tripId,
          vehicleId: other1.vehicle.id,
        },
      ],
    }).expect(207);
    expect(bad.body.results.map((x: { status: string }) => x.status)).toEqual([
      'rejected',
      'rejected',
      'rejected',
    ]);
    expect(bad.body.results[0].error.errors[0]).toMatchObject({ code: 'odometer_backwards' });
    expect(bad.body.results[1].error.errors[0]).toMatchObject({
      field: 'odometerReadings.1.vehicleId',
    });
    expect(bad.body.results[2].error.code).toBe('not_found');
  });

  it('batch ไล่ projection ครั้งเดียวต่อเที่ยว แต่ผลสุดท้ายเท่ากับส่งทีละรายการ (สถานะจุด/เที่ยว/DO · ธงทุก event · domain_event)', async () => {
    const driver = await newDriver();
    const vehicle = await newVehicle();
    const a = await dispatched({ vehicle, driver });
    const b = await dispatched({ vehicle, driver });
    const { token } = await tokenOf(tenantId, driver.id);
    // ลำดับจากคิว: ปิดงานส่งมาก่อนถึงจุด (และก่อนรับของ — ธงจุดรับยังไม่ปิด) · NOTE/DELAY · หลังเที่ยวจบมี event มาช้า (LATE)
    const base = Date.now();
    const at = (min: number) => new Date(base + min * 60_000).toISOString();
    // หลักฐานส่งกลางคิว (ปิดงานที่ยังไม่มีผลตอนรับ → บันทึกลง DO เมื่อมีผล)
    const podsFor = async (t: typeof a) => [
      {
        deliveryOrderId: t.do.id,
        photoDocumentIds: [await doc('POD_PHOTO', driver.id)],
        signatureDocumentId: await doc('POD_SIGNATURE', driver.id),
      },
    ];
    const podsA = await podsFor(a);
    const podsB = await podsFor(b);
    const plan = (t: typeof a) => [
      { stop: t.pickup, type: 'ARRIVE', occurredAt: at(-60) },
      {
        stop: t.drop,
        type: 'COMPLETE',
        outcome: 'DELIVERED',
        occurredAt: at(-10),
        ...NEAR,
        pods: t === a ? podsA : podsB,
      },
      { stop: t.drop, type: 'NOTE', payload: { marker: 'WORK_START' }, occurredAt: at(-15) },
      { stop: t.pickup, type: 'LOADED', occurredAt: at(-55) },
      { stop: t.drop, type: 'DEPART', occurredAt: at(-50) },
      { stop: t.drop, type: 'ARRIVE', occurredAt: at(-20), ...NEAR },
      { stop: t.pickup, type: 'ARRIVE', occurredAt: at(-5) },
      { stop: t.drop, type: 'COMPLETE', outcome: 'PARTIAL', occurredAt: at(-4), ...NEAR },
    ];
    const toItem = ({ stop, ...rest }: Record<string, unknown>) => ({
      clientEventId: randomUUID(),
      tripStopId: stop,
      ...rest,
    });
    const t0 = new Date();
    const batchItems = plan(a).map(toItem);
    const r = await sync(token, { events: batchItems }).expect(207);
    const one: string[] = [];
    for (const it of plan(b).map(toItem)) {
      const { tripStopId, ...body } = it;
      const x = await api(app, token)
        .post(`/v1/driver/stops/${tripStopId as string}/events`)
        .send(body);
      expect([200, 201], JSON.stringify(x.body)).toContain(x.status);
      one.push(x.body.status);
    }
    const snap = async (t: typeof a, cids: string[]) => {
      const tripId = uuid('trip', t.tripId);
      const trip = await db.trip.findUniqueOrThrow({ where: { id: tripId } });
      const stops = await db.tripStop.findMany({ where: { tripId }, orderBy: { sequence: 'asc' } });
      const dO = await db.deliveryOrder.findUniqueOrThrow({ where: { id: t.do.uuid } });
      const evs = await db.stopEvent.findMany({ where: { tripId } });
      const byCid = new Map(evs.map((e) => [e.clientEventId, e]));
      const ids = [tripId, t.do.uuid, ...stops.map((s) => s.id)];
      const role = (id: string) =>
        id === tripId
          ? 'trip'
          : id === t.do.uuid
            ? 'do'
            : `stop${stops.findIndex((s) => s.id === id)}`;
      const des = await db.domainEvent.findMany({
        where: { localId: { in: ids }, occurredAt: { gte: t0 } },
      });
      return {
        trip: { status: trip.status, completedAt: trip.completedAt },
        stops: stops.map((s) => ({
          status: s.status,
          outcome: s.outcome,
          arrivedAt: s.arrivedAt,
          departedAt: s.departedAt,
          last: cids.indexOf(evs.find((e) => e.id === s.lastEventId)?.clientEventId ?? ''),
        })),
        do: { status: dO.status, podStatus: dO.podStatus },
        events: cids.map((c) => {
          const e = byCid.get(c)!;
          return {
            type: e.type,
            sequenceConflict: e.sequenceConflict,
            pickupPending: e.pickupPending,
            outcomeMismatch: e.outcomeMismatch,
            clockSkew: e.clockSkew,
            lateReason: e.lateReason,
            applied: e.appliedAt !== null,
            podsState: e.podsState,
          };
        }),
        domainEvents: des.map((d) => `${role(d.localId)}:${d.type}`).sort(),
      };
    };
    const bEvents = await db.stopEvent.findMany({
      where: { tripId: uuid('trip', b.tripId) },
      orderBy: { receivedAt: 'asc' },
    });
    const sa = await snap(
      a,
      batchItems.map((x) => x.clientEventId),
    );
    const sb = await snap(
      b,
      bEvents.map((e) => e.clientEventId),
    );
    expect(sa).toEqual(sb);
    expect(sa.trip.status).toBe('COMPLETED');
    expect(sa.events[6]!.lateReason).toBe('TRIP_COMPLETED');
    expect(sa.events[1]!.podsState).toBe('APPLIED');
    expect(sa.do.podStatus).toBe('COMPLETE');
    // ผลต่อรายการของ batch = ธงหลังไล่ครบ (ทีละรายการ = ธง ณ เวลานั้น — ปิดงานก่อนถึงจุดเคยเป็น conflict)
    expect(r.body.results[1].status).toBe('applied');
    expect(one[1]).toBe('conflict');
    expect(r.body.results[6].status).toBe('conflict');
    expect(r.body.results[6].flags).toContain('LATE');
  });

  it('คิวออฟไลน์ (DR-22 เตือน ไม่ทิ้ง): เกิน 72 ชม. → รับเก็บ + LATE QUEUE_EXPIRED · หัก offset ได้ (เกิน 72 ชม. = ไม่ใช้ + CLOCK_SKEW) · เที่ยวเก่าของตนรับ · คนขับที่ถูกเปลี่ยนออก: ก่อนถูกเปลี่ยน = ปกติ หลังจากนั้น = LATE DRIVER_UNASSIGNED ไม่บันทึก POD', async () => {
    const s = await setup();
    const h = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
    const old = ev(s.pickup, 'ARRIVE', { occurredAt: h(73) });
    const r = await sync(s.token, { events: [old] }).expect(207);
    expect(r.body.results[0].status).toBe('conflict');
    expect(r.body.results[0].flags).toContain('LATE');
    expect(await rowOf(old.clientEventId)).toMatchObject({ lateReason: 'QUEUE_EXPIRED' });
    // NOTE/DELAY ที่ค้างเกิน 72 ชม. ติด LATE เพื่อประวัติ (ไม่ขับสถานะ ไม่เข้าศูนย์ข้อยกเว้น — ผลยัง applied)
    const oldNote = ev(s.drop, 'NOTE', { occurredAt: h(75), payload: { marker: 'WORK_START' } });
    const on = await sync(s.token, { events: [oldNote] }).expect(207);
    expect(on.body.results[0]).toMatchObject({ status: 'applied', flags: ['LATE'] });
    expect(await rowOf(oldNote.clientEventId)).toMatchObject({ lateReason: 'QUEUE_EXPIRED' });
    const open = await api(app, admin)
      .get('/v1/stop-event-flags?status=open&limit=100')
      .expect(200);
    expect(JSON.stringify(open.body)).not.toContain(
      encodeId('event', (await rowOf(oldNote.clientEventId)).id),
    );
    // เลขไมล์ที่ค้างเกิน 72 ชม. → เก็บรอผู้จัดรถยืนยัน (PENDING_REVIEW) ไม่ตั้งเป็นเลขไมล์ปัจจุบันของรถ
    const vBefore = await db.vehicle.findUniqueOrThrow({
      where: { id: uuid('vehicle', s.vehicle.id) },
    });
    const oldOdo = {
      clientEventId: randomUUID(),
      vehicleId: s.vehicle.id,
      tripId: s.tripId,
      readingKm: 999_999,
      occurredAt: h(80),
    };
    const oo = await sync(s.token, { odometerReadings: [oldOdo] }).expect(207);
    expect(oo.body.results[0]).toMatchObject({ status: 'conflict', flags: ['LATE'] });
    expect(
      await db.vehicleOdometerReading.findFirstOrThrow({
        where: { clientEventId: oldOdo.clientEventId },
      }),
    ).toMatchObject({ status: 'PENDING_REVIEW' });
    const vAfter = await db.vehicle.findUniqueOrThrow({
      where: { id: uuid('vehicle', s.vehicle.id) },
    });
    expect(String(vAfter.odometerKm)).toBe(String(vBefore.odometerKm));
    // เครื่องช้าไป 4 วัน (offset เกิน 72 ชม. = เชื่อไม่ได้) → ไม่ใช้ offset → เก่าเกิน + CLOCK_SKEW
    const slow = ev(s.pickup, 'ARRIVE', {
      occurredAt: h(96),
      deviceClockOffsetMs: -96 * 3_600_000,
    });
    const k = await sync(s.token, { events: [slow] }).expect(207);
    expect(await rowOf(slow.clientEventId)).toMatchObject({
      clockSkew: true,
      lateReason: 'QUEUE_EXPIRED',
    });
    void k;
    // เครื่องช้า 2 วัน (offset ใช้ได้) → เวลาจริง = ตอนนี้ → ไม่เก่าเกิน (ยังติด CLOCK_SKEW ตามกฎเดิม ไม่แก้เวลา)
    const s1 = await setup();
    const ok2 = ev(s1.pickup, 'ARRIVE', {
      occurredAt: h(48),
      deviceClockOffsetMs: -48 * 3_600_000,
    });
    await sync(s1.token, { events: [ok2] }).expect(207);
    expect(await rowOf(ok2.clientEventId)).toMatchObject({ clockSkew: true, lateReason: null });
    // endpoint เดี่ยวก็ไม่ปฏิเสธ
    const one = await api(app, s.token)
      .post(`/v1/driver/stops/${s.drop}/events`)
      .send({ clientEventId: randomUUID(), type: 'DEPART', occurredAt: h(80) })
      .expect(201);
    expect(one.body.flags).toContain('LATE');

    // เที่ยวเมื่อ 6 วันก่อนของตน (ยังวิ่งอยู่) รับได้ · ของคนอื่น → not_found
    const d6 = await dispatched({ vehicle: s.vehicle, driver: s.driver, date: addDays(today, -6) });
    const other1 = await setup();
    const w = await sync(s.token, {
      events: [ev(d6.pickup, 'ARRIVE'), ev(other1.pickup, 'ARRIVE')],
    }).expect(207);
    expect(w.body.results[0].status).toBe('applied');
    expect(w.body.results[1].error.code).toBe('not_found');

    // เปลี่ยนคนขับหลังคนขับเดิมทำงานออฟไลน์ไปแล้ว
    const x = await newDriver();
    const y = await newDriver();
    const z = await newDriver();
    const v2 = await newVehicle();
    const t = await dispatched({ vehicle: v2, driver: x, dispatch: false });
    const reBody = { vehicleId: v2.id, driverId: y.id, dispatch: true };
    let re = await api(app, admin).post(`/v1/trips/${t.tripId}/assign`).send(reBody);
    if (re.status === 409 && re.body.code === 'assignment_warnings')
      re = await api(app, admin)
        .post(`/v1/trips/${t.tripId}/assign`)
        .send({
          ...reBody,
          ruleKeys: re.body.warnings.map((w: { key: string }) => w.key),
          overrideReason: 'ทดสอบ fixture เปลี่ยนคนขับ',
        });
    expect(re.status, JSON.stringify(re.body)).toBe(200);
    // fixture: เที่ยวปล่อยรถไว้ก่อนแล้ว (event ของคนขับเดิมเกิดหลังปล่อยรถ — review 12 ธ.ค. M2)
    await db.trip.update({
      where: { id: uuid('trip', t.tripId) },
      data: { dispatchedAt: new Date(Date.now() - 6 * 3600_000) },
    });
    const tx = await tokenOf(tenantId, x.id);
    const tz = await tokenOf(tenantId, z.id);
    const before = ev(t.pickup, 'ARRIVE', { occurredAt: at(-30) }); // ก่อนถูกเปลี่ยน
    const after = ev(t.pickup, 'LOADED', { occurredAt: at(1) }); // หลังถูกเปลี่ยน
    const fx = await sync(tx.token, { events: [before, after] }).expect(207);
    expect(fx.body.results[0].status).toBe('applied');
    expect(fx.body.results[1]).toMatchObject({ status: 'conflict' });
    expect(await rowOf(after.clientEventId)).toMatchObject({ lateReason: 'DRIVER_UNASSIGNED' });
    // เวลาเครื่องเลยเวลาที่ถูกเปลี่ยน แม้หัก offset แล้วจะก่อน → ยังติด DRIVER_UNASSIGNED (ระวังไว้ก่อน — offset ปลอมได้)
    const shifted = ev(t.drop, 'ARRIVE', { occurredAt: at(1), deviceClockOffsetMs: 3_600_000 });
    await sync(tx.token, { events: [shifted] }).expect(207);
    expect(await rowOf(shifted.clientEventId)).toMatchObject({ lateReason: 'DRIVER_UNASSIGNED' });
    // หลักฐานของคนขับเดิมหลังถูกเปลี่ยน = ไม่บันทึกลง DO (รอผู้จัดรถ)
    const dropClose = ev(t.drop, 'COMPLETE', {
      outcome: 'DELIVERED',
      occurredAt: at(2),
      pods: [{ deliveryOrderId: t.do.id, photoDocumentIds: [await doc('POD_PHOTO', x.id)] }],
    });
    const fp = await sync(tx.token, { events: [dropClose] }).expect(207);
    expect(fp.body.results[0]).toMatchObject({ status: 'conflict', podsState: 'PENDING' });
    expect(await db.deliveryOrderPod.count({ where: { deliveryOrderId: t.do.uuid } })).toBe(0);
    const fz = await sync(tz.token, { events: [ev(t.pickup, 'ARRIVE')] }).expect(207);
    expect(fz.body.results[0].error.code).toBe('not_found');
    // ส่งซ้ำของคนขับเดิม = duplicate ก่อนตรวจขอบเขต
    const again = await sync(tx.token, { events: [before] }).expect(207);
    expect(again.body.results[0].status).toBe('duplicate');
  });

  /**
   * ชุดวัดประสิทธิภาพ (เกณฑ์ plan/14 "100 event < 5 วิ"): 20 เที่ยว × ถึง/ขึ้นของ/ถึง/ปิดงาน(+POD)/บันทึก = 100 รายการ
   * วัด query ของ client app ในคำขอ (deterministic — `TMS_QUERY_COUNT=1`) + CPU ของ process + wall-clock (ข้อมูลประกอบเท่านั้น)
   */
  const perfScenario = async (withPods: boolean, nTrips = 20) => {
    const driver = await newDriver();
    const vehicle = await newVehicle();
    const trips = [];
    for (let k = 0; k < nTrips; k++) trips.push(await dispatched({ vehicle, driver }));
    const { token } = await tokenOf(tenantId, driver.id);
    const podsOf = new Map<string, unknown[]>();
    if (withPods)
      for (const t of trips)
        podsOf.set(t.tripId, [
          {
            deliveryOrderId: t.do.id,
            photoDocumentIds: [await doc('POD_PHOTO', driver.id)],
            signatureDocumentId: await doc('POD_SIGNATURE', driver.id),
          },
        ]);
    const events = trips.flatMap((t, k) => [
      ev(t.pickup, 'ARRIVE', { occurredAt: at(-200 + k * 5) }),
      ev(t.pickup, 'LOADED', { occurredAt: at(-199 + k * 5) }),
      ev(t.drop, 'ARRIVE', { occurredAt: at(-198 + k * 5), ...NEAR }),
      ev(t.drop, 'COMPLETE', {
        outcome: 'DELIVERED',
        occurredAt: at(-197 + k * 5),
        ...NEAR,
        ...(withPods ? { pods: podsOf.get(t.tripId) } : {}),
      }),
      ev(t.drop, 'NOTE', { payload: { marker: 'WORK_FINISH' }, occurredAt: at(-197.5 + k * 5) }),
    ]);
    const q0 = appQueryStats.count;
    const cpu0 = process.cpuUsage();
    const t0 = Date.now();
    const r = await sync(token, { events }).expect(207);
    const ms = Date.now() - t0;
    const cpu = process.cpuUsage(cpu0);
    const queries = appQueryStats.count - q0;
    // ผลต้องถูกต้องครบ (ไม่ตรวจน้อยลงกว่าเดิม)
    expect(r.body.results).toHaveLength(events.length);
    expect(r.body.results.every((x: { status: string }) => x.status === 'applied')).toBe(true);
    for (const t of trips) {
      expect(
        (await db.trip.findUniqueOrThrow({ where: { id: uuid('trip', t.tripId) } })).status,
      ).toBe('COMPLETED');
      expect((await db.deliveryOrder.findUniqueOrThrow({ where: { id: t.do.uuid } })).status).toBe(
        withPods ? 'UNBILLED' : 'POD_PENDING',
      );
    }
    return { ms, queries, cpuMs: Math.round((cpu.user + cpu.system) / 1000) };
  };
  const perfLog = async (label: string, x: { ms: number; queries: number; cpuMs: number }) => {
    console.info(
      `[P2D-ST2-T03] ${label}: ${x.queries} query · CPU ${x.cpuMs} ms · wall ${x.ms} ms`,
    );
    if (process.env.DRIVER_SYNC_PERF_OUT)
      (await import('node:fs')).appendFileSync(
        process.env.DRIVER_SYNC_PERF_OUT,
        `${label}\t${x.queries}\t${x.cpuMs}\t${x.ms}\n`,
      );
  };

  /**
   * งบ query (deterministic — จับ N+1/ถดถอย): ค่าที่วัดได้ 1 ธ.ค. 2569 + margin ~3% · ต่อเที่ยวที่จบ = batch 1 เที่ยว (5 รายการ)
   * เวลา wall-clock บนเครื่อง dev ที่รัน test ขนานแกว่งเกินใช้ตัดสิน (2.9–7.5 วิ ที่ load เดียวกัน) → เกณฑ์ "< 5 วิ" ตัดสินบน
   * server จริงใน P2D-ST8-T01 ([OPEN — PO] spec/12 §3) · CPU ของ process = เพดานกันพังรุนแรงเท่านั้น
   */
  it('P2D-ST4-T02/T04 payload ของ LOADED (lines + รูป) / FAIL (รูปที่จุดรับ) — docs/01 §3.9 · ชนิดอื่น/บรรทัดนอกจุด/ไฟล์คนอื่น = rejected', async () => {
    const s = await setup();
    const line = await db.deliveryOrderLine.findFirstOrThrow({
      where: { deliveryOrderId: s.do.uuid },
    });
    const dol = encodeId('deliveryOrderLine', line.id);
    const photoRef = randomUUID(); // clientDocumentId ของรูปที่จะอัปโหลดตามมา
    const arrive = ev(s.pickup, 'ARRIVE', { occurredAt: at(-40) });
    const loaded = ev(s.pickup, 'LOADED', {
      occurredAt: at(-35),
      note: 'ของไม่พอ',
      payload: { lines: [{ doLineId: dol, qtyLoaded: '1.5' }], photoDocumentIds: [photoRef] },
    });
    const r = await sync(s.token, { events: [arrive, loaded] }).expect(207);
    expect(r.body.results.map((x: { status: string }) => x.status)).toEqual(['applied', 'applied']);
    const row = await rowOf(loaded.clientEventId);
    expect(row.payload).toMatchObject({
      lines: [{ doLineId: dol, qtyLoaded: '1.5' }],
      photoDocumentIds: [photoRef],
      note: 'ของไม่พอ',
    });
    // ไม่แก้จำนวนของ DO
    expect(
      (await db.deliveryOrderLine.findUniqueOrThrow({ where: { id: line.id } })).qtyActual,
    ).toBeNull();
    // ไฟล์ที่อ้างด้วย clientDocumentId อัปโหลดตามมาได้ (POD_PHOTO + clientEventId ของ LOADED)
    const up = await api(app, s.token)
      .post('/v1/documents')
      .send({
        kind: 'POD_PHOTO',
        mime: 'image/jpeg',
        bytes: 1000,
        clientDocumentId: photoRef,
        clientEventId: loaded.clientEventId,
      })
      .expect(201);
    expect(up.body.uploadUrl).toBeTruthy();

    const s2 = await setup();
    const otherLine = encodeId('deliveryOrderLine', line.id); // บรรทัดของเที่ยวอื่น
    const bad = [
      ev(s2.pickup, 'ARRIVE', { payload: { lines: [{ doLineId: otherLine, qtyLoaded: '1' }] } }),
      ev(s2.pickup, 'LOADED', { payload: { lines: [{ doLineId: otherLine, qtyLoaded: '1' }] } }),
      ev(s2.pickup, 'LOADED', {
        payload: { photoDocumentIds: [await doc('POD_PHOTO', s.driver.id)] },
      }),
      ev(s2.pickup, 'ARRIVE', { payload: { photoDocumentIds: [randomUUID()] } }),
    ];
    const rb = await sync(s2.token, { events: bad }).expect(207);
    expect(rb.body.results.map((x: { status: string }) => x.status)).toEqual([
      'rejected',
      'rejected',
      'rejected',
      'rejected',
    ]);
    expect(rb.body.results[0].error.errors[0]).toMatchObject({
      field: 'events.0.payload.lines',
      code: 'not_applicable',
    });
    expect(rb.body.results[1].error.errors[0]).toMatchObject({ code: 'not_found' });
    expect(rb.body.results[2].error.errors[0]).toMatchObject({ code: 'not_found' });

    // FAIL ที่จุดรับ (DRV-173) แนบรูปใน payload ได้
    const fail = ev(s2.pickup, 'FAIL', {
      outcome: 'FAILED',
      reasonCodeId: await reason('DELIVERY_FAILED'),
      note: 'ร้านปิด',
      payload: { photoDocumentIds: [await doc('POD_PHOTO', s2.driver.id)] },
    });
    const rf = await sync(s2.token, {
      events: [ev(s2.pickup, 'ARRIVE', { occurredAt: at(-40) }), fail],
    }).expect(207);
    expect(rf.body.results[1].status, JSON.stringify(rf.body.results[1])).not.toBe('rejected');
    expect((await rowOf(fail.clientEventId)).payload).toMatchObject({
      photoDocumentIds: [expect.stringMatching(/^doc_/)],
    });
  });

  const QUERY_BUDGET = {
    batchNoPods: 3_100,
    batchPods: 3_950,
    perTripNoPods: 166,
    perTripPods: 208,
  };
  const CPU_CEILING_MS = 20_000;

  it('ประสิทธิภาพ: batch 100 รายการ (ถึง/ปิดงานปน 20 เที่ยว) — งบ query + ต่อเที่ยวที่จบ', async () => {
    const one = await perfScenario(false, 1);
    await perfLog('1 เที่ยว ไม่มี POD', one);
    expect(one.queries).toBeLessThanOrEqual(QUERY_BUDGET.perTripNoPods);
    const x = await perfScenario(false);
    await perfLog('batch 100 ไม่มี POD', x);
    expect(x.queries).toBeLessThanOrEqual(QUERY_BUDGET.batchNoPods);
    expect(x.cpuMs).toBeLessThan(CPU_CEILING_MS);
  }, 300_000);

  it('ประสิทธิภาพ: batch 100 รายการมีหลักฐานส่ง (ปิดงาน + POD ครบ checklist 20 เที่ยว) — งบ query + ต่อเที่ยวที่จบ', async () => {
    const one = await perfScenario(true, 1);
    await perfLog('1 เที่ยว มี POD', one);
    expect(one.queries).toBeLessThanOrEqual(QUERY_BUDGET.perTripPods);
    const x = await perfScenario(true);
    await perfLog('batch 100 มี POD', x);
    expect(x.queries).toBeLessThanOrEqual(QUERY_BUDGET.batchPods);
    expect(x.cpuMs).toBeLessThan(CPU_CEILING_MS);
  }, 300_000);

  /**
   * benchmark wall-clock (opt-in: `pnpm --filter @tms/api bench:driver-sync`) — ชุดวัดเดียวกัน หลายรอบ → p50/p95 + query
   * ไม่รันใน CI (เวลาขึ้นกับเครื่อง)
   */
  it.runIf(process.env.DRIVER_SYNC_BENCH === '1')(
    'benchmark: batch 100 รายการ p50/p95',
    async () => {
      const runs = Number(process.env.DRIVER_SYNC_BENCH_RUNS ?? 5);
      const pct = (xs: number[], p: number) =>
        [...xs].sort((a, b) => a - b)[
          Math.min(xs.length - 1, Math.ceil((p / 100) * xs.length) - 1)
        ]!;
      for (const withPods of [false, true]) {
        const ms: number[] = [];
        let queries = 0;
        for (let k = 0; k < runs; k++) {
          const x = await perfScenario(withPods);
          ms.push(x.ms);
          queries = x.queries;
        }
        const line = `[bench] batch 100 ${withPods ? 'มี POD' : 'ไม่มี POD'} × ${runs}: p50 ${pct(ms, 50)} ms · p95 ${pct(ms, 95)} ms · ${queries} query · runs ${ms.join(', ')}`;
        process.stderr.write(`${line}\n`);
        if (process.env.DRIVER_SYNC_PERF_OUT)
          (await import('node:fs')).appendFileSync(process.env.DRIVER_SYNC_PERF_OUT, `${line}\n`);
      }
    },
    1_800_000,
  );
});
