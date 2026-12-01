import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { encodeId, tryDecodeId } from '../src/common/ids';
import { EntitlementService } from '../src/modules/entitlements/entitlement.service';
import { MessageDispatcher } from '../src/modules/messaging/message-dispatcher';
import { MessagingProviders } from '../src/modules/messaging/messaging.providers';
import { MockMessagingProvider } from '../src/modules/messaging/providers';
import { createTenantWithDefaults } from '../src/modules/tenants/bootstrap';
import { api, bootApp, driverTokenFor, platform, tokenFor, truncateAll } from './helpers';

/**
 * P2D-ST2-T05 หลังบ้าน (เว็บ) ของแอปคนขับ (plan/14 · docs/04 E1 Offline setting, E2.3 A · spec/04 DRV-104/114/241 · DR-20)
 * - ค่าตั้ง `driverApp.*`: ค่าเริ่ม · ค่าผิด type 422 · แก้ทุกครั้งลง audit (ค่าเดิม/ใหม่/ผู้แก้) · แยกบริษัท
 * - `GET /v1/driver/today` ส่ง `appSettings` + `privacyNotice` + `dispatcherPhone` จากค่าตั้ง (additive)
 * - `POST /v1/drivers/{id}/app-install-link` ส่งลิงก์ติดตั้งแอปทาง SMS ผ่าน outbox เดิม
 * - สัญญาเพิกถอนเครื่อง (DRV-104) ฝั่ง server ปัจจุบัน
 */
