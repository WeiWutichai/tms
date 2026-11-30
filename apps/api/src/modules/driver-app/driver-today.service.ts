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
import { readSettings } from '../settings/settings.service';
import type { SiteAddressDto } from '../sites/site.dto';
import { TripService } from '../trips/trip.service';
import { bangkokToday } from '../vehicle-documents/expiry';
import { DriverScope } from './driver-scope';
import type {
  DriverTodayDeliveryOrderDto,
  DriverTodayDto,
  DriverTodayPodRequirementsDto,
  DriverTodayReasonDto,
  DriverTodayStopDto,
  DriverTodayTripDto,
  DriverVehicleChangeResultDto,
  DriverVehicleChangeTripDto,
} from './driver-today.dto';

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
/** Decimal → "120" / "12.5" (ตัดศูนย์ท้าย) */
const num = (d: Prisma.Decimal | null | undefined) =>
  d === null || d === undefined ? null : d.toFixed(3).replace(/\.?0+$/, '') || '0';
const field422 = (field: string, code: string, message: string) =>
  new ProblemException('validation_failed', undefined, [{ field, code, message }]);

/** เหตุผลเปลี่ยนรถของวัน = reason master หมวด OVERRIDE ([DECISION — lead 30 พ.ย. 2569, ย้อนได้] — ยังไม่มีหมวดเฉพาะ) */
export const VEHICLE_CHANGE_REASON_CATEGORY = 'OVERRIDE' as const;
/** ปล่อยรถแล้ว — ห้ามแก้ snapshot รถ (docs/01 §4.2 ท้าย) → LOCKED */
const LOCKED_STATUSES = ['DISPATCHED', 'IN_PROGRESS'] as const;

const TRIP_INCLUDE = {
  vehicle: { select: { vehicleType: { select: { nameTh: true } } } },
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
  ) {}

  async today(date?: string): Promise<DriverTodayDto> {
    const tx = this.db.tx;
    const who = this.scope.who();
    const all = this.scope.days();
    if (date !== undefined && !all.includes(date))
      throw field422('date', 'out_of_range', `date must be one of ${all.join(', ')}`);
    const days = date ? [date] : all;
    const tenantId = requestContext.require().tenantId!;

    const [trips, driver, settings, reasons] = await Promise.all([
      tx.trip.findMany({
        where: this.scope.tripWhere(days),
        include: TRIP_INCLUDE,
        orderBy: [{ tripDate: 'asc' }, { plannedStartAt: 'asc' }, { tripNo: 'asc' }],
      }),
      tx.driver.findFirst({
        where: { id: who.id },
        select: {
          defaultVehicle: {
            select: { id: true, plate: true, vehicleType: { select: { nameTh: true } } },
          },
        },
      }),
      readSettings(tx, tenantId, ['tracking.contactPhone']),
      this.reasons(),
    ]);
    if (!driver) throw new ProblemException('unauthorized');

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
      });
    }

    const phone = settings['tracking.contactPhone'];
    const dv = driver.defaultVehicle;
    return {
      serverTime: this.clock.now().toISOString(),
      today: this.todayStr(),
      dates: days,
      dispatcherPhone: typeof phone === 'string' && phone ? phone : null,
      defaultVehicle: dv
        ? { id: encodeId('vehicle', dv.id), plate: dv.plate, vehicleType: dv.vehicleType.nameTh }
        : null,
      vehicleChangeReasons: reasons,
      trips: out,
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
    const note = input.note?.trim() || null;
    if (reason.requiresNote && !note) throw field422('note', 'required', 'note is required');
    const v = await tx.vehicle.findFirst({
      where: { id: input.vehicleId, deletedAt: null },
      select: {
        id: true,
        plate: true,
        ownership: true,
        unitRole: true,
        vehicleType: { select: { nameTh: true } },
      },
    });
    if (!v) throw field422('vehicleId', 'invalid_reference', 'vehicle not found');
    // แอปคนขับ = คนขับบริษัท (DR-19) — รถร่วมต้องผ่านการจ้าง (/offer) ของผู้จัดรถ
    if (v.ownership !== 'OWN')
      throw field422('vehicleId', 'not_company_vehicle', 'must be a company vehicle');
    if (v.unitRole === 'TRAILER') throw field422('vehicleId', 'not_vehicle', 'trailer unit');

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

    const results: DriverVehicleChangeTripDto[] = [];
    const changed: { tripId: string; from: string | null }[] = [];
    for (const t of mine) {
      const id = encodeId('trip', t.id);
      if (t.status !== 'ASSIGNED') {
        results.push({ id, tripNo: t.tripNo, result: 'LOCKED' });
        continue;
      }
      if (t.vehicleId === v.id) {
        results.push({ id, tripNo: t.tripNo, result: 'UNCHANGED' });
        continue;
      }
      // ส่งคนขับ/คนขับสำรอง/หางเดิมไปตรง ๆ (ไม่ใช่คนขับประจำของรถใหม่) — เปลี่ยนเฉพาะรถ
      await this.trips.assign(
        t.id,
        {
          vehicleId: v.id,
          driverId: t.driverId,
          reliefDriverId: t.reliefDriverId,
          trailerId: t.trailerId,
        },
        tx,
      );
      changed.push({ tripId: t.id, from: t.vehicleId });
      results.push({ id, tripNo: t.tripNo, result: 'CHANGED' });
    }
    if (changed.length)
      await this.audit.record({
        action: 'driver.vehicle_changed',
        entityType: 'driver',
        entityId: who.id,
        before: { trips: changed.map((c) => ({ tripId: c.tripId, vehicleId: c.from })) },
        after: {
          vehicleId: v.id,
          plate: v.plate,
          trips: changed.map((c) => c.tripId),
          reasonCodeId: reason.id,
          reasonCode: reason.code,
          deviceId: who.deviceId,
        },
        reason: note ? `${reason.labelTh}: ${note}` : reason.labelTh,
      });
    return {
      vehicle: { id: encodeId('vehicle', v.id), plate: v.plate, vehicleType: v.vehicleType.nameTh },
      trips: results,
    };
  }

  private todayStr() {
    return bangkokToday(this.clock.now());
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
