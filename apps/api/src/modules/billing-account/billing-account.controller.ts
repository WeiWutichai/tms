import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Req,
  Res,
  StreamableFile,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { LiveOnly, RequireScope, TenantResource } from '../../common/decorators';
import { expectedVersion, setEtag } from '../../common/etag';
import { decodeIdOr404 } from '../../common/ids';
import {
  BillingContactDto,
  BillingDocumentListDto,
  BillingSummaryDto,
  PutBillingContactDto,
} from './billing-account.dto';
import { BillingAccountService } from './billing-account.service';
import {
  CancelResultDto,
  CancelSubscriptionDto,
  ChangePlanDto,
  PlanChangeResultDto,
  PlanOptionsDto,
  UndoCancelDto,
} from './plan-change.dto';
import { PlanChangeService } from './plan-change.service';

/**
 * แพ็กเกจและการเรียกเก็บเงินค่าบริการ TMS ของบริษัท (P1-ST3-T03; spec/01 §8 · docs/02 §5) — API เดียวกับหน้าเว็บ (API-first)
 * - ดู: `billing:read` (billing.view — owner, admin, accounting) · แก้ข้อมูลผู้ซื้อ: `billing:write` (billing.manage — owner, admin)
 * - คนละเรื่องกับใบแจ้งหนี้ที่บริษัทออกให้ลูกค้าของตัวเอง (`/v1/invoices`, `/v1/billing-notes`)
 */
@ApiTags('billing-account')
// sandbox (key tk_test_ / ผู้ใช้สลับโหมด) → 403 `billing_sandbox_unavailable` [DECISION — lead 29 พ.ย. 2569, ย้อนได้ — spec/12 §3]
@LiveOnly('billing_sandbox_unavailable')
@ApiBearerAuth()
@Controller('billing')
export class BillingAccountController {
  constructor(
    private readonly svc: BillingAccountService,
    private readonly plans: PlanChangeService,
  ) {}

  @Get('summary')
  @RequireScope('billing:read')
  @ApiOperation({
    summary: 'แพ็กเกจปัจจุบัน การใช้งานเดือนนี้ ประมาณการบิล ตารางโมดูล และช่องทางชำระ',
    description:
      'ราคาตามเวอร์ชันของบริษัท (grandfather — `plan.keptPrice`) · รถ active ตามเวลาไทย (P1-ST1-T06) · ' +
      'ประมาณการ = `estimateMonthlyBill` ของ @tms/domain (ยอดก่อน VAT · VAT เป็นประมาณการ ไม่ใช่เอกสารภาษี) · ' +
      'โมดูล = ฟีเจอร์ที่ขายในเฟส 1 พร้อมสถานะ included / addon / grant / addon_available / locked / revoked',
  })
  @ApiOkResponse({ type: BillingSummaryDto })
  summary(): Promise<BillingSummaryDto> {
    return this.svc.summary();
  }

  @Get('invoices')
  @RequireScope('billing:read')
  @ApiOperation({
    summary: 'เอกสารจากผู้ให้บริการระบบ (ใบแจ้งหนี้/ใบกำกับค่าบริการ TMS ของบริษัท)',
    description:
      'ฝ่ายการเงินของผู้ให้บริการออกเอกสารจากระบบบัญชีของตัวเองแล้วบันทึกเข้ามา (R-03) · ไม่รวมใบที่ยกเลิก · ใหม่ก่อน · สูงสุด 120 ใบ',
  })
  @ApiOkResponse({ type: BillingDocumentListDto })
  async invoices(): Promise<BillingDocumentListDto> {
    return { data: await this.svc.documents() };
  }

  @Get('invoices/:id/pdf')
  @RequireScope('billing:read')
  @TenantResource('platformInvoice')
  @ApiOperation({ summary: 'ดาวน์โหลด PDF ของเอกสารจากผู้ให้บริการระบบ' })
  @ApiProduces('application/pdf')
  @ApiOkResponse({ description: 'application/pdf' })
  async pdf(
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const f = await this.svc.pdf(decodeIdOr404('platformInvoice', id));
    const name = f.filename.replace(/[^\w.\-]/g, '_');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    return new StreamableFile(f.data);
  }

  @Get('contact')
  @RequireScope('billing:read')
  @ApiOperation({
    summary: 'ข้อมูลผู้ซื้อบนเอกสารค่าบริการ + อีเมลรับเอกสาร',
    description:
      'ยังไม่เคยบันทึก (`isDefault`) = ค่าเริ่มจากนิติบุคคลแรกของบริษัท + อีเมลเจ้าของ · ETag = version',
  })
  @ApiOkResponse({ type: BillingContactDto })
  async contact(@Res({ passthrough: true }) res: Response): Promise<BillingContactDto> {
    const r = await this.svc.contact();
    setEtag(res, r.version);
    return r.dto;
  }

