/**
 * QA (P2D-ST1-T04 + P2D-ST3-T01) — สถานการณ์ adversarial ต่อ outbox engine + ชั้น API
 * ใช้ harness เดียวกับ dev (node:sqlite ในหน่วยความจำ + นาฬิกา/เครือข่าย/ตัวตั้งเวลาปลอม)
 */
import { createDriverApi } from '../api/client';
import {
  ApiProblemError,
  NetworkError,
  SessionExpiredError,
  UpgradeRequiredError,
} from '../api/errors';
import { INSTALLATION_KEY, SESSION_KEY, createTokenStore, memoryKv } from '../api/session';
import { fakeFetch, json, problem, seqUuid, type Seen } from '../api/testing';
import type { DriverSyncBatch, DriverSyncResult } from '../api/types';
import { migrate, type SqlDb } from './db';
import { dbFileName, dbKeyFor, dbKeyName } from './keys';
import { BACKOFF_MS, createSyncEngine, type QueuedFile, type SyncDeps } from './sync';
import { createTodayCache } from './todayCache';
import { fakeClock, fakeNetwork, fakeScheduler, nodeSqlite } from './testing';

const T0 = Date.parse('2026-11-30T08:00:00+07:00');
const uuid = () => globalThis.crypto.randomUUID();
async function settle(n = 200) {
  for (let i = 0; i < n; i++) await Promise.resolve();
}
const ev = (stop = 'stop-1', over: Record<string, unknown> = {}) => ({
  tripId: 'trip-1',
  tripStopId: stop,
  type: 'ARRIVE' as const,
  gps: { lat: 13.7, lng: 100.5, accuracyM: 5 },
  ...over,
});

type Behave =
  | 'ok'
  | 'netBefore'
  | 'netAfter'
  | 'hang'
  | Error
  | ((b: DriverSyncBatch) => DriverSyncResult[] | null);

/** server idempotent ต่อ clientEventId + ตั้งพฤติกรรมต่อคำขอได้ */
function server(clock: { now(): number }) {
  const applied = new Map<string, string>();
  const reqs: { key: string; ids: string[] }[] = [];
  const uploads: QueuedFile[] = [];
  let behave: (b: DriverSyncBatch, n: number) => Behave = () => 'ok';
  let upBehave: (f: QueuedFile) => 'ok' | Error = () => 'ok';
  let skew = 0;
  const transport: SyncDeps['transport'] = {
    async syncBatch(batch, key) {
      const ids = [
        ...(batch.events ?? []).map((e) => e.clientEventId),
        ...(batch.odometerReadings ?? []).map((e) => e.clientEventId),
      ];
      reqs.push({ key, ids });
      const b = behave(batch, reqs.length);
      if (b === 'hang') return new Promise(() => undefined);
      if (b === 'netBefore') throw new NetworkError();
      if (b instanceof Error) throw b;
      let results: DriverSyncResult[];
      if (typeof b === 'function') {
        const r = b(batch);
        if (r) return { results: r, serverTime: new Date(clock.now() + skew).toISOString() };
      }
      results = [];
      const items = [
        ...(batch.events ?? []).map((e) => ['event', e.clientEventId] as const),
        ...(batch.odometerReadings ?? []).map((e) => ['odometerReading', e.clientEventId] as const),
      ];
      for (const [kind, id] of items) {
        const dup = applied.has(id);
        if (!dup) applied.set(id, `srv-${applied.size + 1}`);
        results.push({
          kind,
          clientEventId: id,
          status: dup ? 'duplicate' : 'applied',
          serverId: applied.get(id)!,
          flags: [],
        });
      }
      if (b === 'netAfter') throw new NetworkError();
      return { results, serverTime: new Date(clock.now() + skew).toISOString() };
    },
    async uploadFile(f) {
      const b = upBehave(f);
      if (b instanceof Error) throw b;
      uploads.push(f);
      return { documentId: `doc-${uploads.length}` };
    },
  };
  return {
    transport,
    applied,
    reqs,
    uploads,
    on(f: (b: DriverSyncBatch, n: number) => Behave) {
      behave = f;
    },
    onUpload(f: (x: QueuedFile) => 'ok' | Error) {
      upBehave = f;
    },
    skew(ms: number) {
      skew = ms;
    },
  };
}

async function mk(o: { online?: boolean; db?: SqlDb; transport?: SyncDeps['transport'] } = {}) {
  const db = o.db ?? nodeSqlite();
  await migrate(db);
  const clock = fakeClock(T0);
  const network = fakeNetwork(o.online ?? false);
  const scheduler = fakeScheduler(clock);
  const srv = server(clock);
  const deps: SyncDeps = {
    db,
    transport: o.transport ?? srv.transport,
    clock,
    network,
    scheduler,
    newId: uuid,
  };
  const engine = createSyncEngine(deps);
  await engine.start();
  return { db, clock, network, scheduler, srv, engine, deps };
}

const prob = (status: number, code: string, ra: number | null = null) =>
  new ApiProblemError({ type: 'x', title: code, status, code }, ra);

async function states(db: SqlDb) {
  return db.getAllAsync<{ client_event_id: string; state: string; result_status: string | null }>(
    'SELECT client_event_id, state, result_status FROM outbox ORDER BY seq',
    [],
  );
}

