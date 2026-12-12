import {
  ApiProblemError,
  NetworkError,
  RefreshRefusedError,
  SessionExpiredError,
  UpgradeRequiredError,
} from '../api/errors';
import { memoryKv } from '../api/session';
import { seqUuid } from '../api/testing';
import type { DriverSyncBatch, DriverSyncResult } from '../api/types';
import { getMeta, migrate, setMeta, type SqlDb } from './db';
import { dbFileName, dbKeyFor, dbKeyName } from './keys';
import {
  BACKOFF_MS,
  FILE_WARN_BYTES,
  OWNER_CHANGE_KEEP_META,
  PURGE_EVERY_MS,
  createSyncEngine,
  type Gps,
  type QueuedFile,
  type SyncDeps,
} from './sync';
import { fakeClock, fakeNetwork, fakeScheduler, nodeSqlite } from './testing';

const T0 = Date.parse('2026-11-30T08:00:00+07:00');
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const randomUuid = () => globalThis.crypto.randomUUID();

type Mode =
  'ok' | 'netBefore' | 'netAfter' | 'hang' | { status: number; code: string; retryAfter?: number };

/** server ปลอมที่ idempotent ต่อ clientEventId เหมือนของจริง (P2D-ST2-T03) */
function fakeServer(clock: { now(): number }) {
  const applied = new Map<string, string>();
  const reject = new Map<string, { code: string; status: number }>();
  const batches: { key: string; batch: DriverSyncBatch }[] = [];
  const uploads: QueuedFile[] = [];
  let skewMs = 0;
  let mode: (b: DriverSyncBatch) => Mode = () => 'ok';
  let uploadMode: (f: QueuedFile) => Mode = () => 'ok';
  const fail = (m: Exclude<Mode, 'ok' | 'netAfter' | 'hang'>) => {
    if (m === 'netBefore') return new NetworkError();
    if (m.status === 426)
      return new UpgradeRequiredError({ type: 'x', title: 'x', status: 426, code: m.code });
    if (m.code === 'session')
      return new SessionExpiredError({ type: 'x', title: 'x', status: 401, code: 'invalid_grant' });
    return new ApiProblemError(
      { type: 'x', title: m.code, status: m.status, code: m.code },
      m.retryAfter ?? null,
    );
  };
  const transport: SyncDeps['transport'] = {
    async syncBatch(batch, key) {
      batches.push({ key, batch: JSON.parse(JSON.stringify(batch)) as DriverSyncBatch });
      const m = mode(batch);
      if (m === 'hang') return new Promise(() => undefined);
      if (m !== 'ok' && m !== 'netAfter') throw fail(m);
      const results: DriverSyncResult[] = [];
      const items = [
        ...(batch.events ?? []).map((e) => ['event', e.clientEventId] as const),
        ...(batch.odometerReadings ?? []).map((e) => ['odometerReading', e.clientEventId] as const),
      ];
      for (const [kind, id] of items) {
        const rj = reject.get(id);
        if (rj) {
          results.push({
            kind,
            clientEventId: id,
            status: 'rejected',
            serverId: null,
            error: { ...rj, title: rj.code },
          });
        } else if (applied.has(id)) {
          results.push({
            kind,
            clientEventId: id,
            status: 'duplicate',
            serverId: applied.get(id)!,
          });
        } else {
          applied.set(id, `srv-${applied.size + 1}`);
          results.push({
            kind,
            clientEventId: id,
            status: 'applied',
            serverId: applied.get(id)!,
            flags: [],
          });
        }
      }
      if (m === 'netAfter') throw new NetworkError(); // server บันทึกแล้วแต่คำตอบหายระหว่างทาง
      return { results, serverTime: new Date(clock.now() + skewMs).toISOString() };
    },
    async uploadFile(f) {
      const m = uploadMode(f);
      if (m === 'hang') return new Promise(() => undefined);
      if (m !== 'ok' && m !== 'netAfter') throw fail(m);
      uploads.push(f);
      return { documentId: `doc-${uploads.length}` };
    },
  };
  return {
    transport,
    applied,
    reject,
    batches,
    uploads,
    setMode(f: (b: DriverSyncBatch) => Mode) {
      mode = f;
    },
    setUploadMode(f: (x: QueuedFile) => Mode) {
      uploadMode = f;
    },
    setSkew(ms: number) {
      skewMs = ms;
    },
    sentIds: () => batches.flatMap((b) => (b.batch.events ?? []).map((e) => e.clientEventId)),
  };
}

async function setup(o: { online?: boolean; gps?: Gps | null; db?: SqlDb } = {}) {
  const db = o.db ?? nodeSqlite();
  await migrate(db);
  const clock = fakeClock(T0);
  const network = fakeNetwork(o.online ?? false);
  const scheduler = fakeScheduler(clock);
  const server = fakeServer(clock);
  const removed: string[] = [];
  const deps: SyncDeps = {
    db,
    transport: server.transport,
    clock,
    network,
    scheduler,
    newId: randomUuid,
    location: {
      current: async () => (o.gps === undefined ? { lat: 13.75, lng: 100.5, accuracyM: 8 } : o.gps),
    },
    removeFile: async (u) => {
      removed.push(u);
    },
  };
  const engine = createSyncEngine(deps);
  await engine.start();
  return { db, clock, network, scheduler, server, engine, deps, removed };
}

const ev = (stop = 'stop-1', over: Record<string, unknown> = {}) => ({
  tripId: 'trip-1',
  tripStopId: stop,
  type: 'ARRIVE' as const,
  ...over,
});

/** ให้ promise ที่ค้างทำจนจบ */
async function settle() {
  for (let i = 0; i < 50; i++) await Promise.resolve();
}

