import { Injectable } from '@nestjs/common';
import type { Prisma, TripStatus } from '@prisma/client';
import { Clock } from '../../common/clock';
import { ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { DbService } from '../../db/db.service';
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

/** วันที่คนขับเห็นได้ (±1 วันจากวันนี้ เวลาไทย) — เรียงจากเก่าไปใหม่ */
export function driverDays(now: Date): string[] {
  const today = bangkokToday(now);
  return [addDays(today, -1), today, addDays(today, 1)];
}

const dayDate = (d: string) => new Date(`${d}T00:00:00Z`);

/** where ของเที่ยวที่คนขับคนนี้เห็นได้ในวันที่ `days` (ต้องอยู่ใน `driverDays`) */
export function driverTripWhere(driverId: string, days: readonly string[]): Prisma.TripWhereInput {
  const sorted = [...days].sort();
  return {
    OR: [{ driverId }, { reliefDriverId: driverId }],
    tripDate: { gte: dayDate(sorted[0]!), lte: dayDate(sorted[sorted.length - 1]!) },
    status: { in: [...DRIVER_VISIBLE_TRIP_STATUSES] },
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
  tripWhere(days: readonly string[] = this.days()): Prisma.TripWhereInput {
    return driverTripWhere(this.who().id, days);
  }

  /** เที่ยวนี้อยู่ในขอบเขตของคนขับ — ไม่ใช่ = 404 */
  async requireTrip(tripId: string): Promise<{ id: string; status: TripStatus }> {
    const t = await this.db.tx.trip.findFirst({
      where: { AND: [{ id: tripId }, this.tripWhere()] },
      select: { id: true, status: true },
    });
    if (!t) throw new ProblemException('not_found');
    return t;
  }

  /** จุดแวะนี้ (ที่ยังไม่ถูกถอด) อยู่ในเที่ยวของคนขับ — ไม่ใช่ = 404 (ใช้กับ `/driver/stops/{id}/*` — P2D-ST2-T03) */
  async requireStop(stopId: string): Promise<{ id: string; tripId: string }> {
    const s = await this.db.tx.tripStop.findFirst({
      where: { id: stopId, removedAt: null, trip: this.tripWhere() },
      select: { id: true, tripId: true },
    });
    if (!s) throw new ProblemException('not_found');
    return s;
  }
}