describe('QA: เน็ตหลุด / แอปตาย', () => {
  it('Q1 เน็ตหลุดหลัง server บันทึก batch ที่ 2 จาก 3 → ไม่ซ้ำ ไม่หาย', async () => {
    const { engine, srv, network, clock, scheduler, db } = await mk();
    for (let i = 0; i < 120; i++) await engine.recordStopEvent(ev(`s${i}`, { occurredAt: T0 + i }));
    srv.on((_b, n) => (n === 2 ? 'netAfter' : 'ok'));
    network.set(true);
    await engine.syncNow();
    expect(srv.applied.size).toBe(100); // batch 1 + 2 ถึง server แล้ว
    expect((await engine.status()).pending).toBe(70);
    clock.advance(BACKOFF_MS[0]);
    await scheduler.tick();
    await engine.syncNow();
    const s = await states(db);
    expect(s.every((x) => x.state === 'synced')).toBe(true);
    expect(s.filter((x) => x.result_status === 'duplicate')).toHaveLength(50);
    expect(srv.applied.size).toBe(120);
    expect(new Set(s.map((x) => x.client_event_id)).size).toBe(120);
  });

  it('Q2 ฆ่าแอประหว่าง batch ที่ 2 (คำขอค้าง) → เปิดใหม่ส่งต่อครบ ไม่ซ้ำ', async () => {
    const db = nodeSqlite();
    const a = await mk({ db });
    for (let i = 0; i < 80; i++)
      await a.engine.recordStopEvent(ev(`s${i}`, { occurredAt: T0 + i }));
    a.srv.on((b, n) => {
      if (n === 2) {
        for (const e of b.events ?? [])
          a.srv.applied.set(e.clientEventId, `srv-x-${e.clientEventId}`);
        return 'hang';
      }
      return 'ok';
    });
    a.network.set(true);
    await settle();
    const mid = await states(db);
    expect(mid.filter((x) => x.state === 'synced')).toHaveLength(50);
    expect(mid.filter((x) => x.state === 'sending')).toHaveLength(30);
    a.engine.stop();
    const clock = fakeClock(T0 + 60_000);
    const e2 = createSyncEngine({
      ...a.deps,
      clock,
      network: fakeNetwork(true),
      scheduler: fakeScheduler(clock),
    });
    await e2.start();
    const s = await states(db);
    expect(s.every((x) => x.state === 'synced')).toBe(true);
    expect(a.srv.applied.size).toBe(80);
  });

  it('Q2b คำขอค้างตลอด (ไม่มี timeout) → engine ค้าง ไม่ลองใหม่แม้เน็ตกลับมา [probe]', async () => {
    const { engine, srv, network, clock, scheduler } = await mk({ online: true });
    srv.on((_b, n) => (n === 1 ? 'hang' : 'ok'));
    await engine.recordStopEvent(ev());
    await settle();
    network.set(false);
    network.set(true);
    clock.advance(3600_000);
    await scheduler.tick();
    await settle();
    // ถ้ามี timeout ของคำขอ ควรมีคำขอที่ 2 และ pending = 0
    expect(srv.reqs.length).toBeGreaterThanOrEqual(2);
  });
});

describe('QA: 207 ผลผสม', () => {
  it('Q3 applied / duplicate / conflict / rejected / ไม่มีผล ใน batch เดียว', async () => {
    const { engine, srv, network, db, scheduler } = await mk();
    const ids: string[] = [];
    for (let i = 0; i < 5; i++)
      ids.push(await engine.recordStopEvent(ev(`s${i}`, { occurredAt: T0 + i })));
    srv.on((_b, n) =>
      n === 1
        ? () => [
            {
              kind: 'event',
              clientEventId: ids[0]!,
              status: 'applied',
              serverId: 'A',
              flags: ['OUT_OF_GEOFENCE'],
            },
            { kind: 'event', clientEventId: ids[1]!, status: 'duplicate', serverId: 'B' },
            {
              kind: 'event',
              clientEventId: ids[2]!,
              status: 'conflict',
              serverId: 'C',
              flags: ['LATE_EVENT'],
            },
            {
              kind: 'event',
              clientEventId: ids[3]!,
              status: 'rejected',
              serverId: null,
              error: { code: 'trip_not_in_progress', status: 409, title: 'x' },
            },
            // ids[4] ไม่มีผล
          ]
        : 'ok',
    );
    network.set(true);
    await engine.syncNow();
    const items = await engine.items({ includeSynced: true });
    const by = (id: string) => items.find((x) => x.clientEventId === id)!;
    expect(by(ids[0]!)).toMatchObject({
      state: 'synced',
      resultStatus: 'applied',
      serverId: 'A',
      flags: ['OUT_OF_GEOFENCE'],
    });
    expect(by(ids[1]!)).toMatchObject({
      state: 'synced',
      resultStatus: 'duplicate',
      serverId: 'B',
    });
    expect(by(ids[2]!)).toMatchObject({
      state: 'synced',
      resultStatus: 'conflict',
      flags: ['LATE_EVENT'],
    });
    expect(by(ids[3]!)).toMatchObject({
      state: 'failed',
      error: { code: 'trip_not_in_progress', status: 409 },
    });
    expect(by(ids[4]!).state).toBe('pending');
    expect(scheduler.pending()).toEqual([BACKOFF_MS[0]]);
    void db;
  });

  it('Q3b ผล kind ไม่ตรง (event กับ odometer ใช้ clientEventId เดียวกัน) ไม่จับคู่ผิด', async () => {
    const { engine, srv, network } = await mk();
    const e = await engine.recordStopEvent(ev());
    const o = await engine.recordOdometer({ tripId: 'trip-1', vehicleId: 'v', readingKm: 1 });
    srv.on((_b, n) =>
      n === 1
        ? () => [
            { kind: 'odometerReading', clientEventId: e, status: 'applied', serverId: 'X' },
            { kind: 'event', clientEventId: o, status: 'applied', serverId: 'Y' },
          ]
        : 'ok',
    );
    network.set(true);
    await engine.syncNow();
    expect((await engine.status()).pending).toBe(2);
  });
});

