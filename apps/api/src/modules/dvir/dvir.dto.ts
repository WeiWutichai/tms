import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateBy,
  ValidateNested,
} from 'class-validator';
import {
  DVIR_ACTIONS,
  DVIR_INSPECTION_TYPES,
  DVIR_ITEM_STATUSES,
  DVIR_ODOMETER_FLAGS,
  DVIR_OVERRIDE_REASON_MIN,
  DVIR_RECORDED_VIA,
  DVIR_RESULTS,
  DVIR_TEMPLATE_MAX_ITEMS,
  WORK_ORDER_STATUSES,
} from '@tms/domain';
import { CleanText, IsNullable, IsOptionalNotNull } from '../master/master-kit';

const DOC_ID_RE = /^doc_[0-9a-f]{32}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const csv = (values: readonly string[]) =>
  new RegExp(`^(${values.join('|')})(,(${values.join('|')}))*$`);

/** ข้อความ min–max ตัวอักษร (หลังตัดช่องว่างหัวท้าย) — error เดียวต่อช่อง */
const IsText = (min: number, max: number) =>
  ValidateBy({
    name: 'text',
    validator: {
      validate: (v: unknown) => typeof v === 'string' && v.length >= min && v.length <= max,
      defaultMessage: () => `must be ${min}–${max} characters`,
    },
  });

// ---------- เขียน ----------

/** ผลตรวจรายข้อ (docs/01 §5.5 `items[]`) */
export class DvirItemInputDto {
  @ApiProperty({
    example: 'BRAKES',
    description: 'รหัสข้อจาก checklist (`GET /v1/dvir-reports/template`)',
  })
  @IsString()
  @MaxLength(40)
  itemCode!: string;

  @ApiProperty({ enum: DVIR_ITEM_STATUSES })
  @IsIn([...DVIR_ITEM_STATUSES])
  status!: (typeof DVIR_ITEM_STATUSES)[number];

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    maxLength: 500,
    description: 'บังคับเมื่อ FAIL (≥ 3 ตัวอักษร — docs/01 §3.9)',
  })
  @IsNullable()
  @CleanText()
  @IsString()
  @MaxLength(500)
  note?: string | null;

  @ApiPropertyOptional({
    type: [String],
    example: ['doc_…'],
    description:
      'รูปข้อบกพร่อง — บังคับ ≥ 1 เมื่อ FAIL (อัปโหลดผ่าน POST /v1/documents kind POD_PHOTO)',
  })
  @IsOptionalNotNull()
  @IsArray()
  @ArrayMaxSize(10)
  @Matches(DOC_ID_RE, { each: true })
  photoDocumentIds?: string[];
}

/**
 * บันทึกผลตรวจ (หน้าเว็บ = บันทึกแทนคนขับ — ต้นแบบ cfDvr · แอปคนขับใช้ body เดียวกันผ่าน `POST /v1/driver/dvir` / `dvirReports[]`)
 * ส่งครบทุกข้อของ checklist ของรถคันนั้น
 */
export class CreateDvirReportDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'id ฝั่งผู้ส่ง — ส่งซ้ำได้ใบเดิม (ไม่ส่ง = ระบบสร้างให้; ใช้ Idempotency-Key กันกดซ้ำ)',
  })
  @IsOptionalNotNull()
  @IsUUID()
  clientEventId?: string;

  @ApiProperty({ example: 'veh_…', description: 'รถบริษัทที่ยังไม่ปลดระวาง' })
  @IsString()
  @MaxLength(80)
  vehicleId!: string;

  @ApiProperty({ example: 'drv_…', description: 'คนขับผู้ตรวจ' })
  @IsString()
  @MaxLength(80)
  driverId!: string;

  @ApiPropertyOptional({ nullable: true, type: String, example: 'trp_…' })
  @IsNullable()
  @IsString()
  @MaxLength(80)
  tripId?: string | null;

  @ApiPropertyOptional({ enum: DVIR_INSPECTION_TYPES, default: 'PRE_TRIP' })
  @IsOptionalNotNull()
  @IsIn([...DVIR_INSPECTION_TYPES])
  inspectionType?: (typeof DVIR_INSPECTION_TYPES)[number];

  @ApiPropertyOptional({
    format: 'date-time',
    description: 'เวลาตรวจ (occurredAt — ไม่ส่ง = เวลาที่รับ · ห้ามอนาคต)',
  })
  @IsOptionalNotNull()
  @IsISO8601({ strict: true })
  inspectedAt?: string;

  @ApiProperty({
    example: 182450,
    description:
      'เลขไมล์ (กม.) — บังคับ · ผิดลำดับเวลา = เก็บใบพร้อมธง `odometerFlag` + `warnings[]` ไม่ลงประวัติเลขไมล์ (docs/01 §3.9 "มิฉะนั้น flag")',
  })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 1 })
  @Min(0)
  @Max(9_999_999)
  odometerKm!: number;

  @ApiPropertyOptional({ nullable: true, type: Number })
  @IsNullable()
  @IsNumber()
  @Min(-90)
  @Max(90)
  lat?: number | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  @IsNullable()
  @IsNumber()
  @Min(-180)
  @Max(180)
  lng?: number | null;

  @ApiProperty({ type: [DvirItemInputDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(DVIR_TEMPLATE_MAX_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => DvirItemInputDto)
  items!: DvirItemInputDto[];

  @ApiPropertyOptional({ nullable: true, type: String, example: 'doc_…' })
  @IsNullable()
  @Matches(DOC_ID_RE)
  signatureDocumentId?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: `เหตุผลเริ่มงานทั้งที่ผล FAIL (≥ ${DVIR_OVERRIDE_REASON_MIN} ตัวอักษร — ไม่บล็อก docs/04 E2 M7) · ผลไม่ใช่ FAIL = ไม่เก็บ`,
  })
  @IsNullable()
  @CleanText()
  @IsString()
  @MaxLength(500)
  overrideReason?: string | null;
}

