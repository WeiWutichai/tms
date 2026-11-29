import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import type { Prisma, Tenant } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsDateString,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { AuthService } from '../auth/auth.service';
import { trialEndsRange } from './platform-overview.service';
import { assertStepUp } from '../auth/step-up';
import { MfaService } from '../auth/mfa.service';
import { cleanupSecondFactor, resetSecondFactor } from '../auth/two-factor-reset';
import { webBaseUrl } from '../auth/password-reset.controller';
import { ensureSystemRoles } from '../auth/system-roles';
import { signAccessToken } from '../auth/tokens';
import { Clock } from '../common/clock';
import { PlatformAuth, StepUpAlways } from '../common/decorators';
import { decodeIdOr404, encodeId, tryDecodeId } from '../common/ids';
import { ProblemException } from '../common/problem';
import { requestContext } from '../common/request-context';
import { safeName } from '../common/safe-text';
import { PrismaService } from '../db/prisma.service';
import { EmailService } from '../modules/email/email.service';
import { EntitlementService } from '../modules/entitlements/entitlement.service';
import { currentPlanVersion } from '../modules/entitlements/plan-catalog';
import { moveSubscriptionPlan } from '../modules/entitlements/subscription';
import { bootstrapTenant } from '../modules/tenants/bootstrap';
import { platformAudit } from './platform-audit';
import {
  firstPaymentPending,
  periodEndFor,
  PlanChangeService,
  recordPlanChange,
} from '../modules/billing-account/plan-change.service';
import { billingEstimates } from './platform-billing.controller';
import { bumpTenantVersion, TENANT_IF_MATCH, tenantIfMatch } from './tenant-lock';
import { decimalFromSatang, satangFromDecimal } from '@tms/domain';
import { bangkokPeriod } from '../modules/usage/active-vehicles';
import { dateOnly, effectiveServiceUntil, expiredRow } from '../modules/tenants/service-until';
import { TenantLifecycleService } from '../modules/tenants/tenant-lifecycle.service';
import {
  TENANT_STATUS_ENUM_DOC,
  TENANT_STATUSES,
  tenantStatusOut,
} from '../modules/tenants/tenant-status';
import { PlatformSettingsService } from './platform-settings.service';
import { issueInvitation } from '../modules/users/invitations.controller';

async function sellablePlan(db: PrismaService['platform'], code: string): Promise<boolean> {
  const p = await db.plan.findUnique({ where: { code } });
  return !!p && p.status !== 'archived' && !!(await currentPlanVersion(db, code));
}

/** spec/01 §10 กติการ่วม: ทุกการเปลี่ยนข้อมูลลูกค้าต้องมีเหตุผล ≥ 10 ตัว + audit (PLT-004) */
const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
export class ReasonBody {
  @ApiProperty({ example: 'ลูกค้าขอระงับชั่วคราวระหว่างย้ายระบบ', minLength: 10 })
  @Transform(trim)
  @IsString()
  @MinLength(10)
  @MaxLength(500)
  reason!: string;
}
/** เข้าใช้งานแทนได้นานสุด — ค่าเริ่มต้นของ `impersonation.maxMinutes` (spec/01 PLT-121; แก้ได้จาก Console — P1-ST1-T04) */
export const IMPERSONATION_MINUTES = 60;

export class CreatePlatformTenantDto extends ReasonBody {
  @ApiProperty({ example: 'บริษัท ตัวอย่างขนส่ง จำกัด' })
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(200)
  name!: string;
  @ApiProperty({ example: 'owner@example.co.th' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsEmail()
  @MaxLength(254)
  ownerEmail!: string;
  @ApiProperty({ example: 'สมชาย ใจดี' })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  ownerName!: string;
  @ApiPropertyOptional({ example: 'std' })
  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9_]{1,20}$/)
  planCode?: string;
  @ApiPropertyOptional({ example: 30, nullable: true, type: Number })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  vehicleQuota?: number | null;
}
export const PLAN_EFFECTIVE = ['now', 'next_period'] as const;
export class UpdatePlanDto extends ReasonBody {
  @ApiPropertyOptional({ example: 'ent' })
  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9_]{1,20}$/)
  planCode?: string;
  @ApiPropertyOptional({ example: 40, nullable: true, type: Number, description: 'null = ล้างค่า' })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  vehicleQuota?: number | null;
  @ApiPropertyOptional({
    enum: PLAN_EFFECTIVE,
    description:
      'P1-ST4-T02 (PLT-102) ไม่ส่ง = `now` · มีผลทันที (`now`) หรือรอบบิลถัดไป (`next_period` — ตั้ง nextPlanVersionId · ต้องมีรอบบิล · ไม่เปลี่ยน vehicleQuota)',
  })
  @IsOptional()
  @IsIn([...PLAN_EFFECTIVE])
  effective?: (typeof PLAN_EFFECTIVE)[number];
}
export class TenantReasonDto extends ReasonBody {}
export class PlatformUserTwoFactorResetDto {
  @ApiProperty({ example: 'usr_…' }) id!: string;
  @ApiProperty({ example: false }) twoFactorEnabled!: boolean;
}
export class ImpersonateDto extends ReasonBody {
  @ApiPropertyOptional({ example: 'usr_…', description: 'ผู้ใช้ที่จะสวม (ไม่ส่ง = owner คนแรก)' })
  @IsOptional()
  @IsString()
  asUserId?: string;
  @ApiPropertyOptional({ example: '#4412' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(40)
  ticketRef?: string;
}
export class PlatformTenantListQuery {
  @ApiPropertyOptional({ description: 'ค้นชื่อบริษัท' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  q?: string;
  @ApiPropertyOptional({ minimum: 1, maximum: 200, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
  @ApiPropertyOptional({
    enum: ['7d', 'tomorrow'],
    description:
      'P1-ST4-T01 เฉพาะ trialing ที่ trial หมด: `7d` = ภายใน 7 วันนับจากตอนนี้ · `tomorrow` = วันพรุ่งนี้ (เวลาไทย) — ชุดเดียวกับ KPI ภาพรวม',
  })
  @IsOptional()
  @IsIn(['7d', 'tomorrow'])
  trialEnds?: '7d' | 'tomorrow';
}

export class PlatformTenantDto {
  @ApiProperty({ example: 'ten_…' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({
    enum: TENANT_STATUS_ENUM_DOC,
    description: 'สถานะบัญชีบริษัท 7 ค่า (P1-ST1-T03 · spec/01 PLT-010)',
  })
  status!: string;
  @ApiProperty() planCode!: string;
  @ApiProperty({ nullable: true, type: Number }) vehicleQuota!: number | null;
  @ApiProperty() users!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({
    description:
      'P1-ST4-T02 version สำหรับ optimistic lock — ส่งเป็น `If-Match: "<version>"` กับการกระทำต่อลูกค้า (ไม่ตรง → 412 + changedBy)',
  })
  version!: number;
  @ApiProperty({ description: 'tenant ทดสอบ/demo ของ Innovera (ไม่คิดเงิน — spec/01 §2)' })
  isInternal!: boolean;
  @ApiPropertyOptional({
    description:
      'P1-ST3-T05 ลูกค้าเลือกแพ็กเกจจากทดลองใช้ ครบทดลองใช้แล้ว (สถานะ active / past_due / read_only / suspended — ไม่รวม trialing, cancelled) และยังไม่เคยชำระค่าบริการ — ฝ่ายการเงินออกใบงวดแรก · มีในรายการ/รายละเอียดลูกค้า',
  })
  firstPaymentPending?: boolean;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    format: 'date',
    description:
      'P1-ST3-T09 วันใช้งานได้ถึงที่มีผล (วันที่ไทย — ทีมงานตั้ง หรือวันหมดทดลองใช้) · null = ไม่จำกัด · มีในรายการ/รายละเอียดลูกค้า',
  })
  serviceUntil?: string | null;
  @ApiPropertyOptional({
    description: 'P1-ST3-T09 เลยวันใช้งานได้ถึงแล้ว — ผู้ใช้ของบริษัทเข้าระบบไม่ได้',
  })
  serviceExpired?: boolean;
}
export class PlatformTenantUserDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() email!: string;
  @ApiProperty() status!: string;
  @ApiProperty({ type: [String] }) roles!: string[];
  @ApiProperty({ description: 'ตั้ง 2FA แล้ว (#81 — รีเซ็ตได้เมื่อ true)' })
  twoFactorEnabled!: boolean;
  @ApiProperty({ nullable: true, type: String, format: 'date-time', description: 'เข้าใช้ล่าสุด' })
  lastLoginAt!: string | null;
}
/** P1-ST4-T02 ทีมงานที่อ้างถึง (sales ผู้ดูแล ฯลฯ) */
export class PlatformStaffRefDto {
  @ApiProperty({ example: 'stf_…' }) id!: string;
  @ApiProperty() name!: string;
}
/** P1-ST4-T02 ส่วนลดที่ใช้อยู่ (ต้นแบบ `disc`) */
export class TenantDiscountDto {
  @ApiProperty({ example: '10.00', description: 'ร้อยละของค่าบริการรายเดือนก่อน VAT' })
  percent!: string;
  @ApiProperty({ example: 3 }) months!: number;
  @ApiProperty({ example: '2026-11' }) fromPeriod!: string;
  @ApiProperty({ example: '2027-01' }) toPeriod!: string;
  @ApiProperty() reason!: string;
  @ApiProperty({ type: PlatformStaffRefDto, nullable: true })
  createdBy!: PlatformStaffRefDto | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}
/** P1-ST4-T02 แท็บ Subscription (spec/01 §10.2) */
export class PlatformTenantSubscriptionDto {
  @ApiProperty({ example: 'std' }) planCode!: string;
  @ApiProperty({ example: 1 }) planVersion!: number;
  @ApiProperty({ format: 'date-time', description: 'วันมีผลของเวอร์ชันแพ็กเกจ' })
  planVersionEffectiveFrom!: string;
  @ApiProperty({ type: String, nullable: true, example: '590.00' })
  pricePerVehicleMonthly!: string | null;
  @ApiProperty({ enum: ['monthly', 'annual'] }) billingCycle!: string;
  @ApiProperty({ enum: ['trialing', 'active', 'past_due', 'cancelled'] }) status!: string;
  @ApiProperty({ type: Number, nullable: true }) committedVehicles!: number | null;
  @ApiProperty() cancelAtPeriodEnd!: boolean;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'แพ็กเกจที่จะมีผลรอบบิลถัดไป (nextPlanVersionId)',
  })
  nextPlanCode!: string | null;
  @ApiProperty({ type: Number, nullable: true }) nextPlanVersion!: number | null;
}
/**
 * ข้อความใน audit_log ของ tenant (ลูกค้าเห็น) เมื่อทีมงานตั้ง/ลบ override — เหตุผลจริงเป็นข้อมูลภายใน (PLT-066) อยู่ใน platform_audit_log
 */
export const OVERRIDE_AUDIT_TEXT = 'ผู้ให้บริการระบบปรับสิทธิ์พิเศษของบริษัท';
/** P1-ST1-T02 override สิทธิ์ต่อ tenant (spec/01 §6 `TenantEntitlementOverride`, PLT-062/066) */
export const OVERRIDE_MODES = ['grant', 'revoke', 'set_limit'] as const;
export class SetEntitlementOverrideDto extends ReasonBody {
  @ApiProperty({
    enum: OVERRIDE_MODES,
    description: 'grant = เปิดให้ · revoke = ปิด · set_limit = เปลี่ยนโควตา',
  })
  @IsIn([...OVERRIDE_MODES])
  mode!: (typeof OVERRIDE_MODES)[number];
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    example: 3,
    description:
      'โควตา (set_limit ต้องส่งเป็นตัวเลข · grant ไม่ส่ง = คงโควตาเดิม หรือโควตาสูงสุดของแพ็กเกจที่มีฟีเจอร์นี้ · revoke ไม่ส่ง)',
  })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  limit?: number | null;
  @ApiPropertyOptional({
    type: String,
    format: 'date-time',
    nullable: true,
    description:
      'หมดอายุ (ต้องเป็นอนาคต) · ไม่ส่ง/null = ไม่หมดอายุ — หมดแล้วฟีเจอร์กลับตามแพ็กเกจในรอบ cache ถัดไป (≤ 60 วิ)',
  })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsDateString()
  expiresAt?: string | null;
}
export class EntitlementOverrideDto {
  @ApiProperty({ example: 'report' }) featureKey!: string;
  @ApiProperty({ example: 'รายงาน' }) featureName!: string;
  @ApiProperty({ enum: OVERRIDE_MODES }) mode!: string;
  @ApiProperty({ type: Number, nullable: true }) limit!: number | null;
  @ApiProperty({ description: 'เหตุผลภายใน (ไม่แสดงลูกค้า — PLT-066)' }) reason!: string;
  @ApiProperty({ type: String, nullable: true, description: 'ทีมงานที่อนุมัติ (stf_…)' })
  approvedBy!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'ชื่อทีมงานที่อนุมัติ (P1-ST4-T02)' })
  approvedByName!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) expiresAt!: string | null;
  @ApiProperty({ description: 'หมดอายุแล้ว (ไม่มีผล)' }) expired!: boolean;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

