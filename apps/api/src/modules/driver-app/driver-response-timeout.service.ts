import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { AuditService } from '../../audit/audit.service';
import { Clock } from '../../common/clock';
import { encodeId } from '../../common/ids';
import { requestContext } from '../../common/request-context';
import { DbService, type Tx } from '../../db/db.service';
import { PrismaService } from '../../db/prisma.service';
import { JobQueue } from '../../jobs/job-queue.service';
import { NotificationEvents } from '../notifications/notification-events';
import { INTERNAL_JOB_TENANT_STATUSES } from '../tenants/tenant-status';
import { DRIVER_RESPONSE_WINDOW_MS } from './driver-ops.dto';

export const DRIVER_RESPONSE_TIMEOUT_JOB = 'driver_trip_response.timeouts';
/** worker ตรวจทุก 1 นาที (เหมือนข้อเสนองานรถร่วม — spec/03 PLN-154) */
export const DRIVER_RESPONSE_TIMEOUT_EVERY_MS = 60_000;
const ACTOR = 'system:driver-response-timeout';
const BATCH = 200;
const WINDOW_SEC = DRIVER_RESPONSE_WINDOW_MS / 1000;

type WithTx = <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;

/**
 * P2D-ST6-T03 ข้อยกเว้นหมดเวลาตอบรับงาน (spec/04 §10 "หมดเวลา 30 นาที" · plan/14 "หมดเวลา → ข้อยกเว้นให้ผู้จัดรถ" · DR-03)
 * - เฉพาะบริษัทที่เปิด `driverApp.requireAcceptance` · เที่ยว DISPATCHED ที่ปล่อยงานเกิน 30 นาที · คนขับหลักยังไม่ตอบ
 * - แจ้งผู้จ่ายงาน (`trips:dispatch`, ในระบบ) **1 ครั้งต่อเที่ยว × คนขับ**: แถว `driver_trip_response_timeout` (unique — สอง worker
 *   / รันซ้ำ = แจ้งครั้งเดียว) + audit `trip.driver_no_response` ใน transaction เดียวกัน · ไม่เปลี่ยนสถานะเที่ยว (DR-03)
 * - คำตอบที่มาหลังเวลา ยังรับได้ (`driver_trip_response.late = true` — DriverOpsService.applyTripResponse)
 */
@Injectable()
export class DriverResponseTimeoutService implements OnModuleInit {
  private readonly logger = new Logger('DriverResponseTimeoutService');

