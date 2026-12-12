import { createDriverApi } from '../api/client';
import { SessionExpiredError } from '../api/errors';
import { INSTALLATION_KEY, SESSION_KEY, createTokenStore, memoryKv } from '../api/session';
import { fakeFetch, json, problem, seqUuid, type Route } from '../api/testing';
import { getMeta, migrate } from './db';
import { createTodayCache } from './todayCache';
import { fakeClock, nodeSqlite } from './testing';

const T0 = Date.parse('2026-11-30T08:00:00+07:00');
const body = (n: number, status = 'IN_PROGRESS') => ({
  serverTime: new Date(T0 + 120_000).toISOString(),
  today: '2026-11-30',
  dates: ['2026-11-29', '2026-11-30', '2026-12-01'],
  dispatcherPhone: '021234567',
  defaultVehicle: null,
  vehicleOptions: [],
  vehicleChangeReasons: [],
  trips: [
    {
      id: `trip-${n}`,
      tripDate: '2026-11-30',
      status,
      role: 'PRIMARY',
      vehicleChangeable: false,
      stops: [],
    },
  ],
});

async function setup(handler: Route) {
  const kv = memoryKv();
  kv.data.set(
    SESSION_KEY,
    JSON.stringify({
      accessToken: 'acc',
      accessExpiresAt: T0 + 900_000,
      refreshToken: 'ref',
      refreshExpiresAt: null,
      tenantId: 't1',
      tenantName: null,
      driverId: 'd1',
      serverDeviceId: null,
    }),
  );
  kv.data.set(INSTALLATION_KEY, 'inst');
  const clock = fakeClock(T0);
  const f = fakeFetch(handler);
  const api = createDriverApi({
    baseUrl: 'https://api.example.com',
    tokens: createTokenStore(kv, seqUuid),
    appVersion: '1.0.0',
    platform: 'android',
    fetch: f.fetch,
    now: clock.now,
    newId: seqUuid,
  });
  const db = nodeSqlite();
  await migrate(db);
  const seenTrips: { id: string; status: string }[][] = [];
  /** review M-1: งานเก็บกวาดหลังต่อ server ได้ */
  const after = { n: 0, fail: false };
  const cache = createTodayCache({
    db,
    api,
    clock,
    onTrips: async (t) => {
      seenTrips.push(t);
    },
    afterRefresh: async () => {
      after.n += 1;
      if (after.fail) throw new Error('purge failed');
    },
  });
  return { cache, db, clock, seen: f.seen, seenTrips, after };
}

describe('cache งานวันนี้ + ETag', () => {
  it('review M-1: afterRefresh (purge) เรียกทุกครั้งที่ต่อ server ได้ (200 และ 304) · ต่อไม่ได้ไม่เรียก · งานเก็บกวาดล้มไม่กระทบผล', async () => {
    let mode: 'ok' | 'offline' = 'ok';
    const { cache, after } = await setup((r) => {
      if (mode === 'offline') throw new TypeError('offline');
      if (r.headers.get('If-None-Match') === 'W/"v1"')
        return new Response(null, { status: 304, headers: { ETag: 'W/"v1"' } });
      return json(200, body(1), { ETag: 'W/"v1"' });
    });
    expect((await cache.refresh())?.source).toBe('network');
    expect(after.n).toBe(1);
    expect((await cache.refresh())?.source).toBe('notModified');
    expect(after.n).toBe(2);
    mode = 'offline';
    expect((await cache.refresh())?.source).toBe('cache');
    expect(after.n).toBe(2);
    mode = 'ok';
    after.fail = true;
    expect((await cache.refresh())?.source).toBe('notModified');
    expect(after.n).toBe(3);
  });

  it('ครั้งแรกเก็บ body + ETag · ครั้งถัดไปส่ง If-None-Match → 304 ใช้ของเดิม', async () => {
    let n = 0;
    const { cache, seen, clock, seenTrips } = await setup((r) => {
      n += 1;
      if (r.headers.get('If-None-Match') === 'W/"v1"')
        return new Response(null, { status: 304, headers: { ETag: 'W/"v1"' } });
      return json(200, body(n), { ETag: 'W/"v1"' });
    });
    expect(await cache.get()).toBeNull();
    const a = await cache.refresh();
    expect(a).toMatchObject({
      source: 'network',
      etag: 'W/"v1"',
      data: { trips: [{ id: 'trip-1' }] },
    });
    expect(seenTrips).toEqual([[{ id: 'trip-1', status: 'IN_PROGRESS' }]]);
    clock.advance(60_000);
    const b = await cache.refresh();
    expect(seen[1]!.headers.get('If-None-Match')).toBe('W/"v1"');
    expect(b).toMatchObject({
      source: 'notModified',
      fetchedAt: T0 + 60_000,
      data: { trips: [{ id: 'trip-1' }] },
    });
    // review รอบ 2: 304 ก็แจ้งเที่ยวใน cache ว่ายังเห็นอยู่ (ไม่ให้ purge นับว่าหายจาก /today)
    expect(seenTrips).toEqual([
      [{ id: 'trip-1', status: 'IN_PROGRESS' }],
      [{ id: 'trip-1', status: 'IN_PROGRESS' }],
    ]);
    expect((await cache.get())!.fetchedAt).toBe(T0 + 60_000);
  });

  it('ไม่มีสัญญาณ / 503 → ใช้ cache ทั้งวัน', async () => {
    let online = true;
    const { cache } = await setup(() => {
      if (!online) throw new TypeError('Network request failed');
      return json(200, body(1), { ETag: 'W/"v1"' });
    });
    await cache.refresh();
    online = false;
    expect(await cache.refresh()).toMatchObject({
      source: 'cache',
      data: { trips: [{ id: 'trip-1' }] },
    });
  });

  it('ไม่มี cache และออฟไลน์ → null (จอแสดงสถานะว่าง/ออฟไลน์)', async () => {
    const { cache } = await setup(() => problem(503, 'service_busy'));
    expect(await cache.refresh()).toBeNull();
  });

  it('เซสชันหมดอายุ → ส่ง error ต่อ (S5) ไม่กลืน', async () => {
    const { cache } = await setup((r) =>
      r.path === '/v1/oauth/token' ? problem(400, 'invalid_grant') : problem(401, 'unauthorized'),
    );
    await expect(cache.refresh()).rejects.toBeInstanceOf(SessionExpiredError);
  });

  it('วัด offset นาฬิกาจาก serverTime ของ /today = เวลาเครื่อง − เวลา server (server เร็วกว่า 2 นาที → −120000)', async () => {
    const { cache, db } = await setup(() => json(200, body(1), { ETag: 'x' }));
    await cache.refresh();
    expect(await getMeta(db, 'clockOffsetMs')).toBe('-120000');
  });

  it('cache แยกตามวันที่ขอ', async () => {
    const { cache, seen } = await setup((r) =>
      json(200, body(r.url.includes('date=') ? 2 : 1), { ETag: r.url }),
    );
    await cache.refresh();
    await cache.refresh('2026-12-01');
    expect(seen[1]!.url).toContain('date=2026-12-01');
    expect((await cache.get())!.data.trips[0]!.id).toBe('trip-1');
    expect((await cache.get('2026-12-01'))!.data.trips[0]!.id).toBe('trip-2');
  });
});
