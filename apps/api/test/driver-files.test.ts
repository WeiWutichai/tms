import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodeId, tryDecodeId } from '../src/common/ids';
import { requestContext } from '../src/common/request-context';
import { DbService } from '../src/db/db.service';
import { DeliveryOrderService } from '../src/modules/delivery-orders/delivery-order.service';
import { EntitlementService } from '../src/modules/entitlements/entitlement.service';
import {
  OrderIntakeService,
  type UpsertOrderInput,
} from '../src/modules/orders/order-intake.service';
import { attachmentsOverdue } from '../src/modules/driver-app/driver-files';
import {
  ActiveDriverMeter,
  DRIVER_QUEUE_GRACE_MS,
} from '../src/modules/driver-app/active-driver-meter';
import { bangkokPeriod } from '../src/modules/usage/active-vehicles';
import { Clock } from '../src/common/clock';
import { signDocumentUrl } from '../src/modules/documents/signed-url';
import {
  APP_FILES_REASON,
  StopProjectionService,
} from '../src/modules/stops/stop-projection.service';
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
 * P2D-ST2-T04 ไฟล์จากแอปคนขับ (docs/01 §3.9 `attachments_pending`, §5.5 `POST /documents` scope driver · docs/04 E2.2 รูปภาพ)
 * เกณฑ์ตรวจรับ (plan/14): อัปโหลดซ้ำ = 1 ไฟล์ · เกินขนาด/ผิด MIME 422 · event ก่อนไฟล์ → POD PARTIAL → ไฟล์ครบ → COMPLETE
 * · คนขับอัปโหลดให้ stop ของคนอื่นไม่ได้ (404)
 */
