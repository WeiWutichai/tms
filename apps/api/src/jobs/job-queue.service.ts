import { Injectable, Logger, Optional } from '@nestjs/common';
import { EntitlementService } from '../modules/entitlements/entitlement.service';
import { Prisma, type Job } from '@prisma/client';
import { PrismaService } from '../db/prisma.service';
import { encodeId } from '../common/ids';
import { toJobDto } from './job-dto';
import { DbService, type Tx } from '../db/db.service';
import { NotificationService } from '../modules/notifications/notification.service';

export interface JobTypeOptions {
  /** งานที่ต้องเปิดฟีเจอร์ของ tenant */
  feature?: string;
  /** อายุ transaction ของ handler (ค่าเริ่มต้น 15 วิ — งานใหญ่ เช่น นำเข้า 5,000 แถว ตั้งยาวขึ้น) */
  timeoutMs?: number;
  /** เรียกเมื่อล้มครั้งสุดท้าย (transaction แยก — งานหลัก rollback ไปแล้ว) ให้โมดูลเจ้าของปิดสถานะของตัวเอง */
  onFinalFailure?: (ctx: { tenantId: string; job: Job; tx: Tx; error: unknown }) => Promise<void>;
  /**
   * true = handler ไม่ได้อยู่ใน transaction (ctx.tx ใช้ไม่ได้) — เปิด transaction สั้น ๆ เองด้วย `ctx.withTx`
   * ใช้กับงานที่เรียกระบบภายนอก (เช่น geocode ST2-T03) เพื่อไม่ถือ connection/lock ระหว่างรอ
   */
  outsideTransaction?: boolean;
  /**
   * ST7-T06: งาน async ที่ client สั่งเองแล้วได้ `jobId` (เช่น นำเข้าไฟล์) — จบ (สำเร็จ/ล้มครั้งสุดท้าย) ยิง webhook `job.completed`
   * (docs/01 §5.1 Bulk/async, §5.3) ใน transaction เดียวกับการปิดสถานะงาน · งานระบบ (เตือน/หมดเวลา/geocode) ไม่ยิง
   */
  publicEvent?: boolean;
  /** ช่วงรอก่อนลองใหม่ครั้งที่ n (ms) — ไม่ตั้ง/เกินรายการ = 2^n วินาที (ค่าเดิม) */
  retryDelaysMs?: readonly number[];
}

/** แจ้งผู้สั่งงานเมื่อจบ (ST1-T23; docs/04 I "งานใหญ่ background + แจ้งเมื่อเสร็จ") — เก็บใน payload._notify */
export interface JobNotify {
  userId: string;
  /** ชื่องานที่ผู้ใช้อ่านเข้าใจ เช่น "นำเข้าลูกค้า (ลูกค้า.xlsx)" */
  label: string;
  /** path ภายในเว็บที่ไปดูผล */
  link?: string;
}

export interface JobContext {
  tenantId: string;
  job: Job;
  tx: Tx;
  /** อัปเดตความคืบหน้า 0–100 (เขียนด้วย connection แยก ผู้ใช้เห็นทันทีแม้งานยังไม่ commit) */
  progress: (pct: number) => Promise<void>;
  /** เปิด transaction ใหม่ของ tenant นี้ (RLS ตั้งแล้ว) — สำหรับงาน `outsideTransaction` */
  withTx: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
}
export type JobHandler = (ctx: JobContext) => Promise<unknown>;

/**
 * ผลของ handler ที่ระบุสถานะจบเอง — ST7-T10 bulk: ทำครบทุกรายการแต่บางรายการไม่ผ่าน = `succeeded_with_errors`
 * (docs/04 G1 Bulk/async) · handler ที่คืนค่าอื่น = SUCCEEDED ตามเดิม
 */
export class JobOutcome {
  constructor(
    readonly result: unknown,
    readonly status: 'SUCCEEDED' | 'SUCCEEDED_WITH_ERRORS' = 'SUCCEEDED',
  ) {}
}

/** อายุ lease ของงานที่หยิบ — หมดแล้ว worker อื่นหยิบซ้ำได้ · `ctx.progress` ต่อให้ (heartbeat) */
export const JOB_LEASE_MS = 5 * 60_000;

