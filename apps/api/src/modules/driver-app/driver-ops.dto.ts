import { ApiProperty, ApiPropertyOptional, PickType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  DVIR_INSPECTION_TYPES,
  DVIR_ITEM_STATUSES,
  DVIR_OVERRIDE_REASON_MIN,
  DVIR_RESULTS,
  FUEL_ENTRY_TYPES,
} from '@tms/domain';
import { IsDateTimeWithOffset, IsDecimal } from '../../common/validation';
import { IsNullable } from '../master/master-kit';
import { DvirTemplateDto } from '../dvir/dvir.dto';
import { StopEventBaseDto } from '../stops/stop-event.dto';
import { DRIVER_DOC_REF } from './driver-files';

/**
 * lane mops (P2D-ST5-T03 / T05 · P2D-ST7-T02 · P2D-ST6-T03) — รายการจากคิวของแอปคนขับที่เพิ่มใน `POST /v1/driver/events`
 * (`issues[]` `expenses[]` `dvirReports[]` `dvirOverrides[]` `tripResponses[]` — docs/01 §5.5 · DR-24) และ endpoint แยกตาม docs
 * ทุกรายการ idempotent ด้วย `clientEventId` (UUID ที่แอปสร้าง) · เงินเป็น string ทศนิยม 2 ตำแหน่ง (ไม่มี float)
 */
const REF =
  'อ้างไฟล์ด้วย `doc_…` หรือ `clientDocumentId` (UUID) ของไฟล์ที่จะอัปโหลดตามมา (ไฟล์ส่งหลังรายการ) · ไฟล์ต้องเป็นของคนขับคนนี้';
/** review 12 ธ.ค. M-4 — ใช้เฉพาะเมื่อเวลาเครื่องอยู่ในอนาคต (นาฬิกาเดินเร็ว): server ใช้เวลา − offset แทนการปฏิเสธ `future` */
const CLOCK_OFFSET_NOTE =
  'เวลาเครื่อง − เวลา server (มิลลิวินาที) ตอน sync ล่าสุด · เวลาของรายการอยู่ในอนาคตเกิน 5 นาทีและ offset นี้อธิบายได้ (|offset| ≤ 72 ชม.) → server เก็บเวลาที่หัก offset แล้ว (ไม่ปฏิเสธ `future`) + audit `driver.clock_adjusted` · กรณีอื่นไม่ใช้แก้เวลา';
const DEC2 = /^\d{1,12}(\.\d{1,2})?$/;

export const DRIVER_ISSUE_CATEGORIES = [
  'BREAKDOWN',
  'ACCIDENT',
  'DELAY',
  'CUSTOMER',
  'OTHER',
] as const;
export type DriverIssueCategory = (typeof DRIVER_ISSUE_CATEGORIES)[number];
/** รูปบังคับ ≥ 1 (ต้นแบบ M6 "บังคับ" เมื่อรถเสีย/อุบัติเหตุ) */
export const DRIVER_ISSUE_PHOTO_REQUIRED: readonly DriverIssueCategory[] = [
  'BREAKDOWN',
  'ACCIDENT',
];
export const DRIVER_ISSUE_PHOTOS_MAX = 10;
export const DRIVER_TRIP_RESPONSES = ['ACCEPT', 'REJECT'] as const;
export const DRIVER_TRIP_REJECT_REASONS = [
  'NOT_AVAILABLE',
  'TOO_FAR',
  'WRONG_VEHICLE',
  'OTHER',
] as const;
/** DR-03 / spec/04 §10: ตอบภายใน 30 นาทีหลังปล่อยงาน */
export const DRIVER_RESPONSE_WINDOW_MS = 30 * 60_000;

class GpsFieldsDto extends PickType(StopEventBaseDto, [
  'clientEventId',
  'occurredAt',
  'lat',
  'lng',
  'accuracyM',
] as const) {}

// ---------------------------------------------------------------------------------------------
// แจ้งปัญหา (M6)

