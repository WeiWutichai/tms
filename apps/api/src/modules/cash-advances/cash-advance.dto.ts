import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateBy,
  ValidateNested,
} from 'class-validator';
import { CASH_ADVANCE_STATUSES, type CashAdvanceStatus } from '@tms/domain';
import { CleanText } from '../master/master-kit';

/** ประเภทค่าใช้จ่าย (docs/04 E2 M8: น้ำมัน / ทางด่วน / ค่าจอด / ค่าปรับ / อื่น + F7 เบี้ยเลี้ยง) */
export const CASH_ADVANCE_CATEGORIES = [
  'FUEL',
  'TOLL',
  'PARKING',
  'FINE',
  'ALLOWANCE',
  'OTHER',
] as const;
export type CashAdvanceCategory = (typeof CASH_ADVANCE_CATEGORIES)[number];
export const CASH_ADVANCE_METHODS = ['CASH', 'TRANSFER'] as const;
export const CASH_ADVANCE_EXPENSE_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'VOIDED'] as const;
export const CASH_ADVANCE_EXPENSE_SOURCES = ['MANUAL', 'FUEL_LOG', 'DRIVER_APP'] as const;

const MONEY = /^\d{1,12}(\.\d{1,2})?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** ข้อความเหตุผล 10–500 ตัวอักษร — error เดียวต่อช่อง (แบบ FieldChargeReasonDto) */
const IsReason = () =>
  ValidateBy({
    name: 'reason',
    validator: {
      validate: (v: unknown) => typeof v === 'string' && v.length >= 10 && v.length <= 500,
      defaultMessage: () => 'reason must be 10–500 characters',
    },
  });

