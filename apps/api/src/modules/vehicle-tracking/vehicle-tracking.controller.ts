import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { DriverApp, RequireFeature, RequireScope, TenantResource } from '../../common/decorators';
import { decodeIdOr404 } from '../../common/ids';
import { PROBLEMS, ProblemException, type ProblemCode } from '../../common/problem';
import { ApiProblems } from '../../common/problem.dto';
import { isRealDate } from '../vehicle-documents/expiry';
import {
  DriverPositionBatchDto,
  DriverPositionBatchResultDto,
  DriverLocationStateDto,
  DriverLocationStateResultDto,
  TrackingBoardDto,
  TrackingBoardQuery,
  TripPositionsDto,
  TripPositionsQuery,
} from './vehicle-tracking.dto';
import { VehicleTrackingService } from './vehicle-tracking.service';

const P = (code: ProblemCode, instance: string, extra: Record<string, unknown> = {}) => ({
  type: `https://docs.tms.example/problems/${code}`,
  title: PROBLEMS[code].th,
  status: PROBLEMS[code].status,
  code,
  instance,
  requestId: 'b6a1c2d3-…',
  ...extra,
});
const TRACK403 = (instance: string) => ({
  status: 403,
  description: 'ไม่มีสิทธิ์ (`trips:read`) · แพ็กเกจไม่มีโมดูลติดตามรถ (`track`)',
  examples: {
    permission_denied: P('permission_denied', instance, {
      module: 'trips',
      action: 'read',
      required: ['trips:read'],
    }),
    feature_not_in_plan: P('feature_not_in_plan', instance, { featureKey: 'track' }),
  },
});

/**
 * P2D-ST6-T04 (ส่วน server) ตำแหน่งจากแอปคนขับ (docs/04 E2.2 GPS adaptive / Background location · spec/04 §1 §4 · DRV-242)
 * แอปส่งเฉพาะช่วงมีเที่ยว `IN_PROGRESS` — server ตรวจซ้ำ (ไม่ใช่เที่ยวของตน/ไม่ได้วิ่ง = rejected ต่อจุด)
 */
@ApiTags('driver')
@ApiBearerAuth()
@Controller('driver')
export class DriverPositionsController {
  constructor(private readonly tracking: VehicleTrackingService) {}

  @Post('positions')
  @HttpCode(207)
  @DriverApp()
  @ApiOperation({
    summary: 'ส่งตำแหน่งรถจากแอปคนขับ (batch ≤ 100 จุด) — ผลต่อจุด',
    description:
      'แอปส่งเป็นชุด (ค่าแนะนำทุก 2 นาที/50 จุด — docs/04 E2.2) เฉพาะช่วงที่มีเที่ยว `IN_PROGRESS` (DRV-242) · ' +
      'แต่ละจุดอ้างเที่ยว (`tripId`) — รถ = รถของเที่ยว (ไม่รับจาก body) · เก็บลง `vehicle_position` แหล่ง `driver_app` พร้อม `occurredAt` (เครื่อง) + `receivedAt` (server) · ' +
      'ตอบ **207** `results[]` เรียงตามที่ส่ง: `applied` บันทึก · `duplicate` จุดเดิม (รถ + `occurredAt` เดียวกัน) เคยรับแล้ว — ส่งซ้ำได้ปลอดภัย · ' +
      '`rejected` + `error`: รูปแบบผิด / `occurredAt` อนาคตเกิน 5 นาที (`in_future`) / ไม่ใช่เที่ยวที่ตนเป็นคนขับหลักหรือสำรอง (`not_found`) / ' +
      'เที่ยวไม่ได้วิ่ง (`trip_not_in_progress` — ยกเว้นจุดจากคิวที่เกิดระหว่างปล่อยรถถึงเวลาจบเที่ยว) · **ไม่ใช่ transaction เดียว**: จุดที่ผ่านบันทึกแม้จุดอื่นถูกปฏิเสธ · ' +
      'เก็บ ≥ 90 วันนับจากเวลารับ (`retention.gpsLogDays`) · ไม่มี webhook รายจุด (spec/04 §1 §7)',
  })
  @ApiResponse({ status: 207, type: DriverPositionBatchResultDto, description: 'ผลต่อจุด' })
  @ApiProblems(
    {
      status: 401,
      description: 'token หมดอายุ / เครื่องถูกเพิกถอน / คนขับถูกปิดใช้งาน',
      examples: { unauthorized: P('unauthorized', '/v1/driver/positions') },
    },
    {
      status: 403,
      description:
        'ไม่ใช่ token แอปคนขับ · บริษัทไม่ได้เปิดแอปคนขับ / ระงับ / หมดวันใช้งาน / อ่านอย่างเดียว',
      examples: {
        permission_denied: P('permission_denied', '/v1/driver/positions', {
          module: 'driver',
          action: 'app',
          required: ['driver'],
        }),
        driver_app_not_enabled: P('driver_app_not_enabled', '/v1/driver/positions'),
        driver_tenant_unavailable: P('driver_tenant_unavailable', '/v1/driver/positions'),
      },
    },
    {
      status: 422,
      description: 'body ผิดรูปแบบทั้งก้อน / ไม่มีจุด / เกิน 100 จุด',
      examples: {
        validation_failed: P('validation_failed', '/v1/driver/positions', {
          errors: [{ field: 'positions', code: 'arrayMaxSize', message: '…' }],
        }),
      },
    },
  )
  positions(@Body() body: DriverPositionBatchDto): Promise<DriverPositionBatchResultDto> {
    return this.tracking.ingest(body);
  }

