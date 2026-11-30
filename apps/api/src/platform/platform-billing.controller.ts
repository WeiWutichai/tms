import { Controller, Get, Query, Res, StreamableFile } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import {
  decimalFromSatang,
  estimateMonthlyBill,
  mulRateHalfUp,
  satangFromDecimal,
  sumSatang,
  type VolumeTier,
} from '@tms/domain';
import { IsOptional, IsString, Matches } from 'class-validator';
import type { Response } from 'express';
import { Clock } from '../common/clock';
import { PlatformAuth, RateLimitClass } from '../common/decorators';
import { encodeId } from '../common/ids';
import { PrismaService } from '../db/prisma.service';
import { addOnChargesFor, couponDiscount, couponsFor } from '../modules/entitlements/add-ons';
import { billableDriversFor } from '../modules/usage/active-drivers';
import { csvCell } from '../modules/master/export';
import type { Month } from '../modules/depreciation/depreciation-policy';
import {
  ACTIVE_VEHICLES_METRIC,
  bangkokPeriod,
  periodRange,
} from '../modules/usage/active-vehicles';
import { platformAudit } from './platform-audit';
import { readPlatformSetting } from './platform-settings.service';

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export class BillingEstimateQuery {
  @ApiPropertyOptional({
    example: '2026-11',
    description: 'เดือนปฏิทินเวลาไทย YYYY-MM (ไม่ส่ง = เดือนนี้)',
  })
  @IsOptional()
  @IsString()
  @Matches(PERIOD_RE)
  period?: string;
}

export class BillingEstimateRowDto {
  @ApiProperty({ example: 'ten_…' }) tenantId!: string;
  @ApiProperty({ example: 'บจก. ขนส่งตัวอย่าง' }) tenantName!: string;
  @ApiProperty({ enum: ['trialing', 'active', 'past_due', 'cancelled'] })
  subscriptionStatus!: string;
  @ApiProperty({ example: 'std' }) planCode!: string;
  @ApiProperty({ example: 'Growth' }) planName!: string;
  @ApiProperty({ example: 1, description: 'เลขเวอร์ชันราคาที่ subscription อยู่ (ณ ตอนส่งออก)' })
  planVersion!: number;
  @ApiProperty({ enum: ['monthly', 'annual'] }) billingCycle!: string;
  @ApiProperty({ type: Number, nullable: true }) committedVehicles!: number | null;
  @ApiProperty({
    enum: ['open', 'finalized', 'invoiced'],
    description: 'สถานะยอดรถ active ของเดือน',
  })
  usageStatus!: string;
  @ApiProperty({ example: 12 }) ownVehicles!: number;
  @ApiProperty({ example: 3 }) subcontractVehicles!: number;
  @ApiProperty({
    example: '1.00',
    description: '`usage.subconWeight` ที่ใช้ (ปิดยอดแล้ว = ค่า ณ ตอนปิดยอด)',
  })
  subconWeight!: string;
  @ApiProperty({
    example: '15.00',
    description: 'รถ active ที่คิดเงิน = รถบริษัท + รถร่วม × weight',
  })
  billableVehicles!: string;
  @ApiProperty({ type: String, nullable: true, example: '350.00' }) pricePerVehicleMonthly!:
    string | null;
  @ApiProperty({ type: String, nullable: true, example: '2500.00' }) minimumMonthly!: string | null;
  @ApiProperty() minimumApplied!: boolean;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'ค่ารถก่อนเทียบขั้นต่ำ (รายปี = ส่วนเกิน committed)',
  })
  vehicleCharge!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'รายปี: ค่ารายปีจ่ายล่วงหน้า (ไม่รวมในยอดของเดือน)',
  })
  annualPrepaid!: string | null;
  @ApiProperty({
    example: 5,
    description:
      'P2-ST2-T07 คนขับ active ที่คิดเงินของเดือน (add-on Driver app แบบนับตามการใช้จริง — ยอดเงินรวมอยู่ใน `addons`)',
  })
  activeDrivers!: number;
  @ApiProperty({ example: '0.00' }) addons!: string;
  @ApiProperty({ example: '0.00' }) discounts!: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'ยอดก่อน VAT · null = ตกลงราคา (ประมาณการไม่ได้)',
  })
  subtotal!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'ประมาณการ VAT 7% — ไม่ใช่เอกสารภาษี (R-03)',
  })
  vatEstimate!: string | null;
  @ApiProperty({ type: String, nullable: true }) totalEstimate!: string | null;
}

