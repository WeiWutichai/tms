import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import { plainToInstance } from 'class-transformer';
import { isUUID, validate } from 'class-validator';
import { AuditService } from '../../audit/audit.service';
import { Clock } from '../../common/clock';
import { AllowReadOnlyTenant, DriverApp } from '../../common/decorators';
import { tryDecodeId } from '../../common/ids';
import { PROBLEMS, ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { hasNul, isDateTimeWithOffset } from '../../common/validation';
import { DbService } from '../../db/db.service';
import { DvirService } from '../dvir/dvir.service';
import { lockKey } from '../master/master-kit';
import { NotificationEvents } from '../notifications/notification-events';
import { DRIVER_QUEUE_ITEM, driverActor, lockDriverFiles } from './driver-files';
import { DriverDvirReportDto, DriverExpenseItemDto } from './driver-ops.dto';
import { DriverOpsService } from './driver-ops.service';
import {
  DISCARD_STATUSES,
  DriverDiscardItemDto,
  DriverDiscardResultDto,
  isExpenseDiscardStatus,
} from './driver-queue.dto';
import { DriverScope } from './driver-scope';

const MAX_ITEM_BYTES = 64 * 1024;
/** คนขับหนึ่งคนยืนยันไม่ส่งได้ต่อ 24 ชม. (กันใช้เป็นช่องเขียนขยะ) */
export const DISCARD_PER_DAY = 20;
const ACTION = 'driver.dvir_discarded';
/** ค่าใช้จ่ายที่ server ไม่รับและคนขับยืนยันไม่ส่ง (UAT 13 ธ.ค. 2569) — ไม่แจ้งผู้จ่ายงาน (ไม่ใช่เรื่องความปลอดภัยของรถ) */
const EXPENSE_ACTION = 'driver.expense_discarded';
/** ปัญหาชั่วคราว (ชุดเดียวกับ sync) — ไม่ถือว่ารายการถูกปฏิเสธ */
const RETRYABLE = new Set(['concurrent_update', 'rate_limited', 'idempotency_in_progress']);

const bad = (field: string, code: string, message: string) =>
  new ProblemException('validation_failed', undefined, [{ field, code, message }]);
const conflict = (code: string, message: string) =>
  new ProblemException('conflict', undefined, [{ field: 'clientEventId', code, message }]);

/** รูปแบบเดียวกับที่ `POST /v1/driver/events` ตรวจ — ไม่ผ่าน = null (server ไม่มีทางรับ) */
async function parse<T extends object>(cls: new () => T, raw: object): Promise<T | null> {
  const dto = plainToInstance(cls, raw, { enableImplicitConversion: false });
  const errs = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });
  return errs.length ? null : dto;
}

/** ค่าลับที่ไม่ควรอยู่ในใบตรวจ (รายการดิบอาจมีช่องแปลก) — audit ตัด token/secret/password อยู่แล้ว */
function masked(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(masked);
  if (!v || typeof v !== 'object') return v;
  return Object.fromEntries(
    Object.entries(v).map(([k, x]) => [k, /^pin$/i.test(k) && x ? '***' : masked(x)]),
  );
}

let probeSeq = 0;

/**
 * ใบตรวจรถที่ server ไม่รับถาวร (เช่น แอป 0.0.2 ส่งข้อวิกฤตเป็น NA) — คนขับยืนยันไม่ส่ง + เหตุผล (ข้อยกเว้นแคบของ DRV-220)
 * + รายการค่าใช้จ่ายที่ server ไม่รับถาวร (UAT 13 ธ.ค. 2569 เช่น `vehicle_required`): เก็บรายการเดิม + เหตุผล ไม่สร้างค่าใช้จ่าย ไม่แจ้งเตือน
 * server ลองบันทึกจริงแล้วย้อนทิ้งก่อน (ใบที่ยังส่งได้ = 409) · เก็บใบเดิมทั้งก้อน (audit append-only) · แจ้งผู้จ่ายงาน (ใบเดิมอาจมีข้อผิดปกติจริง) ·
 * สรุปให้คนอ่านอยู่ในประวัติของคนขับ · ไม่สร้าง/ไม่แก้ใบตรวจรถ
 */
@ApiTags('driver')
@ApiBearerAuth()
@Controller('driver/discarded-items')
export class DriverQueueController {
  constructor(
    private readonly db: DbService,
    private readonly scope: DriverScope,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly dvir: DvirService,
    private readonly notify: NotificationEvents,
    private readonly ops: DriverOpsService,
  ) {}

