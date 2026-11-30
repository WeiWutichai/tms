import { Body, Controller, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { AllowReadOnlyTenant, DriverApp, TenantResource } from '../../common/decorators';
import { decodeIdOr404 } from '../../common/ids';
import { PROBLEMS, type ProblemCode } from '../../common/problem';
import { ApiProblems } from '../../common/problem.dto';
import {
  DriverStopEventDto,
  DriverSyncBatchDto,
  DriverSyncBatchResultDto,
  DriverSyncResultDto,
} from './driver-sync.dto';
import { DriverSyncService } from './driver-sync.service';

const P = (code: ProblemCode, extra: Record<string, unknown> = {}) => ({
  type: `https://docs.tms.example/problems/${code}`,
  title: PROBLEMS[code].th,
  status: PROBLEMS[code].status,
  code,
  instance: '/v1/driver/stops/stp_3f2a…/events',
  requestId: 'b6a1c2d3-…',
  ...extra,
});
const D401 = {
  status: 401,
  description: 'token หมดอายุ / เครื่องถูกเพิกถอน / คนขับถูกปิดใช้งาน',
  examples: { unauthorized: P('unauthorized') },
};
const D403 = {
  status: 403,
  description:
    'ไม่ใช่ token แอปคนขับ · บริษัทไม่ได้เปิดแอปคนขับ / ระงับ / หมดวันใช้งาน · read_only: เฉพาะเที่ยวที่ออกวิ่งก่อนเปลี่ยนสถานะ',
  examples: {
    permission_denied: P('permission_denied', {
      module: 'driver',
      action: 'app',
      required: ['driver'],
    }),
    driver_app_not_enabled: P('driver_app_not_enabled'),
    driver_tenant_unavailable: P('driver_tenant_unavailable'),
  },
};
const D404 = {
  status: 404,
  description: 'ไม่ใช่จุดแวะในเที่ยวของคนขับนี้ (เมื่อวาน–พรุ่งนี้) / บริษัทอื่น',
  examples: { not_found: P('not_found') },
};
const D409 = {
  status: 409,
  description:
    'เที่ยวยังไม่ปล่อยรถ · clientEventId ถูกใช้กับ event อื่น · DO มีหลักฐานแล้ว (แก้ในเว็บ) · ล็อกบิล (จากเว็บ)',
  examples: {
    trip_not_in_progress: P('trip_not_in_progress', { tripStatus: 'ASSIGNED' }),
    stop_event_duplicate: P('stop_event_duplicate'),
    pod_exists: P('pod_exists'),
  },
};
const D422 = {
  status: 422,
  description:
    'ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง · กดนอกรัศมี geofence โดยไม่มีเหตุผล → `reasonCodeId` `outside_geofence`',
  examples: {
    validation_failed: P('validation_failed', {
      errors: [{ field: 'reasonCodeId', code: 'outside_geofence', message: '…' }],
    }),
  },
};

/**
 * P2D-ST2-T03 sync ของแอปคนขับ (docs/01 §5.5) — scope `driver` เท่านั้น · เรียก service เดียวกับ `/v1/stops/*` และ POD ของเว็บ
 * (source `APP`) · ทุก route ติด `@AllowReadOnlyTenant()` ตามตาราง 1.6 "แอปคนขับปิดงานที่จ่ายไปแล้ว + POD" (+ ตรวจเที่ยวด้วย `ReadOnlyTripGate`)
 */
@ApiTags('driver')
@ApiBearerAuth()
@Controller('driver')
export class DriverSyncController {
  constructor(private readonly sync: DriverSyncService) {}

  @AllowReadOnlyTenant()
  @Post('events')
  @HttpCode(207)
  @DriverApp()
  @ApiOperation({
    summary: 'sync คิวออฟไลน์ของแอป (batch ≤ 100 รายการ) — ผลต่อรายการ',
    description:
      'docs/01 §5.5: `events[]` (ถึง/ออก/ขึ้นของ/ปิดงาน/ไม่สำเร็จ/ล่าช้า/บันทึก + หลักฐานส่งต่อ DO) และ `odometerReadings[]` (เลขไมล์ปิดเที่ยว — DR-25) ' +
      'รวม ≤ 100 รายการ · ตอบ **207** `results[]` เรียงตามที่ส่ง (events ก่อน แล้ว odometerReadings): ' +
      '`applied` บันทึกและมีผล · `duplicate` clientEventId เดิม (ผลเดิม ไม่สร้างแถวใหม่) · `conflict` บันทึกแล้วแต่ติดธงรอผู้จัดรถ (ขัดลำดับ/เวลาเครื่องเพี้ยน/มาหลังปิด — ไม่แก้เวลา) · ' +
      '`rejected` ไม่บันทึก + `error` (รูปแบบผิด / ไม่ใช่งานของตน / ขัดกฎ) · **ไม่ใช่ transaction เดียว**: รายการที่ผ่านมีผลแม้รายการอื่นถูกปฏิเสธ · ' +
      'หลักฐานส่งที่ไม่ครบใน batch = บันทึกเป็น PARTIAL (ไม่ปฏิเสธ) · ไม่มีราคา/ต้นทุนในคำตอบ · `issues[]`/`expenses[]`/`dvirReports[]` เพิ่มภายหลัง (DR-24)',
  })
  @ApiHeader({
    name: 'X-App-Version',
    required: false,
    description: 'เวอร์ชันแอป (snapshot ลง event)',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiResponse({ status: 207, type: DriverSyncBatchResultDto, description: 'ผลต่อรายการ' })
  @ApiProblems(D401, D403, {
    status: 422,
    description: 'body ผิดรูปแบบทั้งก้อน / เกิน 100 รายการ (`too_many_items`)',
    examples: {
      validation_failed: P('validation_failed', {
        instance: '/v1/driver/events',
        errors: [{ field: 'events', code: 'too_many_items', message: '…' }],
      }),
    },
  })
  batch(@Body() body: DriverSyncBatchDto, @Req() req: Request): Promise<DriverSyncBatchResultDto> {
    return this.sync.batch(body, req.header('x-app-version'));
  }

  @AllowReadOnlyTenant()
  @Post('stops/:id/events')
  @HttpCode(201)
  @DriverApp()
  @TenantResource('tripStop')
  @ApiOperation({
    summary: 'ส่ง event เดียวทันที (ออนไลน์) — shortcut ของ batch 1 รายการ',
    description:
      'body = รายการหนึ่งของ `events[]` (จุดจาก path) · ผลรูปเดียวกับ `results[]` ของ batch: 201 `applied`/`conflict`, 200 `duplicate` · ' +
      'ถูกปฏิเสธ = problem ตามปกติ (404/409/422) · กดถึง/ปิดงานนอกรัศมี geofence ต้องมี `reasonCodeId` (เตือนไม่บล็อก)',
  })
  @ApiHeader({ name: 'X-App-Version', required: false })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiResponse({ status: 201, type: DriverSyncResultDto, description: 'บันทึกใหม่' })
  @ApiOkResponse({ type: DriverSyncResultDto, description: 'ส่งซ้ำ (clientEventId เดิม) — ผลเดิม' })
  @ApiProblems(D401, D403, D404, D409, D422)
  async event(
    @Param('id') id: string,
    @Body() body: DriverStopEventDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DriverSyncResultDto> {
    const r = await this.sync.single(decodeIdOr404('tripStop', id), body, {
      appHeader: req.header('x-app-version'),
      pod: false,
    });
    if (r.status === 'duplicate') res.status(200);
    return r;
  }

  @AllowReadOnlyTenant()
  @Post('stops/:id/pod')
  @HttpCode(201)
  @DriverApp()
  @TenantResource('tripStop')
  @ApiOperation({
    summary: 'ปิดงานจุดส่งพร้อมหลักฐานส่ง (ePOD) ต่อ DO',
    description:
      'docs/01 §5.5: event `COMPLETE` (หรือ `FAIL`) + `pods[]` (หลักฐานต่อ DO ที่ส่งที่จุดนี้ — ชื่อช่องเดียวกับ `PUT /v1/delivery-orders/{id}/pod`) ในคำขอเดียว · ' +
      'ตรวจกับ checklist POD ของลูกค้า: ขาด → **422 `pod_incomplete`** + `missing[]` (ไม่บันทึกทั้ง event และหลักฐาน) ' +
      'ยกเว้น `attachmentsPending > 0` (ไฟล์ตามมาทีหลัง) → บันทึกเป็น PARTIAL · DO มีหลักฐานแล้ว → 409 `pod_exists` · ' +
      'การปิดงานไม่มีผล (ขัดลำดับ/มาหลังปิด) → `conflict` เก็บหลักฐานไว้ใน event รอผู้จัดรถ · domain_event `pod.captured` / webhook `stop.*` จาก projection เดิม',
  })
  @ApiHeader({ name: 'X-App-Version', required: false })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiResponse({ status: 201, type: DriverSyncResultDto, description: 'บันทึกใหม่' })
  @ApiOkResponse({ type: DriverSyncResultDto, description: 'ส่งซ้ำ (clientEventId เดิม) — ผลเดิม' })
  @ApiProblems(D401, D403, D404, D409, {
    ...D422,
    examples: {
      ...D422.examples,
      pod_incomplete: P('pod_incomplete', {
        instance: '/v1/driver/stops/stp_3f2a…/pod',
        errors: [{ field: 'pods.0', code: 'required', message: 'SIGNATURE signature is required' }],
        missing: [{ key: 'signature', type: 'SIGNATURE', code: 'required' }],
      }),
    },
  })
  async pod(
    @Param('id') id: string,
    @Body() body: DriverStopEventDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DriverSyncResultDto> {
    const r = await this.sync.single(decodeIdOr404('tripStop', id), body, {
      appHeader: req.header('x-app-version'),
      pod: true,
    });
    if (r.status === 'duplicate') res.status(200);
    return r;
  }
}