export class BillingEstimateListDto {
  @ApiProperty({ example: '2026-11' }) period!: string;
  @ApiProperty({ example: '42500.00', description: 'ผลรวมยอดก่อน VAT ของทุกแถวที่ประมาณการได้' })
  subtotal!: string;
  @ApiProperty({ type: [BillingEstimateRowDto] }) data!: BillingEstimateRowDto[];
}

/** หัวคอลัมน์ CSV (ข้อความไทย — ไฟล์ให้ฝ่ายการเงินออกบิลมือ) */
export const BILLING_USAGE_CSV_HEADER = [
  'รหัสลูกค้า',
  'ลูกค้า',
  'สถานะ',
  'แพ็กเกจ',
  'เวอร์ชันราคา',
  'รอบบิล',
  'รถตามสัญญา (รายปี)',
  'สถานะยอดรถ',
  'รถบริษัท',
  'รถร่วม',
  'น้ำหนักรถร่วม',
  'รถ active ที่คิดเงิน',
  'ราคา/คัน/เดือน',
  'ขั้นต่ำ/เดือน',
  'ใช้ขั้นต่ำ',
  'ค่ารถ',
  'ค่ารายปีจ่ายล่วงหน้า',
  'Add-on',
  'ส่วนลด',
  'ยอดก่อน VAT',
  // P2-ST2-T07 ต่อท้าย (ไม่เลื่อนคอลัมน์เดิมของไฟล์ที่ทีมการเงินใช้อยู่)
  'คนขับ active (Driver app)',
] as const;

const sumMoney = (xs: (string | null)[]) =>
  decimalFromSatang(sumSatang(xs.filter((x): x is string => x !== null).map(satangFromDecimal)));

/**
 * ประมาณการค่าบริการ + usage CSV ต่อเดือน (P1-ST3-T01; docs/02 §5 "export CSV ออกบิลมือ" · R-03)
 * - tenant live ที่ไม่ใช่ isInternal สถานะ active/past_due (+ cancelled ที่รอบจ่ายแล้วยังไม่จบ) · trial/sandbox ไม่อยู่ในไฟล์ · ราคาจากเวอร์ชันของ subscription · คำนวณด้วย @tms/domain
 * - รถ active นับจาก active_vehicle_usage (ไม่รวมแถวที่การเงินตัดออก) — ตรงกับยอดปิดของ usage_record
 * - add-on/ส่วนลด = 0 จนกว่าจะมีข้อมูล add-on/คูปองต่อ tenant (P1-ST4-T04) [DECISION — lead 2026-11-28, ย้อนได้ — spec/12 §3 แถว P1-ST3-T01 ข้อ 4]
 * - ดูได้เฉพาะ SUPER_ADMIN / BILLING (การเงิน — ต้นแบบ `can('fin')`) · ส่งออกลง platform_audit_log
 */
