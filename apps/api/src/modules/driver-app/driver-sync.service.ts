import { Injectable, Logger } from '@nestjs/common';
import type { StopEvent } from '@prisma/client';
import {
  isOutsideGeofence,
  isStopCloseType,
  isStopInfoType,
  isTripExecutable,
  type PodMissing,
  type StopEventLateReason,
  type StopEventType,
} from '@tms/domain';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AuditService } from '../../audit/audit.service';
import { Clock } from '../../common/clock';
import { FieldCipher } from '../../common/crypto';
import { encodeId, tryDecodeId } from '../../common/ids';
import { PROBLEMS, ProblemException, type FieldError } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { flattenValidationErrors } from '../../common/validation';
import { DbService } from '../../db/db.service';
import { haversineKm } from '../geo/geo-provider';
import { lockKey } from '../master/master-kit';
import type { DeliveryOrderPodDto } from '../pod/pod.dto';
import { PodService } from '../pod/pod.service';
import {
  BatchFlushError,
  flagsOf,
  StopEventsService,
  type DriverEventMeta,
  type PodApplySink,
  type StopEventBatch,
} from '../stops/stop-events.service';
import { ReadOnlyTripGate } from '../tenants/read-only-gate';
import { bangkokToday } from '../vehicle-documents/expiry';
import { VehiclesService } from '../vehicles/vehicles.service';
import { DriverOpsService } from './driver-ops.service';
import {
  DriverDvirOverrideDto,
  DriverDvirReportDto,
  DriverExpenseItemDto,
  DriverIssueItemDto,
  DriverTripResponseItemDto,
} from './driver-ops.dto';
import { DriverScope } from './driver-scope';
import {
  CLIENT_DOC_REF,
  docEventOf,
  driverActor,
  isPendingRef,
  loadRefDocs,
  lockDriverFiles,
  podFileRefs,
} from './driver-files';
import { toDriverProblem } from './driver-session';
import {
  DRIVER_SYNC_MAX_ITEMS,
  DriverBatchEventDto,
  DriverOdometerReadingDto,
  type DriverPodDto,
  type DriverPodResultDto,
  type DriverStopEventDto,
  type DriverSyncBatchDto,
  type DriverSyncBatchResultDto,
  type DriverSyncErrorDto,
  type DriverSyncResultDto,
} from './driver-sync.dto';

const field422 = (field: string, code: string, message: string) =>
  new ProblemException('validation_failed', undefined, [{ field, code, message }]);

/** ค่าใน log: ตัวอักษรของรหัส/ชื่อช่องเท่านั้น (ชื่อช่องมาจาก body ของแอป — กันแทรกบรรทัด/ข้อความยาว) */
const logToken = (v: unknown) =>
  String(v ?? '-')
    .replace(/[^A-Za-z0-9_.[\]-]/g, '?')
    .slice(0, 80);

/** ปัญหาชั่วคราว (ลองใหม่แล้วอาจผ่าน) — ไม่ตอบ `rejected` (แอปจะลบออกจากคิว) แต่ให้ทั้งคำขอล้มเพื่อส่งใหม่ (idempotent) */
const RETRYABLE = new Set(['concurrent_update', 'rate_limited', 'idempotency_in_progress']);

/** เที่ยวที่รับเลขไมล์ปิดได้: ปล่อยรถแล้ว (รวมที่จบแล้ว — M16 ส่งหลังปิดจุดสุดท้ายซึ่งทำให้เที่ยว COMPLETED อัตโนมัติ) */
const ODOMETER_TRIP_STATUSES = new Set([
  'DISPATCHED',
  'IN_PROGRESS',
  'COMPLETED',
  'COSTED',
  'SETTLED',
]);
/** รูปหน้าปัด: รูปภาพ · ชนิด ODOMETER_PHOTO มากับ P2D-ST2-T04 — ระหว่างนี้รับรูปหลักฐาน/อื่น ๆ (ไม่รับเอกสารการเงิน/ภาษี) */
const ODOMETER_PHOTO_KINDS = ['ODOMETER_PHOTO', 'POD_PHOTO', 'OTHER'];
const IMAGE_MIME = ['image/jpeg', 'image/png', 'image/webp'];

/** DTO ผลต่อรายการจาก problem (ไม่มีราคา/ข้อมูลภายใน) · ช่องของกฎธุรกิจอ้างตามตำแหน่งใน body เหมือน validation */
function errorOf(e: ProblemException, prefix = ''): DriverSyncErrorDto {
  const missing = e.extra?.missing;
  return {
    code: e.code,
    status: PROBLEMS[e.code].status,
    title: PROBLEMS[e.code].th,
    ...(e.errors?.length
      ? {
          errors: e.errors.map((x) => ({
            ...x,
            field:
              prefix &&
              !/^(events|odometerReadings|issues|expenses|dvirReports|dvirOverrides|tripResponses)\./.test(
                x.field,
              )
                ? `${prefix}${x.field}`
                : x.field,
          })),
        }
      : {}),
    ...(Array.isArray(missing) ? { missing: missing as PodMissing[] } : {}),
  };
}

/** ผล `rejected` จาก error — problem ชั่วคราว/ข้อผิดพลาดที่ไม่ใช่ problem = โยนต่อ (ทั้งคำขอล้ม แอปส่งใหม่) */
function rejected(
  kind: DriverSyncResultDto['kind'],
  raw: unknown,
  err: unknown,
  prefix: string,
): DriverSyncResultDto {
  const e = toDriverProblem(err); // read_only ฯลฯ → `driver_tenant_unavailable` (ไม่บอกสถานะบริษัท)
  if (!(e instanceof ProblemException) || RETRYABLE.has(e.code)) throw e;
  const cid =
    raw &&
    typeof raw === 'object' &&
    typeof (raw as { clientEventId?: unknown }).clientEventId === 'string'
      ? (raw as { clientEventId: string }).clientEventId
      : null;
  return {
    kind,
    clientEventId: cid && /^[0-9a-f-]{36}$/i.test(cid) ? cid : null,
    status: 'rejected',
    serverId: null,
    error: errorOf(e, prefix),
  };
}

/** ปิดจุดแบบไม่สำเร็จ (อาจนัดส่งใหม่อัตโนมัติ → DO/จุดเปลี่ยน) */
const isFailingClose = (type: string, outcome: string | null) =>
  type === 'FAIL' ||
  (type === 'COMPLETE' && (outcome === 'FAILED' || outcome === 'UNDELIVERED_RETAIN'));

