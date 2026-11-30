/**
 * ของสำหรับ test flow การเข้าใช้ (P2D-ST3-T02) — ไม่ถูก import จากโค้ดแอป
 * ชั้น API จริง (createDriverApi) + fetch ปลอม (ไม่มีเครือข่าย) + secure storage ในหน่วยความจำ + สิทธิ์ปลอม
 */
import { createDriverApi } from '../api/client';
import { INSTALLATION_KEY, SESSION_KEY, createTokenStore, memoryKv } from '../api/session';
import type { DriverSession } from '../api/session';
import { fakeFetch, json, seqUuid, type Route } from '../api/testing';
import { migrate } from '../offline/db';
import { createSyncEngine, type SyncEngine } from '../offline/sync';
import { fakeClock, fakeNetwork, fakeScheduler, nodeSqlite } from '../offline/testing';
import { createAppController } from './controller';
import { fakePermissions, type PermStatus } from './permissions';
import { PERM_KEY, PRIVACY_NOTICE_VERSION, createPrefs, type PermKind } from './prefs';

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
    /** เปิด outbox จริง (node:sqlite) ต่อ tenant */
    withEngine?: boolean;
  } = {},
) {
  const kv = memoryKv();
  kv.data.set(INSTALLATION_KEY, INSTALLATION);
  if (o.session) kv.data.set(SESSION_KEY, JSON.stringify(o.session));
  if (o.permDone)
    kv.data.set(
      PERM_KEY,
      JSON.stringify({ noticeVersion: PRIVACY_NOTICE_VERSION, ackAt: 'x', answers: {} }),
    );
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
  const engines = new Map<string, SyncEngine>();
  const app = createAppController({
    api,
    prefs: createPrefs(kv),
    permissions: perms,
    now: () => clock.now(),
    ...(o.withEngine
      ? {
          async openEngine(tenantId: string) {
            const existing = engines.get(tenantId);
            if (existing) return existing;
            const db = nodeSqlite();
            await migrate(db);
            const e = createSyncEngine({
              db,
              transport: {
                syncBatch: (b, k) => api.syncBatch(b, k),
                uploadFile: async () => ({ documentId: 'doc' }),
              },
              clock,
              network,
              scheduler: fakeScheduler(clock),
              newId: () => globalThis.crypto.randomUUID(),
            });
            engines.set(tenantId, e);
            return e;
          },
        }
      : {}),
  });
  return { app, api, kv, seen: f.seen, perms, clock, network, engines };
}

/** event ถึงจุด 1 รายการ (outbox) */
export const arrive = (stop: string) => ({
  tripId: 'trip-1',
  tripStopId: stop,
  type: 'ARRIVE' as const,
  gps: { lat: 13.7, lng: 100.5, accuracyM: 5 },
});
