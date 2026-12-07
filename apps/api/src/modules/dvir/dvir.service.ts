import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  Prisma,
  type Driver,
  type DvirItem,
  type DvirReport,
  type StoredDocument,
  type Vehicle,
} from '@prisma/client';
import {
  DVIR_NOTE_MIN,
  DVIR_OVERRIDE_REASON_MIN,
  DVIR_EVENT_OMIT,
  DVIR_WO_OPEN,
  scopeAllows,
  type DvirOdometerFlag,
  dvirActions,
  dvirDefectsOpen,
  dvirResult,
  dvirTemplateVersion,
  resolveDvirTemplate,
  type DvirInspectionType,
  type DvirItemStatus,
  type DvirRecordedVia,
  type DvirResult,
  type DvirTemplateItem,
  type WorkOrderStatus,
} from '@tms/domain';
import { AuditService } from '../../audit/audit.service';
import { Clock } from '../../common/clock';
import { encodeId, tryDecodeId } from '../../common/ids';
import { ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { DbService } from '../../db/db.service';
import type { Tx } from '../../db/db.service';
import { lockKey } from '../master/master-kit';
import { readSettings } from '../settings/settings.service';
import { actorNames } from '../stops/actor-names';
import { bangkokToday } from '../vehicle-documents/expiry';
import { VehiclesService } from '../vehicles/vehicles.service';
import { WorkOrdersService } from '../work-orders/work-orders.service';
import type {
  DvirDailyDto,
  DvirFileDto,
  DvirListQuery,
  DvirPageDto,
  DvirReportDto,
  DvirTemplateDto,
} from './dvir.dto';

type Row = DvirReport & {
  vehicle: Vehicle;
  driver: Driver;
  items: DvirItem[];
  workOrder: { id: string; woNo: string; status: WorkOrderStatus } | null;
};
const INCLUDE = {
  vehicle: true,
  driver: true,
  items: { orderBy: { sequence: 'asc' } },
  workOrder: { select: { id: true, woNo: true, status: true } },
} as const;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ENTITY = 'dvir_report';
/** รูปข้อบกพร่อง (POST /v1/documents — รูปจากเว็บใช้ POD_PHOTO แบบหน้าอื่น · DVIR_PHOTO ของแอปตาม docs/01 §5.5 เมื่อเพิ่มชนิด) */
const PHOTO_KINDS = ['POD_PHOTO', 'DVIR_PHOTO', 'OTHER'];
const PHOTO_MIME = ['image/png', 'image/jpeg', 'image/webp'];
const SIGNATURE_KINDS = ['SIGNATURE', 'POD_SIGNATURE'];
const SIGNATURE_MIME = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'];
const ZERO = '00000000-0000-0000-0000-000000000000';

const field422 = (field: string, code: string, message: string) =>
  new ProblemException('validation_failed', undefined, [{ field, code, message }]);
const num = (d: Prisma.Decimal | null) => (d === null ? null : Number(d));
const CLIENT_DOC_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * object ของ webhook `dvir.submitted` = `GET /v1/dvir-reports/{id}` − ข้อมูลส่วนบุคคล/ภายใน (ผู้บันทึก/ผู้อนุมัติออกรถ/เหตุผล/
 * หมายเหตุรายข้อ/พิกัด/clientEventId/actions) — หมายเหตุรายข้อเป็น null (คงรูปของ schema)
 */
export function dvirEventView(dto: DvirReportDto): Record<string, unknown> {
  const out: Record<string, unknown> = {
    ...dto,
    items: dto.items.map((i) => ({ ...i, note: null })),
  };
  for (const k of DVIR_EVENT_OMIT) delete out[k];
  return out;
}

/** ช่วงวันเวลาไทย [00:00, 00:00 วันถัดไป) เป็นเวลา UTC — วันที่ไม่จริง → 422 */
export function bangkokDayRangeChecked(day: string, field: string): { from: Date; to: Date } {
  const t = Date.parse(`${day}T00:00:00Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
    Number.isNaN(t) ||
    new Date(t).toISOString().slice(0, 10) !== day
  )
    throw field422(field, 'invalid_date', 'must be a real date (YYYY-MM-DD)');
  return bangkokDayRange(day);
}

/**
 * ใบตรวจล่าสุดของวันต่อรถบริษัทที่ใช้งาน (ต้นแบบ specDvr) — ใช้ร่วมกับการ์ด "ไม่ผ่าน" และ badge เมนู `dvr` (นิยามเดียวกัน)
 */
export async function latestPreTripPerVehicle<T extends { vehicleId: string }>(
  day: string,
  find: (where: Prisma.DvirReportWhereInput) => Promise<T[]>,
): Promise<Map<string, T>> {
  const { from, to } = bangkokDayRange(day);
  const rows = await find({
    inspectionType: 'PRE_TRIP',
    inspectedAt: { gte: from, lt: to },
    vehicle: { ownership: 'OWN', deletedAt: null, status: { not: 'RETIRED' } },
  });
  const latest = new Map<string, T>();
  for (const r of rows) if (!latest.has(r.vehicleId)) latest.set(r.vehicleId, r);
  return latest;
}

/** badge เมนู `dvr` = การ์ด "ไม่ผ่าน" ของวันนี้ (รถที่ใบล่าสุดของวันเป็น FAIL) */
export async function dvirFailedToday(tx: Tx, now: Date): Promise<number> {
  const latest = await latestPreTripPerVehicle(bangkokToday(now), (where) =>
    tx.dvirReport.findMany({
      where,
      select: { vehicleId: true, result: true },
      orderBy: [{ inspectedAt: 'desc' }, { id: 'desc' }],
    }),
  );
  return [...latest.values()].filter((r) => r.result === 'FAIL').length;
}

/** ช่วงวันเวลาไทย [00:00, 00:00 วันถัดไป) เป็นเวลา UTC */
export function bangkokDayRange(day: string): { from: Date; to: Date } {
  const from = new Date(Date.parse(`${day}T00:00:00Z`) - 7 * 3600_000);
  return { from, to: new Date(from.getTime() + 24 * 3600_000) };
}

/**
 * ข้อมูลใบตรวจ — ทางเดียวของการบันทึก (หน้าเว็บ `POST /v1/dvir-reports` และแอปคนขับ `POST /v1/driver/dvir` / `dvirReports[]` ของ
 * `POST /v1/driver/events` ภายหลัง) · id เป็น uuid ภายใน (ผู้เรียกถอด id สาธารณะก่อน)
 */
export interface SubmitDvirInput {
  clientEventId: string;
  vehicleId: string;
  driverId: string;
  driverDeviceId?: string | null;
  tripId?: string | null;
  inspectionType?: DvirInspectionType;
  /** occurredAt ของเครื่อง (ไม่ส่ง = เวลาที่รับ) */
  inspectedAt?: Date;
  odometerKm: number;
  lat?: number | null;
  lng?: number | null;
  items: {
    itemCode: string;
    status: DvirItemStatus;
    note?: string | null;
    /** รูปที่มีแถวไฟล์แล้ว (uuid ภายใน) — เว็บต้อง READY · แอปอ้างไฟล์ที่ยัง PENDING ได้ (อัปโหลดตามหลัง) */
    photoDocumentIds?: string[];
    /**
     * แอปเท่านั้น: `clientDocumentId` (UUID ที่แอปจองไฟล์) ของรูปที่ยังไม่มีแถวไฟล์ — นับใน `attachments_pending`
     * ผูกภายหลังด้วย `refreshAttachments` (docs/01 §5.5 "ไฟล์ส่งหลัง event เสมอ")
     */
    pendingClientDocumentIds?: string[];
  }[];
  /** ลายเซ็น (uuid ไฟล์) — เว็บต้อง READY · แอปยัง PENDING ได้ */
  signatureDocumentId?: string | null;
  /** แอปเท่านั้น: clientDocumentId ของลายเซ็นที่ยังไม่มีแถวไฟล์ (ผูกภายหลังด้วย `refreshAttachments`) */
  signatureClientDocumentId?: string | null;
  overrideReason?: string | null;
  via: DvirRecordedVia;
}

function auditView(r: DvirReport): Record<string, unknown> {
  return {
    vehicleId: r.vehicleId,
    driverId: r.driverId,
    inspectionType: r.inspectionType,
    inspectedAt: r.inspectedAt.toISOString(),
    odometerKm: num(r.odometerKm),
    odometerFlag: r.odometerFlag,
    attachmentsPending: r.attachmentsPending,
    result: r.result,
    defectCount: r.defectCount,
    criticalDefectCount: r.criticalDefectCount,
    workOrderId: r.workOrderId,
    overrideReason: r.overrideReason,
    recordedVia: r.recordedVia,
  };
}

/**
 * ตรวจรถก่อนออก — DVIR (P2D-ST7-T01; docs/01 §3.9 + §5.5, docs/04 E2 M7 + B2 ส่วน 9 · plan/14 DR-04)
 * - idempotent ด้วย `clientEventId` (ส่งซ้ำ = ใบเดิม ไม่เปิดใบสั่งซ่อมซ้ำ)
 * - เลขไมล์บังคับ ไม่ถอยหลัง → ประวัติเลขไมล์แหล่ง DVIR + `vehicle.odometer_km`
 * - ข้อวิกฤตไม่ผ่าน → ใบสั่งซ่อม REPORTED origin DVIR อัตโนมัติ (WorkOrdersService.report — แจ้งผู้จ่ายงาน/ผู้อนุมัติ)
 *   **ไม่บล็อก** การเริ่มงาน: อนุญาตออกรถได้ด้วยเหตุผล (override + audit) · ไม่เปลี่ยนสถานะรถ (docs ไม่กำหนด)
 * - รถบริษัทเท่านั้น (รถร่วมไม่มีใบสั่งซ่อม — docs/01 §3.8)
 */
@Injectable()
export class DvirService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly vehicles: VehiclesService,
    private readonly workOrders: WorkOrdersService,
    private readonly clock: Clock,
  ) {}

  // ---------- อ่าน ----------

  async get(id: string): Promise<Row> {
    const r = await this.db.tx.dvirReport.findUnique({ where: { id }, include: INCLUDE });
    if (!r) throw new ProblemException('not_found');
    return r as Row;
  }

  async toDtos(rows: Row[]): Promise<DvirReportDto[]> {
    const tx = this.db.tx;
    const fileIds = [...new Set(rows.flatMap((r) => r.items.flatMap((i) => i.photoDocumentIds)))];
    const files = new Map<string, StoredDocument>(
      fileIds.length
        ? (
            await tx.storedDocument.findMany({ where: { id: { in: fileIds }, status: 'READY' } })
          ).map((d) => [d.id, d])
        : [],
    );
    const names = await actorNames(
      tx,
      rows.flatMap((r) => [r.createdBy, r.overriddenBy]),
    );
    // การกระทำบนใบ = เฉพาะผู้มีสิทธิ์เขียน (work-orders:write)
    const canWrite = scopeAllows(requestContext.get()?.scopes ?? [], 'work-orders:write');
    const person = (id: string | null) =>
      id ? { id: UUID_RE.test(id) ? encodeId('user', id) : id, name: names.get(id) ?? null } : null;
    const file = (id: string): DvirFileDto | null => {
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
    return rows.map((r) => {
      const items = r.items.map((i) => ({
        sequence: i.sequence,
        itemCode: i.itemCode,
        label: i.labelSnapshot,
        isCritical: i.isCritical,
        status: i.status as DvirItemStatus,
        note: i.note,
        photos: i.photoDocumentIds.flatMap((id) => {
          const f = file(id);
          return f ? [f] : [];
        }),
      }));
      return {
        id: encodeId('dvirReport', r.id),
        clientEventId: r.clientEventId,
        vehicle: {
          id: encodeId('vehicle', r.vehicle.id),
          plate: r.vehicle.plate,
          plateProvince: r.vehicle.plateProvince,
        },
        driver: { id: encodeId('driver', r.driver.id), name: r.driver.name },
        tripId: r.tripId ? encodeId('trip', r.tripId) : null,
        inspectionType: r.inspectionType as DvirInspectionType,
        inspectedAt: r.inspectedAt.toISOString(),
        receivedAt: r.createdAt.toISOString(),
        odometerKm: Number(r.odometerKm),
        odometerFlag: r.odometerFlag as DvirOdometerFlag | null,
        attachmentsPending: r.attachmentsPending,
        warnings: r.odometerFlag
          ? [
              {
                code:
                  r.odometerFlag === 'BACKWARDS'
                    ? ('odometer_backwards' as const)
                    : ('odometer_after_later' as const),
              },
            ]
          : [],
        lat: num(r.lat),
        lng: num(r.lng),
        result: r.result as DvirResult,
        defectCount: r.defectCount,
        criticalDefectCount: r.criticalDefectCount,
        defectsOpen: dvirDefectsOpen(r.defectCount, r.workOrder?.status ?? null),
        photoCount: items.reduce((a, i) => a + i.photos.length, 0),
        items,
        workOrder: r.workOrder
          ? {
              id: encodeId('workOrder', r.workOrder.id),
              woNo: r.workOrder.woNo,
              status: r.workOrder.status,
            }
          : null,
        overrideReason: r.overrideReason,
        overriddenBy: person(r.overriddenBy),
        overriddenAt: r.overriddenAt?.toISOString() ?? null,
        signatureDocumentId: r.signatureDocumentId
          ? encodeId('document', r.signatureDocumentId)
          : null,
        templateVersion: r.templateVersion,
        recordedVia: r.recordedVia as DvirRecordedVia,
        recordedBy: r.recordedVia === 'WEB' ? person(r.createdBy) : null,
        actions: !canWrite
          ? []
          : dvirActions({
              defectCount: r.defectCount,
              result: r.result as DvirResult,
              hasWorkOrder: !!r.workOrderId,
              overridden: !!r.overrideReason,
            }),
        version: r.version,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      };
    });
  }

  /** ตัวกรอง id สาธารณะ — ผิดรูป/ไม่พบ = ไม่มีแถว */
  private ref(kind: 'vehicle' | 'driver', v: string | undefined) {
    if (!v) return undefined;
    return tryDecodeId(kind, v) ?? ZERO;
  }

  /** รายการ — ตรวจล่าสุดก่อน (inspectedAt, id) keyset */
  async list(q: DvirListQuery): Promise<DvirPageDto> {
    const limit = q.limit ?? 50;
    const and: Prisma.DvirReportWhereInput[] = [];
    const vid = this.ref('vehicle', q.vehicleId);
    if (vid) and.push({ vehicleId: vid });
    const did = this.ref('driver', q.driverId);
    if (did) and.push({ driverId: did });
    if (q.result) and.push({ result: { in: q.result.split(',') } });
    if (q.from) and.push({ inspectedAt: { gte: bangkokDayRangeChecked(q.from, 'from').from } });
    if (q.to) and.push({ inspectedAt: { lt: bangkokDayRangeChecked(q.to, 'to').to } });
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
      and.push({ OR: [{ inspectedAt: { lt: k } }, { inspectedAt: k, id: { lt: c.i } }] });
    }
    const rows = (await this.db.tx.dvirReport.findMany({
      where: { AND: and },
      include: INCLUDE,
      orderBy: [{ inspectedAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    })) as Row[];
    const hasMore = rows.length > limit;
    const slice = hasMore ? rows.slice(0, limit) : rows;
    const last = slice[slice.length - 1];
    return {
      data: await this.toDtos(slice),
      nextCursor:
        hasMore && last
          ? Buffer.from(JSON.stringify({ k: last.inspectedAt.toISOString(), i: last.id })).toString(
              'base64url',
            )
          : null,
      hasMore,
    };
  }

  /**
   * ผลตรวจประจำวัน (ต้นแบบ specDvr — 1 แถวต่อรถบริษัท): ใบ PRE_TRIP ล่าสุดของวัน หรือ "ยังไม่ตรวจ"
   * คนขับของแถวที่ยังไม่ตรวจ = คนขับประจำรถ (ถ้ามี)
   */
  async daily(date?: string): Promise<DvirDailyDto> {
    const tx = this.db.tx;
    const day = date ?? bangkokToday(this.clock.now());
    if (date) bangkokDayRangeChecked(date, 'date');
    const vehicles = await tx.vehicle.findMany({
      where: { ownership: 'OWN', deletedAt: null, status: { not: 'RETIRED' } },
      include: {
        defaultDrivers: { where: { deletedAt: null }, orderBy: { createdAt: 'asc' }, take: 1 },
      },
      orderBy: [{ plate: 'asc' }, { id: 'asc' }],
    });
    const latest = await latestPreTripPerVehicle(
      day,
      async (where) =>
        (await tx.dvirReport.findMany({
          where,
          include: INCLUDE,
          orderBy: [{ inspectedAt: 'desc' }, { id: 'desc' }],
        })) as Row[],
    );
    const dtos = new Map(
      (await this.toDtos([...latest.values()])).map((d, i) => [
        [...latest.values()][i]!.vehicleId,
        d,
      ]),
    );
    const rows = vehicles.map((v) => {
      const rep = dtos.get(v.id) ?? null;
      const d = v.defaultDrivers[0];
      return {
        vehicle: { id: encodeId('vehicle', v.id), plate: v.plate, plateProvince: v.plateProvince },
        driver: rep ? rep.driver : d ? { id: encodeId('driver', d.id), name: d.name } : null,
        report: rep,
      };
    });
    const reps = rows.flatMap((r) => (r.report ? [r.report] : []));
    return {
      date: day,
      summary: {
        vehicles: rows.length,
        inspected: reps.length,
        failed: reps.filter((r) => r.result === 'FAIL').length,
        passed: reps.filter((r) => r.result !== 'FAIL').length,
        openDefects: reps.reduce((a, r) => a + (r.defectsOpen ? r.defectCount : 0), 0),
        openReports: reps.filter((r) => r.defectsOpen).length,
        notInspected: rows.length - reps.length,
      },
      rows,
    };
  }

  /** รถที่ตรวจได้: รถบริษัท ไม่ปลดระวาง ไม่ถูกลบ */
  private async vehicleFor(id: string): Promise<Vehicle> {
    const v = await this.db.tx.vehicle.findFirst({ where: { id, deletedAt: null } });
    if (!v) throw field422('vehicleId', 'not_found', 'vehicle not found');
    if (v.ownership !== 'OWN')
      throw field422('vehicleId', 'subcontract_vehicle', 'DVIR is for company vehicles only');
    if (v.status === 'RETIRED')
      throw field422('vehicleId', 'vehicle_retired', 'vehicle is retired');
    return v;
  }

  private async templateOf(
    v: Vehicle,
  ): Promise<{ items: DvirTemplateItem[]; source: DvirTemplateDto['source'] }> {
    const ctx = requestContext.require();
    const s = await readSettings(this.db.tx, ctx.tenantId!, ['dvir.template']);
    return resolveDvirTemplate(s['dvir.template'], encodeId('vehicleType', v.vehicleTypeId));
  }

  /** ตรวจแล้ววันนี้ (เวลาไทย) — PRE_TRIP ของรถ (+ คนขับ) · ใช้กับ `requiredToday` และ `GET /driver/today` `dvirDoneToday` */
  async doneToday(vehicleId: string, driverId?: string | null): Promise<boolean> {
    const { from, to } = bangkokDayRange(bangkokToday(this.clock.now()));
    const n = await this.db.tx.dvirReport.count({
      where: {
        vehicleId,
        ...(driverId ? { driverId } : {}),
        inspectionType: 'PRE_TRIP',
        inspectedAt: { gte: from, lt: to },
      },
    });
    return n > 0;
  }

  async required(): Promise<boolean> {
    const ctx = requestContext.require();
    const s = await readSettings(this.db.tx, ctx.tenantId!, ['dvir.required']);
    return s['dvir.required'] === true;
  }

  /** checklist ของรถ (docs/01 §5.5 `GET /driver/dvir/template`) */
  async template(vehicleId: string, driverId?: string | null): Promise<DvirTemplateDto> {
    const v = await this.vehicleFor(vehicleId);
    const t = await this.templateOf(v);
    const required = await this.required();
    return {
      vehicleId: encodeId('vehicle', v.id),
      templateVersion: dvirTemplateVersion(t.items),
      source: t.source,
      items: t.items,
      required,
      requiredToday: required && !(await this.doneToday(v.id, driverId)),
    };
  }

  // ---------- เขียน ----------

  /**
   * รูปข้อบกพร่อง: ของ tenant นี้ (RLS) ชนิด/ไฟล์รูป ยังไม่ผูกกับรายการอื่น
   * เว็บ = อัปโหลดเสร็จแล้ว (READY) · แอป = ยัง PENDING ได้ (ไฟล์ส่งหลังใบ) → คืนจำนวนที่ยังไม่พร้อม
   */
  /** ไฟล์ใช้ได้: ชนิด/MIME ตรง · ยังไม่ผูกรายการอื่น · READY (แอปยัง PENDING ได้ — อัปโหลดตามหลัง) */
  private fileOk(
    d: StoredDocument,
    kinds: string[],
    mimes: string[],
    via: DvirRecordedVia,
    selfId?: string,
  ): boolean {
    const okStatus = d.status === 'READY' || (via === 'APP' && d.status === 'PENDING');
    const free =
      (d.entityType === null && d.entityId === null) ||
      (selfId !== undefined && d.entityType === ENTITY && d.entityId === selfId);
    return okStatus && kinds.includes(d.kind) && mimes.includes(d.mimeType) && free;
  }

  /**
   * รูปข้อบกพร่อง: ของ tenant นี้ (RLS) ชนิด/ไฟล์รูป ยังไม่ผูกกับรายการอื่น
   * เว็บ = อัปโหลดเสร็จแล้ว (READY) · แอป = ยัง PENDING ได้ (ไฟล์ส่งหลังใบ) → คืนจำนวนที่ยังไม่พร้อม
   */
  private async photos(ids: string[], field: string, via: DvirRecordedVia): Promise<number> {
    if (!ids.length) return 0;
    const docs = await this.db.tx.storedDocument.findMany({ where: { id: { in: ids } } });
    if (docs.length !== ids.length) throw field422(field, 'not_found', 'document not found');
    if (docs.some((d) => d.entityType !== null || d.entityId !== null))
      throw field422(field, 'file_in_use', 'file is already attached to another record');
    if (docs.some((d) => !this.fileOk(d, PHOTO_KINDS, PHOTO_MIME, via)))
      throw field422(field, 'invalid_file', 'photos must be uploaded image documents');
    return docs.filter((d) => d.status !== 'READY').length;
  }

  /** ข้อตรวจครบและถูกต้องตาม checklist (ไม่ขึ้นกับรูป/เที่ยว/สิทธิ์) — ไม่ผ่าน = 422 ที่ส่งซ้ำก็ไม่ผ่าน */
  private checkItems(
    template: DvirTemplateItem[],
    items: SubmitDvirInput['items'],
    via: DvirRecordedVia,
  ) {
    const byCode = new Map(template.map((x, i) => [x.code, { ...x, sequence: i + 1 }]));
    const seen = new Set<string>();
    const allPhotos: string[] = [];
    const allPending: string[] = [];
    items.forEach((it, i) => {
      const f = `items[${i}]`;
      if (!byCode.has(it.itemCode))
        throw field422(
          `${f}.itemCode`,
          'unknown_item',
          `${it.itemCode} is not in the checklist of this vehicle`,
        );
      if (seen.has(it.itemCode)) throw field422(`${f}.itemCode`, 'duplicate', 'item is duplicated');
      seen.add(it.itemCode);
      const ph = [...new Set(it.photoDocumentIds ?? [])];
      const pend = [...new Set(it.pendingClientDocumentIds ?? [])];
      if (pend.length && via !== 'APP')
        throw field422(
          `${f}.photoDocumentIds`,
          'invalid_file',
          'photos must be uploaded documents',
        );
      if (pend.some((c) => !CLIENT_DOC_RE.test(c)))
        throw field422(`${f}.photoDocumentIds`, 'invalid_file', 'clientDocumentId must be a UUID');
      // ข้อวิกฤตต้องตรวจจริง — NA ไม่ได้ (docs/04 M7 มีแค่ ผ่าน/ไม่ผ่าน; docs/01 มี NA แต่ไม่ระบุข้อวิกฤต → ระวังไว้ก่อน [OPEN — PO])
      if (it.status === 'NA' && byCode.get(it.itemCode)!.critical)
        throw field422(`${f}.status`, 'critical_na', 'a critical item cannot be NA');
      if (it.status === 'FAIL') {
        if (!it.note || it.note.trim().length < DVIR_NOTE_MIN)
          throw field422(
            `${f}.note`,
            'required',
            `note is required for a failed item (≥ ${DVIR_NOTE_MIN} chars)`,
          );
        if (!ph.length && !pend.length)
          throw field422(
            `${f}.photoDocumentIds`,
            'required',
            'at least 1 photo is required for a failed item',
          );
      }
      allPhotos.push(...ph);
      allPending.push(...pend);
    });
    const missing = template.filter((x) => !seen.has(x.code)).map((x) => x.code);
    if (missing.length)
      throw field422(
        'items',
        'incomplete',
        `every checklist item is required (missing ${missing.join(', ')})`,
      );
    if (
      new Set(allPhotos).size !== allPhotos.length ||
      new Set(allPending).size !== allPending.length
    )
      throw field422('items', 'duplicate_photo', 'a photo can be attached to one item only');
    return { byCode, allPhotos, allPending };
  }

  /**
   * ใบที่แอปบอกว่าส่งไม่ได้: ข้อตรวจผิดกติกาจริงไหม (เช่น ข้อวิกฤต NA จากแอป 0.0.2) + ชื่อข้อ/ทะเบียนให้คนอ่าน
   * ไม่ตรวจว่ายังเป็นรถของคนขับไหม — ใบเก่าค้างมานาน รถอาจเปลี่ยนไปแล้ว
   */
  async inspectRefused(
    vehicleId: string,
    items: {
      itemCode: string;
      status: 'PASS' | 'FAIL' | 'NA';
      note?: string | null;
      photoDocumentIds?: string[];
    }[],
  ) {
    const v = await this.db.tx.vehicle.findFirst({ where: { id: vehicleId } });
    if (!v) throw new ProblemException('not_found');
    const tpl = await this.templateOf(v);
    const byCode = new Map(tpl.items.map((x) => [x.code, x]));
    let refused = false;
    try {
      this.checkItems(
        tpl.items,
        items.map((x) => ({
          ...x,
          note: x.note ?? null,
          photoDocumentIds: (x.photoDocumentIds ?? []).filter((r) => !CLIENT_DOC_RE.test(r)),
          pendingClientDocumentIds: (x.photoDocumentIds ?? []).filter((r) => CLIENT_DOC_RE.test(r)),
        })),
        'APP',
      );
    } catch (e) {
      if (!(e instanceof ProblemException)) throw e;
      refused = true;
    }
    return {
      refused,
      plate: v.plate,
      items: items.map((x) => ({
        label: byCode.get(x.itemCode)?.label ?? x.itemCode,
        critical: byCode.get(x.itemCode)?.critical ?? false,
        status: x.status,
        note: x.note?.trim() || null,
        photos: x.photoDocumentIds?.length ?? 0,
      })),
    };
  }

  /**
   * บันทึกผลตรวจ — `clientEventId` ซ้ำ = คืนใบเดิม (`created: false`)
   * ข้อวิกฤตไม่ผ่าน → ใบสั่งซ่อมอัตโนมัติ 1 ใบ (แจ้งผู้จ่ายงาน) · ไม่บล็อกการเริ่มงาน
   */
  async submit(input: SubmitDvirInput): Promise<{ row: Row; created: boolean }> {
    const tx = this.db.tx;
    const ctx = requestContext.require();
    await lockKey(tx, `dvir.client:${input.clientEventId}`);
    const dup = await tx.dvirReport.findUnique({
      where: {
        tenantId_clientEventId: { tenantId: ctx.tenantId!, clientEventId: input.clientEventId },
      },
      include: INCLUDE,
    });
    if (dup) {
      // clientEventId เดิมแต่คนละรถ/คนขับ = ไม่ใช่ใบเดียวกัน (กันอ่านใบของผู้อื่นด้วยการเดา id)
      if (dup.vehicleId !== input.vehicleId || dup.driverId !== input.driverId)
        throw new ProblemException('conflict', undefined, [
          {
            field: 'clientEventId',
            code: 'client_event_id_conflict',
            message: 'clientEventId was already used for another inspection',
          },
        ]);
      return { row: dup as Row, created: false };
    }

    const v = await this.vehicleFor(input.vehicleId);
    const d = await tx.driver.findFirst({ where: { id: input.driverId, deletedAt: null } });
    if (!d) throw field422('driverId', 'not_found', 'driver not found');
    if (input.tripId) {
      const t = await tx.trip.findFirst({
        where: { id: input.tripId },
        select: { id: true, vehicleId: true },
      });
      if (!t) throw field422('tripId', 'not_found', 'trip not found');
      if (t.vehicleId !== v.id)
        throw field422('tripId', 'vehicle_mismatch', 'trip is for another vehicle');
    }
    const now = this.clock.now();
    const inspectedAt = input.inspectedAt ?? now;
    if (inspectedAt.getTime() > now.getTime() + 5 * 60_000)
      throw field422('inspectedAt', 'future', 'inspectedAt must not be in the future');

    // ---- ข้อตรวจ: ครบทุกข้อของ checklist ไม่มีข้อแปลก/ซ้ำ · ไม่ผ่าน = หมายเหตุ + รูป ≥ 1 (docs/01 §3.9) ----
    const tpl = await this.templateOf(v);
    const { byCode, allPhotos, allPending } = this.checkItems(tpl.items, input.items, input.via);
    const notReady = await this.photos(allPhotos, 'items', input.via);
    let sigPending = 0;
    if (input.signatureDocumentId && input.signatureClientDocumentId)
      throw field422('signatureDocumentId', 'invalid_file', 'send one signature reference');
    if (input.signatureClientDocumentId) {
      if (input.via !== 'APP' || !CLIENT_DOC_RE.test(input.signatureClientDocumentId))
        throw field422(
          'signatureDocumentId',
          'invalid_file',
          'signature must be an uploaded document',
        );
      sigPending = 1;
    }
    if (input.signatureDocumentId) {
      const s = await tx.storedDocument.findFirst({ where: { id: input.signatureDocumentId } });
      if (!s || !this.fileOk(s, SIGNATURE_KINDS, SIGNATURE_MIME, input.via))
        throw field422(
          'signatureDocumentId',
          'invalid_file',
          'signature must be an uploaded SIGNATURE document',
        );
      if (s.status !== 'READY') sigPending = 1;
    }

    const items = input.items.map((it) => {
      const t = byCode.get(it.itemCode)!;
      return {
        sequence: t.sequence,
        itemCode: t.code,
        labelSnapshot: t.label,
        isCritical: t.critical,
        status: it.status,
        note: it.note?.trim() ? it.note.trim() : null,
        photoDocumentIds: [...new Set(it.photoDocumentIds ?? [])],
        pendingClientDocumentIds: [...new Set(it.pendingClientDocumentIds ?? [])],
      };
    });
    const res = dvirResult(items);
    const override = input.overrideReason?.trim() || null;
    if (override && res.result === 'FAIL' && override.length < DVIR_OVERRIDE_REASON_MIN)
      throw field422(
        'overrideReason',
        'too_short',
        `reason must be at least ${DVIR_OVERRIDE_REASON_MIN} characters`,
      );
    const keepOverride = res.result === 'FAIL' ? override : null;

    // ---- เลขไมล์: ตามลำดับเวลา → ประวัติเลขไมล์ DVIR · ผิดลำดับ = เก็บใบพร้อมธง (docs/01 §3.9 "มิฉะนั้น flag") ----
    const id = randomUUID();
    const odometerFlag = await this.vehicles.recordFromDvir(
      v.id,
      input.odometerKm,
      inspectedAt,
      encodeId('dvirReport', id),
    );

    const created = await tx.dvirReport.create({
      data: {
        id,
        tenantId: ctx.tenantId!,
        clientEventId: input.clientEventId,
        vehicleId: v.id,
        driverId: d.id,
        driverDeviceId: input.driverDeviceId ?? null,
        tripId: input.tripId ?? null,
        inspectionType: input.inspectionType ?? 'PRE_TRIP',
        inspectedAt,
        odometerKm: new Prisma.Decimal(input.odometerKm),
        odometerFlag,
        attachmentsPending: notReady + allPending.length + sigPending,
        lat: input.lat ?? null,
        lng: input.lng ?? null,
        result: res.result,
        defectCount: res.defectCount,
        criticalDefectCount: res.criticalDefectCount,
        overrideReason: keepOverride,
        overriddenBy: keepOverride ? (ctx.actorId ?? null) : null,
        overriddenAt: keepOverride ? now : null,
        signatureDocumentId: input.signatureDocumentId ?? null,
        signatureClientDocumentId: input.signatureClientDocumentId ?? null,
        templateVersion: dvirTemplateVersion(tpl.items),
        recordedVia: input.via,
        createdBy: ctx.actorId ?? null,
        items: { create: items.map((x) => ({ ...x, tenantId: ctx.tenantId! })) },
      },
    });
    if (allPhotos.length)
      await tx.storedDocument.updateMany({
        where: { id: { in: allPhotos }, entityId: null },
        data: { entityType: ENTITY, entityId: id },
      });
    if (input.signatureDocumentId)
      await tx.storedDocument.updateMany({
        where: { id: input.signatureDocumentId, entityId: null },
        data: { entityType: ENTITY, entityId: id },
      });
    await this.audit.record({
      action: 'dvir_report.created',
      entityType: ENTITY,
      entityId: id,
      after: auditView(created),
      ...(keepOverride
        ? { reason: keepOverride }
        : odometerFlag
          ? { reason: `odometer_${odometerFlag.toLowerCase()}: ${input.odometerKm}` }
          : {}),
    });

    // ---- ข้อวิกฤตไม่ผ่าน → ใบสั่งซ่อมอัตโนมัติ (docs/01 §3.9 `work_order_id`) ----
    if (res.criticalDefectCount > 0) await this.openWorkOrder(created, d, input.via, null, true);

    const row = await this.get(id);
    const [dto] = await this.toDtos([row]);
    await tx.domainEvent.create({
      data: {
        tenantId: ctx.tenantId!,
        type: 'dvir.submitted',
        entityType: ENTITY,
        localId: id,
        snapshot: dvirEventView(dto!) as unknown as Prisma.InputJsonValue,
        previousAttributes: {},
        requestId: ctx.requestId ?? null,
        actorId: ctx.actorId ?? null,
      },
    });
    return { row, created: true };
  }

  /** อาการของใบสั่งซ่อม = ข้อที่ไม่ผ่าน (ข้อวิกฤตก่อน) — รูปอยู่ที่ใบตรวจ */
  private symptom(items: DvirItem[], note: string | null): string {
    const fails = items
      .filter((i) => i.status === 'FAIL')
      .sort((a, b) => Number(b.isCritical) - Number(a.isCritical) || a.sequence - b.sequence)
      .map((i) => `${i.labelSnapshot}: ${i.note ?? ''}`.trim());
    const s = `DVIR ${fails.join(' · ')}${note ? ` · ${note}` : ''}`;
    return s.length > 1000 ? `${s.slice(0, 999)}…` : s;
  }

  /**
   * ใบสั่งซ่อมของใบตรวจ: รถมีใบจาก DVIR ที่ยังเปิด (REPORTED/APPROVED/IN_PROGRESS) → ผูกใบเดิม ไม่เปิดใหม่/ไม่แจ้งซ้ำ
   * ไม่มี → เปิดใหม่ (origin DVIR · เลขไมล์ของใบตรวจเป็นค่าบันทึกของใบ ไม่ลงประวัติซ้ำ) · `reuse = false` = เปิดใหม่เสมอ (กดจากหน้าเว็บ)
   */
  private async openWorkOrder(
    r: DvirReport,
    d: Driver,
    via: DvirRecordedVia,
    note: string | null,
    reuse: boolean,
  ) {
    const tx = this.db.tx;
    const open = reuse
      ? await tx.workOrder.findFirst({
          where: { vehicleId: r.vehicleId, origin: 'DVIR', status: { in: [...DVIR_WO_OPEN] } },
          orderBy: { reportedAt: 'desc' },
          select: { id: true, woNo: true },
        })
      : null;
    const items = open ? [] : await tx.dvirItem.findMany({ where: { dvirReportId: r.id } });
    const wo =
      open ??
      (
        await this.workOrders.report({
          vehicleId: r.vehicleId,
          origin: 'DVIR',
          workType: 'BREAKDOWN',
          symptom: this.symptom(items, note),
          reportedVia: via === 'APP' ? 'APP' : 'WEB',
          reportedByDriverId: d.id,
          reportedAt: r.inspectedAt,
          ...(r.odometerFlag
            ? {}
            : { odometerKm: Number(r.odometerKm), odometerSnapshotOnly: true }),
        })
      ).row;
    const u = await tx.dvirReport.updateMany({
      where: { id: r.id, workOrderId: null },
      data: { workOrderId: wo.id, version: { increment: 1 } },
    });
    if (u.count !== 1) throw new ProblemException('precondition_failed');
    await this.audit.record({
      action: open ? 'dvir_report.work_order_linked' : 'dvir_report.work_order_opened',
      entityType: ENTITY,
      entityId: r.id,
      before: { workOrderId: null },
      after: { workOrderId: wo.id, woNo: wo.woNo },
    });
    return wo;
  }

  private async lock(id: string, expected?: number): Promise<Row> {
    await this.db.tx.$queryRaw`SELECT id FROM dvir_report WHERE id = ${id}::uuid FOR UPDATE`;
    const r = await this.get(id);
    if (expected !== undefined && expected !== r.version)
      throw new ProblemException('precondition_failed');
    return r;
  }

  /** เปิดใบสั่งซ่อมจากข้อบกพร่อง (ต้นแบบ dvrWo) — มีข้อไม่ผ่านและยังไม่มีใบ */
  async openWorkOrderFor(id: string, note: string | null, expected?: number): Promise<Row> {
    const r = await this.lock(id, expected);
    if (r.defectCount === 0 || r.workOrderId)
      throw new ProblemException('invalid_state_transition');
    await this.openWorkOrder(r, r.driver, 'WEB', note?.trim() || null, false);
    return this.get(id);
  }

  /**
   * อนุญาตออกรถทั้งที่ผล FAIL (docs/04 E2 M7 "ไม่บล็อก เริ่มงาน (override + เหตุผล)" · DR-04)
   * ครั้งเดียวต่อใบ · เหตุผล + audit
   */
  async override(id: string, reason: string, expected?: number): Promise<Row> {
    const ctx = requestContext.require();
    const r = await this.lock(id, expected);
    if (r.result !== 'FAIL' || r.overrideReason)
      throw new ProblemException('invalid_state_transition');
    const now = this.clock.now();
    await this.db.tx.dvirReport.update({
      where: { id },
      data: {
        overrideReason: reason,
        overriddenBy: ctx.actorId ?? null,
        overriddenAt: now,
        version: { increment: 1 },
      },
    });
    await this.audit.record({
      action: 'dvir_report.overridden',
      entityType: ENTITY,
      entityId: id,
      before: { overrideReason: null },
      after: { overrideReason: reason },
      reason,
    });
    return this.get(id);
  }

  // ---------- รูปที่มาทีหลัง (แอป offline) ----------

  /** ใบของคนขับที่ยังรอรูป — ให้งานไฟล์ของแอป (DVIR_PHOTO READY) เรียก `refreshAttachments` ต่อ */
  async pendingReportIds(driverId: string): Promise<string[]> {
    const rows = await this.db.tx.dvirReport.findMany({
      where: { driverId, attachmentsPending: { gt: 0 } },
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  /**
   * นับ/ผูกรูปและลายเซ็นของใบใหม่ (เรียกเมื่อไฟล์ของแอปอัปโหลดเสร็จ — สัญญาใน spec/12 §3):
   * - `resolve(clientDocumentIds)` → map clientDocumentId → uuid ไฟล์ (งานไฟล์ของแอปเป็นผู้ให้ — อ่าน `stored_document.client_document_id`)
   *   ไฟล์ที่ได้ต้องผ่านเกณฑ์เดียวกับตอนส่ง (ของ tenant นี้ · ชนิด/MIME · ยังไม่ผูกรายการอื่น) — ไม่ผ่าน = ไม่ผูก (ยังรออยู่)
   * - ผูกแล้ว: ย้ายจาก pending → `photo_document_ids` / `signature_document_id` · version +1 (ETag) · audit `dvir_report.attachments_added`
   * - `attachments_pending` = ไฟล์ที่ยังไม่ READY + clientDocumentId ที่ยังไม่ผูก · คืนค่าใหม่
   */
  async refreshAttachments(
    reportId: string,
    resolve: (clientDocumentIds: string[]) => Promise<Map<string, string>> = async () => new Map(),
  ): Promise<number> {
    const tx = this.db.tx;
    await tx.$queryRaw`SELECT id FROM dvir_report WHERE id = ${reportId}::uuid FOR UPDATE`;
    const r = await tx.dvirReport.findUnique({ where: { id: reportId }, include: { items: true } });
    if (!r) throw new ProblemException('not_found');
    const via = r.recordedVia as DvirRecordedVia;
    const asked = [
      ...r.items.flatMap((i) => i.pendingClientDocumentIds),
      ...(r.signatureClientDocumentId ? [r.signatureClientDocumentId] : []),
    ];
    const map = asked.length ? await resolve(asked) : new Map<string, string>();
    const candidates = [...new Set([...map.values()])];
    // RLS: ไฟล์ของ tenant อื่นไม่ถูกอ่าน → ไม่ผ่าน
    const docs = new Map(
      candidates.length
        ? (await tx.storedDocument.findMany({ where: { id: { in: candidates } } })).map((d) => [
            d.id,
            d,
          ])
        : [],
    );
    const used = new Set<string>();
    const okPhoto = (c: string) => {
      const id = map.get(c);
      const d = id ? docs.get(id) : undefined;
      if (!d || used.has(d.id) || !this.fileOk(d, PHOTO_KINDS, PHOTO_MIME, via)) return null;
      used.add(d.id);
      return d.id;
    };
    const added: string[] = [];
    for (const it of r.items) {
      const got = it.pendingClientDocumentIds.flatMap((c) => {
        const id = okPhoto(c);
        return id ? [[c, id] as const] : [];
      });
      if (!got.length) continue;
      added.push(...got.map((g) => g[1]));
      const done = new Set(got.map((g) => g[0]));
      await tx.dvirItem.update({
        where: { id: it.id },
        data: {
          photoDocumentIds: [...it.photoDocumentIds, ...got.map((g) => g[1])],
          pendingClientDocumentIds: it.pendingClientDocumentIds.filter((c) => !done.has(c)),
        },
      });
    }
    let signature: string | null = null;
    if (r.signatureClientDocumentId) {
      const id = map.get(r.signatureClientDocumentId);
      const d = id ? docs.get(id) : undefined;
      if (d && !used.has(d.id) && this.fileOk(d, SIGNATURE_KINDS, SIGNATURE_MIME, via))
        signature = d.id;
    }
    if (added.length || signature)
      await tx.storedDocument.updateMany({
        where: { id: { in: [...added, ...(signature ? [signature] : [])] }, entityId: null },
        data: { entityType: ENTITY, entityId: reportId },
      });
    const items = await tx.dvirItem.findMany({ where: { dvirReportId: reportId } });
    const sigId = signature ?? r.signatureDocumentId;
    const docIds = [...items.flatMap((i) => i.photoDocumentIds), ...(sigId ? [sigId] : [])];
    const ready = docIds.length
      ? await tx.storedDocument.count({ where: { id: { in: docIds }, status: 'READY' } })
      : 0;
    const pending =
      docIds.length -
      ready +
      items.reduce((a, i) => a + i.pendingClientDocumentIds.length, 0) +
      (r.signatureClientDocumentId && !signature ? 1 : 0);
    const changed = added.length > 0 || !!signature;
    if (changed || pending !== r.attachmentsPending)
      await tx.dvirReport.update({
        where: { id: reportId },
        data: {
          attachmentsPending: pending,
          ...(signature ? { signatureDocumentId: signature, signatureClientDocumentId: null } : {}),
          ...(changed ? { version: { increment: 1 } } : {}),
        },
      });
    if (changed)
      await this.audit.record({
        action: 'dvir_report.attachments_added',
        entityType: ENTITY,
        entityId: reportId,
        before: { attachmentsPending: r.attachmentsPending },
        after: {
          attachmentsPending: pending,
          photoDocumentIds: added,
          ...(signature ? { signatureDocumentId: signature } : {}),
        },
      });
    return pending;
  }
}