export class DriverIssueItemDto extends GpsFieldsDto {
  @ApiProperty({
    enum: DRIVER_ISSUE_CATEGORIES,
    description:
      'BREAKDOWN รถเสีย → ใบสั่งซ่อม REPORTED · ACCIDENT อุบัติเหตุ → เคสอุบัติเหตุ · DELAY ล่าช้า → stop_event DELAY · CUSTOMER ปัญหาที่ลูกค้า · OTHER อื่นๆ — ทุกประเภทแจ้งผู้จัดรถ',
  })
  @IsIn(DRIVER_ISSUE_CATEGORIES)
  category!: DriverIssueCategory;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'trp_0123456789abcdef0123456789abcdef',
  })
  @IsOptional()
  @IsNullable()
  @Matches(/^trp_[0-9a-f]{32}$/)
  tripId?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'stp_0123456789abcdef0123456789abcdef',
    description:
      'จุดที่เกี่ยว (ต้องอยู่ในเที่ยว `tripId` ถ้าส่งทั้งคู่) — DELAY ไม่ส่ง = จุดถัดไปที่ยังไม่เสร็จของเที่ยว',
  })
  @IsOptional()
  @IsNullable()
  @Matches(/^stp_[0-9a-f]{32}$/)
  tripStopId?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 2000 })
  @IsOptional()
  @IsNullable()
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @ApiPropertyOptional({
    type: [String],
    maxItems: DRIVER_ISSUE_PHOTOS_MAX,
    description: `รูป (kind \`ISSUE_PHOTO\`) — บังคับ ≥ 1 เมื่อ BREAKDOWN/ACCIDENT (\`photo_required\`) · ${REF}`,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(DRIVER_ISSUE_PHOTOS_MAX)
  @Matches(DRIVER_DOC_REF, { each: true })
  photoDocumentIds?: string[];

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: CLOCK_OFFSET_NOTE,
  })
  @IsOptional()
  @IsNullable()
  @IsInt()
  @Min(-10 * 365 * 86_400_000)
  @Max(10 * 365 * 86_400_000)
  deviceClockOffsetMs?: number | null;
}

export class DriverIssueResultDto {
  @ApiProperty({ example: 'iss_0123456789abcdef0123456789abcdef' }) issueId!: string;
  @ApiProperty({ example: 'ISS-2612-0001' }) issueNo!: string;
  @ApiProperty({ type: String, nullable: true, example: 'wo_…' }) workOrderId!: string | null;
  @ApiProperty({ type: String, nullable: true, example: 'WO-2612-0012' }) workOrderNo!:
    string | null;
  @ApiProperty({ type: String, nullable: true, example: 'inc_…' }) incidentId!: string | null;
  @ApiProperty({ type: String, nullable: true, example: 'ACC-2612-0007' }) incidentNo!:
    string | null;
  @ApiProperty({ description: 'รูปที่อ้างแต่ยังไม่มา (ผูกให้อัตโนมัติเมื่ออัปโหลดเสร็จ)' })
  attachmentsPending!: number;
}

// ---------------------------------------------------------------------------------------------
// ค่าใช้จ่าย (M15)

export class DriverExpenseItemDto extends GpsFieldsDto {
  @ApiProperty({ enum: FUEL_ENTRY_TYPES })
  @IsIn(FUEL_ENTRY_TYPES)
  entryType!: (typeof FUEL_ENTRY_TYPES)[number];

