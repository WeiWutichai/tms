import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateBy,
} from 'class-validator';
import {
  WORK_ORDER_EVENTS,
  WORK_ORDER_ORIGINS,
  WORK_ORDER_PRIORITIES,
  WORK_ORDER_STATUSES,
  WORK_ORDER_TYPES,
  WORKSHOP_TYPES,
} from '@tms/domain';
import { CleanText, IsNullable, IsOptionalNotNull } from '../master/master-kit';

const MONEY_RE = /^\d{1,12}(\.\d{1,2})?$/;
const DOC_ID_RE = /^doc_[0-9a-f]{32}$/;
const VENDOR_ID_RE = /^ven_[0-9a-f]{32}$/;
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

/** เปิดใบสั่งซ่อมจากหน้าเว็บ (origin MANUAL · reportedVia WEB) — สถานะเริ่ม REPORTED (รออนุมัติ) */
export class CreateWorkOrderDto {
  @ApiProperty({
    example: 'veh_…',
    description: 'รถบริษัทที่ยังไม่ปลดระวาง (รถร่วมไม่มีใบสั่งซ่อม — docs/01 §3.8)',
  })
  @IsString()
  @MaxLength(80)
  vehicleId!: string;

  @ApiProperty({
    enum: WORK_ORDER_TYPES,
    description:
      'ประเภทงาน (spec/06 FLT-E) — หน้าเว็บเลือก PM / BREAKDOWN (แจ้งเสีย) / ACCIDENT (อุบัติเหตุ)',
  })
  @IsIn([...WORK_ORDER_TYPES])
  workType!: (typeof WORK_ORDER_TYPES)[number];

  @ApiProperty({ minLength: 5, maxLength: 1000, example: 'แอร์ไม่เย็น มีแต่ลมร้อน' })
  @CleanText()
  @IsText(5, 1000)
  symptom!: string;

  @ApiPropertyOptional({ enum: WORK_ORDER_PRIORITIES, default: 'NORMAL' })
  @IsOptionalNotNull()
  @IsIn([...WORK_ORDER_PRIORITIES])
  priority?: (typeof WORK_ORDER_PRIORITIES)[number];

  @ApiPropertyOptional({
    enum: WORKSHOP_TYPES,
    nullable: true,
    description: 'อู่ภายใน / ภายนอก — ไม่ส่ง = เลือกตอนอนุมัติ',
  })
  @IsNullable()
  @IsIn([...WORKSHOP_TYPES])
  workshopType?: (typeof WORKSHOP_TYPES)[number] | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    maxLength: 120,
    deprecated: true,
    description:
      'เลิกใช้ — ใช้ `vendorId` (ทะเบียนผู้ขาย) · ยังรับชื่ออู่ภายนอกแบบพิมพ์เองเพื่อ client เดิม (ไม่ผูกผู้ขาย)',
  })
  @IsNullable()
  @CleanText()
  @IsText(1, 120)
  workshopName?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    example: 'ven_…',
    description:
      'อู่ภายนอกจากทะเบียนผู้ขาย (`GET /v1/vendors?workshop=true` — อู่/ร้านยาง/ร้านอะไหล่ ที่ใช้งานอยู่) — ส่ง = อู่ภายนอก (MD-180)',
  })
  @IsNullable()
  @Matches(VENDOR_ID_RE)
  vendorId?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    example: 'mpl_…',
    description:
      'เปิดจาก PM ครบกำหนด (งานในแผน PM ของประเภทรถคันนี้) → ที่มา PM · ประเภทงานต้องเป็น PM · รอบนี้มีใบที่ยังไม่ปิดอยู่แล้ว → 409 `pm_already_scheduled`',
  })
  @IsNullable()
  @Matches(/^mpl_[0-9a-f]{32}$/)
  maintenancePlanId?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    example: '4500.00',
    description: 'ยอดประเมิน (บาท ทศนิยม 2 ตำแหน่ง · ไม่แยก VAT)',
  })
  @IsNullable()
  @Matches(MONEY_RE)
  estimatedAmount?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    example: 182340,
    description: 'เลขไมล์ ณ วันแจ้ง — ไม่ส่ง = เลขไมล์ปัจจุบันของรถ',
  })
  @IsNullable()
  @Type(() => Number)
  @Min(0)
  @Max(99_999_999)
  odometerKm?: number | null;

  @ApiPropertyOptional({
    type: [String],
    maxItems: 10,
    description: 'รูปอาการ (`doc_…` รูปที่อัปโหลดเสร็จแล้ว ยังไม่ผูกกับรายการอื่น)',
  })
  @IsOptionalNotNull()
  @IsArray()
  @ArrayMaxSize(10)
  @Matches(DOC_ID_RE, { each: true })
  photoDocumentIds?: string[];
}

