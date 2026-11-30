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

/** DR-22 ระยะทำงานออฟไลน์ (`driverApp.offlineMaxHours` ค่าเริ่ม 72 — ค่าตั้งต่อบริษัทใน P2D-ST2-T05) */
export const DRIVER_OFFLINE_MAX_HOURS = 72;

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
   * P2D-ST2-T03 ช่วงเวลาที่รับรายการจาก**คิวออฟไลน์** (DR-22 `driverApp.offlineMaxHours = 72` — ค่าตั้งต่อบริษัทมาใน P2D-ST2-T05)
   * · `from` = เวลาเกิดเก่าสุดที่รับ · `days` = วันของเที่ยวที่รับได้: วันก่อนหน้าวันของ `from` (เที่ยวข้ามเที่ยงคืน) ถึงพรุ่งนี้ (เวลาไทย)
   * [DECISION — lead 30 พ.ย. 2569 ตาม DR-22]
   */
  queueWindow(): { from: Date; days: string[] } {
    const now = this.clock.now();
    const from = new Date(now.getTime() - DRIVER_OFFLINE_MAX_HOURS * 3_600_000);
    const first = addDays(bangkokToday(from), -1);
    const last = addDays(bangkokToday(now), 1);
    const days: string[] = [];
    for (let d = first; d <= last; d = addDays(d, 1)) days.push(d);
    return { from, days };
  }

  /**
   * เที่ยวที่**เคย**ถูกจัดให้คนขับนี้เป็นคนขับหลัก/สำรอง (domain_event `trip.assigned`/`trip.dispatched` ที่ snapshot (TripDto)
   * `driver.id` / `reliefDriver.id` = ตน) — ถูกเปลี่ยนคนขับหลังทำงานออฟไลน์ไปแล้ว event ที่ค้างในคิวยังต้องเข้า
   */
  private async formerTripIds(tripIds: string[]): Promise<Set<string>> {
    if (!tripIds.length) return new Set();
    const rows = await this.db.tx.domainEvent.findMany({
      where: {
        entityType: 'trip',
        localId: { in: tripIds },
        type: { in: ['trip.assigned', 'trip.dispatched'] },
        OR: [
          { snapshot: { path: ['driver', 'id'], equals: encodeId('driver', this.who().id) } },
          {
            snapshot: { path: ['reliefDriver', 'id'], equals: encodeId('driver', this.who().id) },
          },
        ],
      },
      select: { localId: true },
    });
    return new Set(rows.map((r) => r.localId));
  }

  /**
   * P2D-ST2-T03 จุดแวะสำหรับ**บันทึก event จากแอป** (รวมจุดที่ถูกถอดแล้ว) — เที่ยวของตน (ปัจจุบัน/เคยเป็น) ทุกสถานะที่เห็นได้
   * ภายในช่วงคิวออฟไลน์ (`queueWindow`) — event ที่ค้างในคิวแล้วมาหลังเที่ยวจบ/ยกเลิก/จุดถูกถอด ต้อง**รับเก็บ + ธง LATE**
   * (spec/04 DRV-072/075 · ST4-T02) — `StopEventsService` ตัดสินว่ารับ/ติดธง/ปฏิเสธ (ยังไม่ปล่อยรถ = 409) ตามกฎเดิม
   * · ของตนแต่วันของเที่ยวเลยช่วง = 422 `driver_event_expired` · ไม่ใช่ของตน = 404
   */
  async requireEventStop(stopId: string) {
    const select = {
      id: true,
      tripId: true,
      type: true,
      removedAt: true,
      trip: { select: { tripDate: true, driverId: true, reliefDriverId: true, status: true } },
      site: { select: { lat: true, lng: true, geofenceRadiusM: true } },
    } as const;
    const s = await this.db.tx.tripStop.findFirst({
      where: { id: stopId, trip: { status: { in: [...DRIVER_VISIBLE_TRIP_STATUSES] } } },
      select,
    });
    if (!s) throw new ProblemException('not_found');
    const me = this.who().id;
    const own =
      s.trip.driverId === me ||
      s.trip.reliefDriverId === me ||
      (await this.formerTripIds([s.tripId])).has(s.tripId);
    if (!own) throw new ProblemException('not_found');
    const day = s.trip.tripDate.toISOString().slice(0, 10);
    if (!this.queueWindow().days.includes(day)) throw driverEventExpired();
    return s;
  }

  /** P2D-ST2-T03 เที่ยวสำหรับรายการจากคิว (เลขไมล์ปิดเที่ยว) — กฎเดียวกับ `requireEventStop` */
  async requireEventTrip(tripId: string) {
    const t = await this.db.tx.trip.findFirst({
      where: { id: tripId, status: { in: [...DRIVER_VISIBLE_TRIP_STATUSES] } },
      select: {
        id: true,
        status: true,
        vehicleId: true,
        tripDate: true,
        driverId: true,
        reliefDriverId: true,
      },
    });
    if (!t) throw new ProblemException('not_found');
    const me = this.who().id;
    const own =
      t.driverId === me || t.reliefDriverId === me || (await this.formerTripIds([t.id])).has(t.id);
    if (!own) throw new ProblemException('not_found');
    if (!this.queueWindow().days.includes(t.tripDate.toISOString().slice(0, 10)))
      throw driverEventExpired();
    return t;
  }

  /**
   * เวลาเกิดของรายการต้องอยู่ในช่วงคิวออฟไลน์ (72 ชม.) — ใช้เวลาเครื่องที่หัก `deviceClockOffsetMs` แล้ว (นาฬิกาเครื่องเพี้ยนไม่ทำให้
   * งานจริงหาย · ค่าที่เก็บยังเป็น `occurredAt` เดิมตาม DR-13) · เก่าเกิน = 422 `driver_event_expired`
   */
  assertInQueueWindow(occurredAt: string, deviceClockOffsetMs: number | null | undefined): void {
    const t = new Date(occurredAt).getTime() - (deviceClockOffsetMs ?? 0);
    if (t < this.queueWindow().from.getTime()) throw driverEventExpired();
  }
}

/** รายการจากคิวเก่าเกินช่วงที่รับ (DR-22) — ไม่ใช่ not_found: แอปแจ้งคนขับให้ติดต่อฝ่ายจัดรถ */
export const driverEventExpired = () =>
  new ProblemException('driver_event_expired', undefined, undefined, {
    maxHours: DRIVER_OFFLINE_MAX_HOURS,
  });