  @Post()
  @HttpCode(200)
  @AllowReadOnlyTenant() // บันทึกหลักฐานอย่างเดียว
  @DriverApp()
  @ApiOperation({
    summary: 'คนขับยืนยันไม่ส่งผลตรวจรถ / รายการค่าใช้จ่ายที่ระบบไม่รับ (+ เหตุผล)',
    description:
      'รายการค่าใช้จ่าย (`kind = expense`) ที่ระบบยังไม่รับด้วย 4xx ถาวร (เช่น `vehicle_required` — server ลองซ้ำเองก่อน): เก็บรายการเดิมและเหตุผลเป็นหลักฐาน ไม่บันทึกเป็นค่าใช้จ่าย ไม่แจ้งผู้จ่ายงาน · รูปใบเสร็จอัปโหลดต่อได้ด้วย clientEventId เดิม · ' +
      'ใบตรวจรถ: เฉพาะใบตรวจรถที่ระบบยังไม่รับ (404/422 เช่น ข้อวิกฤตเป็น NA · รถของเที่ยวเปลี่ยนแล้ว — server ลองซ้ำเองก่อน) และคำขอออกรถที่อ้างใบนั้น · เก็บใบเดิมและเหตุผลเป็นหลักฐาน แจ้งผู้จ่ายงาน ไม่นับว่าตรวจรถแล้ว · ' +
      'ส่งซ้ำ (clientEventId เดิม) = 200 ไม่บันทึก/แจ้งซ้ำ · รูปของใบอัปโหลดต่อได้ที่ `POST /v1/documents` ด้วย clientEventId เดิม',
  })
  @ApiOkResponse({ type: DriverDiscardResultDto })
  @ApiConflictResponse({
    description: '`conflict` — ใบนี้รับเข้าระบบแล้ว / ยังส่งได้ / เป็นของคนขับคนอื่น',
  })
  @ApiTooManyRequestsResponse({ description: `เกิน ${DISCARD_PER_DAY} รายการใน 24 ชม.` })
  async discard(@Body() body: DriverDiscardItemDto): Promise<DriverDiscardResultDto> {
    if (hasNul(body)) throw bad('item', 'invalid', 'NUL characters are not allowed');
    if (Buffer.byteLength(JSON.stringify(body.item)) > MAX_ITEM_BYTES)
      throw bad('item', 'too_large', 'item is too large');
    const clientEventId = body.clientEventId.toLowerCase();
    if (String(body.item.clientEventId).toLowerCase() !== clientEventId)
      throw bad('item', 'mismatch', 'item.clientEventId must match clientEventId');
    const raw = body.item;
    const isReport = body.kind === 'dvirReport';
    const isExpense = body.kind === 'expense';
    if (
      isExpense
        ? !isExpenseDiscardStatus(body.errorStatus)
        : !DISCARD_STATUSES.includes(body.errorStatus)
    )
      throw bad('errorStatus', 'invalid', 'this status cannot be discarded');
    if (body.kind === 'dvirOverride' && !isUUID(raw.dvirClientEventId))
      throw bad('item', 'invalid', 'item.dvirClientEventId must be a UUID');
    const tx = this.db.tx;
    const tenantId = requestContext.require().tenantId!;
    const me = this.scope.who();
    const reportId = (
      body.kind === 'dvirOverride' ? String(raw.dvirClientEventId) : clientEventId
    ).toLowerCase();
    await lockDriverFiles(tx, tenantId, me.id);
    // ตัวเดียวกับ DvirService.submit / FuelLogsService.recordFromDriverId
    const rawCev = String(raw.clientEventId).trim();
    await lockKey(tx, isExpense ? `fuel_log.cev:${me.id}:${rawCev}` : `dvir.client:${reportId}`);

    const stored = (id: string) =>
      tx.auditLog.findFirst({
        where: { tenantId, entityType: DRIVER_QUEUE_ITEM, entityId: id },
        select: { at: true, actorId: true },
      });
    const prior = await stored(clientEventId);
    if (prior) {
      if (prior.actorId !== driverActor(me.id))
        throw conflict('client_event_id_conflict', 'clientEventId belongs to another driver');
      return { recordedAt: prior.at.toISOString() };
    }
    if (
      isExpense
        ? await tx.fuelLog.count({
            where: { driverId: me.id, clientEventId: { in: [rawCev, clientEventId] } },
          })
        : await tx.dvirReport.count({ where: { clientEventId: reportId } })
    )
      throw conflict(
        'already_accepted',
        isExpense ? 'this expense was already accepted' : 'this inspection was already accepted',
      );
    const recent = await tx.auditLog.count({
      where: {
        tenantId,
        entityType: 'driver',
        entityId: me.id,
        action: { in: [ACTION, EXPENSE_ACTION] },
        at: { gt: new Date(Date.now() - 86_400_000) },
      },
    });
    if (recent >= DISCARD_PER_DAY)
      throw new ProblemException('rate_limited', 'discard limit reached', undefined, {
        retryAfter: 3600,
      });

    const reason = body.reason.trim();
    let summary: Record<string, unknown>;
    if (isExpense) {
      const dto = await parse(DriverExpenseItemDto, raw);
      if (dto && !(await this.refused(() => this.ops.applyExpense(dto), isExpenseDiscardStatus)))
        throw conflict('not_refused', 'this expense can still be sent');
      // สรุปให้คนอ่านในประวัติคนขับ — ค่าดิบที่ผ่านรูปแบบเท่านั้น (รายการเต็มอยู่ใน audit ของ driver_queue_item)
      summary = {
        entryType: typeof raw.entryType === 'string' ? raw.entryType.slice(0, 20) : null,
        amount:
          typeof raw.amount === 'string' && /^\d{1,12}(\.\d{1,2})?$/.test(raw.amount)
            ? raw.amount
            : null,
        errorCode: body.errorCode,
      };
    } else if (isReport) {
      const dto = await parse(DriverDvirReportDto, raw);
      if (
        dto &&
        !(await this.refused(
          () => this.ops.applyDvir(dto),
          (st) => DISCARD_STATUSES.includes(st),
        ))
      )
        throw conflict('not_refused', 'this inspection can still be sent');
      const x = await this.dvir.describeRaw(
        typeof raw.vehicleId === 'string' ? tryDecodeId('vehicle', raw.vehicleId) : null,
        raw.items,
      );
      summary = {
        plate: x.plate,
        inspectedAt: isDateTimeWithOffset(raw.inspectedAt) ? raw.inspectedAt : null,
        odometerKm: typeof raw.odometerKm === 'number' ? raw.odometerKm : null,
        items: x.items,
      };
      const d = await tx.driver.findFirstOrThrow({ where: { id: me.id }, select: { name: true } });
      await this.notify.driverDvirDiscarded(tx, {
        tenantId,
        driverId: me.id,
        driver: d.name,
        plate: x.plate ?? '—',
        fails: x.items
          .filter((i) => i.status === 'FAIL')
          .sort((a, b) => Number(b.critical) - Number(a.critical))
          .map((i) => (i.note ? `${i.label} (${i.note})` : i.label)),
        reason,
      });
    } else {
      if ((await stored(reportId))?.actorId !== driverActor(me.id))
        throw conflict('dvir_not_discarded', 'the inspection it refers to was not discarded');
      summary = {
        dvirClientEventId: reportId,
        overrideReason: typeof raw.reason === 'string' ? raw.reason.slice(0, 500) : null,
      };
    }
    const { kind, errorCode, errorStatus, occurredAt, discardedAt } = body;
    await this.audit.record({
      action: 'driver_queue_item.discarded',
      entityType: DRIVER_QUEUE_ITEM,
      entityId: clientEventId,
      after: { kind, errorCode, errorStatus, occurredAt, discardedAt, item: masked(raw) },
      reason,
    });
    await this.audit.record({
      action: isExpense ? EXPENSE_ACTION : ACTION,
      entityType: 'driver',
      entityId: me.id,
      after: { kind, clientEventId, occurredAt, discardedAt, ...summary },
      reason,
    });
    return { recordedAt: this.clock.now().toISOString() };
  }

