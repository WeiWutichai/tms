import { Body, Controller, Delete, Get, HttpCode, Param, Post } from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import type { DriverDevice } from '@prisma/client';
import { AuditService } from '../../audit/audit.service';
import { AllowReadOnlyTenant, RequireScope, TenantResource } from '../../common/decorators';
import { encodeId, tryDecodeId } from '../../common/ids';
import { ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { resolveRef } from '../../common/external-id';
import { DbService } from '../../db/db.service';
import { DriversService } from '../drivers/drivers.service';
import { MessageDeliveryDto } from '../messaging/messaging.dto';
import { MessagingService } from '../messaging/messaging.service';
import {
  DriverDeviceDto,
  DriverDeviceListDto,
  RevokeDriverDeviceDto,
  SendDriverAppInstallDto,
} from './driver-auth.dto';

export function driverDeviceDto(d: DriverDevice, now: Date): DriverDeviceDto {
  const by = d.revokedBy;
  return {
    id: encodeId('driverDevice', d.id),
    platform: d.platform.toLowerCase(),
    model: d.deviceModel,
    osVersion: d.osVersion,
    appVersion: d.appVersion,
    status: d.revokedAt ? 'revoked' : d.trustedUntil <= now ? 'expired' : 'active',
    remembered: d.remembered,
    trustedUntil: d.trustedUntil.toISOString(),
    lastSeenAt: d.lastSeenAt?.toISOString() ?? null,
    createdAt: d.createdAt.toISOString(),
    revokedAt: d.revokedAt?.toISOString() ?? null,
    revokedByKind: !by
      ? null
      : by === 'system'
        ? 'system'
        : by.startsWith('driver:')
          ? 'driver'
          : 'admin',
    revokeReason: d.revokeReason,
  };
}

/**
 * P2-ST2-T01 เครื่องที่คนขับใช้แอป (docs/04 A Auth "เพิกถอนเครื่องได้จาก admin (เครื่องหาย)") — ดู `master:read` · เพิกถอน `master:write`
 * เพิกถอน = token ของเครื่องใช้ไม่ได้ทันที (AuthGuard ตรวจทุกคำขอ) + ต่ออายุไม่ได้ → ต้อง OTP ใหม่ · เหตุผลบังคับ + audit
 */
@ApiTags('drivers')
@ApiBearerAuth()
@Controller('drivers')
export class DriverDevicesController {
  constructor(
    private readonly drivers: DriversService,
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly messaging: MessagingService,
  ) {}

  private driver(id: string) {
    return resolveRef(
      'driver',
      id,
      (u) => this.drivers.get(u),
      (e) => this.drivers.getByExternalId(e),
    );
  }

  @Get(':id/devices')
  @TenantResource('driver')
  @RequireScope('master:read')
  @ApiOperation({ summary: 'เครื่องที่คนขับเคยเข้าแอป (ใหม่สุดก่อน รวมที่เพิกถอนแล้ว)' })
  @ApiOkResponse({ type: DriverDeviceListDto })
  async list(@Param('id') id: string): Promise<DriverDeviceListDto> {
    const d = await this.driver(id);
    const rows = await this.db.tx.driverDevice.findMany({
      where: { driverId: d.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 100,
    });
    const now = new Date();
    return { data: rows.map((r) => driverDeviceDto(r, now)) };
  }

  @Delete(':id/devices/:deviceId')
  @HttpCode(204)
  @AllowReadOnlyTenant() // เครื่องหาย = เรื่องความปลอดภัย ทำได้แม้บัญชีอ่านอย่างเดียว
  @TenantResource('driver')
  @RequireScope('master:write')
  @ApiOperation({
    summary: 'เพิกถอนเครื่อง (เครื่องหาย/เปลี่ยนเครื่อง) — เหตุผลใน body บังคับ (≥ 10 ตัว)',
    description:
      'docs/01 §5.5 `DELETE /drivers/{id}/devices/{deviceId}` · ไม่ลบแถว (ตั้ง revokedAt + เหตุผล + audit) — token ของเครื่องใช้ไม่ได้ทันที · ' +
      'เพิกถอนแล้ว = 409 `invalid_state_transition` · เครื่องไม่ใช่ของคนขับนี้ = 404',
  })
  @ApiNoContentResponse({ description: 'เพิกถอนแล้ว' })
  async revoke(
    @Param('id') id: string,
    @Param('deviceId') deviceRef: string,
    @Body() body: RevokeDriverDeviceDto,
  ): Promise<void> {
    const d = await this.driver(id);
    const devId = tryDecodeId('driverDevice', deviceRef);
    const tx = this.db.tx;
    const dev = devId
      ? await tx.driverDevice.findFirst({ where: { id: devId, driverId: d.id } })
      : null;
    if (!dev) throw new ProblemException('not_found');
    if (dev.revokedAt)
      throw new ProblemException('invalid_state_transition', 'device already revoked');
    const now = new Date();
    const n = await tx.driverDevice.updateMany({
      where: { id: dev.id, revokedAt: null },
      data: {
        revokedAt: now,
        pushToken: null, // P2D-ST2-T06 เครื่องที่ถูกเพิกถอนไม่รับ push
        revokedBy: requestContext.require().actorId ?? 'unknown',
        revokeReason: body.reason,
      },
    });
    if (n.count !== 1)
      throw new ProblemException('invalid_state_transition', 'device already revoked');
    await this.audit.record({
      action: 'driver_device.revoked',
      entityType: 'driver_device',
      entityId: dev.id,
      before: { status: 'active' },
      after: { status: 'revoked', driverId: encodeId('driver', d.id), by: 'admin' },
      reason: body.reason,
    });
  }

  @Post(':id/app-install-link')
  @HttpCode(202)
  @TenantResource('driver')
  @RequireScope('master:write')
  @ApiOperation({
    summary: 'ส่งลิงก์ติดตั้งแอปคนขับทาง SMS/LINE (P2D-ST2-T05)',
    description:
      'ผู้รับ = เบอร์มือถือที่บันทึกของคนขับ (SMS) · LINE: คนขับยังไม่มี LINE userId → 422 `recipient_missing` · ' +
      'URL ติดตั้ง = ค่าระบบ `DRIVER_APP_INSTALL_URL` (ไม่ตั้ง → 409 `channel_unavailable` code `install_url_missing`) · ' +
      'คนขับปิดใช้งาน → 409 `invalid_state_transition` · ติดตามผลที่ GET /v1/messages/{id}',
  })
  @ApiAcceptedResponse({
    type: MessageDeliveryDto,
    description: 'เข้าคิวส่งแล้ว (status `queued`)',
  })
  @ApiConflictResponse({
    description: '`channel_unavailable` — ช่องทางปิด/ยังไม่ตั้งค่า หรือยังไม่ตั้ง URL ติดตั้ง',
  })
  @ApiTooManyRequestsResponse({ description: 'เกินเพดานต่อบริษัท/ชั่วโมง หรือต่อผู้รับ/ชั่วโมง' })
  async sendInstallLink(
    @Param('id') id: string,
    @Body() body: SendDriverAppInstallDto,
  ): Promise<MessageDeliveryDto> {
    const d = await this.driver(id);
    return this.messaging.sendDriverAppInstall(d.id, body.channel);
  }
}
