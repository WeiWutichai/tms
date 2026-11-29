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
/** รูปแบบของ `platform_kpi_snapshot.data` — เปลี่ยนนิยาม/โครง = เพิ่มเลข (snapshot เก่าไม่ใช้ คำนวณสดแทน) */
export const KPI_SNAPSHOT_VERSION = 2;
/**
 * ลูกค้ารายเดือน: ใบล่าสุดต้องอยู่ในงวด m หรือ m−1 จึงนับใน MRR ของเดือน m (ใบเดือนนี้ยังไม่ออก = ใช้ใบเดือนก่อน)
 * เก่ากว่านั้น = ไม่มีรายได้ประจำแล้ว (ไม่ยกยอดค้างไว้ตลอดไป) [DECISION spec/12 §3]
 */
export const MRR_MONTHLY_STALE_MONTHS = 2;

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
  /** = KPI_SNAPSHOT_VERSION */
  v: number;
  /** เดือนปฏิทินเวลาไทยของเวลาคำนวณ */
  period: Month;
  tenantsByStatus: Record<(typeof TENANT_STATUS_KEYS)[number], number>;
  tenantsTotal: number;
  mrr: string;
  mrrSeries: { period: Month; amount: string }[];
  /** % เปลี่ยนของ MRR เดือนนี้เทียบ MRR เดือนก่อน (สูตรเดียวกัน ชุด tenant เดียวกัน · 1 ตำแหน่ง) · เดือนก่อน = 0 → null */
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

