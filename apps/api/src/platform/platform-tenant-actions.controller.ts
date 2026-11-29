import { Body, Controller, HttpCode, Param, Patch, Post, Put, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Prisma, type Tenant } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import type { Request } from 'express';
import { Clock } from '../common/clock';
import { PlatformAuth } from '../common/decorators';
import { decodeIdOr404, encodeId, tryDecodeId } from '../common/ids';
import { ProblemException } from '../common/problem';
import { requestContext } from '../common/request-context';
import { safeName } from '../common/safe-text';
import { PrismaService } from '../db/prisma.service';
import { RATE_LIMIT_PROFILES } from '../http/rate-limit/profiles';
import { RateLimitService } from '../http/rate-limit/rate-limit.service';
import { EmailService } from '../modules/email/email.service';
import { EntitlementService } from '../modules/entitlements/entitlement.service';
import { ACTIVE_VEHICLES_METRIC, bangkokPeriod } from '../modules/usage/active-vehicles';
import { dateOnly, effectiveServiceUntil, expiredRow } from '../modules/tenants/service-until';
import { ServiceUntilService } from '../modules/tenants/service-until.service';
import { tenantStatusOut } from '../modules/tenants/tenant-status';
import { isRealDate } from '../modules/vehicle-documents/expiry';
import { platformAudit } from './platform-audit';
import { platformTenantDto, PlatformTenantDto, ReasonBody } from './platform-tenants.controller';
import { bumpTenantVersion, TENANT_IF_MATCH, tenantIfMatch } from './tenant-lock';

/** spec/01 §10.2 "ขยายทดลองใช้ (สูงสุด +30 วัน/ครั้ง)" */
export const TRIAL_EXTEND_MAX_DAYS = 30;
/** ต้นแบบ Console `disc`: มากกว่า 0 ถึง 50% · ระยะเวลา 1/3/6/12 เดือน */
export const DISCOUNT_MAX_PCT = 50;
export const DISCOUNT_MONTHS = [1, 3, 6, 12] as const;
const RATE_PROFILES = Object.keys(RATE_LIMIT_PROFILES);

export class ExtendTrialDto extends ReasonBody {
  @ApiProperty({ minimum: 1, maximum: TRIAL_EXTEND_MAX_DAYS, example: 7 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(TRIAL_EXTEND_MAX_DAYS)
  days!: number;
}
export class TrialExtendedDto {
  @ApiProperty({ example: 'ten_…' }) tenantId!: string;
  @ApiProperty({ format: 'date-time' }) trialEndsAt!: string;
  @ApiProperty() version!: number;
}

export class GrantDiscountDto extends ReasonBody {
  @ApiProperty({
    example: '10',
    description: `ร้อยละของค่าบริการรายเดือนก่อน VAT (ทศนิยม ≤ 2 ตำแหน่ง) · มากกว่า 0 ถึง ${DISCOUNT_MAX_PCT} · เฉพาะรอบบิลรายเดือน`,
  })
  @IsString()
  @Matches(/^\d{1,2}(\.\d{1,2})?$/)
  percent!: string;
  @ApiProperty({ enum: DISCOUNT_MONTHS, example: 3 })
  @Type(() => Number)
  @IsIn([...DISCOUNT_MONTHS])
  months!: (typeof DISCOUNT_MONTHS)[number];
}

export class RateLimitDto extends ReasonBody {
  @ApiProperty({
    type: String,
    nullable: true,
    enum: RATE_PROFILES,
    description: 'โปรไฟล์ rate limit เฉพาะบริษัทนี้ · null = ตามแพ็กเกจ (PLT-116)',
  })
  @ValidateIf((_o, v) => v !== null)
  @IsIn(RATE_PROFILES)
  profile!: string | null;
}

export class UpdateTenantProfileDto extends ReasonBody {
  @ApiPropertyOptional({ description: 'tenant ทดสอบ/demo ของ Innovera — ไม่คิดเงิน (spec/01 §2)' })
  @IsOptional()
  @IsBoolean()
  isInternal?: boolean;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'stf_…',
    description: 'sales ผู้ดูแล (ทีมงานที่ใช้งานอยู่) · null = ล้าง',
  })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsString()
  @MaxLength(60)
  salesOwnerId?: string | null;
}