/** API จริง (fakeFetch) เป็น transport ของ engine */
function realApi(handler: (r: Seen) => Response | Promise<Response>, clock: { now(): number }) {
  const kv = memoryKv();
  kv.data.set(
    SESSION_KEY,
    JSON.stringify({
      accessToken: 'acc-1',
      accessExpiresAt: T0 + 900_000,
      refreshToken: 'ref-1',
      refreshExpiresAt: null,
      tenantId: 't1',
      tenantName: null,
      driverId: 'd1',
      serverDeviceId: null,
    }),
  );
  kv.data.set(INSTALLATION_KEY, 'inst');
  const f = fakeFetch(handler);
  const api = createDriverApi({
    baseUrl: 'https://api.example.com',
    tokens: createTokenStore(kv, seqUuid),
    appVersion: '1.0.0',
    platform: 'android',
    fetch: f.fetch,
    now: () => clock.now(),
    newId: seqUuid,
  });
  const transport: SyncDeps['transport'] = {
    syncBatch: (b, k) => api.syncBatch(b, k),
    uploadFile: async () => {
      await api.call('POST', '/v1/documents', { body: {} });
      return { documentId: 'd' };
    },
  };
  return { api, kv, seen: f.seen, transport };
}

const tok = (n: number) => ({
  accessToken: `acc-${n}`,
  tokenType: 'Bearer',
  expiresIn: 900,
  refreshToken: `ref-${n}`,
  refreshExpiresAt: null,
  tenant: { id: 't1', name: 'x' },
  driver: { id: 'd1', code: 'D', name: 'n', phone: 'p' },
  device: { id: 'dev', remembered: true, trustedUntil: null },
});
const todayBody = (serverTime: string) => ({
  serverTime,
  today: '2026-11-30',
  dates: [],
  dispatcherPhone: null,
  defaultVehicle: null,
  vehicleOptions: [],
  vehicleChangeReasons: [],
  trips: [
    {
      id: 'trip-1',
      tripDate: '2026-11-30',
      status: 'IN_PROGRESS',
      role: 'PRIMARY',
      vehicleChangeable: false,
      stops: [],
    },
  ],
});
const ok207 = (r: Seen) =>
  json(207, {
    results: ((r.body as DriverSyncBatch).events ?? []).map((e) => ({
      kind: 'event',
      clientEventId: e.clientEventId,
      status: 'applied',
      serverId: `s-${e.clientEventId}`,
    })),
    serverTime: new Date(T0).toISOString(),
  });

