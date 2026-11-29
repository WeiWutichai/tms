import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  StreamableFile,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import type { PlatformInvoice } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import type { Request, Response } from 'express';
import { Clock } from '../common/clock';
import { assertStepUp } from '../auth/step-up';
import { PlatformAuth, StepUpAlways } from '../common/decorators';
import { decodeIdOr404, encodeId, tryDecodeId } from '../common/ids';
import { ProblemException } from '../common/problem';
import { PrismaService } from '../db/prisma.service';
import { platformIdempotent } from './platform-idempotency';
import {
  PLATFORM_INVOICE_STATUSES,
  PlatformInvoiceService,
  UNPAID_STATUSES,
  type PlatformInvoiceStatus,
} from '../modules/platform-invoices/platform-invoice.service';
import { bangkokToday } from '../modules/vehicle-documents/expiry';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const MONEY = /^\d{1,12}(\.\d{1,2})?$/;

/** spec/01 §10 กติการ่วม (PLT-101): ทุกการกระทำมีเหตุผล ≥ 10 ตัว + audit */
class InvoiceReasonBody {
  @ApiProperty({ example: 'บันทึกใบแจ้งหนี้ค่าบริการประจำเดือน ต.ค. 2569', minLength: 10 })
  @Transform(trim)
  @IsString()
  @Length(10, 500) // ข้อเดียวทั้งสั้น/ยาว — body ว่างไม่คืน error maxLength (review)
  reason!: string;
}