describe('ฐานในเครื่อง', () => {
  it('migration รันซ้ำได้ และสร้างตารางครบ', async () => {
    const db = nodeSqlite();
    await migrate(db);
    await migrate(db);
    const t = await db.getAllAsync<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`,
      [],
    );
    expect(t.map((x) => x.name)).toEqual(
      expect.arrayContaining(['files', 'meta', 'outbox', 'today_cache', 'trip_seen']),
    );
    expect(await db.getFirstAsync('PRAGMA user_version', [])).toEqual({ user_version: 6 });
  });

  it('กุญแจ 256 bit ต่อ tenant ใน secure storage — คงที่ และแยกไฟล์ฐานต่อ tenant (DRV-103)', async () => {
    const kv = memoryKv();
    let n = 0;
    const rnd = (len: number) => Uint8Array.from({ length: len }, () => (n++ * 37) % 256);
    const a = await dbKeyFor('tenant-a', kv, rnd);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(await dbKeyFor('tenant-a', kv, rnd)).toBe(a);
    const b = await dbKeyFor('tenant-b', kv, rnd);
    expect(b).not.toBe(a);
    expect(kv.data.get(dbKeyName('tenant-a'))).toBe(a);
    expect(dbFileName('tenant-a')).not.toBe(dbFileName('tenant-b'));
    expect(dbKeyName('a/b c')).toBe('tms.driver.dbkey.a_2fb_20c');
    // ไม่ชนกัน: `_` เองก็ถูกแปลง
    expect(dbFileName('a/b')).not.toBe(dbFileName('a_b'));
    expect(dbFileName('a_2fb')).not.toBe(dbFileName('a/b'));
  });
});

describe('บันทึกลง outbox', () => {
  it('ทุก event: clientEventId UUIDv4 + occurredAt เวลาเครื่อง + GPS/accuracy + attachmentsPending', async () => {
    const { engine, db } = await setup();
    const id = await engine.recordStopEvent(
      ev('stop-1', {
        files: [{ kind: 'POD_PHOTO', uri: 'file://a.jpg', mime: 'image/jpeg', bytes: 1000 }],
      }),
    );
    expect(id).toMatch(UUID_V4);
    const [item] = await engine.items();
    expect(item!.state).toBe('pending');
    expect(item!.body).toMatchObject({
      clientEventId: id,
      tripStopId: 'stop-1',
      type: 'ARRIVE',
      occurredAt: new Date(T0).toISOString(),
      lat: 13.75,
      lng: 100.5,
      accuracyM: 8,
      attachmentsPending: 1,
      deviceClockOffsetMs: null,
    });
    const files = await db.getAllAsync<{ state: string }>('SELECT state FROM files', []);
    expect(files).toEqual([{ state: 'queued' }]);
  });

  it('ไม่ได้สิทธิ์ GPS → lat/lng/accuracyM = null (ยังบันทึกได้ ไม่บล็อก)', async () => {
    const { engine } = await setup({ gps: null });
    await engine.recordStopEvent(ev());
    const [item] = await engine.items();
    expect(item!.body).toMatchObject({ lat: null, lng: null, accuracyM: null });
  });

  it('ออฟไลน์: บันทึกได้ทันที ไม่ยิงเน็ต · สถานะ "รอส่ง"', async () => {
    const { engine, server } = await setup({ online: false });
    await engine.recordStopEvent(ev());
    await engine.recordOdometer({ tripId: 'trip-1', vehicleId: 'veh-1', readingKm: 120500 });
    await settle();
    expect(server.batches).toHaveLength(0);
    expect(await engine.status()).toMatchObject({ online: false, pending: 2, failed: 0 });
  });
});

describe('ส่งเมื่อออนไลน์', () => {
  it('เรียงตาม occurredAt (ไม่ใช่ลำดับที่บันทึก) และ batch ละ ≤ 50', async () => {
    const { engine, server, network } = await setup({ online: false });
    const ids: { id: string; at: number }[] = [];
    for (let i = 0; i < 120; i++) {
      const at = T0 + ((i * 7919) % 120) * 1000; // ลำดับเวลาสลับ
      ids.push({ id: await engine.recordStopEvent(ev(`s${i}`, { occurredAt: at })), at });
    }
    network.set(true);
    await engine.syncNow();
    expect(server.batches.map((b) => b.batch.events!.length)).toEqual([50, 50, 20]);
    const sent = server.sentIds();
    const expected = [...ids].sort((a, b) => a.at - b.at).map((x) => x.id);
    expect(sent).toEqual(expected);
    expect(new Set(server.batches.map((b) => b.key)).size).toBe(3);
    expect((await engine.status()).pending).toBe(0);
  });

  it('odometerReadings ไปใน batch เดียวกัน และจับคู่ผลตาม kind', async () => {
    const { engine, server, network } = await setup({ online: false });
    await engine.recordStopEvent(ev());
    const odo = await engine.recordOdometer({
      tripId: 'trip-1',
      vehicleId: 'veh-1',
      readingKm: 120500,
    });
    network.set(true);
    await engine.syncNow();
    expect(server.batches[0]!.batch.odometerReadings).toEqual([
      expect.objectContaining({ clientEventId: odo, vehicleId: 'veh-1', readingKm: 120500 }),
    ]);
    const items = await engine.items({ includeSynced: true });
    expect(items.every((x) => x.state === 'synced')).toBe(true);
  });

  it('เน็ตหลุดกลางการส่ง (server บันทึกแล้วแต่คำตอบหาย) → ส่งซ้ำได้ duplicate — ไม่ซ้ำ ไม่หาย', async () => {
    const { engine, server, scheduler, clock, network } = await setup({ online: false });
    for (let i = 0; i < 10; i++) await engine.recordStopEvent(ev(`s${i}`, { occurredAt: T0 + i }));
    let first = true;
    server.setMode(() => (first ? ((first = false), 'netAfter') : 'ok'));
    network.set(true);
    await engine.syncNow();
    expect(server.applied.size).toBe(10);
    let st = await engine.status();
    expect(st.pending).toBe(10); // ยังไม่รู้ผล → รอส่งซ้ำ
    expect(scheduler.pending()).toEqual([BACKOFF_MS[0]]);
    clock.advance(BACKOFF_MS[0]);
    await scheduler.tick();
    await engine.syncNow();
    st = await engine.status();
    expect(st.pending).toBe(0);
    expect(server.applied.size).toBe(10); // ไม่มี event ซ้ำฝั่ง server
    const items = await engine.items({ includeSynced: true });
    expect(items.map((x) => x.resultStatus)).toEqual(Array(10).fill('duplicate'));
    expect(new Set(items.map((x) => x.serverId)).size).toBe(10);
  });

  it('backoff 5 วิ → 30 วิ → 2 นาที → 5 นาที → 5 นาที ... ไม่จำกัดครั้ง (เน็ต / 5xx / 408 / 429)', async () => {
    const { engine, server, scheduler, clock } = await setup({ online: true });
    const modes: Mode[] = [
      'netBefore',
      { status: 503, code: 'service_busy' },
      { status: 408, code: 'timeout' },
      { status: 429, code: 'rate_limited' },
      { status: 500, code: 'server_error' },
      'netBefore',
    ];
    let i = 0;
    server.setMode(() => modes[i++] ?? 'ok');
    await engine.recordStopEvent(ev());
    await settle();
    const delays: number[] = [];
    for (let k = 0; k < modes.length; k++) {
      const [d] = scheduler.pending();
      delays.push(d!);
      clock.advance(d!);
      await scheduler.tick();
      await settle();
    }
    expect(delays).toEqual([5_000, 30_000, 120_000, 300_000, 300_000, 300_000]);
    const st = await engine.status();
    expect(st).toMatchObject({ pending: 0, failed: 0, nextRetryAt: null });
    const [item] = await engine.items({ includeSynced: true });
    expect(item!.attempts).toBe(6);
  });

  it('429 Retry-After นานกว่า backoff → รอตาม Retry-After', async () => {
    const { engine, server, scheduler } = await setup({ online: true });
    server.setMode(() => ({ status: 429, code: 'rate_limited', retryAfter: 90 }));
    await engine.recordStopEvent(ev());
    await settle();
    expect(scheduler.pending()).toEqual([90_000]);
  });

  it('รายการถูก rejected (4xx ถาวรต่อรายการ) → failed + เหตุผล; รายการอื่นใน batch ส่งสำเร็จ', async () => {
    const { engine, server, network } = await setup({ online: false });
    const a = await engine.recordStopEvent(ev('s1', { occurredAt: T0 }));
    const b = await engine.recordStopEvent(ev('s2', { occurredAt: T0 + 1 }));
    server.reject.set(a, { code: 'driver_event_expired', status: 422 });
    network.set(true);
    await engine.syncNow();
    const items = await engine.items({ includeSynced: true });
    const fa = items.find((x) => x.clientEventId === a)!;
    expect(fa.state).toBe('failed');
    expect(fa.error).toEqual({
      code: 'driver_event_expired',
      status: 422,
      messageKey: 'apiErr.driver_event_expired',
    });
    expect(items.find((x) => x.clientEventId === b)!.state).toBe('synced');
    expect(await engine.status()).toMatchObject({ pending: 0, failed: 1 });
  });

  it('ทั้ง batch ได้ 4xx ถาวร (422 schema) → แยกส่งทีละรายการ: ตัวที่ผิด failed ตัวอื่นไม่ตามไปด้วย', async () => {
    const { engine, server, network } = await setup({ online: false });
    const ids = [];
    for (let i = 0; i < 3; i++)
      ids.push(await engine.recordStopEvent(ev(`s${i}`, { occurredAt: T0 + i })));
    const bad = ids[1]!;
    server.setMode((batch) =>
      (batch.events ?? []).some((e) => e.clientEventId === bad)
        ? { status: 422, code: 'validation_failed' }
        : 'ok',
    );
    network.set(true);
    await engine.syncNow();
    const items = await engine.items({ includeSynced: true });
    expect(items.find((x) => x.clientEventId === bad)!.state).toBe('failed');
    expect(items.filter((x) => x.state === 'synced')).toHaveLength(2);
    expect([...server.applied.keys()].sort()).toEqual([ids[0], ids[2]].sort());
  });

  it.each([
    [401, 'unauthorized'],
    [403, 'tenant_service_expired'],
    [404, 'not_found'],
    [409, 'conflict'],
  ])(
    '4xx ระดับคำขอ (%i) → หยุดทั้งคิว (blocked + เหตุผล) ไม่มี failed · backoff แล้วส่งต่อเมื่อ server รับ',
    async (status, code) => {
      const { engine, server, network, scheduler, clock } = await setup({ online: false });
      await engine.recordStopEvent(ev('s1', { occurredAt: T0 }));
      await engine.recordStopEvent(ev('s2', { occurredAt: T0 + 1 }));
      server.setMode(() => ({ status, code }));
      network.set(true);
      await engine.syncNow();
      expect(server.batches).toHaveLength(1); // ไม่แยกยิงทีละรายการ
      const st = await engine.status();
      expect(st).toMatchObject({ pending: 2, failed: 0, paused: 'blocked' });
      expect(st.pauseError).toMatchObject({ code, status });
      // ระหว่างหยุด บันทึกใหม่ไม่ยิง
      await engine.recordStopEvent(ev('s3'));
      await settle();
      expect(server.batches).toHaveLength(1);
      server.setMode(() => 'ok');
      clock.advance(scheduler.pending()[0]!);
      await scheduler.tick();
      await engine.syncNow();
      expect(await engine.status()).toMatchObject({
        pending: 0,
        failed: 0,
        paused: null,
        pauseError: null,
      });
    },
  );

  it('review รอบ 2: ต่ออายุ token ถูกปฏิเสธด้วย 400/422 ที่ไม่ใช่ session ตาย (RefreshRefusedError) ขณะมีคิว + ไฟล์ → หยุดแบบ blocked ไม่มีรายการ/ไฟล์ failed · ลองใหม่ตาม backoff แล้วส่งได้', async () => {
    const { engine, server, scheduler, clock, db } = await setup({ online: true });
    const refused = () =>
      new RefreshRefusedError({
        type: 'about:blank',
        title: 'invalid_api_version',
        status: 400,
        code: 'invalid_api_version',
      });
    const origSync = server.transport.syncBatch;
    const origUpload = server.transport.uploadFile;
    let mode: 'sync' | 'upload' | 'ok' = 'sync';
    server.transport.syncBatch = async (b, k) => {
      if (mode === 'sync') throw refused();
      return origSync(b, k);
    };
    server.transport.uploadFile = async (f) => {
      if (mode === 'upload') throw refused();
      return origUpload(f);
    };
    for (let i = 0; i < 3; i++)
      await engine.recordStopEvent({
        ...ev(`s${i}`, { occurredAt: T0 + i }),
        files: [{ kind: 'POD_PHOTO', uri: `file://r${i}.jpg`, mime: 'image/jpeg', bytes: 10 }],
      });
    await settle();
    // ทั้ง batch ถูกคืนเข้าคิว (ไม่แยกส่งทีละรายการ ไม่ failed)
    expect(await engine.status()).toMatchObject({
      pending: 3,
      failed: 0,
      pendingFiles: 3,
      failedFiles: 0,
      paused: 'blocked',
      pauseError: { code: 'invalid_api_version', status: 400 },
    });
    expect(scheduler.pending()).toEqual([5_000]);
    expect((await engine.signOutCheck()).failed).toBe(0);
    // รายการส่งได้แล้ว แต่ refresh ล้มตอนอัปโหลดไฟล์ → ไฟล์ยังอยู่ในคิว (ไม่ failed)
    mode = 'upload';
    clock.advance(5_000);
    await scheduler.tick();
    await settle();
    expect(await engine.status()).toMatchObject({
      pending: 0,
      failed: 0,
      pendingFiles: 3,
      failedFiles: 0,
      paused: 'blocked',
    });
    expect(await db.getAllAsync<{ state: string }>('SELECT DISTINCT state FROM files', [])).toEqual(
      [{ state: 'queued' }],
    );
    mode = 'ok';
    await engine.retryFailed();
    await settle();
    expect(await engine.status()).toMatchObject({ pendingFiles: 0, failedFiles: 0, paused: null });
    server.transport.syncBatch = origSync;
    server.transport.uploadFile = origUpload;
  });

  it('blocked (403) → เน็ตหลุดแล้วกลับมา → ลองใหม่ทันที (ไม่ค้าง blocked ถาวร) → server รับแล้วส่งได้', async () => {
    const { engine, server, network, scheduler } = await setup({ online: true });
    server.setMode(() => ({ status: 403, code: 'tenant_service_expired' }));
    await engine.recordStopEvent(ev());
    await settle();
    expect((await engine.status()).paused).toBe('blocked');
    network.set(false);
    server.setMode(() => 'ok');
    network.set(true);
    await settle();
    await engine.syncNow();
    expect(await engine.status()).toMatchObject({ paused: null, pauseError: null, pending: 0 });
    expect(scheduler.pending()).toEqual([]);
  });

  it('blocked → กด "ส่งซ้ำ" (retryFailed) ระหว่างหยุด → ปลด blocked และส่งทันที', async () => {
    const { engine, server } = await setup({ online: true });
    server.setMode(() => ({ status: 409, code: 'conflict' }));
    await engine.recordStopEvent(ev());
    await settle();
    expect((await engine.status()).paused).toBe('blocked');
    server.setMode(() => 'ok');
    await engine.retryFailed();
    expect(await engine.status()).toMatchObject({ paused: null, pending: 0, failed: 0 });
  });

  it('S5 / 426 ไม่ถูกปลดด้วยเน็ตกลับมา (ต้อง resume หลังแก้ต้นเหตุ)', async () => {
    const { engine, server, network } = await setup({ online: true });
    server.setMode(() => ({ status: 426, code: 'upgrade_required' }));
    await engine.recordStopEvent(ev());
    await settle();
    network.set(false);
    network.set(true);
    await settle();
    expect((await engine.status()).paused).toBe('upgradeRequired');
    expect(server.batches).toHaveLength(1);
  });

  it('ส่งซ้ำรายการ failed (M17) → ส่งได้เมื่อ server รับ', async () => {
    const { engine, server, network } = await setup({ online: false });
    const id = await engine.recordStopEvent(ev());
    server.reject.set(id, { code: 'validation_failed', status: 422 });
    network.set(true);
    await engine.syncNow();
    let [item] = await engine.items();
    expect(item!.state).toBe('failed');
    server.reject.clear();
    await engine.retryFailed([id]);
    [item] = await engine.items({ includeSynced: true });
    expect(item!.state).toBe('synced');
  });

  it('session คนละบริษัทกับฐาน (สลับบริษัท) → หยุด tenantMismatch ไม่ส่ง · กลับบริษัทเดิม + resume → ส่ง (DRV-103)', async () => {
    let tenant: string | null = 't-other';
    const { engine, server, deps } = await setup({ online: true });
    engine.stop();
    const e2 = createSyncEngine({ ...deps, tenantId: 't-1', sessionTenant: async () => tenant });
    await e2.start();
    await e2.recordStopEvent(ev());
    await settle();
    expect(server.batches).toHaveLength(0);
    expect(await e2.status()).toMatchObject({ paused: 'tenantMismatch', pending: 1, failed: 0 });
    tenant = null;
    await e2.resume();
    expect((await e2.status()).paused).toBe('sessionExpired');
    tenant = 't-1';
    await e2.resume();
    expect(await e2.status()).toMatchObject({ paused: null, pending: 0 });
  });

  it('ก่อนออกจากระบบ/สลับบริษัท: prepareSignOut ลองส่งก่อนแล้วบอกสิ่งที่ค้าง (DRV-104)', async () => {
    const { engine, server, network } = await setup({ online: false });
    await engine.recordStopEvent(
      ev('s1', { files: [{ kind: 'POD_PHOTO', uri: 'file://a', mime: 'image/jpeg', bytes: 5 }] }),
    );
    expect(await engine.prepareSignOut()).toEqual({
      safe: false,
      pending: 1,
      failed: 0,
      pendingFiles: 1,
      failedFiles: 0,
    });
    network.set(true);
    await settle();
    expect(await engine.prepareSignOut()).toEqual({
      safe: true,
      pending: 0,
      failed: 0,
      pendingFiles: 0,
      failedFiles: 0,
    });
    expect(server.uploads).toHaveLength(1);
  });

  it('คำขอค้าง (ไม่มีคำตอบ) → หมดเวลา 60 วิ = ล้มชั่วคราว คืนคิว + backoff แล้วส่งใหม่', async () => {
    const { engine, server, scheduler, clock } = await setup({ online: true });
    let n = 0;
    server.setMode(() => (n++ === 0 ? 'hang' : 'ok'));
    await engine.recordStopEvent(ev());
    await settle();
    expect(scheduler.pending()).toEqual([60_000]);
    clock.advance(60_000);
    await scheduler.tick();
    await settle();
    expect(await engine.status()).toMatchObject({ pending: 1, nextRetryAt: T0 + 65_000 });
    clock.advance(5_000);
    await scheduler.tick();
    await engine.syncNow();
    expect((await engine.status()).pending).toBe(0);
  });

  it('error ผิดคาดระหว่างส่ง (เช่น ฐาน) → รายการกลับ pending + backoff ไม่มี unhandled rejection', async () => {
    const { engine, server, scheduler, db } = await setup({ online: true });
    const orig = server.transport.syncBatch;
    server.transport.syncBatch = async () => {
      throw new TypeError('boom');
    };
    await engine.recordStopEvent(ev());
    await settle();
    const rows = await db.getAllAsync<{ state: string }>('SELECT state FROM outbox', []);
    expect(rows).toEqual([{ state: 'pending' }]);
    expect(scheduler.pending()).toEqual([5_000]);
    server.transport.syncBatch = orig;
  });

  it('lastSyncAt ตั้งเมื่อมีรายการถูกรับจริงเท่านั้น (207 ไม่มีผลไม่นับ)', async () => {
    const { engine, server, clock } = await setup({ online: true });
    const orig = server.transport.syncBatch;
    server.transport.syncBatch = async () => ({
      results: [],
      serverTime: new Date(clock.now()).toISOString(),
    });
    await engine.recordStopEvent(ev());
    await settle();
    expect((await engine.status()).lastSyncAt).toBeNull();
    server.transport.syncBatch = orig;
    await engine.resume();
    expect((await engine.status()).lastSyncAt).toBe(T0);
  });

  it('426 / S5 ตอนอัปโหลดไฟล์ → หยุด ไฟล์ยังอยู่ในคิว (ไม่ failed)', async () => {
    for (const m of [
      { status: 426, code: 'upgrade_required' },
      { status: 401, code: 'session' },
    ] as const) {
      const { engine, server } = await setup({ online: true });
      server.setUploadMode(() => m);
      await engine.recordStopEvent(
        ev('s1', { files: [{ kind: 'POD_PHOTO', uri: 'file://a', mime: 'image/jpeg', bytes: 1 }] }),
      );
      await settle();
      expect(await engine.status()).toMatchObject({
        pendingFiles: 1,
        failedFiles: 0,
        paused: m.status === 426 ? 'upgradeRequired' : 'sessionExpired',
      });
    }
  });

  it('ฆ่าแอประหว่างส่ง → เปิดใหม่ส่งต่อ (sending → pending) ไม่ซ้ำ ไม่หาย', async () => {
    const db = nodeSqlite();
    const first = await setup({ db, online: false });
    for (let i = 0; i < 5; i++)
      await first.engine.recordStopEvent(ev(`s${i}`, { occurredAt: T0 + i }));
    // server รับไว้แล้ว แต่แอปตายก่อนได้คำตอบ (คำขอค้างตลอดไป)
    let hung = false;
    first.server.setMode((b) => {
      if (!hung) {
        hung = true;
        void first.server.transport.syncBatch; // noop
        for (const e of b.events ?? [])
          first.server.applied.set(e.clientEventId, `srv-${e.clientEventId}`);
        return 'hang';
      }
      return 'ok';
    });
    first.network.set(true);
    await settle();
    expect(
      (await db.getAllAsync<{ state: string }>(`SELECT DISTINCT state FROM outbox`, [])).map(
        (x) => x.state,
      ),
    ).toEqual(['sending']);
    first.engine.stop();

    // เปิดแอปใหม่ (engine ใหม่ ฐานเดิม) — server ตัวเดิม (idempotent)
    const clock = fakeClock(T0 + 60_000);
    const network = fakeNetwork(true);
    const engine2 = createSyncEngine({
      ...first.deps,
      clock,
      network,
      scheduler: fakeScheduler(clock),
    });
    await engine2.start();
    const items = await engine2.items({ includeSynced: true });
    expect(items.map((x) => x.state)).toEqual(Array(5).fill('synced'));
    expect(items.map((x) => x.resultStatus)).toEqual(Array(5).fill('duplicate'));
    expect(first.server.applied.size).toBe(5);
  });

  it('กลับมาออนไลน์ → ส่งทันที ไม่ต้องรอ backoff ที่ค้าง', async () => {
    const { engine, server, network, scheduler } = await setup({ online: true });
    server.setMode(() => 'netBefore');
    await engine.recordStopEvent(ev());
    await settle();
    expect(scheduler.pending()).toEqual([5_000]);
    network.set(false);
    server.setMode(() => 'ok');
    network.set(true);
    await settle();
    await engine.syncNow();
    expect((await engine.status()).pending).toBe(0);
    expect(scheduler.pending()).toEqual([]);
  });

  it('401 ที่ refresh ไม่ผ่าน (S5) / 426 → หยุดส่ง คิวคงอยู่ · resume() หลัง login ใหม่ส่งต่อ', async () => {
    for (const m of [
      { status: 401, code: 'session' },
      { status: 426, code: 'upgrade_required' },
    ] as const) {
      const { engine, server, scheduler } = await setup({ online: true });
      server.setMode(() => m);
      await engine.recordStopEvent(ev());
      await settle();
      const st = await engine.status();
      expect(st.paused).toBe(m.status === 401 ? 'sessionExpired' : 'upgradeRequired');
      expect(st.pending).toBe(1);
      expect(scheduler.pending()).toEqual([]);
      await engine.recordStopEvent(ev('s2'));
      await settle();
      expect(server.batches).toHaveLength(1); // ระหว่างหยุดไม่ยิงซ้ำ
      server.setMode(() => 'ok');
      await engine.resume();
      expect((await engine.status()).pending).toBe(0);
    }
  });
});

