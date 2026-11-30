import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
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
import { Prisma, type Coupon, type SubscriptionCoupon, type Tenant } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import type { Request } from 'express';
import { Clock } from '../common/clock';
import { PlatformAuth } from '../common/decorators';
import { decodeIdOr404, encodeId, tryDecodeId } from '../common/ids';
import { ProblemException } from '../common/problem';
import { requestContext } from '../common/request-context';
import { PrismaService } from '../db/prisma.service';
import { EntitlementService } from '../modules/entitlements/entitlement.service';
import { meteredAddOnCharge } from '@tms/domain';
import { bangkokMonthRange, meteredRowsOfMonth } from '../modules/entitlements/add-ons';
import { billableDriversFor } from '../modules/usage/active-drivers';
import { ACTIVE_VEHICLES_METRIC, bangkokPeriod } from '../modules/usage/active-vehicles';
import { couponState, fieldError } from './platform-addons.controller';
import { platformAudit } from './platform-audit';
import { addMonths } from './platform-tenant-actions.controller';
import { PlatformStaffRefDto, ReasonBody } from './platform-tenants.controller';
import { bumpTenantVersion, TENANT_IF_MATCH, tenantIfMatch } from './tenant-lock';

/**
 * spec/01 §10.5 สิทธิ์ "ให้คูปองกับลูกค้า sales (ส่วนลด ≤ 20% [PROPOSED]) เกินนั้นต้อง owner อนุมัติ"
 * [DECISION — lead 29 พ.ย. 2569, ย้อนได้] sales → BILLING (docs/04 A6 ไม่มีบทบาท sales · BILLING = แพ็กเกจ/ราคา) · owner → SUPER_ADMIN
 */
export const COUPON_SALES_MAX_PCT = 20;

type Staff = { id: string; name: string };

export class SubscriptionAddOnDto {
  @ApiProperty({ example: 'sadn_…' }) id!: string;
  @ApiProperty({ example: 'adn_…' }) addOnId!: string;
  @ApiProperty({ example: 'accounting_connector' }) code!: string;
  @ApiProperty() nameTh!: string;
  @ApiProperty() unit!: string;
  @ApiProperty({ enum: ['monthly', 'one_time', 'metered'] }) billing!: string;
  @ApiProperty() quantity!: number;
  @ApiProperty({ example: '2000.00', description: 'ราคาต่อหน่วย ณ ตอนซื้อ (PLT-111)' })
  priceSnapshot!: string;
  @ApiProperty({
    type: String,
    nullable: true,
    example: '2000.00',
    description:
      'priceSnapshot × quantity · นับตามการใช้จริง (metered) = priceSnapshot × `meteredUnits` ของเดือนปัจจุบัน (ประมาณการ) — ' +
      'คิดครั้งเดียวต่อเดือนต่อบริษัท: แถว metered อื่นที่ไม่ใช่แถวที่ใช้คิดเงินของเดือนปัจจุบัน (ปิดแล้ว/ถูกแทนด้วยแถวที่เปิดใหม่) = null',
  })
  amount!: string | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'P2-ST2-T07 metered: หน่วยที่ใช้จริงของเดือนปัจจุบัน (เวลาไทย) ที่คิดเงิน เช่น คนขับ active · แบบอื่น = null',
  })
  meteredUnits!: number | null;
  @ApiProperty({ format: 'date-time' }) startAt!: string;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) endAt!: string | null;
  @ApiProperty({
    description:
      'รายเดือน: ยังมีผล · ครั้งเดียว: ยังไม่ยกเลิกและเดือนที่ซื้อยังไม่ปิดยอด (หลังจากนั้น = เรียกเก็บแล้ว ไม่แสดงในรายการที่ใช้อยู่)',
  })
  active!: boolean;
  @ApiProperty({
    example: '2026-11',
    description:
      'เดือนแรกที่คิดเงิน (เวลาไทย) = เดือนแรกที่ยังไม่ปิดยอด ณ ตอนซื้อ — ครั้งเดียว = เดือนที่เรียกเก็บ',
  })
  period!: string;
  @ApiProperty({
    description:
      'ยกเลิกได้ — รายเดือน: ยังมีผล · ครั้งเดียว: เฉพาะในเดือนที่ซื้อที่ยังไม่ปิดยอด (แก้ใส่ผิด)',
  })
  endable!: boolean;
  @ApiProperty() reason!: string;
  @ApiProperty({ type: PlatformStaffRefDto, nullable: true }) createdBy!: Staff | null;
  @ApiProperty({ type: String, nullable: true }) endReason!: string | null;
}

