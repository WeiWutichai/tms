import { Injectable, Logger } from '@nestjs/common';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { PrismaService } from '../../db/prisma.service';
import { AVAILABILITY_TARGET_PCT, WORKER_STALE_SEC } from './monitor-config';
import { INSTANCE_ID } from './http-metrics';

const MINUTE = 60_000;
const BKK_OFFSET_MS = 7 * 3600_000;

/** ต้นเดือนตามเวลาไทย (Asia/Bangkok ไม่มี DST) → เวลา UTC */
export function bangkokMonthRange(month: string): { start: Date; end: Date } {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (!m) throw new Error(`invalid month '${month}'`);
  const y = Number(m[1]);
  const mo = Number(m[2]) - 1;
  return {
    start: new Date(Date.UTC(y, mo, 1) - BKK_OFFSET_MS),
    end: new Date(Date.UTC(y, mo + 1, 1) - BKK_OFFSET_MS),
  };
}

export function bangkokMonthOf(d: Date): string {
  const b = new Date(d.getTime() + BKK_OFFSET_MS);
  return `${b.getUTCFullYear()}-${String(b.getUTCMonth() + 1).padStart(2, '0')}`;
}

export interface MonthlyAvailability {
  month: string;
  targetPct: number;
  /** นาทีแรกที่เริ่มวัดในเดือนนี้ (ต้นเดือน หรือ probe แรกของระบบ) · null = ยังไม่มีข้อมูล */
  measuredFrom: Date | null;
  measuredTo: Date | null;
  minutes: number;
  upMinutes: number;
  downMinutes: number;
  /** นาทีที่ไม่มีผล probe (ตัววัดเองหยุด) — นับเป็นล่ม (ประเมินแบบระวัง) */
  missingMinutes: number;
  availabilityPct: number | null;
  /** สัดส่วนนาทีที่มีผล probe */
  coveragePct: number | null;
  met: boolean | null;
}

/** รายการ migration ที่ build มาด้วย (prisma/migrations) — ไม่เจอโฟลเดอร์ = ไม่ตรวจ */
function expectedMigrations(): string[] | null {
  for (const dir of [
    resolve(process.cwd(), 'prisma/migrations'),
    resolve(__dirname, '../../../prisma/migrations'),
  ]) {
    try {
      const names = readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && /^\d{4}_/.test(d.name))
        .map((d) => d.name)
        .sort();
      if (names.length) return names;
    } catch {
      /* ลองที่ถัดไป */
    }
  }
  return null;
}
const EXPECTED_MIGRATIONS = expectedMigrations();

/**
 * สถานะ migration ของฐานเทียบกับชุดที่โค้ดนี้ build มาด้วย (review 12 ธ.ค. 2569 M2 ข้อ 3 + L12)
 * - `pending` = มี migration ที่โค้ดนี้ต้องใช้แต่ฐานยังไม่มี (เทียบ**ทั้งชุดตามชื่อ** — เดิมเทียบแค่ชื่อสูงสุด จึงไม่เห็น migration เลขต่ำ
 *   ที่ merge ทีหลัง) → โค้ดนี้ยังไม่ควรรับคำขอ
 * - `failed` = ฐานมีแถวค้าง (เริ่มแล้วไม่จบ ยังไม่ `migrate resolve`) แต่ชุดที่โค้ดนี้ต้องใช้ครบแล้ว = migration ของ**รุ่นถัดไป**ล้มตอน deploy
 *   (rollback ทั้งไฟล์ — schema ที่โค้ดนี้ใช้ไม่ถูกแตะ) → โค้ดนี้ยังให้บริการปกติ: `blocking: false`
 *   ไม่รู้ชุดที่ต้องใช้ (ไม่มีโฟลเดอร์ migration) + มีแถวค้าง = ถือว่า blocking ไว้ก่อน
 */
export function migrationState(
  rows: { name: string; finished: boolean; rolledBack: boolean }[],
  expected: readonly string[] | null,
): { migrations: 'ok' | 'pending' | 'failed'; blocking: boolean } {
  const applied = new Set(rows.filter((r) => r.finished && !r.rolledBack).map((r) => r.name));
  const broken = rows.some((r) => !r.finished && !r.rolledBack);
  if (expected?.some((n) => !applied.has(n))) return { migrations: 'pending', blocking: true };
  if (broken) return { migrations: 'failed', blocking: !expected };
  return { migrations: 'ok', blocking: false };
}

/** M4: อายุ cache ของ /v1/readyz ใน process (มิลลิวินาที) — `READYZ_CACHE_MS` ค่าเริ่ม 3000 · 0 = ไม่เก็บ · สูงสุด 60000 */
export function readyzCacheMs(raw = process.env.READYZ_CACHE_MS): number {
  if (raw === undefined || raw.trim() === '') return 3000;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.min(n, 60_000) : 3000;
}

