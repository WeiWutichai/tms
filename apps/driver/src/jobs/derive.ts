import type { BadgeKey } from '../components/StatusBadge';
import type {
  DriverBatchEvent,
  DriverToday,
  DriverTodayStop,
  DriverTodayTrip,
  StopEventType,
  StopOutcome,
} from '../api/types';

/**
 * สถานะงานที่แอปแสดงใน M2/M3 = สถานะจาก `GET /v1/driver/today` (cache) ทับด้วย event ที่บันทึกในเครื่อง (outbox — optimistic, docs/04 E2.2
 * "อัปเดต UI/local DB ทันที") — ปุ่มทุกปุ่มจึงไปขั้นถัดไปได้ทันทีแม้ออฟไลน์ และไม่ย้อนเมื่อ /today ยังไม่ทันเห็น event
 *
 * ขั้นของจุด: waiting (รอ) → enRoute (DEPART "ออกเดินทางไปจุดนี้") → arrived (ARRIVE) → done (LOADED / COMPLETE / FAIL หรือ server ปิดแล้ว)
 * /today ไม่บอกว่าออกเดินทางไปจุดไหนแล้ว (stop.status ไม่มี "กำลังไป") — ใช้ DEPART ในเครื่อง · เที่ยว IN_PROGRESS ที่จุดแรกยังรอ = กำลังไปจุดแรก
 * (server เปลี่ยนเป็น IN_PROGRESS เมื่อมี event แรก) · จุดถัดไปหลังจากนั้นไม่มีข้อมูลบน server → แสดง "ออกเดินทาง" อีกครั้ง
 * (DEPART ซ้ำ server รับเป็น event เพิ่ม ไม่เปลี่ยนสถานะ) — [DECISION — lead 1 ธ.ค. 2569, ย้อนได้] spec/12 §3 P2D-ST3-T03
 */
export type StopPhase = 'waiting' | 'enRoute' | 'arrived' | 'done';
export type StopResult = 'loaded' | 'delivered' | 'partial' | 'failed' | 'skipped';

/** event ในเครื่องที่ยังมีผล (ไม่นับรายการที่ server ปฏิเสธ / ส่งไม่ได้ถาวร) */
export interface LocalEvent {
  tripStopId: string;
  type: StopEventType;
  outcome?: StopOutcome | null;
  occurredAt: string;
  /** NOTE ของ M14: เริ่มลงของ / ลงของเสร็จ (DR-15) */
  marker?: 'WORK_START' | 'WORK_FINISH' | null;
  /** LOADED ของ M12: จำนวนที่ขึ้นรถจริง (ค่าตั้งต้นของ POD — DRV-153) */
  lines?: { doLineId: string; qtyLoaded: string }[];
}

export interface StopView {
  stop: DriverTodayStop;
  index: number;
  phase: StopPhase;
  result: StopResult | null;
  /** ป้ายลำดับ: ต้นทาง (จุดรับ) / ปลายทาง n (จุดส่งลำดับที่ n) */
  label: { kind: 'pickup' | 'delivery'; n: number };
  badge: BadgeKey;
}

export type TripPhase = 'assigned' | 'waitStart' | 'active' | 'done' | 'cancelled';

export interface TripView {
  trip: DriverTodayTrip;
  stops: StopView[];
  /** จุดปัจจุบัน (จุดแรกที่ยังไม่จบ) — -1 = ทุกจุดจบแล้ว */
  cur: number;
  phase: TripPhase;
  badge: BadgeKey;
  /** เลขที่แสดงบนการ์ด/แถบหัว: เลข DO แรก (+N ใบ) — ไม่มี DO = เลขเที่ยว */
  no: string;
  customer: string;
  from: string;
  to: string;
  /** เวลานัด HH:MM (เวลาเครื่อง = เวลาไทย) */
  time: string | null;
  deliveries: number;
  weightKg: number | null;
}

const STATUS_RANK: Record<DriverTodayStop['status'], number> = {
  PENDING: 0,
  ARRIVED: 2,
  COMPLETED: 3,
  FAILED: 3,
  SKIPPED: 3,
};
const EVENT_RANK: Partial<Record<StopEventType, number>> = {
  DEPART: 1,
  ARRIVE: 2,
  LOADED: 3,
  COMPLETE: 3,
  FAIL: 3,
};
const PHASES: StopPhase[] = ['waiting', 'enRoute', 'arrived', 'done'];
const CLOSED = new Set(['COMPLETED', 'COSTED', 'SETTLED']);

function outcomeResult(o: StopOutcome | null | undefined): StopResult {
  if (o === 'PARTIAL') return 'partial';
  if (o === 'FAILED' || o === 'UNDELIVERED_RETAIN') return 'failed';
  return 'delivered';
}

