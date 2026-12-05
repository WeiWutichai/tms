import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsString, MaxLength } from 'class-validator';
import { PendingPlanDto } from './plan-change.dto';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class BillingPlanDto {
  @ApiProperty({ example: 'std' }) code!: string;
  @ApiProperty({ example: 'Growth' }) name!: string;
  @ApiProperty({
    example: 1,
    description: 'เลขเวอร์ชันราคาที่บริษัทอยู่ (subscription — PLT-060 grandfather)',
  })
  version!: number;
  @ApiProperty({ format: 'date-time', description: 'วันมีผลของเวอร์ชันที่บริษัทอยู่' })
  effectiveFrom!: string;
  @ApiProperty({
    type: String,
    nullable: true,
    example: '280.00',
    description: 'บาท/รถ active/เดือน ก่อน VAT ตามเวอร์ชันของบริษัท · null = ตกลงราคา',
  })
  pricePerVehicleMonthly!: string | null;
  @ApiProperty({ type: String, nullable: true, example: '4500.00' }) minimumMonthly!: string | null;
  @ApiProperty({ description: 'ตกลงราคากับฝ่ายขาย (ไม่มีราคาต่อรถ)' }) isContactSales!: boolean;
  @ApiProperty({
    description:
      'ราคาเดิม (grandfathered) — มีเวอร์ชันใหม่ที่มีผลแล้วของแพ็กเกจเดียวกัน แต่บริษัทยังอยู่เวอร์ชันเดิม (PLT-060)',
  })
  keptPrice!: boolean;
  @ApiProperty({
    example: 2,
    description: 'เลขเวอร์ชันที่มีผลตอนนี้ของแพ็กเกจ (ลูกค้าใหม่ได้ราคานี้)',
  })
  currentVersion!: number;
  @ApiProperty({ type: String, nullable: true, example: '300.00' })
  currentPricePerVehicleMonthly!: string | null;
}

export class BillingUsageDto {
  @ApiProperty({ example: '2026-11' }) period!: string;
  @ApiProperty({ example: 12, description: 'รถ active เดือนนี้ (เวลาไทย — P1-ST1-T06)' })
  activeVehicles!: number;
  @ApiProperty({ example: 10 }) ownVehicles!: number;
  @ApiProperty({ example: 2 }) subcontractVehicles!: number;
  @ApiProperty({
    type: Number,
    nullable: true,
    example: 20,
    description: 'โควตารถ · null = ไม่จำกัด',
  })
  vehicleLimit!: number | null;
  @ApiProperty({ example: 1.25, description: 'พื้นที่ POD + ไฟล์แนบ (GB) — ไม่มีโควตาในเฟส 1' })
  podStorageGb!: number;
  @ApiProperty({
    example: 1,
    description:
      'connector โปรแกรมบัญชีที่เปิดใช้อยู่ (adapter ที่ใช้ add-on `conn_acct` — P1-ST5-T06)',
  })
  connectors!: number;
  @ApiProperty({
    description: 'มีสิทธิ์ connector โปรแกรมบัญชี (entitlement `conn_acct` — ซื้อ add-on แล้ว)',
  })
  connectorEnabled!: boolean;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'จำนวน connector โปรแกรมบัญชีสูงสุด (= จำนวน add-on) · null = ไม่จำกัด',
  })
  connectorLimit!: number | null;
  @ApiProperty({ example: 1840, description: 'คำขอ Open API เดือนนี้ (REST + MCP)' })
  apiCalls!: number;
  @ApiProperty({ description: 'แพ็กเกจรวม Open API (entitlement `api`)' }) apiEnabled!: boolean;
  @ApiProperty({ type: Number, nullable: true, example: 300, description: 'rate limit req/นาที' })
  apiRateLimit!: number | null;
  @ApiProperty({
    description: 'P2-ST2-T07 มี add-on Driver app (entitlement `driver_app`) — แสดงแถวคนขับ active',
  })
  driverAppEnabled!: boolean;
  @ApiProperty({
    example: 12,
    description:
      'คนขับ active ที่คิดเงินเดือนนี้ (sync จากแอปสำเร็จ ≥ 1 ครั้ง — add-on Driver app คิดตามจำนวนนี้)',
  })
  activeDrivers!: number;
}

