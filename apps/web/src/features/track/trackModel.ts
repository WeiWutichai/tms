import type { Schemas } from '@tms/contracts';
import type { MessageKey } from '../../i18n/th';

/**
 * P2D-ST6-T05 หน้าติดตามรถ — แปลงข้อมูล `GET /v1/tracking/vehicles` เป็นสิ่งที่หน้าแสดง (ต้นแบบ TMS v4 `vTrack()`)
 * ไม่มี I/O — test ได้ตรง ๆ
 */
export type TrackedTrip = Schemas['TrackedTripDto'];
export type TrackedPosition = Schemas['TrackedPositionDto'];
export type TrackingState = TrackedTrip['trackingState'];

/** สีป้าย (ต้นแบบ badge(): ok/warn/err/info/off) */
export const TONE = {
  ok: { c: '#17733F', bg: '#E6F4EC' },
  warn: { c: '#8F5500', bg: '#FCF0DC' },
  err: { c: '#B3322A', bg: '#FBE9E7' },
  info: { c: '#2257C4', bg: '#E9F0FA' },
  off: { c: '#3B424C', bg: '#ECEDEA' },
} as const;

/** ป้ายสถานะ (ต้นแบบ BM: กำลังวิ่ง info navigation · ถึงจุดแล้ว ok map-pin · ล่าช้า warn clock · ออกนอกเส้นทาง err triangle-alert · จอดนาน err circle-pause) */
export const STATE_BADGE: Record<
  TrackingState,
  { tone: keyof typeof TONE; icon: string; label: MessageKey }
> = {
  RUNNING: { tone: 'info', icon: 'navigation', label: 'track.st.RUNNING' },
  ARRIVED: { tone: 'ok', icon: 'map-pin', label: 'track.st.ARRIVED' },
  LATE: { tone: 'warn', icon: 'clock', label: 'track.st.LATE' },
  OFF_ROUTE: { tone: 'err', icon: 'triangle-alert', label: 'track.st.OFF_ROUTE' },
  LONG_STOP: { tone: 'err', icon: 'circle-pause', label: 'track.st.LONG_STOP' },
  // ต้นแบบไม่มีสถานะนี้ — ใช้ป้ายค่าเริ่มต้นของ badge() (off + circle)
  NOT_STARTED: { tone: 'off', icon: 'circle', label: 'track.st.NOT_STARTED' },
};

/** สีรถบนแผนที่ (ต้นแบบ TC) */
export const STATE_COLOR: Record<TrackingState, string> = {
  RUNNING: '#2257C4',
  ARRIVED: '#17733F',
  LATE: '#8F5500',
  OFF_ROUTE: '#B3322A',
  LONG_STOP: '#B3322A',
  NOT_STARTED: '#59606B',
};

export const isAlert = (s: TrackingState) => s === 'OFF_ROUTE' || s === 'LONG_STOP';

/** การ์ด KPI บนแผนที่ (ต้นแบบ t3KF) */
export const KPI_KEYS = ['run', 'done', 'late', 'alert'] as const;
export type KpiKey = (typeof KPI_KEYS)[number];
export const KPI: Record<
  KpiKey,
  { label: MessageKey; color: string; fn: (t: TrackedTrip) => boolean }
> = {
  run: { label: 'track.kpi.run', color: '#2257C4', fn: (t) => t.trackingState === 'RUNNING' },
  done: { label: 'track.kpi.done', color: '#17733F', fn: (t) => t.trackingState === 'ARRIVED' },
  late: { label: 'track.kpi.late', color: '#8F5500', fn: (t) => t.trackingState === 'LATE' },
  alert: { label: 'track.kpi.alert', color: '#B3322A', fn: (t) => isAlert(t.trackingState) },
};