/**
 * หลักฐานที่เก็บลง `stop_event.payload.pods` (projection บันทึกลง DO เมื่อการปิดงานมีผล) — PIN เข้ารหัส (`pinEnc`) ไม่เก็บดิบ
 */
function podEvidence(p: DriverPodDto, cipher: () => FieldCipher): Record<string, unknown> {
  const { pin, ...rest } = p;
  return { ...rest, ...(pin ? { pinEnc: cipher().encrypt(pin) } : {}) };
}

/**
 * P2D-ST2-T03 sync ของแอปคนขับ (docs/01 §5.5 · docs/04 E1 "Idempotent server", E2.2 Offline-first, E2 Geofence)
 *
 * - **เรียก domain service เดิม** (`StopEventsService` / `PodService` (ผ่าน projection) / `VehiclesService`) — กฎ idempotent/ลำดับ/ธง/ล็อกบิล/
 *   checklist POD/เลขไมล์ชุดเดียวกับเว็บและลิงก์ · source `APP` มาจากชนิดผู้เรียก (`stopEventSourceOf`)
 * - batch ≤ 100 รายการ: รายการที่เปลี่ยนสถานะทำใน SAVEPOINT ของตัวเอง (ล้ม = ย้อนเฉพาะรายการนั้น — "ไม่ใช่ transaction เดียว") ·
 *   ไล่ projection ครั้งเดียวต่อเที่ยว (`StopEventBatch`) · ไล่รวมล้ม = ย้อนทั้งชุดแล้วไล่ทีละรายการ · ปัญหาชั่วคราว = ทั้งคำขอล้มให้แอปส่งใหม่
 * - ขอบเขต: เที่ยวที่ตนเป็น/เคยเป็นคนขับ (`DriverScope.requireEventStop`) — ของคนอื่น/บริษัทอื่น = `rejected` `not_found`
 * - คิวออฟไลน์ (DR-22 เตือน ไม่ทิ้ง): เกิน 72 ชม. = รับเก็บ + LATE `QUEUE_EXPIRED` · หลังถูกเปลี่ยนคนขับ = LATE `DRIVER_UNASSIGNED`
 * - geofence: server คำนวณระยะ → `geofence_distance_m` + `geofence_warning` (เตือนไม่บล็อก — นับผลตามปกติ) · ส่งทันทีต้องมีเหตุผล ·
 *   จากคิวไม่บังคับ (เหตุการณ์เกิดไปแล้ว)
 */
@Injectable()
export class DriverSyncService {
  private readonly log = new Logger('DriverSync');
  private cipherInstance?: FieldCipher;
  constructor(
    private readonly db: DbService,
    private readonly scope: DriverScope,
    private readonly events: StopEventsService,
    private readonly pods: PodService,
    private readonly vehicles: VehiclesService,
    private readonly readOnly: ReadOnlyTripGate,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly ops: DriverOpsService,
  ) {}

  private cipher = (): FieldCipher => (this.cipherInstance ??= new FieldCipher());

  /**
   * UAT 13 ธ.ค. 2569: รายการที่ถูกปฏิเสธต้องไล่จาก log ได้ — เฉพาะ ชนิด / รหัส / ช่อง / คนขับ / clientEventId
   * (ไม่มีค่าที่คนขับกรอก ข้อความ error รูป หรือข้อมูลส่วนบุคคล)
   */
  private logRejected(results: DriverSyncResultDto[]): void {
    const driverId = encodeId('driver', this.scope.who().id);
    for (const r of results) {
      if (r.status !== 'rejected') continue;
      const fields = (r.error?.errors ?? [])
        .slice(0, 5)
        .map((x) => `${logToken(x.field)}:${logToken(x.code)}`)
        .join(',');
      this.log.warn(
        `driver event rejected kind=${r.kind} code=${logToken(r.error?.code)} status=${r.error?.status ?? '-'} ` +
          `fields=${fields || '-'} driverId=${driverId} clientEventId=${r.clientEventId ?? '-'}`,
      );
    }
  }

  /** เวอร์ชันแอปของเครื่องนี้ (snapshot ลง event) — header `X-App-Version` ก่อน แล้วค่าที่เครื่องลงทะเบียนไว้ */
  private async appVersion(header: string | undefined): Promise<string | null> {
    const h = header?.trim();
    if (h) return h.slice(0, 40);
    const d = await this.db.tx.driverDevice.findFirst({
      where: { id: this.scope.who().deviceId },
      select: { appVersion: true },
    });
    return d?.appVersion ?? null;
  }

  // ---------------------------------------------------------------------------------------------
  // batch

