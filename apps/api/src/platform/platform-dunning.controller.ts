import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsString, Length, Matches } from 'class-validator';
import { decimalFromSatang, satangFromDecimal } from '@tms/domain';
import { Clock } from '../common/clock';
import { PlatformAuth } from '../common/decorators';
import { encodeId, tryDecodeId } from '../common/ids';
import { ProblemException } from '../common/problem';
import { PrismaService } from '../db/prisma.service';
import type { Request, Response } from 'express';
import { DunningService } from '../modules/platform-invoices/dunning.service';
import type { DunningSettings } from '../modules/tenants/tenant-status';
import { platformIdempotent } from './platform-idempotency';
import { TenantLifecycleService } from '../modules/tenants/tenant-lifecycle.service';
import { TENANT_STATUS_ENUM_DOC, tenantStatusOut } from '../modules/tenants/tenant-status';
import { bangkokToday, daysBetween } from '../modules/vehicle-documents/expiry';

/** ขอบช่วงอายุหนี้ตามค่าตั้ง dunning (ค่าเริ่มต้น 0–7 / 8–21 / 22–60 / > 60 วัน) */
export function agingBounds(s: DunningSettings): [string, number, number | null][] {
  return [
    ['d1', 0, s.pastDueDays],
    ['d2', s.pastDueDays + 1, s.readOnlyUntilDay],
    ['d3', s.readOnlyUntilDay + 1, s.suspendUntilDay],
    ['d4', s.suspendUntilDay + 1, null],
  ];
}
/** ช่วงของใบที่เลยกำหนด `days` วัน (index ใน agingBounds) */
export const agingBucket = (bounds: [string, number, number | null][], days: number) =>
  bounds.findIndex(([, lo, hi]) => days >= lo && (hi === null || days <= hi));

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class SendDunningReminderDto {
  @ApiProperty({
    example: 'ten_…',
    description: 'ลูกค้า (tenant) ที่มีใบแจ้งหนี้ค่าบริการเลยกำหนด',
  })
  @IsString()
  @Matches(/^ten_[0-9a-f]{32}$/i)
  tenantId!: string;
  @ApiProperty({ example: 'โทรแล้วลูกค้าขอให้ส่งอีเมลเตือนอีกครั้ง', minLength: 10 })
  @Transform(trim)
  @IsString()
  @Length(10, 500)
  reason!: string;
}

export class DunningAgingBucketDto {
  @ApiProperty({ enum: ['d1', 'd2', 'd3', 'd4'] }) key!: string;
  @ApiProperty({ example: 0, description: 'วันที่เลยกำหนด ตั้งแต่ (รวม)' }) fromDay!: number;
  @ApiProperty({
    nullable: true,
    type: Number,
    example: 7,
    description: 'ถึง (รวม) · null = เกินกว่านั้น',
  })
  toDay!: number | null;
  @ApiProperty({ example: '7190.40' }) amount!: string;
  @ApiProperty({ description: 'จำนวนใบ' }) count!: number;
}

export class DunningAgingTenantDto {
  @ApiProperty({ example: 'ten_…' }) tenantId!: string;
  @ApiProperty() tenantName!: string;
  @ApiProperty({ enum: TENANT_STATUS_ENUM_DOC }) status!: string;
  @ApiProperty({ description: 'วันที่เลยกำหนดของใบที่ค้างนานสุด (นับจากวันครบกำหนด)' })
  daysOverdue!: number;
  @ApiProperty({ example: '7190.40', description: 'ยอดค้างรวมของใบที่เลยกำหนด' })
  outstanding!: string;
  @ApiProperty() invoiceCount!: number;
  @ApiProperty({ description: 'จำนวนครั้งที่เตือนแล้วในช่วงค้างชำระนี้ (ตามตาราง + ส่งเอง)' })
  remindersSent!: number;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) lastReminderAt!:
    string | null;
}

export class DunningAgingDto {
  @ApiProperty({ format: 'date', description: 'ณ วันที่ (เวลาไทย)' }) asOf!: string;
  @ApiProperty({
    type: [DunningAgingBucketDto],
    description: 'ช่วงอายุหนี้ตามค่าตั้ง dunning (ค่าเริ่มต้น 0–7 / 8–21 / 22–60 / > 60 วัน)',
  })
  buckets!: DunningAgingBucketDto[];
  @ApiProperty({ example: '7190.40', description: 'ยอดรวมทุกช่วง = ยอดค้างที่เลยกำหนดทั้งหมด' })
  total!: string;
  @ApiProperty({ type: [DunningAgingTenantDto] }) data!: DunningAgingTenantDto[];
}

export class DunningReminderResultDto {
  @ApiProperty({ example: 'ten_…' }) tenantId!: string;
  @ApiProperty({ description: 'จำนวนผู้รับ (ผู้มีสิทธิ์จัดการแพ็กเกจ)' }) recipients!: number;
  @ApiProperty({ format: 'date-time' }) sentAt!: string;
}

/**
 * Console การเงิน แท็บ "ค้างชำระ" (P1-ST3-T06 · spec/01 §10.6 aging + ปุ่มส่งเตือน · ต้นแบบ Console `fin` → `aging`)
 * - ดู: ทุก role ของ Console (spec/01 §10.6 sales ดู) · ส่งเตือน: owner + finance (ต้นแบบ `can('fin')`) + เหตุผล ≥ 10 ตัว + audit
 * - อายุหนี้นับจากวันครบกำหนดของแต่ละใบ (open / partially_paid ที่เลยกำหนด) · ช่วงตามค่าตั้ง dunning
 */
