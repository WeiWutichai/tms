import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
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
import {
  CLAIM_STATUSES,
  CLAIM_TYPES,
  INCIDENT_ACTIONS,
  INCIDENT_FAULTS,
  INCIDENT_SEVERITIES,
  INCIDENT_SOURCES,
  INCIDENT_STAGES,
  INCIDENT_STATUSES,
  INCIDENT_TYPES,
} from '@tms/domain';
import { CleanText, IsNullable, IsOptionalNotNull } from '../master/master-kit';

const MONEY_RE = /^\d{1,12}(\.\d{1,2})?$/;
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

/** คู่กรณี (docs/01 §3.8 `third_party` `{name, phone, plate, insurer, policy_no}`) */
export class IncidentThirdPartyDto {
  @ApiProperty({ maxLength: 120, example: 'นางสาวกนกพร ศรีสุข' })
  @CleanText()
  @IsText(1, 120)
  name!: string;

  @ApiPropertyOptional({ nullable: true, type: String, maxLength: 30, example: '081-555-7110' })
  @IsNullable()
  @CleanText()
  @IsText(1, 30)
  phone?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, maxLength: 40, example: '6กข 4410 กทม.' })
  @IsNullable()
  @CleanText()
  @IsText(1, 40)
  plate?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, maxLength: 120, example: 'ไทยวิวัฒน์' })
  @IsNullable()
  @CleanText()
  @IsText(1, 120)
  insurer?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, maxLength: 60 })
  @IsNullable()
  @CleanText()
  @IsText(1, 60)
  policyNo?: string | null;
}

/** แจ้งอุบัติเหตุจากหน้าเว็บ (source WEB · หรือ WORK_ORDER เมื่อส่ง workOrderId) — สถานะเริ่ม OPEN (แจ้งเหตุ) */
export class CreateIncidentDto {
  @ApiProperty({ example: 'veh_…', description: 'รถที่เกิดเหตุ (รถบริษัทหรือรถร่วม)' })
  @IsString()
  @MaxLength(80)
  vehicleId!: string;

  @ApiPropertyOptional({ nullable: true, type: String, example: 'drv_…' })
  @IsNullable()
  @IsString()
  @MaxLength(80)
  driverId?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    example: 'trp_…',
    description: 'เที่ยวที่วิ่งอยู่',
  })
  @IsNullable()
  @IsString()
  @MaxLength(80)
  tripId?: string | null;

  @ApiProperty({ format: 'date-time', description: 'เวลาเกิดเหตุ (ต้องไม่อยู่ในอนาคต)' })
  @IsISO8601({ strict: true })
  occurredAt!: string;

  @ApiProperty({ maxLength: 300, example: 'ถ.บางนา-ตราด กม.42 ขาออก' })
  @CleanText()
  @IsText(1, 300)
  locationText!: string;

  @ApiPropertyOptional({ nullable: true, type: Number, minimum: -90, maximum: 90 })
  @IsNullable()
  @Type(() => Number)
  @Min(-90)
  @Max(90)
  lat?: number | null;

  @ApiPropertyOptional({ nullable: true, type: Number, minimum: -180, maximum: 180 })
  @IsNullable()
  @Type(() => Number)
  @Min(-180)
  @Max(180)
  lng?: number | null;

  @ApiProperty({ enum: INCIDENT_TYPES })
  @IsIn([...INCIDENT_TYPES])
  incidentType!: (typeof INCIDENT_TYPES)[number];

  @ApiPropertyOptional({ enum: INCIDENT_SEVERITIES, nullable: true })
  @IsNullable()
  @IsIn([...INCIDENT_SEVERITIES])
  severity?: (typeof INCIDENT_SEVERITIES)[number] | null;

  @ApiProperty({ minLength: 10, maxLength: 2000, example: 'เฉี่ยวท้ายรถเก๋ง ไม่มีผู้บาดเจ็บ' })
  @CleanText()
  @IsText(10, 2000)
  description!: string;

  @ApiProperty({
    type: [String],
    minItems: 1,
    maxItems: 20,
    description:
      'รูปที่เกิดเหตุ (`doc_…` รูปที่อัปโหลดเสร็จแล้ว ยังไม่ผูกกับรายการอื่น) อย่างน้อย 1 รูป',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @Matches(DOC_ID_RE, { each: true })
  photoDocumentIds!: string[];

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    maxLength: 60,
    example: '2611/0457',
    description:
      'เลขแจ้งความ — บังคับเมื่อ severity = INJURY · กรอกแล้วต้องมี policeStation + policeReportDocumentId',
  })
  @IsNullable()
  @CleanText()
  @IsText(1, 60)
  policeReportNo?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, maxLength: 120, example: 'บก.ทล.' })
  @IsNullable()
  @CleanText()
  @IsText(1, 120)
  policeStation?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'ใบแจ้งความ (`doc_…` PDF/รูป) — บังคับเมื่อกรอกเลขแจ้งความ',
  })
  @IsNullable()
  @Matches(DOC_ID_RE)
  policeReportDocumentId?: string | null;

  @ApiPropertyOptional({ type: IncidentThirdPartyDto, nullable: true })
  @IsNullable()
  @ValidateNested()
  @Type(() => IncidentThirdPartyDto)
  thirdParty?: IncidentThirdPartyDto | null;

  @ApiPropertyOptional({
    type: [String],
    maxItems: 10,
    description: 'ใบเคลมจากหน้างาน (`doc_…`)',
  })
  @IsOptionalNotNull()
  @IsArray()
  @ArrayMaxSize(10)
  @Matches(DOC_ID_RE, { each: true })
  claimDocumentIds?: string[];

  @ApiPropertyOptional({ nullable: true, type: String, example: '15000.00' })
  @IsNullable()
  @Matches(MONEY_RE)
  estimatedDamage?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    example: 'wo_…',
    description:
      'แจ้งจากใบสั่งซ่อม (ที่มา WORK_ORDER) — ใบประเภทอุบัติเหตุของรถคันเดียวกันที่ยังไม่ผูกเคส · ต้องมี `work-orders:write`',
  })
  @IsNullable()
  @IsString()
  @MaxLength(80)
  workOrderId?: string | null;
}