  @Put('contact')
  @RequireScope('billing:write')
  @ApiOperation({
    summary: 'บันทึกข้อมูลผู้ซื้อบนเอกสารค่าบริการ + อีเมลรับเอกสาร',
    description:
      'ชื่อ · เลขผู้เสียภาษี 13 หลัก (ตรวจเลขตรวจสอบ) · สาขา 5 หลัก · ที่อยู่ · อีเมล 1–5 รายการ · ลง audit log · ' +
      'มีผลกับเอกสารที่ฝ่ายการเงินออกครั้งถัดไป (เอกสารที่ออกแล้วไม่เปลี่ยน)',
  })
  @ApiHeader({ name: 'If-Match', required: false, description: 'ETag จาก GET — ไม่ตรง → 412' })
  @ApiOkResponse({ type: BillingContactDto })
  async putContact(
    @Body() body: PutBillingContactDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<BillingContactDto> {
    const r = await this.svc.putContact(body, expectedVersion(req));
    setEtag(res, r.version);
    return r.dto;
  }

  @Get('plan-options')
  @RequireScope('billing:read')
  @ApiOperation({
    summary:
      'ตัวเลือกใน dialog "เปลี่ยนแพ็กเกจ" — ทุกแพ็กเกจพร้อมผลของการเปลี่ยน (P1-ST3-T05 · PLT-092)',
    description:
      'อัปเกรด = มีผลทันที + ประมาณการแบ่งตามวัน (`proration` — วันที่ d ของเดือน: แพ็กเกจเดิม d−1 วัน, แพ็กเกจใหม่ วันที่ d ถึงสิ้นเดือน) · ' +
      'ดาวน์เกรด = มีผลต้นรอบบิลถัดไป + ฟีเจอร์/โควตาที่จะเสีย (`lostFeatures`) + รายการที่เกินโควตาใหม่ (`overQuota`) · ' +
      'ทดลองใช้ = เลือกแพ็กเกจมีผลทันที ยังไม่คิดเงิน · ยอดทั้งหมดเป็นประมาณการก่อน VAT (ไม่ใช่เอกสารภาษี)',
  })
  @ApiOkResponse({ type: PlanOptionsDto })
  planOptions(): Promise<PlanOptionsDto> {
    return this.plans.options();
  }

  @Post('plan-change')
  @HttpCode(200)
  @RequireScope('billing:write')
  @ApiOperation({
    summary: 'เปลี่ยนแพ็กเกจ (อัปเกรดทันที / ดาวน์เกรดรอบถัดไป / เลือกแพ็กเกจระหว่างทดลองใช้)',
    description:
      'อัปเกรด: `tenant.planCode` + subscription เปลี่ยนทันที ฟีเจอร์ใหม่ใช้ได้ทันที · ดาวน์เกรด: ตั้ง `nextPlanVersion` มีผลต้นเดือนถัดไป (เวลาไทย) · ' +
      'ส่งแพ็กเกจปัจจุบัน = ยกเลิกดาวน์เกรดที่รอ (หรือยืนยันแพ็กเกจระหว่างทดลองใช้) · ' +
      'ทดลองใช้: เลือกแพ็กเกจ = ครบทดลองใช้แล้วเริ่มรอบบิล (active — รอชำระงวดแรก) · ' +
      '409 `plan_change_unavailable` (`reason`: status / annual / contact_sales / price_migration_pending) · 409 `subscription_cancel_pending` · ลง audit log',
  })
  @ApiOkResponse({ type: PlanChangeResultDto })
  changePlan(@Body() body: ChangePlanDto): Promise<PlanChangeResultDto> {
    return this.plans.changePlan(body.planCode);
  }

  @Post('cancel')
  @HttpCode(200)
  @RequireScope('billing:write')
  @ApiOperation({
    summary: 'ยกเลิกเมื่อครบรอบ (PLT-093)',
    description:
      'มีผลสิ้นรอบที่จ่ายแล้ว (รายเดือน = ต้นเดือนถัดไปเวลาไทย · ทดลองใช้ = วันหมดทดลอง · รายปี = สิ้นสัญญา) ใช้งานได้ตามปกติจนถึงวันนั้น · ' +
      'ไม่มีค่าปรับ · หลังยกเลิกเก็บข้อมูล `retentionDays` วัน (ส่งออกข้อมูลทั้งบริษัทได้ตลอดช่วงนั้น) · เหตุผลบังคับ (`other` ต้องมีข้อความ) · ' +
      'เฉพาะสถานะ active / trialing (อื่น ๆ → 409 `invalid_state_transition`) · ลง audit log',
  })
  @ApiOkResponse({ type: CancelResultDto })
  cancel(@Body() body: CancelSubscriptionDto): Promise<CancelResultDto> {
    return this.plans.cancel(body.reasonCode, body.reason || undefined);
  }

  @Post('cancel/undo')
  @HttpCode(200)
  @RequireScope('billing:write')
  @ApiOperation({
    summary: 'ยกเลิกการยกเลิก — แพ็กเกจต่ออายุตามปกติ',
    description: 'ไม่มีคำขอยกเลิก → 409 `invalid_state_transition` · ลง audit log พร้อมเหตุผล',
  })
  @ApiOkResponse({ type: CancelResultDto })
  undoCancel(@Body() body: UndoCancelDto): Promise<CancelResultDto> {
    return this.plans.undoCancel(body.reason || undefined);
  }
}