/** ช่วง trialEndsAt ของตัวกรอง "ทดลองใกล้หมด" — ใช้ร่วมกับตารางลูกค้า (`?trialEnds=`) ให้ตัวเลขตรงกัน */
export function trialEndsRange(kind: '7d' | 'tomorrow', now: Date): { gte: Date; lt: Date } {
  if (kind === '7d') return { gte: now, lt: new Date(now.getTime() + 7 * DAY_MS + 1) };
  const tomorrow = addDays(bangkokToday(now), 1);
  return { gte: bkkDayStart(tomorrow), lt: bkkDayStart(addDays(tomorrow, 1)) };
}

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
 * - MRR ของเดือน m (`mrrAt`): tenant `active`/`past_due` (สถานะปัจจุบัน) ไม่ใช่ isInternal — ใบแจ้งหนี้ค่าบริการไม่ void
 *   · รายเดือน: ใบของงวดล่าสุดใน [m−1, m] (ยกยอดเดือนก่อนเมื่อใบเดือนนี้ยังไม่ออก · เก่ากว่า = 0) รวม subtotal ก่อน VAT
 *   · รายปี: งวดที่ยอดสูงสุดในช่วงที่ยังคุ้มเดือน m (งวดใน [m−11, m]) ÷ 12 — ใบครั้งเดียว/ใบรายเดือนก่อนเปลี่ยนเป็นรายปี
 *     (ยอดน้อยกว่าใบรายปี) ไม่กลายเป็นฐาน
 *   · รอบบิลอ่านจาก `subscription.billingCycle` ปัจจุบัน (ใบไม่มีชนิด/รอบ — [OPEN spec/12 §3])
 * - การ์ด MRR = mrrAt(เดือนนี้) · % เปลี่ยน = เทียบ mrrAt(เดือนก่อน) · กราฟ 6 เดือน = mrrAt ของแต่ละเดือน (สูตร/ชุดเดียวกัน
 *   แท่งสุดท้าย = การ์ด) — tenant ที่เลิกแล้วไม่อยู่ในกราฟย้อนหลัง
 * - ทดลองใกล้หมด 7 วัน: trialing + trialEndsAt ใน [ตอนนี้, +7 วัน] (ชุดเดียวกับตารางลูกค้า)
 * - อัตราเปลี่ยนเป็นจ่ายจริง N วัน: ตัวหาร = tenant (ไม่ใช่ isInternal) ที่ trialEndsAt อยู่ใน [ตอนนี้ − N วัน, ตอนนี้ − 14 วัน]
 *   (ยังอยู่ในช่วงผ่อนผัน 14 วัน = ยังตัดสินไม่ได้ ไม่นับ) · การชำระต้องเกิดหลังเริ่ม trial รอบนั้น (TRIALING ล่าสุดก่อนหมด / วันสร้าง tenant)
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

    const months = Array.from({ length: 6 }, (_, i) => addMonths(period, i - 5));
    const mrrSeries = await this.mrrAt(months);
    const mrr = mrrSeries[5]!.amount; // แท่งสุดท้าย = การ์ด MRR

    const trialsEnding7d = await db.tenant.count({
      where: {
        mode: 'live',
        status: 'TRIALING',
        subscription: { trialEndsAt: trialEndsRange('7d', now) },
      },
    });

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

    return {
      v: KPI_SNAPSHOT_VERSION,
      period,
      tenantsByStatus,
      tenantsTotal,
      mrr,
      mrrSeries,
      mrrChangePct: changePct(mrrSeries[4]!.amount, mrr),
      trialsEnding7d,
      conversion,
      activeVehicles,
      overdue: { amount: od!.amount, tenants: od!.tenants },
    };
  }

  /** MRR ก่อน VAT ของแต่ละเดือน (นิยามในหัวคลาส) */
  async mrrAt(months: Month[]): Promise<{ period: Month; amount: string }[]> {
    const rows = await this.db.$queryRaw<{ period: string; amount: string }[]>`
      WITH m AS (
        SELECT period,
               to_char(to_date(period || '-01', 'YYYY-MM-DD') - interval '11 months', 'YYYY-MM') AS from_annual,
               to_char(to_date(period || '-01', 'YYYY-MM-DD') - ${`${MRR_MONTHLY_STALE_MONTHS - 1} months`}::interval, 'YYYY-MM') AS from_monthly
          FROM unnest(${months}::text[]) AS period
      ), ten AS (
        SELECT t.id, coalesce(s.billing_cycle, 'monthly') = 'annual' AS annual
          FROM tenant t LEFT JOIN subscription s ON s.tenant_id = t.id
         WHERE t.mode = 'live' AND NOT t.is_internal AND t.status IN ('ACTIVE', 'PAST_DUE')
      ), inv AS (
        SELECT i.tenant_id, i.period, sum(i.subtotal) AS amount
          FROM platform_invoice i WHERE i.status <> 'void' GROUP BY i.tenant_id, i.period
      ), pick AS (
        SELECT m.period AS month, ten.annual, (
                 SELECT inv.amount FROM inv
                  WHERE inv.tenant_id = ten.id AND inv.period <= m.period
                    AND inv.period >= CASE WHEN ten.annual THEN m.from_annual ELSE m.from_monthly END
                  ORDER BY CASE WHEN ten.annual THEN inv.amount END DESC NULLS LAST, inv.period DESC
                  LIMIT 1) AS amount
          FROM m CROSS JOIN ten
      )
      SELECT m.period,
             to_char(coalesce(sum(CASE WHEN pick.annual THEN round(pick.amount / 12, 2) ELSE pick.amount END), 0),
                     'FM999999999990.00') AS amount
        FROM m LEFT JOIN pick ON pick.month = m.period
       GROUP BY m.period ORDER BY m.period`;
    return rows.map((r) => ({ period: r.period as Month, amount: r.amount }));
  }

  private async conversion(now: Date, days: number): Promise<ConversionWindow> {
    const from = new Date(now.getTime() - days * DAY_MS);
    const decided = new Date(now.getTime() - CONVERSION_GRACE_DAYS * DAY_MS);
    const grace = `${CONVERSION_GRACE_DAYS} days`;
    const [r] = await this.db.$queryRaw<ConversionWindow[]>`
      SELECT count(*)::int AS ended, count(*) FILTER (WHERE x.paid)::int AS paid FROM (
        SELECT (
             EXISTS (SELECT 1 FROM tenant_status_history h
                      WHERE h.tenant_id = b.id AND h.to_status = 'ACTIVE'
                        AND h.at >= b.trial_start AND h.at <= b.deadline)
          OR EXISTS (SELECT 1 FROM platform_invoice i
                      WHERE i.tenant_id = b.id AND i.status <> 'void' AND i.paid_at IS NOT NULL
                        AND i.paid_at >= b.trial_start AND i.paid_at <= b.deadline)
          OR EXISTS (SELECT 1 FROM audit_log a
                       JOIN platform_invoice i ON i.id::text = a.entity_id AND i.status <> 'void'
                      WHERE a.tenant_id = b.id AND a.action = 'platform.invoice_payment_recorded'
                        AND a.at >= b.trial_start AND a.at <= b.deadline)
        ) AS paid
          FROM (
            SELECT t.id, s.trial_ends_at + ${grace}::interval AS deadline,
                   coalesce((SELECT max(h.at) FROM tenant_status_history h
                              WHERE h.tenant_id = t.id AND h.to_status = 'TRIALING' AND h.at <= s.trial_ends_at),
                            t.created_at) AS trial_start
              FROM tenant t JOIN subscription s ON s.tenant_id = t.id
             WHERE t.mode = 'live' AND NOT t.is_internal
               AND s.trial_ends_at >= ${from} AND s.trial_ends_at <= ${decided}
          ) b
      ) x`;
    return r!;
  }

  /** รายการ "ต้องจัดการวันนี้" — อ่านสด (ไม่ใช่ KPI ตาม PLT-100 · ให้ตรงกับคิว/ตารางที่คลิกไป) */
  async todo(now: Date = this.clock.now()): Promise<OverviewTodo> {
    const db = this.db;
    const trials = await db.tenant.findMany({
      where: {
        mode: 'live',
        status: 'TRIALING',
        subscription: { trialEndsAt: trialEndsRange('tomorrow', now) },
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
    if (cur && (cur.data as { v?: number } | null)?.v === KPI_SNAPSHOT_VERSION) return cur;
    if (cur) {
      // snapshot รูปแบบเก่า (deploy ใหม่ก่อน worker ทำรอบใหม่) → คำนวณสด ไม่บันทึก (แถวของชั่วโมงนี้อาจมีแล้ว)
      try {
        const data = await this.compute(now);
        return { ...cur, computedAt: now, data: data as unknown as Prisma.JsonValue };
      } catch (e) {
        this.logger.warn(`live KPI fallback failed: ${String(e)}`);
        return null;
      }
    }
    try {
      return await this.snapshot(now);
    } catch (e) {
      this.logger.warn(`first KPI snapshot failed: ${String(e)}`);
      return null;
    }
  }
}
