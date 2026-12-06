import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { AuditService } from '../../audit/audit.service';
import { Clock } from '../../common/clock';
import { encodeId } from '../../common/ids';
import { ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { DbService } from '../../db/db.service';
import type { PodFieldDto } from '../pod/pod-checklist.dto';
import { PodChecklistService } from '../pod/pod-checklist.service';
import { cleanLine } from '../master/master-kit';
import { driverAppConfig } from './driver-app-settings';
import type { SiteAddressDto } from '../sites/site.dto';
import { TripService, type TripWarning } from '../trips/trip.service';
import { bangkokToday } from '../vehicle-documents/expiry';
import { DriverOpsService } from './driver-ops.service';
import { DriverScope } from './driver-scope';
import type {
  DriverTodayDeliveryOrderDto,
  DriverTodayDto,
  DriverTodayPodRequirementsDto,
  DriverTodayOdometerDto,
  DriverTodayReasonDto,
  DriverTodayStopDto,
  DriverTodayStopReasonDto,
  DriverTodayTripDto,
  DriverTodayVehicleDto,
  DriverVehicleChangeResultDto,
  DriverVehicleChangeTripDto,
} from './driver-today.dto';

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
/** Decimal → "120" / "12.5" (ตัดศูนย์ท้าย) */
const num = (d: Prisma.Decimal | null | undefined) =>
  d === null || d === undefined ? null : d.toFixed(3).replace(/\.?0+$/, '') || '0';
const tank = (l: number | null | undefined) => (l === null || l === undefined ? null : String(l));
const field422 = (field: string, code: string, message: string) =>
  new ProblemException('validation_failed', undefined, [{ field, code, message }]);

/** เหตุผลเปลี่ยนรถของวัน = reason master หมวด OVERRIDE ([DECISION — lead 30 พ.ย. 2569, ย้อนได้] — ยังไม่มีหมวดเฉพาะ) */
export const VEHICLE_CHANGE_REASON_CATEGORY = 'OVERRIDE' as const;
/** P2D-ST4-T03/T04 หมวดเหตุผลหน้างานที่ส่งให้แอป (M13 ส่งไม่สำเร็จ / ปฏิเสธรับ — packages/domain FAIL_REASON) */
const STOP_REASON_CATEGORIES = ['DELIVERY_FAILED', 'REJECTED_BY_RECEIVER'] as const;
/** ปล่อยรถแล้ว — ห้ามแก้ snapshot รถ (docs/01 §4.2 ท้าย) → LOCKED */
const LOCKED_STATUSES = ['DISPATCHED', 'IN_PROGRESS'] as const;

const TRIP_INCLUDE = {
  vehicle: { select: { tankCapacityL: true, vehicleType: { select: { nameTh: true } } } },
  stops: {
    where: { removedAt: null },
    orderBy: { sequence: 'asc' },
    include: { site: true },
  },
} satisfies Prisma.TripInclude;

/** ETag ของคำตอบ (ไม่รวม serverTime) — เนื้อหาเหมือนเดิม = ETag เดิม → 304 */
export function todayEtag(body: DriverTodayDto): string {
  const { serverTime: _t, ...rest } = body;
  return `"t-${createHash('sha256').update(JSON.stringify(rest)).digest('base64url').slice(0, 32)}"`;
}

/** If-None-Match ตรงกับ ETag ปัจจุบันไหม (รองรับหลายค่าคั่น , และ W/) */
export function etagMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  return header
    .split(',')
    .map((s) => s.trim().replace(/^W\//, ''))
    .some((s) => s === '*' || s === etag);
}

/**
 * P2-ST2-T02 งานวันนี้ของแอปคนขับ (docs/01 §5.5 `GET /driver/today`, `PATCH /driver/today/vehicle` · docs/04 E2 M2/M3)
 * - เป็น view ที่ตัดข้อมูลให้พอดีจอมือถือ — อ่านจาก trip/trip_stop/DO/site เดิม ไม่มีตารางเฉพาะแอป
 * - ขอบเขตผ่าน `DriverScope` เท่านั้น (เที่ยวของตัวเอง ±1 วัน) · ไม่มี field ราคา/ต้นทุน
 * - เปลี่ยนรถ = `TripService.assign` เดิม (reassign — กฎเอกสารรถ/ใบขับขี่ D-07 บังคับเหมือนผู้จัดรถ, คนขับยกเว้นกฎไม่ได้)
 */
@Injectable()
export class DriverTodayService {
  constructor(
    private readonly db: DbService,
    private readonly scope: DriverScope,
    private readonly clock: Clock,
    private readonly checklist: PodChecklistService,
    private readonly trips: TripService,
    private readonly audit: AuditService,
    private readonly ops: DriverOpsService,
  ) {}

  async today(date?: string): Promise<DriverTodayDto> {
    const tx = this.db.tx;
    const who = this.scope.who();
    const all = this.scope.days();
    if (date !== undefined && !all.includes(date))
      throw field422('date', 'out_of_range', `date must be one of ${all.join(', ')}`);
    const days = date ? [date] : all;
    const tenantId = requestContext.require().tenantId!;

    const [trips, driver, config, reasons, stopReasons] = await Promise.all([
      tx.trip.findMany({
        where: this.scope.tripWhere(days),
        include: TRIP_INCLUDE,
        orderBy: [{ tripDate: 'asc' }, { plannedStartAt: 'asc' }, { tripNo: 'asc' }],
      }),
      tx.driver.findFirst({
        where: { id: who.id },
        select: {
          defaultVehicle: {
            select: {
              id: true,
              plate: true,
              status: true,
              deletedAt: true,
              tankCapacityL: true,
              vehicleType: { select: { nameTh: true } },
            },
          },
        },
      }),
      driverAppConfig(tx, tenantId),
      this.reasons(),
      this.stopReasons(),
    ]);
    if (!driver) throw new ProblemException('unauthorized');
    const vehicleOptions = await this.vehicleOptions();

    const tripIds = trips.map((t) => t.id);
    const dos = tripIds.length
      ? await tx.deliveryOrder.findMany({
          where: { tripId: { in: tripIds }, status: { not: 'CANCELLED' } },
          orderBy: [{ doNo: 'asc' }],
          select: {
            id: true,
            doNo: true,
            customerId: true,
            customerRef: true,
            status: true,
            podStatus: true,
            weightKg: true,
            cbm: true,
            tripStopId: true,
            pickupTripStopId: true,
            customer: { select: { legalName: true } },
            lines: {
              orderBy: { lineNo: 'asc' },
              select: {
                id: true,
                lineNo: true,
                description: true,
                unit: true,
                qtyPlanned: true,
                qtyActual: true,
                weightKg: true,
                salesOrderLine: { select: { unitRef: { select: { nameTh: true } } } },
              },
            },
          },
        })
      : [];

    // checklist POD ต่อลูกค้า (cache ในคำขอนี้)
    const pod = new Map<string, DriverTodayPodRequirementsDto>();
    const podOf = async (customerId: string) => {
      let r = pod.get(customerId);
      if (!r) {
        const [s, f] = await Promise.all([
          this.checklist.forCustomer(customerId, 'SUCCESS'),
          this.checklist.forCustomer(customerId, 'FAILURE'),
        ]);
        r = { success: fields(s.fields), failure: fields(f.fields) };
        pod.set(customerId, r);
      }
      return r;
    };

    const doDto = async (
      d: (typeof dos)[number],
      drop: boolean,
    ): Promise<DriverTodayDeliveryOrderDto> => ({
      id: encodeId('deliveryOrder', d.id),
      doNo: d.doNo,
      customerName: d.customer.legalName,
      customerRef: d.customerRef,
      status: d.status,
      podStatus: d.podStatus,
      weightKg: num(d.weightKg),
      cbm: num(d.cbm),
      lines: d.lines.map((l) => ({
        id: encodeId('deliveryOrderLine', l.id),
        lineNo: l.lineNo,
        description: l.description,
        unit: l.salesOrderLine?.unitRef?.nameTh ?? l.unit,
        qtyPlanned: num(l.qtyPlanned)!,
        qtyActual: num(l.qtyActual),
        weightKg: num(l.weightKg),
      })),
      podRequirements: drop ? await podOf(d.customerId) : null,
    });

    // M11 (DR-03): ค่าตั้งปิด = ไม่ต้องตอบทุกเที่ยว (ไม่มีผลข้างเคียง)
    const acceptance = await this.ops.acceptance(trips, config.appSettings.requireAcceptance);
    const odo = await this.odometers(trips);
    const out: DriverTodayTripDto[] = [];
    for (const t of trips) {
      const primary = t.driverId === who.id;
      const stops: DriverTodayStopDto[] = [];
      for (const s of t.stops) {
        const pickup = s.type === 'PICKUP';
        const here = dos.filter((d) => (pickup ? d.pickupTripStopId : d.tripStopId) === s.id);
        const contact = s.site.contact as { name?: string; phone?: string } | null;
        stops.push({
          id: encodeId('tripStop', s.id),
          sequence: s.sequence,
          type: s.type,
          status: s.status,
          outcome: s.outcome,
          windowStart: iso(s.windowStart),
          windowEnd: iso(s.windowEnd),
          plannedArrival: iso(s.plannedArrival),
          plannedDeparture: iso(s.plannedDeparture),
          arrivedAt: iso(s.arrivedAt),
          departedAt: iso(s.departedAt),
          site: {
            id: encodeId('site', s.site.id),
            name: s.site.name,
            address: s.site.address as unknown as SiteAddressDto,
            lat: s.site.lat === null ? null : Number(s.site.lat),
            lng: s.site.lng === null ? null : Number(s.site.lng),
            geofenceRadiusM: s.site.geofenceRadiusM,
            contact: contact?.name ? { name: contact.name, phone: contact.phone ?? null } : null,
            notes: s.site.notes,
            openTime: s.site.openTime,
            closeTime: s.site.closeTime,
          },
          deliveryOrders: await Promise.all(here.map((d) => doDto(d, !pickup))),
        });
      }
      out.push({
        id: encodeId('trip', t.id),
        tripNo: t.tripNo,
        tripDate: t.tripDate.toISOString().slice(0, 10),
        status: t.status,
        role: primary ? 'PRIMARY' : 'RELIEF',
        plannedStartAt: iso(t.plannedStartAt),
        plannedEndAt: iso(t.plannedEndAt),
        dispatchedAt: iso(t.dispatchedAt),
        cancelledAt: iso(t.cancelledAt),
        vehicle:
          t.vehicleId && t.vehiclePlateSnapshot
            ? {
                id: encodeId('vehicle', t.vehicleId),
                plate: t.vehiclePlateSnapshot,
                vehicleType: t.vehicleTypeSnapshot ?? t.vehicle?.vehicleType.nameTh ?? null,
                tankCapacityL: tank(t.vehicle?.tankCapacityL),
              }
            : null,
        trailer:
          t.trailerId && t.trailerPlateSnapshot
            ? { id: encodeId('vehicle', t.trailerId), plate: t.trailerPlateSnapshot }
            : null,
        partnerName: primary ? t.reliefDriverNameSnapshot : t.driverNameSnapshot,
        vehicleChangeable:
          primary &&
          t.status === 'ASSIGNED' &&
          t.tripDate.toISOString().slice(0, 10) === this.todayStr(),
        stops,
        acceptance: acceptance.get(t.id)!,
        odometer: t.vehicleId ? (odo.get(t.id) ?? { startKm: null, endKm: null }) : null,
      });
    }

    // รถประจำที่ถูกลบ/ปลดระวางแล้ว = ไม่แสดง (ไม่ใช่รถที่ใช้ได้)
    const dv =
      driver.defaultVehicle &&
      !driver.defaultVehicle.deletedAt &&
      driver.defaultVehicle.status !== 'RETIRED'
        ? driver.defaultVehicle
        : null;
    return {
      serverTime: this.clock.now().toISOString(),
      today: this.todayStr(),
      dates: days,
      dispatcherPhone: config.dispatcherPhone,
      appSettings: config.appSettings,
      privacyNotice: config.privacyNotice,
      defaultVehicle: dv
        ? {
            id: encodeId('vehicle', dv.id),
            plate: dv.plate,
            vehicleType: dv.vehicleType.nameTh,
            tankCapacityL: tank(dv.tankCapacityL),
          }
        : null,
      vehicleOptions,
      vehicleChangeReasons: reasons,
      stopReasons,
      trips: out,
      dvir: await this.ops.todayDvir(),
    };
  }

  /**
   * เปลี่ยนรถของวันนี้ (docs/01 §5.5 `PATCH /driver/today/vehicle` · docs/04 E2 M2 "เปลี่ยนได้ + เหตุผล")
   * - ใช้กับเที่ยว**วันนี้**ที่ตนเป็นคนขับหลักและยังไม่ปล่อยรถ (ASSIGNED) — ปล่อยรถแล้ว = LOCKED (docs/01 §4.2 ห้ามแก้ snapshot)
   * - ทั้งคำขออยู่ใน transaction เดียว: ติดกฎ (D-07) ที่เที่ยวใด → 409 `assignment_blocked` และไม่เปลี่ยนเที่ยวใดเลย
   * - ไม่มีเที่ยวที่เปลี่ยนได้ → 409 `driver_vehicle_change_unavailable` · audit `driver.vehicle_changed` พร้อมเหตุผล
   */
  async changeVehicle(input: {
    vehicleId: string;
    reasonCodeId: string;
    note?: string;
  }): Promise<DriverVehicleChangeResultDto> {
    const tx = this.db.tx;
    const who = this.scope.who();
    const today = this.todayStr();
    const reason = await tx.reasonCode.findFirst({
      where: {
        id: input.reasonCodeId,
        category: VEHICLE_CHANGE_REASON_CATEGORY,
        status: 'ACTIVE',
        deletedAt: null,
      },
      select: { id: true, code: true, labelTh: true, requiresNote: true },
    });
    if (!reason) throw field422('reasonCodeId', 'invalid_reference', 'reason code not found');
    const note = input.note === undefined ? null : cleanLine(input.note).trim() || null;
    if (reason.requiresNote && !note) throw field422('note', 'required', 'note is required');
    // เลือกได้เฉพาะรถในรายการของคนขับ (docs/01 §5.5 คนขับไม่เห็น master รถ · ต้นแบบ "รถที่ฝ่ายจัดรถมอบหมายให้คุณ")
    // นอกรายการ (รวมรถที่ไม่มี/ของบริษัทอื่น/ซ่อม/ปลดระวาง/รถร่วม/หาง) = ตอบเหมือนกันว่าไม่พบ
    const v = (await this.vehicleOptions()).find(
      (o) => o.id === encodeId('vehicle', input.vehicleId),
    );
    if (!v) throw field422('vehicleId', 'invalid_reference', 'vehicle not found');

    const mine = await tx.trip.findMany({
      where: {
        AND: [
          this.scope.tripWhere([today]),
          { driverId: who.id, status: { in: ['ASSIGNED', ...LOCKED_STATUSES] } },
        ],
      },
      orderBy: [{ plannedStartAt: 'asc' }, { tripNo: 'asc' }],
      select: {
        id: true,
        tripNo: true,
        status: true,
        vehicleId: true,
        driverId: true,
        reliefDriverId: true,
        trailerId: true,
      },
    });
    const open = mine.filter((t) => t.status === 'ASSIGNED');
    if (!open.length)
      throw new ProblemException('driver_vehicle_change_unavailable', undefined, undefined, {
        lockedTrips: mine.map((t) => encodeId('trip', t.id)),
      });
    const myNos = new Set(mine.map((t) => t.tripNo).filter((x): x is string => !!x));
    const auditReason = note ? `${reason.labelTh}: ${note}` : reason.labelTh;

    const result = new Map<string, DriverVehicleChangeTripDto['result']>();
    const changed: { tripId: string; from: string | null }[] = [];
    // ล็อกเที่ยวตามลำดับ id (เหมือน bulkAssign — กัน deadlock กับคำขออื่นที่จับหลายเที่ยว) แล้วค่อยเรียงผลตามเวลา
    for (const t of [...open].sort((a, b) => (a.id < b.id ? -1 : 1))) {
      if (t.vehicleId === input.vehicleId) {
        result.set(t.id, 'UNCHANGED');
        continue;
      }
      // ส่งคนขับ/คนขับสำรอง/หางเดิมไปตรง ๆ (ไม่ใช่คนขับประจำของรถใหม่) — เปลี่ยนเฉพาะรถ
      const final = await this.trips
        .assign(
          t.id,
          {
            vehicleId: input.vehicleId,
            driverId: t.driverId,
            reliefDriverId: t.reliefDriverId,
            trailerId: t.trailerId,
          },
          tx,
          undefined,
          { auditReason },
        )
        .catch((e: unknown) => {
          throw driverAssignProblem(e, t.id);
        });
      // รถซ้อนเวลากับเที่ยวของคนขับอื่น = บล็อกสำหรับคนขับ (ผู้จัดรถยืนยันคำเตือนได้ — คนขับไม่ได้) · ย้อนทั้งคำขอ
      const overlap = ((final.ruleWarnings as unknown as TripWarning[]) ?? []).some(
        (w) =>
          w.code === 'vehicle_overlap' &&
          ((w.params.trips as string[] | undefined) ?? []).some((no) => !myNos.has(no)),
      );
      if (overlap)
        throw new ProblemException('assignment_blocked', undefined, undefined, {
          blocks: [{ code: 'vehicle_overlap' }],
        });
      changed.push({ tripId: t.id, from: t.vehicleId });
      result.set(t.id, 'CHANGED');
    }
    if (changed.length)
      await this.audit.record({
        action: 'driver.vehicle_changed',
        entityType: 'driver',
        entityId: who.id,
        before: { trips: changed.map((c) => ({ tripId: c.tripId, vehicleId: c.from })) },
        after: {
          vehicleId: input.vehicleId,
          plate: v.plate,
          trips: changed.map((c) => c.tripId),
          reasonCodeId: reason.id,
          reasonCode: reason.code,
          deviceId: who.deviceId,
        },
        reason: auditReason,
      });
    return {
      vehicle: v,
      trips: mine.map((t) => ({
        id: encodeId('trip', t.id),
        tripNo: t.tripNo,
        result: result.get(t.id) ?? 'LOCKED',
      })),
    };
  }

  /**
   * รถที่คนขับเลือกใช้วันนี้ได้ = รถประจำ ∪ รถของเที่ยวตัวเองในช่วง ±1 วัน — เฉพาะรถบริษัท (ไม่ใช่หาง) สถานะ READY ที่ยังไม่ถูกลบ
   * [DECISION — lead 30 พ.ย. 2569, ย้อนได้] (review M1) · "รถสำรอง" ของต้นแบบยังไม่มีแหล่งข้อมูล → OPEN PO
   */
  private async vehicleOptions(): Promise<DriverTodayVehicleDto[]> {
    const tx = this.db.tx;
    const who = this.scope.who();
    const [driver, trips] = await Promise.all([
      tx.driver.findFirst({ where: { id: who.id }, select: { defaultVehicleId: true } }),
      tx.trip.findMany({
        where: { AND: [this.scope.tripWhere(), { vehicleId: { not: null } }] },
        select: { vehicleId: true },
      }),
    ]);
    const ids = [
      ...new Set(
        [driver?.defaultVehicleId, ...trips.map((t) => t.vehicleId)].filter(
          (x): x is string => !!x,
        ),
      ),
    ];
    if (!ids.length) return [];
    const rows = await tx.vehicle.findMany({
      where: {
        id: { in: ids },
        deletedAt: null,
        status: 'READY',
        ownership: 'OWN',
        unitRole: { not: 'TRAILER' },
      },
      select: {
        id: true,
        plate: true,
        tankCapacityL: true,
        vehicleType: { select: { nameTh: true } },
      },
      orderBy: { plate: 'asc' },
    });
    const def = driver?.defaultVehicleId;
    rows.sort((a, b) => (a.id === def ? -1 : b.id === def ? 1 : 0));
    return rows.map((r) => ({
      id: encodeId('vehicle', r.id),
      plate: r.plate,
      vehicleType: r.vehicleType.nameTh,
      tankCapacityL: tank(r.tankCapacityL),
    }));
  }

  private todayStr() {
    return bangkokToday(this.clock.now());
  }

  /**
   * P2D-ST4-T03/T04 เหตุผลหน้างาน (M13 / บรรทัดส่งไม่ครบใน M4) — หมวดเดียวกับที่ `stopEventReasonRule` / POD รับ
   * ([DECISION — lead 6 ธ.ค. 2569, ย้อนได้] ส่งมากับ /today เพื่อใช้ออฟไลน์ — docs/04 E2.2)
   */
  private async stopReasons(): Promise<DriverTodayStopReasonDto[]> {
    const rows = await this.db.tx.reasonCode.findMany({
      where: {
        category: { in: [...STOP_REASON_CATEGORIES] },
        status: 'ACTIVE',
        deletedAt: null,
      },
      orderBy: [{ category: 'asc' }, { sortOrder: 'asc' }, { code: 'asc' }],
      select: {
        id: true,
        category: true,
        labelTh: true,
        requiresNote: true,
        requiresPhoto: true,
        autoReschedule: true,
      },
    });
    return rows.map((r) => ({
      id: encodeId('reasonCode', r.id),
      category: r.category as DriverTodayStopReasonDto['category'],
      label: r.labelTh,
      requiresNote: r.requiresNote,
      requiresPhoto: r.requiresPhoto,
      autoReschedule: r.autoReschedule,
    }));
  }

  /**
   * P2D-ST4-T05 เลขไมล์ของเที่ยว (M16 — DR-16): ปิด = เลขไมล์ TRIP ของเที่ยวนี้ที่รับแล้ว (ล่าสุด) · เริ่ม = ค่าล่าสุดของรถที่ไม่ใช่ของเที่ยวนี้
   * ก่อนเวลาปิด (ยังไม่ปิด = ก่อนตอนนี้) — ค่าที่รอผู้จัดรถยืนยัน / ถูกแทนแล้ว ไม่นับ · query เดียวทุกเที่ยว (review: ไม่ N+1)
   */
  private async odometers(
    trips: readonly { id: string; vehicleId: string | null }[],
  ): Promise<Map<string, DriverTodayOdometerDto>> {
    const withVehicle = trips.filter((t) => t.vehicleId);
    const out = new Map<string, DriverTodayOdometerDto>();
    if (!withVehicle.length) return out;
    const ids = withVehicle.map((t) => t.id);
    const now = this.clock.now();
    const rows = await this.db.tx.$queryRaw<
      { trip_id: string; start_km: Prisma.Decimal | null; end_km: Prisma.Decimal | null }[]
    >`
      SELECT t.id::text AS trip_id, s.reading_km AS start_km, e.reading_km AS end_km
      FROM trip t
      LEFT JOIN LATERAL (
        SELECT r.reading_km, r.read_at FROM vehicle_odometer_reading r
        WHERE r.vehicle_id = t.vehicle_id AND r.trip_id = t.id AND r.source = 'TRIP' AND r.status = 'ACCEPTED'
        ORDER BY r.read_at DESC, r.created_at DESC LIMIT 1
      ) e ON true
      LEFT JOIN LATERAL (
        SELECT r.reading_km FROM vehicle_odometer_reading r
        WHERE r.vehicle_id = t.vehicle_id AND r.status = 'ACCEPTED'
          AND (r.trip_id IS NULL OR r.trip_id <> t.id)
          AND r.read_at <= COALESCE(e.read_at, ${now})
        ORDER BY r.read_at DESC, r.created_at DESC LIMIT 1
      ) s ON true
      WHERE t.id = ANY(${ids}::uuid[])`;
    for (const r of rows)
      out.set(r.trip_id, {
        startKm: r.start_km === null ? null : Number(r.start_km),
        endKm: r.end_km === null ? null : Number(r.end_km),
      });
    return out;
  }

  private async reasons(): Promise<DriverTodayReasonDto[]> {
    const rows = await this.db.tx.reasonCode.findMany({
      where: { category: VEHICLE_CHANGE_REASON_CATEGORY, status: 'ACTIVE', deletedAt: null },
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
      select: { id: true, labelTh: true, requiresNote: true },
    });
    return rows.map((r) => ({
      id: encodeId('reasonCode', r.id),
      label: r.labelTh,
      requiresNote: r.requiresNote,
    }));
  }
}

function fields(fs: readonly PodFieldDto[]): PodFieldDto[] {
  return fs
    .filter((f) => f.level !== 'DISABLED')
    .map((f) => ({
      key: f.key,
      type: f.type,
      level: f.level,
      ...(f.label !== undefined ? { label: f.label } : {}),
      ...(f.minCount !== undefined ? { minCount: f.minCount } : {}),
      ...(f.options !== undefined ? { options: f.options } : {}),
      ...(f.length !== undefined ? { length: f.length } : {}),
      ...(f.max !== undefined ? { max: f.max } : {}),
    }));
}

/**
 * error ของการจัดรถเดิมที่คนขับเจอ → แบบที่คนขับเข้าใจ/ไม่รั่วข้อมูลเที่ยวอื่น
 * - คนขับ/คนขับสำรองของเที่ยวใช้ไม่ได้แล้ว (ปิดใช้งาน/ลบ) → 409 `driver_vehicle_change_unavailable` (ให้ฝ่ายจัดรถจัดการ)
 * - 409 `assignment_blocked` → เหลือแค่ `blocks[].code` (ตัด key/params/ข้อความที่มีเลขเที่ยว/ชื่อของคนอื่น และคำเตือน)
 */
function driverAssignProblem(e: unknown, tripId: string): unknown {
  if (!(e instanceof ProblemException)) return e;
  if (
    e.code === 'validation_failed' &&
    e.errors?.some((x) => x.field === 'driverId' || x.field === 'reliefDriverId')
  )
    return new ProblemException('driver_vehicle_change_unavailable', undefined, undefined, {
      tripId: encodeId('trip', tripId),
    });
  if (e.code === 'assignment_blocked')
    return new ProblemException('assignment_blocked', undefined, undefined, {
      blocks: ((e.extra?.blocks as { code: string }[] | undefined) ?? []).map((b) => ({
        code: b.code,
      })),
    });
  return e;
}