/**
 * งานของ tenant เดียวที่รันพร้อมกันได้ (ทุก worker process รวมกัน) — 1 = งานของบริษัทเดียวกันยังทำทีละงานเหมือนเดิม
 * และบริษัทเดียวกินทุก slot ของ worker ไม่ได้ (review 12 ธ.ค. M3)
 */
export const JOB_MAX_RUNNING_PER_TENANT = 1;

/** advisory lock ของการหยิบงาน (ทีละ worker — เพดานต่อ tenant นับถูกแม้หลาย process หยิบพร้อมกัน) */
const CLAIM_LOCK_NS = 0x10b5;

/**
 * worker ต่อ lease ให้งานที่ตัวเองกำลังทำเป็นระยะ (ไม่ต้องรอ handler เรียก `ctx.progress`) — lease หมด = worker ตายจริง
 * เพดานต่อให้เอง: เกินนี้แล้ว handler ยังไม่จบและไม่รายงานความคืบหน้า = ถือว่าค้าง ปล่อยให้ lease หมด
 */
export const JOB_HEARTBEAT_MS = 60_000;
export const JOB_AUTO_HEARTBEAT_MAX_MS = 60 * 60_000;

/** งานที่ client เห็น (`publicEvent`) เก็บ 7 วันหลังจบ แล้วลบ — `GET /v1/jobs/{id}` ตอบ 404 (docs/04 G1 "job เก็บ 7 วัน") */
export const PUBLIC_JOB_RETENTION_DAYS = 7;

/** ctx.tx ของงาน `outsideTransaction` — ใช้แล้วล้มทันที (กันเผลอ query นอก transaction ที่ไม่มี RLS context) */
const NO_TX = new Proxy({} as Tx, {
  get() {
    throw new Error('job runs outsideTransaction — use ctx.withTx()');
  },
});

/**
 * Job framework (ST0-T11, plan/02 T-06): ใช้ PostgreSQL เป็นคิว ไม่มี Redis
 * - enqueue อยู่ใน transaction ของ request (งานไม่หลุดถ้า request rollback)
 * - claim ข้าม tenant ด้วย role platform + FOR UPDATE SKIP LOCKED
 * - round-robin: เลือก tenant ที่ถูกหยิบงานล่าสุดนานที่สุดก่อน (fairness — docs/02 §4)
 * - handler รันใน transaction ของ tenant นั้น (RLS ทำงานเหมือน request ปกติ)
 */