describe('QA: auth / 426 / 429 ผ่านชั้น API จริง', () => {
  it('Q4 401 กลาง batch + /today พร้อมกัน → refresh ครั้งเดียว ส่งครบ', async () => {
    const clock = fakeClock(T0);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const a = realApi(async (r) => {
      if (r.path === '/v1/oauth/token') {
        await gate;
        return json(200, tok(2));
      }
      if (r.headers.get('Authorization') !== 'Bearer acc-2') return problem(401, 'unauthorized');
      if (r.path === '/v1/driver/today') return json(200, todayBody(new Date(T0).toISOString()));
      return ok207(r);
    }, clock);
    const db = nodeSqlite();
    const m = await mk({ db, transport: a.transport });
    const cache = createTodayCache({ db, api: a.api, clock });
    for (let i = 0; i < 3; i++) await m.engine.recordStopEvent(ev(`s${i}`));
    m.network.set(true);
    const p1 = m.engine.syncNow();
    const p2 = cache.refresh();
    const p3 = a.api.today();
    await settle();
    release();
    await Promise.all([p1, p2, p3]);
    expect(a.seen.filter((s) => s.path === '/v1/oauth/token')).toHaveLength(1);
    expect((await m.engine.status()).pending).toBe(0);
  });

  it('Q4b 401 ที่มาถึงหลัง refresh เสร็จแล้ว (คำขอช้า) → refresh ซ้ำอีกรอบ [probe]', async () => {
    const clock = fakeClock(T0);
    let slowRelease!: () => void;
    const slow = new Promise<void>((r) => (slowRelease = r));
    let n = 0;
    const a = realApi(async (r) => {
      if (r.path === '/v1/oauth/token') {
        n += 1;
        return json(200, tok(n + 1));
      }
      if (r.headers.get('Authorization') === 'Bearer acc-1') {
        if (r.path === '/v1/driver/today' && r.headers.get('X-Slow')) await slow;
        return problem(401, 'unauthorized');
      }
      return json(200, todayBody(new Date(T0).toISOString()));
    }, clock);
    const pSlow = a.api.call('GET', '/v1/driver/today', { headers: { 'X-Slow': '1' } });
    await settle();
    await a.api.today(); // 401 → refresh #1 → ok
    slowRelease();
    await pSlow;
    // ควรเป็น 1 ถ้าตรวจว่า token เปลี่ยนแล้วก่อน refresh ซ้ำ
    expect(a.seen.filter((s) => s.path === '/v1/oauth/token')).toHaveLength(1);
  });

  it('Q5 refresh ถูกปฏิเสธ → S5 หยุด sync คิวอยู่ครบ → login ใหม่ + resume → ส่งต่อ', async () => {
    const clock = fakeClock(T0);
    let loggedIn = false;
    const a = realApi(async (r) => {
      if (r.path === '/v1/oauth/token') {
        const g = (r.body as { grant_type: string }).grant_type;
        if (g === 'otp') {
          loggedIn = true;
          return json(200, tok(9));
        }
        return problem(400, 'invalid_grant');
      }
      if (!loggedIn) return problem(401, 'unauthorized');
      return ok207(r);
    }, clock);
    const m = await mk({ transport: a.transport });
    for (let i = 0; i < 60; i++)
      await m.engine.recordStopEvent(ev(`s${i}`, { occurredAt: T0 + i }));
    m.network.set(true);
    await m.engine.syncNow();
    let st = await m.engine.status();
    expect(st.paused).toBe('sessionExpired');
    expect(st.pending).toBe(60);
    expect(a.api.state().kind).toBe('sessionExpired');
    expect(m.scheduler.pending()).toEqual([]);
    const nReq = a.seen.length;
    await m.engine.recordStopEvent(ev('during-s5'));
    m.network.set(false);
    m.network.set(true); // เน็ตกลับมาระหว่าง S5 ต้องไม่ยิง
    await settle();
    expect(a.seen.length).toBe(nReq);
    const r = await a.api.login({ phone: '081', otp: '123456' });
    expect(r.kind).toBe('signedIn');
    await m.engine.resume();
    st = await m.engine.status();
    expect(st).toMatchObject({ paused: null, pending: 0, failed: 0 });
    expect((await m.engine.items({ includeSynced: true, limit: 500 })).length).toBe(61);
  });

  it('Q6 426 → หยุด ไม่ยิงเน็ตต่อ · สถานะ upgradeRequired', async () => {
    const clock = fakeClock(T0);
    const a = realApi(
      async () => problem(426, 'upgrade_required', { storeUrl: 'https://play.google.com/x' }),
      clock,
    );
    const m = await mk({ transport: a.transport, online: true });
    await m.engine.recordStopEvent(ev());
    await settle();
    expect((await m.engine.status()).paused).toBe('upgradeRequired');
    const n = a.seen.length;
    await m.engine.recordStopEvent(ev('b'));
    m.network.set(false);
    m.network.set(true);
    await settle();
    await m.engine.resume(); // แม้ resume ชั้น API ก็ไม่ยิง (ต้องติดตั้งใหม่)
    expect(a.seen.length).toBe(n);
    expect((await m.engine.status()).pending).toBe(2);
  });

  it('Q6b 426 ตอนอัปโหลดไฟล์ → ต้องหยุด (paused) ไม่ใช่ทำให้ไฟล์ failed [probe]', async () => {
    const m = await mk({ online: true });
    m.srv.onUpload(
      () =>
        new UpgradeRequiredError({ type: 'x', title: 'x', status: 426, code: 'upgrade_required' }),
    );
    await m.engine.recordStopEvent(
      ev('s1', { files: [{ kind: 'POD_PHOTO', uri: 'file://a', mime: 'image/jpeg', bytes: 1 }] }),
    );
    await settle();
    const st = await m.engine.status();
    expect(st.failedFiles).toBe(0);
    expect(st.paused).toBe('upgradeRequired');
  });

  it('Q6c S5 ตอนอัปโหลดไฟล์ → paused, ไฟล์ยังอยู่ในคิว', async () => {
    const m = await mk({ online: true });
    m.srv.onUpload(
      () => new SessionExpiredError({ type: 'x', title: 'x', status: 400, code: 'invalid_grant' }),
    );
    await m.engine.recordStopEvent(
      ev('s1', { files: [{ kind: 'POD_PHOTO', uri: 'file://a', mime: 'image/jpeg', bytes: 1 }] }),
    );
    await settle();
    expect(await m.engine.status()).toMatchObject({
      paused: 'sessionExpired',
      pendingFiles: 1,
      failedFiles: 0,
    });
  });

  it('Q7 429 + Retry-After header 120 วิ ผ่านชั้น API จริง → รอ 120 วิ', async () => {
    const clock = fakeClock(T0);
    let n = 0;
    const a = realApi(async (r) => {
      n += 1;
      return n === 1
        ? new Response(
            JSON.stringify({ type: 'x', title: 'x', status: 429, code: 'rate_limited' }),
            {
              status: 429,
              headers: { 'Retry-After': '120', 'Content-Type': 'application/problem+json' },
            },
          )
        : ok207(r);
    }, clock);
    const m = await mk({ transport: a.transport, online: true });
    await m.engine.recordStopEvent(ev());
    await settle();
    expect(m.scheduler.pending()).toEqual([120_000]);
    clock.advance(119_000);
    m.clock.advance(119_000);
    await m.scheduler.tick();
    expect(n).toBe(1);
    m.clock.advance(1_000);
    await m.scheduler.tick();
    await settle();
    expect((await m.engine.status()).pending).toBe(0);
  });

  it('Q7b 429 Retry-After สั้นกว่า backoff → ใช้ backoff (5 วิ) · Retry-After แบบ HTTP-date ถูกละเลย [obs]', async () => {
    const m = await mk({ online: true });
    m.srv.on((_b, n) => (n === 1 ? prob(429, 'rate_limited', 2) : 'ok'));
    await m.engine.recordStopEvent(ev());
    await settle();
    expect(m.scheduler.pending()).toEqual([5_000]);
  });
});

