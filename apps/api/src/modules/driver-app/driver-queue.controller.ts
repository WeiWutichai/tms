import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuditService } from '../../audit/audit.service';
import { Clock } from '../../common/clock';
import { AllowReadOnlyTenant, DriverApp } from '../../common/decorators';
import { ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { DbService } from '../../db/db.service';
import { DRIVER_QUEUE_ITEM, driverActor, lockDriverFiles } from './driver-files';
import { DriverDiscardItemDto, DriverDiscardResultDto } from './driver-queue.dto';
import { DriverScope } from './driver-scope';

const MAX_ITEM_BYTES = 64 * 1024;

/** PIN รับของ (pods[].pin) ไม่เก็บดิบ — หลักฐานอื่นคงเดิมทุกช่อง */
function withoutPins(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(withoutPins);
  if (!v || typeof v !== 'object') return v;
  return Object.fromEntries(
    Object.entries(v).map(([k, x]) => [k, k === 'pin' && x ? '***' : withoutPins(x)]),
  );
}

/**
 * รายการในคิวของแอปที่ server ไม่รับถาวร (เช่น ใบตรวจรถจากแอป 0.0.2 `critical_na`) — คนขับยืนยันไม่ส่ง + เหตุผล
 * เก็บรายการเดิมทั้งก้อนใน audit log (append-only) แล้วแอปจึงเอาออกจากคิว · ไม่สร้าง/ไม่แก้ใบตรวจรถหรือข้อมูลงานใด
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
  ) {}

  @Post()
  @HttpCode(200)
  @AllowReadOnlyTenant() // บันทึกหลักฐานอย่างเดียว
  @DriverApp()
  @ApiOperation({
    summary: 'คนขับยืนยันไม่ส่งรายการที่ระบบไม่รับ (+ เหตุผล)',
    description:
      'เก็บรายการเดิมและเหตุผลใน audit log `driver.queue_item_discarded` — ไม่นำรายการไปใช้งาน · ส่งซ้ำ (kind + clientEventId เดิม) = 200 ไม่บันทึกซ้ำ · ' +
      'รูปของรายการอัปโหลดต่อได้ที่ `POST /v1/documents` ด้วย clientEventId เดิม',
  })
  @ApiOkResponse({ type: DriverDiscardResultDto })
  async discard(@Body() body: DriverDiscardItemDto): Promise<DriverDiscardResultDto> {
    const bad = (code: string, message: string) =>
      new ProblemException('validation_failed', undefined, [{ field: 'item', code, message }]);
    if (Buffer.byteLength(JSON.stringify(body.item)) > MAX_ITEM_BYTES)
      throw bad('too_large', 'item is too large');
    if (body.kind !== 'files' && body.item.clientEventId !== body.clientEventId)
      throw bad('mismatch', 'item.clientEventId must match clientEventId');
    const me = this.scope.who();
    await lockDriverFiles(this.db.tx, requestContext.require().tenantId!, me.id);
    const prior = await this.db.tx.auditLog.findFirst({
      where: {
        entityType: DRIVER_QUEUE_ITEM,
        entityId: body.clientEventId,
        actorId: driverActor(me.id),
        after: { path: ['kind'], equals: body.kind },
      },
      select: { at: true },
    });
    if (prior) return { recordedAt: prior.at.toISOString() };
    const { reason, item, ...rest } = body;
    await this.audit.record({
      action: 'driver.queue_item_discarded',
      entityType: DRIVER_QUEUE_ITEM,
      entityId: body.clientEventId,
      after: { ...rest, item: withoutPins(item) },
      reason: reason.trim(),
    });
    return { recordedAt: this.clock.now().toISOString() };
  }
}