export class CashAdvanceListQuery {
  @ApiPropertyOptional({ minimum: 1, maximum: 200, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @ApiPropertyOptional({ description: 'ค่า nextCursor จากหน้าก่อน' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  cursor?: string;

  @ApiPropertyOptional({
    enum: ['-createdAt'],
    default: '-createdAt',
    description: 'ใหม่สุดก่อน (ค่าเดียว)',
  })
  @IsOptional()
  @IsIn(['-createdAt'])
  sort?: string;

  @ApiPropertyOptional({
    description: 'คั่นด้วย , (PAID, CLEARING, SUBMITTED, CLEARED, CANCELLED) — ไม่ส่ง = ทั้งหมด',
    example: 'CLEARING,SUBMITTED',
  })
  @IsOptional()
  @Matches(
    /^(PAID|CLEARING|SUBMITTED|CLEARED|CANCELLED)(,(PAID|CLEARING|SUBMITTED|CLEARED|CANCELLED))*$/,
  )
  status?: string;

  @ApiPropertyOptional({ example: 'drv_…', description: 'เฉพาะคนขับคนนี้' })
  @IsOptional()
  @IsString()
  driverId?: string;

  @ApiPropertyOptional({ example: 'trp_…', description: 'เฉพาะเที่ยวนี้' })
  @IsOptional()
  @IsString()
  tripId?: string;
}

/** บันทึกเบิกเงิน = สร้างเงินเบิก + บันทึกจ่ายให้คนขับ (ต้นแบบ "บันทึกเบิกเงิน" → สถานะ "เบิกแล้ว") */
export class CreateCashAdvanceDto {
  @ApiProperty({
    example: 'drv_…',
    description: 'คนขับของบริษัท (ไม่ใช่คนขับรถร่วม) ที่ใช้งานอยู่',
  })
  @IsString()
  driverId!: string;

  @ApiPropertyOptional({
    example: 'trp_…',
    description: 'เบิกต่อเที่ยว — ไม่ส่ง = เบิกต่อวัน · เที่ยวต้องยังไม่ยกเลิก',
  })
  @IsOptional()
  @IsString()
  tripId?: string;

  @ApiProperty({ example: '2026-11-30', description: 'วันที่เบิก (YYYY-MM-DD เวลาไทย)' })
  @Matches(DATE, { message: 'advanceDate must be YYYY-MM-DD' })
  advanceDate!: string;

  @ApiProperty({ example: '3000.00', description: 'ยอดเบิก (บาท ทศนิยม ≤ 2 ตำแหน่ง, > 0)' })
  @Matches(MONEY, { message: 'amount must be money (2 decimals)' })
  amount!: string;

  @ApiProperty({ enum: CASH_ADVANCE_METHODS, description: 'วิธีจ่าย (เงินสด / โอน)' })
  @IsIn([...CASH_ADVANCE_METHODS])
  method!: (typeof CASH_ADVANCE_METHODS)[number];

  @ApiPropertyOptional({ maxLength: 100, description: 'เลขอ้างอิงการโอน' })
  @IsOptional()
  @CleanText()
  @IsString()
  @MaxLength(100)
  reference?: string;

  @ApiPropertyOptional({ maxLength: 200, example: 'ค่าน้ำมัน + ทางด่วน เที่ยวชลบุรี' })
  @IsOptional()
  @CleanText()
  @IsString()
  @MaxLength(200)
  purpose?: string;
}

export class CashAdvanceExpenseInput {
  @ApiPropertyOptional({
    example: 'cadx_…',
    description: 'รายการเดิม (แก้ยอด/ใบเสร็จ) — ไม่ส่ง = รายการใหม่',
  })
  @IsOptional()
  @IsString()
  id?: string;

  @ApiProperty({ enum: CASH_ADVANCE_CATEGORIES })
  @IsIn([...CASH_ADVANCE_CATEGORIES])
  category!: CashAdvanceCategory;

  @ApiProperty({ example: '420.00', description: 'ยอดตามใบเสร็จ (> 0)' })
  @Matches(MONEY, { message: 'amount must be money (2 decimals)' })
  amount!: string;

  @ApiPropertyOptional({
    example: 'doc_…',
    description:
      'รูป/ไฟล์ใบเสร็จจาก POST /v1/documents (kind RECEIPT, อัปโหลดเสร็จแล้ว, ยังไม่ผูกกับรายการอื่น) — ไม่มี = "ไม่มีใบเสร็จ" (ผู้อนุมัติยืนยันด้วยเหตุผล)',
  })
  @IsOptional()
  @IsString()
  receiptDocumentId?: string;

  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @CleanText()
  @IsString()
  @MaxLength(200)
  note?: string;
}

/**
 * ส่งเคลียร์ (ต้นแบบ "เคลียร์ค่าใช้จ่าย") — รายการที่กรอกในเว็บ (MANUAL) ทั้งชุด: มี id = แก้ · ไม่มี id = เพิ่ม ·
 * รายการ MANUAL เดิมที่ไม่อยู่ในชุด = ยกเลิก (VOIDED เก็บประวัติ) · รายการที่ผูกจากแหล่งอื่น (น้ำมัน/แอป) ไม่แตะ
 */
export class SubmitCashAdvanceDto {
  @ApiProperty({ type: [CashAdvanceExpenseInput], maxItems: 50 })
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => CashAdvanceExpenseInput)
  expenses!: CashAdvanceExpenseInput[];
}

/** อนุมัติ/ตีกลับ/ยกเลิก — เหตุผลบังคับ (CLAUDE.md: ทุกการยกเลิก/อนุมัติต้องมีเหตุผลและลง audit log) */
export class CashAdvanceReasonDto {
  @ApiProperty({ minLength: 10, maxLength: 500, example: 'ตรวจใบเสร็จครบ ยอดตรงกับที่เบิก' })
  @CleanText()
  @IsReason()
  reason!: string;
}

/** บันทึกจ่ายเพิ่ม/รับคืน (ต้นแบบ "คนขับคืนเงิน" / "จ่ายเพิ่มให้คนขับ") */
export class CreateCashAdvanceMovementDto {
  @ApiProperty({
    enum: ['PAYOUT', 'REFUND'],
    description:
      'REFUND = คนขับคืนเงิน (คืนบางส่วนได้ ≤ ยอดที่ต้องคืน) · PAYOUT = จ่ายเพิ่มให้คนขับ (หลังเคลียร์แล้ว ≤ ยอดที่ต้องจ่ายเพิ่ม)',
  })
  @IsIn(['PAYOUT', 'REFUND'])
  kind!: 'PAYOUT' | 'REFUND';

  @ApiProperty({ example: '140.00' })
  @Matches(MONEY, { message: 'amount must be money (2 decimals)' })
  amount!: string;

  @ApiProperty({ enum: CASH_ADVANCE_METHODS })
  @IsIn([...CASH_ADVANCE_METHODS])
  method!: (typeof CASH_ADVANCE_METHODS)[number];

  @ApiPropertyOptional({
    format: 'date-time',
    description: 'เวลาที่จ่าย/รับเงินจริง — ไม่ส่ง = ตอนนี้ · อนาคตไม่ได้',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  paidAt?: string;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @CleanText()
  @IsString()
  @MaxLength(100)
  reference?: string;

  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @CleanText()
  @IsString()
  @MaxLength(200)
  note?: string;
}

export class CashAdvanceReceiptDto {
  @ApiProperty({ example: 'doc_…' }) id!: string;
  @ApiProperty() mime!: string;
  @ApiProperty({ nullable: true, type: String }) filename!: string | null;
  @ApiProperty({ description: 'ลิงก์ดาวน์โหลด (หมดอายุ 5 นาที)' }) downloadUrl!: string;
  @ApiProperty({ format: 'date-time' }) urlExpiresAt!: string;
}

export class CashAdvanceExpenseDto {
  @ApiProperty({ example: 'cadx_…' }) id!: string;
  @ApiProperty({ enum: CASH_ADVANCE_CATEGORIES }) category!: CashAdvanceCategory;
  @ApiProperty({ example: '420.00' }) amount!: string;
  @ApiProperty({ enum: CASH_ADVANCE_EXPENSE_STATUSES })
  status!: (typeof CASH_ADVANCE_EXPENSE_STATUSES)[number];
  @ApiProperty({
    enum: CASH_ADVANCE_EXPENSE_SOURCES,
    description:
      'MANUAL = กรอกตอนเคลียร์ในเว็บ · FUEL_LOG / DRIVER_APP = ผูกจากบันทึกน้ำมัน/แอป (อนุมัติที่ต้นทาง)',
  })
  source!: (typeof CASH_ADVANCE_EXPENSE_SOURCES)[number];
  @ApiProperty({ nullable: true, type: CashAdvanceReceiptDto })
  receipt!: CashAdvanceReceiptDto | null;
  @ApiProperty({ nullable: true, type: String }) note!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) voidedAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) voidReason!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'เหตุผลผลการตรวจจากต้นทาง (รายการที่ผูกจากบันทึกน้ำมัน/แอป)',
  })
  decisionReason!: string | null;
}

export class CashAdvanceMovementDto {
  @ApiProperty({ example: 'cadm_…' }) id!: string;
  @ApiProperty({ enum: ['PAYOUT', 'REFUND'] }) kind!: 'PAYOUT' | 'REFUND';
  @ApiProperty({ example: '3000.00' }) amount!: string;
  @ApiProperty({ enum: CASH_ADVANCE_METHODS }) method!: string;
  @ApiProperty({ format: 'date-time' }) paidAt!: string;
  @ApiProperty({ nullable: true, type: String }) reference!: string | null;
  @ApiProperty({ nullable: true, type: String }) note!: string | null;
  @ApiProperty({ enum: ['MANUAL', 'DRIVER_APP'] }) source!: string;
  @ApiProperty({ nullable: true, type: String }) createdByName!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class CashAdvanceReviewDto {
  @ApiProperty({ enum: ['APPROVE', 'RETURN'] }) decision!: 'APPROVE' | 'RETURN';
  @ApiProperty() reason!: string;
  @ApiProperty({ nullable: true, type: String }) decidedByName!: string | null;
  @ApiProperty({ format: 'date-time' }) decidedAt!: string;
}

/** ยอด (สตริงทศนิยม 2 ตำแหน่ง) — @tms/domain `cashAdvanceBalance` */
export class CashAdvanceAmountsDto {
  @ApiProperty({ example: '3000.00', description: 'รับ = Σ จ่ายให้คนขับ (เบิก + จ่ายเพิ่ม)' })
  received!: string;
  @ApiProperty({ example: '2860.00', description: 'เคลียร์แล้ว = Σ ค่าใช้จ่ายที่อนุมัติ' })
  cleared!: string;
  @ApiProperty({ example: '0.00', description: 'รอตรวจ = Σ ค่าใช้จ่ายที่ส่งแล้วยังไม่อนุมัติ' })
  pending!: string;
  @ApiProperty({ example: '0.00', description: 'คืน = Σ เงินที่คนขับคืน' }) refunded!: string;
  @ApiProperty({ example: '2860.00', description: 'ใช้จริง = เคลียร์แล้ว + รอตรวจ' }) used!: string;
  @ApiProperty({ example: '140.00', description: 'ยอดคงเหลือ = รับ − เคลียร์แล้ว − คืน' })
  balance!: string;
  @ApiProperty({
    example: '140.00',
    description: 'ส่วนต่าง = รับ − ใช้จริง − คืน (> 0 คนขับคืน · < 0 จ่ายเพิ่มให้คนขับ)',
  })
  diff!: string;
  @ApiProperty({ example: '140.00' }) refundDue!: string;
  @ApiProperty({ example: '0.00' }) topUpDue!: string;
}

export class CashAdvanceSummaryRowDto {
  @ApiProperty({ example: 'cadv_…' }) id!: string;
  @ApiProperty({ example: 'ADV-2611-0021' }) advanceNo!: string;
  @ApiProperty({ enum: CASH_ADVANCE_STATUSES }) status!: CashAdvanceStatus;
  @ApiProperty({ example: 'drv_…' }) driverId!: string;
  @ApiProperty({ example: 'สมชาย ใจดี', description: 'ชื่อคนขับ ณ วันเบิก' }) driverName!: string;
  @ApiProperty({ nullable: true, type: String, example: 'trp_…' }) tripId!: string | null;
  @ApiProperty({ nullable: true, type: String, example: 'TRP-2611-0041' }) tripNo!: string | null;
  @ApiProperty({ example: '2026-11-30' }) advanceDate!: string;
  @ApiProperty({ nullable: true, type: String }) purpose!: string | null;
  @ApiProperty({ type: CashAdvanceAmountsDto }) amounts!: CashAdvanceAmountsDto;
  @ApiProperty({ description: 'จำนวนค่าใช้จ่ายที่ยังใช้อยู่ซึ่งไม่มีใบเสร็จ' })
  missingReceipts!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty() version!: number;
}

export class CashAdvanceDto extends CashAdvanceSummaryRowDto {
  @ApiProperty({
    type: [CashAdvanceExpenseDto],
    description: 'ค่าใช้จ่ายทั้งหมด (รวมที่ถูกแทนที่ VOIDED — เรียงตามเวลาสร้าง)',
  })
  expenses!: CashAdvanceExpenseDto[];
  @ApiProperty({ type: [CashAdvanceMovementDto] }) movements!: CashAdvanceMovementDto[];
  @ApiProperty({ type: [CashAdvanceReviewDto] }) reviews!: CashAdvanceReviewDto[];
  @ApiProperty({ nullable: true, type: String }) createdByName!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) submittedAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) submittedByName!: string | null;
  @ApiProperty({
    description:
      'ผู้เรียกคือผู้ส่งเคลียร์รอบล่าสุด (รวม API key ของผู้นั้น) — อนุมัติ/ตีกลับไม่ได้ (maker-checker) · ใช้ซ่อนปุ่มในหน้าเว็บ',
  })
  submittedBySelf!: boolean;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) decidedAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) decisionReason!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) cancelledAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) cancelReason!: string | null;
  @ApiProperty({
    enum: ['possible_duplicate_fuel'],
    isArray: true,
    description:
      'คำเตือน (ไม่บล็อก) — possible_duplicate_fuel = รายการเคลียร์ที่กรอกเองยอด/หมวดเดียวกับบันทึกน้ำมันที่ผูกอยู่ (อาจคีย์ซ้ำ P2D-ST5-T06)',
  })
  warnings!: 'possible_duplicate_fuel'[];
}

