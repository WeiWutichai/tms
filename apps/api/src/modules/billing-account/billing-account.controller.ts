import { Body, Controller, Get, Param, Put, Req, Res, StreamableFile } from '@nestjs/common';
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
  constructor(private readonly svc: BillingAccountService) {}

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
}
