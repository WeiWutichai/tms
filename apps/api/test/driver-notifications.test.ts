import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { encodeId, tryDecodeId } from '../src/common/ids';
import { requestContext } from '../src/common/request-context';
import { DbService } from '../src/db/db.service';
import { DeliveryOrderService } from '../src/modules/delivery-orders/delivery-order.service';
import { DriverNotificationsService } from '../src/modules/driver-app/driver-notifications.service';
import { DriverPushDispatcher } from '../src/modules/driver-app/push/driver-push.dispatcher';
import {
  DriverPushSender,
  FcmPushSender,
  MemoryPushSender,
  NoopPushSender,
  parseServiceAccount,
  pushSenderFromEnv,
} from '../src/modules/driver-app/push/push-sender';
import { EntitlementService } from '../src/modules/entitlements/entitlement.service';
import {
  OrderIntakeService,
  type UpsertOrderInput,
} from '../src/modules/orders/order-intake.service';
import { createTenantWithDefaults } from '../src/modules/tenants/bootstrap';
import { addDays, bangkokToday } from '../src/modules/vehicle-documents/expiry';
import { generateKeyPairSync } from 'node:crypto';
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
 * P2D-ST6-T02 M18 ข้อความถึงคนขับ (spec/04 §20 DRV-230/231) + P2D-ST2-T06 push (FCM HTTP v1 · plan/14 §4.1)
 * เกณฑ์ตรวจรับ: ส่งเมื่อผู้จัดรถแก้เวลา stop · token ตายถูกล้าง · ไม่มี token = ไม่ส่ง ไม่ error · payload ไม่มีชื่อ/เบอร์/ที่อยู่ ·
 * isolation ของตารางข้อความ
 */
