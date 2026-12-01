import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { RequireScope, TenantResource } from '../../common/decorators';
import { expectedVersion, setEtag } from '../../common/etag';
import { decodeIdOr404 } from '../../common/ids';
import { ApiProblems } from '../../common/problem.dto';
import { apiOrigin } from '../documents/documents.controller';
import { T403, T404, T409, T412, T422 } from '../trips/trip-problems';
import {
  CreateFuelLogDto,
  FuelLogDto,
  FuelLogListQuery,
  FuelLogPageDto,
  FuelLogReasonDto,
  FuelLogSummaryDto,
} from './fuel-log.dto';
import { FuelLogsService } from './fuel-logs.service';

const IF_MATCH = {
  name: 'If-Match',
  required: false,
  description: 'ETag (version) — ไม่ตรง → 412',
};

/**
 * น้ำมัน/ค่าใช้จ่ายเดินรถ (P2D-ST5-T06 — docs/04 B2 ส่วน 6 · docs/01 §3.8 `fuel_log` · หน้าเว็บ "น้ำมันและค่าใช้จ่าย" ต้นแบบ v4 `fuel`)
 * สิทธิ์ [DECISION spec/12 §3 — A3 ไม่มีแถว fleet]: อ่าน `fuel-logs:read` · บันทึก `fuel-logs:write` ·
 * ตรวจแล้ว/แจ้งผิดปกติ `fuel-logs:approve` (ผู้บันทึกตัดสินรายการของตนไม่ได้)
 */
@ApiTags('fuel-logs')
@ApiBearerAuth()
@Controller('fuel-logs')
export class FuelLogsController {
  constructor(private readonly svc: FuelLogsService) {}

  @Get()
  @RequireScope('fuel-logs:read')
  @ApiOperation({
    summary:
      'รายการบันทึกน้ำมัน/ค่าใช้จ่ายเดินรถ (วันที่เติมใหม่สุดก่อน) — กรองประเภท/สถานะ/ที่มา/ผิดปกติ/ทะเบียน/คนขับ/ปั๊ม',
  })
  @ApiProblems(T403('fuel-logs:read'), T422)
  @ApiOkResponse({ type: FuelLogPageDto })
  list(@Query() q: FuelLogListQuery, @Req() req: Request): Promise<FuelLogPageDto> {
    return this.svc.list(q, apiOrigin(req));
  }

  /** ตัวนับหน้า (KPI + แท็บ) — ประกาศก่อน `:id` */
  @Get('summary')
  @RequireScope('fuel-logs:read')
  @ApiOperation({
    summary: 'KPI เดือนนี้ (ลิตร / บาท / กม.ต่อลิตรเฉลี่ย) + รายการผิดปกติ + จำนวนต่อแท็บ',
  })
  @ApiProblems(T403('fuel-logs:read'))
  @ApiOkResponse({ type: FuelLogSummaryDto })
  summary(): Promise<FuelLogSummaryDto> {
    return this.svc.summary();
  }

  @Post()
  @RequireScope('fuel-logs:write')
  @ApiOperation({
    summary: 'บันทึกเติมน้ำมัน / ค่าใช้จ่ายเดินรถด้วยมือ → "รอตรวจ" (เลข FX)',
    description:
      'กม./ลิตร คิดเมื่อเต็มถังและมีเลขไมล์ (เทียบเต็มถังครั้งก่อน) · ผิดปกติ (ลิตรเกินถัง/เลขไมล์ถอยหลัง/ชนิดน้ำมันไม่ตรง/กม.ต่อลิตรเบี่ยง > 20%) = เตือน ไม่บล็อก · ' +
      'ระบุ `cashAdvanceId` = ผูกเป็นค่าใช้จ่ายของเงินเบิก (ยอดคงเหลือลดเมื่อตรวจแล้ว) · ยอดตามที่กรอก (ไม่แยก VAT)',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiProblems(T403('fuel-logs:write'), T422)
  @ApiCreatedResponse({ type: FuelLogDto })
  async create(
    @Body() body: CreateFuelLogDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<FuelLogDto> {
    const out = await this.svc.create(body, apiOrigin(req));
    setEtag(res, out.version);
    return out;
  }

  @Get(':id')
  @TenantResource('fuelLog')
  @RequireScope('fuel-logs:read')
  @ApiProblems(T403('fuel-logs:read'), T404)
  @ApiOkResponse({ type: FuelLogDto })
  async get(
    @Param('id') id: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<FuelLogDto> {
    const out = await this.svc.get(decodeIdOr404('fuelLog', id), apiOrigin(req));
    setEtag(res, out.version);
    return out;
  }

  @Post(':id/approve')
  @HttpCode(200)
  @TenantResource('fuelLog')
  @RequireScope('fuel-logs:approve')
  @ApiOperation({
    summary: 'ตรวจแล้ว (รอตรวจ → อนุมัติ) — ลงต้นทุนรถ 1 แถว + เลขไมล์ · เหตุผล ≥ 10 ตัวอักษร',
    description:
      'รถบริษัท → `vehicle_cost` หมวดตามประเภท (อนุมัติซ้ำ = 409 ไม่สร้างเพิ่ม) · เลขไมล์ลงประวัติ source FUEL_LOG (ผิดลำดับเวลา = ไม่ลง) · ' +
      'ผูกเงินเบิก = ค่าใช้จ่ายของเงินเบิกอนุมัติด้วย · ผู้บันทึกตรวจเองไม่ได้ (403 `self_approval_forbidden`)',
  })
  @ApiHeader(IF_MATCH)
  @ApiProblems(T403('fuel-logs:approve'), T404, T409('invalid_state_transition'), T412, T422)
  @ApiOkResponse({ type: FuelLogDto })
  approve(
    @Param('id') id: string,
    @Body() body: FuelLogReasonDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<FuelLogDto> {
    return this.decide('approve', id, body, req, res);
  }

  @Post(':id/reject')
  @HttpCode(200)
  @TenantResource('fuelLog')
  @RequireScope('fuel-logs:approve')
  @ApiOperation({
    summary:
      'แจ้งผิดปกติ / ตีกลับ (รอตรวจ → ตีกลับ) — ไม่ลงต้นทุนรถ · เหตุผล ≥ 10 ตัวอักษร (ข้อความถึงคนขับ)',
  })
  @ApiHeader(IF_MATCH)
  @ApiProblems(T403('fuel-logs:approve'), T404, T409('invalid_state_transition'), T412, T422)
  @ApiOkResponse({ type: FuelLogDto })
  reject(
    @Param('id') id: string,
    @Body() body: FuelLogReasonDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<FuelLogDto> {
    return this.decide('reject', id, body, req, res);
  }

  private async decide(
    action: 'approve' | 'reject',
    id: string,
    body: FuelLogReasonDto,
    req: Request,
    res: Response,
  ): Promise<FuelLogDto> {
    const out = await this.svc.decide(
      decodeIdOr404('fuelLog', id),
      action,
      body.reason,
      expectedVersion(req),
      apiOrigin(req),
    );
    setEtag(res, out.version);
    return out;
  }
}