describe('QA: backoff / 4xx ถาวร', () => {
  it('Q8 500 ต่อเนื่อง 12 ครั้ง → 5s,30s,2m,5m แล้วคงที่ 5m · สำเร็จแล้ว reset เป็น 5s', async () => {
    const m = await mk({ online: true });
    let fails = 12;
    m.srv.on(() => (fails-- > 0 ? prob(500, 'server_error') : 'ok'));
    await m.engine.recordStopEvent(ev());
    await settle();
    const delays: number[] = [];
    for (let k = 0; k < 12; k++) {
      const [d] = m.scheduler.pending();
      delays.push(d!);
      m.clock.advance(d!);
      await m.scheduler.tick();
      await settle();
    }
    expect(delays).toEqual([5e3, 30e3, 120e3, ...Array(9).fill(300e3)]);
    expect((await m.engine.status()).pending).toBe(0);
    m.srv.on(() => prob(503, 'busy'));
    await m.engine.recordStopEvent(ev('n'));
    await settle();
    expect(m.scheduler.pending()).toEqual([5e3]);
  });

  it('Q8b เน็ตหลุดระหว่าง backoff ไม่เพิ่มขั้น และ timer เดียวเสมอ', async () => {
    const m = await mk({ online: true });
    m.srv.on(() => prob(500, 'x'));
    for (let i = 0; i < 5; i++) await m.engine.recordStopEvent(ev(`s${i}`));
    await settle();
    expect(m.scheduler.pending()).toHaveLength(1);
  });

  it('Q9 422 ทั้ง batch เพราะ 1 รายการใน 50 → เฉพาะตัวนั้น failed, 49 synced, ตัวที่ 51+ ส่งต่อ', async () => {
    const m = await mk();
    const ids: string[] = [];
    for (let i = 0; i < 60; i++)
      ids.push(await m.engine.recordStopEvent(ev(`s${i}`, { occurredAt: T0 + i })));
    const bad = ids[17]!;
    m.srv.on((b) =>
      (b.events ?? []).some((e) => e.clientEventId === bad) ? prob(422, 'validation_failed') : 'ok',
    );
    m.network.set(true);
    await m.engine.syncNow();
    const s = await states(m.db);
    expect(s.filter((x) => x.state === 'failed').map((x) => x.client_event_id)).toEqual([bad]);
    expect(s.filter((x) => x.state === 'synced')).toHaveLength(59);
    expect(m.srv.applied.size).toBe(59);
    // จำนวนคำขอ: 1 (batch) + 50 (ทีละรายการ) + 1 (10 ที่เหลือ)
    expect(m.srv.reqs.length).toBe(52);
  });

  it('Q9b ระหว่างแยกทีละรายการ เน็ตหลุด → ที่เหลือกลับ pending ไม่ค้าง sending', async () => {
    const m = await mk();
    const ids: string[] = [];
    for (let i = 0; i < 5; i++)
      ids.push(await m.engine.recordStopEvent(ev(`s${i}`, { occurredAt: T0 + i })));
    m.srv.on((b, n) => (n === 1 ? prob(422, 'v') : n === 3 ? 'netBefore' : 'ok'));
    m.network.set(true);
    await m.engine.syncNow();
    const s = await states(m.db);
    expect(s.filter((x) => x.state === 'sending')).toHaveLength(0);
    expect(s.map((x) => x.state)).toEqual(['synced', 'pending', 'pending', 'pending', 'pending']);
  });
});

describe('QA: ลำดับ และไฟล์', () => {
  it('Q10 บันทึก event ที่ occurredAt เก่ากว่า ระหว่าง batch ก่อนหน้ากำลังส่ง → รอบถัดไปเรียงตาม occurredAt', async () => {
    const m = await mk();
    for (let i = 0; i < 3; i++)
      await m.engine.recordStopEvent(ev(`s${i}`, { occurredAt: T0 + 100 + i }));
    const inner = m.srv.transport.syncBatch;
    let inserted: string[] = [];
    let first = true;
    m.deps.transport.syncBatch = async (b, k) => {
      if (first) {
        first = false;
        inserted = [
          await m.engine.recordStopEvent(ev('late-2', { occurredAt: T0 + 50 })),
          await m.engine.recordStopEvent(ev('late-1', { occurredAt: T0 + 10 })),
        ];
      }
      return inner(b, k);
    };
    m.network.set(true);
    await m.engine.syncNow();
    await settle();
    expect(m.srv.reqs.length).toBe(2);
    expect(m.srv.reqs[1]!.ids).toEqual([inserted[1], inserted[0]]);
  });

  it('Q11 ไฟล์ของ event ที่ล้มชั่วคราว 6 รอบ ไม่อัปโหลดเลย · event ถาวร failed → "ส่งซ้ำ" แล้ว event ก่อนไฟล์', async () => {
    const m = await mk({ online: true });
    const order: string[] = [];
    let mode: 'fail' | 'reject' | 'ok' = 'fail';
    const id = await (async () => {
      m.srv.on((b) => {
        order.push('event');
        if (mode === 'fail') return 'netBefore';
        if (mode === 'reject') return prob(422, 'v');
        void b;
        return 'ok';
      });
      m.srv.onUpload(() => {
        order.push('file');
        return 'ok';
      });
      return m.engine.recordStopEvent(
        ev('s1', { files: [{ kind: 'POD', uri: 'file://1', mime: 'image/jpeg', bytes: 1 }] }),
      );
    })();
    await settle();
    for (let k = 0; k < 6; k++) {
      const [d] = m.scheduler.pending();
      m.clock.advance(d!);
      await m.scheduler.tick();
      await settle();
    }
    expect(order.includes('file')).toBe(false);
    mode = 'reject';
    m.network.set(false);
    m.network.set(true);
    await settle();
    expect(await m.engine.status()).toMatchObject({ failed: 1, failedFiles: 1 });
    expect(order.includes('file')).toBe(false);
    mode = 'ok';
    await m.engine.retryFailed([id]);
    await settle();
    expect(order.lastIndexOf('event')).toBeLessThan(order.indexOf('file'));
    expect(await m.engine.status()).toMatchObject({ failed: 0, failedFiles: 0, pendingFiles: 0 });
  });

  it('Q11b odometer + รูปเลขไมล์: รูปไม่ส่งก่อน odometer sync', async () => {
    const m = await mk({ online: true });
    m.srv.on(() => 'netBefore');
    await m.engine.recordOdometer({
      tripId: 't',
      vehicleId: 'v',
      readingKm: 1,
      file: { kind: 'ODO', uri: 'file://o', mime: 'image/jpeg', bytes: 1 },
    });
    await settle();
    expect(m.srv.uploads).toHaveLength(0);
    m.srv.on(() => 'ok');
    m.clock.advance(5_000);
    await m.scheduler.tick();
    await settle();
    expect(m.srv.uploads.map((u) => u.kind)).toEqual(['ODO']);
  });
});

