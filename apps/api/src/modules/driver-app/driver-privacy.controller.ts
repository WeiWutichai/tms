import { Body, Controller, Get, HttpCode, Injectable, Param, Post, Req, Res } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Prisma, type DriverPrivacyAcknowledgement } from '@prisma/client';
import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { AuditService } from '../../audit/audit.service';
import { Clock } from '../../common/clock';
import {
  AllowReadOnlyTenant,
  DriverApp,
  RequireScope,
  TenantResource,
} from '../../common/decorators';
import { resolveRef } from '../../common/external-id';
import { encodeId } from '../../common/ids';
import { ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { DbService } from '../../db/db.service';
import { hasNul, isDateTimeWithOffset } from '../../common/validation';
import { DRIVER_PRIVACY_APP_TEMPLATE } from '../settings/registry';
import { DriversService } from '../drivers/drivers.service';
import { driverAppConfig, privacyContentHash } from './driver-app-settings';
import {
  DriverPrivacyAckDto,
  DriverPrivacyAckResultDto,
  DriverPrivacyStateDto,
} from './driver-privacy.dto';
import { DriverScope } from './driver-scope';

const bad = (field: string, code: string, message: string) =>
  new ProblemException('validation_failed', undefined, [{ field, code, message }]);

/** เวลาเครื่องที่เชื่อว่าเป็นเวลาจริงได้ (วันที่มีจริง ปี 2020–2100) — ไม่ได้ = null ไม่แต่งเวลา และไม่ทิ้งการรับทราบ */
export function deviceTime(v: string | null | undefined): Date | null {
  if (!isDateTimeWithOffset(v)) return null;
  const [y, m, d] = v!.slice(0, 10).split('-').map(Number) as [number, number, number];
  if (y < 2020 || y > 2100 || d > new Date(Date.UTC(y, m, 0)).getUTCDate()) return null;
  return new Date(v!);
}

const result = (r: DriverPrivacyAcknowledgement): DriverPrivacyAckResultDto => ({
  id: encodeId('driverPrivacyAck', r.id),
  noticeVersion: r.noticeVersion,
  acknowledgedAt: r.acknowledgedAt?.toISOString() ?? null,
  receivedAt: r.receivedAt.toISOString(),
});

/**
 * หลักฐานการรับทราบประกาศความเป็นส่วนตัวของคนขับ (spec/04 §21 M10 · DRV-240/241) — append-only · "รับทราบ" ไม่ใช่ "ยินยอม"
 * `noticeVersion` มี hash ของข้อความ → แก้ข้อความแล้วเวอร์ชันเปลี่ยนเสมอ และตรวจสำเนาที่แอปส่งได้แม้ประกาศเปลี่ยนไปแล้ว
 * เวอร์ชันที่ไม่ใช่ปัจจุบัน = รับ (รับทราบตอนออฟไลน์ก่อนบริษัทแก้ / รุ่นก่อนเก็บไว้) — เก็บเวอร์ชันปัจจุบันตอนรับไว้เทียบ
 */
@Injectable()
export class DriverPrivacyService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly scope: DriverScope,
  ) {}

  async acknowledge(dto: DriverPrivacyAckDto, appHeader?: string) {
    const tx = this.db.tx;
    const me = this.scope.who();
    const tenantId = requestContext.require().tenantId!;
    if (hasNul(dto)) throw bad('notice', 'invalid', 'NUL characters are not allowed');
    const noticeVersion = dto.noticeVersion ?? null;
    const acknowledgedAt = deviceTime(dto.acknowledgedAt);
    const shown = dto.notice
      ? {
          controllerName: dto.notice.controllerName,
          dpoName: dto.notice.dpoName ?? null,
          dpoContact: dto.notice.dpoContact ?? null,
          retention: dto.notice.retention ?? null,
        }
      : null;
    if (shown && privacyContentHash(shown) !== noticeVersion?.split('.')[1])
      throw bad('notice', 'notice_mismatch', 'notice does not match noticeVersion');
    const { version: current, ...content } = (await driverAppConfig(tx, tenantId)).privacyNotice;
    const snapshot = shown ?? (noticeVersion === current ? content : null);
    const device = await tx.driverDevice.findFirst({
      where: { id: me.deviceId },
      select: { appVersion: true },
    });
    const id = randomUUID();
    const key = { tenantId, driverId: me.id, clientAckId: dto.clientAckId };
    const { count } = await tx.driverPrivacyAcknowledgement.createMany({
      data: [
        {
          id,
          ...key,
          driverDeviceId: me.deviceId,
          noticeVersion,
          templateVersion: dto.templateVersion,
          noticeSnapshot: snapshot ?? Prisma.DbNull,
          currentVersion: current,
          source: dto.source === 'stored' ? 'STORED' : 'LIVE',
          locale: dto.locale ?? null,
          appVersion: (appHeader?.trim() || device?.appVersion || '').slice(0, 40) || null,
          acknowledgedAt,
          receivedAt: this.clock.now(),
        },
      ],
      skipDuplicates: true,
    });
    const row = await tx.driverPrivacyAcknowledgement.findUniqueOrThrow({
      where: { tenantId_driverId_clientAckId: key },
    });
    if (count === 0) {
      if (
        row.noticeVersion !== noticeVersion ||
        row.templateVersion !== dto.templateVersion ||
        row.acknowledgedAt?.getTime() !== acknowledgedAt?.getTime()
      )
        throw new ProblemException('conflict', undefined, [
          {
            field: 'clientAckId',
            code: 'client_event_id_conflict',
            message: 'clientAckId was already used for another acknowledgement',
          },
        ]);
      return { created: false, body: result(row) };
    }
    await this.audit.record({
      action: 'driver.privacy_acknowledged',
      entityType: 'driver',
      entityId: me.id,
      after: {
        ...result(row),
        templateVersion: row.templateVersion,
        currentVersion: current,
        source: dto.source,
        deviceId: encodeId('driverDevice', me.deviceId),
      },
    });
    return { created: true, body: result(row) };
  }

  async state(driverId: string): Promise<DriverPrivacyStateDto> {
    const tx = this.db.tx;
    const current = (await driverAppConfig(tx, requestContext.require().tenantId!)).privacyNotice
      .version;
    const last = (noticeVersion?: string) =>
      tx.driverPrivacyAcknowledgement.findFirst({
        where: {
          driverId,
          ...(noticeVersion ? { noticeVersion, templateVersion: DRIVER_PRIVACY_APP_TEMPLATE } : {}),
        },
        orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
        include: { device: { select: { deviceModel: true } } },
      });
    const match = await last(current);
    const r = match ?? (await last());
    return {
      status: match ? 'acknowledged' : r ? 'outdated' : 'none',
      currentVersion: current,
      latest: r
        ? {
            ...result(r),
            source: r.source === 'STORED' ? 'stored' : 'live',
            hasContent: r.noticeSnapshot !== null,
            deviceModel: r.device.deviceModel,
            appVersion: r.appVersion,
          }
        : null,
    };
  }
}

