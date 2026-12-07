import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodeId } from '../src/common/ids';
import { DbService } from '../src/db/db.service';
import { EntitlementService } from '../src/modules/entitlements/entitlement.service';
import { createTenantWithDefaults } from '../src/modules/tenants/bootstrap';
import { api, bootApp, driverTokenFor, platform, tokenFor, truncateAll } from './helpers';

/** หลักฐานการรับทราบประกาศความเป็นส่วนตัว (spec/04 §21 M10) + รายการคิวที่ระบบไม่รับ (ใบตรวจรถ 0.0.2 `critical_na`) */
const ACK = '/v1/driver/privacy-acknowledgements';
const DISCARD = '/v1/driver/discarded-items';

describe('แอปคนขับ: รับทราบประกาศ + รายการที่ระบบไม่รับ', () => {
  let app: NestExpressApplication;
  const db = platform();
  let seq = 0;

  async function tenant(name: string) {
    const id = (await createTenantWithDefaults(db, { name })).id;
    return { id, admin: api(app, await tokenFor(id, undefined, 'admin-user')) };
  }
  async function driver(tenantId: string) {
    const phone = `08${40_000_000 + ++seq}`;
    const d = await db.driver.create({
      data: {
        tenantId,
        code: `PV-${seq}`,
        name: `คนขับ ${seq}`,
        phone,
        phoneNorm: phone,
        employmentType: 'EMPLOYEE_SALARIED',
      },
    });
    const { token, deviceId } = await driverTokenFor(db, tenantId, d.id);
    app.get(EntitlementService).invalidate();
    return { id: d.id, ref: encodeId('driver', d.id), deviceId, token, call: api(app, token) };
  }
  type D = Awaited<ReturnType<typeof driver>>;
  const notice = async (d: D) =>
    (await d.call.get('/v1/driver/today').expect(200)).body.privacyNotice as {
      version: string;
      controllerName: string;
      dpoName: string | null;
      dpoContact: string | null;
      retention: string | null;
    };
  const shown = ({ version: _v, ...n }: Awaited<ReturnType<typeof notice>>) => n;
  const ack = (o: Record<string, unknown> = {}) => ({
    clientAckId: randomUUID(),
    noticeVersion: null,
    templateVersion: 'draft-2026-12-01',
    acknowledgedAt: '2026-12-07T01:00:00.000Z',
    source: 'live',
    locale: 'th',
    ...o,
  });
  let t: Awaited<ReturnType<typeof tenant>>;
  const state = async (d: D, who = t) =>
    (await who.admin.get(`/v1/drivers/${d.ref}/privacy-acknowledgement`).expect(200)).body;

  beforeAll(async () => {
    await truncateAll();
    app = await bootApp();
    t = await tenant('บริษัท รับทราบ');
  });
  afterAll(async () => {
    await app.close();
    await db.$disconnect();
  });

  it('รับทราบ → เก็บคนขับ/เครื่องจาก token · เวลาเครื่อง + เวลา server · สำเนาข้อความ · audit · เว็บเห็น', async () => {
    const d = await driver(t.id);
    expect(await state(d)).toMatchObject({ status: 'none', latest: null });
    const n = await notice(d);
    const body = ack({ noticeVersion: n.version, notice: shown(n) });
    const r = await d.call.post(ACK).set('X-App-Version', '0.0.5').send(body);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const row = await db.driverPrivacyAcknowledgement.findFirstOrThrow({
      where: { driverId: d.id },
    });
    expect(row).toMatchObject({
      tenantId: t.id,
      driverDeviceId: d.deviceId,
      noticeVersion: n.version,
      currentVersion: n.version,
      noticeSnapshot: shown(n),
      appVersion: '0.0.5',
      source: 'LIVE',
      locale: 'th',
    });
    expect(row.acknowledgedAt?.toISOString()).toBe(body.acknowledgedAt);
    expect(Math.abs(row.receivedAt.getTime() - Date.now())).toBeLessThan(60_000);
    expect(await state(d)).toMatchObject({
      status: 'acknowledged',
      currentVersion: n.version,
      latest: { acknowledgedAt: body.acknowledgedAt, appVersion: '0.0.5', hasContent: true },
    });
    // ส่งซ้ำ = ผลเดิม แถวเดียว audit เดียว · id เดิมคนละเนื้อหา = 409
    const again = await d.call.post(ACK).send(body).expect(200);
    expect(again.body).toEqual(r.body);
    await d.call
      .post(ACK)
      .send({ ...body, acknowledgedAt: '2026-12-07T02:00:00.000Z' })
      .expect(409);
    expect(await db.driverPrivacyAcknowledgement.count({ where: { driverId: d.id } })).toBe(1);
    expect(
      await db.auditLog.count({
        where: { action: 'driver.privacy_acknowledged', entityId: d.id, actorId: `driver:${d.id}` },
      }),
    ).toBe(1);
  });

  it('รับทราบออฟไลน์แล้วบริษัทแก้ประกาศก่อนส่ง → ไม่หาย · เว็บ "ประกาศเปลี่ยน" · รับทราบใหม่ = ปัจจุบัน · แก้กลับ = ข้อความเดิมใช้ได้', async () => {
    const co = await tenant('บริษัท แก้ประกาศ');
    const d = await driver(co.id);
    const old = await notice(d);
    const set = (v: string | null) =>
      co.admin
        .patch('/v1/settings')
        .send({ values: { 'driverApp.privacyDpoName': v } })
        .expect(200);
    await set('คุณสมศรี');
    const cur = await notice(d);
    expect(cur.version).not.toBe(old.version);
    await d.call
      .post(ACK)
      .send(ack({ noticeVersion: old.version, notice: shown(old) }))
      .expect(201);
    expect(await state(d, co)).toMatchObject({ status: 'outdated', currentVersion: cur.version });
    const row = await db.driverPrivacyAcknowledgement.findFirstOrThrow({
      where: { driverId: d.id },
    });
    expect(row).toMatchObject({ noticeSnapshot: shown(old), currentVersion: cur.version });
    await d.call
      .post(ACK)
      .send(ack({ noticeVersion: cur.version }))
      .expect(201);
    expect(await state(d, co)).toMatchObject({
      status: 'acknowledged',
      latest: { hasContent: true },
    });
    await set(null);
    expect(await state(d, co)).toMatchObject({
      status: 'acknowledged',
      latest: { noticeVersion: old.version },
    });
  });

  it('ค่าจากรุ่นก่อน (stored): ไม่รู้เวลา = null · เวอร์ชันเก่าไม่มีสำเนา = hasContent false', async () => {
    const d = await driver(t.id);
    await d.call
      .post(ACK)
      .send(ack({ noticeVersion: '1.0123456789ab', acknowledgedAt: null, source: 'stored' }))
      .expect(201);
    expect(await state(d)).toMatchObject({
      status: 'outdated',
      latest: { source: 'stored', acknowledgedAt: null, hasContent: false },
    });
    // แสดงเฉพาะแม่แบบ = ไม่นับเป็นประกาศของบริษัท
    const e = await driver(t.id);
    await e.call.post(ACK).send(ack()).expect(201);
    expect((await state(e)).status).toBe('outdated');
  });

  it('ตรวจเข้ม: เวอร์ชันผิดรูป · ข้อความไม่ตรง hash · ส่ง driverId มาเอง · token ผู้ใช้ → ไม่รับ', async () => {
    const d = await driver(t.id);
    const n = await notice(d);
    for (const o of [
      { noticeVersion: '1.aaa' },
      { noticeVersion: n.version, notice: { ...shown(n), dpoName: 'ปลอม' } },
      { notice: shown(n) },
      { driverId: d.ref },
      { clientAckId: 'x' },
      { acknowledgedAt: 'x' },
    ])
      expect((await d.call.post(ACK).send(ack(o))).status, JSON.stringify(o)).toBe(422);
    await t.admin.post(ACK).send(ack()).expect(403);
    expect(await db.driverPrivacyAcknowledgement.count({ where: { driverId: d.id } })).toBe(0);
  });

  it('แยกคนขับ/บริษัท: id ซ้ำคนละคนไม่ชนกัน · บริษัทอื่น 404 · RLS · แก้/ลบไม่ได้', async () => {
    const other = await tenant('บริษัท อื่น');
    const [a, b, c] = [await driver(t.id), await driver(t.id), await driver(other.id)];
    const body = ack();
    for (const d of [a, b, c]) await d.call.post(ACK).send(body).expect(201);
    await other.admin.get(`/v1/drivers/${a.ref}/privacy-acknowledgement`).expect(404);
    const where = { clientAckId: body.clientAckId };
    const seen = await app
      .get(DbService)
      .withTenant(other.id, (tx) => tx.driverPrivacyAcknowledgement.findMany({ where }));
    expect(seen.map((x) => x.driverId)).toEqual([c.id]);
    await expect(
      db.driverPrivacyAcknowledgement.updateMany({ where, data: { locale: 'en' } }),
    ).rejects.toThrow();
    await expect(db.driverPrivacyAcknowledgement.deleteMany({ where })).rejects.toThrow();
  });

  const rejected = (o: Record<string, unknown> = {}) => {
    const clientEventId = randomUUID();
    return {
      kind: 'dvirReport',
      clientEventId,
      occurredAt: '2026-12-05T01:00:00.000Z',
      discardedAt: '2026-12-07T01:00:00.000Z',
      reason: 'ตรวจรถใหม่แล้ว',
      errorCode: 'validation_failed',
      errorStatus: 422,
      item: {
        clientEventId,
        items: [{ itemCode: 'BRAKE', status: 'NA' }],
        pods: [{ pin: '1234' }],
      },
      ...o,
    };
  };
  const upload = (d: D, clientEventId: string) =>
    d.call.post('/v1/documents').send({
      kind: 'DVIR_PHOTO',
      mime: 'image/jpeg',
      bytes: 100,
      clientDocumentId: randomUUID(),
      clientEventId,
    });

  it('ยืนยันไม่ส่งรายการที่ระบบไม่รับ: เก็บรายการเดิม + เหตุผลใน audit ครั้งเดียว · ไม่สร้างใบตรวจรถ · รูปอัปโหลดต่อได้เฉพาะเจ้าของ', async () => {
    const [d, e] = [await driver(t.id), await driver(t.id)];
    const body = rejected();
    await upload(d, body.clientEventId).expect(404);
    await d.call.post(DISCARD).send(body).expect(200);
    await d.call.post(DISCARD).send(body).expect(200);
    const logs = await db.auditLog.findMany({ where: { entityId: body.clientEventId } });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      tenantId: t.id,
      actorId: `driver:${d.id}`,
      action: 'driver.queue_item_discarded',
      reason: body.reason,
      after: {
        kind: 'dvirReport',
        errorStatus: 422,
        item: { items: [{ itemCode: 'BRAKE', status: 'NA' }], pods: [{ pin: '***' }] },
      },
    });
    expect(await db.dvirReport.count({ where: { tenantId: t.id } })).toBe(0);
    await upload(e, body.clientEventId).expect(404);
    const ok = await upload(d, body.clientEventId);
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
  });

  it('ไม่รับ: ไม่มีเหตุผล · ปัญหาที่ยังส่งได้ภายหลัง (403/5xx) · id ไม่ตรงรายการ · token ผู้ใช้', async () => {
    const d = await driver(t.id);
    for (const o of [
      { reason: '   ' },
      { errorStatus: 403 },
      { errorStatus: 503 },
      { clientEventId: randomUUID() },
      { kind: 'position' },
    ])
      expect((await d.call.post(DISCARD).send(rejected(o))).status, JSON.stringify(o)).toBe(422);
    await t.admin.post(DISCARD).send(rejected()).expect(403);
  });
});