/** แท็บของรายการ (ต้นแบบ TB) */
export const TAB_KEYS = ['all', 'run', 'late', 'done'] as const;
export type TabKey = (typeof TAB_KEYS)[number];
export const TAB: Record<TabKey, { label: MessageKey; fn: (t: TrackedTrip) => boolean }> = {
  all: { label: 'track.tab.all', fn: () => true },
  run: { label: 'track.tab.run', fn: (t) => t.trackingState === 'RUNNING' },
  late: { label: 'track.tab.late', fn: (t) => t.trackingState === 'LATE' },
  done: { label: 'track.tab.done', fn: (t) => t.trackingState === 'ARRIVED' },
};

/** ที่มาพิกัด (ต้นแบบ srcOpts) */
export type SrcKey = 'all' | 'gps' | 'app';
const SRC_OF: Record<Exclude<SrcKey, 'all'>, string> = { gps: 'gps_provider', app: 'driver_app' };

export interface Filters {
  own: boolean;
  sub: boolean;
  src: SrcKey;
}

export const isSub = (t: TrackedTrip) => t.vehicle.ownership === 'SUBCONTRACT';

/** ต้นแบบ tripsVisible(): รถบริษัท/รถร่วม + ที่มาพิกัด */
export function visibleTrips(trips: readonly TrackedTrip[], f: Filters): TrackedTrip[] {
  return trips.filter(
    (t) => (isSub(t) ? f.sub : f.own) && (f.src === 'all' || t.position?.source === SRC_OF[f.src]),
  );
}

/** จุดส่ง (ต้นแบบนับ done/total ของจุดส่ง) */
export function dropProgress(t: TrackedTrip): { done: number; total: number } {
  const drops = t.stops.filter((s) => s.type === 'DELIVERY');
  const closed = drops.filter((s) => ['COMPLETED', 'FAILED', 'SKIPPED'].includes(s.status));
  return { done: closed.length, total: drops.length };
}

/** ต้นทาง → ปลายทาง (จุดแรก → จุดสุดท้าย) */
export function routeEnds(t: TrackedTrip): { a: string; b: string } {
  return { a: t.stops[0]?.name ?? '—', b: t.stops[t.stops.length - 1]?.name ?? '—' };
}

const pad = (n: number) => String(n).padStart(2, '0');
/** HH:MM เวลาไทย */
export function hhmm(iso: string | Date, seconds = false): string {
  const d = new Date(new Date(iso).getTime() + 7 * 3_600_000);
  return (
    `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}` +
    (seconds ? `:${pad(d.getUTCSeconds())}` : '')
  );
}

export type Tr = (key: MessageKey, params?: Record<string, string | number>) => string;

/** ต้นแบบ etaText(): ถึงแล้ว HH:MM / ล่าช้า N นาที / ถึงใน N นาที */
export function etaText(t: TrackedTrip, now: number, tr: Tr): string {
  if (t.trackingState === 'ARRIVED')
    return t.completedAt
      ? tr('track.eta.arrived', { time: hhmm(t.completedAt) })
      : tr('track.st.ARRIVED');
  if (t.trackingState === 'LATE' && t.lateMinutes !== null)
    return tr('track.eta.late', { n: t.lateMinutes });
  if (!t.etaAt) return tr('track.eta.none');
  return tr('track.eta.in', { n: Math.max(0, Math.round((Date.parse(t.etaAt) - now) / 60_000)) });
}

/** สี ETA (ต้นแบบ etaC) */
export function etaColor(t: TrackedTrip): string {
  if (t.trackingState === 'ARRIVED') return '#17733F';
  if (t.trackingState === 'LATE') return '#8F5500';
  if (isAlert(t.trackingState)) return '#B3322A';
  return '#101418';
}
export const etaIcon = (t: TrackedTrip) =>
  t.trackingState === 'ARRIVED' ? 'circle-check' : t.trackingState === 'LATE' ? 'clock' : 'timer';

