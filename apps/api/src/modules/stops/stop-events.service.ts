import { ATTACHMENTS_OVERDUE_MS, OVERDUE_PODS_STATES } from '../driver-app/driver-files';
import { Injectable } from '@nestjs/common';
import { Prisma, type StopEvent, type StopEventResolution } from '@prisma/client';
import {
  effectiveStopSequence,
  linkEventTime,
  stopEventClockSkew,
  isTripExecutable,
  stopEventAdmission,
  stopEventFlagsOf,
  stopEventReasonRule,
  stopInfoReasonRule,
  isStopInfoType,
  stopOutcomeError,
  type StopEventDecision,
  type StopEventFlag,
  type StopEventInfoType,
  type StopEventKind,
  type StopEventLateReason,
  type StopEventSource,
  type StopEventType,
  type StopOutcome,
  type StopSeqEvent,
  type StopSeqResolution,
  type TripStatus,
} from '@tms/domain';
import { Clock } from '../../common/clock';
import { encodeId } from '../../common/ids';
import { likeEscape } from '../../common/ilike';
import { assertDeliveryUnlocked } from '../invoices/billing-lock';
import { ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { DbService, type Tx } from '../../db/db.service';
import { actorNames } from './actor-names';
import { AuditService } from '../../audit/audit.service';
import { ReasonCodesService } from '../reason-codes/reason-codes.service';
import type { ReasonSnapshot } from '../reason-codes/snapshot';
import { SEQ_EVENT_TYPES, toSeqEvent } from './stop-event-seq';
import { StopProjectionService } from './stop-projection.service';
import type { DeliveryOrderPodDto } from '../pod/pod.dto';

export { toSeqEvent, type StopEventWithResolution } from './stop-event-seq';

export interface StopEventInput {
  clientEventId: string;
  /** ISO 8601 พร้อม offset (ตรวจที่ DTO) */
  occurredAt: string;
  outcome?: StopOutcome | null;
  lat?: number | null;
  lng?: number | null;
  accuracyM?: number | null;
  reasonCodeId?: string | null;
  note?: string | null;
  /** Q-LINK: รูปประกอบ (uuid ของ stored_document — ผู้เรียกตรวจความเป็นเจ้าของแล้ว) เช่น รับบางส่วนที่จุดรับผ่านลิงก์ */
  photoDocumentIds?: string[];
  /** P2D-ST2-T03 แอปคนขับ (source APP): ใครกดจากเครื่องไหน + ข้อมูลประกอบของเครื่อง (docs/01 §3.9) */
  app?: DriverEventMeta;
  /**
   * P2D-ST2-T03 มาช้าที่ผู้เรียกรู้ (แอปคนขับ: ค้างในคิวเกิน 72 ชม. / เกิดหลังถูกเปลี่ยนคนขับ) — ใช้เมื่อกฎเดิมรับเป็นปกติ
   * (กฎเดิมที่ปฏิเสธ/ติด LATE ด้วยเหตุอื่นมาก่อน)
   */
  lateReason?: StopEventLateReason;
  /** P2D-ST2-T03 เวลาเครื่องเชื่อไม่ได้ (offset ที่แอปส่งเกินช่วง) → ธง CLOCK_SKEW */
  forceClockSkew?: boolean;
  /** P2D-ST2-T03 ข้อมูลเฉพาะชนิดที่ผู้เรียกตรวจแล้ว (เช่น หลักฐานส่งที่แนบมากับการปิดงาน) — ลง `payload` */
  extra?: Omit<StopEventPayload, 'note' | 'reason' | 'photoDocumentIds'>;
}

/**
 * P2D-ST2-T03 batch ของแอปคนขับ: ไล่ projection ครั้งเดียวต่อเที่ยว (แทนทุกรายการ) — `record`/`recordInfo` ที่ได้ batch
 * เรียงลำดับ + ติดธงของจุดทันที แต่**ไม่ไล่** trip_stop → DO → trip → SO จนผู้เรียก `flush` (projection คำนวณใหม่ทั้งเที่ยวจาก event
 * ทั้งหมด จึงได้สถานะ/ธง/domain_event ชุดเดียวกับไล่ทีละรายการ — ผู้เรียกต้อง flush ก่อนรายการที่ผลขึ้นกับสถานะที่ไล่แล้ว)
 */
export interface StopEventBatch {
  /** ล็อกเที่ยวที่ถืออยู่แล้วใน transaction นี้ + สถานะ ณ projection ล่าสุด (ล้างเมื่อ flush / ย้อน savepoint) */
  locks: Map<string, { status: TripStatus; dispatched: boolean; dispatchedAt: Date | null }>;
  /** เที่ยวที่มี event ใหม่ยังไม่ได้ไล่ projection */
  dirty: Set<string>;
  /** DO ที่ส่งบัญชีแล้ว/อยู่ในใบแจ้งหนี้ต่อจุด (ไม่เปลี่ยนใน batch) */
  billed: Map<string, Awaited<ReturnType<StopEventsService['billedDoAt']>>>;
  /** ผลการบันทึกหลักฐานส่งจาก payload.pods (projection เติม) */
  pods: PodApplySink;
}

export interface RecordOptions {
  /** P2D-ST2-T03 batch: เลื่อนการไล่ projection (ดู `StopEventBatch`) */
  batch?: StopEventBatch;
  /** ผู้เรียกตรวจ clientEventId ซ้ำแล้ว (batch) — race ยังกันด้วย skipDuplicates */
  replayChecked?: boolean;
  /** รับผลการบันทึกหลักฐานส่งจาก payload.pods (ไล่ทันที — `/driver/stops/{id}/pod`) */
  pods?: PodApplySink;
}

/** P2D-ST2-T03 ผลการบันทึกหลักฐานส่งจาก `stop_event.payload.pods` ต่อ event (projection เติม) */
export type PodApplySink = Map<
  string,
  | { ok: true; results: { deliveryOrderId: string; pod: DeliveryOrderPodDto }[] }
  | { ok: false; error: unknown }
>;

/** การไล่ projection แบบรวมของ batch ล้ม — ผู้เรียกย้อนแล้วไล่ทีละรายการแทน */
export class BatchFlushError extends Error {
  constructor(readonly cause: unknown) {
    super('stop event batch flush failed');
  }
}

/** P2D-ST2-T03 ช่องของแอปคนขับใน `stop_event` (docs/01 §3.9 + DR-26) — server เป็นผู้คำนวณระยะ geofence */
export interface DriverEventMeta {
  driverId: string;
  deviceId: string;
  appVersion: string | null;
  deviceClockOffsetMs: number | null;
  /** ระยะจากพิกัดสถานที่ (เมตร) — null = ไม่มีพิกัดเครื่อง/สถานที่ */
  geofenceDistanceM: number | null;
  /** เกินรัศมี geofence ของสถานที่ → `geofence_warning` (docs/04 E2 Geofence "เตือนไม่บล็อก") */
  outsideGeofence: boolean;
  /**
   * นอกรัศมีต้องมีเหตุผลไหม — ส่งทันที (ออนไลน์ คนขับเลือกเหตุผลได้) = บังคับ · จากคิว (batch) = ไม่บังคับ
   * (เหตุการณ์เกิดไปแล้ว ไม่ทิ้งหลักฐาน — เตือนไม่บล็อก)
   */
  requireGeofenceReason: boolean;
  /** ไฟล์ที่อ้างแต่ยังไม่อัปโหลด (docs/01 §3.9 `attachments_pending`) */
  attachmentsPending: number;
  /** มีหลักฐานส่งใน payload.pods → `pods_state` PENDING (projection บันทึกเมื่อการปิดงานมีผล) */
  withPods: boolean;
}

/** payload ของแถว (docs/01 §3.9 "snapshot ข้อความลง payload") — ช่องเฉพาะชนิดของ POD = ST4-T07/T09 */
export interface StopEventPayload {
  note?: string;
  reason?: ReasonSnapshot;
  photoDocumentIds?: string[];
  /** P2D-ST2-T03 DELAY: เวลาที่คาดว่าจะช้า (นาที) */
  etaMinutes?: number;
  /** P2D-ST2-T03 NOTE: เครื่องหมาย (DR-15 WORK_START / WORK_FINISH) */
  marker?: string;
  /** P2D-ST2-T03 หลักฐานส่งที่แนบมากับการปิดงานจากแอป (ต่อ DO — เก็บเป็นหลักฐานแม้ event ไม่ถูกนับ) */
  pods?: Record<string, unknown>[];
  /** review 12 ธ.ค. M2 (ลิงก์งานรถร่วม): เวลาที่เครื่องอ้าง เมื่อคลาดจากเวลารับเกิน 5 นาทีและระบบใช้เวลา server แทน */
  claimedOccurredAt?: string;
}

const field422 = (field: string, code: string, message: string) =>
  new ProblemException('validation_failed', undefined, [{ field, code, message }]);

/**
 * แหล่งของ event จากชนิดผู้เรียก (docs/01 §3.9 `source`) — ไม่รับจาก body กันปลอม:
 * magic link → LINK (ST4-T08) · ผู้ใช้ภายใน (user / เข้าใช้งานแทน / dev) → WEB · อื่น (API key ภายหลัง) → API
 */
export function stopEventSourceOf(principalType: string | undefined): StopEventSource {
  if (principalType === 'link') return 'LINK';
  if (principalType === 'user' || principalType === 'imp' || principalType === 'dev') return 'WEB';
  if (principalType === 'driver') return 'APP'; // P2D-ST2-T03 แอปคนขับ
  return 'API';
}

/** ธงของแถว (ลำดับความสำคัญตาม domain) */
export const flagsOf = (e: StopEvent): StopEventFlag[] =>
  stopEventFlagsOf({
    lateReason: e.lateReason,
    sequenceConflict: e.sequenceConflict,
    clockSkew: e.clockSkew,
    pickupPending: e.pickupPending,
    outcomeMismatch: e.outcomeMismatch,
  });

interface FlagCursor {
  /** received_at แบบข้อความจากฐาน (ละเอียดระดับ µs) */
  r: string;
  i: string;
}

/**
 * บันทึก event หน้างานต่อจุดแวะ (ST4-T01/T02; docs/04 E1 Stop event + Idempotent server, docs/01 §3.9) — append-only, เวลาสองชุด
 * T02: ส่งซ้ำ (clientEventId + จุด + ชนิดเดิม) = คืนแถวเดิม · เรียงตาม occurredAt แล้วตรวจ state machine ทุกครั้ง
 * (คอลัมน์ `sequence_conflict`) · เวลาเครื่องเพี้ยน → `clock_skew` · มาหลังจุดถูกถอด/เที่ยวยกเลิก/จบ → `late_reason`
 * (รับเก็บ ไม่ทิ้งหลักฐาน — spec/04 DRV-072/075) · dispatcher ตัดสินด้วยแถวใหม่ใน `stop_event_resolution` + เหตุผล + audit
 * T03: ทุก event/การตัดสินใหม่ → ไล่สถานะ trip_stop → trip → DO → SO (`StopProjectionService`) ใน transaction เดียวกัน
 */
@Injectable()
export class StopEventsService {
  constructor(
    private readonly db: DbService,
    private readonly reasonCodes: ReasonCodesService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly projection: StopProjectionService,
  ) {}

  /**
   * ล็อกเที่ยว (SO → DO → trip): event/การตัดสินของเที่ยวเดียวกันเข้าแถวทีละรายการ + กันชนกับยกเลิกเที่ยว/ปล่อยรถ
   * แล้วไล่สถานะ (ST4-T03) ภายใต้ล็อกเดียวกัน
   */
  private async lockTrip(
    tx: Tx,
    tripId: string,
    batch?: StopEventBatch,
  ): Promise<{
    status: TripStatus;
    dispatched: boolean;
    dispatchedAt: Date | null;
    held?: boolean;
  }> {
    const held = batch?.locks.get(tripId);
    if (held) return { ...held, held: true };
    const l = await this.projection.lockTrip(tx, tripId);
    batch?.locks.set(tripId, l);
    return l;
  }

  /**
   * P2D-ST2-T03 ไล่ projection ของเที่ยวที่ค้างใน batch (ทั้งหมด หรือเฉพาะ `tripId`) — ล็อกแล้วคำนวณใหม่ทั้งเที่ยวครั้งเดียว
   * สถานะเที่ยวอาจเปลี่ยน (เริ่ม/จบ) → จำสถานะใหม่ไว้ให้รายการถัดไป
   */
  async flush(batch: StopEventBatch, tripId?: string, tx: Tx = this.db.tx): Promise<void> {
    // ไล่ใน SAVEPOINT — ล้ม = ย้อนเฉพาะการไล่ (event ยังอยู่) แล้วโยนต่อให้ผู้เรียกเลือกไล่ทีละรายการแทน
    await tx.$executeRawUnsafe('SAVEPOINT tms_stop_flush');
    try {
      await this.flushTrips(batch, tripId, tx);
      await tx.$executeRawUnsafe('RELEASE SAVEPOINT tms_stop_flush');
    } catch (e) {
      await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT tms_stop_flush');
      await tx.$executeRawUnsafe('RELEASE SAVEPOINT tms_stop_flush');
      batch.locks.clear();
      throw new BatchFlushError(e);
    }
  }

  private async flushTrips(batch: StopEventBatch, tripId: string | undefined, tx: Tx) {
    for (const id of tripId ? [tripId] : [...batch.dirty]) {
      if (!batch.dirty.has(id)) continue;
      if (!batch.locks.has(id)) await this.projection.lockTrip(tx, id);
      await this.projection.project(tx, id, 0, batch.pods);
      batch.dirty.delete(id);
      // ยังถือล็อกอยู่ (transaction เดียวกัน) — อ่านสถานะเที่ยวหลังไล่ (เริ่ม/จบ) ให้รายการถัดไปใช้
      const t = await tx.trip.findUniqueOrThrow({
        where: { id },
        select: { status: true, dispatchedAt: true },
      });
      batch.locks.set(id, {
        status: t.status as TripStatus,
        dispatched: t.dispatchedAt !== null,
        dispatchedAt: t.dispatchedAt,
      });
    }
  }

  /**
   * @returns `replayed` = ส่งซ้ำ (clientEventId เดิม จุด + ชนิดเดิม) → คืนแถวเดิม ไม่ตรวจ/ไม่สร้างใหม่ (docs/01 §3.9, spec/04 DRV-061)
   */
  async record(
    stopId: string,
    type: StopEventType,
    input: StopEventInput,
    tx: Tx = this.db.tx,
    opts: RecordOptions = {},
  ): Promise<{ event: StopEvent; replayed: boolean }> {
    const ctx = requestContext.require();
    const tenantId = ctx.tenantId!;
    const batch = opts.batch;
    const stop = await tx.tripStop.findFirst({
      where: { id: stopId },
      select: { id: true, tripId: true, removedAt: true, type: true, status: true },
    });
    if (!stop) throw new ProblemException('not_found');
    // D-81 · D68-39: LOADED (ขึ้นของเสร็จ) ปิดได้เฉพาะจุดรับ (docs/01 §3.9)
    if (type === 'LOADED' && stop.type !== 'PICKUP')
      throw field422('type', 'not_applicable', 'LOADED is only for pickup stops');
    const {
      status: tripStatus,
      dispatched,
      dispatchedAt,
      held,
    } = await this.lockTrip(tx, stop.tripId, batch);

    // ส่งซ้ำ (หลังล็อก — คำขอพร้อมกันของเที่ยวเดียวกันเห็นแถวที่ commit แล้ว) · batch ตรวจแล้วก่อนเรียก (race = skipDuplicates ข้างล่าง)
    if (!opts.replayChecked) {
      const replay = await this.replayOf(tx, tenantId, input.clientEventId, stop.id, type);
      if (replay) return { event: replay, replayed: true };
    }

    // ST4-T12: จุดที่ DO ทุกใบถูกนัดส่งใหม่ไปแล้ว (ข้าม) — ไม่มีของให้ส่ง/รับที่จุดนี้
    // (ถือล็อกเที่ยวอยู่ก่อนอ่านจุด = ค่าที่อ่านแล้วใช้ได้ · เพิ่งล็อก = อ่านใหม่หลังล็อก)
    const now = held
      ? stop
      : await tx.tripStop.findUniqueOrThrow({ where: { id: stop.id }, select: { status: true } });
    if (now.status === 'SKIPPED' && stop.removedAt === null)
      throw new ProblemException('stop_skipped');

    // ST5-T06 (docs/04 F4 RELEASED "แก้ stop/qty ไม่ได้"): จุดของ DO ที่ส่งบัญชีแล้ว/อยู่ในใบแจ้งหนี้ → 409 (ส่งซ้ำด้วย clientEventId เดิมยังได้แถวเดิม)
    // ST5-T06 จุดของ DO ที่ส่งบัญชีแล้ว/อยู่ในใบแจ้งหนี้: ผู้ใช้เว็บ → 409 · เครื่อง/ลิงก์/API (เช่น offline บันทึกก่อนส่งบัญชีแล้ว sync ทีหลัง)
    // → รับเก็บแบบมาช้า (`late_reason` BILLING_LOCKED) ไม่นับ/ไม่ไล่สถานะ-ยอด + ธง LATE ให้ผู้จัดรถ (ใช้ได้หลังย้อนการส่งบัญชี)
    const source = stopEventSourceOf(ctx.principalType);
    let billed = batch?.billed.get(stop.id);
    if (billed === undefined) {
      billed = await this.billedDoAt(tx, stop.id);
      batch?.billed.set(stop.id, billed);
    }
    if (billed && source === 'WEB') assertDeliveryUnlocked(billed);

    const base = stopEventAdmission(tripStatus, stop.removedAt !== null, dispatched);
    const admission =
      billed && base.kind === 'ok'
        ? { kind: 'late' as const, reason: 'BILLING_LOCKED' as const }
        : base.kind === 'ok' && input.lateReason
          ? { kind: 'late' as const, reason: input.lateReason }
          : base;
    if (admission.kind === 'reject')
      throw new ProblemException('trip_not_in_progress', undefined, undefined, { tripStatus });

    const outcome = input.outcome ?? null;
    const outcomeErr = stopOutcomeError(type, outcome);
    if (outcomeErr) throw field422('outcome', outcomeErr, `outcome ${outcomeErr} for ${type}`);

    const hasLat = input.lat !== undefined && input.lat !== null;
    const hasLng = input.lng !== undefined && input.lng !== null;
    if (hasLat !== hasLng)
      throw field422(hasLat ? 'lng' : 'lat', 'required', 'lat and lng must be sent together');

    const note = input.note ?? null;
    const reason = await this.reason(
      type,
      outcome,
      input.reasonCodeId ?? null,
      note,
      (input.app?.outsideGeofence ?? false) && (input.app?.requireGeofenceReason ?? true),
    );
    const payload: StopEventPayload = { ...(input.extra ?? {}) };
    if (note) payload.note = note;
    if (reason) payload.reason = reason;
    if (input.photoDocumentIds?.length) payload.photoDocumentIds = input.photoDocumentIds;

    const receivedAt = this.clock.now();
    // review 12 ธ.ค. M2: ลิงก์งานรถร่วม (ออนไลน์อย่างเดียว) — เวลาที่เครื่องอ้างคลาดจากเวลารับเกิน 5 นาที → ใช้เวลา server
    // เก็บเวลาที่อ้างไว้ใน payload (ไม่ค้างด้วยธง — มือถือนาฬิกาคลาดยังกดถึง/ปิดงานได้)
    const timed =
      source === 'LINK'
        ? linkEventTime(new Date(input.occurredAt), receivedAt)
        : { occurredAt: new Date(input.occurredAt), claimed: null };
    const occurredAt = timed.occurredAt;
    if (timed.claimed) payload.claimedOccurredAt = timed.claimed.toISOString();
    // ON CONFLICT DO NOTHING (skipDuplicates): คำขอพร้อมกันด้วย clientEventId เดียวกันคนละเที่ยว (ล็อกเที่ยวไม่ครอบ)
    // → รอแถวของอีกคำขอ commit แล้วไม่แทรก (transaction ไม่พังจาก unique violation) → อ่านแถวเดิม
    const [created] = await tx.stopEvent.createManyAndReturn({
      skipDuplicates: true,
      data: {
        tenantId,
        tripStopId: stop.id,
        tripId: stop.tripId,
        type,
        outcome,
        reasonCodeId: reason?.sourceId ?? null,
        clientEventId: input.clientEventId,
        source,
        actor: ctx.actorId ?? null,
        lat: hasLat ? input.lat : null,
        lng: hasLng ? input.lng : null,
        accuracyM: input.accuracyM ?? null,
        occurredAt,
        receivedAt,
        // review 12 ธ.ค. M2: แอปคนขับ — event ที่เกิดก่อนเวลาปล่อยรถ = ธง (ลิงก์ใช้เวลา server ข้างบน)
        clockSkew:
          stopEventClockSkew({ source, occurredAt, receivedAt, dispatchedAt }) ||
          !!input.forceClockSkew,
        lateReason: admission.kind === 'late' ? admission.reason : null,
        payload: payload as Prisma.InputJsonValue,
        ...this.appColumns(source, input.app),
      },
    });
    if (!created) {
      const again = await this.replayOf(tx, tenantId, input.clientEventId, stop.id, type);
      if (again) return { event: again, replayed: true };
      throw new ProblemException('concurrent_update'); // ชนกับ id อื่น (ไม่ควรเกิด) — ลองใหม่ได้
    }
    // batch + เที่ยวยังวิ่ง: ไม่เรียงลำดับตอนนี้ — flush ไล่ projection ซึ่งเขียนช่องลำดับ/ธงของทุก event ใหม่ทั้งเที่ยว
    // (ผลเดียวกับ resequence แล้ว project) · เที่ยวจบ/ยกเลิก (projection ไม่ไล่) = เรียงลำดับทันทีตามเดิม
    if (!batch || !isTripExecutable(tripStatus)) await this.resequence(tx, stop.id);
    // batch: ไม่อ่านแถวซ้ำ (ผู้เรียกอ่านธงล่าสุดทั้งชุดหลัง flush)
    if (batch) {
      batch.dirty.add(stop.tripId);
      return { event: created, replayed: false };
    }
    await this.projection.project(tx, stop.tripId, 0, opts.pods);
    return {
      event: await tx.stopEvent.findFirstOrThrow({ where: { id: created.id } }),
      replayed: false,
    };
  }

  /** ช่องของแอปคนขับ — เฉพาะ source APP (CHECK `stop_event_app_driver`) */
  private appColumns(source: StopEventSource, app: DriverEventMeta | undefined) {
    if (source !== 'APP') return {};
    if (!app) throw new Error('driver event without app meta');
    return {
      driverId: app.driverId,
      driverDeviceId: app.deviceId,
      appVersion: app.appVersion,
      geofenceDistanceM: app.geofenceDistanceM,
      deviceClockOffsetMs:
        app.deviceClockOffsetMs === null ? null : BigInt(app.deviceClockOffsetMs),
      attachmentsPending: app.attachmentsPending,
      geofenceWarning: app.outsideGeofence,
      podsState: app.withPods ? 'PENDING' : null,
    };
  }

  /**
   * P2D-ST2-T03 event ข้อมูลประกอบ `DELAY` / `NOTE` (docs/01 §3.9) — append-only + idempotent ด้วย clientEventId เหมือน `record`
   * แต่**ไม่อยู่ในลำดับสถานะของจุด** (ไม่เรียงใหม่/ไม่ไล่สถานะ/ไม่ติดธง — [DECISION — lead 30 พ.ย. 2569, ย้อนได้])
   * · เที่ยวที่ยังไม่ปล่อยรถ = 409 `trip_not_in_progress` เหมือน event อื่น · มาหลังเที่ยวจบ/ยกเลิก/จุดถูกถอด = รับเก็บ (ไม่ติดธง)
   */
  async recordInfo(
    stopId: string,
    type: StopEventInfoType,
    input: StopEventInput,
    tx: Tx = this.db.tx,
    opts: RecordOptions = {},
  ): Promise<{ event: StopEvent; replayed: boolean }> {
    const batch = opts.batch;
    const ctx = requestContext.require();
    const tenantId = ctx.tenantId!;
    const stop = await tx.tripStop.findFirst({
      where: { id: stopId },
      select: { id: true, tripId: true, removedAt: true },
    });
    if (!stop) throw new ProblemException('not_found');
    const { status: tripStatus, dispatched } = await this.lockTrip(tx, stop.tripId, batch);
    if (!opts.replayChecked) {
      const replay = await this.replayOf(tx, tenantId, input.clientEventId, stop.id, type);
      if (replay) return { event: replay, replayed: true };
    }
    if (stopEventAdmission(tripStatus, stop.removedAt !== null, dispatched).kind === 'reject')
      throw new ProblemException('trip_not_in_progress', undefined, undefined, { tripStatus });
    if (input.outcome)
      throw field422('outcome', 'not_applicable', `outcome not applicable for ${type}`);
    const hasLat = input.lat !== undefined && input.lat !== null;
    const hasLng = input.lng !== undefined && input.lng !== null;
    if (hasLat !== hasLng)
      throw field422(hasLat ? 'lng' : 'lat', 'required', 'lat and lng must be sent together');
    const note = input.note ?? null;
    const rule = stopInfoReasonRule(type);
    let reason: Readonly<ReasonSnapshot> | null = null;
    if (input.reasonCodeId) {
      if (!rule.categories.length)
        throw field422('reasonCodeId', 'not_applicable', `no reason for ${type}`);
      reason = await this.reasonCodes.snapshotFor(input.reasonCodeId, rule.categories);
      if (reason.flags.requiresNote && !note)
        throw field422('note', 'required', `reason ${reason.code} requires a note`);
    }
    const payload: StopEventPayload = { ...(input.extra ?? {}) };
    if (note) payload.note = note;
    if (reason) payload.reason = reason;
    const source = stopEventSourceOf(ctx.principalType);
    const [created] = await tx.stopEvent.createManyAndReturn({
      skipDuplicates: true,
      data: {
        tenantId,
        tripStopId: stop.id,
        tripId: stop.tripId,
        type,
        outcome: null,
        reasonCodeId: reason?.sourceId ?? null,
        clientEventId: input.clientEventId,
        source,
        actor: ctx.actorId ?? null,
        lat: hasLat ? input.lat : null,
        lng: hasLng ? input.lng : null,
        accuracyM: input.accuracyM ?? null,
        occurredAt: new Date(input.occurredAt),
        receivedAt: this.clock.now(),
        // P2D-ST2-T03: ค้างคิวเกิน 72 ชม. / เกิดหลังคนขับถูกเปลี่ยน — ติด LATE ให้ประวัติไม่หลอก (ยังไม่ขับสถานะ · ไม่เข้าศูนย์ข้อยกเว้น)
        lateReason: input.lateReason ?? null,
        payload: payload as Prisma.InputJsonValue,
        ...this.appColumns(source, input.app),
      },
    });
    if (!created) {
      const again = await this.replayOf(tx, tenantId, input.clientEventId, stop.id, type);
      if (again) return { event: again, replayed: true };
      throw new ProblemException('concurrent_update');
    }
    return { event: created, replayed: false };
  }

  /** แถวเดิมของ clientEventId: จุด + ชนิดเดียวกัน = คืนแถวเดิม · คนละจุด/ชนิด = 409 stop_event_duplicate */
  private async replayOf(
    tx: Tx,
    tenantId: string,
    clientEventId: string,
    stopId: string,
    type: StopEventKind,
  ): Promise<StopEvent | null> {
    const dup = await tx.stopEvent.findUnique({
      where: { tenantId_clientEventId: { tenantId, clientEventId } },
    });
    if (!dup) return null;
    if (dup.tripStopId === stopId && dup.type === type) return dup;
    throw new ProblemException('stop_event_duplicate', undefined, undefined, {
      eventId: encodeId('event', dup.id),
    });
  }

  /** จุดของ tenant นี้ (รวมที่ถอดออกแล้ว) */
  async stopExists(stopId: string): Promise<boolean> {
    return !!(await this.db.tx.tripStop.findFirst({ where: { id: stopId }, select: { id: true } }));
  }

  /** ST7-T11 จุดแวะเดียวสำหรับ `GET /v1/stops/{id}` (รวมจุดที่ถอดแล้ว) — ไม่พบ/tenant อื่น (RLS) = null */
  stopView(stopId: string, tx: Tx = this.db.tx) {
    return tx.tripStop.findFirst({
      where: { id: stopId },
      include: {
        trip: { select: { tripNo: true, status: true } },
        site: { select: { name: true } },
        deliveryOrders: { select: { id: true, createdAt: true }, orderBy: { createdAt: 'asc' } },
        pickupOrders: { select: { id: true, createdAt: true }, orderBy: { createdAt: 'asc' } },
      },
    });
  }

  /** เที่ยวของ tenant นี้ */
  async tripExists(tripId: string): Promise<boolean> {
    return !!(await this.db.tx.trip.findFirst({ where: { id: tripId }, select: { id: true } }));
  }

  /** event ทั้งหมดของจุด + การตัดสิน → ลำดับที่มีผล (domain) */
  async sequence(stopId: string, tx: Tx = this.db.tx) {
    const rows = await tx.stopEvent.findMany({
      where: { tripStopId: stopId, type: SEQ_EVENT_TYPES },
      include: { resolutions: { orderBy: { createdAt: 'asc' } } },
    });
    return effectiveStopSequence(rows.map(toSeqEvent));
  }

  /**
   * คำนวณลำดับใหม่แล้วเขียน `sequence_conflict` เฉพาะแถวที่ค่าเปลี่ยน (event มาช้าอาจทำให้ event อื่นหายขัด/ขัดขึ้นมา)
   * ต้องถือล็อกเที่ยวอยู่ (ทุกจุดของเที่ยวเดียวกันเข้าแถวทีละรายการ)
   */
  private async resequence(tx: Tx, stopId: string) {
    const seq = await this.sequence(stopId, tx);
    for (const e of seq.events) {
      const resolutionId = e.resolution?.id ?? null;
      if (e.conflict !== e.sequenceConflict || resolutionId !== e.resolutionId)
        await tx.stopEvent.update({
          where: { id: e.id },
          data: { sequenceConflict: e.conflict, resolutionId },
        });
    }
    return seq;
  }

  /**
   * ผู้จัดรถตัดสินธงของ event (docs/04 E1 "flag ให้ dispatcher ตัดสิน") — แถวใหม่ใน `stop_event_resolution`
   * (ไม่แก้ธงของ event) + เหตุผล + audit · 1 event ตัดสินได้ครั้งเดียว · คำนวณลำดับของจุดใหม่ทันที
   */
  async resolve(
    eventId: string,
    decision: StopEventDecision,
    reason: string,
    tx: Tx = this.db.tx,
  ): Promise<StopEvent> {
    const ctx = requestContext.require();
    const found = await tx.stopEvent.findFirst({
      where: { id: eventId },
      select: { tripId: true },
    });
    if (!found) throw new ProblemException('not_found');
    const { status: tripStatus } = await this.lockTrip(tx, found.tripId);
    const e = await tx.stopEvent.findFirstOrThrow({ where: { id: eventId } });
    // การตัดสินที่มีผลอยู่ (ธงยังตรง) → ตัดสินซ้ำไม่ได้ · ธงเปลี่ยนแล้ว (resolution_id ว่าง) → ตัดสินใหม่ได้ = แถวใหม่
    if (e.resolutionId) throw new ProblemException('stop_event_already_resolved');
    const flags = flagsOf(e);
    // DELAY/NOTE (P2D-ST2-T03) ติด LATE เพื่อประวัติเท่านั้น — ไม่มีผลให้ตัดสิน
    if (!flags.length || isStopInfoType(e.type))
      throw new ProblemException('stop_event_not_flagged');
    // ธงแจ้งเท่านั้น (ผลจุดขัด DO) = รับทราบได้อย่างเดียว — "ไม่ใช้" ไม่มีผลกับการนับ (แก้ DO ด้วยงานส่งใหม่/คืนคลัง ST4-T11)
    if (decision === 'IGNORE' && flags.every((f) => f === 'OUTCOME_MISMATCH'))
      throw field422(
        'decision',
        'acknowledge_only',
        'OUTCOME_MISMATCH can only be acknowledged (ACCEPT)',
      );

    // ST4-T11 (QA M3): ธงที่กระทบการนับยังไม่ตัดสิน → การตัดสินนี้ = ของธงเหล่านั้นเท่านั้น (ธงแจ้ง OUTCOME_MISMATCH
    // ที่ขึ้นพร้อมกัน/ขึ้นใหม่หลังผลพลิก ยังเปิดอยู่ให้รับทราบแยก) · ตัดสินแล้ว → นี่คือการรับทราบธงแจ้ง (ACCEPT เท่านั้น)
    const core = flags.filter((f) => f !== 'OUTCOME_MISMATCH');
    const key = (fs: readonly string[]) => [...fs].sort().join();
    const coreDone =
      core.length > 0 &&
      (await tx.stopEventResolution.findMany({ where: { stopEventId: e.id } })).some(
        (r) => key(r.flags.filter((f) => f !== 'OUTCOME_MISMATCH')) === key(core),
      );
    const stored = !core.length || coreDone ? flags.filter((f) => f === 'OUTCOME_MISMATCH') : core;
    if (coreDone && decision === 'IGNORE')
      throw field422(
        'decision',
        'acknowledge_only',
        'OUTCOME_MISMATCH can only be acknowledged (ACCEPT)',
      );
    // ST5-T06: การตัดสินที่เปลี่ยนการนับ (ธงอื่นนอกจากธงแจ้ง) = แก้ผลของจุด → ล็อกเมื่อ DO ส่งบัญชีแล้ว/อยู่ในใบ (รับทราบธงแจ้งยังได้)
    if (stored.some((f) => f !== 'OUTCOME_MISMATCH'))
      await this.assertStopUnlocked(tx, e.tripStopId);
    await tx.stopEventResolution.create({
      data: {
        tenantId: ctx.tenantId!,
        stopEventId: e.id,
        tripId: e.tripId,
        decision,
        reason,
        flags: stored,
        resolvedBy: ctx.actorId ?? null,
      },
    });
    await this.audit.record({
      action: 'stop_event.resolve',
      entityType: 'stop_event',
      entityId: e.id,
      before: { flags, sequenceConflict: e.sequenceConflict },
      after: { decision },
      reason,
    });
    await this.resequence(tx, e.tripStopId);
    await this.projection.project(tx, e.tripId);
    // P2D-ST2-T03 หลักฐานจากแอปที่รออยู่ บนเที่ยวที่ไม่ไล่ projection แล้ว (จบ/ยกเลิก) — ใช้ = บันทึกตามกฎ · ไม่ใช้ = FAILED
    // (เที่ยวที่ยังวิ่ง: "ใช้" = projection บันทึกให้แล้วเมื่อ event มีผล · "ไม่ใช้" = FAILED เช่นกัน)
    if (decision === 'IGNORE' || !isTripExecutable(tripStatus))
      await this.projection.settleEventPods(tx, e.id, decision);
    return tx.stopEvent.findFirstOrThrow({ where: { id: e.id } });
  }

  /**
   * ST5-T06 (docs/04 F4 RELEASED "แก้ stop/qty ไม่ได้"): จุด (รับหรือส่ง) ของ DO ที่ส่งบัญชีแล้ว/อยู่ในใบแจ้งหนี้ → 409
   * `invalid_state_transition` (`do_released` / `do_in_invoice`) — ส่งซ้ำด้วย clientEventId เดิมตรวจก่อน (ได้แถวเดิม)
   */
  private async assertStopUnlocked(tx: Tx, stopId: string): Promise<void> {
    const billed = await this.billedDoAt(tx, stopId);
    if (billed) assertDeliveryUnlocked(billed);
  }

  /** DO (ไม่ยกเลิก) ที่จุดนี้เป็นจุดรับ/ส่ง และส่งบัญชีแล้วหรืออยู่ในใบแจ้งหนี้ — null = ไม่มี */
  private billedDoAt(tx: Tx, stopId: string) {
    return tx.deliveryOrder.findFirst({
      where: {
        status: { not: 'CANCELLED' },
        OR: [{ tripStopId: stopId }, { pickupTripStopId: stopId }],
        AND: [
          {
            OR: [
              { releasedAt: { not: null } },
              { billingStatus: { in: ['IN_DRAFT', 'INVOICED'] } },
            ],
          },
        ],
      },
      select: { doNo: true, status: true, billingStatus: true, releasedAt: true },
      orderBy: { id: 'asc' },
    });
  }

  /** เริ่มวันนี้ตามเวลาไทย */
  private startOfToday(): Date {
    const bkk = new Date(this.clock.now().getTime() + 7 * 3600_000);
    return new Date(
      Date.UTC(bkk.getUTCFullYear(), bkk.getUTCMonth(), bkk.getUTCDate()) - 7 * 3600_000,
    );
  }

  /**
   * รายการธง (หน้า ศูนย์ข้อยกเว้น): open = มีธงและไม่มีการตัดสินที่มีผล (รวมที่การตัดสินหมดผลเพราะธงเปลี่ยน)
   * · resolved = มีการตัดสินที่มีผล (`resolution_id`) · ล่าสุดก่อน (received_at แบบ µs + id)
   * ค้นด้วยเลขเที่ยว / ทะเบียน / ชื่อจุด / เลข DO / ชื่อลูกค้า · `resolvedToday` = ตัดสินวันนี้ (การ์ด "ปิดแล้ววันนี้")
   */
  async listFlags(q: {
    status?: 'open' | 'resolved' | 'all';
    flag?: StopEventFlag;
    q?: string;
    resolvedToday?: boolean;
    attachmentsOverdue?: boolean;
    limit?: number;
    cursor?: string;
  }) {
    const limit = q.limit ?? 25;
    const flagged = Prisma.sql`(e.sequence_conflict OR e.clock_skew OR e.late_reason IS NOT NULL
      OR e.pickup_pending OR e.outcome_mismatch) AND e.type::text NOT IN ('DELAY', 'NOTE')`;
    const conds: Prisma.Sql[] = [
      // P2D-ST2-T04 ไฟล์หลักฐานจากแอปค้างเกิน 24 ชม. (ไม่ขึ้นกับธง)
      q.attachmentsOverdue
        ? Prisma.sql`e.attachments_pending > 0 AND e.received_at < ${this.overdueBefore()}
            AND e.pods_state IN ('PENDING', 'WAITING')`
        : q.status === 'open'
          ? Prisma.sql`${flagged} AND e.resolution_id IS NULL`
          : q.status === 'resolved'
            ? Prisma.sql`e.resolution_id IS NOT NULL`
            : Prisma.sql`(${flagged} OR e.resolution_id IS NOT NULL)`,
    ];
    if (q.resolvedToday)
      conds.push(Prisma.sql`EXISTS (SELECT 1 FROM stop_event_resolution r
        WHERE r.id = e.resolution_id AND r.created_at >= ${this.startOfToday()})`);
    const flag = q.attachmentsOverdue ? undefined : q.flag;
    if (flag === 'LATE') conds.push(Prisma.sql`e.late_reason IS NOT NULL`);
    if (flag === 'SEQUENCE_CONFLICT') conds.push(Prisma.sql`e.sequence_conflict`);
    if (flag === 'CLOCK_SKEW') conds.push(Prisma.sql`e.clock_skew`);
    if (flag === 'PICKUP_NOT_DONE') conds.push(Prisma.sql`e.pickup_pending`);
    if (flag === 'OUTCOME_MISMATCH') conds.push(Prisma.sql`e.outcome_mismatch`);
    const text = q.q?.trim();
    if (text) {
      const like = `%${likeEscape(text)}%`;
      conds.push(Prisma.sql`(
        EXISTS (SELECT 1 FROM trip t WHERE t.id = e.trip_id
                 AND (t.trip_no ILIKE ${like} OR t.vehicle_plate_snapshot ILIKE ${like}))
        OR EXISTS (SELECT 1 FROM trip_stop s JOIN customer_site cs ON cs.id = s.site_id
                    LEFT JOIN customer c ON c.id = cs.customer_id
                   WHERE s.id = e.trip_stop_id AND (cs.name ILIKE ${like} OR c.legal_name ILIKE ${like}))
        OR EXISTS (SELECT 1 FROM delivery_order d JOIN customer c ON c.id = d.customer_id
                   WHERE (d.trip_stop_id = e.trip_stop_id OR d.pickup_trip_stop_id = e.trip_stop_id)
                     AND (d.do_no ILIKE ${like} OR c.legal_name ILIKE ${like})))`);
    }
    if (q.cursor) {
      const c = decodeFlagCursor(q.cursor);
      conds.push(Prisma.sql`(e.received_at, e.id) < (${c.r}::timestamptz, ${c.i}::uuid)`);
    }
    const page = await this.db.tx.$queryRaw<{ id: string; r: string }[]>`
      SELECT e.id::text AS id, e.received_at::text AS r FROM stop_event e
       WHERE ${Prisma.join(conds, ' AND ')}
       ORDER BY e.received_at DESC, e.id DESC
       LIMIT ${limit + 1}`;
    const hasMore = page.length > limit;
    const slice = hasMore ? page.slice(0, limit) : page;
    const found = await this.db.tx.stopEvent.findMany({
      where: { id: { in: slice.map((x) => x.id) } },
      include: FLAG_INCLUDE,
    });
    const byId = new Map(found.map((r) => [r.id, r]));
    const rows = slice.map((x) => byId.get(x.id)!).filter(Boolean);
    // สถานะก่อน event (ธงขัดลำดับ) — คำนวณลำดับของจุดที่อยู่ในหน้านี้
    const states = new Map<string, string | null>();
    for (const stopId of new Set(rows.filter((r) => r.sequenceConflict).map((r) => r.tripStopId)))
      for (const e of (await this.sequence(stopId)).events) states.set(e.id, e.stateBefore);
    const last = slice[slice.length - 1];
    return {
      rows: rows.map((r) => ({ ...r, stateBefore: states.get(r.id) ?? null })),
      nextCursor:
        hasMore && last
          ? Buffer.from(JSON.stringify({ r: last.r, i: last.id })).toString('base64url')
          : null,
      hasMore,
    };
  }

  /** ตัวเลขบนการ์ด: ใหม่ (ยังไม่มีการตัดสินที่มีผล) · ตัดสินแล้ว · ตัดสินแล้ววันนี้ (วันตามเวลาไทย) */
  /** ธงที่ยังไม่ตัดสิน (การ์ด "ใหม่" ของศูนย์ข้อยกเว้น + badge sidebar — D68-89) */
  openFlagCount(): Promise<number> {
    return this.db.tx.stopEvent.count({ where: { AND: [FLAGGED, { resolutionId: null }] } });
  }

  /** เวลาที่ event รับก่อนหน้านี้ + ไฟล์ยังค้าง = ธงไฟล์ค้าง (P2D-ST2-T04) */
  private overdueBefore(): Date {
    return new Date(this.clock.now().getTime() - ATTACHMENTS_OVERDUE_MS);
  }

  async flagSummary() {
    const [open, resolved, resolvedToday, attachmentsOverdue] = await Promise.all([
      this.openFlagCount(),
      this.db.tx.stopEvent.count({ where: { resolutionId: { not: null } } }),
      this.db.tx.stopEvent.count({
        where: { resolution: { createdAt: { gte: this.startOfToday() } } },
      }),
      this.db.tx.stopEvent.count({
        where: {
          attachmentsPending: { gt: 0 },
          receivedAt: { lt: this.overdueBefore() },
          podsState: { in: OVERDUE_PODS_STATES },
        },
      }),
    ]);
    return { open, resolved, resolvedToday, attachmentsOverdue };
  }

  /**
   * ไทม์ไลน์ของเที่ยว (ST4-T04): ทุก event ของทุกจุด (รวมจุดที่ถอดแล้ว) ตามลำดับจุด → ลำดับที่มีผลของจุด
   * พร้อมผลของแต่ละตัว (`seqStatus`/`counted`) และการตัดสินที่มีผล — ผู้เรียกตรวจว่าเที่ยวอยู่ในบริษัทแล้ว
   */
  async tripTimeline(tripId: string, tx: Tx = this.db.tx) {
    const rows = await tx.stopEvent.findMany({
      where: { tripId, type: SEQ_EVENT_TYPES },
      include: {
        resolutions: { orderBy: { createdAt: 'asc' } },
        tripStop: { select: { sequence: true, removedAt: true } },
      },
    });
    const byStop = new Map<string, typeof rows>();
    for (const r of rows) byStop.set(r.tripStopId, [...(byStop.get(r.tripStopId) ?? []), r]);
    const stops = [...byStop.values()].sort(
      (a, b) =>
        Number(a[0]!.tripStop.removedAt !== null) - Number(b[0]!.tripStop.removedAt !== null) ||
        a[0]!.tripStop.sequence - b[0]!.tripStop.sequence,
    );
    return stops.flatMap((evs) => effectiveStopSequence(evs.map(toSeqEvent)).events);
  }

  /**
   * ชื่อผู้ใช้ภายในจาก id (ผู้บันทึก/ผู้ตัดสิน) — id ที่ไม่ใช่ uuid (dev token / ระบบ) = ไม่มีชื่อ
   * · ST4-T08 `link:{id}` = ชื่อรถร่วมของลิงก์
   */
  async userNames(ids: (string | null | undefined)[]): Promise<Map<string, string>> {
    return actorNames(this.db.tx, ids);
  }

  /** ธงของ event เดียว (รูปเดียวกับรายการ) */
  async flagById(eventId: string) {
    const r = await this.db.tx.stopEvent.findFirstOrThrow({
      where: { id: eventId },
      include: FLAG_INCLUDE,
    });
    const stateBefore = r.sequenceConflict
      ? ((await this.sequence(r.tripStopId)).events.find((e) => e.id === r.id)?.stateBefore ?? null)
      : null;
    return { ...r, stateBefore };
  }

  /** เหตุผลตามชนิด/ผล (domain `stopEventReasonRule`) → snapshot ลง payload · เหตุผลที่ตั้ง "ต้องมีหมายเหตุ" บังคับ note */
  private async reason(
    type: StopEventType,
    outcome: StopOutcome | null,
    reasonCodeId: string | null,
    note: string | null,
    outsideGeofence = false,
  ): Promise<Readonly<ReasonSnapshot> | null> {
    const rule = stopEventReasonRule(type, outcome, { outsideGeofence });
    if (!reasonCodeId) {
      if (rule.required)
        throw field422(
          'reasonCodeId',
          // P2D-ST2-T03 เหตุผลบังคับเพราะกดนอกรัศมี geofence (ไม่ใช่เพราะชนิด/ผล) — แอปแสดงตัวเลือกเหตุผล
          stopEventReasonRule(type, outcome).required ? 'required' : 'outside_geofence',
          `reason is required for ${[type, outcome].filter(Boolean).join(' ')}${outsideGeofence ? ' outside the geofence' : ''}`,
        );
      return null;
    }
    if (!rule.categories.length)
      throw field422('reasonCodeId', 'not_applicable', `no reason for ${type} ${outcome ?? ''}`);
    const snap = await this.reasonCodes.snapshotFor(reasonCodeId, rule.categories);
    if (snap.flags.requiresNote && !note)
      throw field422('note', 'required', `reason ${snap.code} requires a note`);
    // ธง "ต้องมีรูป" ตรวจตอนปิดงานพร้อม POD (ST4-T05/T06 — ชุดตรวจ "ไม่สำเร็จ") — T01 ยังไม่รับรูป
    return snap;
  }
}

/** ธงที่รอผู้จัดรถ — เฉพาะ event สถานะ (DELAY/NOTE ติด LATE เพื่อประวัติเท่านั้น ไม่มีอะไรให้ตัดสิน — P2D-ST2-T03) */
const FLAGGED: Prisma.StopEventWhereInput = {
  type: SEQ_EVENT_TYPES,
  OR: [
    { sequenceConflict: true },
    { clockSkew: true },
    { lateReason: { not: null } },
    { pickupPending: true },
    { outcomeMismatch: true },
  ],
};

export const FLAG_INCLUDE = {
  resolution: true,
  trip: { select: { tripNo: true, status: true, vehiclePlateSnapshot: true } },
  tripStop: {
    select: {
      sequence: true,
      type: true,
      site: { select: { name: true, customer: { select: { legalName: true } } } },
      deliveryOrders: {
        select: { doNo: true, customer: { select: { legalName: true } } },
        orderBy: { doNo: 'asc' },
      },
      pickupOrders: {
        select: { doNo: true, customer: { select: { legalName: true } } },
        orderBy: { doNo: 'asc' },
      },
    },
  },
} satisfies Prisma.StopEventInclude;

function decodeFlagCursor(cursor: string): FlagCursor {
  try {
    const v = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as FlagCursor;
    if (
      typeof v.r !== 'string' ||
      !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?[+-]\d{2}(:?\d{2})?$/.test(v.r) ||
      typeof v.i !== 'string' ||
      !/^[0-9a-f-]{36}$/i.test(v.i)
    )
      throw new Error();
    return v;
  } catch {
    throw new ProblemException('validation_failed', undefined, [
      { field: 'cursor', code: 'invalid_cursor', message: 'cursor is invalid' },
    ]);
  }
}
