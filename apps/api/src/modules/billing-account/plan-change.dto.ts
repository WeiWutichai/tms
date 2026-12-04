import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** เหตุผลที่ยกเลิก (ต้นแบบ v4 `bl.whys` — PLT-093 "ตัวเลือก + ข้อความ") */
export const CANCEL_REASON_CODES = [
  'price',
  'features',
  'other_system',
  'closing',
  'other',
] as const;
export type CancelReasonCode = (typeof CANCEL_REASON_CODES)[number];

export class ProrationShareDto {
  @ApiProperty({ example: 'start' }) planCode!: string;
  @ApiProperty({ example: 'Starter' }) planName!: string;
  @ApiProperty({ example: 15, description: 'จำนวนวันในแพ็กเกจนี้ของเดือน' }) days!: number;
  @ApiProperty({ example: 30 }) daysInMonth!: number;
  @ApiProperty({
    type: String,
    nullable: true,
    example: '4200.00',
    description: 'ยอดเต็มเดือนของแพ็กเกจนี้ ณ รถ active เดือนนี้ (ก่อน VAT)',
  })
  monthly!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    example: '2100.00',
    description: 'ยอดตามสัดส่วนวัน',
  })
  amount!: string | null;
}

export class PlanChangeProrationDto {
  @ApiProperty({ example: '2026-11' }) period!: string;
  @ApiProperty({ example: 16, description: 'วันที่ของเดือนที่เปลี่ยน (เวลาไทย)' }) day!: number;
  @ApiProperty({ example: 30 }) daysInMonth!: number;
  @ApiProperty({ type: ProrationShareDto }) from!: ProrationShareDto;
  @ApiProperty({ type: ProrationShareDto }) to!: ProrationShareDto;
  @ApiProperty({
    type: String,
    nullable: true,
    example: '4350.00',
    description: 'รวมเดือนนี้ก่อน VAT',
  })
  subtotal!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    example: '150.00',
    description: 'ผลต่างเทียบกับอยู่แพ็กเกจเดิมทั้งเดือน (ติดลบ = ลดลง)',
  })
  difference!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'ประมาณการ VAT 7% — แสดงผลเท่านั้น' })
  vatEstimate!: string | null;
  @ApiProperty({ type: String, nullable: true }) totalEstimate!: string | null;
}

export class PlanLossDto {
  @ApiProperty({ example: 'conn' }) key!: string;
  @ApiProperty({ example: 'เชื่อมโปรแกรมบัญชี (connector)' }) nameTh!: string;
  @ApiProperty({
    enum: ['removed', 'addon', 'limit'],
    description: 'removed = ไม่มีในแพ็กเกจใหม่ · addon = ต้องซื้อเพิ่ม · limit = โควตาลดลง',
  })
  kind!: string;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'โควตาเดิม (null = ไม่จำกัด/เปิด-ปิด)',
  })
  fromLimit!: number | null;
  @ApiProperty({ type: Number, nullable: true, description: 'โควตาใหม่ (kind = limit)' })
  toLimit!: number | null;
}

export class PlanOverQuotaDto {
  @ApiProperty({ example: 'veh' }) key!: string;
  @ApiProperty({ example: 'รถ active / เดือน' }) nameTh!: string;
  @ApiProperty({ example: 24, description: 'ใช้อยู่ตอนนี้' }) used!: number;
  @ApiProperty({ example: 20, description: 'โควตาของแพ็กเกจใหม่ (0 = ไม่มีในแพ็กเกจ)' })
  limit!: number;
  @ApiProperty({ example: 4, description: 'จำนวนที่เกิน' }) over!: number;
}

export class PlanOptionDto {
  @ApiProperty({ example: 'biz' }) code!: string;
  @ApiProperty({ example: 'Business' }) name!: string;
  @ApiProperty({ type: String, nullable: true, example: '220.00' })
  pricePerVehicleMonthly!: string | null;
  @ApiProperty({ type: String, nullable: true, example: '13500.00' }) minimumMonthly!:
    string | null;
  @ApiProperty({ example: 61 }) vehicleMin!: number;
  @ApiProperty({ type: Number, nullable: true, example: 200 }) vehicleMax!: number | null;
  @ApiProperty() isContactSales!: boolean;
  @ApiProperty({ description: 'แพ็กเกจปัจจุบันของบริษัท' }) isCurrent!: boolean;
  @ApiProperty({ description: 'แพ็กเกจแรก (ถูกสุด) ในแคตตาล็อก — การ์ดแสดง "งานปิดเดือนครบ"' })
  isFirst!: boolean;
  @ApiProperty({
    type: [String],
    description: 'ฟีเจอร์ (ชื่อไทย) ที่แพ็กเกจนี้เพิ่มจากแพ็กเกจก่อนหน้า — แบบหน้าราคา',
  })
  addedFeatures!: string[];
  @ApiProperty({
    type: [String],
    description:
      'ชื่อใน `addedFeatures` ที่ยังไม่มีโมดูลจริง (feature.comingSoon) — การ์ดแสดง "เร็ว ๆ นี้" ต่อท้าย (PLAN §11 ข้อ 2)',
  })
  addedFeaturesComingSoon!: string[];
  @ApiProperty({
    enum: ['current', 'upgrade', 'downgrade', 'contact_sales'],
    description: 'เทียบกับแพ็กเกจปัจจุบันตามลำดับแคตตาล็อก',
  })
  direction!: string;
  @ApiProperty({
    enum: ['immediate', 'next_period'],
    nullable: true,
    description:
      'อัปเกรด/ทดลองใช้ = ทันที · ดาวน์เกรด = รอบบิลถัดไป (PLT-092) · null = เลือกไม่ได้ (ปัจจุบัน/ตกลงราคา)',
  })
  effective!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) effectiveAt!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'ยอดต่อเดือนของแพ็กเกจนี้ ณ รถ active เดือนนี้ (ก่อน VAT)',
  })
  monthlyEstimate!: string | null;
  @ApiProperty({
    type: PlanChangeProrationDto,
    nullable: true,
    description: 'อัปเกรดระหว่างรอบบิลรายเดือน: ประมาณการแบ่งตามวัน (PLT-092)',
  })
  proration!: PlanChangeProrationDto | null;
  @ApiProperty({ type: [PlanLossDto], description: 'ดาวน์เกรด: ฟีเจอร์/โควตาที่จะเสีย' })
  lostFeatures!: PlanLossDto[];
  @ApiProperty({ type: [PlanOverQuotaDto], description: 'ดาวน์เกรด: รายการที่เกินโควตาใหม่' })
  overQuota!: PlanOverQuotaDto[];
}