/** P1-ST3-T09 ตั้ง/ล้างวันใช้งานได้ถึง (PO สั่ง 29 พ.ย. 2569 — เก็บเงินนอกระบบ) */
export class SetServiceUntilDto extends ReasonBody {
  @ApiProperty({
    type: String,
    nullable: true,
    format: 'date',
    example: '2026-12-31',
    description:
      'วันสุดท้ายที่ใช้งานได้ (วันที่ตามเวลาไทย รวมวันนั้น — หมดเมื่อ 00:00 ของวันถัดไป) · null = ล้าง (ทดลองใช้ = ใช้วันหมดทดลอง · สถานะอื่นไม่จำกัด)',
  })
  @ValidateIf((_o, v) => v !== null)
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  serviceUntil!: string | null;
}
export class ServiceUntilResultDto {
  @ApiProperty({ example: 'ten_…' }) tenantId!: string;
  @ApiProperty({ type: String, nullable: true, format: 'date', description: 'วันที่ทีมงานตั้ง' })
  serviceUntil!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    format: 'date',
    description: 'วันใช้งานได้ถึงที่มีผล (ตั้งไว้ หรือวันหมดทดลองใช้) · null = ไม่จำกัด',
  })
  effectiveServiceUntil!: string | null;
  @ApiProperty({ description: 'เลยวันใช้งานได้ถึง — ผู้ใช้ของบริษัทเข้าระบบไม่ได้' })
  serviceExpired!: boolean;
  @ApiProperty({ example: 'active' }) status!: string;
  @ApiProperty({
    enum: ['renewed', 'expired', 'none'],
    description: 'ผลต่อสถานะ: renewed = กลับมาใช้งานได้ · expired = หมดอายุทันที',
  })
  effect!: string;
  @ApiProperty() version!: number;
}

/** จำนวนเดือน from..to (รวมทั้งสองเดือน) */
export function monthsBetween(from: string, to: string): number {
  const n = (p: string) => Number(p.slice(0, 4)) * 12 + Number(p.slice(5, 7));
  return n(to) - n(from) + 1;
}

/** YYYY-MM + n เดือน (n ติดลบได้) */
export function addMonths(period: string, n: number): string {
  const [y, m] = period.split('-').map(Number) as [number, number];
  const i = y * 12 + (m - 1) + n;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
}

/**
 * การกระทำของทีมงานต่อลูกค้าใน drawer `ten` ของ Platform Console (P1-ST4-T02 · spec/01 §10.2 PLT-101–103, §11.4)
 * ทุกการกระทำ: เหตุผล ≥ 10 ตัว + audit + optimistic lock (If-Match → 412 + changedBy) · อีเมลลูกค้าตาม PLT-103 (ขยาย trial)
 * สิทธิ์ตาม docs/04 A6 (spec/12 §3): การกระทำในไฟล์นี้ = owner (SUPER_ADMIN) เท่านั้น · SUPPORT อ่านอย่างเดียว (+ เข้าใช้งานแทน) ·
 * BILLING ดู + แพ็กเกจ/โควตา (เปลี่ยนแพ็กเกจ + ขอ override) — สิทธิ์ที่กว้างกว่าใน spec/01 §11.4 รอ PO ตัดสิน [OPEN]
 */
