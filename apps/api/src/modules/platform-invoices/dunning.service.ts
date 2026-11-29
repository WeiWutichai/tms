import { Injectable, Logger } from '@nestjs/common';
import { Prisma, type DunningReminder } from '@prisma/client';
import { BILLING_MANAGE_SCOPE, decimalFromSatang, satangFromDecimal } from '@tms/domain';
import { Clock } from '../../common/clock';
import { ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { PrismaService } from '../../db/prisma.service';
import { PlatformSettingsService } from '../../platform/platform-settings.service';
import { NotificationService } from '../notifications/notification.service';
import { TenantLifecycleService } from '../tenants/tenant-lifecycle.service';
import { dunningStageFirstDay, type DunningSettings } from '../tenants/tenant-status';
import { addDays, bangkokToday, daysBetween } from '../vehicle-documents/expiry';

type Tx = Prisma.TransactionClient;

/** สถานะที่ได้รับการเตือนตามตาราง (`dunning.reminderDays` มี 3 ช่วงนี้ — spec/01 §9) */
export const DUNNING_REMINDER_STAGES = ['past_due', 'read_only', 'suspended'] as const;
export type DunningReminderStage = (typeof DUNNING_REMINDER_STAGES)[number];
export type DunningSchedule = Record<DunningReminderStage, readonly number[]>;

/**
 * [DECISION — lead 29 พ.ย. 2569, ย้อนได้] ส่งเตือนตามตารางตั้งแต่ 08:00 เวลาไทย (แบบเดียวกับเตือนครบกำหนด/วันหมดอายุ — docs/04 I)
 * ไม่ส่งตอน 00:30 ที่ cron สถานะรัน · cron สถานะรันก่อนแล้วจึงตัดสินขั้นจากสถานะล่าสุด
 */
export const DUNNING_RUN_FROM_HOUR_BKK = 8;
/** ตัวอย่างเลขใบในข้อความ */
const MAX_INVOICE_NOS = 5;

/** ใบค้างที่เลยกำหนด ณ วันหนึ่ง (เรียงใบหลักก่อน) */
export interface OverdueSet {
  /** ใบค้างที่เก่าสุด — กำหนดวัน 0 ของ dunning */
  anchorId: string;
  /** วัน 0 = max(วันครบกำหนด, วันที่บันทึกตามเวลาไทย) ของใบหลัก (lead 28 พ.ย. 2569 — T02 review B2) */
  since: string;
  /** วันครบกำหนดที่เก่าสุดของใบค้าง — จำนวนวันที่แสดงในข้อความ (นับแบบเดียวกับ Console aging — QA minor 4) */
  oldestDue: string;
  invoiceNos: string[];
  count: number;
  /** ยอดค้างรวม (สตางค์) */
  outstanding: bigint;
}

/**
 * ขั้นเตือนอัตโนมัติที่ถึงกำหนด ณ วันที่ `days` (นับจากวัน 0) ในสถานะ `stage` — วันล่าสุดในตารางของช่วงนั้นที่ ≤ days
 * (cron หยุดไปหลายวัน = ส่งฉบับเดียวของขั้นล่าสุด ไม่ส่งย้อนทุกขั้น) · null = ยังไม่ถึงขั้นแรกของช่วง / สถานะนอกตาราง
 */
export function dueReminderDay(
  schedule: DunningSchedule,
  stage: string,
  days: number,
): number | null {
  const list = (schedule as Record<string, readonly number[] | undefined>)[stage];
  if (!list) return null;
  const hit = list.filter((d) => d <= days);
  return hit.length ? hit[hit.length - 1]! : null;
}

/** สถานะถัดไปของ dunning แบบใบแจ้งหนี้ + วันที่มีผล (วันแรกของช่วงถัดไป) */
export function nextDunningStage(
  stage: string,
  since: string,
  s: DunningSettings,
): { next: 'read_only' | 'suspended' | 'cancelled'; date: string } | null {
  const next =
    stage === 'past_due'
      ? 'READ_ONLY'
      : stage === 'read_only'
        ? 'SUSPENDED'
        : stage === 'suspended'
          ? 'CANCELLED'
          : null;
  if (!next) return null;
  return {
    next: next.toLowerCase() as 'read_only' | 'suspended' | 'cancelled',
    date: addDays(since, dunningStageFirstDay('invoice', next, s)),
  };
}

/** "1234567.50" → "1,234,567.50" (สตริง — ไม่ผ่าน float) */
export const groupThousands = (v: string) =>
  v.replace(/^(-?\d+)/, (w) => w.replace(/\B(?=(\d{3})+$)/g, ','));

/** ผลการกวาดรายวัน */
export interface DunningSweepResult {
  day: string;
  sent: number;
  failed: number;
}

/**
 * Dunning — เตือนค้างชำระค่าบริการ TMS (P1-ST3-T06 · spec/01 §9 `dunning.reminderDays`, §10.6 · D-45)
 * - cron รายวัน (ตั้งแต่ 08:00 เวลาไทย): tenant ที่ค้างชำระจากใบแจ้งหนี้ (past_due / read_only / suspended, `dunningKind = invoice`)
 *   วันที่เลยกำหนดตรงกับตารางของสถานะปัจจุบัน → อีเมล + ในแอปถึงผู้มีสิทธิ์จัดการแพ็กเกจ (billing.manage)
 * - ครั้งเดียวต่อขั้น: unique (ใบหลัก, วัน) ของแถว auto + row lock tenant แล้วตรวจซ้ำหลัง lock (สถานะ/ใบค้าง) ในธุรกรรมเดียวกับการแจ้ง
 * - ปุ่ม "ส่งเตือน" ใน Console (owner/finance) = แถว manual + เหตุผล + audit_log ของ tenant
 * - ค้างจากการหมด trial (`dunningKind = trial`) ไม่มีใบแจ้งหนี้ → ไม่เตือนตามตารางนี้ [DECISION — lead 29 พ.ย. 2569, ย้อนได้]
 */
@Injectable()
export class DunningService {
  private readonly logger = new Logger('DunningService');
  private sentDay: string | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: PlatformSettingsService,
    private readonly lifecycle: TenantLifecycleService,
    private readonly notifications: NotificationService,
    private readonly clock: Clock,
  ) {}

  private get db() {
    return this.prisma.platform;
  }

  /** worker เรียกทุก 10 นาที — ตั้งแต่ 08:00 เวลาไทยกวาดวันละครั้งต่อ process (รันซ้ำได้ ไม่ส่งซ้ำ) */
  async scheduleDue(now: Date = this.clock.now()): Promise<DunningSweepResult | null> {
    const bkkHour = new Date(now.getTime() + 7 * 3600_000).getUTCHours();
    if (bkkHour < DUNNING_RUN_FROM_HOUR_BKK) return null;
    const day = bangkokToday(now);
    if (this.sentDay === day) return null;
    const r = await this.sweep(now);
    if (!r.failed) this.sentDay = day;
    return r;
  }

  /** กวาดทุก tenant ที่อยู่ในช่วงค้างชำระจากใบแจ้งหนี้ ณ วันที่ของ `now` (เวลาไทย) */
  async sweep(now: Date = this.clock.now()): Promise<DunningSweepResult> {
    const day = bangkokToday(now);
    const all = await this.settings.all();
    const schedule = all['dunning.reminderDays'] as DunningSchedule;
    const tenants = await this.db.tenant.findMany({
      where: {
        // P1-ST3-T05 [DECISION — lead 29 พ.ย. 2569, ย้อนได้] cancelled (รวมลูกค้าที่ขอยกเลิกเองขณะมีใบค้าง) ไม่ได้เตือนอัตโนมัติ —
        // ใบค้างยังอยู่ใน Console "ค้างชำระ (aging)" ให้ฝ่ายการเงินติดตาม/ส่งเตือนด้วยมือ
        status: { in: ['PAST_DUE', 'READ_ONLY', 'SUSPENDED'] },
        mode: 'live',
        dunningKind: 'invoice',
      },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    const res: DunningSweepResult = { day, sent: 0, failed: 0 };
    for (const t of tenants) {
      try {
        if (await this.autoRemind(t.id, day, schedule, now)) res.sent += 1;
      } catch (e) {
        res.failed += 1;
        this.logger.warn(
          `tenant ${t.id} ${day}: dunning reminder failed — retry next run: ${String(e)}`,
        );
      }
    }
    if (res.sent || res.failed) this.logger.log(`dunning ${day}: ${JSON.stringify(res)}`);
    return res;
  }

  /** ขั้นอัตโนมัติของ tenant 1 ราย ณ `day` — คืนแถวที่เพิ่งส่ง หรือ null (ยังไม่ถึง/ส่งแล้ว/ชำระแล้ว) */
  async autoRemind(
    tenantId: string,
    day: string,
    schedule?: DunningSchedule,
    now: Date = this.clock.now(),
  ): Promise<DunningReminder | null> {
    const sch = schedule ?? (await this.settings.get<DunningSchedule>('dunning.reminderDays'));
    const s = await this.lifecycle.dunningSettings();
    return this.db.$transaction(
      async (tx) => {
        // row lock แล้วตรวจซ้ำ: การชำระ/ยกเลิกใบที่เกิดพร้อมกันชนะ (spec/01 §1.8) · cron หลาย process = รอกันที่ lock
        await tx.$queryRaw`SELECT id FROM tenant WHERE id = ${tenantId}::uuid FOR UPDATE`;
        const t = await tx.tenant.findUnique({ where: { id: tenantId } });
        if (!t || t.mode !== 'live' || t.dunningKind !== 'invoice') return null;
        const stage = t.status.toLowerCase();
        if (!(DUNNING_REMINDER_STAGES as readonly string[]).includes(stage)) return null;
        const ov = await this.overdue(tx, tenantId, day);
        if (!ov) return null;
        const step = dueReminderDay(sch, stage, daysBetween(ov.since, day));
        if (step === null) return null;
        // ช่วงค้างชำระเดียวกัน (tenant × วัน 0) ส่งขั้นนี้หรือขั้นที่ช้ากว่าแล้ว (เช่น ค่าตั้งเปลี่ยน) = ข้าม —
        // ชำระใบหลักทีละใบแล้ววัน 0 ไม่เปลี่ยน = ไม่ส่งขั้นเดิมซ้ำ (QA 1)
        const later = await tx.dunningReminder.findFirst({
          where: {
            tenantId,
            since: new Date(`${ov.since}T00:00:00Z`),
            kind: 'auto',
            dayOffset: { gte: step },
          },
          select: { id: true },
        });
        if (later) return null;
        return this.send(
          tx,
          t.id,
          t.name,
          ov,
          stage,
          step,
          daysBetween(ov.oldestDue, day),
          s,
          now,
          {
            kind: 'auto',
          },
        );
      },
      { timeout: 30_000 },
    );
  }

  /** ปุ่ม "ส่งเตือน" ใน Console — ต้องมีใบค้างเลยกำหนด · เหตุผล + ผู้ส่ง + audit_log */
  async manualRemind(tenantId: string, reason: string): Promise<DunningReminder> {
    const staffId = requestContext.require().platformUser!.id;
    const now = this.clock.now();
    const day = bangkokToday(now);
    const s = await this.lifecycle.dunningSettings();
    return this.db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM tenant WHERE id = ${tenantId}::uuid FOR UPDATE`;
        const t = await tx.tenant.findUnique({ where: { id: tenantId } });
        if (!t || t.mode !== 'live') throw new ProblemException('not_found');
        const ov = await this.overdue(tx, tenantId, day);
        if (!ov)
          throw new ProblemException('validation_failed', undefined, [
            {
              field: 'tenantId',
              code: 'no_overdue_invoice',
              message: 'tenant has no overdue platform invoice',
            },
          ]);
        const row = await this.send(
          tx,
          t.id,
          t.name,
          ov,
          t.status.toLowerCase(),
          daysBetween(ov.since, day),
          daysBetween(ov.oldestDue, day),
          s,
          now,
          {
            kind: 'manual',
            reason,
            staffId,
          },
        );
        if (!row) throw new Error('manual dunning reminder was not recorded');
        return row;
      },
      { timeout: 30_000 },
    );
  }

  /**
   * ใบแจ้งหนี้ค่าบริการที่ค้าง (open / partially_paid) และเลยวันครบกำหนดแล้ว ณ `day` (ครบกำหนดวันนี้ยังไม่เลย)
   * ใบหลัก = วัน 0 เก่าสุด (เท่ากันเรียงตามวันครบกำหนด → วันที่บันทึก → id) — ตรงกับ TenantLifecycleService.overdueSince
   * `FOR SHARE` (review S1): รอการรับชำระ/ยกเลิกใบที่ถือ `FOR UPDATE` อยู่ commit ก่อน แล้วตรวจเงื่อนไขกับแถวล่าสุด
   * → ใบที่เพิ่งชำระครบไม่ถูกนับ/ไม่ถูกเตือน (ลำดับ lock: tenant → platform_invoice · ฝั่งชำระ lock แค่ใบ = ไม่ deadlock)
   */
  async overdue(
    tx: Pick<Tx, '$queryRaw'>,
    tenantId: string,
    day: string,
  ): Promise<OverdueSet | null> {
    const rows = await tx.$queryRaw<
      { id: string; number: string; since: string; due: string; outstanding: Prisma.Decimal }[]
    >`
      SELECT id::text AS id, number, to_char(due_date, 'YYYY-MM-DD') AS due,
             to_char(greatest(due_date, (created_at AT TIME ZONE 'Asia/Bangkok')::date), 'YYYY-MM-DD') AS since,
             (total - paid_amount) AS outstanding
        FROM platform_invoice
       WHERE tenant_id = ${tenantId}::uuid AND status IN ('open', 'partially_paid') AND due_date < ${day}::date
       ORDER BY greatest(due_date, (created_at AT TIME ZONE 'Asia/Bangkok')::date), due_date, created_at, id
         FOR SHARE`;
    if (!rows.length) return null;
    return {
      anchorId: rows[0]!.id,
      since: rows[0]!.since,
      oldestDue: rows.reduce((a, r) => (r.due < a ? r.due : a), rows[0]!.due),
      invoiceNos: rows.slice(0, MAX_INVOICE_NOS).map((r) => r.number),
      count: rows.length,
      outstanding: rows.reduce((a, r) => a + satangFromDecimal(r.outstanding.toFixed(2)), 0n),
    };
  }

  /** บันทึกแถว + แจ้ง (อีเมล + ในแอป) + audit — ธุรกรรมเดียว · auto ชน unique = null (ส่งแล้ว) */
  private async send(
    tx: Tx,
    tenantId: string,
    tenantName: string,
    ov: OverdueSet,
    stage: string,
    step: number,
    days: number,
    s: DunningSettings,
    now: Date,
    by: { kind: 'auto' } | { kind: 'manual'; reason: string; staffId: string },
  ): Promise<DunningReminder | null> {
    const to = { permissions: [BILLING_MANAGE_SCOPE] };
    const recipients = await this.notifications.resolve(tx, tenantId, to);
    const outstanding = decimalFromSatang(ov.outstanding);
    const manual = by.kind === 'manual';
    const ins = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO dunning_reminder (tenant_id, invoice_id, since, kind, stage, day_offset, invoice_count,
                                    outstanding, recipients, reason, sent_by, sent_at)
      VALUES (${tenantId}::uuid, ${ov.anchorId}::uuid, ${ov.since}::date, ${by.kind}, ${stage}, ${step}::smallint,
              ${ov.count}::int, ${outstanding}::numeric, ${recipients.length}::int,
              ${manual ? by.reason : null}, ${manual ? by.staffId : null}::uuid, ${now})
      ON CONFLICT (tenant_id, since, day_offset) WHERE kind = 'auto' DO NOTHING
      RETURNING id::text AS id`;
    if (!ins.length) return null;
    const next = nextDunningStage(stage, ov.since, s);
    if (recipients.length)
      await this.notifications.notify(tx, {
        tenantId,
        to,
        template: 'dunning.reminder',
        vars: {
          stage,
          days,
          count: ov.count,
          outstanding: groupThousands(outstanding),
          invoiceNos: ov.invoiceNos,
          next: next?.next ?? null,
          nextDate: next?.date ?? null,
        },
        link: '/billing',
        entity: { type: 'platform_invoice', id: ov.anchorId },
      });
    else this.logger.warn(`tenant ${tenantId}: dunning reminder has no active billing recipient`);
    const ctx = requestContext.get();
    await tx.auditLog.create({
      data: {
        tenantId,
        actorId: manual ? `platform:${by.staffId}` : 'system',
        action: 'platform.dunning_reminder_sent',
        entityType: 'tenant',
        entityId: tenantId,
        after: {
          tenantName,
          kind: by.kind,
          stage,
          dayOffset: step,
          since: ov.since,
          invoiceCount: ov.count,
          outstanding,
          recipients: recipients.length,
        } as Prisma.InputJsonValue,
        reason: manual ? by.reason : `เตือนค้างชำระตามตาราง dunning (วันที่ ${step} หลังครบกำหนด)`,
        requestId: ctx?.requestId ?? null,
        ip: ctx?.ip ?? null,
      },
    });
    return tx.dunningReminder.findUniqueOrThrow({ where: { id: ins[0]!.id } });
  }
}