@ApiTags('platform-console')
@ApiBearerAuth()
@Controller('platform/billing')
export class PlatformBillingController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
  ) {}

  @Get('estimates')
  @PlatformAuth('SUPER_ADMIN', 'BILLING')
  @ApiOperation({ summary: 'ประมาณการค่าบริการของเดือน ทุกลูกค้า (ยอดก่อน VAT)' })
  @ApiOkResponse({ type: BillingEstimateListDto })
  async list(@Query() q: BillingEstimateQuery): Promise<BillingEstimateListDto> {
    const period = q.period ?? bangkokPeriod(this.clock.now());
    const data = await this.estimates(period);
    return { period, subtotal: sumMoney(data.map((r) => r.subtotal)), data };
  }

  @Get('usage-export')
  @PlatformAuth('SUPER_ADMIN', 'BILLING')
  @RateLimitClass('heavy')
  @ApiProduces('text/csv')
  @ApiOperation({ summary: 'ส่งออก usage CSV ของเดือน (ออกบิลมือ) — คอลัมน์เดียวกับประมาณการ' })
  @ApiOkResponse({ description: 'ไฟล์ .csv UTF-8 + BOM หนึ่งแถวต่อลูกค้า' })
  async export(
    @Query() q: BillingEstimateQuery,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const period = q.period ?? bangkokPeriod(this.clock.now());
    const rows = await this.estimates(period);
    await platformAudit(this.prisma.platform, {
      action: 'platform.billing_usage_exported',
      entityType: 'usage_record',
      after: { period, rows: rows.length, subtotal: sumMoney(rows.map((r) => r.subtotal)) },
    });
    const lines = [BILLING_USAGE_CSV_HEADER.map(csvCell).join(',')];
    for (const r of rows)
      lines.push(
        [
          r.tenantId,
          r.tenantName,
          r.subscriptionStatus,
          r.planName,
          r.planVersion,
          r.billingCycle,
          r.committedVehicles,
          r.usageStatus,
          r.ownVehicles,
          r.subcontractVehicles,
          r.subconWeight,
          r.billableVehicles,
          r.pricePerVehicleMonthly,
          r.minimumMonthly,
          r.minimumApplied ? 'Y' : 'N',
          r.vehicleCharge,
          r.annualPrepaid,
          r.addons,
          r.discounts,
          r.subtotal,
          r.activeDrivers,
        ]
          .map((v) => csvCell(v))
          .join(','),
      );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="tms-usage-${period}.csv"`);
    return new StreamableFile(Buffer.from('﻿' + lines.join('\r\n') + '\r\n', 'utf8'));
  }

  /**
   * ประมาณการของทุก tenant ที่คิดเงิน (live, ไม่ใช่ isInternal, มี subscription) เรียงตามชื่อ
   * `tenantId` = เฉพาะรายเดียว (MRR ใน drawer ลูกค้า — P1-ST4-T02)
   */
  estimates(period: string, tenantId?: string): Promise<BillingEstimateRowDto[]> {
    return billingEstimates(this.prisma.platform, period, tenantId);
  }
}

/** ประมาณการค่าบริการ (ดู `PlatformBillingController.estimates`) — ใช้ร่วมกับ drawer ลูกค้า (MRR — P1-ST4-T02) */
export async function billingEstimates(
  db: PrismaService['platform'],
  period: string,
  tenantId?: string,
): Promise<BillingEstimateRowDto[]> {
  const tenants = await db.tenant.findMany({
    where: {
      ...(tenantId ? { id: tenantId } : {}),
      mode: 'live',
      isInternal: false,
      // docs/02 §2 + D-43: ทดลองใช้ไม่คิดเงิน · spec/01 §10.1 คิดเฉพาะ active/past_due ·
      // cancelled นับเฉพาะเมื่อรอบที่จ่ายแล้วยังคร่อมเดือนนี้ (PLT-093 มีผลสิ้นรอบ)
      subscription: {
        OR: [
          { status: { in: ['active', 'past_due'] } },
          { status: 'cancelled', currentPeriodEnd: { gt: periodRange(period as Month).start } },
        ],
      },
    },
    include: { subscription: { include: { planVersion: { include: { plan: true } } } } },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
  });
  const counts = await db.$queryRaw<{ tenant_id: string; own: number; sub: number }[]>`
      SELECT tenant_id, count(*) FILTER (WHERE NOT subcontract)::int AS own,
             count(*) FILTER (WHERE subcontract)::int AS sub
        FROM active_vehicle_usage
       WHERE period = ${period} AND excluded_at IS NULL
       GROUP BY tenant_id`;
  const byTenant = new Map(counts.map((c) => [c.tenant_id, c]));
  const records = await db.usageRecord.findMany({
    where: { metric: ACTIVE_VEHICLES_METRIC, period },
    select: { tenantId: true, status: true, detail: true },
  });
  const recs = new Map(records.map((r) => [r.tenantId, r]));
  const liveWeight = await readPlatformSetting<string>(db, 'usage.subconWeight');
  // P1-ST4-T02 ส่วนลดที่ทีมงานให้ (tenant_discount) — ร้อยละของค่าบริการรายเดือน (baseCharge) ก่อน VAT ในเดือนที่อยู่ในช่วง
  const discounts = new Map(
    (
      await db.tenantDiscount.findMany({
        where: {
          tenantId: { in: tenants.map((t) => t.id) },
          cancelledAt: null,
          fromPeriod: { lte: period },
          toPeriod: { gte: period },
        },
        select: { tenantId: true, percent: true },
      })
    ).map((d) => [d.tenantId, d.percent.div(100).toFixed(4)]),
  );
  const ids = tenants.map((t) => t.id);
  const [charges, coupons, drivers] = await Promise.all([
    addOnChargesFor(db, ids, period),
    couponsFor(db, ids, period),
    billableDriversFor(db, ids, period),
  ]);
  return tenants.map((t) => {
    const s = t.subscription!;
    const v = s.planVersion;
    const rec = recs.get(t.id);
    const detailWeight = (rec?.detail as { subconWeight?: unknown } | undefined)?.subconWeight;
    const subconWeight =
      rec && rec.status !== 'open' && typeof detailWeight === 'string' ? detailWeight : liveWeight;
    const c = byTenant.get(t.id);
    const own = c?.own ?? 0;
    const sub = c?.sub ?? 0;
    const input: Parameters<typeof estimateMonthlyBill>[0] = {
      cycle: s.billingCycle === 'annual' ? 'annual' : 'monthly',
      pricePerVehicleMonthly: v.pricePerVehicleMonthly?.toFixed(2) ?? null,
      minimumMonthly: v.minimumMonthly?.toFixed(2) ?? null,
      annualDiscountPct: v.annualDiscountPct.toFixed(2),
      volumeTiers: (Array.isArray(v.volumeTiers) ? v.volumeTiers : []) as unknown as VolumeTier[],
      committedVehicles: s.committedVehicles,
      ownVehicles: own,
      subcontractVehicles: sub,
      subconWeight,
    };
    // P1-ST4-T04 add-on ที่ซื้อ (priceSnapshot × จำนวน) + คูปองที่มีผลในเดือน — คิดก่อน VAT (PLT-111)
    const addOnLines = charges.get(t.id) ?? [];
    let e = estimateMonthlyBill({ ...input, addons: addOnLines });
    const rate = discounts.get(t.id);
    const coupon = coupons.get(t.id);
    // [DECISION — lead 29 พ.ย. 2569, ย้อนได้] ส่วนลดของทีมงาน (tenant_discount) + คูปอง คิดจาก baseCharge แยกกัน (ไม่ทบต่อกัน)
    // แล้วรวมกันไม่เกิน baseCharge — ส่วนลดไม่กินค่า add-on (spec/12 §3 แถว P1-ST4-T04)
    if (e.baseCharge !== null && (rate || coupon)) {
      const base = satangFromDecimal(e.baseCharge);
      let off = 0n;
      if (rate) off += mulRateHalfUp(base, rate);
      if (coupon) off += satangFromDecimal(couponDiscount(coupon, e.baseCharge));
      if (off > base) off = base;
      if (off > 0n)
        e = estimateMonthlyBill({
          ...input,
          addons: addOnLines,
          discounts: [decimalFromSatang(off)],
        });
    }
    return {
      tenantId: encodeId('tenant', t.id),
      tenantName: t.name,
      subscriptionStatus: s.status,
      planCode: v.planCode,
      planName: v.plan.nameTh,
      planVersion: v.version,
      billingCycle: s.billingCycle,
      committedVehicles: s.committedVehicles,
      usageStatus: rec?.status ?? 'open',
      ownVehicles: own,
      subcontractVehicles: sub,
      subconWeight,
      billableVehicles: e.billableVehicles,
      pricePerVehicleMonthly: v.pricePerVehicleMonthly?.toFixed(2) ?? null,
      minimumMonthly: e.minimumMonthly,
      minimumApplied: e.minimumApplied,
      vehicleCharge: e.vehicleCharge,
      annualPrepaid: e.annualPrepaid,
      activeDrivers: drivers.get(t.id) ?? 0,
      addons: e.addons,
      discounts: e.discounts,
      subtotal: e.subtotal,
      vatEstimate: e.vatEstimate,
      totalEstimate: e.totalEstimate,
    };
  });
}
