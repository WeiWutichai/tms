import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { scopeAllows } from '@tms/domain';
import { Clock } from '../../common/clock';
import { requestContext } from '../../common/request-context';
import { DbService, type Tx } from '../../db/db.service';
import { PrismaService } from '../../db/prisma.service';
import { JobQueue } from '../../jobs/job-queue.service';
import { EntitlementService } from '../entitlements/entitlement.service';
import { MaintenanceService } from '../maintenance/maintenance.service';
import { NotificationService } from '../notifications/notification.service';
import type { PmDueDigestItem } from '../notifications/templates';
import { JOB_TENANT_STATUSES, canRunJobs } from '../tenants/tenant-status';
import { bangkokToday, isRealDate } from '../vehicle-documents/expiry';
import { DIGEST_MAX_ITEMS, RUN_FROM_HOUR_BKK } from './expiry-reminder.service';

export const PM_REMINDER_JOB = 'maintenance.pm_due';
/** สมุดเตือน (expiry_reminder) — 1 แถวต่อผู้รับต่อวัน (entity = บริษัท) แบบเดียวกับ DO ยังไม่วางบิล (D-71) */
const ENTITY = 'TENANT';
const LEVEL = 'PM_DAILY';
/** ผู้รับ = ผู้เปิดใบสั่งซ่อมได้ (ปุ่ม "สร้างใบสั่งซ่อม" ในปฏิทินซ่อมบำรุง) — ไม่มี role fleet แยกใน A3 */
const RECIPIENT_SCOPE = 'work-orders:write';
/** ฟีเจอร์แพ็กเกจของปฏิทินซ่อมบำรุง (nav `fcal` — LOCK `fleet`) */
const FEATURE = 'fleet';
const LINK = '/fleet/maintenance';

type WithTx = <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;

export interface PmDigestCounts {
  overdue: number;
  dueSoon: number;
  items: PmDueDigestItem[];
}

export interface PmReminderRunResult {
  day: string;
  overdue: number;
  dueSoon: number;
  recipients: number;
  digests: number;
  failedRecipients: number;
}

const toDate = (d: string) => new Date(`${d}T00:00:00Z`);

/**
 * แจ้งเตือนครบกำหนดซ่อมบำรุง (PM) รายวัน (spec/06 FLT-064 "แจ้งเตือนรายวัน (in-app + LINE/อีเมล ตามตั้งค่า) ถึง fleet:
 * สรุปรายการเข้า 'ครบใน 7 วัน' ใหม่และ 'เลยกำหนด'") — แบบเดียวกับเตือน DO ยังไม่วางบิล (ST9-T06 / D-71)
 *
 * - worker เรียก `scheduleDue()` ทุก 10 นาที → ตั้งแต่ 08:00 เวลาไทย สร้าง job 1 ชิ้น/tenant/วัน (advisory lock) · เฉพาะ tenant live
 * - ฟีเจอร์แพ็กเกจ `fleet` ปิด = ไม่ส่ง · ชุดรายการ = `GET /v1/maintenance-schedules/due` สถานะ `OVERDUE` + `DUE_SOON`
 *   (ช่วงเตือนของแผน FLT-060 — งานที่มีใบสั่งซ่อมแล้ว (`SCHEDULED`) ไม่นับ) [DECISION — lead 5 ธ.ค. 2569 spec/12 §3]
 * - ส่งทุกเช้าที่ยังมีงานครบ/เกินกำหนด (ไม่ใช่เฉพาะ "ใหม่" — แบบ D-71) · ไม่มีงาน = ไม่ส่ง
 * - ผู้รับ = ผู้ใช้ ACTIVE ที่มี `work-orders:write` · ทีละคน: จองสมุดเตือน 1 แถว/คน/วัน (ON CONFLICT DO NOTHING) → ข้อความตามการตั้งค่า
 *   event `maintenance.due` (กระดิ่ง/อีเมล) · LINE ทีมภายใน = P1 (ยังไม่ส่ง) · ภายในเท่านั้น (ไม่ลง audit)
 */
@Injectable()
export class PmReminderService implements OnModuleInit {
  private readonly logger = new Logger('PmReminderService');

