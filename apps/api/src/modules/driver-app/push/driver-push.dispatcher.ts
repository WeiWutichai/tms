import { Injectable, Logger } from '@nestjs/common';
import { encodeId } from '../../../common/ids';
import { PrismaService } from '../../../db/prisma.service';
import { isSandboxTenant } from '../../sandbox/users';
import { DriverPushSender, type PushMessage } from './push-sender';

/** ต้องยาวกว่า timeout ของ FCM (15 วิ × จำนวนเครื่อง) — ไม่งั้น worker อื่นหยิบซ้ำระหว่างส่ง */
const LEASE_MS = 2 * 60_000;
export const PUSH_MAX_ATTEMPTS = 5;
/** รอบลองใหม่: 30 วิ, 1, 2, 4 นาที */
export const PUSH_RETRY_BASE_S = 30;

interface Claimed {
  id: string;
  tenantId: string;
  driverId: string;
  kind: string;
  tripId: string | null;
  attempts: number;
}

/**
 * ข้อความบนแถบแจ้งเตือน (ทั่วไป ไม่มีชื่อ/เบอร์/ที่อยู่/เลขงาน — plan/14 P2D-ST2-T06) · ภาษาไทย (D-11)
 * แอปดึงรายละเอียดเองเมื่อแตะ
 */
const PUSH_TEXT: Record<
  string,
  { title: string; body: string; channelId: PushMessage['channelId'] }
> = {
  NEW_JOB: { title: 'มีงานใหม่', body: 'แตะเพื่อดูงานวันนี้', channelId: 'jobs' },
  TRIP_CHANGED: {
    title: 'งานถูกแก้ไข',
    body: 'แตะเพื่อดูรายละเอียดที่เปลี่ยน',
    channelId: 'messages',
  },
  TRIP_CANCELLED: { title: 'งานถูกยกเลิก', body: 'แตะเพื่อดูรายละเอียด', channelId: 'messages' },
  MESSAGE: { title: 'ข้อความจากฝ่ายจัดรถ', body: 'แตะเพื่ออ่านข้อความ', channelId: 'messages' },
  EXPENSE_RESULT: { title: 'ผลตรวจค่าใช้จ่าย', body: 'แตะเพื่อดูผล', channelId: 'messages' },
  DOC_EXPIRING: { title: 'เอกสารใกล้หมดอายุ', body: 'แตะเพื่อดูรายละเอียด', channelId: 'messages' },
};

/**
 * P2D-ST2-T06 ส่ง push จากคิว `driver_notification.push_status` (รันใน worker — แบบเดียวกับ MessageDispatcher)
 * หยิบด้วย FOR UPDATE SKIP LOCKED ข้าม tenant (role platform) · ส่งทุกเครื่องที่ยังใช้ได้ของคนขับที่มี token
 * - ไม่มีเครื่องที่มี token / ไม่ได้ตั้ง FCM → SKIPPED (ไม่ error — แอป poll เอง)
 * - token ตาย (UNREGISTERED) → ล้าง `driver_device.push_token`
 * - ส่งถึงอย่างน้อย 1 เครื่อง → SENT · ล้มชั่วคราวทุกเครื่อง → ลองใหม่ (backoff) จนครบ 5 ครั้ง → FAILED
 */
@Injectable()
export class DriverPushDispatcher {
  private readonly logger = new Logger('DriverPushDispatcher');

  constructor(
    private readonly prisma: PrismaService,
    private readonly push: DriverPushSender,
  ) {}

  private async claim(): Promise<Claimed[]> {
    const db = this.prisma.platform;
    await db.$executeRaw`
      UPDATE driver_notification SET push_status = 'FAILED', push_locked_until = NULL,
             push_error = coalesce(push_error, 'lease_expired'), updated_at = now()
       WHERE push_status = 'SENDING' AND push_locked_until < now() AND push_attempts >= ${PUSH_MAX_ATTEMPTS}`;
    return db.$queryRaw<Claimed[]>`
      WITH c AS (
        SELECT id FROM driver_notification
         WHERE (push_status = 'QUEUED' AND push_run_at <= now())
            OR (push_status = 'SENDING' AND push_locked_until < now() AND push_attempts < ${PUSH_MAX_ATTEMPTS})
         ORDER BY push_run_at, created_at
         FOR UPDATE SKIP LOCKED
         LIMIT 1
      )
      UPDATE driver_notification n SET push_status = 'SENDING', push_attempts = n.push_attempts + 1,
             push_locked_until = now() + (${LEASE_MS}::int * interval '1 millisecond'), updated_at = now()
        FROM c WHERE n.id = c.id
      RETURNING n.id, n.tenant_id AS "tenantId", n.driver_id AS "driverId", n.kind::text AS kind,
                n.trip_id AS "tripId", n.push_attempts AS attempts`;
  }