export interface Readiness {
  status: 'ok' | 'degraded' | 'down';
  db: 'ok' | 'down';
  migrations: 'ok' | 'pending' | 'failed' | 'unknown';
  worker: 'ok' | 'stale' | 'missing' | 'unknown';
  workerHeartbeatAgeSec: number | null;
}

/**
 * ST9-T19 availability (docs/04 NFR Availability 99.5% รายเดือน; spec/11 NFR-901) + readiness + heartbeat
 * self-probe ทุก 1 นาที: GET /v1/readyz (DB + migration) → 1 แถว/นาที · วัดจากภายในระบบ (ยังไม่ใช่ synthetic check จากภายนอก)
 */
@Injectable()
export class AvailabilityService {
  private readonly logger = new Logger('Availability');
  private readonly startedAt = new Date();
  private readyCache: { at: number; value: Readiness } | null = null;
  private readyInFlight: Promise<Readiness> | null = null;
  constructor(private readonly prisma: PrismaService) {}

  /**
   * M4 (review 12 ธ.ค. 2569): `/v1/readyz` เป็น public ไม่มีเพดาน และอ่านฐานผ่าน pool platform ที่ AuthGuard ใช้ตรวจ session ทุกคำขอ
   * → เก็บผลใน process `READYZ_CACHE_MS` (3 วิ) และรวมคำขอที่เข้ามาพร้อมกันเป็นการอ่านฐานรอบเดียว:
   * ยิงถี่แค่ไหนก็อ่านฐานไม่เกิน ~1 รอบ/3 วิ ต่อ API 1 ตัว · ผลช้าสุด 3 วิ (ตัวเฝ้าภายนอก/ self-probe ตรวจทุก 1 นาที — ไม่กระทบ)
   */
  async readinessCached(now = new Date(), ttlMs = readyzCacheMs()): Promise<Readiness> {
    if (ttlMs <= 0) return this.readiness(now);
    const c = this.readyCache;
    if (c && performance.now() - c.at < ttlMs) return c.value;
    this.readyInFlight ??= this.readiness(now)
      .then((value) => {
        this.readyCache = { at: performance.now(), value };
        return value;
      })
      .finally(() => {
        this.readyInFlight = null;
      });
    return this.readyInFlight;
  }

  async readiness(now = new Date()): Promise<Readiness> {
    const db = this.prisma.platform;
    let dbOk = true;
    let migrations: Readiness['migrations'] = 'unknown';
    let migrationsBlocking = false;
    try {
      const rows = await db.$queryRaw<{ name: string; finished: boolean; rolled_back: boolean }[]>`
        SELECT migration_name AS name, finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS rolled_back
          FROM _prisma_migrations`;
      const m = migrationState(
        rows.map((r) => ({ name: r.name, finished: r.finished, rolledBack: r.rolled_back })),
        EXPECTED_MIGRATIONS,
      );
      migrations = m.migrations;
      migrationsBlocking = m.blocking;
    } catch {
      // _prisma_migrations อ่านไม่ได้: ลอง SELECT 1 แยกว่าฐานล่มหรือแค่ไม่มีตาราง/สิทธิ์
      try {
        await db.$queryRaw`SELECT 1`;
      } catch {
        dbOk = false;
      }
    }
    let worker: Readiness['worker'] = 'unknown';
    let age: number | null = null;
    if (dbOk) {
      try {
        const [hb] = await db.$queryRaw<{ at: Date | null }[]>`
          SELECT max(last_beat_at) AS at FROM worker_heartbeat WHERE kind = 'worker'`;
        if (!hb?.at) worker = 'missing';
        else {
          age = Math.max(0, Math.round((now.getTime() - hb.at.getTime()) / 1000));
          worker = age > WORKER_STALE_SEC ? 'stale' : 'ok';
        }
      } catch {
        worker = 'unknown';
      }
    }
    // worker หยุด ≠ API รับคำขอไม่ได้ → `degraded` (200) ไม่ถอด instance ออกจาก load balancer ทั้งชุด
    // migration ของรุ่นถัดไปล้ม (ชุดของโค้ดนี้ครบ) ก็ `degraded` เช่นกัน — ยังให้บริการปกติ แต่ต้องมีคนจัดการ (runbook §2.2)
    const status: Readiness['status'] =
      !dbOk || migrationsBlocking
        ? 'down'
        : worker === 'ok' && migrations !== 'failed'
          ? 'ok'
          : 'degraded';
    return { status, db: dbOk ? 'ok' : 'down', migrations, worker, workerHeartbeatAgeSec: age };
  }

  async beat(kind: 'worker' | 'api', now = new Date(), instanceId = INSTANCE_ID): Promise<void> {
    await this.prisma.platform.$executeRaw`
      INSERT INTO worker_heartbeat (instance_id, kind, started_at, last_beat_at)
      VALUES (${instanceId}, ${kind}, ${this.startedAt}::timestamptz, ${now}::timestamptz)
      ON CONFLICT (instance_id) DO UPDATE SET last_beat_at = excluded.last_beat_at, kind = excluded.kind`;
  }

