import { Injectable, Logger } from '@nestjs/common';
import { Prisma, type PlatformKpiSnapshot } from '@prisma/client';
import { satangFromDecimal } from '@tms/domain';
import { Clock } from '../common/clock';
import { PrismaService } from '../db/prisma.service';
import { addMonths, type Month } from '../modules/depreciation/depreciation-policy';
import { bangkokPeriod } from '../modules/usage/active-vehicles';
import { addDays, bangkokToday } from '../modules/vehicle-documents/expiry';

/** ค่าในตาราง tenant_status → ค่าใน API (ตัวเล็ก) */
export const TENANT_STATUS_KEYS = [
  'pending_verification',
  'trialing',
  'active',
  'past_due',
  'read_only',
  'suspended',
  'cancelled',
] as const;

/** worker ตรวจทุก 10 นาที — สร้าง snapshot เมื่อชั่วโมงใหม่เริ่ม (PLT-100) */
export const KPI_SNAPSHOT_CHECK_EVERY_MS = 10 * 60 * 1000;
/** วันหลัง trialEndsAt ที่ยังนับว่า "เปลี่ยนเป็นจ่ายจริง" (spec/01 §10.1) */
export const CONVERSION_GRACE_DAYS = 14;

const HOUR_MS = 3600_000;
const DAY_MS = 86_400_000;
const BKK_MS = 7 * HOUR_MS;

export interface ConversionWindow {
  /** tenant ที่ trial จบในช่วง (ตัวหาร) */
  ended: number;
  /** ในนั้นมีการชำระ ≤ 14 วันหลัง trialEndsAt (ตัวตั้ง) */
  paid: number;
}

/** ตัวเลข KPI ทั้งชุดที่เก็บใน snapshot (เงิน = สตริงทศนิยม 2 ตำแหน่ง) */
export interface OverviewKpis {
  /** เดือนปฏิทินเวลาไทยของเวลาคำนวณ */
  period: Month;
  tenantsByStatus: Record<(typeof TENANT_STATUS_KEYS)[number], number>;
  tenantsTotal: number;
  mrr: string;
  mrrSeries: { period: Month; amount: string }[];
  /** % เปลี่ยนของแท่งล่าสุดเทียบแท่งก่อนหน้าในกราฟ (1 ตำแหน่ง) · แท่งก่อนหน้า = 0 → null */
  mrrChangePct: string | null;
  trialsEnding7d: number;
  conversion: { d30: ConversionWindow; d90: ConversionWindow };
  activeVehicles: number;
  overdue: { amount: string; tenants: number };
}

export interface OverviewTodo {
  /** trial หมดพรุ่งนี้ (วันที่ตามเวลาไทย) */
  trialsTomorrow: { id: string; name: string }[];
  /** เข้า read_only ภายใน 24 ชม. */
  readOnlyNew: { id: string; name: string }[];
  /** connector สถานะ ERROR */
  connectorsFailed: { count: number; tenants: string[] };
}

/** ต้นชั่วโมงของ `now` */
export const hourStart = (now: Date) => new Date(Math.floor(now.getTime() / HOUR_MS) * HOUR_MS);

/** แถวแรกของผลรวม (aggregate คืน 1 แถวเสมอ) */
const one = async <T>(p: Promise<T[]>): Promise<T> => (await p)[0]!;

const bkkDayStart = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - BKK_MS);

/** % เปลี่ยน (1 ตำแหน่ง ปัดครึ่งขึ้นจาก 0) จากยอดเงินสตริง — ไม่ใช้ float */
export function changePct(prev: string, cur: string): string | null {
  const p = satangFromDecimal(prev);
  if (p <= 0n) return null;
  const diff = (satangFromDecimal(cur) - p) * 1000n; // ×10 สำหรับทศนิยม 1 ตำแหน่ง × 100 สำหรับ %
  const neg = diff < 0n;
  const abs = neg ? -diff : diff;
  const q = (abs * 2n + p) / (p * 2n); // ปัดครึ่งขึ้น
  const s = `${q / 10n}.${q % 10n}`;
  return neg && q !== 0n ? `-${s}` : s;
}