/** อนุมัติ (docs/01 §4.6 "approver อนุมัติ → เลือกอู่ภายใน/ภายนอก") — เหตุผล ≥ 5 ตัวอักษร (ต้นแบบ vWap) */
export class ApproveWorkOrderDto {
  @ApiProperty({ minLength: 5, maxLength: 500, example: 'ตรวจแล้วตรงกับอาการที่แจ้ง' })
  @CleanText()
  @IsText(5, 500)
  reason!: string;

  @ApiPropertyOptional({
    enum: WORKSHOP_TYPES,
    description: 'อู่ภายใน / ภายนอก — บังคับถ้าใบยังไม่ได้เลือก',
  })
  @IsOptionalNotNull()
  @IsIn([...WORKSHOP_TYPES])
  workshopType?: (typeof WORKSHOP_TYPES)[number];

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    maxLength: 120,
    deprecated: true,
    description: 'เลิกใช้ — ใช้ `vendorId` · ยังรับชื่ออู่ภายนอกแบบพิมพ์เองเพื่อ client เดิม',
  })
  @IsNullable()
  @CleanText()
  @IsText(1, 120)
  workshopName?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    example: 'ven_…',
    description:
      'อู่ภายนอกจากทะเบียนผู้ขาย (`GET /v1/vendors?workshop=true` — อู่/ร้านยาง/ร้านอะไหล่ ที่ใช้งานอยู่) — ส่ง = อู่ภายนอก (MD-180)',
  })
  @IsNullable()
  @Matches(VENDOR_ID_RE)
  vendorId?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, example: '4500.00' })
  @IsNullable()
  @Matches(MONEY_RE)
  estimatedAmount?: string | null;
}

/** ไม่อนุมัติ / ยกเลิก / ส่งกลับซ่อมต่อ — เหตุผล 10–500 ตัวอักษร */
export class WorkOrderReasonDto {
  @ApiProperty({ minLength: 10, maxLength: 500, example: 'แจ้งซ้ำกับใบก่อนหน้า ผิดคัน' })
  @CleanText()
  @IsText(10, 500)
  reason!: string;
}

/** ไม่อนุมัติ — docs/01 §4.6 reason_code (หมวด WORK_ORDER_REJECT) + รายละเอียด · เหตุผล + รายละเอียดรวม ≥ 10 ตัวอักษร */
export class RejectWorkOrderDto {
  @ApiProperty({
    example: 'rsn_…',
    description:
      'เหตุผลมาตรฐานหมวด WORK_ORDER_REJECT (`GET /v1/reason-codes?category=WORK_ORDER_REJECT`)',
  })
  @IsString()
  @MaxLength(120)
  reasonCodeId!: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    maxLength: 500,
    description: 'รายละเอียด — บังคับเมื่อเหตุผลตั้ง "ต้องมีหมายเหตุ"',
  })
  @IsNullable()
  @CleanText()
  @IsText(1, 500)
  note?: string | null;
}