describe('ไฟล์ส่งหลัง event ที่อ้าง', () => {
  const photo = (n: number) => ({
    kind: 'POD_PHOTO',
    uri: `file://p${n}.jpg`,
    mime: 'image/jpeg',
    bytes: 1000 * n,
  });

  it('event ยังไม่ sync (ล้มชั่วคราว) → ไม่ส่งไฟล์ · sync แล้ว → ส่งไฟล์พร้อม serverId ของ event', async () => {
    const { engine, server, scheduler, clock } = await setup({ online: true });
    server.setMode(() => 'netBefore');
    const id = await engine.recordStopEvent(
      ev('s1', { type: 'COMPLETE', files: [photo(1), photo(2)] }),
    );
    await settle();
    expect(server.uploads).toHaveLength(0);
    server.setMode(() => 'ok');
    clock.advance(5_000);
    await scheduler.tick();
    await engine.syncNow();
    expect(server.uploads.map((f) => [f.clientEventId, f.eventServerId, f.uri])).toEqual([
      [id, 'srv-1', 'file://p1.jpg'],
      [id, 'srv-1', 'file://p2.jpg'],
    ]);
    expect(server.uploads.every((f) => UUID_V4.test(f.clientDocumentId))).toBe(true);
    expect(await engine.status()).toMatchObject({ pendingFiles: 0, pendingFileBytes: 0 });
  });

  it('อัปโหลดล้มชั่วคราว → กลับเข้าคิว + backoff · ถาวร → failed', async () => {
    const { engine, server, scheduler, clock } = await setup({ online: true });
    let n = 0;
    server.setUploadMode((f) =>
      f.uri.endsWith('p1.jpg')
        ? n++ === 0
          ? 'netBefore'
          : 'ok'
        : { status: 415, code: 'unsupported_media_type' },
    );
    await engine.recordStopEvent(ev('s1', { files: [photo(1)] }));
    await engine.recordStopEvent(ev('s2', { files: [photo(2)] }));
    await settle();
    expect(scheduler.pending()).toEqual([5_000]);
    clock.advance(5_000);
    await scheduler.tick();
    await engine.syncNow();
    const st = await engine.status();
    expect(st).toMatchObject({ pendingFiles: 0, failedFiles: 1 });
    expect(server.uploads.map((f) => f.uri)).toEqual(['file://p1.jpg']);
  });

  it('event ถูก rejected → ไฟล์ของ event นั้นไม่ส่ง (failed)', async () => {
    const { engine, server, network } = await setup({ online: false });
    const id = await engine.recordStopEvent(ev('s1', { files: [photo(1)] }));
    server.reject.set(id, { code: 'trip_not_in_progress', status: 409 });
    network.set(true);
    await engine.syncNow();
    expect(server.uploads).toHaveLength(0);
    expect(await engine.status()).toMatchObject({ failed: 1, failedFiles: 1, pendingFiles: 0 });
  });

  it('ไฟล์ค้าง ≥ 500 MB → เตือน', async () => {
    const { engine } = await setup({ online: false });
    const big = (b: number) => ({
      kind: 'POD_PHOTO',
      uri: 'file://x',
      mime: 'image/jpeg',
      bytes: b,
    });
    await engine.recordStopEvent(ev('s1', { files: [big(FILE_WARN_BYTES - 1)] }));
    expect(await engine.status()).toMatchObject({
      fileWarning: false,
      pendingFileBytes: FILE_WARN_BYTES - 1,
    });
    await engine.recordStopEvent(ev('s2', { files: [big(1)] }));
    expect(await engine.status()).toMatchObject({
      fileWarning: true,
      pendingFileBytes: FILE_WARN_BYTES,
    });
  });
});

