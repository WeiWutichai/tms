import { Injectable } from '@nestjs/common';
import { Prisma, type TripStatus } from '@prisma/client';
import { deriveTracking, TRACKING_RULES, type TrackPoint } from '@tms/domain';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Clock } from '../../common/clock';
import { encodeId, tryDecodeId } from '../../common/ids';
import { PROBLEMS, ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { flattenValidationErrors } from '../../common/validation';
import { DbService } from '../../db/db.service';
import { DriverScope } from '../driver-app/driver-scope';
import type { DriverSyncErrorDto } from '../driver-app/driver-sync.dto';
import { toDriverProblem } from '../driver-app/driver-session';
import { bangkokToday } from '../vehicle-documents/expiry';
import {
  DriverPositionDto,
  type DriverPositionBatchDto,
  type DriverPositionBatchResultDto,
  type DriverPositionResultDto,
  BOARD_MAX_TRIPS,
  TRAIL_PAGE_DEFAULT,
  type PlannedRouteDto,
  type TrackedPositionDto,
  type TrackedTripDto,
  type TrackingBoardDto,
  type TripPositionsDto,
  type DriverLocationStateDto,
  type DriverLocationStateResultDto,
} from './vehicle-tracking.dto';

/** เที่ยวที่แสดงบนหน้าติดตาม: ปล่อยรถแล้ว → จบงานวิ่ง (ไม่รวมร่าง/รอรถร่วมตอบ/ยกเลิก) */
const BOARD_STATUSES: TripStatus[] = [
  'DISPATCHED',
  'IN_PROGRESS',
  'COMPLETED',
  'COSTED',
  'SETTLED',
];
/** จบงานวิ่งแล้ว — รับจุดจากคิวที่เกิดก่อนเวลาจบ */
const FINISHED: TripStatus[] = ['COMPLETED', 'COSTED', 'SETTLED'];
/** เวลาอนาคตที่ยอมให้ (spec/04 §1 §4: occurredAt ≤ receivedAt + 5 นาที) — ใช้เป็นค่าเผื่อนาฬิกาเครื่องก่อนเวลาปล่อยรถด้วย */
const FUTURE_SKEW_MS = 5 * 60_000;

/** ปัญหาชั่วคราว — โยนต่อให้ทั้งคำขอล้ม (แอปส่งใหม่) ไม่ตอบ rejected */
const RETRYABLE = new Set(['concurrent_update', 'rate_limited', 'idempotency_in_progress']);

function errorOf(e: ProblemException): DriverSyncErrorDto {
  return {
    code: e.code,
    status: PROBLEMS[e.code].status,
    title: PROBLEMS[e.code].th,
    ...(e.errors?.length ? { errors: e.errors } : {}),
  };
}

const num = (v: Prisma.Decimal | number | null | undefined) =>
  v === null || v === undefined ? null : Number(v);
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/** GeoJSON LineString ที่ใช้ได้จาก `trip.planned_route` — รูปไม่ถูกต้อง = ไม่มี */
export function plannedRouteOf(v: unknown): PlannedRouteDto | null {
  if (!v || typeof v !== 'object') return null;
  const g = v as { type?: unknown; coordinates?: unknown; geometry?: unknown };
  if (g.type === 'Feature') return plannedRouteOf(g.geometry);
  if (g.type !== 'LineString' || !Array.isArray(g.coordinates)) return null;
  const coords = g.coordinates.filter(
    (c): c is [number, number] =>
      Array.isArray(c) && typeof c[0] === 'number' && typeof c[1] === 'number',
  );
  return coords.length >= 2
    ? { type: 'LineString', coordinates: coords.map(([x, y]) => [x, y]) }
    : null;
}

interface PosRow {
  trip_id: string;
  lat: number;
  lng: number;
  speed_kmh: number | null;
  heading: number | null;
  accuracy_m: number | null;
  occurred_at: Date;
  received_at: Date;
  source: string;
}
const posDto = (r: PosRow): TrackedPositionDto => ({
  lat: r.lat,
  lng: r.lng,
  speedKmh: r.speed_kmh,
  heading: r.heading,
  accuracyM: r.accuracy_m,
  occurredAt: r.occurred_at.toISOString(),
  receivedAt: r.received_at.toISOString(),
  source: r.source,
});
const POS_COLS = Prisma.sql`trip_id::text AS trip_id, lat::float8 AS lat, lng::float8 AS lng,
  speed_kmh::float8 AS speed_kmh, heading, accuracy_m, occurred_at, received_at, source`;

/** cursor ของเส้นวิ่งจริง = (occurredAt, id ของแถว) — ทึบสำหรับผู้เรียก */
function encodeTrailCursor(r: { occurred_at: Date; id: string }): string {
  return Buffer.from(JSON.stringify({ o: r.occurred_at.toISOString(), i: r.id })).toString(
    'base64url',
  );
}
function decodeTrailCursor(c: string): { o: Date; i: string } {
  try {
    const v = JSON.parse(Buffer.from(c, 'base64url').toString('utf8')) as {
      o?: unknown;
      i?: unknown;
    };
    if (
      typeof v.o !== 'string' ||
      Number.isNaN(Date.parse(v.o)) ||
      typeof v.i !== 'string' ||
      !/^\d{1,19}$/.test(v.i)
    )
      throw new Error();
    return { o: new Date(v.o), i: v.i };
  } catch {
    throw new ProblemException('validation_failed', undefined, [
      { field: 'cursor', code: 'invalid_cursor', message: 'cursor is invalid' },
    ]);
  }
}

type Tx = DbService['tx'];

const toPoint = (r: PosRow): TrackPoint => ({
  lat: r.lat,
  lng: r.lng,
  speedKmh: r.speed_kmh,
  accuracyM: r.accuracy_m,
  occurredAt: r.occurred_at,
});

/** จุดสำหรับคำนวณธงต่อเที่ยว: จุดในช่วงล่าสุด · ไม่มี = จุดล่าสุด (นอกช่วงก็ใช้ — สัญญาณขาด/ETA) */
function pointsByTrip(latest: PosRow[], recent: PosRow[]): Map<string, TrackPoint[]> {
  const out = new Map<string, TrackPoint[]>();
  for (const r of recent) {
    const arr = out.get(r.trip_id) ?? [];
    arr.push(toPoint(r));
    out.set(r.trip_id, arr);
  }
  for (const r of latest) if (!out.has(r.trip_id)) out.set(r.trip_id, [toPoint(r)]);
  return out;
}

interface StopRow {
  id: string;
  type: string;
  status: string;
  windowEnd: Date | null;
  plannedArrival: Date | null;
  arrivedAt: Date | null;
  legDistanceKm: Prisma.Decimal | null;
  site: { lat: Prisma.Decimal | null; lng: Prisma.Decimal | null; geofenceRadiusM: number };
}
const stopInput = (s: StopRow) => ({
  id: s.id,
  type: s.type,
  status: s.status,
  lat: num(s.site.lat),
  lng: num(s.site.lng),
  geofenceRadiusM: s.site.geofenceRadiusM,
  windowEnd: s.windowEnd,
  plannedArrival: s.plannedArrival,
  arrivedAt: s.arrivedAt,
  legDistanceKm: num(s.legDistanceKm),
});

/**
 * ตำแหน่งล่าสุดต่อเที่ยว — `LATERAL ... ORDER BY occurred_at DESC, id DESC LIMIT 1` ใช้ index
 * (tenant_id, trip_id, occurred_at, id) ถอยหลังแถวเดียวต่อเที่ยว (เดิม DISTINCT ON เรียงทุกจุดของทุกเที่ยว — review 5 ธ.ค.)
 */
function latestPositions(tx: Tx, tenantId: string, ids: string[]): Promise<PosRow[]> {
  return tx.$queryRaw<PosRow[]>`
    SELECT l.* FROM unnest(${ids}::uuid[]) AS t(id)
    CROSS JOIN LATERAL (
      SELECT ${POS_COLS} FROM vehicle_position p
       WHERE p.tenant_id = ${tenantId}::uuid AND p.trip_id = t.id
       ORDER BY p.occurred_at DESC, p.id DESC
       LIMIT 1) l`;
}

/** จุดในช่วง `windowMin` ล่าสุดของเที่ยวที่กำลังวิ่ง (ตรวจธงจอดนาน/ออกนอกเส้นทาง) */
function recentPositions(tx: Tx, tenantId: string, live: string[], since: Date): Promise<PosRow[]> {
  if (!live.length) return Promise.resolve([]);
  return tx.$queryRaw<PosRow[]>`
    SELECT ${POS_COLS} FROM vehicle_position
     WHERE tenant_id = ${tenantId}::uuid AND trip_id = ANY(${live}::uuid[]) AND occurred_at >= ${since}
     ORDER BY occurred_at DESC
     LIMIT 50000`;
}

/**
 * P2D-ST6-T04 (ส่วน server) + P2D-ST6-T05 หน้าติดตามรถ (spec/04 §1 EXE-A, §1.1 EXE-A2) — ตาราง `vehicle_position` (T-18)
 * - รับตำแหน่งจากแอปคนขับ (scope `driver`) เฉพาะเที่ยวของตนที่กำลังวิ่ง — ผลต่อจุด (207)
 * - อ่านกระดานติดตาม + เส้นวิ่งจริงต่อเที่ยว (scope `trips:read`, แพ็กเกจ `track`) — ไม่มีตำแหน่ง = สถานะล่าสุดจาก event
 */
@Injectable()
export class VehicleTrackingService {
  constructor(
    private readonly db: DbService,
    private readonly scope: DriverScope,
    private readonly clock: Clock,
  ) {}

  private async parse(raw: unknown, prefix: string): Promise<DriverPositionDto> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      throw new ProblemException('validation_failed', undefined, [
        { field: prefix, code: 'isObject', message: `${prefix} must be an object` },
      ]);
    const dto = plainToInstance(DriverPositionDto, raw as Record<string, unknown>, {
      enableImplicitConversion: false,
    });
    const errs = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });
    if (errs.length)
      throw new ProblemException(
        'validation_failed',
        undefined,
        flattenValidationErrors(errs).map((f) => ({ ...f, field: `${prefix}.${f.field}` })),
      );
    return dto;
  }

  /** `POST /v1/driver/positions` — ตรวจทีละจุด แล้วบันทึกจุดที่ผ่านในคำสั่งเดียว (ซ้ำ = duplicate) */
  async ingest(body: DriverPositionBatchDto): Promise<DriverPositionBatchResultDto> {
    const me = this.scope.who().id;
    const now = this.clock.now().getTime();
    const tx = this.db.tx;
    const results: DriverPositionResultDto[] = body.positions.map((_, index) => ({
      index,
      status: 'rejected',
      error: null,
    }));
    const reject = (i: number, e: unknown) => {
      const p = toDriverProblem(e);
      if (!(p instanceof ProblemException) || RETRYABLE.has(p.code)) throw p;
      results[i]!.error = errorOf(p);
    };

    const parsed: { i: number; dto: DriverPositionDto; tripId: string; at: Date }[] = [];
    for (const [i, raw] of body.positions.entries()) {
      try {
        const dto = await this.parse(raw, `positions.${i}`);
        const at = new Date(dto.occurredAt);
        if (at.getTime() > now + FUTURE_SKEW_MS)
          throw new ProblemException('validation_failed', undefined, [
            {
              field: `positions.${i}.occurredAt`,
              code: 'in_future',
              message: 'occurredAt must not be more than 5 minutes after server time',
            },
          ]);
        parsed.push({ i, dto, tripId: tryDecodeId('trip', dto.tripId)!, at });
      } catch (e) {
        reject(i, e);
      }
    }

    // เที่ยวของคนขับนี้ (คนขับหลัก/สำรองปัจจุบัน) — ไม่ใช่ของตน / บริษัทอื่น = 404 เหมือนไม่มี
    const ids = [...new Set(parsed.map((p) => p.tripId))];
    const trips = ids.length
      ? await tx.trip.findMany({
          where: { id: { in: ids }, OR: [{ driverId: me }, { reliefDriverId: me }] },
          select: {
            id: true,
            status: true,
            vehicleId: true,
            dispatchedAt: true,
            completedAt: true,
          },
        })
      : [];
    const byId = new Map(trips.map((t) => [t.id, t]));
    const ok: typeof parsed = [];
    for (const p of parsed) {
      const t = byId.get(p.tripId);
      try {
        if (!t || !t.vehicleId) throw new ProblemException('not_found');
        const ms = p.at.getTime();
        // เก็บเฉพาะช่วงที่มีงาน (DRV-242): ระหว่างวิ่ง หรือจุดจากคิวที่เกิดก่อนเที่ยวจบ — ก่อนปล่อยรถ/หลังจบ = ไม่รับ
        const live = t.status === 'IN_PROGRESS';
        const queued =
          FINISHED.includes(t.status) && !!t.completedAt && ms <= t.completedAt.getTime();
        if (!(live || queued) || (t.dispatchedAt && ms < t.dispatchedAt.getTime() - FUTURE_SKEW_MS))
          throw new ProblemException('trip_not_in_progress', undefined, undefined, {
            tripStatus: t.status,
          });
        ok.push(p);
      } catch (e) {
        reject(p.i, e);
      }
    }

    if (ok.length) {
      const tenantId = requestContext.require().tenantId!;
      const vehicleOf = (p: (typeof ok)[number]) => byId.get(p.tripId)!.vehicleId!;
      const rows = await tx.$queryRaw<{ v: string; o: Date }[]>`
        INSERT INTO vehicle_position
          (tenant_id, vehicle_id, trip_id, source, lat, lng, speed_kmh, heading, accuracy_m, occurred_at)
        SELECT ${tenantId}::uuid, x.v, x.t, 'driver_app', x.la, x.ln, x.sp, x.hd, x.ac, x.oc
          FROM unnest(
            ${ok.map(vehicleOf)}::uuid[],
            ${ok.map((p) => p.tripId)}::uuid[],
            ${ok.map((p) => p.dto.lat)}::numeric[],
            ${ok.map((p) => p.dto.lng)}::numeric[],
            ${ok.map((p) => p.dto.speedKmh ?? null)}::numeric[],
            ${ok.map((p) => p.dto.heading ?? null)}::int[],
            ${ok.map((p) => p.dto.accuracyM ?? null)}::int[],
            ${ok.map((p) => p.at)}::timestamptz[]
          ) AS x(v, t, la, ln, sp, hd, ac, oc)
        ON CONFLICT (tenant_id, vehicle_id, source, occurred_at) WHERE source = 'driver_app' DO NOTHING
        RETURNING vehicle_id::text AS v, occurred_at AS o`;
      const fresh = new Set(rows.map((r) => `${r.v}|${r.o.getTime()}`));
      for (const p of ok) {
        const k = `${vehicleOf(p)}|${p.at.getTime()}`;
        // จุดเดียวกันซ้ำในคำขอเดียว: ตัวแรก = applied ตัวถัดไป = duplicate
        results[p.i]!.status = fresh.delete(k) ? 'applied' : 'duplicate';
      }
    }
    const n = (s: string) => results.filter((r) => r.status === s).length;
    return { results, applied: n('applied'), duplicate: n('duplicate'), rejected: n('rejected') };
  }

  /**
   * `PUT /v1/driver/location-state` (DRV-243) — เก็บสถานะตำแหน่งล่าสุดของ**เครื่องนี้** (driver_device)
   * รายงานที่ `occurredAt` เก่ากว่า/เท่ากับค่าที่เก็บไม่ทับ (คิวส่งช้า) · อนาคตเกิน 5 นาที = 422
   */
  async reportLocationState(body: DriverLocationStateDto): Promise<DriverLocationStateResultDto> {
    const me = this.scope.who();
    const now = this.clock.now();
    const at = new Date(body.occurredAt);
    if (at.getTime() > now.getTime() + FUTURE_SKEW_MS)
      throw new ProblemException('validation_failed', undefined, [
        {
          field: 'occurredAt',
          code: 'in_future',
          message: 'occurredAt must not be more than 5 minutes after server time',
        },
      ]);
    const tx = this.db.tx;
    // เงื่อนไขอยู่ใน UPDATE เดียว (สองคำขอพร้อมกัน — ค่าที่ใหม่กว่าชนะ)
    const n = await tx.driverDevice.updateMany({
      where: {
        id: me.deviceId,
        driverId: me.id,
        OR: [{ locationStateAt: null }, { locationStateAt: { lt: at } }],
      },
      data: { locationState: body.state, locationStateAt: at, locationStateReceivedAt: now },
    });
    const d = await tx.driverDevice.findUnique({
      where: { id: me.deviceId },
      select: { locationState: true, locationStateAt: true },
    });
    if (!d?.locationState || !d.locationStateAt) throw new ProblemException('unauthorized');
    return {
      state: d.locationState,
      occurredAt: d.locationStateAt.toISOString(),
      applied: n.count === 1,
    };
  }

  /** สถานะตำแหน่งล่าสุดต่อคนขับ (เครื่องที่ยังไม่ถูกเพิกถอนและรายงานล่าสุด) */
  private async driverLocations(
    tx: Prisma.TransactionClient,
    driverIds: string[],
  ): Promise<Map<string, { state: DriverLocationStateResultDto['state']; at: Date }>> {
    const out = new Map<string, { state: DriverLocationStateResultDto['state']; at: Date }>();
    if (!driverIds.length) return out;
    const rows = await tx.driverDevice.findMany({
      where: {
        driverId: { in: driverIds },
        revokedAt: null,
        locationState: { not: null },
        locationStateAt: { not: null },
      },
      select: { driverId: true, locationState: true, locationStateAt: true },
      orderBy: { locationStateAt: 'desc' },
    });
    for (const r of rows)
      if (!out.has(r.driverId))
        out.set(r.driverId, { state: r.locationState!, at: r.locationStateAt! });
    return out;
  }

  /** `GET /v1/tracking/vehicles` — เที่ยวของวัน (+ ที่ยังวิ่งจากวันก่อน เมื่อดูวันนี้) พร้อมตำแหน่งล่าสุดและสถานะคำนวณ */
  async board(q: { date?: string; ownership?: 'OWN' | 'SUBCONTRACT' }): Promise<TrackingBoardDto> {
    const nowDate = this.clock.now();
    const today = bangkokToday(nowDate);
    const date = q.date ?? today;
    const day = new Date(`${date}T00:00:00Z`);
    const tx = this.db.tx;
    const own: Prisma.TripWhereInput | undefined =
      q.ownership === 'SUBCONTRACT'
        ? { OR: [{ carrierId: { not: null } }, { vehicle: { ownership: 'SUBCONTRACT' } }] }
        : q.ownership === 'OWN'
          ? {
              carrierId: null,
              OR: [{ vehicleId: null }, { vehicle: { ownership: 'OWN' } }],
            }
          : undefined;
    const trips = await tx.trip.findMany({
      where: {
        AND: [
          {
            OR: [
              { tripDate: day, status: { in: BOARD_STATUSES } },
              ...(date === today ? [{ status: 'IN_PROGRESS' as const }] : []),
            ],
          },
          ...(own ? [own] : []),
        ],
      },
      orderBy: [{ tripDate: 'asc' }, { tripNo: 'asc' }],
      take: BOARD_MAX_TRIPS + 1,
      select: {
        id: true,
        tripNo: true,
        tripDate: true,
        status: true,
        completedAt: true,
        plannedRoute: true,
        vehicleId: true,
        vehiclePlateSnapshot: true,
        vehicleTypeSnapshot: true,
        carrierId: true,
        carrierNameSnapshot: true,
        driverId: true,
        driverNameSnapshot: true,
        driverPhoneSnapshot: true,
        vehicleType: { select: { nameTh: true, capacityKg: true, vehicleClass: true } },
        vehicle: {
          select: {
            ownership: true,
            capacityKg: true,
            vehicleType: { select: { nameTh: true, capacityKg: true, vehicleClass: true } },
          },
        },
        stops: {
          where: { removedAt: null },
          orderBy: { sequence: 'asc' },
          select: {
            id: true,
            sequence: true,
            type: true,
            status: true,
            windowEnd: true,
            plannedArrival: true,
            arrivedAt: true,
            departedAt: true,
            legDistanceKm: true,
            site: { select: { name: true, lat: true, lng: true, geofenceRadiusM: true } },
          },
        },
        deliveryOrders: {
          where: { status: { not: 'CANCELLED' } },
          select: {
            weightKg: true,
            customer: { select: { legalName: true } },
            tripStop: { select: { sequence: true } },
          },
        },
      },
    });
    const truncated = trips.length > BOARD_MAX_TRIPS;
    if (truncated) trips.length = BOARD_MAX_TRIPS;
    const ids = trips.map((t) => t.id);
    const live = trips.filter((t) => t.status === 'IN_PROGRESS').map((t) => t.id);
    const since = new Date(nowDate.getTime() - TRACKING_RULES.windowMin * 60_000);
    const tenantId = requestContext.require().tenantId!;
    const [latest, recent, events] = ids.length
      ? await Promise.all([
          latestPositions(tx, tenantId, ids),
          recentPositions(tx, tenantId, live, since),
          tx.$queryRaw<{ trip_id: string; type: string; occurred_at: Date }[]>`
            SELECT DISTINCT ON (trip_id) trip_id::text AS trip_id, type::text AS type, occurred_at
              FROM stop_event WHERE trip_id = ANY(${ids}::uuid[])
             ORDER BY trip_id, occurred_at DESC, received_at DESC`,
        ])
      : [[], [], []];
    // DRV-243 ป้าย "คนขับปิดตำแหน่ง" — เฉพาะเที่ยวที่ยังไม่จบ
    const openDrivers = [
      ...new Set(
        trips.filter((t) => !FINISHED.includes(t.status) && t.driverId).map((t) => t.driverId!),
      ),
    ];
    const locs = await this.driverLocations(tx, openDrivers);
    const lastOf = new Map(latest.map((r) => [r.trip_id, r]));
    const eventOf = new Map(events.map((r) => [r.trip_id, r]));
    const pts = pointsByTrip(latest, recent);

    const items: TrackedTripDto[] = trips.map((t) => {
      const route = plannedRouteOf(t.plannedRoute);
      const last = lastOf.get(t.id);
      const r = deriveTracking({
        tripStatus: t.status,
        stops: t.stops.map(stopInput),
        points: pts.get(t.id) ?? [],
        plannedRoute: route?.coordinates ?? null,
        now: nowDate,
      });
      const customers: string[] = [];
      for (const d of [...t.deliveryOrders].sort(
        (a, b) => (a.tripStop?.sequence ?? 0) - (b.tripStop?.sequence ?? 0),
      ))
        if (!customers.includes(d.customer.legalName)) customers.push(d.customer.legalName);
      const weights = t.deliveryOrders.map((d) => num(d.weightKg));
      const vt = t.vehicle?.vehicleType ?? t.vehicleType;
      const ev = eventOf.get(t.id);
      return {
        tripId: encodeId('trip', t.id),
        tripNo: t.tripNo,
        tripDate: t.tripDate.toISOString().slice(0, 10),
        tripStatus: t.status,
        trackingState: r.state,
        flags: r.flags,
        vehicle: {
          id: t.vehicleId ? encodeId('vehicle', t.vehicleId) : null,
          plate: t.vehiclePlateSnapshot,
          typeName: t.vehicleTypeSnapshot ?? vt?.nameTh ?? null,
          ownership: t.carrierId ? 'SUBCONTRACT' : (t.vehicle?.ownership ?? null),
          vehicleClass: vt?.vehicleClass ?? null,
          capacityKg: num(t.vehicle?.capacityKg ?? vt?.capacityKg ?? null),
        },
        carrierName: t.carrierNameSnapshot,
        driver: {
          id: t.driverId ? encodeId('driver', t.driverId) : null,
          name: t.driverNameSnapshot,
          phone: t.driverPhoneSnapshot,
        },
        customers,
        weightKg: weights.some((w) => w !== null)
          ? Math.round(weights.reduce<number>((a, w) => a + (w ?? 0), 0) * 1000) / 1000
          : null,
        stops: t.stops.map((s) => ({
          id: encodeId('tripStop', s.id),
          sequence: s.sequence,
          type: s.type,
          name: s.site.name,
          status: s.status,
          lat: num(s.site.lat),
          lng: num(s.site.lng),
          windowEnd: iso(s.windowEnd),
          plannedArrival: iso(s.plannedArrival),
          arrivedAt: iso(s.arrivedAt),
          departedAt: iso(s.departedAt),
        })),
        nextStopId: r.nextStopId ? encodeId('tripStop', r.nextStopId) : null,
        etaAt: iso(r.etaAt),
        lateMinutes: r.lateMinutes,
        stoppedMinutes: r.stoppedMinutes,
        offRouteKm: r.offRouteKm,
        remainingKm: r.remainingKm,
        completedAt: iso(t.completedAt),
        position: last ? posDto(last) : null,
        lastEventType: ev?.type ?? null,
        lastEventAt: iso(ev?.occurred_at),
        plannedRoute: route,
        driverLocation: (() => {
          const l = t.driverId && !FINISHED.includes(t.status) ? locs.get(t.driverId) : undefined;
          return l ? { state: l.state, since: l.at.toISOString() } : null;
        })(),
      };
    });
    const n = (...s: string[]) => items.filter((x) => s.includes(x.trackingState)).length;
    return {
      date,
      generatedAt: nowDate.toISOString(),
      items,
      truncated,
      summary: {
        running: n('RUNNING'),
        arrived: n('ARRIVED'),
        late: n('LATE'),
        alert: n('OFF_ROUTE', 'LONG_STOP'),
        notStarted: n('NOT_STARTED'),
        total: items.length,
      },
    };
  }

  /**
   * `GET /v1/trips/{id}/positions` — เส้นวิ่งจริง (ตำแหน่งที่เก็บจริงเท่านั้น — EXE-016) · keyset (occurred_at, id)
   * `receivedAfter` = ดึงส่วนเพิ่มตามเวลาที่ server รับ (จุดจากคิวที่มาช้าก็ได้) — เทียบระดับมิลลิวินาที (ค่าที่ผู้เรียกเห็นใน JSON)
   */
  async trail(
    tripId: string,
    q: { limit?: number; cursor?: string; receivedAfter?: string },
  ): Promise<TripPositionsDto> {
    const tx = this.db.tx;
    const t = await tx.trip.findUnique({
      where: { id: tripId },
      select: { id: true, plannedRoute: true },
    });
    if (!t) throw new ProblemException('not_found');
    const limit = q.limit ?? TRAIL_PAGE_DEFAULT;
    const cur = q.cursor ? decodeTrailCursor(q.cursor) : null;
    const tenantId = requestContext.require().tenantId!;
    const rows = await tx.$queryRaw<(PosRow & { id: string })[]>`
      SELECT ${POS_COLS}, id::text AS id FROM vehicle_position
       WHERE tenant_id = ${tenantId}::uuid AND trip_id = ${tripId}::uuid
         ${cur ? Prisma.sql`AND (occurred_at, id) > (${cur.o}, ${cur.i}::bigint)` : Prisma.empty}
         ${q.receivedAfter ? Prisma.sql`AND date_trunc('milliseconds', received_at) > ${new Date(q.receivedAfter)}` : Prisma.empty}
       ORDER BY occurred_at, id
       LIMIT ${limit + 1}`;
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      tripId: encodeId('trip', t.id),
      plannedRoute: plannedRouteOf(t.plannedRoute),
      data: page.map(posDto),
      nextCursor: hasMore && last ? encodeTrailCursor(last) : null,
      hasMore,
    };
  }

  /**
   * badge เมนู "ติดตามรถ" (= summary.late + summary.alert ของกระดานวันนี้) แบบเบา: เฉพาะเที่ยว `IN_PROGRESS`
   * (สถานะล่าช้า/จอดนาน/ออกนอกเส้นทางเกิดได้เฉพาะเที่ยวที่วิ่งอยู่) อ่านเฉพาะจุดแวะ + ตำแหน่ง ไม่โหลด DO/ลูกค้า/event
   * + cache ต่อบริษัท 30 วิ (badge ดึงทุก 60 วิต่อผู้ใช้)
   */
  async alertCount(): Promise<number> {
    const tenantId = requestContext.require().tenantId!;
    const now = this.clock.now();
    const hit = this.badgeCache.get(tenantId);
    if (hit && now.getTime() - hit.at < 30_000) return hit.n;
    const tx = this.db.tx;
    const trips = await tx.trip.findMany({
      where: { status: 'IN_PROGRESS' },
      take: BOARD_MAX_TRIPS,
      select: {
        id: true,
        status: true,
        plannedRoute: true,
        stops: {
          where: { removedAt: null },
          orderBy: { sequence: 'asc' },
          select: {
            id: true,
            type: true,
            status: true,
            windowEnd: true,
            plannedArrival: true,
            arrivedAt: true,
            legDistanceKm: true,
            site: { select: { lat: true, lng: true, geofenceRadiusM: true } },
          },
        },
      },
    });
    const ids = trips.map((t) => t.id);
    const since = new Date(now.getTime() - TRACKING_RULES.windowMin * 60_000);
    const [latest, recent] = ids.length
      ? await Promise.all([
          latestPositions(tx, tenantId, ids),
          recentPositions(tx, tenantId, ids, since),
        ])
      : [[], []];
    const pts = pointsByTrip(latest, recent);
    let n = 0;
    for (const t of trips) {
      const r = deriveTracking({
        tripStatus: t.status,
        stops: t.stops.map(stopInput),
        points: pts.get(t.id) ?? [],
        plannedRoute: plannedRouteOf(t.plannedRoute)?.coordinates ?? null,
        now,
      });
      if (['LATE', 'OFF_ROUTE', 'LONG_STOP'].includes(r.state)) n++;
    }
    this.badgeCache.set(tenantId, { at: now.getTime(), n });
    return n;
  }
  private readonly badgeCache = new Map<string, { at: number; n: number }>();
}