  constructor(
    private readonly prisma: PrismaService,
    private readonly db: DbService,
    private readonly queue: JobQueue,
    private readonly notifications: NotificationService,
    private readonly maintenance: MaintenanceService,
    private readonly entitlements: EntitlementService,
    private readonly clock: Clock,
  ) {}

  onModuleInit() {
    this.queue.register(
      PM_REMINDER_JOB,
      async ({ tenantId, job, withTx }) => {
        const p = (job.payload ?? {}) as { day?: unknown };
        const today =
          typeof p.day === 'string' && isRealDate(p.day) ? p.day : bangkokToday(this.clock.now());
        const r = await this.runJob(tenantId, today, withTx);
        if ('skipped' in r) return r;
        if (r.failedRecipients > 0)
          throw new Error(
            `PM digest failed for ${r.failedRecipients} recipient(s) — retrying (${r.digests} delivered)`,
          );
        return r;
      },
      { outsideTransaction: true },
    );
  }

  /** สร้าง job ของวันนี้ให้ทุก tenant ที่ยังไม่มี (เรียกซ้ำได้ — ก่อน 08:00 เวลาไทยไม่ทำอะไร) */
  async scheduleDue(now: Date = this.clock.now()): Promise<number> {
    const bkk = new Date(now.getTime() + 7 * 3600_000);
    if (bkk.getUTCHours() < RUN_FROM_HOUR_BKK) return 0;
    const today = bangkokToday(now);
    return this.prisma.platform.$transaction(async (db) => {
      await db.$executeRaw`SELECT pg_advisory_xact_lock(8, hashtext(${PM_REMINDER_JOB}))`;
      const tenants = await db.tenant.findMany({
        where: { status: { in: [...JOB_TENANT_STATUSES] }, mode: 'live' },
        select: { id: true },
        orderBy: { createdAt: 'asc' },
      });
      if (!tenants.length) return 0;
      const existing = await db.job.findMany({
        where: {
          tenantId: { in: tenants.map((t) => t.id) },
          type: PM_REMINDER_JOB,
          createdAt: { gte: new Date(Math.min(now.getTime(), Date.now()) - 3 * 86_400_000) },
          payload: { path: ['day'], equals: today },
        },
        select: { tenantId: true },
      });
      const done = new Set(existing.map((j) => j.tenantId));
      const todo = tenants.filter((t) => !done.has(t.id));
      for (const t of todo)
        await this.queue.enqueue(db as never as Tx, {
          tenantId: t.id,
          type: PM_REMINDER_JOB,
          payload: { day: today },
        });
      return todo.length;
    });
  }

  private async tenantActive(tenantId: string): Promise<boolean> {
    const t = await this.prisma.platform.tenant.findUnique({
      where: { id: tenantId },
      select: { status: true },
    });
    return canRunJobs(t?.status);
  }

  /** งานของ job: บริษัทใช้งานไม่ได้ / แพ็กเกจไม่มี `fleet` = ข้าม */
  async runJob(
    tenantId: string,
    today: string,
    withTx: WithTx = (fn) => this.db.withTenant(tenantId, fn),
  ): Promise<PmReminderRunResult | { skipped: string; day: string }> {
    if (!(await this.tenantActive(tenantId))) return { skipped: 'tenant_inactive', day: today };
    if (!(await this.entitlements.enabled(tenantId, FEATURE)))
      return { skipped: 'feature_not_in_plan', day: today };
    return this.runForTenant(tenantId, today, withTx);
  }

