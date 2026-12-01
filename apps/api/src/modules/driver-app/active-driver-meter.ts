import { Injectable, Logger } from '@nestjs/common';
import type { Prisma, PrismaClient } from '@prisma/client';
import { Clock } from '../../common/clock';
import { requestContext } from '../../common/request-context';
import { PrismaService } from '../../db/prisma.service';
import { readPlatformSetting } from '../../platform/platform-settings.service';
import { bangkokPeriod } from '../usage/active-vehicles';
import { recordActiveDriver, type ActiveDriverRule } from '../usage/active-drivers';
import { DRIVER_APP_FEATURE } from './driver-session';

/**
 * P2-ST2-T07 คิวค้างหลังปิด add-on (plan/14 P2D-ST2-T07 เกณฑ์ "ปิด add-on กลางเดือน → login ใหม่ไม่ได้ แต่คิวค้างส่งได้")
 *
 * [DECISION — lead 1 ธ.ค. 2569, ย้อนได้] ช่วงผ่อนผัน = 72 ชม. หลัง add-on Driver app สิ้นสุด (= `driverApp.offlineMaxHours` ค่าเริ่ม DR-22:
 * ข้อมูลในคิวของแอปเก่าได้ไม่เกินนี้) เฉพาะเครื่องที่จำไว้ก่อน add-on สิ้นสุด:
 * - ต่ออายุ token (`grant_type=refresh_token`) ได้ · OTP ใหม่ไม่ได้ (`driver_app_not_enabled`)
 * - เรียกได้เฉพาะ route ที่ติด `@DriverQueueFlush()` (ส่งคิวข้อมูล — events/POD/ไฟล์ของ P2D-ST2-T03/T04) · route อื่น (งานวันนี้ ฯลฯ)
 *   ตอบ `driver_app_not_enabled` → แอปแสดงข้อความแต่ยังส่งคิวต่อ
 * - ไม่ครอบบริษัทที่ระงับ/ยกเลิก/หมดวันใช้งาน (`driver_tenant_unavailable` ตรวจก่อนเสมอ — ตาราง 1.6)
 */
// TODO(P2D-ST2-T05 · DR-22): อ่านจากค่าตั้งต่อบริษัท `driverApp.offlineMaxHours` (ค่าเริ่ม 72) เมื่อมีหน้าค่าตั้งแอป — ตอนนี้ค่าคงที่
export const DRIVER_QUEUE_GRACE_MS = 72 * 3_600_000;
/** cache ค่าตั้ง `usage.activeDriverRule` (ค่าใหม่มีผลภายใน ≤ 60 วิ — ไม่อ่านฐานทุกคำขอ) */
export const ACTIVE_DRIVER_RULE_TTL_MS = 60_000;

type Db = PrismaClient | Prisma.TransactionClient;

/** เวลาที่ add-on Driver app ของบริษัทสิ้นสุดล่าสุด (≤ now) — null = ไม่เคยมี/ยังไม่สิ้นสุด */
export async function driverAppEndedAt(db: Db, tenantId: string, now: Date): Promise<Date | null> {
  const r = await db.subscriptionAddOn.findFirst({
    where: { tenantId, endAt: { lte: now }, addOn: { featureKey: DRIVER_APP_FEATURE } },
    orderBy: { endAt: 'desc' },
    select: { endAt: true },
  });
  return r?.endAt ?? null;
}

/** เครื่องนี้ยังอยู่ในช่วงผ่อนผันส่งคิวค้าง (ผู้เรียกตรวจแล้วว่าบริษัทไม่มีฟีเจอร์ `driver_app` ตอนนี้) */
export async function inDriverQueueGrace(
  db: Db,
  c: { tenantId: string; deviceRowId: string },
  now: Date,
): Promise<boolean> {
  const end = await driverAppEndedAt(db, c.tenantId, now);
  if (!end || now.getTime() - end.getTime() > DRIVER_QUEUE_GRACE_MS) return false;
  const dev = await db.driverDevice.findFirst({
    where: { id: c.deviceRowId, tenantId: c.tenantId, revokedAt: null },
    select: { createdAt: true },
  });
  return !!dev && dev.createdAt < end;
}

/**
 * ตัวนับคนขับ active (DR-18) — เรียกหลัง service ของคำขอทำงานสำเร็จ (ก่อนส่งคำตอบ) · ไม่ทำให้คำขอล้ม (error = log)
 * - ไม่นับเมื่อคำขอผ่านด้วยช่วงผ่อนผันคิวค้าง (`requestContext.driverQueueGrace`) — ไม่มี add-on แล้ว
 * - กติกาไม่ตรง `via` → ไม่ query ฐาน (ค่าตั้ง cache 60 วิ)
 * - cache ในหน่วยความจำ: คนขับที่บันทึกเป็นแบบคิดเงินแล้วในเดือนนี้ไม่เขียนซ้ำ (แถวไม่ถูกลบ — no hard delete)
 */
@Injectable()
export class ActiveDriverMeter {
  private readonly log = new Logger('ActiveDriverMeter');
  private readonly done = new Set<string>();
  private rule: { value: ActiveDriverRule; until: number } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
  ) {}

  private async currentRule(): Promise<ActiveDriverRule> {
    const t = Date.now();
    if (this.rule && this.rule.until > t) return this.rule.value;
    const value = await readPlatformSetting<ActiveDriverRule>(
      this.prisma.platform,
      'usage.activeDriverRule',
    );
    this.rule = { value, until: t + ACTIVE_DRIVER_RULE_TTL_MS };
    return value;
  }

  async record(
    c: { tenantId: string; driverId: string; deviceRowId: string | null },
    via: ActiveDriverRule,
  ): Promise<void> {
    if (requestContext.get()?.driverQueueGrace) return;
    const at = this.clock.now();
    const key = `${c.tenantId}:${c.driverId}:${bangkokPeriod(at)}`;
    if (this.done.has(key)) return;
    try {
      const rule = await this.currentRule();
      if (rule !== via) return;
      const r = await recordActiveDriver(this.prisma.platform, {
        tenantId: c.tenantId,
        driverId: c.driverId,
        deviceId: c.deviceRowId,
        rule,
        at,
      });
      if (r === 'billable') {
        if (this.done.size > 50_000) this.done.clear();
        this.done.add(key);
      }
    } catch (e) {
      this.log.error(`นับคนขับ active ไม่สำเร็จ (${(e as Error).message})`);
    }
  }

  /** ล้าง cache (test / เปลี่ยนค่าตั้ง) */
  reset(): void {
    this.done.clear();
    this.rule = null;
  }
}