export class RecordPlatformInvoiceDto extends InvoiceReasonBody {
  @ApiProperty({ example: 'ten_…', description: 'ลูกค้า (tenant)' })
  @IsString()
  @Matches(/^ten_[0-9a-f]{32}$/i)
  tenantId!: string;
  @ApiProperty({
    example: 'INV-2611-0012',
    description: 'เลขที่จากระบบบัญชีของ Innovera — TMS ไม่ออกเลขเอง (R-03)',
  })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  number!: string;
  @ApiProperty({ example: '2026-10', description: 'งวดค่าบริการ (YYYY-MM)' })
  @IsString()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/)
  period!: string;
  @ApiPropertyOptional({
    example: 'ค่าบริการ TMS ต.ค. 2569 · 24 คัน',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(300)
  description?: string | null;
  @ApiProperty({ example: '2026-11-01', format: 'date' })
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  issueDate!: string;
  @ApiProperty({ example: '2026-11-08', format: 'date' })
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  dueDate!: string;
  @ApiProperty({ example: '6720.00', description: 'ยอดก่อน VAT ตามเอกสาร' })
  @IsString()
  @Matches(MONEY)
  subtotal!: string;
  @ApiProperty({ example: '470.40', description: 'VAT ตามเอกสาร (TMS ไม่คำนวณ)' })
  @IsString()
  @Matches(MONEY)
  vatAmount!: string;
  @ApiProperty({ example: '7190.40', description: 'ต้อง = subtotal + vatAmount' })
  @IsString()
  @Matches(MONEY)
  total!: string;
  @ApiPropertyOptional({
    example: 'pinv_…',
    description: 'บันทึกแทนใบที่ void แล้ว (ลูกค้าเดียวกัน · แทนได้ครั้งเดียว)',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @IsString()
  @Matches(/^pinv_[0-9a-f]{32}$/i)
  replacesInvoiceId?: string | null;
}

export class ImportPlatformInvoicesDto extends InvoiceReasonBody {
  @ApiProperty({
    description:
      'เนื้อไฟล์ CSV (UTF-8) จากระบบบัญชีของ Innovera — คอลัมน์ tenant (ten_…) หรือ tax_id, number, period, description, issue_date, due_date, subtotal, vat, total (ชื่อไทยได้: เลขที่, งวด, รายการ, วันที่ออก, วันครบกำหนด, ก่อน VAT, VAT, รวม) · มีแถวผิด = ไม่บันทึกเลย',
    example:
      'tenant,number,period,issue_date,due_date,subtotal,vat,total\nten_…,INV-2611-0012,2026-10,2026-11-01,2026-11-08,6720.00,470.40,7190.40',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(300_000) // ≤ ~900 KB UTF-8 — ไม่เกินเพดาน JSON 1 MB (เกิน = 422 ที่นี่ ไม่ใช่ 413)
  csv!: string;
}

export class VoidPlatformInvoiceDto extends InvoiceReasonBody {}
export class AttachPdfQuery extends InvoiceReasonBody {}

export class RecordPlatformInvoicePaymentDto extends InvoiceReasonBody {
  @ApiProperty({ example: '7190.40', description: 'ยอดรับครั้งนี้ (≤ ยอดค้าง)' })
  @IsString()
  @Matches(MONEY)
  amount!: string;
}

export class PlatformInvoiceListQuery {
  @ApiPropertyOptional({ example: 'ten_…' })
  @IsOptional()
  @IsString()
  tenantId?: string;
  @ApiPropertyOptional({ enum: PLATFORM_INVOICE_STATUSES })
  @IsOptional()
  @IsIn(PLATFORM_INVOICE_STATUSES)
  status?: PlatformInvoiceStatus;
  @ApiPropertyOptional({ example: '2026-10' })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/)
  period?: string;
  @ApiPropertyOptional({ description: 'ค้นเลขที่' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(40)
  q?: string;
  @ApiPropertyOptional({ example: 100, maximum: 500 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;
}

export class PlatformInvoiceDto {
  @ApiProperty({ example: 'pinv_…' }) id!: string;
  @ApiProperty({ example: 'ten_…' }) tenantId!: string;
  @ApiProperty() tenantName!: string;
  @ApiProperty({ example: 'INV-2611-0012' }) number!: string;
  @ApiProperty({ example: '2026-10' }) period!: string;
  @ApiProperty({ nullable: true, type: String }) description!: string | null;
  @ApiProperty({ format: 'date' }) issueDate!: string;
  @ApiProperty({ format: 'date' }) dueDate!: string;
  @ApiProperty({ example: '6720.00' }) subtotal!: string;
  @ApiProperty({ example: '470.40' }) vatAmount!: string;
  @ApiProperty({ example: '7190.40' }) total!: string;
  @ApiProperty({ example: '0.00' }) paidAmount!: string;
  @ApiProperty({ example: '7190.40' }) outstanding!: string;
  @ApiProperty({ enum: PLATFORM_INVOICE_STATUSES }) status!: PlatformInvoiceStatus;
  @ApiProperty({ description: 'ยังชำระไม่ครบและเลยวันครบกำหนด (เวลาไทย)' }) overdue!: boolean;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) paidAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) voidReason!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) voidedAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) voidedByName!: string | null;
  @ApiProperty({ nullable: true, type: String, example: 'pinv_…' }) replacesInvoiceId!:
    string | null;
  @ApiProperty({ nullable: true, type: String, example: 'pinv_…' }) replacedById!: string | null;
  @ApiProperty() hasPdf!: boolean;
  @ApiProperty({ enum: ['console', 'csv'] }) source!: string;
  @ApiProperty({ nullable: true, type: String }) createdByName!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}
export class PlatformInvoiceListDto {
  @ApiProperty({ type: [PlatformInvoiceDto] }) data!: PlatformInvoiceDto[];
}
export class PlatformInvoicePaymentResultDto {
  @ApiProperty({ type: PlatformInvoiceDto }) invoice!: PlatformInvoiceDto;
  @ApiProperty({ description: 'tenant กลับเป็น active จากการชำระครั้งนี้ (PLT-013)' })
  tenantActivated!: boolean;
}

/** `PUT /v1/platform/invoices/{id}/pdf` รับ body ดิบ (application/pdf ≤ 10 MB) — ใช้ใน bootstrap (body parser) */
export function isPlatformInvoicePdfUpload(req: {
  url?: string;
  method?: string;
  headers?: Record<string, unknown>;
}): boolean {
  return (
    req.method === 'PUT' &&
    /^\/v1\/platform\/invoices\/pinv_[0-9a-f]{32}\/pdf(\?.*)?$/i.test(req.url ?? '') &&
    typeof req.headers?.authorization === 'string' &&
    /^Bearer\s/i.test(req.headers.authorization)
  );
}

/**
 * Console การเงิน แท็บ "ใบแจ้งหนี้/ใบกำกับ" (P1-ST3-T02 · plan/13 R-03 · spec/01 §10.6 · ต้นแบบ Console `fin`)
 * - ดู: ทุก role ของ Console (spec/01 §10.6 "sales (ดู)") · บันทึก/นำเข้า/void/รับชำระ/แนบ PDF: owner + finance
 * - เลขที่มาจากระบบบัญชีของ Innovera เสมอ — ไม่มี sequence ของแพลตฟอร์มใน TMS
 * - ยอดแก้ไม่ได้หลังบันทึก: void + เหตุผล แล้วบันทึกใหม่ (`replacesInvoiceId`)
 */
@ApiTags('platform-console')
@ApiBearerAuth()
@Controller('platform/invoices')
export class PlatformInvoicesController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly svc: PlatformInvoiceService,
    private readonly clock: Clock,
  ) {}

  @Get()
  @PlatformAuth()
  @ApiOperation({ summary: 'ใบแจ้งหนี้/ใบกำกับค่าบริการที่บันทึกไว้ (ใหม่ก่อน)' })
  @ApiOkResponse({ type: PlatformInvoiceListDto })
  async list(@Query() q: PlatformInvoiceListQuery): Promise<PlatformInvoiceListDto> {
    let tenantId: string | undefined;
    if (q.tenantId) {
      const id = tryDecodeId('tenant', q.tenantId);
      if (!id) return { data: [] };
      tenantId = id;
    }
    const rows = await this.prisma.platform.platformInvoice.findMany({
      where: {
        ...(tenantId ? { tenantId } : {}),
        ...(q.status ? { status: q.status } : {}),
        ...(q.period ? { period: q.period } : {}),
        ...(q.q ? { number: { contains: q.q, mode: 'insensitive' as const } } : {}),
      },
      orderBy: [{ issueDate: 'desc' }, { createdAt: 'desc' }],
      take: q.limit ?? 200,
    });
    return { data: await this.toDtos(rows) };
  }

  @Get(':id')
  @PlatformAuth()
  @ApiOkResponse({ type: PlatformInvoiceDto })
  async get(@Param('id') id: string): Promise<PlatformInvoiceDto> {
    return this.one(await this.find(id));
  }

  @Post()
  @PlatformAuth('SUPER_ADMIN', 'BILLING')
  @ApiOperation({ summary: 'บันทึกใบแจ้งหนี้ที่ออกจากระบบบัญชีของ Innovera' })
  @ApiCreatedResponse({ type: PlatformInvoiceDto })
  async record(@Body() body: RecordPlatformInvoiceDto): Promise<PlatformInvoiceDto> {
    const tenantId = tryDecodeId('tenant', body.tenantId);
    if (!tenantId)
      throw new ProblemException('validation_failed', undefined, [
        { field: 'tenantId', code: 'unknown_tenant', message: 'tenant not found' },
      ]);
    const replaces = body.replacesInvoiceId
      ? tryDecodeId('platformInvoice', body.replacesInvoiceId)
      : null;
    if (body.replacesInvoiceId && !replaces)
      throw new ProblemException('validation_failed', undefined, [
        {
          field: 'replacesInvoiceId',
          code: 'replaces_not_void',
          message: 'replaced invoice not found',
        },
      ]);
    const row = await this.svc.record({ ...body, tenantId, replacesInvoiceId: replaces });
    return this.one(row);
  }

  @Post('import')
  @HttpCode(200)
  @PlatformAuth('SUPER_ADMIN', 'BILLING')
  @ApiOperation({ summary: 'นำเข้าใบแจ้งหนี้จาก CSV ของระบบบัญชี (ทั้งไฟล์หรือไม่บันทึกเลย)' })
  @ApiOkResponse({ type: PlatformInvoiceListDto })
  async import(@Body() body: ImportPlatformInvoicesDto): Promise<PlatformInvoiceListDto> {
    return { data: await this.toDtos(await this.svc.importCsv(body.csv, body.reason)) };
  }

  @Post(':id/void')
  @HttpCode(200)
  @PlatformAuth('SUPER_ADMIN', 'BILLING')
  @ApiOperation({ summary: 'ยกเลิก (void) ใบที่ยังไม่มีรับชำระ + เหตุผล — ไม่มีเหตุผล = 422' })
  // review S6 (D-67 ข้อ 6 / D-77): ยกเลิกเอกสารการเงิน = ยืนยัน 2FA ซ้ำของ Console (ตรวจหลัง 404)
  @StepUpAlways('platform')
  @ApiOkResponse({ type: PlatformInvoiceDto })
  async void(
    @Param('id') id: string,
    @Body() body: VoidPlatformInvoiceDto,
  ): Promise<PlatformInvoiceDto> {
    const cur = await this.find(id);
    assertStepUp();
    return this.one(await this.svc.void(cur.id, body.reason));
  }

  @Post(':id/payments')
  @HttpCode(200)
  @PlatformAuth('SUPER_ADMIN', 'BILLING')
  @ApiOperation({
    summary: 'บันทึกรับชำระ (ยืนยันจากระบบบัญชี) — ชำระครบ + ไม่มีใบอื่นเลยกำหนด → tenant active',
  })
  @ApiOkResponse({ type: PlatformInvoicePaymentResultDto })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description:
      'กันบันทึกรับชำระซ้ำ — key + body เดิมภายใน 24 ชม. = ผลเดิม (`Idempotent-Replayed: true`)',
  })
  async pay(
    @Param('id') id: string,
    @Body() body: RecordPlatformInvoicePaymentDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PlatformInvoicePaymentResultDto> {
    const cur = await this.find(id);
    const run = async () => {
      const r = await this.svc.recordPayment(cur.id, body.amount, body.reason);
      return { invoice: await this.one(r.invoice), tenantActivated: r.tenantActivated };
    };
    const key = req.header('idempotency-key');
    if (!key) return run();
    return platformIdempotent(
      this.prisma.platform,
      { tenantId: cur.tenantId, key, path: req.baseUrl + req.path, body },
      res,
      run,
    );
  }

  @Put(':id/pdf')
  @PlatformAuth('SUPER_ADMIN', 'BILLING')
  @ApiConsumes('application/pdf')
  @ApiBody({
    description: 'ไฟล์ PDF จากระบบบัญชี (≤ 10 MB) — แนบได้ครั้งเดียว',
    schema: { type: 'string', format: 'binary' },
  })
  @ApiOperation({
    summary:
      'แนบ PDF ของใบ (body ดิบ application/pdf) + เหตุผลใน query `reason` (≥ 10 ตัว — PLT-101)',
  })
  @ApiOkResponse({ type: PlatformInvoiceDto })
  async attach(
    @Param('id') id: string,
    @Query() q: AttachPdfQuery,
    @Req() req: Request,
  ): Promise<PlatformInvoiceDto> {
    const cur = await this.find(id);
    const data = Buffer.isBuffer(req.body) ? (req.body as Buffer) : Buffer.alloc(0);
    return this.one(await this.svc.attachPdf(cur.id, data, q.reason));
  }

  @Get(':id/pdf')
  @PlatformAuth()
  @ApiProduces('application/pdf')
  @ApiOkResponse({ description: 'application/pdf' })
  async download(
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const cur = await this.find(id);
    const f = await this.svc.pdf(cur.id);
    const name = f.filename.replace(/[^\w.\-]/g, '_');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    return new StreamableFile(f.data);
  }

  private async find(id: string): Promise<PlatformInvoice> {
    const row = await this.prisma.platform.platformInvoice.findUnique({
      where: { id: decodeIdOr404('platformInvoice', id) },
    });
    if (!row) throw new ProblemException('not_found');
    return row;
  }

  private async one(row: PlatformInvoice): Promise<PlatformInvoiceDto> {
    return (await this.toDtos([row]))[0]!;
  }

  private async toDtos(rows: PlatformInvoice[]): Promise<PlatformInvoiceDto[]> {
    const db = this.prisma.platform;
    const tenants = new Map(
      (
        await db.tenant.findMany({
          where: { id: { in: [...new Set(rows.map((r) => r.tenantId))] } },
          select: { id: true, name: true },
        })
      ).map((t) => [t.id, t.name]),
    );
    const staffIds = [
      ...new Set(rows.flatMap((r) => [r.createdBy, r.voidedBy]).filter((x): x is string => !!x)),
    ];
    const staff = new Map(
      (
        await db.platformUser.findMany({
          where: { id: { in: staffIds } },
          select: { id: true, name: true },
        })
      ).map((u) => [u.id, u.name]),
    );
    const voided = rows.filter((r) => r.status === 'void').map((r) => r.id);
    const replacedBy = new Map(
      voided.length
        ? (
            await db.platformInvoice.findMany({
              where: { replacesInvoiceId: { in: voided } },
              select: { id: true, replacesInvoiceId: true },
            })
          ).map((r) => [r.replacesInvoiceId!, r.id])
        : [],
    );
    const today = bangkokToday(this.clock.now());
    const ymd = (d: Date) => d.toISOString().slice(0, 10);
    return rows.map((r) => {
      const unpaid = UNPAID_STATUSES.includes(r.status as PlatformInvoiceStatus);
      return {
        id: encodeId('platformInvoice', r.id),
        tenantId: encodeId('tenant', r.tenantId),
        tenantName: tenants.get(r.tenantId) ?? '',
        number: r.number,
        period: r.period,
        description: r.description,
        issueDate: ymd(r.issueDate),
        dueDate: ymd(r.dueDate),
        subtotal: r.subtotal.toFixed(2),
        vatAmount: r.vatAmount.toFixed(2),
        total: r.total.toFixed(2),
        paidAmount: r.paidAmount.toFixed(2),
        outstanding: unpaid ? r.total.minus(r.paidAmount).toFixed(2) : '0.00',
        status: r.status as PlatformInvoiceStatus,
        overdue: unpaid && ymd(r.dueDate) < today,
        paidAt: r.paidAt?.toISOString() ?? null,
        voidReason: r.voidReason,
        voidedAt: r.voidedAt?.toISOString() ?? null,
        voidedByName: r.voidedBy ? (staff.get(r.voidedBy) ?? null) : null,
        replacesInvoiceId: r.replacesInvoiceId
          ? encodeId('platformInvoice', r.replacesInvoiceId)
          : null,
        replacedById: replacedBy.has(r.id)
          ? encodeId('platformInvoice', replacedBy.get(r.id)!)
          : null,
        hasPdf: !!r.pdfDocumentId,
        source: r.source,
        createdByName: r.createdBy ? (staff.get(r.createdBy) ?? null) : null,
        createdAt: r.createdAt.toISOString(),
      };
    });
  }
}
