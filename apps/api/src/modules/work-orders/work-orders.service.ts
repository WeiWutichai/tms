import { Injectable } from '@nestjs/common';
import {
  Prisma,
  type Driver,
  type StoredDocument,
  type Vehicle,
  type VehicleStatus,
  type WorkOrder,
} from '@prisma/client';
import {
  WORK_ORDER_EVENT_OMIT,
  WORK_ORDER_HOLDING_STATUSES,
  WORK_ORDER_REASON_MIN,
  WORK_ORDER_TRANSITIONS,
  workOrderActions,
  type WorkOrderEvent,
  type WorkOrderOrigin,
  type WorkOrderPriority,
  type WorkOrderStatus,
  type WorkOrderType,
  type WorkshopType,
} from '@tms/domain';
import { AuditService } from '../../audit/audit.service';
import { Clock } from '../../common/clock';
import { encodeId, tryDecodeId } from '../../common/ids';
import { likeEscape } from '../../common/ilike';
import { ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { DbService } from '../../db/db.service';
import { StateService } from '../../state/state.service';
import { lockKey } from '../master/master-kit';
import { NotificationEvents } from '../notifications/notification-events';
import { ReasonCodesService } from '../reason-codes/reason-codes.service';
import type { ReasonSnapshot } from '../reason-codes/snapshot';
import { issueNumber } from '../sequences/sequences.service';
import { actorNames } from '../stops/actor-names';
import { bangkokToday } from '../vehicle-documents/expiry';
import { plateNorm, VehiclesService } from '../vehicles/vehicles.service';
import { MaintenanceService } from '../maintenance/maintenance.service';
import { VendorsService } from '../vendors/vendors.service';
import type {
  WorkOrderDto,
  WorkOrderFileDto,
  WorkOrderListQuery,
  WorkOrderPageDto,
  WorkOrderSummaryDto,
} from './work-order.dto';

type Row = WorkOrder & {
  vehicle: Vehicle;
  vendor: { id: string; code: string; name: string } | null;
  maintenanceSchedule: { plan: { id: string; name: string } } | null;
  reportedByDriver: Driver | null;
  incident: { id: string; incidentNo: string } | null;
  dvirReports: { id: string; items: { photoDocumentIds: string[] }[] }[];
};
const INCLUDE = {
  vehicle: true,
  vendor: { select: { id: true, code: true, name: true } },
  maintenanceSchedule: { select: { plan: { select: { id: true, name: true } } } },
  reportedByDriver: true,
  incident: { select: { id: true, incidentNo: true } },
  // P2D-ST7-T01 ใบตรวจรถก่อนออกที่เปิด/ผูกใบนี้ — ลิงก์กลับ + รูปข้อบกพร่อง (อ่านจากใบตรวจ ไม่คัดลอกไฟล์)
  dvirReports: {
    select: { id: true, items: { where: { status: 'FAIL' }, select: { photoDocumentIds: true } } },
    orderBy: { inspectedAt: 'asc' },
  },
} as const;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PHOTO_MIME = ['image/png', 'image/jpeg', 'image/webp'];
const RECEIPT_MIME = ['application/pdf', ...PHOTO_MIME];
/** ไฟล์ที่ผูกกับใบสั่งซ่อมได้ (อัปโหลดผ่าน POST /v1/documents) — รูปอาการ / ใบเสร็จอู่ */
/** P2D-ST5-T03 รูปแจ้งปัญหาจากแอปคนขับ = ISSUE_PHOTO */
const PHOTO_KINDS = ['POD_PHOTO', 'ISSUE_PHOTO', 'OTHER'];
const RECEIPT_KINDS = ['RECEIPT', 'PDF', 'OTHER'];
const ENTITY = 'work_order';

const field422 = (field: string, code: string, message: string) =>
  new ProblemException('validation_failed', undefined, [{ field, code, message }]);
const money = (d: Prisma.Decimal | null) => (d === null ? null : d.toFixed(2));
const iso = (d: Date | null) => (d ? d.toISOString() : null);
const asDate = (s: string) => new Date(`${s}T00:00:00Z`);

/** ช่วงเดือนปัจจุบันตามเวลาไทย (UTC+7) → [เริ่ม, เริ่มเดือนถัดไป) เป็นเวลา UTC */
export function bangkokMonthRange(now: Date): { from: Date; to: Date; firstDay: string } {
  const today = bangkokToday(now);
  const [y, m] = today.split('-').map(Number) as [number, number];
  const from = new Date(Date.UTC(y, m - 1, 1) - 7 * 3600_000);
  const to = new Date(Date.UTC(m === 12 ? y + 1 : y, m === 12 ? 0 : m, 1) - 7 * 3600_000);
  return { from, to, firstDay: `${y}-${String(m).padStart(2, '0')}-01` };
}

/**
 * ข้อมูลแจ้งซ่อม — ทางเดียวของการเปิดใบ (หน้าเว็บ `POST /v1/work-orders` และแอปคนขับ `POST /v1/driver/issues` ภายหลัง — P2D-ST5-T03)
 * `vehicleId` / `reportedByDriverId` / `photoDocumentIds` เป็น uuid ภายใน (ผู้เรียกถอด id สาธารณะก่อน)
 */
export interface ReportWorkOrderInput {
  vehicleId: string;
  origin: WorkOrderOrigin;
  workType: WorkOrderType;
  symptom: string;
  priority?: WorkOrderPriority;
  photoDocumentIds?: string[];
  reportedVia: 'APP' | 'LINK' | 'WEB';
  reportedByDriverId?: string | null;
  /** id ฝั่งอุปกรณ์ — ส่งซ้ำได้ใบเดิม (docs/01 §5.5 idempotent) */
  clientEventId?: string | null;
  /** occurredAt ของอุปกรณ์ (ไม่ส่ง = เวลาที่รับ) */
  reportedAt?: Date;
  odometerKm?: number | null;
  workshopType?: WorkshopType | null;
  workshopName?: string | null;
  /** อู่ภายนอกจากทะเบียนผู้ขาย (uuid ภายใน — MD-180) · ส่ง = อู่ภายนอก + ชื่อ snapshot */
  vendorId?: string | null;
  /** เปิดจาก PM ครบกำหนด (`mpl_…`) → origin PM + ผูกกำหนดการ (docs/01 §3.8 `maintenance_schedule_id`) */
  maintenancePlanId?: string | null;
  estimatedAmount?: string | null;
  /** เปิดจากเคสอุบัติเหตุ (origin INCIDENT — P2D-ST5-T02 · docs/01 §3.8 `incident_id`) */
  incidentId?: string | null;
  /**
   * P2D-ST7-T01 เลขไมล์เป็นค่าบันทึกของใบเท่านั้น — ไม่ลงประวัติเลขไมล์ซ้ำ (ใบตรวจรถลงประวัติแหล่ง DVIR เองแล้ว)
   */
  odometerSnapshotOnly?: boolean;
}

/** ค่าที่ลง audit */
function auditView(w: WorkOrder): Record<string, unknown> {
  return {
    woNo: w.woNo,
    vehicleId: w.vehicleId,
    status: w.status,
    origin: w.origin,
    workType: w.workType,
    priority: w.priority,
    symptom: w.symptom,
    workshopType: w.workshopType,
    workshopName: w.workshopName,
    vendorId: w.vendorId,
    maintenanceScheduleId: w.maintenanceScheduleId,
    estimatedAmount: money(w.estimatedAmount),
    totalAmount: money(w.totalAmount),
    actualInAt: iso(w.actualInAt),
    actualOutAt: iso(w.actualOutAt),
    vendorInvoiceNo: w.vendorInvoiceNo,
    vendorInvoiceDocumentId: w.vendorInvoiceDocumentId,
    incidentId: w.incidentId,
  };
}

/**
 * ใบสั่งซ่อม (P2D-ST5-T01; docs/01 §3.8 + §4.6, docs/04 B2 ส่วน 4, spec/06 FLT-E · plan/14 DR-23 "ส่วนที่แอปต้องใช้")
 * - เปิดใบ = REPORTED (รออนุมัติ) + เลข WO + แจ้งผู้จ่ายงาน/ผู้อนุมัติ · รถบริษัทที่ยังไม่ปลดระวางเท่านั้น
 * - อนุมัติ/ไม่อนุมัติ = `work-orders:approve` · ผู้อนุมัติ ≠ ผู้แจ้ง (403 `self_approval_forbidden`) · อนุมัติต้องเลือกอู่
 * - เริ่มซ่อม → รถ MAINTENANCE (เก็บสถานะเดิม) · ซ่อมเสร็จ → คืนสถานะเดิมเมื่อไม่มีใบอื่นของรถที่ยังซ่อมอยู่ (FLT-086)
 * - ปิดงาน → `vehicle_cost` หมวด REPAIR 1 แถว (ยอดรวม > 0) · อู่ภายนอกต้องมีเลขที่ + ไฟล์ใบเสร็จ (FLT-083)
 * - ทุก transition: doc_status_history + domain event `work_order.status_changed` + audit (+ เหตุผลเมื่ออนุมัติ/ไม่อนุมัติ/ยกเลิก/ส่งกลับ)
 * - ไม่แยก VAT ของค่าซ่อม (docs ยังไม่กำหนด — OPEN)
 */
@Injectable()
export class WorkOrdersService {
  constructor(
    private readonly db: DbService,
    private readonly state: StateService,
    private readonly audit: AuditService,
    private readonly vehicles: VehiclesService,
    private readonly notify: NotificationEvents,
    private readonly clock: Clock,
    private readonly reasons: ReasonCodesService,
    private readonly vendors: VendorsService,
    private readonly maintenance: MaintenanceService,
  ) {}

  // ---------- อ่าน ----------

  async get(id: string): Promise<Row> {
    const w = await this.db.tx.workOrder.findUnique({ where: { id }, include: INCLUDE });
    if (!w) throw new ProblemException('not_found');
    return w;
  }

  async toDtos(rows: Row[]): Promise<WorkOrderDto[]> {
    const tx = this.db.tx;
    const fileIds = [
      ...new Set(
        rows.flatMap((r) => [
          ...r.symptomPhotoDocumentIds,
          ...r.dvirReports.flatMap((d) => d.items.flatMap((i) => i.photoDocumentIds)),
          ...(r.vendorInvoiceDocumentId ? [r.vendorInvoiceDocumentId] : []),
        ]),
      ),
    ];
    const files = new Map<string, StoredDocument>(
      fileIds.length
        ? (await tx.storedDocument.findMany({ where: { id: { in: fileIds } } })).map((d) => [
            d.id,
            d,
          ])
        : [],
    );
    const names = await actorNames(
      tx,
      rows.flatMap((r) => [r.reportedBy, r.approvedBy, r.closedBy]),
    );
    const person = (id: string | null) =>
      id
        ? {
            id: UUID_RE.test(id) ? encodeId('user', id) : id,
            name: names.get(id) ?? null,
          }
        : null;
    const file = (id: string): WorkOrderFileDto | null => {
      const f = files.get(id);
      return f
        ? {
            id: encodeId('document', f.id),
            filename: f.filename,
            mime: f.mimeType,
            bytes: f.sizeBytes,
          }
        : null;
    };
    return rows.map((w) => ({
      id: encodeId('workOrder', w.id),
      woNo: w.woNo,
      vehicle: {
        id: encodeId('vehicle', w.vehicle.id),
        plate: w.vehicle.plate,
        plateProvince: w.vehicle.plateProvince,
      },
      status: w.status,
      origin: w.origin as WorkOrderOrigin,
      workType: w.workType as WorkOrderType,
      incidentId: w.incident ? encodeId('incident', w.incident.id) : null,
      incidentNo: w.incident?.incidentNo ?? null,
      priority: w.priority as WorkOrderPriority,
      symptom: w.symptom,
      photos: [
        ...w.symptomPhotoDocumentIds,
        // รูปจากใบตรวจ: เฉพาะที่อัปโหลดเสร็จ (แอปอาจยังส่งไม่ครบ)
        ...w.dvirReports
          .flatMap((d) => d.items.flatMap((i) => i.photoDocumentIds))
          .filter((id) => files.get(id)?.status === 'READY'),
      ].flatMap((id) => {
        const f = file(id);
        return f ? [f] : [];
      }),
      dvirReportId: w.dvirReports[0] ? encodeId('dvirReport', w.dvirReports[0].id) : null,
      reportedVia: w.reportedVia as WorkOrderDto['reportedVia'],
      reportedAt: w.reportedAt.toISOString(),
      reportedBy: w.reportedByDriverId ? null : person(w.reportedBy),
      reportedByDriver: w.reportedByDriver
        ? { id: encodeId('driver', w.reportedByDriver.id), name: w.reportedByDriver.name }
        : null,
      workshopType: w.workshopType as WorkshopType | null,
      workshopName: w.workshopName,
      vendor: w.vendor
        ? { id: encodeId('vendor', w.vendor.id), code: w.vendor.code, name: w.vendor.name }
        : null,
      maintenancePlan: w.maintenanceSchedule
        ? {
            id: encodeId('maintenancePlan', w.maintenanceSchedule.plan.id),
            name: w.maintenanceSchedule.plan.name,
          }
        : null,
      odometerKm: w.odometerKm === null ? null : Number(w.odometerKm),
      estimatedAmount: money(w.estimatedAmount),
      totalAmount: money(w.totalAmount),
      actualInAt: iso(w.actualInAt),
      actualOutAt: iso(w.actualOutAt),
      approvedBy: person(w.approvedBy),
      approvedAt: iso(w.approvedAt),
      approvalNote: w.approvalNote,
      rejectReason: w.rejectedReasonSnapshot
        ? {
            reasonCodeId: encodeId(
              'reasonCode',
              (w.rejectedReasonSnapshot as unknown as ReasonSnapshot).sourceId,
            ),
            code: (w.rejectedReasonSnapshot as unknown as ReasonSnapshot).code,
            label: (w.rejectedReasonSnapshot as unknown as ReasonSnapshot).label,
            note: w.rejectedReason,
          }
        : null,
      cancelledReason: w.cancelledReason,
      vendorInvoiceNo: w.vendorInvoiceNo,
      vendorInvoice: w.vendorInvoiceDocumentId ? file(w.vendorInvoiceDocumentId) : null,
      closedBy: person(w.closedBy),
      closedAt: iso(w.closedAt),
      actions: workOrderActions(w.status),
      version: w.version,
      createdAt: w.createdAt.toISOString(),
      updatedAt: w.updatedAt.toISOString(),
    }));
  }

  private where(q: WorkOrderListQuery): Prisma.WorkOrderWhereInput[] {
    const and: Prisma.WorkOrderWhereInput[] = [];
    if (q.status) and.push({ status: { in: q.status.split(',') as WorkOrderStatus[] } });
    if (q.workType) and.push({ workType: { in: q.workType.split(',') } });
    if (q.origin) and.push({ origin: { in: q.origin.split(',') } });
    if (q.vehicleId) {
      const vid = tryDecodeId('vehicle', q.vehicleId);
      and.push({ vehicleId: vid ?? '00000000-0000-0000-0000-000000000000' });
    }
    if (q.incidentId)
      and.push({
        incidentId:
          q.incidentId === 'none'
            ? null
            : (tryDecodeId('incident', q.incidentId) ?? '00000000-0000-0000-0000-000000000000'),
      });
    if (q.vendorId)
      and.push({
        vendorId: tryDecodeId('vendor', q.vendorId) ?? '00000000-0000-0000-0000-000000000000',
      });
    if (q.woNo?.trim())
      and.push({ woNo: { contains: likeEscape(q.woNo.trim()), mode: 'insensitive' } });
    if (q.symptom?.trim())
      and.push({ symptom: { contains: likeEscape(q.symptom.trim()), mode: 'insensitive' } });
    if (q.workshop?.trim()) {
      const w = q.workshop.trim();
      // "ภายใน" = อู่ภายใน (ต้นแบบแสดงคำนี้ในคอลัมน์อู่)
      and.push(
        'ภายใน'.includes(w)
          ? {
              OR: [
                { workshopType: 'INTERNAL' },
                { workshopName: { contains: likeEscape(w), mode: 'insensitive' } },
              ],
            }
          : { workshopName: { contains: likeEscape(w), mode: 'insensitive' } },
      );
    }
    if (q.plate) {
      const p = plateNorm(q.plate);
      if (p) and.push({ vehicle: { plateNorm: { contains: likeEscape(p) } } });
    }
    if (q.period) {
      const m = bangkokMonthRange(this.clock.now());
      and.push(
        q.period === 'done_month'
          ? { status: { in: ['DONE', 'CLOSED'] }, actualOutAt: { gte: m.from, lt: m.to } }
          : { status: 'CLOSED', closedAt: { gte: m.from, lt: m.to } },
      );
    }
    return and;
  }

  /** รายการ — ใหม่สุดก่อน (reportedAt, id) keyset */
  async list(q: WorkOrderListQuery): Promise<WorkOrderPageDto> {
    const limit = q.limit ?? 50;
    const and = this.where(q);
    if (q.cursor) {
      let c: { k: string; i: string };
      try {
        c = JSON.parse(Buffer.from(q.cursor, 'base64url').toString('utf8')) as typeof c;
        if (
          typeof c.k !== 'string' ||
          Number.isNaN(Date.parse(c.k)) ||
          typeof c.i !== 'string' ||
          !UUID_RE.test(c.i)
        )
          throw new Error();
      } catch {
        throw field422('cursor', 'invalid_cursor', 'cursor is invalid');
      }
      const k = new Date(c.k);
      and.push({ OR: [{ reportedAt: { lt: k } }, { reportedAt: k, id: { lt: c.i } }] });
    }
    const rows = await this.db.tx.workOrder.findMany({
      where: { AND: and },
      include: INCLUDE,
      orderBy: [{ reportedAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const hasMore = rows.length > limit;
    const slice = hasMore ? rows.slice(0, limit) : rows;
    const last = slice[slice.length - 1];
    return {
      data: await this.toDtos(slice),
      nextCursor:
        hasMore && last
          ? Buffer.from(JSON.stringify({ k: last.reportedAt.toISOString(), i: last.id })).toString(
              'base64url',
            )
          : null,
      hasMore,
    };
  }

  /** ตัวนับหน้า (ต้นแบบ kpisF('wo') + แท็บตามสถานะ) */
  async summary(): Promise<WorkOrderSummaryDto> {
    const tx = this.db.tx;
    const g = await tx.workOrder.groupBy({ by: ['status'], _count: { _all: true } });
    const n = (s: WorkOrderStatus) => g.find((x) => x.status === s)?._count._all ?? 0;
    const m = bangkokMonthRange(this.clock.now());
    const doneThisMonth = await tx.workOrder.count({
      where: { status: { in: ['DONE', 'CLOSED'] }, actualOutAt: { gte: m.from, lt: m.to } },
    });
    const closedThisMonth = await tx.workOrder.count({
      where: { status: 'CLOSED', closedAt: { gte: m.from, lt: m.to } },
    });
    // ค่าซ่อมเดือนนี้ = ledger (docs/01 §3.8 "ทุกบาทไหลลง vehicle_cost") — วันของรายการ = วันปิดงาน (เวลาไทย)
    const cost = await tx.vehicleCost.aggregate({
      _sum: { amount: true },
      where: {
        category: 'REPAIR',
        sourceType: ENTITY,
        occurredOn: { gte: asDate(m.firstDay), lt: asDate(bangkokToday(m.to)) },
      },
    });
    return {
      total: g.reduce((a, x) => a + x._count._all, 0),
      reported: n('REPORTED'),
      approved: n('APPROVED'),
      inProgress: n('IN_PROGRESS'),
      done: n('DONE'),
      closed: n('CLOSED'),
      rejected: n('REJECTED'),
      cancelled: n('CANCELLED'),
      doneThisMonth,
      closedThisMonth,
      costThisMonth: (cost._sum.amount ?? new Prisma.Decimal(0)).toFixed(2),
    };
  }

  // ---------- เขียน ----------

  /**
   * อู่ของใบ (docs/04 B2 ข้อ 4 "อู่ภายใน / อู่ภายนอก (vendor)") — อู่ภายนอกเลือกจากทะเบียนผู้ขาย (MD-180):
   * ส่ง `vendorId` = อู่ภายนอก + ชื่อ snapshot · อู่ภายในล้างผู้ขาย
   * `workshopName` อย่างเดียว (ไม่มีผู้ขาย) = รูปแบบเดิมก่อนมีทะเบียนผู้ขาย — ยังรับเพื่อไม่ทำให้ client เดิมพัง [DECISION spec/12 §3]
   * `vendorId` = uuid ภายใน (`undefined` = ไม่ส่ง · `null` = ล้าง)
   */
  private async workshop(
    type: WorkshopType | null,
    vendorId: string | null | undefined,
    name: string | null | undefined,
    current: WorkOrder | null,
  ): Promise<{ type: WorkshopType | null; name: string | null; vendorId: string | null }> {
    if (vendorId && type === 'INTERNAL')
      throw field422('vendorId', 'internal_workshop', 'an internal workshop has no vendor');
    const t: WorkshopType | null = vendorId ? 'EXTERNAL' : type;
    if (t !== 'EXTERNAL') return { type: t, name: null, vendorId: null };
    if (vendorId) {
      const v = await this.vendors.forWorkOrder(vendorId);
      return { type: t, name: v.name, vendorId: v.id };
    }
    if (name) return { type: t, name, vendorId: null };
    // ไม่ได้ส่งผู้ขายใหม่ — คงผู้ขาย/ชื่อเดิมของใบ (เช่น อนุมัติใบที่เลือกอู่ไว้แล้ว)
    if (vendorId === undefined && name === undefined && current?.workshopType === 'EXTERNAL')
      return { type: t, name: current.workshopName, vendorId: current.vendorId };
    throw field422('vendorId', 'required', 'choose a vendor for an external workshop');
  }

  /** รถที่เปิดใบได้: รถบริษัท ไม่ปลดระวาง ไม่ถูกลบ (docs/01 §3.8 "รถร่วม … ไม่มี work order") */
  private async vehicleFor(id: string): Promise<Vehicle> {
    const v = await this.db.tx.vehicle.findFirst({ where: { id, deletedAt: null } });
    if (!v) throw field422('vehicleId', 'not_found', 'vehicle not found');
    if (v.ownership !== 'OWN')
      throw field422(
        'vehicleId',
        'subcontract_vehicle',
        'work orders are for company vehicles only (subcontract vehicles have none)',
      );
    if (v.status === 'RETIRED')
      throw field422('vehicleId', 'vehicle_retired', 'vehicle is retired');
    return v;
  }

  /** ไฟล์แนบ: ของ tenant นี้ (RLS) อัปโหลดเสร็จแล้ว ชนิด/ไฟล์ตรง ยังไม่ผูกกับรายการอื่น (หรือผูกกับใบนี้อยู่แล้ว) */
  private async files(
    field: string,
    ids: string[],
    kinds: string[],
    mimes: string[],
    selfId?: string,
  ): Promise<StoredDocument[]> {
    if (!ids.length) return [];
    const docs = await this.db.tx.storedDocument.findMany({ where: { id: { in: ids } } });
    if (docs.length !== ids.length) throw field422(field, 'not_found', 'document not found');
    if (
      docs.some(
        (d) => d.status !== 'READY' || !kinds.includes(d.kind) || !mimes.includes(d.mimeType),
      )
    )
      throw field422(field, 'invalid_file', `files must be uploaded ${kinds.join('/')} documents`);
    if (
      docs.some(
        (d) =>
          (d.entityType !== null && d.entityType !== ENTITY) ||
          (d.entityId !== null && d.entityId !== selfId),
      )
    )
      throw field422(field, 'file_in_use', 'file is already attached to another record');
    return docs;
  }

  private async link(ids: string[], woId: string, field: string) {
    if (!ids.length) return;
    const r = await this.db.tx.storedDocument.updateMany({
      where: { id: { in: ids }, OR: [{ entityId: null }, { entityId: woId }] },
      data: { entityType: ENTITY, entityId: woId },
    });
    if (r.count !== ids.length)
      throw field422(field, 'file_in_use', 'file is already attached to another record');
  }

  /** ชุดเลข WO (`WO-YYMM-NNNN` — spec/06 FLT-E) สร้างเมื่อยังไม่มี (tenant เดิมก่อน P2D-ST5-T01) */
  private async woNumber(tenantId: string, at: Date): Promise<string> {
    const tx = this.db.tx;
    await tx.documentSeries.upsert({
      where: { tenantId_docType: { tenantId, docType: 'WO' } },
      create: { tenantId, docType: 'WO', prefix: 'WO-', resetPolicy: 'MONTHLY', perBranch: false },
      update: {},
    });
    return issueNumber(tx, tenantId, { docType: 'WO', at });
  }

  /**
   * เปิดใบสั่งซ่อม (REPORTED) — ทางเดียวของทุกที่มา (เว็บ / แอปคนขับ / DVIR / อุบัติเหตุ)
   * `clientEventId` ซ้ำ = คืนใบเดิม (`created: false`) ไม่เปิดใบใหม่ ไม่แจ้งซ้ำ
   */
  async report(input: ReportWorkOrderInput): Promise<{ row: Row; created: boolean }> {
    const tx = this.db.tx;
    const ctx = requestContext.require();
    if (input.clientEventId) {
      await lockKey(tx, `work_order.client:${input.clientEventId}`);
      const dup = await tx.workOrder.findUnique({
        where: {
          tenantId_clientEventId: { tenantId: ctx.tenantId!, clientEventId: input.clientEventId },
        },
        include: INCLUDE,
      });
      if (dup) return { row: dup, created: false };
    }
    const v = await this.vehicleFor(input.vehicleId);
    const shop = await this.workshop(
      input.workshopType ?? null,
      input.vendorId,
      input.workshopName,
      null,
    );
    const workshopType = shop.type;
    const workshopName = shop.name;
    // เปิดจาก PM ครบกำหนด (docs/04 B2 ข้อ 4 "เปิดจาก: PM ครบกำหนด") — ประเภทงานต้องเป็น PM
    let pm: { scheduleId: string } | null = null;
    if (input.maintenancePlanId) {
      if (input.workType !== 'PM')
        throw field422('workType', 'pm_work_type', 'work orders opened from a PM plan must be PM');
      pm = await this.maintenance.prepareForWorkOrder(v, input.maintenancePlanId);
    }
    const photoIds = [...new Set(input.photoDocumentIds ?? [])];
    await this.files('photoDocumentIds', photoIds, PHOTO_KINDS, PHOTO_MIME);
    if (input.reportedByDriverId) {
      const d = await tx.driver.findFirst({
        where: { id: input.reportedByDriverId, deletedAt: null },
      });
      if (!d) throw field422('reportedByDriverId', 'not_found', 'driver not found');
    }
    const now = this.clock.now();
    const reportedAt = input.reportedAt ?? now;
    if (reportedAt.getTime() > now.getTime() + 5 * 60_000)
      throw field422('reportedAt', 'future', 'reportedAt must not be in the future');
    const woNo = await this.woNumber(ctx.tenantId!, now);
    const created = await tx.workOrder.create({
      data: {
        tenantId: ctx.tenantId!,
        woNo,
        vehicleId: v.id,
        origin: pm ? 'PM' : input.origin,
        workType: input.workType,
        maintenanceScheduleId: pm?.scheduleId ?? null,
        incidentId: input.incidentId ?? null,
        reportedByDriverId: input.reportedByDriverId ?? null,
        reportedVia: input.reportedVia,
        reportedBy: ctx.actorId ?? null,
        reportedAt,
        clientEventId: input.clientEventId ?? null,
        symptom: input.symptom,
        symptomPhotoDocumentIds: photoIds,
        priority: input.priority ?? 'NORMAL',
        workshopType,
        workshopName,
        vendorId: shop.vendorId,
        // เลขไมล์เฉพาะที่ผู้แจ้งกรอก (ไม่เดาจากเลขไมล์ปัจจุบันของรถ)
        odometerKm:
          input.odometerKm !== undefined && input.odometerKm !== null
            ? new Prisma.Decimal(input.odometerKm)
            : null,
        estimatedAmount: input.estimatedAmount ? new Prisma.Decimal(input.estimatedAmount) : null,
        createdBy: ctx.actorId ?? null,
      },
      include: INCLUDE,
    });
    await this.link(photoIds, created.id, 'photoDocumentIds');
    if (pm) await this.maintenance.attach(pm.scheduleId, created.id, woNo);
    // docs/01 §3.8: เลขไมล์ของใบ → vehicle.odometer_km (ประวัติเลขไมล์แหล่ง WORK_ORDER — กฎไม่ถอยหลังเดียวกับบันทึกมือ)
    if (input.odometerKm !== undefined && input.odometerKm !== null && !input.odometerSnapshotOnly)
      await this.vehicles.recordFromWorkOrder(v.id, input.odometerKm, reportedAt, woNo);
    await this.audit.record({
      action: 'work_order.created',
      entityType: ENTITY,
      entityId: created.id,
      after: auditView(created),
    });
    const [dto] = await this.toDtos([created]);
    await tx.domainEvent.create({
      data: {
        tenantId: ctx.tenantId!,
        type: 'work_order.created',
        entityType: ENTITY,
        localId: created.id,
        snapshot: dto as unknown as Prisma.InputJsonValue,
        previousAttributes: {},
        requestId: ctx.requestId ?? null,
        actorId: ctx.actorId ?? null,
      },
    });
    await this.notify.workOrderReported(tx, {
      tenantId: ctx.tenantId!,
      workOrderId: created.id,
      woNo,
      plate: v.plate,
      symptom: input.symptom,
      driver: created.reportedByDriver?.name ?? null,
      urgent: created.priority === 'URGENT',
    });
    return { row: created, created: true };
  }

  /**
   * P2D-ST5-T03 รูปอาการจากแอปคนขับที่อัปโหลดเสร็จทีหลัง (แจ้งรถเสียออฟไลน์) → เพิ่มใน `symptom_photo_document_ids` + ผูกไฟล์ ·
   * version +1 · audit · ใบที่จบแล้ว (CLOSED/REJECTED/CANCELLED — trigger กันแก้) = ไม่แก้ (รูปยังอยู่ที่เรื่องแจ้งปัญหา)
   */
  async attachDriverPhotos(woId: string, docIds: string[]): Promise<string[]> {
    const tx = this.db.tx;
    await tx.$queryRaw`SELECT id FROM work_order WHERE id = ${woId}::uuid FOR UPDATE`;
    const w = await tx.workOrder.findUnique({ where: { id: woId } });
    if (!w || ['CLOSED', 'REJECTED', 'CANCELLED'].includes(w.status)) return [];
    const docs = await tx.storedDocument.findMany({ where: { id: { in: docIds } } });
    const ok = docs
      .filter(
        (d) =>
          d.status === 'READY' &&
          PHOTO_KINDS.includes(d.kind) &&
          PHOTO_MIME.includes(d.mimeType) &&
          d.entityId === null &&
          !w.symptomPhotoDocumentIds.includes(d.id),
      )
      .map((d) => d.id);
    if (!ok.length) return [];
    await tx.storedDocument.updateMany({
      where: { id: { in: ok }, entityId: null },
      data: { entityType: ENTITY, entityId: woId },
    });
    await tx.workOrder.update({
      where: { id: woId },
      data: {
        symptomPhotoDocumentIds: [...w.symptomPhotoDocumentIds, ...ok],
        version: { increment: 1 },
      },
    });
    await this.audit.record({
      action: 'work_order.photos_added',
      entityType: ENTITY,
      entityId: woId,
      after: { photoDocumentIds: ok },
    });
    return ok;
  }

  /** ผู้อนุมัติ ≠ ผู้แจ้ง (docs/01 §4.6 APPROVED "approved_by ≠ ผู้แจ้ง") — เฉพาะการอนุมัติ · ไม่อนุมัติใช้สิทธิ์ตามปกติ */
  private assertActor(w: WorkOrder, event: WorkOrderEvent) {
    if (event !== 'approve') return;
    const ctx = requestContext.require();
    if (ctx.actorId && w.reportedBy && ctx.actorId === w.reportedBy && !w.reportedByDriverId)
      throw new ProblemException('self_approval_forbidden');
  }

  /**
   * เปลี่ยนสถานะ 1 ครั้ง (docs/01 §4.6) — lock ใบ + ตรวจ version (If-Match) → state machine → ผลข้างเคียงใน transaction เดียว
   * `data(to)` = ค่าที่เขียนเพิ่มของ event นั้น
   */
  private async move(
    id: string,
    event: WorkOrderEvent,
    opts: {
      reason?: string;
      reasonCodeId?: string;
      expected?: number;
      data?: (w: Row) => Promise<Prisma.WorkOrderUncheckedUpdateInput>;
      after?: (before: Row, w: Row) => Promise<void>;
    },
  ): Promise<Row> {
    const tx = this.db.tx;
    await tx.$queryRaw`SELECT id FROM work_order WHERE id = ${id}::uuid FOR UPDATE`;
    const w = await this.get(id);
    if (opts.expected !== undefined && opts.expected !== w.version)
      throw new ProblemException('precondition_failed');
    const min = WORK_ORDER_REASON_MIN[event];
    if (min !== undefined && (opts.reason ?? '').length < min)
      throw field422('reason', 'too_short', `reason must be at least ${min} characters`);
    this.assertActor(w, event);
    let updated!: Row;
    await this.state.transition(tx, {
      docType: ENTITY,
      docId: id,
      table: WORK_ORDER_TRANSITIONS,
      from: w.status,
      event,
      note: opts.reason ?? null,
      reasonCodeId: opts.reasonCodeId ?? null,
      eventType: 'work_order.status_changed',
      apply: async (to) => {
        const extra = opts.data ? await opts.data(w) : {};
        const r = await tx.workOrder.updateMany({
          where: { id, version: w.version },
          data: { ...extra, status: to, version: { increment: 1 } },
        });
        if (r.count !== 1) throw new ProblemException('precondition_failed');
        updated = await this.get(id);
        await this.audit.changed(
          `work_order.${AUDIT_VERB[event]}`,
          ENTITY,
          id,
          auditView(w),
          auditView(updated),
          opts.reason,
        );
        // data.object ของ webhook = DTO ของ REST − ยอดเงิน (event-registry WORK_ORDER_EVENT_OMIT)
        const [dto] = await this.toDtos([updated]);
        const obj = { ...dto } as Record<string, unknown>;
        for (const k of WORK_ORDER_EVENT_OMIT) delete obj[k];
        return obj;
      },
    });
    if (opts.after) await opts.after(w, updated);
    return updated;
  }

  async approve(
    id: string,
    input: {
      reason: string;
      workshopType?: WorkshopType;
      workshopName?: string | null;
      vendorId?: string | null;
      estimatedAmount?: string | null;
    },
    expected?: number,
  ): Promise<Row> {
    const vendorId =
      input.vendorId === undefined || input.vendorId === null
        ? input.vendorId
        : (tryDecodeId('vendor', input.vendorId) ?? '00000000-0000-0000-0000-000000000000');
    return this.move(id, 'approve', {
      reason: input.reason,
      ...(expected !== undefined ? { expected } : {}),
      data: async (w) => {
        // เลือกอู่ใหม่ตอนอนุมัติ (ผู้ขาย/ชื่อ/ประเภท) → ใช้ค่าใหม่ · ไม่ส่ง = ค่าเดิมของใบ
        const chosen =
          input.workshopType !== undefined ||
          vendorId !== undefined ||
          input.workshopName !== undefined;
        const shop = chosen
          ? await this.workshop(
              input.workshopType ??
                (vendorId ? 'EXTERNAL' : (w.workshopType as WorkshopType | null)),
              vendorId,
              input.workshopName,
              w,
            )
          : {
              type: w.workshopType as WorkshopType | null,
              name: w.workshopName,
              vendorId: w.vendorId,
            };
        if (!shop.type)
          throw field422(
            'workshopType',
            'required',
            'choose an internal or external workshop to approve',
          );
        const ctx = requestContext.require();
        return {
          workshopType: shop.type,
          workshopName: shop.name,
          vendorId: shop.vendorId,
          ...(input.estimatedAmount !== undefined
            ? {
                estimatedAmount:
                  input.estimatedAmount === null ? null : new Prisma.Decimal(input.estimatedAmount),
              }
            : {}),
          approvedBy: ctx.actorId ?? null,
          approvedAt: this.clock.now(),
          approvalNote: input.reason,
        };
      },
    });
  }

  /**
   * ไม่อนุมัติ (REPORTED → REJECTED) — docs/01 §4.6 "reason_code (WORK_ORDER_REJECT)": เลือกเหตุผลมาตรฐาน + รายละเอียด
   * (บังคับเมื่อเหตุผลตั้ง "ต้องมีหมายเหตุ") · ข้อความ + หมายเหตุรวม ≥ 10 ตัวอักษร (MD-222) · snapshot ลงใบ (ไม่ join master ตอนแสดง)
   */
  async reject(
    id: string,
    input: { reasonCodeId: string; note?: string | null },
    expected?: number,
  ): Promise<Row> {
    await this.get(id); // ใบของบริษัทอื่น/ไม่มี → 404 ก่อนตรวจเหตุผล
    const snap = await this.reasons.snapshotFor(input.reasonCodeId, 'WORK_ORDER_REJECT');
    const note = (input.note ?? '').trim();
    if (snap.flags.requiresNote && !note)
      throw field422('note', 'note_required', 'this reason requires a note');
    const reason = note ? `${snap.label} — ${note}` : snap.label;
    if (reason.length < 10)
      throw field422('note', 'too_short', 'reason + note must be at least 10 characters');
    return this.move(id, 'reject', {
      reason,
      reasonCodeId: snap.sourceId,
      ...(expected !== undefined ? { expected } : {}),
      data: async () => ({
        rejectedReasonCodeId: snap.sourceId,
        rejectedReasonSnapshot: snap as unknown as Prisma.InputJsonValue,
        rejectedReason: note || null,
      }),
      after: async (_b, w) => this.maintenance.releaseFor(w),
    });
  }

  cancel(id: string, reason: string, expected?: number): Promise<Row> {
    return this.move(id, 'cancel', {
      reason,
      ...(expected !== undefined ? { expected } : {}),
      data: async () => ({ cancelledReason: reason }),
      after: async (_b, w) => this.maintenance.releaseFor(w),
    });
  }

  /** เริ่มซ่อม (รถเข้าอู่) → รถ MAINTENANCE · เก็บสถานะเดิมไว้คืนตอนปิดงาน */
  start(id: string, expected?: number): Promise<Row> {
    return this.move(id, 'start', {
      ...(expected !== undefined ? { expected } : {}),
      data: async (w) => ({
        actualInAt: this.clock.now(),
        vehicleStatusBefore: await this.holdVehicle(w),
      }),
    });
  }

  /** ตรวจรับไม่ผ่าน (DONE → IN_PROGRESS) — เหตุผลบังคับ · รถยังอยู่ในซ่อม (คืนตอนปิดงาน) · สถานะเดิมที่เก็บไว้คงเดิม */
  rework(id: string, reason: string, expected?: number): Promise<Row> {
    return this.move(id, 'rework', {
      reason,
      ...(expected !== undefined ? { expected } : {}),
      data: async () => ({ actualOutAt: null }),
    });
  }

  /** ซ่อมเสร็จ (รถออกจากอู่) — รถยังเป็น "ซ่อม" จนปิดงาน (docs/01 §3.8 + docs/04 B2 "กลับพร้อมเมื่อปิด") */
  complete(id: string, expected?: number): Promise<Row> {
    return this.move(id, 'complete', {
      ...(expected !== undefined ? { expected } : {}),
      data: async () => ({ actualOutAt: this.clock.now() }),
    });
  }

  /** ปิดงาน → vehicle_cost หมวด REPAIR (ยอด > 0) · อู่ภายนอกต้องมีเลขที่ + ไฟล์ใบเสร็จ (FLT-083) */
  close(
    id: string,
    input: {
      totalAmount: string;
      vendorInvoiceNo?: string | null;
      vendorInvoiceDocumentId?: string | null;
    },
    expected?: number,
  ): Promise<Row> {
    const receiptId = input.vendorInvoiceDocumentId
      ? tryDecodeId('document', input.vendorInvoiceDocumentId)
      : null;
    if (input.vendorInvoiceDocumentId && !receiptId)
      throw field422('vendorInvoiceDocumentId', 'not_found', 'document not found');
    return this.move(id, 'close', {
      ...(expected !== undefined ? { expected } : {}),
      data: async (w) => {
        const external = w.workshopType === 'EXTERNAL';
        const docId = receiptId ?? w.vendorInvoiceDocumentId;
        const no = input.vendorInvoiceNo ?? w.vendorInvoiceNo;
        if (external && !no)
          throw field422(
            'vendorInvoiceNo',
            'required',
            'vendor invoice/receipt number is required',
          );
        if (external && !docId)
          throw field422(
            'vendorInvoiceDocumentId',
            'required',
            'attach the workshop receipt/invoice before closing',
          );
        if (receiptId) {
          await this.files('vendorInvoiceDocumentId', [receiptId], RECEIPT_KINDS, RECEIPT_MIME, id);
          await this.link([receiptId], id, 'vendorInvoiceDocumentId');
        }
        const ctx = requestContext.require();
        return {
          totalAmount: new Prisma.Decimal(input.totalAmount),
          vendorInvoiceNo: no ?? null,
          vendorInvoiceDocumentId: docId ?? null,
          closedBy: ctx.actorId ?? null,
          closedAt: this.clock.now(),
        };
      },
      after: async (_b, w) => {
        await this.releaseVehicle(w);
        // PM: รอบนี้เสร็จ → รอบถัดไปเริ่มจาก กม./วันที่ทำ (FLT-061)
        await this.maintenance.completeFor(w);
        if (!w.totalAmount || w.totalAmount.isZero()) return;
        const ctx = requestContext.require();
        await this.db.tx.vehicleCost.create({
          data: {
            tenantId: ctx.tenantId!,
            vehicleId: w.vehicleId,
            category: 'REPAIR',
            amount: w.totalAmount,
            occurredOn: asDate(bangkokToday(w.closedAt ?? this.clock.now())),
            sourceType: ENTITY,
            sourceId: w.id,
            note: w.woNo,
            createdBy: ctx.actorId ?? null,
          },
        });
      },
    });
  }

  // ---------- สถานะรถ ----------

  /** ใบอื่นของรถคันเดียวกันที่ยังทำให้รถอยู่ในซ่อม (เข้าอู่แล้ว ยังไม่ปิด: IN_PROGRESS / DONE) */
  private otherHolding(w: WorkOrder) {
    return this.db.tx.workOrder.findFirst({
      where: {
        vehicleId: w.vehicleId,
        status: { in: [...WORK_ORDER_HOLDING_STATUSES] },
        id: { not: w.id },
      },
      orderBy: { actualInAt: 'asc' },
    });
  }

  /**
   * รถเข้าซ่อม → MAINTENANCE (lock ต่อรถ — เริ่มซ่อม/ปิดงานของหลายใบบนรถคันเดียวกันเข้าคิว)
   * คืน "สถานะที่จะคืนตอนปิดงาน": มีใบอื่นซ่อมอยู่ = ใช้ค่าของใบนั้น (รถเป็น MAINTENANCE เพราะใบนั้น ไม่ใช่สถานะเดิม)
   */
  private async holdVehicle(w: Row): Promise<VehicleStatus> {
    await lockKey(this.db.tx, `work_order.vehicle:${w.vehicleId}`);
    const other = await this.otherHolding(w);
    const v = await this.db.tx.vehicle.findUniqueOrThrow({ where: { id: w.vehicleId } });
    if (v.status === 'RETIRED')
      throw new ProblemException('conflict', 'vehicle is retired', [
        { field: 'vehicleId', code: 'vehicle_retired', message: 'vehicle is retired' },
      ]);
    await this.vehicles.applyWorkOrderStatus(w.vehicleId, 'MAINTENANCE', w.woNo);
    return other?.vehicleStatusBefore ?? v.status;
  }

  /** ปิดงาน → คืนสถานะเดิม (FLT-086: เมื่อไม่มีใบอื่นที่ยังซ่อม · รถถูกเปลี่ยนเป็นอย่างอื่นแล้ว = ไม่แตะ) */
  private async releaseVehicle(w: Row): Promise<void> {
    await lockKey(this.db.tx, `work_order.vehicle:${w.vehicleId}`);
    if (await this.otherHolding(w)) return;
    const v = await this.db.tx.vehicle.findUnique({ where: { id: w.vehicleId } });
    const back = w.vehicleStatusBefore;
    if (!v || v.status !== 'MAINTENANCE' || !back || back === 'MAINTENANCE' || back === 'RETIRED')
      return;
    await this.vehicles.applyWorkOrderStatus(w.vehicleId, back, w.woNo);
  }
}

const AUDIT_VERB: Record<WorkOrderEvent, string> = {
  approve: 'approved',
  reject: 'rejected',
  start: 'started',
  complete: 'completed',
  rework: 'reworked',
  close: 'closed',
  cancel: 'cancelled',
};