describe('P2D-ST2-T05 หลังบ้านของแอปคนขับ', () => {
  let app: NestExpressApplication;
  const db = platform();
  let tenantId: string;
  let otherId: string;
  let admin: string;
  let other: string;
  let seq = 0;
  let sms: MockMessagingProvider;
  const INSTALL_URL = 'https://play.google.com/store/apps/details?id=th.co.innovera.tms.driver';

  async function driver(tid: string, extra: Record<string, unknown> = {}) {
    const phone = `08${String(10_000_000 + ++seq).slice(-8)}`;
    return db.driver.create({
      data: {
        tenantId: tid,
        code: `DRV-B${seq}`,
        name: `คนขับ หลังบ้าน ${seq}`,
        phone,
        phoneNorm: phone,
        employmentType: 'EMPLOYEE_SALARIED',
        ...extra,
      },
    });
  }
  const settings = async (token = admin) =>
    Object.fromEntries(
      (
        (await api(app, token).get('/v1/settings').expect(200)).body.data as {
          key: string;
          value: unknown;
          version: number;
        }[]
      ).map((s) => [s.key, s]),
    ) as Record<string, { value: unknown; version: number }>;
  const patch = (values: Record<string, unknown>, token = admin) =>
    api(app, token).patch('/v1/settings').send({ values });

  beforeAll(async () => {
    await truncateAll();
    app = await bootApp();
    tenantId = (await createTenantWithDefaults(db, { name: 'บริษัท หลังบ้านแอป' })).id;
    otherId = (await createTenantWithDefaults(db, { name: 'บริษัท อื่น' })).id;
    admin = await tokenFor(tenantId, undefined, 'admin-user');
    other = await tokenFor(otherId);
  });
  beforeEach(async () => {
    delete process.env.DRIVER_APP_INSTALL_URL;
    sms = new MockMessagingProvider('SMS');
    app.get(MessagingProviders).use('SMS', sms);
    app.get(MessagingProviders).use('LINE', new MockMessagingProvider('LINE'));
    await db.messageDelivery.deleteMany({});
    await db.messagingSetting.deleteMany({});
    await db.messageRecipientCounter.deleteMany({});
    await db.messagingSetting.create({ data: { tenantId, lineEnabled: true, smsEnabled: true } });
  });
  afterAll(async () => {
    delete process.env.DRIVER_APP_INSTALL_URL;
    await app.close();
    await db.$disconnect();
  });

  it('ค่าตั้ง driverApp.* มีค่าเริ่มตาม plan/14 §4.1', async () => {
    const s = await settings();
    expect(
      Object.fromEntries(
        Object.entries(s)
          .filter(([k]) => k.startsWith('driverApp.'))
          .map(([k, v]) => [k, v.value]),
      ),
    ).toEqual({
      'driverApp.offlineEnabled': true,
      'driverApp.offlineMaxHours': 72,
      'driverApp.dispatcherPhone': null,
      'driverApp.hideContactPhone': false,
      'driverApp.deviceTrustDays': 30,
      'driverApp.allowCarrierDrivers': false,
      'driverApp.requireAcceptance': false,
      'driverApp.geofenceDefaultM': 300,
      'driverApp.allowArriveOutsideGeofence': true,
      'driverApp.allowAdvanceRequest': false,
      'driverApp.allowGalleryPhotos': false,
      'driverApp.minAppVersion': null,
      'driverApp.privacyControllerName': null,
      'driverApp.privacyDpoName': null,
      'driverApp.privacyDpoContact': null,
      'driverApp.privacyRetention': null,
    });
  });

  it('ค่าผิด type → 422 ทั้งก้อน (ไม่บันทึกบางส่วน)', async () => {
    const bad: [string, unknown][] = [
      ['driverApp.offlineEnabled', 'yes'],
      ['driverApp.offlineMaxHours', 6],
      ['driverApp.offlineMaxHours', 72.5],
      ['driverApp.deviceTrustDays', 0],
      ['driverApp.deviceTrustDays', '30'],
      ['driverApp.geofenceDefaultM', 10],
      ['driverApp.dispatcherPhone', 'โทรหาฉัน'],
      ['driverApp.minAppVersion', 'v1'],
      ['driverApp.privacyDpoName', '   '],
      ['driverApp.privacyDpoName', 'x'.repeat(201)],
      ['driverApp.allowCarrierDrivers', 1],
    ];
    for (const [k, v] of bad) {
      const r = await patch({ 'driverApp.requireAcceptance': true, [k]: v });
      expect([k, r.status, r.body.code]).toEqual([k, 422, 'validation_failed']);
      expect(r.body.errors[0].field).toBe(`values.${k}`);
    }
    expect((await settings())['driverApp.requireAcceptance']!.value).toBe(false);
  });

  it('แก้ค่าตั้งแอปลง audit ทุกครั้ง (ค่าเดิม/ใหม่/ผู้แก้) · ค่าเดิมซ้ำไม่ลง · บริษัทอื่นไม่เห็น/ไม่กระทบ', async () => {
    const r = await patch({
      'driverApp.dispatcherPhone': ' 081-222-3333 ',
      'driverApp.offlineMaxHours': 48,
      'driverApp.privacyDpoName': 'คุณสมศรี ใจดี',
      'driverApp.minAppVersion': '1.2.0',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const s = await settings();
    expect(s['driverApp.dispatcherPhone']!.value).toBe('081-222-3333');
    expect(s['driverApp.minAppVersion']!.value).toBe('1.2.0');
    const logs = await db.auditLog.findMany({
      where: { tenantId, action: 'tenant_setting.updated', entityId: { startsWith: 'driverApp.' } },
      orderBy: { seq: 'asc' },
    });
    expect(logs.map((l) => l.entityId).sort()).toEqual([
      'driverApp.dispatcherPhone',
      'driverApp.minAppVersion',
      'driverApp.offlineMaxHours',
      'driverApp.privacyDpoName',
    ]);
    const hours = logs.find((l) => l.entityId === 'driverApp.offlineMaxHours')!;
    expect(hours).toMatchObject({
      actorId: 'admin-user',
      before: { 'driverApp.offlineMaxHours': 72 },
      after: { 'driverApp.offlineMaxHours': 48 },
    });
    // บันทึกค่าเดิม = ไม่ลง audit เพิ่ม
    await patch({ 'driverApp.offlineMaxHours': 48 }).expect(200);
    expect(
      await db.auditLog.count({
        where: {
          tenantId,
          action: 'tenant_setting.updated',
          entityId: 'driverApp.offlineMaxHours',
        },
      }),
    ).toBe(1);
    // ไม่มีสิทธิ์ settings:write → 403
    const viewer = await tokenFor(tenantId, 'settings:read', 'viewer');
    expect((await patch({ 'driverApp.offlineMaxHours': 24 }, viewer)).status).toBe(403);

    // tenant B: ยังเป็นค่าเริ่ม · แก้ของตัวเองไม่กระทบ A
    const sb = await settings(other);
    expect(sb['driverApp.dispatcherPhone']!.value).toBeNull();
    expect(sb['driverApp.offlineMaxHours']!.value).toBe(72);
    await patch({ 'driverApp.offlineMaxHours': 100 }, other).expect(200);
    expect((await settings())['driverApp.offlineMaxHours']!.value).toBe(48);
    expect(
      await db.auditLog.count({
        where: { tenantId: otherId, entityId: 'driverApp.offlineMaxHours' },
      }),
    ).toBe(1);
  });

  it('GET /v1/driver/today: appSettings + privacyNotice (เวอร์ชันเพิ่มเมื่อแก้) + dispatcherPhone จากค่าตั้ง (ไม่ตั้ง = เบอร์หน้าติดตาม)', async () => {
    const t = (await createTenantWithDefaults(db, { name: 'บริษัท ขนส่งแอป' })).id;
    const tk = await tokenFor(t);
    const d = await driver(t);
    const { token } = await driverTokenFor(db, t, d.id);
    app.get(EntitlementService).invalidate();
    const today = async () => {
      const r = await api(app, token).get('/v1/driver/today');
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return r.body;
    };
    let b = await today();
    expect(b.dispatcherPhone).toBeNull();
    expect(b.appSettings).toEqual({
      offlineEnabled: true,
      offlineMaxHours: 72,
      hideContactPhone: false,
      requireAcceptance: false,
      geofenceDefaultM: 300,
      allowArriveOutsideGeofence: true,
      allowAdvanceRequest: false,
      allowGalleryPhotos: false,
      minAppVersion: null,
    });
    const v0 = b.privacyNotice.version as string;
    expect(v0).toMatch(/^1\.[0-9a-f]{12}$/);
    expect(b.privacyNotice).toEqual({
      version: v0,
      controllerName: 'บริษัท ขนส่งแอป',
      dpoName: null,
      dpoContact: null,
      retention: null,
    });
    const etag0 = (await api(app, token).get('/v1/driver/today')).headers.etag;
    // ค่าตั้งที่ไม่อยู่ในข้อความประกาศ → เวอร์ชันเดิม (ไม่ต้องรับทราบใหม่)
    await patch({ 'driverApp.offlineMaxHours': 24 }, tk).expect(200);
    expect((await today()).privacyNotice.version).toBe(v0);
    // review: ชื่อผู้ควบคุมข้อมูลใช้ชื่อองค์กรแทน → เปลี่ยนชื่อองค์กร = ข้อความเปลี่ยน = เวอร์ชันเปลี่ยน
    await patch({ 'org.name': 'บริษัท ขนส่งแอป ใหม่' }, tk).expect(200);
    b = await today();
    expect(b.privacyNotice.controllerName).toBe('บริษัท ขนส่งแอป ใหม่');
    const v1 = b.privacyNotice.version as string;
    expect(v1).not.toBe(v0);

    await patch({ 'tracking.contactPhone': '02-118-4400' }, tk).expect(200);
    expect((await today()).dispatcherPhone).toBe('02-118-4400');
    await patch(
      {
        'driverApp.dispatcherPhone': '081-555-0000',
        'driverApp.hideContactPhone': true,
        'driverApp.offlineEnabled': false,
        'driverApp.privacyControllerName': 'บริษัท ขนส่งแอป จำกัด',
        'driverApp.privacyDpoContact': 'dpo@example.co.th',
      },
      tk,
    ).expect(200);
    b = await today();
    expect(b.dispatcherPhone).toBe('081-555-0000');
    expect(b.appSettings).toMatchObject({ hideContactPhone: true, offlineEnabled: false });
    expect(b.privacyNotice).toMatchObject({
      controllerName: 'บริษัท ขนส่งแอป จำกัด',
      dpoContact: 'dpo@example.co.th',
    });
    const v2 = b.privacyNotice.version as string;
    expect([v0, v1]).not.toContain(v2);
    // ค่าตั้งเปลี่ยน = ETag เปลี่ยน (แอปได้ค่าใหม่ ไม่ได้ 304)
    const etag1 = (await api(app, token).get('/v1/driver/today')).headers.etag;
    expect(etag1).not.toBe(etag0);
    // แก้ช่องเดิมอีกครั้ง (ล้างค่า) → เวอร์ชันเปลี่ยน (คนขับต้องรับทราบใหม่ — M10)
    await patch({ 'driverApp.privacyDpoContact': null }, tk).expect(200);
    b = await today();
    expect(b.privacyNotice.dpoContact).toBeNull();
    expect([v0, v1, v2]).not.toContain(b.privacyNotice.version);
  });

  it('ส่งลิงก์ติดตั้งแอปทาง SMS → outbox → worker ส่งข้อความไทยมี URL ติดตั้ง · audit · ผู้รับปิดบัง', async () => {
    process.env.DRIVER_APP_INSTALL_URL = INSTALL_URL;
    const d = await driver(tenantId);
    const did = encodeId('driver', d.id);
    const r = await api(app, admin)
      .post(`/v1/drivers/${did}/app-install-link`)
      .send({ channel: 'sms' });
    expect(r.status, JSON.stringify(r.body)).toBe(202);
    expect(r.body).toMatchObject({
      channel: 'sms',
      template: 'driver_app_install',
      status: 'queued',
      entityType: 'driver',
      entityId: did,
      linkId: null,
      carrierId: null,
    });
    expect(r.body.recipient).not.toContain(d.phone);
    const row = await db.messageDelivery.findUniqueOrThrow({
      where: { id: tryDecodeId('messageDelivery', r.body.id)! },
    });
    expect(JSON.stringify(row.vars)).not.toContain('play.google');
    expect(row).toMatchObject({ recipientType: 'driver', recipientRefId: d.id });
    // ดูผลได้ด้วย master:read
    const viewer = await tokenFor(tenantId, 'master:read', 'viewer');
    expect((await api(app, viewer).get(`/v1/messages/${r.body.id}`)).status).toBe(200);
    const audit = await db.auditLog.findFirst({
      where: { tenantId, action: 'message.queued', entityId: d.id },
    });
    expect(audit?.after).toMatchObject({ template: 'driver_app_install', channel: 'sms' });

    expect(await app.get(MessageDispatcher).drain()).toBe(1);
    expect(sms.sent).toHaveLength(1);
    expect(sms.sent[0]!.to).toBe(d.phone);
    expect(sms.sent[0]!.text).toBe(
      `TMS: ติดตั้งแอปคนขับ แล้วเข้าสู่ระบบด้วยเบอร์นี้ ${INSTALL_URL}`,
    );
    expect((await api(app, admin).get(`/v1/messages/${r.body.id}`)).body.status).toBe('sent');
  });

  it('ส่งลิงก์ติดตั้ง: LINE ไม่มีผู้รับ 422 · ไม่ตั้ง URL 409 · SMS ปิด 409 · คนขับปิดใช้งาน 409 · ไม่มีสิทธิ์ 403 · บริษัทอื่น 404', async () => {
    const d = await driver(tenantId);
    const did = encodeId('driver', d.id);
    const send = (body: object, token = admin, id = did) =>
      api(app, token).post(`/v1/drivers/${id}/app-install-link`).send(body);

    let r = await send({ channel: 'sms' });
    expect([r.status, r.body.code, r.body.errors?.[0]?.code]).toEqual([
      409,
      'channel_unavailable',
      'install_url_missing',
    ]);
    process.env.DRIVER_APP_INSTALL_URL = 'http://evil.example.com/app';
    expect((await send({ channel: 'sms' })).body.errors?.[0]?.code).toBe('install_url_missing');
    process.env.DRIVER_APP_INSTALL_URL = INSTALL_URL;

    r = await send({ channel: 'line' });
    expect([r.status, r.body.errors?.[0]?.code]).toEqual([422, 'recipient_missing']);
    r = await send({ channel: 'fax' });
    expect(r.status).toBe(422);

    await db.messagingSetting.updateMany({ where: { tenantId }, data: { smsEnabled: false } });
    r = await send({ channel: 'sms' });
    expect([r.status, r.body.code]).toEqual([409, 'channel_unavailable']);
    await db.messagingSetting.updateMany({ where: { tenantId }, data: { smsEnabled: true } });

    const off = await driver(tenantId, { status: 'INACTIVE' });
    r = await send({ channel: 'sms' }, admin, encodeId('driver', off.id));
    expect([r.status, r.body.code]).toEqual([409, 'invalid_state_transition']);

    const viewer = await tokenFor(tenantId, 'master:read', 'viewer');
    expect((await send({ channel: 'sms' }, viewer)).status).toBe(403);
    expect((await send({ channel: 'sms' }, other)).status).toBe(404);
    expect(await db.messageDelivery.count()).toBe(0);
  });

  it('รายการเครื่องของคนขับ (เวอร์ชันแอป/ใช้ล่าสุด) · บริษัทอื่น 404 · เพิกถอน → token เครื่องนั้นใช้ไม่ได้ทันที (สัญญา DRV-104 ฝั่ง server)', async () => {
    const d = await driver(tenantId);
    const did = encodeId('driver', d.id);
    const { token, deviceId } = await driverTokenFor(db, tenantId, d.id);
    app.get(EntitlementService).invalidate();
    expect((await api(app, token).get('/v1/driver/today')).status).toBe(200);
    const list = (await api(app, admin).get(`/v1/drivers/${did}/devices`).expect(200)).body.data;
    expect(list[0]).toMatchObject({
      id: encodeId('driverDevice', deviceId),
      appVersion: '1.0.0',
      status: 'active',
    });
    expect(list[0].lastSeenAt).not.toBeNull();
    expect((await api(app, other).get(`/v1/drivers/${did}/devices`)).status).toBe(404);

    await api(app, admin)
      .delete(`/v1/drivers/${did}/devices/${list[0].id}`)
      .send({ reason: 'คนขับแจ้งเครื่องหาย' })
      .expect(204);
    const r = await api(app, token).get('/v1/driver/today');
    expect([r.status, r.body.code]).toEqual([401, 'unauthorized']);
  });

  it('cache ค่าตั้งรถร่วม: อ่านซ้ำภายใน 60 วิไม่ query · หมดอายุ/ล้างแล้วอ่านใหม่', async () => {
    const {
      cachedCarrierDrivers,
      rememberCarrierDrivers,
      invalidateCarrierDrivers,
      CARRIER_SETTING_TTL_MS,
    } = await import('../src/modules/driver-app/carrier-setting-cache');
    const t0 = 1_000_000;
    rememberCarrierDrivers('t-x', true, t0);
    expect(cachedCarrierDrivers('t-x', t0 + CARRIER_SETTING_TTL_MS - 1)).toBe(true);
    expect(cachedCarrierDrivers('t-x', t0 + CARRIER_SETTING_TTL_MS)).toBeUndefined();
    rememberCarrierDrivers('t-x', false);
    invalidateCarrierDrivers('t-x');
    expect(cachedCarrierDrivers('t-x')).toBeUndefined();
  });
});