@ApiTags('platform-console')
@ApiBearerAuth()
@Controller('platform/tenants')
export class PlatformTenantActionsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailService,
    private readonly entitlements: EntitlementService,
    private readonly limiter: RateLimitService,
    private readonly clock: Clock,
    private readonly serviceUntil: ServiceUntilService,
  ) {}

  /**
   * P1-ST3-T09 ตั้ง/ล้าง "ใช้งานได้ถึง" (PO สั่ง 29 พ.ย. 2569 · D-84 — ลูกค้าโอนตรงถึง Innovera ไม่ชำระผ่านระบบ)
   * owner + finance (แบบ Console การเงิน `can.finance`) · เหตุผล ≥ 10 ตัว + audit `platform.service_until_set` · If-Match →
   * ต่อเลยวันนี้ของบริษัทที่หมดอายุ = กลับ active (`platform.tenant_service_renewed`) · ตั้งก่อนวันนี้ = หมดอายุทันที (`tenant.service_expired`)
   */
  @Put(':id/service-until')
  @HttpCode(200)
  @PlatformAuth('SUPER_ADMIN', 'BILLING')
  @ApiHeader(TENANT_IF_MATCH)
  @ApiOperation({ summary: 'ตั้งวันใช้งานได้ถึง (เลยวัน = เข้าระบบไม่ได้)' })
  @ApiOkResponse({ type: ServiceUntilResultDto })
  async setServiceUntil(
    @Param('id') id: string,
    @Body() body: SetServiceUntilDto,
    @Req() req: Request,
  ): Promise<ServiceUntilResultDto> {
    const t = await this.tenant(id);
    if (body.serviceUntil !== null && !isRealDate(body.serviceUntil))
      throw new ProblemException('validation_failed', undefined, [
        { field: 'serviceUntil', code: 'invalid_date', message: 'not a real date' },
      ]);
    // review ข้อ 6: ปี ค.ศ. 2000–2100 เท่านั้น (กันกรอกปี พ.ศ. เช่น 2569)
    const year = body.serviceUntil ? Number(body.serviceUntil.slice(0, 4)) : 2000;
    if (year < 2000 || year > 2100)
      throw new ProblemException('validation_failed', undefined, [
        {
          field: 'serviceUntil',
          code: 'year_out_of_range',
          message: 'year must be 2000–2100 (CE)',
        },
      ]);
    const staff = requestContext.require().platformUser!.id;
    const effect = await this.prisma.platform.$transaction(
      async (tx) => {
        await bumpTenantVersion(tx, t.id, tenantIfMatch(req));
        return this.serviceUntil.setInTx(tx, t.id, body.serviceUntil, body.reason, {
          type: 'platform_user',
          id: staff,
        });
      },
      { timeout: 30_000 },
    );
    this.entitlements.invalidate(t.id);
    const [cur, sub] = await Promise.all([
      this.prisma.platform.tenant.findUniqueOrThrow({ where: { id: t.id } }),
      this.prisma.platform.subscription.findUnique({ where: { tenantId: t.id } }),
    ]);
    return {
      tenantId: encodeId('tenant', t.id),
      serviceUntil: sub?.serviceUntil ? dateOnly(sub.serviceUntil) : null,
      effectiveServiceUntil: effectiveServiceUntil({ status: cur.status, sub })?.day ?? null,
      serviceExpired: expiredRow(
        { status: cur.status, serviceExpiredAt: cur.serviceExpiredAt, subscription: sub },
        this.clock.now(),
      ),
      status: tenantStatusOut(cur.status),
      effect,
      version: cur.version,
    };
  }

  /**
   * ขยายทดลองใช้ (§10.2 ≤ +30 วัน/ครั้ง · owner — docs/04 A6) — เฉพาะ tenant ที่ทดลองใช้อยู่ ·
   * นับต่อจากวันหมดทดลองเดิม (หมดไปแล้ว = นับจากตอนนี้) · audit + อีเมลแจ้ง owner (PLT-103)
   */
  @Post(':id/trial/extend')
  @HttpCode(200)
  @PlatformAuth('SUPER_ADMIN')
  @ApiHeader(TENANT_IF_MATCH)
  @ApiOperation({ summary: 'ขยายทดลองใช้ (≤ 30 วัน/ครั้ง)' })
  @ApiOkResponse({ type: TrialExtendedDto })
  async extendTrial(
    @Param('id') id: string,
    @Body() body: ExtendTrialDto,
    @Req() req: Request,
  ): Promise<TrialExtendedDto> {
    const db = this.prisma.platform;
    const t = await this.tenant(id);
    const sub = await db.subscription.findUnique({ where: { tenantId: t.id } });
    if (t.status !== 'TRIALING' || sub?.status !== 'trialing' || !sub.trialEndsAt)
      throw new ProblemException('invalid_state_transition');
    const now = this.clock.now();
    const base = sub.trialEndsAt > now ? sub.trialEndsAt : now;
    const ends = new Date(base.getTime() + body.days * 86_400_000);
    const out = await db.$transaction(async (tx) => {
      await bumpTenantVersion(tx, t.id, tenantIfMatch(req));
      const n = await tx.subscription.updateMany({
        where: { id: sub.id, version: sub.version },
        data: { trialEndsAt: ends, version: { increment: 1 } },
      });
      if (!n.count) throw new ProblemException('concurrent_update');
      await this.audit(
        tx,
        t.id,
        'platform.trial_extended',
        body.reason,
        { trialEndsAt: ends.toISOString(), days: body.days },
        { trialEndsAt: sub.trialEndsAt!.toISOString() },
      );
      const owners = await this.owners(tx, t.id);
      await this.email.enqueueMany(
        tx,
        owners.map((o) => ({
          tenantId: t.id,
          to: o.email,
          template: 'trial_extended' as const,
          locale: o.locale,
          vars: {
            tenantName: safeName(t.name),
            days: body.days,
            trialEnds: new Intl.DateTimeFormat(o.locale === 'th' ? 'th-TH' : 'en-GB', {
              dateStyle: 'medium',
              timeZone: 'Asia/Bangkok',
            }).format(ends),
            reason: safeName(body.reason, 300),
          },
        })),
      );
      return tx.tenant.findUniqueOrThrow({ where: { id: t.id } });
    });
    return {
      tenantId: encodeId('tenant', t.id),
      trialEndsAt: ends.toISOString(),
      version: out.version,
    };
  }

  /**
   * ให้ส่วนลด (ต้นแบบ `disc` · owner — docs/04 A6) — ร้อยละของค่าบริการรายเดือน (baseCharge) ก่อน VAT `months` เดือน
   * เริ่มจากเดือนแรกที่ยังไม่ปิดยอด (เดือนนี้ตามเวลาไทย · ปิดยอดแล้ว = เดือนถัดไป) — ประมาณการของเดือนที่ปิดแล้วไม่เปลี่ยน ·
   * ให้ใหม่ = ส่วนลดเดิมสิ้นสุดก่อนเดือนเริ่มของอันใหม่ (เริ่มทีหลัง = ยกเลิก) · เฉพาะรอบบิลรายเดือน (รายปีจ่ายล่วงหน้า — 422)
   */
  @Post(':id/discount')
  @HttpCode(200)
  @PlatformAuth('SUPER_ADMIN')
  @ApiHeader(TENANT_IF_MATCH)
  @ApiOperation({ summary: 'ให้ส่วนลด > 0–50% · 1/3/6/12 เดือน (รอบบิลรายเดือน)' })
  @ApiOkResponse({ type: PlatformTenantDto })
  async discount(
    @Param('id') id: string,
    @Body() body: GrantDiscountDto,
    @Req() req: Request,
  ): Promise<PlatformTenantDto> {
    const db = this.prisma.platform;
    const t = await this.tenant(id);
    const pct = new Prisma.Decimal(body.percent);
    if (pct.lte(0) || pct.gt(DISCOUNT_MAX_PCT))
      throw new ProblemException('validation_failed', undefined, [
        { field: 'percent', code: 'out_of_range', message: `> 0 and ≤ ${DISCOUNT_MAX_PCT}` },
      ]);
    if (t.status === 'CANCELLED') throw new ProblemException('invalid_state_transition');
    const sub = await db.subscription.findUnique({ where: { tenantId: t.id } });
    if (sub?.billingCycle === 'annual')
      throw new ProblemException('validation_failed', undefined, [
        {
          field: 'percent',
          code: 'annual_cycle',
          message: 'discounts apply to monthly billing only',
        },
      ]);
    const staff = requestContext.require().platformUser!.id;
    let from = bangkokPeriod(this.clock.now());
    const closed = await db.usageRecord.findFirst({
      where: {
        tenantId: t.id,
        metric: ACTIVE_VEHICLES_METRIC,
        period: from,
        status: { not: 'open' },
      },
    });
    if (closed) from = addMonths(from, 1);
    const to = addMonths(from, body.months - 1);
    const out = await db.$transaction(async (tx) => {
      await bumpTenantVersion(tx, t.id, tenantIfMatch(req));
      const prev = await tx.tenantDiscount.findFirst({
        where: { tenantId: t.id, cancelledAt: null, toPeriod: { gte: from } },
      });
      if (prev && prev.fromPeriod < from) {
        const end = addMonths(from, -1);
        await tx.tenantDiscount.update({
          where: { id: prev.id },
          data: { toPeriod: end, months: monthsBetween(prev.fromPeriod, end) },
        });
      } else if (prev)
        await tx.tenantDiscount.update({
          where: { id: prev.id },
          data: { cancelledAt: this.clock.now(), cancelledBy: staff },
        });
      await tx.tenantDiscount.create({
        data: {
          tenantId: t.id,
          percent: pct,
          months: body.months,
          fromPeriod: from,
          toPeriod: to,
          reason: body.reason,
          createdBy: staff,
        },
      });
      await this.audit(
        tx,
        t.id,
        'platform.discount_granted',
        body.reason,
        { percent: pct.toFixed(2), months: body.months, fromPeriod: from, toPeriod: to },
        prev
          ? {
              percent: prev.percent.toFixed(2),
              fromPeriod: prev.fromPeriod,
              toPeriod: prev.toPeriod,
            }
          : undefined,
      );
      return tx.tenant.findUniqueOrThrow({ where: { id: t.id } });
    });
    return platformTenantDto(out, await this.countUsers(t.id));
  }

  /**
   * ปรับ rate limit (PLT-116 · §10.7 "ปรับ limit owner") — โปรไฟล์เฉพาะบริษัท (`tenant.rate_limit_profile`) · null = ตามแพ็กเกจ ·
   * มีผลภายใน 60 วิ (cache ของ instance นี้ล้างทันที)
   */
  @Post(':id/rate-limit')
  @HttpCode(200)
  @PlatformAuth('SUPER_ADMIN')
  @ApiHeader(TENANT_IF_MATCH)
  @ApiOperation({ summary: 'ปรับ rate limit ของบริษัท (standard / high / ตามแพ็กเกจ)' })
  @ApiOkResponse({ type: PlatformTenantDto })
  async rateLimit(
    @Param('id') id: string,
    @Body() body: RateLimitDto,
    @Req() req: Request,
  ): Promise<PlatformTenantDto> {
    const t = await this.tenant(id);
    if (t.rateLimitProfile === body.profile)
      throw new ProblemException('validation_failed', undefined, [
        { field: 'profile', code: 'nothing_to_change', message: 'profile unchanged' },
      ]);
    const out = await this.prisma.platform.$transaction(async (tx) => {
      await bumpTenantVersion(tx, t.id, tenantIfMatch(req));
      const u = await tx.tenant.update({
        where: { id: t.id },
        data: { rateLimitProfile: body.profile },
      });
      await this.audit(
        tx,
        t.id,
        'platform.rate_limit_changed',
        body.reason,
        { rateLimitProfile: body.profile },
        { rateLimitProfile: t.rateLimitProfile },
      );
      return u;
    });
    this.limiter.invalidateProfile(t.id);
    return platformTenantDto(out, await this.countUsers(t.id));
  }

  /**
   * แก้ข้อมูลภายในของลูกค้า: ทำเครื่องหมาย isInternal · sales ผู้ดูแล (§10.2) — owner (SUPER_ADMIN) เท่านั้น
   * ข้อมูลภายใน → platform_audit_log (ลูกค้าไม่เห็น) · isInternal มีผลกับประมาณการ/usage CSV ทันที (P1-ST3-T01)
   */
  @Patch(':id')
  @PlatformAuth('SUPER_ADMIN')
  @ApiHeader(TENANT_IF_MATCH)
  @ApiOkResponse({ type: PlatformTenantDto })
  async updateProfile(
    @Param('id') id: string,
    @Body() body: UpdateTenantProfileDto,
    @Req() req: Request,
  ): Promise<PlatformTenantDto> {
    const db = this.prisma.platform;
    const t = await this.tenant(id);
    const bad = (field: string, code: string, message: string) =>
      new ProblemException('validation_failed', undefined, [{ field, code, message }]);
    const data: Prisma.TenantUncheckedUpdateInput = {};
    if (body.isInternal !== undefined && body.isInternal !== t.isInternal)
      data.isInternal = body.isInternal;
    if (body.salesOwnerId !== undefined) {
      let sid: string | null = null;
      if (body.salesOwnerId !== null) {
        sid = tryDecodeId('platformUser', body.salesOwnerId);
        const u = sid
          ? await db.platformUser.findFirst({ where: { id: sid, status: 'ACTIVE' } })
          : null;
        if (!u) throw bad('salesOwnerId', 'invalid_staff', 'must be an active team member');
      }
      if (sid !== t.salesOwnerId) data.salesOwnerId = sid;
    }
    if (!Object.keys(data).length)
      throw bad('isInternal', 'nothing_to_change', 'nothing to change');
    const out = await db.$transaction(async (tx) => {
      await bumpTenantVersion(tx, t.id, tenantIfMatch(req));
      const u = await tx.tenant.update({ where: { id: t.id }, data });
      const ref = (x: string | null) => (x ? encodeId('platformUser', x) : null);
      await platformAudit(tx, {
        action: 'platform.tenant_profile_updated',
        entityType: 'tenant',
        entityId: encodeId('tenant', t.id),
        reason: body.reason,
        before: { isInternal: t.isInternal, salesOwnerId: ref(t.salesOwnerId) },
        after: { isInternal: u.isInternal, salesOwnerId: ref(u.salesOwnerId) },
      });
      return u;
    });
    this.entitlements.invalidate(t.id);
    return platformTenantDto(out, await this.countUsers(t.id));
  }

  private async tenant(id: string): Promise<Tenant> {
    const t = await this.prisma.platform.tenant.findUnique({
      where: { id: decodeIdOr404('tenant', id) },
    });
    if (!t || t.mode !== 'live') throw new ProblemException('not_found');
    return t;
  }

  private countUsers(tenantId: string) {
    return this.prisma.platform.appUser.count({ where: { tenantId, status: { not: 'DELETED' } } });
  }

  private async owners(tx: Prisma.TransactionClient, tenantId: string) {
    const role = await tx.role.findFirst({ where: { tenantId, code: 'owner' } });
    if (!role) return [];
    const links = await tx.userRole.findMany({ where: { tenantId, roleId: role.id } });
    return tx.appUser.findMany({
      where: { tenantId, id: { in: links.map((l) => l.userId) }, status: 'ACTIVE' },
      orderBy: { createdAt: 'asc' },
    });
  }

  /** audit ลง audit_log ของบริษัท (ลูกค้าเห็นได้ — spec/01 §11.5) · actor = `platform:<id>` */
  private audit(
    tx: Prisma.TransactionClient,
    tenantId: string,
    action: string,
    reason: string,
    after: object,
    before?: object,
  ) {
    const ctx = requestContext.require();
    return tx.auditLog.create({
      data: {
        tenantId,
        actorId: `platform:${ctx.platformUser!.id}`,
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
}