  @ApiProperty({ example: '5731.01', description: 'ยอดรวมตามใบเสร็จ (string ทศนิยม ≤ 2 ตำแหน่ง)' })
  @Matches(DEC2)
  amount!: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '182.40',
    description: 'น้ำมันเท่านั้น (บังคับ) — ≤ ความจุถัง × 1.05 (`liters_exceed_tank`)',
  })
  @IsOptional()
  @IsNullable()
  @Matches(DEC2)
  liters?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '31.42',
    description: 'น้ำมันเท่านั้น — |ลิตร × ราคา/ลิตร − ยอด| ≤ 1.00 (`amount_mismatch`)',
  })
  @IsOptional()
  @IsNullable()
  @Matches(DEC2)
  pricePerLiter?: string | null;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isFullTank?: boolean;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    example: 245180,
    description: 'น้ำมันเท่านั้น (บังคับ)',
  })
  @IsOptional()
  @IsNullable()
  @IsDecimal(1)
  @Min(0)
  @Max(99_999_999)
  odometerKm?: number | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: 200,
    example: 'ปตท. สาขาบางนา กม.5',
  })
  @IsOptional()
  @IsNullable()
  @IsString()
  @MaxLength(200)
  stationName?: string | null;

  @ApiProperty({
    example: '7c0f…-uuid',
    description: `ใบเสร็จ (kind \`RECEIPT\`) — บังคับ · ${REF}`,
  })
  @Matches(DRIVER_DOC_REF)
  receiptDocumentId!: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'trp_0123456789abcdef0123456789abcdef',
  })
  @IsOptional()
  @IsNullable()
  @Matches(/^trp_[0-9a-f]{32}$/)
  tripId?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 500 })
  @IsOptional()
  @IsNullable()
  @IsString()
  @MaxLength(500)
  note?: string | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: CLOCK_OFFSET_NOTE,
  })
  @IsOptional()
  @IsNullable()
  @IsInt()
  @Min(-10 * 365 * 86_400_000)
  @Max(10 * 365 * 86_400_000)
  deviceClockOffsetMs?: number | null;
}

export class DriverExpenseResultDto {
  @ApiProperty({ example: 'fuel_0123456789abcdef0123456789abcdef' }) id!: string;
  @ApiProperty({ example: 'FX-2612-0001' }) logNo!: string;
  @ApiProperty({ enum: ['PENDING', 'APPROVED', 'REJECTED'] }) status!: string;
  @ApiProperty({ description: 'ใบเสร็จยังไม่อัปโหลด (ผูกให้อัตโนมัติเมื่อเสร็จ)' })
  receiptPending!: boolean;
}

export class DriverExpensesQuery {
  @ApiPropertyOptional({
    example: '2026-12',
    description: 'เดือน (เวลาไทย) ของรายการค่าใช้จ่าย — ไม่ส่ง = เดือนนี้',
  })
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/)
  month?: string;
}

export class DriverExpenseSummaryDto {
  @ApiProperty({ example: '3000.00', description: 'เงินเบิกที่ได้รับ (เงินเบิกที่ยังเปิดอยู่)' })
  received!: string;
  @ApiProperty({ example: '2065.28', description: 'ใช้ไป = ค่าใช้จ่ายที่อนุมัติแล้ว + รอตรวจ' })
  used!: string;
  @ApiProperty({ example: '934.72', description: 'คงเหลือ = ได้รับ − ใช้ไป − คืนแล้ว' })
  balance!: string;
}

export class DriverExpenseAdvanceRefDto {
  @ApiProperty({ example: 'ADV-2611-0021' }) advanceNo!: string;
  @ApiProperty({ type: String, nullable: true, example: 'TRP-2611-0041' }) tripNo!: string | null;
}

export class DriverExpenseAdvanceDto {
  @ApiProperty({ example: 'cadv_…' }) id!: string;
  @ApiProperty({ example: 'ADV-2611-0021' }) advanceNo!: string;
  @ApiProperty({ type: String, nullable: true }) tripNo!: string | null;
  @ApiProperty({ example: 'PAID' }) status!: string;
  @ApiProperty({ example: '3000.00' }) amount!: string;
  @ApiProperty({ example: '2065.28' }) spent!: string;
  @ApiProperty({ example: '0.00' }) returned!: string;
  @ApiProperty({ example: '934.72' }) balance!: string;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) paidAt!: string | null;
}

