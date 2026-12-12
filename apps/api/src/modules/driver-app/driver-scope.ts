import { Injectable } from '@nestjs/common';
import type { Prisma, TripStatus } from '@prisma/client';
import { Clock } from '../../common/clock';
import { ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { DbService } from '../../db/db.service';
import { encodeId } from '../../common/ids';
import { addDays, bangkokToday } from '../vehicle-documents/expiry';

/**
 * P2-ST2-T02 ขอบเขตข้อมูลของ scope `driver` (docs/01 §5.5 "สิทธิ์ที่ scope ให้" · docs/04 A3 role Driver)
 *
 * - principal ชนิด driver (`pt=driver`) แยกจากผู้ใช้/API key — AuthGuard บังคับให้ token แอปคนขับเรียกได้เฉพาะ route `@DriverApp()`
 *   และตั้ง `requestContext.driver` (P2-ST2-T01) · tenant มาจาก token + RLS (บริษัทอื่น = มองไม่เห็น = 404)
 * - ทุก route `/v1/driver/*` ที่อ่าน/เขียนข้อมูลเที่ยว **ต้องผ่าน `DriverScope`** เท่านั้น: เห็นเฉพาะเที่ยวที่ `driver_id` หรือ
 *   `relief_driver_id` (= secondaryDriverId ของ docs/04 D1) เป็นตัวเอง **และ** `trip_date` อยู่ในช่วง เมื่อวาน–พรุ่งนี้ (เวลาไทย)
 *   ไม่ผ่าน = 404 `not_found` เหมือนไม่มี (ไม่บอกว่าเป็นของคนขับอื่น)
 * - เที่ยวที่ยังไม่ถึงมือคนขับ (PLANNING ร่าง / OFFERED รอรถร่วมตอบ) ไม่นับ — [DECISION — lead 30 พ.ย. 2569, ย้อนได้]
 *   เห็นตั้งแต่ ASSIGNED (จัดรถแล้ว — เปลี่ยนรถได้ก่อนปล่อยรถ) จนจบ/ยกเลิก (แอปแสดงงานที่ถูกยกเลิก — spec/04 §9 ข้อ 8)
 */
export const DRIVER_VISIBLE_TRIP_STATUSES = [
  'ASSIGNED',
  'DISPATCHED',
  'IN_PROGRESS',
  'COMPLETED',
  'COSTED',
  'SETTLED',
  'CANCELLED',
] as const satisfies readonly TripStatus[];

/**
 * เที่ยวที่คนขับ**บันทึก**หน้างานได้ (ถึง/ออก/ปิดงาน/POD — P2D-ST2-T03): ปล่อยรถแล้วและยังไม่จบ
 * (ชุดเดียวกับที่ `StopEventsService` รับ event ตามปกติ — docs/01 §4.2 DISPATCHED → IN_PROGRESS) · เที่ยวที่จบ/ยกเลิกแล้ว
 * อ่านได้แต่เขียนไม่ได้ทางนี้ (event มาช้าจาก outbox ใช้ทาง batch ที่ติดธง late — T03 ตัดสิน)
 */
export const DRIVER_WRITABLE_TRIP_STATUSES = [
  'DISPATCHED',
  'IN_PROGRESS',
] as const satisfies readonly TripStatus[];

/**
 * อายุคิวที่ server นับทันที (เกิน = LATE `QUEUE_EXPIRED` — spec/12 §3 P2D-ST2-T03) — ค่าคงที่ ไม่ตาม `driverApp.offlineMaxHours`
 * ซึ่ง DR-22 ให้เป็นแถบเตือนในแอปเท่านั้น [OPEN — lead/PO: ให้ตามค่าตั้งหรือไม่]
 */
export const DRIVER_OFFLINE_MAX_HOURS = 72;
/** เวลาเครื่องล้ำหน้าเวลา server ได้ไม่เกินนี้ (เท่ากับที่ service ปลายทางตรวจ `future`) */
export const DRIVER_FUTURE_TOLERANCE_MS = 5 * 60_000;

export interface DriverScopeOpts {
  /** true = เฉพาะเที่ยวที่บันทึกหน้างานได้ (`DRIVER_WRITABLE_TRIP_STATUSES`) — นอกนั้น 404 เหมือนไม่มี */
  writable?: boolean;
}

/** วันที่คนขับเห็นได้ (±1 วันจากวันนี้ เวลาไทย) — เรียงจากเก่าไปใหม่ */
export function driverDays(now: Date): string[] {
  const today = bangkokToday(now);
  return [addDays(today, -1), today, addDays(today, 1)];
}

const dayDate = (d: string) => new Date(`${d}T00:00:00Z`);

/** where ของเที่ยวที่คนขับคนนี้เห็นได้ในวันที่ `days` (ต้องอยู่ใน `driverDays`) */
export function driverTripWhere(
  driverId: string,
  days: readonly string[],
  opts: DriverScopeOpts = {},
): Prisma.TripWhereInput {
  const sorted = [...days].sort();
  return {
    OR: [{ driverId }, { reliefDriverId: driverId }],
    tripDate: { gte: dayDate(sorted[0]!), lte: dayDate(sorted[sorted.length - 1]!) },
    status: {
      in: [...(opts.writable ? DRIVER_WRITABLE_TRIP_STATUSES : DRIVER_VISIBLE_TRIP_STATUSES)],
    },
  };
}

@Injectable()
export class DriverScope {
  constructor(
    private readonly db: DbService,
    private readonly clock: Clock,
  ) {}

  /** คนขับ + เครื่องของคำขอนี้ — เรียกนอก route `@DriverApp()` = 401 */
  who(): { id: string; deviceId: string } {
    const d = requestContext.get()?.driver;
    if (!d) throw new ProblemException('unauthorized');
    return d;
  }

  days(): string[] {
    return driverDays(this.clock.now());
  }

  /** where ของเที่ยวที่เห็นได้ (ทั้งช่วง ±1 วัน หรือเฉพาะ `days`) */
  tripWhere(
    days: readonly string[] = this.days(),
    opts: DriverScopeOpts = {},
  ): Prisma.TripWhereInput {
    return driverTripWhere(this.who().id, days, opts);
  }

  /** เที่ยวนี้อยู่ในขอบเขตของคนขับ — ไม่ใช่ = 404 */
  async requireTrip(
    tripId: string,
    opts: DriverScopeOpts = {},
  ): Promise<{ id: string; status: TripStatus }> {
    const t = await this.db.tx.trip.findFirst({
      where: { AND: [{ id: tripId }, this.tripWhere(this.days(), opts)] },
      select: { id: true, status: true },
    });
    if (!t) throw new ProblemException('not_found');
    return t;
  }

  /** จุดแวะนี้ (ที่ยังไม่ถูกถอด) อยู่ในเที่ยวของคนขับ — ไม่ใช่ = 404 (ใช้กับ `/driver/stops/{id}/*` — P2D-ST2-T03) */
  async requireStop(
    stopId: string,
    opts: DriverScopeOpts = {},
  ): Promise<{ id: string; tripId: string }> {
    const s = await this.db.tx.tripStop.findFirst({
      where: { id: stopId, removedAt: null, trip: this.tripWhere(this.days(), opts) },
      select: { id: true, tripId: true },
    });
    if (!s) throw new ProblemException('not_found');
    return s;
  }

  /**
   * P2D-ST2-T03 การมอบหมายของคนขับนี้ต่อเที่ยว (สำหรับรายการจากคิว) — `null` = ไม่เคยเป็นคนขับของเที่ยวนี้
   * · `removedAt` = เวลาที่ถูกเปลี่ยนออก (ปัจจุบันไม่ใช่คนขับหลัก/สำรองแล้ว แต่เคยเป็น) — `null` = ยังเป็นอยู่ / หาเวลาไม่ได้
   * "เคยเป็น" ดูจาก domain_event ของเที่ยว: `trip.assigned` / `trip.dispatched` / `trip.started` / `trip.completed` (snapshot = TripDto:
   * `driver.id`, `reliefDriver.id`) และ `trip.updated` (snapshot มีแค่ `driverId` — ใช้ยืนยันว่าเป็นคนขับหลักเท่านั้น)
   * [DECISION — lead 1 ธ.ค. 2569, ย้อนได้ · สิทธิ์ของคนขับที่ถูกเปลี่ยนออกเกิน docs/01 §5.5 → OPEN PO]
   */
  private async assignment(trip: {
    id: string;
    driverId: string | null;
    reliefDriverId: string | null;
  }): Promise<{ removedAt: Date | null } | null> {
    const me = this.who().id;
    if (trip.driverId === me || trip.reliefDriverId === me) return { removedAt: null };
    const enc = encodeId('driver', me);
    const rows = await this.db.tx.$queryRaw<{ at: Date; mine: boolean | null }[]>`
      SELECT occurred_at AS at,
             CASE WHEN type = 'trip.updated'
                  THEN CASE WHEN snapshot->>'driverId' = ${enc} THEN true ELSE NULL END
                  ELSE (coalesce(snapshot->'driver'->>'id', '') = ${enc}
                        OR coalesce(snapshot->'reliefDriver'->>'id', '') = ${enc}) END AS mine
        FROM domain_event
       WHERE entity_type = 'trip' AND local_id = ${trip.id}::uuid
         AND type IN ('trip.assigned', 'trip.dispatched', 'trip.started', 'trip.completed', 'trip.updated')
       ORDER BY occurred_at`;
    const lastMine = rows.map((r) => r.mine).lastIndexOf(true);
    if (lastMine < 0) return null;
    // ไม่ใช่คนขับปัจจุบันแล้ว: เวลาที่ถูกเปลี่ยน = event แรกที่ snapshot ไม่ใช่ตน หลัง event สุดท้ายที่เป็นตน ·
    // หาไม่เจอ → event แรกของเที่ยวหลังจากนั้น (ชนิดใดก็ได้) · ไม่มีเลย → ระวังไว้ก่อน: เวลาของ event สุดท้ายที่เป็นตน
    const after = rows.slice(lastMine + 1);
    const out = after.find((r) => r.mine === false) ?? after[0];
    return { removedAt: out?.at ?? rows[lastMine]!.at };
  }

  /**
   * P2D-ST2-T03 จุดแวะสำหรับ**บันทึก event จากแอป** (รวมจุดที่ถูกถอดแล้ว) — เที่ยวที่ตนเป็นหรือเคยเป็นคนขับหลัก/สำรอง ทุกสถานะที่เห็นได้
   * **ไม่จำกัดวัน** (DR-22: ออฟไลน์เกินกำหนด = เตือน ไม่ทิ้ง — รายการเก่าเกิน 72 ชม. รับเก็บพร้อมธง LATE `QUEUE_EXPIRED`)
   * · event ที่ค้างในคิวแล้วมาหลังเที่ยวจบ/ยกเลิก/จุดถูกถอด → `StopEventsService` รับเก็บ + ธง LATE (DRV-072/075)
   * · ไม่เคยเป็นของตน = 404 · `removedAt` = เวลาที่ถูกเปลี่ยนออก (event หลังจากนั้น = LATE `DRIVER_UNASSIGNED`)
   */
  async requireEventStop(stopId: string) {
    const s = await this.db.tx.tripStop.findFirst({
      where: { id: stopId, trip: { status: { in: [...DRIVER_VISIBLE_TRIP_STATUSES] } } },
      select: {
        id: true,
        tripId: true,
        type: true,
        removedAt: true,
        trip: { select: { id: true, driverId: true, reliefDriverId: true } },
        site: { select: { lat: true, lng: true, geofenceRadiusM: true } },
      },
    });
    if (!s) throw new ProblemException('not_found');
    const a = await this.assignment(s.trip);
    if (!a) throw new ProblemException('not_found');
    return { ...s, unassignedAt: a.removedAt };
  }

  /** P2D-ST2-T03 เที่ยวสำหรับรายการจากคิว (เลขไมล์ปิดเที่ยว) — กฎเดียวกับ `requireEventStop` */
  async requireEventTrip(tripId: string) {
    const t = await this.db.tx.trip.findFirst({
      where: { id: tripId, status: { in: [...DRIVER_VISIBLE_TRIP_STATUSES] } },
      select: { id: true, status: true, vehicleId: true, driverId: true, reliefDriverId: true },
    });
    if (!t) throw new ProblemException('not_found');
    const a = await this.assignment(t);
    if (!a) throw new ProblemException('not_found');
    return { ...t, unassignedAt: a.removedAt };
  }

  /**
   * เวลาเกิดที่ใช้ตัดสินมาช้า (DR-13: ค่าที่เก็บยังเป็น occurredAt เดิม): หัก `deviceClockOffsetMs` เมื่อ |offset| ≤ 72 ชม.
   * · offset เกินช่วง = เชื่อไม่ได้ → ไม่ใช้ + ธง CLOCK_SKEW
   */
  effectiveTime(
    occurredAt: string,
    offsetMs: number | null | undefined,
  ): { at: number; distrustClock: boolean } {
    const t = new Date(occurredAt).getTime();
    const limit = DRIVER_OFFLINE_MAX_HOURS * 3_600_000;
    if (offsetMs == null) return { at: t, distrustClock: false };
    if (Math.abs(offsetMs) > limit) return { at: t, distrustClock: true };
    return { at: t - offsetMs, distrustClock: false };
  }

  /**
   * review 12 ธ.ค. M-4 เวลาเกิดของรายการที่**ไม่มีธงเวลาเพี้ยน** (แจ้งปัญหา / ตรวจรถ / ค่าใช้จ่าย / เลขไมล์ปิดเที่ยว — ต่างจาก stop_event
   * ที่เก็บเวลาเครื่องเดิม + ธง CLOCK_SKEW ตาม DR-13): เวลาเครื่องอยู่ในอนาคต (เกิน 5 นาที) เพราะนาฬิกาเครื่องเดินเร็ว
   * และ offset ที่แอปวัดไว้ (เชื่อได้ — |offset| ≤ 72 ชม.) อธิบายได้ → ใช้ `occurredAt − offset` (เวลาตาม server) แทนการปฏิเสธ
   * · ไม่มี offset / เชื่อไม่ได้ / หักแล้วยังอยู่ในอนาคต = คืนเวลาเดิม (service ปลายทางปฏิเสธ `future` ตามเดิม — ไม่รับเวลาที่อธิบายไม่ได้)
   * · เวลาเครื่องไม่อยู่ในอนาคต = ใช้ตามที่ส่ง (พฤติกรรมเดิม) [DECISION — lead 12 ธ.ค. 2569, ย้อนได้ · spec/12 §3]
   */
  acceptedTime(
    occurredAt: string,
    offsetMs: number | null | undefined,
  ): { at: Date; adjusted: boolean } {
    const raw = new Date(occurredAt);
    const limit = this.clock.now().getTime() + DRIVER_FUTURE_TOLERANCE_MS;
    if (!(raw.getTime() > limit) || offsetMs == null) return { at: raw, adjusted: false };
    const eff = this.effectiveTime(occurredAt, offsetMs);
    if (eff.distrustClock || eff.at > limit) return { at: raw, adjusted: false };
    return { at: new Date(eff.at), adjusted: true };
  }

  /** ค้างในคิวเกิน 72 ชม. (DR-22) — เตือน ไม่ทิ้ง: ผู้เรียกติด LATE `QUEUE_EXPIRED` */
  isQueueExpired(at: number): boolean {
    return at < this.clock.now().getTime() - DRIVER_OFFLINE_MAX_HOURS * 3_600_000;
  }
}
