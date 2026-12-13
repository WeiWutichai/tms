import { RateLimitService } from '../src/http/rate-limit/rate-limit.service';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { WEBHOOK_EVENT_TYPES, WEBHOOK_MAX_ATTEMPTS } from '@tms/domain';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { encodeId, tryDecodeId } from '../src/common/ids';
import { DbService, type Tx } from '../src/db/db.service';
import { OutboxDispatcher } from '../src/modules/integration/outbox.dispatcher';
import { WebhookEngine } from '../src/modules/webhooks/webhook-engine';
import { WebhookOpsService } from '../src/modules/webhooks/webhook-ops.service';
import { WebhookRetentionService } from '../src/modules/webhooks/webhook-retention';
import { TenantLifecycleService } from '../src/modules/tenants/tenant-lifecycle.service';
import { api, bootApp, createTenant, platform, tokenFor, truncateAll } from './helpers';

interface Hit {
  headers: IncomingHttpHeaders;
  body: string;
}

/** ปลายทางทดสอบในเครื่อง — `status` กำหนดคำตอบ */
class Receiver {
  hits: Hit[] = [];
  status = 200;
  /** หน่วงคำตอบ (ms) — จำลองปลายทางช้าระหว่างรอบอัตโนมัติ */
  delayMs = 0;
  private server!: Server;
  port = 0;
  async start() {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        this.hits.push({ headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
        const st = this.status;
        const send = () => {
          if (res.destroyed) return;
          res.writeHead(st, { 'content-type': 'application/json' });
          res.end(st < 300 ? '{"received":true}' : '{"error":"down"}');
        };
        if (this.delayMs) setTimeout(send, this.delayMs);
        else send();
      });
    });
    await new Promise<void>((ok) => this.server.listen(0, '127.0.0.1', ok));
    this.port = (this.server.address() as AddressInfo).port;
    return this;
  }
  url(path = '/hook') {
    return `http://127.0.0.1:${this.port}${path}`;
  }
  close() {
    this.server.closeAllConnections?.();
    return new Promise<void>((ok) => this.server.close(() => ok()));
  }
}

/**
 * ST7-T05 Webhook ops (docs/04 G1 "Webhook ops"; spec/07 INT-105/106/109)
 * เกณฑ์ตรวจรับ: ดู delivery ที่ล้มเหลวแล้วสั่ง retry สำเร็จ (UI ใน e2e/webhook-ops.spec.ts)
 */