/** ปิดงาน (docs/01 §4.6 DONE → CLOSED) — ยอดจริงเขียน vehicle_cost หมวด REPAIR 1 แถว */
export class CloseWorkOrderDto {
  @ApiProperty({
    example: '4820.00',
    description:
      'ค่าใช้จ่ายรวมตามใบเสร็จ/ใบแจ้งหนี้อู่ (บาท · ไม่แยก VAT — OPEN) · 0 = ไม่มีค่าใช้จ่าย',
  })
  @Matches(MONEY_RE)
  totalAmount!: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    maxLength: 60,
    description: 'เลขที่ใบเสร็จ/ใบแจ้งหนี้อู่ — บังคับเมื่ออู่ภายนอก',
  })
  @IsNullable()
  @CleanText()
  @IsText(1, 60)
  vendorInvoiceNo?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'ไฟล์ใบเสร็จอู่ (`doc_…` PDF/รูป) — บังคับเมื่ออู่ภายนอก (FLT-083)',
  })
  @IsNullable()
  @Matches(DOC_ID_RE)
  vendorInvoiceDocumentId?: string | null;
}

export class WorkOrderListQuery {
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

  @ApiPropertyOptional({ description: `คั่นด้วย , (${WORK_ORDER_STATUSES.join(', ')})` })
  @IsOptional()
  @Matches(csv(WORK_ORDER_STATUSES))
  status?: string;

  @ApiPropertyOptional({ description: `คั่นด้วย , (${WORK_ORDER_TYPES.join(', ')})` })
  @IsOptional()
  @Matches(csv(WORK_ORDER_TYPES))
  workType?: string;

  @ApiPropertyOptional({ description: `คั่นด้วย , (${WORK_ORDER_ORIGINS.join(', ')})` })
  @IsOptional()
  @Matches(csv(WORK_ORDER_ORIGINS))
  origin?: string;

