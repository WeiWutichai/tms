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
import { validate } from 'class-validator';
import { AuditService } from '../../audit/audit.service';
import { Clock } from '../../common/clock';
import { AllowReadOnlyTenant, DriverApp } from '../../common/decorators';
import { tryDecodeId } from '../../common/ids';
import { ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { flattenValidationErrors, hasNul } from '../../common/validation';
import { DbService } from '../../db/db.service';
import { DvirService } from '../dvir/dvir.service';
import { lockKey } from '../master/master-kit';
import { NotificationEvents } from '../notifications/notification-events';
import { DRIVER_QUEUE_ITEM, driverActor, lockDriverFiles } from './driver-files';
import { DriverDvirOverrideDto, DriverDvirReportDto } from './driver-ops.dto';
import { DriverDiscardItemDto, DriverDiscardResultDto } from './driver-queue.dto';
import { DriverScope } from './driver-scope';

const MAX_ITEM_BYTES = 64 * 1024;
/** คนขับหนึ่งคนยืนยันไม่ส่งได้ต่อ 24 ชม. (กันใช้เป็นช่องเขียนขยะ) */
export const DISCARD_PER_DAY = 20;
const ACTION = 'driver.dvir_discarded';

const bad = (field: string, code: string, message: string) =>
  new ProblemException('validation_failed', undefined, [{ field, code, message }]);
const conflict = (code: string, message: string) =>
  new ProblemException('conflict', undefined, [{ field: 'clientEventId', code, message }]);

async function parse<T extends object>(cls: new () => T, raw: object): Promise<T> {
  const dto = plainToInstance(cls, raw, { enableImplicitConversion: false });
  const errs = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });
  if (errs.length)
    throw new ProblemException(
      'validation_failed',
      undefined,
      flattenValidationErrors(errs).map((f) => ({ ...f, field: `item.${f.field}` })),
    );
  return dto;
}

/**
 * ใบตรวจรถที่ server ไม่รับถาวร (เช่น แอป 0.0.2 ส่งข้อวิกฤตเป็น NA) — คนขับยืนยันไม่ส่ง + เหตุผล (ข้อยกเว้นแคบของ DRV-220)
 * server ตรวจข้อตรวจเองก่อน (ใบที่ยังส่งได้ = 409) · เก็บใบเดิมทั้งก้อน (audit append-only) · แจ้งผู้จ่ายงาน (ใบเดิมอาจมีข้อผิดปกติจริง) ·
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
  ) {}

  @Post()
  @HttpCode(200)
  @AllowReadOnlyTenant() // บันทึกหลักฐานอย่างเดียว
  @DriverApp()
  @ApiOperation({
    summary: 'คนขับยืนยันไม่ส่งผลตรวจรถที่ระบบไม่รับ (+ เหตุผล)',
    description:
      'เฉพาะใบตรวจรถที่ข้อตรวจผิดกติกา (เช่น ข้อวิกฤตเป็น NA) และคำขอออกรถที่อ้างใบนั้น · เก็บใบเดิมและเหตุผลเป็นหลักฐาน แจ้งผู้จ่ายงาน ไม่นับว่าตรวจรถแล้ว · ' +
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
    const report = body.kind === 'dvirReport' ? await parse(DriverDvirReportDto, body.item) : null;
    const override =
      body.kind === 'dvirOverride' ? await parse(DriverDvirOverrideDto, body.item) : null;
    const tx = this.db.tx;
    const tenantId = requestContext.require().tenantId!;
    const me = this.scope.who();
    const reportId = (report ? clientEventId : override!.dvirClientEventId).toLowerCase();
    await lockDriverFiles(tx, tenantId, me.id);
    await lockKey(tx, `dvir.client:${reportId}`); // ตัวเดียวกับ DvirService.submit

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
    if (await tx.dvirReport.count({ where: { clientEventId: reportId } }))
      throw conflict('already_accepted', 'this inspection was already accepted');
    const recent = await tx.auditLog.count({
      where: {
        tenantId,
        entityType: 'driver',
        entityId: me.id,
        action: ACTION,
        at: { gt: new Date(Date.now() - 86_400_000) },
      },
    });
    if (recent >= DISCARD_PER_DAY)
      throw new ProblemException('rate_limited', 'discard limit reached', undefined, {
        retryAfter: 3600,
      });

    const reason = body.reason.trim();
    let summary: Record<string, unknown>;
    if (report) {
      const vid = tryDecodeId('vehicle', report.vehicleId);
      if (!vid) throw new ProblemException('not_found');
      const x = await this.dvir.inspectRefused(vid, report.items);
      if (!x.refused) throw conflict('not_refused', 'this inspection can still be sent');
      summary = {
        plate: x.plate,
        inspectedAt: report.inspectedAt,
        odometerKm: report.odometerKm,
        items: x.items,
      };
      const d = await tx.driver.findFirstOrThrow({ where: { id: me.id }, select: { name: true } });
      await this.notify.driverDvirDiscarded(tx, {
        tenantId,
        driverId: me.id,
        driver: d.name,
        plate: x.plate,
        fails: x.items
          .filter((i) => i.status === 'FAIL')
          .sort((a, b) => Number(b.critical) - Number(a.critical))
          .map((i) => (i.note ? `${i.label} (${i.note})` : i.label)),
        reason,
      });
    } else {
      if ((await stored(reportId))?.actorId !== driverActor(me.id))
        throw conflict('dvir_not_discarded', 'the inspection it refers to was not discarded');
      summary = { dvirClientEventId: reportId, overrideReason: override!.reason };
    }
    const { kind, errorCode, errorStatus, occurredAt, discardedAt } = body;
    await this.audit.record({
      action: 'driver_queue_item.discarded',
      entityType: DRIVER_QUEUE_ITEM,
      entityId: clientEventId,
      after: { kind, errorCode, errorStatus, occurredAt, discardedAt, item: body.item },
      reason,
    });
    await this.audit.record({
      action: ACTION,
      entityType: 'driver',
      entityId: me.id,
      after: { kind, clientEventId, occurredAt, discardedAt, ...summary },
      reason,
    });
    return { recordedAt: this.clock.now().toISOString() };
  }
}
