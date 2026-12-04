import { Injectable, Logger } from '@nestjs/common';
import type { PlanEntitlement, PlanVersion, Prisma, Subscription, Tenant } from '@prisma/client';
import {
  estimateMonthlyBill,
  planChangeProration,
  planEntitlementsReduced,
  type EntitlementMode,
  type PlanChangeProration,
  type VolumeTier,
} from '@tms/domain';
import { Clock } from '../../common/clock';
import { encodeId } from '../../common/ids';
import { ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { PrismaService } from '../../db/prisma.service';
import { platformAudit } from '../../platform/platform-audit';
import { readPlatformSetting } from '../../platform/platform-settings.service';
import { EntitlementService } from '../entitlements/entitlement.service';
import { currentPlanVersion } from '../entitlements/plan-catalog';
import { moveSubscriptionPlan, nextBangkokMonthStart } from '../entitlements/subscription';
import { TenantLifecycleService } from '../tenants/tenant-lifecycle.service';
import { tenantStatusOut } from '../tenants/tenant-status';
import { bangkokPeriod, readActiveVehicles } from '../usage/active-vehicles';
import { liveGauges } from '../usage/usage-metrics';
import type {
  CancelReasonCode,
  CancelResultDto,
  PendingPlanDto,
  PlanChangeProrationDto,
  PlanChangeResultDto,
  PlanLossDto,
  PlanOptionDto,
  PlanOptionsDto,
  PlanOverQuotaDto,
} from './plan-change.dto';

type Tx = Prisma.TransactionClient;
type Db = PrismaService['platform'] | Tx;

const BKK = 7 * 3600_000;

/** ต้นเดือนนี้ 00:00 เวลาไทย */
export function bangkokMonthStart(now: Date): Date {
  const b = new Date(now.getTime() + BKK);
  return new Date(Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), 1) - BKK);
}

/** + n เดือน (คงวันที่ — ใช้กับต้นเดือน/สิ้นรอบสัญญารายปี) */
function addMonthsAt(d: Date, n: number): Date {
  const b = new Date(d.getTime() + BKK);
  return new Date(
    Date.UTC(
      b.getUTCFullYear(),
      b.getUTCMonth() + n,
      b.getUTCDate(),
      b.getUTCHours(),
      b.getUTCMinutes(),
    ) - BKK,
  );
}

/** ข้อความเหตุผลที่ยกเลิก (ตัวเลือกของต้นแบบ v4 `bl.whys`) — ลง audit/ประวัติ */
export const CANCEL_REASON_TH: Record<CancelReasonCode, string> = {
  price: 'ราคาสูงเกินไป',
  features: 'ฟีเจอร์ไม่ครบ',
  other_system: 'ย้ายไปใช้ระบบอื่น',
  closing: 'ปิดกิจการ / หยุดธุรกิจ',
  other: 'อื่น ๆ',
};
const UNDO_REASON = 'ลูกค้ายกเลิกคำขอยกเลิก — ต่ออายุตามปกติ';

/** สถานะที่เปลี่ยนแพ็กเกจเองได้ (ทดลองใช้ = มีผลทันที ยังไม่คิดเงิน) */
const TRIAL_STATUSES = ['TRIALING', 'PENDING_VERIFICATION'];
/** ฟีเจอร์ที่แสดงใน dialog ดาวน์เกรด — ที่ขายในเฟส 1 (หน้าราคา/ตารางโมดูล) + หมวดโควตา */
const QUOTA_CATEGORY = 'โควตา';

type Actor = { type: 'tenant_user' | 'system'; id: string | null };

interface PeriodSub {
  billingCycle: string;
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
}

/**
 * สิ้นรอบที่จ่ายแล้ว (ยกเลิก/ดาวน์เกรดมีผลเวลานี้)
 * [DECISION — lead 29 พ.ย. 2569, ย้อนได้] รายเดือน = เดือนปฏิทินเวลาไทย (ต้นแบบ "ตัดรอบวันที่ 1" · PLT-090 ออกใบวันที่ 1)
 * → สิ้นรอบ = ต้นเดือนถัดไป 00:00 · ทดลองใช้ = trialEndsAt · รายปี = currentPeriodEnd (สิ้นรอบสัญญา)
 */
export function periodEndFor(status: string, sub: PeriodSub | null, now: Date): Date | null {
  if (!sub) return null;
  if (TRIAL_STATUSES.includes(status)) return sub.trialEndsAt;
  if (sub.billingCycle === 'annual') return sub.currentPeriodEnd;
  return nextBangkokMonthStart(now);
}

/**
 * เปลี่ยนแพ็กเกจ / ยกเลิกเมื่อครบรอบ ฝั่งลูกค้า (P1-ST3-T05; spec/01 PLT-092, PLT-093 · ต้นแบบ v4 `vBl` m=plan/cancel)
 * - อัปเกรด (ลำดับแคตตาล็อกสูงขึ้น) มีผลทันที: `tenant.plan_code` + subscription ไปเวอร์ชันที่มีผลของแพ็กเกจใหม่ · ประมาณการแบ่งตามวัน
 *   (`planChangeProration` ของ @tms/domain) เก็บใน `subscription_change.proration` ให้ฝ่ายการเงินออกบิลมือ (R-03)
 * - ดาวน์เกรด มีผลรอบถัดไป: `subscription.next_plan_version_id` → `applyDue()` (worker) เปลี่ยนเมื่อถึงต้นเดือนถัดไป
 * - ทดลองใช้: เลือกแพ็กเกจมีผลทันทีทั้งสองทาง (ยังไม่คิดเงิน) + `plan_selected_at` ("active-pending-payment" — plan/13) →
 *   ครบทดลองใช้แล้วเริ่มรอบบิล (active) แทน read_only (PLT-012 "ไม่เลือกแพ็กเกจ → read_only")
 * - ยกเลิก: `cancel_at_period_end` + เหตุผล → ครบรอบแล้ว `cancelled` (TenantLifecycleService — retention 90 วัน) · ยกเลิกการยกเลิกได้
 * - ตาราง tenant/subscription เขียนได้เฉพาะ role platform → ธุรกรรม platform + row lock ของ tenant (ลำดับ lock เดียวกับ lifecycle)
 * - ทุกการเปลี่ยนลง `subscription_change` + audit_log ของ tenant (ผู้ทำ + เหตุผล)
 */