export class CashAdvancePageDto {
  @ApiProperty({ type: [CashAdvanceSummaryRowDto] }) data!: CashAdvanceSummaryRowDto[];
  @ApiProperty({ nullable: true, type: String }) nextCursor!: string | null;
  @ApiProperty() hasMore!: boolean;
}

export class CashAdvanceCountsDto {
  @ApiProperty({ description: 'เบิกแล้ว' }) PAID!: number;
  @ApiProperty({ description: 'รอเคลียร์' }) CLEARING!: number;
  @ApiProperty({ description: 'รออนุมัติ' }) SUBMITTED!: number;
  @ApiProperty({ description: 'เคลียร์แล้ว' }) CLEARED!: number;
  @ApiProperty({ description: 'ยกเลิก' }) CANCELLED!: number;
}

/** KPI + จำนวนต่อแท็บของหน้า "เงินเบิกคนขับ" (ต้นแบบ kpisX('adv')) */
export class CashAdvanceSummaryDto {
  @ApiProperty({ type: CashAdvanceCountsDto, description: 'จำนวนต่อสถานะ (0 เมื่อไม่มี)' })
  counts!: CashAdvanceCountsDto;
  @ApiProperty({
    example: '17500.00',
    description:
      'ยอดเบิกค้าง (฿) = Σ ยอดรับของเงินเบิกที่ยังไม่เคลียร์ (เบิกแล้ว + รอเคลียร์ + รออนุมัติ)',
  })
  outstandingAmount!: string;
}