  async batch(body: DriverSyncBatchDto, appHeader?: string): Promise<DriverSyncBatchResultDto> {
    const started = Date.now();
    const events = body.events ?? [];
    const readings = body.odometerReadings ?? [];
    const total =
      events.length +
      readings.length +
      (body.issues?.length ?? 0) +
      (body.expenses?.length ?? 0) +
      (body.dvirReports?.length ?? 0) +
      (body.dvirOverrides?.length ?? 0) +
      (body.tripResponses?.length ?? 0);
    if (total > DRIVER_SYNC_MAX_ITEMS)
      throw field422(
        'events',
        'too_many_items',
        `at most ${DRIVER_SYNC_MAX_ITEMS} items per request (all arrays together)`,
      );
    const appVersion = await this.appVersion(appHeader);
    const tx = this.db.tx;
    // review P2D-ST2-T04: ทีละรายการกับการอัปโหลดไฟล์ของคนขับคนนี้ (ล็อกแรกของคำขอ — ก่อนล็อกเที่ยว)
    await lockDriverFiles(tx, requestContext.require().tenantId!, this.scope.who().id);
    // checklist POD ของลูกค้า ฯลฯ ไม่เปลี่ยนระหว่าง sync — อ่านครั้งเดียวต่อคำขอ
    requestContext.require().readMemo ??= new Map();
    // ไล่ projection รวมต่อเที่ยว · การไล่รวมล้ม → ย้อนทั้งชุด แล้วไล่ทีละรายการ (ผลเท่ากัน ช้ากว่า)
    let results: DriverSyncResultDto[];
    await tx.$executeRawUnsafe('SAVEPOINT tms_driver_batch');
    try {
      results = await this.runEvents(events, appVersion, true);
      await tx.$executeRawUnsafe('RELEASE SAVEPOINT tms_driver_batch');
    } catch (e) {
      if (!(e instanceof BatchFlushError)) throw e;
      await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT tms_driver_batch');
      await tx.$executeRawUnsafe('RELEASE SAVEPOINT tms_driver_batch');
      results = await this.runEvents(events, appVersion, false);
    }
    for (const [i, raw] of readings.entries())
      results.push(
        await this.item(() =>
          this.parse(DriverOdometerReadingDto, raw, `odometerReadings.${i}`).then((dto) =>
            this.applyOdometer(dto),
          ),
        ).catch((e: unknown) => rejected('odometerReading', raw, e, `odometerReadings.${i}.`)),
      );
    // lane mops (DR-24): รายการหน้างานอื่น — ทีละรายการใน SAVEPOINT (ไม่ใช่ transaction เดียว)
    const opsKinds = [
      ['issue', 'issues', DriverIssueItemDto, (d: never) => this.ops.applyIssue(d), 'issue'],
      [
        'expense',
        'expenses',
        DriverExpenseItemDto,
        (d: never) => this.ops.applyExpense(d),
        'expense',
      ],
      [
        'dvirReport',
        'dvirReports',
        DriverDvirReportDto,
        (d: never) => this.ops.applyDvir(d),
        'dvir',
      ],
      [
        'dvirOverride',
        'dvirOverrides',
        DriverDvirOverrideDto,
        (d: never) => this.ops.applyDvirOverride(d),
        'dvir',
      ],
      [
        'tripResponse',
        'tripResponses',
        DriverTripResponseItemDto,
        (d: never) => this.ops.applyTripResponse(d),
        'tripResponse',
      ],
    ] as const;
    // ตาราง 1.6 read_only: แอปคนขับทำได้แค่ปิดงานที่ออกวิ่งแล้ว + POD — รายการใหม่อื่นไม่รับ
    let readOnly: boolean | null = null;
    for (const [kind, key, cls, apply, extraKey] of opsKinds)
      for (const [i, raw] of (body[key] ?? []).entries())
        results.push(
          await this.item(async () => {
            readOnly ??= await this.readOnly.isReadOnly();
            if (readOnly) throw new ProblemException('driver_tenant_unavailable');
            const dto = await this.parse(cls as new () => object, raw, `${key}.${i}`);
            const out = await (apply as (d: object) => ReturnType<typeof this.ops.applyIssue>)(dto);
            return opsResult(kind, (dto as { clientEventId: string }).clientEventId, out, extraKey);
          }).catch((e: unknown) => rejected(kind, raw, e, `${key}.${i}.`)),
        );
    const ms = Date.now() - started;
    this.logRejected(results);
    await this.count(results, ms);
    await this.audit.record({
      action: 'driver.events_synced',
      entityType: 'driver',
      entityId: this.scope.who().id,
      after: {
        deviceId: encodeId('driverDevice', this.scope.who().deviceId),
        items: results.length,
        ...Object.fromEntries(
          (['applied', 'duplicate', 'conflict', 'rejected'] as const).map((s) => [
            s,
            results.filter((r) => r.status === s).length,
          ]),
        ),
        ms,
      },
    });
    return { results, serverTime: this.clock.now().toISOString() };
  }

