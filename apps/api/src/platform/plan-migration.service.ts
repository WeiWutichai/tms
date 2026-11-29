import { Injectable, Logger } from '@nestjs/common';
import { Prisma, type PlanMigration, type PlanVersion } from '@prisma/client';
import {
  estimatePlanCharge,
  planEntitlementsReduced,
  planPriceIncreases,
  type BillingCycle,
  type EntitlementMode,
  type PlanChargeInput,
  type VolumeTier,
} from '@tms/domain';
import { encodeId } from '../common/ids';
import { ProblemException } from '../common/problem';
import { requestContext } from '../common/request-context';
import { safeName } from '../common/safe-text';
import { PrismaService } from '../db/prisma.service';
import { EmailService } from '../modules/email/email.service';
import { EntitlementService } from '../modules/entitlements/entitlement.service';
import { currentPlanVersions, planMetaOf } from '../modules/entitlements/plan-catalog';
import type { MigrationCheckDto } from './plan-migration.dto';
import { moveSubscriptionPlan } from '../modules/entitlements/subscription';
import { platformAudit } from './platform-audit';
import { readPlatformSetting } from './platform-settings.service';

const DAY = 864e5;
/** ยอมนาฬิกาเครื่องผู้ใช้ช้า ≤ 60 วิ (เหมือน publish — review N8) */
const SKEW = 60_000;

type Db = PrismaService['platform'] | Prisma.TransactionClient;
type Tx = Prisma.TransactionClient;
type Cell = { featureKey: string; mode: EntitlementMode; limit: number | null };
type VersionWithCells = PlanVersion & { entitlements: Cell[] };

/** เวอร์ชันปลายทางที่จะประเมิน — มี id = เวอร์ชันในฐาน · ไม่มี id = ค่าบนจอ Console ที่ยังไม่บันทึก */
export interface MigrationTarget {
  id: string | null;
  planCode: string;
  /** null = ร่างที่ยังไม่บันทึก (เทียบกับทุกเวอร์ชันที่เผยแพร่) */
  version: number | null;
  pricing: PlanChargeInput;
  cells: Cell[];
}

export interface ScheduleMigrationInput {
  toVersionId: string;
  fromVersionIds?: string[];
  effectiveFrom?: Date;
  message?: string;
  reason: string;
}

interface SourceGroup {
  from: VersionWithCells;
  subs: {
    tenantId: string;
    planVersionId: string;
    nextPlanVersionId: string | null;
    billingCycle: string;
    currentPeriodEnd: Date | null;
    committedVehicles: number | null;
  }[];
  priceIncrease: boolean;
  reduced: string[];
  noticeRequired: boolean;
  pending: PlanMigration | null;
}

export const pricingOf = (v: PlanVersion): PlanChargeInput => ({
  pricePerVehicleMonthly: v.pricePerVehicleMonthly?.toFixed(2) ?? null,
  minimumMonthly: v.minimumMonthly?.toFixed(2) ?? null,
  annualDiscountPct: v.annualDiscountPct.toFixed(2),
  volumeTiers: ((v.volumeTiers ?? []) as unknown as VolumeTier[]).map((t) => ({
    fromVehicle: t.fromVehicle,
    discountPct: t.discountPct,
  })),
});
const cellsOf = (v: {
  entitlements: { featureKey: string; mode: string; limit: number | null }[];
}) =>
  v.entitlements.map((e) => ({
    featureKey: e.featureKey,
    mode: e.mode as EntitlementMode,
    limit: e.limit,
  }));

const thousands = (s: string) => s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const money = (d: string | null) => {
  if (d === null) return null;
  const [w, f = '00'] = d.split('.');
  return `${thousands(w!)}.${f.padEnd(2, '0')}`;
};