export class AddTenantAddOnDto extends ReasonBody {
  @ApiProperty({ example: 'adn_…' })
  @IsString()
  @MaxLength(60)
  addOnId!: string;
  @ApiPropertyOptional({ example: 1, minimum: 1, maximum: 1000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  quantity?: number;
}

export class TenantAddOnReasonDto extends ReasonBody {}

export class SubscriptionCouponDto {
  @ApiProperty({ example: 'scpn_…' }) id!: string;
  @ApiProperty({ example: 'cpn_…' }) couponId!: string;
  @ApiProperty({ example: 'FLEET20' }) code!: string;
  @ApiProperty({ enum: ['percent', 'amount'] }) kind!: string;
  @ApiProperty({ example: '20.00' }) value!: string;
  @ApiProperty() cycles!: number;
  @ApiProperty({ type: String, nullable: true, example: '2026-12' }) fromPeriod!: string | null;
  @ApiProperty({ type: String, nullable: true, example: '2027-02' }) toPeriod!: string | null;
  @ApiProperty({ enum: ['pending', 'active', 'rejected', 'withdrawn', 'cancelled', 'ended'] })
  status!: string;
  @ApiProperty() reason!: string;
  @ApiProperty({ type: PlatformStaffRefDto, nullable: true }) requestedBy!: Staff | null;
  @ApiProperty({ type: PlatformStaffRefDto, nullable: true }) decidedBy!: Staff | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) decidedAt!: string | null;
  @ApiProperty({ type: String, nullable: true }) decisionReason!: string | null;
  @ApiProperty({ type: String, nullable: true }) endReason!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class ApplyCouponDto extends ReasonBody {
  @ApiProperty({ example: 'FLEET20' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value))
  @IsString()
  @Matches(/^[A-Z0-9_-]{3,32}$/)
  code!: string;
}

export class CouponDecisionDto extends ReasonBody {}

/**
 * Add-on และคูปองของลูกค้ารายหนึ่ง (P1-ST4-T04 · drawer `ten` แท็บ Subscription ของต้นแบบ — rows "Add-on" · spec/01 §10.5)
 * - add-on: owner + billing ใส่/ยกเลิก (docs/04 A6 BILLING = แพ็กเกจ/quota — แบบเดียวกับเปลี่ยนแพ็กเกจ) · ราคา = priceSnapshot ณ ตอนซื้อ ·
 *   add-on ที่มี featureKey → entitlement ชั้น 2 (+quantity × featureQuantity) มีผลทันที (ล้าง cache)
 * - คูปอง: 1 ใบต่อ subscription · billing (sales) ≤ 20% มีผลทันที · เกิน / คูปองจำนวนเงิน → รอ owner อนุมัติ ·
 *   มีผลจากเดือนแรกที่ยังไม่ปิดยอด cycles เดือน (รอบบิลรายเดือนเท่านั้น — แบบส่วนลดของ P1-ST4-T02)
 * ทุกการกระทำ: เหตุผล ≥ 10 + audit (ลูกค้าเห็นใน audit_log ของบริษัทเมื่อมีผลจริง · คำขอ/การตัดสิน = platform_audit_log)
 */
@ApiTags('platform-console')
@ApiBearerAuth()
@Controller('platform/tenants')
export class PlatformTenantAddOnsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementService,
    private readonly clock: Clock,
  ) {}