  /** รายการ event ของ batch — `deferred` = ไล่ projection รวมต่อเที่ยว (false = ไล่ทีละรายการ — ทางสำรอง) */
  private async runEvents(
    events: unknown[],
    appVersion: string | null,
    deferred: boolean,
  ): Promise<DriverSyncResultDto[]> {
    const tx = this.db.tx;
    const me = this.scope.who().id;
    const stops: StopCache = new Map();
    const sink: PodApplySink = new Map();
    const batch: StopEventBatch | undefined = deferred
      ? { locks: new Map(), dirty: new Set(), billed: new Map(), pods: sink }
      : undefined;
    const gate: FlushGate = { failPending: new Set(), open: new Map() };
    const settle: number[] = [];
    const results: DriverSyncResultDto[] = [];
    // ส่งซ้ำ: อ่าน clientEventId ที่มีอยู่แล้วของทั้งชุดในคำสั่งเดียว (ซ้ำกันเองในชุด = กันที่ insert — skipDuplicates)
    const cids = events.flatMap((raw) => {
      const c =
        raw && typeof raw === 'object' ? (raw as { clientEventId?: unknown }).clientEventId : null;
      return typeof c === 'string' && /^[0-9a-f-]{36}$/i.test(c) ? [c] : [];
    });
    const priors = new Map(
      (cids.length
        ? await tx.stopEvent.findMany({ where: { clientEventId: { in: cids } } })
        : []
      ).map((e) => [e.clientEventId, e]),
    );
    for (const [i, raw] of events.entries()) {
      const prefix = `events.${i}.`;
      // ตรวจรูปแบบ + ส่งซ้ำ + ขอบเขต (อ่านอย่างเดียว) นอก savepoint — ผิด = rejected
      let dto: DriverBatchEventDto;
      let stop: StopInScope;
      try {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw))
          throw field422(`events.${i}`, 'isObject', `events.${i} must be an object`);
        dto = await this.parse(DriverBatchEventDto, raw as Record<string, unknown>, `events.${i}`);
        const stopId = tryDecodeId('tripStop', dto.tripStopId);
        if (!stopId) throw new ProblemException('not_found');
        // ส่งซ้ำ: clientEventId เดิมของคนขับคนนี้ (จุด + ชนิดเดิม) = ผลเดิม ก่อนตรวจขอบเขต (เที่ยวอาจจบ/เปลี่ยนคนขับไปแล้ว)
        const prior = priors.get(dto.clientEventId);
        if (prior) {
          if (prior.driverId !== me || prior.tripStopId !== stopId || prior.type !== dto.type)
            throw new ProblemException('stop_event_duplicate');
          results.push(await this.duplicateOf(prior));
          continue;
        }
        stop = await this.stopInScope(stopId, stops);
      } catch (e) {
        results.push(rejected('event', raw, e, prefix));
        continue;
      }
      if (batch?.dirty.has(stop.tripId) && (await this.mustFlush(stop.tripId, gate, batch))) {
        await this.events.flush(batch, stop.tripId);
        gate.failPending.delete(stop.tripId);
        gate.open.delete(stop.tripId); // ไล่แล้ว จุดที่ถูกข้ามอาจเปลี่ยน → อ่านใหม่
      }
      const run = () =>
        this.applyEvent(stop, dto, { appVersion, strictPod: false, fromQueue: true, batch, sink });
      // ไม่ต้อง savepoint เมื่อรายการไม่มีการเขียนก่อนจุดที่อาจถูกปฏิเสธ: DELAY/NOTE และ event ของ batch ที่เลื่อน projection
      // (ตรวจทั้งหมดก่อน insert · หลัง insert ไม่มี problem — ข้อผิดพลาดฐานข้อมูลทำให้ทั้งคำขอล้มอยู่แล้ว) · ไล่ทีละรายการ = savepoint
      const r = await (isStopInfoType(dto.type) || batch ? run() : this.item(run, batch)).catch(
        (e: unknown) => rejected('event', raw, e, prefix),
      );
      results.push(r);
      if (r.status === 'applied' || r.status === 'conflict') {
        if (!isStopInfoType(dto.type)) settle.push(results.length - 1);
        if (isStopCloseType(dto.type)) {
          gate.open.get(stop.tripId)?.delete(stop.id); // จุดนี้มี event ปิดแล้ว
          if (isFailingClose(dto.type, dto.outcome ?? null)) gate.failPending.add(stop.tripId);
        }
      }
    }
    // ท้ายรายการ event: ไล่ทุกเที่ยวที่ค้าง แล้วอ่านธง/สถานะหลักฐานล่าสุดของรายการ
    if (batch) await this.events.flush(batch);
    await this.settle(results, settle, sink);
    return results;
  }

  /** รายการเดียวใน SAVEPOINT — ล้ม = ย้อนเฉพาะรายการนี้แล้วโยนต่อ (ผู้เรียกแปลงเป็น `rejected`) */
  private async item<T>(fn: () => Promise<T>, batch?: StopEventBatch): Promise<T> {
    const tx = this.db.tx;
    await tx.$executeRawUnsafe('SAVEPOINT tms_driver_sync_item');
    try {
      const r = await fn();
      await tx.$executeRawUnsafe('RELEASE SAVEPOINT tms_driver_sync_item');
      return r;
    } catch (err) {
      await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT tms_driver_sync_item');
      await tx.$executeRawUnsafe('RELEASE SAVEPOINT tms_driver_sync_item');
      // ล็อก/ค่าที่จำไว้หลัง savepoint ถูกย้อน → อ่านใหม่ในรายการถัดไป
      batch?.locks.clear();
      batch?.billed.clear();
      throw err;
    }
  }

  /** จุดในขอบเขตของคนขับ (+ read_only) — จำไว้ต่อคำขอ */
  private async stopInScope(stopId: string, cache: StopCache): Promise<StopInScope> {
    let stop = cache.get(stopId);
    if (!stop) {
      stop = await this.scope.requireEventStop(stopId);
      // ตาราง 1.6 read_only: เฉพาะเที่ยวที่ออกวิ่งก่อนเปลี่ยนสถานะ (สถานะบริษัทอ่านครั้งเดียวต่อคำขอ)
      cache.readOnly ??= await this.readOnly.isReadOnly();
      if (cache.readOnly) await this.readOnly.forStop(stop.id);
      cache.set(stopId, stop);
    }
    return stop;
  }

  /**
   * ต้องไล่ projection ของเที่ยวก่อนรายการถัดไปไหม — ผลของ event ขึ้นกับสถานะเที่ยว (จบแล้ว = LATE) และจุดที่ถูกข้าม:
   * - ปิดไม่สำเร็จที่ยังไม่ไล่ (อาจนัดส่งใหม่ → จุดถูกข้าม/DO เปลี่ยน) = ไล่เสมอ
   * - เที่ยวยังวิ่งอยู่ และ**ทุกจุดที่ยังใช้อยู่มี event ปิดแล้ว** (เงื่อนไขจำเป็นของ "เที่ยวจบ" — event ใดก็อาจทำให้การปิดที่ค้างมีผล
   *   เช่น ถึงจุดที่มาทีหลังทำให้ปิดงานก่อนหน้าไม่ขัดลำดับ) = ไล่ · ยังมีจุดไม่มีการปิด = เที่ยวจบไม่ได้ → ผลไม่ต่างจากไล่ทีละรายการ
   * - เที่ยวจบ/ยกเลิกแล้ว (projection ไม่ไล่ต่อ — DRV-072) = ไม่ต้องไล่
   */
  private async mustFlush(
    tripId: string,
    gate: FlushGate,
    batch: StopEventBatch,
  ): Promise<boolean> {
    if (gate.failPending.has(tripId)) return true;
    const held = batch.locks.get(tripId);
    if (held && !isTripExecutable(held.status)) return false;
    // จุดที่ยังใช้อยู่และยังไม่มี event ปิด — อ่านครั้งเดียวต่อเที่ยว แล้วตัดออกเมื่อรายการในชุดปิดจุดนั้น
    let open = gate.open.get(tripId);
    if (!open) {
      const rows = await this.db.tx.$queryRaw<{ id: string }[]>`
        SELECT s.id::text AS id FROM trip_stop s
         WHERE s.trip_id = ${tripId}::uuid AND s.removed_at IS NULL AND s.status <> 'SKIPPED'
           AND NOT EXISTS (SELECT 1 FROM stop_event e WHERE e.trip_stop_id = s.id
                            AND e.type::text IN ('COMPLETE', 'FAIL', 'LOADED'))`;
      open = new Set(rows.map((r) => r.id));
      gate.open.set(tripId, open);
    }
    return open.size === 0;
  }

  /** ผลของรายการหลังไล่ครบ: ธงล่าสุด → applied / conflict + สถานะหลักฐานส่ง */
  private async settle(
    results: DriverSyncResultDto[],
    idx: number[],
    sink: PodApplySink,
  ): Promise<void> {
    if (!idx.length) return;
    const ids = idx.map((i) => tryDecodeId('event', results[i]!.serverId!)!);
    const rows = await this.db.tx.stopEvent.findMany({ where: { id: { in: ids } } });
    const byId = new Map(rows.map((r) => [r.id, r]));
    idx.forEach((i, k) => {
      const row = byId.get(ids[k]!);
      if (row) results[i] = { ...results[i]!, ...this.eventOutcome(row, sink) };
    });
  }

  /** applied/conflict + ธง + หลักฐานส่งของ event (หลังไล่ projection แล้ว) */
  private eventOutcome(row: StopEvent, sink: PodApplySink): Partial<DriverSyncResultDto> {
    const flags = flagsOf(row);
    const applied = sink.get(row.id);
    return {
      flags,
      // มีผล = ไม่ติดธงที่รอผู้จัดรถ (ธงแจ้ง OUTCOME_MISMATCH ไม่กระทบการนับ)
      status: flags.every((f) => f === 'OUTCOME_MISMATCH') ? 'applied' : 'conflict',
      geofenceWarning: row.geofenceWarning,
      ...(row.podsState ? { podsState: row.podsState as DriverSyncResultDto['podsState'] } : {}),
      ...(applied?.ok
        ? { pods: applied.results.map((x) => podResult(x.deliveryOrderId, x.pod)) }
        : {}),
      ...(applied && !applied.ok && applied.error instanceof ProblemException
        ? { podsError: errorOf(applied.error) }
        : {}),
    };
  }

  /** ส่งซ้ำ = ผลเดิม (ธงปัจจุบัน + หลักฐานส่งปัจจุบันของ DO ใน payload) */
  private async duplicateOf(prior: StopEvent): Promise<DriverSyncResultDto> {
    const doIds = (
      ((prior.payload as { pods?: { deliveryOrderId?: string }[] } | null)?.pods ?? []) as {
        deliveryOrderId?: string;
      }[]
    )
      .map((p) => (p.deliveryOrderId ? tryDecodeId('deliveryOrder', p.deliveryOrderId) : null))
      .filter((x): x is string => !!x);
    const pods: DriverPodResultDto[] = [];
    for (const id of doIds)
      pods.push(podResult(encodeId('deliveryOrder', id), await this.pods.view(id)));
    // หลักฐานบันทึกไม่ได้: ส่งเหตุผลเดิม (audit `pod.app_failed`) เหมือนครั้งแรก
    let podsError: DriverSyncErrorDto | undefined;
    if (prior.podsState === 'FAILED') {
      const a = await this.db.tx.auditLog.findFirst({
        where: { action: 'pod.app_failed', entityType: 'stop_event', entityId: prior.id },
        orderBy: { seq: 'desc' },
        select: { after: true },
      });
      const after = (a?.after ?? {}) as { code?: string; errors?: FieldError[] };
      if (after.code && after.code in PROBLEMS)
        podsError = errorOf(
          new ProblemException(after.code as keyof typeof PROBLEMS, undefined, after.errors ?? []),
        );
    }
    return {
      kind: 'event',
      clientEventId: prior.clientEventId,
      status: 'duplicate',
      serverId: encodeId('event', prior.id),
      flags: flagsOf(prior),
      geofenceDistanceM: prior.geofenceDistanceM?.toNumber() ?? null,
      geofenceWarning: prior.geofenceWarning,
      ...(prior.podsState
        ? { podsState: prior.podsState as DriverSyncResultDto['podsState'] }
        : {}),
      ...(pods.length ? { pods } : {}),
      ...(podsError ? { podsError } : {}),
    };
  }

  /** ตรวจรายการแยกตัว (รูปแบบเดียวกับ ValidationPipe — field แปลกปลอม = 422) · ชื่อช่องอ้างตามตำแหน่งใน body */
  private async parse<T extends object>(
    cls: new () => T,
    raw: unknown,
    prefix: string,
  ): Promise<T> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      throw field422(prefix, 'isObject', `${prefix} must be an object`);
    const dto = plainToInstance(cls, raw as Record<string, unknown>, {
      enableImplicitConversion: false,
    });
    const errs = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });
    if (errs.length)
      throw new ProblemException(
        'validation_failed',
        undefined,
        flattenValidationErrors(errs).map((f) => ({ ...f, field: `${prefix}.${f.field}` })),
      );
    return dto;
  }

  /** ตัวนับต่อบริษัท × วัน (เกณฑ์ (ข) — DR-26) · upsert แบบบวกค่า (คำขอพร้อมกันไม่ทับกัน) */
  private async count(results: DriverSyncResultDto[], ms: number): Promise<void> {
    const n = (s: string) => results.filter((r) => r.status === s).length;
    const tenantId = requestContext.require().tenantId!;
    const day = bangkokToday(this.clock.now());
    await this.db.tx.$executeRaw`
      INSERT INTO driver_sync_stat (id, tenant_id, day, batches, applied, duplicate, conflict, rejected, total_ms, max_ms, updated_at)
      VALUES (gen_random_uuid(), ${tenantId}::uuid, ${day}::date, 1, ${n('applied')}, ${n('duplicate')},
              ${n('conflict')}, ${n('rejected')}, ${ms}, ${ms}, now())
      ON CONFLICT (tenant_id, day) DO UPDATE SET
        batches = driver_sync_stat.batches + 1,
        applied = driver_sync_stat.applied + EXCLUDED.applied,
        duplicate = driver_sync_stat.duplicate + EXCLUDED.duplicate,
        conflict = driver_sync_stat.conflict + EXCLUDED.conflict,
        rejected = driver_sync_stat.rejected + EXCLUDED.rejected,
        total_ms = driver_sync_stat.total_ms + EXCLUDED.total_ms,
        max_ms = GREATEST(driver_sync_stat.max_ms, EXCLUDED.max_ms),
        updated_at = now()`;
  }

  // ---------------------------------------------------------------------------------------------
  // event เดียว (`/driver/stops/{id}/events`, `/driver/stops/{id}/pod`) — ผิด = problem ตามปกติ (ไม่ใช่ 207)

  async single(
    stopId: string,
    dto: DriverStopEventDto,
    opts: { appHeader?: string; pod: boolean },
  ): Promise<DriverSyncResultDto> {
    if (opts.pod) {
      if (dto.type !== 'COMPLETE' && dto.type !== 'FAIL')
        throw field422(
          'type',
          'not_applicable',
          'proof of delivery closes a stop with COMPLETE or FAIL',
        );
      if (!dto.pods?.length)
        throw field422('pods', 'required', 'at least one delivery order proof is required');
    }
    try {
      const tx = this.db.tx;
      await lockDriverFiles(tx, requestContext.require().tenantId!, this.scope.who().id);
      const prior = await tx.stopEvent.findUnique({
        where: {
          tenantId_clientEventId: {
            tenantId: requestContext.require().tenantId!,
            clientEventId: dto.clientEventId,
          },
        },
      });
      if (prior) {
        if (
          prior.driverId !== this.scope.who().id ||
          prior.tripStopId !== stopId ||
          prior.type !== dto.type
        )
          throw new ProblemException('stop_event_duplicate');
        return await this.duplicateOf(prior);
      }
      const stop = await this.stopInScope(stopId, new Map() as StopCache);
      return await this.applyEvent(stop, dto, {
        appVersion: await this.appVersion(opts.appHeader),
        strictPod: opts.pod,
        fromQueue: false,
        sink: new Map(),
      });
    } catch (e) {
      throw toDriverProblem(e); // read_only ฯลฯ → `driver_tenant_unavailable` (ไม่บอกสถานะบริษัท)
    }
  }

  // ---------------------------------------------------------------------------------------------
  // event

  private async applyEvent(
    stop: StopInScope,
    dto: DriverStopEventDto,
    opts: {
      appVersion: string | null;
      strictPod: boolean;
      /** จากคิว (batch) — นอกรัศมีไม่บังคับเหตุผล (เหตุการณ์เกิดไปแล้ว) */
      fromQueue: boolean;
      batch?: StopEventBatch;
      sink: PodApplySink;
    },
  ): Promise<DriverSyncResultDto> {
    const tx = this.db.tx;
    const me = this.scope.who();
    const info = isStopInfoType(dto.type);
    if (dto.pods?.length && (info || !(dto.type === 'COMPLETE' || dto.type === 'FAIL')))
      throw field422('pods', 'not_applicable', 'pods are accepted only with COMPLETE or FAIL');
    if (dto.pods?.length && stop.type !== 'DELIVERY')
      throw field422('pods', 'not_applicable', 'pods are accepted only at delivery stops');
    if (dto.payload?.etaMinutes != null && dto.type !== 'DELAY')
      throw field422('payload.etaMinutes', 'not_applicable', 'etaMinutes is only for DELAY');
    if (dto.payload?.marker != null && dto.type !== 'NOTE')
      throw field422('payload.marker', 'not_applicable', 'marker is only for NOTE');
    // P2D-ST4-T02/T04 (docs/01 §3.9): LOADED → {lines[], photoDocumentIds[]} · FAIL → photoDocumentIds[]
    if (dto.payload?.lines?.length && dto.type !== 'LOADED')
      throw field422('payload.lines', 'not_applicable', 'lines are only for LOADED');
    if (dto.payload?.photoDocumentIds?.length && dto.type !== 'LOADED' && dto.type !== 'FAIL')
      throw field422(
        'payload.photoDocumentIds',
        'not_applicable',
        'photoDocumentIds are only for LOADED or FAIL',
      );
    const loadedLines = await this.checkLoadedLines(stop.id, dto.payload?.lines ?? []);
    const eventPhotos = await this.checkEventPhotos(dto.payload?.photoDocumentIds ?? []);

    // geofence: ระยะจากพิกัดสถานที่ (เมตร, ทศนิยม 1) — ไม่มีพิกัดเครื่อง/สถานที่ = ไม่ตรวจ
    const site = stop.site;
    const distance =
      dto.lat != null && dto.lng != null && site.lat !== null && site.lng !== null
        ? Math.round(
            haversineKm(
              { lat: dto.lat, lng: dto.lng },
              { lat: site.lat.toNumber(), lng: site.lng.toNumber() },
            ) * 10_000,
          ) / 10
        : null;
    const outside =
      !info && isOutsideGeofence(dto.type as StopEventType, distance, site.geofenceRadiusM);
    const app: DriverEventMeta = {
      driverId: me.id,
      deviceId: me.deviceId,
      appVersion: opts.appVersion,
      deviceClockOffsetMs: dto.deviceClockOffsetMs ?? null,
      geofenceDistanceM: distance,
      outsideGeofence: outside,
      requireGeofenceReason: !opts.fromQueue,
      attachmentsPending: 0, // นับจากไฟล์ที่อ้างด้านล่าง (P2D-ST2-T04)
      withPods: !!dto.pods?.length,
    };

    // มาช้าที่รู้จากฝั่งแอป: หลังถูกเปลี่ยนคนขับ (DRIVER_UNASSIGNED) / ค้างคิวเกิน 72 ชม. (QUEUE_EXPIRED — DR-22 เตือน ไม่ทิ้ง)
    const eff = this.scope.effectiveTime(dto.occurredAt, dto.deviceClockOffsetMs);
    const lateReason: StopEventLateReason | undefined =
      // เวลาเครื่องเดิมหรือเวลาที่หัก offset แล้ว อย่างใดอย่างหนึ่งเลยเวลาที่ถูกเปลี่ยน = มาช้า (ระวังไว้ก่อน — offset ปลอมได้)
      stop.unassignedAt &&
      Math.max(eff.at, new Date(dto.occurredAt).getTime()) > stop.unassignedAt.getTime()
        ? 'DRIVER_UNASSIGNED'
        : this.scope.isQueueExpired(eff.at)
          ? 'QUEUE_EXPIRED'
          : undefined;

    // DO + ไฟล์ของหลักฐานต้องอยู่ที่จุดนี้/บริษัทนี้ (ไม่บอกใบ้ — not_found)
    // P2D-ST2-T04 ไฟล์ต้องเป็นของคนขับคนนี้ · ไฟล์ที่ยังไม่มา = `attachments_pending` (server นับเอง — docs/01 §3.9)
    app.attachmentsPending = await this.checkPods(
      stop.id,
      stop.tripId,
      dto.pods ?? [],
      dto.clientEventId,
    );
    const reasonCodeId = dto.reasonCodeId ? tryDecodeId('reasonCode', dto.reasonCodeId) : null;
    if (dto.reasonCodeId && !reasonCodeId)
      throw field422('reasonCodeId', 'not_found', 'reason not found');

    const input = {
      clientEventId: dto.clientEventId,
      occurredAt: dto.occurredAt,
      outcome: dto.outcome ?? null,
      lat: dto.lat ?? null,
      lng: dto.lng ?? null,
      accuracyM: dto.accuracyM ?? null,
      reasonCodeId,
      note: dto.note ?? null,
      app,
      lateReason,
      forceClockSkew: eff.distrustClock,
      extra: {
        ...(dto.payload?.etaMinutes != null ? { etaMinutes: dto.payload.etaMinutes } : {}),
        ...(dto.payload?.marker ? { marker: dto.payload.marker } : {}),
        ...(loadedLines.length ? { lines: loadedLines } : {}),
        ...(eventPhotos.length ? { photoDocumentIds: eventPhotos } : {}),
        ...(dto.pods?.length ? { pods: dto.pods.map((p) => podEvidence(p, this.cipher)) } : {}),
      },
    };
    const recOpts = { batch: opts.batch, replayChecked: true, pods: opts.sink };
    let out;
    try {
      out = info
        ? await this.events.recordInfo(stop.id, dto.type as 'DELAY' | 'NOTE', input, tx, recOpts)
        : await this.events.record(stop.id, dto.type as StopEventType, input, tx, recOpts);
    } catch (e) {
      // clientEventId ชนกับ event อื่น → 409 โดยไม่ส่ง id ของ event นั้น (อาจเป็นของคนขับ/เที่ยวอื่น)
      if (e instanceof ProblemException && e.code === 'stop_event_duplicate')
        throw new ProblemException('stop_event_duplicate');
      throw e;
    }
    if (out.replayed) return this.duplicateOf(out.event);
    const result: DriverSyncResultDto = {
      kind: 'event',
      clientEventId: dto.clientEventId,
      serverId: encodeId('event', out.event.id),
      geofenceDistanceM: distance,
      status: 'applied',
      ...this.eventOutcome(out.event, opts.sink),
      // DELAY/NOTE: ธง LATE เป็นประวัติ ไม่มีอะไรรอผู้จัดรถ → applied เสมอ
      ...(info ? { status: 'applied' as const } : {}),
    };
    // batch: ผลจริงอ่านหลังไล่ projection ครบ (`settle`)
    if (opts.batch || !opts.strictPod) return result;
    // `/pod`: หลักฐานต้องบันทึกได้และครบ checklist (ไฟล์ค้าง = ยอมให้ไม่ครบ) — ไม่ผ่าน = ยกเลิกทั้งคำขอ (รวม event)
    const applied = opts.sink.get(out.event.id);
    if (applied && !applied.ok) throw applied.error;
    // ไฟล์ที่อ้างแต่ยังไม่มา (server นับ — ค่าจากแอปไม่ใช้) = ยอมให้ไม่ครบ (docs/01 §5.5 `attachmentsPending > 0` → PARTIAL)
    if (applied?.ok && app.attachmentsPending === 0) {
      const missing = applied.results.flatMap((x, i) => x.pod.missing.map((m) => ({ i, m })));
      if (missing.length)
        throw new ProblemException(
          'pod_incomplete',
          undefined,
          missing.map(({ i, m }) => ({
            field: `pods.${i}`,
            code: m.code,
            message: `${m.type} ${m.key} is ${m.code}`,
          })),
          { missing: missing.map((x) => x.m) },
        );
    }
    return result;
  }

  /**
   * P2D-ST4-T02 จำนวนที่ขึ้นรถจริง: บรรทัดต้องเป็นของ DO ที่รับที่จุดนี้ (ไม่ใช่ = `not_found` ไม่บอกใบ้) และไม่ซ้ำ
   * — เก็บใน payload ของ event เท่านั้น (ไม่แก้จำนวนแผน/ส่งจริงของ DO — ผลต่างให้ผู้จัดรถเห็นใน timeline)
   */
  private async checkLoadedLines(
    stopId: string,
    lines: readonly { doLineId: string; qtyLoaded: string }[],
  ): Promise<{ doLineId: string; qtyLoaded: string }[]> {
    if (!lines.length) return [];
    const ids = lines.map((l) => tryDecodeId('deliveryOrderLine', l.doLineId));
    if (new Set(lines.map((l) => l.doLineId)).size !== lines.length)
      throw field422('payload.lines', 'duplicate', 'doLineId must be unique');
    const found = await this.db.tx.deliveryOrderLine.findMany({
      where: {
        id: { in: ids.filter((x): x is string => !!x) },
        deliveryOrder: { pickupTripStopId: stopId, status: { not: 'CANCELLED' } },
      },
      select: { id: true },
    });
    const ok = new Set(found.map((f) => f.id));
    ids.forEach((id, i) => {
      if (!id || !ok.has(id))
        throw field422(`payload.lines.${i}.doLineId`, 'not_found', 'line not found at this stop');
    });
    return lines.map((l) => ({ doLineId: l.doLineId, qtyLoaded: l.qtyLoaded }));
  }

  /** P2D-ST4-T02/T04 รูปของ LOADED/FAIL: `doc_…` ต้องเป็นไฟล์ของคนขับคนนี้ · UUID = ไฟล์ที่จะตามมา (ตรวจเจ้าของตอนจอง) */
  private async checkEventPhotos(refs: readonly string[]): Promise<string[]> {
    if (!refs.length) return [];
    if (new Set(refs).size !== refs.length)
      throw field422('payload.photoDocumentIds', 'duplicate', 'photoDocumentIds must be unique');
    const docs = await loadRefDocs(this.db.tx, refs);
    const actor = driverActor(this.scope.who().id);
    refs.forEach((ref, i) => {
      const d = docs.get(ref);
      if (d && d.createdBy !== actor)
        throw field422(`payload.photoDocumentIds.${i}`, 'not_found', 'document not found');
      if (!d && ref.startsWith('doc_'))
        throw field422(`payload.photoDocumentIds.${i}`, 'not_found', 'document not found');
    });
    return [...refs];
  }

  /**
   * หลักฐานในคำขอ: DO ต้องส่งที่จุดนี้ ไม่ซ้ำกัน · ไฟล์ที่อ้าง (สถานะ/ชนิดตรวจตอนบันทึกจริงที่ `PodService`)
   * — ตรวจตั้งแต่รับ แม้การปิดงานยังไม่มีผล (หลักฐานรอใน payload)
   * P2D-ST2-T04: ไฟล์ต้องเป็นของคนขับคนนี้ (จองด้วย token ของตน) และไม่ใช่หลักฐานของ event อื่น — ไม่ใช่ = `not_found` (ไม่บอกใบ้)
   * · อ้างด้วย clientDocumentId ที่ยังไม่มีแถว = ไฟล์ตามมาทีหลัง · คืนจำนวนไฟล์ที่ยังไม่มา
   */
  private async checkPods(
    stopId: string,
    tripId: string,
    pods: DriverPodDto[],
    clientEventId: string,
  ): Promise<number> {
    if (!pods.length) return 0;
    const tx = this.db.tx;
    const ids = pods.map((p) => tryDecodeId('deliveryOrder', p.deliveryOrderId));
    const found = await tx.deliveryOrder.findMany({
      where: { id: { in: ids.filter((x): x is string => !!x) }, tripId, tripStopId: stopId },
      select: { id: true },
    });
    const ok = new Set(found.map((d) => d.id));
    const errors: FieldError[] = [];
    const seen = new Set<string>();
    ids.forEach((id, i) => {
      const field = `pods.${i}.deliveryOrderId`;
      if (!id || !ok.has(id))
        errors.push({
          field,
          code: 'not_found',
          message: 'delivery order is not delivered at this stop',
        });
      else if (seen.has(id))
        errors.push({ field, code: 'duplicate', message: 'the same delivery order is sent twice' });
      if (id) seen.add(id);
    });
    const refs = podFileRefs(pods);
    let pending = 0;
    if (refs.length) {
      const me = driverActor(this.scope.who().id);
      const docs = await loadRefDocs(
        tx,
        refs.map((r) => r.ref),
      );
      // ไฟล์เดียวใช้ร่วมได้ระหว่าง DO ของ event (จุด) เดียวกัน — หลักฐานชุดเดียวต่อจุด (spec/12 §3 P2D-ST4-T03 · DRV-160)
      // ซ้ำภายในหลักฐานของ DO เดียวกัน = ผิด · ไฟล์ของ event อื่น/คนขับอื่น = `not_found` ตามเดิม
      const used = new Set<string>();
      const waiting = new Set<string>();
      for (const r of refs) {
        const d = docs.get(r.ref);
        const key = d?.id ?? r.ref.toLowerCase();
        const foreign =
          !!d &&
          (d.createdBy !== me || (docEventOf(d) !== null && docEventOf(d) !== clientEventId));
        if ((!d && !CLIENT_DOC_REF.test(r.ref)) || foreign)
          errors.push({ field: r.field, code: 'not_found', message: 'document not found' });
        else if (used.has(`${r.pod}:${key}`))
          errors.push({
            field: r.field,
            code: 'duplicate',
            message: 'the same document is used more than once',
          });
        else if (isPendingRef(r.ref, d)) waiting.add(key);
        used.add(`${r.pod}:${key}`);
      }
      pending = waiting.size;
    }
    if (errors.length) throw new ProblemException('validation_failed', undefined, errors);
    return pending;
  }

  // ---------------------------------------------------------------------------------------------
  // เลขไมล์ปิดเที่ยว (M16 — DR-16 / DR-25)

  private async applyOdometer(dto: DriverOdometerReadingDto): Promise<DriverSyncResultDto> {
    const tx = this.db.tx;
    const tripId = tryDecodeId('trip', dto.tripId);
    if (!tripId) throw new ProblemException('not_found');
    const trip = await this.scope.requireEventTrip(tripId);
    const vehicleId = tryDecodeId('vehicle', dto.vehicleId);
    if (!vehicleId || vehicleId !== trip.vehicleId)
      throw field422('vehicleId', 'invalid_reference', 'vehicle is not the vehicle of this trip');
    // ล็อกรถก่อนตรวจซ้ำ — คำขอพร้อมกันของ clientEventId เดียวกันเห็นแถวที่ commit แล้ว
    await lockKey(tx, `vehicle.odometer:${vehicleId}`);
    const prior = await tx.vehicleOdometerReading.findFirst({
      where: { clientEventId: dto.clientEventId },
      select: { id: true, vehicleId: true, tripId: true },
    });
    const base = { kind: 'odometerReading' as const, clientEventId: dto.clientEventId };
    if (prior) {
      if (prior.vehicleId === vehicleId && prior.tripId === trip.id)
        return { ...base, status: 'duplicate', serverId: encodeId('odometerReading', prior.id) };
      throw new ProblemException('stop_event_duplicate');
    }
    if (!ODOMETER_TRIP_STATUSES.has(trip.status))
      throw new ProblemException('trip_not_in_progress', undefined, undefined, {
        tripStatus: trip.status,
      });
    await this.readOnly.assertTrip(requestContext.require().tenantId!, trip.id);
    let photo: string | null = null;
    if (dto.photoDocumentId) {
      photo = tryDecodeId('document', dto.photoDocumentId);
      const doc = photo
        ? await tx.storedDocument.findFirst({
            where: { id: photo },
            select: { kind: true, mimeType: true, createdBy: true },
          })
        : null;
      // P2D-ST2-T04 รูปต้องเป็นของคนขับคนนี้
      if (!doc || doc.createdBy !== driverActor(this.scope.who().id))
        throw field422('photoDocumentId', 'not_found', 'document not found');
      if (!ODOMETER_PHOTO_KINDS.includes(doc.kind) || !IMAGE_MIME.includes(doc.mimeType))
        throw field422('photoDocumentId', 'invalid_kind', 'document must be an odometer photo');
    }
    // DR-22: ค้างในคิวเกิน 72 ชม. → เก็บไว้รอผู้จัดรถยืนยัน (ไม่ตั้งเป็นเลขไมล์ปัจจุบันของรถ / ไม่ตรวจลำดับกับค่าอื่น)
    const expired = this.scope.isQueueExpired(new Date(dto.occurredAt).getTime());
    const r = await this.vehicles.recordTripReading(vehicleId, {
      readingKm: dto.readingKm,
      readAt: new Date(dto.occurredAt),
      tripId: trip.id,
      clientEventId: dto.clientEventId,
      photoDocumentId: photo,
      pendingReview: expired,
    });
    return {
      ...base,
      status: expired ? 'conflict' : 'applied',
      serverId: encodeId('odometerReading', r.reading.id),
      ...(expired ? { flags: ['LATE'] } : {}),
    };
  }
}