/** อนุญาตออกรถทั้งที่ผลตรวจไม่ผ่าน (DR-04: ไม่บล็อก แต่ต้องมีเหตุผล + audit) */
export class OverrideDvirReportDto {
  @ApiProperty({ minLength: DVIR_OVERRIDE_REASON_MIN, maxLength: 500 })
  @CleanText()
  @IsText(DVIR_OVERRIDE_REASON_MIN, 500)
  reason!: string;
}

/** เปิดใบสั่งซ่อมจากข้อบกพร่อง (ต้นแบบ dvrWo — ใบที่ยังไม่มีใบสั่งซ่อม) */
export class OpenDvirWorkOrderDto {
  @ApiPropertyOptional({
    nullable: true,
    type: String,
    maxLength: 1000,
    description: 'อาการเพิ่มเติม (ไม่ส่ง = สรุปจากข้อที่ไม่ผ่าน)',
  })
  @IsNullable()
  @CleanText()
  @IsString()
  @MaxLength(1000)
  note?: string | null;
}

// ---------- อ่าน ----------

export class DvirTemplateQuery {
  @ApiProperty({ example: 'veh_…' })
  @IsString()
  @MaxLength(80)
  vehicleId!: string;

  @ApiPropertyOptional({ example: 'drv_…', description: 'คนขับ — ใช้คำนวณ `requiredToday`' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  driverId?: string;
}

export class DvirTemplateItemDto {
  @ApiProperty({ example: 'BRAKES' }) code!: string;
  @ApiProperty({ example: 'เบรกและเบรกมือ' }) label!: string;
  @ApiProperty({ description: 'ข้อวิกฤต — ไม่ผ่าน = ผล FAIL + เปิดใบสั่งซ่อมอัตโนมัติ' })
  critical!: boolean;
}

export class DvirTemplateDto {
  @ApiProperty({ example: 'veh_…' }) vehicleId!: string;
  @ApiProperty({ example: 'v-1a2b3c4d' }) templateVersion!: string;
  @ApiProperty({
    enum: ['VEHICLE_TYPE', 'TENANT', 'SYSTEM'],
    description: 'ที่มาของ checklist: ค่าตั้งต่อประเภทรถ / ค่าตั้งของบริษัท / ชุดของระบบ',
  })
  source!: 'VEHICLE_TYPE' | 'TENANT' | 'SYSTEM';
  @ApiProperty({ type: [DvirTemplateItemDto] }) items!: DvirTemplateItemDto[];
  @ApiProperty({ description: 'บริษัทเปิดบังคับตรวจ (`dvir.required`)' }) required!: boolean;
  @ApiProperty({
    description:
      'ต้องตรวจวันนี้ = บังคับ และยังไม่มีใบ PRE_TRIP ของรถ (+ คนขับ ถ้าส่ง) วันนี้ (เวลาไทย) — docs/01 §5.5 `requiredToday`',
  })
  requiredToday!: boolean;
}

export class DvirListQuery {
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

  @ApiPropertyOptional({ description: 'รถ (`veh_…`)' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  vehicleId?: string;

  @ApiPropertyOptional({ description: 'คนขับ (`drv_…`)' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  driverId?: string;

  @ApiPropertyOptional({ description: `คั่นด้วย , (${DVIR_RESULTS.join(', ')})` })
  @IsOptional()
  @Matches(csv(DVIR_RESULTS))
  result?: string;

  @ApiPropertyOptional({ description: 'ตรวจตั้งแต่วันที่ (YYYY-MM-DD เวลาไทย)' })
  @IsOptional()
  @Matches(DATE_RE)
  from?: string;

  @ApiPropertyOptional({ description: 'ตรวจถึงวันที่ (YYYY-MM-DD เวลาไทย รวมวันนั้น)' })
  @IsOptional()
  @Matches(DATE_RE)
  to?: string;
}

export class DvirDailyQuery {
  @ApiPropertyOptional({ description: 'วันที่ (YYYY-MM-DD เวลาไทย) — ไม่ส่ง = วันนี้' })
  @IsOptional()
  @Matches(DATE_RE)
  date?: string;
}

export class DvirRefDto {
  @ApiProperty() id!: string;
  @ApiProperty({ nullable: true, type: String }) name!: string | null;
}

export class DvirVehicleDto {
  @ApiProperty({ example: 'veh_…' }) id!: string;
  @ApiProperty({ example: '70-1234' }) plate!: string;
  @ApiProperty({ example: 'TH-10' }) plateProvince!: string;
}

export class DvirFileDto {
  @ApiProperty({ example: 'doc_…' }) id!: string;
  @ApiProperty({ nullable: true, type: String }) filename!: string | null;
  @ApiProperty() mime!: string;
  @ApiProperty() bytes!: number;
}

export class DvirItemDto {
  @ApiProperty() sequence!: number;
  @ApiProperty({ example: 'BRAKES' }) itemCode!: string;
  @ApiProperty({ description: 'ข้อความ ณ เวลาตรวจ' }) label!: string;
  @ApiProperty() isCritical!: boolean;
  @ApiProperty({ enum: DVIR_ITEM_STATUSES }) status!: (typeof DVIR_ITEM_STATUSES)[number];
  @ApiProperty({ nullable: true, type: String }) note!: string | null;
  @ApiProperty({ type: [DvirFileDto] }) photos!: DvirFileDto[];
}

export class DvirWorkOrderRefDto {
  @ApiProperty({ example: 'wo_…' }) id!: string;
  @ApiProperty({ example: 'WO-6912-0003' }) woNo!: string;
  @ApiProperty({ enum: WORK_ORDER_STATUSES }) status!: (typeof WORK_ORDER_STATUSES)[number];
}

export class DvirWarningDto {
  @ApiProperty({
    enum: ['odometer_backwards', 'odometer_after_later'],
    description: 'เลขไมล์ผิดลำดับเวลา — ใบถูกเก็บพร้อมธง (ไม่ลงประวัติเลขไมล์)',
  })
  code!: 'odometer_backwards' | 'odometer_after_later';
}

export class DvirReportDto {
  @ApiProperty({ example: 'dvir_…' }) id!: string;
  @ApiProperty({ format: 'uuid' }) clientEventId!: string;
  @ApiProperty({ type: DvirVehicleDto }) vehicle!: DvirVehicleDto;
  @ApiProperty({ type: DvirRefDto }) driver!: DvirRefDto;
  @ApiProperty({ nullable: true, type: String, example: 'trp_…' }) tripId!: string | null;
  @ApiProperty({ enum: DVIR_INSPECTION_TYPES })
  inspectionType!: (typeof DVIR_INSPECTION_TYPES)[number];
  @ApiProperty({ format: 'date-time', description: 'เวลาตรวจ (occurredAt — เวลาเครื่อง)' })
  inspectedAt!: string;
  @ApiProperty({ format: 'date-time', description: 'เวลาที่ระบบรับ (receivedAt)' })
  receivedAt!: string;
  @ApiProperty({ example: 182450 }) odometerKm!: number;
  @ApiProperty({
    nullable: true,
    enum: DVIR_ODOMETER_FLAGS,
    description:
      'ธงเลขไมล์ (docs/01 §3.9 "มิฉะนั้น flag"): BACKWARDS = น้อยกว่าค่าก่อนหน้า · AFTER_LATER = มากกว่าค่าที่อ่านหลังจากนั้น — ใบถูกเก็บแต่ไม่ลงประวัติเลขไมล์/ไม่อัปเดตรถ',
  })
  odometerFlag!: (typeof DVIR_ODOMETER_FLAGS)[number] | null;
  @ApiProperty({ description: 'รูปที่อ้างแต่ยังไม่มา (แอปอัปโหลดตามหลัง) — 0 = ครบ' })
  attachmentsPending!: number;
  @ApiProperty({ type: [DvirWarningDto], description: 'คำเตือน (บันทึกได้ ไม่บล็อก)' })
  warnings!: DvirWarningDto[];
  @ApiProperty({ nullable: true, type: Number }) lat!: number | null;
  @ApiProperty({ nullable: true, type: Number }) lng!: number | null;
  @ApiProperty({ enum: DVIR_RESULTS }) result!: (typeof DVIR_RESULTS)[number];
  @ApiProperty() defectCount!: number;
  @ApiProperty() criticalDefectCount!: number;
  @ApiProperty({
    description: 'ข้อบกพร่องค้าง = มีข้อไม่ผ่าน และยังไม่มีใบสั่งซ่อม หรือใบยังไม่ซ่อมเสร็จ',
  })
  defectsOpen!: boolean;
  @ApiProperty() photoCount!: number;
  @ApiProperty({ type: [DvirItemDto] }) items!: DvirItemDto[];
  @ApiProperty({ type: DvirWorkOrderRefDto, nullable: true })
  workOrder!: DvirWorkOrderRefDto | null;
  @ApiProperty({ nullable: true, type: String, description: 'เหตุผลอนุญาตออกรถทั้งที่ FAIL' })
  overrideReason!: string | null;
  @ApiProperty({ type: DvirRefDto, nullable: true }) overriddenBy!: DvirRefDto | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) overriddenAt!: string | null;
  @ApiProperty({ nullable: true, type: String, example: 'doc_…' }) signatureDocumentId!:
    string | null;
  @ApiProperty() templateVersion!: string;
  @ApiProperty({ enum: DVIR_RECORDED_VIA, description: 'APP = แอปคนขับ · WEB = บันทึกแทนคนขับ' })
  recordedVia!: (typeof DVIR_RECORDED_VIA)[number];
  @ApiProperty({ type: DvirRefDto, nullable: true, description: 'ผู้บันทึกแทน (WEB)' })
  recordedBy!: DvirRefDto | null;
  @ApiProperty({ enum: DVIR_ACTIONS, isArray: true, description: 'สิทธิ์ของผู้เรียกตรวจแยก' })
  actions!: (typeof DVIR_ACTIONS)[number][];
  @ApiProperty() version!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class DvirPageDto {
  @ApiProperty({ type: [DvirReportDto] }) data!: DvirReportDto[];
  @ApiProperty({ nullable: true, type: String }) nextCursor!: string | null;
  @ApiProperty() hasMore!: boolean;
}

export class DvirDailyRowDto {
  @ApiProperty({ type: DvirVehicleDto }) vehicle!: DvirVehicleDto;
  @ApiProperty({
    type: DvirRefDto,
    nullable: true,
    description: 'คนขับ: ผู้ตรวจ หรือคนขับประจำรถเมื่อยังไม่ตรวจ',
  })
  driver!: DvirRefDto | null;
  @ApiProperty({
    type: DvirReportDto,
    nullable: true,
    description: 'ใบ PRE_TRIP ล่าสุดของวันนั้น — null = ยังไม่ตรวจ',
  })
  report!: DvirReportDto | null;
}

export class DvirDailySummaryDto {
  @ApiProperty({ description: 'รถบริษัทที่ใช้งาน (ไม่ปลดระวาง)' }) vehicles!: number;
  @ApiProperty() inspected!: number;
  @ApiProperty({ description: 'ผล FAIL' }) failed!: number;
  @ApiProperty({ description: 'ผล PASS / PASS_WITH_DEFECTS' }) passed!: number;
  @ApiProperty({ description: 'จำนวนข้อบกพร่องค้าง (รวมทุกใบ)' }) openDefects!: number;
  @ApiProperty({ description: 'ใบที่มีข้อบกพร่องค้าง' }) openReports!: number;
  @ApiProperty() notInspected!: number;
}

export class DvirDailyDto {
  @ApiProperty({ example: '2026-12-01' }) date!: string;
  @ApiProperty({ type: DvirDailySummaryDto }) summary!: DvirDailySummaryDto;
  @ApiProperty({ type: [DvirDailyRowDto] }) rows!: DvirDailyRowDto[];
}