export class BillingEstimateDto {
  @ApiProperty({ description: 'ประมาณการได้ (ราคาไม่ใช่ "ตกลงราคา")' }) priced!: boolean;
  @ApiProperty({
    example: '12.00',
    description: 'รถ active ที่คิดเงิน = รถบริษัท + รถร่วม × weight',
  })
  billableVehicles!: string;
  @ApiProperty({ type: String, nullable: true }) vehicleCharge!: string | null;
  @ApiProperty({ type: String, nullable: true }) minimumMonthly!: string | null;
  @ApiProperty() minimumApplied!: boolean;
  @ApiProperty({ type: String, nullable: true, description: 'รายปี: ค่ารายปีจ่ายล่วงหน้า' })
  annualPrepaid!: string | null;
  @ApiProperty({ example: '0.00' }) addons!: string;
  @ApiProperty({ example: '0.00' }) discounts!: string;
  @ApiProperty({ type: String, nullable: true, description: 'ยอดก่อน VAT' }) subtotal!:
    string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'ประมาณการ VAT 7% — ไม่ใช่เอกสารภาษี (R-03)',
  })
  vatEstimate!: string | null;
  @ApiProperty({ type: String, nullable: true }) totalEstimate!: string | null;
}

export const MODULE_STATES = [
  'included',
  'addon',
  'grant',
  'addon_available',
  'locked',
  'revoked',
] as const;

export class BillingModuleDto {
  @ApiProperty({ example: 'report' }) key!: string;
  @ApiProperty({ example: 'รายงานและลูกค้า' }) category!: string;
  @ApiProperty({ example: 'รายงาน' }) nameTh!: string;
  @ApiProperty({ type: String, nullable: true }) nameEn!: string | null;
  @ApiProperty({ enum: ['boolean', 'limit', 'metered'] }) type!: string;
  @ApiProperty({
    description:
      'ยังไม่มีโมดูลจริง — แสดงป้าย "เร็ว ๆ นี้" (ธงแสดงผล สิทธิ์แพ็กเกจไม่เปลี่ยน — PLAN §11 ข้อ 2)',
  })
  comingSoon!: boolean;
  @ApiProperty({
    enum: MODULE_STATES,
    description:
      'included = แพ็กเกจรวม (✓) · addon = add-on ที่ซื้อแล้ว · grant = สิทธิ์พิเศษจากผู้ให้บริการ (override) · ' +
      'addon_available = แพ็กเกจนี้ซื้อเป็น add-on ได้ · locked = อยู่ในแพ็กเกจสูงกว่า (🔒) · revoked = ผู้ให้บริการปิดสิทธิ์',
  })
  state!: (typeof MODULE_STATES)[number];
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'โควตาที่ได้ (ฟีเจอร์แบบ limit) · null = ไม่จำกัด/เปิดปิด',
  })
  limit!: number | null;
  @ApiProperty({ type: String, nullable: true, description: 'locked: แพ็กเกจแรกที่รวมไว้' })
  planName!: string | null;
}

export class BillingSummaryDto {
  @ApiProperty({ example: 'trialing', description: 'สถานะบริษัท (ตัวพิมพ์เล็ก — ตาราง 1.6)' })
  status!: string;
  @ApiProperty({ type: BillingPlanDto }) plan!: BillingPlanDto;
  @ApiProperty({ enum: ['monthly', 'annual'] }) billingCycle!: string;
  @ApiProperty({ type: Number, nullable: true }) committedVehicles!: number | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) trialEndsAt!: string | null;
  @ApiProperty({ type: Number, nullable: true, description: 'ทดลองใช้: เหลือกี่วัน (วันที่ไทย)' })
  trialDaysLeft!: number | null;
  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'สิ้นรอบปัจจุบัน (ต่ออายุ)',
  })
  currentPeriodEnd!: string | null;
  @ApiProperty({ description: 'ขอยกเลิกเมื่อครบรอบแล้ว' }) cancelAtPeriodEnd!: boolean;
  @ApiProperty({
    type: PendingPlanDto,
    nullable: true,
    description: 'P1-ST3-T05 ดาวน์เกรดที่รอมีผลต้นรอบบิลถัดไป',
  })
  pendingPlan!: PendingPlanDto | null;
  @ApiProperty({
    description:
      'P1-ST3-T05 ทดลองใช้และเลือกแพ็กเกจแล้ว — ครบทดลองใช้แล้วเริ่มรอบบิล (รอชำระงวดแรก)',
  })
  planSelected!: boolean;
  @ApiProperty({
    type: String,
    format: 'date',
    nullable: true,
    description:
      'P1-ST3-T09 ใช้งานได้ถึง (วันที่ไทย รวมวันนั้น — ทีมงานตั้ง หรือวันหมดทดลองใช้) · เลยวันนี้ = เข้าระบบไม่ได้ · null = ไม่จำกัด',
  })
  serviceUntil!: string | null;
  @ApiProperty({
    description: 'P1-ST3-T09 วันใช้งานได้ถึงมาจากทีมงานตั้ง (false = วันหมดทดลองใช้/ไม่จำกัด)',
  })
  serviceUntilSet!: boolean;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'P1-ST3-T09 เหลือกี่วันถึงวันใช้งานได้ถึง (วันนั้น = 0)',
  })
  serviceDaysLeft!: number | null;
  @ApiProperty({
    description: 'P1-ST3-T09 เตือนล่วงหน้ากี่วัน (ค่าตั้ง `service.expiryWarnDays` · 0 = ไม่เตือน)',
  })
  serviceWarnDays!: number;
  @ApiProperty({ type: BillingUsageDto }) usage!: BillingUsageDto;
  @ApiProperty({ type: BillingEstimateDto, description: 'ประมาณการบิลเดือนนี้ (ยอดก่อน VAT)' })
  estimate!: BillingEstimateDto;
  @ApiProperty({
    type: [BillingModuleDto],
    description: 'ตารางโมดูล (ฟีเจอร์ที่ขายในเฟส 1 — ไม่รวมหมวดโควตา)',
  })
  modules!: BillingModuleDto[];
  @ApiProperty({
    type: [String],
    example: ['transfer'],
    description: 'ช่องทางชำระที่เปิด (ค่าตั้ง `billing.paymentMethods` — R-04: เฟส 1 = transfer)',
  })
  paymentMethods!: string[];
  @ApiProperty({
    description: 'ผู้เรียกมีสิทธิ์ `billing:write` (จัดการแพ็กเกจ/ชำระเงิน/ข้อมูลผู้ซื้อ)',
  })
  canManage!: boolean;
}