/**
 * หน้า "ภาพรวม" ของ Platform Console (P1-ST4-T01 · spec/01 §10.1)
 *
 * นิยาม KPI (spec/01 §10.1 ข้อ 4 + DECISION ใน spec/12 §3):
 * - ลูกค้าตามสถานะ: tenant ทุกราย (live — sandbox ไม่นับ) ชุดเดียวกับตาราง "ลูกค้า" เพื่อคลิกกรองแล้วตัวเลขตรงกัน
 * - MRR: tenant `active`/`past_due` ไม่ใช่ isInternal — ใบแจ้งหนี้ค่าบริการ (platform_invoice ไม่ void) ของงวดล่าสุด ≤ เดือนนี้
 *   รวม `subtotal` (ก่อน VAT) · รอบรายปี (subscription.billingCycle = annual) ÷ 12
 * - กราฟ MRR 6 เดือน: 6 งวดจนถึงงวดล่าสุดที่มีใบ (≤ เดือนนี้ — ไม่มีใบเลย = เดือนก่อน) · ใบรายเดือนนับในงวดของใบ
 *   ใบรายปี ÷ 12 กระจาย 12 งวดนับจากงวดของใบ · ไม่กรองสถานะ tenant (เป็นประวัติ) · ไม่รวม isInternal
 * - ทดลองใกล้หมด 7 วัน: trialing + trialEndsAt ใน [ตอนนี้, +7 วัน] (ชุดเดียวกับตารางลูกค้า)
 * - อัตราเปลี่ยนเป็นจ่ายจริง N วัน: ตัวหาร = tenant (ไม่ใช่ isInternal) ที่ trialEndsAt อยู่ใน [ตอนนี้ − N วัน, ตอนนี้)
 *   ตัวตั้ง = ในนั้นที่มี "การชำระ" ≤ trialEndsAt + 14 วัน — เฟส 1 ยังไม่มี PlatformPayment (Opn/สลิปเป็น P1-ST3-T04/T05)
 *   จึงนับ: เปลี่ยนสถานะเป็น active (Console "เปิดใช้งาน (ชำระแล้ว)" / รับชำระใบ) หรือบันทึกรับชำระใบแจ้งหนี้ค่าบริการ
 * - รถ active รวม: Σ แถว active_vehicle_usage ที่ไม่ถูกตัดออกของเดือนนี้ (ไม่รวม isInternal — ไม่คิดเงิน)
 * - ค้างชำระรวม: Σ (total − paid_amount) ของใบ open/partially_paid ที่เลยวันครบกำหนด (ไม่รวม isInternal)
 */
@Injectable()
export class PlatformOverviewService {
  private readonly logger = new Logger(PlatformOverviewService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
  ) {}

  private get db() {
    return this.prisma.platform;
  }

