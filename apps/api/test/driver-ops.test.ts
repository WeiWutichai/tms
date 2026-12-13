import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DVIR_DEFAULT_TEMPLATE, SYSTEM_ROLES } from '@tms/domain';
import request from 'supertest';
import { Logger } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { encodeId, tryDecodeId } from '../src/common/ids';
import { ProblemException } from '../src/common/problem';
import { requestContext } from '../src/common/request-context';
import { DbService } from '../src/db/db.service';
import { DISCARD_PER_DAY } from '../src/modules/driver-app/driver-queue.controller';
import { DriverOpsService } from '../src/modules/driver-app/driver-ops.service';
import { DriverResponseTimeoutService } from '../src/modules/driver-app/driver-response-timeout.service';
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
 * lane mops — แอปคนขับ: แจ้งปัญหา (P2D-ST5-T03) · ค่าใช้จ่าย (P2D-ST5-T05) · DVIR (P2D-ST7-T02) · รับ/ปฏิเสธงาน (P2D-ST6-T03)
 * ฝั่ง server: `POST /v1/driver/events` (`issues[]` `expenses[]` `dvirReports[]` `dvirOverrides[]` `tripResponses[]`) +
 * `POST /v1/driver/issues` · `GET/POST /v1/driver/expenses` · `GET /v1/driver/dvir/template` · `POST /v1/driver/dvir` + `/driver/today`
 */