@Injectable()
export class PlanChangeService {
  private readonly log = new Logger('PlanChangeService');

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly entitlements: EntitlementService,
    private readonly lifecycle: TenantLifecycleService,
  ) {}

  private get db() {
    return this.prisma.platform;
  }

  private tenantId(): string {
    return requestContext.require().tenantId!;
  }

  private actor(): Actor {
    return { type: 'tenant_user', id: requestContext.require().actorId ?? null };
  }

  // ───────────────────────── อ่าน: ตัวเลือกใน dialog ─────────────────────────

  async options(): Promise<PlanOptionsDto> {
    const tenantId = this.tenantId();
    const db = this.db;
    const now = this.clock.now();
    const t = await db.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    const sub = await db.subscription.findUnique({
      where: { tenantId },
      include: { planVersion: true, nextPlanVersion: { include: { plan: true } } },
    });
    const trial = TRIAL_STATUSES.includes(t.status);
    const cycle = sub?.billingCycle === 'annual' ? 'annual' : 'monthly';
    const blockedReason = this.blocked(t, sub, await platformPending(db, t, sub, now));
    const ctx = await this.usageContext(db, tenantId, now);
    const plans = await db.plan.findMany({ orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }] });
    const curPlan = plans.find((p) => p.code === t.planCode);
    const curVersion =
      sub && sub.planVersion.planCode === t.planCode
        ? sub.planVersion
        : await currentPlanVersion(db, t.planCode);
    const curRows = curVersion
      ? await db.planEntitlement.findMany({ where: { planVersionId: curVersion.id } })
      : [];
    const [features, grants] = await Promise.all([
      db.feature.findMany({ orderBy: [{ sortOrder: 'asc' }, { key: 'asc' }] }),
      db.tenantEntitlementOverride.findMany({
        where: { tenantId, mode: 'grant', OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
        select: { featureKey: true },
      }),
    ]);
    const granted = new Set(grants.map((g) => g.featureKey));
    const fromMonthly = curVersion ? this.monthly(curVersion, ctx) : null;
    const periodEnd = periodEndFor(t.status, sub, now);
    const out: PlanOptionDto[] = [];
    let prevIncluded = new Set<string>();
    let first = true;
    for (const p of plans) {
      const isCurrent = p.code === t.planCode;
      if (!isCurrent && p.status !== 'active') continue;
      const v = isCurrent ? curVersion : await currentPlanVersion(db, p.code);
      if (!v) continue;
      const rows = isCurrent
        ? curRows
        : await db.planEntitlement.findMany({ where: { planVersionId: v.id } });
      const included = new Set(rows.filter((r) => r.mode === 'included').map((r) => r.featureKey));
      const added = features.filter(
        (f) =>
          f.showOnWeb &&
          !f.isBasic &&
          f.type === 'boolean' &&
          included.has(f.key) &&
          (first || !prevIncluded.has(f.key)),
      );
      const rank = p.sortOrder - (curPlan?.sortOrder ?? 0);
      const direction = isCurrent
        ? 'current'
        : p.isContactSales
          ? 'contact_sales'
          : rank > 0 || (rank === 0 && p.code > t.planCode)
            ? 'upgrade'
            : 'downgrade';
      const selectable = direction === 'upgrade' || direction === 'downgrade';
      const effective = !selectable
        ? null
        : trial || direction === 'upgrade'
          ? 'immediate'
          : 'next_period';
      const monthly = this.monthly(v, ctx);
      const prorate =
        direction === 'upgrade' && !trial && cycle === 'monthly' && t.status === 'ACTIVE';
      out.push({
        code: p.code,
        name: p.nameTh,
        pricePerVehicleMonthly: v.pricePerVehicleMonthly?.toFixed(2) ?? null,
        minimumMonthly: v.minimumMonthly?.toFixed(2) ?? null,
        vehicleMin: v.vehicleMin,
        vehicleMax: v.vehicleMax,
        isContactSales: p.isContactSales,
        isCurrent,
        isFirst: first,
        addedFeatures: first ? [] : added.map((f) => f.nameTh),
        addedFeaturesComingSoon: first
          ? []
          : added.filter((f) => f.comingSoon).map((f) => f.nameTh),
        direction,
        effective,
        effectiveAt:
          effective === 'immediate'
            ? now.toISOString()
            : effective === 'next_period'
              ? (periodEnd?.toISOString() ?? null)
              : null,
        monthlyEstimate: monthly,
        proration: prorate
          ? this.prorationDto(
              planChangeProration({
                period: bangkokPeriod(now),
                day: bangkokDay(now),
                fromMonthly,
                toMonthly: monthly,
              }),
              bangkokPeriod(now),
              { code: t.planCode, name: curPlan?.nameTh ?? t.planCode },
              { code: p.code, name: p.nameTh },
            )
          : null,
        lostFeatures:
          direction === 'downgrade' ? this.losses(curRows, rows, features, granted) : [],
        overQuota: direction === 'downgrade' ? this.overQuota(rows, features, ctx, granted) : [],
      });
      prevIncluded = included;
      first = false;
    }
    const retentionDays = await readPlatformSetting<number>(db, 'retention.operationalDays');
    return {
      currentPlanCode: t.planCode,
      status: tenantStatusOut(t.status),
      billingCycle: cycle,
      trial,
      planSelected: !!sub?.planSelectedAt,
      billableVehicles: ctx.billable,
      blockedReason,
      pendingPlan: this.pending(sub, t, periodEnd),
      periodEnd: periodEnd?.toISOString() ?? null,
      retentionDays,
      plans: out,
    };
  }

  /** ดาวน์เกรดที่รอมีผล (แพ็กเกจอื่น — การย้ายเวอร์ชันราคาของแพ็กเกจเดิมไม่นับ) */
  pending(
    sub:
      | (Subscription & { nextPlanVersion: (PlanVersion & { plan: { nameTh: string } }) | null })
      | null,
    t: Pick<Tenant, 'planCode' | 'status'>,
    periodEnd: Date | null,
  ): PendingPlanDto | null {
    const n = sub?.nextPlanVersion;
    if (!n || n.planCode === t.planCode) return null;
    const at = periodEnd ?? sub!.currentPeriodEnd;
    return at ? { code: n.planCode, name: n.plan.nameTh, effectiveAt: at.toISOString() } : null;
  }

  private blocked(
    t: Pick<Tenant, 'status'>,
    sub: Pick<Subscription, 'billingCycle' | 'cancelAtPeriodEnd'> | null,
    platformPending = false,
  ): string | null {
    if (!sub || ![...TRIAL_STATUSES, 'ACTIVE'].includes(t.status)) return 'status';
    if (sub.cancelAtPeriodEnd) return 'cancel_pending';
    // ทีมผู้ให้บริการตั้งเปลี่ยนแพ็กเกจรอบถัดไปไว้ (Console PLT-102) — ลูกค้าไม่ทับ/ยกเลิกเอง [DECISION — lead 29 พ.ย. 2569, ย้อนได้]
    if (platformPending) return 'platform_change_pending';
    // [DECISION — lead 29 พ.ย. 2569, ย้อนได้] สัญญารายปี (PLT-091 จ่ายล่วงหน้าตาม committedVehicles) เปลี่ยนเองไม่ได้ —
    // ติดต่อผู้ให้บริการ (Console เปลี่ยนให้ — PLT-102) · docs/spec ไม่ระบุการคิดเงินแบ่งตามวันของสัญญารายปี
    if (!TRIAL_STATUSES.includes(t.status) && sub.billingCycle === 'annual') return 'annual';
    return null;
  }

  /** รถ active เดือนนี้ + ค่าตั้ง weight + จำนวนที่ใช้ของโควตา (dialog ดาวน์เกรด) */
  private async usageContext(db: Db, tenantId: string, now: Date) {
    const period = bangkokPeriod(now);
    const [usage, weight, gauges, webhooks] = await Promise.all([
      readActiveVehicles(db as never, tenantId, period, { tripCounts: false }),
      readPlatformSetting<string>(db as never, 'usage.subconWeight'),
      liveGauges(db as never, tenantId),
      db.webhookEndpoint.count({ where: { tenantId, status: 'ACTIVE' } }),
    ]);
    const e = estimateMonthlyBill({
      cycle: 'monthly',
      pricePerVehicleMonthly: '0.00',
      minimumMonthly: null,
      annualDiscountPct: '0.00',
      volumeTiers: [],
      committedVehicles: null,
      ownVehicles: usage.own,
      subcontractVehicles: usage.subcontract,
      subconWeight: weight,
    });
    return {
      own: usage.own,
      sub: usage.subcontract,
      weight,
      billable: e.billableVehicles.replace(/\.00$/, ''),
      used: {
        veh: usage.count,
        conn: gauges.conn,
        users: gauges.users,
        webhook: webhooks,
      } as Record<string, number>,
    };
  }

  /** ยอดต่อเดือน (ก่อน VAT) ของเวอร์ชันนี้ ณ รถ active เดือนนี้ — ฐาน max(ค่ารถตาม tier, ขั้นต่ำ) · ตกลงราคา = null */
  private monthly(
    v: PlanVersion,
    ctx: { own: number; sub: number; weight: string },
  ): string | null {
    const e = estimateMonthlyBill({
      cycle: 'monthly',
      pricePerVehicleMonthly: v.pricePerVehicleMonthly?.toFixed(2) ?? null,
      minimumMonthly: v.minimumMonthly?.toFixed(2) ?? null,
      annualDiscountPct: v.annualDiscountPct.toFixed(2),
      volumeTiers: (Array.isArray(v.volumeTiers) ? v.volumeTiers : []) as unknown as VolumeTier[],
      committedVehicles: null,
      ownVehicles: ctx.own,
      subcontractVehicles: ctx.sub,
      subconWeight: ctx.weight,
    });
    return e.baseCharge;
  }

  private prorationDto(
    p: PlanChangeProration,
    period: string,
    from: { code: string; name: string },
    to: { code: string; name: string },
  ): PlanChangeProrationDto {
    return {
      period,
      day: p.day,
      daysInMonth: p.daysInMonth,
      from: { planCode: from.code, planName: from.name, ...p.from },
      to: { planCode: to.code, planName: to.name, ...p.to },
      subtotal: p.subtotal,
      difference: p.difference,
      vatEstimate: p.vatEstimate,
      totalEstimate: p.totalEstimate,
    };
  }

  /** ฟีเจอร์/โควตาที่จะเสีย (PLT-092) — ไม่นับฟีเจอร์ที่ได้สิทธิ์พิเศษ (grant) จากทีมผู้ให้บริการ */
  private losses(
    from: PlanEntitlement[],
    to: PlanEntitlement[],
    features: { key: string; nameTh: string; category: string; showOnWeb: boolean }[],
    granted: Set<string>,
  ): PlanLossDto[] {
    const cast = (r: PlanEntitlement[]) =>
      r.map((x) => ({ featureKey: x.featureKey, mode: x.mode as EntitlementMode, limit: x.limit }));
    const keys = new Set(planEntitlementsReduced(cast(from), cast(to)));
    const a = new Map(from.map((r) => [r.featureKey, r]));
    const b = new Map(to.map((r) => [r.featureKey, r]));
    return features
      .filter(
        (f) =>
          keys.has(f.key) && !granted.has(f.key) && (f.showOnWeb || f.category === QUOTA_CATEGORY),
      )
      .map((f) => {
        const x = a.get(f.key);
        const y = b.get(f.key);
        const kind =
          !y || y.mode === 'not_available' ? 'removed' : y.mode === 'addon' ? 'addon' : 'limit';
        return {
          key: f.key,
          nameTh: f.nameTh,
          kind,
          fromLimit: x?.limit ?? null,
          toLimit: kind === 'limit' ? (y?.limit ?? null) : null,
        };
      });
  }

  /** รายการที่ใช้อยู่เกินโควตาของแพ็กเกจใหม่ (รถ active เดือนนี้ · connector · ผู้ใช้ · webhook) */
  private overQuota(
    to: PlanEntitlement[],
    features: { key: string; nameTh: string }[],
    ctx: { used: Record<string, number> },
    granted: Set<string>,
  ): PlanOverQuotaDto[] {
    const b = new Map(to.map((r) => [r.featureKey, r]));
    const out: PlanOverQuotaDto[] = [];
    for (const f of features) {
      const used = ctx.used[f.key];
      if (used === undefined || used <= 0 || granted.has(f.key)) continue;
      const e = b.get(f.key);
      const limit = !e || e.mode !== 'included' ? 0 : e.limit;
      if (limit === null || used <= limit) continue;
      out.push({ key: f.key, nameTh: f.nameTh, used, limit, over: used - limit });
    }
    return out;
  }

  // ───────────────────────── เขียน ─────────────────────────

  /** row lock tenant → อ่าน tenant + subscription (ลำดับ lock เดียวกับ lifecycle/Console: tenant ก่อน subscription) */
  private async lockedRaw(tx: Tx, tenantId: string) {
    await tx.$queryRaw`SELECT id FROM tenant WHERE id = ${tenantId}::uuid FOR UPDATE`;
    const t = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    const sub = await tx.subscription.findUnique({
      where: { tenantId },
      include: { planVersion: true, nextPlanVersion: true },
    });
    return { t, sub };
  }

  /**
   * คำขอของลูกค้า: lock แล้วปิดรอบที่ครบแล้วก่อน (เช่น 1 ธ.ค. 00:03 ก่อน worker รอบ 10 นาที — ดาวน์เกรด/ยกเลิกของเดือนก่อนมีผลก่อน)
   * แล้วอ่านใหม่ · ผู้เรียกล้าง cache สิทธิ์หลัง commit
   */
  /** Console (P1-ST4-T02) ใช้ก่อนเปลี่ยนแพ็กเกจ: lock tenant + ปิดทดลองใช้/รอบที่ครบแล้ว แล้วอ่านใหม่ (เหมือนคำขอของลูกค้า) */
  lockAndRoll(tx: Tx, tenantId: string, now: Date) {
    return this.locked(tx, tenantId, now);
  }

  private async locked(tx: Tx, tenantId: string, now: Date) {
    const first = await this.lockedRaw(tx, tenantId);
    // ทดลองใช้ที่ครบแล้ว (เลือกแพ็กเกจ/ขอยกเลิกไว้) ปิดก่อนเหมือน worker — ไม่ตอบวันมีผลที่ผ่านไปแล้ว
    const changed =
      (await this.endTrialIn(tx, first.t, first.sub, now)) ||
      (await this.rollIn(tx, first.t, first.sub, now));
    return changed ? this.lockedRaw(tx, tenantId) : first;
  }

  async changePlan(planCode: string): Promise<PlanChangeResultDto> {
    const tenantId = this.tenantId();
    const now = this.clock.now();
    const actor = this.actor();
    const res = await this.db.$transaction(
      async (tx) => {
        const { t, sub } = await this.locked(tx, tenantId, now);
        if (!sub)
          throw new ProblemException('plan_change_unavailable', undefined, undefined, {
            reason: 'status',
          });
        const blocked = this.blocked(t, sub, await platformPending(tx, t, sub, now));
        if (blocked === 'cancel_pending') throw new ProblemException('subscription_cancel_pending');
        if (blocked)
          throw new ProblemException('plan_change_unavailable', undefined, undefined, {
            reason: blocked,
          });
        const plan = await tx.plan.findUnique({ where: { code: planCode } });
        const target =
          plan && (plan.code === t.planCode || plan.status === 'active')
            ? await currentPlanVersion(tx, plan.code)
            : null;
        if (!plan || !target)
          throw new ProblemException('validation_failed', undefined, [
            { field: 'planCode', code: 'unknown_plan', message: 'plan not found' },
          ]);
        const same = plan.code === t.planCode;
        if (!same && plan.isContactSales)
          throw new ProblemException('plan_change_unavailable', undefined, undefined, {
            reason: 'contact_sales',
          });
        const nothing = () =>
          new ProblemException('validation_failed', undefined, [
            { field: 'planCode', code: 'nothing_to_change', message: 'already on this plan' },
          ]);
        const trial = TRIAL_STATUSES.includes(t.status);
        const fromVersion = sub.planVersion;
        const base = {
          tenantId,
          fromPlanCode: t.planCode,
          fromPlanVersionId: fromVersion.id,
          actorType: actor.type,
          actorId: actor.id,
        };

        // ── ทดลองใช้: เลือกแพ็กเกจ (มีผลทันที ยังไม่คิดเงิน) ──
        if (trial) {
          if (same && sub.planSelectedAt) throw nothing();
          if (!same) await this.movePlan(tx, tenantId, plan.code);
          await tx.subscription.update({
            where: { tenantId },
            data: { planSelectedAt: now, version: { increment: 1 } },
          });
          const v = same ? fromVersion : await this.versionOf(tx, tenantId);
          await recordPlanChange(tx, {
            ...base,
            kind: 'plan_selected',
            toPlanCode: plan.code,
            toPlanVersionId: v.id,
            effectiveAt: now,
          });
          return {
            kind: 'plan_selected',
            planCode: plan.code,
            effective: 'immediate',
            effectiveAt: now.toISOString(),
            proration: null,
            moved: !same,
          };
        }

        const curPlan = await tx.plan.findUniqueOrThrow({ where: { code: t.planCode } });
        const pendingOther =
          sub.nextPlanVersion && sub.nextPlanVersion.planCode !== t.planCode
            ? sub.nextPlanVersion
            : null;
        const pendingSame =
          sub.nextPlanVersion && sub.nextPlanVersion.planCode === t.planCode
            ? sub.nextPlanVersion
            : null;
        const periodEnd = nextBangkokMonthStart(now);

        // ── เลือกแพ็กเกจปัจจุบัน = ยกเลิกดาวน์เกรดที่รอ ──
        if (same) {
          if (!pendingOther) throw nothing();
          await tx.subscription.update({
            where: { tenantId },
            data: { nextPlanVersionId: null, version: { increment: 1 } },
          });
          await recordPlanChange(tx, {
            ...base,
            kind: 'downgrade_cancelled',
            toPlanCode: pendingOther.planCode,
            toPlanVersionId: pendingOther.id,
            effectiveAt: now,
          });
          return {
            kind: 'downgrade_cancelled',
            planCode: plan.code,
            effective: 'immediate',
            effectiveAt: now.toISOString(),
            proration: null,
            moved: false,
          };
        }

        const upgrade =
          plan.sortOrder > curPlan.sortOrder ||
          (plan.sortOrder === curPlan.sortOrder && plan.code > curPlan.code);
        if (upgrade) {
          // ── อัปเกรด: มีผลทันที + ประมาณการแบ่งตามวัน ──
          const ctx = await this.usageContext(tx, tenantId, now);
          const period = bangkokPeriod(now);
          const p = this.prorationDto(
            planChangeProration({
              period,
              day: bangkokDay(now),
              fromMonthly: this.monthly(fromVersion, ctx),
              toMonthly: this.monthly(target, ctx),
            }),
            period,
            { code: curPlan.code, name: curPlan.nameTh },
            { code: plan.code, name: plan.nameTh },
          );
          await this.movePlan(tx, tenantId, plan.code);
          const v = await this.versionOf(tx, tenantId);
          await recordPlanChange(tx, {
            ...base,
            kind: 'upgrade',
            toPlanCode: plan.code,
            toPlanVersionId: v.id,
            effectiveAt: now,
            proration: { ...p, billableVehicles: ctx.billable },
          });
          return {
            kind: 'upgrade',
            planCode: plan.code,
            effective: 'immediate',
            effectiveAt: now.toISOString(),
            proration: p,
            moved: true,
          };
        }

        // ── ดาวน์เกรด: มีผลต้นรอบบิลถัดไป ──
        // การย้ายเวอร์ชันราคาของแพ็กเกจเดิมที่รอมีผล (P1-ST4-T03) — ไม่ทับ (ทีมผู้ให้บริการแจ้งลูกค้าไว้แล้ว)
        if (pendingSame)
          throw new ProblemException('plan_change_unavailable', undefined, undefined, {
            reason: 'price_migration_pending',
          });
        if (pendingOther?.planCode === plan.code) throw nothing();
        await tx.subscription.update({
          where: { tenantId },
          data: {
            nextPlanVersionId: target.id,
            // รอบบิลรายเดือน = เดือนปฏิทินเวลาไทย (periodEndFor) — ให้ worker ใช้เวลาเดียวกับที่ dialog แสดง
            // ปิดรอบที่ครบแล้วใน locked() แล้ว — คงต้นรอบเดิม (รอบแรกหลังทดลองใช้เริ่มกลางเดือน) ตั้งแค่สิ้นรอบตามที่ dialog แสดง
            currentPeriodEnd: periodEnd,
            version: { increment: 1 },
          },
        });
        await recordPlanChange(tx, {
          ...base,
          kind: 'downgrade',
          toPlanCode: plan.code,
          toPlanVersionId: target.id,
          effectiveAt: periodEnd,
          ...(pendingOther
            ? { reason: `แทนดาวน์เกรดเป็น ${pendingOther.planCode} ที่ตั้งไว้ก่อนหน้า` }
            : {}),
        });
        return {
          kind: 'downgrade',
          planCode: plan.code,
          effective: 'next_period',
          effectiveAt: periodEnd.toISOString(),
          proration: null,
          moved: false,
        };
      },
      { timeout: 30_000 },
    );
    // ฟีเจอร์ใหม่ใช้ได้ทันที (instance นี้ — instance อื่นหมดอายุเองตาม TTL 60 วิ)
    // (รวมกรณีปิดรอบเดือนก่อนในคำขอนี้)
    this.entitlements.invalidate(tenantId);
    const { moved: _moved, ...dto } = res;
    return dto;
  }

  async cancel(reasonCode: CancelReasonCode, text?: string): Promise<CancelResultDto> {
    const tenantId = this.tenantId();
    const now = this.clock.now();
    const actor = this.actor();
    if (reasonCode === 'other' && !text)
      throw new ProblemException('validation_failed', undefined, [
        { field: 'reason', code: 'required', message: 'reason is required for other' },
      ]);
    const reason = text ? `${CANCEL_REASON_TH[reasonCode]}: ${text}` : CANCEL_REASON_TH[reasonCode];
    const retentionDays = await readPlatformSetting<number>(this.db, 'retention.operationalDays');
    const effectiveAt = await this.db.$transaction(async (tx) => {
      const { t, sub } = await this.locked(tx, tenantId, now);
      // PLT-015 / ตาราง 1.6: active/trialing → cancelled เมื่อครบรอบ · ค้างชำระ/ระงับ ยกเลิกเองไม่ได้ (เดินตาม dunning)
      if (!sub || !['ACTIVE', 'TRIALING'].includes(t.status))
        throw new ProblemException('invalid_state_transition', undefined, undefined, {
          from: tenantStatusOut(t.status),
          to: 'cancelled',
        });
      if (sub.cancelAtPeriodEnd) throw new ProblemException('subscription_cancel_pending');
      // [DECISION — lead 29 พ.ย. 2569, ย้อนได้] ไม่มีวันสิ้นรอบ (ทดลองใช้ไม่มี trialEndsAt / รายปีไม่มี currentPeriodEnd) → 409
      // (`reason: no_period_end`) — ไม่เดาวันเอง ให้ทีมผู้ให้บริการตั้งรอบก่อน (ไม่อย่างนั้นคำขอค้างไม่มีวันปิด)
      const end = periodEndFor(t.status, sub, now);
      // ทดลองใช้หมดแล้วแต่ cron ยังไม่ทำ read_only (ไม่ได้เลือกแพ็กเกจ) — ไม่รับคำขอที่วันมีผลผ่านไปแล้ว
      if (end && end <= now)
        throw new ProblemException('invalid_state_transition', undefined, undefined, {
          from: tenantStatusOut(t.status),
          to: 'cancelled',
          reason: 'trial_ended',
        });
      if (!end)
        throw new ProblemException('invalid_state_transition', undefined, undefined, {
          from: tenantStatusOut(t.status),
          to: 'cancelled',
          reason: 'no_period_end',
        });
      const monthly = t.status === 'ACTIVE' && sub.billingCycle !== 'annual';
      await tx.subscription.update({
        where: { tenantId },
        data: {
          cancelAtPeriodEnd: true,
          cancelRequestedAt: now,
          cancelReasonCode: reasonCode,
          cancelReason: text ?? null,
          // ยกเลิกแล้วดาวน์เกรดที่รอไม่มีผล (worker ปิดบัญชีก่อน) — ล้างไว้ ยกเลิกการยกเลิกแล้วต่อด้วยแพ็กเกจปัจจุบัน
          nextPlanVersionId: null,
          ...(monthly ? { currentPeriodEnd: end } : {}),
          version: { increment: 1 },
        },
      });
      await recordPlanChange(tx, {
        tenantId,
        kind: 'cancel_requested',
        fromPlanCode: t.planCode,
        fromPlanVersionId: sub.planVersionId,
        effectiveAt: end,
        reasonCode,
        reason,
        actorType: actor.type,
        actorId: actor.id,
      });
      return end;
    });
    this.entitlements.invalidate(tenantId);
    return { cancelAtPeriodEnd: true, effectiveAt: effectiveAt.toISOString(), retentionDays };
  }

  async undoCancel(text?: string): Promise<CancelResultDto> {
    const tenantId = this.tenantId();
    const now = this.clock.now();
    const actor = this.actor();
    const reason = text || UNDO_REASON;
    const retentionDays = await readPlatformSetting<number>(this.db, 'retention.operationalDays');
    await this.db.$transaction(async (tx) => {
      const { t, sub } = await this.locked(tx, tenantId, now);
      if (!sub?.cancelAtPeriodEnd || t.status === 'CANCELLED')
        throw new ProblemException('invalid_state_transition', undefined, undefined, {
          from: tenantStatusOut(t.status),
          to: 'undo_cancel',
        });
      await tx.subscription.update({
        where: { tenantId },
        data: {
          cancelAtPeriodEnd: false,
          cancelRequestedAt: null,
          cancelReasonCode: null,
          cancelReason: null,
          version: { increment: 1 },
        },
      });
      await recordPlanChange(tx, {
        tenantId,
        kind: 'cancel_undone',
        fromPlanCode: t.planCode,
        fromPlanVersionId: sub.planVersionId,
        effectiveAt: now,
        reason,
        actorType: actor.type,
        actorId: actor.id,
      });
    });
    this.entitlements.invalidate(tenantId);
    return { cancelAtPeriodEnd: false, effectiveAt: null, retentionDays };
  }

  /** เปลี่ยนแพ็กเกจทันที: tenant.plan_code + subscription → เวอร์ชันที่มีผลของแพ็กเกจใหม่ (ล้าง next ที่รอ) */
  private async movePlan(tx: Tx, tenantId: string, planCode: string) {
    await tx.tenant.update({ where: { id: tenantId }, data: { planCode } });
    await moveSubscriptionPlan(tx, tenantId, planCode);
  }

  private async versionOf(tx: Tx, tenantId: string) {
    const s = await tx.subscription.findUniqueOrThrow({
      where: { tenantId },
      include: { planVersion: true },
    });
    return s.planVersion;
  }

  // ───────────────────────── worker: ถึงสิ้นรอบ ─────────────────────────

  /**
   * worker ทุก 10 นาที (idempotent — row lock ของ tenant + ตรวจซ้ำหลัง lock):
   * 1) ทดลองใช้ครบ (trialEndsAt ≤ now) + ขอยกเลิก → cancelled · + เลือกแพ็กเกจแล้ว → active เริ่มรอบบิลรายเดือน (รอชำระงวดแรก)
   * 2) รอบบิลครบ (currentPeriodEnd ≤ now; active/past_due): ขอยกเลิก → cancelled (เฉพาะ active — ค้างชำระเดินตาม dunning) ·
   *    ดาวน์เกรด/เวอร์ชันที่รอ → มีผล · แล้วเลื่อนรอบ (รายเดือน = เดือนปฏิทินไทยที่มี now · รายปี +12 เดือน)
   */
  async applyDue(now: Date = this.clock.now()): Promise<{ applied: number; failed: number }> {
    const r = { applied: 0, failed: 0 };
    const trials = await this.db.subscription.findMany({
      where: {
        status: 'trialing',
        trialEndsAt: { lte: now },
        OR: [{ planSelectedAt: { not: null } }, { cancelAtPeriodEnd: true }],
        tenant: { status: 'TRIALING', mode: 'live' },
      },
      select: { tenantId: true },
    });
    const due = await this.db.subscription.findMany({
      where: {
        status: { in: ['active', 'past_due'] },
        currentPeriodEnd: { lte: now },
        tenant: { mode: 'live' },
        // ค้างชำระ + ขอยกเลิก = ยังเดินต่อไม่ได้ (รอชำระ/dunning) — ไม่ lock ซ้ำทุก 10 นาที
        NOT: { status: 'past_due', cancelAtPeriodEnd: true },
      },
      select: { tenantId: true },
    });
    for (const [kind, rows] of [
      ['trial', trials],
      ['period', due],
    ] as const)
      for (const s of rows) {
        try {
          const done =
            kind === 'trial'
              ? await this.endTrial(s.tenantId, now)
              : await this.db.$transaction(
                  async (tx) => {
                    const { t, sub } = await this.lockedRaw(tx, s.tenantId);
                    return this.rollIn(tx, t, sub, now);
                  },
                  { timeout: 30_000 },
                );
          if (done) {
            r.applied += 1;
            this.entitlements.invalidate(s.tenantId);
          }
        } catch (e) {
          r.failed += 1;
          this.log.warn(`${kind} ${s.tenantId}: ${(e as Error).message} — retry next tick`);
        }
      }
    return r;
  }

  private async endTrial(tenantId: string, now: Date): Promise<boolean> {
    return this.db.$transaction(
      async (tx) => {
        const { t, sub } = await this.lockedRaw(tx, tenantId);
        return this.endTrialIn(tx, t, sub, now);
      },
      { timeout: 30_000 },
    );
  }

  /** ทดลองใช้ครบของ tenant ที่ lock แล้ว — เฉพาะที่เลือกแพ็กเกจ (→ active) หรือขอยกเลิก (→ cancelled); อื่น ๆ = cron วงจรสถานะ */
  private async endTrialIn(tx: Tx, t: Tenant, sub: LockedSub | null, now: Date): Promise<boolean> {
    const tenantId = t.id;
    if (t.status !== 'TRIALING' || !sub?.trialEndsAt || sub.trialEndsAt > now) return false;
    if (!sub.planSelectedAt && !sub.cancelAtPeriodEnd) return false;
    const at = sub.trialEndsAt;
    if (sub.cancelAtPeriodEnd) {
      const reason = `ครบระยะทดลองใช้หลังลูกค้าขอยกเลิก (${cancelLabel(sub)})`;
      const r = await this.lifecycle.transition(
        {
          tenantId,
          to: 'CANCELLED',
          reason,
          actor: { type: 'system' },
          expectFrom: 'TRIALING',
          auditAction: 'subscription.cancelled',
          effectiveAt: at,
        },
        tx,
      );
      if (!r) return false;
      await tx.subscription.update({
        where: { tenantId },
        data: { cancelAtPeriodEnd: false, nextPlanVersionId: null, version: { increment: 1 } },
      });
      await recordPlanChange(tx, {
        tenantId,
        kind: 'cancelled',
        fromPlanCode: t.planCode,
        fromPlanVersionId: sub.planVersionId,
        effectiveAt: at,
        reasonCode: sub.cancelReasonCode,
        reason,
        actorType: 'system',
        actorId: null,
        // lifecycle.transition ลง audit_log `subscription.cancelled` + version +1 แล้ว
        audit: false,
        bump: false,
      });
      return true;
    }
    // เลือกแพ็กเกจแล้ว ("active-pending-payment") → active · รอบบิลแรก = จากวันหมดทดลองถึงต้นเดือนถัดไป (ใบแรกออกวันที่ 1 — PLT-090)
    const reason = 'ครบระยะทดลองใช้ — ลูกค้าเลือกแพ็กเกจแล้ว เริ่มรอบบิล (รอชำระงวดแรก)';
    const r = await this.lifecycle.transition(
      {
        tenantId,
        to: 'ACTIVE',
        reason,
        actor: { type: 'system' },
        expectFrom: 'TRIALING',
        auditAction: 'subscription.trial_converted',
        effectiveAt: at,
      },
      tx,
    );
    if (!r) return false;
    // รายเดือน = ถึงต้นเดือนถัดไป · รายปี (PLT-091 สัญญา 12 เดือน) = +12 เดือนจากวันหมดทดลอง
    const end =
      sub.billingCycle === 'annual'
        ? addMonthsAt(at, 12)
        : nextBangkokMonthStart(at) > now
          ? nextBangkokMonthStart(at)
          : nextBangkokMonthStart(now);
    await tx.subscription.update({
      where: { tenantId },
      data: { currentPeriodStart: at, currentPeriodEnd: end, version: { increment: 1 } },
    });
    // ฝ่ายการเงินต้องเห็น: active โดยยังไม่เคยชำระ → ออกใบงวดแรก (Console: `firstPaymentPending` ในรายการ/รายละเอียดลูกค้า)
    // ยังไม่มีช่องแจ้งเตือนทีมงานในแพลตฟอร์ม — ลง platform_audit_log ให้ค้นได้จากหน้า Audit ของ Console
    await platformAudit(tx, {
      action: 'subscription.first_invoice_due',
      entityType: 'tenant',
      entityId: encodeId('tenant', tenantId),
      platformUserId: null,
      reason,
      after: {
        actor: 'system',
        planCode: t.planCode,
        periodStart: at.toISOString(),
        periodEnd: end.toISOString(),
      },
    });
    return true;
  }

  /**
   * ครบรอบบิลของ subscription ที่ lock แล้ว (worker และคำขอของลูกค้าที่มาถึงก่อน worker — กันแข่งช่วงข้ามเดือน)
   * คืน true เมื่อมีการเปลี่ยน (ปิดบัญชี / ใช้แพ็กเกจที่รอ / เลื่อนรอบ)
   */
  private async rollIn(tx: Tx, t: Tenant, sub: LockedSub | null, now: Date): Promise<boolean> {
    if (!sub?.currentPeriodEnd || sub.currentPeriodEnd > now) return false;
    if (!['active', 'past_due'].includes(sub.status)) return false;
    const tenantId = t.id;
    const end = sub.currentPeriodEnd;
    if (sub.cancelAtPeriodEnd) {
      // ค้างชำระ/ระงับอยู่ = ยังไม่ปิด (ตาราง 1.6 ไม่มี past_due → cancelled) — ชำระแล้วกลับ active จึงปิดรอบถัดไปของ worker
      if (t.status !== 'ACTIVE') return false;
      const reason = `ครบรอบบิลหลังลูกค้าขอยกเลิก (${cancelLabel(sub)})`;
      const r = await this.lifecycle.transition(
        {
          tenantId,
          to: 'CANCELLED',
          reason,
          actor: { type: 'system' },
          expectFrom: 'ACTIVE',
          auditAction: 'subscription.cancelled',
          effectiveAt: end,
        },
        tx,
      );
      if (!r) return false;
      await tx.subscription.update({
        where: { tenantId },
        data: { cancelAtPeriodEnd: false, nextPlanVersionId: null, version: { increment: 1 } },
      });
      await recordPlanChange(tx, {
        tenantId,
        kind: 'cancelled',
        fromPlanCode: t.planCode,
        fromPlanVersionId: sub.planVersionId,
        effectiveAt: end,
        reasonCode: sub.cancelReasonCode,
        reason,
        actorType: 'system',
        actorId: null,
        audit: false,
        bump: false,
      });
      return true;
    }
    const next = sub.nextPlanVersion;
    if (next) {
      if (next.planCode !== t.planCode) await this.movePlan(tx, tenantId, next.planCode);
      else
        await tx.subscription.update({
          where: { tenantId },
          data: { planVersionId: next.id, nextPlanVersionId: null, version: { increment: 1 } },
        });
      const v = await this.versionOf(tx, tenantId);
      await recordPlanChange(tx, {
        tenantId,
        kind: 'next_plan_applied',
        fromPlanCode: t.planCode,
        toPlanCode: next.planCode,
        fromPlanVersionId: sub.planVersionId,
        toPlanVersionId: v.id,
        effectiveAt: end,
        reason: 'ถึงต้นรอบบิล — เปลี่ยนเป็นแพ็กเกจที่ตั้งไว้ให้มีผลรอบถัดไป',
        actorType: 'system',
        actorId: null,
        toVersion: v.version,
      });
    }
    // เลื่อนรอบ
    let start = end;
    let nextEnd: Date;
    if (sub.billingCycle === 'annual') {
      nextEnd = addMonthsAt(end, 12);
      while (nextEnd <= now) {
        start = nextEnd;
        nextEnd = addMonthsAt(nextEnd, 12);
      }
    } else {
      nextEnd = nextBangkokMonthStart(now);
      start = bangkokMonthStart(now);
    }
    await tx.subscription.update({
      where: { tenantId },
      data: { currentPeriodStart: start, currentPeriodEnd: nextEnd, version: { increment: 1 } },
    });
    // เลื่อนรอบอย่างเดียว (ไม่มี recordPlanChange) — ข้อมูลที่ Console เปิดค้างไว้ล้าสมัย → version +1 ครั้งเดียว
    if (!next) await bumpVersion(tx, tenantId, null);
    return true;
  }
}

