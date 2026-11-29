import { Body, Controller, HttpCode, Param, Patch, Post, Req } from '@nestjs/common';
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
import { bangkokPeriod } from '../modules/usage/active-vehicles';
import { platformAudit } from './platform-audit';
import { platformTenantDto, PlatformTenantDto, ReasonBody } from './platform-tenants.controller';
import { bumpTenantVersion, TENANT_IF_MATCH, tenantIfMatch } from './tenant-lock';

/** spec/01 §10.2 "ขยายทดลองใช้ (สูงสุด +30 วัน/ครั้ง)" · §11.4 support ≤ 14 วัน */
export const TRIAL_EXTEND_MAX_DAYS = 30;
export const TRIAL_EXTEND_SUPPORT_MAX_DAYS = 14;
/** ต้นแบบ Console `disc`: 1–50% · ระยะเวลา 1/3/6/12 เดือน · §11.4 sales ≤ 20% (BILLING ทำหน้าที่ฝ่ายขายเรื่องแพ็กเกจ — docs/04 A6) */
export const DISCOUNT_MAX_PCT = 50;
export const DISCOUNT_NON_OWNER_MAX_PCT = 20;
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
    description: `ร้อยละของค่าบริการรายเดือนก่อน VAT (ทศนิยม ≤ 2 ตำแหน่ง) · มากกว่า 0 ถึง ${DISCOUNT_MAX_PCT} · ไม่ใช่ owner ≤ ${DISCOUNT_NON_OWNER_MAX_PCT}`,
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

/** YYYY-MM + n เดือน */
export function addMonths(period: string, n: number): string {
  const [y, m] = period.split('-').map(Number) as [number, number];
  const i = y * 12 + (m - 1) + n;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
}

/**
 * การกระทำของทีมงานต่อลูกค้าใน drawer `ten` ของ Platform Console (P1-ST4-T02 · spec/01 §10.2 PLT-101–103, §11.4)
 * ทุกการกระทำ: เหตุผล ≥ 10 ตัว + audit + optimistic lock (If-Match → 412 + changedBy) · อีเมลลูกค้าตาม PLT-103 (ขยาย trial)
 * สิทธิ์ (docs/04 A6 + spec/12 §3 DECISION): owner = SUPER_ADMIN · support = SUPPORT · BILLING = finance + เรื่องแพ็กเกจ (แทน sales)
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
  ) {}

  /**
   * ขยายทดลองใช้ (§10.2 ≤ +30 วัน/ครั้ง · §11.4 owner/sales/support — support ≤ 14 วัน) — เฉพาะ tenant ที่ทดลองใช้อยู่ ·
   * นับต่อจากวันหมดทดลองเดิม (หมดไปแล้ว = นับจากตอนนี้) · audit + อีเมลแจ้ง owner (PLT-103)
   */
  @Post(':id/trial/extend')
  @HttpCode(200)
  @PlatformAuth('SUPER_ADMIN', 'BILLING', 'SUPPORT')
  @ApiHeader(TENANT_IF_MATCH)
  @ApiOperation({ summary: 'ขยายทดลองใช้ (≤ 30 วัน/ครั้ง · support ≤ 14)' })
  @ApiOkResponse({ type: TrialExtendedDto })
  async extendTrial(
    @Param('id') id: string,
    @Body() body: ExtendTrialDto,
    @Req() req: Request,
  ): Promise<TrialExtendedDto> {
    const db = this.prisma.platform;
    const t = await this.tenant(id);
    const role = requestContext.require().platformUser!.role;
    if (role === 'SUPPORT' && body.days > TRIAL_EXTEND_SUPPORT_MAX_DAYS)
      throw new ProblemException(
        'forbidden',
        `support may extend a trial by at most ${TRIAL_EXTEND_SUPPORT_MAX_DAYS} days`,
      );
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
   * ให้ส่วนลด (ต้นแบบ `disc` · §11.4 owner/sales ≤ 20%) — ร้อยละของค่าบริการรายเดือนก่อน VAT ตั้งแต่เดือนนี้ (เวลาไทย) `months` เดือน ·
   * มีผลในประมาณการค่าบริการ (P1-ST3-T01) · ให้ใหม่ = ยกเลิกส่วนลดเดิม (ส่วนลดใช้ได้ทีละ 1) · ทดลองใช้ก็ให้ไว้ล่วงหน้าได้
   */
  @Post(':id/discount')
  @HttpCode(200)
  @PlatformAuth('SUPER_ADMIN', 'BILLING')
  @ApiHeader(TENANT_IF_MATCH)
  @ApiOperation({ summary: 'ให้ส่วนลด 1–50% · 1/3/6/12 เดือน (BILLING ≤ 20%)' })
  @ApiOkResponse({ type: PlatformTenantDto })
  async discount(
    @Param('id') id: string,
    @Body() body: GrantDiscountDto,
    @Req() req: Request,
  ): Promise<PlatformTenantDto> {
    const t = await this.tenant(id);
    const pct = new Prisma.Decimal(body.percent);
    if (pct.lte(0) || pct.gt(DISCOUNT_MAX_PCT))
      throw new ProblemException('validation_failed', undefined, [
        { field: 'percent', code: 'out_of_range', message: `1–${DISCOUNT_MAX_PCT}%` },
      ]);
    const role = requestContext.require().platformUser!.role;
    if (role !== 'SUPER_ADMIN' && pct.gt(DISCOUNT_NON_OWNER_MAX_PCT))
      throw new ProblemException(
        'forbidden',
        `only an owner may grant more than ${DISCOUNT_NON_OWNER_MAX_PCT}%`,
      );
    if (t.status === 'CANCELLED') throw new ProblemException('invalid_state_transition');
    const staff = requestContext.require().platformUser!.id;
    const from = bangkokPeriod(this.clock.now());
    const to = addMonths(from, body.months - 1);
    const out = await this.prisma.platform.$transaction(async (tx) => {
      await bumpTenantVersion(tx, t.id, tenantIfMatch(req));
      const prev = await tx.tenantDiscount.findFirst({
        where: { tenantId: t.id, cancelledAt: null },
      });
      if (prev)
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
        entityId: t.id,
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