export class DriverExpenseRowDto {
  @ApiProperty({ example: 'fuel_…' }) id!: string;
  @ApiProperty({ example: 'FX-2612-0001' }) logNo!: string;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) clientEventId!: string | null;
  @ApiProperty({ enum: FUEL_ENTRY_TYPES }) entryType!: string;
  @ApiProperty({ example: '1980.28' }) amount!: string;
  @ApiProperty({ type: String, nullable: true, example: '62.00' }) liters!: string | null;
  @ApiProperty({ type: Number, nullable: true, example: 245010 }) odometerKm!: number | null;
  @ApiProperty({ type: String, nullable: true }) stationName!: string | null;
  @ApiProperty({ format: 'date-time' }) occurredAt!: string;
  @ApiProperty({ enum: ['PENDING', 'APPROVED', 'REJECTED'] }) status!: string;
  @ApiProperty({ type: String, nullable: true, description: 'เหตุผลเมื่อปฏิเสธ' })
  rejectReason!: string | null;
  @ApiProperty() receiptPending!: boolean;
}

export class DriverExpensesDto {
  @ApiProperty({ type: DriverExpenseSummaryDto }) summary!: DriverExpenseSummaryDto;
  @ApiProperty({
    type: DriverExpenseAdvanceRefDto,
    nullable: true,
    description: 'เงินเบิกที่เปิดอยู่ล่าสุด (ค่าใช้จ่ายใหม่ผูกกับใบนี้ก่อน ถ้าไม่ระบุเที่ยว)',
  })
  current!: DriverExpenseAdvanceRefDto | null;
  @ApiProperty({
    type: [DriverExpenseAdvanceDto],
    description: 'เงินเบิกที่ยังเปิดอยู่ + ที่เบิกในเดือนนี้ (ไม่รวมที่ยกเลิก)',
  })
  advances!: DriverExpenseAdvanceDto[];
  @ApiProperty({
    type: [DriverExpenseRowDto],
    description: 'ค่าใช้จ่ายที่บันทึกจากแอปในเดือนนี้ (ใหม่ก่อน)',
  })
  expenses!: DriverExpenseRowDto[];
}

// ---------------------------------------------------------------------------------------------
// DVIR (M7)

export class DriverDvirItemDto {
  @ApiProperty({ example: 'BRAKES' })
  @IsString()
  @MaxLength(40)
  itemCode!: string;

  @ApiProperty({ enum: DVIR_ITEM_STATUSES })
  @IsIn(DVIR_ITEM_STATUSES)
  status!: (typeof DVIR_ITEM_STATUSES)[number];

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: 500,
    description: 'บังคับเมื่อ FAIL',
  })
  @IsOptional()
  @IsNullable()
  @IsString()
  @MaxLength(500)
  note?: string | null;

  @ApiPropertyOptional({
    type: [String],
    maxItems: 5,
    description: `รูป (kind \`DVIR_PHOTO\`) — บังคับ ≥ 1 เมื่อ FAIL · ${REF}`,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @Matches(DRIVER_DOC_REF, { each: true })
  photoDocumentIds?: string[];
}

export class DriverDvirReportDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('all')
  clientEventId!: string;

  @ApiProperty({ example: 'veh_0123456789abcdef0123456789abcdef' })
  @Matches(/^veh_[0-9a-f]{32}$/)
  vehicleId!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsNullable()
  @Matches(/^trp_[0-9a-f]{32}$/)
  tripId?: string | null;

  @ApiPropertyOptional({ enum: DVIR_INSPECTION_TYPES, default: 'PRE_TRIP' })
  @IsOptional()
  @IsIn(DVIR_INSPECTION_TYPES)
  inspectionType?: (typeof DVIR_INSPECTION_TYPES)[number];

  @ApiProperty({ format: 'date-time' })
  @IsDateTimeWithOffset()
  inspectedAt!: string;

  @ApiProperty({ example: 245180 })
  @IsDecimal(1)
  @Min(0)
  @Max(99_999_999)
  odometerKm!: number;

  @ApiPropertyOptional({ type: Number, nullable: true })
  @IsOptional()
  @IsNullable()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-90)
  @Max(90)
  lat?: number | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  @IsOptional()
  @IsNullable()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-180)
  @Max(180)
  lng?: number | null;

  @ApiProperty({ type: [DriverDvirItemDto], description: 'ครบทุกข้อของ checklist' })
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => DriverDvirItemDto)
  items!: DriverDvirItemDto[];

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: `ออกรถทั้งที่ข้อวิกฤตไม่ผ่าน (DR-04 — ≥ ${DVIR_OVERRIDE_REASON_MIN} ตัว)`,
  })
  @IsOptional()
  @IsNullable()
  @IsString()
  @MaxLength(500)
  overrideReason?: string | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: CLOCK_OFFSET_NOTE,
  })
  @IsOptional()
  @IsNullable()
  @IsInt()
  @Min(-10 * 365 * 86_400_000)
  @Max(10 * 365 * 86_400_000)
  deviceClockOffsetMs?: number | null;
}