  async workerBeatAgeSec(now = new Date()): Promise<number | null> {
    const [hb] = await this.prisma.platform.$queryRaw<{ at: Date | null }[]>`
      SELECT max(last_beat_at) AS at FROM worker_heartbeat WHERE kind = 'worker'`;
    return hb?.at ? (now.getTime() - hb.at.getTime()) / 1000 : null;
  }

  /** probe 1 ครั้งต่อนาที — นาทีเดิมมีผลแล้ว (instance อื่น probe แล้ว) = ไม่เขียนซ้ำ */
  async probe(
    now: Date,
    source: 'worker' | 'api',
    url = process.env.MONITOR_PROBE_URL ||
      `http://127.0.0.1:${process.env.API_PORT ?? 4410}/v1/readyz`,
  ): Promise<{ ok: boolean; status: number | null; recorded: boolean }> {
    const minute = new Date(Math.floor(now.getTime() / MINUTE) * MINUTE);
    const t0 = performance.now();
    let status: number | null = null;
    let error: string | null = null;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(10_000), redirect: 'manual' });
      status = res.status;
      await res.body?.cancel().catch(() => undefined);
      if (status !== 200) error = `http_${status}`;
    } catch (e) {
      error = String((e as Error).name === 'TimeoutError' ? 'timeout' : 'unreachable');
    }
    const latency = Math.round(performance.now() - t0);
    const ok = status === 200;
    const n = await this.prisma.platform.$executeRaw`
      INSERT INTO availability_probe (minute, ok, status, latency_ms, error, source)
      VALUES (${minute}::timestamptz, ${ok}, ${status}, ${latency}, ${error}, ${source})
      ON CONFLICT (minute) DO NOTHING`;
    if (!ok) this.logger.warn(`self-probe failed: ${error}`);
    return { ok, status, recorded: n > 0 };
  }

  /** availability รายเดือน (เดือนตามเวลาไทย) — นาทีที่ไม่มีผล probe นับเป็นล่ม · maintenance ตามแผนยังไม่หักออก */
  async monthly(month: string, now = new Date()): Promise<MonthlyAvailability> {
    const { start, end } = bangkokMonthRange(month);
    const db = this.prisma.platform;
    const [first] = await db.$queryRaw<
      { at: Date | null }[]
    >`SELECT min(minute) AS at FROM availability_probe`;
    const nowMin = new Date(Math.floor(now.getTime() / MINUTE) * MINUTE);
    // นับถึงนาทีปัจจุบัน (รวมนาทีนี้ถ้า probe แล้ว)
    const [cur] = await db.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM availability_probe WHERE minute = ${nowMin}::timestamptz`;
    const upto = new Date(Math.min(end.getTime(), nowMin.getTime() + (cur?.n ? MINUTE : 0)));
    const from = first?.at ? new Date(Math.max(start.getTime(), first.at.getTime())) : null;
    const base: MonthlyAvailability = {
      month,
      targetPct: AVAILABILITY_TARGET_PCT,
      measuredFrom: null,
      measuredTo: null,
      minutes: 0,
      upMinutes: 0,
      downMinutes: 0,
      missingMinutes: 0,
      availabilityPct: null,
      coveragePct: null,
      met: null,
    };
    if (!from || from >= upto) return base;
    const [c] = await db.$queryRaw<{ up: number; down: number }[]>`
      SELECT count(*) FILTER (WHERE ok)::int AS up, count(*) FILTER (WHERE NOT ok)::int AS down
        FROM availability_probe WHERE minute >= ${from}::timestamptz AND minute < ${upto}::timestamptz`;
    const minutes = Math.round((upto.getTime() - from.getTime()) / MINUTE);
    const up = c?.up ?? 0;
    const down = c?.down ?? 0;
    const pct = (up / minutes) * 100;
    return {
      ...base,
      measuredFrom: from,
      measuredTo: upto,
      minutes,
      upMinutes: up,
      downMinutes: down,
      missingMinutes: Math.max(0, minutes - up - down),
      availabilityPct: Math.floor(pct * 1000) / 1000,
      coveragePct: Math.floor(((up + down) / minutes) * 100_000) / 1000,
      met: pct >= AVAILABILITY_TARGET_PCT,
    };
  }

  /** งานรายวัน: heartbeat เก่า 1 วัน · probe 400 วัน · นับคำขอ 35 วัน */
  async purge(now = new Date()): Promise<{ heartbeats: number; probes: number; http: number }> {
    const db = this.prisma.platform;
    const ago = (ms: number) => new Date(now.getTime() - ms);
    const heartbeats =
      await db.$executeRaw`DELETE FROM worker_heartbeat WHERE last_beat_at < ${ago(86_400_000)}::timestamptz`;
    const probes =
      await db.$executeRaw`DELETE FROM availability_probe WHERE minute < ${ago(400 * 86_400_000)}::timestamptz`;
    const http =
      await db.$executeRaw`DELETE FROM http_request_minute WHERE minute < ${ago(35 * 86_400_000)}::timestamptz`;
    return { heartbeats, probes, http };
  }
}