export class PendingPlanDto {
  @ApiProperty({ example: 'start' }) code!: string;
  @ApiProperty({ example: 'Starter' }) name!: string;
  @ApiProperty({ format: 'date-time', description: 'วันที่มีผล (ต้นรอบบิลถัดไป)' })
  effectiveAt!: string;
}

export class PlanOptionsDto {
  @ApiProperty({ example: 'std' }) currentPlanCode!: string;
  @ApiProperty({ example: 'active' }) status!: string;
  @ApiProperty({ enum: ['monthly', 'annual'] }) billingCycle!: string;
  @ApiProperty({ description: 'ทดลองใช้/รอยืนยัน — เลือกแพ็กเกจมีผลทันที ยังไม่คิดเงิน' })
  trial!: boolean;
  @ApiProperty({ description: 'ทดลองใช้และเลือกแพ็กเกจแล้ว (เริ่มรอบบิลเมื่อครบทดลองใช้)' })
  planSelected!: boolean;
  @ApiProperty({ example: '12', description: 'รถ active ที่คิดเงินเดือนนี้ (รถร่วมตาม weight)' })
  billableVehicles!: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'เปลี่ยนเองไม่ได้: status (สถานะบริษัท) · annual (สัญญารายปี) · cancel_pending (ขอยกเลิกอยู่) · null = ได้',
  })
  blockedReason!: string | null;
  @ApiProperty({ type: PendingPlanDto, nullable: true, description: 'ดาวน์เกรดที่รอมีผล' })
  pendingPlan!: PendingPlanDto | null;
  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'สิ้นรอบที่จ่ายแล้ว (ยกเลิก/ดาวน์เกรดมีผลเวลานี้)',
  })
  periodEnd!: string | null;
  @ApiProperty({ example: 90, description: 'เก็บข้อมูลหลังยกเลิก (retention.operationalDays)' })
  retentionDays!: number;
  @ApiProperty({ type: [PlanOptionDto] }) plans!: PlanOptionDto[];
}

export class ChangePlanDto {
  @ApiProperty({
    example: 'biz',
    description:
      'แพ็กเกจที่ต้องการ (ส่งแพ็กเกจปัจจุบัน = ยกเลิกดาวน์เกรดที่รอ / ยืนยันแพ็กเกจระหว่างทดลองใช้)',
  })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  planCode!: string;
}

export class PlanChangeResultDto {
  @ApiProperty({
    enum: ['upgrade', 'downgrade', 'downgrade_cancelled', 'plan_selected'],
  })
  kind!: string;
  @ApiProperty({ example: 'biz' }) planCode!: string;
  @ApiProperty({ enum: ['immediate', 'next_period'] }) effective!: string;
  @ApiProperty({ format: 'date-time' }) effectiveAt!: string;
  @ApiProperty({ type: PlanChangeProrationDto, nullable: true })
  proration!: PlanChangeProrationDto | null;
}

export class CancelSubscriptionDto {
  @ApiProperty({ enum: CANCEL_REASON_CODES, description: 'เหตุผล (ตัวเลือก — ต้นแบบ)' })
  @IsIn(CANCEL_REASON_CODES as unknown as string[])
  reasonCode!: CancelReasonCode;
  @ApiPropertyOptional({
    maxLength: 500,
    description: 'ข้อความเพิ่มเติม — บังคับเมื่อเลือก `other` (PLT-093 "ตัวเลือก + ข้อความ")',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class UndoCancelDto {
  @ApiPropertyOptional({
    maxLength: 500,
    description: 'เหตุผล (ไม่ส่ง = "ลูกค้ายกเลิกคำขอยกเลิก — ต่ออายุตามปกติ") — ลง audit log',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class CancelResultDto {
  @ApiProperty() cancelAtPeriodEnd!: boolean;
  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'เวลาที่ยกเลิกมีผล (สิ้นรอบที่จ่ายแล้ว)',
  })
  effectiveAt!: string | null;
  @ApiProperty({ example: 90 }) retentionDays!: number;
}