  /**
   * รายการนี้ยังถูกปฏิเสธไหม — เรียกตัวบันทึกจริง (`applyDvir` / `applyExpense`) ใน SAVEPOINT ที่**ย้อนทิ้งเสมอ** (ใบสั่งซ่อม/แจ้งเตือน/เลขเอกสาร/audit ไม่เหลือ)
   * สถานะที่ `isRefusal` รับ (ใบตรวจรถ 404/422 · ค่าใช้จ่าย 4xx ถาวรของรายการ) = ปฏิเสธ · เวลาในอนาคต (นาฬิกาเครื่อง) = ยังส่งได้ภายหลัง · problem อื่น = ไม่ถือว่าปฏิเสธ · error ผิดคาด = โยนต่อ
   */
  private async refused(
    apply: () => Promise<unknown>,
    isRefusal: (status: number) => boolean,
  ): Promise<boolean> {
    const tx = this.db.tx;
    const sp = `tms_dvir_probe_${++probeSeq}`;
    await tx.$executeRawUnsafe(`SAVEPOINT ${sp}`);
    let err: unknown = null;
    try {
      // context แยก: งานหลัง commit / ค่าที่จำไว้ ไม่หลุดมาที่คำขอจริง · importDryRun = ไม่เขียน audit นอก transaction
      await requestContext.run(
        {
          ...requestContext.require(),
          afterCommit: undefined,
          readMemo: undefined,
          importDryRun: true,
        },
        apply,
      );
    } catch (e) {
      err = e;
    } finally {
      await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${sp}`);
      await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${sp}`);
    }
    if (err === null) return false;
    if (!(err instanceof ProblemException)) throw err;
    const status = PROBLEMS[err.code].status;
    return (
      isRefusal(status) &&
      !RETRYABLE.has(err.code) &&
      !err.errors?.some((x) => x.code === 'future' || x.code === 'in_future')
    );
  }
}