@ApiTags('platform-console')
@ApiBearerAuth()
@Controller('platform/dunning')
export class PlatformDunningController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly dunning: DunningService,
    private readonly lifecycle: TenantLifecycleService,
    private readonly clock: Clock,
  ) {}

  @Get('aging')
  @PlatformAuth()
  @ApiOperation({ summary: 'ค้างชำระ (aging) ค่าบริการ — ยอดตามช่วงวัน + รายลูกค้า' })
  @ApiOkResponse({ type: DunningAgingDto })
  async aging(): Promise<DunningAgingDto> {
    const day = bangkokToday(this.clock.now());
    const s = await this.lifecycle.dunningSettings();
    const bounds = agingBounds(s);
    const rows = await this.prisma.platform.$queryRaw<
      {
        tenant_id: string;
        due: string;
        since: string;
        outstanding: Prisma.Decimal;
      }[]
    >`
      SELECT i.tenant_id::text AS tenant_id, to_char(i.due_date, 'YYYY-MM-DD') AS due,
             to_char(greatest(i.due_date, (i.created_at AT TIME ZONE 'Asia/Bangkok')::date), 'YYYY-MM-DD') AS since,
             (i.total - i.paid_amount) AS outstanding
        FROM platform_invoice i JOIN tenant t ON t.id = i.tenant_id
       WHERE i.status IN ('open', 'partially_paid') AND i.due_date < ${day}::date AND t.mode = 'live'`;
    const sums = bounds.map(() => ({ amount: 0n, count: 0 }));
    const byTenant = new Map<
      string,
      { days: number; amount: bigint; count: number; since: string }
    >();
    let total = 0n;
    for (const r of rows) {
      const days = daysBetween(r.due, day);
      const amt = satangFromDecimal(r.outstanding.toFixed(2));
      const i = agingBucket(bounds, days);
      sums[i]!.amount += amt;
      sums[i]!.count += 1;
      total += amt;
      const cur = byTenant.get(r.tenant_id);
      if (!cur) byTenant.set(r.tenant_id, { days, amount: amt, count: 1, since: r.since });
      else {
        cur.days = Math.max(cur.days, days);
        cur.amount += amt;
        cur.count += 1;
        if (r.since < cur.since) cur.since = r.since;
      }
    }
    const ids = [...byTenant.keys()];
    const tenants = new Map(
      (
        await this.prisma.platform.tenant.findMany({
          where: { id: { in: ids } },
          select: { id: true, name: true, status: true },
        })
      ).map((t) => [t.id, t]),
    );
    const reminders = ids.length
      ? await this.prisma.platform.dunningReminder.findMany({
          where: { tenantId: { in: ids } },
          select: { tenantId: true, since: true, sentAt: true },
        })
      : [];
    const data: DunningAgingTenantDto[] = ids.map((id) => {
      const x = byTenant.get(id)!;
      const t = tenants.get(id)!;
      // ช่วงค้างชำระปัจจุบัน = วัน 0 ของใบค้างที่เก่าสุด (การเตือนของช่วงที่ชำระไปแล้วไม่นับ)
      const mine = reminders.filter(
        (r) => r.tenantId === id && r.since.toISOString().slice(0, 10) === x.since,
      );
      const last = mine.reduce<Date | null>((a, r) => (!a || r.sentAt > a ? r.sentAt : a), null);
      return {
        tenantId: encodeId('tenant', id),
        tenantName: t.name,
        status: tenantStatusOut(t.status),
        daysOverdue: x.days,
        outstanding: decimalFromSatang(x.amount),
        invoiceCount: x.count,
        remindersSent: mine.length,
        lastReminderAt: last?.toISOString() ?? null,
      };
    });
    data.sort((a, b) => b.daysOverdue - a.daysOverdue || a.tenantName.localeCompare(b.tenantName));
    return {
      asOf: day,
      buckets: bounds.map(([key, fromDay, toDay], i) => ({
        key,
        fromDay,
        toDay,
        amount: decimalFromSatang(sums[i]!.amount),
        count: sums[i]!.count,
      })),
      total: decimalFromSatang(total),
      data,
    };
  }

  @Post('reminders')
  @HttpCode(200)
  @PlatformAuth('SUPER_ADMIN', 'BILLING')
  @ApiOperation({
    summary: 'ส่งเตือนค้างชำระ (อีเมล + ในแอป) ถึงผู้มีสิทธิ์จัดการแพ็กเกจของลูกค้า + เหตุผล',
  })
  @ApiOkResponse({ type: DunningReminderResultDto })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description:
      'กันกดส่งเตือนซ้ำ — key + body เดิมภายใน 24 ชม. = ผลเดิม (`Idempotent-Replayed: true`) ไม่ส่งซ้ำ',
  })
  async remind(
    @Body() body: SendDunningReminderDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DunningReminderResultDto> {
    const id = tryDecodeId('tenant', body.tenantId);
    if (!id) throw new ProblemException('not_found');
    const run = async () => {
      const r = await this.dunning.manualRemind(id, body.reason);
      return {
        tenantId: encodeId('tenant', r.tenantId),
        recipients: r.recipients,
        sentAt: r.sentAt.toISOString(),
      };
    };
    const key = req.header('idempotency-key');
    if (!key) return run();
    const t = await this.prisma.platform.tenant.findUnique({ where: { id }, select: { id: true } });
    if (!t) throw new ProblemException('not_found');
    return platformIdempotent(
      this.prisma.platform,
      { tenantId: t.id, key, path: req.baseUrl + req.path, body },
      res,
      run,
    );
  }
}