@Injectable()
export class JobQueue {
  private readonly logger = new Logger('JobQueue');
  private readonly handlers = new Map<string, JobHandler>();
  /** งานที่ต้องเปิดฟีเจอร์ของ tenant (ST1-T18) — tenant ที่ปิดฟีเจอร์ถูกข้าม (A5 "ตรวจซ้ำใน cron job") */
  private readonly features = new Map<string, string>();
  private readonly opts = new Map<string, JobTypeOptions>();
  /** งานที่ process นี้กำลังทำ (คืนให้ worker อื่นตอนปิด — `releaseInFlight`) */
  private readonly inFlight = new Map<string, Job>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly db: DbService,
    @Optional() private readonly entitlements?: EntitlementService,
    @Optional() private readonly notifications?: NotificationService,
  ) {}

  register(type: string, handler: JobHandler, opts: JobTypeOptions = {}): void {
    if (this.handlers.has(type)) throw new Error(`job handler '${type}' already registered`);
    this.handlers.set(type, handler);
    if (opts.feature) this.features.set(type, opts.feature);
    this.opts.set(type, opts);
  }

  async enqueue(
    tx: Tx,
    input: {
      tenantId: string;
      type: string;
      payload?: object;
      runAt?: Date;
      maxAttempts?: number;
      notify?: JobNotify;
    },
  ) {
    // `_notify` มาจากตัวเลือก notify เท่านั้น (payload จากผู้ใช้ปลอมผู้รับไม่ได้) และตรวจตั้งแต่ตอนสั่งงาน
    const rest: Record<string, unknown> = { ...(input.payload ?? {}) };
    delete rest._notify;
    if (input.notify) {
      const n = input.notify;
      if (!/^[0-9a-f-]{36}$/i.test(n.userId)) throw new Error('job notify.userId must be a uuid');
      if (!n.label.trim()) throw new Error('job notify.label is required');
      if (n.link !== undefined && !/^\/(?![/\\])[^\s\\]*$/.test(n.link))
        throw new Error('job notify.link must be an internal path starting with /');
    }
    const payload = { ...rest, ...(input.notify ? { _notify: input.notify } : {}) };
    return tx.job.create({
      data: {
        tenantId: input.tenantId,
        type: input.type,
        payload: payload as any,
        ...(input.runAt ? { runAt: input.runAt } : {}),
        maxAttempts: input.maxAttempts ?? 3,
      },
    });
  }

  /**
   * งานที่ใช้ครบจำนวนครั้งแล้วแต่ยังไม่จบ → FAILED ไม่หยิบวนไม่จบ (review 12 ธ.ค. M2 — แบบเดียวกับคิวอีเมล/ข้อความ/outbox):
   * - ค้าง RUNNING เกิน lease (worker ตาย/ถูก kill ระหว่างทำ) → `lease_expired`
   * - PENDING ที่ครบครั้งแล้ว (ไม่ควรมี — กันไว้เพราะ claim ไม่หยิบแถวแบบนี้) → `attempts_exhausted`
   * ปิดสถานะ + `onFinalFailure` + `job.completed` ใน transaction เดียว (`failFinal`) — worker ตายกลางทาง = แถวยังเข้าเงื่อนไขเดิม รอบถัดไปทำใหม่
   */
  async failExpired(): Promise<number> {
    const rows = await this.prisma.platform.$queryRaw<Job[]>`
      SELECT id, tenant_id AS "tenantId", type, status, payload, progress,
             attempts, max_attempts AS "maxAttempts", started_at AS "startedAt"
        FROM job
       WHERE attempts >= max_attempts
         AND ((status = 'RUNNING' AND locked_until < now()) OR (status = 'PENDING' AND run_at <= now()))
       ORDER BY updated_at
       LIMIT 20`;
    let n = 0;
    for (const job of rows) {
      const running = job.status === 'RUNNING';
      const done = await this.failFinal(
        job,
        running
          ? Prisma.sql`status = 'RUNNING' AND locked_until < now() AND attempts >= max_attempts`
          : Prisma.sql`status = 'PENDING' AND attempts >= max_attempts`,
        running ? 'lease_expired' : 'attempts_exhausted',
        running
          ? 'worker stopped while running this job (lease expired)'
          : 'job has no attempts left',
      ).catch((e) => {
        this.logger.error(`job ${job.id} final failure handling failed: ${String(e)}`);
        return false;
      });
      if (!done) continue;
      n++;
      this.logger.warn(
        `job ${job.id} (${job.type}) ${running ? 'lease expired' : 'out of attempts'} on attempt ${job.attempts}/${job.maxAttempts} — failed`,
      );
    }
    return n;
  }

  /**
   * ปิดงานเป็น FAILED ครั้งสุดท้ายโดยไม่ผ่าน handler (lease หมด / ปิด worker ตอนครบครั้ง) — **transaction เดียว** (review 12 ธ.ค. รอบ 2 ข้อ 5):
   * เปลี่ยนสถานะ (เฉพาะแถวที่ยังเข้า `guard` — worker เดียวเท่านั้นที่ได้) + `onFinalFailure` ของโมดูลเจ้าของ + `job.completed`
   * → ไม่มีช่วงที่งานเป็น FAILED แล้วแต่การนำเข้า/ส่งออกยังค้าง "กำลังทำ" · `onFinalFailure` ล้ม = rollback แล้วปิดงาน + ยิง event
   * โดยไม่มี hook (เหมือนทาง handler throw — งานต้องจบ ไม่วนลองไม่สิ้นสุด) · คืน true เมื่อเป็นผู้ปิด
   */
  private async failFinal(
    job: Job,
    guard: Prisma.Sql,
    code: string,
    message: string,
  ): Promise<boolean> {
    const o = this.opts.get(job.type);
    const err = new Error(code);
    const flip = (tx: Tx) => tx.$executeRaw`
      UPDATE job SET status = 'FAILED', finished_at = now(), locked_until = NULL, updated_at = now(),
                     error = jsonb_build_object('code', ${code}, 'message', ${message})
       WHERE id = ${job.id}::uuid AND ${guard}`;
    const close = (withHook: boolean) =>
      this.db.withTenant(job.tenantId, async (tx) => {
        if ((await flip(tx)) !== 1) return false;
        if (withHook && o?.onFinalFailure)
          await o.onFinalFailure({ tenantId: job.tenantId, job, tx, error: err });
        if (o?.publicEvent) await this.emitCompleted(tx, job.id);
        return true;
      });
    let done: boolean;
    try {
      done = await close(true);
    } catch (e) {
      if (!o?.onFinalFailure) throw e;
      this.logger.warn(`job ${job.id} onFinalFailure failed: ${String(e)}`);
      done = await close(false);
    }
    if (done) await this.notifyDone(job, 'job.failed');
    return done;
  }

  /**
   * หยิบงาน 1 ชิ้น (คืน null ถ้าไม่มี) — หลาย slot/หลาย process เรียกพร้อมกันได้:
   * หยิบทีละรายภายใต้ advisory lock (transaction สั้น) → นับงานที่กำลังรันของ tenant ถูกเสมอ
   * tenant ที่มีงานกำลังรัน (lease ยังไม่หมด) ครบ `JOB_MAX_RUNNING_PER_TENANT` แล้ว = ข้ามไป tenant อื่น
   */
  async claim(leaseMs = JOB_LEASE_MS): Promise<Job | null> {
    await this.failExpired();
    const rows = await this.prisma.platform.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${CLAIM_LOCK_NS}::int, 0)`;
      return tx.$queryRaw<Job[]>`
      WITH busy AS (
        -- tenant ที่มีงานกำลังรันครบเพดานแล้ว (แถว RUNNING มีน้อย — ใช้ index status)
        SELECT r.tenant_id FROM job r
         WHERE r.status = 'RUNNING' AND r.locked_until >= now()
         GROUP BY r.tenant_id HAVING count(*) >= ${JOB_MAX_RUNNING_PER_TENANT}
      ),
      candidate AS (
        SELECT j.id
          FROM job j
          LEFT JOIN LATERAL (
            SELECT max(x.started_at) AS last_started FROM job x WHERE x.tenant_id = j.tenant_id
          ) t ON true
         WHERE ((j.status = 'PENDING' AND j.run_at <= now() AND j.attempts < j.max_attempts)
             OR (j.status = 'RUNNING' AND j.locked_until < now() AND j.attempts < j.max_attempts))
           AND NOT EXISTS (SELECT 1 FROM busy b WHERE b.tenant_id = j.tenant_id)
         ORDER BY t.last_started ASC NULLS FIRST, j.run_at ASC, j.created_at ASC
         FOR UPDATE OF j SKIP LOCKED
         LIMIT 1
      )
      UPDATE job SET status = 'RUNNING', started_at = clock_timestamp(), attempts = attempts + 1,
                     locked_until = now() + (${leaseMs}::int * interval '1 millisecond'), updated_at = now()
        FROM candidate WHERE job.id = candidate.id
      RETURNING job.id, job.tenant_id AS "tenantId", job.type, job.status, job.payload, job.progress,
                job.attempts, job.max_attempts AS "maxAttempts", job.started_at AS "startedAt"`;
    });
    return rows[0] ?? null;
  }

  /** หยิบแล้วรัน 1 ชิ้น — คืน true ถ้ามีงานให้ทำ */
  async runOnce(): Promise<boolean> {
    const job = await this.claim();
    if (!job) return false;
    this.inFlight.set(job.id, job);
    // ต่อ lease ระหว่างทำ (worker ยังอยู่ = งานไม่ถูกหยิบซ้ำ/ไม่ถูกปิดเป็น lease_expired) — หยุดต่อเองเมื่อเกินเพดาน
    const startedMs = Date.now();
    const beat = setInterval(() => {
      if (Date.now() - startedMs > JOB_AUTO_HEARTBEAT_MAX_MS) return;
      this.extendLease(job).catch((e) =>
        this.logger.warn(`job ${job.id} heartbeat failed: ${String(e)}`),
      );
    }, JOB_HEARTBEAT_MS);
    beat.unref?.();
    try {
      await this.run(job);
    } finally {
      clearInterval(beat);
      this.inFlight.delete(job.id);
    }
    return true;
  }

  /** จำนวนงานที่ process นี้กำลังทำ */
  get active(): number {
    return this.inFlight.size;
  }

  /**
   * ปิด worker แล้วงานยังไม่จบในเวลาที่รอ (เรียกเป็นขั้นสุดท้ายก่อนจบ process เท่านั้น):
   * - ยังเหลือครั้ง → คืนเป็น PENDING ให้ worker อื่นหยิบได้ทันที (ไม่ต้องรอ lease 5 นาที) · `attempts` คงเดิม: รอบใหม่ได้เลขครั้งถัดไป
   *   → ผลของรอบที่ถูกทิ้ง (ถ้ายังเขียนทัน) ถูกกันด้วยเลขครั้ง (fencing เดิม)
   * - ครบครั้งแล้ว (เช่น `maxAttempts: 1`) → FAILED `worker_shutdown` + ทางล้มครั้งสุดท้าย (`failFinal`) — ไม่รันซ้ำทุกครั้งที่ deploy
   *   และงานที่ทำ worker ล่มไม่วนไม่จบ (review 12 ธ.ค. รอบ 2 ข้อ 1)
   */
  async releaseInFlight(): Promise<{ released: number; failed: number }> {
    const out = { released: 0, failed: 0 };
    for (const job of [...this.inFlight.values()]) {
      if (job.attempts < job.maxAttempts) {
        out.released += await this.prisma.platform.$executeRaw`
          UPDATE job SET status = 'PENDING', locked_until = NULL, run_at = now(), updated_at = now(),
                 error = jsonb_build_object('code', 'worker_shutdown', 'message', 'worker stopped — job released for another run')
           WHERE id = ${job.id}::uuid AND status = 'RUNNING' AND attempts = ${job.attempts} AND attempts < max_attempts`;
        continue;
      }
      const failed = await this.failFinal(
        job,
        Prisma.sql`status = 'RUNNING' AND attempts = ${job.attempts}`,
        'worker_shutdown',
        'worker stopped while running this job — no attempts left',
      ).catch((e) => {
        this.logger.error(`job ${job.id} final failure handling failed: ${String(e)}`);
        return false;
      });
      if (failed) out.failed++;
    }
    return out;
  }

  private async extendLease(job: Job): Promise<void> {
    await this.prisma.platform.$executeRaw`
      UPDATE job SET locked_until = GREATEST(locked_until, now() + (${JOB_LEASE_MS}::int * interval '1 millisecond')),
             updated_at = now()
       WHERE id = ${job.id}::uuid AND status = 'RUNNING' AND attempts = ${job.attempts}`;
  }

  /** รันงานที่หยิบมาแล้ว 1 ชิ้นจนจบ (สำเร็จ / ตั้งรอบลองใหม่ / ล้มครั้งสุดท้าย) */
  private async run(job: Job): Promise<void> {
    const handler = this.handlers.get(job.type);
    const feature = this.features.get(job.type);
    if (feature && this.entitlements && !(await this.entitlements.enabled(job.tenantId, feature))) {
      // ฟีเจอร์ถูกปิดหลังสร้างงาน (เช่น หมดแพ็กเกจ) → ข้าม ไม่ทำงานให้ tenant นั้น
      const r = await this.prisma.platform.job.updateMany({
        where: { id: job.id, status: 'RUNNING', attempts: job.attempts },
        data: {
          status: 'SKIPPED',
          finishedAt: new Date(),
          lockedUntil: null,
          error: { code: 'feature_not_in_plan', featureKey: feature },
        },
      });
      if (r.count === 1) await this.notifyDone(job, 'job.skipped');
      return;
    }
    try {
      if (!handler) throw new Error(`no handler for job type '${job.type}'`);
      const o = this.opts.get(job.type);
      const base = {
        tenantId: job.tenantId,
        job,
        progress: (p: number) => this.setProgress(job, p),
        withTx: <T>(fn: (tx: Tx) => Promise<T>) =>
          this.db.withTenant(job.tenantId, fn, o?.timeoutMs),
      };
      const result = o?.outsideTransaction
        ? await handler({ ...base, tx: NO_TX })
        : await this.db.withTenant(job.tenantId, (tx) => handler({ ...base, tx }), o?.timeoutMs);
      const out = result instanceof JobOutcome ? result : new JobOutcome(result);
      // เขียนผลเฉพาะถ้ายังเป็นรอบที่เราหยิบ (lease หมดแล้ว worker อื่นหยิบซ้ำได้) — กันแจ้งเตือนซ้ำ/ทับผลกัน
      const done = await this.finish(job, true, {
        status: out.status,
        progress: 100,
        result: (out.result ?? null) as any,
        finishedAt: new Date(),
        lockedUntil: null,
      });
      if (done.count === 1) await this.notifyDone(job, 'job.succeeded');
    } catch (err) {
      const retry = job.attempts < job.maxAttempts;
      this.logger.warn(
        `job ${job.id} (${job.type}) failed attempt ${job.attempts}: ${String(err)}`,
      );
      // ล้มครั้งสุดท้าย: job.completed ยิงหลัง onFinalFailure (ข้างล่าง) — ไม่ใช่พร้อมปิดสถานะงาน
      const done = await this.finish(
        job,
        false,
        retry
          ? {
              status: 'PENDING',
              runAt: new Date(
                Date.now() +
                  (this.opts.get(job.type)?.retryDelaysMs?.[job.attempts - 1] ??
                    2 ** job.attempts * 1000),
              ),
              lockedUntil: null,
              error: { message: String(err) },
            }
          : {
              status: 'FAILED',
              finishedAt: new Date(),
              lockedUntil: null,
              error: { message: String(err) },
            },
      );
      if (!retry && done.count === 1) await this.afterFinalFailure(job, err);
    }
  }

  /**
   * หลังปิดงานเป็น FAILED ครั้งสุดท้าย (handler throw ครั้งสุดท้าย หรือ lease หมดเมื่อครบจำนวนครั้ง — `failExpired`):
   * โมดูลเจ้าของปิดสถานะของตัวเอง (`onFinalFailure`) → `job.completed` → แจ้งผู้สั่ง
   */
  private async afterFinalFailure(job: Job, err: unknown): Promise<void> {
    const onFail = this.opts.get(job.type)?.onFinalFailure;
    const pub = !!this.opts.get(job.type)?.publicEvent;
    // ST7-T06 (review): โมดูลเจ้าของปิดสถานะของตัวเอง (เช่น นำเข้า → FAILED) แล้วจึงยิง `job.completed` ใน transaction เดียวกัน
    // → ผู้รับ webhook เรียก API แล้วเห็นสถานะสุดท้ายแล้ว · onFinalFailure ล้ม = rollback แล้วยิง event แยก (งานจบจริงแล้ว)
    let emitted = false;
    if (onFail || pub)
      await this.db
        .withTenant(job.tenantId, async (tx) => {
          if (onFail) await onFail({ tenantId: job.tenantId, job, tx, error: err });
          if (pub) await this.emitCompleted(tx, job.id);
        })
        .then(() => {
          emitted = pub; // commit แล้วเท่านั้น
        })
        .catch((e) => this.logger.warn(`job ${job.id} onFinalFailure failed: ${String(e)}`));
    if (pub && !emitted)
      await this.db
        .withTenant(job.tenantId, (tx) => this.emitCompleted(tx, job.id))
        .catch((e) => this.logger.error(`job ${job.id} job.completed failed: ${String(e)}`));
    await this.notifyDone(job, 'job.failed');
  }

  /**
   * เขียนผลเฉพาะถ้ายังเป็นรอบที่เราหยิบ · `emit` (สำเร็จของงาน `publicEvent`) → domain_event `job.completed`
   * ใน transaction เดียวกัน (role platform — trigger สร้างคำสั่ง webhook ให้)
   */
  private async finish(job: Job, emit: boolean, data: Prisma.JobUpdateManyMutationInput) {
    const where = { id: job.id, status: 'RUNNING' as const, attempts: job.attempts };
    if (!emit || !this.opts.get(job.type)?.publicEvent)
      return this.prisma.platform.job.updateMany({ where, data });
    return this.prisma.platform.$transaction(async (tx) => {
      const r = await tx.job.updateMany({ where, data });
      if (r.count === 1) await this.emitCompleted(tx as unknown as Tx, job.id);
      return r;
    });
  }

  /** webhook `job.completed` (docs/01 §5.3) — payload ไม่มี result/error (ผู้รับเรียก GET /v1/jobs/{id}) */
  private async emitCompleted(tx: Tx, jobId: string): Promise<void> {
    const j = await tx.job.findUniqueOrThrow({ where: { id: jobId } });
    await tx.domainEvent.create({
      data: {
        tenantId: j.tenantId,
        type: 'job.completed',
        entityType: 'job',
        localId: j.id,
        // ST7-T06 (QA): data.object = JobDto เดียวกับ `GET /v1/jobs/{id}`
        snapshot: JSON.parse(JSON.stringify(toJobDto(j))) as Prisma.InputJsonValue,
        previousAttributes: { status: 'running' },
        requestId: null, // ไม่ได้มาจากคำขอ HTTP (envelope.request.id = null — docs/04 G1)
      },
    });
  }

  /**
   * ลบงานที่ client เห็น (ชนิดที่ลงทะเบียน `publicEvent`) ที่จบเกิน 7 วัน (ST7-T10) — worker เรียกวันละครั้ง (role platform)
   * งานระบบ (เตือน/ค่าเสื่อม/ดึง connector) ไม่ลบ: scheduler ใช้ประวัติ job กันสร้างซ้ำ (เช่น ค่าเสื่อมมองย้อน 70 วัน)
   */
  async purgeExpired(now = new Date()): Promise<number> {
    const types = [...this.opts].filter(([, o]) => o.publicEvent).map(([t]) => t);
    if (!types.length) return 0;
    const cutoff = new Date(now.getTime() - PUBLIC_JOB_RETENTION_DAYS * 24 * 60 * 60 * 1000);
    const r = await this.prisma.platform.job.deleteMany({
      where: {
        type: { in: types },
        status: { in: ['SUCCEEDED', 'SUCCEEDED_WITH_ERRORS', 'FAILED', 'SKIPPED'] },
        finishedAt: { lt: cutoff },
      },
    });
    return r.count;
  }

  /** แจ้งผลแยก transaction — แจ้งไม่สำเร็จไม่ทำให้สถานะงานเปลี่ยน */
  private async notifyDone(
    job: Job,
    template: 'job.succeeded' | 'job.failed' | 'job.skipped',
  ): Promise<void> {
    const n = (job.payload as { _notify?: JobNotify } | null)?._notify;
    if (!n || !this.notifications || typeof n.userId !== 'string' || typeof n.label !== 'string')
      return;
    const svc = this.notifications;
    await this.db
      .withTenant(job.tenantId, (tx) =>
        svc.notify(tx, {
          tenantId: job.tenantId,
          to: { userIds: [n.userId] },
          template,
          vars: { label: n.label },
          ...(n.link ? { link: n.link } : {}),
          entity: { type: 'job', id: encodeId('job', job.id) },
        }),
      )
      .catch((e) => this.logger.warn(`job ${job.id} notify failed: ${String(e)}`));
  }

  /**
   * ความคืบหน้า + ต่อ lease (heartbeat — ST7-T10): งานที่รายงานความคืบหน้ายังมีชีวิต → `locked_until` = now() + lease
   * (เวลาของฐาน เหมือนตอน claim) · เฉพาะรอบที่เราหยิบ (RUNNING + attempts เดิม) — worker อื่นหยิบซ้ำแล้วไม่ไปต่อให้
   */
  private async setProgress(job: Job, pct: number): Promise<void> {
    const p = Math.max(0, Math.min(99, Math.round(pct)));
    await this.prisma.platform.$executeRaw`
      UPDATE job SET progress = ${p},
             locked_until = GREATEST(locked_until, now() + (${JOB_LEASE_MS}::int * interval '1 millisecond')),
             updated_at = now()
       WHERE id = ${job.id}::uuid AND status = 'RUNNING' AND attempts = ${job.attempts}`;
  }
}

/** scheduler รายเวลาแบบเบา: ทุก everyMs สร้างงานให้ทุก tenant ที่ resolveTenants คืน (ใช้ใน worker) */
export interface ScheduleSpec {
  name: string;
  everyMs: number;
  type: string;
  resolveTenants: () => Promise<string[]>;
}