describe('lane mops: แจ้งปัญหา / ค่าใช้จ่าย / DVIR / รับงาน จากแอปคนขับ', () => {
  let app: NestExpressApplication;
  const db = platform();
  let tenantId: string;
  let otherId: string;
  let admin: string;
  let other: string;
  let dispatcherId: string;
  let seed = 0;
  const today = bangkokToday();
  const uuid = (kind: Parameters<typeof tryDecodeId>[0], id: string) => tryDecodeId(kind, id)!;
  const ADDR = { line1: '1 ถ.ทดสอบ', district: 'เมือง', province: 'ชลบุรี', postcode: '20000' };
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);
  const at = (min: number) => new Date(Date.now() + min * 60_000).toISOString();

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
    tenantId = (await createTenantWithDefaults(db, { name: 'บริษัท แอปหน้างาน' })).id;
    otherId = (await createTenantWithDefaults(db, { name: 'บริษัท อื่น' })).id;
    await company(tenantId);
    await company(otherId);
    admin = await tokenFor(tenantId);
    other = await tokenFor(otherId);
    // ผู้จ่ายงาน (รับแจ้งเตือน trips:dispatch)
    const r = await db.role.findFirstOrThrow({ where: { tenantId, code: 'dispatcher' } });
    const u = await db.appUser.create({
      data: {
        tenantId,
        email: 'disp@ops.test',
        name: 'ผู้จ่ายงาน',
        status: 'ACTIVE',
        locale: 'th',
      },
    });
    await db.userRole.create({ data: { tenantId, userId: u.id, roleId: r.id } });
    dispatcherId = u.id;
    expect(SYSTEM_ROLES.dispatcher.permissions).toContain('trips:dispatch');
  });
  afterAll(async () => {
    await app.close();
    await db.$disconnect();
  });

  const vtOf = async (token: string) =>
    (
      (await api(app, token).get('/v1/vehicle-types?limit=50').expect(200)).body.data as {
        id: string;
        code: string;
      }[]
    ).find((t) => t.code === '6W')!.id;
  const newVehicle = async (token = admin, tank: number | null = 200) => {
    const v = (
      await api(app, token)
        .post('/v1/vehicles')
        .send({
          plate: `7${++seed % 10}-${String(3000 + seed)}`,
          plateProvince: 'TH-10',
          vehicleTypeId: await vtOf(token),
          ownership: 'OWN',
        })
        .expect(201)
    ).body as { id: string; plate: string };
    if (tank !== null)
      await db.vehicle.update({
        where: { id: uuid('vehicle', v.id) },
        data: { tankCapacityL: tank },
      });
    return v;
  };
  const newDriver = async (token = admin, defaultVehicleId?: string) => {
    const n = ++seed;
    const d = (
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
    if (defaultVehicleId)
      await db.driver.update({
        where: { id: uuid('driver', d.id) },
        data: { defaultVehicleId: uuid('vehicle', defaultVehicleId) },
      });
    return d;
  };
  const newDo = async (tid: string, token: string) => {
    const us = (await api(app, token).get('/v1/units?limit=50').expect(200)).body.data as {
      id: string;
      code: string;
    }[];
    const unit = uuid('unit', us.find((x) => x.code === 'TON')!.id);
    const customer = uuid(
      'customer',
      (
        await api(app, token)
          .post('/v1/customers')
          .send({ legalName: `ลูกค้า ${++seed}`, taxId: validTaxId(9500 + seed) })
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
    const input: UpsertOrderInput = {
      source: 'MANUAL',
      customer: { id: customer },
      requestedDate: today,
      stops: [
        { type: 'PICKUP', siteId: await site({ kind: 'PICKUP' }) },
        { type: 'DELIVERY', siteId: await site({ lat: 13.4, lng: 101.0, geofenceRadiusM: 300 }) },
      ],
      lines: [{ description: 'ปูน', qty: '2', unitId: unit, weightKg: '2000' }],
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
  const trip = async (vehicle: { id: string }, driver: { id: string }, dispatch = true) => {
    const doId = await newDo(tenantId, admin);
    const t = (
      await api(app, admin)
        .post('/v1/trips')
        .send({ tripDate: today, deliveryOrderIds: [doId], vehicleId: vehicle.id })
        .expect(201)
    ).body;
    const body = {
      vehicleId: vehicle.id,
      driverId: driver.id,
      ...(dispatch ? { dispatch: true } : {}),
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
    const stops = await db.tripStop.findMany({
      where: { tripId: uuid('trip', t.id) },
      orderBy: { sequence: 'asc' },
    });
    return {
      tripId: t.id as string,
      pickup: encodeId('tripStop', stops[0]!.id),
      drop: encodeId('tripStop', stops[1]!.id),
    };
  };
  const setup = async (o: { dispatch?: boolean } = {}) => {
    const vehicle = await newVehicle();
    const driver = await newDriver(admin, vehicle.id);
    const t = await trip(vehicle, driver, o.dispatch !== false);
    const { token } = await driverTokenFor(db, tenantId, uuid('driver', driver.id));
    app.get(EntitlementService).invalidate();
    return { ...t, vehicle, driver, token };
  };
  const sync = (token: string, body: object) =>
    api(app, token).post('/v1/driver/events').send(body);
  const path = (url: string) => new URL(url).pathname + new URL(url).search;
  const upload = async (token: string, kind: string, cid: string, clientEventId?: string) => {
    const r = await api(app, token)
      .post('/v1/documents')
      .send({
        clientDocumentId: cid,
        kind,
        mime: 'image/jpeg',
        bytes: JPEG.length,
        ...(clientEventId ? { clientEventId } : {}),
      })
      .expect(201);
    await request(app.getHttpServer())
      .put(path(r.body.uploadUrl))
      .set('Content-Type', 'application/octet-stream')
      .send(JPEG)
      .expect(200);
    return { id: r.body.id as string, uuid: uuid('document', r.body.id) };
  };
  const issue = (extra: object) => ({
    clientEventId: randomUUID(),
    occurredAt: at(-5),
    lat: 13.7,
    lng: 100.6,
    ...extra,
  });
  const settings = (values: object) =>
    api(app, admin).patch('/v1/settings').send({ values }).expect(200);

  // ---------------------------------------------------------------------------------------------
  // แจ้งปัญหา

  it('รถเสีย: ไม่มีรูป = rejected photo_required · รูปตามมาทีหลัง → ใบสั่งซ่อม REPORTED (DRIVER_REPORT) + แจ้งผู้จ่ายงาน · ส่งซ้ำ = duplicate · รูปผูกเมื่อ READY', async () => {
    const s = await setup();
    const none = await sync(s.token, { issues: [issue({ category: 'BREAKDOWN' })] }).expect(207);
    expect(none.body.results[0]).toMatchObject({
      kind: 'issue',
      status: 'rejected',
      error: {
        code: 'validation_failed',
        errors: [{ field: 'issues.0.photoDocumentIds', code: 'photo_required' }],
      },
    });
    const photo = randomUUID();
    const body = issue({
      category: 'BREAKDOWN',
      tripId: s.tripId,
      description: 'ยางหลังซ้ายแตก จอดไหล่ทาง',
      photoDocumentIds: [photo],
    });
    const r = await sync(s.token, { issues: [body] }).expect(207);
    const res = r.body.results[0];
    expect(res).toMatchObject({
      kind: 'issue',
      status: 'applied',
      clientEventId: body.clientEventId,
    });
    expect(res.serverId).toMatch(/^iss_[0-9a-f]{32}$/);
    expect(res.issue.issueNo).toMatch(/^ISS-\d{4}-\d{4}$/);
    expect(res.issue.workOrderNo).toMatch(/^WO-/);
    const wo = await db.workOrder.findFirstOrThrow({
      where: { tenantId, clientEventId: body.clientEventId },
    });
    expect(wo).toMatchObject({
      status: 'REPORTED',
      origin: 'DRIVER_REPORT',
      reportedVia: 'APP',
      reportedByDriverId: uuid('driver', s.driver.id),
      vehicleId: uuid('vehicle', s.vehicle.id),
      symptom: 'ยางหลังซ้ายแตก จอดไหล่ทาง',
      symptomPhotoDocumentIds: [],
    });
    const notes = await db.notification.findMany({
      where: { tenantId, templateCode: 'work_order.reported', recipientId: dispatcherId },
    });
    expect(notes.some((n) => n.body.includes(wo.woNo))).toBe(true);
    // รถเสียแจ้งผ่านใบสั่งซ่อมแล้ว — ไม่แจ้งซ้ำ
    expect(
      await db.notification.count({ where: { tenantId, templateCode: 'driver_issue.reported' } }),
    ).toBe(0);
    // ส่งซ้ำ (เน็ตหลุด) = ผลเดิม
    const again = await sync(s.token, { issues: [body] }).expect(207);
    expect(again.body.results[0]).toMatchObject({ status: 'duplicate', serverId: res.serverId });
    expect(
      await db.workOrder.count({ where: { tenantId, clientEventId: body.clientEventId } }),
    ).toBe(1);
    expect(
      await db.driverIssue.count({ where: { tenantId, clientEventId: body.clientEventId } }),
    ).toBe(1);
    // รูปอัปโหลดตามมา (อ้าง clientEventId ของเรื่อง) → ผูกกับใบสั่งซ่อม
    const doc = await upload(s.token, 'ISSUE_PHOTO', photo, body.clientEventId);
    expect(
      (await db.workOrder.findUniqueOrThrow({ where: { id: wo.id } })).symptomPhotoDocumentIds,
    ).toEqual([doc.uuid]);
    const iss = await db.driverIssue.findFirstOrThrow({
      where: { clientEventId: body.clientEventId },
    });
    expect(iss).toMatchObject({
      attachmentsPending: 0,
      pendingPhotoRefs: [],
      photoDocumentIds: [doc.uuid],
    });
    expect(await db.storedDocument.findUniqueOrThrow({ where: { id: doc.uuid } })).toMatchObject({
      entityType: 'work_order',
      entityId: wo.id,
    });
  }, 120_000);

  it('รูปมาหลังใบสั่งซ่อมถูกยกเลิก → ผูกกับเรื่องแจ้งปัญหาแทน (ไม่หาย · ใบสั่งซ่อมไม่ได้รูป) — review MINOR 1', async () => {
    const s = await setup();
    const photo = randomUUID();
    const body = issue({ category: 'BREAKDOWN', tripId: s.tripId, photoDocumentIds: [photo] });
    expect((await sync(s.token, { issues: [body] }).expect(207)).body.results[0].status).toBe(
      'applied',
    );
    const wo = await db.workOrder.findFirstOrThrow({
      where: { tenantId, clientEventId: body.clientEventId },
    });
    await api(app, admin)
      .post(`/v1/work-orders/${encodeId('workOrder', wo.id)}/cancel`)
      .send({ reason: 'แจ้งซ้ำ คันเดียวกันมีใบแล้ว' })
      .expect(200);
    const doc = await upload(s.token, 'ISSUE_PHOTO', photo, body.clientEventId);
    expect(
      (await db.workOrder.findUniqueOrThrow({ where: { id: wo.id } })).symptomPhotoDocumentIds,
    ).toEqual([]);
    const iss = await db.driverIssue.findFirstOrThrow({
      where: { clientEventId: body.clientEventId },
    });
    expect(iss).toMatchObject({ attachmentsPending: 0, photoDocumentIds: [doc.uuid] });
    expect(await db.storedDocument.findUniqueOrThrow({ where: { id: doc.uuid } })).toMatchObject({
      entityType: 'driver_issue',
      entityId: iss.id,
    });
  }, 120_000);

  it('อุบัติเหตุ → เคส OPEN (DRIVER_APP) แม้รูปยังไม่มา · ไม่มีรูป = ส่งไม่ได้ · POST /v1/driver/issues ผลเดียวกัน', async () => {
    const s = await setup();
    await api(app, s.token)
      .post('/v1/driver/issues')
      .send(issue({ category: 'ACCIDENT' }))
      .expect(422);
    const photo = (await upload(s.token, 'ISSUE_PHOTO', randomUUID())).id;
    const pending = randomUUID();
    const body = issue({
      category: 'ACCIDENT',
      tripStopId: s.drop,
      photoDocumentIds: [photo, pending],
    });
    const r = await api(app, s.token).post('/v1/driver/issues').send(body).expect(201);
    expect(r.body).toMatchObject({
      issueId: expect.stringMatching(/^iss_/),
      workOrderId: null,
      incidentId: expect.stringMatching(/^inc_/),
      incidentNo: expect.stringMatching(/^ACC-/),
      attachmentsPending: 1,
    });
    const inc = await db.incident.findUniqueOrThrow({
      where: { id: uuid('incident', r.body.incidentId) },
    });
    expect(inc).toMatchObject({
      status: 'OPEN',
      source: 'DRIVER_APP',
      driverId: uuid('driver', s.driver.id),
      tripId: uuid('trip', s.tripId),
      tripStopId: uuid('tripStop', s.drop),
      photoDocumentIds: [uuid('document', photo)],
    });
    const again = await api(app, s.token).post('/v1/driver/issues').send(body).expect(200);
    expect(again.body.issueId).toBe(r.body.issueId);
    // รูปที่เหลือมาทีหลัง → เข้าเคส
    const late = await upload(s.token, 'ISSUE_PHOTO', pending, body.clientEventId);
    expect(
      (await db.incident.findUniqueOrThrow({ where: { id: inc.id } })).photoDocumentIds,
    ).toEqual([uuid('document', photo), late.uuid]);
    expect(
      await db.notification.count({
        where: { tenantId, templateCode: 'driver_issue.reported', recipientId: dispatcherId },
      }),
    ).toBeGreaterThan(0);
  }, 120_000);

  it('ล่าช้า → stop_event DELAY ที่จุดถัดไป · ปัญหาที่ลูกค้า/อื่นๆ = เก็บเรื่อง + แจ้งผู้จ่ายงาน · ของคนอื่น = 404', async () => {
    const s = await setup();
    const delay = issue({ category: 'DELAY', tripId: s.tripId, description: 'รถติด ถนนปิด' });
    const r = await sync(s.token, {
      issues: [
        delay,
        issue({ category: 'CUSTOMER', description: 'ติดต่อลูกค้าไม่ได้' }),
        issue({ category: 'OTHER' }),
      ],
    }).expect(207);
    expect(r.body.results.map((x: { status: string }) => x.status)).toEqual([
      'applied',
      'applied',
      'applied',
    ]);
    const ev = await db.stopEvent.findFirstOrThrow({
      where: { tenantId, clientEventId: delay.clientEventId },
    });
    expect(ev).toMatchObject({ type: 'DELAY', tripStopId: uuid('tripStop', s.pickup) });
    const iss = await db.driverIssue.findFirstOrThrow({
      where: { clientEventId: delay.clientEventId },
    });
    expect(iss.stopEventId).toBe(ev.id);
    const notes = await db.notification.findMany({
      where: { tenantId, templateCode: 'driver_issue.reported', recipientId: dispatcherId },
    });
    expect(notes.some((n) => n.title.includes('ปัญหาที่ลูกค้า'))).toBe(true);
    expect(notes.some((n) => n.title.includes('ล่าช้า'))).toBe(true);
    // เที่ยวของคนขับอื่น
    const s2 = await setup();
    const foreign = await sync(s2.token, {
      issues: [issue({ category: 'OTHER', tripId: s.tripId })],
    }).expect(207);
    expect(foreign.body.results[0]).toMatchObject({
      status: 'rejected',
      error: { code: 'not_found' },
    });
  }, 120_000);

  // ---------------------------------------------------------------------------------------------
  // ค่าใช้จ่าย

  it('ค่าใช้จ่าย: น้ำมันเกินถัง / ยอดไม่ตรง / ไม่มีลิตร-เลขไมล์ = rejected · ใบเสร็จตามมา → ผูก · GET expenses ยอดคงเหลือ (string)', async () => {
    const s = await setup();
    const adv = await api(app, admin)
      .post('/v1/cash-advances')
      .send({ driverId: s.driver.id, advanceDate: today, amount: '3000.00', method: 'CASH' })
      .expect(201);
    const fuel = (extra: object) => ({
      clientEventId: randomUUID(),
      occurredAt: at(-10),
      entryType: 'FUEL',
      amount: '1980.28',
      liters: '62.00',
      pricePerLiter: '31.94',
      odometerKm: 245010,
      receiptDocumentId: randomUUID(),
      ...extra,
    });
    const r = await sync(s.token, {
      expenses: [
        fuel({ liters: '450.00', amount: '14373.00' }), // ถัง 200 L
        fuel({ amount: '2100.00' }), // 62 × 31.94 = 1980.28
        fuel({ liters: null }),
        fuel({ odometerKm: null }),
      ],
    }).expect(207);
    expect(
      r.body.results.map(
        (x: { error?: { errors?: { code: string }[] } }) => x.error?.errors?.[0]?.code,
      ),
    ).toEqual(['liters_exceed_tank', 'amount_mismatch', 'required', 'required']);
    // ไม่มีใบเสร็จ = ผิดรูปแบบ
    const noRc = await sync(s.token, { expenses: [fuel({ receiptDocumentId: undefined })] }).expect(
      207,
    );
    expect(noRc.body.results[0].status).toBe('rejected');
    // ถูกต้อง: ใบเสร็จยังไม่มา → รอตรวจ + ผูกเงินเบิกที่เปิดอยู่
    const ok = fuel({});
    const toll = {
      clientEventId: randomUUID(),
      occurredAt: at(-8),
      entryType: 'TOLL',
      amount: '85.00',
      receiptDocumentId: randomUUID(),
    };
    const g = await sync(s.token, { expenses: [ok, toll] }).expect(207);
    expect(g.body.results[0]).toMatchObject({
      kind: 'expense',
      status: 'applied',
      expense: { logNo: expect.stringMatching(/^FX-/), status: 'PENDING' },
    });
    const dup = await sync(s.token, { expenses: [ok] }).expect(207);
    expect(dup.body.results[0]).toMatchObject({
      status: 'duplicate',
      serverId: g.body.results[0].serverId,
    });
    const log = await db.fuelLog.findFirstOrThrow({
      where: { tenantId, clientEventId: ok.clientEventId },
    });
    expect(log).toMatchObject({
      source: 'DRIVER_APP',
      receiptDocumentId: null,
      receiptClientRef: ok.receiptDocumentId,
      cashAdvanceId: uuid('cashAdvance', adv.body.id),
    });
    const list1 = await api(app, s.token).get('/v1/driver/expenses').expect(200);
    expect(list1.body.summary).toEqual({ received: '3000.00', used: '2065.28', balance: '934.72' });
    expect(list1.body.current).toMatchObject({ advanceNo: adv.body.advanceNo });
    expect(list1.body.expenses.map((x: { amount: string }) => x.amount)).toEqual([
      '85.00',
      '1980.28',
    ]);
    expect(list1.body.expenses[1]).toMatchObject({
      entryType: 'FUEL',
      liters: '62.00',
      odometerKm: 245010,
      status: 'PENDING',
      receiptPending: true,
    });
    // ใบเสร็จอัปโหลดเสร็จ → ผูก
    const rc = await upload(s.token, 'RECEIPT', ok.receiptDocumentId, ok.clientEventId);
    const bound = await db.fuelLog.findUniqueOrThrow({ where: { id: log.id } });
    expect(bound).toMatchObject({ receiptDocumentId: rc.uuid, receiptClientRef: null });
    expect(
      (await db.cashAdvanceExpense.findFirstOrThrow({ where: { sourceRefId: log.id } }))
        .receiptDocumentId,
    ).toBe(rc.uuid);
    // ฝ่ายบัญชีปฏิเสธ → แอปเห็นเหตุผล · ยอดใช้ไปลดลง
    await api(app, admin)
      .post(`/v1/fuel-logs/${encodeId('fuelLog', log.id)}/reject`)
      .send({ reason: 'ใบเสร็จอ่านไม่ออก' })
      .expect(200);
    const list2 = await api(app, s.token).get('/v1/driver/expenses').expect(200);
    expect(list2.body.summary).toEqual({ received: '3000.00', used: '85.00', balance: '2915.00' });
    expect(list2.body.expenses[1]).toMatchObject({
      status: 'REJECTED',
      rejectReason: 'ใบเสร็จอ่านไม่ออก',
    });
    // เงินไม่เป็น float ในคำตอบ
    expect(JSON.stringify(list2.body)).not.toMatch(/"(amount|received|used|balance)":\d/);
    // เดือนอื่น = ไม่มีรายการ
    expect(
      (await api(app, s.token).get('/v1/driver/expenses?month=2020-01').expect(200)).body.expenses,
    ).toEqual([]);
    await api(app, s.token).get('/v1/driver/expenses?month=2026-13').expect(422);
  }, 120_000);

  it('UAT 13 ธ.ค.: คนขับไม่มีรถประจำ/ไม่มีเที่ยว → ค่าใช้จ่าย rejected `vehicle_required` (บอกช่อง) + log เหตุผลแบบไม่มีข้อมูลที่กรอก · ยืนยันไม่ส่งได้ (เก็บหลักฐาน ไม่สร้างค่าใช้จ่าย) · ใบเสร็จอัปโหลดตามได้ · รายการที่ยังส่งได้/รับแล้ว ไม่รับ', async () => {
    const URL_ = '/v1/driver/discarded-items';
    const d = await newDriver(admin); // ไม่มีรถประจำ ไม่มีเที่ยว
    const { token } = await driverTokenFor(db, tenantId, uuid('driver', d.id));
    app.get(EntitlementService).invalidate();
    const o = await setup();
    const toll = (extra: object = {}) => ({
      clientEventId: randomUUID(),
      occurredAt: at(-8),
      entryType: 'TOLL',
      amount: '85.00',
      stationName: 'ด่านลับสุดยอด',
      note: 'หมายเหตุของคนขับ',
      receiptDocumentId: randomUUID(),
      ...extra,
    });
    const stuck = toll();
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    let logged: string[];
    try {
      const r = await sync(token, { expenses: [stuck] }).expect(207);
      expect(r.body.results[0]).toMatchObject({
        kind: 'expense',
        clientEventId: stuck.clientEventId,
        status: 'rejected',
        error: {
          code: 'validation_failed',
          status: 422,
          errors: [{ field: 'expenses.0.vehicleId', code: 'vehicle_required' }],
        },
      });
      logged = warn.mock.calls.map((c) => String(c[0])).filter((m) => m.includes('rejected'));
    } finally {
      warn.mockRestore();
    }
    // log: ชนิด / รหัส / ช่อง / คนขับ / clientEventId เท่านั้น
    expect(logged).toHaveLength(1);
    for (const x of [
      'kind=expense',
      'code=validation_failed',
      'status=422',
      'fields=expenses.0.vehicleId:vehicle_required',
      `driverId=${d.id}`,
      `clientEventId=${stuck.clientEventId}`,
    ])
      expect(logged[0]).toContain(x);
    for (const x of ['85.00', 'ด่านลับสุดยอด', 'หมายเหตุของคนขับ', d.name, stuck.receiptDocumentId])
      expect(logged[0]).not.toContain(x);

    const of = (item: { clientEventId: string }, extra: object = {}) => ({
      kind: 'expense',
      clientEventId: item.clientEventId,
      occurredAt: at(-8),
      discardedAt: at(0),
      reason: 'บันทึกใหม่ตอนมีเที่ยว',
      errorCode: 'validation_failed',
      errorStatus: 422,
      item,
      ...extra,
    });
    const code = async (body: object, tk = token) => {
      const r = await api(app, tk).post(URL_).send(body);
      return [r.status, r.body.errors?.[0]?.code ?? r.body.code];
    };
    const reserve = (tk: string, cid: string, kind = 'RECEIPT') =>
      api(app, tk).post('/v1/documents').send({
        clientDocumentId: randomUUID(),
        kind,
        mime: 'image/jpeg',
        bytes: JPEG.length,
        clientEventId: cid,
      });
    // สถานะที่ไม่ใช่ความผิดของรายการ = ไม่รับ · ยังไม่ทิ้ง = แนบใบเสร็จไม่ได้
    for (const errorStatus of [401, 403, 408, 429, 500, 200])
      expect((await code(of(stuck, { errorStatus })))[0], String(errorStatus)).toBe(422);
    await reserve(token, stuck.clientEventId).expect(404);
    // รายการที่ยังส่งได้ (คนขับมีรถ) / รับเข้าระบบแล้ว = 409
    const fine = toll();
    expect(await code(of(fine), o.token)).toEqual([409, 'not_refused']);
    expect(await db.fuelLog.count({ where: { clientEventId: fine.clientEventId } })).toBe(0); // ลองแล้วย้อนทิ้ง
    await sync(o.token, { expenses: [fine] }).expect(207);
    expect(await code(of(fine), o.token)).toEqual([409, 'already_accepted']);

    expect(await code(of(stuck))).toEqual([200, undefined]);
    expect(await code(of(stuck))).toEqual([200, undefined]); // ส่งซ้ำ
    expect(await code(of(stuck), o.token)).toEqual([409, 'client_event_id_conflict']);
    expect(await db.fuelLog.count({ where: { clientEventId: stuck.clientEventId } })).toBe(0);
    const kept = await db.auditLog.findMany({
      where: { entityType: 'driver_queue_item', entityId: stuck.clientEventId },
    });
    expect(kept).toHaveLength(1);
    expect(kept[0]!.after).toMatchObject({ kind: 'expense', errorStatus: 422, item: stuck });
    const h = await api(app, admin).get(`/v1/drivers/${d.id}/history`).expect(200);
    const rows = (h.body.data as { action: string; after: unknown; reason: string }[]).filter(
      (x) => x.action === 'driver.expense_discarded',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      reason: 'บันทึกใหม่ตอนมีเที่ยว',
      after: {
        kind: 'expense',
        clientEventId: stuck.clientEventId,
        entryType: 'TOLL',
        amount: '85.00',
        errorCode: 'validation_failed',
      },
    });
    // ไม่แจ้งผู้จ่ายงาน (ต่างจากใบตรวจรถ)
    expect(await db.notification.count({ where: { tenantId, body: { contains: d.name } } })).toBe(
      0,
    );
    // ใบเสร็จของรายการที่ไม่ส่ง: เจ้าของอัปโหลดตามได้ (เก็บเป็นหลักฐาน) · คนอื่น/ชนิดอื่น ไม่ได้
    await reserve(o.token, stuck.clientEventId).expect(404);
    await reserve(token, stuck.clientEventId, 'DVIR_PHOTO').expect(404);
    const doc = await upload(token, 'RECEIPT', stuck.receiptDocumentId, stuck.clientEventId);
    expect(
      (await db.storedDocument.findUniqueOrThrow({ where: { id: doc.uuid } })).metadata,
    ).toMatchObject({ clientEventId: stuck.clientEventId, discardedQueueItem: true });

    // ทางปกติ: ฝ่ายจัดรถกำหนดรถประจำ → รายการที่ค้างอีกใบ "ส่งซ้ำ" ผ่าน (ไม่ต้องทิ้ง)
    const later = toll();
    expect((await sync(token, { expenses: [later] }).expect(207)).body.results[0].status).toBe(
      'rejected',
    );
    await db.driver.update({
      where: { id: uuid('driver', d.id) },
      data: { defaultVehicleId: uuid('vehicle', o.vehicle.id) },
    });
    expect(await code(of(later))).toEqual([409, 'not_refused']);
    expect((await sync(token, { expenses: [later] }).expect(207)).body.results[0].status).toBe(
      'applied',
    );
  });

  // ---------------------------------------------------------------------------------------------
  // DVIR

  it('ใบตรวจรถที่ระบบไม่รับ (แอป 0.0.2): แจ้งผู้จ่ายงานครั้งเดียว · อ่านได้ในประวัติคนขับ · รูปเห็นในเอกสารแนบ · คนอื่น/ชนิดอื่น/ใบที่ส่งได้ ไม่รับ', async () => {
    const URL_ = '/v1/driver/discarded-items';
    const s = await setup();
    const o = await setup();
    const crit = DVIR_DEFAULT_TEMPLATE.filter((x) => x.critical);
    const [c1, c2] = [crit[0]!, crit[1]!];
    const photo = randomUUID();
    const report = (who = s, bad = true) => ({
      clientEventId: randomUUID(),
      vehicleId: who.vehicle.id,
      inspectedAt: at(-3),
      odometerKm: 1000,
      items: DVIR_DEFAULT_TEMPLATE.map((x) =>
        x.code === c1.code
          ? { itemCode: x.code, status: 'FAIL', note: 'เบรกรั่ว', photoDocumentIds: [photo] }
          : { itemCode: x.code, status: bad && x.code === c2.code ? 'NA' : 'PASS' },
      ),
    });
    const of = (item: { clientEventId: string; [k: string]: unknown }, extra: object = {}) => ({
      kind: 'dvirReport',
      clientEventId: item.clientEventId,
      occurredAt: at(-3),
      discardedAt: at(0),
      reason: 'ตรวจรถใหม่แล้ว',
      errorCode: 'validation_failed',
      errorStatus: 422,
      item,
      ...extra,
    });
    const send = (body: object, token = s.token) => api(app, token).post(URL_).send(body);
    const code = async (body: object, token?: string) => {
      const r = await send(body, token);
      return [r.status, r.body.errors?.[0]?.code ?? r.body.code];
    };
    const notes = () =>
      db.notification.findMany({
        where: { tenantId, templateCode: 'driver.dvir_discarded', recipientId: dispatcherId },
      });
    const reserve = (token: string, cid: string, kind = 'DVIR_PHOTO') =>
      api(app, token).post('/v1/documents').send({
        clientDocumentId: randomUUID(),
        kind,
        mime: 'image/jpeg',
        bytes: JPEG.length,
        clientEventId: cid,
      });

    // ไม่รับ: ชนิดอื่น · ไม่มีเหตุผล · สถานะที่ยังส่งได้ · NUL · รูปแบบผิด · token ผู้ใช้
    const bad = report();
    for (const kind of ['event', 'files', 'issue', 'odometerReading', 'tripResponse'])
      expect((await send(of(bad, { kind }))).status, kind).toBe(422);
    for (const x of [
      { reason: '  ' },
      { errorStatus: 403 },
      { errorStatus: 409 },
      { reason: 'abc\0def' },
      { item: { ...bad, clientEventId: randomUUID() } },
    ])
      expect((await send(of(bad, x))).status, JSON.stringify(x)).toBe(422);
    expect((await send(of(bad), admin)).status).toBe(403);
    // ยังส่งได้ / รับเข้าระบบแล้ว
    const good = report(s, false);
    expect(await code(of(good))).toEqual([409, 'not_refused']);
    await sync(s.token, { dvirReports: [good] }).expect(207);
    expect(await code(of({ ...bad, clientEventId: good.clientEventId }))).toEqual([
      409,
      'already_accepted',
    ]);
    expect(await notes()).toHaveLength(0);
    await reserve(s.token, bad.clientEventId).expect(404);

    const ov = {
      clientEventId: randomUUID(),
      dvirClientEventId: bad.clientEventId,
      reason: 'จำเป็นต้องออกรถส่งของด่วน',
      occurredAt: at(-2),
    };
    const ovBody = of(ov, { kind: 'dvirOverride', errorStatus: 404, errorCode: 'not_found' });
    expect(await code(ovBody)).toEqual([409, 'dvir_not_discarded']);

    await send(of(bad)).expect(200);
    await send(of(bad)).expect(200);
    const [n, ...more] = await notes();
    expect(more).toHaveLength(0);
    for (const x of [s.vehicle.plate, s.driver.name, c1.label, 'เบรกรั่ว', 'ตรวจรถใหม่แล้ว'])
      expect(n!.body).toContain(x);
    expect(n!.link).toBe(`/fleet/drivers?tab=drv&driver=${s.driver.id}`);

    // ประวัติคนขับ (เว็บ)
    const h = await api(app, admin).get(`/v1/drivers/${s.driver.id}/history`).expect(200);
    const rows = (h.body.data as { action: string; after: unknown; reason: string }[]).filter(
      (x) => x.action === 'driver.dvir_discarded',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      reason: 'ตรวจรถใหม่แล้ว',
      after: {
        clientEventId: bad.clientEventId,
        plate: s.vehicle.plate,
        items: expect.arrayContaining([
          expect.objectContaining({
            label: c1.label,
            status: 'FAIL',
            note: 'เบรกรั่ว',
            critical: true,
          }),
          expect.objectContaining({ label: c2.label, status: 'NA' }),
        ]),
      },
    });
    const kept = await db.auditLog.findMany({ where: { entityId: bad.clientEventId } });
    expect(kept.map((x) => (x.after as { item: unknown }).item)).toEqual([bad]);

    // คนขับคนอื่น: ทิ้งใบนี้ / แนบรูป / อ้างใบนี้ ไม่ได้ · บริษัทอื่นไม่เห็น
    expect(await code(of({ ...bad, vehicleId: o.vehicle.id } as typeof bad), o.token)).toEqual([
      409,
      'client_event_id_conflict',
    ]);
    expect(
      await code(of({ ...ov, clientEventId: randomUUID() }, { kind: 'dvirOverride' }), o.token),
    ).toEqual([409, 'dvir_not_discarded']);
    await reserve(o.token, bad.clientEventId).expect(404);
    await reserve(s.token, bad.clientEventId, 'RECEIPT').expect(404);
    const doc = await upload(s.token, 'DVIR_PHOTO', photo, bad.clientEventId);
    const att = async (id: string) =>
      (await api(app, admin).get(`/v1/drivers/${id}/attachments`).expect(200)).body.data;
    expect(await att(s.driver.id)).toMatchObject([{ id: doc.id, attachType: 'DVIR_DISCARDED' }]);
    expect(await att(o.driver.id)).toEqual([]);
    // รูปหลักฐานเอาออกไม่ได้
    const rm = await api(app, admin)
      .post(`/v1/drivers/${s.driver.id}/attachments/remove`)
      .send({ documentId: doc.id, reason: 'ลองเอารูปหลักฐานออก' });
    expect([rm.status, rm.body.errors?.[0]?.code]).toEqual([422, 'not_found']);
    expect(await att(s.driver.id)).toHaveLength(1);

    await send(ovBody).expect(200);
    expect(await notes()).toHaveLength(1);
    // ใบเก่าที่รถไม่ใช่ของคนขับแล้ว (404) ยังทิ้งได้ · เพดานต่อวัน
    const old = { ...report(), vehicleId: o.vehicle.id };
    expect(
      (await sync(s.token, { dvirReports: [old] }).expect(207)).body.results[0].error.status,
    ).toBe(404);
    await send(of(old, { errorStatus: 404, errorCode: 'not_found' })).expect(200);
    for (let i = 3; i < DISCARD_PER_DAY; i++) await send(of(report())).expect(200);
    const over = await send(of(report()));
    expect([over.status, over.body.code]).toEqual([429, 'rate_limited']);
    await send(of(bad)).expect(200); // ส่งซ้ำของเดิมไม่นับ
  });

  it('ใบตรวจรถที่ไม่รับด้วยเหตุอื่น: รถของเที่ยวเปลี่ยน / รถไม่ใช่ของตน / รถปลดระวาง / รูปเกิน → ทิ้งได้ + แจ้งข้อที่ไม่ผ่าน · เวลาล้ำหน้า / ยังรับได้ / error ผิดคาด → ทิ้งไม่ได้ และไม่มีอะไรหลุด', async () => {
    const crit = DVIR_DEFAULT_TEMPLATE.find((x) => x.critical)!;
    const make = (
      vehicleId: string,
      o: { photos?: number; extra?: object; na?: boolean } = {},
    ) => ({
      clientEventId: randomUUID(),
      vehicleId,
      inspectedAt: at(-3),
      odometerKm: 5000,
      items: DVIR_DEFAULT_TEMPLATE.map((x) =>
        x.code === crit.code
          ? {
              itemCode: x.code,
              status: 'FAIL',
              note: 'เบรกรั่วมาก',
              photoDocumentIds: Array.from({ length: o.photos ?? 1 }, () => randomUUID()),
            }
          : { itemCode: x.code, status: o.na && x.critical ? 'NA' : 'PASS' },
      ),
      ...o.extra,
    });
    const discard = async (token: string, item: { clientEventId: string }, errorStatus = 422) => {
      const r = await api(app, token)
        .post('/v1/driver/discarded-items')
        .send({
          kind: 'dvirReport',
          clientEventId: item.clientEventId,
          occurredAt: at(-3),
          discardedAt: at(0),
          reason: 'ตรวจรถใหม่แล้ว',
          errorCode: 'validation_failed',
          errorStatus,
          item,
        });
      return [r.status, r.body.errors?.[0]?.code ?? null];
    };
    const note = (driver: { name: string }) =>
      db.notification.findMany({
        where: {
          tenantId,
          templateCode: 'driver.dvir_discarded',
          recipientId: dispatcherId,
          body: { contains: driver.name },
        },
      });
    const syncErr = async (token: string, item: object) =>
      (await sync(token, { dvirReports: [item] }).expect(207)).body.results[0].error;

    // รถของเที่ยวเปลี่ยนหลังตรวจออฟไลน์
    const a = await setup();
    const other = await newVehicle();
    const swapped = make(a.vehicle.id, { extra: { tripId: a.tripId } });
    await db.trip.update({
      where: { id: uuid('trip', a.tripId) },
      data: { vehicleId: uuid('vehicle', other.id) },
    });
    expect((await syncErr(a.token, swapped)).errors[0].code).toBe('vehicle_mismatch');
    expect(await discard(a.token, swapped)).toEqual([200, null]);
    // ข้อตรวจครบถูกต้อง แต่รถไม่ใช่ของคนขับแล้ว
    const b = await setup();
    const gone = make(other.id);
    expect((await syncErr(b.token, gone)).status).toBe(404);
    expect(await discard(b.token, gone, 404)).toEqual([200, null]);
    // รถปลดระวาง
    const c = await setup();
    await db.vehicle.update({
      where: { id: uuid('vehicle', c.vehicle.id) },
      data: { status: 'RETIRED', retiredAt: new Date(), statusReason: 'ขายออก' },
    });
    const retired = make(c.vehicle.id);
    expect((await syncErr(c.token, retired)).errors[0].code).toBe('vehicle_retired');
    expect(await discard(c.token, retired)).toEqual([200, null]);
    // รูปเกิน → ไม่ผ่านรูปแบบ (DTO) · ช่องแปลกเก็บไว้แต่ปิดค่าลับ
    const e = await setup();
    const six = make(e.vehicle.id, { photos: 6, na: true, extra: { pin: '1234' } });
    const fmt = await syncErr(e.token, six);
    expect(fmt.errors.map((x: { code: string }) => x.code)).toContain('arrayMaxSize');
    expect(await discard(e.token, six)).toEqual([200, null]);
    const kept = await db.auditLog.findFirstOrThrow({
      where: { entityType: 'driver_queue_item', entityId: six.clientEventId },
    });
    expect((kept.after as { item: unknown }).item).toEqual({ ...six, pin: '***' });
    for (const x of [a, b, c, e]) {
      const ns = await note(x.driver);
      expect(ns).toHaveLength(1);
      expect(ns[0]!.body).toContain(`${crit.label} (เบรกรั่วมาก)`);
    }

    // ยังรับได้ (ข้อวิกฤตไม่ผ่านจริง → ตอนลองสร้างใบสั่งซ่อม/เลข/แจ้งเตือน) → ไม่ให้ทิ้ง และไม่เหลืออะไร
    const f = await setup();
    const counts = async () => [
      await db.dvirReport.count({ where: { tenantId } }),
      await db.workOrder.count({ where: { tenantId } }),
      await db.notification.count({ where: { tenantId } }),
      await db.domainEvent.count({ where: { tenantId } }),
      await db.auditLog.count({ where: { tenantId, NOT: { action: 'driver.events_synced' } } }),
      await db.vehicleOdometerReading.count({ where: { tenantId } }),
      await db.storedDocument.count({ where: { tenantId, entityId: { not: null } } }),
      (await db.vehicle.findUniqueOrThrow({ where: { id: uuid('vehicle', f.vehicle.id) } }))
        .odometerKm,
      JSON.stringify(
        await db.documentSequence.findMany({ where: { tenantId }, orderBy: { id: 'asc' } }),
        (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v),
      ),
    ];
    const before = await counts();
    const valid = make(f.vehicle.id);
    expect(await discard(f.token, valid)).toEqual([409, 'not_refused']);
    // เวลาในอนาคต = นาฬิกาเครื่อง หายเองเมื่อถึงเวลา
    const future = make(f.vehicle.id, { extra: { inspectedAt: at(60) } });
    expect((await syncErr(f.token, future)).errors[0].code).toBe('future');
    expect(await discard(f.token, future)).toEqual([409, 'not_refused']);
    // error ผิดคาด = ไม่นับว่าปฏิเสธ
    const spy = vi
      .spyOn(app.get(DriverOpsService), 'applyDvir')
      .mockRejectedValue(new Error('boom'));
    expect((await discard(f.token, make(f.vehicle.id, { na: true })))[0]).toBe(500);
    spy.mockRestore();
    expect(await counts()).toEqual(before);
    // ปฏิเสธหลังเขียนไปแล้วครบทุกอย่าง (ใบ/ใบสั่งซ่อม/แจ้งเตือน/งานหลัง commit): คำขอทิ้ง commit แต่ของที่ลองเขียนต้องไม่เหลือ
    const ops = app.get(DriverOpsService);
    const real = ops.applyDvir.bind(ops);
    let wrote = 0;
    const after = vi.fn(async () => undefined);
    const late = vi.spyOn(ops, 'applyDvir').mockImplementation(async (d) => {
      await real(d);
      wrote = await app.get(DbService).tx.workOrder.count({ where: { tenantId } });
      (requestContext.require().afterCommit ??= []).push(after);
      throw new ProblemException('validation_failed');
    });
    expect(await discard(f.token, make(f.vehicle.id))).toEqual([200, null]);
    late.mockRestore();
    const now = await counts();
    expect(wrote).toBe((before[1] as number) + 1);
    expect(after).not.toHaveBeenCalled();
    for (const i of [0, 1, 3, 5, 6, 7, 8]) expect(now[i]).toEqual(before[i]);
    expect(now[4]).toBe((before[4] as number) + 2); // หลักฐาน 2 แถวของการทิ้งเท่านั้น
    expect(
      await db.notification.count({
        where: {
          tenantId,
          templateCode: 'work_order.reported',
          body: { contains: f.vehicle.plate },
        },
      }),
    ).toBe(0);
    expect(
      (await sync(f.token, { dvirReports: [valid] }).expect(207)).body.results[0],
    ).toMatchObject({
      status: 'applied',
      dvir: { result: 'FAIL', workOrderNo: expect.stringMatching(/^WO-/) },
    });
  });

  it('DVIR: template + doneToday ใน /today · ส่งผ่าน batch (รูปตามมา) · ข้อวิกฤตไม่ผ่าน → ใบสั่งซ่อม + ออกรถด้วยเหตุผล (override) · ตรวจแล้วเที่ยวถัดไปไม่ต้องตรวจซ้ำ', async () => {
    await settings({ 'dvir.required': true });
    const s = await setup();
    const t0 = await api(app, s.token).get('/v1/driver/today').expect(200);
    expect(t0.body.dvir).toEqual({
      required: true,
      vehicleId: s.vehicle.id,
      doneToday: false,
      last: null,
    });
    const tpl = await api(app, s.token).get('/v1/driver/dvir/template').expect(200);
    expect(tpl.body).toMatchObject({
      vehicleId: s.vehicle.id,
      required: true,
      requiredToday: true,
      doneToday: false,
    });
    expect(tpl.body.items).toHaveLength(DVIR_DEFAULT_TEMPLATE.length);
    // รถของคนอื่น = 404
    const otherVehicle = await newVehicle();
    await api(app, s.token)
      .get(`/v1/driver/dvir/template?vehicleId=${otherVehicle.id}`)
      .expect(404);
    const crit = DVIR_DEFAULT_TEMPLATE.find((x) => x.critical)!;
    const photo = randomUUID();
    const report = {
      clientEventId: randomUUID(),
      vehicleId: s.vehicle.id,
      inspectedAt: at(-3),
      odometerKm: 245180,
      items: DVIR_DEFAULT_TEMPLATE.map((x) =>
        x.code === crit.code
          ? { itemCode: x.code, status: 'FAIL', note: 'เบรกมือไม่ทำงาน', photoDocumentIds: [photo] }
          : { itemCode: x.code, status: 'PASS' },
      ),
    };
    // แอป 0.0.2: ข้อวิกฤตที่ยังไม่ตรวจส่งเป็น NA → ไม่รับถาวร → คนขับยืนยันไม่ส่ง (เก็บรายการเดิม ไม่มีใบตรวจรถ) แล้วตรวจใหม่ได้
    const stuckId = randomUUID();
    const stuck = {
      ...report,
      clientEventId: stuckId,
      items: report.items.map((x) =>
        x.itemCode === crit.code ? { itemCode: x.itemCode, status: 'NA' } : x,
      ),
    };
    for (let i = 0; i < 2; i++)
      expect(
        (await sync(s.token, { dvirReports: [stuck] }).expect(207)).body.results[0],
      ).toMatchObject({
        status: 'rejected',
        error: { code: 'validation_failed', status: 422, errors: [{ code: 'critical_na' }] },
      });
    await api(app, s.token)
      .post('/v1/driver/discarded-items')
      .send({
        kind: 'dvirReport',
        clientEventId: stuckId,
        occurredAt: stuck.inspectedAt,
        discardedAt: at(0),
        reason: 'ตรวจรถใหม่',
        errorCode: 'validation_failed',
        errorStatus: 422,
        item: stuck,
      })
      .expect(200);
    expect(await db.dvirReport.count({ where: { clientEventId: stuckId } })).toBe(0);
    expect((await api(app, s.token).get('/v1/driver/today').expect(200)).body.dvir.doneToday).toBe(
      false,
    );
    const r = await sync(s.token, { dvirReports: [report] }).expect(207);
    expect(r.body.results[0]).toMatchObject({
      kind: 'dvirReport',
      status: 'applied',
      dvir: {
        result: 'FAIL',
        criticalDefectCount: 1,
        workOrderNo: expect.stringMatching(/^WO-/),
        overridden: false,
      },
    });
    expect(r.body.results[0].serverId).toMatch(/^dvir_/);
    const row = await db.dvirReport.findFirstOrThrow({
      where: { clientEventId: report.clientEventId },
    });
    expect(row).toMatchObject({ recordedVia: 'APP', attachmentsPending: 1 });
    // รูปตามมา → ผูก
    await upload(s.token, 'DVIR_PHOTO', photo, report.clientEventId);
    expect(
      (await db.dvirReport.findUniqueOrThrow({ where: { id: row.id } })).attachmentsPending,
    ).toBe(0);
    // ส่งซ้ำ = duplicate
    expect(
      (await sync(s.token, { dvirReports: [report] }).expect(207)).body.results[0].status,
    ).toBe('duplicate');
    // ออกรถทั้งที่ไม่ผ่าน: เหตุผลสั้น = rejected · ถูกต้อง = applied · ซ้ำ = duplicate
    const short = await sync(s.token, {
      dvirOverrides: [
        {
          clientEventId: randomUUID(),
          dvirClientEventId: report.clientEventId,
          reason: 'สั้น',
          occurredAt: at(-1),
        },
      ],
    }).expect(207);
    expect(short.body.results[0].status).toBe('rejected');
    const ov = {
      clientEventId: randomUUID(),
      dvirClientEventId: report.clientEventId,
      reason: 'ฝ่ายจัดรถให้ไปซ่อมที่อู่ปลายทาง',
      occurredAt: at(-1),
    };
    const o1 = await sync(s.token, { dvirOverrides: [ov] }).expect(207);
    expect(o1.body.results[0]).toMatchObject({
      kind: 'dvirOverride',
      status: 'applied',
      dvir: { overridden: true },
    });
    expect((await sync(s.token, { dvirOverrides: [ov] }).expect(207)).body.results[0].status).toBe(
      'duplicate',
    );
    expect(
      await db.auditLog.count({
        where: {
          entityId: row.id,
          action: 'dvir_report.overridden',
          actorId: `driver:${uuid('driver', s.driver.id)}`,
        },
      }),
    ).toBe(1);
    const t1 = await api(app, s.token).get('/v1/driver/today').expect(200);
    expect(t1.body.dvir).toMatchObject({
      required: true,
      doneToday: true,
      last: {
        clientEventId: report.clientEventId,
        result: 'FAIL',
        criticalDefectCount: 1,
        overridden: true,
      },
    });
    // เที่ยวที่สองของวัน (รถคันเดิม) ไม่ต้องตรวจซ้ำ
    await trip(s.vehicle, s.driver);
    expect((await api(app, s.token).get('/v1/driver/today').expect(200)).body.dvir.doneToday).toBe(
      true,
    );
    // POST /v1/driver/dvir (ส่งทันที) — ผลเดียวกับ batch
    const single = await api(app, s.token)
      .post('/v1/driver/dvir')
      .send({
        ...report,
        clientEventId: randomUUID(),
        items: DVIR_DEFAULT_TEMPLATE.map((x) => ({ itemCode: x.code, status: 'PASS' })),
        odometerKm: 245190,
      })
      .expect(201);
    expect(single.body).toMatchObject({ result: 'PASS', workOrderId: null, overridden: false });
    await settings({ 'dvir.required': false });
  }, 180_000);

  // ---------------------------------------------------------------------------------------------
  // รับ/ปฏิเสธงาน

  it('review 12 ธ.ค. M-3: รูปหน้าปัดส่งหลังเลขไมล์ปิดเที่ยว (อ้าง clientEventId ของเลขไมล์) → ผูกกับเลขไมล์เมื่ออัปโหลดเสร็จ + audit · รูปชนิดอื่นไม่ผูก · รูปที่สองไม่ทับ', async () => {
    const s = await setup();
    const odo = {
      clientEventId: randomUUID(),
      vehicleId: s.vehicle.id,
      tripId: s.tripId,
      readingKm: 5200,
      occurredAt: at(-2),
    };
    const r = await sync(s.token, { odometerReadings: [odo] }).expect(207);
    expect(r.body.results[0], JSON.stringify(r.body.results[0])).toMatchObject({
      status: 'applied',
    });
    const reading = () =>
      db.vehicleOdometerReading.findFirstOrThrow({
        where: { tenantId, clientEventId: odo.clientEventId },
      });
    // เวลาเครื่องเก็บตามที่ส่ง (ไม่แก้ — DR-13)
    expect((await reading()).readAt.toISOString()).toBe(new Date(odo.occurredAt).toISOString());
    expect((await reading()).photoDocumentId).toBeNull();
    // รูปชนิดอื่นของรายการเดียวกันไม่ผูก
    await upload(s.token, 'ISSUE_PHOTO', randomUUID(), odo.clientEventId);
    expect((await reading()).photoDocumentId).toBeNull();
    const photo = await upload(s.token, 'ODOMETER_PHOTO', randomUUID(), odo.clientEventId);
    const row = await reading();
    expect(row.photoDocumentId).toBe(photo.uuid);
    // ไฟล์ผูกกับเลขไมล์ (entity) + audit ของรถ (ผู้กระทำ = คนขับ)
    expect(await db.storedDocument.findUniqueOrThrow({ where: { id: photo.uuid } })).toMatchObject({
      entityType: 'vehicle_odometer_reading',
      entityId: row.id,
    });
    const audits = () =>
      db.auditLog.findMany({
        where: { tenantId, action: 'vehicle.odometer_photo_attached', entityId: row.vehicleId },
      });
    expect(await audits()).toHaveLength(1);
    expect((await audits())[0]).toMatchObject({
      entityType: 'vehicle',
      actorId: `driver:${uuid('driver', s.driver.id)}`,
      after: { readingId: encodeId('odometerReading', row.id), tripId: s.tripId },
    });
    // รูปที่สองของรายการเดียวกันไม่ทับรูปแรก (ไม่มี audit เพิ่ม)
    await upload(s.token, 'ODOMETER_PHOTO', randomUUID(), odo.clientEventId);
    expect((await reading()).photoDocumentId).toBe(photo.uuid);
    expect(await audits()).toHaveLength(1);
    // นาฬิกาเครื่องล้ำหน้า: ยังปฏิเสธ `future` ตามเดิม (M-4 ยังเปิด — รอ PO · spec/12 §3)
    const ahead = await sync(s.token, {
      odometerReadings: [
        { ...odo, clientEventId: randomUUID(), readingKm: 5300, occurredAt: at(40) },
      ],
    }).expect(207);
    expect(ahead.body.results[0].error.errors[0]).toMatchObject({ code: 'future' });
  }, 120_000);

  it('รับ/ปฏิเสธงาน: ค่าตั้งปิด = ไม่ต้องตอบ + rejected acceptance_disabled · เปิด = PENDING + ตอบภายใน 30 นาที · ปฏิเสธต้องมีเหตุผล + แจ้งผู้จ่ายงาน · ตอบซ้ำต่างจากเดิม = conflict', async () => {
    const s = await setup();
    const t0 = await api(app, s.token).get('/v1/driver/today').expect(200);
    const mine = (b: { trips: { id: string }[] }) =>
      b.trips.find((x) => x.id === s.tripId)! as never as {
        acceptance: { required: boolean; status: string | null; respondBy: string | null };
        vehicle: { tankCapacityL: string | null };
      };
    expect(mine(t0.body).acceptance).toEqual({
      required: false,
      status: null,
      respondBy: null,
      reasonCode: null,
    });
    expect(mine(t0.body).vehicle.tankCapacityL).toBe('200');
    const off = await sync(s.token, {
      tripResponses: [
        { clientEventId: randomUUID(), tripId: s.tripId, response: 'ACCEPT', occurredAt: at(-1) },
      ],
    }).expect(207);
    expect(off.body.results[0]).toMatchObject({
      status: 'rejected',
      error: { errors: [{ code: 'acceptance_disabled' }] },
    });
    expect(await db.driverTripResponse.count({ where: { tenantId } })).toBe(0);

    await settings({ 'driverApp.requireAcceptance': true });
    try {
      const t1 = await api(app, s.token).get('/v1/driver/today').expect(200);
      const a = mine(t1.body).acceptance;
      expect(a).toMatchObject({ required: true, status: 'PENDING' });
      const dispatched = await db.trip.findUniqueOrThrow({ where: { id: uuid('trip', s.tripId) } });
      expect(new Date(a.respondBy!).getTime()).toBe(
        dispatched.dispatchedAt!.getTime() + 30 * 60_000,
      );
      const noReason = await sync(s.token, {
        tripResponses: [
          { clientEventId: randomUUID(), tripId: s.tripId, response: 'REJECT', occurredAt: at(-1) },
        ],
      }).expect(207);
      expect(noReason.body.results[0].error.errors[0]).toMatchObject({
        code: 'required',
        field: 'tripResponses.0.reasonCode',
      });
      const rej = {
        clientEventId: randomUUID(),
        tripId: s.tripId,
        response: 'REJECT',
        reasonCode: 'TOO_FAR',
        note: 'อยู่ระยอง',
        occurredAt: at(-1),
      };
      const r = await sync(s.token, { tripResponses: [rej] }).expect(207);
      expect(r.body.results[0]).toMatchObject({
        kind: 'tripResponse',
        status: 'applied',
        tripResponse: { response: 'REJECT' },
      });
      expect(
        (await sync(s.token, { tripResponses: [rej] }).expect(207)).body.results[0].status,
      ).toBe('duplicate');
      const flip = await sync(s.token, {
        tripResponses: [
          { ...rej, clientEventId: randomUUID(), response: 'ACCEPT', reasonCode: null },
        ],
      }).expect(207);
      expect(flip.body.results[0]).toMatchObject({
        status: 'rejected',
        error: { code: 'conflict' },
      });
      const n = await db.notification.findFirstOrThrow({
        where: { tenantId, templateCode: 'driver.trip_rejected', recipientId: dispatcherId },
      });
      expect(n.body).toContain('อยู่ไกลจุดรับเกินไป');
      // ไม่เปลี่ยนสถานะเที่ยว (DR-03)
      expect(
        (await db.trip.findUniqueOrThrow({ where: { id: uuid('trip', s.tripId) } })).status,
      ).toBe('DISPATCHED');
      const t2 = await api(app, s.token).get('/v1/driver/today').expect(200);
      expect(mine(t2.body).acceptance).toMatchObject({ status: 'REJECTED', reasonCode: 'TOO_FAR' });
      // รับงาน
      const s2 = await setup();
      const acc = await sync(s2.token, {
        tripResponses: [
          {
            clientEventId: randomUUID(),
            tripId: s2.tripId,
            response: 'ACCEPT',
            occurredAt: at(-1),
          },
        ],
      }).expect(207);
      expect(acc.body.results[0].status).toBe('applied');
      // เที่ยวยังไม่ปล่อยรถ = ไม่ต้องตอบ
      const s3 = await setup({ dispatch: false });
      const t3 = await api(app, s3.token).get('/v1/driver/today').expect(200);
      const t3trip = (t3.body.trips as { id: string; acceptance: object }[]).find(
        (x) => x.id === s3.tripId,
      )!;
      expect(t3trip.acceptance).toMatchObject({ required: false, status: null });
    } finally {
      await settings({ 'driverApp.requireAcceptance': false });
    }
  }, 180_000);

  it('หมดเวลาตอบรับ (ปล่อยงาน + 30 นาที): แจ้งผู้จ่ายงานครั้งเดียวต่อเที่ยว + audit · ค่าตั้งปิด = ไม่แจ้ง · ตอบแล้วไม่แจ้ง · ตอบหลังเวลา = รับได้ + late', async () => {
    const svc = app.get(DriverResponseTimeoutService);
    const s = await setup();
    const s2 = await setup();
    const tid = uuid('trip', s.tripId);
    const tid2 = uuid('trip', s2.tripId);
    // ปล่อยงานไปแล้ว 40 นาที
    const old = new Date(Date.now() - 40 * 60_000);
    await db.trip.updateMany({ where: { id: { in: [tid, tid2] } }, data: { dispatchedAt: old } });
    const rows = (id: string) => db.driverTripResponseTimeout.count({ where: { tripId: id } });
    const tripNo = (await db.trip.findUniqueOrThrow({ where: { id: tid } })).tripNo!;
    const notes = () =>
      db.notification.count({
        where: {
          tenantId,
          templateCode: 'driver.trip_no_response',
          recipientId: dispatcherId,
          body: { contains: tripNo },
        },
      });
    // ค่าตั้งปิด (ค่าเริ่ม) = ไม่มีผลข้างเคียง
    await svc.runForTenant(tenantId, new Date());
    expect([await rows(tid), await notes()]).toEqual([0, 0]);
    await settings({ 'driverApp.requireAcceptance': true });
    try {
      // s2 ตอบก่อนตรวจ (ในเวลา) → ไม่แจ้ง
      const ok = await sync(s2.token, {
        tripResponses: [
          {
            clientEventId: randomUUID(),
            tripId: s2.tripId,
            response: 'ACCEPT',
            occurredAt: new Date(old.getTime() + 5 * 60_000).toISOString(),
          },
        ],
      }).expect(207);
      expect(ok.body.results[0].status).toBe('applied');
      expect((await db.driverTripResponse.findFirstOrThrow({ where: { tripId: tid2 } })).late).toBe(
        false,
      );
      expect(await svc.scheduleDue(new Date())).toBeGreaterThanOrEqual(1);
      await svc.runForTenant(tenantId, new Date());
      await svc.runForTenant(tenantId, new Date()); // รันซ้ำ = แจ้งครั้งเดียว
      expect([await rows(tid), await notes(), await rows(tid2)]).toEqual([1, 1, 0]);
      const audit = await db.auditLog.findMany({
        where: { tenantId, entityId: tid, action: 'trip.driver_no_response' },
      });
      expect(audit).toHaveLength(1);
      expect(audit[0]!.after).toMatchObject({ minutes: 30 });
      // สถานะเที่ยวไม่เปลี่ยน (DR-03)
      expect((await db.trip.findUniqueOrThrow({ where: { id: tid } })).status).toBe('DISPATCHED');
      // คนขับตอบหลังเวลา → ยังรับได้ + ธง late (แถว + audit)
      const late = await sync(s.token, {
        tripResponses: [
          { clientEventId: randomUUID(), tripId: s.tripId, response: 'ACCEPT', occurredAt: at(-1) },
        ],
      }).expect(207);
      expect(late.body.results[0].status).toBe('applied');
      expect((await db.driverTripResponse.findFirstOrThrow({ where: { tripId: tid } })).late).toBe(
        true,
      );
      const acc = await db.auditLog.findFirstOrThrow({
        where: { tenantId, entityId: tid, action: 'trip.driver_accepted' },
      });
      expect(acc.after).toMatchObject({ late: true });
      // ไม่มีงานค้างให้ตั้ง job อีก (ทุกเที่ยวที่หมดเวลาแจ้งแล้ว/ตอบแล้ว)
      await svc.runForTenant(tenantId, new Date());
      expect(await notes()).toBe(1);
    } finally {
      await settings({ 'driverApp.requireAcceptance': false });
    }
  }, 180_000);

  // ---------------------------------------------------------------------------------------------
  // แยกบริษัท

  it('แยกบริษัท: คนขับของ B อ้างเที่ยว/รถ/ไฟล์/ใบตรวจของ A ไม่ได้ (404) และไม่เห็นค่าใช้จ่ายของ A', async () => {
    const a = await setup();
    const fuelA = {
      clientEventId: randomUUID(),
      occurredAt: at(-10),
      entryType: 'TOLL',
      amount: '60.00',
      receiptDocumentId: randomUUID(),
    };
    await sync(a.token, { expenses: [fuelA] }).expect(207);
    const photoA = (await upload(a.token, 'ISSUE_PHOTO', randomUUID())).id;
    const vB = await newVehicle(other);
    const dB = await newDriver(other, vB.id);
    const { token: tB } = await driverTokenFor(db, otherId, uuid('driver', dB.id));
    app.get(EntitlementService).invalidate();
    const r = await sync(tB, {
      issues: [
        issue({ category: 'OTHER', tripId: a.tripId }),
        issue({ category: 'OTHER', tripStopId: a.drop }),
        issue({ category: 'BREAKDOWN', photoDocumentIds: [photoA] }),
      ],
      dvirOverrides: [
        {
          clientEventId: randomUUID(),
          dvirClientEventId: randomUUID(),
          reason: 'ทดสอบข้ามบริษัทเท่านั้น',
          occurredAt: at(-1),
        },
      ],
    }).expect(207);
    expect(r.body.results.map((x: { status: string }) => x.status)).toEqual([
      'rejected',
      'rejected',
      'rejected',
      'rejected',
    ]);
    await api(app, tB).get(`/v1/driver/dvir/template?vehicleId=${a.vehicle.id}`).expect(404);
    const ex = await api(app, tB).get('/v1/driver/expenses').expect(200);
    expect(ex.body.expenses).toEqual([]);
    expect(JSON.stringify(ex.body)).not.toContain(fuelA.clientEventId);
    // token ผู้ใช้เว็บเรียก route แอปไม่ได้
    await api(app, admin).get('/v1/driver/expenses').expect(403);
    expect(await db.driverIssue.count({ where: { tenantId: otherId } })).toBe(0);
    // RLS: role แอปในบริษัท B มองไม่เห็นแถวของ A ในตารางใหม่
    expect(await db.driverIssue.count({ where: { tenantId } })).toBeGreaterThan(0);
    expect(await db.driverTripResponse.count({ where: { tenantId } })).toBeGreaterThan(0);
    const seen = await app
      .get(DbService)
      .withTenant(otherId, async (tx) => [
        await tx.driverIssue.count(),
        await tx.driverTripResponse.count(),
        await tx.fuelLog.count({ where: { receiptClientRef: { not: null } } }),
        await tx.driverTripResponseTimeout.count(),
      ]);
    expect(seen).toEqual([0, 0, 0, 0]);
  }, 120_000);
});