@ApiTags('driver')
@ApiBearerAuth()
@Controller('driver/privacy-acknowledgements')
export class DriverPrivacyController {
  constructor(private readonly privacy: DriverPrivacyService) {}

  @Post()
  @HttpCode(201)
  @AllowReadOnlyTenant() // หลักฐานของคนขับ ไม่ใช่งานใหม่
  @DriverApp()
  @ApiOperation({
    summary: 'บันทึกว่าคนขับรับทราบประกาศความเป็นส่วนตัว (M10)',
    description:
      'คนขับและเครื่องมาจาก token · บันทึก "รับทราบ" ไม่ใช่ความยินยอม · แก้/ลบไม่ได้ · ส่งซ้ำด้วย `clientAckId` เดิม = 200 + ผลเดิม · ' +
      'รับเวอร์ชันที่ไม่ใช่ปัจจุบันด้วย (กดตอนออฟไลน์ก่อนบริษัทแก้ประกาศ) · audit `driver.privacy_acknowledged`',
  })
  @ApiCreatedResponse({ type: DriverPrivacyAckResultDto })
  @ApiOkResponse({ type: DriverPrivacyAckResultDto, description: 'ส่งซ้ำ (clientAckId เดิม)' })
  @ApiConflictResponse({ description: '`conflict` — clientAckId ถูกใช้กับการรับทราบอื่นแล้ว' })
  async create(
    @Body() body: DriverPrivacyAckDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DriverPrivacyAckResultDto> {
    const r = await this.privacy.acknowledge(body, req.header('x-app-version'));
    if (!r.created) res.status(200);
    return r.body;
  }
}

@ApiTags('drivers')
@ApiBearerAuth()
@Controller('drivers')
export class DriverPrivacyStateController {
  constructor(
    private readonly privacy: DriverPrivacyService,
    private readonly drivers: DriversService,
  ) {}

  @Get(':id/privacy-acknowledgement')
  @TenantResource('driver')
  @RequireScope('master:read')
  @ApiOperation({ summary: 'การรับทราบประกาศความเป็นส่วนตัวของคนขับ (ล่าสุด)' })
  @ApiOkResponse({ type: DriverPrivacyStateDto })
  async get(@Param('id') id: string): Promise<DriverPrivacyStateDto> {
    const d = await resolveRef(
      'driver',
      id,
      (u) => this.drivers.get(u),
      (e) => this.drivers.getByExternalId(e),
    );
    return this.privacy.state(d.id);
  }
}
