import { Injectable, Logger } from '@nestjs/common';
import type { PlanMigration, PlanVersion, Prisma } from '@prisma/client';
import { planPriceIncreases, type BillingCycle, type VolumeTier } from '@tms/domain';
import { encodeId } from '../common/ids';
import { ProblemException } from '../common/problem';
import { requestContext } from '../common/request-context';
import { safeName } from '../common/safe-text';
import { PrismaService } from '../db/prisma.service';
import { EmailService } from '../modules/email/email.service';
import { EntitlementService } from '../modules/entitlements/entitlement.service';
import { platformAudit } from './platform-audit';
import { readPlatformSetting } from './platform-settings.service';

const DAY = 864e5;
/** ยอมนาฬิกาเครื่องผู้ใช้ช้า ≤ 60 วิ (เหมือน publish — review N8) */
const SKEW = 60_000;

type Tx = Prisma.TransactionClient;

export interface ScheduleMigrationInput {
  /** uuid ของเวอร์ชันปลายทาง (published) */
  toVersionId: string;
  /** uuid ของเวอร์ชันต้นทาง — ไม่ส่ง = ทุกเวอร์ชันก่อนหน้าของแพ็กเกจเดียวกันที่มีลูกค้า */
  fromVersionIds?: string[];
  /** ไม่ส่ง = ทันที (ได้เฉพาะไม่ขึ้นราคา) */
  effectiveFrom?: Date;
  message?: string;
  reason: string;
}

const pricing = (v: PlanVersion) => ({
  pricePerVehicleMonthly: v.pricePerVehicleMonthly?.toFixed(2) ?? null,
  minimumMonthly: v.minimumMonthly?.toFixed(2) ?? null,
  annualDiscountPct: v.annualDiscountPct.toFixed(2),
  volumeTiers: ((v.volumeTiers ?? []) as unknown as VolumeTier[]).map((t) => ({
    fromVehicle: t.fromVehicle,
    discountPct: t.discountPct,
  })),
});

const thousands = (s: string) => s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const money = (d: string | null) => {
  if (d === null) return null;
  const [w, f = '00'] = d.split('.');
  return `${thousands(w!)}.${f.padEnd(2, '0')}`;
};

/**
 * ย้ายลูกค้าเดิมไปเวอร์ชันราคาใหม่ (P1-ST4-T03; spec/01 §10.4 PLT-060, PLT-109)
 * - ขึ้นราคา (planPriceIncreases ของ @tms/domain ตามรอบบิลของลูกค้าที่จะย้าย) → วันมีผล ≥ วันแจ้ง + `planMigration.noticeDays`
 *   ไม่งั้น 422 `plan_migration_notice_too_short` · ลด/เท่าเดิม → ย้ายทันทีได้
 * - แจ้ง owner ของทุก tenant ที่จะย้ายทางอีเมล (outbox ธุรกรรมเดียวกัน) · บันทึก tenantIds ณ ตอนแจ้ง → ถึงวันย้ายเฉพาะรายที่ได้รับแจ้ง
 *   และยังอยู่บนเวอร์ชันต้นทาง (ย้ายแพ็กเกจเองระหว่างรอ = ไม่ถูกย้ายทับ)
 * - worker เรียก `executeDue()` ทุก 10 นาที · วันมีผล ≤ ตอนนี้ → ย้ายทันทีในคำขอเดียวกัน
 * - ยกเลิกได้ก่อนถึงวันมีผล (เหตุผล ≥ 10 ตัว + audit) · ไม่มี hard delete
 */
