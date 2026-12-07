/**
 * ข้อมูลตัวอย่างของ `GET /v1/driver/today` + server ปลอมของ M2/M3 (P2D-ST3-T03) — ไม่ถูก import จากโค้ดแอป
 * รูปร่างตาม DriverTodayDto ของ branch p2/st2-t02-driver-today (src/api/types.ts)
 */
import type { DriverMe, DriverNotification } from '../api/me';
import { json, type Seen } from '../api/testing';
import type {
  DriverCreateDocument,
  DriverDiscardItem,
  DriverPrivacyAck,
  DriverPositionBatch,
  DriverSyncBatch,
  DriverToday,
  DriverTodayStop,
  DriverTodayTrip,
} from '../api/types';

export const SITE_A = { lat: 13.7, lng: 100.5 };
export const SITE_B = { lat: 13.36, lng: 100.98 };
/** ห่างจุด A ราว 1.2 กม. (ละติจูด +0.0108 ≈ 1,201 ม.) */
export const NEAR_A_1200 = { lat: 13.7108, lng: 100.5, accuracyM: 8 };
export const AT_A = { lat: 13.7001, lng: 100.5, accuracyM: 8 };

export function stop(
  o: Partial<DriverTodayStop> & { id: string; sequence: number },
): DriverTodayStop {
  return {
    type: 'DELIVERY',
    status: 'PENDING',
    outcome: null,
    windowStart: null,
    windowEnd: null,
    plannedArrival: null,
    plannedDeparture: null,
    arrivedAt: null,
    departedAt: null,
    deliveryOrders: [],
    ...o,
    site: {
      id: `site-${o.id}`,
      name: `Site ${o.id}`,
      address: { line1: '88/12 Bangna-Trad Rd', province: 'Samut Prakan' },
      lat: SITE_B.lat,
      lng: SITE_B.lng,
      geofenceRadiusM: 300,
      contact: { name: 'Khun Wilai', phone: '02-300-4100' },
      notes: 'Dock 2',
      openTime: null,
      closeTime: null,
      ...(o.site ?? {}),
    },
  };
}

export function trip(o: Partial<DriverTodayTrip> & { id: string }): DriverTodayTrip {
  return {
    tripNo: `TRP-${o.id}`,
    tripDate: '2026-12-01',
    status: 'DISPATCHED',
    role: 'PRIMARY',
    plannedStartAt: '2026-12-01T08:00:00+07:00',
    plannedEndAt: null,
    dispatchedAt: '2026-12-01T07:00:00+07:00',
    cancelledAt: null,
    vehicle: { id: 'veh-1', plate: '70-1234', vehicleType: '10W' },
    trailer: null,
    partnerName: null,
    vehicleChangeable: false,
    stops: [
      stop({
        id: `${o.id}-p`,
        sequence: 1,
        type: 'PICKUP',
        site: {
          id: 'site-a',
          name: 'Bangna DC',
          address: { line1: '88/12 Bangna', province: 'Bangkok' },
          lat: SITE_A.lat,
          lng: SITE_A.lng,
          geofenceRadiusM: 300,
          contact: { name: 'Khun Prayut', phone: '081-224-5510' },
          notes: 'Gate 3',
          openTime: null,
          closeTime: null,
        },
        deliveryOrders: [
          {
            id: `${o.id}-do`,
            doNo: `DO-${o.id}`,
            customerName: 'Siam Plastic',
            customerRef: null,
            status: 'DISPATCHED',
            podStatus: 'NONE',
            weightKg: '8600',
            cbm: null,
            lines: [
              {
                id: `${o.id}-l1`,
                lineNo: 1,
                description: 'PP 1102K',
                unit: 'bag',
                qtyPlanned: '120',
                qtyActual: null,
                weightKg: null,
              },
            ],
            podRequirements: null,
          },
        ],
      }),
      stop({
        id: `${o.id}-d`,
        sequence: 2,
        site: {
          id: 'site-b',
          name: 'Chonburi Plant',
          address: { line1: 'Amata City', province: 'Chonburi' },
          lat: SITE_B.lat,
          lng: SITE_B.lng,
          geofenceRadiusM: 300,
          contact: { name: 'Khun Wilai', phone: '02-300-4100' },
          notes: 'Dock 2',
          openTime: null,
          closeTime: null,
        },
        deliveryOrders: [
          {
            id: `${o.id}-do`,
            doNo: `DO-${o.id}`,
            customerName: 'Siam Plastic',
            customerRef: null,
            status: 'DISPATCHED',
            podStatus: 'NONE',
            weightKg: '8600',
            cbm: null,
            lines: [
              {
                id: `${o.id}-l1`,
                lineNo: 1,
                description: 'PP 1102K',
                unit: 'bag',
                qtyPlanned: '120',
                qtyActual: null,
                weightKg: null,
              },
            ],
            podRequirements: { success: [], failure: [] },
          },
        ],
      }),
    ],
    ...o,
  };
}