  async compute(now: Date = this.clock.now()): Promise<OverviewKpis> {
    const db = this.db;
    const period = bangkokPeriod(now);
    const today = bangkokToday(now);

    const statusRows = await db.$queryRaw<{ status: string; n: number }[]>`
      SELECT status::text AS status, count(*)::int AS n FROM tenant WHERE mode = 'live' GROUP BY status`;
    const tenantsByStatus = Object.fromEntries(TENANT_STATUS_KEYS.map((k) => [k, 0])) as Record<
      (typeof TENANT_STATUS_KEYS)[number],
      number
    >;
    for (const r of statusRows) {
      const k = r.status.toLowerCase() as (typeof TENANT_STATUS_KEYS)[number];
      if (k in tenantsByStatus) tenantsByStatus[k] = r.n;
    }
    const tenantsTotal = statusRows.reduce((a, r) => a + r.n, 0);

    const { mrr } = await one(db.$queryRaw<{ mrr: string }[]>`
      WITH inv AS (
        SELECT i.tenant_id, i.period,
               CASE WHEN coalesce(s.billing_cycle, 'monthly') = 'annual' THEN round(i.subtotal / 12, 2) ELSE i.subtotal END AS amount
          FROM platform_invoice i
          JOIN tenant t ON t.id = i.tenant_id
          LEFT JOIN subscription s ON s.tenant_id = t.id
         WHERE i.status <> 'void' AND i.period <= ${period}
           AND t.mode = 'live' AND NOT t.is_internal AND t.status IN ('ACTIVE', 'PAST_DUE')
      ), latest AS (SELECT tenant_id, max(period) AS period FROM inv GROUP BY tenant_id)
      SELECT to_char(coalesce(sum(inv.amount), 0), 'FM999999999990.00') AS mrr
        FROM inv JOIN latest l ON l.tenant_id = inv.tenant_id AND l.period = inv.period`);

    const { last } = await one(db.$queryRaw<{ last: string | null }[]>`
      SELECT max(i.period) AS last FROM platform_invoice i JOIN tenant t ON t.id = i.tenant_id
       WHERE i.status <> 'void' AND i.period <= ${period} AND t.mode = 'live' AND NOT t.is_internal`);
    const end = (last as Month | null) ?? addMonths(period, -1);
    const months = Array.from({ length: 6 }, (_, i) => addMonths(end, i - 5));
    const series = await db.$queryRaw<{ period: string; amount: string }[]>`
      WITH inv AS (
        SELECT i.period, i.subtotal, coalesce(s.billing_cycle, 'monthly') = 'annual' AS annual
          FROM platform_invoice i
          JOIN tenant t ON t.id = i.tenant_id
          LEFT JOIN subscription s ON s.tenant_id = t.id
         WHERE i.status <> 'void' AND t.mode = 'live' AND NOT t.is_internal
      )
      SELECT m.period,
             to_char(coalesce(sum(CASE WHEN inv.annual THEN round(inv.subtotal / 12, 2) ELSE inv.subtotal END), 0),
                     'FM999999999990.00') AS amount
        FROM unnest(${months}::text[]) AS m(period)
        LEFT JOIN inv ON (
              (NOT inv.annual AND inv.period = m.period)
           OR (inv.annual AND inv.period <= m.period
               AND inv.period > to_char(to_date(m.period || '-01', 'YYYY-MM-DD') - interval '12 months', 'YYYY-MM')))
       GROUP BY m.period ORDER BY m.period`;
    const mrrSeries = series.map((r) => ({ period: r.period as Month, amount: r.amount }));

    const { n: trialsEnding7d } = await one(db.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM tenant t JOIN subscription s ON s.tenant_id = t.id
       WHERE t.mode = 'live' AND t.status = 'TRIALING'
         AND s.trial_ends_at >= ${now} AND s.trial_ends_at <= ${new Date(now.getTime() + 7 * DAY_MS)}`);

    const conversion = {
      d30: await this.conversion(now, 30),
      d90: await this.conversion(now, 90),
    };

    const { n: activeVehicles } = await one(db.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM active_vehicle_usage a JOIN tenant t ON t.id = a.tenant_id
       WHERE a.period = ${period} AND a.excluded_at IS NULL AND t.mode = 'live' AND NOT t.is_internal`);

    const [od] = await db.$queryRaw<{ amount: string; tenants: number }[]>`
      SELECT to_char(coalesce(sum(i.total - i.paid_amount), 0), 'FM999999999990.00') AS amount,
             count(DISTINCT i.tenant_id)::int AS tenants
        FROM platform_invoice i JOIN tenant t ON t.id = i.tenant_id
       WHERE i.status IN ('open', 'partially_paid') AND i.due_date < ${today}::date
         AND t.mode = 'live' AND NOT t.is_internal`;

    const prev = mrrSeries[4]!.amount;
    const cur = mrrSeries[5]!.amount;
    return {
      period,
      tenantsByStatus,
      tenantsTotal,
      mrr,
      mrrSeries,
      mrrChangePct: changePct(prev, cur),
      trialsEnding7d,
      conversion,
      activeVehicles,
      overdue: { amount: od!.amount, tenants: od!.tenants },
    };
  }

  private async conversion(now: Date, days: number): Promise<ConversionWindow> {
    const from = new Date(now.getTime() - days * DAY_MS);
    const grace = `${CONVERSION_GRACE_DAYS} days`;
    const [r] = await this.db.$queryRaw<ConversionWindow[]>`
      SELECT count(*)::int AS ended, count(*) FILTER (WHERE x.paid)::int AS paid FROM (
        SELECT (
             EXISTS (SELECT 1 FROM tenant_status_history h
                      WHERE h.tenant_id = t.id AND h.to_status = 'ACTIVE'
                        AND h.at <= s.trial_ends_at + ${grace}::interval)
          OR EXISTS (SELECT 1 FROM platform_invoice i
                      WHERE i.tenant_id = t.id AND i.status <> 'void' AND i.paid_at IS NOT NULL
                        AND i.paid_at <= s.trial_ends_at + ${grace}::interval)
          OR EXISTS (SELECT 1 FROM audit_log a
                      WHERE a.tenant_id = t.id AND a.action = 'platform.invoice_payment_recorded'
                        AND a.at <= s.trial_ends_at + ${grace}::interval)
        ) AS paid
          FROM tenant t JOIN subscription s ON s.tenant_id = t.id
         WHERE t.mode = 'live' AND NOT t.is_internal
           AND s.trial_ends_at >= ${from} AND s.trial_ends_at < ${now}
      ) x`;
    return r!;
  }