@Injectable()
export class PlanMigrationService {
  private readonly log = new Logger('PlanMigrationService');

  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailService,
    private readonly entitlements: EntitlementService,
  ) {}

  async schedule(input: ScheduleMigrationInput, now = new Date()): Promise<PlanMigration[]> {
    const db = this.prisma.platform;
    const to = await db.planVersion.findUnique({
      where: { id: input.toVersionId },
      include: { plan: true },
    });
    if (!to) throw new ProblemException('not_found');
    if (to.status !== 'published')
      throw new ProblemException('validation_failed', undefined, [
        { field: 'id', code: 'not_published', message: 'target version must be published' },
      ]);
    const at = input.effectiveFrom ?? now;
    if (at.getTime() < now.getTime() - SKEW)
      throw new ProblemException('validation_failed', undefined, [
        {
          field: 'effectiveFrom',
          code: 'in_past',
          message: 'effectiveFrom must not be in the past',
        },
      ]);
    if (at.getTime() < to.effectiveFrom.getTime() - SKEW)
      throw new ProblemException('validation_failed', undefined, [
        {
          field: 'effectiveFrom',
          code: 'before_version_effective',
          message: to.effectiveFrom.toISOString(),
        },
      ]);
    const effectiveFrom = at < now ? now : at;

    const older = await db.planVersion.findMany({
      where: { planCode: to.planCode, status: 'published', version: { lt: to.version } },
      orderBy: { version: 'desc' },
    });
    const explicit = input.fromVersionIds !== undefined;
    if (explicit) {
      const bad = input.fromVersionIds!.filter((id) => !older.some((v) => v.id === id));
      if (bad.length || !input.fromVersionIds!.length)
        throw new ProblemException(
          'validation_failed',
          undefined,
          (bad.length ? bad : ['']).map((id) => ({
            field: 'fromVersionIds',
            code: 'invalid_from_version',
            message: id ? encodeId('planVersion', id) : 'empty',
          })),
        );
    }
    const fromVersions = explicit
      ? older.filter((v) => input.fromVersionIds!.includes(v.id))
      : older;
    const subs = await db.subscription.findMany({
      where: {
        planVersionId: { in: fromVersions.map((v) => v.id) },
        status: { not: 'cancelled' },
        tenant: { mode: 'live' },
      },
      select: { tenantId: true, planVersionId: true, billingCycle: true },
    });
    const groups = fromVersions
      .map((v) => ({ from: v, subs: subs.filter((s) => s.planVersionId === v.id) }))
      .filter((g) => g.subs.length);
    if (!groups.length) {
      if (explicit)
        throw new ProblemException('validation_failed', undefined, [
          { field: 'fromVersionIds', code: 'no_subscribers', message: 'no customers to migrate' },
        ]);
      return [];
    }

    const noticeDays = await readPlatformSetting<number>(db, 'planMigration.noticeDays');
    const earliest = new Date(now.getTime() + noticeDays * DAY);
    const plans = groups.map((g) => ({
      ...g,
      increase: planPriceIncreases(pricing(g.from), pricing(to), [
        ...new Set(g.subs.map((s) => s.billingCycle as BillingCycle)),
      ]),
    }));
    if (plans.some((p) => p.increase) && effectiveFrom.getTime() < earliest.getTime() - SKEW)
      throw new ProblemException(
        'plan_migration_notice_too_short',
        undefined,
        [{ field: 'effectiveFrom', code: 'notice_too_short', message: earliest.toISOString() }],
        { noticeDays, earliestEffectiveFrom: earliest.toISOString() },
      );
    const pending = await db.planMigration.findFirst({
      where: { status: 'scheduled', fromPlanVersionId: { in: plans.map((p) => p.from.id) } },
    });
    if (pending)
      throw new ProblemException(
        'conflict',
        'มีการย้ายลูกค้าของเวอร์ชันนี้ที่รอมีผลอยู่แล้ว — ยกเลิกก่อนตั้งใหม่',
        [
          {
            field: 'fromVersionIds',
            code: 'migration_scheduled',
            message: encodeId('planMigration', pending.id),
          },
        ],
      );

    const staffId = requestContext.get()?.platformUser?.id ?? null;
    const message = input.message?.trim() ? safeName(input.message.trim(), 500) : null;
    let created: PlanMigration[];
    try {
      created = await db.$transaction(async (tx) => {
        const out: PlanMigration[] = [];
        for (const p of plans) {
          const tenantIds = [...new Set(p.subs.map((s) => s.tenantId))];
          const row = await tx.planMigration.create({
            data: {
              planCode: to.planCode,
              fromPlanVersionId: p.from.id,
              toPlanVersionId: to.id,
              effectiveFrom,
              notifiedAt: now,
              priceIncrease: p.increase,
              noticeDays,
              message,
              reason: input.reason,
              tenantIds,
              createdBy: staffId,
            },
          });
          await platformAudit(tx, {
            action: 'platform.plan_migration_scheduled',
            entityType: 'plan_migration',
            entityId: encodeId('planMigration', row.id),
            reason: input.reason,
            after: {
              planCode: to.planCode,
              fromVersion: p.from.version,
              toVersion: to.version,
              effectiveFrom: effectiveFrom.toISOString(),
              priceIncrease: p.increase,
              noticeDays,
              tenants: tenantIds.length,
            },
          });
          await this.notify(tx, {
            tenantIds,
            planName: to.plan.nameTh,
            from: p.from,
            to,
            effectiveFrom,
            increase: p.increase,
            message,
          });
          out.push(row);
        }
        return out;
      });
    } catch (e) {
      if (e instanceof Error && e.message.includes('plan_migration_one_scheduled_key'))
        throw new ProblemException('conflict');
      throw e;
    }
    if (effectiveFrom.getTime() <= now.getTime())
      await this.executeDue(
        now,
        created.map((c) => c.id),
      );
    return db.planMigration.findMany({
      where: { id: { in: created.map((c) => c.id) } },
      orderBy: { createdAt: 'asc' },
    });
  }

  /** ยกเลิกการย้ายที่ยังไม่ถึงวันมีผล — ย้ายแล้ว/ยกเลิกแล้ว → 409 */
  async cancel(id: string, reason: string): Promise<PlanMigration> {
    const db = this.prisma.platform;
    const cur = await db.planMigration.findUnique({ where: { id } });
    if (!cur) throw new ProblemException('not_found');
    if (cur.status !== 'scheduled')
      throw new ProblemException('conflict', 'การย้ายนี้มีผลแล้วหรือถูกยกเลิกแล้ว', [
        { field: 'status', code: `already_${cur.status}`, message: cur.status },
      ]);
    return db.$transaction(async (tx) => {
      const r = await tx.planMigration.updateMany({
        where: { id, status: 'scheduled' },
        data: { status: 'cancelled', cancelledAt: new Date(), cancelReason: reason },
      });
      if (r.count !== 1) throw new ProblemException('conflict');
      await platformAudit(tx, {
        action: 'platform.plan_migration_cancelled',
        entityType: 'plan_migration',
        entityId: encodeId('planMigration', id),
        reason,
        before: { status: 'scheduled', effectiveFrom: cur.effectiveFrom.toISOString() },
        after: { status: 'cancelled' },
      });
      return tx.planMigration.findUniqueOrThrow({ where: { id } });
    });
  }

  /**
   * ย้าย subscription ของการย้ายที่ถึงวันมีผล (worker ทุก 10 นาที — รันซ้ำได้ ไม่ย้ายซ้ำ)
   * ย้ายเฉพาะ tenant ที่ได้รับแจ้งและยังอยู่บนเวอร์ชันต้นทาง · ล้าง cache สิทธิ์
   */
  async executeDue(now = new Date(), ids?: string[]): Promise<{ executed: number; moved: number }> {
    const db = this.prisma.platform;
    const due = await db.planMigration.findMany({
      where: {
        status: 'scheduled',
        effectiveFrom: { lte: now },
        ...(ids ? { id: { in: ids } } : {}),
      },
      orderBy: { effectiveFrom: 'asc' },
    });
    let executed = 0;
    let moved = 0;
    for (const m of due) {
      try {
        const n = await db.$transaction(async (tx) => {
          const claim = await tx.planMigration.updateMany({
            where: { id: m.id, status: 'scheduled' },
            data: { status: 'executed', executedAt: now },
          });
          if (claim.count !== 1) return null;
          const r = await tx.subscription.updateMany({
            where: { tenantId: { in: m.tenantIds }, planVersionId: m.fromPlanVersionId },
            data: { planVersionId: m.toPlanVersionId, version: { increment: 1 } },
          });
          await tx.planMigration.update({ where: { id: m.id }, data: { movedCount: r.count } });
          await platformAudit(tx, {
            action: 'platform.plan_migration_executed',
            entityType: 'plan_migration',
            entityId: encodeId('planMigration', m.id),
            after: { moved: r.count, notified: m.tenantIds.length },
          });
          return r.count;
        });
        if (n === null) continue;
        executed++;
        moved += n;
      } catch (e) {
        this.log.error(e);
      }
    }
    if (executed) this.entitlements.invalidate();
    return { executed, moved };
  }

  /** อีเมลแจ้ง owner ที่ใช้งานอยู่ของทุก tenant (outbox ธุรกรรมเดียวกับการตั้งย้าย) */
  private async notify(
    tx: Tx,
    a: {
      tenantIds: string[];
      planName: string;
      from: PlanVersion;
      to: PlanVersion;
      effectiveFrom: Date;
      increase: boolean;
      message: string | null;
    },
  ) {
    const tenants = await tx.tenant.findMany({
      where: { id: { in: a.tenantIds } },
      select: { id: true, name: true },
    });
    const roles = await tx.role.findMany({
      where: { tenantId: { in: a.tenantIds }, code: 'owner' },
      select: { id: true, tenantId: true },
    });
    const links = await tx.userRole.findMany({
      where: { roleId: { in: roles.map((r) => r.id) } },
      select: { userId: true, tenantId: true },
    });
    const owners = await tx.appUser.findMany({
      where: { id: { in: links.map((l) => l.userId) }, status: 'ACTIVE' },
      select: { email: true, locale: true, tenantId: true },
      orderBy: { createdAt: 'asc' },
    });
    const nameOf = new Map(tenants.map((t) => [t.id, t.name]));
    const fmt = (d: Date, lang: string) =>
      new Intl.DateTimeFormat(lang === 'th' ? 'th-TH' : 'en-GB', {
        dateStyle: 'long',
        timeStyle: 'short',
        timeZone: 'Asia/Bangkok',
      }).format(d);
    await this.email.enqueueMany(
      tx,
      owners.map((o) => ({
        tenantId: o.tenantId,
        to: o.email,
        template: 'plan_migration_scheduled' as const,
        locale: o.locale === 'th' ? ('th' as const) : ('en' as const),
        vars: {
          tenantName: safeName(nameOf.get(o.tenantId) ?? ''),
          planName: safeName(a.planName),
          fromVersion: a.from.version,
          toVersion: a.to.version,
          effectiveDate: fmt(a.effectiveFrom, o.locale),
          priceBefore: money(a.from.pricePerVehicleMonthly?.toFixed(2) ?? null),
          priceAfter: money(a.to.pricePerVehicleMonthly?.toFixed(2) ?? null),
          priceIncrease: a.increase,
          ...(a.message ? { message: a.message } : {}),
        },
      })),
    );
  }
}