export class BillingDocumentDto {
  @ApiProperty({ example: 'pinv_…' }) id!: string;
  @ApiProperty({ example: 'INV-2611-0012', description: 'เลขที่จากระบบบัญชีของผู้ให้บริการ' })
  number!: string;
  @ApiProperty({ example: '2026-10' }) period!: string;
  @ApiProperty({ type: String, nullable: true }) description!: string | null;
  @ApiProperty({ format: 'date' }) issueDate!: string;
  @ApiProperty({ format: 'date' }) dueDate!: string;
  @ApiProperty({ example: '6720.00' }) subtotal!: string;
  @ApiProperty({ example: '470.40' }) vatAmount!: string;
  @ApiProperty({ example: '7190.40' }) total!: string;
  @ApiProperty({ example: '0.00' }) paidAmount!: string;
  @ApiProperty({ enum: ['open', 'partially_paid', 'paid'] }) status!: string;
  @ApiProperty({ description: 'ยังชำระไม่ครบและเลยวันครบกำหนด (เวลาไทย)' }) overdue!: boolean;
  @ApiProperty({ description: 'มีไฟล์ PDF ให้ดาวน์โหลด' }) hasPdf!: boolean;
}
export class BillingDocumentListDto {
  @ApiProperty({ type: [BillingDocumentDto] }) data!: BillingDocumentDto[];
}

export class BillingContactDto {
  @ApiProperty({ example: 'บริษัท ขนส่งตัวอย่าง จำกัด' }) name!: string;
  @ApiProperty({ example: '0105561234567' }) taxId!: string;
  @ApiProperty({ example: '00000', description: 'สาขา 5 หลัก (00000 = สำนักงานใหญ่)' })
  branchCode!: string;
  @ApiProperty() address!: string;
  @ApiProperty({ type: [String], description: 'อีเมลรับเอกสารค่าบริการ (1–5)' }) emails!: string[];
  @ApiProperty({ description: 'ยังไม่เคยบันทึก — ค่าเริ่มจากนิติบุคคลของบริษัท' })
  isDefault!: boolean;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) updatedAt!: string | null;
}

export class PutBillingContactDto {
  @ApiProperty({ maxLength: 200 })
  @Transform(trim)
  @IsString()
  @MaxLength(200)
  name!: string;
  @ApiProperty({ example: '0105561234567' })
  @Transform(trim)
  @IsString()
  @MaxLength(13)
  taxId!: string;
  @ApiProperty({ example: '00000' })
  @Transform(trim)
  @IsString()
  @MaxLength(5)
  branchCode!: string;
  @ApiProperty({ maxLength: 500 })
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  address!: string;
  @ApiProperty({ type: [String], minItems: 1, maxItems: 5 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5)
  @IsString({ each: true })
  @MaxLength(254, { each: true })
  emails!: string[];
}