export class DriverDvirResultDto {
  @ApiProperty({ example: 'dvir_…' }) dvirReportId!: string;
  @ApiProperty({ enum: DVIR_RESULTS }) result!: string;
  @ApiProperty() criticalDefectCount!: number;
  @ApiProperty({ type: String, nullable: true }) workOrderId!: string | null;
  @ApiProperty({ type: String, nullable: true, example: 'WO-2612-0012' }) workOrderNo!:
    string | null;
  @ApiProperty() overridden!: boolean;
  @ApiProperty() attachmentsPending!: number;
}

export class DriverDvirOverrideDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('all')
  clientEventId!: string;

  @ApiProperty({
    format: 'uuid',
    description: '`clientEventId` ของใบตรวจที่ส่งไปแล้ว (ของคนขับคนนี้)',
  })
  @IsUUID('all')
  dvirClientEventId!: string;

  @ApiProperty({ minLength: DVIR_OVERRIDE_REASON_MIN, maxLength: 500 })
  @IsString()
  @MinLength(DVIR_OVERRIDE_REASON_MIN)
  @MaxLength(500)
  reason!: string;

  @ApiProperty({ format: 'date-time' })
  @IsDateTimeWithOffset()
  occurredAt!: string;
}

export class DriverDvirTemplateQuery {
  @ApiPropertyOptional({
    example: 'veh_…',
    description: 'ไม่ส่ง = รถของวันนี้ (เที่ยวแรกของวัน → รถประจำ)',
  })
  @IsOptional()
  @Matches(/^veh_[0-9a-f]{32}$/)
  vehicleId?: string;
}

export class DriverOdometerRefDto {
  @ApiProperty({ example: 244872 }) km!: number;
  @ApiProperty({ format: 'date-time' }) at!: string;
}

export class DriverDvirTemplateDto extends DvirTemplateDto {
  @ApiProperty({
    description:
      'คนขับคนนี้ตรวจรถคันนี้ (PRE_TRIP) แล้ววันนี้ — ตรวจเช้าแล้วเที่ยวบ่ายไม่ต้องตรวจซ้ำ',
  })
  doneToday!: boolean;
  @ApiProperty({
    type: DriverOdometerRefDto,
    nullable: true,
    description: 'เลขไมล์ล่าสุดของรถ ("ครั้งก่อน …")',
  })
  lastOdometer!: DriverOdometerRefDto | null;
}

// ---------------------------------------------------------------------------------------------
// รับ/ปฏิเสธงาน (M11)

export class DriverTripResponseItemDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('all')
  clientEventId!: string;

  @ApiProperty({ example: 'trp_0123456789abcdef0123456789abcdef' })
  @Matches(/^trp_[0-9a-f]{32}$/)
  tripId!: string;

  @ApiProperty({ enum: DRIVER_TRIP_RESPONSES })
  @IsIn(DRIVER_TRIP_RESPONSES)
  response!: (typeof DRIVER_TRIP_RESPONSES)[number];

  @ApiPropertyOptional({
    enum: DRIVER_TRIP_REJECT_REASONS,
    nullable: true,
    description: 'บังคับเมื่อ REJECT (ต้นแบบ M11: รถไม่ว่าง / อยู่ไกล / รถไม่ตรงประเภท / อื่นๆ)',
  })
  @IsOptional()
  @IsNullable()
  @IsIn(DRIVER_TRIP_REJECT_REASONS)
  reasonCode?: (typeof DRIVER_TRIP_REJECT_REASONS)[number] | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 500 })
  @IsOptional()
  @IsNullable()
  @IsString()
  @MaxLength(500)
  note?: string | null;

  @ApiProperty({ format: 'date-time' })
  @IsDateTimeWithOffset()
  occurredAt!: string;
}