describe('QA: purge', () => {
  it('Q12 เที่ยวปิด 8 วัน แต่มี pending / failed / ไฟล์ queued / ไฟล์ failed → ไม่ลบเลย', async () => {
    const m = await mk();
    const trips = ['p-pending', 'p-failed', 'p-file-queued', 'p-file-failed'];
    const f = { kind: 'POD', uri: 'file://x', mime: 'image/jpeg', bytes: 1 };
    const idFailed = await m.engine.recordStopEvent({ ...ev('a'), tripId: 'p-failed' });
    await m.engine.recordStopEvent({ ...ev('b'), tripId: 'p-file-queued', files: [f] });
    await m.engine.recordStopEvent({ ...ev('c'), tripId: 'p-file-failed', files: [f] });
    m.srv.on((b) =>
      (b.events ?? []).some((e) => e.clientEventId === idFailed) ? prob(422, 'v') : 'ok',
    );
    let up = 0;
    m.srv.onUpload((x) =>
      x.clientEventId && up++ === 0 ? new NetworkError() : prob(415, 'bad_media'),
    );
    m.network.set(true);
    await m.engine.syncNow();
    m.network.set(false);
    await m.engine.recordStopEvent({ ...ev('d'), tripId: 'p-pending' });
    await m.engine.observeTrips(trips.map((id) => ({ id, status: 'COMPLETED' })));
    m.clock.advance(8 * 24 * 3600_000);
    const before = await m.db.getFirstAsync<{ n: number }>(
      `SELECT (SELECT COUNT(*) FROM outbox WHERE state != 'synced') + (SELECT COUNT(*) FROM files WHERE state != 'uploaded') AS n`,
      [],
    );
    const r = await m.engine.purge();
    const after = await m.db.getFirstAsync<{ n: number }>(
      `SELECT (SELECT COUNT(*) FROM outbox WHERE state != 'synced') + (SELECT COUNT(*) FROM files WHERE state != 'uploaded') AS n`,
      [],
    );
    expect(after!.n).toBe(before!.n);
    expect(before!.n).toBeGreaterThanOrEqual(3);
    expect(r.trips).toBe(0);
  });

  it('Q12b race: บันทึก event ใหม่ของเที่ยวระหว่าง purge ตรวจ busy → event ใหม่ต้องไม่หาย [probe]', async () => {
    const db0 = nodeSqlite();
    let hook: (() => Promise<void>) | null = null;
    const db: SqlDb = {
      ...db0,
      async getFirstAsync<T>(sql: string, p: (string | number | null)[]) {
        const r = await db0.getFirstAsync<T>(sql, p);
        if (hook && sql.includes('AS n')) {
          const h = hook;
          hook = null;
          await h();
        }
        return r;
      },
    };
    const m = await mk({ db, online: true });
    await m.engine.recordStopEvent({ ...ev('a'), tripId: 'old' });
    await settle();
    await m.engine.observeTrips([{ id: 'old', status: 'COMPLETED' }]);
    m.clock.advance(8 * 24 * 3600_000);
    m.network.set(false);
    let lateId = '';
    hook = async () => {
      lateId = await m.engine.recordStopEvent({ ...ev('late'), tripId: 'old' });
    };
    await m.engine.purge();
    const row = await db0.getFirstAsync<{ state: string }>(
      'SELECT state FROM outbox WHERE client_event_id = ?',
      [lateId],
    );
    expect(row).not.toBeNull();
  });
});