/** ยื่นเคลม (OPEN → CLAIMING · claim NONE → FILED) — ต้นแบบ openClaim() */
export class FileIncidentClaimDto {
  @ApiProperty({ enum: CLAIM_TYPES })
  @IsIn([...CLAIM_TYPES])
  claimType!: (typeof CLAIM_TYPES)[number];

  @ApiProperty({ maxLength: 120, example: 'วิริยะประกันภัย' })
  @CleanText()
  @IsText(1, 120)
  insurer!: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    maxLength: 60,
    description: 'เลขกรมธรรม์ — บังคับเมื่อไม่ใช่ประกันคู่กรณี',
  })
  @IsNullable()
  @CleanText()
  @IsText(1, 60)
  policyNo?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    example: 'vdoc_…',
    description:
      'กรมธรรม์ของรถ (เอกสารรถประเภท INSURANCE/COMPULSORY_ACT) — docs `insurance_document_id`',
  })
  @IsNullable()
  @IsString()
  @MaxLength(80)
  insuranceDocumentId?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, maxLength: 60 })
  @IsNullable()
  @CleanText()
  @IsText(1, 60)
  claimNo?: string | null;

  @ApiProperty({ example: '2026-11-03', description: 'วันยื่น (YYYY-MM-DD)' })
  @Matches(DATE_RE)
  filedOn!: string;

  @ApiProperty({ example: '48500.00', description: 'ยอดเรียกร้อง (บาท)' })
  @Matches(MONEY_RE)
  claimAmount!: string;

  @ApiPropertyOptional({ nullable: true, type: String, example: '5000.00' })
  @IsNullable()
  @Matches(MONEY_RE)
  deductibleAmount?: string | null;

  @ApiProperty({
    type: [String],
    minItems: 1,
    maxItems: 10,
    description: 'เอกสารแนบ (ใบเคลม ใบเสนอราคาอู่ รูปความเสียหาย — `doc_…`)',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @Matches(DOC_ID_RE, { each: true })
  documentIds!: string[];
}

/** ประกันอนุมัติ (FILED/UNDER_REVIEW → APPROVED) — ยอดอนุมัติ ≤ ยอดเรียกร้อง + เลขเคลม */
export class ApproveIncidentClaimDto {
  @ApiProperty({ example: '43500.00' })
  @Matches(MONEY_RE)
  approvedAmount!: string;

  @ApiProperty({ maxLength: 60, example: 'CL-26-88412' })
  @CleanText()
  @IsText(1, 60)
  claimNo!: string;
}

/** ประกันปฏิเสธ (FILED/UNDER_REVIEW → REJECTED) — เหตุผล ≥ 5 ตัวอักษร (ต้นแบบ) */
export class RejectIncidentClaimDto {
  @ApiProperty({ minLength: 5, maxLength: 500, example: 'อยู่นอกความคุ้มครอง' })
  @CleanText()
  @IsText(5, 500)
  reason!: string;
}

/** รับเงินเคลม (APPROVED → PAID) */
export class PayIncidentClaimDto {
  @ApiProperty({
    example: '43500.00',
    description:
      'ยอดที่ได้รับ — มากกว่ายอดอนุมัติได้ (เตือน ไม่บล็อก: `warnings[].code = paid_exceeds_approved` + ลง audit — spec/06 FLT-K ข้อ 8)',
  })
  @Matches(MONEY_RE)
  paidAmount!: string;

  @ApiProperty({ example: '2026-11-20' })
  @Matches(DATE_RE)
  paidOn!: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    maxLength: 60,
    description: 'เลขอ้างอิงการโอน',
  })
  @IsNullable()
  @CleanText()
  @IsText(1, 60)
  ref?: string | null;
}