  /** ยอดของวัน — ชุดเดียวกับปฏิทินซ่อมบำรุง (`MaintenanceService.due`) ในบริบทของงานระบบ */
  async counts(tx: Tx, tenantId: string): Promise<PmDigestCounts> {
    const due = await requestContext.run(
      {
        requestId: `pm-reminder:${tenantId}`,
        tenantId,
        actorId: 'system:pm-reminder',
        principalType: 'system',
        scopes: [],
        locale: 'th',
        tx,
      },
      () => this.maintenance.due({ status: 'OVERDUE,DUE_SOON' }),
    );
    const rows = due.data.filter(
      (d): d is typeof d & { status: 'OVERDUE' | 'DUE_SOON' } =>
        d.status === 'OVERDUE' || d.status === 'DUE_SOON',
    );
    // เกินกำหนดก่อน แล้วตามวันครบกำหนด (ลำดับเดิมของ due())
    const ordered = [
      ...rows.filter((r) => r.status === 'OVERDUE'),
      ...rows.filter((r) => r.status === 'DUE_SOON'),
    ];
    return {
      overdue: rows.filter((r) => r.status === 'OVERDUE').length,
      dueSoon: rows.filter((r) => r.status === 'DUE_SOON').length,
      items: ordered.slice(0, DIGEST_MAX_ITEMS).map((r) => ({
        plate: r.vehicle.plate,
        plan: r.plan.name,
        status: r.status,
        dueBy: r.dueBy,
        remainingKm: r.remainingKm,
        remainingDays: r.remainingDays,
      })),
    };
  }

  /** งานของ tenant ณ วัน `today` (YYYY-MM-DD เวลาไทย) */
  async runForTenant(
    tenantId: string,
    today: string,
    withTx: WithTx = (fn) => this.db.withTenant(tenantId, fn),
  ): Promise<PmReminderRunResult> {
    const c = await withTx((tx) => this.counts(tx, tenantId));
    const result: PmReminderRunResult = {
      day: today,
      overdue: c.overdue,
      dueSoon: c.dueSoon,
      recipients: 0,
      digests: 0,
      failedRecipients: 0,
    };
    if (c.overdue + c.dueSoon === 0) return result;
    const users = await withTx((tx) => this.recipients(tx, tenantId));
    result.recipients = users.length;
    for (const userId of users) {
      try {
        if (await withTx((tx) => this.deliver(tx, tenantId, today, userId, c))) result.digests += 1;
      } catch (e) {
        result.failedRecipients += 1;
        this.logger.warn(
          `tenant ${tenantId} ${today}: PM digest for user ${userId} failed — retry: ${String(e)}`,
        );
      }
    }
    if (result.digests || result.failedRecipients)
      this.logger.log(`tenant ${tenantId} ${today}: PM due ${JSON.stringify(result)}`);
    return result;
  }

  /** ACTIVE + role ที่มี `work-orders:write` */
  private async recipients(tx: Tx, tenantId: string): Promise<string[]> {
    const roles = await tx.role.findMany({
      where: { tenantId },
      select: { id: true, permissions: true },
    });
    const ok = roles.filter((r) => scopeAllows(r.permissions, RECIPIENT_SCOPE)).map((r) => r.id);
    if (!ok.length) return [];
    const links = await tx.userRole.findMany({
      where: { tenantId, roleId: { in: ok } },
      select: { userId: true },
    });
    const users = await tx.appUser.findMany({
      where: {
        tenantId,
        id: { in: [...new Set(links.map((l) => l.userId))] },
        status: 'ACTIVE',
        deletedAt: null,
      },
      select: { id: true },
    });
    return users.map((u) => u.id).sort();
  }

  /** จองสมุดเตือนวันนี้ของผู้รับคนนี้ แล้วแจ้ง 1 ฉบับ — คืน true เมื่อส่ง (จองไม่ได้ = ส่งแล้ววันนี้) */
  private async deliver(
    tx: Tx,
    tenantId: string,
    today: string,
    userId: string,
    c: PmDigestCounts,
  ): Promise<boolean> {
    const claimed = await tx.expiryReminder.createMany({
      data: [
        {
          tenantId,
          entityType: ENTITY,
          entityId: tenantId,
          level: LEVEL,
          expiresOn: toDate(today),
          recipientId: userId,
          sentOn: toDate(today),
        },
      ],
      skipDuplicates: true,
    });
    if (!claimed.count) return false;
    await this.notifications.notify(tx, {
      tenantId,
      to: { userIds: [userId] },
      template: 'maintenance.pm_due',
      vars: {
        overdue: c.overdue,
        dueSoon: c.dueSoon,
        more: Math.max(0, c.overdue + c.dueSoon - c.items.length),
        items: c.items,
      },
      link: LINK,
    });
    return true;
  }
}
