import { Injectable } from '@nestjs/common';
import {
  isOutsideGeofence,
  isStopCloseType,
  isTripExecutable,
  isStopInfoType,
  type PodMissing,
  type StopEventType,
} from '@tms/domain';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AuditService } from '../../audit/audit.service';
import { Clock } from '../../common/clock';
import { encodeId, tryDecodeId } from '../../common/ids';
import { PROBLEMS, ProblemException, type FieldError } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { flattenValidationErrors } from '../../common/validation';
import { DbService } from '../../db/db.service';
import { haversineKm } from '../geo/geo-provider';
import { lockKey } from '../master/master-kit';
import type { DeliveryOrderPodDto, SubmitPodDto } from '../pod/pod.dto';
import { PodService } from '../pod/pod.service';
import {
  flagsOf,
  StopEventsService,
  type DriverEventMeta,
  type StopEventBatch,
} from '../stops/stop-events.service';
import { ReadOnlyTripGate } from '../tenants/read-only-gate';
import { bangkokToday } from '../vehicle-documents/expiry';
import { VehiclesService } from '../vehicles/vehicles.service';
import { DriverScope } from './driver-scope';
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

/** DTO ผลต่อรายการจาก problem (ไม่มีราคา/ข้อมูลภายใน) */
function errorOf(e: ProblemException): DriverSyncErrorDto {
  const missing = e.extra?.missing;
  return {
    code: e.code,
    status: PROBLEMS[e.code].status,
    title: PROBLEMS[e.code].th,
    ...(e.errors?.length ? { errors: e.errors } : {}),
    ...(Array.isArray(missing) ? { missing: missing as PodMissing[] } : {}),
  };
}

/** ผล `rejected` จาก error — problem ชั่วคราว/ข้อผิดพลาดที่ไม่ใช่ problem = โยนต่อ (ทั้งคำขอล้ม แอปส่งใหม่) */
function rejected(
  kind: DriverSyncResultDto['kind'],
  raw: Record<string, unknown>,
  err: unknown,
): DriverSyncResultDto {
  const e = toDriverProblem(err); // read_only ฯลฯ → `driver_tenant_unavailable` (ไม่บอกสถานะบริษัท)
  if (!(e instanceof ProblemException) || RETRYABLE.has(e.code)) throw e;
  const cid = typeof raw.clientEventId === 'string' ? raw.clientEventId : null;
  return {
    kind,
    clientEventId: cid && /^[0-9a-f-]{36}$/i.test(cid) ? cid : null,
    status: 'rejected',
    serverId: null,
    error: errorOf(e),
  };
}

/** ปิดจุดแบบไม่สำเร็จ (อาจนัดส่งใหม่อัตโนมัติ → DO/จุดเปลี่ยน) */
const isFailingClose = (type: string, outcome: string | null) =>
  type === 'FAIL' ||
  (type === 'COMPLETE' && (outcome === 'FAILED' || outcome === 'UNDELIVERED_RETAIN'));

/** หลักฐานที่เก็บลง `stop_event.payload.pods` — ไม่เก็บ PIN ดิบ (เข้ารหัสเฉพาะใน `delivery_order_pod`) */
function podEvidence(p: DriverPodDto): Record<string, unknown> {
  const { pin, ...rest } = p;
  return { ...rest, ...(pin ? { pinProvided: true } : {}) };
}

/**
 * P2D-ST2-T03 sync ของแอปคนขับ (docs/01 §5.5 · docs/04 E1 "Idempotent server", E2.2 Offline-first, E2 Geofence)
 *
 * - **เรียก domain service เดิม** (`StopEventsService.record` / `PodService.submit` / `VehiclesService`) — กฎ idempotent/ลำดับ/ธง/ล็อกบิล/
 *   checklist POD/เลขไมล์ชุดเดียวกับเว็บและลิงก์ · source `APP` มาจากชนิดผู้เรียก (`stopEventSourceOf`)
 * - batch ≤ 100 รายการ: แต่ละรายการทำใน SAVEPOINT ของตัวเอง (ล้ม = ย้อนเฉพาะรายการนั้น ไม่กระทบรายการอื่น — "ไม่ใช่ transaction เดียว")
 *   [DECISION — lead 30 พ.ย. 2569, ย้อนได้] ปัญหาชั่วคราว (ชนกันพร้อมกัน ฯลฯ) = ทั้งคำขอล้ม → แอปส่งใหม่ (ทุกรายการ idempotent)
 * - ขอบเขต: เฉพาะเที่ยวของคนขับ ±1 วัน (`DriverScope`) — ของคนอื่น/บริษัทอื่น = `rejected` `not_found`
 * - geofence: server คำนวณระยะจากพิกัดสถานที่ → `geofence_distance_m` · เกินรัศมี (ถึง/ขึ้นของ/ปิดงาน/ไม่สำเร็จ) ต้องมีเหตุผล (เตือนไม่บล็อก)
 */