/** สรุปผลเคส (ต้นแบบ openAccSum) — ฝ่ายผิด · ส่วนที่เราจ่ายเอง · ใบสั่งซ่อม */
export class SummarizeIncidentDto {
  @ApiProperty({ enum: INCIDENT_FAULTS })
  @IsIn([...INCIDENT_FAULTS])
  atFault!: (typeof INCIDENT_FAULTS)[number];

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    example: '3000.00',
    description: 'ส่วนที่เราจ่ายเอง (นอกจากค่าเสียหายส่วนแรก) → vehicle_cost INCIDENT ตอนปิดเคส',
  })
  @IsNullable()
  @Matches(MONEY_RE)
  ownExpenseAmount?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    example: 'wo_…',
    description:
      'ผูกใบสั่งซ่อมที่มีอยู่ (รถคันเดียวกัน ประเภทอุบัติเหตุ ยังไม่ผูกเคส — ไม่ใช่ ACCIDENT → 422 `work_type_mismatch`) · ต้องมี `work-orders:write`',
  })
  @IsNullable()
  @IsString()
  @MaxLength(80)
  workOrderId?: string | null;

  @ApiPropertyOptional({
    type: Boolean,
    description:
      'เปิดใบสั่งซ่อมใหม่จากเคสนี้ (ที่มา INCIDENT · ประเภทอุบัติเหตุ · รถบริษัทเท่านั้น)',
  })
  @IsOptionalNotNull()
  @IsBoolean()
  openWorkOrder?: boolean;
}

/** ปิดเคส = สรุปผล + ปิด (CLOSED แก้ไม่ได้อีก) */
export class CloseIncidentDto extends SummarizeIncidentDto {
  @ApiPropertyOptional({
    nullable: true,
    type: String,
    maxLength: 500,
    description:
      'หมายเหตุปิดเคส (ลงเป็นเหตุผลใน audit) — บังคับ ≥ 5 ตัวอักษรเมื่อเคสไม่มีเคลมและไม่มีใบสั่งซ่อม (แจ้งผิด/ไม่ดำเนินการต่อ)',
  })
  @IsNullable()
  @CleanText()
  @IsText(1, 500)
  note?: string | null;
}

export class IncidentListQuery {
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

  @ApiPropertyOptional({ description: `ขั้นของเคส คั่นด้วย , (${INCIDENT_STAGES.join(', ')})` })
  @IsOptional()
  @Matches(csv(INCIDENT_STAGES))
  stage?: string;

  @ApiPropertyOptional({ description: `คั่นด้วย , (${INCIDENT_STATUSES.join(', ')})` })
  @IsOptional()
  @Matches(csv(INCIDENT_STATUSES))
  status?: string;

  @ApiPropertyOptional({ description: `คั่นด้วย , (${INCIDENT_SOURCES.join(', ')})` })
  @IsOptional()
  @Matches(csv(INCIDENT_SOURCES))
  source?: string;