/**
 * จุดที่ใช้วาดรถบนแผนที่: ตำแหน่งล่าสุด · ไม่มีตำแหน่ง = จุดแวะล่าสุดที่คนขับกดสถานะ (EXE-015 — ไม่แสดงเป็นรถวิ่ง)
 * ไม่มีทั้งคู่ = ไม่วาด
 */
export function markerPoint(
  t: TrackedTrip,
): { lng: number; lat: number; heading: number | null; live: boolean } | null {
  if (t.position)
    return { lng: t.position.lng, lat: t.position.lat, heading: t.position.heading, live: true };
  const touched = [...t.stops]
    .reverse()
    .find((s) => s.status !== 'PENDING' && s.lat !== null && s.lng !== null);
  return touched ? { lng: touched.lng!, lat: touched.lat!, heading: null, live: false } : null;
}

/** เส้นทางแผน: `plannedRoute` · ไม่มี = เส้นตรงระหว่างจุดที่มีพิกัด (EXE-014 — ติดป้าย "ไม่มีเส้นทางแผน") */
export function planLine(t: TrackedTrip): [number, number][] {
  if (t.plannedRoute) return t.plannedRoute.coordinates as [number, number][];
  return t.stops.filter((s) => s.lat !== null && s.lng !== null).map((s) => [s.lng!, s.lat!]);
}

export interface AlertItem {
  tripId: string;
  plate: string;
  state: TrackingState;
  msg: string;
}
const ALERT_ORDER: TrackingState[] = ['OFF_ROUTE', 'LONG_STOP', 'LATE'];
/** การแจ้งเตือนมุมซ้ายล่าง (ต้นแบบ t3Alerts — ไม่เกิน 3 รายการ ปิดแล้วไม่ขึ้นซ้ำ) */
export function alertsOf(
  trips: readonly TrackedTrip[],
  dismissed: ReadonlySet<string>,
  tr: Tr,
): AlertItem[] {
  return trips
    .filter((t) => ALERT_ORDER.includes(t.trackingState) && !dismissed.has(t.tripId))
    .sort((a, b) => ALERT_ORDER.indexOf(a.trackingState) - ALERT_ORDER.indexOf(b.trackingState))
    .slice(0, 3)
    .map((t) => ({
      tripId: t.tripId,
      plate: t.vehicle.plate ?? '—',
      state: t.trackingState,
      msg:
        t.trackingState === 'LATE'
          ? tr('track.alert.late', { n: t.lateMinutes ?? 0 })
          : t.trackingState === 'LONG_STOP'
            ? tr('track.alert.stop', { n: t.stoppedMinutes ?? 0 })
            : tr('track.alert.off', { km: (t.offRouteKm ?? 0).toFixed(1) }),
    }));
}

/** ตำแหน่ง ณ เวลา `at` จากเส้นวิ่งจริง (เรียงเวลา) — ประมาณเชิงเส้นระหว่างสองจุด (ย้อนดู — EXE-016 ใช้ตำแหน่งจริงเท่านั้น) */
export function pointAt(
  items: readonly TrackedPosition[],
  at: number,
): {
  lng: number;
  lat: number;
  heading: number | null;
  speedKmh: number | null;
  idx: number;
} | null {
  if (items.length === 0) return null;
  let i = 0;
  while (i < items.length - 1 && Date.parse(items[i + 1]!.occurredAt) <= at) i++;
  const a = items[i]!;
  const b = items[i + 1];
  const ta = Date.parse(a.occurredAt);
  if (!b || at <= ta)
    return { lng: a.lng, lat: a.lat, heading: a.heading, speedKmh: a.speedKmh, idx: i };
  const f = Math.min(1, (at - ta) / Math.max(1, Date.parse(b.occurredAt) - ta));
  return {
    lng: a.lng + (b.lng - a.lng) * f,
    lat: a.lat + (b.lat - a.lat) * f,
    heading: a.heading,
    speedKmh: a.speedKmh,
    idx: i,
  };
}
