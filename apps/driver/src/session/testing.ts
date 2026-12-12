/**
 * ของสำหรับ test flow การเข้าใช้ (P2D-ST3-T02) — ไม่ถูก import จากโค้ดแอป
 * ชั้น API จริง (createDriverApi) + fetch ปลอม (ไม่มีเครือข่าย) + secure storage ในหน่วยความจำ + สิทธิ์ปลอม
 */
import type { PushGateway } from '../push/push';
import { createDriverApi } from '../api/client';
import { INSTALLATION_KEY, SESSION_KEY, createTokenStore, memoryKv } from '../api/session';
import type { DriverSession } from '../api/session';
import { fakeFetch, json, seqUuid, type Route } from '../api/testing';
import { migrate } from '../offline/db';
import { createSyncEngine } from '../offline/sync';
import { createTodayCache } from '../offline/todayCache';
import { fakeLocation } from '../jobs/location';
import type { fakeBackgroundLocation } from '../gps/background';
import { createGpsTracker } from '../gps/tracker';
import { fakeClock, fakeNetwork, fakeScheduler, nodeSqlite } from '../offline/testing';
import type { SqlDb } from '../offline/db';
import { fakeJpeg, fakeMedia } from '../media/testing';
import { createUploader } from '../media/upload';
import { createAppController } from './controller';
import { fakePermissions, type PermStatus } from './permissions';
import { PRIVACY_NOTICE_VERSION, ackKey, createPrefs, type PermKind } from './prefs';

export const T0 = Date.parse('2026-12-01T08:00:00+07:00');
export const INSTALLATION = 'inst-0001';

export const session = (o: Partial<DriverSession> = {}): DriverSession => ({
  accessToken: 'acc-1',
  accessExpiresAt: T0 + 900_000,
  refreshToken: 'ref-1',
  refreshExpiresAt: null,
  tenantId: 't1',
  tenantName: 'Tenant One',
  driverId: 'd1',
  serverDeviceId: 'dev-1',
  ...o,
});

/** TokenDto ของ grant otp */
export const token = (n: number, o: { tenant?: string; driver?: string } = {}) => ({
  accessToken: `acc-${n}`,
  tokenType: 'Bearer',
  expiresIn: 900,
  refreshToken: `ref-${n}`,
  refreshExpiresAt: '2026-12-31T00:00:00.000Z',
  tenant: { id: o.tenant ?? 't1', name: 'Tenant One' },
  driver: {
    id: o.driver ?? 'd1',
    code: 'D1',
    name: 'Somchai',
    phone: '+66812345678',
    employmentType: 'EMPLOYEE_SALARIED',
    status: 'active',
    licenceClass: null,
    licenceExpiresOn: null,
    defaultVehiclePlate: null,
  },
  device: { id: 'dev-1', remembered: true, trustedUntil: '2026-12-31T00:00:00.000Z' },
});

/** คำตอบ 202 ของ `POST /v1/oauth/otp` — ขอใหม่ได้หลัง 60 วิ */
export const otpAccepted = () =>
  json(202, {
    accepted: true,
    expiresAt: '2026-12-01T01:05:00.000Z',
    resendAvailableAt: '2026-12-01T01:01:00.000Z',
  });