  @ApiPropertyOptional({ description: 'รถ (`veh_…`)' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  vehicleId?: string;

  @ApiPropertyOptional({ description: 'ค้นเลขเคส (บางส่วน)' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  incidentNo?: string;

  @ApiPropertyOptional({ description: 'ค้นทะเบียน (บางส่วน)' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  plate?: string;

  @ApiPropertyOptional({ description: 'ค้นชื่อคนขับ (บางส่วน)' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  driver?: string;
}

export class IncidentRefDto {
  @ApiProperty() id!: string;
  @ApiProperty({ nullable: true, type: String }) label!: string | null;
}

export class IncidentVehicleDto {
  @ApiProperty({ example: 'veh_…' }) id!: string;
  @ApiProperty({ example: '70-1234' }) plate!: string;
  @ApiProperty({ example: 'TH-10' }) plateProvince!: string;
  @ApiProperty({ enum: ['OWN', 'SUBCONTRACT'] }) ownership!: 'OWN' | 'SUBCONTRACT';
}

export class IncidentFileDto {
  @ApiProperty({ example: 'doc_…' }) id!: string;
  @ApiProperty({ nullable: true, type: String }) filename!: string | null;
  @ApiProperty() mime!: string;
  @ApiProperty() bytes!: number;
}

export class IncidentPersonDto {
  @ApiProperty({ description: 'usr_… / drv_… / id ภายใน' }) id!: string;
  @ApiProperty({ nullable: true, type: String }) name!: string | null;
}

export class IncidentWorkOrderRefDto {
  @ApiProperty({ example: 'wo_…' }) id!: string;
  @ApiProperty({ example: 'WO-2611-0024' }) woNo!: string;
  @ApiProperty({ example: 'IN_PROGRESS' }) status!: string;
}

export class IncidentClaimDto {
  @ApiProperty({ enum: CLAIM_STATUSES }) status!: (typeof CLAIM_STATUSES)[number];
  @ApiProperty({ enum: CLAIM_TYPES, nullable: true }) claimType!:
    (typeof CLAIM_TYPES)[number] | null;
  @ApiProperty({ nullable: true, type: String }) insurer!: string | null;
  @ApiProperty({ nullable: true, type: String }) policyNo!: string | null;
  @ApiProperty({ nullable: true, type: String, example: 'vdoc_…' }) insuranceDocumentId!:
    string | null;
  @ApiProperty({ nullable: true, type: String }) claimNo!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date' }) filedOn!: string | null;
  @ApiProperty({ nullable: true, type: String, example: '48500.00', description: 'ยอดเรียกร้อง' })
  claimAmount!: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'ค่าเสียหายส่วนแรก' })
  deductibleAmount!: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'ยอดที่ประกันอนุมัติ' })
  approvedAmount!: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'ยอดที่ได้รับจากประกัน' })
  paidAmount!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date' }) paidOn!: string | null;
  @ApiProperty({ nullable: true, type: String }) paidRef!: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'เหตุผลที่ประกันปฏิเสธ' })
  rejectedReason!: string | null;
  @ApiProperty({ type: [IncidentFileDto] }) documents!: IncidentFileDto[];
}

/** คำเตือนของเคส (บันทึกได้แต่ควรตรวจ) */
export class IncidentWarningDto {
  @ApiProperty({
    enum: ['paid_exceeds_approved'],
    description:
      'paid_exceeds_approved = ยอดที่ได้รับจากประกันมากกว่ายอดอนุมัติ (spec/06 FLT-K ข้อ 8 — เตือน ไม่บล็อก)',
  })
  code!: 'paid_exceeds_approved';
  @ApiProperty() message!: string;
}

