import { Injectable } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { createHmac, randomInt, randomUUID } from 'node:crypto';
import { AuditService } from '../../audit/audit.service';
import { newOpaqueToken } from '../../auth/tokens';
import { Clock } from '../../common/clock';
import { encodeId } from '../../common/ids';
import { ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { DbService } from '../../db/db.service';
import { otpKey } from '../signup/signup.service';
import type { DriverLoginCodeDto, DriverLoginCodeStateDto } from './driver-login-code.dto';
import { cancelDriverLoginCodes, carrierDriversAllowed } from './driver-session';

/**
 * D-85 (PO 7 ธ.ค. 2569) QR เข้าแอปคนขับ — บริษัทออกจากเว็บต่อคนขับ · ใช้ครั้งเดียว · 10 นาที · ออกใหม่ = ใบเดิมใช้ไม่ได้ทันที
 * QR มี token สุ่ม 256 บิต · รหัส 8 หลักไว้บอกทางโทรศัพท์ — เก็บเฉพาะ hash คืนค่าจริงครั้งเดียวตอนสร้าง
 * ใช้ที่ `POST /v1/oauth/token` `grant_type=driver_qr` (`DriverAuthService.qrGrant`)
 */
export const DRIVER_LOGIN_CODE_TTL_MS = 10 * 60_000;
/** ใบเก่าเก็บไว้เท่านี้ (ประวัติอยู่ใน audit log) */
export const DRIVER_LOGIN_CODE_KEEP_MS = 30 * 86_400_000;
/** รูปแบบ QR รุ่น 1 — ข้อความเฉพาะของแอปคนขับ (ไม่ใช่ URL) · คู่กับ apps/driver/src/session/loginQr.ts */
export const DRIVER_QR_PREFIX = 'TMSDRV1:';

/** รหัส 8 หลักเดาย้อนจาก hash ธรรมดาได้ → HMAC ด้วยกุญแจของระบบ (แยกโดเมนจาก OTP) */
export function hashDriverLoginCode(code: string, key = otpKey()): string {
  return createHmac('sha256', key).update(`driver-login-code:${code}`).digest('base64url');
}

/** งานบำรุงรักษารายวัน (client platform) */
export async function purgeDriverLoginCodes(db: PrismaClient, now = Date.now()): Promise<number> {
  const r = await db.driverLoginCode.deleteMany({
    where: { expiresAt: { lt: new Date(now - DRIVER_LOGIN_CODE_KEEP_MS) } },
  });
  return r.count;
}

@Injectable()
export class DriverLoginCodeService {
  private readonly key = otpKey();

  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  /** ใน transaction ของคำขอ (RLS ของบริษัท) */
  async issue(driverId: string): Promise<DriverLoginCodeDto> {
    const tx = this.db.tx;
    const ctx = requestContext.require();
    const tenantId = ctx.tenantId!;
    // ล็อกแถวคนขับ: ออกพร้อมกัน / ปิดใช้งานพร้อมกัน ทำทีละคำขอ (NO KEY UPDATE — ไม่ชนกับ FK ของ driver_device ตอนใช้ QR)
    const [d] = await tx.$queryRaw<{ status: string; employment_type: string }[]>`
      SELECT status::text, employment_type::text FROM driver
       WHERE id = ${driverId}::uuid AND deleted_at IS NULL FOR NO KEY UPDATE`;
    if (!d) throw new ProblemException('not_found');
    if (d.status === 'INACTIVE')
      throw new ProblemException('invalid_state_transition', 'driver is inactive');
    if (d.employment_type === 'CARRIER_DRIVER' && !(await carrierDriversAllowed(tx, tenantId)))
      throw new ProblemException('driver_carrier_use_link');

    // review 12 ธ.ค. 2569 L5: ผู้ใช้ที่ login ออกใบเข้าสู่ระบบให้คนขับ = ยืนยันคนขับ/เบอร์นี้แล้ว → เลิกพัก OTP (ถ้าพักอยู่)
    const released = await tx.$queryRaw<{ held_at: Date }[]>`
      UPDATE driver d SET app_otp_held_at = NULL FROM (
        SELECT id, app_otp_held_at AS held_at FROM driver WHERE id = ${driverId}::uuid AND app_otp_held_at IS NOT NULL
      ) o WHERE d.id = o.id RETURNING o.held_at`;
    if (released[0])
      await this.audit.record({
        action: 'driver.app_otp_released',
        entityType: 'driver',
        entityId: driverId,
        before: { appOtpHeldAt: released[0].held_at.toISOString() },
        after: { appOtpHeldAt: null, by: 'login_code_issued' },
        reason: 'ผู้ใช้ออกใบเข้าสู่ระบบ (QR) ให้คนขับ — เลิกพักการเข้าแอปคนขับด้วย OTP',
      });
    const now = this.clock.now();
    const replaced = await cancelDriverLoginCodes(tx, driverId, now);
    const { token, hash } = newOpaqueToken();
    const expiresAt = new Date(now.getTime() + DRIVER_LOGIN_CODE_TTL_MS);
    const id = randomUUID();
    let code = '';
    // รหัสชนกับใบที่ค้างอยู่ของใครก็ตาม → สุ่มใหม่ (ON CONFLICT DO NOTHING — transaction ไม่พัง)
    for (let i = 0; i < 5 && !code; i++) {
      const c = String(randomInt(0, 100_000_000)).padStart(8, '0');
      const r = await tx.driverLoginCode.createMany({
        data: [
          {
            id,
            tenantId,
            driverId,
            tokenHash: hash,
            codeHash: hashDriverLoginCode(c, this.key),
            expiresAt,
            issuedBy: ctx.actorId ?? 'unknown',
            createdAt: now,
          },
        ],
        skipDuplicates: true,
      });
      if (r.count === 1) code = c;
    }
    if (!code) throw new ProblemException('service_busy');
    await this.audit.record({
      action: 'driver_login_code.issued',
      entityType: 'driver_login_code',
      entityId: id,
      after: {
        driverId: encodeId('driver', driverId),
        expiresAt: expiresAt.toISOString(),
        replacedPrevious: replaced > 0,
      },
    });
    return {
      id: encodeId('driverLoginCode', id),
      qrPayload: `${DRIVER_QR_PREFIX}${token}`,
      loginCode: code,
      expiresAt: expiresAt.toISOString(),
      expiresInSeconds: DRIVER_LOGIN_CODE_TTL_MS / 1000,
    };
  }

  /** ใบล่าสุดของคนขับ (ไม่มีค่าลับ) — หน้าเว็บดูว่าคนขับสแกนแล้วหรือยัง */
  async latest(driverId: string): Promise<DriverLoginCodeStateDto> {
    const r = await this.db.tx.driverLoginCode.findFirst({
      where: { driverId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      include: { device: { select: { id: true, deviceModel: true } } },
    });
    if (!r) return { latest: null };
    return {
      latest: {
        id: encodeId('driverLoginCode', r.id),
        status: r.usedAt
          ? 'used'
          : r.cancelledAt
            ? 'cancelled'
            : r.expiresAt <= this.clock.now()
              ? 'expired'
              : 'pending',
        expiresAt: r.expiresAt.toISOString(),
        usedAt: r.usedAt?.toISOString() ?? null,
        deviceId: r.device ? encodeId('driverDevice', r.device.id) : null,
        deviceModel: r.device?.deviceModel ?? null,
      },
    };
  }
}
