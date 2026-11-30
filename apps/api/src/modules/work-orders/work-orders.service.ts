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
  WORK_ORDER_APPROVER_EVENTS,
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
import { issueNumber } from '../sequences/sequences.service';
import { actorNames } from '../stops/actor-names';
import { bangkokToday } from '../vehicle-documents/expiry';
import { plateNorm, VehiclesService } from '../vehicles/vehicles.service';
import type {
  WorkOrderDto,
  WorkOrderFileDto,
  WorkOrderListQuery,
  WorkOrderPageDto,
  WorkOrderSummaryDto,
} from './work-order.dto';

type Row = WorkOrder & { vehicle: Vehicle; reportedByDriver: Driver | null };
const INCLUDE = { vehicle: true, reportedByDriver: true } as const;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PHOTO_MIME = ['image/png', 'image/jpeg', 'image/webp'];
const RECEIPT_MIME = ['application/pdf', ...PHOTO_MIME];
/** ไฟล์ที่ผูกกับใบสั่งซ่อมได้ (อัปโหลดผ่าน POST /v1/documents) — รูปอาการ / ใบเสร็จอู่ */
const PHOTO_KINDS = ['POD_PHOTO', 'OTHER'];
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
  estimatedAmount?: string | null;
  incidentId?: string | null;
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
    estimatedAmount: money(w.estimatedAmount),
    totalAmount: money(w.totalAmount),
    actualInAt: iso(w.actualInAt),
    actualOutAt: iso(w.actualOutAt),
    vendorInvoiceNo: w.vendorInvoiceNo,
    vendorInvoiceDocumentId: w.vendorInvoiceDocumentId,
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
      priority: w.priority as WorkOrderPriority,
      symptom: w.symptom,
      photos: w.symptomPhotoDocumentIds.flatMap((id) => {
        const f = file(id);
        return f ? [f] : [];
      }),
      reportedVia: w.reportedVia as WorkOrderDto['reportedVia'],
      reportedAt: w.reportedAt.toISOString(),
      reportedBy: w.reportedByDriverId ? null : person(w.reportedBy),
      reportedByDriver: w.reportedByDriver
        ? { id: encodeId('driver', w.reportedByDriver.id), name: w.reportedByDriver.name }
        : null,
      incidentId: w.incidentId,
      workshopType: w.workshopType as WorkshopType | null,
      workshopName: w.workshopName,
      odometerKm: w.odometerKm === null ? null : Number(w.odometerKm),
      estimatedAmount: money(w.estimatedAmount),
      totalAmount: money(w.totalAmount),
      actualInAt: iso(w.actualInAt),
      actualOutAt: iso(w.actualOutAt),
      approvedBy: person(w.approvedBy),
      approvedAt: iso(w.approvedAt),
      approvalNote: w.approvalNote,
      rejectedReason: w.rejectedReason,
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
    const workshopType = input.workshopType ?? null;
    const workshopName = workshopType === 'EXTERNAL' ? (input.workshopName ?? null) : null;
    if (workshopType === 'EXTERNAL' && !workshopName)
      throw field422(
        'workshopName',
        'required',
        'workshopName is required for an external workshop',
      );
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
    const woNo = await this.woNumber(ctx.tenantId!, now);
    const created = await tx.workOrder.create({
      data: {
        tenantId: ctx.tenantId!,
        woNo,
        vehicleId: v.id,
        origin: input.origin,
        workType: input.workType,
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
        odometerKm:
          input.odometerKm !== undefined && input.odometerKm !== null
            ? new Prisma.Decimal(input.odometerKm)
            : v.odometerKm,
        estimatedAmount: input.estimatedAmount ? new Prisma.Decimal(input.estimatedAmount) : null,
        createdBy: ctx.actorId ?? null,
      },
      include: INCLUDE,
    });
    await this.link(photoIds, created.id, 'photoDocumentIds');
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

  /** ตรวจสิทธิ์ตาม event + ผู้อนุมัติ ≠ ผู้แจ้ง (docs/01 §4.6 APPROVED "approved_by ≠ ผู้แจ้ง") */
  private assertActor(w: WorkOrder, event: WorkOrderEvent) {
    if (!WORK_ORDER_APPROVER_EVENTS.includes(event)) return;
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
        const [dto] = await this.toDtos([updated]);
        return dto as unknown as Record<string, unknown>;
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
      estimatedAmount?: string | null;
    },
    expected?: number,
  ): Promise<Row> {
    return this.move(id, 'approve', {
      reason: input.reason,
      ...(expected !== undefined ? { expected } : {}),
      data: async (w) => {
        const type = input.workshopType ?? (w.workshopType as WorkshopType | null);
        if (!type)
          throw field422(
            'workshopType',
            'required',
            'choose an internal or external workshop to approve',
          );
        const name =
          type === 'EXTERNAL'
            ? input.workshopName !== undefined
              ? input.workshopName
              : w.workshopName
            : null;
        if (type === 'EXTERNAL' && !name)
          throw field422(
            'workshopName',
            'required',
            'workshopName is required for an external workshop',
          );
        const ctx = requestContext.require();
        return {
          workshopType: type,
          workshopName: name,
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

  reject(id: string, reason: string, expected?: number): Promise<Row> {
    return this.move(id, 'reject', {
      reason,
      ...(expected !== undefined ? { expected } : {}),
      data: async () => ({ rejectedReason: reason }),
    });
  }

  cancel(id: string, reason: string, expected?: number): Promise<Row> {
    return this.move(id, 'cancel', {
      reason,
      ...(expected !== undefined ? { expected } : {}),
      data: async () => ({ cancelledReason: reason }),
    });
  }

  /** เริ่มซ่อม (รถเข้าอู่) → รถ MAINTENANCE · เก็บสถานะเดิมไว้คืนตอนซ่อมเสร็จ */
  start(id: string, expected?: number): Promise<Row> {
    return this.move(id, 'start', {
      ...(expected !== undefined ? { expected } : {}),
      data: async (w) => ({
        actualInAt: this.clock.now(),
        vehicleStatusBefore: await this.holdVehicle(w),
      }),
    });
  }

  /** ตรวจรับไม่ผ่าน (DONE → IN_PROGRESS) — รถกลับเข้าซ่อม · เหตุผลบังคับ */
  rework(id: string, reason: string, expected?: number): Promise<Row> {
    return this.move(id, 'rework', {
      reason,
      ...(expected !== undefined ? { expected } : {}),
      data: async (w) => ({ actualOutAt: null, vehicleStatusBefore: await this.holdVehicle(w) }),
    });
  }

  /** ซ่อมเสร็จ → คืนสถานะรถเดิมเมื่อไม่มีใบอื่นของรถคันนี้ที่ยังซ่อมอยู่ */
  complete(id: string, expected?: number): Promise<Row> {
    return this.move(id, 'complete', {
      ...(expected !== undefined ? { expected } : {}),
      data: async () => ({ actualOutAt: this.clock.now() }),
      after: async (_b, w) => this.releaseVehicle(w),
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
            note: `ใบสั่งซ่อม ${w.woNo}`,
            createdBy: ctx.actorId ?? null,
          },
        });
      },
    });
  }

  // ---------- สถานะรถ ----------

  /** ใบที่ยังซ่อมอยู่ของรถคันเดียวกัน (ไม่รวมใบนี้) */
  private otherInProgress(w: WorkOrder) {
    return this.db.tx.workOrder.findFirst({
      where: { vehicleId: w.vehicleId, status: 'IN_PROGRESS', id: { not: w.id } },
      orderBy: { actualInAt: 'asc' },
    });
  }

  /** รถเข้าซ่อม → MAINTENANCE · คืนสถานะที่จะคืนตอนซ่อมเสร็จ (มีใบอื่นซ่อมอยู่แล้ว = ใช้สถานะเดิมของใบนั้น) */
  private async holdVehicle(w: Row): Promise<VehicleStatus | null> {
    await lockKey(this.db.tx, `work_order.vehicle:${w.vehicleId}`);
    const other = await this.otherInProgress(w);
    const before = await this.vehicles.applyWorkOrderStatus(
      w.vehicleId,
      'MAINTENANCE',
      `ใบสั่งซ่อม ${w.woNo} เริ่มซ่อม`,
    );
    if (other) return other.vehicleStatusBefore;
    return before ?? (await this.db.tx.vehicle.findUnique({ where: { id: w.vehicleId } }))!.status;
  }

  /** ซ่อมเสร็จ → คืนสถานะเดิม (FLT-086: เฉพาะเมื่อไม่มีใบอื่นที่ยังซ่อมอยู่ · รถถูกเปลี่ยนเป็นอย่างอื่นแล้ว = ไม่แตะ) */
  private async releaseVehicle(w: Row): Promise<void> {
    await lockKey(this.db.tx, `work_order.vehicle:${w.vehicleId}`);
    if (await this.otherInProgress(w)) return;
    const v = await this.db.tx.vehicle.findUnique({ where: { id: w.vehicleId } });
    const back = w.vehicleStatusBefore;
    if (!v || v.status !== 'MAINTENANCE' || !back || back === 'MAINTENANCE' || back === 'RETIRED')
      return;
    await this.vehicles.applyWorkOrderStatus(w.vehicleId, back, `ใบสั่งซ่อม ${w.woNo} ซ่อมเสร็จ`);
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