  @Put('location-state')
  @DriverApp()
  @ApiOperation({
    summary: 'รายงานสถานะสิทธิ์/ระบบตำแหน่งของเครื่อง (DRV-243)',
    description:
      'แอปเรียกเมื่อเริ่มใช้งาน กลับมาหน้าจอ และเมื่อสิทธิ์ตำแหน่ง/ระบบตำแหน่งของเครื่องเปลี่ยน · เก็บค่าล่าสุด**ต่อเครื่อง** ' +
      '(`occurredAt` เครื่อง + เวลารับของ server) · รายงานที่เก่ากว่าค่าที่เก็บไม่ทับ (`applied: false`) — ส่งซ้ำได้ปลอดภัย · ' +
      'ไม่ใช่ `ON` → ผู้จ่ายงานเห็นป้าย "คนขับปิดตำแหน่ง" บนหน้าติดตามรถ (`GET /v1/tracking/vehicles` `driverLocation`) · ' +
      'คนขับยังใช้แอปได้ (DRV-243) · ไม่มี webhook',
  })
  @ApiOkResponse({ type: DriverLocationStateResultDto })
  @ApiProblems(
    {
      status: 401,
      description: 'token หมดอายุ / เครื่องถูกเพิกถอน / คนขับถูกปิดใช้งาน',
      examples: { unauthorized: P('unauthorized', '/v1/driver/location-state') },
    },
    {
      status: 403,
      description:
        'ไม่ใช่ token แอปคนขับ · บริษัทไม่ได้เปิดแอปคนขับ / ระงับ / หมดวันใช้งาน / อ่านอย่างเดียว',
      examples: {
        permission_denied: P('permission_denied', '/v1/driver/location-state', {
          module: 'driver',
          action: 'app',
          required: ['driver'],
        }),
        driver_app_not_enabled: P('driver_app_not_enabled', '/v1/driver/location-state'),
      },
    },
    {
      status: 422,
      description: 'สถานะไม่รู้จัก / `occurredAt` ผิดรูปแบบหรืออนาคตเกิน 5 นาที',
      examples: {
        validation_failed: P('validation_failed', '/v1/driver/location-state', {
          errors: [{ field: 'occurredAt', code: 'in_future', message: '…' }],
        }),
      },
    },
  )
  locationState(@Body() body: DriverLocationStateDto): Promise<DriverLocationStateResultDto> {
    return this.tracking.reportLocationState(body);
  }
}

/** P2D-ST6-T05 หน้าติดตามรถ (spec/04 §1 EXE-A) — กระดานรถ/เที่ยววันนี้ */
@ApiTags('tracking')
@ApiBearerAuth()
@Controller('tracking')
export class TrackingBoardController {
  constructor(private readonly tracking: VehicleTrackingService) {}

