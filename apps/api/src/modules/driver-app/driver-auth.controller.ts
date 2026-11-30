import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { DriverApp, Public } from '../../common/decorators';
import { ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { DbService } from '../../db/db.service';
import { encodeId } from '../../common/ids';
import {
  DriverAuthResultDto,
  DriverLogoutDto,
  DriverMeDto,
  DriverOtpRequestDto,
  DriverOtpRequestResultDto,
  DriverOtpVerifyDto,
  DriverRefreshDto,
  DriverSelectTenantDto,
} from './driver-auth.dto';
import { DriverAuthService, driverProfile } from './driver-auth.service';

const noStore = (res: Response) => res.setHeader('Cache-Control', 'no-store');

/**
 * P2-ST2-T01 เข้าสู่ระบบแอปคนขับ (docs/04 E2 M1 · A1 "Login คนขับ") — ไม่ใช้ token (ยืนยันตัวตนด้วย OTP / refresh token ของเครื่อง)
 * token ที่ได้ = scope `driver` เท่านั้น ใช้ได้กับ `/v1/driver/*` (route อื่นตอบ 403)
 */
@ApiTags('driver-auth')
@Public()
@Controller('driver-auth')
export class DriverAuthController {
  constructor(private readonly auth: DriverAuthService) {}

  @Post('otp/request')
  @HttpCode(202)
  @ApiOperation({
    summary: 'ขอรหัส OTP ทาง SMS (6 หลัก อายุ 5 นาที)',
    description:
      'ตอบเหมือนกันทุกเบอร์ (ไม่บอกว่าเบอร์ลงทะเบียนหรือไม่) · ขอใหม่ได้หลัง 60 วินาที (429 `otp_resend_too_soon`) · ' +
      'ล็อกอยู่ = 429 `otp_locked` · เพดาน 3 ครั้ง/10 นาที และ 5 ครั้ง/ชม. ต่อเบอร์ + ต่อ IP (429 `rate_limited`) — มี Retry-After',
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

  @Post('otp/verify')
  @HttpCode(200)
  @ApiOperation({
    summary: 'ยืนยันรหัส → token (บริษัทเดียว) หรือรายการบริษัทให้เลือก',
    description:
      'ผิด 5 ครั้ง → ล็อก 15 นาที · เบอร์เป็นคนขับหลายบริษัท → `status: select_tenant` + `selectionToken` · ' +
      'ผ่านรหัสแล้วแต่ไม่ใช่คนขับ = 403 `driver_not_registered` · บริษัทไม่มี add-on = 403 `driver_app_not_enabled` · ' +
      'บริษัทหมดวันใช้งาน/ระงับ/ยกเลิก = 403 `tenant_service_expired` / `tenant_suspended` / `tenant_cancelled`',
  })
  @ApiOkResponse({ type: DriverAuthResultDto })
  @ApiUnprocessableEntityResponse({
    description: 'otp_invalid (มี `attemptsLeft`) / otp_expired / validation_failed',
  })
  @ApiForbiddenResponse({
    description:
      'driver_not_registered / driver_app_not_enabled / tenant_service_expired / tenant_suspended / tenant_cancelled',
  })
  @ApiTooManyRequestsResponse({ description: 'otp_locked / rate_limited — มี Retry-After' })
  verify(
    @Body() body: DriverOtpVerifyDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DriverAuthResultDto> {
    noStore(res);
    return this.auth.verifyOtp(body, { ip: req.ip }, res);
  }

  @Post('select-tenant')
  @HttpCode(200)
  @ApiOperation({ summary: 'เลือกบริษัท (เบอร์อยู่หลายบริษัท) → token' })
  @ApiOkResponse({ type: DriverAuthResultDto })
  @ApiUnauthorizedResponse({ description: 'driver_selection_invalid — หมดอายุ 5 นาที / ใช้ไปแล้ว' })
  @ApiForbiddenResponse({
    description: 'driver_app_not_enabled / tenant_* / driver_not_registered',
  })
  select(
    @Body() body: DriverSelectTenantDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DriverAuthResultDto> {
    noStore(res);
    return this.auth.selectTenant(body.selectionToken, body.tenantId, { ip: req.ip });
  }

  @Post('refresh')
  @HttpCode(200)
  @ApiOperation({
    summary: 'ต่ออายุ token ด้วยเครื่องที่จำไว้ (ไม่ต้อง OTP)',
    description:
      'refresh token หมุนทุกครั้ง · ใช้ token เก่าซ้ำหลัง 30 วินาที = เพิกถอนเครื่อง · ' +
      'เครื่องถูกเพิกถอน / ครบวันที่จำไว้ / installationId ไม่ตรง / คนขับถูกปิดใช้งาน = 401 `driver_reauth_required` (ต้อง OTP ใหม่)',
  })
  @ApiOkResponse({ type: DriverAuthResultDto })
  @ApiUnauthorizedResponse({ description: 'driver_reauth_required' })
  @ApiForbiddenResponse({ description: 'driver_app_not_enabled / tenant_*' })
  refresh(
    @Body() body: DriverRefreshDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DriverAuthResultDto> {
    noStore(res);
    return this.auth.refresh(body, { ip: req.ip });
  }

  @Post('logout')
  @HttpCode(204)
  @ApiOperation({ summary: 'ออกจากระบบเครื่องนี้ (เพิกถอนการจำเครื่อง)' })
  @ApiNoContentResponse({ description: 'ตอบ 204 เสมอ (ไม่บอกว่า token ถูกหรือไม่)' })
  async logout(@Body() body: DriverLogoutDto, @Req() req: Request): Promise<void> {
    await this.auth.logout(body.refreshToken, { ip: req.ip });
  }
}

/** P2-ST2-T01 ข้อมูลของคนขับที่ login แอป (app shell) — scope `driver` เท่านั้น */
@ApiTags('driver')
@ApiBearerAuth()
@Controller('driver')
export class DriverMeController {
  constructor(private readonly db: DbService) {}

  @Get('me')
  @DriverApp()
  @ApiOperation({ summary: 'โปรไฟล์คนขับ + บริษัท + เครื่องนี้ (token แอปคนขับเท่านั้น)' })
  @ApiOkResponse({ type: DriverMeDto })
  async me(): Promise<DriverMeDto> {
    const ctx = requestContext.require();
    const who = ctx.driver;
    if (!who) throw new ProblemException('unauthorized');
    const [driver, tenant, device] = await Promise.all([
      this.db.tx.driver.findFirst({
        where: { id: who.id },
        include: { defaultVehicle: { select: { plate: true } } },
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
    };
  }
}
