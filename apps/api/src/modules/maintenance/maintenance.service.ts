import { Injectable } from '@nestjs/common';
import {
  Prisma,
  type ActiveStatus,
  type MaintenancePlan,
  type VehicleType,
  type WorkOrder,
} from '@prisma/client';
import {
  avgKmPerDay,
  computePmDue,
  PM_AVG_WINDOW_DAYS,
  PM_ODOMETER_STALE_DAYS,
  type PmDueStatus,
  type TransitionTable,
} from '@tms/domain';
import { AuditService } from '../../audit/audit.service';
import { Clock } from '../../common/clock';
import { encodeId, tryDecodeId } from '../../common/ids';
import { iEquals } from '../../common/ilike';
import { ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { DbService } from '../../db/db.service';
import { StateService } from '../../state/state.service';
import { isNoopUpdate, lockKey } from '../master/master-kit';
import { bangkokToday } from '../vehicle-documents/expiry';
import type {
  CreateMaintenancePlanDto,
  MaintenancePlanDto,
  MaintenancePlanListQuery,
  PmDueItemDto,
  PmDueListDto,
  PmDueQuery,
  UpdateMaintenancePlanDto,
} from './maintenance.dto';

type PlanRow = MaintenancePlan & { vehicleType: VehicleType | null };
type PlanEvent = 'activate' | 'deactivate';
export const MAINTENANCE_PLAN_TRANSITIONS: TransitionTable<ActiveStatus, PlanEvent> = {
  ACTIVE: { deactivate: 'INACTIVE' },
  INACTIVE: { activate: 'ACTIVE' },
};
const PLAN = 'maintenance_plan';
const SCHEDULE = 'maintenance_schedule';
/** สถานะใบสั่งซ่อมที่ถือว่า "ยังไม่ปิด" (รอบนี้วางแผนแล้ว) */
const OPEN_WO = ['REPORTED', 'APPROVED', 'IN_PROGRESS', 'DONE'] as const;

const field422 = (field: string, code: string, message: string) =>
  new ProblemException('validation_failed', undefined, [{ field, code, message }]);
const num = (d: Prisma.Decimal | null) => (d === null ? null : Number(d));

export function toPlanDto(p: PlanRow): MaintenancePlanDto {
  return {
    id: encodeId('maintenancePlan', p.id),
    name: p.name,
    vehicleType: p.vehicleType
      ? { id: encodeId('vehicleType', p.vehicleType.id), name: p.vehicleType.nameTh }
      : null,
    intervalKm: p.intervalKm,
    intervalDays: p.intervalDays,
    leadKm: p.leadKm,
    leadDays: p.leadDays,
    estimatedCost: p.estimatedCost === null ? null : p.estimatedCost.toFixed(2),
    sortOrder: p.sortOrder,
    status: p.status === 'ACTIVE' ? 'active' : 'inactive',
    version: p.version,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  };
}

function auditView(p: MaintenancePlan): Record<string, unknown> {
  return {
    name: p.name,
    vehicleTypeId: p.vehicleTypeId,
    intervalKm: p.intervalKm,
    intervalDays: p.intervalDays,
    leadKm: p.leadKm,
    leadDays: p.leadDays,
    estimatedCost: p.estimatedCost === null ? null : p.estimatedCost.toFixed(2),
    sortOrder: p.sortOrder,
    status: p.status === 'ACTIVE' ? 'active' : 'inactive',
  };
}

/** จุดเริ่มรอบของรถ × แผน */
interface Baseline {
  km: number | null;
  at: Date;
  fromWorkOrder: boolean;
}

/**
 * แผนซ่อมบำรุงตามระยะ (PM) + ปฏิทิน (PLAN §11.1 · docs/04 B2 ข้อ 3 · docs/01 §3.8 · spec/06 FLT-D)
 * - แผนต่อประเภทรถ: ทุก N กม. และ/หรือ N วัน (ที่ถึงก่อน) + เตือนล่วงหน้า N กม./N วัน · ไม่มี hard delete (ปิดใช้)
 * - กำหนดครบ: คำนวณตอนอ่านจากเลขไมล์จริง (vehicle.odometer_km) + กม./วัน เฉลี่ย 30 วัน (vehicle_odometer_reading)
 * - จุดเริ่มรอบ: ใบสั่งซ่อม PM ที่ปิดครั้งล่าสุด (FLT-061) · ยังไม่เคยทำ = วันที่/เลขไมล์เมื่อเพิ่มรถหรือเพิ่มแผน (ที่หลังกว่า — FLT-062)
 *   [DECISION — lead 5 ธ.ค. 2569, ย้อนได้ spec/12 §3]
 * - เปิดใบสั่งซ่อมจากรายการครบกำหนด (origin PM) → กำหนดการ PENDING ผูกใบ · ปิดใบ → DONE (รอบใหม่เริ่มจาก กม./วันที่ทำ)
 *   · ไม่อนุมัติ/ยกเลิก → ปลดใบ กลับ PENDING (docs/01 §4.6)
 * - รถร่วม / ปลดระวาง ไม่มี PM (docs/04 B2 "รถร่วม … ไม่มี PM")
 */
@Injectable()
export class MaintenanceService {
  constructor(
    private readonly db: DbService,
    private readonly state: StateService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  // ---------- แผน ----------

  async listPlans(q: MaintenancePlanListQuery): Promise<MaintenancePlanDto[]> {
    const and: Prisma.MaintenancePlanWhereInput[] = [];
    const st = (q.status ?? 'active').split(',').map((s) => s.toUpperCase() as ActiveStatus);
    and.push({ status: { in: st } });
    if (q.vehicleTypeId) {
      const id =
        tryDecodeId('vehicleType', q.vehicleTypeId) ?? '00000000-0000-0000-0000-000000000000';
      and.push({ OR: [{ vehicleTypeId: id }, { vehicleTypeId: null }] });
    }
    const rows = await this.db.tx.maintenancePlan.findMany({
      where: { AND: and },
      include: { vehicleType: true },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map(toPlanDto);
  }

  async getPlan(id: string): Promise<PlanRow> {
    const p = await this.db.tx.maintenancePlan.findUnique({
      where: { id },
      include: { vehicleType: true },
    });
    if (!p) throw new ProblemException('not_found');
    return p;
  }

  private assertInterval(km: number | null, days: number | null) {
    if (km === null && days === null)
      throw field422('intervalKm', 'interval_required', 'set intervalKm and/or intervalDays');
  }

  /** ชื่องานห้ามซ้ำในประเภทรถเดียวกัน (ที่ยังใช้งาน) → 409 duplicate */
  private async assertUniqueName(name: string, vehicleTypeId: string | null, exceptId?: string) {
    await lockKey(
      this.db.tx,
      `maintenance_plan.name:${vehicleTypeId ?? '*'}:${name.toLowerCase()}`,
    );
    const dup = await this.db.tx.maintenancePlan.findFirst({
      where: {
        name: iEquals(name),
        vehicleTypeId,
        status: 'ACTIVE',
        ...(exceptId ? { id: { not: exceptId } } : {}),
      },
    });
    if (dup)
      throw new ProblemException('duplicate', undefined, [
        {
          field: 'name',
          code: 'duplicate',
          message: 'plan item already exists for this vehicle type',
        },
      ]);
  }

  async createPlan(input: CreateMaintenancePlanDto): Promise<PlanRow> {
    const tx = this.db.tx;
    const ctx = requestContext.require();
    let vehicleTypeId: string | null = null;
    if (input.vehicleTypeId) {
      vehicleTypeId = tryDecodeId('vehicleType', input.vehicleTypeId);
      const vt = vehicleTypeId
        ? await tx.vehicleType.findFirst({ where: { id: vehicleTypeId, deletedAt: null } })
        : null;
      if (!vt) throw field422('vehicleTypeId', 'not_found', 'vehicle type not found');
    }
    const km = input.intervalKm ?? null;
    const days = input.intervalDays ?? null;
    this.assertInterval(km, days);
    await this.assertUniqueName(input.name, vehicleTypeId);
    const p = await tx.maintenancePlan.create({
      data: {
        name: input.name,
        vehicleTypeId,
        intervalKm: km,
        intervalDays: days,
        ...(input.leadKm !== undefined ? { leadKm: input.leadKm } : {}),
        ...(input.leadDays !== undefined ? { leadDays: input.leadDays } : {}),
        estimatedCost: input.estimatedCost ? new Prisma.Decimal(input.estimatedCost) : null,
        sortOrder: input.sortOrder ?? 0,
        createdBy: ctx.actorId ?? null,
      } as Prisma.MaintenancePlanUncheckedCreateInput,
      include: { vehicleType: true },
    });
    await this.audit.record({
      action: 'maintenance_plan.created',
      entityType: PLAN,
      entityId: p.id,
      after: auditView(p),
    });
    return p;
  }

  /** เปลี่ยนรอบกลางคัน → กำหนดครบคำนวณใหม่จากจุดเริ่มรอบเดิม (spec/06 FLT-D ข้อ 8) */
  async updatePlan(id: string, input: UpdateMaintenancePlanDto, expected?: number) {
    const current = await this.getPlan(id);
    if (expected !== undefined && expected !== current.version)
      throw new ProblemException('precondition_failed');
    const data: Prisma.MaintenancePlanUncheckedUpdateInput = {};
    if (input.name !== undefined) {
      if (input.name.toLowerCase() !== current.name.toLowerCase())
        await this.assertUniqueName(input.name, current.vehicleTypeId, current.id);
      data.name = input.name;
    }
    if (input.intervalKm !== undefined) data.intervalKm = input.intervalKm;
    if (input.intervalDays !== undefined) data.intervalDays = input.intervalDays;
    this.assertInterval(
      input.intervalKm !== undefined ? input.intervalKm : current.intervalKm,
      input.intervalDays !== undefined ? input.intervalDays : current.intervalDays,
    );
    if (input.leadKm !== undefined) data.leadKm = input.leadKm;
    if (input.leadDays !== undefined) data.leadDays = input.leadDays;
    if (input.sortOrder !== undefined) data.sortOrder = input.sortOrder;
    if (input.estimatedCost !== undefined)
      data.estimatedCost =
        input.estimatedCost === null ? null : new Prisma.Decimal(input.estimatedCost);
    if (isNoopUpdate(current, data as Record<string, unknown>, ['estimatedCost'])) return current;
    const p = await this.bump(current, data);
    await this.audit.changed(
      'maintenance_plan.updated',
      PLAN,
      p.id,
      auditView(current),
      auditView(p),
    );
    return p;
  }

  async changePlanStatus(id: string, event: PlanEvent, reason?: string, expected?: number) {
    const tx = this.db.tx;
    const current = await this.getPlan(id);
    if (expected !== undefined && expected !== current.version)
      throw new ProblemException('precondition_failed');
    if (event === 'activate') await this.assertUniqueName(current.name, current.vehicleTypeId, id);
    let updated!: PlanRow;
    await this.state.transition(tx, {
      docType: PLAN,
      docId: id,
      table: MAINTENANCE_PLAN_TRANSITIONS,
      from: current.status,
      event,
      note: reason ?? null,
      eventType:
        event === 'deactivate' ? 'maintenance_plan.deactivated' : 'maintenance_plan.reactivated',
      apply: async (to) => {
        updated = await this.bump(current, { status: to });
        await this.audit.changed(
          event === 'deactivate' ? 'maintenance_plan.deactivated' : 'maintenance_plan.reactivated',
          PLAN,
          id,
          auditView(current),
          auditView(updated),
          reason,
        );
        return toPlanDto(updated) as unknown as Record<string, unknown>;
      },
    });
    return updated;
  }

  private async bump(current: MaintenancePlan, data: Prisma.MaintenancePlanUncheckedUpdateInput) {
    const tx = this.db.tx;
    const r = await tx.maintenancePlan.updateMany({
      where: { id: current.id, version: current.version },
      data: { ...data, version: { increment: 1 } },
    });
    if (r.count !== 1) throw new ProblemException('precondition_failed');
    return (await tx.maintenancePlan.findUnique({
      where: { id: current.id },
      include: { vehicleType: true },
    }))!;
  }

  // ---------- กำหนดครบ ----------

  /** เลขไมล์ ณ เวลา (ค่าที่ยอมรับล่าสุดก่อนเวลานั้น · ไม่มี = ค่าแรกหลังเวลานั้น) ของหลายคู่ในคำสั่งเดียว */
  private async kmAt(
    pairs: { vehicleId: string; at: Date }[],
  ): Promise<Map<string, number | null>> {
    const out = new Map<string, number | null>();
    if (!pairs.length) return out;
    const rows = await this.db.tx.$queryRaw<
      { vid: string; ts: Date; before: Prisma.Decimal | null; after: Prisma.Decimal | null }[]
    >`
      SELECT p.vid::text AS vid, p.ts,
             (SELECT r.reading_km FROM vehicle_odometer_reading r
               WHERE r.vehicle_id = p.vid AND r.status = 'ACCEPTED' AND r.read_at <= p.ts
               ORDER BY r.read_at DESC, r.created_at DESC LIMIT 1) AS before,
             (SELECT r.reading_km FROM vehicle_odometer_reading r
               WHERE r.vehicle_id = p.vid AND r.status = 'ACCEPTED' AND r.read_at > p.ts
               ORDER BY r.read_at ASC, r.created_at ASC LIMIT 1) AS after
        FROM unnest(${pairs.map((p) => p.vehicleId)}::uuid[], ${pairs.map((p) => p.at)}::timestamptz[]) AS p(vid, ts)`;
    for (const r of rows) out.set(`${r.vid}|${r.ts.toISOString()}`, num(r.before) ?? num(r.after));
    return out;
  }

  /**
   * จุดเริ่มรอบของหลายคู่ (รถ × แผน): รอบ PENDING ที่เปิดอยู่ (ค่าที่บันทึกไว้) → รอบที่ทำล่าสุด (DONE) →
   * วันที่/เลขไมล์เมื่อเพิ่มรถหรือเพิ่มแผน (ที่หลังกว่า)
   */
  private async baselines(
    vehicles: { id: string; createdAt: Date }[],
    plans: MaintenancePlan[],
  ): Promise<
    Map<
      string,
      Baseline & { pendingId: string | null; wo: Pick<WorkOrder, 'id' | 'woNo' | 'status'> | null }
    >
  > {
    const tx = this.db.tx;
    const vids = vehicles.map((v) => v.id);
    const pids = plans.map((p) => p.id);
    const out = new Map<
      string,
      Baseline & { pendingId: string | null; wo: Pick<WorkOrder, 'id' | 'woNo' | 'status'> | null }
    >();
    if (!vids.length || !pids.length) return out;
    const schedules = await tx.maintenanceSchedule.findMany({
      where: {
        vehicleId: { in: vids },
        maintenancePlanId: { in: pids },
        status: { in: ['PENDING', 'DONE'] },
      },
      include: { workOrder: { select: { id: true, woNo: true, status: true } } },
      orderBy: [{ doneAt: 'desc' }, { createdAt: 'desc' }],
    });
    const pending = new Map<string, (typeof schedules)[number]>();
    const done = new Map<string, (typeof schedules)[number]>();
    for (const s of schedules) {
      const k = `${s.vehicleId}|${s.maintenancePlanId}`;
      if (s.status === 'PENDING') pending.set(k, s);
      else if (!done.has(k)) done.set(k, s);
    }
    const need: { vehicleId: string; at: Date; key: string }[] = [];
    for (const v of vehicles)
      for (const p of plans) {
        const k = `${v.id}|${p.id}`;
        const pen = pending.get(k);
        const wo =
          pen?.workOrder && (OPEN_WO as readonly string[]).includes(pen.workOrder.status)
            ? pen.workOrder
            : null;
        if (pen && pen.lastDoneAt) {
          out.set(k, {
            km: num(pen.lastDoneKm),
            at: pen.lastDoneAt,
            fromWorkOrder: !!done.get(k),
            pendingId: pen.id,
            wo,
          });
          continue;
        }
        const d = done.get(k);
        if (d?.doneAt) {
          out.set(k, {
            km: num(d.doneKm),
            at: d.doneAt,
            fromWorkOrder: true,
            pendingId: pen?.id ?? null,
            wo,
          });
          continue;
        }
        const at = v.createdAt > p.createdAt ? v.createdAt : p.createdAt;
        need.push({ vehicleId: v.id, at, key: k });
        out.set(k, { km: null, at, fromWorkOrder: false, pendingId: pen?.id ?? null, wo });
      }
    const kms = await this.kmAt(need);
    for (const n of need)
      out.get(n.key)!.km = kms.get(`${n.vehicleId}|${n.at.toISOString()}`) ?? null;
    return out;
  }

  /** รายการครบกำหนด PM ทุกคัน × ทุกแผนที่ใช้กับประเภทรถนั้น (คำนวณตอนอ่าน) */
  async due(q: PmDueQuery): Promise<PmDueListDto> {
    const tx = this.db.tx;
    const now = this.clock.now();
    const today = bangkokToday(now);
    const vehicleWhere: Prisma.VehicleWhereInput = {
      deletedAt: null,
      ownership: 'OWN',
      status: { not: 'RETIRED' },
    };
    if (q.vehicleId)
      vehicleWhere.id =
        tryDecodeId('vehicle', q.vehicleId) ?? '00000000-0000-0000-0000-000000000000';
    const [vehicles, plans] = await Promise.all([
      tx.vehicle.findMany({
        where: vehicleWhere,
        include: { vehicleType: true },
        orderBy: { plateKey: 'asc' },
      }),
      tx.maintenancePlan.findMany({
        where: { status: 'ACTIVE' },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      }),
    ]);
    const base = await this.baselines(vehicles, plans);
    // กม./วัน เฉลี่ย 30 วัน (เลขไมล์ที่ยอมรับ)
    const since = new Date(now.getTime() - PM_AVG_WINDOW_DAYS * 86_400_000);
    const readings = vehicles.length
      ? await tx.vehicleOdometerReading.findMany({
          where: {
            vehicleId: { in: vehicles.map((v) => v.id) },
            status: 'ACCEPTED',
            readAt: { gte: since },
          },
          select: { vehicleId: true, readingKm: true, readAt: true },
        })
      : [];
    const byVehicle = new Map<string, { km: number; at: Date }[]>();
    for (const r of readings) {
      const a = byVehicle.get(r.vehicleId) ?? [];
      a.push({ km: Number(r.readingKm), at: r.readAt });
      byVehicle.set(r.vehicleId, a);
    }
    // ใน 30 วันมีเลขไมล์ไม่ถึง 2 ค่า → ใช้ 2 ค่าล่าสุดที่มี (รถที่วิ่งน้อย/บันทึกห่าง ยังประมาณวันได้)
    const sparse = vehicles.filter((v) => (byVehicle.get(v.id)?.length ?? 0) < 2).map((v) => v.id);
    if (sparse.length) {
      const last2 = await tx.$queryRaw<{ vid: string; km: Prisma.Decimal; at: Date }[]>`
        SELECT x.vid::text AS vid, x.reading_km AS km, x.read_at AS at FROM (
          SELECT r.vehicle_id AS vid, r.reading_km, r.read_at,
                 row_number() OVER (PARTITION BY r.vehicle_id ORDER BY r.read_at DESC, r.created_at DESC) AS n
            FROM vehicle_odometer_reading r
           WHERE r.vehicle_id = ANY(${sparse}::uuid[]) AND r.status = 'ACCEPTED') x
         WHERE x.n <= 2`;
      const fb = new Map<string, { km: number; at: Date }[]>();
      for (const r of last2)
        fb.set(r.vid, [...(fb.get(r.vid) ?? []), { km: Number(r.km), at: r.at }]);
      for (const [vid, a] of fb) byVehicle.set(vid, a);
    }
    const wanted = q.status ? new Set(q.status.split(',') as PmDueStatus[]) : null;
    const items: PmDueItemDto[] = [];
    for (const v of vehicles) {
      const avg = avgKmPerDay(byVehicle.get(v.id) ?? []);
      const currentKm = num(v.odometerKm);
      const stale =
        !v.odometerUpdatedAt ||
        now.getTime() - v.odometerUpdatedAt.getTime() > PM_ODOMETER_STALE_DAYS * 86_400_000;
      for (const p of plans) {
        if (p.vehicleTypeId !== null && p.vehicleTypeId !== v.vehicleTypeId) continue;
        const b = base.get(`${v.id}|${p.id}`)!;
        const d = computePmDue({
          rule: {
            intervalKm: p.intervalKm,
            intervalDays: p.intervalDays,
            leadKm: p.leadKm,
            leadDays: p.leadDays,
          },
          lastDoneKm: b.km,
          lastDoneOn: bangkokToday(b.at),
          currentKm,
          avgKmPerDay: avg,
          today,
          scheduled: !!b.wo,
        });
        // งานนับ กม. แต่รถยังไม่มีเลขไมล์ (หรือไม่รู้เลขไมล์จุดเริ่มรอบ) → คำนวณรอบ กม. ไม่ได้ ต้องให้ผู้ใช้เห็น
        const odometerMissing = p.intervalKm !== null && (currentKm === null || b.km === null);
        if (wanted && !wanted.has(d.status)) continue;
        if (
          q.withinDays !== undefined &&
          !(
            d.status === 'OVERDUE' ||
            d.status === 'DUE_SOON' ||
            odometerMissing ||
            (d.remainingDays !== null && d.remainingDays <= q.withinDays)
          )
        )
          continue;
        items.push({
          vehicle: {
            id: encodeId('vehicle', v.id),
            plate: v.plate,
            plateProvince: v.plateProvince,
            vehicleType: {
              id: encodeId('vehicleType', v.vehicleType.id),
              name: v.vehicleType.nameTh,
            },
            odometerKm: currentKm,
            avgKmPerDay: avg,
            odometerStale: stale,
          },
          plan: {
            id: encodeId('maintenancePlan', p.id),
            name: p.name,
            intervalKm: p.intervalKm,
            intervalDays: p.intervalDays,
            leadKm: p.leadKm,
            leadDays: p.leadDays,
          },
          status: d.status,
          lastDoneKm: b.km,
          lastDoneOn: bangkokToday(b.at),
          lastDoneFromWorkOrder: b.fromWorkOrder,
          odometerMissing,
          dueKm: d.dueKm,
          dueDate: d.dueDate,
          dueDateEstimated: d.dueDateEstimated,
          effectiveDate: d.effectiveDate,
          remainingKm: d.remainingKm,
          remainingDays: d.remainingDays,
          dueBy: d.dueBy,
          workOrder: b.wo
            ? { id: encodeId('workOrder', b.wo.id), woNo: b.wo.woNo, status: b.wo.status }
            : null,
        });
      }
    }
    items.sort(
      (a, b) =>
        (a.effectiveDate ?? '9999-12-31').localeCompare(b.effectiveDate ?? '9999-12-31') ||
        a.vehicle.plate.localeCompare(b.vehicle.plate),
    );
    return { today, data: items };
  }

  // ---------- เชื่อมใบสั่งซ่อม ----------

  /**
   * ก่อนเปิดใบสั่งซ่อมจาก PM: แผนต้องใช้งานอยู่และใช้กับประเภทรถคันนี้ · รอบนี้ยังไม่มีใบที่ยังไม่ปิด (409 `pm_already_scheduled`)
   * คืนกำหนดการ PENDING (สร้างใหม่พร้อม snapshot จุดเริ่ม/กำหนดครบ ถ้ายังไม่มี) — ผูกใบด้วย `attach()` หลังสร้างใบ
   */
  async prepareForWorkOrder(
    vehicle: { id: string; vehicleTypeId: string; createdAt: Date },
    planPublicId: string,
  ) {
    const tx = this.db.tx;
    const ctx = requestContext.require();
    const planId = tryDecodeId('maintenancePlan', planPublicId);
    const plan = planId ? await tx.maintenancePlan.findUnique({ where: { id: planId } }) : null;
    if (!plan) throw field422('maintenancePlanId', 'not_found', 'maintenance plan not found');
    if (plan.status !== 'ACTIVE')
      throw field422('maintenancePlanId', 'plan_inactive', 'maintenance plan is inactive');
    if (plan.vehicleTypeId !== null && plan.vehicleTypeId !== vehicle.vehicleTypeId)
      throw field422(
        'maintenancePlanId',
        'plan_not_for_vehicle',
        'plan does not apply to this vehicle type',
      );
    await lockKey(tx, `maintenance_schedule:${vehicle.id}:${plan.id}`);
    const b = (await this.baselines([vehicle], [plan])).get(`${vehicle.id}|${plan.id}`)!;
    if (b.wo)
      throw new ProblemException('conflict', 'this PM is already scheduled', [
        {
          field: 'maintenancePlanId',
          code: 'pm_already_scheduled',
          message: `work order ${b.wo.woNo} is already open for this PM`,
        },
      ]);
    const lastOn = bangkokToday(b.at);
    const d = computePmDue({
      rule: {
        intervalKm: plan.intervalKm,
        intervalDays: plan.intervalDays,
        leadKm: plan.leadKm,
        leadDays: plan.leadDays,
      },
      lastDoneKm: b.km,
      lastDoneOn: lastOn,
      currentKm: null,
      avgKmPerDay: null,
      today: bangkokToday(this.clock.now()),
      scheduled: false,
    });
    const snapshot = {
      lastDoneKm: b.km === null ? null : new Prisma.Decimal(b.km),
      lastDoneAt: b.at,
      dueKm: d.dueKm === null ? null : new Prisma.Decimal(d.dueKm),
      dueDate: d.dueDate ? new Date(`${d.dueDate}T00:00:00Z`) : null,
    };
    if (b.pendingId) {
      await tx.maintenanceSchedule.update({
        where: { id: b.pendingId },
        data: { ...snapshot, version: { increment: 1 } },
      });
      return { scheduleId: b.pendingId, plan };
    }
    const s = await tx.maintenanceSchedule.create({
      data: {
        tenantId: ctx.tenantId!,
        maintenancePlanId: plan.id,
        vehicleId: vehicle.id,
        ...snapshot,
        createdBy: ctx.actorId ?? null,
      },
    });
    return { scheduleId: s.id, plan };
  }

  async attach(scheduleId: string, workOrderId: string, woNo: string) {
    await this.db.tx.maintenanceSchedule.update({
      where: { id: scheduleId },
      data: { workOrderId, version: { increment: 1 } },
    });
    await this.audit.record({
      action: 'maintenance_schedule.work_order_opened',
      entityType: SCHEDULE,
      entityId: scheduleId,
      after: { workOrderId, woNo },
    });
  }

  /** ปิดใบสั่งซ่อม → รอบนี้ DONE · จุดเริ่มรอบถัดไป = เลขไมล์ในใบ (ไม่มี = เลขไมล์ปัจจุบันของรถ) + วันปิดงาน (FLT-061) */
  async completeFor(w: WorkOrder) {
    const tx = this.db.tx;
    const open = await tx.maintenanceSchedule.findMany({
      where: { workOrderId: w.id, status: 'PENDING' },
    });
    if (!open.length) return;
    const v = await tx.vehicle.findUnique({ where: { id: w.vehicleId } });
    const km = w.odometerKm ?? v?.odometerKm ?? null;
    const at = w.closedAt ?? this.clock.now();
    for (const s of open) {
      await tx.maintenanceSchedule.update({
        where: { id: s.id },
        data: { status: 'DONE', doneKm: km, doneAt: at, version: { increment: 1 } },
      });
      await this.audit.record({
        action: 'maintenance_schedule.completed',
        entityType: SCHEDULE,
        entityId: s.id,
        after: {
          status: 'DONE',
          workOrderId: w.id,
          woNo: w.woNo,
          doneKm: km === null ? null : Number(km),
          doneAt: at.toISOString(),
        },
      });
    }
  }

  /** ไม่อนุมัติ / ยกเลิก → ปลดใบออกจากรอบ (กลับ PENDING · docs/01 §4.6) */
  async releaseFor(w: WorkOrder) {
    const tx = this.db.tx;
    const open = await tx.maintenanceSchedule.findMany({
      where: { workOrderId: w.id, status: 'PENDING' },
    });
    for (const s of open) {
      await tx.maintenanceSchedule.update({
        where: { id: s.id },
        data: { workOrderId: null, version: { increment: 1 } },
      });
      await this.audit.record({
        action: 'maintenance_schedule.work_order_released',
        entityType: SCHEDULE,
        entityId: s.id,
        before: { workOrderId: w.id, woNo: w.woNo },
        after: { workOrderId: null, workOrderStatus: w.status },
      });
    }
  }
}