  @ApiPropertyOptional({ description: 'รถ (`veh_…`)' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  vehicleId?: string;

  @ApiPropertyOptional({ description: 'ผู้ขาย / อู่ (`ven_…`)' })
  @IsOptional()
  @Matches(VENDOR_ID_RE)
  vendorId?: string;

  @ApiPropertyOptional({ description: 'ค้นเลข WO (บางส่วน)' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  woNo?: string;

  @ApiPropertyOptional({ description: 'ค้นทะเบียน (บางส่วน)' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  plate?: string;

  @ApiPropertyOptional({ description: 'ค้นอาการ/งาน (บางส่วน)' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  symptom?: string;

  @ApiPropertyOptional({ description: 'ค้นชื่ออู่ (บางส่วน · "ภายใน" = อู่ภายใน)' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  workshop?: string;

  @ApiPropertyOptional({
    description: 'เคสอุบัติเหตุที่ผูก (`inc_…`) · `none` = ใบที่ยังไม่ผูกเคส (P2D-ST5-T02)',
  })
  @IsOptional()
  @Matches(/^(none|inc_[0-9a-f]{32})$/)
  incidentId?: string;

  @ApiPropertyOptional({
    enum: ['done_month', 'cost_month'],
    description:
      'การ์ดของหน้า: done_month = ซ่อมเสร็จเดือนนี้ (DONE/CLOSED ที่ออกจากอู่เดือนนี้ เวลาไทย) · cost_month = ปิดงานเดือนนี้ (ค่าซ่อมเดือนนี้)',
  })
  @IsOptional()
  @IsIn(['done_month', 'cost_month'])
  period?: 'done_month' | 'cost_month';
}

/** `GET /v1/vehicles/{id}/work-orders` — ตัวกรองเดียวกับรายการหลัก (ยกเว้นรถ) */
export class VehicleWorkOrderListQuery extends OmitType(WorkOrderListQuery, [
  'vehicleId',
] as const) {}

export class WorkOrderVehicleDto {
  @ApiProperty({ example: 'veh_…' }) id!: string;
  @ApiProperty({ example: '70-1234' }) plate!: string;
  @ApiProperty({ example: 'TH-10' }) plateProvince!: string;
}

export class WorkOrderFileDto {
  @ApiProperty({ example: 'doc_…' }) id!: string;
  @ApiProperty({ nullable: true, type: String }) filename!: string | null;
  @ApiProperty() mime!: string;
  @ApiProperty() bytes!: number;
}

export class WorkOrderPersonDto {
  @ApiProperty({ description: 'usr_… / drv_… / id ภายใน' }) id!: string;
  @ApiProperty({ nullable: true, type: String }) name!: string | null;
}

export class WorkOrderVendorDto {
  @ApiProperty({ example: 'ven_…' }) id!: string;
  @ApiProperty({ example: 'VEN-0001' }) code!: string;
  @ApiProperty({ example: 'อู่ ช.เจริญการช่าง', description: 'ชื่อปัจจุบันในทะเบียนผู้ขาย' })
  name!: string;
}

export class WorkOrderPmPlanDto {
  @ApiProperty({ example: 'mpl_…' }) id!: string;
  @ApiProperty({ example: 'เปลี่ยนน้ำมันเครื่อง' }) name!: string;
}

export class WorkOrderRejectReasonDto {
  @ApiProperty({ example: 'rsn_…' }) reasonCodeId!: string;
  @ApiProperty({ example: 'NOT_NEEDED' }) code!: string;
  @ApiProperty({ example: 'ตรวจแล้วไม่ต้องซ่อม' }) label!: string;
  @ApiProperty({ nullable: true, type: String, description: 'รายละเอียดเพิ่ม' }) note!:
    string | null;
}

export class WorkOrderDto {
  @ApiProperty({ example: 'wo_…' }) id!: string;
  @ApiProperty({ example: 'WO-2611-0012' }) woNo!: string;
  @ApiProperty({ type: WorkOrderVehicleDto }) vehicle!: WorkOrderVehicleDto;
  @ApiProperty({ enum: WORK_ORDER_STATUSES }) status!: (typeof WORK_ORDER_STATUSES)[number];
  @ApiProperty({ enum: WORK_ORDER_ORIGINS }) origin!: (typeof WORK_ORDER_ORIGINS)[number];
  @ApiProperty({ enum: WORK_ORDER_TYPES }) workType!: (typeof WORK_ORDER_TYPES)[number];
  @ApiProperty({
    nullable: true,
    type: String,
    example: 'inc_…',
    description: 'เคสอุบัติเหตุที่ผูก (docs/01 §3.8 `incident_id` — P2D-ST5-T02)',
  })
  incidentId!: string | null;
  @ApiProperty({ nullable: true, type: String, example: 'ACC-2611-0007' }) incidentNo!:
    string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: 'dvir_…',
    description:
      'ใบตรวจรถก่อนออกใบแรกที่ผูกกับใบนี้ (ใบที่เปิด — ใบตรวจภายหลังที่ข้อวิกฤตไม่ผ่านซ้ำผูกใบเดิมได้ · P2D-ST7-T01) · รูปข้อบกพร่องที่อัปโหลดเสร็จของทุกใบตรวจที่ผูกรวมอยู่ใน `photos`',
  })
  dvirReportId!: string | null;
  @ApiProperty({ enum: WORK_ORDER_PRIORITIES }) priority!: (typeof WORK_ORDER_PRIORITIES)[number];
  @ApiProperty() symptom!: string;
  @ApiProperty({ type: [WorkOrderFileDto], description: 'รูปอาการ (จากคนขับ/ผู้แจ้ง)' })
  photos!: WorkOrderFileDto[];
  @ApiProperty({ nullable: true, enum: ['APP', 'LINK', 'WEB'] })
  reportedVia!: 'APP' | 'LINK' | 'WEB' | null;
  @ApiProperty({ format: 'date-time' }) reportedAt!: string;
  @ApiProperty({ type: WorkOrderPersonDto, nullable: true, description: 'ผู้แจ้ง (ผู้ใช้)' })
  reportedBy!: WorkOrderPersonDto | null;
  @ApiProperty({
    type: WorkOrderPersonDto,
    nullable: true,
    description: 'คนขับที่แจ้ง (แอป/ลิงก์)',
  })
  reportedByDriver!: WorkOrderPersonDto | null;
  @ApiProperty({ nullable: true, enum: WORKSHOP_TYPES })
  workshopType!: (typeof WORKSHOP_TYPES)[number] | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'ชื่ออู่ภายนอก ณ เวลาเลือก (snapshot) — ใบก่อนมีทะเบียนผู้ขาย = ชื่อที่พิมพ์เอง',
  })
  workshopName!: string | null;
  @ApiProperty({
    type: WorkOrderVendorDto,
    nullable: true,
    description:
      'ผู้ขาย / อู่ภายนอก (docs/01 §3.8 `vendor_id`) — null = อู่ภายใน/ยังไม่เลือก/ใบเดิมที่พิมพ์ชื่อเอง',
  })
  vendor!: WorkOrderVendorDto | null;
  @ApiProperty({
    type: WorkOrderPmPlanDto,
    nullable: true,
    description: 'งานในแผน PM ที่เปิดใบนี้ (origin PM — docs/01 §3.8 `maintenance_schedule_id`)',
  })
  maintenancePlan!: WorkOrderPmPlanDto | null;
  @ApiProperty({ nullable: true, type: Number, description: 'เลขไมล์ ณ วันแจ้ง (กม.)' })
  odometerKm!: number | null;
  @ApiProperty({ nullable: true, type: String, example: '4500.00' }) estimatedAmount!:
    string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: '4820.00',
    description: 'ยอดจริงตอนปิดงาน',
  })
  totalAmount!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date-time',
    description: 'รถเข้าอู่ (เริ่มซ่อม)',
  })
  actualInAt!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date-time',
    description: 'ซ่อมเสร็จ (ออกจากอู่)',
  })
  actualOutAt!: string | null;
  @ApiProperty({ type: WorkOrderPersonDto, nullable: true }) approvedBy!: WorkOrderPersonDto | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) approvedAt!: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'เหตุผลอนุมัติ' })
  approvalNote!: string | null;
  @ApiProperty({
    type: WorkOrderRejectReasonDto,
    nullable: true,
    description: 'เหตุผลไม่อนุมัติ (reason_code WORK_ORDER_REJECT — snapshot ณ เวลาเลือก)',
  })
  rejectReason!: WorkOrderRejectReasonDto | null;
  @ApiProperty({ nullable: true, type: String }) cancelledReason!: string | null;
  @ApiProperty({ nullable: true, type: String }) vendorInvoiceNo!: string | null;
  @ApiProperty({ type: WorkOrderFileDto, nullable: true, description: 'ใบเสร็จ/ใบแจ้งหนี้อู่' })
  vendorInvoice!: WorkOrderFileDto | null;
  @ApiProperty({ type: WorkOrderPersonDto, nullable: true }) closedBy!: WorkOrderPersonDto | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) closedAt!: string | null;
  @ApiProperty({
    enum: WORK_ORDER_EVENTS,
    isArray: true,
    description: 'การกระทำที่สถานะนี้ทำได้ (docs/01 §4.6) — สิทธิ์ของผู้เรียกตรวจแยก',
  })
  actions!: (typeof WORK_ORDER_EVENTS)[number][];
  @ApiProperty() version!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class WorkOrderPageDto {
  @ApiProperty({ type: [WorkOrderDto] }) data!: WorkOrderDto[];
  @ApiProperty({ nullable: true, type: String }) nextCursor!: string | null;
  @ApiProperty() hasMore!: boolean;
}

export class WorkOrderSummaryDto {
  @ApiProperty() total!: number;
  @ApiProperty({ description: 'REPORTED (รออนุมัติ)' }) reported!: number;
  @ApiProperty() approved!: number;
  @ApiProperty() inProgress!: number;
  @ApiProperty() done!: number;
  @ApiProperty() closed!: number;
  @ApiProperty() rejected!: number;
  @ApiProperty() cancelled!: number;
  @ApiProperty({ description: 'ซ่อมเสร็จเดือนนี้ (DONE/CLOSED ที่ออกจากอู่เดือนนี้ เวลาไทย)' })
  doneThisMonth!: number;
  @ApiProperty({
    example: '12500.00',
    description: 'ค่าซ่อมเดือนนี้ = vehicle_cost หมวด REPAIR จากใบสั่งซ่อมที่ปิดงานเดือนนี้',
  })
  costThisMonth!: string;
  @ApiProperty({ description: 'ใบที่ปิดงานเดือนนี้ (ตัวนับของการ์ดค่าซ่อม)' })
  closedThisMonth!: number;
}