function serverResult(s: DriverTodayStop): StopResult | null {
  if (s.status === 'SKIPPED') return 'skipped';
  if (s.status === 'FAILED') return 'failed';
  if (s.status !== 'COMPLETED') return null;
  if (s.type === 'PICKUP') return s.outcome === 'FAILED' ? 'failed' : 'loaded';
  return outcomeResult(s.outcome as StopOutcome | null);
}

function localResult(s: DriverTodayStop, e: LocalEvent): StopResult {
  if (e.type === 'FAIL') return 'failed';
  if (e.type === 'LOADED') return 'loaded';
  if (s.type === 'PICKUP') return e.outcome === 'PARTIAL' ? 'partial' : outcomeResult(e.outcome);
  return outcomeResult(e.outcome);
}

const RESULT_BADGE: Record<StopResult, BadgeKey> = {
  loaded: 'loaded',
  delivered: 'sent',
  partial: 'partial',
  failed: 'failed',
  skipped: 'skipped',
};

function hhmm(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function deriveTrip(trip: DriverTodayTrip, events: readonly LocalEvent[]): TripView {
  const byStop = new Map<string, LocalEvent[]>();
  for (const e of events) {
    const l = byStop.get(e.tripStopId);
    if (l) l.push(e);
    else byStop.set(e.tripStopId, [e]);
  }
  const sorted = [...trip.stops].sort((a, b) => a.sequence - b.sequence);
  let pickups = 0;
  let deliveries = 0;
  const stops: StopView[] = sorted.map((stop, index) => {
    let rank = STATUS_RANK[stop.status];
    let result = serverResult(stop);
    for (const e of byStop.get(stop.id) ?? []) {
      const r = EVENT_RANK[e.type];
      if (r === undefined || r < rank) continue;
      if (r === 3 && rank < 3) result = localResult(stop, e);
      rank = Math.max(rank, r);
    }
    const label =
      stop.type === 'PICKUP'
        ? { kind: 'pickup' as const, n: ++pickups }
        : { kind: 'delivery' as const, n: ++deliveries };
    const phase = PHASES[rank]!;
    return {
      stop,
      index,
      phase,
      result: phase === 'done' ? (result ?? 'delivered') : null,
      label,
      badge: 'waiting',
    };
  });
  let cur = stops.findIndex((s) => s.phase !== 'done');
  // เที่ยวเริ่มแล้วบน server (IN_PROGRESS) แต่เครื่องนี้ไม่มี DEPART (ติดตั้งใหม่ / อีกเครื่อง) → กำลังไปจุดแรก
  if (cur === 0 && stops[0]!.phase === 'waiting' && trip.status === 'IN_PROGRESS')
    stops[0]!.phase = 'enRoute';
  for (const s of stops) {
    s.badge =
      s.phase === 'done'
        ? RESULT_BADGE[s.result!]
        : s.phase === 'arrived'
          ? 'arrived'
          : s.phase === 'enRoute'
            ? 'enRoute'
            : 'waiting';
  }
  if (trip.status === 'CANCELLED') cur = -1;

  const started = trip.status === 'IN_PROGRESS' || stops.some((s) => s.phase !== 'waiting');
  const phase: TripPhase =
    trip.status === 'CANCELLED'
      ? 'cancelled'
      : CLOSED.has(trip.status) || (stops.length > 0 && cur === -1)
        ? 'done'
        : trip.status === 'ASSIGNED'
          ? 'assigned'
          : started
            ? 'active'
            : 'waitStart';
  const badge: BadgeKey =
    phase === 'cancelled'
      ? 'cancelled'
      : phase === 'done'
        ? 'sent'
        : phase === 'active'
          ? stops[cur]?.phase === 'arrived'
            ? 'arrived'
            : 'enRoute'
          : 'waitStart';

  const dos = new Map<string, DriverTodayStop['deliveryOrders'][number]>();
  for (const s of sorted) for (const d of s.deliveryOrders) if (!dos.has(d.id)) dos.set(d.id, d);
  const doList = [...dos.values()];
  const firstNo = doList.find((d) => d.doNo)?.doNo ?? null;
  const no = firstNo
    ? doList.length > 1
      ? `${firstNo} +${doList.length - 1}`
      : firstNo
    : (trip.tripNo ?? '—');
  const customer = [...new Set(doList.map((d) => d.customerName))].join(', ');
  const place = (s: DriverTodayStop | undefined) =>
    s ? s.site.address?.province?.trim() || s.site.name : '';
  const weights = doList.map((d) => (d.weightKg === null ? NaN : Number(d.weightKg)));
  const weightKg = weights.some(Number.isFinite)
    ? weights.filter(Number.isFinite).reduce((a, b) => a + b, 0)
    : null;
  return {
    trip,
    stops,
    cur,
    phase,
    badge,
    no,
    customer,
    from: place(sorted[0]),
    to: place(sorted[sorted.length - 1]),
    time: hhmm(trip.plannedStartAt ?? sorted[0]?.windowStart ?? sorted[0]?.plannedArrival),
    deliveries,
    weightKg,
  };
}

/** event ในเครื่อง (outbox) ที่ใช้ทับสถานะ — ข้ามรายการที่ server ปฏิเสธ/ส่งไม่ได้ถาวร */
export function localEvents(
  items: readonly { kind: string; state: string; resultStatus: string | null; body: unknown }[],
): LocalEvent[] {
  const out: LocalEvent[] = [];
  for (const it of items) {
    if (it.kind !== 'event' || it.state === 'failed' || it.resultStatus === 'rejected') continue;
    const b = it.body as DriverBatchEvent;
    out.push({
      tripStopId: b.tripStopId,
      type: b.type,
      outcome: b.outcome ?? null,
      occurredAt: b.occurredAt,
      ...(b.payload?.marker ? { marker: b.payload.marker } : {}),
      ...(b.payload?.lines ? { lines: b.payload.lines } : {}),
    });
  }
  return out;
}

/** เลขไมล์ปิดเที่ยวที่บันทึกในเครื่อง (outbox `odometerReading` — M16) · ข้ามรายการที่ server ปฏิเสธ */
export function localOdometers(
  items: readonly { kind: string; state: string; resultStatus: string | null; body: unknown }[],
): { tripId: string; readingKm: number; occurredAt: string }[] {
  return items
    .filter(
      (it) =>
        it.kind === 'odometerReading' && it.state !== 'failed' && it.resultStatus !== 'rejected',
    )
    .map((it) => {
      const b = it.body as { tripId: string; readingKm: number; occurredAt: string };
      return { tripId: b.tripId, readingKm: b.readingKm, occurredAt: b.occurredAt };
    });
}

/** อันดับบนจอ M2 (ต้นแบบ `rank`): กำลังทำ → รอเริ่ม → จบแล้ว → ยกเลิก · ในกลุ่มเรียงตามเวลานัด */
const PHASE_RANK: Record<TripPhase, number> = {
  active: 0,
  waitStart: 1,
  assigned: 1,
  done: 2,
  cancelled: 3,
};

/**
 * การ์ดใน M2: เที่ยวของวันนี้ + เที่ยวเมื่อวานที่ยังไม่จบ (ทำข้ามเที่ยงคืน) · งานพรุ่งนี้ไม่แสดง (ต้นแบบมีแค่ "งานวันนี้")
 * งานที่ยกเลิกแสดงจนกว่าคนขับกดรับทราบ (spec/04 §9 ข้อ 8)
 */
export function homeTrips(
  data: DriverToday,
  events: readonly LocalEvent[],
  ackedCancelled: ReadonlySet<string>,
): TripView[] {
  const list = data.trips
    .filter((t) => t.tripDate === data.today || t.tripDate < data.today)
    .map((t) => deriveTrip(t, events))
    .filter((v) => {
      if (v.phase === 'cancelled') return !ackedCancelled.has(v.trip.id);
      if (v.trip.tripDate < data.today) return v.phase !== 'done';
      return true;
    });
  const key = (v: TripView) => v.trip.plannedStartAt ?? v.stops[0]?.stop.plannedArrival ?? '';
  return list.sort(
    (a, b) => PHASE_RANK[a.phase] - PHASE_RANK[b.phase] || key(a).localeCompare(key(b)),
  );
}

/** มีงานที่ยังต้องทำ (S2 แสดงเมื่อปิด GPS ขณะมีงาน — DRV-251) */
export function hasOpenJob(trips: readonly TripView[]): boolean {
  return trips.some(
    (v) => v.phase === 'active' || v.phase === 'waitStart' || v.phase === 'assigned',
  );
}

/** ลายเซ็นของข้อมูลแผนที่คนขับต้องรู้ — เปลี่ยน = ฝ่ายจัดรถแก้งาน (DRV-070) */
export function planSignature(t: DriverTodayTrip): string {
  return JSON.stringify([
    t.plannedStartAt,
    t.vehicle?.id ?? null,
    [...t.stops]
      .sort((a, b) => a.sequence - b.sequence)
      .map((s) => [
        s.id,
        s.type,
        s.site.id,
        s.site.address,
        s.site.lat,
        s.site.lng,
        s.site.contact,
        s.site.notes,
        s.windowStart,
        s.windowEnd,
        s.plannedArrival,
        s.deliveryOrders.map((d) => [d.id, d.lines.map((l) => [l.id, l.qtyPlanned, l.unit])]),
      ]),
  ]);
}
