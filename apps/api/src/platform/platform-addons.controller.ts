import { Body, Controller, Get, HttpCode, Param, Patch, Post, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Prisma, type AddOn, type Coupon } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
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
  MinLength,
  ValidateIf,
} from 'class-validator';
import type { Request } from 'express';
import { Clock } from '../common/clock';
import { PlatformAuth } from '../common/decorators';
import { expectedVersion } from '../common/etag';
import { decodeIdOr404, encodeId } from '../common/ids';
import { ProblemException } from '../common/problem';
import { requestContext } from '../common/request-context';
import { PrismaService } from '../db/prisma.service';
import { PLANS } from '../modules/entitlements/plan-catalog';
import { platformAudit } from './platform-audit';
import { ReasonBody } from './platform-tenants.controller';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const PLAN_CODES = PLANS.map((p) => p.code as string);
const MONEY = /^\d{1,12}(\.\d{1,2})?$/;

/** ป้ายความผิดของช่อง (422 validation_failed + errors[]) — UI แปลด้วย `field.<code>` */
export const fieldError = (field: string, code: string, message: string) =>
  new ProblemException('validation_failed', undefined, [{ field, code, message }]);

export class AddOnDto {
  @ApiProperty({ example: 'adn_…' }) id!: string;
  @ApiProperty({ example: 'accounting_connector' }) code!: string;
  @ApiProperty({ example: 'Connector บัญชีเพิ่ม' }) nameTh!: string;
  @ApiProperty({ type: String, nullable: true }) nameEn!: string | null;
  @ApiProperty({ example: 'ต่อตัว / เดือน' }) unit!: string;
  @ApiProperty({
    enum: ['monthly', 'one_time', 'metered'],
    description:
      'metered (P2-ST2-T07) = คิดตามหน่วยที่ใช้จริงของเดือน (`meter`) × price — สร้างจาก migration เท่านั้น (สร้างจาก Console = monthly / one_time)',
  })
  billing!: string;
  @ApiProperty({
    type: String,
    nullable: true,
    enum: ['drivers.active'],
    description: 'ตัวนับของ add-on แบบ metered (`drivers.active` = คนขับ active ของแอปคนขับ)',
  })
  meter!: string | null;
  @ApiProperty({ example: '2000.00', description: 'บาทต่อหน่วย ก่อน VAT' }) price!: string;
  @ApiProperty({ type: String, nullable: true, example: 'conn' }) featureKey!: string | null;
  @ApiProperty({ type: String, nullable: true }) featureName!: string | null;
  @ApiProperty({ example: 1 }) featureQuantity!: number;
  @ApiProperty({ type: [String], description: 'แพ็กเกจที่ซื้อได้ (ว่าง = ทุกแพ็กเกจ)' })
  planCodes!: string[];
  @ApiProperty({ enum: ['active', 'retired'] }) status!: string;
  @ApiProperty({ description: 'จำนวนบริษัทที่ใช้อยู่' }) tenantsUsing!: number;
  @ApiProperty() version!: number;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class CreateAddOnDto extends ReasonBody {
  @ApiProperty({ example: 'accounting_connector', description: 'a–z 0–9 _ (2–40 ตัว)' })
  @IsString()
  @Matches(/^[a-z0-9_]{2,40}$/)
  code!: string;
  @ApiProperty({ example: 'Connector บัญชีเพิ่ม' })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  nameTh!: string;
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(120)
  nameEn?: string;
  @ApiProperty({ example: 'ต่อตัว / เดือน' })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  unit!: string;
  @ApiProperty({ enum: ['monthly', 'one_time'] })
  @IsIn(['monthly', 'one_time'])
  billing!: 'monthly' | 'one_time';
  @ApiProperty({ example: '2000.00' })
  @IsString()
  @Matches(MONEY)
  price!: string;
  @ApiPropertyOptional({
    example: 'conn',
    description: 'ฟีเจอร์ที่เปิด/เพิ่ม limit (แก้ไม่ได้หลังสร้าง)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  featureKey?: string;
  @ApiPropertyOptional({ example: 1, minimum: 1, maximum: 1000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  featureQuantity?: number;
  @ApiPropertyOptional({ type: [String], enum: PLAN_CODES })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsIn(PLAN_CODES, { each: true })
  planCodes?: string[];
}

export class UpdateAddOnDto extends ReasonBody {
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  nameTh?: string;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @Transform(trim)
  @IsString()
  @MaxLength(120)
  nameEn?: string | null;
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  unit?: string;
  @ApiPropertyOptional({ example: '2000.00', description: 'มีผลกับการซื้อใหม่เท่านั้น (PLT-111)' })
  @IsOptional()
  @IsString()
  @Matches(MONEY)
  price?: string;
  @ApiPropertyOptional({ type: [String], enum: PLAN_CODES })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsIn(PLAN_CODES, { each: true })
  planCodes?: string[];
  @ApiPropertyOptional({ enum: ['active', 'retired'] })
  @IsOptional()
  @IsIn(['active', 'retired'])
  status?: 'active' | 'retired';
}

export class CouponDto {
  @ApiProperty({ example: 'cpn_…' }) id!: string;
  @ApiProperty({ example: 'FLEET20' }) code!: string;
  @ApiProperty({ enum: ['percent', 'amount'] }) kind!: string;
  @ApiProperty({
    example: '20.00',
    description: 'percent = ร้อยละ · amount = บาทต่อรอบบิล ก่อน VAT',
  })
  value!: string;
  @ApiProperty({ example: 3, description: 'จำนวนรอบบิลที่มีผล' }) cycles!: number;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) expiresAt!: string | null;
  @ApiProperty({ type: Number, nullable: true }) maxUses!: number | null;
  @ApiProperty() usedCount!: number;
  @ApiProperty({ type: [String] }) planCodes!: string[];
  @ApiProperty({ enum: ['active', 'disabled'] }) status!: string;
  @ApiProperty({
    enum: ['active', 'disabled', 'expired', 'exhausted'],
    description: 'สถานะที่แสดง — หมดอายุ/ใช้ครบคำนวณจากเวลาปัจจุบัน',
  })
  state!: string;
  @ApiProperty({ type: String, nullable: true }) disableReason!: string | null;
  @ApiProperty() version!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class CreateCouponDto extends ReasonBody {
  @ApiProperty({ example: 'FLEET20', description: 'A–Z 0–9 - _ (3–32 ตัว — แปลงเป็นตัวพิมพ์ใหญ่)' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value))
  @IsString()
  @Matches(/^[A-Z0-9_-]{3,32}$/)
  code!: string;
  @ApiProperty({ enum: ['percent', 'amount'] })
  @IsIn(['percent', 'amount'])
  kind!: 'percent' | 'amount';
  @ApiProperty({ example: '20', description: 'percent: > 0 ถึง 100 · amount: บาท > 0' })
  @IsString()
  @Matches(MONEY)
  value!: string;
  @ApiProperty({ example: 3, minimum: 1, maximum: 36 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(36)
  cycles!: number;
  @ApiPropertyOptional({
    format: 'date-time',
    description: 'ใช้คูปองได้ถึงเวลานี้ (ไม่ส่ง = ไม่หมดอายุ)',
  })
  @IsOptional()
  @IsISO8601()
  expiresAt?: string;
  @ApiPropertyOptional({ minimum: 1, maximum: 100000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  maxUses?: number;
  @ApiPropertyOptional({ type: [String], enum: PLAN_CODES })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsIn(PLAN_CODES, { each: true })
  planCodes?: string[];
}

export class UpdateCouponDto extends ReasonBody {
  @ApiPropertyOptional({ type: String, nullable: true, format: 'date-time' })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsISO8601()
  expiresAt?: string | null;
  @ApiPropertyOptional({ type: Number, nullable: true, minimum: 1 })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  maxUses?: number | null;
  @ApiPropertyOptional({ type: [String], enum: PLAN_CODES })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsIn(PLAN_CODES, { each: true })
  planCodes?: string[];
}

export class CouponReasonDto extends ReasonBody {}

/** สถานะที่แสดงของคูปอง ณ เวลา now */
export function couponState(c: Coupon, now: Date): 'active' | 'disabled' | 'expired' | 'exhausted' {
  if (c.status === 'disabled') return 'disabled';
  if (c.expiresAt && c.expiresAt <= now) return 'expired';
  if (c.maxUses !== null && c.usedCount >= c.maxUses) return 'exhausted';
  return 'active';
}

export function couponDto(c: Coupon, now: Date): CouponDto {
  return {
    id: encodeId('coupon', c.id),
    code: c.code,
    kind: c.kind,
    value: c.value.toFixed(2),
    cycles: c.cycles,
    expiresAt: c.expiresAt?.toISOString() ?? null,
    maxUses: c.maxUses,
    usedCount: c.usedCount,
    planCodes: c.planCodes,
    status: c.status,
    state: couponState(c, now),
    disableReason: c.disableReason,
    version: c.version,
    createdAt: c.createdAt.toISOString(),
  };
}

/**
 * Add-on และคูปอง — แคตตาล็อก (P1-ST4-T04 · ต้นแบบ Platform Console `add` · spec/01 §10.5 PLT-110/111 · docs/02 §3.1)
 * ดูได้ทุก role · สร้าง/แก้ = owner (SUPER_ADMIN — spec/01 §10.5 "สร้าง/แก้ owner") · ทุกการเปลี่ยน: เหตุผล ≥ 10 + platform_audit_log
 * แก้ราคา add-on = มีผลกับการซื้อใหม่ (ของเดิมเก็บ priceSnapshot) + audit `addon.price_changed` (spec/01 §10.5 Event)
 */
@ApiTags('platform-console')
@ApiBearerAuth()
@Controller('platform')
export class PlatformAddOnsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
  ) {}

  @Get('add-ons')
  @PlatformAuth()
  @ApiOperation({ summary: 'แคตตาล็อก add-on + จำนวนบริษัทที่ใช้อยู่' })
  @ApiOkResponse({ type: [AddOnDto] })
  async listAddOns(): Promise<AddOnDto[]> {
    const db = this.prisma.platform;
    const rows = await db.addOn.findMany({
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      include: { feature: { select: { nameTh: true } } },
    });
    return this.addOnDtos(rows);
  }

  @Post('add-ons')
  @PlatformAuth('SUPER_ADMIN')
  @ApiOperation({ summary: 'เพิ่ม add-on (owner)' })
  @ApiCreatedResponse({ type: AddOnDto })
  async createAddOn(@Body() body: CreateAddOnDto): Promise<AddOnDto> {
    const db = this.prisma.platform;
    if (body.featureKey) {
      const f = await db.feature.findUnique({ where: { key: body.featureKey } });
      if (!f || f.isBasic) throw fieldError('featureKey', 'invalid_feature', 'unknown feature');
    }
    const max = await db.addOn.aggregate({ _max: { sortOrder: true } });
    try {
      const row = await db.$transaction(async (tx) => {
        const a = await tx.addOn.create({
          data: {
            code: body.code,
            nameTh: body.nameTh,
            nameEn: body.nameEn || null,
            unit: body.unit,
            billing: body.billing,
            price: new Prisma.Decimal(body.price),
            featureKey: body.featureKey ?? null,
            featureQuantity: body.featureQuantity ?? 1,
            planCodes: body.planCodes ?? [],
            sortOrder: (max._max.sortOrder ?? 0) + 10,
            createdBy: requestContext.require().platformUser!.id,
          },
          include: { feature: { select: { nameTh: true } } },
        });
        await platformAudit(tx, {
          action: 'addon.created',
          entityType: 'add_on',
          entityId: encodeId('addOn', a.id),
          reason: body.reason,
          after: this.auditView(a),
        });
        return a;
      });
      return (await this.addOnDtos([row]))[0]!;
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ProblemException('duplicate');
      throw e;
    }
  }

  @Patch('add-ons/:id')
  @PlatformAuth('SUPER_ADMIN')
  @ApiHeader({ name: 'If-Match', required: false, description: 'ETag = `version` ของ add-on' })
  @ApiOperation({ summary: 'แก้ add-on (owner) — ราคาใหม่มีผลกับการซื้อใหม่เท่านั้น' })
  @ApiOkResponse({ type: AddOnDto })
  async updateAddOn(
    @Param('id') id: string,
    @Body() body: UpdateAddOnDto,
    @Req() req: Request,
  ): Promise<AddOnDto> {
    const db = this.prisma.platform;
    const cur = await db.addOn.findUnique({ where: { id: decodeIdOr404('addOn', id) } });
    if (!cur) throw new ProblemException('not_found');
    const data: Prisma.AddOnUpdateInput = {};
    if (body.nameTh !== undefined && body.nameTh !== cur.nameTh) data.nameTh = body.nameTh;
    if (body.nameEn !== undefined && (body.nameEn || null) !== cur.nameEn)
      data.nameEn = body.nameEn || null;
    if (body.unit !== undefined && body.unit !== cur.unit) data.unit = body.unit;
    const price = body.price !== undefined ? new Prisma.Decimal(body.price) : null;
    if (price && !price.eq(cur.price)) data.price = price;
    if (
      body.planCodes !== undefined &&
      [...new Set(body.planCodes)].sort().join() !== [...cur.planCodes].sort().join()
    )
      data.planCodes = [...new Set(body.planCodes)];
    if (body.status !== undefined && body.status !== cur.status) data.status = body.status;
    if (!Object.keys(data).length)
      throw fieldError('price', 'nothing_to_change', 'nothing to change');
    const expected = expectedVersion(req);
    const row = await db.$transaction(async (tx) => {
      const n = await tx.addOn.updateMany({
        where: { id: cur.id, version: expected ?? cur.version },
        data: { ...(data as Prisma.AddOnUpdateManyMutationInput), version: { increment: 1 } },
      });
      if (n.count !== 1) throw new ProblemException('precondition_failed');
      const a = await tx.addOn.findUniqueOrThrow({
        where: { id: cur.id },
        include: { feature: { select: { nameTh: true } } },
      });
      await platformAudit(tx, {
        action: data.price !== undefined ? 'addon.price_changed' : 'addon.updated',
        entityType: 'add_on',
        entityId: encodeId('addOn', a.id),
        reason: body.reason,
        before: this.auditView(cur),
        after: this.auditView(a),
      });
      return a;
    });
    return (await this.addOnDtos([row]))[0]!;
  }

  @Get('coupons')
  @PlatformAuth()
  @ApiOperation({ summary: 'คูปองทั้งหมด (ใหม่ก่อน)' })
  @ApiOkResponse({ type: [CouponDto] })
  async listCoupons(): Promise<CouponDto[]> {
    const rows = await this.prisma.platform.coupon.findMany({ orderBy: { createdAt: 'desc' } });
    const now = this.clock.now();
    return rows.map((c) => couponDto(c, now));
  }

  @Post('coupons')
  @PlatformAuth('SUPER_ADMIN')
  @ApiOperation({ summary: 'สร้างคูปอง (owner)' })
  @ApiCreatedResponse({ type: CouponDto })
  async createCoupon(@Body() body: CreateCouponDto): Promise<CouponDto> {
    const value = new Prisma.Decimal(body.value);
    if (value.lte(0) || (body.kind === 'percent' && value.gt(100)))
      throw fieldError('value', 'out_of_range', body.kind === 'percent' ? '> 0 and ≤ 100' : '> 0');
    const now = this.clock.now();
    const expiresAt = body.expiresAt ? new Date(body.expiresAt) : null;
    if (expiresAt && expiresAt <= now) throw fieldError('expiresAt', 'must_be_future', 'past');
    try {
      const row = await this.prisma.platform.$transaction(async (tx) => {
        const c = await tx.coupon.create({
          data: {
            code: body.code,
            kind: body.kind,
            value,
            cycles: body.cycles,
            expiresAt,
            maxUses: body.maxUses ?? null,
            planCodes: [...new Set(body.planCodes ?? [])],
            createdBy: requestContext.require().platformUser!.id,
          },
        });
        await platformAudit(tx, {
          action: 'coupon.created',
          entityType: 'coupon',
          entityId: encodeId('coupon', c.id),
          reason: body.reason,
          after: couponDto(c, now),
        });
        return c;
      });
      return couponDto(row, now);
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ProblemException('duplicate');
      throw e;
    }
  }

  /** แก้วันหมดอายุ/จำนวนครั้งสูงสุด/แพ็กเกจ (owner) — ชนิด/ค่า/จำนวนรอบแก้ไม่ได้ (สร้างใหม่แทน) · ไม่กระทบรอบที่ใช้ไปแล้ว */
  @Patch('coupons/:id')
  @PlatformAuth('SUPER_ADMIN')
  @ApiHeader({ name: 'If-Match', required: false, description: 'ETag = `version` ของคูปอง' })
  @ApiOkResponse({ type: CouponDto })
  async updateCoupon(
    @Param('id') id: string,
    @Body() body: UpdateCouponDto,
    @Req() req: Request,
  ): Promise<CouponDto> {
    const cur = await this.coupon(id);
    const now = this.clock.now();
    const data: Prisma.CouponUpdateManyMutationInput = {};
    if (body.expiresAt !== undefined) {
      const e = body.expiresAt ? new Date(body.expiresAt) : null;
      if (e && e <= now) throw fieldError('expiresAt', 'must_be_future', 'past');
      if ((e?.getTime() ?? null) !== (cur.expiresAt?.getTime() ?? null)) data.expiresAt = e;
    }
    if (body.maxUses !== undefined && body.maxUses !== cur.maxUses) {
      if (body.maxUses !== null && body.maxUses < cur.usedCount)
        throw fieldError('maxUses', 'below_used', 'less than used count');
      data.maxUses = body.maxUses;
    }
    if (
      body.planCodes !== undefined &&
      [...new Set(body.planCodes)].sort().join() !== [...cur.planCodes].sort().join()
    )
      data.planCodes = [...new Set(body.planCodes)];
    if (!Object.keys(data).length)
      throw fieldError('expiresAt', 'nothing_to_change', 'nothing to change');
    const row = await this.prisma.platform.$transaction(async (tx) => {
      const n = await tx.coupon.updateMany({
        where: { id: cur.id, version: expectedVersion(req) ?? cur.version },
        data: { ...data, version: { increment: 1 } },
      });
      if (n.count !== 1) throw new ProblemException('precondition_failed');
      const c = await tx.coupon.findUniqueOrThrow({ where: { id: cur.id } });
      await platformAudit(tx, {
        action: 'coupon.updated',
        entityType: 'coupon',
        entityId: encodeId('coupon', c.id),
        reason: body.reason,
        before: couponDto(cur, now),
        after: couponDto(c, now),
      });
      return c;
    });
    return couponDto(row, now);
  }

  /** ยกเลิกคูปอง (owner) — ใช้กับลูกค้าใหม่ไม่ได้ · ลูกค้าที่ใช้แล้วคงส่วนลดจนครบรอบ (PLT-111) */
  @Post('coupons/:id/disable')
  @HttpCode(200)
  @PlatformAuth('SUPER_ADMIN')
  @ApiOkResponse({ type: CouponDto })
  async disableCoupon(@Param('id') id: string, @Body() body: CouponReasonDto): Promise<CouponDto> {
    const cur = await this.coupon(id);
    if (cur.status === 'disabled') throw new ProblemException('invalid_state_transition');
    const now = this.clock.now();
    const row = await this.prisma.platform.$transaction(async (tx) => {
      const n = await tx.coupon.updateMany({
        where: { id: cur.id, status: 'active' },
        data: {
          status: 'disabled',
          disabledAt: now,
          disabledBy: requestContext.require().platformUser!.id,
          disableReason: body.reason,
          version: { increment: 1 },
        },
      });
      if (n.count !== 1) throw new ProblemException('invalid_state_transition');
      const c = await tx.coupon.findUniqueOrThrow({ where: { id: cur.id } });
      await platformAudit(tx, {
        action: 'coupon.disabled',
        entityType: 'coupon',
        entityId: encodeId('coupon', c.id),
        reason: body.reason,
        after: { code: c.code },
      });
      return c;
    });
    return couponDto(row, now);
  }

  private async coupon(id: string): Promise<Coupon> {
    const c = await this.prisma.platform.coupon.findUnique({
      where: { id: decodeIdOr404('coupon', id) },
    });
    if (!c) throw new ProblemException('not_found');
    return c;
  }

  private auditView(a: AddOn) {
    return {
      code: a.code,
      nameTh: a.nameTh,
      unit: a.unit,
      billing: a.billing,
      price: a.price.toFixed(2),
      featureKey: a.featureKey,
      planCodes: a.planCodes,
      status: a.status,
    };
  }

  private async addOnDtos(
    rows: (AddOn & { feature: { nameTh: string } | null })[],
  ): Promise<AddOnDto[]> {
    const now = this.clock.now();
    const used = await this.prisma.platform.subscriptionAddOn.groupBy({
      by: ['addOnId', 'tenantId'],
      where: {
        addOnId: { in: rows.map((r) => r.id) },
        OR: [{ endAt: null }, { endAt: { gt: now } }],
        billing: { in: ['monthly', 'metered'] },
      },
    });
    const oneTime = await this.prisma.platform.subscriptionAddOn.groupBy({
      by: ['addOnId', 'tenantId'],
      where: { addOnId: { in: rows.map((r) => r.id) }, billing: 'one_time', endAt: null },
    });
    const count = new Map<string, number>();
    for (const u of [...used, ...oneTime]) count.set(u.addOnId, (count.get(u.addOnId) ?? 0) + 1);
    return rows.map((a) => ({
      id: encodeId('addOn', a.id),
      code: a.code,
      nameTh: a.nameTh,
      nameEn: a.nameEn,
      unit: a.unit,
      billing: a.billing,
      meter: a.meter,
      price: a.price.toFixed(2),
      featureKey: a.featureKey,
      featureName: a.feature?.nameTh ?? null,
      featureQuantity: a.featureQuantity,
      planCodes: a.planCodes,
      status: a.status,
      tenantsUsing: count.get(a.id) ?? 0,
      version: a.version,
      updatedAt: a.updatedAt.toISOString(),
    }));
  }
}