type LockedSub = Subscription & { planVersion: PlanVersion; nextPlanVersion: PlanVersion | null };

const cancelLabel = (sub: Pick<Subscription, 'cancelReasonCode' | 'cancelReason'>) =>
  `${CANCEL_REASON_TH[(sub.cancelReasonCode ?? 'other') as CancelReasonCode]}${sub.cancelReason ? `: ${sub.cancelReason}` : ''}`;

/**
 * เปลี่ยนแพ็กเกจรอบถัดไปที่รออยู่ ตั้งโดยทีมผู้ให้บริการ — ดูประวัติล่าสุดที่ตั้ง/ล้างการรอ: ทีมงานตั้งไว้ (มีผลภายหลัง) ไปแพ็กเกจเดียวกับ next
 * (เทียบรหัสแพ็กเกจ ไม่ใช่ id เวอร์ชัน — การย้ายเวอร์ชันราคา P1-ST4-T03 remap next ไปเวอร์ชันอื่นของแพ็กเกจเดียวกันได้)
 */
export async function platformPending(
  db: Db,
  t: Pick<Tenant, 'id' | 'planCode'>,
  sub: { nextPlanVersionId: string | null; nextPlanVersion?: { planCode: string } | null } | null,
  /** เวลาของแอป (Clock) — effectiveAt คำนวณจาก Clock (สิ้นรอบเวลาไทย) */
  now: Date,
): Promise<boolean> {
  const code = sub?.nextPlanVersion?.planCode;
  if (!sub?.nextPlanVersionId || !code || code === t.planCode) return false;
  const last = await db.subscriptionChange.findFirst({
    where: {
      tenantId: t.id,
      kind: { in: ['upgrade', 'downgrade', 'downgrade_cancelled', 'next_plan_applied'] },
    },
    orderBy: { createdAt: 'desc' },
    select: { actorType: true, toPlanCode: true, effectiveAt: true, createdAt: true },
  });
  // "ตั้งให้มีผลภายหลัง" = effectiveAt หลังเวลาที่บันทึก · createdAt มาจากนาฬิกา DB ส่วน effectiveAt มาจาก Clock ของแอป →
  // เทียบกับ `now` (Clock) ด้วย ไม่ให้ผลขึ้นกับว่านาฬิกาสองตัวตรงกันหรือไม่ (test ตรึง Clock; ขอบเดือนเวลาไทย)
  // — ในระบบจริง now ≥ createdAt จึงได้ผลเท่าเดิม (effectiveAt > now ⇒ effectiveAt > createdAt)
  return (
    last?.actorType === 'platform_user' &&
    last.toPlanCode === code &&
    (last.effectiveAt > last.createdAt || last.effectiveAt > now)
  );
}