  /**
   * เขียนผลเฉพาะถ้ายังเป็นรอบที่เราหยิบ (SENDING + เลขครั้งเดิม — review 12 ธ.ค. L3): lease หมดแล้ว worker อื่นหยิบซ้ำ
   * → ผลของรอบเก่าที่มาช้าเขียนทับไม่ได้
   */
  private async finish(c: Claimed, status: 'SENT' | 'SKIPPED' | 'FAILED', error: string | null) {
    await this.prisma.platform.$executeRaw`
      UPDATE driver_notification SET push_status = ${status}, push_locked_until = NULL, push_error = ${error},
             pushed_at = CASE WHEN ${status} = 'SENT' THEN now() ELSE pushed_at END, updated_at = now()
       WHERE id = ${c.id}::uuid AND push_status = 'SENDING' AND push_attempts = ${c.attempts}`;
  }

  private async retry(c: Claimed, error: string) {
    if (c.attempts >= PUSH_MAX_ATTEMPTS) return this.finish(c, 'FAILED', error);
    const delay = PUSH_RETRY_BASE_S * 2 ** (c.attempts - 1);
    await this.prisma.platform.$executeRaw`
      UPDATE driver_notification SET push_status = 'QUEUED', push_locked_until = NULL, push_error = ${error},
             push_run_at = now() + (${delay}::int * interval '1 second'), updated_at = now()
       WHERE id = ${c.id}::uuid AND push_status = 'SENDING' AND push_attempts = ${c.attempts}`;
  }

  /** ส่ง 1 รายการ — false = ไม่มีงาน */
  async runOnce(): Promise<boolean> {
    const [c] = await this.claim();
    if (!c) return false;
    const sender = this.push.sender;
    if (!sender.enabled) {
      await this.finish(c, 'SKIPPED', 'push_not_configured');
      return true;
    }
    // ST7-T09 (review 12 ธ.ค. L3): sandbox ไม่ส่งอะไรออกไปหาคน/เครื่องจริง — เหมือนอีเมลและ LINE/SMS (แอป poll เองได้)
    if (await isSandboxTenant(this.prisma.platform, c.tenantId)) {
      await this.finish(c, 'SKIPPED', 'sandbox_suppressed');
      return true;
    }
    const devices = await this.prisma.platform.driverDevice.findMany({
      where: {
        tenantId: c.tenantId,
        driverId: c.driverId,
        revokedAt: null,
        trustedUntil: { gt: new Date() },
        pushToken: { not: null },
      },
      select: { id: true, pushToken: true },
    });
    if (!devices.length) {
      await this.finish(c, 'SKIPPED', 'no_token');
      return true;
    }
    const text = PUSH_TEXT[c.kind] ?? PUSH_TEXT.MESSAGE!;
    const data: Record<string, string> = {
      id: encodeId('driverNotification', c.id),
      kind: c.kind,
      ...(c.tripId ? { tripId: encodeId('trip', c.tripId) } : {}),
    };
    let ok = false;
    let transient: string | null = null;
    let last: string | null = null;
    for (const d of devices) {
      const r = await sender.send({ token: d.pushToken!, data, ...text });
      if (r.kind === 'ok') ok = true;
      else if (r.kind === 'invalid_token') {
        last = r.error;
        await this.prisma.platform.driverDevice.updateMany({
          where: { id: d.id, pushToken: d.pushToken },
          data: { pushToken: null, pushTokenUpdatedAt: new Date() },
        });
      } else if (r.kind === 'transient') transient = r.error;
      else last = r.error;
    }
    if (ok) await this.finish(c, 'SENT', null);
    else if (transient) await this.retry(c, transient);
    else await this.finish(c, last === null ? 'SKIPPED' : 'FAILED', last);
    return true;
  }

  async drain(max = 100): Promise<number> {
    let n = 0;
    while (n < max && (await this.runOnce().catch((e: unknown) => (this.logger.error(e), false))))
      n++;
    return n;
  }
}