describe('QA: tenant / นาฬิกา / ออฟไลน์นาน / ประสิทธิภาพ', () => {
  it('Q13 สลับ tenant: ฐานคนละไฟล์/กุญแจ · engine ของ tenant หนึ่งไม่เห็นคิวอีก tenant', async () => {
    const a = await mk();
    const b = await mk();
    await a.engine.recordStopEvent(ev());
    expect((await b.engine.status()).pending).toBe(0);
    expect((await a.engine.status()).pending).toBe(1);
    const kv = memoryKv();
    const rnd = (n: number) => globalThis.crypto.getRandomValues(new Uint8Array(n));
    expect(await dbKeyFor('t-a', kv, rnd)).not.toBe(await dbKeyFor('t-b', kv, rnd));
    expect(dbFileName('t-a')).not.toBe(dbFileName('t-b'));
  });

  it('Q13b safeId ไม่ชนกัน: tenant id ต่างกันได้ไฟล์/กุญแจต่างกัน (แก้แล้ว)', () => {
    expect(dbFileName('a/b')).not.toBe(dbFileName('a_b'));
    expect(dbKeyName('a/b')).not.toBe(dbKeyName('a_b'));
  });

  it('Q14 นาฬิกาเครื่องเร็ว +2 ชม. → clockOffsetMs = +7,200,000 (เวลาเครื่อง − เวลา server ตามสัญญาของ server — B1) · occurredAt คงเวลาเครื่อง', async () => {
    const m = await mk({ online: true });
    m.srv.skew(-2 * 3600_000); // server ช้ากว่าเครื่อง 2 ชม.
    await m.engine.recordStopEvent(ev('a'));
    await settle();
    expect((await m.engine.status()).clockOffsetMs).toBe(7_200_000);
    const id = await m.engine.recordStopEvent(ev('b'));
    await settle();
    const it2 = (await m.engine.items({ includeSynced: true })).find(
      (x) => x.clientEventId === id,
    )!;
    expect(it2.body).toMatchObject({
      occurredAt: new Date(T0).toISOString(),
      deviceClockOffsetMs: 7_200_000,
    });
  });

  it('Q15 ออนไลน์แต่ server 5xx ตลอด 72 ชม. → offlineWarning = true', async () => {
    const m = await mk({ online: true });
    m.srv.on(() => prob(503, 'x'));
    await m.engine.recordStopEvent(ev());
    await settle();
    m.clock.advance(72 * 3600_000);
    expect(await m.engine.status()).toMatchObject({ offlineWarning: true, unsentHours: 72 });
  });

  it('Q15b sync สำเร็จล่าสุด 100 ชม. ก่อน แล้วบันทึกใหม่ 1 นาทีก่อน → ไม่เตือน (นับจากรายการค้าง) [obs]', async () => {
    const m = await mk({ online: true });
    await m.engine.recordStopEvent(ev());
    await settle();
    m.network.set(false);
    m.clock.advance(100 * 3600_000);
    await m.engine.recordStopEvent(ev('n'));
    m.clock.advance(60_000);
    expect((await m.engine.status()).offlineWarning).toBe(false);
  });

  it('Q15c [probe] server ตอบ 207 แต่ไม่มีผลรายการใดเลยตลอด 72 ชม. → ควรเตือน', async () => {
    const m = await mk({ online: true });
    m.srv.on(() => () => []);
    await m.engine.recordStopEvent(ev());
    await settle();
    for (let k = 0; k < 20; k++) {
      const [d] = m.scheduler.pending();
      m.clock.advance(d!);
      await m.scheduler.tick();
      await settle();
    }
    m.clock.advance(72 * 3600_000);
    // timer ที่ตั้งไว้ก่อนเลื่อนนาฬิกา 72 ชม. ถึงเวลาแล้ว (ค่าติดลบ) — ไม่เลื่อนนาฬิกาถอยหลัง (แก้ test เดิมของ QA)
    const [d] = m.scheduler.pending();
    m.clock.advance(Math.max(0, d!));
    await m.scheduler.tick();
    await settle();
    expect((await m.engine.status()).offlineWarning).toBe(true);
  });

  it('Q16 1,000 รายการ: status() + items(50) < 500 ms · ส่งครบ 20 batch', async () => {
    const m = await mk();
    for (let i = 0; i < 1000; i++)
      await m.engine.recordStopEvent(ev(`s${i}`, { occurredAt: T0 + ((i * 7919) % 1000) }));
    const t = performance.now();
    for (let k = 0; k < 5; k++) {
      await m.engine.status();
      await m.engine.items({ limit: 50 });
    }
    const ms = (performance.now() - t) / 5;
    // eslint-disable-next-line no-console
    console.log(`status+items 1000 rows: ${ms.toFixed(2)} ms`);
    expect(ms).toBeLessThan(500);
    m.network.set(true);
    await m.engine.syncNow();
    expect(m.srv.reqs).toHaveLength(20);
    expect((await m.engine.status()).pending).toBe(0);
  });
});