describe('P2D-ST6-T02 / P2D-ST2-T06 ข้อความถึงคนขับ + push', () => {
  let app: NestExpressApplication;
  const db = platform();
  let tenantId: string;
  let otherId: string;
  let admin: string;
  let other: string;
  let seed = 0;
  let unitTon: string;
  let vt6: string;
  let mem: MemoryPushSender;
  const today = bangkokToday();
  const uuid = (kind: Parameters<typeof tryDecodeId>[0], id: string) => tryDecodeId(kind, id)!;
  const ADDR = { line1: '1 ถ.ทดสอบ', district: 'เมือง', province: 'ชลบุรี', postcode: '20000' };
  const CONTACT_PHONE = '02-300-4100';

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

  beforeAll(async () => {
    await truncateAll();
    app = await bootApp();
    tenantId = (await createTenantWithDefaults(db, { name: 'บริษัท ข้อความ' })).id;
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
  });
  beforeEach(() => {
    mem = new MemoryPushSender();
    app.get(DriverPushSender).use(mem);
  });
  afterAll(async () => {
    await app.close();
    await db.$disconnect();
  });

  const newVehicle = async () =>
    (
      await api(app, admin)
        .post('/v1/vehicles')
        .send({
          plate: `8${++seed % 10}-${String(3000 + seed)}`,
          plateProvince: 'TH-10',
          vehicleTypeId: vt6,
          ownership: 'OWN',
        })
        .expect(201)
    ).body as { id: string; plate: string };
  const newDriver = async (extra: object = {}) => {
    const n = ++seed;
    return (
      await api(app, admin)
        .post('/v1/drivers')
        .send({
          name: `คนขับ ${n}`,
          phone: `087-${String(n).padStart(3, '0')}-${String(n).padStart(4, '0')}`,
          employmentType: 'EMPLOYEE_SALARIED',
          licenceClass: 'T2',
          licenceExpiresOn: '2030-03-31',
          ...extra,
        })
        .expect(201)
    ).body as { id: string; name: string; phone: string };
  };
  const newDo = async () => {
    const customer = uuid(
      'customer',
      (
        await api(app, admin)
          .post('/v1/customers')
          .send({ legalName: `ลูกค้า ${++seed}`, taxId: validTaxId(9500 + seed) })
          .expect(201)
      ).body.id,
    );
    const site = async (name: string, kind: string, extra: object = {}) =>
      uuid(
        'site',
        (
          await api(app, admin)
            .post('/v1/customer-sites')
            .send({ name, kind, address: ADDR, ...extra })
            .expect(201)
        ).body.id,
      );
    const origin = await site(`คลังบางนา ${++seed}`, 'PICKUP');
    const dest = await site(`โรงงานชลบุรี ${++seed}`, 'DROPOFF', {
      contact: { name: 'คุณวิไล', phone: CONTACT_PHONE },
    });
    const input: UpsertOrderInput = {
      source: 'MANUAL',
      customer: { id: customer },
      requestedDate: today,
      stops: [
        { type: 'PICKUP', siteId: origin },
        { type: 'DELIVERY', siteId: dest },
      ],
      lines: [{ description: 'ปูนซีเมนต์', qty: '2', unitId: unitTon, weightKg: '2000' }],
    };
    const { order } = await run(
      () => app.get(OrderIntakeService).upsertOrder(input, app.get(DbService).tx),
      tenantId,
    );
    const [d] = await run(
      () => app.get(DeliveryOrderService).listForOrder(order.id, {}, app.get(DbService).tx),
      tenantId,
    );
    return encodeId('deliveryOrder', d!.id);
  };
  const assignedTrip = async (driver: { id: string }, relief?: { id: string }) => {
    const vehicle = await newVehicle();
    const doId = await newDo();
    const t = (
      await api(app, admin)
        .post('/v1/trips')
        .send({ tripDate: today, deliveryOrderIds: [doId], vehicleId: vehicle.id })
        .expect(201)
    ).body;
    const body = {
      vehicleId: vehicle.id,
      driverId: driver.id,
      ...(relief ? { reliefDriverId: relief.id } : {}),
    };
    let a = await api(app, admin).post(`/v1/trips/${t.id}/assign`).send(body);
    if (a.status === 409 && a.body.code === 'assignment_warnings')
      a = await api(app, admin)
        .post(`/v1/trips/${t.id}/assign`)
        .send({
          ...body,
          ruleKeys: a.body.warnings.map((w: { key: string }) => w.key),
          overrideReason: 'ทดสอบ fixture หลายเที่ยวในวันเดียว',
        });
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    return a.body as { id: string; tripNo: string };
  };
  const tokenOf = async (tid: string, driverPublicId: string) => {
    const r = await driverTokenFor(db, tid, uuid('driver', driverPublicId));
    app.get(EntitlementService).invalidate();
    return r;
  };
  const inbox = async (token: string) =>
    (await api(app, token).get('/v1/driver/notifications').expect(200)).body as {
      data: {
        id: string;
        kind: string;
        tripId: string | null;
        vars: Record<string, unknown>;
        body: string | null;
        readAt: string | null;
      }[];
      unread: number;
    };
  const drain = () => app.get(DriverPushDispatcher).drain();

  it('งานใหม่: จัดคนขับ → ข้อความ NEW_JOB (คนขับหลัก + สำรอง) + push — payload มีแค่ id/ชนิด/tripId ไม่มีชื่อ/เบอร์/ที่อยู่', async () => {
    const me = await newDriver();
    const mate = await newDriver();
    const trip = await assignedTrip(me, mate);
    const tk = await tokenOf(tenantId, me.id);
    // ลงทะเบียน token ของเครื่อง (P2D-ST2-T06)
    const reg = await api(app, tk.token)
      .put('/v1/driver/me/devices/current/push-token')
      .send({ token: 'fcm-token-me-0001' })
      .expect(200);
    expect(reg.body).toEqual({ registered: true, pushEnabled: true });

    const box = await inbox(tk.token);
    expect(box.unread).toBe(1);
    expect(box.data[0]).toMatchObject({
      kind: 'NEW_JOB',
      tripId: trip.id,
      vars: { tripNo: trip.tripNo, from: expect.stringContaining('คลังบางนา') },
      readAt: null,
    });
    expect(box.data[0]!.vars.to).toEqual(expect.stringContaining('โรงงานชลบุรี'));
    expect(box.data[0]!.vars).not.toHaveProperty('sig');
    // คนขับสำรองได้ด้วย (ไม่มี token = ไม่ส่ง ไม่ error)
    const mateRow = await db.driverNotification.findFirst({
      where: { driverId: uuid('driver', mate.id), kind: 'NEW_JOB' },
    });
    expect(mateRow).not.toBeNull();

    expect(await drain()).toBeGreaterThanOrEqual(2);
    expect(mem.sent).toHaveLength(1);
    const msg = mem.sent[0]!;
    expect(msg.token).toBe('fcm-token-me-0001');
    expect(msg.channelId).toBe('jobs'); // งานใหม่เสียงต่าง (DRV-120)
    expect(Object.keys(msg.data).sort()).toEqual(['id', 'kind', 'tripId']);
    expect(msg.data).toMatchObject({ kind: 'NEW_JOB', tripId: trip.id, id: box.data[0]!.id });
    const raw = JSON.stringify(msg);
    for (const pii of [me.name, me.phone, CONTACT_PHONE, 'คุณวิไล', 'ถ.ทดสอบ', 'คลังบางนา'])
      expect(raw).not.toContain(pii);
    const rows = await db.driverNotification.findMany({ where: { tripId: uuid('trip', trip.id) } });
    expect(rows.find((r) => r.driverId === uuid('driver', me.id))!.pushStatus).toBe('SENT');
    expect(rows.find((r) => r.driverId === uuid('driver', mate.id))).toMatchObject({
      pushStatus: 'SKIPPED',
      pushError: 'no_token',
    });
  });

  it('DRV-230: ผู้จัดรถเลื่อนเวลา stop → TRIP_CHANGED (จุด + เวลาใหม่) + push · แผนไม่เปลี่ยน = ไม่ส่งซ้ำ', async () => {
    const me = await newDriver();
    const trip = await assignedTrip(me);
    const tk = await tokenOf(tenantId, me.id);
    await api(app, tk.token)
      .put('/v1/driver/me/devices/current/push-token')
      .send({ token: 'fcm-token-time-0001' })
      .expect(200);
    await drain();
    mem.sent.length = 0;
    const stops = await db.tripStop.findMany({
      where: { tripId: uuid('trip', trip.id), removedAt: null },
      orderBy: { sequence: 'asc' },
      include: { site: true },
    });
    const at = new Date(`${today}T14:00:00+07:00`);
    await db.tripStop.update({ where: { id: stops[1]!.id }, data: { plannedArrival: at } });
    const svc = app.get(DriverNotificationsService);
    await run(() => svc.onTripEvent(app.get(DbService).tx, uuid('trip', trip.id)), tenantId);
    // event ซ้ำโดยแผนไม่เปลี่ยน → ไม่สร้างใหม่
    await run(() => svc.onTripEvent(app.get(DbService).tx, uuid('trip', trip.id)), tenantId);
    const box = await inbox(tk.token);
    const changed = box.data.filter((n) => n.kind === 'TRIP_CHANGED');
    expect(changed).toHaveLength(1);
    expect(changed[0]!.vars).toMatchObject({
      tripNo: trip.tripNo,
      change: 'time',
      stop: stops[1]!.site.name,
      at: at.toISOString(),
    });
    await drain();
    expect(mem.sent.map((m) => m.data.kind)).toEqual(['TRIP_CHANGED']);
  });

  it('token ตาย (UNREGISTERED) → ล้าง push_token ของเครื่อง · ล้มชั่วคราว → ลองใหม่ตามรอบ', async () => {
    const me = await newDriver();
    const tk = await tokenOf(tenantId, me.id);
    await api(app, tk.token)
      .put('/v1/driver/me/devices/current/push-token')
      .send({ token: 'fcm-token-dead-0001' })
      .expect(200);
    mem.results.set('fcm-token-dead-0001', { kind: 'invalid_token', error: 'UNREGISTERED' });
    const trip = await assignedTrip(me);
    await drain();
    const dev = await db.driverDevice.findUnique({ where: { id: tk.deviceId } });
    expect(dev!.pushToken).toBeNull();
    const row = await db.driverNotification.findFirst({
      where: { tripId: uuid('trip', trip.id), driverId: uuid('driver', me.id) },
    });
    expect(row).toMatchObject({ pushStatus: 'FAILED', pushError: 'UNREGISTERED' });

    // ล้มชั่วคราว → QUEUED + run_at ถัดไป
    await api(app, tk.token)
      .put('/v1/driver/me/devices/current/push-token')
      .send({ token: 'fcm-token-flaky-0001' })
      .expect(200);
    mem.results.set('fcm-token-flaky-0001', { kind: 'transient', error: '503 UNAVAILABLE' });
    const trip2 = await assignedTrip(me);
    await drain();
    const r2 = await db.driverNotification.findFirst({
      where: { tripId: uuid('trip', trip2.id), driverId: uuid('driver', me.id) },
    });
    expect(r2).toMatchObject({ pushStatus: 'QUEUED', pushAttempts: 1 });
    expect(r2!.pushRunAt!.getTime()).toBeGreaterThan(Date.now() + 20_000);
  });

  it('ไม่ได้ตั้ง FCM (NoopPushSender) → SKIPPED ไม่ error · pushEnabled false', async () => {
    app.get(DriverPushSender).use(new NoopPushSender());
    const me = await newDriver();
    const tk = await tokenOf(tenantId, me.id);
    const reg = await api(app, tk.token)
      .put('/v1/driver/me/devices/current/push-token')
      .send({ token: 'fcm-token-noop-0001' })
      .expect(200);
    expect(reg.body).toEqual({ registered: true, pushEnabled: false });
    const trip = await assignedTrip(me);
    await drain();
    expect(
      await db.driverNotification.findFirst({ where: { tripId: uuid('trip', trip.id) } }),
    ).toMatchObject({ pushStatus: 'SKIPPED', pushError: 'push_not_configured' });
    // null = เลิกรับ · token เดียวกันบนเครื่องอื่นถูกย้าย (login ใหม่บนเครื่องเดิม)
    const tk2 = await tokenOf(tenantId, me.id);
    await api(app, tk2.token)
      .put('/v1/driver/me/devices/current/push-token')
      .send({ token: 'fcm-token-noop-0001' })
      .expect(200);
    expect(
      (await db.driverDevice.findUnique({ where: { id: tk.deviceId } }))!.pushToken,
    ).toBeNull();
    await api(app, tk2.token)
      .put('/v1/driver/me/devices/current/push-token')
      .send({ token: null })
      .expect(200);
    expect(
      (await db.driverDevice.findUnique({ where: { id: tk2.deviceId } }))!.pushToken,
    ).toBeNull();
    await api(app, tk2.token)
      .put('/v1/driver/me/devices/current/push-token')
      .send({ token: 'short' })
      .expect(422);
  });

  it('ผู้จัดรถส่งข้อความ → คนขับเห็น · สถานะ ส่งแล้ว → ถึงเครื่อง → อ่านแล้ว (DRV-231) · ยกเลิกเที่ยว → TRIP_CANCELLED', async () => {
    const me = await newDriver();
    const trip = await assignedTrip(me);
    const tk = await tokenOf(tenantId, me.id);
    const sent = await api(app, admin)
      .post(`/v1/trips/${trip.id}/driver-messages`)
      .send({ text: '  โทรหาลูกค้าก่อนถึง 30 นาที  ' })
      .expect(201);
    expect(sent.body.data).toEqual([
      expect.objectContaining({
        kind: 'MESSAGE',
        driverId: me.id,
        body: 'โทรหาลูกค้าก่อนถึง 30 นาที',
        status: 'sent',
        automatic: false,
      }),
    ]);
    await api(app, admin)
      .post(`/v1/trips/${trip.id}/driver-messages`)
      .send({ text: '' })
      .expect(422);
    const box = await inbox(tk.token);
    const msg = box.data.find((n) => n.kind === 'MESSAGE')!;
    expect(msg.body).toBe('โทรหาลูกค้าก่อนถึง 30 นาที');
    const st = async () =>
      (
        (await api(app, admin).get(`/v1/trips/${trip.id}/driver-messages`).expect(200)).body
          .data as { id: string; status: string; automatic: boolean }[]
      ).find((m) => m.id === msg.id)!;
    expect((await st()).status).toBe('delivered');
    const deliveredAt = (await db.driverNotification.findUnique({
      where: { id: uuid('driverNotification', msg.id) },
    }))!.deliveredAt!;
    const read = await api(app, tk.token)
      .post('/v1/driver/notifications/read')
      .send({ ids: [msg.id] })
      .expect(200);
    expect(read.body.unread).toBe(box.unread - 1);
    expect((await st()).status).toBe('read');
    // อ่านแล้วไม่ทับเวลาที่ถึงเครื่อง (DRV-231)
    expect(
      (await db.driverNotification.findUnique({
        where: { id: uuid('driverNotification', msg.id) },
      }))!.deliveredAt,
    ).toEqual(deliveredAt);
    // อ่านทั้งหมด
    expect(
      (await api(app, tk.token).post('/v1/driver/notifications/read').send({}).expect(200)).body,
    ).toEqual({ unread: 0 });

    await api(app, admin)
      .post(`/v1/trips/${trip.id}/cancel`)
      .send({ reason: 'ลูกค้ายกเลิกคำสั่งซื้อ' })
      .expect(200);
    const after = await inbox(tk.token);
    expect(after.data[0]).toMatchObject({
      kind: 'TRIP_CANCELLED',
      tripId: trip.id,
      vars: { tripNo: trip.tripNo, removed: false },
    });
    // เที่ยวยกเลิกแล้ว → ส่งข้อความไม่ได้
    await api(app, admin)
      .post(`/v1/trips/${trip.id}/driver-messages`)
      .send({ text: 'ทดสอบ' })
      .expect(409);
  });

  it('ใบขับขี่เหลือ ≤ 30 วัน → DOC_EXPIRING ครั้งเดียว (ไม่ push) · /driver/me สรุปเดือน + เลขใบขับขี่ปิดบางส่วน + unread', async () => {
    const me = await newDriver({
      licenceExpiresOn: addDays(today, 25),
      licenceNo: '59004127',
    });
    const tk = await tokenOf(tenantId, me.id);
    await inbox(tk.token);
    const box = await inbox(tk.token);
    const docs = box.data.filter((n) => n.kind === 'DOC_EXPIRING');
    expect(docs).toHaveLength(1);
    expect(docs[0]!.vars).toEqual({ expiresOn: addDays(today, 25) });
    expect(
      (await db.driverNotification.findFirst({
        where: { kind: 'DOC_EXPIRING', driverId: uuid('driver', me.id) },
      }))!.pushStatus,
    ).toBe('NONE');

    const meRes = (await api(app, tk.token).get('/v1/driver/me').expect(200)).body;
    expect(meRes.licenceNoMasked).toBe('••••4127');
    expect(meRes.unreadNotifications).toBe(1);
    expect(meRes.month).toEqual({
      month: today.slice(0, 7),
      trips: 0,
      km: '0.0',
      stopsDone: 0,
      stopsFailed: 0,
    });
    // เที่ยวจบในเดือนนี้นับ (ระยะจริง ไม่มี = ตามแผน)
    const trip = await assignedTrip(me);
    await db.trip.update({
      where: { id: uuid('trip', trip.id) },
      data: { status: 'COMPLETED', completedAt: new Date(), plannedDistanceKm: '120.5' },
    });
    const ss = await db.tripStop.findMany({ where: { tripId: uuid('trip', trip.id) } });
    await db.tripStop.update({ where: { id: ss[0]!.id }, data: { status: 'COMPLETED' } });
    await db.tripStop.update({ where: { id: ss[1]!.id }, data: { status: 'FAILED' } });
    expect((await api(app, tk.token).get('/v1/driver/me').expect(200)).body.month).toMatchObject({
      trips: 1,
      km: '120.5',
      stopsDone: 1,
      stopsFailed: 1,
    });
  });

  it('เปลี่ยนคนขับ (reassign) → คนเก่าได้ TRIP_CANCELLED (ถูกถอน) · คนใหม่ได้ NEW_JOB', async () => {
    const a = await newDriver();
    const b = await newDriver();
    const trip = await assignedTrip(a);
    const row = await db.trip.findUnique({ where: { id: uuid('trip', trip.id) } });
    const body = { vehicleId: encodeId('vehicle', row!.vehicleId!), driverId: b.id };
    let r = await api(app, admin).post(`/v1/trips/${trip.id}/assign`).send(body);
    if (r.status === 409 && r.body.code === 'assignment_warnings')
      r = await api(app, admin)
        .post(`/v1/trips/${trip.id}/assign`)
        .send({
          ...body,
          ruleKeys: r.body.warnings.map((w: { key: string }) => w.key),
          overrideReason: 'ทดสอบเปลี่ยนคนขับของเที่ยว',
        });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const of = (d: { id: string }) =>
      db.driverNotification.findMany({
        where: { tripId: uuid('trip', trip.id), driverId: uuid('driver', d.id) },
        orderBy: [{ createdAt: 'asc' }, { seq: 'asc' }],
      });
    expect((await of(a)).map((n) => [n.kind, (n.vars as { removed?: boolean }).removed])).toEqual([
      ['NEW_JOB', undefined],
      ['TRIP_CANCELLED', true],
    ]);
    expect((await of(b)).map((n) => n.kind)).toEqual(['NEW_JOB']);
  });

  it('เครื่องถูกเพิกถอน (ล้าง push_token) / หมดอายุ → ไม่ได้ push (SKIPPED no_token)', async () => {
    const me = await newDriver();
    const tk = await tokenOf(tenantId, me.id);
    await api(app, tk.token)
      .put('/v1/driver/me/devices/current/push-token')
      .send({ token: 'fcm-token-revoked-0001' })
      .expect(200);
    await api(app, admin)
      .delete(`/v1/drivers/${me.id}/devices/${encodeId('driverDevice', tk.deviceId)}`)
      .send({ reason: 'เครื่องหายระหว่างทาง ทดสอบ' })
      .expect(204);
    expect(
      (await db.driverDevice.findUnique({ where: { id: tk.deviceId } }))!.pushToken,
    ).toBeNull();
    // เครื่องหมดอายุ (มี token ค้าง) → ไม่ส่ง
    const tk2 = await tokenOf(tenantId, me.id);
    await db.driverDevice.update({
      where: { id: tk2.deviceId },
      data: { pushToken: 'fcm-token-expired-0001', trustedUntil: new Date(Date.now() - 60_000) },
    });
    const trip = await assignedTrip(me);
    await drain();
    expect(mem.sent).toEqual([]);
    expect(
      await db.driverNotification.findFirst({ where: { tripId: uuid('trip', trip.id) } }),
    ).toMatchObject({ pushStatus: 'SKIPPED', pushError: 'no_token' });
  });

  it('review 12 ธ.ค. L3: ผลของรอบที่ lease หมดแล้วถูกหยิบซ้ำ เขียนทับไม่ได้ · sandbox ไม่ส่ง push (SKIPPED sandbox_suppressed)', async () => {
    const me = await newDriver();
    const tk = await tokenOf(tenantId, me.id);
    await api(app, tk.token)
      .put('/v1/driver/me/devices/current/push-token')
      .send({ token: 'fcm-token-slow-0001' })
      .expect(200);
    const trip = await assignedTrip(me);
    const where = { tripId: uuid('trip', trip.id), driverId: uuid('driver', me.id) };
    // ตัวส่งช้า: ระหว่างรอ FCM lease หมดและ worker อีกตัวหยิบซ้ำ (ครั้งที่ 2) — ผล "ส่งแล้ว" ของรอบแรกมาทีหลัง
    app.get(DriverPushSender).use({
      name: 'slow',
      enabled: true,
      send: async () => {
        await db.driverNotification.updateMany({
          where: { ...where, pushStatus: 'SENDING' },
          data: { pushAttempts: { increment: 1 } },
        });
        return { kind: 'ok', id: 'late' };
      },
    });
    try {
      await drain();
    } finally {
      app.get(DriverPushSender).use(mem);
    }
    const row = await db.driverNotification.findFirstOrThrow({ where });
    expect(row).toMatchObject({ pushStatus: 'SENDING', pushAttempts: 2, pushedAt: null });
    await db.driverNotification.update({
      where: { id: row.id },
      data: { pushStatus: 'SENT', pushLockedUntil: null },
    });

    // sandbox: ไม่ส่งออกไปหาเครื่องจริง (เหมือนอีเมล/LINE/SMS — ST7-T09)
    const sandbox = await db.tenant.create({
      data: { name: 'sandbox push', mode: 'test', liveTenantId: tenantId },
    });
    const n = await db.driverNotification.create({
      data: {
        tenantId: sandbox.id,
        driverId: uuid('driver', me.id),
        kind: 'MESSAGE',
        body: 'ทดสอบ',
        pushStatus: 'QUEUED',
        pushRunAt: new Date(Date.now() - 1000),
      },
    });
    const sentBefore = mem.sent.length;
    await drain();
    expect(await db.driverNotification.findUniqueOrThrow({ where: { id: n.id } })).toMatchObject({
      pushStatus: 'SKIPPED',
      pushError: 'sandbox_suppressed',
    });
    expect(mem.sent.length).toBe(sentBefore);
    await db.driverNotification.delete({ where: { id: n.id } });
  });

  it('แยกข้อมูล: คนขับ/ผู้ใช้ของบริษัทอื่นไม่เห็นข้อความ · คนขับคนอื่นในบริษัทเดียวกันไม่เห็น/อ่านแทนไม่ได้', async () => {
    const me = await newDriver();
    const trip = await assignedTrip(me);
    const tk = await tokenOf(tenantId, me.id);
    const mine = await inbox(tk.token);
    expect(mine.data.length).toBeGreaterThan(0);

    const peer = await newDriver();
    const peerTk = await tokenOf(tenantId, peer.id);
    expect((await inbox(peerTk.token)).data.map((n) => n.tripId)).not.toContain(trip.id);
    await api(app, peerTk.token)
      .post('/v1/driver/notifications/read')
      .send({ ids: mine.data.map((n) => n.id) })
      .expect(200);
    expect((await inbox(tk.token)).unread).toBe(mine.unread);

    const b = (
      await api(app, other)
        .post('/v1/drivers')
        .send({
          name: 'คนขับ B',
          phone: '089-555-0101',
          employmentType: 'EMPLOYEE_SALARIED',
          licenceClass: 'T2',
          licenceExpiresOn: '2030-03-31',
        })
        .expect(201)
    ).body as { id: string };
    const bTk = await tokenOf(otherId, b.id);
    expect((await inbox(bTk.token)).data).toEqual([]);
    await api(app, bTk.token)
      .post('/v1/driver/notifications/read')
      .send({ ids: mine.data.map((n) => n.id) })
      .expect(200);
    expect((await inbox(tk.token)).unread).toBe(mine.unread);
    await api(app, other).get(`/v1/trips/${trip.id}/driver-messages`).expect(404);
    await api(app, other)
      .post(`/v1/trips/${trip.id}/driver-messages`)
      .send({ text: 'ข้ามบริษัท' })
      .expect(404);
    // RLS: role แอปของ B มองไม่เห็นแถวของ A และลบไม่ได้
    const visible = await app
      .get(DbService)
      .withTenant(otherId, (tx) => tx.driverNotification.count());
    expect(visible).toBe(0);
    // เว็บเรียก route ของคนขับไม่ได้ (token ผู้ใช้)
    await api(app, admin).get('/v1/driver/notifications').expect(403);
  });
});