  /** รายการ "ต้องจัดการวันนี้" — อ่านสด (ไม่ใช่ KPI ตาม PLT-100 · ให้ตรงกับคิว/ตารางที่คลิกไป) */
  async todo(now: Date = this.clock.now()): Promise<OverviewTodo> {
    const db = this.db;
    const tomorrow = addDays(bangkokToday(now), 1);
    const trials = await db.tenant.findMany({
      where: {
        mode: 'live',
        status: 'TRIALING',
        subscription: {
          trialEndsAt: { gte: bkkDayStart(tomorrow), lt: bkkDayStart(addDays(tomorrow, 1)) },
        },
      },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
    const readOnly = await db.tenant.findMany({
      where: {
        mode: 'live',
        status: 'READ_ONLY',
        statusChangedAt: { gte: new Date(now.getTime() - DAY_MS) },
      },
      select: { id: true, name: true },
      orderBy: { statusChangedAt: 'desc' },
    });
    const failed = await db.connector.findMany({
      where: { status: 'ERROR' },
      select: { tenantId: true },
    });
    const ids = [...new Set(failed.map((c) => c.tenantId))];
    const names = ids.length
      ? await db.tenant.findMany({
          where: { id: { in: ids }, mode: 'live' },
          select: { id: true, name: true },
          orderBy: { name: 'asc' },
        })
      : [];
    const live = new Set(names.map((n) => n.id));
    return {
      trialsTomorrow: trials,
      readOnlyNew: readOnly,
      connectorsFailed: {
        count: failed.filter((c) => live.has(c.tenantId)).length,
        tenants: names.map((n) => n.name),
      },
    };
  }

  /** คำนวณ + บันทึก snapshot ของชั่วโมงนี้ (มีแล้ว = คืนแถวเดิม — หลาย process แข่งกันได้) */
  async snapshot(now: Date = this.clock.now()): Promise<PlatformKpiSnapshot> {
    const hour = hourStart(now);
    const data = await this.compute(now);
    await this.db.platformKpiSnapshot.createMany({
      data: [{ hour, computedAt: now, data: data as unknown as Prisma.InputJsonValue }],
      skipDuplicates: true,
    });
    return this.db.platformKpiSnapshot.findUniqueOrThrow({ where: { hour } });
  }

  latest(): Promise<PlatformKpiSnapshot | null> {
    return this.db.platformKpiSnapshot.findFirst({ orderBy: { hour: 'desc' } });
  }

  /** worker: ยังไม่มี snapshot ของชั่วโมงนี้ → สร้าง (ล้ม = log แล้วรอรอบถัดไป · หน้าจอแสดงแถวล่าสุด) */
  async scheduleDue(now: Date = this.clock.now()): Promise<PlatformKpiSnapshot | null> {
    const cur = await this.latest();
    if (cur && cur.hour.getTime() >= hourStart(now).getTime()) return null;
    return this.snapshot(now);
  }

  /**
   * สำหรับหน้าจอ: snapshot ล่าสุด · ยังไม่เคยมีเลย (ติดตั้งใหม่ / worker ยังไม่รัน) = คำนวณครั้งแรกทันที
   * คำนวณครั้งแรกล้ม → null (หน้าจอแสดงข้อผิดพลาด)
   */
  async forDisplay(now: Date = this.clock.now()): Promise<PlatformKpiSnapshot | null> {
    const cur = await this.latest();
    if (cur) return cur;
    try {
      return await this.snapshot(now);
    } catch (e) {
      this.logger.warn(`first KPI snapshot failed: ${String(e)}`);
      return null;
    }
  }
}