describe('นาฬิกา ออฟไลน์นาน และ purge', () => {
  it('วัด offset จาก serverTime → deviceClockOffsetMs = เวลาเครื่อง − เวลา server (ไม่แก้ occurredAt — DR-13)', async () => {
    const { engine, server, clock } = await setup({ online: true });
    server.setSkew(90_000); // server เร็วกว่าเครื่อง 90 วิ → offset (เครื่อง − server) = −90 วิ
    await engine.recordStopEvent(ev('s1'));
    await settle();
    expect((await engine.status()).clockOffsetMs).toBe(-90_000);
    clock.advance(1000);
    const id = await engine.recordStopEvent(ev('s2'));
    await settle();
    const sent = server.batches
      .flatMap((b) => b.batch.events ?? [])
      .find((e) => e.clientEventId === id)!;
    expect(sent.deviceClockOffsetMs).toBe(-90_000);
    expect(sent.occurredAt).toBe(new Date(T0 + 1000).toISOString());
  });

  it('ส่งข้อมูลไม่ได้ ≥ 72 ชม. (DR-22) → แบนเนอร์เตือน แต่ยังบันทึกได้', async () => {
    const { engine, clock } = await setup({ online: false });
    await engine.recordStopEvent(ev());
    clock.advance(59 * 3600_000);
    expect(await engine.status()).toMatchObject({
      offlineWarningSoon: false,
      offlineWarning: false,
    });
    clock.advance(3600_000);
    // เตือนล่วงหน้า 12 ชม. (DECISION — DR-22 ไม่ระบุ)
    expect(await engine.status()).toMatchObject({
      unsentHours: 60,
      offlineWarningSoon: true,
      offlineWarning: false,
    });
    clock.advance(11 * 3600_000);
    expect(await engine.status()).toMatchObject({ unsentHours: 71, offlineWarning: false });
    clock.advance(3600_000);
    expect(await engine.status()).toMatchObject({ unsentHours: 72, offlineWarning: true });
    await engine.recordStopEvent(ev('s2'));
    expect((await engine.status()).pending).toBe(2);
  });

  it('อายุรายการค้างนับตามเวลา server (หัก offset นาฬิกา) — นาฬิกาเครื่องถูกแก้ภายหลังไม่ทำให้เตือนผิด', async () => {
    const { engine, clock, db } = await setup({ online: false });
    // ตอนบันทึก เครื่องเร็วกว่า server 1 ชม.
    await db.runAsync(`INSERT INTO meta (k, v) VALUES ('clockOffsetMs', ?)`, [String(3600_000)]);
    await engine.recordStopEvent(ev());
    // ผู้ใช้แก้นาฬิกาเครื่องให้ตรง (ถอย 1 ชม.) แล้ววัด offset ใหม่ได้ 0
    await db.runAsync(`UPDATE meta SET v = '0' WHERE k = 'clockOffsetMs'`, []);
    clock.advance(-3600_000 + 72 * 3600_000);
    // เวลา server ผ่านไป 72 ชม. จริง
    expect(await engine.status()).toMatchObject({ unsentHours: 72, offlineWarning: true });
  });

  it('ไม่มีรายการค้าง → ไม่เตือนแม้ไม่ได้ต่อเน็ตนาน', async () => {
    const { engine, clock } = await setup({ online: false });
    clock.advance(100 * 3600_000);
    expect(await engine.status()).toMatchObject({ unsentHours: 0, offlineWarning: false });
  });

  it('ลบเที่ยวที่ปิดและ sync ครบหลัง 7 วัน (DRV-069) · เที่ยวที่ยังค้าง/ไม่ปิด ไม่ลบ', async () => {
    const { engine, clock, network, db, removed, server } = await setup({ online: false });
    await engine.recordStopEvent({
      ...ev('a1'),
      tripId: 'done',
      files: [{ kind: 'POD_PHOTO', uri: 'file://done.jpg', mime: 'image/jpeg', bytes: 10 }],
    });
    await engine.recordStopEvent({ ...ev('b1'), tripId: 'stuck' });
    await engine.recordStopEvent({ ...ev('c1'), tripId: 'open' });
    server.reject.set((await engine.items()).find((x) => x.tripId === 'stuck')!.clientEventId, {
      code: 'validation_failed',
      status: 422,
    });
    network.set(true);
    await engine.syncNow();
    await engine.observeTrips([
      { id: 'done', status: 'COMPLETED' },
      { id: 'stuck', status: 'CANCELLED' },
      { id: 'open', status: 'IN_PROGRESS' },
    ]);
    clock.advance(6 * 24 * 3600_000);
    await engine.observeTrips([{ id: 'open', status: 'IN_PROGRESS' }]);
    expect(await engine.purge()).toEqual({ trips: 0, items: 0, files: 0 });
    clock.advance(24 * 3600_000);
    expect(await engine.purge()).toEqual({ trips: 1, items: 1, files: 1 });
    expect(removed).toEqual(['file://done.jpg']);
    const left = await db.getAllAsync<{ trip_id: string }>(
      'SELECT DISTINCT trip_id FROM outbox ORDER BY trip_id',
      [],
    );
    expect(left.map((x) => x.trip_id)).toEqual(['open', 'stuck']);
  });

  it('purge: บันทึก event ใหม่ของเที่ยวระหว่าง purge → ไม่ถูกลบ (ตรวจซ้ำใน transaction + ลบเฉพาะ synced)', async () => {
    const { engine, clock, network, db } = await setup({ online: true });
    await engine.recordStopEvent({ ...ev('a'), tripId: 'old' });
    await settle();
    await engine.observeTrips([{ id: 'old', status: 'COMPLETED' }]);
    clock.advance(8 * 24 * 3600_000);
    network.set(false);
    const orig = db.getFirstAsync.bind(db);
    let late = '';
    let hooked = false;
    db.getFirstAsync = (async (sql: string, p: (string | number | null)[]) => {
      const r = await orig(sql, p);
      if (!hooked && sql.includes(' AS n')) {
        hooked = true;
        late = await engine.recordStopEvent({ ...ev('late'), tripId: 'old' });
      }
      return r;
    }) as SqlDb['getFirstAsync'];
    const r = await engine.purge();
    expect(r.trips).toBe(0);
    const rows = await db.getAllAsync<{ client_event_id: string; state: string }>(
      'SELECT client_event_id, state FROM outbox ORDER BY seq',
      [],
    );
    expect(rows.find((x) => x.client_event_id === late)?.state).toBe('pending');
    expect(rows).toHaveLength(2);
  });

  it('เที่ยวที่หายจาก /today ≥ 7 วัน (นอกช่วง ±1 วัน) และ sync ครบ → ลบ', async () => {
    const { engine, clock } = await setup({ online: true });
    await engine.recordStopEvent(ev());
    await settle();
    await engine.observeTrips([{ id: 'trip-1', status: 'IN_PROGRESS' }]);
    clock.advance(7 * 24 * 3600_000);
    expect((await engine.purge()).trips).toBe(1);
  });

  it('review M-1: purgeIfDue (เรียกหลัง /today ทุกครั้ง) → purge จริงไม่ถี่กว่า 6 ชม. · ถึงรอบ = ลบเที่ยวที่ปิดเกิน 7 วัน + ไฟล์รูป', async () => {
    const { engine, clock, removed, db } = await setup({ online: true });
    await engine.recordStopEvent({
      ...ev(),
      files: [{ kind: 'POD_PHOTO', uri: 'file://p1.jpg', mime: 'image/jpeg', bytes: 10 }],
    });
    await engine.syncNow();
    await engine.observeTrips([{ id: 'trip-1', status: 'COMPLETED' }]);
    expect(await engine.purgeIfDue()).toEqual({ trips: 0, items: 0, files: 0 }); // ครั้งแรก = ทำ (ยังไม่ครบ 7 วัน)
    clock.advance(PURGE_EVERY_MS - 1);
    expect(await engine.purgeIfDue()).toBeNull(); // ยังไม่ถึงรอบ
    clock.advance(7 * 24 * 3600_000);
    expect(await engine.purgeIfDue()).toEqual({ trips: 1, items: 1, files: 1 });
    expect(removed).toEqual(['file://p1.jpg']);
    expect(await db.getAllAsync('SELECT 1 FROM files', [])).toEqual([]);
    expect(await engine.purgeIfDue()).toBeNull();
    // นาฬิกาเครื่องถอยหลัง (เวลาล่าสุดอยู่ในอนาคต) → ไม่ค้างรอ ทำเลย
    clock.set(T0);
    expect(await engine.purgeIfDue()).toEqual({ trips: 0, items: 0, files: 0 });
  });

  it('review M-1: removeLocalFiles (ก่อนลบฐานตอนออกจากระบบ) → ลบไฟล์รูปทุกไฟล์ที่ฐานอ้าง', async () => {
    const { engine, removed } = await setup({ online: true });
    await engine.recordStopEvent({
      ...ev(),
      files: [
        { kind: 'POD_PHOTO', uri: 'file://a.jpg', mime: 'image/jpeg', bytes: 10 },
        { kind: 'POD_SIGNATURE', uri: 'file://s.png', mime: 'image/png', bytes: 10 },
      ],
    });
    await engine.syncNow();
    expect(await engine.removeLocalFiles()).toBe(2);
    expect(removed.sort()).toEqual(['file://a.jpg', 'file://s.png']);
  });

  it('review M-1/M-2/L-3: เจ้าของฐานเปลี่ยน (คิวของคนก่อนว่าง) → ลบไฟล์รูปที่อัปโหลดแล้ว · meta ของคนก่อน (โปรไฟล์/ข้อความ/"อ่านทั้งหมด" ค้างส่ง/เงินเบิก) · จุด GPS ที่ไม่ได้ส่ง — คงค่าของเครื่อง/บริษัท', async () => {
    const db = nodeSqlite();
    await migrate(db);
    const mk = async (driverId: string) => {
      const clock = fakeClock(T0);
      const server = fakeServer(clock);
      const removed: string[] = [];
      const engine = createSyncEngine({
        db,
        transport: server.transport,
        clock,
        network: fakeNetwork(true),
        scheduler: fakeScheduler(clock),
        newId: randomUuid,
        driverId,
        removeFile: async (u) => {
          removed.push(u);
        },
      });
      await engine.start();
      return { engine, removed };
    };
    const a = await mk('d1');
    await a.engine.recordStopEvent({
      ...ev(),
      files: [{ kind: 'POD_PHOTO', uri: 'file://a1.jpg', mime: 'image/jpeg', bytes: 10 }],
    });
    await a.engine.syncNow();
    await a.engine.applySettings({ offlineEnabled: true, offlineMaxHours: 48 });
    for (const k of ['me.cache', 'inbox.cache', 'ops.expenses', 'jobs.ackCancelled', 'lastSyncMs'])
      await setMeta(db, k, JSON.stringify({ owner: 'd1' }));
    await setMeta(db, 'inbox.pendingRead', '[null]'); // A กด "อ่านทั้งหมด" ตอนออฟไลน์
    await setMeta(db, 'recovery', '{"reason":"key_missing"}');
    const pos = (driver: string | null) =>
      db.runAsync(
        `INSERT INTO positions (trip_id, occurred_ms, body, state, driver_id, created_ms) VALUES ('t', 1, '{}', 'pending', ?, 1)`,
        [driver],
      );
    await pos('d1');
    await pos(null);
    await pos('d2');
    a.engine.stop();
    expect(a.removed).toEqual([]);

    const b = await mk('d2');
    expect((await b.engine.status()).paused).toBeNull();
    expect(b.removed).toEqual(['file://a1.jpg']);
    const keys = (await db.getAllAsync<{ k: string }>('SELECT k FROM meta ORDER BY k', [])).map(
      (x) => x.k,
    );
    expect(keys).toEqual([
      'clockOffsetMs',
      'offlineEnabled',
      'offlineMaxHours',
      'ownerDriverId',
      'recovery',
    ]);
    for (const k of keys) expect(OWNER_CHANGE_KEEP_META).toContain(k);
    expect(await getMeta(db, 'ownerDriverId')).toBe('d2');
    expect(await getMeta(db, 'offlineMaxHours')).toBe('48');
    expect(await getMeta(db, 'inbox.pendingRead')).toBeNull();
    expect(
      await db.getAllAsync<{ driver_id: string | null }>('SELECT driver_id FROM positions', []),
    ).toEqual([{ driver_id: 'd2' }]);
    expect(await db.getAllAsync('SELECT 1 FROM files', [])).toEqual([]);
    // คนเดิมเปิดใหม่ = ไม่ล้าง meta ของตัวเอง
    await setMeta(db, 'me.cache', '{"owner":"d2"}');
    b.engine.stop();
    const b2 = await mk('d2');
    expect(await getMeta(db, 'me.cache')).toBe('{"owner":"d2"}');
    b2.engine.stop();
  });

  it('review L-2: stop() ระหว่างรอบที่กำลังส่ง → รอบนั้นจบด้วย error (ฐานปิดแล้ว) ไม่ตั้ง timer ลองใหม่ · syncNow / purgeIfDue หลัง stop ไม่ทำอะไร', async () => {
    const { engine, server, scheduler } = await setup({ online: true });
    let release!: () => void;
    const orig = server.transport.syncBatch;
    server.transport.syncBatch = (b, k) =>
      new Promise((resolve, reject) => {
        release = () => reject(new TypeError('database is closed'));
        void orig(b, k).then(
          () => undefined,
          () => undefined,
        );
        void resolve;
      });
    await engine.recordStopEvent(ev());
    await settle();
    const before = server.batches.length;
    expect(before).toBe(1);
    engine.stop();
    release();
    await settle();
    expect(scheduler.pending().filter((ms) => ms !== 60_000)).toEqual([]); // ไม่มี timer backoff
    expect((await engine.status()).nextRetryAt).toBeNull();
    server.transport.syncBatch = orig;
    await engine.syncNow();
    await settle();
    expect(server.batches.length).toBe(before);
    expect(await engine.purgeIfDue()).toBeNull();
    // start() ใหม่ = ใช้งานต่อได้
    await engine.start();
    expect((await engine.status()).pending).toBe(0);
  });

  it('1,000 รายการในคิว: อ่านสถานะ + รายการหน้าแรกเร็ว (เปิดแอป < 2 วิ — วัดจริงบน emulator ภายหลัง)', async () => {
    const { engine } = await setup({ online: false });
    for (let i = 0; i < 1000; i++)
      await engine.recordStopEvent(ev(`s${i}`, { occurredAt: T0 + i }));
    const t = performance.now();
    const st = await engine.status();
    const items = await engine.items({ limit: 50 });
    const ms = performance.now() - t;
    expect(st.pending).toBe(1000);
    expect(items).toHaveLength(50);
    expect(ms).toBeLessThan(500);
  });
});

it('seqUuid ของ test เป็นรูปแบบ v4', () => {
  expect(seqUuid()).toMatch(UUID_V4);
});
