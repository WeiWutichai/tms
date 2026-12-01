import { Body, Controller, Get, HttpCode, Patch, Query, Req, Res } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { DriverApp } from '../../common/decorators';
import { tryDecodeId } from '../../common/ids';
import { PROBLEMS, ProblemException, type ProblemCode } from '../../common/problem';
import { ApiProblems } from '../../common/problem.dto';
import {
  DriverChangeVehicleDto,
  DriverTodayDto,
  DriverTodayQueryDto,
  DriverVehicleChangeResultDto,
} from './driver-today.dto';
import { DriverTodayService, etagMatches, todayEtag } from './driver-today.service';
import { ActiveDriverMeter } from './active-driver-meter';
import { requestContext } from '../../common/request-context';

const P = (code: ProblemCode, extra: Record<string, unknown> = {}) => ({
  type: `https://docs.tms.example/problems/${code}`,
  title: PROBLEMS[code].th,
  status: PROBLEMS[code].status,
  code,
  instance: '/v1/driver/today',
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
  description: 'ไม่ใช่ token แอปคนขับ · บริษัทไม่ได้เปิดแอปคนขับ / ระงับ / หมดวันใช้งาน',
  examples: {
    permission_denied: P('permission_denied', {
      module: 'driver',
      action: 'app',
      required: ['driver'],
    }),
    driver_app_not_enabled: P('driver_app_not_enabled'),
  },
};
const D422 = (field: string, code: string) => ({
  status: 422,
  description: 'ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง',
  examples: {
    validation_failed: P('validation_failed', { errors: [{ field, code, message: '…' }] }),
  },
});

/** id ภายนอก → uuid · ผิดรูป = 422 invalid_reference (ไม่บอกว่ามีหรือไม่) */
const ref = (kind: 'vehicle' | 'reasonCode', id: string, field: string) => {
  const u = tryDecodeId(kind, id);
  if (!u)
    throw new ProblemException('validation_failed', undefined, [
      { field, code: 'invalid_reference', message: `${field} not found` },
    ]);
  return u;
};

/**
 * P2-ST2-T02 งานวันนี้ของแอปคนขับ (docs/01 §5.5) — scope `driver` เท่านั้น · เห็นเฉพาะเที่ยวของตัวเอง ±1 วัน (`DriverScope`)
 */
@ApiTags('driver')
@ApiBearerAuth()
@Controller('driver/today')
export class DriverTodayController {
  constructor(
    private readonly today: DriverTodayService,
    private readonly meter: ActiveDriverMeter,
  ) {}

  @Get()
  @DriverApp()
  @ApiOperation({
    summary:
      'งานวันนี้ของคนขับ (เที่ยว + จุดแวะ + สถานที่ + DO + checklist POD) — cache ไว้ใช้ออฟไลน์',
    description:
      'เที่ยวที่คนขับนี้เป็นคนขับหลักหรือคนขับสำรอง วันที่ เมื่อวาน/วันนี้/พรุ่งนี้ (เวลาไทย) สถานะตั้งแต่ ASSIGNED (รวมที่ถูกยกเลิก) · ' +
      'ในคำขอเดียว: จุดแวะ (สถานที่ พิกัด รัศมี geofence ผู้ติดต่อ) · DO + บรรทัดสินค้า · checklist POD ของลูกค้าต่อ DO · ' +
      'เบอร์ฝ่ายจัดรถ · เวลาเซิร์ฟเวอร์ · **ไม่มีราคาขาย/ราคาซื้อ/ต้นทุน และไม่มีที่อยู่ของลูกค้า/สถานที่นอกเที่ยว** · ' +
      'ETag ตามเนื้อหา (ไม่รวม `serverTime`) — ส่ง `If-None-Match` แล้วไม่เปลี่ยน → 304 ไม่มี body',
  })
  @ApiOkResponse({ type: DriverTodayDto, headers: { ETag: { description: 'ETag ตามเนื้อหา' } } })
  @ApiResponse({ status: 304, description: 'ไม่เปลี่ยนจาก `If-None-Match`' })
  @ApiHeader({ name: 'If-None-Match', required: false, description: 'ETag จากคำตอบก่อนหน้า' })
  @ApiProblems(D401, D403, D422('date', 'out_of_range'))
  async get(
    @Query() q: DriverTodayQueryDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DriverTodayDto | undefined> {
    const body = await this.today.today(q.date);
    // DR-18 กติกา `app_sync` (ค่าเริ่ม): ดึงงานสำเร็จ = sync จากแอป → นับคนขับ active ของเดือน (รวม 304)
    const ctx = requestContext.require();
    await this.meter.record(
      { tenantId: ctx.tenantId!, driverId: ctx.driver!.id, deviceRowId: ctx.driver!.deviceId },
      'app_sync',
    );
    const etag = todayEtag(body);
    res.setHeader('ETag', etag);
    // ข้อมูลส่วนตัวของคนขับ — ห้าม cache กลางทาง · ใช้ซ้ำได้ต่อเมื่อถามเซิร์ฟเวอร์ก่อน (If-None-Match)
    res.setHeader('Cache-Control', 'private, no-cache');
    if (etagMatches(req.header('if-none-match'), etag)) {
      res.status(304);
      return undefined;
    }
    return body;
  }

  /**
   * ไม่ติด `@AllowReadOnlyTenant()` — [DECISION — lead 30 พ.ย. 2569, ย้อนได้] เปลี่ยนรถ = แก้การจัดรถของเที่ยวที่ยังไม่ปล่อยรถ
   * (ตาราง 1.6: read_only สร้าง/จ่ายงานใหม่ไม่ได้ — ข้อยกเว้นของแอปคนขับคือปิดงานที่ออกวิ่งแล้ว + POD) → 403 `driver_tenant_unavailable`
   */
  @Patch('vehicle')
  @HttpCode(200)
  @DriverApp()
  @ApiOperation({
    summary: 'เปลี่ยนรถของวันนี้ + เหตุผล',
    description:
      'เปลี่ยนรถของเที่ยว**วันนี้**ที่คนขับนี้เป็นคนขับหลักและยังไม่ปล่อยรถ (ASSIGNED) ผ่านการจัดรถเดิม (`/trips/{id}/assign` แบบเปลี่ยนรถ) — ' +
      'กฎเอกสารรถ/ใบขับขี่/รถซ้อนเวลา (D-07) บังคับเหมือนผู้จัดรถ และคนขับยกเว้นกฎไม่ได้ (409 `assignment_blocked`) · ' +
      'รถต้องอยู่ใน `vehicleOptions` (รถประจำ + รถของเที่ยวตัวเอง ±1 วัน, READY) · รถซ้อนเวลากับเที่ยวของคนขับอื่น = บล็อก (`vehicle_overlap`) · ' +
      '409 `assignment_blocked` ของคนขับมีแค่ `blocks[].code` · ' +
      'ทุกเที่ยวเปลี่ยนพร้อมกัน (ไม่ผ่านเที่ยวใด = ไม่เปลี่ยนเลย) · เที่ยวที่ปล่อยรถแล้ว = `LOCKED` (docs/01 §4.2) · ' +
      'ไม่มีเที่ยวที่เปลี่ยนได้ / คนขับสำรองของเที่ยวใช้ไม่ได้แล้ว → 409 `driver_vehicle_change_unavailable` · audit `driver.vehicle_changed` + เหตุผลใน `trip.reassigned`',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiOkResponse({ type: DriverVehicleChangeResultDto })
  @ApiProblems(
    D401,
    {
      ...D403,
      examples: {
        ...D403.examples,
        driver_tenant_unavailable: P('driver_tenant_unavailable'),
      },
    },
    {
      status: 409,
      description: 'ไม่มีเที่ยวที่เปลี่ยนรถได้ / ติดกฎการจัดรถ',
      examples: {
        driver_vehicle_change_unavailable: P('driver_vehicle_change_unavailable', {
          lockedTrips: ['trp_…'],
        }),
        assignment_blocked: P('assignment_blocked', { blocks: [{ code: 'vehicle_overlap' }] }),
      },
    },
    D422('vehicleId', 'invalid_reference'),
  )
  async changeVehicle(@Body() body: DriverChangeVehicleDto): Promise<DriverVehicleChangeResultDto> {
    return this.today.changeVehicle({
      vehicleId: ref('vehicle', body.vehicleId, 'vehicleId'),
      reasonCodeId: ref('reasonCode', body.reasonCodeId, 'reasonCodeId'),
      note: body.note,
    });
  }
}