describe('webhook ops (ST7-T05)', () => {
  let app: NestExpressApplication;
  const plat = platform();
  let db: DbService;
  let dispatcher: OutboxDispatcher;
  const rx = new Receiver();
  let tenantId: string;
  let token: string;
  let userId: string;

  const emit = (type: string, occurredAt?: Date) =>
    db.withTenant(tenantId, (tx: Tx) =>
      tx.domainEvent.create({
        data: {
          tenantId,
          type,
          entityType: type.split('.')[0]!,
          localId: randomUUID(),
          snapshot: { id: 'ord_x', status: 'created' },
          ...(occurredAt ? { occurredAt } : {}),
        },
      }),
    );
  const drain = async () => {
    await plat.$executeRaw`UPDATE integration_outbox SET next_run_at = now() - interval '1 second'
                            WHERE status IN ('PENDING', 'FAILED_RETRYABLE')`;
    return dispatcher.drain();
  };
  async function createHook(events: string[], extraHeaders?: { name: string; value: string }[]) {
    process.env.WEBHOOK_ALLOW_PRIVATE_TARGETS = '1';
    try {
      const r = await api(app, token)
        .post('/v1/webhooks')
        .send({ url: rx.url(`/h${randomUUID().slice(0, 8)}`), events, extraHeaders });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      // ข้ามคำสั่ง verification (สนใจเฉพาะ event)
      await plat.$executeRaw`UPDATE integration_outbox SET status = 'SKIPPED'
                              WHERE operation = 'webhook.verification' AND status = 'PENDING'`;
      return r.body as { id: string; version: number; url: string };
    } finally {
      delete process.env.WEBHOOK_ALLOW_PRIVATE_TARGETS;
    }
  }
  const ep = (id: string) => tryDecodeId('webhookEndpoint', id)!;
  const resetLimits = () => app.get(RateLimitService).reset('whr:');

  /** endpoint ที่ event แรกล้ม (500 → FAILED รอ retry) — คืน delivery ล่าสุด */
  async function failedDelivery(events = ['order.created']) {
    const h = await createHook(events, [{ name: 'X-Client-Token', value: 'client-secret-123' }]);
    rx.status = 500;
    const ev = await emit('order.created');
    await drain();
    const list = await api(app, token)
      .get(`/v1/webhook-deliveries?eventId=${encodeId('event', ev.id)}`)
      .expect(200);
    expect(list.body.data).toHaveLength(1);
    return { h, ev, d: list.body.data[0] as Record<string, unknown> };
  }

  beforeAll(async () => {
    await truncateAll();
    app = await bootApp();
    db = app.get(DbService);
    dispatcher = app.get(OutboxDispatcher);
    await rx.start();
    tenantId = (await createTenant(plat, 'บริษัท ส่งซ้ำ')).id;
    userId = (
      await plat.appUser.create({
        data: { tenantId, email: 'ops@hook.test', name: 'ผู้ดูแล ทดสอบ', status: 'ACTIVE' },
      })
    ).id;
    token = await tokenFor(tenantId, '*', userId);
  });
  beforeEach(async () => {
    rx.hits = [];
    rx.status = 200;
    rx.delayMs = 0;
    await resetLimits();
    (app.get(WebhookOpsService) as unknown as { resultWaitMs: number }).resultWaitMs = 10_500;
    app.get(WebhookEngine).sendOptions = { allowPrivate: true };
    await plat.$executeRaw`UPDATE integration_outbox SET status = 'SKIPPED', lease_id = NULL, lease_until = NULL
                            WHERE status IN ('PENDING', 'IN_FLIGHT', 'FAILED_RETRYABLE')`;
    await plat.webhookEndpoint.updateMany({
      where: { deletedAt: null },
      data: { deletedAt: new Date() },
    });
    await plat.integrationSubscription.updateMany({
      where: { sink: 'webhook' },
      data: { active: false },
    });
  });
  afterAll(async () => {
    await rx.close();
    await app.close();
    await plat.$disconnect();
  });

  it('event-types: ครบทุก event สาธารณะ + คำอธิบายไทย + ตัวอย่าง data.object', async () => {
    const r = await api(app, token).get('/v1/webhooks/event-types').expect(200);
    expect(r.body.data.map((x: { type: string }) => x.type)).toEqual([...WEBHOOK_EVENT_TYPES]);
    for (const x of r.body.data) {
      expect(x.description).toMatch(/[฀-๿]/);
      expect(x.resource).toBe(x.type.split('.')[0]);
      expect(x.sample).not.toHaveProperty('sampleEventType'); // ตัวอย่างล้วน (ST7-T06 ตรวจกับ schema ใน event-contract)
    }
  });

  it('ประวัติการส่ง: กรอง eventId/endpointId/status/test + แบ่งหน้า · รายละเอียดไม่เปิดค่า header เพิ่มเติม/ลายเซ็นเต็ม', async () => {
    const { h, ev, d } = await failedDelivery();
    expect(d).toMatchObject({
      endpointId: h.id,
      eventId: encodeId('event', ev.id),
      eventType: 'order.created',
      attempt: 1,
      test: false,
      status: 'failed',
      responseStatus: 500,
      errorCode: 'http_status',
    });
    expect(d.id).toMatch(/^whd_[0-9a-f]{32}$/);
    expect(d.nextRetryAt).not.toBeNull();
    // event ทดสอบ 1 ครั้ง (ของ endpoint เดียวกัน)
    rx.status = 200;
    await api(app, token).post(`/v1/webhooks/${h.id}/test`).send({}).expect(200);
    const all = await api(app, token).get(`/v1/webhook-deliveries?endpointId=${h.id}`).expect(200);
    expect(all.body.data).toHaveLength(2);
    expect(all.body.data[0].test).toBe(true); // ใหม่สุดก่อน
    const real = await api(app, token)
      .get(`/v1/webhook-deliveries?endpointId=${h.id}&test=false&status=failed,exhausted`)
      .expect(200);
    expect(real.body.data.map((x: { id: string }) => x.id)).toEqual([d.id]);
    const p1 = await api(app, token)
      .get(`/v1/webhook-deliveries?endpointId=${h.id}&limit=1`)
      .expect(200);
    expect(p1.body.hasMore).toBe(true);
    const p2 = await api(app, token)
      .get(`/v1/webhook-deliveries?endpointId=${h.id}&limit=1&cursor=${p1.body.nextCursor}`)
      .expect(200);
    expect(p2.body.data[0].id).toBe(d.id);
    expect(p2.body.hasMore).toBe(false);
    expect(
      (await api(app, token).get('/v1/webhook-deliveries?cursor=bad').expect(422)).body.code,
    ).toBe('validation_failed');
    expect((await api(app, token).get('/v1/webhook-deliveries?status=ok')).status).toBe(422);

    const det = await api(app, token).get(`/v1/webhook-deliveries/${d.id}`).expect(200);
    expect(det.body.requestHeaders['X-Client-Token']).toBe('***');
    expect(det.body.requestHeaders['X-TMS-Signature']).toMatch(/^t=\d+,v1=[0-9a-f]{4}…$/);
    expect(JSON.stringify(det.body)).not.toContain('client-secret-123');
    expect(JSON.stringify(det.body)).not.toContain('whsec_');
    expect(JSON.parse(det.body.requestBody)).toMatchObject({
      id: encodeId('event', ev.id),
      type: 'order.created',
    });
    expect(det.body.responseBody).toBe('{"error":"down"}');
    expect((await api(app, token).get(`/v1/webhook-deliveries/whd_${'0'.repeat(32)}`)).status).toBe(
      404,
    );
  });

  it('retry หลังแก้ปลายทาง: ผ่าน outbox → สำเร็จ · id เดิม · X-TMS-Attempt +1 · รอบอัตโนมัติที่ค้างถูกยกเลิก · ตัวนับล้าง · audit', async () => {
    const { h, ev, d } = await failedDelivery();
    const before = await plat.webhookEndpoint.findUniqueOrThrow({ where: { id: ep(h.id) } });
    expect(before.lastFailureAt).not.toBeNull();
    rx.status = 200;
    rx.hits = [];
    const r = await api(app, token).post(`/v1/webhook-deliveries/${d.id}/retry`).send({});
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({
      state: 'delivered',
      status: 200,
      attempt: 2,
      endpointId: h.id,
      eventId: encodeId('event', ev.id),
    });
    expect(rx.hits).toHaveLength(1);
    expect(rx.hits[0]!.headers['x-tms-event-id']).toBe(encodeId('event', ev.id));
    expect(rx.hits[0]!.headers['x-tms-attempt']).toBe('2');
    expect(rx.hits[0]!.headers['x-client-token']).toBe('client-secret-123');
    expect(JSON.parse(rx.hits[0]!.body).id).toBe(encodeId('event', ev.id));
    // คำสั่งส่งซ้ำอยู่ใน outbox (DONE) + คำสั่งรอบอัตโนมัติเดิมถูกยกเลิก (ไม่ส่งซ้ำอีกรอบ)
    const cmds = await plat.integrationOutbox.findMany({
      where: { eventId: ev.id, sink: 'webhook' },
      orderBy: { seq: 'asc' },
    });
    expect(cmds.map((c) => [c.operation, c.status])).toEqual([
      ['order.created', 'SKIPPED'],
      ['webhook.redeliver', 'DONE'],
    ]);
    expect((cmds[0]!.lastError as { code: string }).code).toBe('superseded_by_manual');
    expect(await drain()).toBe(0);
    const after = await plat.webhookEndpoint.findUniqueOrThrow({ where: { id: ep(h.id) } });
    expect(after.consecutiveFailures).toBe(0);
    expect(after.lastSuccessAt).not.toBeNull();
    const got = await api(app, token).get(`/v1/webhooks/${h.id}`).expect(200);
    expect(got.body.status).toBe('active');
    const list = await api(app, token)
      .get(`/v1/webhook-deliveries?eventId=${encodeId('event', ev.id)}`)
      .expect(200);
    expect(
      list.body.data.map((x: { attempt: number; status: string }) => [x.attempt, x.status]),
    ).toEqual([
      [2, 'delivered'],
      [1, 'failed'],
    ]);
    const audit = await plat.auditLog.findFirstOrThrow({
      where: { entityId: ep(h.id), action: 'webhook_endpoint.delivery_retried' },
    });
    expect(audit.actorId).toBe(userId);
    expect(audit.after).toMatchObject({
      eventId: encodeId('event', ev.id),
      attempt: 2,
      deliveryId: d.id,
    });
  });

  it('retry ที่ยังล้ม: ครั้งเดียว ไม่ retry อัตโนมัติ · ไม่นับเข้าการปิดอัตโนมัติ · รอบอัตโนมัติเดิมยังเดินต่อ', async () => {
    const { h, d } = await failedDelivery();
    rx.status = 503;
    const r = await api(app, token).post(`/v1/webhook-deliveries/${d.id}/retry`).send({});
    expect(r.body).toMatchObject({ state: 'failed', status: 503, attempt: 2 });
    const row = await plat.webhookDelivery.findFirstOrThrow({
      where: { id: tryDecodeId('webhookDelivery', r.body.deliveryId)! },
    });
    expect(row).toMatchObject({ status: 'EXHAUSTED', nextRetryAt: null, attempt: 2 });
    const cmds = await plat.integrationOutbox.findMany({
      where: { targetId: ep(h.id), sink: 'webhook', operation: { not: 'webhook.verification' } },
      orderBy: { seq: 'asc' },
    });
    expect(cmds.map((c) => c.status)).toEqual(['FAILED_RETRYABLE', 'FAILED_FINAL']);
    const e = await plat.webhookEndpoint.findUniqueOrThrow({ where: { id: ep(h.id) } });
    expect(e.consecutiveFailures).toBe(0);
  });

  it('retry ใช้ SSRF guard เดียวกัน: ปลายทางภายในเมื่อไม่อนุญาต → failed ssrf_blocked ไม่ยิงจริง', async () => {
    const { d } = await failedDelivery();
    app.get(WebhookEngine).sendOptions = {};
    rx.hits = [];
    rx.status = 200;
    const r = await api(app, token).post(`/v1/webhook-deliveries/${d.id}/retry`).send({});
    expect(r.body).toMatchObject({ state: 'failed', status: null, errorCode: 'ssrf_blocked' });
    expect(rx.hits).toHaveLength(0);
  });

  it('retry: event ทดสอบ → 422 · endpoint ปิด → 409 · ถี่เกิน → 429 · ไม่มีสิทธิ์เขียน/ไม่ใช่ผู้ใช้ → 403', async () => {
    const { h, d } = await failedDelivery();
    rx.status = 200;
    await api(app, token).post(`/v1/webhooks/${h.id}/test`).send({}).expect(200);
    const testRow = (
      await api(app, token).get(`/v1/webhook-deliveries?endpointId=${h.id}&test=true`).expect(200)
    ).body.data[0];
    expect(
      (await api(app, token).post(`/v1/webhook-deliveries/${testRow.id}/retry`).send({})).body.code,
    ).toBe('webhook_not_retryable');

    const viewer = await tokenFor(tenantId, 'settings:read', userId);
    expect((await api(app, viewer).get(`/v1/webhook-deliveries/${d.id}`)).status).toBe(200);
    expect(
      (await api(app, viewer).post(`/v1/webhook-deliveries/${d.id}/retry`).send({})).status,
    ).toBe(403);
    const ev = (d.eventId as string).slice(4);
    expect((await api(app, viewer).post(`/v1/events/evt_${ev}/redeliver`).send({})).status).toBe(
      403,
    );

    expect(
      (await api(app, token).post(`/v1/webhook-deliveries/${d.id}/retry`).send({})).status,
    ).toBe(200);
    const again = await api(app, token).post(`/v1/webhook-deliveries/${d.id}/retry`).send({});
    expect(again.status).toBe(429);
    expect(again.body.retryAfter).toBeGreaterThan(0);

    await resetLimits();
    const off = await api(app, token)
      .post(`/v1/webhooks/${h.id}/disable`)
      .set('If-Match', `"${(await api(app, token).get(`/v1/webhooks/${h.id}`)).body.version}"`)
      .send({ reason: 'ปิดชั่วคราวระหว่างย้ายระบบ' });
    expect(off.status).toBe(200);
    const r = await api(app, token).post(`/v1/webhook-deliveries/${d.id}/retry`).send({});
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('invalid_state_transition');
    // คำขอที่ถูกปฏิเสธไม่กินโควตา — เปิดแล้วส่งซ้ำได้ทันที
    await api(app, token)
      .post(`/v1/webhooks/${h.id}/enable`)
      .set('If-Match', `"${off.body.version}"`)
      .send({})
      .expect(200);
    expect(
      (await api(app, token).post(`/v1/webhook-deliveries/${d.id}/retry`).send({})).status,
    ).toBe(200);
    // ยกเลิกสมัคร event นี้แล้ว → retry ตรวจ subscription ปัจจุบันเหมือน redeliver
    await resetLimits();
    const cur = (await api(app, token).get(`/v1/webhooks/${h.id}`)).body;
    await api(app, token)
      .patch(`/v1/webhooks/${h.id}`)
      .set('If-Match', `"${cur.version}"`)
      .send({ events: ['trip.dispatched'] })
      .expect(200);
    const ns = await api(app, token).post(`/v1/webhook-deliveries/${d.id}/retry`).send({});
    expect(ns.status).toBe(422);
    expect(ns.body.code).toBe('webhook_event_not_subscribed');
  });

  it('X-TMS-Attempt ไม่ซ้ำ: รอบอัตโนมัติกำลังส่งช้าอยู่ (IN_FLIGHT ครั้งที่ 2) → ส่งซ้ำได้ครั้งที่ 3', async () => {
    const { ev } = await failedDelivery();
    rx.status = 200;
    rx.delayMs = 1500;
    rx.hits = [];
    const auto = drain();
    for (let i = 0; i < 50; i++) {
      const n = await plat.integrationOutbox.count({
        where: { eventId: ev.id, status: 'IN_FLIGHT', operation: 'order.created' },
      });
      if (n) break;
      await new Promise((ok) => setTimeout(ok, 50));
    }
    const d1 = (
      await api(app, token)
        .get(`/v1/webhook-deliveries?eventId=${encodeId('event', ev.id)}`)
        .expect(200)
    ).body.data[0];
    const r = await api(app, token).post(`/v1/webhook-deliveries/${d1.id}/retry`).send({});
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ state: 'delivered', attempt: 3 });
    await auto;
    expect(rx.hits.map((x) => x.headers['x-tms-attempt']).sort()).toEqual(['2', '3']);
    const attempts = (
      await plat.webhookDelivery.findMany({ where: { eventId: ev.id }, select: { attempt: true } })
    ).map((x) => x.attempt);
    expect(new Set(attempts).size).toBe(attempts.length);
  });

  it('ส่งซ้ำเมื่อปลายทางส่งพร้อมกันครบเพดาน (3) → ไม่ข้ามเพดาน รอผลแล้วตอบ queued', async () => {
    const { h, d } = await failedDelivery();
    (app.get(WebhookOpsService) as unknown as { resultWaitMs: number }).resultWaitMs = 300;
    const busy = await plat.integrationOutbox.findFirstOrThrow({
      where: { targetId: ep(h.id), operation: 'order.created' },
    });
    // คำสั่งอื่น 3 ตัวกำลังส่งอยู่ที่ endpoint นี้
    for (let i = 0; i < 3; i++)
      await plat.$executeRaw`
        INSERT INTO integration_outbox (tenant_id, kind, sink, target_id, operation, entity_type, local_id, event_id,
                                        serialize_key, idempotency_key, status, lease_id, lease_until, updated_at)
        VALUES (${tenantId}::uuid, 'WEBHOOK', 'webhook', ${busy.targetId}, 'order.created', 'order', gen_random_uuid(),
                ${busy.eventId}::uuid, ${`busy-${i}-${randomUUID()}`}, ${`busy-${i}-${randomUUID()}`},
                'IN_FLIGHT', gen_random_uuid(), now() + interval '1 minute', now())`;
    rx.status = 200;
    rx.hits = [];
    const r = await api(app, token).post(`/v1/webhook-deliveries/${d.id}/retry`).send({});
    expect(r.status).toBe(200);
    expect(r.body.state).toBe('queued');
    expect(rx.hits).toHaveLength(0);
  });

  it('ดูข้อมูลตามสิทธิ์ราคา: API key ที่มี settings:read แต่ไม่มี prices.*:read ไม่เห็นฟิลด์ราคาใน payload', async () => {
    const h = await createHook(['order.created']);
    rx.status = 500;
    const ev = await db.withTenant(tenantId, (tx: Tx) =>
      tx.domainEvent.create({
        data: {
          tenantId,
          type: 'order.created',
          entityType: 'order',
          localId: randomUUID(),
          snapshot: { id: 'ord_p', lines: [{ sellPrice: '1500.00', buyPrice: '1200.00', qty: 2 }] },
        },
      }),
    );
    await drain();
    const row = (
      await api(app, token)
        .get(`/v1/webhook-deliveries?eventId=${encodeId('event', ev.id)}`)
        .expect(200)
    ).body.data[0];
    const full = await api(app, token).get(`/v1/webhook-deliveries/${row.id}`).expect(200);
    expect(full.body.requestBody).toContain('"sellPrice":"1500.00"');
    const key = await api(app, token)
      .post('/v1/api-keys')
      .send({
        name: `viewer ${randomUUID().slice(0, 6)}`,
        scopes: ['settings:read'],
        expiresInDays: 30,
      });
    expect(key.status, JSON.stringify(key.body)).toBe(201);
    const viaKey = await api(app, key.body.secret)
      .get(`/v1/webhook-deliveries/${row.id}`)
      .expect(200);
    const body = JSON.parse(viaKey.body.requestBody);
    expect(body.data.object.lines[0]).toEqual({ qty: 2 });
    expect(viaKey.body.requestBody).not.toContain('1500.00');
    expect(viaKey.body.requestBody).not.toContain('1200.00');
    // body ที่ไม่ใช่ JSON (ตัดราคาไม่ได้) → ต้องมีสิทธิ์ราคาทั้งสองฝั่ง
    await plat.$executeRaw`UPDATE webhook_delivery SET request_body = 'sellPrice=1500.00'
                            WHERE id = ${tryDecodeId('webhookDelivery', row.id)!}::uuid`;
    expect(
      (await api(app, key.body.secret).get(`/v1/webhook-deliveries/${row.id}`).expect(200)).body
        .requestBody,
    ).toBeNull();
    expect(
      (await api(app, token).get(`/v1/webhook-deliveries/${row.id}`).expect(200)).body.requestBody,
    ).toBe('sellPrice=1500.00');
  });

  it('redeliver: event ที่เกิดระหว่างปิด endpoint ส่งได้หลังเปิด (INT-105) · ไม่ระบุ endpoint = ทุกตัวที่สมัคร · ไม่สมัคร/เกิน 30 วัน → 422', async () => {
    const a = await createHook(['order.created']);
    const b = await createHook(['order.updated', 'order.created']);
    const c = await createHook(['trip.dispatched']);
    // ปิด a ระหว่างเกิด event
    const v = (await api(app, token).get(`/v1/webhooks/${a.id}`)).body.version;
    await api(app, token)
      .post(`/v1/webhooks/${a.id}/disable`)
      .set('If-Match', `"${v}"`)
      .send({ reason: 'ปิดชั่วคราวระหว่างย้ายระบบ' })
      .expect(200);
    const ev = await emit('order.created');
    await drain(); // b ได้ครั้งที่ 1 · a ไม่มีคำสั่ง (ปิดอยู่)
    expect(
      await plat.integrationOutbox.count({ where: { eventId: ev.id, targetId: ep(a.id) } }),
    ).toBe(0);
    await api(app, token)
      .post(`/v1/webhooks/${a.id}/enable`)
      .set('If-Match', `"${v + 1}"`)
      .send({})
      .expect(200);
    rx.hits = [];
    const one = await api(app, token)
      .post(`/v1/events/${encodeId('event', ev.id)}/redeliver?endpointId=${a.id}`)
      .send({});
    expect(one.status, JSON.stringify(one.body)).toBe(200);
    expect(one.body.data).toEqual([
      expect.objectContaining({ endpointId: a.id, state: 'delivered', attempt: 1, status: 200 }),
    ]);
    expect(rx.hits.map((x) => x.headers['x-tms-attempt'])).toEqual(['1']);

    await resetLimits();
    const all = await api(app, token)
      .post(`/v1/events/${encodeId('event', ev.id)}/redeliver`)
      .send({});
    expect(all.status).toBe(200);
    const byEp = Object.fromEntries(
      all.body.data.map((x: { endpointId: string; attempt: number; state: string }) => [
        x.endpointId,
        [x.attempt, x.state],
      ]),
    );
    expect(byEp).toEqual({ [a.id]: [2, 'delivered'], [b.id]: [2, 'delivered'] });

    await resetLimits();
    const no = await api(app, token)
      .post(`/v1/events/${encodeId('event', ev.id)}/redeliver?endpointId=${c.id}`)
      .send({});
    expect(no.status).toBe(422);
    expect(no.body.code).toBe('webhook_event_not_subscribed');

    const old = await emit('order.created', new Date(Date.now() - 31 * 24 * 3600_000));
    const exp = await api(app, token)
      .post(`/v1/events/${encodeId('event', old.id)}/redeliver?endpointId=${a.id}`)
      .send({});
    expect(exp.status).toBe(422);
    expect(exp.body.code).toBe('webhook_event_expired');
    expect(
      (
        await api(app, token)
          .post(`/v1/events/evt_${'0'.repeat(32)}/redeliver`)
          .send({})
      ).status,
    ).toBe(404);
    const audit = await plat.auditLog.count({
      where: { entityId: ep(a.id), action: 'webhook_endpoint.event_redelivered' },
    });
    expect(audit).toBe(2);
  });

  it('review 12 ธ.ค. L2: เลขครั้งถึงเพดานเพราะการส่งซ้ำด้วยมือ → รอบอัตโนมัติจบที่ครั้งนั้น (FAILED_FINAL) นับเข้าการปิดอัตโนมัติครั้งเดียว', async () => {
    const { h, ev } = await failedDelivery();
    // จำลองการส่งซ้ำด้วยมือหลายครั้งที่ยังล้ม: เลขครั้งล่าสุดของ event นี้ = เพดาน − 1 → รอบอัตโนมัติถัดไปได้เลขครั้ง = เพดาน
    await plat.webhookDelivery.updateMany({
      where: { eventId: ev.id },
      data: { attempt: WEBHOOK_MAX_ATTEMPTS - 1 },
    });
    rx.status = 500;
    rx.hits = [];
    await drain();
    const cmd = async () =>
      plat.integrationOutbox.findFirstOrThrow({
        where: { targetId: ep(h.id), sink: 'webhook', eventId: ev.id },
      });
    expect((await cmd()).status).toBe('FAILED_FINAL'); // เดิม: FAILED_RETRYABLE (attempt ของคำสั่งเอง = 2)
    const last = await plat.webhookDelivery.findFirstOrThrow({
      where: { eventId: ev.id },
      orderBy: { attempt: 'desc' },
    });
    expect(last).toMatchObject({ status: 'EXHAUSTED', attempt: WEBHOOK_MAX_ATTEMPTS });
    const failures = async () =>
      (await plat.webhookEndpoint.findUniqueOrThrow({ where: { id: ep(h.id) } }))
        .consecutiveFailures;
    expect(await failures()).toBe(1);
    // รอบถัดไปไม่ส่ง event เดิมอีก และไม่นับซ้ำ
    await drain();
    await drain();
    expect(rx.hits).toHaveLength(1);
    expect(await failures()).toBe(1);
  });

  it('review 12 ธ.ค. L6: ถอดรหัส secret ไม่ได้ → ไม่ยิง บันทึก delivery invalid_request แต่ยังลองใหม่ตามตาราง (ไม่นับปิดอัตโนมัติ) · key กลับมา = ส่งได้ event ไม่หาย', async () => {
    const h = await createHook(['order.created']);
    const good = (await plat.webhookEndpoint.findUniqueOrThrow({ where: { id: ep(h.id) } }))
      .secretEnc;
    // secret ถูกเข้ารหัสด้วย key ที่ไม่อยู่ใน FIELD_ENCRYPTION_KEYS (ตั้งค่าผิดตอน deploy / ถอด key เก่า)
    await plat.webhookEndpoint.update({
      where: { id: ep(h.id) },
      data: { secretEnc: 'v1.retired-key.aXY.dGFn.Y3Q' },
    });
    const ev = await emit('order.created');
    await drain();
    expect(rx.hits).toHaveLength(0);
    const rows = await plat.webhookDelivery.findMany({ where: { eventId: ev.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: 'FAILED',
      errorCode: 'invalid_request',
      errorClass: 'TRANSIENT',
      responseStatus: null,
      attempt: 1,
    });
    expect(rows[0]!.nextRetryAt).not.toBeNull();
    expect(rows[0]!.errorMessage).toContain('cannot be decrypted');
    expect(JSON.stringify(rows[0]!.requestHeaders)).not.toContain('X-TMS-Signature');
    const cmd = () =>
      plat.integrationOutbox.findFirstOrThrow({
        where: { targetId: ep(h.id), sink: 'webhook', eventId: ev.id },
      });
    expect((await cmd()).status).toBe('FAILED_RETRYABLE');
    const e = await plat.webhookEndpoint.findUniqueOrThrow({ where: { id: ep(h.id) } });
    expect(e).toMatchObject({ status: 'ACTIVE', consecutiveFailures: 0 });
    // ผู้ดูแลเห็นในประวัติการส่ง
    const list = await api(app, token)
      .get(`/v1/webhook-deliveries?eventId=${encodeId('event', ev.id)}`)
      .expect(200);
    expect(list.body.data[0]).toMatchObject({ status: 'failed', errorCode: 'invalid_request' });
    // แก้ key แล้ว (ค่าเดิมถอดรหัสได้อีก) → รอบถัดไปส่งถึง — event ไม่หาย
    await plat.webhookEndpoint.update({ where: { id: ep(h.id) }, data: { secretEnc: good } });
    await drain();
    expect(rx.hits).toHaveLength(1);
    expect(rx.hits[0]!.headers['x-tms-attempt']).toBe('2');
    expect((await cmd()).status).toBe('DONE');
  });

  it('review 12 ธ.ค. L5: GET /v1/events ตัด event ของข้อมูลตัวอย่างด้วย subquery — แบ่งหน้า/เรียง/กรองเวลาได้ผลเดิม', async () => {
    const base = Date.now() - 3 * 3600_000;
    const made: { id: string; occurredAt: Date }[] = [];
    for (let i = 0; i < 7; i++) made.push(await emit('order.cancelled', new Date(base + i * 1000)));
    const sample = [made[1]!, made[4]!];
    await plat.sampleEvent.createMany({
      data: sample.map((e) => ({ tenantId, eventId: e.id })),
    });
    const visible = made.filter((e) => !sample.includes(e)).map((e) => encodeId('event', e.id));
    const page = async (qs: string) =>
      (await api(app, token).get(`/v1/events?type=order.cancelled&${qs}`).expect(200)).body as {
        data: { id: string }[];
        nextCursor: string | null;
        hasMore: boolean;
      };
    // ใหม่ → เก่า ทีละ 2 จนหมด
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 5; i++) {
      const p = await page(`limit=2${cursor ? `&cursor=${cursor}` : ''}`);
      seen.push(...p.data.map((x) => x.id));
      cursor = p.nextCursor;
      if (!p.hasMore) break;
    }
    expect(seen).toEqual([...visible].reverse());
    // เก่า → ใหม่ + ช่วงเวลา
    const asc = await page(
      `sort=occurredAt&limit=50&occurredFrom=${new Date(base + 2000).toISOString()}&occurredTo=${new Date(base + 6000).toISOString()}`,
    );
    expect(asc.data.map((x) => x.id)).toEqual(
      [made[2]!, made[3]!, made[5]!].map((e) => encodeId('event', e.id)),
    );
    expect(asc.hasMore).toBe(false);
    // event ตัวอย่างเปิดรายตัวก็ไม่ได้ (เดิม)
    await api(app, token)
      .get(`/v1/events/${encodeId('event', sample[0]!.id)}`)
      .expect(404);
  });

  it('แยกบริษัท: รายการของบริษัทอื่นไม่เห็น · redeliver event ของบริษัทอื่น → 404', async () => {
    const { d, ev } = await failedDelivery();
    const other = (await createTenant(plat, 'บริษัท อื่น')).id;
    const tok = await tokenFor(other);
    const r = await api(app, tok).get('/v1/webhook-deliveries').expect(200);
    expect(r.body.data).toEqual([]);
    expect((await api(app, tok).get(`/v1/webhook-deliveries/${d.id}`)).status).toBe(404);
    expect(
      (
        await api(app, tok)
          .post(`/v1/events/${encodeId('event', ev.id)}/redeliver`)
          .send({})
      ).status,
    ).toBe(404);
  });

  it('ล้างตาม retention: delivery เกิน 30 วันลบ · คำสั่งที่พักเพราะบริษัทถูกระงับเกิน 30 วัน → SKIPPED (INT-109)', async () => {
    const { h, d } = await failedDelivery();
    const ev = await emit('order.created');
    const oldId = randomUUID();
    await plat.webhookDelivery.create({
      data: {
        id: oldId,
        tenantId,
        endpointId: ep(h.id),
        eventId: ev.id,
        envelopeId: encodeId('event', ev.id),
        eventType: 'order.created',
        attempt: 1,
        status: 'EXHAUSTED',
        requestUrl: h.url,
        requestHeaders: {},
        requestBody: '{}',
        durationMs: 1,
        sentAt: new Date(Date.now() - 31 * 24 * 3600_000),
      },
    });
    // คำสั่งที่พัก (tenant ถูกระงับ → AUTH → PENDING) เก่า 31 วัน และใหม่ 1 วัน
    const parked = await plat.integrationOutbox.findFirstOrThrow({
      where: { eventId: ev.id, targetId: ep(h.id) },
    });
    await plat.$executeRaw`UPDATE integration_outbox SET status = 'PENDING', error_class = 'AUTH',
                             created_at = now() - interval '40 days', parked_at = now() - interval '31 days',
                             next_run_at = now() + interval '1 hour'
                            WHERE id = ${parked.id}::uuid`;
    const ev2 = await emit('order.created');
    const fresh = await plat.integrationOutbox.findFirstOrThrow({
      where: { eventId: ev2.id, targetId: ep(h.id) },
    });
    // สร้างนานแล้วแต่เพิ่งเริ่มพัก → นับจากเวลาที่พัก ไม่ทิ้ง
    await plat.$executeRaw`UPDATE integration_outbox SET status = 'PENDING', error_class = 'AUTH',
                             created_at = now() - interval '40 days', parked_at = now() - interval '1 day',
                             next_run_at = now() + interval '1 hour'
                            WHERE id = ${fresh.id}::uuid`;

    const r = await app.get(WebhookRetentionService).purge();
    expect(r.deliveries).toBeGreaterThanOrEqual(1);
    expect(r.parkedDropped).toBe(1);
    expect(await plat.webhookDelivery.count({ where: { id: oldId } })).toBe(0);
    expect(
      await plat.webhookDelivery.count({
        where: { id: tryDecodeId('webhookDelivery', d.id as string)! },
      }),
    ).toBe(1);
    const p = await plat.integrationOutbox.findUniqueOrThrow({ where: { id: parked.id } });
    expect(p.status).toBe('SKIPPED');
    expect((p.lastError as { code: string }).code).toBe('parked_expired');
    expect(
      (await plat.integrationOutbox.findUniqueOrThrow({ where: { id: fresh.id } })).status,
    ).toBe('PENDING');
    // role แอปลบประวัติเองไม่ได้
    await expect(
      db.withTenant(tenantId, (tx) => tx.webhookDelivery.deleteMany({})),
    ).rejects.toThrow();
  });

  it('INT-109: worker ตั้ง parked_at ครั้งแรกที่พัก (tenant ถูกระงับ) คงค่าเดิมระหว่างพัก และล้างเมื่อส่งได้', async () => {
    await createHook(['order.created']);
    const ev = await emit('order.created');
    const was = (await plat.tenant.findUniqueOrThrow({ where: { id: tenantId } })).status;
    await plat.tenant.update({ where: { id: tenantId }, data: { status: 'SUSPENDED' } });
    try {
      await drain();
      const c1 = await plat.integrationOutbox.findFirstOrThrow({
        where: { eventId: ev.id, operation: 'order.created' },
      });
      expect(c1).toMatchObject({ status: 'PENDING', errorClass: 'AUTH' });
      expect(c1.parkedAt).not.toBeNull();
      await drain();
      const c2 = await plat.integrationOutbox.findUniqueOrThrow({ where: { id: c1.id } });
      expect(c2.parkedAt?.getTime()).toBe(c1.parkedAt?.getTime());
    } finally {
      await plat.tenant.update({ where: { id: tenantId }, data: { status: was } });
    }
    rx.status = 200;
    await drain();
    const c3 = await plat.integrationOutbox.findFirstOrThrow({
      where: { eventId: ev.id, operation: 'order.created' },
    });
    expect(c3.status).toBe('DONE');
    expect(c3.parkedAt).toBeNull();
  });
  it('P1-ST1-T03 review S4: ระงับ → webhook พัก · ชำระแล้ว (active) → ปลุกคิวทันที ส่งได้ในรอบถัดไป (ไม่ต้องรอ 15 นาที)', async () => {
    const life = app.get(TenantLifecycleService);
    await createHook(['order.created']);
    await life.suspend(tenantId, 'ทดสอบพักคิว webhook', { type: 'system' });
    const ev = await emit('order.created');
    await dispatcher.drain();
    const parked = await plat.integrationOutbox.findFirstOrThrow({
      where: { eventId: ev.id, operation: 'order.created' },
    });
    expect(parked).toMatchObject({ status: 'PENDING', errorClass: 'AUTH' });
    expect(parked.nextRunAt.getTime()).toBeGreaterThan(Date.now() + 60_000);
    const paidAt = Date.now();
    await life.markPaid(tenantId, 'ลูกค้าชำระแล้ว ทดสอบปลุกคิว', { type: 'system' });
    await dispatcher.drain(); // ไม่บังคับ next_run_at — ต้องถูกปลุกโดยการเปลี่ยนสถานะเอง
    const done = await plat.integrationOutbox.findUniqueOrThrow({ where: { id: parked.id } });
    expect(done.status).toBe('DONE');
    expect(Date.now() - paidAt).toBeLessThan(60_000);
    expect(rx.hits.length).toBeGreaterThan(0);
  });
});