// ---------------------------------------------------------------------------------------------
// เพิ่มใน `GET /v1/driver/today`

export class DriverTodayDvirLastDto {
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) clientEventId!: string | null;
  @ApiProperty({ format: 'date-time' }) inspectedAt!: string;
  @ApiProperty({ enum: DVIR_RESULTS }) result!: string;
  @ApiProperty() criticalDefectCount!: number;
  @ApiProperty({ description: 'อนุญาตออกรถแล้ว (คนขับใส่เหตุผล / ผู้จัดรถอนุญาต)' })
  overridden!: boolean;
  @ApiProperty({ type: String, nullable: true, example: 'WO-2612-0012' }) workOrderNo!:
    string | null;
}

export class DriverTodayDvirDto {
  @ApiProperty({
    description: 'บริษัทบังคับตรวจรถก่อนออก (`dvir.required`) และรถของวันนี้เป็นรถบริษัท',
  })
  required!: boolean;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'รถของวันนี้ (เที่ยวแรกของวัน → รถประจำ)',
  })
  vehicleId!: string | null;
  @ApiProperty({ description: 'คนขับคนนี้ตรวจรถคันนี้แล้ววันนี้ (เวลาไทย)' }) doneToday!: boolean;
  @ApiProperty({
    type: DriverTodayDvirLastDto,
    nullable: true,
    description: 'ใบตรวจล่าสุดของวันนี้',
  })
  last!: DriverTodayDvirLastDto | null;
}

export class DriverTripAcceptanceDto {
  @ApiProperty({
    description:
      'ต้องตอบรับ (ค่าตั้ง `driverApp.requireAcceptance` เปิด + ปล่อยงานแล้ว) — false = ไม่แสดงจอ M11',
  })
  required!: boolean;
  @ApiProperty({
    enum: ['PENDING', 'ACCEPTED', 'REJECTED'],
    nullable: true,
    description: 'PENDING = รอตอบ (เที่ยวยังไม่เริ่ม) · null = ไม่ต้องตอบ',
  })
  status!: 'PENDING' | 'ACCEPTED' | 'REJECTED' | null;
  @ApiProperty({
    type: String,
    nullable: true,
    format: 'date-time',
    description: 'ตอบภายใน (ปล่อยงาน + 30 นาที)',
  })
  respondBy!: string | null;
  @ApiProperty({ enum: DRIVER_TRIP_REJECT_REASONS, nullable: true }) reasonCode!: string | null;
}

// ---------------------------------------------------------------------------------------------
// ผลต่อรายการของ batch (เพิ่มใน DriverSyncResultDto)

export class DriverSyncIssueDto {
  @ApiProperty({ example: 'ISS-2612-0001' }) issueNo!: string;
  @ApiProperty({ type: String, nullable: true }) workOrderNo!: string | null;
  @ApiProperty({ type: String, nullable: true }) incidentNo!: string | null;
}
export class DriverSyncExpenseDto {
  @ApiProperty({ example: 'FX-2612-0001' }) logNo!: string;
  @ApiProperty({ enum: ['PENDING', 'APPROVED', 'REJECTED'] }) status!: string;
}
export class DriverSyncDvirDto {
  @ApiProperty({ enum: DVIR_RESULTS }) result!: string;
  @ApiProperty() criticalDefectCount!: number;
  @ApiProperty({ type: String, nullable: true }) workOrderNo!: string | null;
  @ApiProperty() overridden!: boolean;
}
export class DriverSyncTripResponseDto {
  @ApiProperty({ enum: DRIVER_TRIP_RESPONSES }) response!: string;
}