export class IncidentDto {
  @ApiProperty({ example: 'inc_…' }) id!: string;
  @ApiProperty({ example: 'ACC-2611-0007' }) incidentNo!: string;
  @ApiProperty({ enum: INCIDENT_STATUSES }) status!: (typeof INCIDENT_STATUSES)[number];
  @ApiProperty({
    enum: INCIDENT_STAGES,
    description: 'ขั้นของเคสที่แสดง (คำนวณจาก status + claim.status + ใบสั่งซ่อมที่กำลังซ่อม)',
  })
  stage!: (typeof INCIDENT_STAGES)[number];
  @ApiProperty({ enum: INCIDENT_SOURCES }) source!: (typeof INCIDENT_SOURCES)[number];
  @ApiProperty({ type: IncidentVehicleDto }) vehicle!: IncidentVehicleDto;
  @ApiProperty({ type: IncidentPersonDto, nullable: true }) driver!: IncidentPersonDto | null;
  @ApiProperty({
    type: IncidentRefDto,
    nullable: true,
    description: 'เที่ยว (`trp_…` + เลขเที่ยว)',
  })
  trip!: IncidentRefDto | null;
  @ApiProperty({ format: 'date-time' }) occurredAt!: string;
  @ApiProperty() locationText!: string;
  @ApiProperty({ nullable: true, type: Number }) lat!: number | null;
  @ApiProperty({ nullable: true, type: Number }) lng!: number | null;
  @ApiProperty({ enum: INCIDENT_TYPES }) incidentType!: (typeof INCIDENT_TYPES)[number];
  @ApiProperty({ enum: INCIDENT_SEVERITIES, nullable: true }) severity!:
    (typeof INCIDENT_SEVERITIES)[number] | null;
  @ApiProperty() description!: string;
  @ApiProperty({ type: [IncidentFileDto] }) photos!: IncidentFileDto[];
  @ApiProperty({ nullable: true, type: String }) policeReportNo!: string | null;
  @ApiProperty({ nullable: true, type: String }) policeStation!: string | null;
  @ApiProperty({ type: IncidentFileDto, nullable: true }) policeReport!: IncidentFileDto | null;
  @ApiProperty({ type: IncidentThirdPartyDto, nullable: true })
  thirdParty!: IncidentThirdPartyDto | null;
  @ApiProperty({ enum: INCIDENT_FAULTS, nullable: true }) atFault!:
    (typeof INCIDENT_FAULTS)[number] | null;
  @ApiProperty({ type: IncidentClaimDto }) claim!: IncidentClaimDto;
  @ApiProperty({ nullable: true, type: String }) estimatedDamage!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'ส่วนที่เราจ่ายเอง (ไม่รวมค่าเสียหายส่วนแรก)',
  })
  ownExpenseAmount!: string | null;
  @ApiProperty({ type: [IncidentWorkOrderRefDto], description: 'ใบสั่งซ่อมที่ผูก (ใหม่สุดก่อน)' })
  workOrders!: IncidentWorkOrderRefDto[];
  @ApiProperty({ type: IncidentPersonDto, nullable: true, description: 'ผู้บันทึก (ผู้ใช้)' })
  reportedBy!: IncidentPersonDto | null;
  @ApiProperty({ type: IncidentPersonDto, nullable: true }) closedBy!: IncidentPersonDto | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) closedAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) closeNote!: string | null;
  @ApiProperty({
    enum: INCIDENT_ACTIONS,
    isArray: true,
    description: 'การกระทำที่สถานะนี้ทำได้ — สิทธิ์ของผู้เรียกตรวจแยก',
  })
  actions!: (typeof INCIDENT_ACTIONS)[number][];
  @ApiProperty({ type: [IncidentWarningDto], description: 'คำเตือน (ไม่บล็อก) — ว่าง = ไม่มี' })
  warnings!: IncidentWarningDto[];
  @ApiProperty() version!: number;
  @ApiProperty({ format: 'date-time', description: 'เวลาที่ระบบรับ (receivedAt)' })
  createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class IncidentPageDto {
  @ApiProperty({ type: [IncidentDto] }) data!: IncidentDto[];
  @ApiProperty({ nullable: true, type: String }) nextCursor!: string | null;
  @ApiProperty() hasMore!: boolean;
}

export class IncidentSummaryDto {
  @ApiProperty() total!: number;
  @ApiProperty({ description: 'เคสเปิดอยู่ (ยังไม่ปิด)' }) open!: number;
  @ApiProperty() reported!: number;
  @ApiProperty() claimFiled!: number;
  @ApiProperty() insurerApproved!: number;
  @ApiProperty() repairing!: number;
  @ApiProperty() closed!: number;
  @ApiProperty({ example: '103500.00', description: 'ยอดเรียกร้องรวม (ทุกเคส)' })
  claimAmount!: string;
  @ApiProperty({ example: '22000.00', description: 'ได้รับจากประกันรวม' }) insurerPaid!: string;
  @ApiProperty({
    example: '5000.00',
    description:
      'ส่วนที่เราจ่ายเอง (ส่วนที่เราจ่ายเอง + ค่าเสียหายส่วนแรก) ของเคสที่ปิดแล้ว = vehicle_cost INCIDENT',
  })
  ownExpense!: string;
}