@Injectable()
export class DriverSyncService {
  constructor(
    private readonly db: DbService,
    private readonly scope: DriverScope,
    private readonly events: StopEventsService,
    private readonly pods: PodService,
    private readonly vehicles: VehiclesService,
    private readonly readOnly: ReadOnlyTripGate,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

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
    if (events.length + readings.length > DRIVER_SYNC_MAX_ITEMS)
      throw field422(
        'events',
        'too_many_items',
        `at most ${DRIVER_SYNC_MAX_ITEMS} items per request (events + odometerReadings)`,
      );
    const appVersion = await this.appVersion(appHeader);
    // จุดที่ตรวจขอบเขต + read_only แล้วในคำขอนี้ (batch ส่ง event ของจุดเดิมหลายรายการ — ไม่ query ซ้ำ)
    const stops: StopCache = new Map();
    // ไล่ projection ครั้งเดียวต่อเที่ยว (StopEventBatch) — flush ก่อนรายการที่ผลขึ้นกับสถานะที่ไล่แล้ว และท้าย batch
    const batch: StopEventBatch = { locks: new Map(), dirty: new Set() };
    const gate: FlushGate = { failPending: new Set(), allClosed: new Map() };
    const deferred: number[] = [];
    const results: DriverSyncResultDto[] = [];
    for (const [i, raw] of events.entries()) {
      // ตรวจรูปแบบ + ขอบเขต (อ่านอย่างเดียว) นอก savepoint — ผิด = rejected
      let dto: DriverBatchEventDto;
      let stop: StopInScope;
      try {
        dto = await this.parse(DriverBatchEventDto, raw, `events.${i}`);
        const stopId = tryDecodeId('tripStop', dto.tripStopId);
        if (!stopId) throw new ProblemException('not_found');
        stop = await this.stopInScope(stopId, stops);
      } catch (e) {
        results.push(rejected('event', raw, e));
        continue;
      }
      const withPod = !!dto.pods?.length;
      if (
        batch.dirty.has(stop.tripId) &&
        (withPod || (await this.mustFlush(stop.tripId, gate, batch)))
      ) {
        await this.events.flush(batch, stop.tripId);
        gate.failPending.delete(stop.tripId);
      }
      const r = await this.item(
        'event',
        raw,
        i,
        () =>
          this.applyEvent(stop.id, dto, {
            appVersion,
            strictPod: false,
            stops,
            // รายการที่มีหลักฐานส่ง: ต้องรู้ผลการปิดงานทันที (DO ส่งแล้ว) → ไล่ projection ตามปกติ
            batch: withPod ? undefined : batch,
          }),
        batch,
      );
      results.push(r);
      if (!withPod && (r.status === 'applied' || r.status === 'conflict')) {
        deferred.push(results.length - 1);
        if (isStopCloseType(dto.type)) {
          gate.allClosed.delete(stop.tripId); // จุดที่ยังไม่มีการปิดลดลง → ตรวจใหม่
          if (isFailingClose(dto.type, dto.outcome ?? null)) gate.failPending.add(stop.tripId);
        }
      }
    }
    // ท้ายรายการ event: ไล่ทุกเที่ยวที่ค้าง แล้วอ่านธงล่าสุดของรายการที่เลื่อนไว้ (ธงจาก projection เช่น จุดรับยังไม่ปิด)
    await this.events.flush(batch);
    await this.settleDeferred(results, deferred);
    for (const [i, raw] of readings.entries())
      results.push(
        await this.item('odometerReading', raw, i + events.length, async () => {
          const dto = await this.parse(DriverOdometerReadingDto, raw, `odometerReadings.${i}`);
          return this.applyOdometer(dto);
        }),
      );
    const ms = Date.now() - started;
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

  /** รายการเดียวใน SAVEPOINT — problem ที่ไม่ใช่ปัญหาชั่วคราว = `rejected` (ย้อนเฉพาะรายการนี้) */
  private async item(
    kind: DriverSyncResultDto['kind'],
    raw: Record<string, unknown>,
    i: number,
    fn: () => Promise<DriverSyncResultDto>,
    batch?: StopEventBatch,
  ): Promise<DriverSyncResultDto> {
    const tx = this.db.tx;
    const sp = `tms_driver_sync_${i}`;
    await tx.$executeRawUnsafe(`SAVEPOINT ${sp}`);
    try {
      const r = await fn();
      await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${sp}`);
      return r;
    } catch (err) {
      await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${sp}`);
      await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${sp}`);
      // ล็อกที่ได้หลัง savepoint ถูกปล่อยพร้อมการย้อน → ล็อกใหม่ในรายการถัดไป
      batch?.locks.clear();
      return rejected(kind, raw, err);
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
    let all = gate.allClosed.get(tripId);
    if (all === undefined) {
      const [r] = await this.db.tx.$queryRaw<{ open: number }[]>`
        SELECT count(*)::int AS open FROM trip_stop s
         WHERE s.trip_id = ${tripId}::uuid AND s.removed_at IS NULL AND s.status <> 'SKIPPED'
           AND NOT EXISTS (SELECT 1 FROM stop_event e WHERE e.trip_stop_id = s.id
                            AND e.type::text IN ('COMPLETE', 'FAIL', 'LOADED'))`;
      all = (r?.open ?? 1) === 0;
      gate.allClosed.set(tripId, all);
    }
    return all;
  }

  /** ผลของรายการที่เลื่อน projection: อ่านธงล่าสุดหลัง flush → applied / conflict */
  private async settleDeferred(results: DriverSyncResultDto[], idx: number[]): Promise<void> {
    if (!idx.length) return;
    const ids = idx.map((i) => tryDecodeId('event', results[i]!.serverId!)!);
    const rows = await this.db.tx.stopEvent.findMany({ where: { id: { in: ids } } });
    const byId = new Map(rows.map((r) => [r.id, r]));
    idx.forEach((i, k) => {
      const row = byId.get(ids[k]!);
      if (!row) return;
      const flags = flagsOf(row);
      results[i] = {
        ...results[i]!,
        flags,
        status: flags.every((f) => f === 'OUTCOME_MISMATCH') ? 'applied' : 'conflict',
      };
    });
  }

  /** ตรวจรายการแยกตัว (รูปแบบเดียวกับ ValidationPipe — field แปลกปลอม = 422) · ชื่อช่องอ้างตามตำแหน่งใน body */
  private async parse<T extends object>(
    cls: new () => T,
    raw: Record<string, unknown>,
    prefix: string,
  ): Promise<T> {
    const dto = plainToInstance(cls, raw, { enableImplicitConversion: false });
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
    return this.applyEvent(stopId, dto, {
      appVersion: await this.appVersion(opts.appHeader),
      strictPod: opts.pod,
    }).catch((e: unknown) => {
      throw toDriverProblem(e); // read_only ฯลฯ → `driver_tenant_unavailable` (ไม่บอกสถานะบริษัท)
    });
  }

  // ---------------------------------------------------------------------------------------------
  // event

  private async applyEvent(
    stopId: string,
    dto: DriverStopEventDto,
    opts: {
      appVersion: string | null;
      strictPod: boolean;
      stops?: StopCache;
      batch?: StopEventBatch;
    },
  ): Promise<DriverSyncResultDto> {
    const tx = this.db.tx;
    const me = this.scope.who();
    const stop = await this.stopInScope(stopId, opts.stops ?? (new Map() as StopCache));
    // DR-22 คิวออฟไลน์ 72 ชม.: เก่าเกิน = `driver_event_expired` (ส่งซ้ำของรายการที่รับไปแล้ว = ผลเดิม ไม่ตรวจช่วงเวลา)
    const prior = await tx.stopEvent.findUnique({
      where: {
        tenantId_clientEventId: {
          tenantId: requestContext.require().tenantId!,
          clientEventId: dto.clientEventId,
        },
      },
      select: { id: true },
    });
    if (!prior) this.scope.assertInQueueWindow(dto.occurredAt, dto.deviceClockOffsetMs);

    const info = isStopInfoType(dto.type);
    if (dto.pods?.length && (info || !(dto.type === 'COMPLETE' || dto.type === 'FAIL')))
      throw field422('pods', 'not_applicable', 'pods are accepted only with COMPLETE or FAIL');
    if (dto.pods?.length && stop.type !== 'DELIVERY')
      throw field422('pods', 'not_applicable', 'pods are accepted only at delivery stops');
    if (dto.payload?.etaMinutes != null && dto.type !== 'DELAY')
      throw field422('payload.etaMinutes', 'not_applicable', 'etaMinutes is only for DELAY');
    if (dto.payload?.marker != null && dto.type !== 'NOTE')
      throw field422('payload.marker', 'not_applicable', 'marker is only for NOTE');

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
      attachmentsPending: dto.attachmentsPending ?? 0,
    };

    // DO ของหลักฐานต้องส่งที่จุดนี้ (ไม่บอกใบ้ DO นอกจุด/เที่ยว — not_found)
    const podDos = await this.podTargets(stop.id, stop.tripId, dto.pods ?? []);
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
      extra: {
        ...(dto.payload?.etaMinutes != null ? { etaMinutes: dto.payload.etaMinutes } : {}),
        ...(dto.payload?.marker ? { marker: dto.payload.marker } : {}),
        ...(dto.pods?.length ? { pods: dto.pods.map(podEvidence) } : {}),
      },
    };
    let out;
    try {
      out = info
        ? await this.events.recordInfo(stop.id, dto.type as 'DELAY' | 'NOTE', input, tx, opts.batch)
        : await this.events.record(stop.id, dto.type as StopEventType, input, tx, opts.batch);
    } catch (e) {
      // clientEventId ชนกับ event อื่น → 409 โดยไม่ส่ง id ของ event นั้น (อาจเป็นของคนขับ/เที่ยวอื่น)
      if (e instanceof ProblemException && e.code === 'stop_event_duplicate')
        throw new ProblemException('stop_event_duplicate');
      throw e;
    }
    const base = {
      kind: 'event' as const,
      clientEventId: dto.clientEventId,
      serverId: encodeId('event', out.event.id),
      flags: flagsOf(out.event),
      geofenceDistanceM: out.event.geofenceDistanceM?.toNumber() ?? null,
    };
    if (out.replayed) {
      const pods = podDos.length ? await this.podResults(podDos.map((d) => d.id)) : undefined;
      return { ...base, status: 'duplicate', ...(pods ? { pods } : {}) };
    }
    // มีผล = ไม่ติดธงที่รอผู้จัดรถตัดสิน (ขัดลำดับ/ปิดแข่งกัน/เวลาเพี้ยน/มาหลังปิด/จุดรับยังไม่ปิด) — ธงแจ้ง OUTCOME_MISMATCH ไม่กระทบการนับ
    // (`record` คำนวณลำดับ + ไล่สถานะแล้วอ่านแถวใหม่ — ธงบนแถวเป็นผลล่าสุด ไม่ต้องคำนวณลำดับซ้ำ)
    const counted = base.flags.every((f) => f === 'OUTCOME_MISMATCH');
    // หลักฐานส่ง: บันทึกเมื่อการปิดงานมีผลเท่านั้น (DO เปลี่ยนเป็นส่งแล้ว/ไม่สำเร็จ) — ไม่มีผล = เก็บใน payload ของ event รอผู้จัดรถ
    let pods: DriverPodResultDto[] | undefined;
    if (counted && podDos.length) {
      pods = [];
      for (const [i, d] of podDos.entries())
        pods.push(
          await this.submitPod(d.id, dto.pods![i]!, i, opts.strictPod, app.attachmentsPending),
        );
    }
    return {
      ...base,
      status: counted ? 'applied' : 'conflict',
      ...(pods ? { pods } : {}),
    };
  }

  /** DO ของแต่ละหลักฐาน: ต้องส่งที่จุดนี้ ไม่ซ้ำกัน (ลำดับตาม `pods`) */
  private async podTargets(stopId: string, tripId: string, pods: DriverPodDto[]) {
    if (!pods.length) return [];
    const ids = pods.map((p) => tryDecodeId('deliveryOrder', p.deliveryOrderId));
    const found = await this.db.tx.deliveryOrder.findMany({
      where: {
        id: { in: ids.filter((x): x is string => !!x) },
        tripId,
        tripStopId: stopId,
      },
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
    if (errors.length) throw new ProblemException('validation_failed', undefined, errors);
    return ids.map((id) => ({ id: id! }));
  }

  /**
   * บันทึกหลักฐานผ่าน `PodService.submit` (source APP, ฉบับแรกเท่านั้น — แอปแก้หลักฐานไม่ได้: มีแล้ว = 409 `pod_exists`)
   * `/pod` (strict): ไม่ครบ checklist → 422 `pod_incomplete` (ยกเลิกทั้งคำขอ รวม event) ยกเว้นมีไฟล์ค้าง (`attachmentsPending > 0`)
   * batch: ไม่ครบ = บันทึกเป็น PARTIAL (ส่งจากคิวออฟไลน์แล้ว ไม่ปฏิเสธหลักฐานที่เก็บมา — docs/01 §5.5)
   */
  private async submitPod(
    doId: string,
    p: DriverPodDto,
    i: number,
    strict: boolean,
    attachmentsPending: number,
  ): Promise<DriverPodResultDto> {
    const { deliveryOrderId: _do, ...rest } = p;
    const input: SubmitPodDto = { ...rest };
    let v: DeliveryOrderPodDto;
    try {
      v = await this.pods.submit(doId, input, { source: 'APP', expectedVersion: 0 });
    } catch (e) {
      if (e instanceof ProblemException && e.code === 'precondition_failed')
        throw new ProblemException('pod_exists');
      if (e instanceof ProblemException && e.errors?.length)
        throw new ProblemException(
          e.code,
          e.detail,
          e.errors.map((x) => ({ ...x, field: `pods.${i}.${x.field}` })),
          e.extra,
        );
      throw e;
    }
    if (strict && v.missing.length && attachmentsPending === 0)
      throw new ProblemException(
        'pod_incomplete',
        undefined,
        v.missing.map((m) => ({
          field: `pods.${i}`,
          code: m.code,
          message: `${m.type} ${m.key} is ${m.code}`,
        })),
        { missing: v.missing },
      );
    return podResult(encodeId('deliveryOrder', doId), v);
  }

  private async podResults(doIds: string[]): Promise<DriverPodResultDto[]> {
    const out: DriverPodResultDto[] = [];
    for (const id of doIds)
      out.push(podResult(encodeId('deliveryOrder', id), await this.pods.view(id)));
    return out;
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
    this.scope.assertInQueueWindow(dto.occurredAt, null);
    if (!ODOMETER_TRIP_STATUSES.has(trip.status))
      throw new ProblemException('trip_not_in_progress', undefined, undefined, {
        tripStatus: trip.status,
      });
    await this.readOnly.assertTrip(requestContext.require().tenantId!, trip.id);
    let photo: string | null = null;
    if (dto.photoDocumentId) {
      photo = tryDecodeId('document', dto.photoDocumentId);
      const doc = photo
        ? await tx.storedDocument.findFirst({ where: { id: photo }, select: { id: true } })
        : null;
      if (!doc) throw field422('photoDocumentId', 'not_found', 'document not found');
    }
    const r = await this.vehicles.recordTripReading(vehicleId, {
      readingKm: dto.readingKm,
      readAt: new Date(dto.occurredAt),
      tripId: trip.id,
      clientEventId: dto.clientEventId,
      photoDocumentId: photo,
    });
    return { ...base, status: 'applied', serverId: encodeId('odometerReading', r.reading.id) };
  }
}

/** สภาพที่ใช้ตัดสินว่าต้องไล่ projection ก่อนรายการถัดไป (ต่อเที่ยว) */
interface FlushGate {
  failPending: Set<string>;
  /** ทุกจุดที่ยังใช้อยู่มี event ปิดแล้ว (undefined = ต้องตรวจใหม่) */
  allClosed: Map<string, boolean>;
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