  constructor(
    private readonly prisma: PrismaService,
    private readonly db: DbService,
    private readonly queue: JobQueue,
    private readonly notify: NotificationEvents,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  onModuleInit() {
    this.queue.register(
      DRIVER_RESPONSE_TIMEOUT_JOB,
      async ({ tenantId, job, withTx }) =>
        this.runForTenant(tenantId, this.clock.now(), withTx, `job:${job.id}`),
      { outsideTransaction: true },
    );
  }

  /** สร้าง job ให้ tenant ที่มีเที่ยวหมดเวลาตอบ (ยังไม่แจ้ง) และยังไม่มี job ค้าง — เรียกซ้ำได้ · คืนจำนวน job */
  async scheduleDue(now: Date = this.clock.now()): Promise<number> {
    return this.prisma.platform.$transaction(async (db) => {
      await db.$executeRaw`SELECT pg_advisory_xact_lock(8, hashtext(${DRIVER_RESPONSE_TIMEOUT_JOB}))`;
      const rows = await db.$queryRaw<{ tenant_id: string }[]>`
        SELECT DISTINCT tr.tenant_id
          FROM trip tr
          JOIN tenant t ON t.id = tr.tenant_id
          JOIN tenant_setting s ON s.tenant_id = tr.tenant_id
               AND s.key = 'driverApp.requireAcceptance' AND s.value = 'true'::jsonb
         WHERE tr.status = 'DISPATCHED'
           AND tr.driver_id IS NOT NULL
           AND tr.dispatched_at IS NOT NULL
           AND tr.dispatched_at + make_interval(secs => ${WINDOW_SEC}) <= ${now}
           AND t.status::text = ANY(${[...INTERNAL_JOB_TENANT_STATUSES]})
           AND NOT EXISTS (SELECT 1 FROM driver_trip_response r
                            WHERE r.tenant_id = tr.tenant_id AND r.trip_id = tr.id AND r.driver_id = tr.driver_id)
           AND NOT EXISTS (SELECT 1 FROM driver_trip_response_timeout x
                            WHERE x.tenant_id = tr.tenant_id AND x.trip_id = tr.id AND x.driver_id = tr.driver_id)`;
      if (!rows.length) return 0;
      const ids = rows.map((r) => r.tenant_id);
      const open = await db.job.findMany({
        where: {
          tenantId: { in: ids },
          type: DRIVER_RESPONSE_TIMEOUT_JOB,
          status: { in: ['PENDING', 'RUNNING'] },
        },
        select: { tenantId: true },
      });
      const busy = new Set(open.map((j) => j.tenantId));
      const todo = ids.filter((id) => !busy.has(id));
      for (const tenantId of todo)
        await this.queue.enqueue(db as unknown as Tx, {
          tenantId,
          type: DRIVER_RESPONSE_TIMEOUT_JOB,
          maxAttempts: 3,
        });
      return todo.length;
    });
  }

  /** งานของ tenant หนึ่ง ณ `now` — แต่ละเที่ยวเป็น transaction ของตัวเอง (RLS) · คืนจำนวนที่แจ้งรอบนี้ */
  async runForTenant(
    tenantId: string,
    now: Date,
    withTx: WithTx = (fn) => this.db.withTenant(tenantId, fn),
    requestId = `driver-response-timeout:${now.toISOString()}`,
  ): Promise<{ notified: number; failed: number }> {
    const enabled = await withTx(async (tx) => {
      const s = await tx.tenantSetting.findUnique({
        where: { tenantId_key: { tenantId, key: 'driverApp.requireAcceptance' } },
      });
      return s?.value === true;
    });
    const out = { notified: 0, failed: 0 };
    if (!enabled) return out; // ค่าตั้งปิด = ไม่มีผลข้างเคียง
    const cutoff = new Date(now.getTime() - DRIVER_RESPONSE_WINDOW_MS);
    const due = await withTx((tx) =>
      tx.trip.findMany({
        where: {
          status: 'DISPATCHED',
          driverId: { not: null },
          dispatchedAt: { not: null, lte: cutoff },
        },
        select: { id: true, driverId: true },
        orderBy: [{ dispatchedAt: 'asc' }, { id: 'asc' }],
        take: BATCH,
      }),
    );
    for (const t of due) {
      try {
        const done = await withTx((tx) =>
          this.inContext(tx, tenantId, requestId, () =>
            this.notifyNoResponse(tx, tenantId, t.id, t.driverId!, now),
          ),
        );
        if (done) out.notified++;
      } catch (e) {
        out.failed++;
        this.logger.warn(`trip ${t.id} (tenant ${tenantId}) response timeout failed: ${String(e)}`);
      }
    }
    return out;
  }

  /** แจ้งครั้งเดียวต่อเที่ยว × คนขับ — คืน true เมื่อรอบนี้เป็นผู้แจ้ง */
  async notifyNoResponse(
    tx: Tx,
    tenantId: string,
    tripId: string,
    driverId: string,
    now: Date,
  ): Promise<boolean> {
    const trip = await tx.trip.findUnique({
      where: { id: tripId },
      select: { status: true, driverId: true, dispatchedAt: true, tripNo: true },
    });
    if (!trip?.dispatchedAt || trip.status !== 'DISPATCHED' || trip.driverId !== driverId)
      return false;
    const respondBy = new Date(trip.dispatchedAt.getTime() + DRIVER_RESPONSE_WINDOW_MS);
    if (respondBy.getTime() > now.getTime()) return false;
    const answered = await tx.driverTripResponse.findFirst({
      where: { tripId, driverId },
      select: { id: true },
    });
    if (answered) return false;
    // จองสิทธิ์แจ้ง (unique) — แถวมีแล้ว = มีคนแจ้งไปแล้ว
    const claimed = await tx.$executeRaw`
      INSERT INTO driver_trip_response_timeout (id, tenant_id, trip_id, driver_id, respond_by, notified_at)
      VALUES (gen_random_uuid(), ${tenantId}::uuid, ${tripId}::uuid, ${driverId}::uuid, ${respondBy}, ${now})
      ON CONFLICT (tenant_id, trip_id, driver_id) DO NOTHING`;
    if (claimed !== 1) return false;
    const drv = await tx.driver.findUnique({ where: { id: driverId }, select: { name: true } });
    const minutes = Math.round(DRIVER_RESPONSE_WINDOW_MS / 60_000);
    await this.notify.driverTripNoResponse(tx, {
      tenantId,
      tripId,
      tripNo: trip.tripNo ?? encodeId('trip', tripId),
      driver: drv?.name ?? '',
      minutes,
    });
    await this.audit.record({
      action: 'trip.driver_no_response',
      entityType: 'trip',
      entityId: tripId,
      after: {
        driverId: encodeId('driver', driverId),
        respondBy: respondBy.toISOString(),
        minutes,
      },
    });
    return true;
  }

  /** job ไม่มี request context — ตั้งให้ audit/notification ทำงาน (ผู้กระทำ = ระบบ) */
  private inContext<T>(tx: Tx, tenantId: string, requestId: string, fn: () => Promise<T>) {
    return requestContext.run(
      {
        requestId,
        tenantId,
        actorId: ACTOR,
        principalType: 'system',
        scopes: [],
        locale: 'th',
        tx,
      },
      fn,
    );
  }
}