describe('P2D-ST2-T04 ไฟล์จากแอปคนขับ', () => {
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
  const SITE = { lat: 13.4291, lng: 101.0198 };
  const MB = 1024 * 1024;
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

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
    tenantId = (await createTenantWithDefaults(db, { name: 'บริษัท ไฟล์แอป' })).id;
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
  const rowOf = (cid: string) =>
    db.stopEvent.findFirstOrThrow({ where: { tenantId, clientEventId: cid } });
  const path = (url: string) => new URL(url).pathname + new URL(url).search;
  const reserve = (token: string, body: object) => api(app, token).post('/v1/documents').send(body);
  const put = (url: string, data: Buffer) =>
    request(app.getHttpServer())
      .put(path(url))
      .set('Content-Type', 'application/octet-stream')
      .send(data);
  /** จอง + อัปโหลดไฟล์ของคนขับ (idempotent ด้วย clientDocumentId) */
  const upload = async (
    token: string,
    o: { cid?: string; kind?: string; data?: Buffer; mime?: string; clientEventId?: string },
  ) => {
    const data = o.data ?? JPEG;
    const r = await reserve(token, {
      clientDocumentId: o.cid ?? randomUUID(),
      kind: o.kind ?? 'POD_PHOTO',
      mime: o.mime ?? 'image/jpeg',
      bytes: data.length,
      ...(o.clientEventId ? { clientEventId: o.clientEventId } : {}),
    }).expect(201);
    await put(r.body.uploadUrl, data).expect(200);
    return r.body.id as string;
  };
  const podOf = (doUuid: string) =>
    db.deliveryOrderPod.findMany({
      where: { deliveryOrderId: doUuid },
      orderBy: { version: 'asc' },
    });
  const doOf = (doUuid: string) => db.deliveryOrder.findUniqueOrThrow({ where: { id: doUuid } });
  /** ถึงจุดรับ → ขึ้นของ → ถึงจุดส่ง */
  const toDrop = (s: { pickup: string; drop: string }) => [
    ev(s.pickup, 'ARRIVE', { occurredAt: at(-60) }),
    ev(s.pickup, 'LOADED', { occurredAt: at(-55) }),
    ev(s.drop, 'ARRIVE', { occurredAt: at(-20) }),
  ];

  it('POST /v1/documents ด้วย token คนขับ: จองซ้ำ = 1 ไฟล์ (ผลเดิม) · อัปโหลดซ้ำ 409 · EXIF เก็บใน metadata · ไฟล์ไม่ถูกแก้', async () => {
    const s = await setup();
    const cid = randomUUID();
    const body = {
      clientDocumentId: cid,
      kind: 'ISSUE_PHOTO',
      mime: 'image/jpeg',
      bytes: JPEG.length,
      filename: 'pod.jpg',
      exif: { takenAt: '2026-12-01T09:14:05+07:00', lat: 13.4291, lng: 101.0198 },
    };
    const r1 = await reserve(s.token, body).expect(201);
    expect(r1.body).toMatchObject({ status: 'pending', kind: 'ISSUE_PHOTO' });
    expect(r1.body.uploadUrl).toBeTruthy();
    // ต่อได้เมื่อหลุด: จองซ้ำ = แถวเดิม + URL ใหม่
    const r2 = await reserve(s.token, body).expect(201);
    expect(r2.body.id).toBe(r1.body.id);
    await put(r2.body.uploadUrl, JPEG).expect(200);
    expect((await put(r1.body.uploadUrl, JPEG)).status).toBe(409);
    const r3 = await reserve(s.token, body).expect(201);
    expect(r3.body).toMatchObject({ id: r1.body.id, status: 'ready' });
    expect(await db.storedDocument.count({ where: { tenantId, clientDocumentId: cid } })).toBe(1);
    const row = await db.storedDocument.findFirstOrThrow({ where: { clientDocumentId: cid } });
    expect(row).toMatchObject({
      createdBy: `driver:${uuid('driver', s.driver.id)}`,
      metadata: {
        source: 'APP',
        exif: { takenAt: '2026-12-01T09:14:05+07:00', lat: 13.4291, lng: 101.0198 },
      },
      sizeBytes: JPEG.length,
    });
    // ข้อมูลเดิมแต่คนละคนขับ → 409 (ไม่ให้ URL อัปโหลดของคนอื่น)
    const s2 = await setup();
    await reserve(s2.token, body).expect(409);
    // token คนขับใช้ได้เฉพาะ POST /documents — อ่าน/ดาวน์โหลดผ่าน /documents/{id} ไม่ได้
    await api(app, s.token).get(`/v1/documents/${r1.body.id}`).expect(403);
    // ผู้ใช้เว็บยังจองได้ตามเดิม (ไม่บังคับ clientDocumentId / เพดาน 10 MB) · exif/clientEventId ไม่มีผล
    const staff = await reserve(admin, {
      kind: 'POD_PHOTO',
      mime: 'image/jpeg',
      bytes: 5 * 1024 * 1024,
      clientEventId: randomUUID(),
      exif: { lat: 1, lng: 2 },
    }).expect(201);
    expect(
      (
        await db.storedDocument.findUniqueOrThrow({
          where: { id: uuid('document', staff.body.id) },
        })
      ).metadata,
    ).toBeNull();
    // จองซ้ำพร้อมกันด้วย clientDocumentId เดียวกัน = แถวเดียว (ไม่ชน unique)
    const same = { ...body, clientDocumentId: randomUUID() };
    const both = await Promise.all([reserve(s.token, same), reserve(s.token, same)]);
    expect(both.map((r) => r.status)).toEqual([201, 201]);
    expect(both[0]!.body.id).toBe(both[1]!.body.id);
    // หลักฐานส่ง (รูป/ลายเซ็น) ต้องบอก clientEventId
    const noEvent = { ...body, clientDocumentId: randomUUID(), kind: 'POD_PHOTO' };
    expect((await reserve(s.token, noEvent).expect(422)).body.errors[0]).toMatchObject({
      field: 'clientEventId',
      code: 'required',
    });
  }, 120_000);

  it('ข้อจำกัดของแอป: ชนิด/MIME/ขนาด (≤ 1 MB รูป POD · ≤ 2 MB ใบเสร็จ) → 422 · ตรวจ MIME จริงตอนอัปโหลด', async () => {
    const s = await setup();
    const base = { mime: 'image/jpeg', bytes: 1000 };
    const code = async (b: object) => {
      const r = await reserve(s.token, { clientDocumentId: randomUUID(), ...b }).expect(422);
      return r.body.errors[0] as { field: string; code: string };
    };
    expect(await code({ ...base, kind: 'LOGO' })).toMatchObject({ code: 'kind_not_allowed' });
    expect(await code({ ...base, kind: 'SIGNATURE' })).toMatchObject({ code: 'kind_not_allowed' });
    expect(await code({ ...base, kind: 'INVOICE' })).toMatchObject({ field: 'kind' });
    expect(await code({ kind: 'POD_PHOTO', mime: 'application/pdf', bytes: 1000 })).toMatchObject({
      code: 'mime_not_allowed',
    });
    expect(await code({ kind: 'POD_PHOTO', mime: 'image/jpeg', bytes: MB + 1 })).toMatchObject({
      field: 'bytes',
      code: 'file_too_large',
    });
    expect(await code({ kind: 'ODOMETER_PHOTO', mime: 'image/jpeg', bytes: MB + 1 })).toMatchObject(
      { code: 'file_too_large' },
    );
    expect(await code({ kind: 'RECEIPT', mime: 'image/jpeg', bytes: 2 * MB + 1 })).toMatchObject({
      code: 'file_too_large',
    });
    await reserve(s.token, {
      clientDocumentId: randomUUID(),
      kind: 'RECEIPT',
      mime: 'image/jpeg',
      bytes: 2 * MB,
    }).expect(201);
    const atMax = await reserve(s.token, {
      clientDocumentId: randomUUID(),
      kind: 'ISSUE_PHOTO',
      ...base,
      bytes: MB,
    }).expect(201);
    // เนื้อไฟล์ใหญ่เกิน 1 MB จริง → 422
    const big = Buffer.concat([JPEG, Buffer.alloc(MB, 0x20)]);
    expect((await put(atMax.body.uploadUrl, big).expect(422)).body.errors[0].code).toBe(
      'file_too_large',
    );
    // ต้องมี clientDocumentId แบบ UUID
    expect(
      (await reserve(s.token, { kind: 'POD_PHOTO', ...base }).expect(422)).body.errors[0],
    ).toMatchObject({ field: 'clientDocumentId', code: 'required' });
    expect(
      (
        await reserve(s.token, {
          kind: 'POD_PHOTO',
          ...base,
          clientDocumentId: 'abc-12345678',
        }).expect(422)
      ).body.errors[0],
    ).toMatchObject({ field: 'clientDocumentId' });
    // เนื้อไฟล์ไม่ตรงชนิดที่ประกาศ / ใหญ่กว่าที่จอง → 422
    const r = await reserve(s.token, {
      clientDocumentId: randomUUID(),
      kind: 'DVIR_PHOTO',
      mime: 'image/jpeg',
      bytes: PNG.length,
    }).expect(201);
    expect((await put(r.body.uploadUrl, PNG).expect(422)).body.errors[0].code).toBe(
      'mime_mismatch',
    );
    const small = await reserve(s.token, {
      clientDocumentId: randomUUID(),
      kind: 'ISSUE_PHOTO',
      mime: 'image/jpeg',
      bytes: 4,
    }).expect(201);
    expect((await put(small.body.uploadUrl, JPEG).expect(422)).body.errors[0].code).toBe(
      'file_too_large',
    );
    // รูป PNG ได้
    await upload(s.token, { kind: 'DVIR_PHOTO', mime: 'image/png', data: PNG });
  });

  it('clientEventId ของไฟล์: event ของตนเองเท่านั้น — คนขับอื่น/บริษัทอื่น/ยังไม่มี event = 404', async () => {
    const s = await setup();
    const arrive = ev(s.drop, 'ARRIVE', { occurredAt: at(-5) });
    await sync(s.token, { events: [...toDrop(s).slice(0, 2), arrive] }).expect(207);
    const ok = await upload(s.token, { clientEventId: arrive.clientEventId });
    const row = await db.storedDocument.findUniqueOrThrow({ where: { id: uuid('document', ok) } });
    expect(row.metadata).toMatchObject({ clientEventId: arrive.clientEventId });
    const s2 = await setup();
    const body = (clientEventId: string) => ({
      clientDocumentId: randomUUID(),
      kind: 'POD_PHOTO',
      mime: 'image/jpeg',
      bytes: JPEG.length,
      clientEventId,
    });
    await reserve(s2.token, body(arrive.clientEventId)).expect(404);
    await reserve(s.token, body(randomUUID())).expect(404);
    // บริษัทอื่น (RLS) — event ของบริษัท A มองไม่เห็น
    const ov = await newVehicle(other);
    const od = await newDriver(other);
    await dispatched({ vehicle: ov, driver: od, tid: otherId, token: other });
    const { token: otherDriver } = await tokenOf(otherId, od.id);
    await reserve(otherDriver, body(arrive.clientEventId)).expect(404);
    expect(await db.storedDocument.count({ where: { tenantId: otherId } })).toBe(0);
  });

  it('เกณฑ์ตรวจรับ: event ก่อนไฟล์ → POD PARTIAL (WAITING) → ไฟล์ครบ → COMPLETE (APPLIED) · attachments_pending นับลง', async () => {
    const s = await setup();
    const photoCid = randomUUID();
    const sigCid = randomUUID();
    const close = ev(s.drop, 'COMPLETE', {
      outcome: 'DELIVERED',
      occurredAt: at(-10),
      attachmentsPending: 2,
      pods: [
        {
          deliveryOrderId: s.do.id,
          photoDocumentIds: [photoCid],
          signatureDocumentId: sigCid,
          receiverName: 'สมศรี',
        },
      ],
    });
    const r = await sync(s.token, { events: [...toDrop(s), close] }).expect(207);
    expect(r.body.results[3]).toMatchObject({
      status: 'applied',
      podsState: 'WAITING',
      pods: [{ deliveryOrderId: s.do.id, podStatus: 'PARTIAL', doStatus: 'POD_PENDING' }],
    });
    expect(await rowOf(close.clientEventId)).toMatchObject({
      attachmentsPending: 2,
      podsState: 'WAITING',
    });
    expect(await podOf(s.do.uuid)).toHaveLength(1);
    // หน้าเว็บของผู้จัดรถเห็นไฟล์ที่รอ
    const view = await api(app, admin).get(`/v1/stops/${s.drop}/events`).expect(200);
    const evDto = view.body.data.find(
      (e: { clientEventId: string }) => e.clientEventId === close.clientEventId,
    );
    expect(evDto).toMatchObject({
      attachmentsPending: 2,
      attachmentsOverdue: false,
      podsState: 'WAITING',
    });

    // ไฟล์แรกมา → ยังรออีก 1 (ยังไม่บันทึกฉบับใหม่)
    await upload(s.token, { cid: photoCid, clientEventId: close.clientEventId });
    expect(await rowOf(close.clientEventId)).toMatchObject({
      attachmentsPending: 1,
      podsState: 'WAITING',
    });
    expect(await podOf(s.do.uuid)).toHaveLength(1);
    // ไฟล์สุดท้ายมา → ฉบับใหม่ที่มีไฟล์ครบ → COMPLETE · DO รอวางบิล
    await upload(s.token, {
      cid: sigCid,
      kind: 'POD_SIGNATURE',
      mime: 'image/png',
      data: PNG,
      clientEventId: close.clientEventId,
    });
    expect(await rowOf(close.clientEventId)).toMatchObject({
      attachmentsPending: 0,
      podsState: 'APPLIED',
    });
    const versions = await podOf(s.do.uuid);
    expect(versions).toHaveLength(2);
    const photo = await db.storedDocument.findFirstOrThrow({
      where: { clientDocumentId: photoCid },
    });
    const sig = await db.storedDocument.findFirstOrThrow({ where: { clientDocumentId: sigCid } });
    expect(versions[1]).toMatchObject({
      version: 2,
      source: 'APP',
      podStatus: 'COMPLETE',
      createdBy: `driver:${uuid('driver', s.driver.id)}`,
      photoDocumentIds: [photo.id],
      signatureDocumentId: sig.id,
      receiverName: 'สมศรี',
      reason: APP_FILES_REASON,
    });
    expect(await doOf(s.do.uuid)).toMatchObject({ status: 'UNBILLED' });
    // ไฟล์ผูกกับ DO แล้ว · audit ฉบับแก้ (ผู้กระทำ = คนขับ)
    expect(photo).toMatchObject({ entityType: 'delivery_order', entityId: s.do.uuid });
    expect(
      await db.auditLog.findFirst({
        where: { tenantId, action: 'pod.amended', entityId: s.do.uuid },
      }),
    ).toMatchObject({ actorId: `driver:${uuid('driver', s.driver.id)}` });
    // ส่ง event ซ้ำ = ผลปัจจุบัน
    const dup = await sync(s.token, { events: [close] }).expect(207);
    expect(dup.body.results[0]).toMatchObject({
      status: 'duplicate',
      podsState: 'APPLIED',
      pods: [{ podStatus: 'COMPLETE', doStatus: 'UNBILLED' }],
    });
    // อัปโหลดซ้ำ (แอปส่งซ้ำหลังหลุด) = ไฟล์เดิม ไม่มีฉบับใหม่
    const again = await reserve(s.token, {
      clientDocumentId: photoCid,
      kind: 'POD_PHOTO',
      mime: 'image/jpeg',
      bytes: JPEG.length,
      clientEventId: close.clientEventId,
    }).expect(201);
    expect(again.body).toMatchObject({ id: encodeId('document', photo.id), status: 'ready' });
    expect(await podOf(s.do.uuid)).toHaveLength(2);
  });

  it('ไฟล์มาก่อนการปิดงานมีผล: ปิดงานขัดลำดับ (PENDING) → ไฟล์มา (นับลง) → event ครบลำดับ → บันทึกครั้งเดียว COMPLETE', async () => {
    const s = await setup();
    const photoCid = randomUUID();
    const sigCid = randomUUID();
    const [a1, l1, a2] = toDrop(s);
    await sync(s.token, { events: [a1, l1] }).expect(207);
    const close = ev(s.drop, 'COMPLETE', {
      outcome: 'DELIVERED',
      occurredAt: at(-10),
      pods: [
        { deliveryOrderId: s.do.id, photoDocumentIds: [photoCid], signatureDocumentId: sigCid },
      ],
    });
    const r = await sync(s.token, { events: [close] }).expect(207);
    expect(r.body.results[0]).toMatchObject({ status: 'conflict', podsState: 'PENDING' });
    await upload(s.token, { cid: photoCid, clientEventId: close.clientEventId });
    await upload(s.token, {
      cid: sigCid,
      kind: 'POD_SIGNATURE',
      clientEventId: close.clientEventId,
    });
    expect(await rowOf(close.clientEventId)).toMatchObject({
      attachmentsPending: 0,
      podsState: 'PENDING',
    });
    expect(await podOf(s.do.uuid)).toHaveLength(0);
    await sync(s.token, { events: [a2] }).expect(207);
    expect(await rowOf(close.clientEventId)).toMatchObject({ podsState: 'APPLIED' });
    const v = await podOf(s.do.uuid);
    expect(v).toHaveLength(1);
    expect(v[0]).toMatchObject({ podStatus: 'COMPLETE', reason: null });
  });

  it('ผู้จัดรถแก้หลักฐานในเว็บระหว่างรอไฟล์ → ไฟล์มาครบไม่ทับ: FAILED `pod_exists` + audit', async () => {
    const s = await setup();
    const photoCid = randomUUID();
    const close = ev(s.drop, 'COMPLETE', {
      outcome: 'DELIVERED',
      occurredAt: at(-10),
      pods: [{ deliveryOrderId: s.do.id, photoDocumentIds: [photoCid] }],
    });
    await sync(s.token, { events: [...toDrop(s), close] }).expect(207);
    expect(await rowOf(close.clientEventId)).toMatchObject({ podsState: 'WAITING' });
    await api(app, admin)
      .put(`/v1/delivery-orders/${s.do.id}/pod`)
      .set('If-Match', '"1"')
      .send({ receiverName: 'ผู้จัดรถเติม', reason: 'ผู้รับแจ้งชื่อทางโทรศัพท์' })
      .expect(200);
    await upload(s.token, { cid: photoCid, clientEventId: close.clientEventId });
    expect(await rowOf(close.clientEventId)).toMatchObject({
      attachmentsPending: 0,
      podsState: 'FAILED',
    });
    expect(await podOf(s.do.uuid)).toHaveLength(2);
    const a = await db.auditLog.findFirstOrThrow({
      where: {
        tenantId,
        action: 'pod.app_failed',
        entityId: (await rowOf(close.clientEventId)).id,
      },
    });
    expect(a.after).toMatchObject({ code: 'pod_exists' });
  });

  it('ความเป็นเจ้าของไฟล์: หลักฐานอ้างไฟล์ของคนขับอื่น (id หรือ clientDocumentId) / ไฟล์ของ event อื่น → not_found · คนขับส่ง POD ให้ stop ของคนอื่นไม่ได้ (404)', async () => {
    const s = await setup();
    const s2 = await setup();
    const theirs = await upload(s2.token, { kind: 'ISSUE_PHOTO' });
    const theirCid = randomUUID();
    await upload(s2.token, { cid: theirCid, kind: 'ISSUE_PHOTO' });
    await sync(s.token, { events: toDrop(s) }).expect(207);
    const r = await sync(s.token, {
      events: [
        ev(s.drop, 'COMPLETE', {
          outcome: 'DELIVERED',
          pods: [{ deliveryOrderId: s.do.id, photoDocumentIds: [theirs, theirCid] }],
        }),
      ],
    }).expect(207);
    expect(r.body.results[0]).toMatchObject({ status: 'rejected' });
    expect(r.body.results[0].error.errors).toEqual([
      expect.objectContaining({ field: 'events.0.pods.0.photoDocumentIds.0', code: 'not_found' }),
      expect.objectContaining({ field: 'events.0.pods.0.photoDocumentIds.1', code: 'not_found' }),
    ]);
    // ไฟล์ของตนเองที่ผูกกับ event อื่นแล้ว
    const other = ev(s.drop, 'NOTE', { occurredAt: at(-15) });
    await sync(s.token, { events: [other] }).expect(207);
    const bound = await upload(s.token, { clientEventId: other.clientEventId });
    const r2 = await sync(s.token, {
      events: [
        ev(s.drop, 'COMPLETE', {
          outcome: 'DELIVERED',
          pods: [{ deliveryOrderId: s.do.id, photoDocumentIds: [bound] }],
        }),
      ],
    }).expect(207);
    expect(r2.body.results[0].error.errors[0]).toMatchObject({ code: 'not_found' });
    // จุดของคนขับอื่น = 404 (ไฟล์ของตนเองก็ตาม)
    const mine = randomUUID();
    await api(app, s.token)
      .post(`/v1/driver/stops/${s2.drop}/pod`)
      .send({
        clientEventId: randomUUID(),
        type: 'COMPLETE',
        outcome: 'DELIVERED',
        occurredAt: at(-1),
        pods: [{ deliveryOrderId: s2.do.id, photoDocumentIds: [mine] }],
      })
      .expect(404);
    // `/pod` อ้างไฟล์ที่ยังไม่มา = ยอมให้ไม่ครบ (PARTIAL) แม้แอปไม่ส่ง attachmentsPending
    const p = await api(app, s.token)
      .post(`/v1/driver/stops/${s.drop}/pod`)
      .send({
        clientEventId: randomUUID(),
        type: 'COMPLETE',
        outcome: 'DELIVERED',
        occurredAt: at(-1),
        pods: [
          { deliveryOrderId: s.do.id, photoDocumentIds: [mine], signatureDocumentId: randomUUID() },
        ],
      })
      .expect(201);
    expect(p.body).toMatchObject({ podsState: 'WAITING', pods: [{ podStatus: 'PARTIAL' }] });
  });

  /** เที่ยวที่ปล่อยรถแล้ว 2 DO ส่งที่จุดเดียวกัน (ลูกค้า/จุดรับ/จุดส่งเดียวกัน) ของคนขับ + token */
  const setupTwoDos = async () => {
    const vehicle = await newVehicle();
    const driver = await newDriver();
    const unit = await unitOf(admin);
    const customer = uuid(
      'customer',
      (
        await api(app, admin)
          .post('/v1/customers')
          .send({ legalName: `ลูกค้า ${++seed}`, taxId: validTaxId(9300 + seed) })
          .expect(201)
      ).body.id,
    );
    const site = async (extra: object) =>
      uuid(
        'site',
        (
          await api(app, admin)
            .post('/v1/customer-sites')
            .send({ name: `จุด ${++seed}`, kind: 'DROPOFF', address: ADDR, ...extra })
            .expect(201)
        ).body.id,
      );
    const origin = await site({ kind: 'PICKUP' });
    const dest = await site({ ...SITE, geofenceRadiusM: 300 });
    const dos: { id: string; uuid: string }[] = [];
    for (let k = 0; k < 2; k++) {
      const input: UpsertOrderInput = {
        source: 'MANUAL',
        customer: { id: customer },
        requestedDate: today,
        stops: [
          { type: 'PICKUP', siteId: origin },
          { type: 'DELIVERY', siteId: dest },
        ],
        lines: [{ description: 'ปูนซีเมนต์', qty: '1', unitId: unit, weightKg: '1000' }],
      };
      const { order } = await run(
        () => app.get(OrderIntakeService).upsertOrder(input, app.get(DbService).tx),
        tenantId,
      );
      const [d] = await run(
        () => app.get(DeliveryOrderService).listForOrder(order.id, {}, app.get(DbService).tx),
        tenantId,
      );
      dos.push({ id: encodeId('deliveryOrder', d!.id), uuid: d!.id });
    }
    const t = (
      await api(app, admin)
        .post('/v1/trips')
        .send({ tripDate: today, deliveryOrderIds: dos.map((d) => d.id), vehicleId: vehicle.id })
        .expect(201)
    ).body;
    const body = { vehicleId: vehicle.id, driverId: driver.id, dispatch: true };
    let a = await api(app, admin).post(`/v1/trips/${t.id}/assign`).send(body);
    if (a.status === 409 && a.body.code === 'assignment_warnings')
      a = await api(app, admin)
        .post(`/v1/trips/${t.id}/assign`)
        .send({
          ...body,
          ruleKeys: a.body.warnings.map((w: { key: string }) => w.key),
          overrideReason: 'ทดสอบ fixture หลาย DO ในจุดเดียว',
        });
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    // fixture เดียวกับ `dispatched`: ปล่อยรถไว้ก่อนแล้ว 6 ชม. — event ทดสอบย้อนเวลา (ถึง 60 นาที) จึงเกิดหลังปล่อยรถ
    // (review 12 ธ.ค. M2: event ของแอปที่เกิดก่อนเวลาปล่อยรถ = ธง CLOCK_SKEW)
    await db.trip.update({
      where: { id: uuid('trip', t.id) },
      data: { dispatchedAt: new Date(Date.now() - 6 * 3600_000) },
    });
    const stops = await db.tripStop.findMany({
      where: { tripId: uuid('trip', t.id) },
      orderBy: { sequence: 'asc' },
    });
    const drops = stops.filter((x) => x.type === 'DELIVERY');
    // ทั้งสอง DO ส่งที่จุดเดียวกัน (เงื่อนไขของกรณีทดสอบ)
    expect(drops).toHaveLength(1);
    const rows = await db.deliveryOrder.findMany({ where: { id: { in: dos.map((d) => d.uuid) } } });
    expect(rows.map((r) => r.tripStopId)).toEqual([drops[0]!.id, drops[0]!.id]);
    const { token } = await tokenOf(tenantId, driver.id);
    return {
      tripId: t.id as string,
      dos,
      pickup: encodeId('tripStop', stops.find((x) => x.type === 'PICKUP')!.id),
      drop: encodeId('tripStop', drops[0]!.id),
      driver,
      token,
    };
  };

  it('review 12 ธ.ค. H-1: จุดส่งที่มี 2 DO ใช้รูป + ลายเซ็นชุดเดียวกัน (DRV-160 — แอปส่ง id เดียวกันในทุก pod) → รับ · ไฟล์ครบ = ทั้งสอง DO COMPLETE · แก้ในเว็บโดยคงรูปเดิมได้', async () => {
    const s = await setupTwoDos();
    const photoCid = randomUUID();
    const sigCid = randomUUID();
    const close = ev(s.drop, 'COMPLETE', {
      outcome: 'DELIVERED',
      occurredAt: at(-10),
      attachmentsPending: 2,
      pods: s.dos.map((d) => ({
        deliveryOrderId: d.id,
        photoDocumentIds: [photoCid],
        signatureDocumentId: sigCid,
        receiverName: 'สมศรี',
      })),
    });
    const r = await sync(s.token, { events: [...toDrop(s), close] }).expect(207);
    expect(r.body.results[3], JSON.stringify(r.body.results[3])).toMatchObject({
      status: 'applied',
      podsState: 'WAITING',
      pods: s.dos.map((d) => ({ deliveryOrderId: d.id, podStatus: 'PARTIAL' })),
    });
    // ไฟล์ที่ใช้ร่วมนับครั้งเดียว (2 ไฟล์ ไม่ใช่ 4)
    expect(await rowOf(close.clientEventId)).toMatchObject({
      attachmentsPending: 2,
      podsState: 'WAITING',
    });
    await upload(s.token, { cid: photoCid, clientEventId: close.clientEventId });
    expect(await rowOf(close.clientEventId)).toMatchObject({
      attachmentsPending: 1,
      podsState: 'WAITING',
    });
    await upload(s.token, {
      cid: sigCid,
      kind: 'POD_SIGNATURE',
      mime: 'image/png',
      data: PNG,
      clientEventId: close.clientEventId,
    });
    expect(await rowOf(close.clientEventId)).toMatchObject({
      attachmentsPending: 0,
      podsState: 'APPLIED',
    });
    const photo = await db.storedDocument.findFirstOrThrow({
      where: { clientDocumentId: photoCid },
    });
    const sig = await db.storedDocument.findFirstOrThrow({ where: { clientDocumentId: sigCid } });
    for (const d of s.dos) {
      const versions = await podOf(d.uuid);
      expect(versions.at(-1)).toMatchObject({
        source: 'APP',
        podStatus: 'COMPLETE',
        photoDocumentIds: [photo.id],
        signatureDocumentId: sig.id,
      });
      expect(await doOf(d.uuid)).toMatchObject({ status: 'UNBILLED' });
    }
    // ไฟล์ยังผูกกับ DO แรกที่ใช้ (ไม่ย้าย) · ไม่มี audit หลักฐานบันทึกไม่ได้
    expect(photo).toMatchObject({ entityType: 'delivery_order', entityId: s.dos[0]!.uuid });
    expect(await db.auditLog.count({ where: { tenantId, action: 'pod.app_failed' } })).toBe(
      await db.auditLog.count({
        where: {
          tenantId,
          action: 'pod.app_failed',
          NOT: { entityId: (await rowOf(close.clientEventId)).id },
        },
      }),
    );
    // ส่ง event ซ้ำ = ผลปัจจุบันของทั้งสอง DO
    const dup = await sync(s.token, { events: [close] }).expect(207);
    expect(dup.body.results[0]).toMatchObject({
      status: 'duplicate',
      podsState: 'APPLIED',
      pods: s.dos.map(() => ({ podStatus: 'COMPLETE', doStatus: 'UNBILLED' })),
    });
    // ผู้จัดรถแก้หลักฐานของแต่ละ DO ในเว็บโดยคงรูป/ลายเซ็นเดิม (ไฟล์ที่ใช้ร่วมอยู่) ได้
    for (const d of s.dos) {
      const v = await api(app, admin).get(`/v1/delivery-orders/${d.id}/pod`).expect(200);
      const w = await api(app, admin)
        .put(`/v1/delivery-orders/${d.id}/pod`)
        .set('If-Match', v.headers.etag as string)
        .send({
          receiverName: 'สมศรี ใจดี',
          photoDocumentIds: [encodeId('document', photo.id)],
          signatureDocumentId: encodeId('document', sig.id),
          reason: 'แก้ชื่อผู้รับให้ครบถ้วน',
        });
      expect(w.status, JSON.stringify(w.body)).toBe(200);
      expect(w.body).toMatchObject({ podStatus: 'COMPLETE' });
    }
    // ไฟล์เดียวกันซ้ำในหลักฐานของ DO เดียวกัน ยังผิดตามเดิม
    const s2 = await setupTwoDos();
    const cid = randomUUID();
    const bad = await sync(s2.token, {
      events: [
        ...toDrop(s2),
        ev(s2.drop, 'COMPLETE', {
          outcome: 'DELIVERED',
          pods: [{ deliveryOrderId: s2.dos[0]!.id, photoDocumentIds: [cid, cid] }],
        }),
      ],
    }).expect(207);
    expect(bad.body.results[3].error.errors[0]).toMatchObject({
      field: 'events.3.pods.0.photoDocumentIds.1',
      code: 'duplicate',
    });
  }, 120_000);

  it('review 12 ธ.ค. H-1: ไฟล์ของ event ปิดงานหนึ่ง ใช้ซ้ำใน event ปิดงานของจุดอื่นไม่ได้ (รับตอนส่ง = not_found · อ้างไว้ก่อนไฟล์มา = หลักฐานของ event หลัง FAILED `document_in_use`) · ผู้ใช้เว็บเอาไฟล์ของ DO อื่นมาใช้ไม่ได้', async () => {
    const a = await setupTwoDos();
    const b = await setup();
    const cid = randomUUID();
    const closeA = ev(a.drop, 'COMPLETE', {
      outcome: 'DELIVERED',
      occurredAt: at(-10),
      pods: a.dos.map((d) => ({ deliveryOrderId: d.id, photoDocumentIds: [cid] })),
    });
    await sync(a.token, { events: [...toDrop(a), closeA] }).expect(207);
    // คนขับคนเดียวกันมีอีกเที่ยว — event ปิดงานของจุดอื่นอ้างไฟล์เดียวกันก่อนไฟล์มา (ยังไม่มีแถวให้ตรวจ)
    const mine = await dispatched({ vehicle: await newVehicle(), driver: a.driver });
    const closeB = ev(mine.drop, 'COMPLETE', {
      outcome: 'DELIVERED',
      occurredAt: at(-8),
      pods: [{ deliveryOrderId: mine.do.id, photoDocumentIds: [cid] }],
    });
    const rb = await sync(a.token, { events: [...toDrop(mine), closeB] }).expect(207);
    expect(rb.body.results[3], JSON.stringify(rb.body.results[3])).toMatchObject({
      podsState: 'WAITING',
    });
    await upload(a.token, { cid, clientEventId: closeA.clientEventId });
    // event A: ทั้งสอง DO ได้รูป · event B: ไฟล์เป็นของ event อื่น → บันทึกไม่ได้
    expect(await rowOf(closeA.clientEventId)).toMatchObject({ podsState: 'APPLIED' });
    const photo = await db.storedDocument.findFirstOrThrow({ where: { clientDocumentId: cid } });
    for (const d of a.dos)
      expect((await podOf(d.uuid)).at(-1)).toMatchObject({ photoDocumentIds: [photo.id] });
    const rowB = await rowOf(closeB.clientEventId);
    expect(rowB).toMatchObject({ podsState: 'FAILED' });
    const failed = await db.auditLog.findFirstOrThrow({
      where: { tenantId, action: 'pod.app_failed', entityId: rowB.id },
    });
    expect((failed.after as { errors: { code: string }[] }).errors[0]).toMatchObject({
      code: 'document_in_use',
    });
    for (const v of await podOf(mine.do.uuid)) expect(v.photoDocumentIds).toEqual([]);
    // ไฟล์มีแถวแล้ว: event ปิดงานของจุดอื่น (คนขับเดิม) อ้าง → ไม่รับตั้งแต่ส่ง
    const third = await dispatched({ vehicle: await newVehicle(), driver: a.driver });
    const rc = await sync(a.token, {
      events: [
        ...toDrop(third),
        ev(third.drop, 'COMPLETE', {
          outcome: 'DELIVERED',
          pods: [{ deliveryOrderId: third.do.id, photoDocumentIds: [cid] }],
        }),
      ],
    }).expect(207);
    expect(rc.body.results[3].error.errors[0]).toMatchObject({ code: 'not_found' });
    // คนขับอื่นอ้างไฟล์นี้ไม่ได้
    await sync(b.token, { events: toDrop(b) }).expect(207);
    const rd = await sync(b.token, {
      events: [
        ev(b.drop, 'COMPLETE', {
          outcome: 'DELIVERED',
          pods: [{ deliveryOrderId: b.do.id, photoDocumentIds: [cid] }],
        }),
      ],
    }).expect(207);
    expect(rd.body.results[0].error.errors[0]).toMatchObject({ code: 'not_found' });
    // เว็บ: เอาไฟล์ที่ใช้ร่วมของจุด A ไปใส่ DO ของเที่ยวอื่น = document_in_use ตามเดิม
    const v = await api(app, admin).get(`/v1/delivery-orders/${mine.do.id}/pod`).expect(200);
    const w = await api(app, admin)
      .put(`/v1/delivery-orders/${mine.do.id}/pod`)
      .set('If-Match', v.headers.etag as string)
      .send({
        photoDocumentIds: [encodeId('document', photo.id)],
        reason: 'ลองใช้รูปของ DO อื่น',
      })
      .expect(422);
    expect(w.body.errors[0]).toMatchObject({ code: 'document_in_use' });
  }, 120_000);

  /** ปิดงานพร้อมหลักฐานที่อ้างรูป (+ ลายเซ็น) ด้วย clientDocumentId */
  const closeWith = (s: { drop: string; do: { id: string } }, photo: string, sig?: string) =>
    ev(s.drop, 'COMPLETE', {
      outcome: 'DELIVERED',
      occurredAt: at(-10),
      pods: [
        {
          deliveryOrderId: s.do.id,
          photoDocumentIds: [photo],
          ...(sig ? { signatureDocumentId: sig } : {}),
        },
      ],
    });
  const reserveFor = (token: string, clientEventId: string, cid: string, sig = false) =>
    reserve(token, {
      clientDocumentId: cid,
      kind: sig ? 'POD_SIGNATURE' : 'POD_PHOTO',
      mime: sig ? 'image/png' : 'image/jpeg',
      bytes: (sig ? PNG : JPEG).length,
      clientEventId,
    }).expect(201);
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('race sync ↔ อัปโหลด (QA BUG-1/2): event ที่ทำให้ปิดงานมีผล + อัปโหลดสองไฟล์พร้อมกัน หลายรอบ → 0/APPLIED ทุกรอบ', async () => {
    const stuck: string[] = [];
    for (let k = 0; k < 8; k++) {
      const s = await setup();
      const [a1, l1, a2] = toDrop(s);
      const cids = [randomUUID(), randomUUID()];
      const close = closeWith(s, cids[0]!, cids[1]!);
      // (ก) k คู่: ปิดงานขัดลำดับ (PENDING) แล้ว "ถึงจุด" มาพร้อมไฟล์ · (ข) k คี่: ปิดงานมีผล (WAITING) แล้วไฟล์สองไฟล์มาพร้อมกัน
      await sync(s.token, { events: k % 2 ? [a1, l1, a2] : [a1, l1] }).expect(207);
      await sync(s.token, { events: [close] }).expect(207);
      const rs = await Promise.all(
        cids.map((c, i) => reserveFor(s.token, close.clientEventId, c, i === 1)),
      );
      const sp = k % 2 ? null : sync(s.token, { events: [a2] }).then((r) => r);
      await sleep((k % 3) * 15);
      const out = await Promise.all([
        ...(sp ? [sp] : []),
        ...rs.map((r, i) => put(r.body.uploadUrl, i ? PNG : JPEG).then((x) => x)),
      ]);
      for (const o of out) expect([200, 207]).toContain(o.status);
      const row = await rowOf(close.clientEventId);
      if (`${row.attachmentsPending}/${row.podsState}` !== '0/APPLIED')
        stuck.push(`${k}: ${row.attachmentsPending}/${row.podsState}`);
      const v = await podOf(s.do.uuid);
      expect(v[v.length - 1]).toMatchObject({ podStatus: 'COMPLETE' });
    }
    expect(stuck).toEqual([]);
  }, 180_000);

  it('race QA h2: ไฟล์ที่จองไว้ก่อน (แอปรุ่นเก่า/ข้ามขั้น) อัปโหลดพร้อม sync ของ event ที่อ้าง หลายรอบ → 0/APPLIED ทุกรอบ', async () => {
    const stuck: string[] = [];
    for (let k = 0; k < 14; k++) {
      const s = await setup();
      await sync(s.token, { events: toDrop(s) }).expect(207);
      const device = await db.driverDevice.findFirstOrThrow({
        where: { driverId: uuid('driver', s.driver.id) },
      });
      const cids = [randomUUID(), randomUUID()];
      // จองแบบที่ API เดิมยอม (ก่อนบังคับ clientEventId) — สร้างแถวตรงเพื่อจำลองลำดับ "จองก่อน event"
      const docs = await Promise.all(
        cids.map((c, i) =>
          db.storedDocument.create({
            data: {
              tenantId,
              status: 'PENDING',
              kind: i ? 'POD_SIGNATURE' : 'POD_PHOTO',
              mimeType: i ? 'image/png' : 'image/jpeg',
              sizeBytes: (i ? PNG : JPEG).length,
              clientDocumentId: c,
              createdBy: `driver:${uuid('driver', s.driver.id)}`,
              metadata: { source: 'APP', deviceId: device.id },
            },
          }),
        ),
      );
      const close = closeWith(s, cids[0]!, cids[1]!);
      const sp = sync(s.token, { events: [close] }).then((r) => r);
      await sleep(k * 50);
      const out = await Promise.all([
        sp,
        ...docs.map((d, i) =>
          put(
            `http://x/v1/documents/${encodeId('document', d.id)}/content?${signDocumentUrl('upload', tenantId, d.id, 900).query}`,
            i ? PNG : JPEG,
          ).then((x) => x),
        ),
      ]);
      for (const o of out) expect([200, 207]).toContain(o.status);
      const row = await rowOf(close.clientEventId);
      if (`${row.attachmentsPending}/${row.podsState}` !== '0/APPLIED')
        stuck.push(`${k}: ${row.attachmentsPending}/${row.podsState}`);
    }
    expect(stuck).toEqual([]);
  }, 180_000);

  it('M1: ผู้จัดรถ "ไม่ใช้" event ที่รอไฟล์ → FAILED `pod_event_ignored` · ไฟล์มาทีหลังไม่เติม', async () => {
    const s = await setup();
    const cid = randomUUID();
    const close = closeWith(s, cid);
    await sync(s.token, { events: [...toDrop(s), close] }).expect(207);
    const row = await rowOf(close.clientEventId);
    expect(row.podsState).toBe('WAITING');
    await run(
      () => app.get(StopProjectionService).settleEventPods(app.get(DbService).tx, row.id, 'IGNORE'),
      tenantId,
    );
    expect(await rowOf(close.clientEventId)).toMatchObject({ podsState: 'FAILED' });
    const r = await reserveFor(s.token, close.clientEventId, cid);
    await put(r.body.uploadUrl, JPEG).expect(200);
    expect(await rowOf(close.clientEventId)).toMatchObject({
      podsState: 'FAILED',
      attachmentsPending: 0,
    });
    expect(await podOf(s.do.uuid)).toHaveLength(1);
    const a = await db.auditLog.findFirstOrThrow({
      where: { tenantId, action: 'pod.app_failed', entityId: row.id },
    });
    expect(a.after).toMatchObject({ code: 'pod_event_ignored' });
  });

  it('M2: รอไฟล์โดยยังบันทึกไม่ได้ (catch-all WAITING) แล้วผู้จัดรถบันทึกเอง → ไฟล์มาครบไม่ทับ: FAILED `pod_exists` (+ ไฟล์ใน audit)', async () => {
    const s = await setup();
    // รูปที่อ้างผิดชนิด (บันทึกไม่ได้) + ลายเซ็นยังไม่มา → WAITING โดยยังไม่มีฉบับ
    const wrong = await upload(s.token, { kind: 'ISSUE_PHOTO' });
    const sig = randomUUID();
    const close = closeWith(s, wrong, sig);
    const r = await sync(s.token, { events: [...toDrop(s), close] }).expect(207);
    expect(r.body.results[3]).toMatchObject({ podsState: 'WAITING' });
    expect(await podOf(s.do.uuid)).toHaveLength(0);
    await api(app, admin)
      .put(`/v1/delivery-orders/${s.do.id}/pod`)
      .set('If-Match', '"0"')
      .send({ receiverName: 'ผู้จัดรถบันทึก' })
      .expect(200);
    const rs = await reserveFor(s.token, close.clientEventId, sig, true);
    await put(rs.body.uploadUrl, PNG).expect(200);
    const row = await rowOf(close.clientEventId);
    expect(row).toMatchObject({ podsState: 'FAILED', attachmentsPending: 0 });
    expect(await podOf(s.do.uuid)).toHaveLength(1);
    const a = await db.auditLog.findFirstOrThrow({
      where: { tenantId, action: 'pod.app_failed', entityId: row.id },
    });
    expect(a.after).toMatchObject({ code: 'pod_exists', documentIds: [wrong, rs.body.id] });
  });

  it('DO ถูกวางบิลระหว่างรอไฟล์ → ไฟล์มาครบ = FAILED (ไม่แก้หลักฐานของ DO ที่วางบิลแล้ว)', async () => {
    const s = await setup();
    const cid = randomUUID();
    const close = closeWith(s, cid);
    await sync(s.token, { events: [...toDrop(s), close] }).expect(207);
    await db.deliveryOrder.update({ where: { id: s.do.uuid }, data: { status: 'BILLED' } });
    const r = await reserveFor(s.token, close.clientEventId, cid);
    await put(r.body.uploadUrl, JPEG).expect(200);
    expect(await rowOf(close.clientEventId)).toMatchObject({ podsState: 'FAILED' });
    expect(await podOf(s.do.uuid)).toHaveLength(1);
  });

  it('อัปโหลดเมื่อเครื่องถูกเพิกถอนแล้ว → 404 (ตรวจ session ของคนขับเหมือนทุกคำขอของแอป)', async () => {
    const s = await setup();
    const r = await reserve(s.token, {
      clientDocumentId: randomUUID(),
      kind: 'ISSUE_PHOTO',
      mime: 'image/jpeg',
      bytes: JPEG.length,
    }).expect(201);
    await db.driverDevice.updateMany({
      where: { driverId: uuid('driver', s.driver.id) },
      data: { revokedAt: new Date(), revokedBy: 'test', revokeReason: 'ทดสอบเพิกถอนเครื่อง' },
    });
    await put(r.body.uploadUrl, JPEG).expect(404);
    // login ใหม่ด้วยเครื่องใหม่ → จองซ้ำ (clientDocumentId เดิม) = แถวเดิม ผูกกับเครื่องปัจจุบัน → อัปโหลดได้ (ไม่ค้างตลอด)
    const { token } = await tokenOf(tenantId, s.driver.id);
    const again = await reserve(token, {
      clientDocumentId: (
        await db.storedDocument.findUniqueOrThrow({ where: { id: uuid('document', r.body.id) } })
      ).clientDocumentId,
      kind: 'ISSUE_PHOTO',
      mime: 'image/jpeg',
      bytes: JPEG.length,
    }).expect(201);
    expect(again.body.id).toBe(r.body.id);
    await put(again.body.uploadUrl, JPEG).expect(200);
  });

  it('event เลิกนับเพราะลำดับเปลี่ยน (ปิดงานที่เกิดก่อนมาทีหลัง) แล้วไฟล์มาครบ → FAILED `pod_event_ignored`', async () => {
    const s = await setup();
    const cid = randomUUID();
    const close = closeWith(s, cid);
    await sync(s.token, { events: [...toDrop(s), close] }).expect(207);
    expect(await rowOf(close.clientEventId)).toMatchObject({ podsState: 'WAITING' });
    // ปิดงานอีกรายการ (ไม่มีหลักฐาน) มาถึงทีหลัง → แข่งกัน · ผู้จัดรถ "ใช้" ตัวนั้น → event นี้ไม่นับแล้ว (ไม่ได้ถูก "ไม่ใช้" ตรง ๆ)
    const earlier = ev(s.drop, 'COMPLETE', { outcome: 'DELIVERED', occurredAt: at(-15) });
    await sync(s.token, { events: [earlier] }).expect(207);
    await api(app, admin)
      .post(
        `/v1/stop-event-flags/${encodeId('event', (await rowOf(earlier.clientEventId)).id)}/resolve`,
      )
      .send({ decision: 'ACCEPT', reason: 'ผู้รับยืนยันเวลาส่งจริงทางโทรศัพท์' })
      .expect(200);
    const row = await rowOf(close.clientEventId);
    expect(row.resolutionId).toBeNull();
    const r = await reserveFor(s.token, close.clientEventId, cid);
    await put(r.body.uploadUrl, JPEG).expect(200);
    expect(await rowOf(close.clientEventId)).toMatchObject({ podsState: 'FAILED' });
    expect(await podOf(s.do.uuid)).toHaveLength(1);
    const a = await db.auditLog.findFirstOrThrow({
      where: { tenantId, action: 'pod.app_failed', entityId: row.id },
    });
    expect(a.after).toMatchObject({ code: 'pod_event_ignored' });
  });

  it('คนขับคนเดิมมีฉบับใหม่จาก event อื่นของ DO เดียวกัน แล้วไฟล์ของ event แรกมาทีหลัง → ไม่ทับ: FAILED `pod_exists`', async () => {
    const s = await setup();
    const cid = randomUUID();
    const close = closeWith(s, cid);
    await sync(s.token, { events: [...toDrop(s), close] }).expect(207);
    // ฉบับที่ 2 ของคนขับคนเดิมจาก event อื่น (แอปแก้ฉบับเองไม่ได้ — จำลองแถวตรง: source APP ผู้บันทึกเดียวกัน คนละ event)
    const other = ev(s.drop, 'NOTE', { occurredAt: at(-5) });
    await sync(s.token, { events: [other] }).expect(207);
    const [v1] = await podOf(s.do.uuid);
    const { id: _id, createdAt: _c, ...copy } = v1!;
    await db.deliveryOrderPod.create({
      data: {
        ...copy,
        version: 2,
        reason: 'ฉบับที่สองจาก event อื่นของคนขับ',
        stopEventId: (await rowOf(other.clientEventId)).id,
        checks: copy.checks as object,
        choices: copy.choices as object,
        missing: copy.missing as object,
        lines: copy.lines as object,
      },
    });
    const r = await reserveFor(s.token, close.clientEventId, cid);
    await put(r.body.uploadUrl, JPEG).expect(200);
    const row = await rowOf(close.clientEventId);
    expect(row).toMatchObject({ podsState: 'FAILED' });
    expect(await podOf(s.do.uuid)).toHaveLength(2);
    const a = await db.auditLog.findFirstOrThrow({
      where: { tenantId, action: 'pod.app_failed', entityId: row.id },
    });
    expect(a.after).toMatchObject({ code: 'pod_exists' });
  });

  it('รูปเลขไมล์: clientEventId ของเลขไมล์ที่คนขับคนนี้บันทึกเท่านั้น', async () => {
    const s = await setup();
    const s2 = await setup();
    const reading = {
      clientEventId: randomUUID(),
      vehicleId: s.vehicle.id,
      tripId: s.tripId,
      readingKm: 1000,
      occurredAt: at(-1),
    };
    await sync(s.token, { odometerReadings: [reading] }).expect(207);
    const body = {
      clientDocumentId: randomUUID(),
      kind: 'ODOMETER_PHOTO',
      mime: 'image/jpeg',
      bytes: JPEG.length,
      clientEventId: reading.clientEventId,
    };
    await reserve(s.token, body).expect(201);
    await reserve(s2.token, { ...body, clientDocumentId: randomUUID() }).expect(404);
  });

  it('ศูนย์ข้อยกเว้น: ตัวนับ + รายการ event ที่ไฟล์ค้าง > 24 ชม. (`attachmentsOverdue`)', async () => {
    const s = await setup();
    const close = closeWith(s, randomUUID());
    await sync(s.token, { events: [...toDrop(s), close] }).expect(207);
    const id = encodeId('event', (await rowOf(close.clientEventId)).id);
    // หลักฐานที่ไม่รอแล้ว (FAILED) แม้ไฟล์ค้าง = ไม่นับเป็นธง
    const s2 = await setup();
    const ignored = closeWith(s2, randomUUID());
    await sync(s2.token, { events: [...toDrop(s2), ignored] }).expect(207);
    const ig = await rowOf(ignored.clientEventId);
    await run(
      () => app.get(StopProjectionService).settleEventPods(app.get(DbService).tx, ig.id, 'IGNORE'),
      tenantId,
    );
    expect(await rowOf(ignored.clientEventId)).toMatchObject({
      podsState: 'FAILED',
      attachmentsPending: 1,
    });
    const list = async () =>
      (
        await api(app, admin)
          .get('/v1/stop-event-flags?attachmentsOverdue=true&limit=200')
          .expect(200)
      ).body.data.map((x: { id: string }) => x.id) as string[];
    const before = (await api(app, admin).get('/v1/stop-event-flags/summary').expect(200)).body;
    expect(await list()).not.toContain(id);
    app.get(Clock).set(new Date(Date.now() + 25 * 3_600_000));
    try {
      const after = (await api(app, admin).get('/v1/stop-event-flags/summary').expect(200)).body;
      expect(after.attachmentsOverdue).toBeGreaterThan(before.attachmentsOverdue);
      const ids = await list();
      expect(ids).toContain(id);
      expect(ids).not.toContain(encodeId('event', ig.id));
    } finally {
      app.get(Clock).set(null);
    }
  });

  it('P2-ST2-T07 นับคนขับ active (DR-18 app_sync): อัปโหลดจากแอปสำเร็จ = นับ · เดือนละครั้ง (เครื่องเดิมซ้ำ/เครื่องที่ 2 = 1 แถว)', async () => {
    const meter = app.get(ActiveDriverMeter);
    meter.reset();
    const s = await setup();
    const driverId = uuid('driver', s.driver.id);
    const rows = () =>
      db.activeDriverUsage.findMany({
        where: { tenantId, driverId, period: bangkokPeriod(new Date()) },
      });
    const issue = () => ({
      clientDocumentId: randomUUID(),
      kind: 'ISSUE_PHOTO',
      mime: 'image/jpeg',
      bytes: JPEG.length,
    });
    // จองไม่ผ่าน (422) = ไม่นับ
    await reserve(s.token, { ...issue(), kind: 'POD_PHOTO' }).expect(422);
    expect(await rows()).toHaveLength(0);
    await reserve(s.token, issue()).expect(201);
    const r1 = await rows();
    expect(r1.map((r) => [r.rule, r.driverDeviceId])).toEqual([['app_sync', s.deviceId]]);
    // เครื่องเดิมซ้ำ (ล้าง cache ของ meter ด้วย — ยืนยันที่ฐาน) + เครื่องที่ 2 ของคนเดิม = ยัง 1 แถว
    meter.reset();
    await reserve(s.token, issue()).expect(201);
    const second = await tokenOf(tenantId, s.driver.id);
    meter.reset();
    await reserve(second.token, issue()).expect(201);
    expect((await rows()).map((r) => r.id)).toEqual(r1.map((r) => r.id));
  });

  it('P2-ST2-T07 add-on Driver app สิ้นสุด: เครื่องที่จำไว้ก่อนสิ้นสุดจองอัปโหลดได้ใน 72 ชม. (ไม่นับ active) · พ้นช่วง = driver_app_not_enabled · ผู้ใช้/API key ไม่กระทบ', async () => {
    const meter = app.get(ActiveDriverMeter);
    meter.reset();
    const owner = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
    try {
      const tid = (await createTenantWithDefaults(db, { name: 'บริษัท ปิดแอปคนขับ' })).id;
      const u = await db.appUser.create({
        data: {
          tenantId: tid,
          email: `owner-${randomUUID().slice(0, 6)}@x.test`,
          name: 'ผู้ดูแล',
          status: 'ACTIVE',
        },
      });
      const staff = await tokenFor(tid, '*', u.id);
      const d = await newDriver(staff);
      const driverId = uuid('driver', d.id);
      const { token, deviceId } = await driverTokenFor(db, tid, driverId, { grantApp: false });
      const sub = await db.subscription.findUniqueOrThrow({ where: { tenantId: tid } });
      const addOn = await db.addOn.findUniqueOrThrow({ where: { code: 'driver_app' } });
      /** add-on สิ้นสุดเมื่อ `endedAgoMs` ที่แล้ว · เครื่องจำไว้ก่อนสิ้นสุด 1 ชม. */
      const endAddOn = async (endedAgoMs: number) => {
        const end = new Date(Date.now() - endedAgoMs);
        const window = {
          startAt: new Date(end.getTime() - 10 * 86_400_000),
          endAt: end,
          endedBy: randomUUID(),
          endReason: 'ทดสอบ add-on สิ้นสุด',
        };
        // subscription_add_on เขียนได้เฉพาะ owner (เหมือน active-driver-usage.test)
        const existing = await owner.subscriptionAddOn.findFirst({ where: { tenantId: tid } });
        if (existing)
          await owner.subscriptionAddOn.update({ where: { id: existing.id }, data: window });
        else
          await owner.subscriptionAddOn.create({
            data: {
              tenantId: tid,
              subscriptionId: sub.id,
              addOnId: addOn.id,
              priceSnapshot: '80.00',
              billing: 'metered',
              period: bangkokPeriod(end),
              reason: 'ทดสอบ add-on สิ้นสุด',
              createdBy: randomUUID(),
              ...window,
            },
          });
        await db.driverDevice.update({
          where: { id: deviceId },
          data: { createdAt: new Date(end.getTime() - 3_600_000) },
        });
        app.get(EntitlementService).invalidate(tid);
      };
      const issue = () => ({
        clientDocumentId: randomUUID(),
        kind: 'ISSUE_PHOTO',
        mime: 'image/jpeg',
        bytes: JPEG.length,
      });
      const counted = () => db.activeDriverUsage.count({ where: { tenantId: tid } });

      // ในช่วงผ่อนผัน: จองได้ + อัปโหลดได้ · ไม่นับคนขับ active (ไม่มี add-on แล้ว) · route ที่ไม่ใช่คิวค้างยังปิด
      await endAddOn(3_600_000);
      const ok = await reserve(token, issue());
      expect(ok.status, JSON.stringify(ok.body)).toBe(201);
      await put(ok.body.uploadUrl, JPEG).expect(200);
      const pending = await reserve(token, issue()).expect(201); // จองในช่วง — อัปโหลดหลังพ้นช่วง
      expect(await counted()).toBe(0);
      expect((await api(app, token).get('/v1/driver/today')).body.code).toBe(
        'driver_app_not_enabled',
      );

      // พ้น 72 ชม. → 403 driver_app_not_enabled
      await endAddOn(DRIVER_QUEUE_GRACE_MS + 60_000);
      const late = await reserve(token, issue());
      await put(pending.body.uploadUrl, JPEG).expect(404);
      expect([late.status, late.body.code]).toEqual([403, 'driver_app_not_enabled']);

      // ผู้ใช้เว็บ / API key ของบริษัทเดียวกันจองได้ตามเดิม (ไม่เกี่ยวกับ add-on) และไม่นับคนขับ active
      await reserve(staff, { kind: 'POD_PHOTO', mime: 'image/jpeg', bytes: 5 * MB }).expect(201);
      const key = await api(app, staff)
        .post('/v1/api-keys')
        .send({ name: 'ทดสอบไฟล์', scopes: ['documents:write'] });
      expect(key.status, JSON.stringify(key.body)).toBe(201);
      const viaKey = await request(app.getHttpServer())
        .post('/v1/documents')
        .set('Authorization', `Bearer ${key.body.secret as string}`)
        .send({ kind: 'POD_PHOTO', mime: 'image/jpeg', bytes: 5 * MB });
      expect(viaKey.status, JSON.stringify(viaKey.body)).toBe(201);
      expect(await counted()).toBe(0);
    } finally {
      await owner.$disconnect();
    }
  });

  it('ธงไฟล์ค้าง > 24 ชม. (attachmentsOverdue)', () => {
    const now = new Date('2026-12-02T12:00:00Z');
    const e = (pending: number, hoursAgo: number, podsState: string | null = 'WAITING') => ({
      attachmentsPending: pending,
      receivedAt: new Date(now.getTime() - hoursAgo * 3_600_000),
      podsState,
    });
    expect(attachmentsOverdue(e(1, 25), now)).toBe(true);
    expect(attachmentsOverdue(e(1, 23), now)).toBe(false);
    expect(attachmentsOverdue(e(0, 48), now)).toBe(false);
    expect(attachmentsOverdue(e(1, 48, 'PENDING'), now)).toBe(true);
    expect(attachmentsOverdue(e(1, 48, 'FAILED'), now)).toBe(false);
    expect(attachmentsOverdue(e(1, 48, 'APPLIED'), now)).toBe(false);
  });
});
