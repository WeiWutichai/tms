import { Inject, Injectable, forwardRef } from '@nestjs/common';
import type { DriverIssue } from '@prisma/client';
import {
  cashAdvanceBalance,
  decimalFromSatang,
  isTripExecutable,
  satangFromDecimal,
} from '@tms/domain';
import { AuditService } from '../../audit/audit.service';
import { Clock } from '../../common/clock';
import { encodeId, tryDecodeId } from '../../common/ids';
import { ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import type { Tx } from '../../db/db.service';
import { DbService } from '../../db/db.service';
import { DvirService, bangkokDayRange } from '../dvir/dvir.service';
import { FuelLogsService } from '../fuel-logs/fuel-logs.service';
import { IncidentsService } from '../incidents/incidents.service';
import { lockKey } from '../master/master-kit';
import { NotificationEvents } from '../notifications/notification-events';
import { issueNumber } from '../sequences/sequences.service';
import { StopEventsService } from '../stops/stop-events.service';
import { bangkokToday } from '../vehicle-documents/expiry';
import { WorkOrdersService } from '../work-orders/work-orders.service';
import { driverAppConfig } from './driver-app-settings';
import {
  DRIVER_ACTOR_PREFIX,
  DRIVER_CLOCK_ITEM,
  driverActor,
  loadRefDocs,
  type RefDoc,
} from './driver-files';
import {
  DRIVER_ISSUE_PHOTO_REQUIRED,
  DRIVER_RESPONSE_WINDOW_MS,
  type DriverDvirOverrideDto,
  type DriverDvirReportDto,
  type DriverDvirResultDto,
  type DriverDvirTemplateDto,
  type DriverExpenseItemDto,
  type DriverExpensesDto,
  type DriverIssueItemDto,
  type DriverIssueResultDto,
  type DriverTodayDvirDto,
  type DriverTripAcceptanceDto,
  type DriverTripResponseItemDto,
} from './driver-ops.dto';
import { DRIVER_FUTURE_TOLERANCE_MS, DriverScope } from './driver-scope';
import { DRIVER_DEFAULT_TEXT } from './driver-texts';

const field422 = (field: string, code: string, message: string) =>
  new ProblemException('validation_failed', undefined, [{ field, code, message }]);
const ISSUE_PHOTO_KINDS = ['ISSUE_PHOTO', 'POD_PHOTO'];
const ISSUE_ENTITY = 'driver_issue';
const FINAL_STOP = ['COMPLETED', 'FAILED', 'SKIPPED'];
const OPEN_ADVANCE = ['PAID', 'CLEARING', 'SUBMITTED'] as const;
/** ข้อความที่ใช้แทนเมื่อคนขับไม่ได้พิมพ์รายละเอียด (ช่องบังคับของใบสั่งซ่อม/เคส) */
const NO_TEXT = {
  BREAKDOWN: DRIVER_DEFAULT_TEXT.breakdown,
  ACCIDENT: DRIVER_DEFAULT_TEXT.accident,
};

export type ApplyOut<T> = { created: boolean; serverId: string; extra: T };

/**
 * lane mops — งานหน้างานของแอปคนขับที่เขียนลงหลังบ้าน (docs/01 §5.5 · docs/04 E2 M6/M7/M8 · plan/14 P2D-ST5-T03/T05, P2D-ST7-T02, P2D-ST6-T03)
 * - **เรียก service เดิม** เท่านั้น: ใบสั่งซ่อม (`WorkOrdersService.report`), อุบัติเหตุ (`IncidentsService.report`), stop_event DELAY
 *   (`StopEventsService.recordInfo`), น้ำมัน/ค่าใช้จ่าย (`FuelLogsService`), DVIR (`DvirService.submit/override/template`)
 * - ขอบเขต: เที่ยว/จุดที่ตนเป็นหรือเคยเป็นคนขับ (`DriverScope.requireEvent*`) — ไม่ใช่ = 404 · ทุกรายการ idempotent ด้วย `clientEventId`
 * - ไฟล์ส่งหลังรายการ (P2D-ST2-T04): อ้างด้วย clientDocumentId ได้ → ผูกเมื่อ READY (`onFileReady`)
 */
@Injectable()
export class DriverOpsService {
  constructor(
    private readonly db: DbService,
    private readonly scope: DriverScope,
    private readonly clock: Clock,
    private readonly audit: AuditService,
    private readonly workOrders: WorkOrdersService,
    private readonly incidents: IncidentsService,
    // import วน: documents.controller → driver-files.service → (นี่) → fuel-logs.service → documents.controller
    @Inject(forwardRef(() => FuelLogsService)) private readonly fuelLogs: FuelLogsService,
    private readonly dvir: DvirService,
    private readonly events: StopEventsService,
    private readonly notify: NotificationEvents,
  ) {}

  private me() {
    return this.scope.who();
  }

  /**
   * review 12 ธ.ค. M-4: รายการที่รับด้วยเวลาที่หัก offset นาฬิกาเครื่องแล้ว (`DriverScope.acceptedTime`) — เก็บเวลาเครื่องเดิม + offset ไว้ใน audit
   * (ตารางของรายการเหล่านี้ไม่มีธงเวลาเพี้ยนแบบ stop_event) · เรียกเมื่อรายการถูกสร้างจริงเท่านั้น (ส่งซ้ำไม่บันทึกซ้ำ)
   */
  async noteClockAdjusted(x: {
    kind: 'issue' | 'expense' | 'dvirReport' | 'odometerReading';
    clientEventId: string;
    deviceOccurredAt: string;
    deviceClockOffsetMs: number | null | undefined;
    usedAt: Date;
  }): Promise<void> {
    // entityType แยกจาก `driver` — ไม่ขึ้นในแท็บประวัติของคนขับในเว็บ (ยังไม่มีข้อความ/หน้าตาสำหรับรายการนี้) · ผู้กระทำ = คนขับ (actorId)
    await this.audit.record({
      action: 'driver.clock_adjusted',
      entityType: DRIVER_CLOCK_ITEM,
      entityId: x.clientEventId.toLowerCase(),
      after: {
        kind: x.kind,
        clientEventId: x.clientEventId,
        deviceOccurredAt: x.deviceOccurredAt,
        deviceClockOffsetMs: x.deviceClockOffsetMs ?? null,
        usedAt: x.usedAt.toISOString(),
      },
    });
  }

  /** ไฟล์ที่คนขับอ้าง: ของตัวเอง (ไม่ใช่ = 404 ของช่อง) · พร้อม (READY ชนิดตรง) / ยังไม่มา */
  private async refs(
    refs: string[],
    field: string,
    kinds: string[],
  ): Promise<{ ready: string[]; pending: string[] }> {
    const uniq = [...new Set(refs)];
    if (uniq.length !== refs.length)
      throw field422(field, 'duplicate', 'the same document is used more than once');
    const docs = await loadRefDocs(this.db.tx, uniq);
    const me = driverActor(this.me().id);
    const ready: string[] = [];
    const pending: string[] = [];
    for (const r of uniq) {
      const d = docs.get(r);
      if (d && d.createdBy !== me) throw field422(field, 'not_found', 'document not found');
      if (!d && r.startsWith('doc_')) throw field422(field, 'not_found', 'document not found');
      if (d && !kinds.includes(d.kind))
        throw field422(field, 'invalid_kind', 'invalid document kind');
      if (d && d.status === 'READY') ready.push(d.id);
      else pending.push(r);
    }
    return { ready, pending };
  }

  // ---------------------------------------------------------------------------------------------
  // แจ้งปัญหา (M6)

  private async issueNo(tenantId: string): Promise<string> {
    const tx = this.db.tx;
    await tx.documentSeries.upsert({
      where: { tenantId_docType: { tenantId, docType: 'ISS' } },
      create: {
        tenantId,
        docType: 'ISS',
        prefix: 'ISS-',
        resetPolicy: 'MONTHLY',
        perBranch: false,
      },
      update: {},
    });
    return issueNumber(tx, tenantId, { docType: 'ISS', at: this.clock.now() });
  }

  async issueResult(i: DriverIssue): Promise<DriverIssueResultDto> {
    const tx = this.db.tx;
    const wo = i.workOrderId
      ? await tx.workOrder.findUnique({ where: { id: i.workOrderId }, select: { woNo: true } })
      : null;
    const inc = i.incidentId
      ? await tx.incident.findUnique({ where: { id: i.incidentId }, select: { incidentNo: true } })
      : null;
    return {
      issueId: encodeId('driverIssue', i.id),
      issueNo: i.issueNo,
      workOrderId: i.workOrderId ? encodeId('workOrder', i.workOrderId) : null,
      workOrderNo: wo?.woNo ?? null,
      incidentId: i.incidentId ? encodeId('incident', i.incidentId) : null,
      incidentNo: inc?.incidentNo ?? null,
      attachmentsPending: i.attachmentsPending,
    };
  }

  /**
   * แจ้งปัญหา (docs/01 §5.5 `POST /driver/issues`): BREAKDOWN → ใบสั่งซ่อม REPORTED (origin DRIVER_REPORT) · ACCIDENT → เคสอุบัติเหตุ
   * (source DRIVER_APP) · DELAY → stop_event DELAY ที่จุด (เที่ยวยังวิ่งอยู่) · ทุกประเภทแจ้งผู้จัดรถ (รถเสียแจ้งผ่านใบสั่งซ่อม)
   * รถ = รถของเที่ยว → รถประจำ · ไม่มีรถบริษัท = เก็บเรื่องอย่างเดียว (ไม่มีใบสั่งซ่อม/เคส)
   */
  async applyIssue(dto: DriverIssueItemDto): Promise<ApplyOut<DriverIssueResultDto>> {
    const tx = this.db.tx;
    const ctx = requestContext.require();
    const me = this.me();
    await lockKey(tx, `driver_issue.cev:${dto.clientEventId}`);
    const dup = await tx.driverIssue.findUnique({
      where: {
        tenantId_clientEventId: { tenantId: ctx.tenantId!, clientEventId: dto.clientEventId },
      },
    });
    if (dup) {
      if (dup.driverId !== me.id || dup.category !== dto.category)
        throw new ProblemException('stop_event_duplicate');
      return {
        created: false,
        serverId: encodeId('driverIssue', dup.id),
        extra: await this.issueResult(dup),
      };
    }
    // ---- เที่ยว/จุด ----
    let tripId: string | null = null;
    let stopId: string | null = null;
    let vehicleId: string | null = null;
    if (dto.tripStopId) {
      const sid = tryDecodeId('tripStop', dto.tripStopId);
      if (!sid) throw new ProblemException('not_found');
      const s = await this.scope.requireEventStop(sid);
      stopId = s.id;
      tripId = s.tripId;
    }
    if (dto.tripId) {
      const tid = tryDecodeId('trip', dto.tripId);
      if (!tid) throw new ProblemException('not_found');
      if (tripId && tripId !== tid)
        throw field422('tripStopId', 'not_found', 'stop is not in this trip');
      tripId = tid;
    }
    let tripVehicleId: string | null = null;
    if (tripId) vehicleId = tripVehicleId = (await this.scope.requireEventTrip(tripId)).vehicleId;
    if (!vehicleId) {
      const d = await tx.driver.findFirst({
        where: { id: me.id },
        select: { defaultVehicleId: true },
      });
      vehicleId = d?.defaultVehicleId ?? null;
    }
    // ---- รูป ----
    const photoRefs = dto.photoDocumentIds ?? [];
    if (DRIVER_ISSUE_PHOTO_REQUIRED.includes(dto.category) && !photoRefs.length)
      throw field422('photoDocumentIds', 'photo_required', 'at least one photo is required');
    const photos = await this.refs(photoRefs, 'photoDocumentIds', ISSUE_PHOTO_KINDS);
    const vehicle = vehicleId
      ? await tx.vehicle.findFirst({
          where: { id: vehicleId, deletedAt: null },
          select: { id: true, ownership: true, status: true },
        })
      : null;
    const company = vehicle && vehicle.ownership === 'OWN' && vehicle.status !== 'RETIRED';
    // review 12 ธ.ค. M-4: นาฬิกาเครื่องเดินเร็ว + offset ที่แอปส่งอธิบายได้ → ใช้เวลาตาม server (ไม่ปฏิเสธ)
    const time = this.scope.acceptedTime(dto.occurredAt, dto.deviceClockOffsetMs);
    const occurredAt = time.at;
    const now = this.clock.now();
    if (occurredAt.getTime() > now.getTime() + DRIVER_FUTURE_TOLERANCE_MS)
      throw field422('occurredAt', 'future', 'occurredAt must not be in the future');
    const text = dto.description?.trim() || null;

    // ---- ผลของแต่ละประเภท (service เดิม) ----
    let workOrderId: string | null = null;
    let incidentId: string | null = null;
    let stopEventId: string | null = null;
    if (dto.category === 'BREAKDOWN' && company) {
      const { row } = await this.workOrders.report({
        vehicleId: vehicle.id,
        origin: 'DRIVER_REPORT',
        workType: 'BREAKDOWN',
        symptom: (text ?? NO_TEXT.BREAKDOWN).slice(0, 1000),
        photoDocumentIds: photos.ready,
        reportedVia: 'APP',
        reportedByDriverId: me.id,
        clientEventId: dto.clientEventId,
        reportedAt: occurredAt,
      });
      workOrderId = row.id;
    }
    if (dto.category === 'ACCIDENT' && vehicle) {
      const loc =
        dto.lat != null && dto.lng != null
          ? `${dto.lat}, ${dto.lng}`
          : DRIVER_DEFAULT_TEXT.locationUnknown;
      const { row } = await this.incidents.report({
        vehicleId: vehicle.id,
        source: 'DRIVER_APP',
        occurredAt,
        locationText: loc,
        lat: dto.lat ?? null,
        lng: dto.lng ?? null,
        incidentType: 'COLLISION',
        description: (text ?? NO_TEXT.ACCIDENT).slice(0, 2000),
        photoDocumentIds: photos.ready,
        photosPending: photos.pending.length > 0,
        driverId: me.id,
        // เคสผูกเที่ยวได้เมื่อรถของเคส = รถของเที่ยว (กฎของ IncidentsService)
        tripId: tripVehicleId === vehicle.id && !stopId ? tripId : null,
        tripStopId: tripVehicleId === vehicle.id ? stopId : null,
        clientEventId: dto.clientEventId,
      });
      incidentId = row.id;
    }
    if (dto.category === 'DELAY' && tripId)
      stopEventId = await this.delayEvent(dto, tripId, stopId);

    const id = (await tx.$queryRaw<{ id: string }[]>`SELECT gen_random_uuid()::text AS id`)[0]!.id;
    const issueNo = await this.issueNo(ctx.tenantId!);
    // รูปที่พร้อม: ผูกกับใบสั่งซ่อม/เคสแล้ว (service เดิม) · ประเภทอื่นผูกกับเรื่องนี้
    if (!workOrderId && !incidentId && photos.ready.length)
      await tx.storedDocument.updateMany({
        where: { id: { in: photos.ready }, entityId: null },
        data: { entityType: ISSUE_ENTITY, entityId: id },
      });
    const row = await tx.driverIssue.create({
      data: {
        id,
        tenantId: ctx.tenantId!,
        issueNo,
        driverId: me.id,
        driverDeviceId: me.deviceId,
        vehicleId: vehicle?.id ?? null,
        tripId,
        tripStopId: stopId,
        category: dto.category,
        description: text,
        lat: dto.lat ?? null,
        lng: dto.lng ?? null,
        accuracyM: dto.accuracyM ?? null,
        occurredAt,
        deviceClockOffsetMs: dto.deviceClockOffsetMs ?? null,
        clientEventId: dto.clientEventId,
        photoDocumentIds: photos.ready,
        pendingPhotoRefs: photos.pending,
        attachmentsPending: photos.pending.length,
        workOrderId,
        incidentId,
        stopEventId,
        createdBy: ctx.actorId ?? null,
      },
    });
    await this.audit.record({
      action: 'driver_issue.reported',
      entityType: ISSUE_ENTITY,
      entityId: id,
      after: {
        issueNo,
        category: dto.category,
        tripId,
        tripStopId: stopId,
        vehicleId: vehicle?.id ?? null,
        workOrderId,
        incidentId,
        stopEventId,
        attachmentsPending: photos.pending.length,
      },
    });
    if (time.adjusted)
      await this.noteClockAdjusted({
        kind: 'issue',
        clientEventId: dto.clientEventId,
        deviceOccurredAt: dto.occurredAt,
        deviceClockOffsetMs: dto.deviceClockOffsetMs,
        usedAt: occurredAt,
      });
    // รถเสียที่เปิดใบสั่งซ่อมแล้ว = แจ้งผ่าน `work_order.reported` (ไม่แจ้งซ้ำ)
    if (!workOrderId) {
      const drv = await tx.driver.findUnique({ where: { id: me.id }, select: { name: true } });
      const trip = tripId
        ? await tx.trip.findUnique({ where: { id: tripId }, select: { tripNo: true } })
        : null;
      await this.notify.driverIssueReported(tx, {
        tenantId: ctx.tenantId!,
        issueId: id,
        issueNo,
        category: dto.category,
        driver: drv?.name ?? '',
        tripNo: trip?.tripNo ?? null,
        tripId,
        text,
      });
    }
    return {
      created: true,
      serverId: encodeId('driverIssue', id),
      extra: await this.issueResult(row),
    };
  }

  /** DELAY → stop_event DELAY (จุดที่ระบุ หรือจุดถัดไปที่ยังไม่เสร็จ) — เที่ยวยังไม่ปล่อย/จบแล้ว = ไม่บันทึก event (เก็บเรื่องอย่างเดียว) */
  private async delayEvent(
    dto: DriverIssueItemDto,
    tripId: string,
    stopId: string | null,
  ): Promise<string | null> {
    const tx = this.db.tx;
    const trip = await tx.trip.findUnique({ where: { id: tripId }, select: { status: true } });
    if (!trip || !isTripExecutable(trip.status)) return null;
    let sid = stopId;
    if (!sid) {
      const s = await tx.tripStop.findFirst({
        where: { tripId, removedAt: null, status: { notIn: FINAL_STOP as never } },
        orderBy: { sequence: 'asc' },
        select: { id: true },
      });
      sid = s?.id ?? null;
    }
    if (!sid) return null;
    const me = this.me();
    const out = await this.events.recordInfo(sid, 'DELAY', {
      clientEventId: dto.clientEventId,
      occurredAt: dto.occurredAt,
      lat: dto.lat ?? null,
      lng: dto.lng ?? null,
      accuracyM: dto.accuracyM ?? null,
      note: dto.description?.trim()?.slice(0, 500) || null,
      app: {
        driverId: me.id,
        deviceId: me.deviceId,
        appVersion: null,
        deviceClockOffsetMs: dto.deviceClockOffsetMs ?? null,
        geofenceDistanceM: null,
        outsideGeofence: false,
        requireGeofenceReason: false,
        attachmentsPending: 0,
        withPods: false,
      },
    });
    return out.event.id;
  }

  // ---------------------------------------------------------------------------------------------
  // ค่าใช้จ่าย (M15)

  async applyExpense(
    dto: DriverExpenseItemDto,
  ): Promise<ApplyOut<{ logNo: string; status: string; receiptPending: boolean }>> {
    const out: { created?: boolean } = {};
    const time = this.scope.acceptedTime(dto.occurredAt, dto.deviceClockOffsetMs);
    const id = await this.fuelLogs.recordFromDriverId(
      this.me().id,
      {
        clientEventId: dto.clientEventId,
        entryType: dto.entryType,
        amount: dto.amount,
        liters: dto.liters ?? null,
        pricePerLiter: dto.pricePerLiter ?? null,
        isFullTank: dto.isFullTank ?? false,
        odometerKm: dto.odometerKm ?? null,
        stationName: dto.stationName ?? null,
        gps: dto.lat != null && dto.lng != null ? { lat: dto.lat, lng: dto.lng } : null,
        receiptDocumentId: dto.receiptDocumentId,
        tripId: dto.tripId ?? null,
        occurredAt: time.adjusted ? time.at.toISOString() : dto.occurredAt,
        note: dto.note ?? null,
      },
      out,
    );
    if (time.adjusted && out.created !== false)
      await this.noteClockAdjusted({
        kind: 'expense',
        clientEventId: dto.clientEventId,
        deviceOccurredAt: dto.occurredAt,
        deviceClockOffsetMs: dto.deviceClockOffsetMs,
        usedAt: time.at,
      });
    const f = await this.db.tx.fuelLog.findUniqueOrThrow({ where: { id } });
    return {
      created: out.created !== false,
      serverId: encodeId('fuelLog', id),
      extra: {
        logNo: f.logNo,
        status: f.status,
        receiptPending: f.receiptDocumentId === null && f.receiptClientRef !== null,
      },
    };
  }

  /** `GET /driver/expenses` — เงินเบิกคงเหลือ + เงินเบิก + ค่าใช้จ่ายที่ตนบันทึก (docs/01 §5.5) · ยอดจาก @tms/domain (สตางค์) */
  async expenses(month?: string): Promise<DriverExpensesDto> {
    const tx = this.db.tx;
    const me = this.me();
    const m = month ?? bangkokToday(this.clock.now()).slice(0, 7);
    const [y, mo] = m.split('-').map(Number) as [number, number];
    const next = `${mo === 12 ? y + 1 : y}-${String(mo === 12 ? 1 : mo + 1).padStart(2, '0')}`;
    // ช่วงเดือนตามเวลาไทย (filled_at = timestamptz · advance_date = date)
    const from = new Date(`${m}-01T00:00:00+07:00`);
    const to = new Date(`${next}-01T00:00:00+07:00`);
    const advances = await tx.cashAdvance.findMany({
      where: {
        driverId: me.id,
        status: { not: 'CANCELLED' },
        OR: [
          { status: { in: [...OPEN_ADVANCE] } },
          {
            advanceDate: {
              gte: new Date(`${m}-01T00:00:00Z`),
              lt: new Date(`${next}-01T00:00:00Z`),
            },
          },
        ],
      },
      include: { movements: true, expenses: true },
      orderBy: [{ advanceDate: 'desc' }, { createdAt: 'desc' }],
      take: 50,
    });
    let received = 0n;
    let used = 0n;
    let balance = 0n;
    const sat = satangFromDecimal;
    const dec = decimalFromSatang;
    const rows = advances.map((a) => {
      const b = cashAdvanceBalance({
        movements: a.movements.map((x) => ({
          kind: x.kind as 'PAYOUT' | 'REFUND',
          amount: x.amount.toFixed(2),
        })),
        expenses: a.expenses
          .filter((e) => e.status !== 'VOIDED')
          .map((e) => ({
            amount: e.amount.toFixed(2),
            status: e.status as 'PENDING' | 'APPROVED' | 'REJECTED',
          })),
      });
      // คงเหลือของคนขับ = ได้รับ − ใช้ไป (อนุมัติ + รอตรวจ) − คืนแล้ว (= `diff` ของ domain)
      if ((OPEN_ADVANCE as readonly string[]).includes(a.status)) {
        received += sat(b.received);
        used += sat(b.used);
        balance += sat(b.diff);
      }
      const payout = a.movements
        .filter((x) => x.kind === 'PAYOUT')
        .sort((p, q) => p.paidAt.getTime() - q.paidAt.getTime())[0];
      return {
        id: encodeId('cashAdvance', a.id),
        advanceNo: a.advanceNo,
        tripNo: a.tripNoSnapshot,
        status: a.status,
        amount: b.received,
        spent: b.used,
        returned: b.refunded,
        balance: b.diff,
        paidAt: payout ? payout.paidAt.toISOString() : null,
      };
    });
    const cur = advances.find((a) => (OPEN_ADVANCE as readonly string[]).includes(a.status));
    const logs = await tx.fuelLog.findMany({
      where: { driverId: me.id, source: 'DRIVER_APP', filledAt: { gte: from, lt: to } },
      orderBy: [{ filledAt: 'desc' }, { id: 'desc' }],
      take: 200,
    });
    return {
      summary: { received: dec(received), used: dec(used), balance: dec(balance) },
      current: cur ? { advanceNo: cur.advanceNo, tripNo: cur.tripNoSnapshot } : null,
      advances: rows,
      expenses: logs.map((f) => ({
        id: encodeId('fuelLog', f.id),
        logNo: f.logNo,
        clientEventId: f.clientEventId,
        entryType: f.entryType,
        amount: f.amount.toFixed(2),
        liters: f.liters ? f.liters.toFixed(2) : null,
        odometerKm: f.odometerKm ? Number(f.odometerKm) : null,
        stationName: f.station,
        occurredAt: f.filledAt.toISOString(),
        status: f.status,
        rejectReason: f.status === 'REJECTED' ? f.decisionReason : null,
        receiptPending: f.receiptDocumentId === null && f.receiptClientRef !== null,
      })),
    };
  }

  // ---------------------------------------------------------------------------------------------
  // DVIR (M7)

  /**
   * รถของวันนี้ = รถของเที่ยวแรกของวันนี้ที่ตนเป็นคนขับหลัก (ไม่ยกเลิก) → รถประจำ
   * [DECISION — lead 6 ธ.ค. 2569, ย้อนได้] docs/01 §5.5 `GET /driver/dvir/template?vehicleId=` ไม่บอกค่าเริ่ม
   */
  async todayVehicleId(): Promise<string | null> {
    const tx = this.db.tx;
    const me = this.me();
    const today = bangkokToday(this.clock.now());
    const t = await tx.trip.findFirst({
      where: {
        AND: [this.scope.tripWhere([today]), { driverId: me.id, status: { not: 'CANCELLED' } }],
        vehicleId: { not: null },
      },
      orderBy: [{ plannedStartAt: 'asc' }, { tripNo: 'asc' }],
      select: { vehicleId: true },
    });
    if (t?.vehicleId) return t.vehicleId;
    const d = await tx.driver.findFirst({
      where: { id: me.id },
      select: { defaultVehicleId: true },
    });
    return d?.defaultVehicleId ?? null;
  }

  /** รถที่คนขับตรวจได้: รถประจำ หรือรถของเที่ยวตัวเอง (±1 วัน) — อื่น = 404 */
  private async allowedVehicle(vehicleId: string): Promise<void> {
    const tx = this.db.tx;
    const me = this.me();
    const d = await tx.driver.findFirst({
      where: { id: me.id },
      select: { defaultVehicleId: true },
    });
    if (d?.defaultVehicleId === vehicleId) return;
    const t = await tx.trip.findFirst({
      where: { AND: [this.scope.tripWhere(), { vehicleId }] },
      select: { id: true },
    });
    if (!t) throw new ProblemException('not_found');
  }

  async dvirTemplate(vehicleRef?: string): Promise<DriverDvirTemplateDto> {
    const vid = vehicleRef ? tryDecodeId('vehicle', vehicleRef) : await this.todayVehicleId();
    if (!vid) throw new ProblemException('not_found');
    await this.allowedVehicle(vid);
    const me = this.me();
    const t = await this.dvir.template(vid, me.id);
    const v = await this.db.tx.vehicle.findUniqueOrThrow({
      where: { id: vid },
      select: { odometerKm: true, odometerUpdatedAt: true },
    });
    return {
      ...t,
      doneToday: await this.dvir.doneToday(vid, me.id),
      lastOdometer:
        v.odometerKm !== null && v.odometerUpdatedAt
          ? { km: Number(v.odometerKm), at: v.odometerUpdatedAt.toISOString() }
          : null,
    };
  }

  private async dvirResult(id: string): Promise<DriverDvirResultDto> {
    const r = await this.db.tx.dvirReport.findUniqueOrThrow({
      where: { id },
      include: { workOrder: { select: { woNo: true } } },
    });
    return {
      dvirReportId: encodeId('dvirReport', r.id),
      result: r.result,
      criticalDefectCount: r.criticalDefectCount,
      workOrderId: r.workOrderId ? encodeId('workOrder', r.workOrderId) : null,
      workOrderNo: r.workOrder?.woNo ?? null,
      overridden: !!r.overrideReason,
      attachmentsPending: r.attachmentsPending,
    };
  }

  async applyDvir(dto: DriverDvirReportDto): Promise<ApplyOut<DriverDvirResultDto>> {
    const me = this.me();
    const vid = tryDecodeId('vehicle', dto.vehicleId);
    if (!vid) throw new ProblemException('not_found');
    const tx = this.db.tx;
    const prior = await tx.dvirReport.findUnique({
      where: {
        tenantId_clientEventId: {
          tenantId: requestContext.require().tenantId!,
          clientEventId: dto.clientEventId,
        },
      },
      select: { id: true, driverId: true },
    });
    if (prior && prior.driverId !== me.id) throw new ProblemException('stop_event_duplicate');
    if (!prior) await this.allowedVehicle(vid);
    let tripId: string | null = null;
    if (dto.tripId) {
      tripId = tryDecodeId('trip', dto.tripId);
      if (!tripId) throw new ProblemException('not_found');
      await this.scope.requireEventTrip(tripId);
    }
    const items: {
      itemCode: string;
      status: 'PASS' | 'FAIL' | 'NA';
      note: string | null;
      photoDocumentIds: string[];
      pendingClientDocumentIds: string[];
    }[] = [];
    for (const [i, it] of dto.items.entries()) {
      const p = await this.refs(it.photoDocumentIds ?? [], `items[${i}].photoDocumentIds`, [
        'DVIR_PHOTO',
        'POD_PHOTO',
      ]);
      // doc_… ที่ยังอัปโหลดไม่เสร็จ: DvirService รับไฟล์ PENDING ของแอปเอง (นับใน attachments_pending)
      const docs = await loadRefDocs(tx, p.pending);
      items.push({
        itemCode: it.itemCode,
        status: it.status,
        note: it.note ?? null,
        photoDocumentIds: [
          ...p.ready,
          ...p.pending.flatMap((r) => (docs.get(r) ? [docs.get(r)!.id] : [])),
        ],
        pendingClientDocumentIds: p.pending.filter((r) => !docs.get(r)),
      });
    }
    const time = this.scope.acceptedTime(dto.inspectedAt, dto.deviceClockOffsetMs);
    const { row, created } = await this.dvir.submit({
      clientEventId: dto.clientEventId,
      vehicleId: vid,
      driverId: me.id,
      driverDeviceId: me.deviceId,
      tripId,
      inspectionType: dto.inspectionType ?? 'PRE_TRIP',
      inspectedAt: time.at,
      odometerKm: dto.odometerKm,
      lat: dto.lat ?? null,
      lng: dto.lng ?? null,
      items,
      overrideReason: dto.overrideReason ?? null,
      via: 'APP',
    });
    if (time.adjusted && created)
      await this.noteClockAdjusted({
        kind: 'dvirReport',
        clientEventId: dto.clientEventId,
        deviceOccurredAt: dto.inspectedAt,
        deviceClockOffsetMs: dto.deviceClockOffsetMs,
        usedAt: time.at,
      });
    return {
      created,
      serverId: encodeId('dvirReport', row.id),
      extra: await this.dvirResult(row.id),
    };
  }

  /** ออกรถทั้งที่ผล FAIL (DR-04) — ใบของตัวเอง · อนุญาตแล้ว (คนขับ/ผู้จัดรถ) = ผลเดิม */
  async applyDvirOverride(dto: DriverDvirOverrideDto): Promise<ApplyOut<DriverDvirResultDto>> {
    const tx = this.db.tx;
    const r = await tx.dvirReport.findUnique({
      where: {
        tenantId_clientEventId: {
          tenantId: requestContext.require().tenantId!,
          clientEventId: dto.dvirClientEventId,
        },
      },
    });
    if (!r || r.driverId !== this.me().id) throw new ProblemException('not_found');
    if (r.result !== 'FAIL')
      throw field422('dvirClientEventId', 'not_failed', 'only a FAIL inspection can be overridden');
    if (r.overrideReason)
      return {
        created: false,
        serverId: encodeId('dvirReport', r.id),
        extra: await this.dvirResult(r.id),
      };
    await this.dvir.override(r.id, dto.reason.trim());
    return {
      created: true,
      serverId: encodeId('dvirReport', r.id),
      extra: await this.dvirResult(r.id),
    };
  }

  /** `GET /driver/today` ส่วน `dvir` */
  async todayDvir(): Promise<DriverTodayDvirDto> {
    const tx = this.db.tx;
    const me = this.me();
    const vid = await this.todayVehicleId();
    const v = vid
      ? await tx.vehicle.findFirst({
          where: { id: vid, deletedAt: null },
          select: { id: true, ownership: true },
        })
      : null;
    if (!v) return { required: false, vehicleId: null, doneToday: false, last: null };
    const { from, to } = bangkokDayRange(bangkokToday(this.clock.now()));
    const last = await tx.dvirReport.findFirst({
      where: {
        vehicleId: v.id,
        driverId: me.id,
        inspectionType: 'PRE_TRIP',
        inspectedAt: { gte: from, lt: to },
      },
      orderBy: { inspectedAt: 'desc' },
      include: { workOrder: { select: { woNo: true } } },
    });
    return {
      required: v.ownership === 'OWN' && (await this.dvir.required()),
      vehicleId: encodeId('vehicle', v.id),
      doneToday: !!last,
      last: last
        ? {
            clientEventId: last.clientEventId,
            inspectedAt: last.inspectedAt.toISOString(),
            result: last.result,
            criticalDefectCount: last.criticalDefectCount,
            overridden: !!last.overrideReason,
            workOrderNo: last.workOrder?.woNo ?? null,
          }
        : null,
    };
  }

  // ---------------------------------------------------------------------------------------------
  // รับ/ปฏิเสธงาน (M11 — DR-03)

  /** `acceptance` ต่อเที่ยวของ `/driver/today` — ค่าตั้งปิด = ไม่ต้องตอบ (ไม่มีผลข้างเคียง) */
  async acceptance(
    trips: { id: string; status: string; dispatchedAt: Date | null }[],
    required: boolean,
  ): Promise<Map<string, DriverTripAcceptanceDto>> {
    const out = new Map<string, DriverTripAcceptanceDto>();
    const none: DriverTripAcceptanceDto = {
      required: false,
      status: null,
      respondBy: null,
      reasonCode: null,
    };
    if (!required || !trips.length) {
      for (const t of trips) out.set(t.id, none);
      return out;
    }
    const rows = await this.db.tx.driverTripResponse.findMany({
      where: { driverId: this.me().id, tripId: { in: trips.map((t) => t.id) } },
    });
    const by = new Map(rows.map((r) => [r.tripId, r]));
    for (const t of trips) {
      const need = t.dispatchedAt !== null && t.status !== 'CANCELLED';
      const r = by.get(t.id);
      out.set(t.id, {
        required: need,
        status: r
          ? r.response === 'ACCEPT'
            ? 'ACCEPTED'
            : 'REJECTED'
          : need && t.status === 'DISPATCHED'
            ? 'PENDING'
            : null,
        respondBy: need
          ? new Date(t.dispatchedAt!.getTime() + DRIVER_RESPONSE_WINDOW_MS).toISOString()
          : null,
        reasonCode: r?.reasonCode ?? null,
      });
    }
    return out;
  }

  async applyTripResponse(dto: DriverTripResponseItemDto): Promise<ApplyOut<{ response: string }>> {
    const tx = this.db.tx;
    const ctx = requestContext.require();
    const me = this.me();
    const cfg = await driverAppConfig(tx, ctx.tenantId!);
    if (!cfg.appSettings.requireAcceptance)
      throw field422('response', 'acceptance_disabled', 'trip acceptance is not enabled');
    const tid = tryDecodeId('trip', dto.tripId);
    if (!tid) throw new ProblemException('not_found');
    const trip = await this.scope.requireEventTrip(tid);
    if (dto.response === 'REJECT' && !dto.reasonCode)
      throw field422('reasonCode', 'required', 'reasonCode is required to reject');
    await lockKey(tx, `driver_trip_response:${tid}:${me.id}`);
    const prior = await tx.driverTripResponse.findFirst({
      where: { OR: [{ clientEventId: dto.clientEventId }, { tripId: tid, driverId: me.id }] },
    });
    if (prior) {
      if (prior.driverId !== me.id || prior.tripId !== tid)
        throw new ProblemException('stop_event_duplicate');
      if (prior.response !== dto.response)
        throw new ProblemException('conflict', undefined, [
          {
            field: 'response',
            code: 'already_responded',
            message: 'this trip was already answered',
          },
        ]);
      return {
        created: false,
        serverId: encodeId('driverTripResponse', prior.id),
        extra: { response: prior.response },
      };
    }
    const t = await tx.trip.findUniqueOrThrow({
      where: { id: tid },
      select: { dispatchedAt: true, tripNo: true },
    });
    if (!t.dispatchedAt || trip.status === 'CANCELLED')
      throw new ProblemException('trip_not_in_progress', undefined, undefined, {
        tripStatus: trip.status,
      });
    const reason = dto.response === 'REJECT' ? (dto.reasonCode ?? null) : null;
    // review lead 6 ธ.ค. 2569: ตอบหลังเวลาที่ต้องตอบ (ปล่อยงาน + 30 นาที) ยังรับได้ แต่ติดธง late (แถว + audit)
    const respondBy = new Date(t.dispatchedAt.getTime() + DRIVER_RESPONSE_WINDOW_MS);
    const late = new Date(dto.occurredAt).getTime() > respondBy.getTime();
    const row = await tx.driverTripResponse.create({
      data: {
        tenantId: ctx.tenantId!,
        tripId: tid,
        driverId: me.id,
        driverDeviceId: me.deviceId,
        response: dto.response,
        reasonCode: reason,
        note: dto.note?.trim() || null,
        occurredAt: new Date(dto.occurredAt),
        clientEventId: dto.clientEventId,
        late,
      },
    });
    await this.audit.record({
      action: dto.response === 'ACCEPT' ? 'trip.driver_accepted' : 'trip.driver_rejected',
      entityType: 'trip',
      entityId: tid,
      after: {
        response: dto.response,
        reasonCode: reason,
        note: row.note,
        late,
        respondBy: respondBy.toISOString(),
      },
      ...(reason ? { reason: [reason, row.note].filter(Boolean).join(': ') } : {}),
    });
    if (dto.response === 'REJECT') {
      const drv = await tx.driver.findUnique({ where: { id: me.id }, select: { name: true } });
      await this.notify.driverTripRejected(tx, {
        tenantId: ctx.tenantId!,
        tripId: tid,
        tripNo: t.tripNo ?? encodeId('trip', tid),
        driver: drv?.name ?? '',
        reasonCode: reason!,
        note: row.note,
      });
    }
    return {
      created: true,
      serverId: encodeId('driverTripResponse', row.id),
      extra: { response: row.response },
    };
  }

  // ---------------------------------------------------------------------------------------------
  // ไฟล์ของแอปอัปโหลดเสร็จ (DriverFilesService.onReady)

  /** รูปแจ้งปัญหา / ใบเสร็จ / รูป DVIR ที่รออยู่ของคนขับ (actor ของไฟล์) → ผูก */
  async onFileReady(tx: Tx, actor: string): Promise<void> {
    if (!actor.startsWith(DRIVER_ACTOR_PREFIX)) return;
    const driverId = actor.slice(DRIVER_ACTOR_PREFIX.length);
    const mine = (docs: Map<string, RefDoc | null>) =>
      new Map([...docs].flatMap(([k, d]) => (d && d.createdBy === actor ? [[k, d] as const] : [])));
    // ---- แจ้งปัญหา ----
    const issues = await tx.driverIssue.findMany({
      where: { driverId, attachmentsPending: { gt: 0 } },
    });
    for (const i of issues) {
      const docs = mine(await loadRefDocs(tx, i.pendingPhotoRefs));
      const ready = i.pendingPhotoRefs.flatMap((r) => {
        const d = docs.get(r);
        return d && d.status === 'READY' && ISSUE_PHOTO_KINDS.includes(d.kind)
          ? [[r, d.id] as const]
          : [];
      });
      if (!ready.length) continue;
      const ids = ready.map((x) => x[1]);
      // review MINOR 1: ใช้ id ที่ใบสั่งซ่อม/เคสผูกได้จริง — ที่เหลือ (ใบปิดแล้ว/ชนิดไม่ตรง) ผูกกับเรื่องแจ้งปัญหาแทน (ไม่หาย)
      const attached = i.workOrderId
        ? await this.workOrders.attachDriverPhotos(i.workOrderId, ids)
        : i.incidentId
          ? await this.incidents.attachDriverPhotos(i.incidentId, ids)
          : [];
      const rest = ids.filter((d) => !attached.includes(d));
      if (rest.length)
        await tx.storedDocument.updateMany({
          where: { id: { in: rest }, entityId: null },
          data: { entityType: ISSUE_ENTITY, entityId: i.id },
        });
      const done = new Set(ready.map((x) => x[0]));
      const pending = i.pendingPhotoRefs.filter((r) => !done.has(r));
      await tx.driverIssue.update({
        where: { id: i.id },
        data: {
          photoDocumentIds: [...i.photoDocumentIds, ...ids],
          pendingPhotoRefs: pending,
          attachmentsPending: pending.length,
          version: { increment: 1 },
        },
      });
    }
    // ---- ใบเสร็จค่าใช้จ่าย ----
    await this.fuelLogs.bindDriverReceipts(driverId, async (refs) => {
      const docs = mine(await loadRefDocs(tx, refs));
      return new Map(
        [...docs].map(([k, d]) => [k, { id: d.id, status: d.status, kind: d.kind }] as const),
      );
    });
    // ---- รูป DVIR ----
    for (const id of await this.dvir.pendingReportIds(driverId))
      await this.dvir.refreshAttachments(id, async (cids) => {
        const docs = mine(await loadRefDocs(tx, cids));
        return new Map([...docs].map(([k, d]) => [k, d.id] as const));
      });
  }
}