/** tenant.version +1 (optimistic lock ของ Console — P1-ST4-T02) · versionBy = ทีมงานที่ทำ หรือ null (ลูกค้า/ระบบ) */
async function bumpVersion(tx: Tx, tenantId: string, platformUserId: string | null) {
  await tx.tenant.update({
    where: { id: tenantId },
    data: { version: { increment: 1 }, versionBy: platformUserId },
  });
}

/**
 * จุดเดียวที่บันทึกการเปลี่ยนแพ็กเกจ/ยกเลิก (ลูกค้า + worker): `subscription_change` + audit_log ของ tenant ในธุรกรรมเดียวกัน
 * + `tenant.version++` (optimistic lock ของ Console — P1-ST4-T02) + platform_audit_log เมื่อระบบทำ — ลูกค้า/Console/worker ผ่านที่นี่
 */
export async function recordPlanChange(
  tx: Tx,
  c: {
    tenantId: string;
    kind: string;
    fromPlanCode?: string | null;
    toPlanCode?: string | null;
    fromPlanVersionId?: string | null;
    toPlanVersionId?: string | null;
    effectiveAt: Date;
    reasonCode?: string | null;
    reason?: string | null;
    proration?: unknown;
    actorType: string;
    actorId: string | null;
    /** เลขเวอร์ชันราคาปลายทาง (ลง audit) */
    toVersion?: number;
    /** false = ผู้เรียกลง audit_log เองแล้ว (เช่น lifecycle.transition / Console `platform.plan_changed`) */
    audit?: boolean;
    /** false = ผู้เรียกเพิ่ม tenant.version แล้ว (lifecycle.transition / Console `bumpTenantVersion`) */
    bump?: boolean;
  },
): Promise<void> {
  const { audit = true, bump = true, toVersion, ...row } = c;
  await tx.subscriptionChange.create({
    data: { ...row, proration: (c.proration ?? undefined) as Prisma.InputJsonValue | undefined },
  });
  // P1-ST4-T02 optimistic lock ของ drawer ลูกค้าใน Console — ทุกการเปลี่ยนแพ็กเกจ/ยกเลิกทำให้ข้อมูลที่เปิดค้างไว้ล้าสมัย
  if (bump) await bumpVersion(tx, c.tenantId, c.actorType === 'platform_user' ? c.actorId : null);
  if (!audit) return;
  const after = {
    planCode: c.toPlanCode ?? c.fromPlanCode ?? null,
    ...(toVersion !== undefined ? { version: toVersion } : {}),
    effectiveAt: c.effectiveAt.toISOString(),
    ...(c.reasonCode ? { reasonCode: c.reasonCode } : {}),
  };
  // ระบบ (worker) → ทีมงานค้นได้จากหน้า Audit ของ Console ด้วย (แทน `platform.subscription_next_*_applied` เดิมของ T02)
  if (c.actorType === 'system')
    await platformAudit(tx, {
      action: `subscription.${c.kind}`,
      entityType: 'tenant',
      entityId: encodeId('tenant', c.tenantId),
      platformUserId: null,
      reason: c.reason ?? null,
      before: { planCode: c.fromPlanCode ?? null },
      after: { actor: 'system', ...after },
    });
  const ctx = requestContext.get();
  await tx.auditLog.create({
    data: {
      tenantId: c.tenantId,
      actorId:
        c.actorType === 'system'
          ? 'system'
          : c.actorType === 'platform_user'
            ? `platform:${c.actorId}`
            : (c.actorId ?? 'unknown'),
      actAs: ctx?.actAs ?? null,
      action: `subscription.${c.kind}`,
      entityType: 'subscription',
      entityId: c.tenantId,
      before: { planCode: c.fromPlanCode ?? null },
      after,
      reason: c.reason ?? null,
      requestId: ctx?.requestId ?? null,
      ip: ctx?.ip ?? null,
    },
  });
}

