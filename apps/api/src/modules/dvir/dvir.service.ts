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
const ZERO = '00000000-0000-0000-0000-000000000000';

const field422 = (field: string, code: string, message: string) =>
  new ProblemException('validation_failed', undefined, [{ field, code, message }]);
const num = (d: Prisma.Decimal | null) => (d === null ? null : Number(d));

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
    photoDocumentIds?: string[];
  }[];
  signatureDocumentId?: string | null;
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
        ? (await tx.storedDocument.findMany({ where: { id: { in: fileIds } } })).map((d) => [
            d.id,
            d,
          ])
        : [],
    );
    const names = await actorNames(
      tx,
      rows.flatMap((r) => [r.createdBy, r.overriddenBy]),
    );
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
        actions: dvirActions({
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
    if (q.from) and.push({ inspectedAt: { gte: bangkokDayRange(q.from).from } });
    if (q.to) and.push({ inspectedAt: { lt: bangkokDayRange(q.to).to } });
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
    const { from, to } = bangkokDayRange(day);
    const vehicles = await tx.vehicle.findMany({
      where: { ownership: 'OWN', deletedAt: null, status: { not: 'RETIRED' } },
      include: {
        defaultDrivers: { where: { deletedAt: null }, orderBy: { createdAt: 'asc' }, take: 1 },
      },
      orderBy: [{ plate: 'asc' }, { id: 'asc' }],
    });
    const reports = (await tx.dvirReport.findMany({
      where: { inspectionType: 'PRE_TRIP', inspectedAt: { gte: from, lt: to } },
      include: INCLUDE,
      orderBy: [{ inspectedAt: 'desc' }, { id: 'desc' }],
    })) as Row[];
    const latest = new Map<string, Row>();
    for (const r of reports) if (!latest.has(r.vehicleId)) latest.set(r.vehicleId, r);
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

  private async photos(ids: string[], field: string): Promise<void> {
    if (!ids.length) return;
    const docs = await this.db.tx.storedDocument.findMany({ where: { id: { in: ids } } });
    if (docs.length !== ids.length) throw field422(field, 'not_found', 'document not found');
    if (
      docs.some(
        (d) =>
          d.status !== 'READY' || !PHOTO_KINDS.includes(d.kind) || !PHOTO_MIME.includes(d.mimeType),
      )
    )
      throw field422(field, 'invalid_file', 'photos must be uploaded image documents');
    if (docs.some((d) => d.entityType !== null || d.entityId !== null))
      throw field422(field, 'file_in_use', 'file is already attached to another record');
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
    if (dup) return { row: dup as Row, created: false };

    const v = await this.vehicleFor(input.vehicleId);
    const d = await tx.driver.findFirst({ where: { id: input.driverId, deletedAt: null } });
    if (!d) throw field422('driverId', 'not_found', 'driver not found');
    if (input.tripId) {
      const t = await tx.trip.findFirst({ where: { id: input.tripId }, select: { id: true } });
      if (!t) throw field422('tripId', 'not_found', 'trip not found');
    }
    const now = this.clock.now();
    const inspectedAt = input.inspectedAt ?? now;
    if (inspectedAt.getTime() > now.getTime() + 5 * 60_000)
      throw field422('inspectedAt', 'future', 'inspectedAt must not be in the future');

    // ---- ข้อตรวจ: ครบทุกข้อของ checklist ไม่มีข้อแปลก/ซ้ำ · ไม่ผ่าน = หมายเหตุ + รูป ≥ 1 (docs/01 §3.9) ----
    const tpl = await this.templateOf(v);
    const byCode = new Map(tpl.items.map((x, i) => [x.code, { ...x, sequence: i + 1 }]));
    const seen = new Set<string>();
    const allPhotos: string[] = [];
    input.items.forEach((it, i) => {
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
      if (it.status === 'FAIL') {
        if (!it.note || it.note.trim().length < DVIR_NOTE_MIN)
          throw field422(
            `${f}.note`,
            'required',
            `note is required for a failed item (≥ ${DVIR_NOTE_MIN} chars)`,
          );
        if (!ph.length)
          throw field422(
            `${f}.photoDocumentIds`,
            'required',
            'at least 1 photo is required for a failed item',
          );
      }
      allPhotos.push(...ph);
    });
    const missing = tpl.items.filter((x) => !seen.has(x.code)).map((x) => x.code);
    if (missing.length)
      throw field422(
        'items',
        'incomplete',
        `every checklist item is required (missing ${missing.join(', ')})`,
      );
    if (new Set(allPhotos).size !== allPhotos.length)
      throw field422('items', 'duplicate_photo', 'a photo can be attached to one item only');
    await this.photos(allPhotos, 'items');
    if (input.signatureDocumentId) {
      const s = await tx.storedDocument.findFirst({ where: { id: input.signatureDocumentId } });
      if (!s || s.status !== 'READY' || !SIGNATURE_KINDS.includes(s.kind) || s.entityId !== null)
        throw field422(
          'signatureDocumentId',
          'invalid_file',
          'signature must be an uploaded SIGNATURE document',
        );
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

    // ---- เลขไมล์ไม่ถอยหลัง → ประวัติเลขไมล์ DVIR (422 ก่อนสร้างใบ) ----
    const id = randomUUID();
    await this.vehicles.recordFromDvir(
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
        lat: input.lat ?? null,
        lng: input.lng ?? null,
        result: res.result,
        defectCount: res.defectCount,
        criticalDefectCount: res.criticalDefectCount,
        overrideReason: keepOverride,
        overriddenBy: keepOverride ? (ctx.actorId ?? null) : null,
        overriddenAt: keepOverride ? now : null,
        signatureDocumentId: input.signatureDocumentId ?? null,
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
      ...(keepOverride ? { reason: keepOverride } : {}),
    });

    // ---- ข้อวิกฤตไม่ผ่าน → ใบสั่งซ่อมอัตโนมัติ (docs/01 §3.9 `work_order_id`) ----
    if (res.criticalDefectCount > 0) await this.openWorkOrder(created, d, input.via, null);

    const row = await this.get(id);
    const [dto] = await this.toDtos([row]);
    await tx.domainEvent.create({
      data: {
        tenantId: ctx.tenantId!,
        type: 'dvir.submitted',
        entityType: ENTITY,
        localId: id,
        snapshot: { ...dto, clientEventId: undefined } as unknown as Prisma.InputJsonValue,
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

  private async openWorkOrder(r: DvirReport, d: Driver, via: DvirRecordedVia, note: string | null) {
    const items = await this.db.tx.dvirItem.findMany({ where: { dvirReportId: r.id } });
    const { row: wo } = await this.workOrders.report({
      vehicleId: r.vehicleId,
      origin: 'DVIR',
      workType: 'BREAKDOWN',
      symptom: this.symptom(items, note),
      reportedVia: via === 'APP' ? 'APP' : 'WEB',
      reportedByDriverId: d.id,
      reportedAt: r.inspectedAt,
    });
    const u = await this.db.tx.dvirReport.updateMany({
      where: { id: r.id, workOrderId: null },
      data: { workOrderId: wo.id, version: { increment: 1 } },
    });
    if (u.count !== 1) throw new ProblemException('precondition_failed');
    await this.audit.record({
      action: 'dvir_report.work_order_opened',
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
    await this.openWorkOrder(r, r.driver, 'WEB', note?.trim() || null);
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
}
