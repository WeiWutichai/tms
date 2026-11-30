import { randomUUID } from 'node:crypto';
import type { ReasonCategory } from '@prisma/client';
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
  const newDo = async (tid: string, token: string) => {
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
    return { id: encodeId('deliveryOrder', d!.id), uuid: d!.id };
  };
  /** เที่ยวที่ปล่อยรถแล้ว 1 DO (จุดรับ → จุดส่ง) ของคนขับ */
  const dispatched = async (o: {
    vehicle: { id: string };
    driver: { id: string };
    tid?: string;
    token?: string;
  }) => {
    const tid = o.tid ?? tenantId;
    const token = o.token ?? admin;
    const d = await newDo(tid, token);
    const t = (
      await api(app, token)
        .post('/v1/trips')
        .send({ tripDate: today, deliveryOrderIds: [d.id], vehicleId: o.vehicle.id })
        .expect(201)
    ).body;
    const body = { vehicleId: o.vehicle.id, driverId: o.driver.id, dispatch: true };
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
  const doc = async (kind: string) =>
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
            createdBy: 'user-test',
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
      ],
    }).expect(207);
    expect(r2.body.results.map((r: { status: string }) => r.status)).toEqual([
      'rejected',
      'rejected',
      'rejected',
      'rejected',
      'applied',
    ]);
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
    expect(stat).toMatchObject({ batches: 4, applied: 3, duplicate: 2, rejected: 4, conflict: 0 });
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

  it('geofence: นอกรัศมีต้องมีเหตุผล (เตือนไม่บล็อก) + เก็บระยะ · ในรัศมี/ไม่มีพิกัด ไม่บังคับ · DELAY/NOTE ไม่เปลี่ยนสถานะจุด', async () => {
    const s = await setup();
    const far = await sync(s.token, { events: [ev(s.drop, 'ARRIVE', FAR)] }).expect(207);
    expect(far.body.results[0]).toMatchObject({ status: 'rejected' });
    expect(far.body.results[0].error.errors[0]).toMatchObject({
      field: 'reasonCodeId',
      code: 'outside_geofence',
    });
    const withReason = ev(s.drop, 'ARRIVE', {
      ...FAR,
      reasonCodeId: await reason('OVERRIDE'),
      note: 'ลูกค้าให้จอดรอหน้าซอย',
    });
    const ok = await sync(s.token, { events: [withReason] }).expect(207);
    expect(ok.body.results[0].status).toBe('applied');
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
    const photo = await doc('POD_PHOTO');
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

    // ไฟล์ลายเซ็นตามมาทีหลัง → PARTIAL (DO รอ POD)
    const partial = await pod({ ...body, attachmentsPending: 1 }).expect(201);
    expect(partial.body).toMatchObject({
      status: 'applied',
      pods: [{ deliveryOrderId: s.do.id, podStatus: 'PARTIAL', doStatus: 'POD_PENDING' }],
    });
    const row = await rowOf(body.clientEventId);
    expect(row).toMatchObject({ attachmentsPending: 1, source: 'APP' });
    expect((row.payload as { pods: unknown[] }).pods).toHaveLength(1);
    const pr = await db.deliveryOrderPod.findFirstOrThrow({
      where: { deliveryOrderId: s.do.uuid },
    });
    expect(pr).toMatchObject({ source: 'APP', createdBy: `driver:${uuid('driver', s.driver.id)}` });
    // ส่งซ้ำ = 200 ผลเดิม ไม่มีฉบับใหม่
    const again = await pod({ ...body, attachmentsPending: 1 }).expect(200);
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
          photoDocumentIds: [await doc('POD_PHOTO')],
          signatureDocumentId: await doc('POD_SIGNATURE'),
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
    expect(second.body).toMatchObject({ status: 'conflict' });
    expect(await db.deliveryOrderPod.count({ where: { deliveryOrderId: s2.do.uuid } })).toBe(1);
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
    expect(bad.body.results[1].error.errors[0]).toMatchObject({ field: 'vehicleId' });
    expect(bad.body.results[2].error.code).toBe('not_found');
  });

  it('ประสิทธิภาพ: batch 100 รายการ — บันทึกเวลา (เกณฑ์ < 5 วิ บนฐาน dev)', async () => {
    const s = await setup();
    await sync(s.token, {
      events: [
        ev(s.pickup, 'ARRIVE', { occurredAt: at(-90) }),
        ev(s.pickup, 'LOADED', { occurredAt: at(-89) }),
      ],
    }).expect(207);
    // event จริงจากคิว: ถึง/ออกซ้ำ + บันทึก + ล่าช้า สลับกัน (ทุกรายการผ่าน service เดิม ล็อกเที่ยวเดียวกัน)
    const types = ['ARRIVE', 'NOTE', 'DELAY', 'ARRIVE'];
    const events = Array.from({ length: 100 }, (_, i) =>
      ev(s.drop, types[i % types.length]!, { occurredAt: at(-80 + i * 0.5), ...NEAR }),
    );
    const t0 = Date.now();
    const r = await sync(s.token, { events }).expect(207);
    const ms = Date.now() - t0;
    console.info(`[P2D-ST2-T03] batch 100 รายการ: ${ms} ms`);
    expect(r.body.results).toHaveLength(100);
    expect(r.body.results.every((x: { status: string }) => x.status === 'applied')).toBe(true);
    // เกณฑ์ < 5 วิ วัดบนฐาน dev ที่ไม่มีงานอื่น (บันทึกใน PR/PROGRESS) — ใน CI ที่เครื่องมีงานขนานกันใช้เพดานกันถดถอยที่หลวมกว่า
    // (เวลาต่อรายการขึ้นกับ projection เดิมของเที่ยว — StopProjectionService) · วัดจริงบนเครื่อง/เซิร์ฟเวอร์ = P2D-ST8-T01
    expect(ms).toBeLessThan(Number(process.env.DRIVER_SYNC_BUDGET_MS ?? 15_000));
  });
});