/**
 * tenant ที่เลือกแพ็กเกจจากทดลองใช้ (`plan_selected_at`) แล้วยังไม่เคยชำระค่าบริการ (ไม่มี PlatformInvoice ที่รับชำระแล้ว > 0)
 * — Console แสดงให้ฝ่ายการเงินออกใบงวดแรก (P1-ST3-T05 review)
 */
export async function firstPaymentPending(db: Db, tenantIds: string[]): Promise<Set<string>> {
  if (!tenantIds.length) return new Set();
  const subs = await db.subscription.findMany({
    where: {
      tenantId: { in: tenantIds },
      planSelectedAt: { not: null },
      // ทดลองใช้ยังไม่ถึงรอบบิล · ยกเลิกแล้วไม่ออกใบใหม่ — แสดงเฉพาะสถานะที่อยู่ในรอบบิล
      tenant: { status: { in: ['ACTIVE', 'PAST_DUE', 'READ_ONLY', 'SUSPENDED'] } },
    },
    select: { tenantId: true },
  });
  if (!subs.length) return new Set();
  const paid = await db.platformInvoice.findMany({
    where: { tenantId: { in: subs.map((x) => x.tenantId) }, paidAmount: { gt: 0 } },
    select: { tenantId: true },
    distinct: ['tenantId'],
  });
  const p = new Set(paid.map((x) => x.tenantId));
  return new Set(subs.map((x) => x.tenantId).filter((id) => !p.has(id)));
}

/** วันที่ของเดือน (เวลาไทย) */
export function bangkokDay(now: Date): number {
  return new Date(now.getTime() + BKK).getUTCDate();
}
