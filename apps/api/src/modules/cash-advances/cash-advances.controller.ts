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
  CashAdvanceDto,
  CashAdvanceListQuery,
  CashAdvancePageDto,
  CashAdvanceReasonDto,
  CashAdvanceSummaryDto,
  CreateCashAdvanceDto,
  CreateCashAdvanceMovementDto,
  SubmitCashAdvanceDto,
} from './cash-advance.dto';
import { CashAdvancesService } from './cash-advances.service';

const IF_MATCH = {
  name: 'If-Match',
  required: false,
  description: 'ETag (version) — ไม่ตรง → 412',
};

/**
 * เงินเบิกคนขับ (P2D-ST5-T04 — docs/04 F7 Cash advance, E2 M8, E2.3 F7 · หน้าเว็บ "เงินเบิกคนขับ" ต้นแบบ v4 `adv`)
 * สิทธิ์ [DECISION spec/12 §3 — A3 ไม่มีแถวนี้ ใช้แถว Settlement]: อ่าน `cash-advances:read` ·
 * บันทึกเบิก/ส่งเคลียร์/จ่ายเพิ่ม/รับคืน/ยกเลิก `cash-advances:write` · อนุมัติ/ตีกลับ `cash-advances:approve` (ผู้ส่งเคลียร์ทำเองไม่ได้)
 */
@ApiTags('cash-advances')
@ApiBearerAuth()
@Controller('cash-advances')
export class CashAdvancesController {
  constructor(private readonly svc: CashAdvancesService) {}

  @Get()
  @RequireScope('cash-advances:read')
  @ApiOperation({ summary: 'รายการเงินเบิกคนขับ (ใหม่สุดก่อน) — กรองสถานะ/คนขับ/เที่ยว' })
  @ApiProblems(T403('cash-advances:read'), T422)
  @ApiOkResponse({ type: CashAdvancePageDto })
  list(@Query() q: CashAdvanceListQuery): Promise<CashAdvancePageDto> {
    return this.svc.list(q);
  }

  /** ตัวนับหน้า (KPI + แท็บ) — ประกาศก่อน `:id` */
  @Get('summary')
  @RequireScope('cash-advances:read')
  @ApiOperation({ summary: 'จำนวนต่อสถานะ + ยอดเบิกค้าง (การ์ดสรุปหน้าเงินเบิกคนขับ)' })
  @ApiProblems(T403('cash-advances:read'))
  @ApiOkResponse({ type: CashAdvanceSummaryDto })
  summary(): Promise<CashAdvanceSummaryDto> {
    return this.svc.summary();
  }

