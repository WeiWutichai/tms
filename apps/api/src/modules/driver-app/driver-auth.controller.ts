import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { DriverApp, Public } from '../../common/decorators';
import { ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { DbService } from '../../db/db.service';
import { encodeId } from '../../common/ids';
import { DriverMeDto, DriverOtpRequestDto, DriverOtpRequestResultDto } from './driver-auth.dto';
import { DriverAuthService, driverProfile } from './driver-auth.service';
import { DriverNotificationsService } from './driver-notifications.service';

const noStore = (res: Response) => res.setHeader('Cache-Control', 'no-store');

/**
 * P2-ST2-T01 ขอรหัส OTP ของแอปคนขับ (docs/01 §5.5 `POST /oauth/otp`) — ขั้นต่อไป `POST /v1/oauth/token` `grant_type=otp`
 * (อยู่ใน AuthController — endpoint token เดียวกับเว็บ/client credentials)
 */
@ApiTags('auth')
@Public()
@Controller('oauth')
export class DriverOtpController {
  constructor(private readonly auth: DriverAuthService) {}

  @Post('otp')
  @HttpCode(202)
  @ApiOperation({
    summary: 'แอปคนขับ: ขอรหัส OTP ทาง SMS (6 หลัก อายุ 5 นาที)',
    description:
      'ตอบ 202 เหมือนกันทุกเบอร์ (ไม่บอกว่าเบอร์ลงทะเบียนหรือไม่ — SMS ส่งเฉพาะคนขับที่เข้าแอปได้) · ขอใหม่ได้หลัง 60 วินาที (429 `otp_resend_too_soon`) · ' +
      'ล็อกอยู่ = 429 `otp_locked` · เพดาน 3 ครั้ง/10 นาที และ 5 ครั้ง/ชม. ต่อเบอร์ + ต่อ IP (429 `rate_limited`) — มี Retry-After · ' +
      'ขั้นต่อไป `POST /v1/oauth/token` `grant_type=otp`',
  })
  @ApiAcceptedResponse({ type: DriverOtpRequestResultDto })
  @ApiUnprocessableEntityResponse({ description: 'validation_failed — `phone` (invalid_mobile)' })
  @ApiTooManyRequestsResponse({ description: 'otp_resend_too_soon / otp_locked / rate_limited' })
  request(
    @Body() body: DriverOtpRequestDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DriverOtpRequestResultDto> {
    noStore(res);
    return this.auth.requestOtp(body.phone, { ip: req.ip }, res);
  }
}

/** P2-ST2-T01 ข้อมูลของคนขับที่ login แอป (app shell) — scope `driver` เท่านั้น */
@ApiTags('driver')
@ApiBearerAuth()
@Controller('driver')
export class DriverMeController {
  constructor(
    private readonly db: DbService,
    private readonly notes: DriverNotificationsService,
  ) {}

  @Get('me')
  @DriverApp()
  @ApiOperation({
    summary: 'โปรไฟล์คนขับ + บริษัท + เครื่องนี้ (token แอปคนขับเท่านั้น)',
    description:
      'M9 ของฉัน (P2D-ST6-T01): เลขใบขับขี่แบบปิดบางส่วน · ประเภทรถประจำ · สรุปเดือนนี้ (เที่ยวที่จบ, กม., จุดสำเร็จ/ไม่สำเร็จ — เวลาไทย) · ' +
      'จำนวนข้อความที่ยังไม่อ่าน · ไม่มีค่าเที่ยว/ใบจ่าย (DR-17)',
  })
  @ApiOkResponse({ type: DriverMeDto })
  async me(): Promise<DriverMeDto> {
    const ctx = requestContext.require();
    const who = ctx.driver;
    if (!who) throw new ProblemException('unauthorized');
    const [driver, tenant, device] = await Promise.all([
      this.db.tx.driver.findFirst({
        where: { id: who.id },
        include: {
          defaultVehicle: { select: { plate: true, vehicleType: { select: { nameTh: true } } } },
        },
      }),
      this.db.tx.tenant.findFirst({
        where: { id: ctx.tenantId },
        select: { id: true, name: true },
      }),
      this.db.tx.driverDevice.findFirst({
        where: { id: who.deviceId },
        select: { id: true, remembered: true, trustedUntil: true },
      }),
    ]);
    if (!driver || !tenant || !device) throw new ProblemException('unauthorized');
    return {
      driver: driverProfile(driver),
      tenant: { id: encodeId('tenant', tenant.id), name: tenant.name },
      device: {
        id: encodeId('driverDevice', device.id),
        remembered: device.remembered,
        trustedUntil: device.trustedUntil.toISOString(),
      },
      licenceNoMasked: driver.licenceNo ? `••••${driver.licenceNo.slice(-4)}` : null,
      defaultVehicleType: driver.defaultVehicle?.vehicleType.nameTh ?? null,
      month: await this.notes.monthSummary(driver.id),
      unreadNotifications: await this.notes.unreadOf(driver.id),
    };
  }
}