export function today(o: Partial<DriverToday> = {}): DriverToday {
  return {
    serverTime: '2026-12-01T01:00:00.000Z',
    today: '2026-12-01',
    dates: ['2026-11-30', '2026-12-01', '2026-12-02'],
    dispatcherPhone: '02-111-2222',
    defaultVehicle: { id: 'veh-1', plate: '70-1234', vehicleType: '10W' },
    vehicleOptions: [
      { id: 'veh-1', plate: '70-1234', vehicleType: '10W' },
      { id: 'veh-2', plate: '81-3390', vehicleType: '10W' },
    ],
    vehicleChangeReasons: [
      { id: 'rsn-gps', label: 'GPS drift', requiresNote: false },
      { id: 'rsn-other', label: 'Other', requiresNote: true },
    ],
    trips: [trip({ id: 't1' })],
    ...o,
  };
}

/**
 * server ปลอมของ /driver/*: /today ตอบตาม `state.data` + ETag (304 เมื่อ If-None-Match ตรง) · /events = 207 applied ·
 * PATCH /today/vehicle เก็บ body · `state.offline = true` → ทุกคำขอเน็ตหลุด
 */
export function driverServer(data: DriverToday) {
  const state = {
    data,
    etag: 'W/"1"',
    offline: false,
    events: [] as NonNullable<DriverSyncBatch['events']>,
    vehicleBodies: [] as unknown[],
    /** M10 รับทราบประกาศที่ส่งมา + token ที่ใช้ */
    acks: [] as { auth: string | null; body: DriverPrivacyAck }[],
    /** M17 รายการที่คนขับยืนยันไม่ส่ง */
    discarded: [] as DriverDiscardItem[],
    /** จุดที่ส่งมา `POST /v1/driver/positions` (P2D-ST6-T04) — ตอบ 207 applied ทุกจุด */
    positions: [] as DriverPositionBatch['positions'][],
    /** P2D-ST4-T01 ไฟล์ที่จอง (`POST /v1/documents`) ตาม clientDocumentId + อัปโหลดเสร็จ (PUT) */
    documents: new Map<
      string,
      { id: string; body: DriverCreateDocument; status: 'pending' | 'ready'; bytes: number }
    >(),
    odometers: [] as NonNullable<DriverSyncBatch['odometerReadings']>,
    /** M9 / M18 / push (P2D-ST6-T01/T02, P2D-ST2-T06) */
    me: driverMe(),
    notifications: [] as DriverNotification[],
    pushTokens: [] as (string | null)[],
  };
  const handler = (r: Seen) => {
    if (state.offline) throw new TypeError('Network request failed');
    if (r.path === '/v1/driver/today') {
      if (r.headers.get('If-None-Match') === state.etag)
        return json(304, undefined, { ETag: state.etag });
      return json(200, state.data, { ETag: state.etag });
    }
    if (r.path === '/v1/driver/privacy-acknowledgements') {
      state.acks.push({
        auth: r.headers.get('Authorization'),
        body: r.body as DriverPrivacyAck,
      });
      return json(201, {});
    }
    if (r.path === '/v1/driver/discarded-items') {
      state.discarded.push(r.body as DriverDiscardItem);
      return json(200, { recordedAt: '2026-12-01T01:00:00.000Z' });
    }
    if (r.path === '/v1/driver/events') {
      const events = (r.body as DriverSyncBatch).events ?? [];
      const odo = (r.body as DriverSyncBatch).odometerReadings ?? [];
      state.events.push(...events);
      state.odometers.push(...odo);
      return json(207, {
        results: [
          ...events.map((e) => ({
            kind: 'event',
            clientEventId: e.clientEventId,
            status: 'applied',
            serverId: `s-${e.clientEventId}`,
          })),
          ...odo.map((e) => ({
            kind: 'odometerReading',
            clientEventId: e.clientEventId,
            status: 'applied',
            serverId: `o-${e.clientEventId}`,
          })),
        ],
        serverTime: '2026-12-01T01:00:00.000Z',
      });
    }
    if (r.path === '/v1/documents' && r.method === 'POST') {
      const b = r.body as DriverCreateDocument;
      let d = state.documents.get(b.clientDocumentId);
      if (!d) {
        d = {
          id: `doc_${b.clientDocumentId.replace(/-/g, '')}`,
          body: b,
          status: 'pending',
          bytes: 0,
        };
        state.documents.set(b.clientDocumentId, d);
      }
      return json(201, {
        id: d.id,
        status: d.status,
        ...(d.status === 'pending'
          ? { uploadUrl: `https://api.example.com/v1/documents/${d.id}/content?sig=x` }
          : {}),
      });
    }
    const put = /^\/v1\/documents\/(doc_[0-9a-f]+)\/content$/.exec(r.path);
    if (put && r.method === 'PUT') {
      const d = [...state.documents.values()].find((x) => x.id === put[1]);
      if (!d) return json(404, { type: 'x', title: 'not_found', status: 404, code: 'not_found' });
      d.status = 'ready';
      d.bytes = (r.body as { bytes: number }).bytes;
      return json(200, { id: d.id, status: 'ready' });
    }
    if (r.path === '/v1/driver/positions') {
      const ps = (r.body as DriverPositionBatch).positions;
      state.positions.push(ps);
      return json(207, {
        results: ps.map((_, index) => ({ index, status: 'applied', error: null })),
        applied: ps.length,
        duplicate: 0,
        rejected: 0,
      });
    }
    if (r.path === '/v1/driver/me') return json(200, state.me);
    if (r.path === '/v1/driver/notifications') {
      const unread = state.notifications.filter((n) => !n.readAt).length;
      return json(200, { data: state.notifications, unread });
    }
    if (r.path === '/v1/driver/notifications/read') {
      const ids = (r.body as { ids?: string[] }).ids;
      state.notifications = state.notifications.map((n) =>
        !n.readAt && (!ids || ids.includes(n.id))
          ? { ...n, readAt: '2026-12-01T03:00:00.000Z' }
          : n,
      );
      return json(200, { unread: state.notifications.filter((n) => !n.readAt).length });
    }
    if (r.path === '/v1/driver/me/devices/current/push-token') {
      const tok = (r.body as { token: string | null }).token;
      state.pushTokens.push(tok);
      return json(200, { registered: !!tok, pushEnabled: true });
    }
    if (r.path === '/v1/driver/today/vehicle') {
      state.vehicleBodies.push(r.body);
      const v = state.data.vehicleOptions.find(
        (x) => x.id === (r.body as { vehicleId: string }).vehicleId,
      )!;
      return json(200, { vehicle: v, trips: [{ id: 't1', tripNo: 'TRP-t1', result: 'CHANGED' }] });
    }
    return json(404, { type: 'x', title: 'not_found', status: 404, code: 'not_found' });
  };
  /** เปลี่ยนข้อมูลบน server (ETag ใหม่) */
  const update = (d: DriverToday) => {
    state.data = d;
    state.etag = `W/"${Number(state.etag.replace(/\D/g, '')) + 1}"`;
  };
  return { state, handler, update };
}

