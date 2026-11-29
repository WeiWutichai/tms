import { Injectable, Logger } from '@nestjs/common';
import type { Prisma, Tenant } from '@prisma/client';
import { Clock } from '../../common/clock';
import { ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { PrismaService } from '../../db/prisma.service';
import { bangkokToday } from '../vehicle-documents/expiry';
import {
  effectiveServiceUntil,
  serviceDayPassed,
  SERVICE_EXPIRED_AUDIT,
  SERVICE_RENEWED_AUDIT,
  SERVICE_UNTIL_SET_AUDIT,
  dateOnly,
  expiredRow,
  thaiDay,
} from './service-until';
import { TenantLifecycleService, type StatusActor } from './tenant-lifecycle.service';

type Tx = Prisma.TransactionClient;
const BKK_MS = 7 * 3600_000;

export interface ServiceExpirySweep {
  day: string;
  expired: number;
  failed: number;
}

/**
 * P1-ST3-T09 วันใช้งานได้ถึง (PO สั่ง 29 พ.ย. 2569 · D-84 — เก็บเงินนอกระบบ ลูกค้าโอนตรงถึง Innovera)
 * - `expireDue()` worker ทุก 10 นาที: tenant ที่เลยวันใช้งานได้ถึง (หลังสิ้นวันนั้นเวลาไทย) → `suspended` ผ่าน TenantLifecycleService
 *   (audit `tenant.service_expired` · ล้าง dunning — ไม่ให้งานค้างชำระเดินต่อ/ปลดเอง) + `tenant.serviceExpiredAt` — รันซ้ำไม่เปลี่ยนผล
 *   ระงับด้วยมืออยู่แล้ว = ตั้งแค่ `serviceExpiredAt` (คงการระงับเดิม) · ยกเลิกแล้วไม่แตะ (กติกาส่งออกของ P1-ST3-T07)
 * - `setInTx()` Console ตั้ง/ล้างวัน (เหตุผล + audit) — ต่อเลยวันนี้ของ tenant ที่หมดอายุ = กลับ `active` · ตั้งย้อนไปก่อนวันนี้ = หมดอายุทันที
 * - ด่าน login/ทุกคำขอ อ่าน `tenant.serviceExpiredAt` (AuthService / AuthGuard)
 */
@Injectable()
export class ServiceUntilService {
  private readonly logger = new Logger('ServiceUntilService');

  constructor(
    private readonly prisma: PrismaService,
    private readonly lifecycle: TenantLifecycleService,
    private readonly clock: Clock,
  ) {}

  private get db() {
    return this.prisma.platform;
  }

  /** tenant ที่เลยวันใช้งานได้ถึงและยังไม่ถูกปิด ณ `now` */
  async due(now: Date = this.clock.now()): Promise<string[]> {
    const today = bangkokToday(now);
    const dayStart = new Date(Date.parse(`${today}T00:00:00Z`) - BKK_MS);
    const rows = await this.db.tenant.findMany({
      where: {
        mode: 'live',
        serviceExpiredAt: null,
        status: { not: 'CANCELLED' },
        OR: [
          { subscription: { serviceUntil: { lt: new Date(`${today}T00:00:00Z`) } } },
          { subscription: { serviceUntil: null, trialEndsAt: { lt: dayStart } } },
        ],
      },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((r) => r.id);
  }

  /** worker: ปิดการใช้งานทุก tenant ที่เลยวัน (ธุรกรรมละราย — รายหนึ่งล้มไม่กระทบรายอื่น) */
  async expireDue(now: Date = this.clock.now()): Promise<ServiceExpirySweep> {
    const res: ServiceExpirySweep = { day: bangkokToday(now), expired: 0, failed: 0 };
    for (const id of await this.due(now)) {
      try {
        const done = await this.db.$transaction(
          (tx) => this.expireIn(tx, id, now, { type: 'system' }),
          { timeout: 30_000 },
        );
        if (done) res.expired += 1;
      } catch (e) {
        res.failed += 1;
        this.logger.warn(`tenant ${id}: service expiry failed — retry next run: ${String(e)}`);
      }
    }
    if (res.expired || res.failed) this.logger.log(`service expiry ${JSON.stringify(res)}`);
    return res;
  }

  /** ปิดการใช้งาน 1 ราย ในธุรกรรม (ตรวจซ้ำหลัง row lock) — คืน true เมื่อเปลี่ยน */
  async expireIn(tx: Tx, tenantId: string, now: Date, actor: StatusActor): Promise<boolean> {
    await tx.$queryRaw`SELECT id FROM tenant WHERE id = ${tenantId}::uuid FOR UPDATE`;
    const t = await tx.tenant.findUnique({ where: { id: tenantId } });
    if (!t || t.mode !== 'live' || t.serviceExpiredAt || t.status === 'CANCELLED') return false;
    const sub = await tx.subscription.findUnique({ where: { tenantId } });
    // review ข้อ 15: ทดลองใช้ที่ขอยกเลิก (ไม่ได้ตั้งวัน) — ให้ PlanChangeService ยกเลิกเมื่อครบทดลอง (ไม่ระงับก่อน)
    if (!expiredRow({ status: t.status, serviceExpiredAt: null, subscription: sub }, now))
      return false;
    const eff = effectiveServiceUntil({ status: t.status, sub })!;
    const reason =
      eff.source === 'trial'
        ? `หมดระยะทดลองใช้ — ใช้งานได้ถึง ${thaiDay(eff.day)} (เข้าระบบไม่ได้จนกว่าจะต่ออายุ)`
        : `เลยวันใช้งานได้ถึง ${thaiDay(eff.day)} (เข้าระบบไม่ได้จนกว่าจะต่ออายุ)`;
    if (t.status === 'SUSPENDED') {
      // ระงับอยู่แล้ว (ด้วยมือ/ค้างชำระ) — คงการระงับเดิม ตั้งแค่ธง + audit
      await tx.tenant.update({
        where: { id: tenantId },
        data: {
          serviceExpiredAt: now,
          version: { increment: 1 },
          versionBy: actor.type === 'platform_user' ? actor.id : null,
        },
      });
      await this.audit(tx, t, actor, SERVICE_EXPIRED_AUDIT, reason, {
        serviceUntil: eff.day,
        source: eff.source,
      });
      return true;
    }
    const r = await this.lifecycle.transition(
      {
        tenantId,
        to: 'SUSPENDED',
        reason,
        actor,
        expectFrom: t.status,
        auditAction: SERVICE_EXPIRED_AUDIT,
        dunning: null,
        serviceExpiry: 'expire',
      },
      tx,
    );
    return !!r;
  }

  /**
   * Console ตั้ง/ล้างวันใช้งานได้ถึง (ในธุรกรรมของ controller หลัง If-Match) — คืนผลต่อสถานะ
   * - ต่อแล้วไม่เลยวันนี้ + tenant หมดอายุอยู่ → `renewed` (ระงับเพราะหมดอายุ → active · ระงับด้วยมือก่อนหมดอายุ = คงระงับ ล้างแค่ธง)
   * - วันใหม่ (หรือวันหมดทดลองเมื่อล้าง) เลยวันนี้ไปแล้ว → `expired` ทันที
   */
  async setInTx(
    tx: Tx,
    tenantId: string,
    day: string | null,
    reason: string,
    actor: StatusActor,
  ): Promise<'renewed' | 'expired' | 'none'> {
    const now = this.clock.now();
    const t = await tx.tenant.findUnique({ where: { id: tenantId } });
    const sub = await tx.subscription.findUnique({ where: { tenantId } });
    if (!t) throw new ProblemException('not_found');
    if (!sub) throw new ProblemException('no_subscription');
    const before = sub.serviceUntil ? dateOnly(sub.serviceUntil) : null;
    if (before === day)
      throw new ProblemException('validation_failed', undefined, [
        { field: 'serviceUntil', code: 'nothing_to_change', message: 'same date' },
      ]);
    const next = await tx.subscription.update({
      where: { tenantId },
      data: {
        serviceUntil: day ? new Date(`${day}T00:00:00Z`) : null,
        version: { increment: 1 },
      },
    });
    await this.audit(
      tx,
      t,
      actor,
      SERVICE_UNTIL_SET_AUDIT,
      reason,
      { serviceUntil: day },
      { serviceUntil: before },
    );
    const eff = effectiveServiceUntil({ status: t.status, sub: next });
    const passed = !!eff && serviceDayPassed(eff.day, now);
    if (t.serviceExpiredAt && !passed) {
      const last = await tx.tenantStatusHistory.findFirst({
        where: { tenantId, toStatus: 'SUSPENDED' },
        orderBy: { seq: 'desc' },
      });
      const causedByExpiry =
        t.status === 'SUSPENDED' && last?.at.getTime() === t.serviceExpiredAt.getTime();
      if (causedByExpiry) {
        // review ข้อ 1: กลับสถานะก่อนหมดอายุ — ทดลองใช้/รอยืนยันที่ยังไม่ครบทดลอง = คืนเดิม · นอกนั้น active
        // (ค้างชำระ/อ่านอย่างเดียวล้าง dunning ไปแล้วตอนหมดอายุ — เริ่มนับใหม่จากวันต่อ: renewedDaySql)
        const prev = last!.fromStatus;
        // re-review ข้อ 4: รอยืนยันบริษัท = คืนรอยืนยันเสมอ (ไม่ข้ามการตรวจของทีมงาน)
        const to =
          prev === 'PENDING_VERIFICATION'
            ? prev
            : prev === 'TRIALING' && next.trialEndsAt && next.trialEndsAt > now
              ? prev
              : 'ACTIVE';
        await this.lifecycle.transition(
          {
            tenantId,
            to,
            reason,
            actor,
            auditAction: SERVICE_RENEWED_AUDIT,
            serviceExpiry: 'renew',
          },
          tx,
        );
      } else {
        await tx.tenant.update({
          where: { id: tenantId },
          data: { serviceExpiredAt: null, serviceRenewedAt: now },
        });
      }
      return 'renewed';
    }
    if (!t.serviceExpiredAt && passed && t.status !== 'CANCELLED') {
      await this.expireIn(tx, tenantId, now, actor);
      return 'expired';
    }
    return 'none';
  }

  private audit(
    tx: Tx,
    t: Tenant,
    actor: StatusActor,
    action: string,
    reason: string,
    after: object,
    before?: object,
  ) {
    const ctx = requestContext.get();
    return tx.auditLog.create({
      data: {
        tenantId: t.id,
        actorId:
          actor.type === 'system'
            ? 'system'
            : actor.type === 'platform_user'
              ? `platform:${actor.id}`
              : actor.id,
        action,
        entityType: 'tenant',
        entityId: t.id,
        before: (before ?? undefined) as Prisma.InputJsonValue | undefined,
        after: after as Prisma.InputJsonValue,
        reason,
        requestId: ctx?.requestId ?? null,
        ip: ctx?.ip ?? null,
      },
    });
  }
}