describe('P2D-ST2-T06 PushSender', () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const SA = { project_id: 'tms-test', client_email: 'push@tms-test.iam', private_key: pem };

  it('เลือกตัวส่งจาก env: ไม่ตั้ง = none · test = memory · fcm ต้องมี service account · base64 ได้', () => {
    expect(pushSenderFromEnv({ NODE_ENV: 'production' }).name).toBe('none');
    expect(pushSenderFromEnv({ NODE_ENV: 'test' }).name).toBe('memory');
    expect(() => pushSenderFromEnv({ PUSH_PROVIDER: 'fcm' })).toThrow();
    expect(() => pushSenderFromEnv({ PUSH_PROVIDER: 'apns' })).toThrow();
    const b64 = Buffer.from(JSON.stringify(SA)).toString('base64');
    expect(pushSenderFromEnv({ FCM_SERVICE_ACCOUNT_JSON: b64 }).name).toBe('fcm');
    expect(parseServiceAccount(JSON.stringify(SA)).project_id).toBe('tms-test');
    expect(() => parseServiceAccount('{}')).toThrow();
  });

  it('FCM HTTP v1: OAuth JWT (cache) → messages:send · 404 UNREGISTERED = token ตาย · 503 = ลองใหม่', async () => {
    const calls: { url: string; body: string }[] = [];
    const replies = [200, 404, 503];
    const http = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: String(init.body) });
      if (url.includes('oauth2'))
        return new Response(JSON.stringify({ access_token: 'at-1', expires_in: 3600 }));
      const st = replies.shift()!;
      if (st === 200) return new Response(JSON.stringify({ name: 'projects/x/messages/1' }));
      return new Response(
        JSON.stringify({
          error: {
            status: st === 404 ? 'NOT_FOUND' : 'UNAVAILABLE',
            details: st === 404 ? [{ errorCode: 'UNREGISTERED' }] : [],
          },
        }),
        { status: st },
      );
    }) as unknown as typeof fetch;
    const s = new FcmPushSender(SA, http);
    const m = {
      token: 'tok',
      data: { id: 'dmsg_1', kind: 'MESSAGE' },
      title: 'ข้อความจากฝ่ายจัดรถ',
      body: 'แตะเพื่ออ่านข้อความ',
      channelId: 'messages' as const,
    };
    expect(await s.send(m)).toEqual({ kind: 'ok', id: 'projects/x/messages/1' });
    expect(await s.send(m)).toEqual({ kind: 'invalid_token', error: 'UNREGISTERED' });
    expect((await s.send(m)).kind).toBe('transient');
    expect(calls.filter((c) => c.url.includes('oauth2'))).toHaveLength(1);
    const send = calls.find((c) => c.url.includes('messages:send'))!;
    expect(send.url).toBe('https://fcm.googleapis.com/v1/projects/tms-test/messages:send');
    const j = JSON.parse(send.body);
    expect(j.message).toMatchObject({ token: 'tok', data: m.data, android: { priority: 'high' } });
    const jwt = new URLSearchParams(calls[0]!.body).get('assertion')!;
    const claims = JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString());
    expect(claims).toMatchObject({
      iss: SA.client_email,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
    });
  });
});
