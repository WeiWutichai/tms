import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Prisma, type DrivingScoreMonthly } from '@prisma/client';
import {
  DRIVING_SCORE_DEFAULTS,
  drivingMetrics,
  drivingScore,
  rankScores,
  scoreDate,
  scoreMonthOf,
  scoreMonthRange,
  scoreTier,
  shiftScoreMonth,
  type DrivingPoint,
  type DrivingScoreParams,
} from '@tms/domain';
import { Clock } from '../../common/clock';
import { encodeId, tryDecodeId } from '../../common/ids';
import { ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { DbService, type Tx } from '../../db/db.service';
import { PrismaService } from '../../db/prisma.service';
import { JobQueue } from '../../jobs/job-queue.service';
import { EntitlementService } from '../entitlements/entitlement.service';
import { readSettings } from '../settings/settings.service';
import type { SettingKey } from '../settings/registry';
import { JOB_TENANT_STATUSES, canRunJobs } from '../tenants/tenant-status';
import type {
  DrivingScoreDto,
  DrivingScoreListDto,
  DrivingScoreUnknownDriverDto,
} from './driving-score.dto';

export const DRIVING_SCORE_JOB = 'driving-score.daily';
/** คำนวณรายวันตั้งแต่ 02:00 น. ไทย (FLT-243) */
export const DRIVING_SCORE_RUN_HOUR_BKK = 2;
/** ปิดเดือน (FINAL) ตั้งแต่วันที่ 3 ของเดือนถัดไป (FLT-243 รอข้อมูลออฟไลน์มาช้า) */
export const DRIVING_SCORE_FINAL_DAY = 3;
/** ย้อนเติมเดือนที่ยังไม่เคยคำนวณ (จุดดิบเก็บ ≥ 90 วัน — แนวโน้ม 3 เดือนครบตั้งแต่วันแรกที่เปิดใช้) */
export const DRIVING_SCORE_BACKFILL_MONTHS = 3;
export const DRIVING_SCORE_FEATURE = 'fleetx';

const PARAM_KEYS = {
  speedLimitKmh: 'drivingScore.speedLimitKmh',
  speedingMinSeconds: 'drivingScore.speedingMinSeconds',
  continuousMaxMinutes: 'drivingScore.continuousMaxMinutes',
  restMinMinutes: 'drivingScore.restMinMinutes',
  dailyMaxHours: 'drivingScore.dailyMaxHours',
  weightSpeeding: 'drivingScore.weightSpeeding',
  weightContinuous: 'drivingScore.weightContinuous',
  minRankKm: 'drivingScore.minRankKm',
} as const satisfies Record<keyof DrivingScoreParams, SettingKey>;

type WithTx = <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
type Row = DrivingScoreMonthly & {
  driverId: string;
  driver: { id: string; code: string; name: string };
};

export interface DrivingScoreRunResult {
  months: { month: string; final: boolean; drivers: number; failed: number }[];
}

const monthDate = (m: string) => new Date(`${m}-01T00:00:00Z`);
const monthKey = (d: Date) => d.toISOString().slice(0, 7);
const r1 = (n: number) => Math.round(n * 10) / 10;

function paramsOfRow(row: DrivingScoreMonthly): DrivingScoreParams {
  return { ...DRIVING_SCORE_DEFAULTS, ...((row.params ?? {}) as Partial<DrivingScoreParams>) };
}

/**
 * คะแนนการขับ (P2-FLEET-DSCORE — spec/06 §13 FLT-M · ต้นแบบ TMS v4 `dscore`) — ฟีเจอร์แพ็กเกจ `fleetx` ("fleet เต็ม")
 *
 * - job `driving-score.daily` (worker ตรวจทุก 10 นาที — ตั้งแต่ 02:00 น. ไทย 1 job/tenant/วัน · tenant ที่มี fleetx):
 *   คำนวณเดือนนี้ (PROVISIONAL) + เดือนก่อนที่ยังไม่ปิด (วันที่ ≥ 3 → FINAL) + ย้อนเติมเดือนที่ไม่เคยคำนวณ (FINAL)
 * - ต่อคนขับ: จุด `vehicle_position` ของเที่ยวที่คนขับเป็นคนขับหลัก (FLT-241 "คนขับของเที่ยว ณ เวลานั้น" — แอปส่งจุดเฉพาะเที่ยวที่วิ่ง)
 *   → `drivingMetrics` / `drivingScore` ของ @tms/domain → upsert snapshot (เดือน FINAL ไม่ทับ — trigger)
 * - อ่าน: อันดับ/ระดับ/แนวโน้ม 3 เดือนคำนวณจาก snapshot ตอนอ่าน
 * - ไม่มีการกระทำ/การลงโทษผูกกับคะแนน (spec/08) · ไม่ส่ง webhook (FLT-245)
 */
@Injectable()
export class DrivingScoresService implements OnModuleInit {
  private readonly logger = new Logger('DrivingScoresService');

  constructor(
    private readonly db: DbService,
    private readonly prisma: PrismaService,
    private readonly queue: JobQueue,
    private readonly clock: Clock,
    private readonly entitlements: EntitlementService,
  ) {}

  onModuleInit() {
    this.queue.register(
      DRIVING_SCORE_JOB,
      async ({ tenantId, withTx }) => {
        if (!(await this.tenantActive(tenantId))) return { skipped: 'tenant_inactive' };
        const r = await this.runForTenant(tenantId, this.clock.now(), withTx);
        const failed = r.months.reduce((a, m) => a + m.failed, 0);
        // มีคนขับล้ม = ให้ job ลองใหม่ (เดือนก่อนยังไม่ปิด FINAL — รอบถัดไปคำนวณซ้ำ)
        if (failed) throw new Error(`driving score failed for ${failed} driver-month(s)`);
        return r;
      },
      { outsideTransaction: true, feature: DRIVING_SCORE_FEATURE },
    );
  }

  // ---------- อ่าน ----------

  async list(q: { month?: string; driver?: string }): Promise<DrivingScoreListDto> {
    const month = q.month ?? scoreMonthOf(this.clock.now().getTime());
    let driverId: string | undefined;
    if (q.driver) {
      const id = tryDecodeId('driver', q.driver);
      if (!id)
        throw new ProblemException('validation_failed', undefined, [
          { field: 'driver', code: 'invalid_id', message: 'driver must be a drv_… id' },
        ]);
      driverId = id;
    }
    const tx = this.db.tx;
    const rows = await this.monthRows(tx, month);
    const unknown = driverId ? null : await this.unknownRow(tx, month);
    const trend = await this.trendRows(tx, month, driverId);
    const shaped = this.shape(rows, trend);
    const params = rows[0] ? paramsOfRow(rows[0]) : await this.currentParams(tx);
    const all = shaped.filter((r) => !driverId || tryDecodeId('driver', r.driver.id) === driverId);
    const scored = shaped.filter((r) => r.score != null);
    const sumKm = rows.reduce((a, r) => a.add(r.km), new Prisma.Decimal(0));
    const speeding = rows.reduce((a, r) => a + r.speedingEvents, 0);
    // สถานะ/เวลาคำนวณของเดือน = ทุกแถว (รวมกลุ่มไม่ทราบคนขับ — เดือนที่มีแค่แถวนั้นก็มีสถานะ)
    const monthAll = [
      ...rows.map((r) => ({ status: r.status, at: r.computedAt })),
      ...(unknown ? [{ status: unknown.status, at: new Date(unknown.computedAt) }] : []),
    ];
    const computed = monthAll.reduce<Date | null>((a, r) => (!a || r.at > a ? r.at : a), null);
    return {
      month,
      status: monthAll.length
        ? monthAll.every((r) => r.status === 'FINAL')
          ? 'FINAL'
          : 'PROVISIONAL'
        : null,
      computedAt: computed?.toISOString() ?? null,
      minRankKm: params.minRankKm,
      continuousMaxMinutes: params.continuousMaxMinutes,
      summary: {
        drivers: shaped.length,
        avgScore: scored.length
          ? Math.round(scored.reduce((a, r) => a + r.score!, 0) / scored.length)
          : null,
        km: sumKm.toFixed(2),
        speedingEvents: speeding,
        speedingPer100Km: sumKm.gt(0)
          ? Math.round(((speeding * 100) / sumKm.toNumber()) * 100) / 100
          : null,
        continuousEvents: rows.reduce((a, r) => a + r.continuousEvents, 0),
        idlingHours: null,
      },
      unknownDriver: unknown,
      counts: {
        all: shaped.length,
        good: shaped.filter((r) => r.tier === 'good').length,
        normal: shaped.filter((r) => r.tier === 'normal').length,
        poor: shaped.filter((r) => r.tier === 'poor').length,
      },
      data: all,
    };
  }

  async get(id: string): Promise<DrivingScoreDto> {
    const tx = this.db.tx;
    const one = await tx.drivingScoreMonthly.findFirst({ where: { id }, select: { month: true } });
    if (!one) throw new ProblemException('not_found');
    const month = monthKey(one.month);
    const rows = await this.monthRows(tx, month);
    const row = rows.find((r) => r.id === id);
    if (!row) throw new ProblemException('not_found');
    const shaped = this.shape(rows, await this.trendRows(tx, month, row.driverId));
    return shaped.find((r) => r.id === encodeId('drivingScore', id))!;
  }

  /** แถวของคนขับที่ทราบตัว (ไม่รวมกลุ่ม "ไม่ทราบคนขับ") */
  private async monthRows(tx: Tx, month: string): Promise<Row[]> {
    const rows = await tx.drivingScoreMonthly.findMany({
      where: { month: monthDate(month), points: { gt: 0 }, driverId: { not: null } },
      include: { driver: { select: { id: true, code: true, name: true } } },
    });
    return rows as Row[];
  }

  /**
   * กลุ่ม "ไม่ทราบคนขับ" ของเดือน (FLT-241) — จุดของเที่ยวที่ไม่มีคนขับหลัก · ไม่นับเข้าคะแนนใคร ไม่จัดอันดับ
   * ไม่อยู่ในสรุป/จำนวนต่อระดับ (ตัวเลขของคนขับที่ทราบตัวเท่านั้น) · ไม่มีข้อมูล = null
   */
  private async unknownRow(tx: Tx, month: string): Promise<DrivingScoreUnknownDriverDto | null> {
    const r = await tx.drivingScoreMonthly.findFirst({
      where: { month: monthDate(month), driverId: null, points: { gt: 0 } },
    });
    if (!r) return null;
    const km = Number(r.km);
    return {
      status: r.status as 'PROVISIONAL' | 'FINAL',
      km: r.km.toFixed(2),
      trips: r.trips,
      drivingHours: r1(r.drivingMinutes / 60),
      speedingEvents: r.speedingEvents,
      speedingPer100Km: km > 0 ? Math.round(((r.speedingEvents * 100) / km) * 100) / 100 : null,
      continuousEvents: r.continuousEvents,
      computedAt: r.computedAt.toISOString(),
    };
  }

  /** 2 เดือนก่อนหน้า (แนวโน้ม 3 เดือน + คะแนนเดือนก่อน) */
  private trendRows(tx: Tx, month: string, driverId?: string) {
    return tx.drivingScoreMonthly.findMany({
      where: {
        month: {
          in: [monthDate(shiftScoreMonth(month, -2)), monthDate(shiftScoreMonth(month, -1))],
        },
        points: { gt: 0 },
        driverId: driverId ?? { not: null },
      },
      select: { driverId: true, month: true, score: true },
    });
  }

  private shape(
    rows: Row[],
    prev: { driverId: string | null; month: Date; score: number | null }[],
  ): DrivingScoreDto[] {
    const scored = rows.map((r) => ({ r, km: Number(r.km), score: r.score }));
    const minRank = rows[0] ? paramsOfRow(rows[0]).minRankKm : DRIVING_SCORE_DEFAULTS.minRankKm;
    const ranks = rankScores(scored, minRank);
    const order = scored.slice().sort((a, b) => {
      const ra = ranks.get(a);
      const rb = ranks.get(b);
      if (ra != null && rb != null) return ra - rb || b.km - a.km;
      if (ra != null) return -1;
      if (rb != null) return 1;
      return (b.score ?? -1) - (a.score ?? -1) || b.km - a.km;
    });
    return order.map((x) => {
      const r = x.r;
      const month = monthKey(r.month);
      const p = paramsOfRow(r);
      const b = drivingScore(
        { km: x.km, speedingEvents: r.speedingEvents, continuousEvents: r.continuousEvents },
        p,
      );
      const scoreOf = (m: string) =>
        prev.find((v) => v.driverId === r.driverId && monthKey(v.month) === m)?.score ?? null;
      const m1 = shiftScoreMonth(month, -1);
      const m2 = shiftScoreMonth(month, -2);
      return {
        id: encodeId('drivingScore', r.id),
        driver: { id: encodeId('driver', r.driver.id), code: r.driver.code, name: r.driver.name },
        month,
        status: r.status as 'PROVISIONAL' | 'FINAL',
        source: 'driver_app' as const,
        km: r.km.toFixed(2),
        trips: r.trips,
        drivingHours: r1(r.drivingMinutes / 60),
        drivingDays: r.drivingDays,
        avgHoursPerDay: r.drivingDays ? r1(r.drivingMinutes / 60 / r.drivingDays) : null,
        dailyExceeded: r.dailyExceeded,
        speedingEvents: r.speedingEvents,
        speedingPer100Km: b.speedingPer100Km,
        continuousEvents: r.continuousEvents,
        harshBrakeEvents: null,
        harshAccelEvents: null,
        idlingMinutes: null,
        score: r.score,
        tier: r.score == null ? null : scoreTier(r.score),
        rank: ranks.get(x) ?? null,
        prevScore: scoreOf(m1),
        trend: [
          { month: m2, score: scoreOf(m2) },
          { month: m1, score: scoreOf(m1) },
          { month, score: r.score },
        ],
        penalties: { speeding: b.speedingPenalty, continuous: b.continuousPenalty },
        params: p,
        computedAt: r.computedAt.toISOString(),
        finalizedAt: r.finalizedAt?.toISOString() ?? null,
      };
    });
  }

  private async currentParams(tx: Tx, tenantId?: string): Promise<DrivingScoreParams> {
    const tid = tenantId ?? requestContext.require().tenantId!;
    const v = await readSettings(tx, tid, Object.values(PARAM_KEYS));
    const out = { ...DRIVING_SCORE_DEFAULTS };
    for (const [k, key] of Object.entries(PARAM_KEYS))
      out[k as keyof DrivingScoreParams] = Number(v[key]);
    return out;
  }

  // ---------- คำนวณ (job) ----------

  /** สร้าง job ของวันนี้ให้ tenant ที่เปิด fleetx และยังไม่มี (เรียกซ้ำได้) */
  async scheduleDue(now: Date = this.clock.now()): Promise<number> {
    const bkk = new Date(now.getTime() + 7 * 3600_000);
    if (bkk.getUTCHours() < DRIVING_SCORE_RUN_HOUR_BKK) return 0;
    const date = scoreDate(now.getTime());
    return this.prisma.platform.$transaction(async (db) => {
      await db.$executeRaw`SELECT pg_advisory_xact_lock(9, hashtext('driving-score.daily'))`;
      const tenants = await db.tenant.findMany({
        where: { status: { in: [...JOB_TENANT_STATUSES] }, mode: 'live' },
        select: { id: true },
        orderBy: { createdAt: 'asc' },
      });
      if (!tenants.length) return 0;
      const withFeature = await this.entitlements.tenantsWith(
        DRIVING_SCORE_FEATURE,
        tenants.map((t) => t.id),
      );
      if (!withFeature.length) return 0;
      const existing = await db.job.findMany({
        where: {
          tenantId: { in: withFeature },
          type: DRIVING_SCORE_JOB,
          createdAt: { gte: new Date(now.getTime() - 3 * 86_400_000) },
          payload: { path: ['date'], equals: date },
        },
        select: { tenantId: true },
      });
      const done = new Set(existing.map((j) => j.tenantId));
      const todo = withFeature.filter((t) => !done.has(t));
      for (const tenantId of todo)
        await this.queue.enqueue(db as unknown as Tx, {
          tenantId,
          type: DRIVING_SCORE_JOB,
          payload: { date },
        });
      return todo.length;
    });
  }

  async tenantActive(tenantId: string): Promise<boolean> {
    const t = await this.prisma.platform.tenant.findUnique({
      where: { id: tenantId },
      select: { status: true },
    });
    return canRunJobs(t?.status);
  }

  /**
   * เดือนที่ต้องคำนวณ ณ `now` (review 5 ธ.ค. 2569 — ตัดสินจาก "ยังมีแถว PROVISIONAL" ไม่ใช่ "มี FINAL อย่างน้อย 1"):
   * - เดือนนี้ = PROVISIONAL เสมอ
   * - เดือนก่อน = มีแถว PROVISIONAL · หรือยังไม่มีแถวเลยและ (วันที่ ≤ 3 หรือรอบแรกของบริษัท) — วันที่ ≥ 3 ปิด FINAL
   * - ย้อนเติม 2–3 เดือนก่อน = เฉพาะเดือนที่ต้นเดือนยังอยู่ในระยะเก็บจุด GPS (`retention.gpsLogDays`) และ
   *   (มีแถว PROVISIONAL ค้าง หรือรอบแรกของบริษัทที่ยังไม่มีแถว) → เดือนไม่มีข้อมูลไม่ถูกคำนวณซ้ำทุกวัน
   */
  async runForTenant(
    tenantId: string,
    now: Date,
    withTx: WithTx = (fn) => this.db.withTenant(tenantId, fn, 60_000),
  ): Promise<DrivingScoreRunResult> {
    const cur = scoreMonthOf(now.getTime());
    const day = Number(scoreDate(now.getTime()).slice(8, 10));
    const { params, retentionDays, firstRun } = await withTx(async (tx) => ({
      params: await this.currentParams(tx, tenantId),
      retentionDays: Number(
        (await readSettings(tx, tenantId, ['retention.gpsLogDays']))['retention.gpsLogDays'],
      ),
      firstRun:
        (await tx.job.count({ where: { type: DRIVING_SCORE_JOB, status: 'SUCCEEDED' } })) === 0,
    }));
    const cutoff = now.getTime() - retentionDays * 86_400_000;
    const plan: { month: string; final: boolean }[] = [{ month: cur, final: false }];
    for (let i = 1; i <= DRIVING_SCORE_BACKFILL_MONTHS; i++) {
      const m = shiftScoreMonth(cur, -i);
      if (scoreMonthRange(m).start < cutoff) continue; // จุดดิบต้นเดือนถูกลบแล้ว — คำนวณไม่ครบ ไม่ทำ
      const st = await withTx((tx) =>
        tx.drivingScoreMonthly.groupBy({
          by: ['status'],
          where: { month: monthDate(m) },
          _count: { _all: true },
        }),
      );
      const hasProvisional = st.some((s) => s.status === 'PROVISIONAL');
      const hasAny = st.length > 0;
      if (i === 1) {
        if (hasProvisional || (!hasAny && (day <= DRIVING_SCORE_FINAL_DAY || firstRun)))
          plan.push({ month: m, final: day >= DRIVING_SCORE_FINAL_DAY });
      } else if (hasProvisional || (!hasAny && firstRun)) plan.push({ month: m, final: true });
    }
    const out: DrivingScoreRunResult = { months: [] };
    for (const p of plan) {
      const r = await this.computeMonth(tenantId, p.month, p.final, params, now, withTx);
      out.months.push({ ...p, ...r });
    }
    return out;
  }

  /**
   * คำนวณเดือนหนึ่งของ tenant — ทีละคนขับ (transaction สั้น เขียนเป็น PROVISIONAL) แล้วจึงปิด FINAL ทั้งเดือนใน transaction เดียว
   * **เฉพาะเมื่อทุกคนขับสำเร็จ** — มีคนล้ม = คงเป็น PROVISIONAL ให้รอบถัดไปคำนวณใหม่ (review 5 ธ.ค. 2569)
   */
  async computeMonth(
    tenantId: string,
    month: string,
    final: boolean,
    params: DrivingScoreParams,
    now: Date,
    withTx: WithTx = (fn) => this.db.withTenant(tenantId, fn, 60_000),
  ): Promise<{ drivers: number; failed: number }> {
    const { start, end } = scoreMonthRange(month);
    const from = new Date(start);
    const to = new Date(end);
    // เที่ยวที่มีจุด GPS ในเดือน (เที่ยวที่ปล่อยก่อนสิ้นเดือนและจบหลังต้นเดือน − 1 วัน) → คนขับหลักของเที่ยว (FLT-241)
    // เที่ยวที่ไม่มีคนขับหลัก → กลุ่ม "ไม่ทราบคนขับ" (driver_id NULL — ไม่นับเข้าคะแนนใคร)
    const trips = await withTx(
      (tx) =>
        tx.$queryRaw<{ id: string; driver_id: string | null }[]>`
        SELECT t.id::text AS id, t.driver_id::text AS driver_id FROM trip t
         WHERE (t.dispatched_at IS NULL OR t.dispatched_at < ${to})
           AND (t.completed_at IS NULL OR t.completed_at >= ${new Date(start - 86_400_000)})
           AND EXISTS (SELECT 1 FROM vehicle_position p
                        WHERE p.tenant_id = ${tenantId}::uuid AND p.trip_id = t.id AND p.source = 'driver_app'
                          AND p.occurred_at >= ${from} AND p.occurred_at < ${to})`,
    );
    const byDriver = new Map<string | null, string[]>();
    for (const t of trips) byDriver.set(t.driver_id, [...(byDriver.get(t.driver_id) ?? []), t.id]);
    const known = [...byDriver.keys()].filter((k): k is string => k !== null);
    const mDate = monthDate(month);
    let drivers = 0;
    let failed = 0;
    for (const [driverId, tripIds] of byDriver) {
      try {
        await withTx((tx) =>
          this.computeDriver(tx, {
            tenantId,
            driverId,
            tripIds,
            from,
            to,
            month: mDate,
            params,
            now,
          }),
        );
        if (driverId) drivers += 1;
      } catch (e) {
        failed += 1;
        this.logger.warn(
          `tenant ${tenantId} ${month}: driver ${driverId ?? '(unknown)'} failed: ${String(e)}`,
        );
      }
    }
    await withTx(async (tx) => {
      // คนขับที่เคยมีแถว (ยังไม่ปิด) แต่รอบนี้ไม่มีจุดแล้ว (เช่น เปลี่ยนคนขับของเที่ยว) → ตัวเลขเป็นศูนย์ (ไม่ลบ — ซ่อนจากรายการ)
      // (กลุ่ม "ไม่ทราบคนขับ" ก็เช่นกัน เมื่อรอบนี้ไม่มีเที่ยวที่ไม่มีคนขับหลักแล้ว)
      await tx.drivingScoreMonthly.updateMany({
        where: {
          month: mDate,
          status: 'PROVISIONAL',
          OR: [
            { driverId: { not: null, notIn: known } },
            ...(byDriver.has(null) ? [] : [{ driverId: null }]),
          ],
        },
        data: {
          km: 0,
          drivingMinutes: 0,
          drivingDays: 0,
          dailyExceeded: 0,
          speedingEvents: 0,
          continuousEvents: 0,
          trips: 0,
          points: 0,
          score: null,
          computedAt: now,
        },
      });
      if (final && failed === 0)
        await tx.drivingScoreMonthly.updateMany({
          where: { month: mDate, status: 'PROVISIONAL' },
          data: { status: 'FINAL', finalizedAt: now },
        });
    });
    return { drivers, failed };
  }

  /** คนขับหนึ่งคนในเดือน: อ่านจุด → ตัวชี้วัด → upsert เป็น PROVISIONAL (แยกเมธอดให้ test จำลองการล้มได้) */
  async computeDriver(
    tx: Tx,
    o: {
      tenantId: string;
      /** null = กลุ่ม "ไม่ทราบคนขับ" (ไม่มีคะแนน) */
      driverId: string | null;
      tripIds: string[];
      from: Date;
      to: Date;
      month: Date;
      params: DrivingScoreParams;
      now: Date;
    },
  ): Promise<void> {
    const pts = await tx.$queryRaw<
      {
        trip_id: string;
        at: Date;
        lat: string;
        lng: string;
        sp: string | null;
        ac: number | null;
      }[]
    >`
      SELECT trip_id::text AS trip_id, occurred_at AS at, lat::text AS lat, lng::text AS lng,
             speed_kmh::text AS sp, accuracy_m AS ac
        FROM vehicle_position
       WHERE tenant_id = ${o.tenantId}::uuid AND trip_id = ANY(${o.tripIds}::uuid[]) AND source = 'driver_app'
         AND occurred_at >= ${o.from} AND occurred_at < ${o.to}
       ORDER BY occurred_at, id`;
    const points: DrivingPoint[] = pts.map((p) => ({
      tripId: p.trip_id,
      at: p.at.getTime(),
      lat: Number(p.lat),
      lng: Number(p.lng),
      speedKmh: p.sp == null ? null : Number(p.sp),
      accuracyM: p.ac,
    }));
    const m = drivingMetrics(points, o.params);
    const s = drivingScore(m, o.params);
    await this.upsert(tx, o.tenantId, o.driverId, o.month, o.now, o.params, {
      km: m.km.toFixed(2),
      drivingMinutes: m.drivingMinutes,
      drivingDays: m.drivingDays,
      dailyExceeded: m.dailyExceeded,
      speedingEvents: m.speedingEvents,
      continuousEvents: m.continuousEvents,
      trips: m.trips,
      points: m.points,
      // FLT-241 ไม่ทราบคนขับ → ไม่นับเข้าคะแนนใคร
      score: o.driverId ? s.score : null,
    });
  }

  private async upsert(
    tx: Tx,
    tenantId: string,
    driverId: string | null,
    month: Date,
    now: Date,
    params: DrivingScoreParams,
    v: {
      km: string;
      drivingMinutes: number;
      drivingDays: number;
      dailyExceeded: number;
      speedingEvents: number;
      continuousEvents: number;
      trips: number;
      points: number;
      score: number | null;
    },
  ) {
    // findFirst (ไม่ใช่ findUnique): driver_id NULL ใช้ unique บางส่วน (tenant, month) ของ migration 0237
    const cur = await tx.drivingScoreMonthly.findFirst({
      where: { tenantId, driverId, month },
      select: { id: true, status: true },
    });
    if (cur?.status === 'FINAL') return; // เดือนที่ปิดแล้วไม่ทับ
    const data = {
      ...v,
      params: params as unknown as Prisma.InputJsonValue,
      computedAt: now,
    };
    if (cur) await tx.drivingScoreMonthly.update({ where: { id: cur.id }, data });
    else
      await tx.drivingScoreMonthly.create({
        data: { tenantId, driverId, month, source: 'driver_app', ...data },
      });
  }
}