  @Post()
  @RequireScope('cash-advances:write')
  @ApiOperation({
    summary: 'บันทึกเบิกเงิน = สร้างเงินเบิก + บันทึกจ่ายให้คนขับ → "เบิกแล้ว" (เลข ADV)',
    description:
      'คนขับของบริษัทเท่านั้น (คนขับรถร่วม → 422 `driver_not_employee`) · ไม่หักค่าเที่ยว (DR-17)',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiProblems(T403('cash-advances:write'), T422)
  @ApiCreatedResponse({ type: CashAdvanceDto })
  async create(
    @Body() body: CreateCashAdvanceDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CashAdvanceDto> {
    const out = await this.svc.create(body, apiOrigin(req));
    setEtag(res, out.version);
    return out;
  }

  @Get(':id')
  @TenantResource('cashAdvance')
  @RequireScope('cash-advances:read')
  @ApiProblems(T403('cash-advances:read'), T404)
  @ApiOkResponse({ type: CashAdvanceDto })
  async get(
    @Param('id') id: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CashAdvanceDto> {
    const out = await this.svc.get(decodeIdOr404('cashAdvance', id), apiOrigin(req));
    setEtag(res, out.version);
    return out;
  }

  @Post(':id/submit')
  @HttpCode(200)
  @TenantResource('cashAdvance')
  @RequireScope('cash-advances:write')
  @ApiOperation({
    summary: 'ส่งเคลียร์ค่าใช้จ่าย (เบิกแล้ว/รอเคลียร์ → รออนุมัติ)',
    description:
      'ส่งรายการค่าใช้จ่ายที่กรอกในเว็บทั้งชุด (มี id = แก้ · ไม่มี = เพิ่ม · รายการเดิมที่ไม่ส่งมา = ยกเลิกเก็บประวัติ) · ' +
      'ใบเสร็จไม่บังคับ (ไม่มี = ผู้อนุมัติยืนยันด้วยเหตุผล) · ต้องมีค่าใช้จ่ายอย่างน้อย 1 รายการ',
  })
  @ApiHeader(IF_MATCH)
  @ApiProblems(T403('cash-advances:write'), T404, T409('invalid_state_transition'), T412, T422)
  @ApiOkResponse({ type: CashAdvanceDto })
  async submit(
    @Param('id') id: string,
    @Body() body: SubmitCashAdvanceDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CashAdvanceDto> {
    const out = await this.svc.submit(
      decodeIdOr404('cashAdvance', id),
      body,
      expectedVersion(req),
      apiOrigin(req),
    );
    setEtag(res, out.version);
    return out;
  }

  @Post(':id/approve')
  @HttpCode(200)
  @TenantResource('cashAdvance')
  @RequireScope('cash-advances:approve')
  @ApiOperation({
    summary:
      'อนุมัติการเคลียร์ (รออนุมัติ → เคลียร์แล้ว) — เหตุผล ≥ 10 ตัวอักษร · ผู้ส่งเคลียร์อนุมัติเองไม่ได้',
  })
  @ApiHeader(IF_MATCH)
  @ApiProblems(T403('cash-advances:approve'), T404, T409('invalid_state_transition'), T412, T422)
  @ApiOkResponse({ type: CashAdvanceDto })
  approve(
    @Param('id') id: string,
    @Body() body: CashAdvanceReasonDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CashAdvanceDto> {
    return this.decide('approve', id, body, req, res);
  }

  @Post(':id/return')
  @HttpCode(200)
  @TenantResource('cashAdvance')
  @RequireScope('cash-advances:approve')
  @ApiOperation({
    summary:
      'ตีกลับให้แก้ (รออนุมัติ → รอเคลียร์) — เหตุผล ≥ 10 ตัวอักษร · ผู้ส่งเคลียร์ตีกลับเองไม่ได้',
  })
  @ApiHeader(IF_MATCH)
  @ApiProblems(T403('cash-advances:approve'), T404, T409('invalid_state_transition'), T412, T422)
  @ApiOkResponse({ type: CashAdvanceDto })
  returnBack(
    @Param('id') id: string,
    @Body() body: CashAdvanceReasonDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CashAdvanceDto> {
    return this.decide('return', id, body, req, res);
  }

  @Post(':id/movements')
  @HttpCode(200)
  @TenantResource('cashAdvance')
  @RequireScope('cash-advances:write')
  @ApiOperation({
    summary: 'บันทึกรับคืนจากคนขับ (REFUND — คืนบางส่วนได้) / จ่ายเพิ่มให้คนขับ (PAYOUT)',
    description:
      'รับคืน ≤ ยอดที่คนขับต้องคืน (`amounts.refundDue`) · จ่ายเพิ่มหลังเคลียร์แล้ว ≤ `amounts.topUpDue` · เกิน → 422 พร้อม `due`',
  })
  @ApiHeader(IF_MATCH)
  @ApiProblems(T403('cash-advances:write'), T404, T409('invalid_state_transition'), T412, T422)
  @ApiOkResponse({ type: CashAdvanceDto })
  async movement(
    @Param('id') id: string,
    @Body() body: CreateCashAdvanceMovementDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CashAdvanceDto> {
    const out = await this.svc.addMovement(
      decodeIdOr404('cashAdvance', id),
      body,
      expectedVersion(req),
      apiOrigin(req),
    );
    setEtag(res, out.version);
    return out;
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @TenantResource('cashAdvance')
  @RequireScope('cash-advances:write')
  @ApiOperation({
    summary:
      'ยกเลิกเงินเบิกที่บันทึกผิด (เบิกแล้ว/รอเคลียร์ ที่ยังไม่มีค่าใช้จ่าย/การคืน/จ่ายเพิ่ม) — เหตุผล ≥ 10 ตัวอักษร',
  })
  @ApiHeader(IF_MATCH)
  @ApiProblems(T403('cash-advances:write'), T404, T409('invalid_state_transition'), T412, T422)
  @ApiOkResponse({ type: CashAdvanceDto })
  async cancel(
    @Param('id') id: string,
    @Body() body: CashAdvanceReasonDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CashAdvanceDto> {
    const out = await this.svc.cancel(
      decodeIdOr404('cashAdvance', id),
      body.reason,
      expectedVersion(req),
      apiOrigin(req),
    );
    setEtag(res, out.version);
    return out;
  }

  private async decide(
    action: 'approve' | 'return',
    id: string,
    body: CashAdvanceReasonDto,
    req: Request,
    res: Response,
  ): Promise<CashAdvanceDto> {
    const out = await this.svc.decide(
      decodeIdOr404('cashAdvance', id),
      action,
      body.reason,
      expectedVersion(req),
      apiOrigin(req),
    );
    setEtag(res, out.version);
    return out;
  }
}