/** P1-ST4-T02 คำขอตั้ง/ลบสิทธิ์พิเศษ (support/billing → owner อนุมัติ — spec/01 §11.4) */
export const OVERRIDE_REQUEST_ACTIONS = ['set', 'remove'] as const;
export class OverrideRequestInputDto extends ReasonBody {
  @ApiProperty({ example: 'report' })
  @IsString()
  @MaxLength(60)
  featureKey!: string;
  @ApiProperty({ enum: OVERRIDE_REQUEST_ACTIONS, description: 'set = ตั้ง/แทนที่ · remove = ลบ' })
  @IsIn([...OVERRIDE_REQUEST_ACTIONS])
  action!: (typeof OVERRIDE_REQUEST_ACTIONS)[number];
  @ApiPropertyOptional({ enum: OVERRIDE_MODES, description: 'ต้องส่งเมื่อ action = set' })
  @IsOptional()
  @IsIn([...OVERRIDE_MODES])
  mode?: (typeof OVERRIDE_MODES)[number];
  @ApiPropertyOptional({ type: Number, nullable: true })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  limit?: number | null;
  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsDateString()
  expiresAt?: string | null;
  @ApiProperty({ example: 'stf_…', description: 'owner (SUPER_ADMIN) ที่ขอให้อนุมัติ' })
  @IsString()
  @MaxLength(60)
  approverId!: string;
}
export class OverrideRequestStaffDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
}
export class OverrideRequestDto {
  @ApiProperty({ example: 'ovq_…' }) id!: string;
  @ApiProperty() featureKey!: string;
  @ApiProperty() featureName!: string;
  @ApiProperty({ enum: OVERRIDE_REQUEST_ACTIONS }) action!: string;
  @ApiProperty({ enum: OVERRIDE_MODES, nullable: true, type: String }) mode!: string | null;
  @ApiProperty({ type: Number, nullable: true }) limit!: number | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) expiresAt!: string | null;
  @ApiProperty({ description: 'เหตุผลของผู้ขอ (ภายใน)' }) reason!: string;
  @ApiProperty({ enum: ['pending', 'approved', 'rejected'] }) status!: string;
  @ApiProperty({ type: OverrideRequestStaffDto }) requestedBy!: OverrideRequestStaffDto;
  @ApiProperty({ type: OverrideRequestStaffDto }) approver!: OverrideRequestStaffDto;
  @ApiProperty({ type: OverrideRequestStaffDto, nullable: true })
  decidedBy!: OverrideRequestStaffDto | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) decidedAt!: string | null;
  @ApiProperty({ type: String, nullable: true }) decisionReason!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

/** P1-ST1-T03 ประวัติสถานะ (spec/01 PLT-019 · §10.2 แท็บภาพรวม "สถานะ + ประวัติสถานะ") */
export class PlatformTenantStatusHistoryDto {
  @ApiProperty({ nullable: true, type: String, enum: TENANT_STATUSES.map((x) => x.toLowerCase()) })
  from!: string | null;
  @ApiProperty({ enum: TENANT_STATUSES.map((x) => x.toLowerCase()) }) to!: string;
  @ApiProperty() reason!: string;
  @ApiProperty({ enum: ['system', 'platform_user', 'tenant_user'] }) actorType!: string;
  @ApiProperty({ nullable: true, type: String, description: 'ชื่อทีมงาน/ผู้ใช้ (ระบบ = null)' })
  actorName!: string | null;
  @ApiProperty({ format: 'date-time' }) at!: string;
}
export class PlatformTenantDetailDto extends PlatformTenantDto {
  @ApiProperty({ type: [PlatformTenantUserDto] }) members!: PlatformTenantUserDto[];
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date-time',
    description: 'P1-ST3-T05 เวลาที่ลูกค้าเลือกแพ็กเกจระหว่างทดลองใช้ (active-pending-payment)',
  })
  planSelectedAt!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date',
    description:
      'P1-ST3-T09 วันใช้งานได้ถึงที่ทีมงานตั้ง (null = ไม่ได้ตั้ง — ทดลองใช้ใช้วันหมดทดลอง) · แก้ด้วย PUT …/service-until',
  })
  serviceUntilSet!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date-time',
    description: 'วันหมดทดลองใช้ (subscription)',
  })
  trialEndsAt!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date-time',
    description: 'สิ้นรอบบิลปัจจุบัน = วันต่ออายุ (subscription — แสดงเมื่อไม่ได้ทดลองใช้)',
  })
  currentPeriodEnd!: string | null;
  @ApiProperty({
    description: 'ระงับด้วยมือ (ปลดระงับได้) — ระงับเพราะค้างชำระปลดด้วยการชำระเท่านั้น',
  })
  manualSuspension!: boolean;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) statusChangedAt!:
    string | null;
  @ApiProperty({ nullable: true, type: String }) statusReason!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date',
    description: 'วัน 0 ของช่วงค้างชำระ (ใบครบกำหนด / วันหมด trial)',
  })
  pastDueSince!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date-time',
    description: 'cancelled: วันครบระยะเก็บข้อมูล (retention.operationalDays — job ลบปิดอยู่)',
  })
  dataPurgeAt!: string | null;
  @ApiProperty({ type: [PlatformTenantStatusHistoryDto] })
  statusHistory!: PlatformTenantStatusHistoryDto[];
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'เลขผู้เสียภาษี (นิติบุคคลแรกของบริษัท)',
  })
  taxId!: string | null;
  @ApiProperty({ type: PlatformStaffRefDto, nullable: true, description: 'sales ผู้ดูแล' })
  salesOwner!: PlatformStaffRefDto | null;
  @ApiProperty({
    example: '0.00',
    description:
      'ยอดค้างชำระ = Σ (total − paidAmount) ของใบแจ้งค่าบริการที่ยังเปิดอยู่ (P1-ST3-T02)',
  })
  outstanding!: string;
  @ApiProperty({
    type: String,
    nullable: true,
    example: '17700.00',
    description:
      'MRR ประมาณการเดือนนี้ (ยอดก่อน VAT ตามประมาณการค่าบริการ P1-ST3-T01) · null = ไม่คิดเงิน/ทดลองใช้/ราคาตามสัญญา',
  })
  mrr!: string | null;
  @ApiProperty({ type: PlatformTenantSubscriptionDto, nullable: true })
  subscription!: PlatformTenantSubscriptionDto | null;
  @ApiProperty({
    type: TenantDiscountDto,
    nullable: true,
    description: 'ส่วนลดที่มีผลเดือนนี้ (เวลาไทย)',
  })
  discount!: TenantDiscountDto | null;
  @ApiProperty({ description: 'Open API ถูกทีมงานปิดอยู่ (PLT-115)' }) apiDisabled!: boolean;
  @ApiProperty({ description: 'รถ active เดือนนี้ (เวลาไทย — active_vehicle_usage ที่ไม่ถูกตัด)' })
  activeVehicles!: number;
  @ApiProperty({
    type: String,
    nullable: true,
    enum: ['standard', 'high'],
    description: 'โปรไฟล์ rate limit ที่ทับเฉพาะบริษัทนี้ (null = ตามแพ็กเกจ — PLT-116)',
  })
  rateLimitProfile!: string | null;
}
export class ImpersonationStartDto {
  @ApiProperty() sessionId!: string;
  @ApiProperty({
    description: 'access token ของผู้ใช้ที่สวม (อ่านอย่างเดียว) — ส่งให้แอปลูกค้าทาง URL fragment',
  })
  accessToken!: string;
  @ApiProperty({ format: 'date-time' }) expiresAt!: string;
  @ApiProperty({ description: 'ลิงก์เปิดแอปลูกค้าในแท็บใหม่' }) url!: string;
}