  @Get(':id/add-ons')
  @PlatformAuth()
  @ApiOperation({ summary: 'add-on ของลูกค้า (ที่มีผล + ที่สิ้นสุดแล้วล่าสุด)' })
  @ApiOkResponse({ type: [SubscriptionAddOnDto] })
  async addOns(@Param('id') id: string): Promise<SubscriptionAddOnDto[]> {
    const t = await this.tenant(id);
    const rows = await this.prisma.platform.subscriptionAddOn.findMany({
      where: { tenantId: t.id },
      include: { addOn: true },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    const names = await this.names(rows.map((r) => r.createdBy));
    const now = this.clock.now();
    const open = await this.firstOpenPeriod(this.prisma.platform, t.id);
    // P2-ST2-T07 (review B1) metered: ยอด/หน่วยเฉพาะแถวที่ใช้คิดเงินของเดือนปัจจุบัน (1 แถว/add-on — meteredRowsOfMonth) · แถวอื่น null
    const cur = bangkokPeriod(now);
    const { start: mStart, end: mEnd } = bangkokMonthRange(cur);
    const billed = new Set(
      meteredRowsOfMonth(
        rows.filter(
          (r) =>
            r.billing === 'metered' &&
            r.period <= cur &&
            r.startAt < mEnd &&
            (!r.endAt || r.endAt > mStart),
        ),
      ).map((r) => r.id),
    );
    const drivers = billed.size
      ? ((await billableDriversFor(this.prisma.platform, [t.id], cur)).get(t.id) ?? 0)
      : 0;
    return rows.map((r) => {
      const period = r.period;
      const live =
        r.billing === 'one_time' ? !r.endAt && period >= open : !r.endAt || r.endAt > now;
      return {
        id: encodeId('subscriptionAddOn', r.id),
        addOnId: encodeId('addOn', r.addOnId),
        code: r.addOn.code,
        nameTh: r.addOn.nameTh,
        unit: r.addOn.unit,
        billing: r.billing,
        quantity: r.quantity,
        priceSnapshot: r.priceSnapshot.toFixed(2),
        amount:
          r.billing !== 'metered'
            ? r.priceSnapshot.mul(r.quantity).toFixed(2)
            : billed.has(r.id)
              ? meteredAddOnCharge(r.priceSnapshot.toFixed(2), drivers)
              : null,
        meteredUnits: billed.has(r.id) ? drivers : null,
        startAt: r.startAt.toISOString(),
        endAt: r.endAt?.toISOString() ?? null,
        active: live,
        period,
        endable: live && !r.endAt,
        reason: r.reason,
        createdBy: names.get(r.createdBy) ?? null,
        endReason: r.endReason,
      };
    });
  }

  /** ใส่ add-on ให้ลูกค้า (owner + billing) — ราคา = ราคาปัจจุบันของแคตตาล็อก (priceSnapshot) · ต้องอยู่ในแพ็กเกจที่ซื้อได้ */
  @Post(':id/add-ons')
  @PlatformAuth('SUPER_ADMIN', 'BILLING')
  @ApiHeader(TENANT_IF_MATCH)
  @ApiCreatedResponse({ type: SubscriptionAddOnDto })
  async addAddOn(
    @Param('id') id: string,
    @Body() body: AddTenantAddOnDto,
    @Req() req: Request,
  ): Promise<SubscriptionAddOnDto> {
    const db = this.prisma.platform;
    const t = await this.tenant(id);
    if (t.status === 'CANCELLED') throw new ProblemException('invalid_state_transition');
    const aid = tryDecodeId('addOn', body.addOnId);
    const a = aid ? await db.addOn.findUnique({ where: { id: aid } }) : null;
    if (!a || a.status !== 'active') throw fieldError('addOnId', 'invalid_addon', 'unknown add-on');
    if (a.planCodes.length && !a.planCodes.includes(t.planCode))
      throw fieldError('addOnId', 'addon_not_in_plan', 'add-on not available on this plan');
    const sub = await db.subscription.findUnique({ where: { tenantId: t.id } });
    if (!sub) throw new ProblemException('invalid_state_transition');
    const quantity = body.quantity ?? 1;
    // P2-ST2-T07 นับตามการใช้จริง: ยอดมาจากตัวนับ — จำนวน = 1 เสมอ
    if (a.billing === 'metered' && quantity !== 1)
      throw fieldError('quantity', 'max', 'metered add-on quantity must be 1');
    const staff = requestContext.require().platformUser!.id;
    const now = this.clock.now();
    let rowId: string;
    try {
      rowId = await db.$transaction(async (tx) => {
        await bumpTenantVersion(tx, t.id, tenantIfMatch(req));
        // [DECISION — lead 29 พ.ย. 2569, ย้อนได้] ครั้งเดียว (เช่น setup): ซื้อซ้ำในเดือนเดียวกัน = 409 (ต้องการหลายครั้ง → ใส่จำนวน)
        // เดือนแรกที่คิดเงิน = เดือนแรกที่ยังไม่ปิดยอด (ซื้อหลังปิดยอด → เดือนถัดไป ไม่ตกในเดือนที่ปิดแล้ว)
        const period = await this.firstOpenPeriod(tx, t.id);
        // metered: เปิดได้ครั้งละแถว (unique บางส่วน subscription_add_on_metered_open) — ซ้ำ = 409 duplicate
        if (a.billing === 'metered') {
          const dup = await tx.subscriptionAddOn.findFirst({
            where: { tenantId: t.id, addOnId: a.id, endAt: null, billing: 'metered' },
          });
          if (dup) throw new ProblemException('duplicate');
        }
        if (a.billing === 'one_time') {
          const dup = await tx.subscriptionAddOn.findFirst({
            where: { tenantId: t.id, addOnId: a.id, endAt: null, billing: 'one_time', period },
          });
          if (dup) throw new ProblemException('duplicate');
        }
        const r = await tx.subscriptionAddOn.create({
          data: {
            tenantId: t.id,
            subscriptionId: sub.id,
            addOnId: a.id,
            quantity,
            priceSnapshot: a.price,
            billing: a.billing,
            startAt: now,
            period,
            reason: body.reason,
            createdBy: staff,
          },
        });
        await this.audit(tx, t.id, 'platform.addon_added', body.reason, {
          addOn: a.code,
          quantity,
          priceSnapshot: a.price.toFixed(2),
          billing: a.billing,
          featureKey: a.featureKey,
        });
        return r.id;
      });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ProblemException('duplicate');
      throw e;
    }
    this.entitlements.invalidate(t.id);
    return (await this.addOns(id)).find((x) => x.id === encodeId('subscriptionAddOn', rowId))!;
  }

  /** ยกเลิก add-on (owner + billing) — สิ้นสุดทันที (สิทธิ์ที่ได้จาก add-on หลุดทันที) · ไม่ลบแถว */
  @Post(':id/add-ons/:addOnRowId/end')
  @HttpCode(200)
  @PlatformAuth('SUPER_ADMIN', 'BILLING')
  @ApiHeader(TENANT_IF_MATCH)
  @ApiOkResponse({ type: SubscriptionAddOnDto })
  async endAddOn(
    @Param('id') id: string,
    @Param('addOnRowId') rowId: string,
    @Body() body: TenantAddOnReasonDto,
    @Req() req: Request,
  ): Promise<SubscriptionAddOnDto> {
    const db = this.prisma.platform;
    const t = await this.tenant(id);
    const rid = tryDecodeId('subscriptionAddOn', rowId);
    const r = rid
      ? await db.subscriptionAddOn.findFirst({
          where: { id: rid, tenantId: t.id },
          include: { addOn: true },
        })
      : null;
    if (!r) throw new ProblemException('not_found');
    const now = this.clock.now();
    if (r.endAt && r.endAt <= now) throw new ProblemException('invalid_state_transition');
    const staff = requestContext.require().platformUser!.id;
    await db.$transaction(async (tx) => {
      // ครั้งเดียว: ยกเลิกได้เฉพาะในเดือนที่ซื้อที่ยังไม่ปิดยอด (แก้ใส่ผิด — ไม่คิดเงิน) · หลังจากนั้นเรียกเก็บแล้ว = 409
      if (r.billing === 'one_time' && r.period < (await this.firstOpenPeriod(tx, t.id)))
        throw new ProblemException('invalid_state_transition');
      await bumpTenantVersion(tx, t.id, tenantIfMatch(req));
      const n = await tx.subscriptionAddOn.updateMany({
        where: { id: r.id, endAt: null },
        data: { endAt: now, endedBy: staff, endReason: body.reason },
      });
      if (n.count !== 1) throw new ProblemException('invalid_state_transition');
      await this.audit(tx, t.id, 'platform.addon_ended', body.reason, {
        addOn: r.addOn.code,
        quantity: r.quantity,
      });
    });
    this.entitlements.invalidate(t.id);
    return (await this.addOns(id)).find((x) => x.id === encodeId('subscriptionAddOn', r.id))!;
  }

  @Get(':id/coupons')
  @PlatformAuth()
  @ApiOperation({ summary: 'คูปองของลูกค้า (ทุกสถานะ ใหม่ก่อน)' })
  @ApiOkResponse({ type: [SubscriptionCouponDto] })
  async coupons(@Param('id') id: string): Promise<SubscriptionCouponDto[]> {
    const t = await this.tenant(id);
    const rows = await this.prisma.platform.subscriptionCoupon.findMany({
      where: { tenantId: t.id },
      include: { coupon: { select: { code: true } } },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
    return this.couponDtos(rows);
  }

  /**
   * ใช้คูปองกับลูกค้า (owner + billing) — owner มีผลทันที · billing: percent ≤ 20% มีผลทันที, เกิน 20% หรือ amount → pending รอ owner
   * [DECISION — lead 29 พ.ย. 2569, ย้อนได้] คูปองจำนวนเงินเทียบร้อยละไม่ได้ล่วงหน้า (ยอดขึ้นกับรถ active) → ให้ owner อนุมัติเสมอเมื่อ billing ใช้
   */
  @Post(':id/coupons')
  @PlatformAuth('SUPER_ADMIN', 'BILLING')
  @ApiHeader(TENANT_IF_MATCH)
  @ApiCreatedResponse({ type: SubscriptionCouponDto })
  async applyCoupon(
    @Param('id') id: string,
    @Body() body: ApplyCouponDto,
    @Req() req: Request,
  ): Promise<SubscriptionCouponDto> {
    const db = this.prisma.platform;
    const t = await this.tenant(id);
    if (t.status === 'CANCELLED') throw new ProblemException('invalid_state_transition');
    const sub = await db.subscription.findUnique({ where: { tenantId: t.id } });
    if (!sub) throw new ProblemException('invalid_state_transition');
    if (sub.billingCycle === 'annual')
      throw fieldError('code', 'annual_cycle', 'coupons apply to monthly billing only');
    const c = await db.coupon.findUnique({ where: { code: body.code } });
    const now = this.clock.now();
    this.assertUsable(c, t, now);
    const ctx = requestContext.require().platformUser!;
    const needsOwner =
      ctx.role !== 'SUPER_ADMIN' && (c!.kind === 'amount' || c!.value.gt(COUPON_SALES_MAX_PCT));
    let rowId: string;
    try {
      rowId = await db.$transaction(async (tx) => {
        await bumpTenantVersion(tx, t.id, tenantIfMatch(req));
        const from = await this.firstOpenPeriod(tx, t.id);
        await this.closeFinished(tx, sub.id, from);
        if (needsOwner) {
          const r = await tx.subscriptionCoupon.create({
            data: {
              tenantId: t.id,
              subscriptionId: sub.id,
              couponId: c!.id,
              kind: c!.kind,
              value: c!.value,
              cycles: c!.cycles,
              status: 'pending',
              reason: body.reason,
              requestedBy: ctx.id,
            },
          });
          // คำขอเป็นข้อมูลภายใน (ลูกค้ายังไม่ถูกเปลี่ยนอะไร) → platform_audit_log
          await platformAudit(tx, {
            action: 'platform.coupon_requested',
            entityType: 'tenant',
            entityId: encodeId('tenant', t.id),
            reason: body.reason,
            after: { requestId: encodeId('subscriptionCoupon', r.id), code: c!.code },
          });
          return r.id;
        }
        await this.consume(tx, c!, now);
        const r = await tx.subscriptionCoupon.create({
          data: {
            tenantId: t.id,
            subscriptionId: sub.id,
            couponId: c!.id,
            kind: c!.kind,
            value: c!.value,
            cycles: c!.cycles,
            fromPeriod: from,
            toPeriod: addMonths(from, c!.cycles - 1),
            status: 'active',
            reason: body.reason,
            requestedBy: ctx.id,
          },
        });
        await this.applied(tx, t.id, r, c!.code, body.reason);
        return r.id;
      });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ProblemException('duplicate');
      throw e;
    }
    return this.couponDto(rowId);
  }

  /** owner อนุมัติคูปองที่รอ → มีผลจากเดือนแรกที่ยังไม่ปิดยอด (ณ ตอนอนุมัติ) · ผู้ขออนุมัติของตัวเองไม่ได้ · ตัดสินแล้ว = 409 */
  @Post(':id/coupons/:couponRowId/approve')
  @HttpCode(200)
  @PlatformAuth('SUPER_ADMIN')
  @ApiHeader(TENANT_IF_MATCH)
  @ApiOkResponse({ type: SubscriptionCouponDto })
  async approveCoupon(
    @Param('id') id: string,
    @Param('couponRowId') rowId: string,
    @Body() body: CouponDecisionDto,
    @Req() req: Request,
  ): Promise<SubscriptionCouponDto> {
    const db = this.prisma.platform;
    const t = await this.tenant(id);
    const r = await this.row(t.id, rowId);
    if (r.status !== 'pending') throw new ProblemException('invalid_state_transition');
    const staff = requestContext.require().platformUser!.id;
    if (staff === r.requestedBy)
      throw new ProblemException('forbidden', 'cannot approve own request');
    // ตรวจซ้ำ ณ ตอนอนุมัติ (สถานะลูกค้า/รอบบิลอาจเปลี่ยนระหว่างรอ) — ล้มแล้วไม่นับการใช้ (ธุรกรรมยกเลิกทั้งหมด)
    if (t.status === 'CANCELLED') throw new ProblemException('invalid_state_transition');
    const sub = await db.subscription.findUnique({ where: { tenantId: t.id } });
    if (!sub || sub.id !== r.subscriptionId) throw new ProblemException('invalid_state_transition');
    if (sub.billingCycle === 'annual')
      throw fieldError('code', 'annual_cycle', 'coupons apply to monthly billing only');
    const c = await db.coupon.findUniqueOrThrow({ where: { id: r.couponId } });
    const now = this.clock.now();
    this.assertUsable(c, t, now);
    await db.$transaction(async (tx) => {
      await bumpTenantVersion(tx, t.id, tenantIfMatch(req));
      const from = await this.firstOpenPeriod(tx, t.id);
      await this.closeFinished(tx, r.subscriptionId, from);
      // ยังมีคูปองอื่นที่มีผลอยู่ (เช่น owner ใส่ระหว่างรอ) → 409
      const other = await tx.subscriptionCoupon.findFirst({
        where: { subscriptionId: r.subscriptionId, status: 'active' },
      });
      if (other) throw new ProblemException('duplicate');
      await this.consume(tx, c, now);
      const n = await tx.subscriptionCoupon.updateMany({
        where: { id: r.id, status: 'pending' },
        data: {
          status: 'active',
          fromPeriod: from,
          toPeriod: addMonths(from, r.cycles - 1),
          decidedBy: staff,
          decidedAt: now,
          decisionReason: body.reason,
        },
      });
      if (n.count !== 1) throw new ProblemException('invalid_state_transition');
      const done = await tx.subscriptionCoupon.findUniqueOrThrow({ where: { id: r.id } });
      await this.applied(tx, t.id, done, c.code, r.reason);
      await platformAudit(tx, {
        action: 'platform.coupon_approved',
        entityType: 'tenant',
        entityId: encodeId('tenant', t.id),
        reason: body.reason,
        after: { requestId: encodeId('subscriptionCoupon', r.id), code: c.code },
      });
    });
    return this.couponDto(r.id);
  }

  /** owner ปฏิเสธคูปองที่รอ (เหตุผล ≥ 10) — ส่วนลดของลูกค้าไม่เปลี่ยน */
  @Post(':id/coupons/:couponRowId/reject')
  @HttpCode(200)
  @PlatformAuth('SUPER_ADMIN')
  @ApiHeader(TENANT_IF_MATCH)
  @ApiOkResponse({ type: SubscriptionCouponDto })
  async rejectCoupon(
    @Param('id') id: string,
    @Param('couponRowId') rowId: string,
    @Body() body: CouponDecisionDto,
    @Req() req: Request,
  ): Promise<SubscriptionCouponDto> {
    const t = await this.tenant(id);
    const r = await this.row(t.id, rowId);
    if (r.status !== 'pending') throw new ProblemException('invalid_state_transition');
    const staff = requestContext.require().platformUser!.id;
    await this.prisma.platform.$transaction(async (tx) => {
      await bumpTenantVersion(tx, t.id, tenantIfMatch(req));
      const n = await tx.subscriptionCoupon.updateMany({
        where: { id: r.id, status: 'pending' },
        data: {
          status: 'rejected',
          decidedBy: staff,
          decidedAt: this.clock.now(),
          decisionReason: body.reason,
        },
      });
      if (n.count !== 1) throw new ProblemException('invalid_state_transition');
      await platformAudit(tx, {
        action: 'platform.coupon_rejected',
        entityType: 'tenant',
        entityId: encodeId('tenant', t.id),
        reason: body.reason,
        after: { requestId: encodeId('subscriptionCoupon', r.id) },
      });
    });
    return this.couponDto(r.id);
  }

  /** ผู้ขอถอนคำขอคูปองที่ยังรออนุมัติของตัวเอง (เหตุผล ≥ 10 + platform_audit_log) — owner ใช้ "ปฏิเสธ" แทน */
  @Post(':id/coupons/:couponRowId/withdraw')
  @HttpCode(200)
  @PlatformAuth('SUPER_ADMIN', 'BILLING')
  @ApiHeader(TENANT_IF_MATCH)
  @ApiOkResponse({ type: SubscriptionCouponDto })
  async withdrawCoupon(
    @Param('id') id: string,
    @Param('couponRowId') rowId: string,
    @Body() body: CouponDecisionDto,
    @Req() req: Request,
  ): Promise<SubscriptionCouponDto> {
    const t = await this.tenant(id);
    const r = await this.row(t.id, rowId);
    if (r.status !== 'pending') throw new ProblemException('invalid_state_transition');
    const staff = requestContext.require().platformUser!.id;
    if (staff !== r.requestedBy)
      throw new ProblemException('forbidden', 'only the requester can withdraw');
    await this.prisma.platform.$transaction(async (tx) => {
      await bumpTenantVersion(tx, t.id, tenantIfMatch(req));
      const n = await tx.subscriptionCoupon.updateMany({
        where: { id: r.id, status: 'pending' },
        data: {
          status: 'withdrawn',
          decidedBy: staff,
          decidedAt: this.clock.now(),
          decisionReason: body.reason,
        },
      });
      if (n.count !== 1) throw new ProblemException('invalid_state_transition');
      await platformAudit(tx, {
        action: 'platform.coupon_withdrawn',
        entityType: 'tenant',
        entityId: encodeId('tenant', t.id),
        reason: body.reason,
        after: { requestId: encodeId('subscriptionCoupon', r.id) },
      });
    });
    return this.couponDto(r.id);
  }

  /**
   * owner ยกเลิกคูปองที่มีผลอยู่ — เดือนที่ปิดยอดแล้วคงส่วนลดเดิม (ended: toPeriod = ก่อนเดือนแรกที่ยังไม่ปิดยอด) ·
   * ยังไม่เริ่ม = cancelled + คืนจำนวนครั้งที่ใช้ของคูปอง
   */
  @Post(':id/coupons/:couponRowId/cancel')
  @HttpCode(200)
  @PlatformAuth('SUPER_ADMIN')
  @ApiHeader(TENANT_IF_MATCH)
  @ApiOkResponse({ type: SubscriptionCouponDto })
  async cancelCoupon(
    @Param('id') id: string,
    @Param('couponRowId') rowId: string,
    @Body() body: CouponDecisionDto,
    @Req() req: Request,
  ): Promise<SubscriptionCouponDto> {
    const t = await this.tenant(id);
    const r = await this.row(t.id, rowId);
    if (r.status !== 'active') throw new ProblemException('invalid_state_transition');
    const staff = requestContext.require().platformUser!.id;
    const now = this.clock.now();
    await this.prisma.platform.$transaction(async (tx) => {
      await bumpTenantVersion(tx, t.id, tenantIfMatch(req));
      const from = await this.firstOpenPeriod(tx, t.id);
      // มีผลครบรอบแล้ว → ปิดเป็น ended (ไม่ตัดอะไรเพิ่ม)
      // มีผลครบรอบแล้ว → ปิดเป็น ended (ไม่ตัดเดือนใด) แต่จดผู้ยกเลิก/เหตุผล + audit เหมือนการยกเลิกปกติ
      if (r.toPeriod! < from) {
        await this.closeFinished(tx, r.subscriptionId, from);
        await tx.subscriptionCoupon.updateMany({
          where: { id: r.id, endReason: null },
          data: { endedAt: now, endedBy: staff, endReason: body.reason },
        });
        await this.audit(tx, t.id, 'platform.coupon_cancelled', body.reason, {
          couponId: encodeId('coupon', r.couponId),
          fromPeriod: r.fromPeriod,
          toPeriod: r.toPeriod,
          finished: true,
        });
        return;
      }
      const started = r.fromPeriod! < from;
      const n = await tx.subscriptionCoupon.updateMany({
        where: { id: r.id, status: 'active' },
        data: {
          status: started ? 'ended' : 'cancelled',
          ...(started ? { toPeriod: addMonths(from, -1) } : {}),
          endedAt: now,
          endedBy: staff,
          endReason: body.reason,
        },
      });
      if (n.count !== 1) throw new ProblemException('invalid_state_transition');
      if (!started)
        await tx.coupon.updateMany({
          where: { id: r.couponId, usedCount: { gt: 0 } },
          data: { usedCount: { decrement: 1 } },
        });
      await this.audit(tx, t.id, 'platform.coupon_cancelled', body.reason, {
        couponId: encodeId('coupon', r.couponId),
        fromPeriod: r.fromPeriod,
        toPeriod: started ? addMonths(from, -1) : r.toPeriod,
      });
    });
    return this.couponDto(r.id);
  }

  /** คูปองใช้ได้: มีอยู่ · ไม่ถูกยกเลิก · ยังไม่หมดอายุ · ยังไม่ใช้ครบ · อยู่ในแพ็กเกจของลูกค้า */
  private assertUsable(c: Coupon | null, t: Tenant, now: Date) {
    if (!c) throw fieldError('code', 'coupon_invalid', 'unknown coupon');
    const st = couponState(c, now);
    if (st === 'disabled') throw fieldError('code', 'coupon_invalid', 'coupon disabled');
    if (st === 'expired') throw fieldError('code', 'coupon_expired', 'coupon expired');
    if (st === 'exhausted') throw fieldError('code', 'coupon_exhausted', 'coupon fully used');
    if (c.planCodes.length && !c.planCodes.includes(t.planCode))
      throw fieldError('code', 'coupon_not_in_plan', 'coupon not available on this plan');
  }

  /** นับการใช้ 1 ครั้ง แบบมีเงื่อนไขในคำสั่งเดียว (สองคนใช้ใบสุดท้ายพร้อมกัน → คนที่สองได้ 422) */
  private async consume(tx: Prisma.TransactionClient, c: Coupon, now: Date) {
    const n = await tx.$executeRaw`
      UPDATE coupon SET used_count = used_count + 1, updated_at = ${now}
       WHERE id = ${c.id}::uuid AND status = 'active'
         AND (max_uses IS NULL OR used_count < max_uses)
         AND (expires_at IS NULL OR expires_at > ${now})`;
    if (n !== 1) throw fieldError('code', 'coupon_exhausted', 'coupon no longer available');
  }

  /** คูปองที่มีผลครบแล้ว (toPeriod ก่อนเดือนแรกที่ยังไม่ปิดยอด) → ended — ให้ใส่ใบใหม่ได้ (PLT-111 1 ใบที่มีผลอยู่) */
  private async closeFinished(tx: Prisma.TransactionClient, subscriptionId: string, from: string) {
    await tx.subscriptionCoupon.updateMany({
      where: { subscriptionId, status: 'active', toPeriod: { lt: from } },
      data: { status: 'ended' },
    });
  }

  /** เดือนแรกที่ยังไม่ปิดยอด (เดือนนี้ตามเวลาไทย · ปิดยอดแล้ว = เดือนถัดไป — แบบส่วนลด P1-ST4-T02) */
  private async firstOpenPeriod(
    tx: Pick<Prisma.TransactionClient, 'usageRecord'>,
    tenantId: string,
  ) {
    const cur = bangkokPeriod(this.clock.now());
    const closed = await tx.usageRecord.findFirst({
      where: { tenantId, metric: ACTIVE_VEHICLES_METRIC, period: cur, status: { not: 'open' } },
    });
    return closed ? addMonths(cur, 1) : cur;
  }

  /** `coupon.applied` (spec/01 §10.5 Event) ลง audit_log ของบริษัท — ลูกค้าเห็นได้ */
  private applied(
    tx: Prisma.TransactionClient,
    tenantId: string,
    r: SubscriptionCoupon,
    code: string,
    reason: string,
  ) {
    return this.audit(tx, tenantId, 'coupon.applied', reason, {
      code,
      kind: r.kind,
      value: r.value.toFixed(2),
      cycles: r.cycles,
      fromPeriod: r.fromPeriod,
      toPeriod: r.toPeriod,
    });
  }

  private async row(tenantId: string, rowId: string) {
    const rid = tryDecodeId('subscriptionCoupon', rowId);
    const r = rid
      ? await this.prisma.platform.subscriptionCoupon.findFirst({ where: { id: rid, tenantId } })
      : null;
    if (!r) throw new ProblemException('not_found');
    return r;
  }

  private async couponDto(id: string): Promise<SubscriptionCouponDto> {
    const r = await this.prisma.platform.subscriptionCoupon.findUniqueOrThrow({
      where: { id },
      include: { coupon: { select: { code: true } } },
    });
    return (await this.couponDtos([r]))[0]!;
  }

  private async couponDtos(
    rows: (SubscriptionCoupon & { coupon: { code: string } })[],
  ): Promise<SubscriptionCouponDto[]> {
    const names = await this.names(
      rows.flatMap((r) => [r.requestedBy, ...(r.decidedBy ? [r.decidedBy] : [])]),
    );
    return rows.map((r) => ({
      id: encodeId('subscriptionCoupon', r.id),
      couponId: encodeId('coupon', r.couponId),
      code: r.coupon.code,
      kind: r.kind,
      value: r.value.toFixed(2),
      cycles: r.cycles,
      fromPeriod: r.fromPeriod,
      toPeriod: r.toPeriod,
      status: r.status,
      reason: r.reason,
      requestedBy: names.get(r.requestedBy) ?? null,
      decidedBy: r.decidedBy ? (names.get(r.decidedBy) ?? null) : null,
      decidedAt: r.decidedAt?.toISOString() ?? null,
      decisionReason: r.decisionReason,
      endReason: r.endReason,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  private async names(ids: string[]): Promise<Map<string, Staff>> {
    const rows = await this.prisma.platform.platformUser.findMany({
      where: { id: { in: [...new Set(ids)] } },
      select: { id: true, name: true },
    });
    return new Map(rows.map((u) => [u.id, { id: encodeId('platformUser', u.id), name: u.name }]));
  }

  private async tenant(id: string): Promise<Tenant> {
    const t = await this.prisma.platform.tenant.findUnique({
      where: { id: decodeIdOr404('tenant', id) },
    });
    if (!t || t.mode !== 'live') throw new ProblemException('not_found');
    return t;
  }

  /** audit ลง audit_log ของบริษัท (ลูกค้าเห็นได้ — spec/01 §11.5) · actor = `platform:<id>` */
  private audit(
    tx: Prisma.TransactionClient,
    tenantId: string,
    action: string,
    reason: string,
    after: object,
  ) {
    const ctx = requestContext.require();
    return tx.auditLog.create({
      data: {
        tenantId,
        actorId: `platform:${ctx.platformUser!.id}`,
        action,
        entityType: 'tenant',
        entityId: tenantId,
        after: after as Prisma.InputJsonValue,
        reason,
        requestId: ctx.requestId,
        ip: ctx.ip ?? null,
      },
    });
  }
}
