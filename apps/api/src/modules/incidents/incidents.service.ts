import { Injectable } from '@nestjs/common';
import {
  Prisma,
  type Driver,
  type Incident,
  type StoredDocument,
  type Trip,
  type Vehicle,
  type WorkOrder,
} from '@prisma/client';
import {
  CLAIM_TRANSITIONS,
  INCIDENT_REPAIR_WO_STATUSES,
  INCIDENT_TRANSITIONS,
  INCIDENT_WO_FINAL,
  incidentActions,
  incidentStage,
  type ClaimEvent,
  type ClaimStatus,
  type ClaimType,
  type IncidentFault,
  type IncidentSeverity,
  type IncidentSource,
  type IncidentStage,
  type IncidentStatus,
  type IncidentType,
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
import { issueNumber } from '../sequences/sequences.service';
import { actorNames } from '../stops/actor-names';
import { bangkokToday } from '../vehicle-documents/expiry';
import { plateNorm } from '../vehicles/vehicles.service';
import { WorkOrdersService } from '../work-orders/work-orders.service';
import type {
  CloseIncidentDto,
  IncidentDto,
  IncidentFileDto,
  IncidentListQuery,
  IncidentPageDto,
  IncidentSummaryDto,
  IncidentThirdPartyDto,
  SummarizeIncidentDto,
} from './incident.dto';

type WoRef = Pick<WorkOrder, 'id' | 'woNo' | 'status' | 'reportedAt'>;
type Row = Incident & {
  vehicle: Vehicle;
  driver: Driver | null;
  trip: Pick<Trip, 'id' | 'tripNo'> | null;
  workOrders: WoRef[];
};
const INCLUDE = {
  vehicle: true,
  driver: true,
  trip: { select: { id: true, tripNo: true } },
  workOrders: {
    select: { id: true, woNo: true, status: true, reportedAt: true },
    orderBy: { reportedAt: 'desc' },
  },
} as const satisfies Prisma.IncidentInclude;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PHOTO_MIME = ['image/png', 'image/jpeg', 'image/webp'];
const FILE_MIME = ['application/pdf', ...PHOTO_MIME];
/** ไฟล์ที่ผูกกับเคสได้ (อัปโหลดผ่าน POST /v1/documents) — รูปที่เกิดเหตุ / ใบแจ้งความ / เอกสารเคลม */
/** P2D-ST5-T03 รูปแจ้งปัญหาจากแอปคนขับ = ISSUE_PHOTO */
const PHOTO_KINDS = ['POD_PHOTO', 'ISSUE_PHOTO', 'OTHER'];
const FILE_KINDS = ['PDF', 'RECEIPT', 'POD_PHOTO', 'OTHER'];
const ENTITY = 'incident';
const NO_ID = '00000000-0000-0000-0000-000000000000';

const field422 = (field: string, code: string, message: string) =>
  new ProblemException('validation_failed', undefined, [{ field, code, message }]);
const conflict = (field: string, code: string, message: string) =>
  new ProblemException('conflict', message, [{ field, code, message }]);
const money = (d: Prisma.Decimal | null) => (d === null ? null : d.toFixed(2));
const dec = (s: string | null | undefined) =>
  s === undefined ? undefined : s === null ? null : new Prisma.Decimal(s);
const iso = (d: Date | null) => (d ? d.toISOString() : null);
const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const asDate = (s: string) => new Date(`${s}T00:00:00Z`);

/** ใบสั่งซ่อมที่ผูกกำลังซ่อม (เคสขั้น "ซ่อม") */
const repairing = (r: Row) =>
  r.workOrders.some((w) => (INCIDENT_REPAIR_WO_STATUSES as readonly string[]).includes(w.status));

/** เงื่อนไขของขั้น (ต้นแบบแท็บ แจ้งเหตุ · ยื่นเคลม · ประกันอนุมัติ · ซ่อม · ปิด) — ตรงกับ `incidentStage` */
function stageWhere(stage: IncidentStage): Prisma.IncidentWhereInput {
  const rep: Prisma.IncidentWhereInput = {
    workOrders: { some: { status: { in: [...INCIDENT_REPAIR_WO_STATUSES] } } },
  };
  const notRep: Prisma.IncidentWhereInput = {
    workOrders: { none: { status: { in: [...INCIDENT_REPAIR_WO_STATUSES] } } },
  };
  switch (stage) {
    case 'CLOSED':
      return { status: 'CLOSED' };
    case 'REPAIRING':
      return { status: { not: 'CLOSED' }, ...rep };
    case 'INSURER_APPROVED':
      return { status: { not: 'CLOSED' }, claimStatus: { in: ['APPROVED', 'PAID'] }, ...notRep };
    case 'CLAIM_FILED':
      return {
        status: { not: 'CLOSED' },
        claimStatus: { in: ['FILED', 'UNDER_REVIEW', 'REJECTED'] },
        ...notRep,
      };
    case 'REPORTED':
      return { status: 'OPEN', ...notRep };
  }
}

/**
 * ข้อมูลแจ้งเหตุ — ทางเดียวของการเปิดเคส (หน้าเว็บ `POST /v1/incidents` และแอปคนขับ `POST /v1/driver/issues` category ACCIDENT
 * ภายหลัง — P2D-ST5-T03 ส่ง `source: 'DRIVER_APP'` + `clientEventId`) · id ทุกตัวเป็น uuid ภายใน (ผู้เรียกถอด id สาธารณะก่อน)
 */
export interface ReportIncidentInput {
  vehicleId: string;
  source: IncidentSource;
  occurredAt: Date;
  locationText: string;
  lat?: number | null;
  lng?: number | null;
  incidentType: IncidentType;
  severity?: IncidentSeverity | null;
  description: string;
  photoDocumentIds: string[];
  driverId?: string | null;
  tripId?: string | null;
  tripStopId?: string | null;
  policeReportNo?: string | null;
  policeStation?: string | null;
  policeReportDocumentId?: string | null;
  thirdParty?: IncidentThirdPartyDto | null;
  claimDocumentIds?: string[];
  estimatedDamage?: string | null;
  /** แจ้งจากใบสั่งซ่อม (ผูกใบนั้นกับเคส) */
  workOrderId?: string | null;
  /** id ฝั่งอุปกรณ์ — ส่งซ้ำได้เคสเดิม (docs/01 §5.5 idempotent) */
  clientEventId?: string | null;
  /**
   * P2D-ST5-T03 แอปคนขับ: รูปอ้างไว้แล้วแต่ยังอัปโหลดไม่เสร็จ (ไฟล์ส่งหลังรายการ — docs/01 §5.5) → ไม่บังคับรูป ≥ 1 ตอนเปิดเคส
   * (รูปผูกภายหลังด้วย `attachDriverPhotos`)
   */
  photosPending?: boolean;
}

/** ค่าที่ลง audit */
function auditView(i: Incident & { workOrders?: { id: string }[] }): Record<string, unknown> {
  return {
    incidentNo: i.incidentNo,
    vehicleId: i.vehicleId,
    driverId: i.driverId,
    tripId: i.tripId,
    status: i.status,
    claimStatus: i.claimStatus,
    source: i.source,
    occurredAt: iso(i.occurredAt),
    incidentType: i.incidentType,
    severity: i.severity,
    locationText: i.locationText,
    policeReportNo: i.policeReportNo,
    atFault: i.atFault,
    claimType: i.claimType,
    claimInsurer: i.claimInsurer,
    claimNo: i.claimNo,
    claimAmount: money(i.claimAmount),
    deductibleAmount: money(i.deductibleAmount),
    insurerApprovedAmount: money(i.insurerApprovedAmount),
    insurerPaidAmount: money(i.insurerPaidAmount),
    ownExpenseAmount: money(i.ownExpenseAmount),
    estimatedDamage: money(i.estimatedDamage),
    closeNote: i.closeNote,
    workOrderIds: (i.workOrders ?? []).map((w) => w.id),
  };
}

/**
 * อุบัติเหตุ / เคลม (P2D-ST5-T02; docs/01 §3.8 `incident`, docs/04 B2 ส่วน 8, spec/06 FLT-K · plan/14 DR-23 "ส่วนที่แอปต้องใช้")
 * - แจ้งเหตุ = OPEN + เลข ACC (ชุด INC) · ทุกที่มา (เว็บ / แอปคนขับ / ใบสั่งซ่อม) ผ่าน `report()`
 * - เคลมเดียวต่อเคส (docs): ยื่น (OPEN → CLAIMING) → อนุมัติ/ปฏิเสธ(เหตุผล) → รับเงิน · ตัวเลขเงินเก็บตามที่กรอก ไม่คำนวณเคลม
 * - สรุปผล: ฝ่ายผิด · ส่วนที่เราจ่ายเอง · ผูก/เปิดใบสั่งซ่อม (docs `work_order.incident_id`)
 * - ปิดเคส (CLOSED แก้ไม่ได้) เมื่อเคลมไม่ค้าง + ระบุฝ่ายผิด + ใบสั่งซ่อมที่ผูกจบแล้ว → ส่วนที่เราจ่ายเอง + ค่าเสียหายส่วนแรก
 *   ลง `vehicle_cost` หมวด INCIDENT 1 แถว (รถบริษัท · ยอด > 0)
 * - ทุกการเปลี่ยน: audit + doc_status_history + domain_event (`incident.*` — ภายใน ไม่มี webhook: docs ไม่กำหนด)
 */
@Injectable()
export class IncidentsService {
  constructor(
    private readonly db: DbService,
    private readonly state: StateService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly workOrders: WorkOrdersService,
  ) {}

  // ---------- อ่าน ----------

  async get(id: string): Promise<Row> {
    const i = await this.db.tx.incident.findUnique({ where: { id }, include: INCLUDE });
    if (!i) throw new ProblemException('not_found');
    return i;
  }

  async toDtos(rows: Row[]): Promise<IncidentDto[]> {
    const tx = this.db.tx;
    const fileIds = [
      ...new Set(
        rows.flatMap((r) => [
          ...r.photoDocumentIds,
          ...r.claimDocumentIds,
          ...(r.policeReportDocumentId ? [r.policeReportDocumentId] : []),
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
      rows.flatMap((r) => [r.reportedBy, r.closedBy]),
    );
    const person = (id: string | null) =>
      id ? { id: UUID_RE.test(id) ? encodeId('user', id) : id, name: names.get(id) ?? null } : null;
    const file = (id: string): IncidentFileDto | null => {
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
    const fileList = (ids: string[]) =>
      ids.flatMap((id) => {
        const f = file(id);
        return f ? [f] : [];
      });
    return rows.map((r) => {
      const status = r.status as IncidentStatus;
      const claim = r.claimStatus as ClaimStatus;
      return {
        id: encodeId('incident', r.id),
        incidentNo: r.incidentNo,
        status,
        stage: incidentStage(status, claim, repairing(r)),
        source: r.source as IncidentSource,
        vehicle: {
          id: encodeId('vehicle', r.vehicle.id),
          plate: r.vehicle.plate,
          plateProvince: r.vehicle.plateProvince,
          ownership: r.vehicle.ownership,
        },
        driver: r.driver ? { id: encodeId('driver', r.driver.id), name: r.driver.name } : null,
        trip: r.trip ? { id: encodeId('trip', r.trip.id), label: r.trip.tripNo } : null,
        occurredAt: r.occurredAt.toISOString(),
        locationText: r.locationText,
        lat: r.lat === null ? null : Number(r.lat),
        lng: r.lng === null ? null : Number(r.lng),
        incidentType: r.incidentType as IncidentType,
        severity: r.severity as IncidentSeverity | null,
        description: r.description,
        photos: fileList(r.photoDocumentIds),
        policeReportNo: r.policeReportNo,
        policeStation: r.policeStation,
        policeReport: r.policeReportDocumentId ? file(r.policeReportDocumentId) : null,
        thirdParty: (r.thirdParty as unknown as IncidentThirdPartyDto | null) ?? null,
        atFault: r.atFault as IncidentFault | null,
        claim: {
          status: claim,
          claimType: r.claimType as ClaimType | null,
          insurer: r.claimInsurer,
          policyNo: r.claimPolicyNo,
          insuranceDocumentId: r.insuranceDocumentId
            ? encodeId('vehicleDocument', r.insuranceDocumentId)
            : null,
          claimNo: r.claimNo,
          filedOn: day(r.claimFiledOn),
          claimAmount: money(r.claimAmount),
          deductibleAmount: money(r.deductibleAmount),
          approvedAmount: money(r.insurerApprovedAmount),
          paidAmount: money(r.insurerPaidAmount),
          paidOn: day(r.claimPaidOn),
          paidRef: r.claimPaidRef,
          rejectedReason: r.claimRejectedReason,
          documents: fileList(r.claimDocumentIds),
        },
        estimatedDamage: money(r.estimatedDamage),
        ownExpenseAmount: money(r.ownExpenseAmount),
        workOrders: r.workOrders.map((w) => ({
          id: encodeId('workOrder', w.id),
          woNo: w.woNo,
          status: w.status,
        })),
        reportedBy: person(r.reportedBy),
        closedBy: person(r.closedBy),
        closedAt: iso(r.closedAt),
        closeNote: r.closeNote,
        actions: incidentActions(status, claim),
        // spec/06 FLT-K ข้อ 8: ประกันจ่ายมากกว่าที่อนุมัติ → เตือน ไม่บล็อก
        warnings:
          r.insurerPaidAmount &&
          r.insurerApprovedAmount &&
          r.insurerPaidAmount.gt(r.insurerApprovedAmount)
            ? [
                {
                  code: 'paid_exceeds_approved' as const,
                  message: `paid ${r.insurerPaidAmount.toFixed(2)} exceeds approved ${r.insurerApprovedAmount.toFixed(2)}`,
                },
              ]
            : [],
        version: r.version,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      };
    });
  }

  private where(q: IncidentListQuery): Prisma.IncidentWhereInput[] {
    const and: Prisma.IncidentWhereInput[] = [];
    if (q.stage) and.push({ OR: q.stage.split(',').map((s) => stageWhere(s as IncidentStage)) });
    if (q.status) and.push({ status: { in: q.status.split(',') as IncidentStatus[] } });
    if (q.source) and.push({ source: { in: q.source.split(',') } });
    if (q.vehicleId) and.push({ vehicleId: tryDecodeId('vehicle', q.vehicleId) ?? NO_ID });
    if (q.incidentNo?.trim())
      and.push({
        incidentNo: { contains: likeEscape(q.incidentNo.trim()), mode: 'insensitive' },
      });
    if (q.driver?.trim())
      and.push({
        driver: { name: { contains: likeEscape(q.driver.trim()), mode: 'insensitive' } },
      });
    if (q.plate) {
      const p = plateNorm(q.plate);
      if (p) and.push({ vehicle: { plateNorm: { contains: likeEscape(p) } } });
    }
    return and;
  }

  /** รายการ — เกิดเหตุล่าสุดก่อน (occurredAt, id) keyset */
  async list(q: IncidentListQuery): Promise<IncidentPageDto> {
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
      and.push({ OR: [{ occurredAt: { lt: k } }, { occurredAt: k, id: { lt: c.i } }] });
    }
    const rows = await this.db.tx.incident.findMany({
      where: { AND: and },
      include: INCLUDE,
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const hasMore = rows.length > limit;
    const slice = hasMore ? rows.slice(0, limit) : rows;
    const last = slice[slice.length - 1];
    return {
      data: await this.toDtos(slice),
      nextCursor:
        hasMore && last
          ? Buffer.from(JSON.stringify({ k: last.occurredAt.toISOString(), i: last.id })).toString(
              'base64url',
            )
          : null,
      hasMore,
    };
  }

  /** ตัวนับหน้า (ต้นแบบ kpisG('acc') + แท็บตามขั้น) */
  async summary(): Promise<IncidentSummaryDto> {
    const tx = this.db.tx;
    const n = (s: IncidentStage) => tx.incident.count({ where: stageWhere(s) });
    const [total, open, reported, claimFiled, insurerApproved, rep, closed] = await Promise.all([
      tx.incident.count(),
      tx.incident.count({ where: { status: { not: 'CLOSED' } } }),
      n('REPORTED'),
      n('CLAIM_FILED'),
      n('INSURER_APPROVED'),
      n('REPAIRING'),
      n('CLOSED'),
    ]);
    const sums = await tx.incident.aggregate({
      _sum: { claimAmount: true, insurerPaidAmount: true },
    });
    // ส่วนที่เราจ่ายเอง = ledger (docs/01 §3.8 "ทุกบาทไหลลง vehicle_cost") ของเคสที่ปิดแล้ว
    const own = await tx.vehicleCost.aggregate({
      _sum: { amount: true },
      where: { category: 'INCIDENT', sourceType: ENTITY },
    });
    const zero = new Prisma.Decimal(0);
    return {
      total,
      open,
      reported,
      claimFiled,
      insurerApproved,
      repairing: rep,
      closed,
      claimAmount: (sums._sum.claimAmount ?? zero).toFixed(2),
      insurerPaid: (sums._sum.insurerPaidAmount ?? zero).toFixed(2),
      ownExpense: (own._sum.amount ?? zero).toFixed(2),
    };
  }

  // ---------- เขียน ----------

  /** ไฟล์แนบ: ของ tenant นี้ (RLS) อัปโหลดเสร็จแล้ว ชนิด/ไฟล์ตรง ยังไม่ผูกกับรายการอื่น (หรือผูกกับเคสนี้อยู่แล้ว) */
  private async files(
    field: string,
    ids: string[],
    kinds: string[],
    mimes: string[],
    selfId?: string,
  ): Promise<void> {
    if (!ids.length) return;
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
  }

  private async link(ids: string[], incidentId: string, field: string) {
    if (!ids.length) return;
    const r = await this.db.tx.storedDocument.updateMany({
      where: { id: { in: ids }, OR: [{ entityId: null }, { entityId: incidentId }] },
      data: { entityType: ENTITY, entityId: incidentId },
    });
    if (r.count !== ids.length)
      throw field422(field, 'file_in_use', 'file is already attached to another record');
  }

  /** ชุดเลข INC (`ACC-YYMM-NNNN` — ต้นแบบ/spec/06 FLT-K) สร้างเมื่อยังไม่มี */
  private async incNumber(tenantId: string, at: Date): Promise<string> {
    const tx = this.db.tx;
    await tx.documentSeries.upsert({
      where: { tenantId_docType: { tenantId, docType: 'INC' } },
      create: {
        tenantId,
        docType: 'INC',
        prefix: 'ACC-',
        resetPolicy: 'MONTHLY',
        perBranch: false,
      },
      update: {},
    });
    return issueNumber(tx, tenantId, { docType: 'INC', at });
  }

  /** ใบสั่งซ่อมที่ผูกกับเคสได้: รถคันเดียวกัน ประเภทอุบัติเหตุ ยังไม่ผูกเคส */
  private async linkableWorkOrder(field: string, woId: string, vehicleId: string) {
    const w = await this.db.tx.workOrder.findUnique({ where: { id: woId } });
    if (!w) throw field422(field, 'not_found', 'work order not found');
    if (w.vehicleId !== vehicleId)
      throw field422(field, 'vehicle_mismatch', 'work order is for another vehicle');
    if (w.workType !== 'ACCIDENT')
      throw field422(field, 'work_type_mismatch', 'only accident work orders can be linked');
    if (w.incidentId) throw field422(field, 'already_linked', 'work order is already linked');
    return w;
  }

  /**
   * ผูกใบสั่งซ่อมกับเคส — ช่องเดียวที่เปลี่ยนได้บนใบที่จบแล้ว (trigger tms_work_order_guard: incident_id ว่าง→ค่า + version+1)
   * version ของใบเพิ่ม (ETag เปลี่ยน) + audit `work_order.incident_linked` ที่ใบสั่งซ่อม
   */
  private async attachWorkOrder(woId: string, incidentId: string, field: string) {
    const r = await this.db.tx.workOrder.updateMany({
      where: { id: woId, incidentId: null },
      data: { incidentId, version: { increment: 1 } },
    });
    if (r.count !== 1) throw field422(field, 'already_linked', 'work order is already linked');
    await this.audit.changed(
      'work_order.incident_linked',
      'work_order',
      woId,
      { incidentId: null },
      { incidentId },
    );
  }

  /**
   * แจ้งอุบัติเหตุ (OPEN) — ทางเดียวของทุกที่มา · `clientEventId` ซ้ำ = คืนเคสเดิม (`created: false`)
   * ไม่ต้องมีรูปเมื่อมาจาก DVIR (ไม่มีในงานนี้) — นอกนั้นบังคับรูป ≥ 1 (spec/06 FLT-K photoIds ✓)
   */
  async report(input: ReportIncidentInput): Promise<{ row: Row; created: boolean }> {
    const tx = this.db.tx;
    const ctx = requestContext.require();
    if (input.clientEventId) {
      await lockKey(tx, `incident.client:${input.clientEventId}`);
      const dup = await tx.incident.findUnique({
        where: {
          tenantId_clientEventId: { tenantId: ctx.tenantId!, clientEventId: input.clientEventId },
        },
        include: INCLUDE,
      });
      if (dup) return { row: dup, created: false };
    }
    const v = await tx.vehicle.findFirst({ where: { id: input.vehicleId, deletedAt: null } });
    if (!v) throw field422('vehicleId', 'not_found', 'vehicle not found');
    if (input.driverId) {
      const d = await tx.driver.findFirst({ where: { id: input.driverId, deletedAt: null } });
      if (!d) throw field422('driverId', 'not_found', 'driver not found');
    }
    // จุดแวะโดยไม่ส่งเที่ยว → ใช้เที่ยวของจุดนั้น · เที่ยวต้องเป็นของรถคันนี้
    let tripId = input.tripId ?? null;
    if (input.tripStopId) {
      const s = await tx.tripStop.findUnique({ where: { id: input.tripStopId } });
      if (!s || (tripId && s.tripId !== tripId))
        throw field422('tripStopId', 'not_found', 'trip stop not found');
      tripId = s.tripId;
    }
    if (tripId) {
      const t = await tx.trip.findUnique({ where: { id: tripId } });
      if (!t) throw field422('tripId', 'not_found', 'trip not found');
      if (t.vehicleId !== v.id)
        throw field422('tripId', 'vehicle_mismatch', 'trip is for another vehicle');
    }
    // หลักฐานแจ้งความ (API-first — กฎเดียวกับฟอร์มเว็บ): มีเลขแจ้งความ → ต้องมีสถานีตำรวจ + ไฟล์ใบแจ้งความ · มีผู้บาดเจ็บ → ต้องมีเลขแจ้งความ
    // บังคับเฉพาะที่มาจากหลังบ้าน (WEB / WORK_ORDER) — คนขับแจ้งจากแอปทันทีที่เกิดเหตุ ยังไม่มีใบแจ้งความ (spec/06 FLT-K policeReportNo ไม่บังคับ)
    const backOffice = input.source === 'WEB' || input.source === 'WORK_ORDER';
    if (backOffice && input.severity === 'INJURY' && !input.policeReportNo)
      throw field422('policeReportNo', 'required', 'police report number is required when injured');
    if (backOffice && input.policeReportNo) {
      if (!input.policeStation)
        throw field422('policeStation', 'required', 'police station is required');
      if (!input.policeReportDocumentId)
        throw field422('policeReportDocumentId', 'required', 'police report file is required');
    }
    const now = this.clock.now();
    if (input.occurredAt.getTime() > now.getTime() + 5 * 60_000)
      throw field422('occurredAt', 'future', 'occurredAt must not be in the future');
    if (
      (input.lat === null || input.lat === undefined) !==
      (input.lng === null || input.lng === undefined)
    )
      throw field422('lat', 'required', 'lat and lng go together');
    const photoIds = [...new Set(input.photoDocumentIds)];
    if (!photoIds.length && input.source !== 'DVIR' && !input.photosPending)
      throw field422('photoDocumentIds', 'required', 'at least one photo is required');
    await this.files('photoDocumentIds', photoIds, PHOTO_KINDS, PHOTO_MIME);
    const policeDoc = input.policeReportDocumentId ?? null;
    if (policeDoc) await this.files('policeReportDocumentId', [policeDoc], FILE_KINDS, FILE_MIME);
    const claimDocs = [...new Set(input.claimDocumentIds ?? [])];
    await this.files('claimDocumentIds', claimDocs, FILE_KINDS, FILE_MIME);
    const all = [...photoIds, ...(policeDoc ? [policeDoc] : []), ...claimDocs];
    if (new Set(all).size !== all.length)
      throw field422('photoDocumentIds', 'file_in_use', 'the same file is used twice');
    const wo = input.workOrderId
      ? await this.linkableWorkOrder('workOrderId', input.workOrderId, v.id)
      : null;
    const incidentNo = await this.incNumber(ctx.tenantId!, now);
    const created = await tx.incident.create({
      data: {
        tenantId: ctx.tenantId!,
        incidentNo,
        vehicleId: v.id,
        driverId: input.driverId ?? null,
        tripId,
        tripStopId: input.tripStopId ?? null,
        source: wo && input.source === 'WEB' ? 'WORK_ORDER' : input.source,
        occurredAt: input.occurredAt,
        locationText: input.locationText,
        lat: input.lat ?? null,
        lng: input.lng ?? null,
        incidentType: input.incidentType,
        severity: input.severity ?? null,
        description: input.description,
        photoDocumentIds: photoIds,
        policeReportNo: input.policeReportNo ?? null,
        policeStation: input.policeStation ?? null,
        policeReportDocumentId: policeDoc,
        thirdParty: input.thirdParty
          ? (JSON.parse(JSON.stringify(input.thirdParty)) as Prisma.InputJsonValue)
          : Prisma.DbNull,
        claimDocumentIds: claimDocs,
        estimatedDamage: dec(input.estimatedDamage) ?? null,
        reportedBy: ctx.actorId ?? null,
        clientEventId: input.clientEventId ?? null,
        createdBy: ctx.actorId ?? null,
      },
      include: INCLUDE,
    });
    await this.link(photoIds, created.id, 'photoDocumentIds');
    if (policeDoc) await this.link([policeDoc], created.id, 'policeReportDocumentId');
    await this.link(claimDocs, created.id, 'claimDocumentIds');
    if (wo) await this.attachWorkOrder(wo.id, created.id, 'workOrderId');
    const row = wo ? await this.get(created.id) : created;
    await this.audit.record({
      action: 'incident.created',
      entityType: ENTITY,
      entityId: created.id,
      after: { ...auditView(row), workOrderId: wo?.id ?? null },
    });
    const [dto] = await this.toDtos([row]);
    await tx.domainEvent.create({
      data: {
        tenantId: ctx.tenantId!,
        type: 'incident.created',
        entityType: ENTITY,
        localId: created.id,
        snapshot: dto as unknown as Prisma.InputJsonValue,
        previousAttributes: {},
        requestId: ctx.requestId ?? null,
        actorId: ctx.actorId ?? null,
      },
    });
    return { row, created: true };
  }

  /**
   * P2D-ST5-T03 รูปจากแอปคนขับที่อัปโหลดเสร็จทีหลัง (แจ้งอุบัติเหตุออฟไลน์) → เพิ่มในรูปของเคส + ผูกไฟล์ · version +1 · audit
   * เคสปิดแล้ว = ไม่แก้ (รูปยังอยู่ที่เรื่องแจ้งปัญหา) · ไฟล์ที่ผูกรายการอื่นแล้ว/ชนิดไม่ตรง = ข้าม
   */
  async attachDriverPhotos(incidentId: string, docIds: string[]): Promise<string[]> {
    const tx = this.db.tx;
    await tx.$queryRaw`SELECT id FROM incident WHERE id = ${incidentId}::uuid FOR UPDATE`;
    const inc = await tx.incident.findUnique({ where: { id: incidentId } });
    if (!inc || inc.status === 'CLOSED') return [];
    const docs = await tx.storedDocument.findMany({ where: { id: { in: docIds } } });
    const ok = docs
      .filter(
        (d) =>
          d.status === 'READY' &&
          PHOTO_KINDS.includes(d.kind) &&
          PHOTO_MIME.includes(d.mimeType) &&
          d.entityId === null &&
          !inc.photoDocumentIds.includes(d.id),
      )
      .map((d) => d.id);
    if (!ok.length) return [];
    await tx.storedDocument.updateMany({
      where: { id: { in: ok }, entityId: null },
      data: { entityType: ENTITY, entityId: incidentId },
    });
    await tx.incident.update({
      where: { id: incidentId },
      data: { photoDocumentIds: [...inc.photoDocumentIds, ...ok], version: { increment: 1 } },
    });
    await this.audit.record({
      action: 'incident.photos_added',
      entityType: ENTITY,
      entityId: incidentId,
      after: { photoDocumentIds: ok },
    });
    return ok;
  }

  /** lock เคส + ตรวจ version (If-Match) */
  private async lock(id: string, expected?: number): Promise<Row> {
    await this.db.tx.$queryRaw`SELECT id FROM incident WHERE id = ${id}::uuid FOR UPDATE`;
    const r = await this.get(id);
    if (expected !== undefined && expected !== r.version)
      throw new ProblemException('precondition_failed');
    if (r.status === 'CLOSED') throw new ProblemException('invalid_state_transition');
    return r;
  }

  private async write(
    r: Row,
    data: Prisma.IncidentUncheckedUpdateInput,
    action: string,
    reason?: string,
  ): Promise<Row> {
    const u = await this.db.tx.incident.updateMany({
      where: { id: r.id, version: r.version },
      data: { ...data, version: { increment: 1 } },
    });
    if (u.count !== 1) throw new ProblemException('precondition_failed');
    const after = await this.get(r.id);
    await this.audit.changed(
      `incident.${action}`,
      ENTITY,
      r.id,
      auditView(r),
      auditView(after),
      reason,
    );
    return after;
  }

  /** เปลี่ยนสถานะเคลม (docs claim_status) — doc_status_history `incident_claim` + domain_event · ยื่นเคลมเปลี่ยนสถานะเคสด้วย */
  private async claimMove(
    id: string,
    event: ClaimEvent,
    expected: number | undefined,
    reasonOf: string | undefined | ((r: Row) => string | undefined),
    data: (r: Row) => Promise<Prisma.IncidentUncheckedUpdateInput>,
  ): Promise<Row> {
    const tx = this.db.tx;
    const r = await this.lock(id, expected);
    const reason = typeof reasonOf === 'function' ? reasonOf(r) : reasonOf;
    let updated!: Row;
    const apply = async (extra: Prisma.IncidentUncheckedUpdateInput) => {
      updated = await this.write(r, extra, `claim_${event}`, reason);
      const [dto] = await this.toDtos([updated]);
      return dto as unknown as Record<string, unknown>;
    };
    const body = await data(r);
    if (event === 'file') {
      // ยื่นเคลม = เคส OPEN → CLAIMING + เคลม NONE → FILED ในคราวเดียว
      await this.state.transition(tx, {
        docType: ENTITY,
        docId: id,
        table: INCIDENT_TRANSITIONS,
        from: r.status as IncidentStatus,
        event: 'file_claim',
        note: null,
        eventType: 'incident.status_changed',
        apply: async (to) => {
          const claimTo = CLAIM_TRANSITIONS[r.claimStatus as ClaimStatus]?.file;
          if (!claimTo) throw new ProblemException('invalid_state_transition');
          return apply({ ...body, status: to, claimStatus: claimTo });
        },
      });
      return updated;
    }
    await this.state.transition(tx, {
      docType: 'incident_claim',
      docId: id,
      table: CLAIM_TRANSITIONS,
      from: r.claimStatus as ClaimStatus,
      event,
      note: reason ?? null,
      eventType: 'incident.claim_status_changed',
      previousAttributes: { claim: { status: r.claimStatus } },
      apply: async (to) => apply({ ...body, claimStatus: to }),
    });
    return updated;
  }

  /** เอกสารรถประกันภัย/พ.ร.บ. ของรถคันนี้ (docs `insurance_document_id → vehicle_document`) */
  private async insuranceDoc(ref: string | null | undefined, vehicleId: string) {
    if (!ref) return null;
    const id = tryDecodeId('vehicleDocument', ref);
    const d = id ? await this.db.tx.vehicleDocument.findUnique({ where: { id } }) : null;
    if (!d || d.vehicleId !== vehicleId || !['INSURANCE', 'COMPULSORY_ACT'].includes(d.docType))
      throw field422(
        'insuranceDocumentId',
        'not_found',
        'insurance document of this vehicle not found',
      );
    return d.id;
  }

  fileClaim(
    id: string,
    input: {
      claimType: ClaimType;
      insurer: string;
      policyNo?: string | null;
      insuranceDocumentId?: string | null;
      claimNo?: string | null;
      filedOn: string;
      claimAmount: string;
      deductibleAmount?: string | null;
      documentIds: string[];
    },
    expected?: number,
  ): Promise<Row> {
    const docIds = input.documentIds.map((d) => tryDecodeId('document', d));
    if (docIds.some((d) => !d)) throw field422('documentIds', 'not_found', 'document not found');
    if (input.claimType !== 'THIRD_PARTY' && !input.policyNo)
      throw field422('policyNo', 'required', 'policy number is required');
    if (asDate(input.filedOn).getTime() > asDate(bangkokToday(this.clock.now())).getTime())
      throw field422('filedOn', 'future', 'filedOn must not be in the future');
    if (input.deductibleAmount && Number(input.deductibleAmount) > Number(input.claimAmount))
      throw field422('deductibleAmount', 'too_large', 'deductible exceeds the claimed amount');
    return this.claimMove(id, 'file', expected, undefined, async (r) => {
      const ids = [...new Set(docIds as string[])];
      await this.files('documentIds', ids, FILE_KINDS, FILE_MIME, r.id);
      await this.link(ids, r.id, 'documentIds');
      return {
        claimType: input.claimType,
        claimInsurer: input.insurer,
        claimPolicyNo: input.policyNo ?? null,
        insuranceDocumentId: await this.insuranceDoc(input.insuranceDocumentId, r.vehicleId),
        claimNo: input.claimNo ?? null,
        claimFiledOn: asDate(input.filedOn),
        claimAmount: new Prisma.Decimal(input.claimAmount),
        deductibleAmount: dec(input.deductibleAmount) ?? null,
        claimDocumentIds: [...new Set([...r.claimDocumentIds, ...ids])],
      };
    });
  }

  /** ประกันกำลังพิจารณา/ขอเอกสารเพิ่ม (docs UNDER_REVIEW — ต้นแบบไม่มีปุ่ม; API เท่านั้น) */
  reviewClaim(id: string, expected?: number): Promise<Row> {
    return this.claimMove(id, 'review', expected, undefined, async () => ({}));
  }

  approveClaim(
    id: string,
    input: { approvedAmount: string; claimNo: string },
    expected?: number,
  ): Promise<Row> {
    return this.claimMove(id, 'approve', expected, undefined, async (r) => {
      if (r.claimAmount && new Prisma.Decimal(input.approvedAmount).gt(r.claimAmount))
        throw field422(
          'approvedAmount',
          'too_large',
          `approved amount exceeds the claimed ${r.claimAmount.toFixed(2)}`,
        );
      return {
        insurerApprovedAmount: new Prisma.Decimal(input.approvedAmount),
        claimNo: input.claimNo,
      };
    });
  }

  rejectClaim(id: string, reason: string, expected?: number): Promise<Row> {
    return this.claimMove(id, 'reject', expected, reason, async () => ({
      claimRejectedReason: reason,
    }));
  }

  payClaim(
    id: string,
    input: { paidAmount: string; paidOn: string; ref?: string | null },
    expected?: number,
  ): Promise<Row> {
    if (asDate(input.paidOn).getTime() > asDate(bangkokToday(this.clock.now())).getTime())
      throw field422('paidOn', 'future', 'paidOn must not be in the future');
    const exceeds = (r: Row) =>
      r.insurerApprovedAmount && new Prisma.Decimal(input.paidAmount).gt(r.insurerApprovedAmount)
        ? `paid_exceeds_approved: ${input.paidAmount} > ${r.insurerApprovedAmount.toFixed(2)}`
        : undefined;
    return this.claimMove(id, 'pay', expected, exceeds, async (r) => {
      // spec/06 FLT-K ข้อ 8 "ประกันจ่ายมากกว่าที่อนุมัติ → เตือน ไม่บล็อก": บันทึกได้ · DTO มี warnings[] `paid_exceeds_approved` · audit reason
      return {
        insurerPaidAmount: new Prisma.Decimal(input.paidAmount),
        claimPaidOn: asDate(input.paidOn),
        claimPaidRef: input.ref ?? null,
      };
    });
  }

  /** ผล + ใบสั่งซ่อมของการสรุป (ใช้ร่วมกับปิดเคส) — คืนค่าที่จะเขียน */
  private async summaryData(
    r: Row,
    input: SummarizeIncidentDto,
  ): Promise<{
    data: Prisma.IncidentUncheckedUpdateInput;
    linkWo: string | null;
    openWo: boolean;
  }> {
    if (input.workOrderId && input.openWorkOrder)
      throw field422('workOrderId', 'conflict', 'choose an existing work order or open a new one');
    let linkWo: string | null = null;
    if (input.workOrderId) {
      const woId = tryDecodeId('workOrder', input.workOrderId);
      if (!woId) throw field422('workOrderId', 'not_found', 'work order not found');
      linkWo = (await this.linkableWorkOrder('workOrderId', woId, r.vehicleId)).id;
    }
    return {
      data: {
        atFault: input.atFault,
        ...(input.ownExpenseAmount !== undefined
          ? { ownExpenseAmount: dec(input.ownExpenseAmount) }
          : {}),
      },
      linkWo,
      openWo: !!input.openWorkOrder,
    };
  }

  /** ผูก/เปิดใบสั่งซ่อมหลังเขียนเคส (เปิดใหม่ = WorkOrdersService.report origin INCIDENT · รถบริษัทเท่านั้น) */
  private async applyWorkOrder(r: Row, linkWo: string | null, openWo: boolean): Promise<boolean> {
    if (linkWo) {
      await this.attachWorkOrder(linkWo, r.id, 'workOrderId');
      return true;
    }
    if (!openWo) return false;
    const { row: wo } = await this.workOrders.report({
      vehicleId: r.vehicleId,
      origin: 'INCIDENT',
      workType: 'ACCIDENT',
      symptom: r.description.length >= 5 ? r.description.slice(0, 1000) : r.incidentNo,
      reportedVia: 'WEB',
      reportedByDriverId: null,
      incidentId: r.id,
    });
    return !!wo;
  }

  summarize(id: string, input: SummarizeIncidentDto, expected?: number): Promise<Row> {
    return this.summarizeOrClose(id, input, expected, false);
  }

  close(id: string, input: CloseIncidentDto, expected?: number): Promise<Row> {
    return this.summarizeOrClose(id, input, expected, true);
  }

  /**
   * สรุปผล (ฝ่ายผิด · ส่วนที่เราจ่ายเอง · ใบสั่งซ่อม) และปิดเคส (spec/06 FLT-206: เคลมไม่ค้าง + ฝ่ายผิด + ใบสั่งซ่อมที่ผูกจบแล้ว)
   * ปิดเคส → vehicle_cost INCIDENT = ส่วนที่เราจ่ายเอง + ค่าเสียหายส่วนแรก (docs/01 §3.8) เมื่อ > 0 และเป็นรถบริษัท
   */
  private async summarizeOrClose(
    id: string,
    input: CloseIncidentDto,
    expected: number | undefined,
    closing: boolean,
  ): Promise<Row> {
    const tx = this.db.tx;
    const r = await this.lock(id, expected);
    const { data, linkWo, openWo } = await this.summaryData(r, input);
    if (!closing) {
      let after = await this.write(r, data, 'summarized');
      if (await this.applyWorkOrder(after, linkWo, openWo)) after = await this.get(id);
      return after;
    }
    // ปิด: ตรวจก่อนเขียน — ใบที่จะผูก/เปิดใหม่ต้องจบด้วย
    if (openWo)
      throw conflict(
        'openWorkOrder',
        'work_order_open',
        'close the case after the new work order is finished',
      );
    const woIds = [...r.workOrders.map((w) => w.id), ...(linkWo ? [linkWo] : [])];
    const open = woIds.length
      ? await tx.workOrder.findMany({
          where: { id: { in: woIds }, status: { notIn: [...INCIDENT_WO_FINAL] } },
          select: { woNo: true },
        })
      : [];
    if (open.length)
      throw conflict(
        'workOrderId',
        'work_order_open',
        `work orders still open: ${open.map((w) => w.woNo).join(', ')}`,
      );
    // ปิดเคสที่ไม่มีเคลมและไม่มีใบสั่งซ่อม (= แจ้งผิด/ไม่ดำเนินการต่อ) ต้องมีหมายเหตุ ≥ 5 ตัวอักษร (ลงเป็นเหตุผลใน audit)
    if (r.claimStatus === 'NONE' && !woIds.length && (input.note ?? '').length < 5)
      throw field422(
        'note',
        'note_required',
        'a note is required to close a case without claim or work order',
      );
    if (linkWo) await this.attachWorkOrder(linkWo, r.id, 'workOrderId');
    const ctx = requestContext.require();
    let updated!: Row;
    await this.state.transition(tx, {
      docType: ENTITY,
      docId: id,
      table: INCIDENT_TRANSITIONS,
      from: r.status as IncidentStatus,
      event: 'close',
      note: input.note ?? null,
      eventType: 'incident.status_changed',
      apply: async (to) => {
        // เคลมค้าง (ยื่นแล้วรอผล/อนุมัติแล้วรอเงิน) → ปิดไม่ได้ (ต้นแบบ "ยังมีเคลมค้าง … ปิดเคสไม่ได้")
        if (!['NONE', 'PAID', 'REJECTED'].includes(r.claimStatus))
          throw conflict('claim', 'claim_pending', 'the insurance claim is still pending');
        updated = await this.write(
          r,
          {
            ...data,
            status: to,
            closedBy: ctx.actorId ?? null,
            closedAt: this.clock.now(),
            closeNote: input.note ?? null,
          },
          'closed',
          input.note ?? undefined,
        );
        const [dto] = await this.toDtos([updated]);
        return dto as unknown as Record<string, unknown>;
      },
    });
    const own = (updated.ownExpenseAmount ?? new Prisma.Decimal(0)).plus(
      updated.deductibleAmount ?? 0,
    );
    if (updated.vehicle.ownership === 'OWN' && own.gt(0))
      await tx.vehicleCost.create({
        data: {
          tenantId: ctx.tenantId!,
          vehicleId: updated.vehicleId,
          category: 'INCIDENT',
          amount: own,
          occurredOn: asDate(bangkokToday(updated.closedAt ?? this.clock.now())),
          sourceType: ENTITY,
          sourceId: updated.id,
          note: updated.incidentNo,
          createdBy: ctx.actorId ?? null,
        },
      });
    return updated;
  }
}
