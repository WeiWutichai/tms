import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SYSTEM_ROLES, type RoleCode } from '@tms/domain';
import { tryDecodeId } from '../src/common/ids';
import { requestContext } from '../src/common/request-context';
import { DbService } from '../src/db/db.service';
import { IncidentsService } from '../src/modules/incidents/incidents.service';
import { createTenantWithDefaults } from '../src/modules/tenants/bootstrap';
import { api, bootApp, platform, tokenFor, truncateAll, validTaxId } from './helpers';

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
// PNG 1×1
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/**
 * P2D-ST5-T02 อุบัติเหตุ/เคลม — docs/01 §3.8 `incident`, docs/04 B2 ส่วน 8, spec/06 FLT-K · plan/14 DR-23
 * เกณฑ์: test สถานะ + isolation (isolation.test.ts) · ส่วนที่เราจ่ายเอง → vehicle_cost INCIDENT (docs/01) · ผูก WO ได้
 */
describe('อุบัติเหตุและเคลม (incidents)', () => {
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
        email: `inc${++seq}-${role}@inc.test`,
        name: `${role} ${seq}`,
        status: 'ACTIVE',
        locale: 'th',
      },
    });
    await db.userRole.create({ data: { tenantId, userId: u.id, roleId: r.id } });
    tokens[role] = await tokenFor(tenantId, SYSTEM_ROLES[role].permissions.join(' '), u.id);
  }
  const as = (role: RoleCode) => api(app, tokens[role]!);

  const vehicle = async (ownership: 'OWN' | 'SUBCONTRACT' = 'OWN') => {
    const carrierId =
      ownership === 'SUBCONTRACT'
        ? (
            await as('owner')
              .post('/v1/carriers')
              .send({
                legalName: `นายรถร่วม เคส ${++seq}`,
                entityType: 'INDIVIDUAL',
                taxId: validTaxId(70 + seq),
              })
              .expect(201)
          ).body.id
        : undefined;
    return (
      await as('owner')
        .post('/v1/vehicles')
        .send({
          plate: `84-${String(++seq).padStart(4, '0')}`,
          plateProvince: 'TH-10',
          vehicleTypeId: vt,
          ownership,
          ...(carrierId ? { carrierId } : {}),
        })
        .expect(201)
    ).body as { id: string; plate: string };
  };

  const path = (url: string) => new URL(url).pathname + new URL(url).search;
  const upload = async (kind = 'POD_PHOTO', mime = 'image/png', body = PNG) => {
    const r = await as('owner')
      .post('/v1/documents')
      .send({
        kind,
        mime,
        bytes: body.length,
        filename: kind === 'PDF' ? 'ใบแจ้งความ.pdf' : 'รูป.png',
      })
      .expect(201);
    await request(app.getHttpServer())
      .put(path(r.body.uploadUrl))
      .set('Content-Type', 'application/octet-stream')
      .send(body)
      .expect(200);
    return r.body.id as string;
  };
  const pdf = () => upload('PDF', 'application/pdf', PDF);

  const report = async (vehicleId: string, extra: object = {}, role: RoleCode = 'dispatcher') =>
    (
      await as(role)
        .post('/v1/incidents')
        .send({
          vehicleId,
          occurredAt: '2026-11-02T07:20:00Z',
          locationText: 'ถ.บางนา-ตราด กม.42 ขาออก',
          incidentType: 'COLLISION',
          severity: 'MODERATE',
          description: 'เฉี่ยวท้ายรถเก๋ง ไม่มีผู้บาดเจ็บ',
          photoDocumentIds: [await upload()],
          ...extra,
        })
        .expect(201)
    ).body;
  const act = (role: RoleCode, id: string, action: string, body: object = {}) =>
    as(role).post(`/v1/incidents/${id}/${action}`).send(body);
  const fileClaim = async (id: string, extra: object = {}) =>
    act('dispatcher', id, 'file-claim', {
      claimType: 'OWN_POLICY',
      insurer: 'วิริยะประกันภัย',
      policyNo: 'POL-2611207',
      filedOn: '2026-11-03',
      claimAmount: '48500.00',
      deductibleAmount: '5000.00',
      documentIds: [await pdf()],
      ...extra,
    });

  /** fileClaim อัปโหลดไฟล์ก่อน (async) → ตรวจสถานะจากผลลัพธ์ */
  const ok = async (p: Promise<request.Response>, code: number) => {
    const r = await p;
    expect(r.status, JSON.stringify(r.body)).toBe(code);
    return r;
  };

  beforeAll(async () => {
    process.env.FILES_ROOT = mkdtempSync(join(tmpdir(), 'tms-files-'));
    await truncateAll();
    app = await bootApp();
    tenantId = (await createTenantWithDefaults(db, { name: 'บริษัท อุบัติเหตุ' })).id;
    for (const r of ['owner', 'dispatcher', 'accounting', 'viewer', 'approver'] as const)
      await member(r);
    vt = (
      await as('owner')
        .post('/v1/vehicle-types')
        .send({ name: '10 ล้อ เคส', vehicleClass: '10W', payloadKg: 15000, minLicenceClass: 'T3' })
        .expect(201)
    ).body.id;
  });
  afterAll(async () => {
    await app.close();
    await db.$disconnect();
  });

  it('แจ้งเหตุ: OPEN/แจ้งเหตุ + เลข ACC-YYMM-NNNN + คู่กรณี/ใบแจ้งความ/ใบเคลมหน้างาน + audit/event · ข้อมูลไม่ครบ 422', async () => {
    const v = await vehicle();
    const police = await pdf();
    const fieldClaim = await pdf();
    const i = await report(v.id, {
      policeReportNo: '2611/0457',
      policeStation: 'บก.ทล.',
      policeReportDocumentId: police,
      thirdParty: { name: 'นางสาวกนกพร ศรีสุข', plate: '6กข 4410 กทม.', insurer: 'ไทยวิวัฒน์' },
      claimDocumentIds: [fieldClaim],
      lat: 13.6372,
      lng: 100.7154,
    });
    expect(i).toMatchObject({
      status: 'OPEN',
      stage: 'REPORTED',
      source: 'WEB',
      incidentType: 'COLLISION',
      severity: 'MODERATE',
      occurredAt: '2026-11-02T07:20:00.000Z',
      policeReportNo: '2611/0457',
      policeStation: 'บก.ทล.',
      thirdParty: { name: 'นางสาวกนกพร ศรีสุข', plate: '6กข 4410 กทม.', insurer: 'ไทยวิวัฒน์' },
      lat: 13.6372,
      lng: 100.7154,
      claim: { status: 'NONE', claimAmount: null },
      actions: ['file_claim', 'summarize', 'close'],
      vehicle: { id: v.id, ownership: 'OWN' },
    });
    expect(i.incidentNo).toMatch(/^ACC-\d{4}-\d{4}$/);
    expect(i.id).toMatch(/^inc_/);
    expect(i.photos).toHaveLength(1);
    expect(i.policeReport.id).toBe(police);
    expect(i.claim.documents.map((d: { id: string }) => d.id)).toEqual([fieldClaim]);
    const uid = tryDecodeId('incident', i.id)!;
    expect(await db.auditLog.count({ where: { entityId: uid, action: 'incident.created' } })).toBe(
      1,
    );
    expect(await db.domainEvent.count({ where: { localId: uid, type: 'incident.created' } })).toBe(
      1,
    );

    // ไม่มีรูป / คำอธิบายสั้น / อนาคต / ไฟล์ใช้ซ้ำ → 422
    const base = {
      vehicleId: v.id,
      occurredAt: '2026-11-02T07:20:00Z',
      locationText: 'ลานจอด',
      incidentType: 'OTHER',
      description: 'หินกระเด็นกระจกหน้าร้าว',
    };
    await as('dispatcher')
      .post('/v1/incidents')
      .send({ ...base, photoDocumentIds: [] })
      .expect(422);
    await as('dispatcher')
      .post('/v1/incidents')
      .send({ ...base, description: 'สั้น', photoDocumentIds: [await upload()] })
      .expect(422);
    const fut = await as('dispatcher')
      .post('/v1/incidents')
      .send({ ...base, occurredAt: '2099-01-01T00:00:00Z', photoDocumentIds: [await upload()] })
      .expect(422);
    expect(fut.body.errors[0]).toMatchObject({ field: 'occurredAt', code: 'future' });
    const used = await as('dispatcher')
      .post('/v1/incidents')
      .send({ ...base, photoDocumentIds: [i.photos[0].id] })
      .expect(422);
    expect(used.body.errors[0]).toMatchObject({ code: 'file_in_use' });
    // viewer อ่านได้ เขียนไม่ได้
    await as('viewer').get(`/v1/incidents/${i.id}`).expect(200);
    await as('viewer')
      .post('/v1/incidents')
      .send({ ...base, photoDocumentIds: [await upload()] })
      .expect(403);
  });

  it('เคลม: ยื่น → อนุมัติ (≤ ยอดเรียกร้อง) → รับเงิน · ประกันปฏิเสธต้องมีเหตุผล · คู่ผิด 409 · If-Match 412', async () => {
    const v = await vehicle();
    const i = await report(v.id);
    // ยังไม่ยื่น → อนุมัติไม่ได้
    await act('dispatcher', i.id, 'claim-approve', {
      approvedAmount: '1.00',
      claimNo: 'CL-1',
    }).expect(409);
    // ประกันเราต้องมีเลขกรมธรรม์
    const noPol = await fileClaim(i.id, { policyNo: null });
    expect(noPol.status).toBe(422);
    const filed = (await ok(fileClaim(i.id), 200)).body;
    expect(filed).toMatchObject({
      status: 'CLAIMING',
      stage: 'CLAIM_FILED',
      claim: {
        status: 'FILED',
        claimType: 'OWN_POLICY',
        insurer: 'วิริยะประกันภัย',
        filedOn: '2026-11-03',
        claimAmount: '48500.00',
        deductibleAmount: '5000.00',
      },
      actions: ['claim_review', 'claim_approve', 'claim_reject', 'summarize'],
    });
    // ยื่นซ้ำไม่ได้ (เคลมเดียวต่อเคส)
    await ok(fileClaim(i.id), 409);
    // ปิดเคสระหว่างเคลมค้าง → 409 claim_pending
    const pend = await act('dispatcher', i.id, 'close', { atFault: 'US' }).expect(409);
    expect(pend.body.errors[0]).toMatchObject({ code: 'claim_pending' });
    // เวอร์ชันเก่า → 412
    await as('dispatcher')
      .post(`/v1/incidents/${i.id}/claim-review`)
      .set('If-Match', `"${i.version}"`)
      .send({})
      .expect(412);
    await act('accounting', i.id, 'claim-review').expect(200);
    const over = await act('accounting', i.id, 'claim-approve', {
      approvedAmount: '48500.01',
      claimNo: 'CL-26-88412',
    }).expect(422);
    expect(over.body.errors[0]).toMatchObject({ field: 'approvedAmount', code: 'too_large' });
    const appr = (
      await act('accounting', i.id, 'claim-approve', {
        approvedAmount: '43500.00',
        claimNo: 'CL-26-88412',
      }).expect(200)
    ).body;
    expect(appr).toMatchObject({
      stage: 'INSURER_APPROVED',
      claim: { status: 'APPROVED', approvedAmount: '43500.00', claimNo: 'CL-26-88412' },
      actions: ['claim_pay', 'summarize'],
    });
    const paid = (
      await act('accounting', i.id, 'claim-pay', {
        paidAmount: '43500.00',
        paidOn: '2026-11-20',
        ref: 'TRF-001',
      }).expect(200)
    ).body;
    expect(paid.claim).toMatchObject({
      status: 'PAID',
      paidAmount: '43500.00',
      paidOn: '2026-11-20',
      paidRef: 'TRF-001',
    });
    const uid = tryDecodeId('incident', i.id)!;
    const h = await db.docStatusHistory.findMany({
      where: { docId: uid },
      orderBy: { at: 'asc' },
    });
    expect(h.map((x) => `${x.docType}:${x.fromStatus}->${x.toStatus}`)).toEqual([
      'incident:OPEN->CLAIMING',
      'incident_claim:FILED->UNDER_REVIEW',
      'incident_claim:UNDER_REVIEW->APPROVED',
      'incident_claim:APPROVED->PAID',
    ]);

    // ประกันปฏิเสธ: เหตุผล < 5 → 422 · ≥ 5 → REJECTED + เหตุผลลง audit/history
    const j = await report(v.id);
    await ok(fileClaim(j.id, { claimType: 'THIRD_PARTY', policyNo: null }), 200);
    await act('accounting', j.id, 'claim-reject', { reason: 'ไม่' }).expect(422);
    const rej = (
      await act('accounting', j.id, 'claim-reject', { reason: 'อยู่นอกความคุ้มครอง' }).expect(200)
    ).body;
    expect(rej).toMatchObject({
      stage: 'CLAIM_FILED',
      claim: { status: 'REJECTED', rejectedReason: 'อยู่นอกความคุ้มครอง' },
      actions: ['summarize', 'close'],
    });
    const jid = tryDecodeId('incident', j.id)!;
    expect(
      (await db.docStatusHistory.findFirst({ where: { docId: jid, toStatus: 'REJECTED' } }))?.note,
    ).toBe('อยู่นอกความคุ้มครอง');
    expect(
      (await db.auditLog.findFirst({ where: { entityId: jid, action: 'incident.claim_reject' } }))
        ?.reason,
    ).toBe('อยู่นอกความคุ้มครอง');
  });

  it('สรุปผล + ผูก/เปิดใบสั่งซ่อม → ขั้น "ซ่อม" · ปิดเคสต้องให้ใบจบก่อน · ปิดแล้ว vehicle_cost INCIDENT 1 แถว + แก้ไม่ได้', async () => {
    const v = await vehicle();
    const i = await report(v.id);
    // ใบสั่งซ่อมอุบัติเหตุของรถคันนี้ (ปิดงานแล้ว) — ผูกได้แม้ใบจบแล้ว
    const wo = (
      await as('dispatcher')
        .post('/v1/work-orders')
        .send({
          vehicleId: v.id,
          workType: 'ACCIDENT',
          symptom: 'กันชนหน้าบุบ',
          workshopType: 'INTERNAL',
        })
        .expect(201)
    ).body;
    await as('approver')
      .post(`/v1/work-orders/${wo.id}/approve`)
      .send({ reason: 'ตรวจแล้วตรงอาการ' })
      .expect(200);
    for (const a of ['start', 'complete'])
      await as('dispatcher').post(`/v1/work-orders/${wo.id}/${a}`).send({}).expect(200);
    await as('dispatcher')
      .post(`/v1/work-orders/${wo.id}/close`)
      .send({ totalAmount: '4600.00' })
      .expect(200);
    // ผูกใบของรถคันอื่นไม่ได้
    const other = await vehicle();
    const woOther = (
      await as('dispatcher')
        .post('/v1/work-orders')
        .send({ vehicleId: other.id, workType: 'ACCIDENT', symptom: 'กระจกข้างแตก' })
        .expect(201)
    ).body;
    const mis = await act('dispatcher', i.id, 'summarize', {
      atFault: 'US',
      workOrderId: woOther.id,
    }).expect(422);
    expect(mis.body.errors[0]).toMatchObject({ code: 'vehicle_mismatch' });

    const sum = (
      await act('dispatcher', i.id, 'summarize', {
        atFault: 'SHARED',
        ownExpenseAmount: '3000.00',
        workOrderId: wo.id,
      }).expect(200)
    ).body;
    expect(sum).toMatchObject({
      status: 'OPEN',
      atFault: 'SHARED',
      ownExpenseAmount: '3000.00',
      workOrders: [{ id: wo.id, woNo: wo.woNo, status: 'CLOSED' }],
    });
    // ใบสั่งซ่อมเห็นเคสที่ผูก (incidentId) · ผูกซ้ำไม่ได้
    const w2 = (await as('viewer').get(`/v1/work-orders/${wo.id}`).expect(200)).body;
    expect(w2).toMatchObject({ incidentId: i.id, incidentNo: i.incidentNo, status: 'CLOSED' });
    // ผูก = version ของใบเพิ่ม (ETag เปลี่ยน) + audit ที่ใบสั่งซ่อม
    expect(w2.version).toBe(wo.version + 4 + 1);
    const la = await db.auditLog.findFirstOrThrow({
      where: { entityId: tryDecodeId('workOrder', wo.id)!, action: 'work_order.incident_linked' },
    });
    expect(la.after).toMatchObject({ incidentId: tryDecodeId('incident', i.id) });
    const unlinked = (
      await as('viewer').get(`/v1/work-orders?vehicleId=${v.id}&incidentId=none`).expect(200)
    ).body.data;
    expect(unlinked).toHaveLength(0);

    // เปิดใบใหม่จากเคส → origin INCIDENT · ขั้น "ซ่อม" เมื่อใบเริ่มซ่อม
    const j = await report(v.id);
    await act('accounting', j.id, 'summarize', { atFault: 'US', openWorkOrder: true }).expect(403);
    const sj = (
      await act('dispatcher', j.id, 'summarize', { atFault: 'US', openWorkOrder: true }).expect(200)
    ).body;
    expect(sj.workOrders).toHaveLength(1);
    const nw = (await as('viewer').get(`/v1/work-orders/${sj.workOrders[0].id}`).expect(200)).body;
    expect(nw).toMatchObject({
      origin: 'INCIDENT',
      workType: 'ACCIDENT',
      status: 'REPORTED',
      incidentId: j.id,
    });
    await as('approver')
      .post(`/v1/work-orders/${nw.id}/approve`)
      .send({ reason: 'ตรวจแล้วตรงอาการ', workshopType: 'INTERNAL' })
      .expect(200);
    await as('dispatcher').post(`/v1/work-orders/${nw.id}/start`).send({}).expect(200);
    expect((await as('viewer').get(`/v1/incidents/${j.id}`).expect(200)).body.stage).toBe(
      'REPAIRING',
    );
    const rep = (await as('viewer').get('/v1/incidents?stage=REPAIRING').expect(200)).body.data;
    expect(rep.map((x: { id: string }) => x.id)).toEqual([j.id]);
    // ใบยังไม่จบ → ปิดเคสไม่ได้
    const blocked = await act('dispatcher', j.id, 'close', { atFault: 'US' }).expect(409);
    expect(blocked.body.errors[0]).toMatchObject({ code: 'work_order_open' });

    // ปิดเคส i: ฝ่ายผิดบังคับ (400/422) · ปิด → vehicle_cost INCIDENT = ส่วนที่เราจ่ายเอง (ไม่มีเคลม → ไม่มีส่วนแรก)
    await act('dispatcher', i.id, 'close', {}).expect(422);
    const closed = (
      await act('dispatcher', i.id, 'close', {
        atFault: 'SHARED',
        note: 'ซ่อมเสร็จ เคลมไม่ได้',
      }).expect(200)
    ).body;
    expect(closed).toMatchObject({
      status: 'CLOSED',
      stage: 'CLOSED',
      closeNote: 'ซ่อมเสร็จ เคลมไม่ได้',
      actions: [],
    });
    expect(closed.closedAt).toBeTruthy();
    const cost = await db.vehicleCost.findMany({
      where: { sourceType: 'incident', sourceId: tryDecodeId('incident', i.id)! },
    });
    expect(cost).toHaveLength(1);
    expect(cost[0]).toMatchObject({ category: 'INCIDENT', note: i.incidentNo });
    expect(cost[0]!.amount.toFixed(2)).toBe('3000.00');
    // ปิดแล้วแก้ไม่ได้ (API 409 + trigger)
    await act('dispatcher', i.id, 'summarize', { atFault: 'US' }).expect(409);
    await expect(
      db.incident.update({
        where: { id: tryDecodeId('incident', i.id)! },
        data: { atFault: 'US' },
      }),
    ).rejects.toThrow(/closed/);
    // ไม่มี hard delete (role แอป)
    const del = await app
      .get(DbService)
      .withTenant(tenantId, (tx) =>
        tx.$executeRawUnsafe(`DELETE FROM incident WHERE id = '${tryDecodeId('incident', i.id)}'`),
      )
      .catch((e: Error) => e);
    expect(del).toBeInstanceOf(Error);

    // เคลมรับเงินแล้ว + ส่วนแรก → ต้นทุน = ส่วนที่เราจ่ายเอง + ส่วนแรก
    const k = await report(v.id);
    await ok(fileClaim(k.id), 200);
    await act('accounting', k.id, 'claim-approve', {
      approvedAmount: '43500.00',
      claimNo: 'CL-9',
    }).expect(200);
    await act('accounting', k.id, 'claim-pay', {
      paidAmount: '43500.00',
      paidOn: '2026-11-20',
    }).expect(200);
    await act('dispatcher', k.id, 'close', { atFault: 'US', ownExpenseAmount: '1200.50' }).expect(
      200,
    );
    const kc = await db.vehicleCost.findFirstOrThrow({
      where: { sourceType: 'incident', sourceId: tryDecodeId('incident', k.id)! },
    });
    expect(kc.amount.toFixed(2)).toBe('6200.50');

    const s = (await as('viewer').get('/v1/incidents/summary').expect(200)).body;
    expect(s).toMatchObject({ closed: 2, repairing: 1, ownExpense: '9200.50' });
    expect(s.open).toBe(s.total - 2);
    expect(s.insurerPaid).toBe('87000.00');
  });

  it('รถร่วม: แจ้งเหตุได้ · เปิดใบสั่งซ่อมไม่ได้ · ปิดเคสไม่ลงต้นทุนรถ', async () => {
    const v = await vehicle('SUBCONTRACT');
    const i = await report(v.id);
    const bad = await act('dispatcher', i.id, 'summarize', {
      atFault: 'THIRD_PARTY',
      openWorkOrder: true,
    }).expect(422);
    expect(bad.body.errors[0]).toMatchObject({ code: 'subcontract_vehicle' });
    // ไม่มีเคลม + ไม่มีใบสั่งซ่อม → หมายเหตุบังคับ ≥ 5 ตัวอักษร
    const nn = await act('dispatcher', i.id, 'close', {
      atFault: 'THIRD_PARTY',
      ownExpenseAmount: '500.00',
    }).expect(422);
    expect(nn.body.errors[0]).toMatchObject({ field: 'note', code: 'note_required' });
    await act('dispatcher', i.id, 'close', {
      atFault: 'THIRD_PARTY',
      ownExpenseAmount: '500.00',
      note: 'คู่กรณีรับผิดชอบเอง',
    }).expect(200);
    // ปิดซ้ำ → 409
    await act('dispatcher', i.id, 'close', {
      atFault: 'THIRD_PARTY',
      note: 'ปิดซ้ำอีกครั้ง',
    }).expect(409);
    expect(
      await db.vehicleCost.count({
        where: { sourceType: 'incident', sourceId: tryDecodeId('incident', i.id)! },
      }),
    ).toBe(0);
  });

  it('แจ้งจากใบสั่งซ่อม = ที่มา WORK_ORDER + ผูกใบ · รายการ/ตัวกรอง/cursor · badge เมนู', async () => {
    const v = await vehicle();
    const wo = (
      await as('dispatcher')
        .post('/v1/work-orders')
        .send({ vehicleId: v.id, workType: 'ACCIDENT', symptom: 'ถอยชนเสาไฟในลานตู้' })
        .expect(201)
    ).body;
    const i = await report(v.id, { workOrderId: wo.id, incidentType: 'OTHER' });
    expect(i).toMatchObject({ source: 'WORK_ORDER', workOrders: [{ id: wo.id }] });
    const byPlate = (
      await as('viewer')
        .get(`/v1/incidents?plate=${encodeURIComponent(v.plate)}&source=WORK_ORDER`)
        .expect(200)
    ).body.data;
    expect(byPlate.map((x: { id: string }) => x.id)).toEqual([i.id]);
    const p1 = (await as('viewer').get('/v1/incidents?limit=2').expect(200)).body;
    expect(p1.hasMore).toBe(true);
    const p2 = (await as('viewer').get(`/v1/incidents?limit=2&cursor=${p1.nextCursor}`).expect(200))
      .body;
    expect(p2.data[0].id).not.toBe(p1.data[1].id);
    await as('viewer').get('/v1/incidents?cursor=xyz').expect(422);
    const badges = (await as('viewer').get('/v1/me/badges').expect(200)).body.data as {
      key: string;
      count: number;
    }[];
    const s = (await as('viewer').get('/v1/incidents/summary').expect(200)).body;
    expect(badges.find((b) => b.key === 'acc')?.count).toBe(s.open);
  });

  it('แอปคนขับ (service): ที่มา DRIVER_APP + idempotent ด้วย clientEventId', async () => {
    const v = await vehicle();
    const drv = (
      await as('owner')
        .post('/v1/drivers')
        .send({
          name: 'กิตติ ทองคำ',
          phone: '0812345679',
          employmentType: 'EMPLOYEE_SALARIED',
          licenceClass: 'T3',
          licenceExpiresOn: '2028-03-31',
        })
        .expect(201)
    ).body.id as string;
    const photo = tryDecodeId('document', await upload())!;
    const run = (clientEventId: string) =>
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
            app.get(IncidentsService).report({
              vehicleId: tryDecodeId('vehicle', v.id)!,
              source: 'DRIVER_APP',
              driverId: tryDecodeId('driver', drv),
              occurredAt: new Date('2026-11-29T03:12:00Z'),
              locationText: 'ถ.สุขุมวิท กม.112 (GPS)',
              lat: 12.9581,
              lng: 100.9037,
              incidentType: 'COLLISION',
              description: 'รถกระบะเปลี่ยนเลนตัดหน้า ชนกันชนหน้า',
              photoDocumentIds: [photo],
              clientEventId,
            }),
        ),
      );
    const key = `evt-${randomUUID()}`;
    const a = await run(key);
    const b = await run(key);
    expect(a.created).toBe(true);
    expect(b.created).toBe(false);
    expect(b.row.id).toBe(a.row.id);
    const list = (await as('viewer').get('/v1/incidents?source=DRIVER_APP').expect(200)).body.data;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      source: 'DRIVER_APP',
      driver: { id: drv, name: 'กิตติ ทองคำ' },
      reportedBy: { id: `driver:${tryDecodeId('driver', drv)}` },
      stage: 'REPORTED',
    });
  });

  it('สิทธิ์/ตรวจข้อมูลเพิ่ม: ผูก WO ต้องมีสิทธิ์ใบสั่งซ่อม · WO ไม่ใช่อุบัติเหตุ 422 · แจ้งความ · ยอดรับเกินอนุมัติ = เตือน · viewer 403 · ETag · stage หลายค่า', async () => {
    const v = await vehicle();
    const wo = (
      await as('dispatcher')
        .post('/v1/work-orders')
        .send({ vehicleId: v.id, workType: 'ACCIDENT', symptom: 'ประตูข้างบุบ' })
        .expect(201)
    ).body;
    const pm = (
      await as('dispatcher')
        .post('/v1/work-orders')
        .send({ vehicleId: v.id, workType: 'PM', symptom: 'เปลี่ยนน้ำมันเครื่อง' })
        .expect(201)
    ).body;
    // accounting มี incidents:write แต่ไม่มี work-orders:write → ผูก/แจ้งจาก WO ไม่ได้
    const base = {
      vehicleId: v.id,
      occurredAt: '2026-11-02T07:20:00Z',
      locationText: 'ลานจอด',
      incidentType: 'COLLISION',
      description: 'ประตูข้างบุบจากรถคันข้างเคียง',
    };
    await as('accounting')
      .post('/v1/incidents')
      .send({ ...base, photoDocumentIds: [await upload()], workOrderId: wo.id })
      .expect(403);
    const i = await report(v.id, {}, 'accounting');
    await act('accounting', i.id, 'summarize', { atFault: 'US', workOrderId: wo.id }).expect(403);
    // WO ประเภทอื่น → 422 work_type_mismatch (ทั้งตอนสร้างและสรุปผล)
    const wt = await as('dispatcher')
      .post('/v1/incidents')
      .send({ ...base, photoDocumentIds: [await upload()], workOrderId: pm.id })
      .expect(422);
    expect(wt.body.errors[0]).toMatchObject({ field: 'workOrderId', code: 'work_type_mismatch' });
    const wt2 = await act('dispatcher', i.id, 'summarize', {
      atFault: 'US',
      workOrderId: pm.id,
    }).expect(422);
    expect(wt2.body.errors[0]).toMatchObject({ code: 'work_type_mismatch' });

    // แจ้งความ (API-first): มีผู้บาดเจ็บต้องมีเลขแจ้งความ · มีเลขต้องมีสถานี + ไฟล์
    const inj = await as('dispatcher')
      .post('/v1/incidents')
      .send({ ...base, severity: 'INJURY', photoDocumentIds: [await upload()] })
      .expect(422);
    expect(inj.body.errors[0]).toMatchObject({ field: 'policeReportNo', code: 'required' });
    const noSt = await as('dispatcher')
      .post('/v1/incidents')
      .send({ ...base, policeReportNo: '2611/1', photoDocumentIds: [await upload()] })
      .expect(422);
    expect(noSt.body.errors[0]).toMatchObject({ field: 'policeStation' });
    const noDoc = await as('dispatcher')
      .post('/v1/incidents')
      .send({
        ...base,
        policeReportNo: '2611/1',
        policeStation: 'สภ.บางพลี',
        photoDocumentIds: [await upload()],
      })
      .expect(422);
    expect(noDoc.body.errors[0]).toMatchObject({ field: 'policeReportDocumentId' });

    // ETag ของ POST = "version" (รวมเมื่อส่ง Idempotency-Key)
    const created = await as('dispatcher')
      .post('/v1/incidents')
      .set('Idempotency-Key', randomUUID())
      .send({ ...base, photoDocumentIds: [await upload()] })
      .expect(201);
    expect(created.headers.etag).toBe('"1"');

    await ok(fileClaim(i.id), 200);
    await act('accounting', i.id, 'claim-approve', {
      approvedAmount: '40000.00',
      claimNo: 'CL-X',
    }).expect(200);
    // spec/06 FLT-K ข้อ 8: ประกันจ่ายเกินยอดอนุมัติ → บันทึกได้ + คำเตือน + audit
    const over = (
      await act('accounting', i.id, 'claim-pay', {
        paidAmount: '40000.01',
        paidOn: '2026-11-20',
      }).expect(200)
    ).body;
    expect(over.claim).toMatchObject({ status: 'PAID', paidAmount: '40000.01' });
    expect(over.warnings).toEqual([expect.objectContaining({ code: 'paid_exceeds_approved' })]);
    expect(
      (
        await db.auditLog.findFirstOrThrow({
          where: { entityId: tryDecodeId('incident', i.id)!, action: 'incident.claim_pay' },
        })
      ).reason,
    ).toMatch(/^paid_exceeds_approved/);

    // viewer ทำรายการไม่ได้
    for (const [a, b] of [
      ['file-claim', {}],
      ['claim-pay', { paidAmount: '1.00', paidOn: '2026-11-20' }],
      ['summarize', { atFault: 'US' }],
      ['close', { atFault: 'US' }],
    ] as const)
      await act('viewer', i.id, a, b).expect(403);

    // stage หลายค่า
    const all = (await as('viewer').get('/v1/incidents?limit=200').expect(200)).body.data as {
      id: string;
      stage: string;
    }[];
    const two = (
      await as('viewer').get('/v1/incidents?stage=REPORTED,INSURER_APPROVED&limit=200').expect(200)
    ).body.data as { id: string }[];
    expect(two.map((x) => x.id).sort()).toEqual(
      all
        .filter((x) => x.stage === 'REPORTED' || x.stage === 'INSURER_APPROVED')
        .map((x) => x.id)
        .sort(),
    );
    expect(two.some((x) => x.id === i.id)).toBe(true);
  });

  it('แอปคนขับ: clientEventId เดียวกันส่งพร้อมกัน → เคสเดียว', async () => {
    const v = await vehicle();
    const photo = tryDecodeId('document', await upload())!;
    const key = `evt-${randomUUID()}`;
    const run = () =>
      app.get(DbService).withTenant(tenantId, (tx) =>
        requestContext.run(
          { requestId: randomUUID(), tenantId, actorId: 'driver:x', locale: 'th', tx },
          () =>
            app.get(IncidentsService).report({
              vehicleId: tryDecodeId('vehicle', v.id)!,
              source: 'DRIVER_APP',
              occurredAt: new Date('2026-11-29T03:12:00Z'),
              locationText: 'ถ.สุขุมวิท',
              incidentType: 'COLLISION',
              description: 'ชนท้ายขณะติดไฟแดง',
              photoDocumentIds: [photo],
              clientEventId: key,
            }),
        ),
      );
    const rs = await Promise.all([run(), run()]);
    expect(rs.filter((r) => r.created)).toHaveLength(1);
    expect(rs[0]!.row.id).toBe(rs[1]!.row.id);
    expect(await db.incident.count({ where: { clientEventId: key } })).toBe(1);

    // แอปคนขับ: ไม่บังคับหลักฐานแจ้งความ (spec/06 FLT-K) — ผู้บาดเจ็บ/เลขแจ้งความไม่มีสถานีหรือไฟล์ ยังแจ้งได้
    const app2 = await app.get(DbService).withTenant(tenantId, (tx) =>
      requestContext.run(
        { requestId: randomUUID(), tenantId, actorId: 'driver:x', locale: 'th', tx },
        async () =>
          app.get(IncidentsService).report({
            vehicleId: tryDecodeId('vehicle', v.id)!,
            source: 'DRIVER_APP',
            occurredAt: new Date('2026-11-29T04:00:00Z'),
            locationText: 'ถ.สุขุมวิท',
            incidentType: 'COLLISION',
            severity: 'INJURY',
            policeReportNo: '2611/9',
            description: 'มีผู้บาดเจ็บเล็กน้อย รอตำรวจมาที่เกิดเหตุ',
            photoDocumentIds: [tryDecodeId('document', await upload())!],
            clientEventId: `evt-${randomUUID()}`,
          }),
      ),
    );
    expect(app2.created).toBe(true);
    expect(app2.row).toMatchObject({
      severity: 'INJURY',
      policeReportNo: '2611/9',
      policeStation: null,
    });
  });
});