/**
 * ลูกค้า (tenant) ใน Platform Console (ST1-T24; docs/04 A6, spec/01 §10–11)
 * สิทธิ์ (docs/04 A6): SUPER_ADMIN ทำได้ทุกอย่าง · SUPPORT ดู + เข้าใช้งานแทน · BILLING ดู + แพ็กเกจ/โควตา
 * ทุกการเปลี่ยนแปลงลง audit_log ของ tenant นั้น (actor = `platform:<id>`) พร้อมเหตุผล
 */
@ApiTags('platform-console')
@ApiBearerAuth()
@Controller('platform/tenants')
export class PlatformTenantsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailService,
    private readonly auth: AuthService,
    private readonly entitlements: EntitlementService,
    private readonly mfa: MfaService,
    private readonly settings: PlatformSettingsService,
    private readonly clock: Clock,
    private readonly lifecycle: TenantLifecycleService,
    private readonly planChanges: PlanChangeService,
  ) {}

  @Get()
  @PlatformAuth()
  @ApiOkResponse({ type: [PlatformTenantDto] })
  async list(@Query() q: PlatformTenantListQuery): Promise<PlatformTenantDto[]> {
    const rows = await this.prisma.platform.tenant.findMany({
      // ST7-T09: sandbox ของบริษัทไม่ใช่ลูกค้า — ไม่แสดง/จัดการจาก Console (ตามบริษัทจริง)
      where: {
        mode: 'live',
        ...(q.q ? { name: { contains: q.q, mode: 'insensitive' as const } } : {}),
        ...(q.trialEnds
          ? {
              status: 'TRIALING' as const,
              subscription: { trialEndsAt: trialEndsRange(q.trialEnds, this.clock.now()) },
            }
          : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: q.limit ?? 50,
    });
    const counts = await this.prisma.platform.appUser.groupBy({
      by: ['tenantId'],
      where: { tenantId: { in: rows.map((t) => t.id) }, status: { not: 'DELETED' } },
      _count: { _all: true },
    });
    const n = new Map(counts.map((c) => [c.tenantId, c._count._all]));
    const unpaid = await firstPaymentPending(
      this.prisma.platform,
      rows.map((t) => t.id),
    );
    const subs = new Map(
      (
        await this.prisma.platform.subscription.findMany({
          where: { tenantId: { in: rows.map((t) => t.id) } },
          select: {
            tenantId: true,
            serviceUntil: true,
            trialEndsAt: true,
            planSelectedAt: true,
            cancelAtPeriodEnd: true,
          },
        })
      ).map((x) => [x.tenantId, x]),
    );
    return rows.map((t) => ({
      ...this.toDto(t, n.get(t.id) ?? 0),
      firstPaymentPending: unpaid.has(t.id),
      serviceUntil:
        effectiveServiceUntil({ status: t.status, sub: subs.get(t.id) ?? null })?.day ?? null,
      // re-review ข้อ 6: คำนวณสด (ไม่รอ worker)
      serviceExpired: expiredRow(
        {
          status: t.status,
          serviceExpiredAt: t.serviceExpiredAt,
          subscription: subs.get(t.id) ?? null,
        },
        this.clock.now(),
      ),
    }));
  }

  @Get(':id')
  @PlatformAuth()
  @ApiOkResponse({ type: PlatformTenantDetailDto })
  async get(@Param('id') id: string): Promise<PlatformTenantDetailDto> {
    const t = await this.tenant(id);
    const users = await this.prisma.platform.appUser.findMany({
      where: { tenantId: t.id, status: { not: 'DELETED' } },
      orderBy: { createdAt: 'asc' },
    });
    const links = await this.prisma.platform.userRole.findMany({
      where: { tenantId: t.id },
      select: { userId: true, roleId: true },
    });
    const roles = await this.prisma.platform.role.findMany({
      where: { tenantId: t.id },
      select: { id: true, code: true },
    });
    const code = new Map(roles.map((r) => [r.id, r.code]));
    const sub = await this.prisma.platform.subscription.findUnique({
      where: { tenantId: t.id },
      include: { planVersion: true, nextPlanVersion: true },
    });
    const extra = await this.drawerExtras(t);
    const unpaid = await firstPaymentPending(this.prisma.platform, [t.id]);
    const hist = await this.lifecycle.history(t.id);
    const staffIds = [
      ...new Set(hist.filter((h) => h.actorType === 'platform_user').map((h) => h.actorId!)),
    ];
    const staffNames = new Map(
      (
        await this.prisma.platform.platformUser.findMany({
          where: { id: { in: staffIds } },
          select: { id: true, name: true },
        })
      ).map((u) => [u.id, u.name]),
    );
    const userNames = new Map(users.map((u) => [u.id, u.name]));
    return {
      ...this.toDto(t, users.length),
      firstPaymentPending: unpaid.has(t.id),
      serviceUntil: effectiveServiceUntil({ status: t.status, sub })?.day ?? null,
      serviceExpired: expiredRow(
        { status: t.status, serviceExpiredAt: t.serviceExpiredAt, subscription: sub },
        this.clock.now(),
      ),
      serviceUntilSet: sub?.serviceUntil ? dateOnly(sub.serviceUntil) : null,
      planSelectedAt: sub?.planSelectedAt?.toISOString() ?? null,
      trialEndsAt: sub?.trialEndsAt?.toISOString() ?? null,
      currentPeriodEnd: sub?.currentPeriodEnd?.toISOString() ?? null,
      manualSuspension: await this.lifecycle.manuallySuspended(t.id),
      statusChangedAt: t.statusChangedAt?.toISOString() ?? null,
      statusReason: t.statusReason,
      pastDueSince: t.pastDueSince?.toISOString().slice(0, 10) ?? null,
      dataPurgeAt: t.dataPurgeAt?.toISOString() ?? null,
      ...extra,
      subscription: sub
        ? {
            planCode: sub.planVersion.planCode,
            planVersion: sub.planVersion.version,
            planVersionEffectiveFrom: sub.planVersion.effectiveFrom.toISOString(),
            pricePerVehicleMonthly: sub.planVersion.pricePerVehicleMonthly?.toFixed(2) ?? null,
            billingCycle: sub.billingCycle,
            status: sub.status,
            committedVehicles: sub.committedVehicles,
            cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
            nextPlanCode: sub.nextPlanVersion?.planCode ?? null,
            nextPlanVersion: sub.nextPlanVersion?.version ?? null,
          }
        : null,
      statusHistory: hist.map((h) => ({
        from: h.fromStatus ? tenantStatusOut(h.fromStatus) : null,
        to: tenantStatusOut(h.toStatus),
        reason: h.reason,
        actorType: h.actorType,
        actorName:
          h.actorType === 'platform_user'
            ? (staffNames.get(h.actorId!) ?? null)
            : h.actorType === 'tenant_user'
              ? (userNames.get(h.actorId!) ?? null)
              : null,
        at: h.at.toISOString(),
      })),
      members: users.map((u) => ({
        id: encodeId('user', u.id),
        name: u.name,
        email: u.email,
        status: u.status.toLowerCase(),
        roles: links.filter((l) => l.userId === u.id).map((l) => code.get(l.roleId) ?? ''),
        twoFactorEnabled: !!u.totpEnabledAt,
        lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
      })),
    };
  }

  /** P1-ST4-T02 ข้อมูลเพิ่มของ drawer: เลขผู้เสียภาษี, sales ผู้ดูแล, ยอดค้าง, MRR, ส่วนลด, API/rate limit */
  private async drawerExtras(t: Tenant) {
    const db = this.prisma.platform;
    const [company, sales, open, discount] = await Promise.all([
      db.company.findFirst({
        where: { tenantId: t.id },
        orderBy: { createdAt: 'asc' },
        select: { taxId: true },
      }),
      t.salesOwnerId
        ? db.platformUser.findUnique({
            where: { id: t.salesOwnerId },
            select: { id: true, name: true },
          })
        : null,
      db.platformInvoice.findMany({
        where: { tenantId: t.id, status: { in: ['open', 'partially_paid'] } },
        select: { total: true, paidAmount: true },
      }),
      db.tenantDiscount.findFirst({
        where: {
          tenantId: t.id,
          cancelledAt: null,
          // ส่วนลดที่มีผลเดือนนี้ (อันที่เริ่มเดือนหน้าไม่ใช่ "ปัจจุบัน")
          fromPeriod: { lte: bangkokPeriod(this.clock.now()) },
          toPeriod: { gte: bangkokPeriod(this.clock.now()) },
        },
        orderBy: { createdAt: 'desc' },
      }),
    ]);
    const outstanding = open.reduce(
      (a, r) =>
        a + satangFromDecimal(r.total.toFixed(2)) - satangFromDecimal(r.paidAmount.toFixed(2)),
      0n,
    );
    const period = bangkokPeriod(this.clock.now());
    const [est] = await billingEstimates(db, period, t.id);
    const activeVehicles = await db.activeVehicleUsage.count({
      where: { tenantId: t.id, period, excludedAt: null },
    });
    const by = discount
      ? await db.platformUser.findUnique({
          where: { id: discount.createdBy },
          select: { id: true, name: true },
        })
      : null;
    return {
      taxId: company?.taxId ?? null,
      salesOwner: sales ? { id: encodeId('platformUser', sales.id), name: sales.name } : null,
      outstanding: decimalFromSatang(outstanding),
      mrr: est?.subtotal ?? null,
      discount: discount
        ? {
            percent: discount.percent.toFixed(2),
            months: discount.months,
            fromPeriod: discount.fromPeriod,
            toPeriod: discount.toPeriod,
            reason: discount.reason,
            createdBy: by ? { id: encodeId('platformUser', by.id), name: by.name } : null,
            createdAt: discount.createdAt.toISOString(),
          }
        : null,
      apiDisabled: !!t.apiDisabledAt,
      activeVehicles,
      rateLimitProfile: t.rateLimitProfile,
    };
  }

  /** สร้าง tenant (pilot) + ค่าเริ่มต้น + owner รับคำเชิญทางอีเมล */
  @Post()
  @PlatformAuth('SUPER_ADMIN')
  @ApiCreatedResponse({ type: PlatformTenantDto })
  async create(@Body() body: CreatePlatformTenantDto): Promise<PlatformTenantDto> {
    const db = this.prisma.platform;
    // P1-ST1-T01: แพ็กเกจต้องรับลูกค้าใหม่ (ไม่ archived) และมีเวอร์ชันที่มีผล — subscription ผูกเวอร์ชันนั้น (trigger 0175)
    if (body.planCode && !(await sellablePlan(db, body.planCode)))
      throw new ProblemException('validation_failed', undefined, [
        { field: 'planCode', code: 'unknown_plan', message: 'plan not found' },
      ]);
    // ทุกอย่างใน transaction เดียว (spec/01 PLT-025): tenant + ค่าเริ่มต้น + role + owner + คำเชิญ + audit
    return db.$transaction(
      async (tx) => {
        const created = await tx.tenant.create({
          data: {
            name: body.name,
            status: 'TRIALING',
            ...(body.planCode ? { planCode: body.planCode } : {}),
            ...(body.vehicleQuota !== undefined ? { vehicleQuota: body.vehicleQuota } : {}),
          },
        });
        await bootstrapTenant(tx, created.id);
        // P1-ST1-T03 PLT-019: แถวแรกของประวัติ (ใหม่ → trialing)
        await TenantLifecycleService.recordInitial(tx, created.id, 'TRIALING', body.reason, {
          type: 'platform_user',
          id: requestContext.require().platformUser!.id,
        });
        const t = created;
        const tenant = created;
        const roles = await ensureSystemRoles(tx, t.id);
        const owner = await tx.appUser.create({
          data: {
            tenantId: t.id,
            email: body.ownerEmail,
            name: body.ownerName,
            status: 'INVITED',
          },
        });
        await tx.userRole.create({
          data: { tenantId: t.id, userId: owner.id, roleId: roles.owner! },
        });
        const ownerRole = await tx.role.findUniqueOrThrow({ where: { id: roles.owner! } });
        await issueInvitation(tx, this.email, owner, [ownerRole], null);
        await this.audit(tx, t.id, 'platform.tenant_created', body.reason, {
          name: tenant.name,
          planCode: tenant.planCode,
          vehicleQuota: tenant.vehicleQuota,
          owner: encodeId('user', owner.id),
        });
        return this.toDto(tenant, 1);
      },
      { timeout: 30_000 },
    );
  }

  /** ระงับ (ละเมิดเงื่อนไข/ทุจริต — spec/01 §1 ข้อ 6) ทุกสถานะยกเว้น cancelled · ผ่านบริการสถานะ (ประวัติ + audit + อีเมล) */
  @Post(':id/suspend')
  @HttpCode(200)
  @PlatformAuth('SUPER_ADMIN')
  @ApiOkResponse({ type: PlatformTenantDto })
  @ApiHeader(TENANT_IF_MATCH)
  async suspend(@Param('id') id: string, @Body() body: TenantReasonDto, @Req() req: Request) {
    const t = await this.tenant(id);
    if (t.status === 'SUSPENDED' || t.status === 'CANCELLED')
      throw new ProblemException('invalid_state_transition');
    const next = await this.locked(t.id, req, (tx) =>
      this.lifecycle.suspend(t.id, body.reason, this.staffActor(), 'platform.tenant_suspended', tx),
    );
    return this.toDto(next!, await this.countUsers(t.id));
  }

  /** ปลดระงับ → สถานะก่อนถูกระงับ (spec/01 §1 ข้อ 6 "suspended (ด้วยมือ) → สถานะก่อนหน้า") */
  @Post(':id/reactivate')
  @HttpCode(200)
  @PlatformAuth('SUPER_ADMIN')
  @ApiOkResponse({ type: PlatformTenantDto })
  @ApiHeader(TENANT_IF_MATCH)
  async reactivate(@Param('id') id: string, @Body() body: TenantReasonDto, @Req() req: Request) {
    const t = await this.tenant(id);
    if (t.status !== 'SUSPENDED') throw new ProblemException('invalid_state_transition');
    if (!(await this.lifecycle.manuallySuspended(t.id)))
      throw new ProblemException('invalid_state_transition');
    const next = await this.locked(t.id, req, (tx) =>
      this.lifecycle.unsuspend(
        t.id,
        body.reason,
        this.staffActor(),
        'platform.tenant_reactivated',
        tx,
      ),
    );
    return this.toDto(next, await this.countUsers(t.id));
  }

  /**
   * P1-ST1-T03 บันทึกว่าชำระแล้ว → `active` ทันที (spec/01 §1 ข้อ 6 "Console เปลี่ยนเป็นจ่ายแล้ว" · PLT-013/018)
   * จาก ทดลองใช้ / ค้างชำระ / อ่านอย่างเดียว / ระงับ / ยกเลิก (ยังไม่ถึงวันลบข้อมูล) · owner + finance (§11.4 "การชำระ")
   * ต้นแบบ Console ยังไม่มีปุ่มนี้ → ประกอบจาก dialog การกระทำ (เหตุผล ≥ 10 ตัว) [DECISION — lead 27 พ.ย. 2569, ย้อนได้]
   * — หน้าการเงิน/ตรวจสลิป (P1-ST3-T02/T04) จะเรียกบริการเดียวกัน
   */
  @Post(':id/activate')
  @HttpCode(200)
  @PlatformAuth('SUPER_ADMIN', 'BILLING')
  @ApiOkResponse({ type: PlatformTenantDto })
  @ApiHeader(TENANT_IF_MATCH)
  async activate(@Param('id') id: string, @Body() body: TenantReasonDto, @Req() req: Request) {
    const t = await this.tenant(id);
    if (t.status === 'ACTIVE' || t.status === 'PENDING_VERIFICATION')
      throw new ProblemException('invalid_state_transition');
    const next = await this.locked(t.id, req, (tx) =>
      this.lifecycle.markPaid(
        t.id,
        body.reason,
        this.staffActor(),
        'platform.tenant_activated',
        tx,
      ),
    );
    return this.toDto(next!, await this.countUsers(t.id));
  }

  /** optimistic lock + บริการสถานะในธุรกรรมเดียว (บริการล้มเหลว = version ไม่ขยับ) — P1-ST4-T02 */
  private async locked<T>(
    tenantId: string,
    req: Request,
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    const out = await this.prisma.platform.$transaction(
      async (tx) => {
        await bumpTenantVersion(tx, tenantId, tenantIfMatch(req));
        return fn(tx);
      },
      { timeout: 30_000 },
    );
    this.entitlements.invalidate(tenantId);
    return out;
  }

  private staffActor() {
    return { type: 'platform_user' as const, id: requestContext.require().platformUser!.id };
  }

  /**
   * เปลี่ยนแพ็กเกจ / quota รถ (จำนวนรถตามสัญญา — บังคับใช้ในโมดูลรถ ST2)
   * P1-ST4-T02: `effective` = มีผลทันที / รอบบิลถัดไป (PLT-102 — ตั้ง nextPlanVersionId; worker ใช้เมื่อถึงสิ้นรอบ) ·
   * If-Match (optimistic lock) · อีเมลแจ้ง owner เมื่อแพ็กเกจเปลี่ยน (PLT-103) · SUPPORT ไม่มีสิทธิ์ (403 — §11.4)
   */
  @Patch(':id/plan')
  @PlatformAuth('SUPER_ADMIN', 'BILLING')
  @ApiHeader(TENANT_IF_MATCH)
  @ApiOkResponse({ type: PlatformTenantDto })
  async plan(
    @Param('id') id: string,
    @Body() body: UpdatePlanDto,
    @Req() req: Request,
  ): Promise<PlatformTenantDto> {
    const db = this.prisma.platform;
    const t = await this.tenant(id);
    const bad = (field: string, code: string, message: string) =>
      new ProblemException('validation_failed', undefined, [{ field, code, message }]);
    if (body.planCode === undefined && body.vehicleQuota === undefined)
      throw bad('planCode', 'nothing_to_change', 'send planCode or vehicleQuota');
    // P1-ST1-T01: แพ็กเกจต้องรับลูกค้าใหม่ (ไม่ archived) และมีเวอร์ชันที่มีผล — subscription ผูกเวอร์ชันนั้น (trigger 0175)
    if (body.planCode && !(await sellablePlan(db, body.planCode)))
      throw bad('planCode', 'unknown_plan', 'plan not found');
    const next = body.effective === 'next_period';
    if (next) {
      if (!body.planCode || body.planCode === t.planCode)
        throw bad('planCode', 'nothing_to_change', 'next_period needs a different planCode');
      if (body.vehicleQuota !== undefined)
        throw bad('vehicleQuota', 'not_allowed', 'vehicleQuota changes apply immediately');
    }
    const role = requestContext.require().platformUser!.role;
    const staff = requestContext.require().platformUser!.id;
    const now = this.clock.now();
    let periodEnd: Date | null = null;
    let notify: { cur: Tenant; sub: { currentPeriodEnd: Date | null } | null } | null = null;
    const u = await db.$transaction(async (tx) => {
      await bumpTenantVersion(tx, t.id, tenantIfMatch(req));
      // P1-ST3-T05: lock + ปิดทดลองใช้/รอบบิลที่ครบแล้วก่อน (เหมือนฝั่งลูกค้า) — การเปลี่ยนที่ถึงกำหนดไม่ถูกทับ · อ่าน subscription ในธุรกรรม
      const { t: cur, sub } = await this.planChanges.lockAndRoll(tx, t.id, now);
      const planChanged = !!body.planCode && body.planCode !== cur.planCode;
      if (next) {
        if (body.planCode === cur.planCode)
          throw bad('planCode', 'nothing_to_change', 'next_period needs a different planCode');
        // รอบถัดไป = สิ้นรอบบิลปัจจุบัน — ทดลองใช้/ยังไม่มีรอบบิล ใช้ไม่ได้ (เปลี่ยนทันทีแทน)
        if (!sub?.currentPeriodEnd || !['active', 'past_due'].includes(sub.status))
          throw bad('effective', 'no_billing_period', 'tenant has no current billing period');
        // ลูกค้าขอยกเลิกเมื่อครบรอบอยู่ — รอบถัดไปไม่มี (ลูกค้ายกเลิกการยกเลิกก่อน)
        if (sub.cancelAtPeriodEnd) throw new ProblemException('subscription_cancel_pending');
      }
      // มีการเปลี่ยนที่รอมีผลรอบถัดไปอยู่ (ตั้งจาก Console/ลูกค้า หรือการย้ายเวอร์ชันราคา P1-ST4-T03 ของลูกค้ารายปี) — ทับได้เฉพาะ owner
      if (planChanged && sub?.nextPlanVersionId && role !== 'SUPER_ADMIN')
        throw new ProblemException('next_plan_pending', undefined, undefined, {
          nextPlanCode: sub.nextPlanVersion?.planCode ?? null,
        });
      const prevNext = sub?.nextPlanVersion
        ? {
            nextPlanCode: sub.nextPlanVersion.planCode,
            nextPlanVersion: sub.nextPlanVersion.version,
          }
        : {};
      const kindOf = async (to: string) => {
        const [a, b] = await Promise.all([
          tx.plan.findUniqueOrThrow({ where: { code: cur.planCode } }),
          tx.plan.findUniqueOrThrow({ where: { code: to } }),
        ]);
        return b.sortOrder > a.sortOrder ? 'upgrade' : 'downgrade';
      };
      if (next) {
        // สิ้นรอบจาก subscription หลังปิดรอบแล้ว (รายเดือน = ต้นเดือนถัดไปเวลาไทย · รายปี = สิ้นสัญญา) — worker ใช้เวลานี้
        periodEnd = periodEndFor(cur.status, sub, now)!;
        const v = await currentPlanVersion(tx, body.planCode!);
        // เงื่อนไข version ในคำสั่งเดียว — worker/การย้ายเวอร์ชันเขียน subscription พร้อมกัน = 409 ลองใหม่
        const n = await tx.subscription.updateMany({
          where: { id: sub!.id, version: sub!.version },
          data: {
            nextPlanVersionId: v!.id,
            // คงต้นรอบเดิม · รายเดือนตั้งสิ้นรอบให้ตรงวันที่แจ้งลูกค้า
            ...(sub!.billingCycle !== 'annual' ? { currentPeriodEnd: periodEnd } : {}),
            version: { increment: 1 },
          },
        });
        if (!n.count) throw new ProblemException('concurrent_update');
        // ประวัติเดียวกับฝั่งลูกค้า (audit `platform.plan_changed` ด้านล่าง + version จาก bumpTenantVersion แล้ว)
        await recordPlanChange(tx, {
          tenantId: t.id,
          kind: await kindOf(body.planCode!),
          fromPlanCode: cur.planCode,
          toPlanCode: body.planCode!,
          fromPlanVersionId: sub!.planVersionId,
          toPlanVersionId: v!.id,
          effectiveAt: periodEnd,
          reason: body.reason,
          actorType: 'platform_user',
          actorId: staff,
          audit: false,
          bump: false,
        });
        await this.audit(
          tx,
          t.id,
          'platform.plan_changed',
          body.reason,
          {
            planCode: cur.planCode,
            nextPlanCode: body.planCode,
            nextPlanVersion: v!.version,
            effective: 'next_period',
          },
          { planCode: cur.planCode, vehicleQuota: cur.vehicleQuota, ...prevNext },
        );
      } else {
        const r = await tx.tenant.update({
          where: { id: t.id },
          data: {
            ...(body.planCode ? { planCode: body.planCode } : {}),
            ...(body.vehicleQuota !== undefined ? { vehicleQuota: body.vehicleQuota } : {}),
          },
        });
        // P1-ST1-T01: เปลี่ยนแพ็กเกจ → subscription ไปเวอร์ชันที่มีผลของแพ็กเกจใหม่ (ลูกค้าเดิมของแพ็กเกจเดิมไม่ถูกย้าย — PLT-060)
        if (planChanged) {
          await moveSubscriptionPlan(tx, t.id, body.planCode!);
          const s2 = await tx.subscription.findUniqueOrThrow({ where: { tenantId: t.id } });
          await recordPlanChange(tx, {
            tenantId: t.id,
            kind: await kindOf(body.planCode!),
            fromPlanCode: cur.planCode,
            toPlanCode: body.planCode!,
            fromPlanVersionId: sub?.planVersionId ?? null,
            toPlanVersionId: s2.planVersionId,
            effectiveAt: now,
            reason: body.reason,
            actorType: 'platform_user',
            actorId: staff,
            audit: false,
            bump: false,
          });
        }
        await this.audit(
          tx,
          t.id,
          'platform.plan_changed',
          body.reason,
          { planCode: r.planCode, vehicleQuota: r.vehicleQuota },
          {
            planCode: cur.planCode,
            vehicleQuota: cur.vehicleQuota,
            ...(planChanged ? prevNext : {}),
          },
        );
      }
      if (planChanged)
        notify = { cur, sub: next ? { currentPeriodEnd: periodEnd } : (sub ?? null) };
      if (notify)
        await this.notifyPlanChanged(tx, notify.cur, body.planCode!, next, notify.sub, body.reason);
      return tx.tenant.findUniqueOrThrow({ where: { id: t.id } });
    });
    // แคช entitlement ของ instance นี้ล้างทันที; instance อื่นหมดอายุเองใน 60 วิ (ตาม TTL)
    this.entitlements.invalidate(t.id);
    return this.toDto(u, await this.countUsers(t.id));
  }

  /** PLT-103 อีเมลแจ้ง owner ที่ใช้งานอยู่เมื่อทีมงานเปลี่ยนแพ็กเกจ (outbox ธุรกรรมเดียวกัน) */
  private async notifyPlanChanged(
    tx: Prisma.TransactionClient,
    t: Tenant,
    toCode: string,
    nextPeriod: boolean,
    sub: { currentPeriodEnd: Date | null } | null,
    reason: string,
  ) {
    const owners = await this.ownersIn(tx, t.id);
    if (!owners.length) return;
    const plans = new Map(
      (
        await tx.plan.findMany({
          where: { code: { in: [t.planCode, toCode] } },
          select: { code: true, nameTh: true, nameEn: true },
        })
      ).map((p) => [p.code, p]),
    );
    const name = (code: string, th: boolean) =>
      safeName((th ? plans.get(code)?.nameTh : plans.get(code)?.nameEn) ?? code);
    const when = nextPeriod ? sub!.currentPeriodEnd! : this.clock.now();
    await this.email.enqueueMany(
      tx,
      owners.map((o) => {
        const th = o.locale === 'th';
        return {
          tenantId: t.id,
          to: o.email,
          template: 'plan_changed_by_platform' as const,
          locale: o.locale,
          vars: {
            tenantName: safeName(t.name),
            fromPlan: name(t.planCode, th),
            toPlan: name(toCode, th),
            nextPeriod,
            effective: new Intl.DateTimeFormat(th ? 'th-TH' : 'en-GB', {
              dateStyle: 'medium',
              ...(nextPeriod ? {} : { timeStyle: 'short' as const }),
              timeZone: 'Asia/Bangkok',
            }).format(when),
            reason: safeName(reason, 300),
          },
        };
      }),
    );
  }

  /** owner ที่ใช้งานอยู่ของ tenant (อ่านใน transaction เดียวกับการเปลี่ยน) */
  private async ownersIn(tx: Prisma.TransactionClient, tenantId: string) {
    const role = await tx.role.findFirst({ where: { tenantId, code: 'owner' } });
    if (!role) return [];
    const links = await tx.userRole.findMany({ where: { tenantId, roleId: role.id } });
    return tx.appUser.findMany({
      where: { tenantId, id: { in: links.map((l) => l.userId) }, status: 'ACTIVE' },
      orderBy: { createdAt: 'asc' },
    });
  }

  /**
   * เข้าใช้งานแทน (docs/04 A6; spec/01 §11) — เฟส 0 อ่านอย่างเดียวเสมอ, 60 นาที
   * token ของผู้ใช้ที่สวมมี claim `act` = platform user → audit ทุกแถวมีทั้ง sub และ act · อีเมลแจ้ง owner ทุกครั้ง
   */
  @Post(':id/impersonate')
  @HttpCode(200)
  @PlatformAuth('SUPER_ADMIN', 'SUPPORT')
  // ST9-T13 R2-M02: เข้าใช้งานแทน = เห็นข้อมูลทั้งบริษัทของลูกค้า 60 นาที → ยืนยัน 2FA ซ้ำแบบ D-77 (ตรวจหลัง 404/สถานะ)
  // [DECISION — lead 24 พ.ย. เพื่อ UAT, ย้อนได้]
  @StepUpAlways('platform') // ประกาศ X-Step-Up (ไม่บังคับใน schema — ไม่ breaking) + 403 ใน OpenAPI
  @ApiOkResponse({ type: ImpersonationStartDto })
  async impersonate(
    @Param('id') id: string,
    @Body() body: ImpersonateDto,
    @Req() req: Request,
  ): Promise<ImpersonationStartDto> {
    const db = this.prisma.platform;
    const ctx = requestContext.require();
    const staff = await db.platformUser.findUniqueOrThrow({ where: { id: ctx.platformUser!.id } });
    const t = await this.tenant(id);
    if (t.status === 'CANCELLED') throw new ProblemException('invalid_state_transition');
    assertStepUp(); // R2-M02
    // owner ทุกคน (รวมที่ยังรับคำเชิญไม่เสร็จ) ต้องได้อีเมลแจ้งทุกครั้ง (docs/04 A6) — ไม่มี owner = ห้ามเข้า
    const owners = await this.owners(t.id, ['ACTIVE', 'INVITED']);
    if (!owners.length)
      throw new ProblemException('validation_failed', undefined, [
        { field: 'asUserId', code: 'no_owner', message: 'tenant has no owner to notify' },
      ]);
    let asUserId = owners.find((o) => o.status === 'ACTIVE')?.id;
    if (body.asUserId) {
      const uid = tryDecodeId('user', body.asUserId);
      const u = uid
        ? await db.appUser.findFirst({ where: { id: uid, tenantId: t.id, status: 'ACTIVE' } })
        : null;
      if (!u)
        throw new ProblemException('validation_failed', undefined, [
          {
            field: 'asUserId',
            code: 'invalid_user',
            message: 'must be an active user of this tenant',
          },
        ]);
      asUserId = u.id;
    }
    if (!asUserId)
      throw new ProblemException('validation_failed', undefined, [
        {
          field: 'asUserId',
          code: 'no_active_user',
          message: 'tenant has no active user to act as',
        },
      ]);
    const asUser = await db.appUser.findUniqueOrThrow({ where: { id: asUserId } });
    // P1-ST1-T04: อ่านค่าตั้งสด — มีผลกับ session ถัดไป ไม่ย้อน session ที่เปิดอยู่
    const minutes = await this.settings.get<number>('impersonation.maxMinutes');
    const expiresAt = new Date(Date.now() + minutes * 60_000);
    const session = await db.$transaction(async (tx) => {
      const s = await tx.impersonationSession.create({
        data: {
          platformUserId: staff.id,
          tenantId: t.id,
          asUserId,
          reason: body.reason,
          ticketRef: body.ticketRef ?? null,
          expiresAt,
          ip: ctx.ip ?? null,
          userAgent: req.header('user-agent')?.slice(0, 500) ?? null,
        },
      });
      await this.audit(
        tx,
        t.id,
        'impersonation.started',
        body.reason,
        {
          sessionId: s.id,
          asUserId: encodeId('user', asUserId!),
          mode: 'read_only',
          ticketRef: body.ticketRef ?? null,
        },
        undefined,
        asUserId!,
      );
      // แจ้ง owner ทุกคนทุกครั้ง (docs/04 A6)
      const at = new Intl.DateTimeFormat('th-TH', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'Asia/Bangkok',
      }).format(new Date());
      await this.email.enqueueMany(
        tx,
        owners.map((o) => ({
          tenantId: t.id,
          to: o.email,
          template: 'impersonation_started' as const,
          locale: o.locale,
          vars: {
            tenantName: safeName(t.name),
            staffName: safeName(staff.name),
            asUserName: safeName(asUser.name),
            reason: safeName(body.reason, 300),
            minutes,
            at,
          },
        })),
      );
      return s;
    });
    const scope = await this.auth.scopeOf(t.id, asUserId);
    const accessToken = await signAccessToken(
      { sub: asUserId, tid: t.id, scope, pt: 'imp', act: staff.id, sid: session.id },
      minutes * 60, // อายุนับจากตอนนี้ (ตรงกับ session)
    );
    return {
      sessionId: session.id,
      accessToken,
      expiresAt: expiresAt.toISOString(),
      url: `${webBaseUrl()}/impersonate#token=${accessToken}`,
    };
  }

  /**
   * รีเซ็ต 2FA ของผู้ใช้ของลูกค้า (คำถามค้าง #81 — PO 24 พ.ย. 2569) — กรณีไม่มีผู้ดูแลในบริษัททำให้ได้ (เช่น owner คนเดียวทำเครื่องหาย)
   * SUPER_ADMIN เท่านั้น (docs/04 A6: SUPPORT ดู + เข้าใช้งานแทน) · step-up ของ Console (D-77 — ตรวจหลัง 404) · เหตุผล ≥ 10 ตัว
   * สถานะผู้ใช้: ใช้งาน / ระงับ / รอรับคำเชิญ ที่ตั้ง 2FA แล้ว → รีเซ็ตได้ (เหมือนฝั่งบริษัท — คนที่ถูกระงับได้ 2FA ใหม่ตอนเปิดใช้คืน) ·
   * ยังไม่ตั้ง 2FA → 409 · ลบแล้ว → 404 (ไม่อยู่ในรายชื่อสมาชิกของ Console; ฝั่งบริษัทตอบ 409 เพราะยังหาแถวเจอ)
   * ผลเหมือนฝั่งบริษัท (`POST /v1/users/{id}/reset-2fa`) · audit ลง audit_log ของบริษัทนั้น (actor = `platform:<id>`) + อีเมลแจ้งเจ้าของบัญชี
   */
  @Post(':id/users/:userId/reset-2fa')
  @HttpCode(200)
  @PlatformAuth('SUPER_ADMIN')
  @StepUpAlways('platform')
  @ApiHeader({
    name: 'X-Step-Up',
    required: true,
    description: 'stepUpToken จาก POST /v1/platform/auth/step-up',
  })
  @ApiOkResponse({ type: PlatformUserTwoFactorResetDto })
  async resetTwoFactor(
    @Param('id') id: string,
    @Param('userId') userId: string,
    @Body() body: TenantReasonDto,
  ): Promise<PlatformUserTwoFactorResetDto> {
    const db = this.prisma.platform;
    const t = await this.tenant(id);
    const uid = decodeIdOr404('user', userId);
    const user = await db.appUser.findFirst({
      where: { id: uid, tenantId: t.id, status: { not: 'DELETED' } },
    });
    if (!user) throw new ProblemException('not_found');
    assertStepUp(); // D-77
    if (!user.totpEnabledAt) throw new ProblemException('invalid_state_transition');
    const staff = await db.platformUser.findUniqueOrThrow({
      where: { id: requestContext.require().platformUser!.id },
    });
    // ทุกขั้นใน transaction เดียว (client platform) — รีเซ็ตซ้อน/ล้มเหลว = ไม่มีอะไรถูกลบ
    await db.$transaction(async (tx) => {
      await resetSecondFactor(tx, this.email, this.mfa, user, {
        tenantName: t.name,
        actorName: staff.name,
        byStaff: true,
        reason: body.reason,
      });
      const ctx = requestContext.require();
      await tx.auditLog.create({
        data: {
          tenantId: t.id,
          actorId: `platform:${staff.id}`,
          action: 'user.2fa_reset',
          entityType: 'user',
          entityId: user.id,
          before: { twoFactorEnabled: true },
          after: { twoFactorEnabled: false },
          reason: body.reason,
          requestId: ctx.requestId,
          ip: ctx.ip ?? null,
        },
      });
      await cleanupSecondFactor(tx, user);
    });
    return { id: encodeId('user', user.id), twoFactorEnabled: false };
  }

  /** override สิทธิ์ของ tenant (P1-ST1-T02) — ทีมงานทุก role ดูได้ (แท็บ "สิทธิ์พิเศษ" ของ Console เป็นงาน P1-ST4-T02) */
  @Get(':id/entitlement-overrides')
  @PlatformAuth()
  @ApiOkResponse({ type: [EntitlementOverrideDto] })
  async overrides(@Param('id') id: string): Promise<EntitlementOverrideDto[]> {
    const t = await this.tenant(id);
    const rows = await this.prisma.platform.tenantEntitlementOverride.findMany({
      where: { tenantId: t.id },
      orderBy: { featureKey: 'asc' },
    });
    return this.overrideDtos(rows);
  }

  /**
   * ตั้ง override (P1-ST1-T02; spec/01 PLT-062, PLT-066) — 1 แถวต่อฟีเจอร์ (ตั้งซ้ำ = แทนที่) · เหตุผล ≥ 10 + audit (before/after)
   * owner (SUPER_ADMIN) เท่านั้น → ผู้อนุมัติ = ผู้ตั้งเอง · support/billing ส่งคำขอให้ owner อนุมัติ (`entitlement-override-requests` — P1-ST4-T02)
   * ฟีเจอร์พื้นฐาน (isBasic) ตั้งไม่ได้ (422 `basic_feature_locked` — PLT-077: ข้อจำกัดเดียวของพื้นฐาน = สถานะ tenant)
   * cache ของ instance นี้ล้างทันที · instance อื่น/worker ภายใน 60 วิ · If-Match (P1-ST4-T02)
   */
  @Put(':id/entitlement-overrides/:featureKey')
  @PlatformAuth('SUPER_ADMIN')
  @ApiHeader(TENANT_IF_MATCH)
  @ApiOkResponse({ type: EntitlementOverrideDto })
  async setOverride(
    @Param('id') id: string,
    @Param('featureKey') featureKey: string,
    @Body() body: SetEntitlementOverrideDto,
    @Req() req: Request,
  ): Promise<EntitlementOverrideDto> {
    const t = await this.tenant(id);
    const f = await this.overrideFeature(featureKey);
    this.checkOverride(f, body);
    const staff = requestContext.require().platformUser!.id;
    const row = await this.prisma.platform.$transaction(async (tx) => {
      await bumpTenantVersion(tx, t.id, tenantIfMatch(req));
      return this.applyOverride(tx, t.id, f.key, body, staff);
    });
    this.entitlements.invalidate(t.id);
    return (await this.overrideDtos([row]))[0]!;
  }

  /** ลบ override (P1-ST1-T02) — ฟีเจอร์กลับตามแพ็กเกจ/add-on · เหตุผล + audit · ไม่มีแถว = 404 · If-Match (P1-ST4-T02) */
  @Post(':id/entitlement-overrides/:featureKey/remove')
  @HttpCode(204)
  @PlatformAuth('SUPER_ADMIN')
  @ApiHeader(TENANT_IF_MATCH)
  async removeOverride(
    @Param('id') id: string,
    @Param('featureKey') featureKey: string,
    @Body() body: TenantReasonDto,
    @Req() req: Request,
  ): Promise<void> {
    const t = await this.tenant(id);
    const f = await this.overrideFeature(featureKey);
    const has = await this.prisma.platform.tenantEntitlementOverride.findUnique({
      where: { tenantId_featureKey: { tenantId: t.id, featureKey: f.key } },
    });
    if (!has) throw new ProblemException('not_found');
    await this.prisma.platform.$transaction(async (tx) => {
      await bumpTenantVersion(tx, t.id, tenantIfMatch(req));
      await this.applyRemove(tx, t.id, f.key, body.reason);
    });
    this.entitlements.invalidate(t.id);
  }

  /** P1-ST4-T02 คำขอสิทธิ์พิเศษของลูกค้ารายนี้ (ทุกสถานะ ใหม่ก่อน) — ทุก role ดูได้ */
  @Get(':id/entitlement-override-requests')
  @PlatformAuth()
  @ApiOkResponse({ type: [OverrideRequestDto] })
  async overrideRequests(@Param('id') id: string): Promise<OverrideRequestDto[]> {
    const t = await this.tenant(id);
    const rows = await this.prisma.platform.entitlementOverrideRequest.findMany({
      where: { tenantId: t.id },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return this.requestDtos(rows);
  }

  /**
   * P1-ST4-T02 ขอตั้ง/ลบสิทธิ์พิเศษ (spec/01 §11.4 "ตั้ง override: sales/support ขอ (owner อนุมัติ)" · PLT-101 ผู้อนุมัติ)
   * billing (BILLING — docs/04 A6 "แพ็กเกจ/quota") · SUPPORT อ่านอย่างเดียว · owner ตั้งเองได้เลย (PUT ด้านบน)
   * ผู้อนุมัติต้องเป็น owner (SUPER_ADMIN) ที่ใช้งานอยู่ · ฟีเจอร์ละ 1 คำขอที่รออยู่ (ซ้ำ = 409 `duplicate`) · ไม่เปลี่ยนสิทธิ์จนกว่าจะอนุมัติ
   */
  @Post(':id/entitlement-override-requests')
  @PlatformAuth('BILLING')
  @ApiCreatedResponse({ type: OverrideRequestDto })
  async requestOverride(
    @Param('id') id: string,
    @Body() body: OverrideRequestInputDto,
  ): Promise<OverrideRequestDto> {
    const db = this.prisma.platform;
    const t = await this.tenant(id);
    const f = await this.overrideFeature(body.featureKey);
    const bad = (field: string, code: string, message: string) =>
      new ProblemException('validation_failed', undefined, [{ field, code, message }]);
    if (body.action === 'set') {
      if (!body.mode) throw bad('mode', 'required', 'set requires mode');
      this.checkOverride(f, { mode: body.mode, limit: body.limit, expiresAt: body.expiresAt });
    } else {
      if (body.mode || body.limit != null || body.expiresAt)
        throw bad('mode', 'not_allowed', 'remove takes no mode/limit/expiresAt');
      const has = await db.tenantEntitlementOverride.findUnique({
        where: { tenantId_featureKey: { tenantId: t.id, featureKey: f.key } },
      });
      if (!has) throw new ProblemException('not_found');
    }
    const approverId = tryDecodeId('platformUser', body.approverId);
    const approver = approverId
      ? await db.platformUser.findFirst({
          where: { id: approverId, role: 'SUPER_ADMIN', status: 'ACTIVE' },
        })
      : null;
    if (!approver) throw bad('approverId', 'invalid_approver', 'approver must be an active owner');
    const staff = requestContext.require().platformUser!.id;
    try {
      const row = await db.$transaction(async (tx) => {
        const r = await tx.entitlementOverrideRequest.create({
          data: {
            tenantId: t.id,
            featureKey: f.key,
            action: body.action,
            mode: body.action === 'set' ? body.mode! : null,
            limit: body.action === 'set' && body.mode !== 'revoke' ? (body.limit ?? null) : null,
            expiresAt: body.expiresAt ? new Date(body.expiresAt) : null,
            reason: body.reason,
            requestedBy: staff,
            approverId: approver.id,
          },
        });
        // เหตุผลเป็นข้อมูลภายใน (PLT-066) → platform_audit_log เท่านั้น (ลูกค้ายังไม่ถูกเปลี่ยนอะไร)
        await platformAudit(tx, {
          action: 'platform.entitlement_override_requested',
          entityType: 'tenant',
          entityId: encodeId('tenant', t.id),
          reason: body.reason,
          after: {
            requestId: r.id,
            featureKey: f.key,
            action: r.action,
            mode: r.mode,
            limit: r.limit,
            expiresAt: r.expiresAt,
            approver: encodeId('platformUser', approver.id),
          },
        });
        return r;
      });
      return (await this.requestDtos([row]))[0]!;
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ProblemException('duplicate');
      throw e;
    }
  }

  /**
   * P1-ST4-T02 owner อนุมัติคำขอ → ตั้ง/ลบ override จริง (approvedBy = owner ที่อนุมัติ) + audit ทั้งสองแหล่ง + ล้าง cache ·
   * ตัดสินแล้ว = 409 · If-Match
   */
  @Post(':id/entitlement-override-requests/:requestId/approve')
  @HttpCode(200)
  @PlatformAuth('SUPER_ADMIN')
  @ApiHeader(TENANT_IF_MATCH)
  @ApiOkResponse({ type: OverrideRequestDto })
  async approveOverride(
    @Param('id') id: string,
    @Param('requestId') requestId: string,
    @Body() body: TenantReasonDto,
    @Req() req: Request,
  ): Promise<OverrideRequestDto> {
    const t = await this.tenant(id);
    const r = await this.pendingRequest(t.id, requestId);
    const f = await this.overrideFeature(r.featureKey);
    const staff = requestContext.require().platformUser!.id;
    // ผู้ขออนุมัติคำขอของตัวเองไม่ได้ (ไม่ว่าบทบาทใด)
    if (staff === r.requestedBy)
      throw new ProblemException('forbidden', 'cannot approve own request');
    if (r.action === 'remove') {
      const has = await this.prisma.platform.tenantEntitlementOverride.findUnique({
        where: { tenantId_featureKey: { tenantId: t.id, featureKey: f.key } },
      });
      if (!has) throw new ProblemException('invalid_state_transition');
    } else if (r.expiresAt && r.expiresAt.getTime() <= this.clock.now().getTime())
      throw new ProblemException('validation_failed', undefined, [
        { field: 'expiresAt', code: 'must_be_future', message: 'requested expiry has passed' },
      ]);
    const row = await this.prisma.platform.$transaction(async (tx) => {
      const done = await this.decide(tx, r.id, 'approved', staff, body.reason);
      await bumpTenantVersion(tx, t.id, tenantIfMatch(req));
      if (r.action === 'set')
        await this.applyOverride(
          tx,
          t.id,
          f.key,
          {
            mode: r.mode as (typeof OVERRIDE_MODES)[number],
            limit: r.limit,
            expiresAt: r.expiresAt?.toISOString() ?? null,
            reason: r.reason,
          },
          staff,
        );
      else await this.applyRemove(tx, t.id, f.key, r.reason);
      await platformAudit(tx, {
        action: 'platform.entitlement_override_approved',
        entityType: 'tenant',
        entityId: encodeId('tenant', t.id),
        reason: body.reason,
        after: { requestId: r.id, featureKey: f.key, action: r.action },
      });
      return done;
    });
    this.entitlements.invalidate(t.id);
    return (await this.requestDtos([row]))[0]!;
  }

  /** P1-ST4-T02 owner ปฏิเสธคำขอ (เหตุผล ≥ 10) — สิทธิ์ของลูกค้าไม่เปลี่ยน · ตัดสินแล้ว = 409 */
  @Post(':id/entitlement-override-requests/:requestId/reject')
  @HttpCode(200)
  @PlatformAuth('SUPER_ADMIN')
  @ApiOkResponse({ type: OverrideRequestDto })
  async rejectOverride(
    @Param('id') id: string,
    @Param('requestId') requestId: string,
    @Body() body: TenantReasonDto,
  ): Promise<OverrideRequestDto> {
    const t = await this.tenant(id);
    const r = await this.pendingRequest(t.id, requestId);
    const staff = requestContext.require().platformUser!.id;
    const row = await this.prisma.platform.$transaction(async (tx) => {
      const done = await this.decide(tx, r.id, 'rejected', staff, body.reason);
      await platformAudit(tx, {
        action: 'platform.entitlement_override_rejected',
        entityType: 'tenant',
        entityId: encodeId('tenant', t.id),
        reason: body.reason,
        after: { requestId: r.id, featureKey: r.featureKey, action: r.action },
      });
      return done;
    });
    return (await this.requestDtos([row]))[0]!;
  }

  private async pendingRequest(tenantId: string, requestId: string) {
    const rid = tryDecodeId('overrideRequest', requestId);
    const r = rid
      ? await this.prisma.platform.entitlementOverrideRequest.findFirst({
          where: { id: rid, tenantId },
        })
      : null;
    if (!r) throw new ProblemException('not_found');
    if (r.status !== 'pending') throw new ProblemException('invalid_state_transition');
    return r;
  }

  /** ตัดสินคำขอแบบมีเงื่อนไขในคำสั่งเดียว (สอง owner กดพร้อมกัน → คนที่สองได้ 409) */
  private async decide(
    tx: Prisma.TransactionClient,
    id: string,
    status: 'approved' | 'rejected',
    staff: string,
    reason: string,
  ) {
    const n = await tx.entitlementOverrideRequest.updateMany({
      where: { id, status: 'pending' },
      data: { status, decidedBy: staff, decidedAt: this.clock.now(), decisionReason: reason },
    });
    if (n.count !== 1) throw new ProblemException('invalid_state_transition');
    return tx.entitlementOverrideRequest.findUniqueOrThrow({ where: { id } });
  }

  private checkOverride(
    f: { type: string },
    body: Pick<SetEntitlementOverrideDto, 'mode' | 'limit' | 'expiresAt'>,
  ) {
    const bad = (field: string, code: string, message: string) =>
      new ProblemException('validation_failed', undefined, [{ field, code, message }]);
    if (body.mode === 'set_limit' && (body.limit === undefined || body.limit === null))
      throw bad('limit', 'required', 'set_limit requires limit');
    if (body.mode === 'revoke' && body.limit !== undefined && body.limit !== null)
      throw bad('limit', 'not_allowed', 'revoke takes no limit');
    if (body.mode === 'grant' && body.limit === null)
      throw bad('limit', 'not_allowed', 'omit limit for the plan maximum');
    if (f.type === 'boolean' && body.limit !== undefined && body.limit !== null)
      throw bad('limit', 'not_allowed', 'feature has no limit');
    if (f.type === 'boolean' && body.mode === 'set_limit')
      throw bad('mode', 'not_allowed', 'set_limit needs a limit-type feature');
    const expiresAt = body.expiresAt ? new Date(body.expiresAt) : null;
    if (expiresAt && expiresAt.getTime() <= this.clock.now().getTime())
      throw bad('expiresAt', 'must_be_future', 'expiresAt must be in the future');
  }

  /** ตั้ง override + audit (platform: เหตุผลภายใน · tenant: ก่อน/หลัง + ข้อความกลาง — PLT-066) */
  private async applyOverride(
    tx: Prisma.TransactionClient,
    tenantId: string,
    featureKey: string,
    body: Pick<SetEntitlementOverrideDto, 'mode' | 'limit' | 'expiresAt' | 'reason'>,
    approvedBy: string,
  ) {
    const data = {
      mode: body.mode,
      limit: body.mode === 'revoke' ? null : (body.limit ?? null),
      reason: body.reason,
      approvedBy,
      expiresAt: body.expiresAt ? new Date(body.expiresAt) : null,
    };
    const before = await tx.tenantEntitlementOverride.findUnique({
      where: { tenantId_featureKey: { tenantId, featureKey } },
    });
    const r = await tx.tenantEntitlementOverride.upsert({
      where: { tenantId_featureKey: { tenantId, featureKey } },
      create: { tenantId, featureKey, ...data },
      update: { ...data, createdAt: this.clock.now() },
    });
    const after = { featureKey, mode: r.mode, limit: r.limit, expiresAt: r.expiresAt };
    const prev = before
      ? { featureKey, mode: before.mode, limit: before.limit, expiresAt: before.expiresAt }
      : undefined;
    await platformAudit(tx, {
      action: 'platform.entitlement_override_set',
      entityType: 'tenant',
      entityId: encodeId('tenant', tenantId),
      reason: body.reason,
      after,
      before: prev,
    });
    await this.audit(
      tx,
      tenantId,
      'platform.entitlement_override_set',
      OVERRIDE_AUDIT_TEXT,
      after,
      prev,
    );
    return r;
  }

  private async applyRemove(
    tx: Prisma.TransactionClient,
    tenantId: string,
    featureKey: string,
    reason: string,
  ) {
    const before = await tx.tenantEntitlementOverride.findUnique({
      where: { tenantId_featureKey: { tenantId, featureKey } },
    });
    if (!before) throw new ProblemException('not_found');
    await tx.tenantEntitlementOverride.delete({ where: { id: before.id } });
    const after = { featureKey, removed: true };
    const prev = {
      featureKey,
      mode: before.mode,
      limit: before.limit,
      expiresAt: before.expiresAt,
    };
    await platformAudit(tx, {
      action: 'platform.entitlement_override_removed',
      entityType: 'tenant',
      entityId: encodeId('tenant', tenantId),
      reason,
      after,
      before: prev,
    });
    await this.audit(
      tx,
      tenantId,
      'platform.entitlement_override_removed',
      OVERRIDE_AUDIT_TEXT,
      after,
      prev,
    );
  }

  private async requestDtos(
    rows: Prisma.EntitlementOverrideRequestGetPayload<object>[],
  ): Promise<OverrideRequestDto[]> {
    const db = this.prisma.platform;
    const ids = [
      ...new Set(rows.flatMap((r) => [r.requestedBy, r.approverId, r.decidedBy ?? r.approverId])),
    ];
    const [staff, features] = await Promise.all([
      db.platformUser.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
      db.feature.findMany({
        where: { key: { in: rows.map((r) => r.featureKey) } },
        select: { key: true, nameTh: true },
      }),
    ]);
    const nm = new Map(staff.map((u) => [u.id, u.name]));
    const fn = new Map(features.map((f) => [f.key, f.nameTh]));
    const ref = (id: string | null) =>
      id ? { id: encodeId('platformUser', id), name: nm.get(id) ?? '—' } : null;
    return rows.map((r) => ({
      id: encodeId('overrideRequest', r.id),
      featureKey: r.featureKey,
      featureName: fn.get(r.featureKey) ?? r.featureKey,
      action: r.action,
      mode: r.mode,
      limit: r.limit,
      expiresAt: r.expiresAt?.toISOString() ?? null,
      reason: r.reason,
      status: r.status,
      requestedBy: ref(r.requestedBy)!,
      approver: ref(r.approverId)!,
      decidedBy: ref(r.decidedBy),
      decidedAt: r.decidedAt?.toISOString() ?? null,
      decisionReason: r.decisionReason,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  private async overrideFeature(featureKey: string) {
    const f = await this.prisma.platform.feature.findUnique({ where: { key: featureKey } });
    if (!f)
      throw new ProblemException('validation_failed', undefined, [
        { field: 'featureKey', code: 'unknown_feature', message: 'unknown feature' },
      ]);
    if (f.isBasic)
      throw new ProblemException('basic_feature_locked', undefined, undefined, {
        featureKey: f.key,
      });
    return f;
  }

  private async overrideDtos(
    rows: Prisma.TenantEntitlementOverrideGetPayload<object>[],
  ): Promise<EntitlementOverrideDto[]> {
    const names = new Map(
      (
        await this.prisma.platform.feature.findMany({
          where: { key: { in: rows.map((r) => r.featureKey) } },
          select: { key: true, nameTh: true },
        })
      ).map((f) => [f.key, f.nameTh]),
    );
    const approvers = new Map(
      (
        await this.prisma.platform.platformUser.findMany({
          where: {
            id: {
              in: rows
                .map((r) => r.approvedBy)
                .filter((x): x is string => !!x && /^[0-9a-f-]{36}$/.test(x)),
            },
          },
          select: { id: true, name: true },
        })
      ).map((u) => [u.id, u.name]),
    );
    const now = this.clock.now().getTime();
    return rows.map((r) => ({
      featureKey: r.featureKey,
      featureName: names.get(r.featureKey) ?? r.featureKey,
      mode: r.mode,
      limit: r.limit,
      reason: r.reason,
      // id ทีมงานแบบ stf_ (แถวเก่าที่ไม่ใช่ uuid คงค่าเดิม)
      approvedBy:
        r.approvedBy && /^[0-9a-f-]{36}$/.test(r.approvedBy)
          ? encodeId('platformUser', r.approvedBy)
          : r.approvedBy,
      approvedByName: r.approvedBy ? (approvers.get(r.approvedBy) ?? null) : null,
      expiresAt: r.expiresAt?.toISOString() ?? null,
      expired: !!r.expiresAt && r.expiresAt.getTime() <= now,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  private async tenant(id: string): Promise<Tenant> {
    const t = await this.prisma.platform.tenant.findUnique({
      where: { id: decodeIdOr404('tenant', id) },
    });
    if (!t || t.mode !== 'live') throw new ProblemException('not_found');
    return t;
  }

  private async owners(tenantId: string, statuses: ('ACTIVE' | 'INVITED')[] = ['ACTIVE']) {
    const db = this.prisma.platform;
    const role = await db.role.findFirst({ where: { tenantId, code: 'owner' } });
    if (!role) return [];
    const links = await db.userRole.findMany({ where: { tenantId, roleId: role.id } });
    return db.appUser.findMany({
      where: { tenantId, id: { in: links.map((l) => l.userId) }, status: { in: statuses } },
      orderBy: { createdAt: 'asc' },
    });
  }

  private countUsers(tenantId: string) {
    return this.prisma.platform.appUser.count({ where: { tenantId, status: { not: 'DELETED' } } });
  }

  /** audit ของทีม Innovera ลงใน audit_log ของ tenant นั้น (ลูกค้าเห็นได้ — spec/01 §11.5) */
  private audit(
    tx: Prisma.TransactionClient,
    tenantId: string,
    action: string,
    reason: string,
    after: object,
    before?: object,
    actAsUser?: string,
  ) {
    const ctx = requestContext.require();
    const staff = `platform:${ctx.platformUser!.id}`;
    return tx.auditLog.create({
      data: {
        tenantId,
        // เข้าใช้งานแทน: sub = ผู้ใช้ที่สวม, act = ทีมงาน · การกระทำอื่น: ผู้กระทำ = ทีมงาน
        actorId: actAsUser ?? staff,
        actAs: actAsUser ? staff : null,
        action,
        entityType: 'tenant',
        entityId: tenantId,
        before: (before ?? undefined) as Prisma.InputJsonValue | undefined,
        after: after as Prisma.InputJsonValue,
        reason,
        requestId: ctx.requestId,
        ip: ctx.ip ?? null,
      },
    });
  }

  private toDto(t: Tenant, users: number): PlatformTenantDto {
    return platformTenantDto(t, users);
  }
}

export function platformTenantDto(t: Tenant, users: number): PlatformTenantDto {
  return {
    id: encodeId('tenant', t.id),
    name: t.name,
    status: tenantStatusOut(t.status),
    planCode: t.planCode,
    vehicleQuota: t.vehicleQuota,
    users,
    createdAt: t.createdAt.toISOString(),
    version: t.version,
    isInternal: t.isInternal,
  };
}
