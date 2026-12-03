import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DVIR_DEFAULT_TEMPLATE, SYSTEM_ROLES, type RoleCode } from '@tms/domain';
import { encodeId, tryDecodeId } from '../src/common/ids';
import { requestContext } from '../src/common/request-context';
import { DbService } from '../src/db/db.service';
import { DvirService } from '../src/modules/dvir/dvir.service';
import { createTenantWithDefaults } from '../src/modules/tenants/bootstrap';
import { api, bootApp, platform, tokenFor, truncateAll, validTaxId } from './helpers';

// PNG 1×1
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/**
 * P2D-ST7-T01 ตรวจรถก่อนออก — docs/01 §3.9 `dvir_report`/`dvir_item` + §5.5, docs/04 E2 M7 · plan/14 DR-04
 * เกณฑ์: ข้อวิกฤตไม่ผ่าน → WO 1 ใบ + ยังออกรถได้ผ่าน override · เลขไมล์ถอยหลัง 422 · isolation (isolation.test.ts)
 */
describe('ตรวจรถก่อนออก (DVIR)', () => {
  let app: NestExpressApplication;
  const db = platform();
  let tenantId: string;
  let vt: string;
  let seq = 0;
  const tokens: Partial<Record<RoleCode, string>> = {};

  async function member(role: RoleCode) {
    const r = await db.role.findFirstOrThrow({ where: { tenantId, code: role } });
    const u = await db.appUser.create({
      data: {
        tenantId,
        email: `dv${++seq}-${role}@dvir.test`,
        name: `${role} ${seq}`,
        status: 'ACTIVE',
        locale: 'th',
      },
    });
    await db.userRole.create({ data: { tenantId, userId: u.id, roleId: r.id } });
    tokens[role] = await tokenFor(tenantId, SYSTEM_ROLES[role].permissions.join(' '), u.id);
  }
  const as = (role: RoleCode) => api(app, tokens[role]!);

  const vehicle = async (ownership: 'OWN' | 'SUBCONTRACT' = 'OWN', odometerKm?: number) => {
    const carrierId =
      ownership === 'SUBCONTRACT'
        ? (
            await as('owner')
              .post('/v1/carriers')
              .send({
                legalName: `นายรถร่วม ตรวจ ${++seq}`,
                entityType: 'INDIVIDUAL',
                taxId: validTaxId(80 + seq),
              })
              .expect(201)
          ).body.id
        : undefined;
    return (
      await as('owner')
        .post('/v1/vehicles')
        .send({
          plate: `85-${String(++seq).padStart(4, '0')}`,
          plateProvince: 'TH-10',
          vehicleTypeId: vt,
          ownership,
          ...(carrierId ? { carrierId } : {}),
          ...(odometerKm !== undefined ? { odometerKm } : {}),
        })
        .expect(201)
    ).body as { id: string; plate: string };
  };
  const driver = async (name = `คนขับ ${++seq}`) =>
    (
      await as('owner')
        .post('/v1/drivers')
        .send({
          name,
          phone: `081${String(1_000_000 + ++seq).padStart(7, '0')}`,
          employmentType: 'EMPLOYEE_SALARIED',
          licenceClass: 'T3',
          licenceExpiresOn: '2028-03-31',
        })
        .expect(201)
    ).body.id as string;

  const path = (url: string) => new URL(url).pathname + new URL(url).search;
  const upload = async () => {
    const r = await as('owner')
      .post('/v1/documents')
      .send({ kind: 'POD_PHOTO', mime: 'image/png', bytes: PNG.length, filename: 'รูป.png' })
      .expect(201);
    await request(app.getHttpServer())
      .put(path(r.body.uploadUrl))
      .set('Content-Type', 'application/octet-stream')
      .send(PNG)
      .expect(200);
    return r.body.id as string;
  };

  /** ผลทุกข้อ PASS ยกเว้นที่ระบุ (FAIL = หมายเหตุ + รูป) */
  const items = async (fail: string[] = []) =>
    Promise.all(
      DVIR_DEFAULT_TEMPLATE.map(async (x) =>
        fail.includes(x.code)
          ? {
              itemCode: x.code,
              status: 'FAIL',
              note: `${x.label} ผิดปกติ`,
              photoDocumentIds: [await upload()],
            }
          : { itemCode: x.code, status: 'PASS' },
      ),
    );
  const submit = async (
    v: string,
    d: string,
    fail: string[],
    extra: object = {},
    role: RoleCode = 'dispatcher',
  ) =>
    as(role)
      .post('/v1/dvir-reports')
      .send({
        vehicleId: v,
        driverId: d,
        odometerKm: 182450,
        inspectedAt: new Date(Date.now() - 60_000).toISOString(),
        items: await items(fail),
        ...extra,
      });

  beforeAll(async () => {
    process.env.FILES_ROOT = mkdtempSync(join(tmpdir(), 'tms-files-'));
    await truncateAll();
    app = await bootApp();
    tenantId = (await createTenantWithDefaults(db, { name: 'บริษัท ตรวจรถ' })).id;
    for (const r of ['owner', 'dispatcher', 'accounting', 'viewer'] as const) await member(r);
    vt = (
      await as('owner')
        .post('/v1/vehicle-types')
        .send({ name: '6 ล้อ ตรวจ', vehicleClass: '6W', payloadKg: 6000, minLicenceClass: 'T2' })
        .expect(201)
    ).body.id;
  });
  afterAll(async () => {
    await app.close();
    await db.$disconnect();
  });

  it('checklist ค่าเริ่ม 10 ข้อ + ค่าตั้งต่อประเภทรถ + requiredToday', async () => {
    // ประเภทรถแยก (ค่าตั้งต่อประเภทไม่กระทบ test อื่น)
    const vt2 = (
      await as('owner')
        .post('/v1/vehicle-types')
        .send({ name: 'ห้องเย็น ตรวจ', vehicleClass: '6W', payloadKg: 5000, minLicenceClass: 'T2' })
        .expect(201)
    ).body.id as string;
    const v = (
      await as('owner')
        .post('/v1/vehicles')
        .send({ plate: '85-9999', plateProvince: 'TH-10', vehicleTypeId: vt2, ownership: 'OWN' })
        .expect(201)
    ).body as { id: string };
    const t = (await as('viewer').get(`/v1/dvir-reports/template?vehicleId=${v.id}`).expect(200))
      .body;
    expect(t).toMatchObject({
      vehicleId: v.id,
      source: 'SYSTEM',
      required: false,
      requiredToday: false,
    });
    expect(t.items.map((x: { code: string }) => x.code)).toEqual(
      DVIR_DEFAULT_TEMPLATE.map((x) => x.code),
    );
    expect(t.templateVersion).toMatch(/^v-[0-9a-f]{8}$/);

    // ตั้งบังคับ + checklist ต่อประเภทรถ
    await as('owner')
      .patch('/v1/settings')
      .send({
        values: {
          'dvir.required': true,
          'dvir.template': { [vt2]: [{ code: 'TIRES', label: 'ยาง', critical: true }] },
        },
      })
      .expect(200);
    const t2 = (await as('viewer').get(`/v1/dvir-reports/template?vehicleId=${v.id}`).expect(200))
      .body;
    expect(t2).toMatchObject({
      source: 'VEHICLE_TYPE',
      required: true,
      requiredToday: true,
      items: [{ code: 'TIRES', label: 'ยาง', critical: true }],
    });
    // ค่าตั้งผิดรูป → 422
    await as('owner')
      .patch('/v1/settings')
      .send({ values: { 'dvir.template': { default: [{ code: 'x', label: '', critical: 1 }] } } })
      .expect(422);
    // ตรวจแล้ววันนี้ → ไม่ต้องตรวจซ้ำ
    const d = await driver();
    await as('dispatcher')
      .post('/v1/dvir-reports')
      .send({
        vehicleId: v.id,
        driverId: d,
        odometerKm: 1000,
        items: [{ itemCode: 'TIRES', status: 'PASS' }],
      })
      .expect(201);
    const t3 = (
      await as('viewer')
        .get(`/v1/dvir-reports/template?vehicleId=${v.id}&driverId=${d}`)
        .expect(200)
    ).body;
    expect(t3.requiredToday).toBe(false);
    // คืนค่าตั้ง (test อื่นใช้ checklist ของระบบ)
    await as('owner')
      .patch('/v1/settings')
      .send({ values: { 'dvir.required': false, 'dvir.template': {} } })
      .expect(200);
  });

  it('ข้อวิกฤตไม่ผ่าน → FAIL + ใบสั่งซ่อม REPORTED origin DVIR 1 ใบ + แจ้งผู้จ่ายงาน · ออกรถได้ผ่าน override + เหตุผล + audit', async () => {
    const v = await vehicle();
    const d = await driver('สมศักดิ์ ตรวจดี');
    await db.notification.deleteMany({});
    const r = await submit(v.id, d, ['BRAKES', 'HORN']);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const x = r.body;
    expect(x).toMatchObject({
      result: 'FAIL',
      defectCount: 2,
      criticalDefectCount: 1,
      defectsOpen: true,
      photoCount: 2,
      recordedVia: 'WEB',
      inspectionType: 'PRE_TRIP',
      odometerKm: 182450,
      driver: { id: d, name: 'สมศักดิ์ ตรวจดี' },
      vehicle: { id: v.id },
      overrideReason: null,
      actions: ['override'],
    });
    expect(x.id).toMatch(/^dvir_/);
    expect(x.recordedBy.name).toMatch(/^dispatcher/);
    expect(x.items).toHaveLength(10);
    expect(x.items.find((i: { itemCode: string }) => i.itemCode === 'BRAKES')).toMatchObject({
      status: 'FAIL',
      isCritical: true,
      label: 'เบรกและเบรกมือ',
      note: 'เบรกและเบรกมือ ผิดปกติ',
    });
    // ใบสั่งซ่อมอัตโนมัติ 1 ใบ
    expect(x.workOrder).toMatchObject({ status: 'REPORTED' });
    const wos = (await as('viewer').get(`/v1/work-orders?vehicleId=${v.id}`).expect(200)).body.data;
    expect(wos).toHaveLength(1);
    expect(wos[0]).toMatchObject({
      id: x.workOrder.id,
      origin: 'DVIR',
      workType: 'BREAKDOWN',
      status: 'REPORTED',
      reportedByDriver: { id: d },
    });
    expect(wos[0].symptom).toContain('เบรกและเบรกมือ');
    expect(
      await db.notification.count({ where: { templateCode: 'work_order.reported' } }),
    ).toBeGreaterThan(0);
    // รถยังพร้อมใช้ (ไม่บล็อก — docs/04 E2 M7)
    expect((await as('viewer').get(`/v1/vehicles/${v.id}`).expect(200)).body.status).toBe('ready');
    // domain event dvir.submitted + audit
    const uid = tryDecodeId('dvirReport', x.id)!;
    expect(await db.domainEvent.count({ where: { localId: uid, type: 'dvir.submitted' } })).toBe(1);
    expect(
      await db.auditLog.count({
        where: {
          entityId: uid,
          action: { in: ['dvir_report.created', 'dvir_report.work_order_opened'] },
        },
      }),
    ).toBe(2);

    // override: เหตุผลสั้น 422 · viewer 403 · สำเร็จ = audit + ครั้งเดียว
    await as('dispatcher')
      .post(`/v1/dvir-reports/${x.id}/override`)
      .send({ reason: 'ok' })
      .expect(422);
    await as('viewer')
      .post(`/v1/dvir-reports/${x.id}/override`)
      .send({ reason: 'ลูกค้าเร่งด่วน ช่างตรวจแล้ว' })
      .expect(403);
    const o = (
      await as('dispatcher')
        .post(`/v1/dvir-reports/${x.id}/override`)
        .set('If-Match', `"${x.version}"`)
        .send({ reason: 'ช่างตรวจเบรกแล้ว วิ่งงานเดียวกลับอู่' })
        .expect(200)
    ).body;
    expect(o).toMatchObject({
      overrideReason: 'ช่างตรวจเบรกแล้ว วิ่งงานเดียวกลับอู่',
      actions: [],
    });
    expect(o.overriddenBy.name).toMatch(/^dispatcher/);
    expect(
      await db.auditLog.findFirst({ where: { entityId: uid, action: 'dvir_report.overridden' } }),
    ).toMatchObject({ reason: 'ช่างตรวจเบรกแล้ว วิ่งงานเดียวกลับอู่' });
    await as('dispatcher')
      .post(`/v1/dvir-reports/${x.id}/override`)
      .send({ reason: 'อีกครั้งหนึ่ง' })
      .expect(409);
    // ประวัติ
    const h = (await as('viewer').get(`/v1/dvir-reports/${x.id}/history`).expect(200)).body.data;
    expect(h.map((e: { action: string }) => e.action)).toContain('dvir_report.overridden');
    // ข้อมูลตรวจแก้ไม่ได้ (trigger)
    await expect(
      db.dvirReport.update({ where: { id: uid }, data: { result: 'PASS' } }),
    ).rejects.toThrow();
  });

  it('ข้อไม่วิกฤต → PASS_WITH_DEFECTS ไม่เปิดใบอัตโนมัติ · เปิดใบสั่งซ่อมจากหน้าเว็บได้ครั้งเดียว · ซ่อมเสร็จ = ไม่ค้าง', async () => {
    const v = await vehicle();
    const d = await driver();
    const x = (await submit(v.id, d, ['HORN'])).body;
    expect(x).toMatchObject({
      result: 'PASS_WITH_DEFECTS',
      workOrder: null,
      defectsOpen: true,
      actions: ['open_work_order'],
    });
    expect(
      (await as('viewer').get(`/v1/work-orders?vehicleId=${v.id}`).expect(200)).body.data,
    ).toHaveLength(0);
    await as('accounting').post(`/v1/dvir-reports/${x.id}/work-order`).send({}).expect(403);
    const w = (
      await as('dispatcher')
        .post(`/v1/dvir-reports/${x.id}/work-order`)
        .send({ note: 'ให้ช่างดูสายแตรด้วย' })
        .expect(200)
    ).body;
    expect(w.workOrder.status).toBe('REPORTED');
    expect(w.actions).toEqual([]);
    await as('dispatcher').post(`/v1/dvir-reports/${x.id}/work-order`).send({}).expect(409);
    // ผ่านทั้งหมด → เปิดใบไม่ได้ / override ไม่ได้
    const p = (await submit(v.id, d, [], { odometerKm: 182460 })).body;
    expect(p).toMatchObject({ result: 'PASS', defectCount: 0, defectsOpen: false, actions: [] });
    await as('dispatcher').post(`/v1/dvir-reports/${p.id}/work-order`).send({}).expect(409);
    await as('dispatcher')
      .post(`/v1/dvir-reports/${p.id}/override`)
      .send({ reason: 'ไม่ต้องใช้' })
      .expect(409);
    // ใบสั่งซ่อมซ่อมเสร็จ → ข้อบกพร่องไม่ค้าง (อนุมัติโดยผู้อื่น → เริ่มซ่อม → ซ่อมเสร็จ)
    const woId = w.workOrder.id as string;
    await as('owner')
      .post(`/v1/work-orders/${woId}/approve`)
      .send({ reason: 'ตรวจแล้วตรงอาการ', workshopType: 'INTERNAL' })
      .expect(200);
    await as('owner').post(`/v1/work-orders/${woId}/start`).send({}).expect(200);
    expect((await as('viewer').get(`/v1/dvir-reports/${x.id}`).expect(200)).body.defectsOpen).toBe(
      true,
    );
    await as('owner').post(`/v1/work-orders/${woId}/complete`).send({}).expect(200);
    expect((await as('viewer').get(`/v1/dvir-reports/${x.id}`).expect(200)).body.defectsOpen).toBe(
      false,
    );
  });

  it('เลขไมล์ผิดลำดับ = เก็บใบพร้อมธง (docs/01 §3.9 flag) ไม่ลงประวัติ/ไม่แตะรถ · ผ่าน = ประวัติแหล่ง DVIR + vehicle.odometer_km', async () => {
    const v = await vehicle();
    const vid = tryDecodeId('vehicle', v.id)!;
    await as('owner')
      .post(`/v1/vehicles/${v.id}/odometer`)
      .send({ readingKm: 50000, readAt: new Date(Date.now() - 3600_000).toISOString() })
      .expect(201);
    const d = await driver();
    const back = await submit(v.id, d, [], { odometerKm: 49999 });
    expect(back.status, JSON.stringify(back.body)).toBe(201);
    expect(back.body).toMatchObject({
      odometerKm: 49999,
      odometerFlag: 'BACKWARDS',
      warnings: [{ code: 'odometer_backwards' }],
    });
    expect(
      await db.vehicleOdometerReading.count({ where: { vehicleId: vid, source: 'DVIR' } }),
    ).toBe(0);
    expect((await as('viewer').get(`/v1/vehicles/${v.id}`).expect(200)).body).toMatchObject({
      odometerKm: 50000,
      odometerSource: 'MANUAL',
    });
    expect(
      await db.auditLog.findFirst({
        where: {
          entityId: tryDecodeId('dvirReport', back.body.id)!,
          action: 'dvir_report.created',
        },
      }),
    ).toMatchObject({ reason: 'odometer_backwards: 49999' });
    const ok = (await submit(v.id, d, [], { odometerKm: 50120 })).body;
    expect(ok).toMatchObject({ odometerFlag: null, warnings: [] });
    const veh = (await as('viewer').get(`/v1/vehicles/${v.id}`).expect(200)).body;
    expect(veh).toMatchObject({ odometerKm: 50120, odometerSource: 'DVIR' });
    const rd = await db.vehicleOdometerReading.findFirst({
      where: { vehicleId: vid, source: 'DVIR' },
    });
    expect(rd).toMatchObject({ note: ok.id });
    expect(Number(rd!.readingKm)).toBe(50120);
    // ใบย้อนเวลา (ลำดับถูก) ลงประวัติได้ แต่แหล่งของค่าปัจจุบันยังเป็นของ reading ล่าสุด
    await as('owner').post(`/v1/vehicles/${v.id}/odometer`).send({ readingKm: 50300 }).expect(201);
    const older = (
      await submit(v.id, d, [], {
        odometerKm: 50200,
        inspectedAt: new Date(Date.now() - 30_000).toISOString(),
      })
    ).body;
    expect(older.odometerFlag).toBeNull();
    expect((await as('viewer').get(`/v1/vehicles/${v.id}`).expect(200)).body).toMatchObject({
      odometerKm: 50300,
      odometerSource: 'MANUAL',
    });
  });

  it('validation: ไม่ครบทุกข้อ / ข้อแปลก / ไม่ผ่านไม่มีหมายเหตุหรือรูป / รถร่วม / อนาคต → 422', async () => {
    const v = await vehicle();
    const d = await driver();
    const all = await items([]);
    const send = (body: object) =>
      as('dispatcher')
        .post('/v1/dvir-reports')
        .send({ vehicleId: v.id, driverId: d, odometerKm: 10, items: all, ...body });
    const err = async (body: object) => (await send(body).expect(422)).body.errors[0];
    expect(await err({ items: all.slice(1) })).toMatchObject({
      field: 'items',
      code: 'incomplete',
    });
    expect(await err({ items: [...all, { itemCode: 'ZZZ', status: 'PASS' }] })).toMatchObject({
      code: 'unknown_item',
    });
    expect(await err({ items: [...all, all[0]] })).toMatchObject({ code: 'duplicate' });
    const failNoNote = all.map((x, i) => (i === 0 ? { itemCode: x.itemCode, status: 'FAIL' } : x));
    expect(await err({ items: failNoNote })).toMatchObject({
      field: 'items[0].note',
      code: 'required',
    });
    const failNoPhoto = all.map((x, i) =>
      i === 0 ? { itemCode: x.itemCode, status: 'FAIL', note: 'ยางแบน' } : x,
    );
    expect(await err({ items: failNoPhoto })).toMatchObject({
      field: 'items[0].photoDocumentIds',
      code: 'required',
    });
    expect(await err({ inspectedAt: new Date(Date.now() + 3600_000).toISOString() })).toMatchObject(
      { field: 'inspectedAt', code: 'future' },
    );
    // ข้อวิกฤต NA ไม่ได้ (ระวังไว้ก่อน — OPEN)
    const critNa = all.map((x) =>
      x.itemCode === 'BRAKES' ? { itemCode: 'BRAKES', status: 'NA' } : x,
    );
    expect(await err({ items: critNa })).toMatchObject({ code: 'critical_na' });
    const okNa = all.map((x) => (x.itemCode === 'HORN' ? { itemCode: 'HORN', status: 'NA' } : x));
    await send({ items: okNa, odometerKm: 11 }).expect(201);
    // เที่ยวของรถคันอื่น / ไม่พบ
    expect(await err({ tripId: `trp_${'0'.repeat(32)}` })).toMatchObject({
      field: 'tripId',
      code: 'not_found',
    });
    const other = await vehicle();
    const ov = await db.vehicle.findUniqueOrThrow({
      where: { id: tryDecodeId('vehicle', other.id)! },
    });
    const tr = await db.trip.create({
      data: {
        tenantId,
        tripNo: `TRP-DV-${++seq}`,
        tripDate: new Date('2026-11-01'),
        vehicleId: ov.id,
        vehicleTypeId: ov.vehicleTypeId,
        vehiclePlateSnapshot: ov.plate,
        vehicleTypeSnapshot: '6 ล้อ',
      },
    });
    expect(await err({ tripId: encodeId('trip', tr.id) })).toMatchObject({
      field: 'tripId',
      code: 'vehicle_mismatch',
    });
    // วันที่ไม่จริง → 422 (ไม่ใช่ 500)
    for (const q of [
      '/daily?date=2026-13-01',
      '/daily?date=2026-02-30',
      '?from=2026-02-30',
      '?to=2026-13-01',
    ])
      expect((await as('viewer').get(`/v1/dvir-reports${q}`)).status).toBe(422);
    const sub = await vehicle('SUBCONTRACT');
    expect(await err({ vehicleId: sub.id })).toMatchObject({ code: 'subcontract_vehicle' });
    // ไม่มีสิทธิ์เขียน
    await as('viewer')
      .post('/v1/dvir-reports')
      .send({ vehicleId: v.id, driverId: d, odometerKm: 10, items: all })
      .expect(403);
  });

  it('แอปคนขับ (service submit): clientEventId ซ้ำ = ใบเดิม WO ใบเดียว · overrideReason ตอนส่ง · driverDeviceId', async () => {
    const v = await vehicle();
    const d = await driver('ประยุทธ แอปดี');
    const photo = tryDecodeId('document', await upload())!;
    const deviceId = randomUUID();
    const run = (clientEventId: string) =>
      app.get(DbService).withTenant(tenantId, (tx) =>
        requestContext.run(
          {
            requestId: randomUUID(),
            tenantId,
            actorId: `driver:${tryDecodeId('driver', d)}`,
            locale: 'th',
            tx,
          },
          () =>
            app.get(DvirService).submit({
              clientEventId,
              vehicleId: tryDecodeId('vehicle', v.id)!,
              driverId: tryDecodeId('driver', d)!,
              driverDeviceId: deviceId,
              inspectedAt: new Date(Date.now() - 120_000),
              odometerKm: 77000,
              lat: 13.6372,
              lng: 100.7154,
              items: DVIR_DEFAULT_TEMPLATE.map((x) =>
                x.code === 'TIRES'
                  ? {
                      itemCode: x.code,
                      status: 'FAIL' as const,
                      note: 'ยางหลังซ้ายบวม',
                      photoDocumentIds: [photo],
                    }
                  : { itemCode: x.code, status: 'PASS' as const },
              ),
              overrideReason: 'ต้องส่งของด่วน แจ้งฝ่ายจัดรถแล้ว',
              via: 'APP',
            }),
        ),
      );
    const key = randomUUID();
    const a = await run(key);
    const b = await run(key);
    expect(a.created).toBe(true);
    expect(b.created).toBe(false);
    expect(b.row.id).toBe(a.row.id);
    expect(a.row).toMatchObject({
      recordedVia: 'APP',
      driverDeviceId: deviceId,
      result: 'FAIL',
      overrideReason: 'ต้องส่งของด่วน แจ้งฝ่ายจัดรถแล้ว',
    });
    expect(
      await db.workOrder.count({
        where: { vehicleId: tryDecodeId('vehicle', v.id)!, origin: 'DVIR' },
      }),
    ).toBe(1);
    const wo = await db.workOrder.findFirstOrThrow({ where: { id: a.row.workOrderId! } });
    expect(wo).toMatchObject({ reportedVia: 'APP', reportedByDriverId: tryDecodeId('driver', d) });
    const dto = (await as('viewer').get(`/v1/dvir-reports?vehicleId=${v.id}`).expect(200)).body
      .data;
    expect(dto).toHaveLength(1);
    expect(dto[0]).toMatchObject({ recordedVia: 'APP', recordedBy: null, lat: 13.6372 });
    expect(dto[0].overriddenBy.id).toBe(`driver:${tryDecodeId('driver', d)}`);
  });

  it('ผลประจำวัน: 1 แถวต่อรถบริษัท · ยังไม่ตรวจ = คนขับประจำรถ · badge เมนู = การ์ดไม่ผ่าน', async () => {
    const day = (await as('viewer').get('/v1/dvir-reports/daily').expect(200)).body;
    const own = (await db.vehicle.count({
      where: { tenantId, ownership: 'OWN', deletedAt: null },
    })) as number;
    expect(day.rows).toHaveLength(own);
    expect(day.summary.vehicles).toBe(own);
    expect(day.summary.inspected + day.summary.notInspected).toBe(own);
    const failedOpen = day.rows.filter(
      (r: { report: { result: string; defectsOpen: boolean } | null }) =>
        r.report?.result === 'FAIL' && r.report.defectsOpen,
    ).length;
    expect(failedOpen).toBeGreaterThan(0);
    const badges = (await as('viewer').get('/v1/me/badges').expect(200)).body.data as {
      key: string;
      count: number;
    }[];
    expect(badges.find((b) => b.key === 'dvr')?.count).toBe(day.summary.failed);
    // วันอื่น = ยังไม่ตรวจทั้งหมด
    const old = (await as('viewer').get('/v1/dvir-reports/daily?date=2026-01-01').expect(200)).body;
    expect(old.summary).toMatchObject({ inspected: 0, notInspected: own });
    // รายการ + กรองผล + cursor
    const fails = (await as('viewer').get('/v1/dvir-reports?result=FAIL&limit=1').expect(200)).body;
    expect(fails.data).toHaveLength(1);
    expect(fails.hasMore).toBe(true);
    const next = (
      await as('viewer')
        .get(`/v1/dvir-reports?result=FAIL&limit=1&cursor=${fails.nextCursor}`)
        .expect(200)
    ).body;
    expect(next.data[0].id).not.toBe(fails.data[0].id);
    await as('viewer').get('/v1/dvir-reports?cursor=bad').expect(422);
  });

  it('ข้อวิกฤตไม่ผ่านซ้ำขณะใบสั่งซ่อมจาก DVIR ยังเปิด → ผูกใบเดิม ไม่เปิดใหม่/ไม่แจ้งซ้ำ · WO มีเลขไมล์ ลิงก์กลับ และรูปของใบตรวจ', async () => {
    const v = await vehicle();
    const d = await driver();
    const a = (await submit(v.id, d, ['TIRES'], { odometerKm: 90000 })).body;
    await db.notification.deleteMany({});
    const b = (
      await submit(v.id, d, ['LIGHTS'], {
        odometerKm: 90010,
        inspectedAt: new Date(Date.now() - 30_000).toISOString(),
      })
    ).body;
    expect(b.workOrder.id).toBe(a.workOrder.id);
    expect(
      await db.workOrder.count({
        where: { vehicleId: tryDecodeId('vehicle', v.id)!, origin: 'DVIR' },
      }),
    ).toBe(1);
    expect(await db.notification.count({ where: { templateCode: 'work_order.reported' } })).toBe(0);
    expect(
      await db.auditLog.count({
        where: {
          entityId: tryDecodeId('dvirReport', b.id)!,
          action: 'dvir_report.work_order_linked',
        },
      }),
    ).toBe(1);
    const wo = (await as('viewer').get(`/v1/work-orders/${a.workOrder.id}`).expect(200)).body;
    expect(wo).toMatchObject({ odometerKm: 90000, dvirReportId: a.id });
    // รูปข้อบกพร่องของทั้งสองใบตรวจ (ข้อละ 1 รูป)
    expect(wo.photos.length).toBe(2);
    // เลขไมล์ของใบสั่งซ่อมไม่ลงประวัติซ้ำ
    expect(
      await db.vehicleOdometerReading.count({
        where: { vehicleId: tryDecodeId('vehicle', v.id)!, source: 'WORK_ORDER' },
      }),
    ).toBe(0);
  });

  it('ส่งพร้อมกันด้วย clientEventId เดียว → 1 ใบ / 1 ใบสั่งซ่อม · clientEventId เดิมคนละรถ → 409', async () => {
    const v = await vehicle();
    const d = await driver();
    const body = {
      clientEventId: randomUUID(),
      vehicleId: v.id,
      driverId: d,
      odometerKm: 1000,
      items: await items(['BRAKES']),
    };
    const rs = await Promise.all(
      [1, 2, 3].map(() => as('dispatcher').post('/v1/dvir-reports').send(body)),
    );
    expect(rs.map((r) => r.status).sort()).toEqual([200, 200, 201]);
    expect(new Set(rs.map((r) => r.body.id)).size).toBe(1);
    expect(await db.dvirReport.count({ where: { vehicleId: tryDecodeId('vehicle', v.id)! } })).toBe(
      1,
    );
    expect(await db.workOrder.count({ where: { vehicleId: tryDecodeId('vehicle', v.id)! } })).toBe(
      1,
    );
    const v2 = await vehicle();
    const c = await as('dispatcher')
      .post('/v1/dvir-reports')
      .send({ ...body, vehicleId: v2.id, items: await items([]) });
    expect(c.status).toBe(409);
    expect(c.body.errors[0]).toMatchObject({ code: 'client_event_id_conflict' });
  });

  it('สิทธิ์: actions ว่างเมื่อไม่มีสิทธิ์เขียน', async () => {
    const v = await vehicle();
    const d = await driver();
    const x = (await submit(v.id, d, ['HORN'])).body;
    expect(x.actions).toEqual(['open_work_order']);
    expect((await as('viewer').get(`/v1/dvir-reports/${x.id}`).expect(200)).body.actions).toEqual(
      [],
    );
  });

  it('แอป: รูปที่ยังไม่มา (ไฟล์ PENDING / clientDocumentId) นับ attachmentsPending แล้วผูกเมื่อไฟล์มา · เว็บต้อง READY', async () => {
    const v = await vehicle();
    const d = await driver();
    // ไฟล์จองแล้วแต่ยังไม่อัปโหลด (PENDING)
    const pend = await as('owner')
      .post('/v1/documents')
      .send({ kind: 'POD_PHOTO', mime: 'image/png', bytes: PNG.length, filename: 'ยาง.png' })
      .expect(201);
    const pendId = tryDecodeId('document', pend.body.id)!;
    // เว็บอ้างไฟล์ PENDING ไม่ได้
    const w = await as('dispatcher')
      .post('/v1/dvir-reports')
      .send({
        vehicleId: v.id,
        driverId: d,
        odometerKm: 5,
        items: DVIR_DEFAULT_TEMPLATE.map((x) =>
          x.code === 'HORN'
            ? {
                itemCode: x.code,
                status: 'FAIL',
                note: 'แตรเสีย',
                photoDocumentIds: [pend.body.id],
              }
            : { itemCode: x.code, status: 'PASS' },
        ),
      });
    expect(w.status).toBe(422);
    expect(w.body.errors[0]).toMatchObject({ code: 'invalid_file' });
    const clientDoc = randomUUID();
    const inCtx = <T>(fn: (svc: DvirService) => Promise<T>) =>
      app.get(DbService).withTenant(tenantId, (tx) =>
        requestContext.run(
          {
            requestId: randomUUID(),
            tenantId,
            actorId: `driver:${tryDecodeId('driver', d)}`,
            locale: 'th',
            tx,
          },
          () => fn(app.get(DvirService)),
        ),
      );
    const { row } = await inCtx((svc) =>
      svc.submit({
        clientEventId: randomUUID(),
        vehicleId: tryDecodeId('vehicle', v.id)!,
        driverId: tryDecodeId('driver', d)!,
        odometerKm: 6,
        items: DVIR_DEFAULT_TEMPLATE.map((x) =>
          x.code === 'HORN'
            ? {
                itemCode: x.code,
                status: 'FAIL' as const,
                note: 'แตรเสีย',
                photoDocumentIds: [pendId],
              }
            : x.code === 'SEATBELT'
              ? {
                  itemCode: x.code,
                  status: 'FAIL' as const,
                  note: 'เข็มขัดล็อกไม่ได้',
                  pendingClientDocumentIds: [clientDoc],
                }
              : { itemCode: x.code, status: 'PASS' as const },
        ),
        via: 'APP',
      }),
    );
    expect(row.attachmentsPending).toBe(2);
    expect(await inCtx((svc) => svc.pendingReportIds(tryDecodeId('driver', d)!))).toEqual([row.id]);
    // อัปโหลดไฟล์แรกเสร็จ → เหลือ 1
    await request(app.getHttpServer())
      .put(new URL(pend.body.uploadUrl).pathname + new URL(pend.body.uploadUrl).search)
      .set('Content-Type', 'application/octet-stream')
      .send(PNG)
      .expect(200);
    expect(await inCtx((svc) => svc.refreshAttachments(row.id))).toBe(1);
    // resolve ได้ไฟล์ที่ไม่ผ่านเกณฑ์ (ผูกกับรายการอื่นแล้ว) → ไม่ผูก ยังรอ · version ไม่เปลี่ยน
    const taken = tryDecodeId('document', await upload())!;
    await db.storedDocument.update({
      where: { id: taken },
      data: { entityType: 'work_order', entityId: randomUUID() },
    });
    const v0 = (await db.dvirReport.findUniqueOrThrow({ where: { id: row.id } })).version;
    expect(
      await inCtx((svc) =>
        svc.refreshAttachments(row.id, async (ids) => new Map(ids.map((c) => [c, taken]))),
      ),
    ).toBe(1);
    expect((await db.dvirReport.findUniqueOrThrow({ where: { id: row.id } })).version).toBe(v0);
    // ไฟล์ของ clientDocumentId มา (งานไฟล์ของแอปเป็นผู้ resolve) → 0 + ผูกกับใบ + version/audit
    const late = tryDecodeId('document', await upload())!;
    expect(
      await inCtx((svc) =>
        svc.refreshAttachments(row.id, async (ids) => new Map(ids.map((c) => [c, late]))),
      ),
    ).toBe(0);
    expect((await db.dvirReport.findUniqueOrThrow({ where: { id: row.id } })).version).toBe(v0 + 1);
    expect(
      await db.auditLog.count({
        where: { entityId: row.id, action: 'dvir_report.attachments_added' },
      }),
    ).toBe(1);
    const dto = (
      await as('viewer')
        .get(`/v1/dvir-reports/${encodeId('dvirReport', row.id)}`)
        .expect(200)
    ).body;
    expect(dto).toMatchObject({ attachmentsPending: 0, photoCount: 2 });
    expect((await db.storedDocument.findUniqueOrThrow({ where: { id: late } })).entityId).toBe(
      row.id,
    );
  });
  it('แอป: ลายเซ็นที่ยังไม่มา (clientDocumentId / ไฟล์ PENDING) นับใน attachmentsPending แล้วผูกเมื่อไฟล์มา · เว็บต้อง READY', async () => {
    const v = await vehicle();
    const d = await driver();
    const inCtx = <T>(fn: (svc: DvirService) => Promise<T>) =>
      app.get(DbService).withTenant(tenantId, (tx) =>
        requestContext.run(
          {
            requestId: randomUUID(),
            tenantId,
            actorId: `driver:${tryDecodeId('driver', d)}`,
            locale: 'th',
            tx,
          },
          () => fn(app.get(DvirService)),
        ),
      );
    const base = {
      vehicleId: tryDecodeId('vehicle', v.id)!,
      driverId: tryDecodeId('driver', d)!,
      items: DVIR_DEFAULT_TEMPLATE.map((x) => ({ itemCode: x.code, status: 'PASS' as const })),
      via: 'APP' as const,
    };
    // clientDocumentId
    const sigClient = randomUUID();
    const a = await inCtx((svc) =>
      svc.submit({
        ...base,
        clientEventId: randomUUID(),
        odometerKm: 10,
        signatureClientDocumentId: sigClient,
      }),
    );
    expect(a.row.attachmentsPending).toBe(1);
    const sig = await as('owner')
      .post('/v1/documents')
      .send({ kind: 'SIGNATURE', mime: 'image/png', bytes: PNG.length, filename: 'sig.png' })
      .expect(201);
    await request(app.getHttpServer())
      .put(new URL(sig.body.uploadUrl).pathname + new URL(sig.body.uploadUrl).search)
      .set('Content-Type', 'application/octet-stream')
      .send(PNG)
      .expect(200);
    const sigId = tryDecodeId('document', sig.body.id)!;
    // รูป (ชนิดไม่ใช่ลายเซ็น) ไม่ผูกเป็นลายเซ็น
    const photo = tryDecodeId('document', await upload())!;
    expect(
      await inCtx((svc) =>
        svc.refreshAttachments(a.row.id, async (ids) => new Map(ids.map((c) => [c, photo]))),
      ),
    ).toBe(1);
    expect(
      await inCtx((svc) =>
        svc.refreshAttachments(a.row.id, async (ids) => new Map(ids.map((c) => [c, sigId]))),
      ),
    ).toBe(0);
    const r = await db.dvirReport.findUniqueOrThrow({ where: { id: a.row.id } });
    expect(r).toMatchObject({
      signatureDocumentId: sigId,
      signatureClientDocumentId: null,
      attachmentsPending: 0,
    });
    // ไฟล์ลายเซ็น PENDING
    const sig2 = await as('owner')
      .post('/v1/documents')
      .send({ kind: 'SIGNATURE', mime: 'image/png', bytes: PNG.length, filename: 'sig2.png' })
      .expect(201);
    const b = await inCtx((svc) =>
      svc.submit({
        ...base,
        clientEventId: randomUUID(),
        odometerKm: 11,
        signatureDocumentId: tryDecodeId('document', sig2.body.id)!,
      }),
    );
    expect(b.row.attachmentsPending).toBe(1);
    // เว็บอ้างลายเซ็น PENDING ไม่ได้
    const w = await as('dispatcher')
      .post('/v1/dvir-reports')
      .send({
        vehicleId: v.id,
        driverId: d,
        odometerKm: 12,
        items: DVIR_DEFAULT_TEMPLATE.map((x) => ({ itemCode: x.code, status: 'PASS' })),
        signatureDocumentId: sig2.body.id,
      });
    expect(w.status).toBe(422);
    expect(w.body.errors[0]).toMatchObject({ field: 'signatureDocumentId' });
  });
});