export function testApp(
  handler: Route,
  o: {
    session?: DriverSession | null;
    permDone?: boolean;
    perms?: Partial<Record<PermKind, PermStatus>>;
    answers?: Partial<Record<PermKind, PermStatus>>;
    lastPhone?: string;
    /** เปิด outbox จริง (node:sqlite) — engine ใหม่ทุก login เหมือนเครื่องจริง, ฐานต่อ tenant คงอยู่ใน `dbs` */
    withEngine?: boolean;
    /** จำลองเปิดแอปใหม่บนเครื่องเดิม: ใช้ secure storage / ฐานของรอบก่อน */
    device?: { kv: ReturnType<typeof memoryKv>; dbs: Map<string, SqlDb> };
    /** เปิดฐานไม่ได้ (เช่น build ไม่มี SQLCipher) */
    openFails?: boolean;
    /** ตำแหน่งของเครื่อง (ค่าเริ่ม: เปิด GPS แต่ไม่มีพิกัด) */
    location?: ReturnType<typeof fakeLocation>;
    hideContactPhone?: boolean;
    /** ตำแหน่งต่อเนื่องระหว่างมีเที่ยว (P2D-ST6-T04) — ส่ง = เปิดตัวส่งตำแหน่งต่อ session */
    gps?: ReturnType<typeof fakeBackgroundLocation>;
    /** กล้อง/รูปปลอม (P2D-ST4-T01) — ไม่ส่ง = fakeMedia() ค่าเริ่ม */
    media?: ReturnType<typeof fakeMedia>;
    /** P2D-ST2-T06 push ของเครื่อง (ไม่ส่ง = ไม่มี push) */
    push?: PushGateway;
  } = {},
) {
  const kv = o.device?.kv ?? memoryKv();
  const dbs = o.device?.dbs ?? new Map<string, SqlDb>();
  if (!kv.data.has(INSTALLATION_KEY)) kv.data.set(INSTALLATION_KEY, INSTALLATION);
  if (o.session) kv.data.set(SESSION_KEY, JSON.stringify(o.session));
  if (o.permDone) {
    // d2 = คนขับคนที่สองบนเครื่องเดียวกัน · ไม่มี driverId = '-' (รับทราบประกาศแยกต่อบริษัท + คนขับ)
    const tenantId = o.session?.tenantId ?? 't1';
    for (const driverId of new Set([o.session?.driverId ?? '-', 'd1', 'd2']))
      kv.data.set(
        ackKey({ tenantId, driverId }),
        JSON.stringify({
          templateVersion: PRIVACY_NOTICE_VERSION,
          noticeVersion: null,
          ackAt: 'x',
          answers: {},
        }),
      );
  }
  if (o.lastPhone) kv.data.set('tms.driver.lastPhone', o.lastPhone);
  const f = fakeFetch(handler);
  const clock = fakeClock(T0);
  const api = createDriverApi({
    baseUrl: 'https://api.example.com',
    tokens: createTokenStore(kv, seqUuid),
    appVersion: '1.0.0',
    platform: 'android',
    fetch: f.fetch,
    now: () => clock.now(),
    newId: seqUuid,
  });
  const perms = fakePermissions(o.perms, o.answers);
  const network = fakeNetwork(true);
  const scheduler = fakeScheduler(clock);
  const opened: { tenantId: string; driverId: string; closed: boolean }[] = [];
  /** ไฟล์รูปในเครื่องที่ engine สั่งลบ (purge / ออกจากระบบ / เปลี่ยนเจ้าของฐาน) */
  const removedFiles: string[] = [];
  const errors: unknown[] = [];
  const location = o.location ?? fakeLocation();
  const urls: string[] = [];
  const media = o.media ?? fakeMedia();
  // PUT เนื้อไฟล์ผ่าน fetch ปลอมตัวเดียวกัน (server ปลอมเห็นคำขอ) — เนื้อไฟล์จาก media.files
  const putFile = async (url: string, uri: string, mime: string) => {
    // ไฟล์ที่ test ใส่ลงคิวเองโดยไม่ผ่านกล้องปลอม = ไบต์ปลอม (JPEG จำลอง)
    const bytes = media.files.get(uri) ?? fakeJpeg(64);
    const r = await f.fetch(
      new Request(url, {
        method: 'PUT',
        headers: { 'Content-Type': mime },
        body: bytes as unknown as BodyInit,
      }),
    );
    return { status: r.status, body: await r.text() };
  };
  const app = createAppController({
    api,
    prefs: createPrefs(kv),
    permissions: perms,
    now: () => clock.now(),
    onError: (e) => errors.push(e),
    ...(o.gps ? { stopStaleGps: () => o.gps!.stop() } : {}),
    location,
    newId: seqUuid,
    openUrl: async (u: string) => {
      urls.push(u);
    },
    flags: { hideContactPhone: o.hideContactPhone ?? false },
    media: media.media,
    ...(o.push ? { push: o.push } : {}),
    ...(o.withEngine
      ? {
          async openEngine(tenantId: string, driverId: string) {
            if (o.openFails) throw new Error('SQLCipher missing');
            if (opened.some((x) => x.tenantId === tenantId && !x.closed))
              throw new Error('db file is already open'); // ต้องปิด handle เดิมก่อน
            let db = dbs.get(tenantId);
            if (!db) {
              db = nodeSqlite();
              await migrate(db);
              dbs.set(tenantId, db);
            }
            const rec = { tenantId, driverId, closed: false };
            opened.push(rec);
            const engine = createSyncEngine({
              db,
              transport: {
                // เหมือน session/device.ts: ทุกคำขอของคิวส่งในนามคนขับเจ้าของคิว
                syncBatch: (b, k) => api.syncBatch(b, k, { tenantId, driverId }),
                discardItem: (b) => api.discardItem(b, { tenantId, driverId }),
                uploadFile: createUploader({ api, putFile, owner: { tenantId, driverId } }),
              },
              removeFile: async (uri) => {
                removedFiles.push(uri);
              },
              clock,
              network,
              scheduler,
              newId: () => globalThis.crypto.randomUUID(),
              tenantId,
              sessionTenant: () => api.sessionTenant(),
              driverId,
              location: { current: () => location.current() },
            });
            const today = createTodayCache({
              db,
              api,
              clock,
              onTrips: (trips) => engine.observeTrips(trips),
              onSettings: (st) => engine.applySettings(st),
              afterRefresh: () => engine.purgeIfDue(),
            });
            const gps = o.gps
              ? createGpsTracker({
                  db,
                  transport: { positions: (b, k) => api.positions(b, k, { tenantId, driverId }) },
                  location: o.gps,
                  clock,
                  network,
                  scheduler,
                  newId: () => globalThis.crypto.randomUUID(),
                  notice: { title: 'gps-title', body: 'gps-body' },
                  driverId,
                  onError: (e) => errors.push(e),
                })
              : undefined;
            if (gps) engine.onChange(() => void gps.kick());
            return {
              engine,
              today,
              db,
              ...(gps ? { gps } : {}),
              close: async () => {
                rec.closed = true;
              },
              wipe: async () => {
                dbs.delete(tenantId);
              },
            };
          },
        }
      : {}),
  });
  return {
    app,
    api,
    kv,
    dbs,
    removedFiles,
    seen: f.seen,
    perms,
    clock,
    network,
    scheduler,
    opened,
    errors,
    location,
    urls,
    media,
  };
}

/** event ถึงจุด 1 รายการ (outbox) */
export const arrive = (stop: string) => ({
  tripId: 'trip-1',
  tripStopId: stop,
  type: 'ARRIVE' as const,
  gps: { lat: 13.7, lng: 100.5, accuracyM: 5 },
});