/** ผลต่อรายการของ issue/expense/dvir/tripResponse (ไม่มีราคา) */
function opsResult(
  kind: DriverSyncResultDto['kind'],
  clientEventId: string,
  out: { created: boolean; serverId: string; extra: object },
  extraKey: 'issue' | 'expense' | 'dvir' | 'tripResponse',
): DriverSyncResultDto {
  const x = out.extra as Record<string, unknown>;
  const extra =
    extraKey === 'issue'
      ? { issue: { issueNo: x.issueNo, workOrderNo: x.workOrderNo, incidentNo: x.incidentNo } }
      : extraKey === 'expense'
        ? { expense: { logNo: x.logNo, status: x.status } }
        : extraKey === 'dvir'
          ? {
              dvir: {
                result: x.result,
                criticalDefectCount: x.criticalDefectCount,
                workOrderNo: x.workOrderNo,
                overridden: x.overridden,
              },
            }
          : { tripResponse: { response: x.response } };
  return {
    kind,
    clientEventId,
    status: out.created ? 'applied' : 'duplicate',
    serverId: out.serverId,
    ...(extra as Partial<DriverSyncResultDto>),
  };
}

/** สภาพที่ใช้ตัดสินว่าต้องไล่ projection ก่อนรายการถัดไป (ต่อเที่ยว) */
interface FlushGate {
  failPending: Set<string>;
  /** จุดที่ยังใช้อยู่และยังไม่มี event ปิด ต่อเที่ยว (ไม่มี = ต้องอ่าน) */
  open: Map<string, Set<string>>;
}

type StopInScope = Awaited<ReturnType<DriverScope['requireEventStop']>>;
/** จุดที่ตรวจแล้วในคำขอนี้ + สถานะ read_only ของบริษัท (อ่านครั้งเดียว) */
type StopCache = Map<string, StopInScope> & { readOnly?: boolean };

function podResult(deliveryOrderId: string, v: DeliveryOrderPodDto): DriverPodResultDto {
  return {
    deliveryOrderId,
    doStatus: v.doStatus,
    podStatus: v.podStatus,
    missing: v.missing,
  };
}