/** `GET /v1/driver/me` ตัวอย่าง (M9) */
export function driverMe(o: Partial<DriverMe> = {}): DriverMe {
  return {
    driver: {
      id: 'drv-1',
      code: 'DRV-0001',
      name: 'Somchai Jaidee',
      phone: '0812345678',
      employmentType: 'EMPLOYEE_SALARIED',
      status: 'active',
      licenceClass: 'T2',
      licenceExpiresOn: '2026-12-26',
      defaultVehiclePlate: '70-1234',
    },
    tenant: { id: 'ten-1', name: 'Srithai Transport' },
    device: { id: 'dev-1', remembered: true, trustedUntil: '2026-12-31T00:00:00.000Z' },
    licenceNoMasked: '••••4127',
    defaultVehicleType: '10W',
    month: { month: '2026-12', trips: 18, km: '3420.0', stopsDone: 41, stopsFailed: 2 },
    unreadNotifications: 0,
    ...o,
  };
}

/** ข้อความตัวอย่าง (M18) */
export function notification(o: Partial<DriverNotification> & { id: string }): DriverNotification {
  return {
    kind: 'MESSAGE',
    tripId: null,
    vars: {},
    body: null,
    createdAt: '2026-12-01T02:00:00.000Z',
    readAt: null,
    ...o,
  };
}