describe('QA: /today ETag', () => {
  it('Q17 200+ETag → 304 (If-None-Match) ใช้ cache · body 304 ว่างไม่ทับ cache · เน็ตหลุด = cache', async () => {
    const clock = fakeClock(T0);
    let n = 0;
    let down = false;
    const a = realApi(async (r) => {
      if (down) throw new TypeError('Network request failed');
      n += 1;
      if (r.headers.get('If-None-Match') === '"e1"')
        return new Response(null, { status: 304, headers: { ETag: '"e1"' } });
      return json(200, todayBody(new Date(T0 + 5_000).toISOString()), { ETag: '"e1"' });
    }, clock);
    const db = nodeSqlite();
    await migrate(db);
    const trips: string[][] = [];
    const cache = createTodayCache({
      db,
      api: a.api,
      clock,
      onTrips: async (t) => void trips.push(t.map((x) => x.status)),
    });
    const r1 = await cache.refresh();
    expect(r1!.source).toBe('network');
    clock.advance(60_000);
    const r2 = await cache.refresh();
    expect(r2).toMatchObject({ source: 'notModified', etag: '"e1"', fetchedAt: T0 + 60_000 });
    expect(r2!.data.trips[0]!.id).toBe('trip-1');
    expect(a.seen[1]!.headers.get('If-None-Match')).toBe('"e1"');
    down = true;
    const r3 = await cache.refresh();
    expect(r3!.source).toBe('cache');
    expect(n).toBe(2);
    // 200 + 304 (review 12 ธ.ค. รอบ 2: 304 แจ้งเที่ยวใน cache ว่ายังเห็นอยู่ — ไม่ให้ purge นับว่าหาย) · เน็ตหลุดไม่แจ้ง
    expect(trips).toHaveLength(2);
  });

  it('Q17b 304 แต่ cache ของ key นั้นถูกลบ (purge) → ส่งคำขอโดยไม่มี If-None-Match', async () => {
    const clock = fakeClock(T0);
    const a = realApi(
      async (r) =>
        r.headers.get('If-None-Match')
          ? new Response(null, { status: 304 })
          : json(200, todayBody(new Date(T0).toISOString()), { ETag: '"e9"' }),
      clock,
    );
    const db = nodeSqlite();
    await migrate(db);
    const cache = createTodayCache({ db, api: a.api, clock });
    await cache.refresh('2026-11-30');
    await db.runAsync('DELETE FROM today_cache', []);
    const r = await cache.refresh('2026-11-30');
    expect(r!.source).toBe('network');
    expect(a.seen[1]!.headers.get('If-None-Match')).toBeNull();
  });
});

describe('QA: สังเกตเพิ่ม', () => {
  it('Q9c 403 ทั้งคำขอ (บริษัทหมดอายุ) กับ 50 รายการ → หยุดทั้งคิว (blocked + เหตุผล) ยิง 1 คำขอ ไม่มี failed · backoff แล้วส่งต่อ (M4)', async () => {
    const m = await mk();
    for (let i = 0; i < 50; i++)
      await m.engine.recordStopEvent(ev(`s${i}`, { occurredAt: T0 + i }));
    m.srv.on(() => prob(403, 'tenant_service_expired'));
    m.network.set(true);
    await m.engine.syncNow();
    const st = await m.engine.status();
    expect(m.srv.reqs.length).toBe(1);
    expect(st).toMatchObject({
      failed: 0,
      pending: 50,
      paused: 'blocked',
      pauseError: {
        code: 'tenant_service_expired',
        status: 403,
        messageKey: 'problem.tenant_service_expired',
      },
    });
    expect(m.scheduler.pending()).toEqual([BACKOFF_MS[0]]);
    m.srv.on(() => 'ok');
    m.clock.advance(BACKOFF_MS[0]);
    await m.scheduler.tick();
    await settle();
    expect(await m.engine.status()).toMatchObject({ paused: null, pending: 0, failed: 0 });
  });

  it('Q6d 426 ตอนอัปโหลด 3 ไฟล์ → หยุด (upgradeRequired) ไฟล์ยังอยู่ในคิวครบ ไม่มี failed', async () => {
    const m = await mk({ online: true });
    m.srv.onUpload(
      () =>
        new UpgradeRequiredError({ type: 'x', title: 'x', status: 426, code: 'upgrade_required' }),
    );
    const f = (n: number) => ({ kind: 'POD', uri: `file://${n}`, mime: 'image/jpeg', bytes: 1 });
    await m.engine.recordStopEvent(ev('s1', { files: [f(1), f(2), f(3)] }));
    await settle();
    expect(await m.engine.status()).toMatchObject({
      failedFiles: 0,
      pendingFiles: 3,
      paused: 'upgradeRequired',
    });
  });
});

describe('QA: กันไฟล์ก่อน event (ปิดช่องที่ test เดิมไม่จับ — mutation M2)', () => {
  it('Q11c event+ไฟล์ถูกบันทึกหลัง sendEvents เห็นคิวว่าง แต่ก่อน sendFiles → ไฟล์ต้องไม่ถูกอัปโหลดก่อน event', async () => {
    const db0 = nodeSqlite();
    let hook: (() => Promise<void>) | null = null;
    const db: SqlDb = {
      ...db0,
      async getAllAsync<T>(sql: string, p: (string | number | null)[]) {
        const r = await db0.getAllAsync<T>(sql, p);
        if (
          hook &&
          sql.includes("WHERE state = 'pending' ORDER BY occurred_ms") &&
          r.length === 0
        ) {
          const h = hook;
          hook = null;
          await h();
        }
        return r;
      },
    };
    const m = await mk({ db });
    const order: string[] = [];
    const inner = m.srv.transport.syncBatch;
    m.deps.transport.syncBatch = async (b, k) => {
      order.push(...(b.events ?? []).map((e) => `event:${e.tripStopId}`));
      return inner(b, k);
    };
    m.srv.onUpload((f) => {
      order.push(`file:${f.uri}`);
      return 'ok';
    });
    await m.engine.recordStopEvent(ev('first'));
    hook = async () => {
      // บันทึกตรง ๆ ใน serial ของ engine ไม่ได้ → ใส่แถวเหมือน recordStopEvent (pending + ไฟล์ queued)
      await m.engine.recordStopEvent(
        ev('late', { files: [{ kind: 'POD', uri: 'file://late', mime: 'image/jpeg', bytes: 1 }] }),
      );
    };
    m.network.set(true);
    await m.engine.syncNow();
    await settle();
    const iFile = order.indexOf('file:file://late');
    const iEvent = order.indexOf('event:late');
    expect(iEvent).toBeGreaterThanOrEqual(0);
    expect(iFile === -1 || iFile > iEvent).toBe(true);
  });
});