/**
 * ย้ายลูกค้าเดิมไปเวอร์ชันราคาใหม่ (P1-ST4-T03; spec/01 §10.4 PLT-060, PLT-109)
 * - ต้องแจ้งล่วงหน้า ≥ `planMigration.noticeDays` เมื่อ **ขึ้นราคา** (`planPriceIncreases` ตามรอบบิลของลูกค้า) **หรือลดสิทธิ์**
 *   (`planEntitlementsReduced` — review: PLT-109 ยกเว้นเฉพาะลดราคา) ไม่งั้น 422 `plan_migration_notice_too_short` · อื่น ๆ ย้ายทันทีได้
 * - `assess()` ตัวเดียวใช้ทั้ง pre-check ของ Console (ก่อนเผยแพร่) และตอนตั้งย้ายจริง → ผลตัดสินฐานเดียวกัน
 * - แจ้ง owner ทุก tenant ทางอีเมล (outbox ธุรกรรมเดียวกัน) · บันทึก tenantIds ณ ตอนแจ้ง → ถึงวันย้ายเฉพาะรายที่ได้รับแจ้ง
 * - [DECISION — lead 28 พ.ย. 2569, ย้อนได้] ลูกค้ารายปีไม่ย้ายกลางรอบสัญญา: วันมีผล = max(วันมีผล, currentPeriodEnd)
 *   ผ่าน `nextPlanVersionId` · tenant ที่ `nextPlanVersionId` ชี้เวอร์ชันต้นทาง → remap ไปปลายทาง
 * - worker เรียก `tick()` ทุก 10 นาที: ย้ายที่ถึงวัน + ใช้ nextPlanVersionId ที่ถึงสิ้นรอบ + ชื่อ/badge ของเวอร์ชันที่เพิ่งมีผล
 * - ยกเลิกได้ก่อนถึงวันมีผลเท่านั้น (เหตุผล ≥ 10 ตัว + audit + อีเมลแจ้งยกเลิก) · ไม่มี hard delete (trigger 0199)
 */
