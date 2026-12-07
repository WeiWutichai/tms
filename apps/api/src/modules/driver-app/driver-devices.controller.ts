import { Body, Controller, Delete, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import type { DriverDevice } from '@prisma/client';
import { scopeAllows } from '@tms/domain';
import type { Request, Response } from 'express';
import { AuditService } from '../../audit/audit.service';
import {
  AllowReadOnlyTenant,
  LiveOnly,
  RequireFeature,
  RequireScope,
  TenantResource,
} from '../../common/decorators';
import { encodeId, tryDecodeId } from '../../common/ids';
import { ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { resolveRef } from '../../common/external-id';
import { DbService } from '../../db/db.service';
import { noIdempotencyKey } from '../api-keys/api-keys.controller';
import { DriversService } from '../drivers/drivers.service';
import { MessageDeliveryDto } from '../messaging/messaging.dto';
import { MessagingService } from '../messaging/messaging.service';
import {
  DriverDeviceDto,
  DriverDeviceListDto,
  RevokeDriverDeviceDto,
  SendDriverAppInstallDto,
} from './driver-auth.dto';
import { DriverLoginCodeDto, DriverLoginCodeStateDto } from './driver-login-code.dto';
import { DriverLoginCodeService } from './driver-login-code.service';
import { cancelDriverLoginCodes, DRIVER_APP_FEATURE } from './driver-session';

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
    loginMethod: d.loginMethod === 'QR' ? 'qr' : 'otp',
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
 * เพิกถอน = token ของเครื่องใช้ไม่ได้ทันที (AuthGuard ตรวจทุกคำขอ) + ต่ออายุไม่ได้ → ต้องเข้าสู่ระบบใหม่ · เหตุผลบังคับ + audit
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
    private readonly loginCodes: DriverLoginCodeService,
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
    await cancelDriverLoginCodes(tx, d.id, now); // D-85 QR ที่ยังค้างใช้ไม่ได้ด้วย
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

  @Post(':id/app-login-code')
  @AllowReadOnlyTenant() // บริษัทอ่านอย่างเดียวยังใช้แอปปิดงานที่ออกไปแล้วได้ (ตาราง 1.6) — คนขับต้องเข้าแอปได้
  @LiveOnly() // sandbox ไม่มีแอปคนขับ
  @RequireFeature(DRIVER_APP_FEATURE)
  @TenantResource('driver')
  @RequireScope('master:write', 'trips:dispatch') // D-85 "ฝ่ายจัดรถหรือแอดมิน" — ผู้จ่ายงานถือ trips:dispatch
  @ApiOperation({
    summary: 'สร้าง QR เข้าแอปคนขับ (D-85) — ใช้ครั้งเดียว 10 นาที',
    description:
      'คนขับสแกน QR (หรือพิมพ์รหัส 8 หลัก) ในแอปแล้วเข้าสู่ระบบโดยไม่ใช้เบอร์/OTP · สร้างใหม่ = ใบเดิมของคนขับนี้ใช้ไม่ได้ทันที · ' +
      'ค่า `qrPayload`/`loginCode` แสดงครั้งเดียว จึงไม่รับ Idempotency-Key (400) · คนขับปิดใช้งาน → 409 `invalid_state_transition` · ' +
      'ผู้ใช้: `master:write` หรือ `trips:dispatch` (ฝ่ายจัดรถ) · API key / OAuth client ต้องมี `master:write` (`trips:dispatch` อย่างเดียว = 403 `permission_denied`)',
  })
  @ApiCreatedResponse({ type: DriverLoginCodeDto })
  @ApiConflictResponse({ description: '`invalid_state_transition` — คนขับปิดใช้งาน' })
  @ApiForbiddenResponse({
    description:
      '`feature_not_in_plan` — ไม่มี add-on Driver app · `driver_carrier_use_link` — คนขับรถร่วมและบริษัทไม่เปิดให้เข้าแอป · `sandbox_unsupported`',
  })
  async createLoginCode(
    @Param('id') id: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DriverLoginCodeDto> {
    // สิทธิ์จ่ายงานเปิดให้เฉพาะคนที่ login — API client ที่มีแค่ trips:dispatch ออก credential ของคนขับไม่ได้
    const ctx = requestContext.require();
    if (ctx.principalType === 'client' && !scopeAllows(ctx.scopes ?? [], 'master:write'))
      throw new ProblemException('permission_denied', undefined, undefined, {
        module: 'master',
        action: 'write',
        required: ['master:write'],
      });
    noIdempotencyKey(req);
    res.setHeader('Cache-Control', 'no-store');
    return this.loginCodes.issue((await this.driver(id)).id);
  }

  @Get(':id/app-login-code')
  @TenantResource('driver')
  @RequireScope('master:read')
  @ApiOperation({
    summary: 'สถานะ QR เข้าแอปคนขับใบล่าสุด (D-85)',
    description: 'ใช้ดูว่าคนขับสแกนแล้วหรือยัง — ไม่คืนค่า QR/รหัส',
  })
  @ApiOkResponse({ type: DriverLoginCodeStateDto })
  async loginCodeState(
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DriverLoginCodeStateDto> {
    res.setHeader('Cache-Control', 'no-store');
    return this.loginCodes.latest((await this.driver(id)).id);
  }
}
