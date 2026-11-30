import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SYSTEM_ROLES, type RoleCode } from '@tms/domain';
import { Clock } from '../src/common/clock';
import { tryDecodeId } from '../src/common/ids';
import { requestContext } from '../src/common/request-context';
import { DbService } from '../src/db/db.service';
import { createTenantWithDefaults } from '../src/modules/tenants/bootstrap';
import { bangkokToday } from '../src/modules/vehicle-documents/expiry';
import {
  bangkokMonthRange,
  WorkOrdersService,
} from '../src/modules/work-orders/work-orders.service';
import { api, bootApp, platform, tokenFor, truncateAll, validTaxId } from './helpers';

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
// PNG 1×1
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/**
 * P2D-ST5-T01 ใบสั่งซ่อม — docs/01 §3.8 + §4.6 (state machine), docs/04 B2 ส่วน 4, spec/06 FLT-E · plan/14 DR-23
 * เกณฑ์: test state machine ทุก transition + เหตุผล · isolation (isolation.test.ts) · vehicle.status เปลี่ยนตาม docs
 */
describe('ใบสั่งซ่อม (work orders)', () => {
  let app: NestExpressApplication;
  const db = platform();
  let tenantId: string;
  let otherTenant: string;
  let vt: string;
  let seq = 0;
  const users: Partial<Record<RoleCode, string>> = {};
  const tokens: Partial<Record<RoleCode, string>> = {};

  async function member(role: RoleCode) {
    const r = await db.role.findFirstOrThrow({ where: { tenantId, code: role } });
    const u = await db.appUser.create({
      data: {
        tenantId,
        email: `wo${++seq}-${role}@wo.test`,
        name: `${role} ${seq}`,
        status: 'ACTIVE',
        locale: 'th',
      },
    });
    await db.userRole.create({ data: { tenantId, userId: u.id, roleId: r.id } });
    users[role] = u.id;
    tokens[role] = await tokenFor(tenantId, SYSTEM_ROLES[role].permissions.join(' '), u.id);
  }
  const as = (role: RoleCode) => api(app, tokens[role]!);

  const vehicle = async (extra: object = {}) =>
    (
      await as('owner')
        .post('/v1/vehicles')
        .send({
          plate: `83-${String(++seq).padStart(4, '0')}`,
          plateProvince: 'TH-10',
          vehicleTypeId: vt,
          ownership: 'OWN',
          ...extra,
        })
        .expect(201)
    ).body as { id: string; plate: string };
  const vehicleStatus = async (id: string) =>
    (await as('owner').get(`/v1/vehicles/${id}`).expect(200)).body.status as string;

  const open = async (vehicleId: string, extra: object = {}, role: RoleCode = 'dispatcher') =>
    (
      await as(role)
        .post('/v1/work-orders')
        .send({ vehicleId, workType: 'BREAKDOWN', symptom: 'แอร์ไม่เย็น มีแต่ลมร้อน', ...extra })
        .expect(201)
    ).body;
  /** เหตุผลมาตรฐานหมวด WORK_ORDER_REJECT (ค่าเริ่มต้นของ tenant) */
  const rejectCode = async (code: string) =>
    (
      (await as('owner').get('/v1/reason-codes?category=WORK_ORDER_REJECT&limit=50').expect(200))
        .body.data as { id: string; code: string }[]
    ).find((r) => r.code === code)!.id;
  const act = (role: RoleCode, id: string, action: string, body: object = {}) =>
    as(role).post(`/v1/work-orders/${id}/${action}`).send(body);
  const approve = (id: string, body: object = {}) =>
    act('approver', id, 'approve', {
      reason: 'ตรวจแล้วตรงอาการ',
      workshopType: 'INTERNAL',
      ...body,
    });

  const path = (url: string) => new URL(url).pathname + new URL(url).search;
  const upload = async (kind = 'RECEIPT', mime = 'application/pdf', body = PDF) => {
    const r = await as('owner')
      .post('/v1/documents')
      .send({ kind, mime, bytes: body.length, filename: 'ใบเสร็จอู่.pdf' })
      .expect(201);
    await request(app.getHttpServer())
      .put(path(r.body.uploadUrl))
      .set('Content-Type', 'application/octet-stream')
      .send(body)
      .expect(200);
    return r.body.id as string;
  };

  beforeAll(async () => {
    process.env.FILES_ROOT = mkdtempSync(join(tmpdir(), 'tms-files-'));
    await truncateAll();
    app = await bootApp();
    tenantId = (await createTenantWithDefaults(db, { name: 'บริษัท ใบสั่งซ่อม' })).id;
    otherTenant = (await createTenantWithDefaults(db, { name: 'บริษัท อื่น' })).id;
    for (const r of ['owner', 'dispatcher', 'approver', 'manager', 'viewer', 'accounting'] as const)
      await member(r);
    vt = (
      await as('owner')
        .post('/v1/vehicle-types')
        .send({ name: '6 ล้อ ซ่อม', vehicleClass: '6W', payloadKg: 6000, minLicenceClass: 'T2' })
        .expect(201)
    ).body.id;
  });
  afterAll(async () => {
    app.get(Clock).set(null);
    await app.close();
    await db.$disconnect();
  });

  it('เปิดใบ: REPORTED + เลข WO-YYMM-NNNN + เลขไมล์ลงประวัติรถ (WORK_ORDER) + audit/event + แจ้งผู้จ่ายงานและผู้อนุมัติ', async () => {
    const v = await vehicle();
    await as('owner').post(`/v1/vehicles/${v.id}/odometer`).send({ readingKm: 182340 }).expect(201);
    // ไม่กรอกเลขไมล์ = null (ไม่เดาจากเลขไมล์ปัจจุบันของรถ)
    const plain = await open(v.id);
    expect(plain.odometerKm).toBeNull();
    // ถอยหลังจากครั้งก่อน → 422 (กฎเดียวกับบันทึกมือ — docs/01 §3.8)
    const back = await as('dispatcher')
      .post('/v1/work-orders')
      .send({ vehicleId: v.id, workType: 'BREAKDOWN', symptom: 'แอร์ไม่เย็น', odometerKm: 182000 })
      .expect(422);
    expect(back.body.errors[0]).toMatchObject({ field: 'odometerKm', code: 'odometer_backwards' });
    const w = await open(v.id, {
      priority: 'URGENT',
      estimatedAmount: '4500.5',
      odometerKm: 182400,
    });
    // เลขไมล์ของใบ → vehicle.odometer_km + ประวัติแหล่ง WORK_ORDER
    expect((await as('owner').get(`/v1/vehicles/${v.id}`).expect(200)).body.odometerKm).toBe(
      182400,
    );
    const rd = await db.vehicleOdometerReading.findFirst({
      where: { vehicleId: tryDecodeId('vehicle', v.id)!, source: 'WORK_ORDER' },
    });
    expect(rd).toMatchObject({ note: w.woNo });
    expect(Number(rd!.readingKm)).toBe(182400);
    expect(w).toMatchObject({
      status: 'REPORTED',
      origin: 'MANUAL',
      workType: 'BREAKDOWN',
      priority: 'URGENT',
      reportedVia: 'WEB',
      odometerKm: 182400,
      estimatedAmount: '4500.50',
      totalAmount: null,
      vehicle: { id: v.id, plate: v.plate },
      reportedBy: { name: expect.stringContaining('dispatcher') },
      actions: ['approve', 'reject', 'cancel'],
    });
    expect(w.id).toMatch(/^wo_[0-9a-f]{32}$/);
    const yymm = bangkokToday().slice(2, 7).replace('-', '');
    const yy = String(Number(bangkokToday().slice(0, 4)) + 543).slice(-2);
    expect(w.woNo).toMatch(new RegExp(`^WO-${yy}${yymm.slice(2)}-\\d{4}$`));
    const id = tryDecodeId('workOrder', w.id)!;
    expect(await db.auditLog.count({ where: { entityId: id, action: 'work_order.created' } })).toBe(
      1,
    );
    expect(await db.domainEvent.count({ where: { localId: id, type: 'work_order.created' } })).toBe(
      1,
    );
    const notes = await db.notification.findMany({
      where: { templateCode: 'work_order.reported', channel: 'in_app' },
    });
    const to = new Set(notes.map((n) => n.recipientId));
    // ผู้รับ: trips:dispatch (owner, manager, dispatcher) + work-orders:approve (owner, manager, approver) — ไม่ใช่ viewer/บัญชี
    // (ผู้เปิดเองถูกตัดเฉพาะ token ผู้ใช้จริง `pt=user` — token dev ของ test ไม่ตัด: selfExclude เดิมของศูนย์แจ้งเตือน)
    expect(to).toEqual(new Set([users.owner, users.manager, users.approver, users.dispatcher]));
    expect(notes[0]!.title).toBe('ใบสั่งซ่อมรออนุมัติ');
    expect(notes.some((n) => n.body.includes(w.woNo) && n.body.includes('ด่วน'))).toBe(true);
    // เลขรันต่อ
    const w2 = await open(v.id);
    expect(Number(w2.woNo.slice(-4))).toBe(Number(w.woNo.slice(-4)) + 1);
    // docs/04 G sub-resource ของรถ = รายการเดียวกับ ?vehicleId=
    const sub = await as('viewer').get(`/v1/vehicles/${v.id}/work-orders?limit=50`).expect(200);
    const viaQuery = await as('viewer')
      .get(`/v1/work-orders?vehicleId=${v.id}&limit=50`)
      .expect(200);
    expect(sub.body.data.map((x: { id: string }) => x.id)).toEqual(
      viaQuery.body.data.map((x: { id: string }) => x.id),
    );
    expect(sub.body.data).toHaveLength(3);
    await as('viewer')
      .get(`/v1/vehicles/veh_${'0'.repeat(32)}/work-orders`)
      .expect(404);
  });

  it('ตรวจข้อมูล: รถร่วม/ปลดระวาง/ไม่พบ → 422 · อาการ < 5 ตัว · อู่ภายนอกไม่มีชื่อ · รูปต้องเป็นรูปที่อัปโหลดแล้ว', async () => {
    const carrier = (
      await as('owner')
        .post('/v1/carriers')
        .send({ legalName: 'นายรถร่วม ซ่อม', entityType: 'INDIVIDUAL', taxId: validTaxId(91) })
        .expect(201)
    ).body.id;
    const sub = await vehicle({ ownership: 'SUBCONTRACT', carrierId: carrier });
    const r1 = await as('dispatcher')
      .post('/v1/work-orders')
      .send({ vehicleId: sub.id, workType: 'BREAKDOWN', symptom: 'เบรกมีเสียงดัง' })
      .expect(422);
    expect(r1.body.errors[0]).toMatchObject({ field: 'vehicleId', code: 'subcontract_vehicle' });
    const ret = await vehicle();
    await as('owner')
      .post(`/v1/vehicles/${ret.id}/status`)
      .send({ status: 'retired', reason: 'ขายรถออกไปแล้ว' })
      .expect(200);
    expect(
      (
        await as('dispatcher')
          .post('/v1/work-orders')
          .send({ vehicleId: ret.id, workType: 'BREAKDOWN', symptom: 'เบรกมีเสียงดัง' })
          .expect(422)
      ).body.errors[0].code,
    ).toBe('vehicle_retired');
    const v = await vehicle();
    for (const body of [
      { vehicleId: 'veh_' + '0'.repeat(32), workType: 'BREAKDOWN', symptom: 'เบรกมีเสียงดัง' },
      { vehicleId: v.id, workType: 'BREAKDOWN', symptom: 'เบรก' },
      { vehicleId: v.id, workType: 'NOPE', symptom: 'เบรกมีเสียงดัง' },
      {
        vehicleId: v.id,
        workType: 'PM',
        symptom: 'เปลี่ยนน้ำมันเครื่อง',
        workshopType: 'EXTERNAL',
      },
      {
        vehicleId: v.id,
        workType: 'PM',
        symptom: 'เปลี่ยนน้ำมันเครื่อง',
        estimatedAmount: '1.234',
      },
      {
        vehicleId: v.id,
        workType: 'PM',
        symptom: 'เปลี่ยนน้ำมันเครื่อง',
        photoDocumentIds: ['doc_x'],
      },
      {
        vehicleId: v.id,
        workType: 'PM',
        symptom: 'เปลี่ยนน้ำมันเครื่อง',
        photoDocumentIds: [await upload('RECEIPT')],
      },
    ])
      await as('dispatcher').post('/v1/work-orders').send(body).expect(422);
    // รูปอาการ (OTHER png) ผูกกับใบ — ใช้ซ้ำกับใบอื่นไม่ได้
    const photo = await upload('OTHER', 'image/png', PNG);
    const w = await open(v.id, { photoDocumentIds: [photo] });
    expect(w.photos).toEqual([expect.objectContaining({ id: photo, mime: 'image/png' })]);
    const again = await as('dispatcher')
      .post('/v1/work-orders')
      .send({
        vehicleId: v.id,
        workType: 'BREAKDOWN',
        symptom: 'แอร์ไม่เย็นอีก',
        photoDocumentIds: [photo],
      })
      .expect(422);
    expect(again.body.errors[0].code).toBe('file_in_use');
  });

  it('สิทธิ์: viewer/บัญชีอ่านได้ เปิดใบไม่ได้ · ผู้จ่ายงานอนุมัติไม่ได้ · ผู้อนุมัติเปิดใบไม่ได้ · ผู้แจ้งอนุมัติใบตัวเองไม่ได้', async () => {
    const v = await vehicle();
    const w = await open(v.id);
    await as('viewer').get(`/v1/work-orders/${w.id}`).expect(200);
    await as('accounting').get('/v1/work-orders').expect(200);
    await as('viewer')
      .post('/v1/work-orders')
      .send({ vehicleId: v.id, workType: 'PM', symptom: 'เปลี่ยนน้ำมันเครื่อง' })
      .expect(403);
    await as('approver')
      .post('/v1/work-orders')
      .send({ vehicleId: v.id, workType: 'PM', symptom: 'เปลี่ยนน้ำมันเครื่อง' })
      .expect(403);
    await act('dispatcher', w.id, 'approve', {
      reason: 'ตรวจแล้วตรงอาการ',
      workshopType: 'INTERNAL',
    }).expect(403);
    await act('viewer', w.id, 'cancel', { reason: 'แจ้งผิดคันขออภัย' }).expect(403);
    // manager เปิดเองแล้วอนุมัติเอง → 403 self_approval_forbidden (docs/01 §4.6 approved_by ≠ ผู้แจ้ง)
    const mine = await open(v.id, {}, 'manager');
    const self = await act('manager', mine.id, 'approve', {
      reason: 'ตรวจแล้วตรงอาการ',
      workshopType: 'INTERNAL',
    }).expect(403);
    expect(self.body.code).toBe('self_approval_forbidden');
    // ไม่อนุมัติใช้สิทธิ์ตามปกติ (docs บังคับเฉพาะผู้อนุมัติ ≠ ผู้แจ้ง)
    const mine2 = await open(v.id, {}, 'manager');
    await act('manager', mine2.id, 'reject', {
      reasonCodeId: await rejectCode('NOT_NEEDED'),
    }).expect(200);
    await act('approver', mine.id, 'approve', {
      reason: 'ตรวจแล้วตรงอาการ',
      workshopType: 'INTERNAL',
    }).expect(200);
  });

  it('flow เต็ม (อู่ภายนอก): อนุมัติ → เริ่มซ่อม (รถซ่อม) → ซ่อมเสร็จ (รถยังซ่อม) → ส่งกลับซ่อมต่อ → เสร็จ → ปิดงาน (รถพร้อม + vehicle_cost REPAIR 1 แถว)', async () => {
    const v = await vehicle();
    const w = await open(v.id, { estimatedAmount: '12000' });
    // อนุมัติ: เหตุผล < 5 → 422 · ไม่เลือกอู่ → 422 · อู่ภายนอกไม่มีชื่อ → 422
    expect(
      (
        await act('approver', w.id, 'approve', { reason: 'โอเค', workshopType: 'INTERNAL' }).expect(
          422,
        )
      ).body.errors[0].field,
    ).toBe('reason');
    expect(
      (await act('approver', w.id, 'approve', { reason: 'ตรวจแล้วตรงอาการ' }).expect(422)).body
        .errors[0].field,
    ).toBe('workshopType');
    await act('approver', w.id, 'approve', {
      reason: 'ตรวจแล้วตรงอาการ',
      workshopType: 'EXTERNAL',
    }).expect(422);
    // If-Match ไม่ตรง → 412
    await act('approver', w.id, 'approve', {
      reason: 'ตรวจแล้วตรงอาการ',
      workshopType: 'EXTERNAL',
      workshopName: 'อู่ ช.ทวีการช่าง',
    })
      .set('If-Match', '"99"')
      .expect(412);
    const a = await act('approver', w.id, 'approve', {
      reason: 'ตรวจแล้วตรงอาการ',
      workshopType: 'EXTERNAL',
      workshopName: 'อู่ ช.ทวีการช่าง',
      estimatedAmount: '12500.00',
    })
      .set('If-Match', `"${w.version}"`)
      .expect(200);
    expect(a.body).toMatchObject({
      status: 'APPROVED',
      workshopType: 'EXTERNAL',
      workshopName: 'อู่ ช.ทวีการช่าง',
      estimatedAmount: '12500.00',
      approvalNote: 'ตรวจแล้วตรงอาการ',
      approvedBy: { name: expect.stringContaining('approver') },
      actions: ['start', 'cancel'],
    });
    expect(a.headers.etag).toBe(`"${a.body.version}"`);
    expect(await vehicleStatus(v.id)).toBe('ready');

    const s = await act('dispatcher', w.id, 'start').expect(200);
    expect(s.body.status).toBe('IN_PROGRESS');
    expect(s.body.actualInAt).not.toBeNull();
    expect(await vehicleStatus(v.id)).toBe('maintenance');
    const vid = tryDecodeId('vehicle', v.id)!;
    const vh = await db.docStatusHistory.findMany({
      where: { docType: 'vehicle', docId: vid },
      orderBy: { at: 'asc' },
    });
    expect(vh.map((h) => [h.fromStatus, h.toStatus, h.event])).toEqual([
      ['READY', 'MAINTENANCE', 'wo_start'],
    ]);
    expect(vh[0]!.note).toBe(w.woNo);
    expect(
      await db.auditLog.count({ where: { entityId: vid, action: 'vehicle.status_changed' } }),
    ).toBe(1);

    const d = await act('dispatcher', w.id, 'complete').expect(200);
    expect(d.body).toMatchObject({ status: 'DONE', actions: ['rework', 'close'] });
    expect(d.body.actualOutAt).not.toBeNull();
    // docs/01 §3.8 + docs/04 B2: รถกลับ "พร้อม" เมื่อปิดงาน — ซ่อมเสร็จยังเป็น "ซ่อม" · เปลี่ยนเองระหว่างนี้ไม่ได้ (409)
    expect(await vehicleStatus(v.id)).toBe('maintenance');
    const manual = await as('owner')
      .post(`/v1/vehicles/${v.id}/status`)
      .send({ status: 'ready', reason: 'ซ่อมเสร็จแล้วใช้รถได้เลย' })
      .expect(409);
    expect(manual.body.code).toBe('vehicle_under_work_order');

    // ตรวจรับไม่ผ่าน — เหตุผลบังคับ ≥ 10 → รถกลับเข้าซ่อม
    await act('dispatcher', w.id, 'rework', { reason: 'ยังรั่ว' }).expect(422);
    const rw = await act('dispatcher', w.id, 'rework', {
      reason: 'ทดสอบแล้วยังมีเสียงดังอยู่',
    }).expect(200);
    expect(rw.body).toMatchObject({ status: 'IN_PROGRESS', actualOutAt: null });
    expect(await vehicleStatus(v.id)).toBe('maintenance');
    await act('dispatcher', w.id, 'complete').expect(200);
    expect(await vehicleStatus(v.id)).toBe('maintenance');

    // ปิดงาน: อู่ภายนอกต้องมีเลขที่ + ไฟล์ใบเสร็จ (FLT-083)
    const noFile = await act('dispatcher', w.id, 'close', {
      totalAmount: '14500.00',
      vendorInvoiceNo: 'CT-6911/0412',
    }).expect(422);
    expect(noFile.body.errors[0]).toMatchObject({
      field: 'vendorInvoiceDocumentId',
      code: 'required',
    });
    const rc = await upload('RECEIPT');
    expect(
      (
        await act('dispatcher', w.id, 'close', {
          totalAmount: '14500.00',
          vendorInvoiceDocumentId: rc,
        }).expect(422)
      ).body.errors[0].field,
    ).toBe('vendorInvoiceNo');
    await act('dispatcher', w.id, 'close', {
      totalAmount: '14,500',
      vendorInvoiceNo: 'CT-6911/0412',
      vendorInvoiceDocumentId: rc,
    }).expect(422);
    const c = await act('dispatcher', w.id, 'close', {
      totalAmount: '14500.5',
      vendorInvoiceNo: 'CT-6911/0412',
      vendorInvoiceDocumentId: rc,
    }).expect(200);
    expect(c.body).toMatchObject({
      status: 'CLOSED',
      totalAmount: '14500.50',
      vendorInvoiceNo: 'CT-6911/0412',
      vendorInvoice: { id: rc, mime: 'application/pdf' },
      closedBy: { name: expect.stringContaining('dispatcher') },
      actions: [],
    });
    expect(await vehicleStatus(v.id)).toBe('ready');
    expect(
      (
        await db.docStatusHistory.findMany({
          where: { docType: 'vehicle', docId: vid },
          orderBy: { at: 'asc' },
        })
      ).map((h) => h.event),
    ).toEqual(['wo_start', 'wo_done_ready']);
    const woId = tryDecodeId('workOrder', w.id)!;
    const costs = await db.vehicleCost.findMany({
      where: { sourceType: 'work_order', sourceId: woId },
    });
    expect(costs).toHaveLength(1);
    expect(costs[0]).toMatchObject({ category: 'REPAIR', vehicleId: vid });
    expect(costs[0]!.amount.toFixed(2)).toBe('14500.50');
    // ไฟล์ใบเสร็จผูกกับใบ
    const f = await db.storedDocument.findUnique({ where: { id: tryDecodeId('document', rc)! } });
    expect(f).toMatchObject({ entityType: 'work_order', entityId: woId });

    // ทุก transition ลง doc_status_history + event work_order.status_changed
    const h = await db.docStatusHistory.findMany({
      where: { docType: 'work_order', docId: woId },
      orderBy: { at: 'asc' },
    });
    expect(h.map((x) => `${x.fromStatus}>${x.toStatus}`)).toEqual([
      'REPORTED>APPROVED',
      'APPROVED>IN_PROGRESS',
      'IN_PROGRESS>DONE',
      'DONE>IN_PROGRESS',
      'IN_PROGRESS>DONE',
      'DONE>CLOSED',
    ]);
    expect(h[0]!.note).toBe('ตรวจแล้วตรงอาการ');
    expect(h[3]!.note).toBe('ทดสอบแล้วยังมีเสียงดังอยู่');
    expect(
      await db.domainEvent.count({ where: { localId: woId, type: 'work_order.status_changed' } }),
    ).toBe(6);
    const audit = await db.auditLog.findMany({
      where: { entityType: 'work_order', entityId: woId },
      orderBy: { seq: 'asc' },
    });
    expect(audit.map((x) => x.action)).toEqual([
      'work_order.created',
      'work_order.approved',
      'work_order.started',
      'work_order.completed',
      'work_order.reworked',
      'work_order.completed',
      'work_order.closed',
    ]);
    expect(audit[1]!.reason).toBe('ตรวจแล้วตรงอาการ');
    // บันทึกระบบของใบ (หน้า drawer)
    const hist = await as('viewer').get(`/v1/work-orders/${w.id}/history`).expect(200);
    expect(hist.body.data[0].action).toBe('work_order.closed');

    // CLOSED แก้ไม่ได้: ทุกการกระทำ → 409 · ฐานข้อมูลกันซ้ำ (trigger)
    for (const [action, body] of [
      ['rework', { reason: 'ขอเปิดใหม่อีกรอบหนึ่ง' }],
      ['cancel', { reason: 'ขอยกเลิกหลังปิดงาน' }],
      ['close', { totalAmount: '1.00', vendorInvoiceNo: 'X', vendorInvoiceDocumentId: rc }],
      ['start', {}],
    ] as const)
      expect((await act('owner', w.id, action, body).expect(409)).body.code).toBe(
        'invalid_state_transition',
      );
    await expect(
      db.workOrder.update({ where: { id: woId }, data: { symptom: 'แก้หลังปิดงาน' } }),
    ).rejects.toThrow();
  });

  it('อู่ภายใน: ปิดงานไม่ต้องมีใบเสร็จ · ยอด 0 ไม่ลง vehicle_cost', async () => {
    const v = await vehicle();
    const w = await open(v.id, { workType: 'PM', workshopType: 'INTERNAL' });
    await approve(w.id, { workshopType: undefined }).expect(200);
    await act('dispatcher', w.id, 'start').expect(200);
    await act('dispatcher', w.id, 'complete').expect(200);
    const c = await act('dispatcher', w.id, 'close', { totalAmount: '0' }).expect(200);
    expect(c.body).toMatchObject({ status: 'CLOSED', totalAmount: '0.00', vendorInvoice: null });
    expect(
      await db.vehicleCost.count({
        where: { sourceType: 'work_order', sourceId: tryDecodeId('workOrder', w.id)! },
      }),
    ).toBe(0);
  });

  it('ไม่อนุมัติ (reason_code WORK_ORDER_REJECT + รายละเอียด) / ยกเลิก (เหตุผล ≥ 10) · audit + history · สถานะจบ · transition ผิด 409', async () => {
    const v = await vehicle();
    const w1 = await open(v.id);
    const notWorth = await rejectCode('NOT_WORTH'); // ต้องมีหมายเหตุ
    await act('approver', w1.id, 'reject', { reason: 'ไม่ต้องซ่อมอาการปกติ' }).expect(422);
    expect(
      (await act('approver', w1.id, 'reject', { reasonCodeId: notWorth }).expect(422)).body
        .errors[0].code,
    ).toBe('note_required');
    // เหตุผลหมวดอื่น → 422
    const cancelCode = (
      (await as('owner').get('/v1/reason-codes?category=CANCEL&limit=5').expect(200)).body.data as {
        id: string;
      }[]
    )[0]!.id;
    expect(
      (await act('approver', w1.id, 'reject', { reasonCodeId: cancelCode }).expect(422)).body
        .errors[0].code,
    ).toBe('reason_category');
    const r = await act('approver', w1.id, 'reject', {
      reasonCodeId: notWorth,
      note: 'รถอายุ 15 ปี เตรียมขาย',
    }).expect(200);
    expect(r.body).toMatchObject({
      status: 'REJECTED',
      rejectReason: {
        reasonCodeId: notWorth,
        code: 'NOT_WORTH',
        label: 'ค่าซ่อมไม่คุ้ม',
        note: 'รถอายุ 15 ปี เตรียมขาย',
      },
      actions: [],
    });
    const id1 = tryDecodeId('workOrder', w1.id)!;
    expect(
      (await db.auditLog.findFirst({ where: { entityId: id1, action: 'work_order.rejected' } }))!
        .reason,
    ).toBe('ค่าซ่อมไม่คุ้ม — รถอายุ 15 ปี เตรียมขาย');
    const hist = await db.docStatusHistory.findFirst({
      where: { docType: 'work_order', docId: id1, toStatus: 'REJECTED' },
    });
    expect(hist!.reasonCodeId).toBe(tryDecodeId('reasonCode', notWorth));
    await act('dispatcher', w1.id, 'cancel', { reason: 'ยกเลิกหลังไม่อนุมัติ' }).expect(409);
    await approve(w1.id).expect(409);

    // ยกเลิกจาก REPORTED และ APPROVED ได้ · จาก IN_PROGRESS/DONE ไม่ได้ (docs/01 §4.6)
    const w2 = await open(v.id);
    await act('dispatcher', w2.id, 'cancel', { reason: 'แจ้งซ้ำ' }).expect(422);
    const c2 = await act('dispatcher', w2.id, 'cancel', { reason: 'แจ้งซ้ำกับใบก่อนหน้า' }).expect(
      200,
    );
    expect(c2.body).toMatchObject({ status: 'CANCELLED', cancelledReason: 'แจ้งซ้ำกับใบก่อนหน้า' });
    const w3 = await open(v.id);
    await approve(w3.id).expect(200);
    await act('approver', w3.id, 'reject', { reasonCodeId: await rejectCode('NOT_NEEDED') }).expect(
      409,
    );
    await act('dispatcher', w3.id, 'complete').expect(409);
    await act('dispatcher', w3.id, 'cancel', { reason: 'รถยังไม่เข้าอู่ ยกเลิกนัด' }).expect(200);
    const w4 = await open(v.id);
    await act('dispatcher', w4.id, 'start').expect(409);
    await act('dispatcher', w4.id, 'close', { totalAmount: '1.00' }).expect(409);
    await approve(w4.id).expect(200);
    await act('dispatcher', w4.id, 'start').expect(200);
    await act('dispatcher', w4.id, 'cancel', { reason: 'ยกเลิกระหว่างซ่อมไม่ได้' }).expect(409);
    await act('dispatcher', w4.id, 'close', { totalAmount: '1.00' }).expect(409);
    await act('dispatcher', w4.id, 'rework', { reason: 'ส่งกลับระหว่างซ่อมไม่ได้' }).expect(409);
    await act('dispatcher', w4.id, 'complete').expect(200);
    await act('dispatcher', w4.id, 'start').expect(409);
    await act('dispatcher', w4.id, 'complete').expect(409);
    await approve(w4.id).expect(409);
    // ไม่มี hard delete
    await expect(
      app.get(DbService).withTenant(tenantId, (tx) => tx.workOrder.delete({ where: { id: id1 } })),
    ).rejects.toThrow();
  });

  it('สถานะรถ: 2 ใบซ่อมพร้อมกัน → คืนเมื่อใบสุดท้ายปิดงาน · รถจอดพักกลับเป็นจอดพัก · ใบที่ 2 ไม่ได้ "ซ่อม" เป็นสถานะเดิม', async () => {
    const v = await vehicle();
    const a = await open(v.id);
    const b = await open(v.id);
    await approve(a.id).expect(200);
    await approve(b.id).expect(200);
    await act('dispatcher', a.id, 'start').expect(200);
    await act('dispatcher', b.id, 'start').expect(200);
    expect(await vehicleStatus(v.id)).toBe('maintenance');
    await act('dispatcher', a.id, 'complete').expect(200);
    await act('dispatcher', a.id, 'close', { totalAmount: '0' }).expect(200);
    expect(await vehicleStatus(v.id)).toBe('maintenance');
    await act('dispatcher', b.id, 'complete').expect(200);
    expect(await vehicleStatus(v.id)).toBe('maintenance');
    // ใบ b เริ่มตอนรถเป็น "ซ่อม" เพราะใบ a — สถานะที่จะคืนคือ "พร้อมใช้" (ไม่ใช่ "ซ่อม")
    await act('dispatcher', b.id, 'close', { totalAmount: '0' }).expect(200);
    expect(await vehicleStatus(v.id)).toBe('ready');

    const p = await vehicle();
    await as('owner')
      .post(`/v1/vehicles/${p.id}/status`)
      .send({ status: 'parked', reason: 'ไม่มีคนขับประจำ' })
      .expect(200);
    const c = await open(p.id);
    await approve(c.id).expect(200);
    await act('dispatcher', c.id, 'start').expect(200);
    expect(await vehicleStatus(p.id)).toBe('maintenance');
    await act('dispatcher', c.id, 'complete').expect(200);
    expect(await vehicleStatus(p.id)).toBe('maintenance');
    await act('dispatcher', c.id, 'close', { totalAmount: '0' }).expect(200);
    expect(await vehicleStatus(p.id)).toBe('parked');

    // ระหว่างซ่อมเปลี่ยนรถเป็น "พร้อมใช้" เองไม่ได้ (409 ข้อความไทย) · ใบปิดแล้วเปลี่ยนได้ตามปกติ
    const m = await vehicle();
    const d = await open(m.id);
    await approve(d.id).expect(200);
    await act('dispatcher', d.id, 'start').expect(200);
    const blocked = await as('owner')
      .post(`/v1/vehicles/${m.id}/status`)
      .send({ status: 'ready', reason: 'ซ่อมเสร็จก่อนกำหนด ใช้รถได้' })
      .expect(409);
    expect(blocked.body).toMatchObject({ code: 'vehicle_under_work_order' });
    expect(blocked.body.title).toMatch(/ใบสั่งซ่อม/);
    await act('dispatcher', d.id, 'complete').expect(200);
    await act('dispatcher', d.id, 'close', { totalAmount: '0' }).expect(200);
    expect(await vehicleStatus(m.id)).toBe('ready');
  });

  it('พร้อมกัน: อนุมัติ vs ยกเลิก = สำเร็จ 1 อีกตัว 409 · เริ่มซ่อม 2 ใบรถคันเดียวกัน = รถซ่อม + คืนเป็นพร้อมใช้ · ซ่อมเสร็จแข่งกับเริ่มซ่อมอีกใบ', async () => {
    const v = await vehicle();
    // อนุมัติ vs ยกเลิก (lock แถวใบ): ยกเลิกก่อน → อนุมัติ 409 · อนุมัติก่อน → ยกเลิกต่อได้ (APPROVED → CANCELLED ตาม docs)
    // ทั้งสองลำดับต้องจบที่สถานะที่ถูกต้อง ไม่มีผลค้างครึ่งทาง
    const w = await open(v.id);
    const [ap, cn] = await Promise.all([
      approve(w.id),
      act('dispatcher', w.id, 'cancel', { reason: 'แจ้งซ้ำกับใบก่อนหน้า' }),
    ]);
    expect(cn.status).toBe(200);
    expect([200, 409]).toContain(ap.status);
    const final = (await as('viewer').get(`/v1/work-orders/${w.id}`).expect(200)).body;
    expect(final.status).toBe('CANCELLED');
    expect(final.approvedAt !== null).toBe(ap.status === 200);
    // อนุมัติ vs ไม่อนุมัติ (ทางออกจาก REPORTED เท่านั้น) → สำเร็จ 1 · อีกตัว 409
    const w2 = await open(v.id);
    const notNeeded = await rejectCode('NOT_NEEDED');
    const pair = await Promise.all([
      act('manager', w2.id, 'approve', { reason: 'ตรวจแล้วตรงอาการ', workshopType: 'INTERNAL' }),
      act('approver', w2.id, 'reject', { reasonCodeId: notNeeded }),
    ]);
    expect(pair.map((r) => r.status).sort()).toEqual([200, 409]);
    const h2 = await db.docStatusHistory.count({
      where: { docType: 'work_order', docId: tryDecodeId('workOrder', w2.id)! },
    });
    expect(h2).toBe(1);
    // เริ่มซ่อม 2 ใบพร้อมกัน (lock ต่อรถ) → ทั้งคู่ IN_PROGRESS · สถานะเดิมที่เก็บ = READY ทั้งคู่
    const v2 = await vehicle();
    const [a, b] = [await open(v2.id), await open(v2.id)];
    await approve(a.id).expect(200);
    await approve(b.id).expect(200);
    const starts = await Promise.all([
      act('dispatcher', a.id, 'start'),
      act('dispatcher', b.id, 'start'),
    ]);
    expect(starts.map((r) => r.status)).toEqual([200, 200]);
    const rows = await db.workOrder.findMany({
      where: { id: { in: [a.id, b.id].map((x) => tryDecodeId('workOrder', x)!) } },
    });
    expect(rows.map((r) => r.vehicleStatusBefore)).toEqual(['READY', 'READY']);
    expect(await vehicleStatus(v2.id)).toBe('maintenance');
    // ซ่อมเสร็จใบ a แข่งกับเริ่มซ่อมใบ c (รถคันเดียวกัน)
    const c = await open(v2.id);
    await approve(c.id).expect(200);
    const race = await Promise.all([
      act('dispatcher', a.id, 'complete'),
      act('dispatcher', c.id, 'start'),
    ]);
    expect(race.map((r) => r.status)).toEqual([200, 200]);
    for (const x of [a, b, c]) {
      const cur = (await as('viewer').get(`/v1/work-orders/${x.id}`).expect(200)).body;
      if (cur.status === 'IN_PROGRESS') await act('dispatcher', x.id, 'complete').expect(200);
    }
    const closes = await Promise.all(
      [a, b, c].map((x) => act('dispatcher', x.id, 'close', { totalAmount: '0' })),
    );
    expect(closes.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(await vehicleStatus(v2.id)).toBe('ready');
  });

  it('รายการ/ตัวกรอง/summary/badge: ใหม่สุดก่อน · cursor ไม่ซ้ำไม่ขาด · การ์ดเดือนนี้ · badge wo = รออนุมัติ', async () => {
    const all = await as('viewer').get('/v1/work-orders?limit=200').expect(200);
    const ids = (all.body.data as { id: string }[]).map((x) => x.id);
    expect(ids.length).toBeGreaterThan(5);
    const times = (all.body.data as { reportedAt: string }[]).map((x) => x.reportedAt);
    expect([...times].sort().reverse()).toEqual(times);
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 200; i++) {
      const r: request.Response = await as('viewer')
        .get('/v1/work-orders')
        .query({ limit: 2, ...(cursor ? { cursor } : {}) })
        .expect(200);
      seen.push(...(r.body.data as { id: string }[]).map((x) => x.id));
      cursor = r.body.nextCursor;
      if (!cursor) break;
    }
    expect(seen).toEqual(ids);
    await as('viewer').get('/v1/work-orders?cursor=xx').expect(422);
    await as('viewer').get('/v1/work-orders?status=NOPE').expect(422);

    const rep = await as('viewer').get('/v1/work-orders?status=REPORTED&limit=200').expect(200);
    expect(rep.body.data.every((x: { status: string }) => x.status === 'REPORTED')).toBe(true);
    const ext = await as('viewer').get('/v1/work-orders?workshop=ทวี').expect(200);
    expect(ext.body.data.map((x: { workshopName: string }) => x.workshopName)).toEqual([
      'อู่ ช.ทวีการช่าง',
    ]);
    const internal = await as('viewer').get('/v1/work-orders?workshop=ภายใน&limit=200').expect(200);
    expect(
      internal.body.data.every((x: { workshopType: string }) => x.workshopType === 'INTERNAL'),
    ).toBe(true);
    const pm = await as('viewer').get('/v1/work-orders?workType=PM').expect(200);
    expect(pm.body.data.every((x: { workType: string }) => x.workType === 'PM')).toBe(true);

    const s = (await as('viewer').get('/v1/work-orders/summary').expect(200)).body;
    expect(s.total).toBe(ids.length);
    expect(s.reported).toBe(rep.body.data.length);
    const closed = await db.workOrder.count({ where: { tenantId, status: 'CLOSED' } });
    expect(closed).toBeGreaterThan(2);
    expect(s.closed).toBe(closed);
    expect(s.closedThisMonth).toBe(closed);
    // ยอด 0 ไม่ลง ledger — ค่าซ่อมเดือนนี้ = ใบอู่ภายนอกใบเดียวที่มียอด
    expect(s.costThisMonth).toBe('14500.50');
    const doneMonth = await as('viewer')
      .get('/v1/work-orders?period=done_month&limit=200')
      .expect(200);
    expect(doneMonth.body.data.length).toBe(s.doneThisMonth);
    const costMonth = await as('viewer')
      .get('/v1/work-orders?period=cost_month&limit=200')
      .expect(200);
    expect(costMonth.body.data.length).toBe(closed);

    const badges = (await as('dispatcher').get('/v1/me/badges').expect(200)).body.data as {
      key: string;
      count: number;
    }[];
    expect(badges.find((b) => b.key === 'wo')?.count).toBe(s.reported);

    // บริษัทอื่นไม่เห็น
    const other = await tokenFor(otherTenant);
    expect((await api(app, other).get('/v1/work-orders').expect(200)).body.data).toEqual([]);
    await api(app, other).get(`/v1/work-orders/${ids[0]}`).expect(404);
  });

  it('เดือนตามเวลาไทย: 1 ธ.ค. 00:30 น. (17:30Z 30 พ.ย.) อยู่ในเดือน ธ.ค.', () => {
    const m = bangkokMonthRange(new Date('2026-11-30T17:30:00Z'));
    expect(m.firstDay).toBe('2026-12-01');
    expect(m.from.toISOString()).toBe('2026-11-30T17:00:00.000Z');
    expect(m.to.toISOString()).toBe('2026-12-31T17:00:00.000Z');
  });

  it('แอปคนขับ (service report): clientEventId ซ้ำ = ใบเดิม ไม่แจ้งซ้ำ · คนขับที่แจ้งแสดงในใบ · แจ้งเตือน "คนขับแจ้งซ่อม"', async () => {
    const v = await vehicle();
    const drv = (
      await as('owner')
        .post('/v1/drivers')
        .send({
          name: 'สมชาย ขับดี',
          phone: '0812345678',
          employmentType: 'EMPLOYEE_SALARIED',
          licenceClass: 'T2',
          licenceExpiresOn: '2028-03-31',
        })
        .expect(201)
    ).body.id as string;
    await db.notification.deleteMany({});
    const report = (clientEventId: string) =>
      app.get(DbService).withTenant(tenantId, (tx) =>
        requestContext.run(
          {
            requestId: randomUUID(),
            tenantId,
            actorId: `driver:${tryDecodeId('driver', drv)}`,
            locale: 'th',
            tx,
          },
          () =>
            app.get(WorkOrdersService).report({
              vehicleId: tryDecodeId('vehicle', v.id)!,
              origin: 'DRIVER_REPORT',
              workType: 'BREAKDOWN',
              symptom: 'ไฟเตือนเครื่องยนต์ขึ้น',
              reportedVia: 'APP',
              reportedByDriverId: tryDecodeId('driver', drv),
              clientEventId,
              reportedAt: new Date('2026-11-29T01:15:00Z'),
            }),
        ),
      );
    const key = `evt-${randomUUID()}`;
    const a = await report(key);
    const b = await report(key);
    expect(a.created).toBe(true);
    expect(b.created).toBe(false);
    expect(b.row.id).toBe(a.row.id);
    const w = (await as('viewer').get(`/v1/work-orders?origin=DRIVER_REPORT`).expect(200)).body
      .data;
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({
      origin: 'DRIVER_REPORT',
      reportedVia: 'APP',
      reportedAt: '2026-11-29T01:15:00.000Z',
      reportedBy: null,
      reportedByDriver: { id: drv, name: 'สมชาย ขับดี' },
    });
    const notes = await db.notification.findMany({
      where: { templateCode: 'work_order.reported', channel: 'in_app' },
    });
    expect(new Set(notes.map((n) => n.recipientId))).toEqual(
      new Set([users.owner, users.manager, users.approver, users.dispatcher]),
    );
    expect(notes[0]!.title).toBe('คนขับแจ้งซ่อม');
    expect(notes[0]!.body).toContain('สมชาย ขับดี');
    // ใบจากคนขับ: ผู้อนุมัติที่เป็นผู้ใช้อนุมัติได้ (ไม่ใช่ผู้แจ้ง)
    await act('manager', w[0].id, 'approve', {
      reason: 'รับแจ้งจากคนขับ',
      workshopType: 'INTERNAL',
    }).expect(200);
  });
});