@Injectable()
export class PlanMigrationService {
  private readonly log = new Logger('PlanMigrationService');

  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailService,
    private readonly entitlements: EntitlementService,
  ) {}

  /** เวอร์ชันในฐาน → เป้าหมายสำหรับ assess */
  async targetOf(db: Db, versionId: string): Promise<MigrationTarget & { row: PlanVersion }> {
    const v = await db.planVersion.findUnique({
      where: { id: versionId },
      include: { entitlements: true },
    });
    if (!v) throw new ProblemException('not_found');
    return {
      id: v.id,
      planCode: v.planCode,
      version: v.version,
      pricing: pricingOf(v),
      cells: cellsOf(v),
      row: v,
    };
  }

  /** ประเมินต่อเวอร์ชันต้นทาง (มีลูกค้าเท่านั้น): ขึ้นราคา / ลดสิทธิ์ / ต้องแจ้งล่วงหน้า / มีการย้ายรออยู่ */
  async assess(db: Db, target: MigrationTarget, fromVersionIds?: string[], now = new Date()) {
    const older = (await db.planVersion.findMany({
      where: {
        planCode: target.planCode,
        status: 'published',
        ...(target.id ? { id: { not: target.id } } : {}),
        ...(target.version !== null ? { version: { lt: target.version } } : {}),
      },
      include: { entitlements: true },
      orderBy: { version: 'desc' },
    })) as VersionWithCells[];
    const explicit = fromVersionIds !== undefined;
    if (explicit) {
      const bad = fromVersionIds.filter((id) => !older.some((v) => v.id === id));
      if (bad.length || !fromVersionIds.length)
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
    const fromVersions = explicit ? older.filter((v) => fromVersionIds.includes(v.id)) : older;
    const ids = fromVersions.map((v) => v.id);
    const [subs, pending, noticeDays] = await Promise.all([
      db.subscription.findMany({
        where: {
          OR: [{ planVersionId: { in: ids } }, { nextPlanVersionId: { in: ids } }],
          status: { not: 'cancelled' },
          tenant: { mode: 'live' },
        },
        select: {
          tenantId: true,
          planVersionId: true,
          nextPlanVersionId: true,
          billingCycle: true,
          currentPeriodEnd: true,
          committedVehicles: true,
        },
      }),
      db.planMigration.findMany({
        where: { status: 'scheduled', fromPlanVersionId: { in: ids } },
      }),
      readPlatformSetting<number>(db, 'planMigration.noticeDays'),
    ]);
    const groups: SourceGroup[] = fromVersions
      .map((from) => {
        // tenant อยู่กลุ่มเดียว (review): อยู่บนเวอร์ชันต้นทาง → กลุ่มนั้น · ไม่งั้นตามเวอร์ชันที่รอย้ายมา → อีเมลฉบับเดียว
        const s = subs.filter((x) =>
          ids.includes(x.planVersionId)
            ? x.planVersionId === from.id
            : x.nextPlanVersionId === from.id,
        );
        const priceIncrease = s.length
          ? planPriceIncreases(pricingOf(from), target.pricing, [
              ...new Set(s.map((x) => x.billingCycle as BillingCycle)),
            ])
          : false;
        const reduced = planEntitlementsReduced(cellsOf(from), target.cells);
        return {
          from,
          subs: s,
          priceIncrease,
          reduced,
          noticeRequired: priceIncrease || reduced.length > 0,
          pending: pending.find((m) => m.fromPlanVersionId === from.id) ?? null,
        };
      })
      .filter((g) => g.subs.length);
    if (explicit && !groups.length)
      throw new ProblemException('validation_failed', undefined, [
        { field: 'fromVersionIds', code: 'no_subscribers', message: 'no customers to migrate' },
      ]);
    return { groups, noticeDays, earliest: new Date(now.getTime() + noticeDays * DAY) };
  }

  async check(target: MigrationTarget, fromVersionIds?: string[]): Promise<MigrationCheckDto> {
    const a = await this.assess(this.prisma.platform, target, fromVersionIds);
    return {
      noticeDays: a.noticeDays,
      earliestEffectiveFrom: a.earliest.toISOString(),
      noticeRequired: a.groups.some((g) => g.noticeRequired),
      blocked: a.groups.some((g) => g.pending),
      sources: a.groups.map((g) => ({
        versionId: encodeId('planVersion', g.from.id),
        version: g.from.version,
        tenants: new Set(g.subs.map((s) => s.tenantId)).size,
        priceIncrease: g.priceIncrease,
        entitlementsReduced: g.reduced,
        noticeRequired: g.noticeRequired,
        pendingMigrationId: g.pending ? encodeId('planMigration', g.pending.id) : null,
      })),
    };
  }

  /**
   * ตั้งย้าย — `tx` = ธุรกรรมของผู้เรียก (publish + ตั้งย้ายพร้อมกัน: ไม่ค้างครึ่งทาง) · ไม่ส่ง = ธุรกรรมของตัวเอง
   * วันมีผล ≤ ตอนนี้ → ผู้เรียกต้องเรียก `executeDue(now, ids)` หลัง commit (ไม่ส่ง tx = ทำให้เอง)
   */
  async schedule(
    input: ScheduleMigrationInput,
    now = new Date(),
    tx?: Tx,
  ): Promise<PlanMigration[]> {
    const db = tx ?? this.prisma.platform;
    const target = await this.targetOf(db, input.toVersionId);
    const to = target.row;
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
    const { groups, noticeDays, earliest } = await this.assess(
      db,
      target,
      input.fromVersionIds,
      now,
    );
    if (!groups.length) return [];
    if (groups.some((g) => g.noticeRequired) && effectiveFrom.getTime() < earliest.getTime() - SKEW)
      throw new ProblemException(
        'plan_migration_notice_too_short',
        undefined,
        [{ field: 'effectiveFrom', code: 'notice_too_short', message: earliest.toISOString() }],
        {
          noticeDays,
          earliestEffectiveFrom: earliest.toISOString(),
          priceIncrease: groups.some((g) => g.priceIncrease),
          entitlementsReduced: [...new Set(groups.flatMap((g) => g.reduced))].sort(),
        },
      );
    const pending = groups.find((g) => g.pending);
    if (pending)
      throw new ProblemException(
        'conflict',
        'มีการย้ายลูกค้าของเวอร์ชันนี้ที่รอมีผลอยู่แล้ว — ยกเลิกก่อนตั้งใหม่',
        [
          {
            field: 'fromVersionIds',
            code: 'migration_scheduled',
            message: encodeId('planMigration', pending.pending!.id),
          },
        ],
      );

    const staffId = requestContext.get()?.platformUser?.id ?? null;
    const message = input.message?.trim() ? safeName(input.message.trim(), 500) : null;
    const plan = await db.plan.findUniqueOrThrow({ where: { code: to.planCode } });
    const run = async (t: Tx) => {
      const out: PlanMigration[] = [];
      for (const g of groups) {
        const tenantIds = [...new Set(g.subs.map((s) => s.tenantId))];
        const row = await t.planMigration.create({
          data: {
            planCode: to.planCode,
            fromPlanVersionId: g.from.id,
            toPlanVersionId: to.id,
            effectiveFrom,
            notifiedAt: now,
            priceIncrease: g.priceIncrease,
            entitlementReduction: g.reduced.length > 0,
            noticeDays,
            message,
            reason: input.reason,
            tenantIds,
            createdBy: staffId,
          },
        });
        await platformAudit(t, {
          action: 'platform.plan_migration_scheduled',
          entityType: 'plan_migration',
          entityId: encodeId('planMigration', row.id),
          reason: input.reason,
          after: {
            planCode: to.planCode,
            fromVersion: g.from.version,
            toVersion: to.version,
            effectiveFrom: effectiveFrom.toISOString(),
            priceIncrease: g.priceIncrease,
            entitlementsReduced: g.reduced,
            noticeDays,
            tenants: tenantIds.length,
          },
        });
        await this.notifyScheduled(t, {
          group: g,
          planName: planMetaOf(plan, to).nameTh,
          to,
          effectiveFrom,
          message,
        });
        out.push(row);
      }
      return out;
    };
    try {
      const created = tx ? await run(tx) : await this.prisma.platform.$transaction(run);
      if (!tx && effectiveFrom.getTime() <= now.getTime())
        await this.executeDue(
          now,
          created.map((c) => c.id),
        );
      return tx
        ? created
        : this.prisma.platform.planMigration.findMany({
            where: { id: { in: created.map((c) => c.id) } },
            orderBy: { createdAt: 'asc' },
          });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')
        throw new ProblemException('conflict');
      throw e;
    }
  }

  /** ยกเลิกการย้ายที่ยังไม่ถึงวันมีผล — ถึงวันแล้ว/ย้ายแล้ว/ยกเลิกแล้ว → 409 · แจ้งลูกค้าที่ได้รับอีเมลแจ้งย้าย */
  async cancel(id: string, reason: string, now = new Date()): Promise<PlanMigration> {
    const db = this.prisma.platform;
    const cur = await db.planMigration.findUnique({ where: { id } });
    if (!cur) throw new ProblemException('not_found');
    if (cur.status !== 'scheduled')
      throw new ProblemException('conflict', 'การย้ายนี้มีผลแล้วหรือถูกยกเลิกแล้ว', [
        { field: 'status', code: `already_${cur.status}`, message: cur.status },
      ]);
    if (cur.effectiveFrom.getTime() <= now.getTime())
      throw new ProblemException('conflict', 'ถึงวันมีผลแล้ว ยกเลิกไม่ได้', [
        {
          field: 'effectiveFrom',
          code: 'already_effective',
          message: cur.effectiveFrom.toISOString(),
        },
      ]);
    return db.$transaction(async (tx) => {
      const r = await tx.planMigration.updateMany({
        where: { id, status: 'scheduled', effectiveFrom: { gt: now } },
        data: { status: 'cancelled', cancelledAt: now, cancelReason: reason },
      });
      if (r.count !== 1) throw new ProblemException('conflict');
      await platformAudit(tx, {
        action: 'platform.plan_migration_cancelled',
        entityType: 'plan_migration',
        entityId: encodeId('planMigration', id),
        reason,
        before: { status: 'scheduled', effectiveFrom: cur.effectiveFrom.toISOString() },
        after: { status: 'cancelled', notified: cur.tenantIds.length },
      });
      const [from, to] = await Promise.all([
        tx.planVersion.findUniqueOrThrow({ where: { id: cur.fromPlanVersionId } }),
        tx.planVersion.findUniqueOrThrow({ where: { id: cur.toPlanVersionId } }),
      ]);
      const plan = await tx.plan.findUniqueOrThrow({ where: { code: cur.planCode } });
      const owners = await this.owners(tx, cur.tenantIds);
      await this.email.enqueueMany(
        tx,
        owners.map((o) => ({
          tenantId: o.tenantId,
          to: o.email,
          template: 'plan_migration_cancelled' as const,
          locale: o.locale,
          vars: {
            tenantName: safeName(o.tenantName),
            planName: safeName(plan.nameTh),
            fromVersion: from.version,
            toVersion: to.version,
            effectiveDate: this.fmt(cur.effectiveFrom, o.locale),
          },
        })),
      );
      return tx.planMigration.findUniqueOrThrow({ where: { id } });
    });
  }

  /** worker ทุก 10 นาที (รันซ้ำได้ ไม่ทำซ้ำ) */
  async tick(now = new Date()) {
    const r = await this.executeDue(now);
    const next = await this.applyDueNext(now);
    const meta = await this.syncPlanMeta();
    return { ...r, nextApplied: next, metaSynced: meta };
  }

  /**
   * ย้าย subscription ของการย้ายที่ถึงวันมีผล — เฉพาะ tenant ที่ได้รับแจ้ง และยังอยู่บน/รอย้ายมาเวอร์ชันต้นทาง
   * รายปีที่ยังไม่สิ้นรอบ → nextPlanVersionId (ย้ายตอนสิ้นรอบ) · nextPlanVersionId ชี้ต้นทาง → remap ไปปลายทาง
   */
  async executeDue(
    now = new Date(),
    ids?: string[],
  ): Promise<{ executed: number; moved: number; deferred: number }> {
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
    let deferred = 0;
    for (const m of due) {
      try {
        const n = await db.$transaction(
          async (tx) => {
            const lock = await tx.$queryRaw<{ id: string }[]>`
            SELECT id FROM plan_migration WHERE id = ${m.id}::uuid AND status = 'scheduled' FOR UPDATE`;
            if (!lock.length) return null;
            // review: updateMany ต่อกรณีพร้อมเงื่อนไขครบ (statement เดียวต่อกรณี — แถวที่ถูกย้ายแพ็กเกจพร้อมกันไม่ตรงเงื่อนไขแล้ว = ไม่ทับ)
            // nextPlanVersionId ที่เป็นเวอร์ชันของแพ็กเกจเดียวกัน = ถือเหมือนไม่มี (ย้ายทันที → ล้าง · รายปี → ชี้ปลายทาง)
            const same = (
              await tx.planVersion.findMany({
                where: { planCode: m.planCode },
                select: { id: true },
              })
            ).map((v) => v.id);
            const base = { tenantId: { in: m.tenantIds }, status: { not: 'cancelled' } };
            const open: Prisma.SubscriptionWhereInput = {
              billingCycle: 'annual',
              currentPeriodEnd: { gt: now },
            };
            const notOpen: Prisma.SubscriptionWhereInput = { NOT: open };
            const nextFree: Prisma.SubscriptionWhereInput = {
              OR: [{ nextPlanVersionId: null }, { nextPlanVersionId: { in: same } }],
            };
            const inc = { version: { increment: 1 } };
            // ย้ายทันที: next เป็นแพ็กเกจเดียวกัน (หรือไม่มี) → ล้าง · next ข้ามแพ็กเกจ (รอบบิล) → คงไว้
            const a1 = await tx.subscription.updateMany({
              where: { ...base, planVersionId: m.fromPlanVersionId, AND: [notOpen, nextFree] },
              data: { planVersionId: m.toPlanVersionId, nextPlanVersionId: null, ...inc },
            });
            const a2 = await tx.subscription.updateMany({
              where: {
                ...base,
                planVersionId: m.fromPlanVersionId,
                AND: [notOpen, { NOT: nextFree }],
              },
              data: { planVersionId: m.toPlanVersionId, ...inc },
            });
            // รายปีที่ยังไม่สิ้นรอบ → ย้ายตอนสิ้นรอบ
            const b = await tx.subscription.updateMany({
              where: { ...base, planVersionId: m.fromPlanVersionId, AND: [open, nextFree] },
              data: { nextPlanVersionId: m.toPlanVersionId, ...inc },
            });
            // รอย้ายมาเวอร์ชันต้นทาง (อยู่เวอร์ชันอื่น) → remap ไปปลายทาง
            const c = await tx.subscription.updateMany({
              where: {
                ...base,
                planVersionId: { not: m.fromPlanVersionId },
                nextPlanVersionId: m.fromPlanVersionId,
              },
              data: { nextPlanVersionId: m.toPlanVersionId, ...inc },
            });
            const mv = a1.count + a2.count;
            const df = b.count + c.count;
            await tx.planMigration.update({
              where: { id: m.id },
              data: { status: 'executed', executedAt: now, movedCount: mv, deferredCount: df },
            });
            await platformAudit(tx, {
              action: 'platform.plan_migration_executed',
              entityType: 'plan_migration',
              entityId: encodeId('planMigration', m.id),
              platformUserId: null,
              reason: `ย้ายลูกค้าตามการตั้งย้าย ${encodeId('planMigration', m.id)}`,
              after: { actor: 'system', moved: mv, deferred: df, notified: m.tenantIds.length },
            });
            return { mv, df };
          },
          { timeout: 30_000, maxWait: 10_000 },
        );
        if (n === null) continue;
        executed++;
        moved += n.mv;
        deferred += n.df;
      } catch (e) {
        this.log.error(e);
      }
    }
    if (executed) this.entitlements.invalidate();
    return { executed, moved, deferred };
  }

  /**
   * ถึงสิ้นรอบ (currentPeriodEnd ≤ now) → ใช้ nextPlanVersionId ที่เป็นเวอร์ชันของแพ็กเกจเดิม (การย้ายเวอร์ชันราคา)
   * P1-ST4-T02: next เป็นแพ็กเกจอื่น (Console เปลี่ยนแพ็กเกจ "มีผลรอบถัดไป" — PLT-102) → เปลี่ยน `tenant.plan_code`
   * (trigger 0175 ผูก subscription กับเวอร์ชันที่มีผลของแพ็กเกจใหม่ + ล้าง next) · การคิดเงินตามวันของรอบบิลยังเป็นงาน P1-ST3
   */
  async applyDueNext(now = new Date()): Promise<number> {
    const db = this.prisma.platform;
    const rows = await db.subscription.findMany({
      where: { nextPlanVersionId: { not: null }, currentPeriodEnd: { lte: now } },
      include: { planVersion: true, nextPlanVersion: true },
    });
    let n = 0;
    // ลำดับ lock เดียวกับ Console / lifecycle (tenant ก่อน subscription) กัน deadlock · แถวหนึ่งล้มไม่หยุดทั้งชุด
    const lockTenant = (tx: Prisma.TransactionClient, id: string) =>
      tx.$queryRaw`SELECT id FROM tenant WHERE id = ${id}::uuid FOR UPDATE`;
    for (const s of rows) {
      if (!s.nextPlanVersion) continue;
      try {
        if (s.nextPlanVersion.planCode !== s.planVersion.planCode) {
          // ยกเลิกแล้วไม่เปลี่ยนแพ็กเกจ (รอบบิลไม่ต่อ)
          if (s.status === 'cancelled') continue;
          const toCode = s.nextPlanVersion.planCode;
          const done = await db.$transaction(async (tx) => {
            await lockTenant(tx, s.tenantId);
            const r = await tx.subscription.updateMany({
              where: { id: s.id, nextPlanVersionId: s.nextPlanVersionId, version: s.version },
              data: { nextPlanVersionId: null, version: { increment: 1 } },
            });
            if (!r.count) return false;
            // เวอร์ชันที่มีผล ณ ตอนเปลี่ยน (ไม่ใช่เวอร์ชันที่จดไว้ตอนตั้ง — อาจมีเวอร์ชันใหม่เผยแพร่ระหว่างรอ)
            await tx.tenant.update({
              where: { id: s.tenantId },
              data: { planCode: toCode, version: { increment: 1 }, versionBy: null },
            });
            const moved = await moveSubscriptionPlan(tx, s.tenantId, toCode);
            const v = await tx.planVersion.findUniqueOrThrow({
              where: { id: moved!.planVersionId },
            });
            const before = { planCode: s.planVersion.planCode, version: s.planVersion.version };
            const after = { actor: 'system', planCode: toCode, version: v.version };
            const reason = 'ถึงสิ้นรอบบิล — เปลี่ยนเป็นแพ็กเกจที่ตั้งไว้ให้มีผลรอบถัดไป';
            await platformAudit(tx, {
              action: 'platform.subscription_next_plan_applied',
              entityType: 'tenant',
              entityId: encodeId('tenant', s.tenantId),
              platformUserId: null,
              reason,
              before,
              after,
            });
            await tx.auditLog.create({
              data: {
                tenantId: s.tenantId,
                actorId: 'system',
                action: 'platform.subscription_next_plan_applied',
                entityType: 'tenant',
                entityId: s.tenantId,
                before,
                after,
                reason,
              },
            });
            return true;
          });
          if (done) n++;
          continue;
        }
        const done = await db.$transaction(async (tx) => {
          await lockTenant(tx, s.tenantId);
          const r = await tx.subscription.updateMany({
            where: { id: s.id, nextPlanVersionId: s.nextPlanVersionId, version: s.version },
            data: {
              planVersionId: s.nextPlanVersionId!,
              nextPlanVersionId: null,
              version: { increment: 1 },
            },
          });
          if (!r.count) return false;
          await tx.tenant.update({
            where: { id: s.tenantId },
            data: { version: { increment: 1 }, versionBy: null },
          });
          await platformAudit(tx, {
            action: 'platform.subscription_next_version_applied',
            entityType: 'tenant',
            entityId: encodeId('tenant', s.tenantId),
            platformUserId: null,
            reason: 'ถึงสิ้นรอบสัญญา — ย้ายไปเวอร์ชันราคาที่ตั้งไว้',
            before: { version: s.planVersion.version },
            after: { actor: 'system', version: s.nextPlanVersion!.version },
          });
          return true;
        });
        if (done) n++;
      } catch (e) {
        this.log.warn(
          `applyDueNext: subscription ${s.id} (tenant ${s.tenantId}) failed — retry next tick: ${(e as Error).message}`,
        );
      }
    }
    if (n) this.entitlements.invalidate();
    return n;
  }

  /** ชื่อ/badge/แสดงบนเว็บ ของเวอร์ชันที่เพิ่งถึงวันมีผล → เขียนลง `plan` (หน้าราคาอ่านจากเวอร์ชันอยู่แล้ว — ส่วนนี้ให้ Console/แอปตรง) */
  async syncPlanMeta(): Promise<number> {
    const db = this.prisma.platform;
    const [plans, cur] = await Promise.all([db.plan.findMany(), currentPlanVersions(db)]);
    let n = 0;
    for (const p of plans) {
      const v = cur.get(p.code);
      if (!v?.planMeta) continue;
      const m = planMetaOf(p, v);
      if (
        m.nameTh === p.nameTh &&
        m.nameEn === p.nameEn &&
        m.badge === p.badge &&
        m.showOnWeb === p.showOnWeb
      )
        continue;
      // เทียบค่าที่อ่านก่อนเขียน (คนอื่นเขียนก่อน = ข้ามรอบนี้)
      const r = await db.plan.updateMany({
        where: {
          code: p.code,
          nameTh: p.nameTh,
          nameEn: p.nameEn,
          badge: p.badge,
          showOnWeb: p.showOnWeb,
        },
        data: m,
      });
      n += r.count;
    }
    return n;
  }

  // ───────────────────────── อีเมล ─────────────────────────

  private fmt(d: Date, lang: string) {
    return new Intl.DateTimeFormat(lang === 'th' ? 'th-TH' : 'en-GB', {
      dateStyle: 'long',
      timeStyle: 'short',
      timeZone: 'Asia/Bangkok',
    }).format(d);
  }

  /** owner ที่ใช้งานอยู่ของ tenant (locale ของอีเมล th/en) */
  private async owners(tx: Tx, tenantIds: string[]) {
    const [tenants, roles] = await Promise.all([
      tx.tenant.findMany({ where: { id: { in: tenantIds } }, select: { id: true, name: true } }),
      tx.role.findMany({
        where: { tenantId: { in: tenantIds }, code: 'owner' },
        select: { id: true },
      }),
    ]);
    const links = await tx.userRole.findMany({
      where: { roleId: { in: roles.map((r) => r.id) } },
      select: { userId: true },
    });
    const users = await tx.appUser.findMany({
      where: { id: { in: links.map((l) => l.userId) }, status: 'ACTIVE' },
      select: { email: true, locale: true, tenantId: true },
      orderBy: { createdAt: 'asc' },
    });
    const name = new Map(tenants.map((t) => [t.id, t.name]));
    return users.map((u) => ({
      ...u,
      locale: u.locale === 'th' ? ('th' as const) : ('en' as const),
      tenantName: name.get(u.tenantId) ?? '',
    }));
  }

  /**
   * แจ้งตั้งย้าย — วันมีผลต่อ tenant (รายปีที่ยังไม่สิ้นรอบ = สิ้นรอบ) + ยอดต่อเดือนก่อน VAT ที่ใช้ตัดสิน
   * จำนวนรถตัวอย่าง = committedVehicles (รายปี) → รถ active เดือนล่าสุด → ขั้นต่ำของช่วงรถเวอร์ชันใหม่
   */
  private async notifyScheduled(
    tx: Tx,
    a: {
      group: SourceGroup;
      planName: string;
      to: PlanVersion;
      effectiveFrom: Date;
      message: string | null;
    },
  ) {
    const g = a.group;
    const tenantIds = [...new Set(g.subs.map((s) => s.tenantId))];
    const usage = await tx.activeVehicleUsage.groupBy({
      by: ['tenantId', 'period'],
      where: { tenantId: { in: tenantIds }, excludedAt: null },
      _count: { _all: true },
    });
    const latest = new Map<string, { period: string; n: number }>();
    for (const u of usage) {
      const cur = latest.get(u.tenantId);
      if (!cur || u.period > cur.period)
        latest.set(u.tenantId, { period: u.period, n: u._count._all });
    }
    const owners = await this.owners(tx, tenantIds);
    await this.email.enqueueMany(
      tx,
      owners.map((o) => {
        const s = g.subs.find((x) => x.tenantId === o.tenantId)!;
        const cycle = s.billingCycle as BillingCycle;
        const eff =
          cycle === 'annual' && s.currentPeriodEnd && s.currentPeriodEnd > a.effectiveFrom
            ? s.currentPeriodEnd
            : a.effectiveFrom;
        const vehicles = Math.max(
          1,
          s.committedVehicles ?? latest.get(o.tenantId)?.n ?? a.to.vehicleMin,
        );
        const est = (v: PlanVersion) => estimatePlanCharge(pricingOf(v), vehicles, cycle);
        return {
          tenantId: o.tenantId,
          to: o.email,
          template: 'plan_migration_scheduled' as const,
          locale: o.locale,
          vars: {
            tenantName: safeName(o.tenantName),
            planName: safeName(a.planName),
            fromVersion: g.from.version,
            toVersion: a.to.version,
            effectiveDate: this.fmt(eff, o.locale),
            vehicles,
            monthlyBefore: money(est(g.from)?.monthly ?? null),
            monthlyAfter: money(est(a.to)?.monthly ?? null),
            priceIncrease: g.priceIncrease,
            entitlementsReduced: g.reduced.length > 0,
            ...(a.message ? { message: a.message } : {}),
          },
        };
      }),
    );
  }
}