  @Get('vehicles')
  @RequireFeature('track')
  @RequireScope('trips:read')
  @ApiOperation({
    summary: 'กระดานติดตามรถ — เที่ยววันนี้พร้อมตำแหน่งล่าสุด ETA และสถานะ',
    description:
      'เที่ยวของวันที่ `date` (ค่าเริ่ม วันนี้ เวลาไทย) ที่ปล่อยรถแล้ว (DISPATCHED → SETTLED ไม่รวมยกเลิก) + เที่ยวที่ยังวิ่ง (`IN_PROGRESS`) จากวันก่อนเมื่อดูวันนี้ · ' +
      'ต่อเที่ยว: รถ/คนขับ/ลูกค้า/จุดแวะ, ตำแหน่งล่าสุด (`position` — ไม่มี = ใช้ `lastEventType`/`lastEventAt` สถานะล่าสุดจาก event), ' +
      '`trackingState` + `flags` คำนวณตอนอ่าน (spec/04 §1: ล่าช้า = ETA เกินปลายช่วงนัด + 15 นาที · จอดนาน = ความเร็ว < 5 กม./ชม. ≥ 30 นาทีนอก geofence · ' +
      'ออกนอกเส้นทาง = ห่างเส้นทางแผน > 2 กม. ≥ 10 นาที (เฉพาะเที่ยวที่มี `plannedRoute`) · สัญญาณขาด = ไม่มีตำแหน่งใหม่ ≥ 30 นาที) · ' +
      '`etaAt` **โดยประมาณ** (ระยะเส้นตรง × 1.3 ÷ 50 กม./ชม. — ยังไม่มี routing provider) · ไม่มีราคา/ต้นทุน · ' +
      'แพ็กเกจต้องมีโมดูลติดตามรถ (`track`)',
  })
  @ApiProblems(TRACK403('/v1/tracking/vehicles'), {
    status: 422,
    description: 'วันที่ไม่ถูกต้อง',
    examples: {
      validation_failed: P('validation_failed', '/v1/tracking/vehicles', {
        errors: [
          { field: 'date', code: 'invalid_date', message: 'must be a real date (YYYY-MM-DD)' },
        ],
      }),
    },
  })
  @ApiOkResponse({ type: TrackingBoardDto })
  board(@Query() q: TrackingBoardQuery): Promise<TrackingBoardDto> {
    if (q.date !== undefined && !isRealDate(q.date))
      throw new ProblemException('validation_failed', undefined, [
        { field: 'date', code: 'invalid_date', message: 'must be a real date (YYYY-MM-DD)' },
      ]);
    return this.tracking.board(q);
  }
}

/** P2D-ST6-T05 เส้นวิ่งจริงของเที่ยว (EXE-016 — ตำแหน่งที่เก็บจริงเท่านั้น) */
@ApiTags('tracking')
@ApiBearerAuth()
@Controller('trips')
export class TripPositionsController {
  constructor(private readonly tracking: VehicleTrackingService) {}

  @Get(':id/positions')
  @TenantResource('trip')
  @RequireFeature('track')
  @RequireScope('trips:read')
  @ApiOperation({
    summary: 'เส้นวิ่งจริงของเที่ยว (ตำแหน่งที่เก็บ เรียงตามเวลา)',
    description:
      'ตำแหน่งของเที่ยวเรียง `occurredAt` จากเก่าไปใหม่ — pagination มาตรฐาน (`limit` ค่าเริ่ม 1,000 สูงสุด 5,000 / `cursor` → `data`, `nextCursor`, `hasMore`; cursor = (occurredAt, ลำดับแถว)) + เส้นทางแผน (`plannedRoute` ถ้ามี) · ' +
      'ดึงส่วนเพิ่มด้วย `receivedAfter` (เวลาที่ server รับ — รวมจุดจากคิวออฟไลน์ที่มาช้า) · ' +
      'ใช้ย้อนดูเส้นทางในหน้าติดตามรถ · ไม่มีจุด = `items: []` (ปุ่มย้อนดูปิด) · แพ็กเกจต้องมีโมดูลติดตามรถ (`track`)',
  })
  @ApiProblems(
    TRACK403('/v1/trips/trp_3f2a…/positions'),
    {
      status: 422,
      description: 'cursor ไม่ถูกต้อง / limit เกิน',
      examples: {
        validation_failed: P('validation_failed', '/v1/trips/trp_3f2a…/positions', {
          errors: [{ field: 'cursor', code: 'invalid_cursor', message: 'cursor is invalid' }],
        }),
      },
    },
    {
      status: 404,
      description: 'ไม่พบเที่ยว (รวมของบริษัทอื่น)',
      examples: { not_found: P('not_found', '/v1/trips/trp_3f2a…/positions') },
    },
  )
  @ApiOkResponse({ type: TripPositionsDto })
  trail(@Param('id') id: string, @Query() q: TripPositionsQuery): Promise<TripPositionsDto> {
    return this.tracking.trail(decodeIdOr404('trip', id), q);
  }
}
