import { Injectable, Logger } from '@nestjs/common';
import { Prisma, type DriverDevicePlatform, type PrismaClient } from '@prisma/client';
import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Response } from 'express';
import { REFRESH_REUSE_GRACE_MS } from '../../auth/auth.service';
import {
  ACCESS_TTL_SECONDS,
  DRIVER_SCOPE,
  isLocalEnv,
  newOpaqueToken,
  sha256,
  signAccessToken,
} from '../../auth/tokens';
import { Clock } from '../../common/clock';
import { encodeId, tryDecodeId } from '../../common/ids';
import { ProblemException } from '../../common/problem';
import { PrismaService } from '../../db/prisma.service';
import {
  ipKey,
  RateLimitService,
  slidingWindow,
  type Bucket,
} from '../../http/rate-limit/rate-limit.service';
import { phoneNorm } from '../drivers/drivers.service';
import { EntitlementService } from '../entitlements/entitlement.service';
import { OtpChannelService } from '../signup/otp-channel';
import {
  OTP_LOCK_MS,
  OTP_MAX_FAILS,
  OTP_RESEND_MS,
  OTP_TTL_MS,
  otpKey,
  thaiMobileE164,
} from '../signup/signup.service';
import { DRIVER_APP_FEATURE, DRIVER_USABLE, driverTenantProblem } from './driver-session';
import type {
  DriverAuthResultDto,
  DriverDeviceInputDto,
  DriverOtpRequestResultDto,
  DriverProfileDto,
  DriverTenantChoiceDto,
} from './driver-auth.dto';

/**
 * P2-ST2-T01 เข้าสู่ระบบแอปคนขับด้วย OTP + จำเครื่อง (docs/04 E2 M1 · A1 "Login คนขับ" · docs/01 §3.9 / §5.5 · spec/04 §8)
 *
 * - OTP 6 หลัก อายุ 5 นาที · ขอใหม่ได้หลัง 60 วิ · ผิด 5 ครั้ง → ล็อก 15 นาที (ค่าเดียวกับการสมัคร P1-ST2-T03)
 * - เพดานขอรหัส: ต่อเบอร์ 3 ครั้ง/10 นาที (docs/01 §5.5) + 5 ครั้ง/ชม. (spec/04 DRV-100) · ต่อ IP 30 ครั้ง/ชม. ·
 *   ยืนยันรหัส ต่อ IP 60 ครั้ง/ชม. (กันไล่เดาข้ามเบอร์) — ปรับด้วย env `DRIVER_OTP_*`
 * - กันไล่หาเบอร์ (anti-enumeration): ขอรหัสตอบเหมือนกันทุกเบอร์ (สร้างสถานะ OTP ทุกเบอร์ · ส่ง SMS เฉพาะเบอร์คนขับ) ·
 *   resend/ล็อก/รหัสผิด ทำงานเหมือนกัน · บอกว่า "ยังไม่ได้ลงทะเบียน" (DRV-101) ได้หลังยืนยันรหัสถูกเท่านั้น
 *   [DECISION — lead 30 พ.ย. 2569, ย้อนได้ — spec/12 §3]
 * - เบอร์อยู่หลายบริษัท → `select_tenant` + selectionToken (5 นาที ใช้ครั้งเดียว) · บริษัทเดียว → token ทันที
 * - token: access JWT 15 นาที (`pt=driver`, scope `driver`, `dev` = driver_device) + refresh token ผูกเครื่อง เก็บ sha256 เท่านั้น ·
 *   หมุนทุกครั้ง (DRV-102) · จำเครื่อง 30 วันนับจาก OTP (ต่ออายุไม่ยืดวัน — docs/01 §3.9 `trusted_until`)
 * - ทุกขั้นก่อนรู้บริษัท → client platform (BYPASSRLS) เหมือน AuthService · audit ลง audit_log ของบริษัทที่เข้า
 */
export const DRIVER_TRUST_MS = 30 * 86_400_000;
/** "จำเครื่องนี้ 30 วัน" ไม่ติ๊ก → จำถึงสิ้นกะ [DECISION — lead 30 พ.ย. 2569, ย้อนได้] */
export const DRIVER_SHIFT_TRUST_MS = 12 * 3_600_000;
export const DRIVER_SELECTION_TTL_MS = 5 * 60_000;

const MIN_MS = 60_000;
const HOUR_MS = 3_600_000;
const env = (k: string, d: number) => {
  const v = Number(process.env[k]);
  return Number.isFinite(v) && v > 0 ? v : d;
};
export const driverOtpPerPhonePer10Min = () => env('DRIVER_OTP_RATE_LIMIT_PER_PHONE_10MIN', 3);
export const driverOtpPerPhonePerHour = () => env('DRIVER_OTP_RATE_LIMIT_PER_PHONE_HOUR', 5);
export const driverOtpPerIpPerHour = () => env('DRIVER_OTP_RATE_LIMIT_PER_IP_HOUR', 30);
export const driverVerifyPerIpPerHour = () => env('DRIVER_OTP_VERIFY_RATE_LIMIT_PER_IP_HOUR', 60);

export interface DriverClient {
  ip?: string;
}

interface Candidate {
  tenantId: string;
  driverId: string;
}
interface Pending {
  device: DriverDeviceInputDto;
  remember: boolean;
  candidates: Candidate[];
}

const PLATFORM: Record<'android' | 'ios', DriverDevicePlatform> = {
  android: 'ANDROID',
  ios: 'IOS',
};

/** HMAC ของเบอร์ (E.164) — key ของ driver_otp (ไม่เก็บเบอร์ดิบในตาราง platform) */
export function driverPhoneKey(e164: string, key = otpKey()): string {
  return createHmac('sha256', key).update(`driver-phone:${e164}`).digest('base64url');
}
export function hashDriverOtp(rowId: string, code: string, key = otpKey()): string {
  return createHmac('sha256', key).update(`driver-otp:${rowId}:${code}`).digest('base64url');
}

const retryS = (until: Date, now: number) => Math.max(1, Math.ceil((until.getTime() - now) / 1000));
const lockedErr = (until: Date, now: number) =>
  new ProblemException('otp_locked', undefined, undefined, { retryAfter: retryS(until, now) });
const invalidPhone = () =>
  new ProblemException('validation_failed', undefined, [
    { field: 'phone', code: 'invalid_mobile', message: 'Thai mobile number required' },
  ]);

@Injectable()
export class DriverAuthService {
  private readonly log = new Logger('DriverAuth');
  private readonly key = otpKey();

  constructor(
    private readonly prisma: PrismaService,
    private readonly limiter: RateLimitService,
    private readonly otp: OtpChannelService,
    private readonly entitlements: EntitlementService,
    private readonly clock: Clock,
  ) {}

  private get db(): PrismaClient {
    return this.prisma.platform;
  }

  // ───────────────────────── ขอรหัส ─────────────────────────

  async requestOtp(
    phoneRaw: string,
    client: DriverClient,
    res?: Response,
  ): Promise<DriverOtpRequestResultDto> {
    const e164 = thaiMobileE164(phoneRaw);
    if (!e164) throw invalidPhone();
    const pk = driverPhoneKey(e164, this.key);
    const now = this.clock.now().getTime();
    const buckets: Bucket[] = [
      slidingWindow(`drv:otp:ip:${ipKey(client.ip)}`, driverOtpPerIpPerHour(), HOUR_MS, 'ip'),
      slidingWindow(
        `drv:otp:p10:${pk.slice(0, 22)}`,
        driverOtpPerPhonePer10Min(),
        10 * MIN_MS,
        'recipient',
      ),
      slidingWindow(
        `drv:otp:p60:${pk.slice(0, 22)}`,
        driverOtpPerPhonePerHour(),
        HOUR_MS,
        'recipient',
      ),
    ];
    const row = await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`driver-otp:${pk}`}))`;
      const cur = await tx.driverOtp.findUnique({ where: { phoneKey: pk } });
      if (cur?.otpLockedUntil && cur.otpLockedUntil.getTime() > now)
        throw lockedErr(cur.otpLockedUntil, now);
      if (cur?.otpSentAt && cur.otpSentAt.getTime() + OTP_RESEND_MS > now)
        throw new ProblemException('otp_resend_too_soon', undefined, undefined, {
          retryAfter: retryS(new Date(cur.otpSentAt.getTime() + OTP_RESEND_MS), now),
        });
      // นับเพดานหลังผ่านด่าน resend (กดซ้ำเร็ว ๆ ไม่กินโควตา) — เกิน = 429 rate_limited (ตอบเหมือนกันทุกเบอร์)
      await this.limiter.assert(buckets, res);
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      const id = cur?.id ?? randomUUID();
      const lockExpired = !!cur?.otpLockedUntil;
      const data = {
        otpHash: hashDriverOtp(id, code, this.key),
        otpSentAt: new Date(now),
        otpExpiresAt: new Date(now + OTP_TTL_MS),
        selectionTokenHash: null,
        selectionExpiresAt: null,
        pending: Prisma.DbNull,
        ...(lockExpired ? { otpLockedUntil: null, otpFailedCount: 0 } : {}),
      };
      const saved = cur
        ? await tx.driverOtp.update({
            where: { id },
            data: { ...data, otpSendCount: { increment: 1 } },
          })
        : await tx.driverOtp.create({ data: { id, phoneKey: pk, otpSendCount: 1, ...data } });
      // ส่งเฉพาะเบอร์ของคนขับที่ยังใช้งานในบริษัทจริง (ไม่บอกผลในคำตอบ)
      if ((await this.candidates(tx as unknown as PrismaClient, e164)).length > 0)
        await this.deliver(tx, e164, code);
      return saved;
    });
    return {
      accepted: true,
      expiresAt: row.otpExpiresAt!.toISOString(),
      resendAvailableAt: new Date(row.otpSentAt!.getTime() + OTP_RESEND_MS).toISOString(),
    };
  }

  /** ช่องทาง OTP กลาง (P1-ST2-T03) — SMS เท่านั้นที่ถึงคนขับ (คนขับไม่มีอีเมล) */
  private async deliver(tx: Prisma.TransactionClient, e164: string, code: string) {
    const ch = this.otp.channel;
    if (ch.kind === 'sms') {
      await ch.send(tx, {
        to: e164,
        code,
        locale: 'th',
        ttlMinutes: OTP_TTL_MS / 60_000,
        purpose: 'driver_login',
      });
      return;
    }
    // [OPEN X-04] ยังไม่มีผู้ให้บริการ SMS — dev แสดงรหัสใน log ให้ทดสอบแอปได้ · นอก dev ส่งไม่ได้ (เตือนทีมงาน)
    if (process.env.NODE_ENV === 'development')
      this.log.log(`[dev] รหัส OTP แอปคนขับของ ${e164.slice(0, 5)}•••${e164.slice(-3)}: ${code}`);
    else if (!isLocalEnv())
      this.log.warn('ส่ง OTP แอปคนขับไม่ได้ — ยังไม่มีผู้ให้บริการ SMS (OTP_CHANNEL=sms, X-04)');
  }

  /** คนขับที่ใช้งานอยู่ (ไม่ลบ/ไม่ปิด) ของเบอร์นี้ในบริษัทจริง (ไม่รวม sandbox) */
  private async candidates(db: PrismaClient, e164: string): Promise<Candidate[]> {
    const norm = phoneNorm(e164);
    const rows = await db.driver.findMany({
      where: { phoneNorm: norm, ...DRIVER_USABLE },
      select: { id: true, tenantId: true },
    });
    if (!rows.length) return [];
    const live = await db.tenant.findMany({
      where: { id: { in: rows.map((r) => r.tenantId) }, mode: 'live' },
      select: { id: true },
    });
    const ok = new Set(live.map((t) => t.id));
    return rows
      .filter((r) => ok.has(r.tenantId))
      .map((r) => ({ tenantId: r.tenantId, driverId: r.id }));
  }

  /** ปัญหาของบริษัทนี้สำหรับแอปคนขับ (สถานะ/วันใช้งาน → add-on) — null = เข้าได้ */
  private async blocked(tenantId: string): Promise<ProblemException | null> {
    const p = await driverTenantProblem(this.db, tenantId, this.clock.now());
    if (p) return p;
    if (!(await this.entitlements.enabled(tenantId, DRIVER_APP_FEATURE)))
      return new ProblemException('driver_app_not_enabled');
    return null;
  }

  // ───────────────────────── ยืนยันรหัส ─────────────────────────

  async verifyOtp(
    input: { phone: string; code: string; device: DriverDeviceInputDto; remember?: boolean },
    client: DriverClient,
    res?: Response,
  ): Promise<DriverAuthResultDto> {
    const e164 = thaiMobileE164(input.phone);
    if (!e164) throw invalidPhone();
    await this.limiter.assert(
      [slidingWindow(`drv:ver:ip:${ipKey(client.ip)}`, driverVerifyPerIpPerHour(), HOUR_MS, 'ip')],
      res,
    );
    const pk = driverPhoneKey(e164, this.key);
    const now = this.clock.now().getTime();
    // ผลผิด/ล็อกต้อง commit ก่อนโยน error (transaction ที่โยนจะ rollback ตัวนับ)
    const out = await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`driver-otp:${pk}`}))`;
      const row = await tx.driverOtp.findUnique({ where: { phoneKey: pk } });
      if (!row) return { err: new ProblemException('otp_expired') };
      if (row.otpLockedUntil && row.otpLockedUntil.getTime() > now)
        return { err: lockedErr(row.otpLockedUntil, now) };
      if (!row.otpHash || !row.otpExpiresAt || row.otpExpiresAt.getTime() <= now)
        return { err: new ProblemException('otp_expired') };
      const a = Buffer.from(hashDriverOtp(row.id, input.code, this.key));
      const b = Buffer.from(row.otpHash);
      if (a.length !== b.length || !timingSafeEqual(a, b)) {
        const fails = row.otpFailedCount + 1;
        if (fails >= OTP_MAX_FAILS) {
          const until = new Date(now + OTP_LOCK_MS);
          await tx.driverOtp.update({
            where: { id: row.id },
            data: { otpFailedCount: fails, otpLockedUntil: until, otpHash: null },
          });
          return { err: lockedErr(until, now) };
        }
        await tx.driverOtp.update({ where: { id: row.id }, data: { otpFailedCount: fails } });
        return {
          err: new ProblemException('otp_invalid', undefined, undefined, {
            attemptsLeft: OTP_MAX_FAILS - fails,
          }),
        };
      }
      await tx.driverOtp.update({
        where: { id: row.id },
        data: { otpHash: null, otpFailedCount: 0, otpLockedUntil: null },
      });
      return { rowId: row.id };
    });
    if ('err' in out) throw out.err;

    // รหัสถูกแล้ว (เป็นเจ้าของเบอร์) → บอกเหตุได้
    const all = await this.candidates(this.db, e164);
    if (!all.length) throw new ProblemException('driver_not_registered');
    const usable: Candidate[] = [];
    let firstProblem: ProblemException | null = null;
    for (const c of all) {
      const p = await this.blocked(c.tenantId);
      if (p) firstProblem ??= p;
      else usable.push(c);
    }
    if (!usable.length) throw firstProblem!;
    const remember = input.remember !== false;
    if (usable.length === 1) return this.issue(usable[0]!, input.device, remember, client);

    const { token, hash } = newOpaqueToken();
    const pending: Pending = { device: input.device, remember, candidates: usable };
    await this.db.driverOtp.update({
      where: { id: out.rowId },
      data: {
        selectionTokenHash: hash,
        selectionExpiresAt: new Date(now + DRIVER_SELECTION_TTL_MS),
        pending: pending as unknown as Prisma.InputJsonValue,
      },
    });
    return {
      status: 'select_tenant',
      selectionToken: token,
      selectionExpiresIn: DRIVER_SELECTION_TTL_MS / 1000,
      tenants: await this.choices(usable),
    };
  }

  private async choices(cands: Candidate[]): Promise<DriverTenantChoiceDto[]> {
    const [tenants, drivers] = await Promise.all([
      this.db.tenant.findMany({
        where: { id: { in: cands.map((c) => c.tenantId) } },
        select: { id: true, name: true },
      }),
      this.db.driver.findMany({
        where: { id: { in: cands.map((c) => c.driverId) } },
        select: { id: true, employmentType: true, defaultVehicle: { select: { plate: true } } },
      }),
    ]);
    return cands
      .map((c) => {
        const t = tenants.find((x) => x.id === c.tenantId)!;
        const d = drivers.find((x) => x.id === c.driverId)!;
        return {
          id: encodeId('tenant', t.id),
          name: t.name,
          employmentType: d.employmentType,
          defaultVehiclePlate: d.defaultVehicle?.plate ?? null,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'th'));
  }

  // ───────────────────────── เลือกบริษัท ─────────────────────────

  async selectTenant(
    selectionToken: string,
    tenantRef: string,
    client: DriverClient,
  ): Promise<DriverAuthResultDto> {
    const now = this.clock.now();
    const hash = sha256(selectionToken);
    const row = await this.db.driverOtp.findUnique({ where: { selectionTokenHash: hash } });
    if (!row || !row.selectionExpiresAt || row.selectionExpiresAt <= now || !row.pending)
      throw new ProblemException('driver_selection_invalid');
    const pending = row.pending as unknown as Pending;
    const tenantId = tryDecodeId('tenant', tenantRef);
    const pick = pending.candidates.find((c) => c.tenantId === tenantId);
    if (!pick)
      throw new ProblemException('validation_failed', undefined, [
        { field: 'tenantId', code: 'not_a_choice', message: 'tenant is not one of the choices' },
      ]);
    // ใช้ครั้งเดียว — แย่งกันใช้ token เดียวกัน ผ่านได้คำขอเดียว
    const claimed = await this.db.driverOtp.updateMany({
      where: { id: row.id, selectionTokenHash: hash },
      data: { selectionTokenHash: null, selectionExpiresAt: null, pending: Prisma.DbNull },
    });
    if (claimed.count !== 1) throw new ProblemException('driver_selection_invalid');
    // ระหว่างเลือก: คนขับอาจถูกปิด / บริษัทถูกระงับ / ถอด add-on → ตรวจซ้ำ
    const d = await this.db.driver.findFirst({
      where: { id: pick.driverId, tenantId: pick.tenantId, ...DRIVER_USABLE },
      select: { id: true },
    });
    if (!d) throw new ProblemException('driver_not_registered');
    const p = await this.blocked(pick.tenantId);
    if (p) throw p;
    return this.issue(pick, pending.device, pending.remember, client);
  }

  // ───────────────────────── ออก token + จำเครื่อง ─────────────────────────

  private async issue(
    c: Candidate,
    device: DriverDeviceInputDto,
    remember: boolean,
    client: DriverClient,
  ): Promise<DriverAuthResultDto> {
    const now = this.clock.now();
    const { token, hash } = newOpaqueToken();
    const trustedUntil = new Date(
      now.getTime() + (remember ? DRIVER_TRUST_MS : DRIVER_SHIFT_TRUST_MS),
    );
    const fields = {
      platform: PLATFORM[device.platform],
      osVersion: device.osVersion ?? null,
      deviceModel: device.model ?? null,
      appVersion: device.appVersion,
      ...(device.pushToken ? { pushToken: device.pushToken, pushTokenUpdatedAt: now } : {}),
      refreshTokenHash: hash,
      prevRefreshTokenHash: null,
      refreshRotatedAt: now,
      remembered: remember,
      trustedUntil,
      lastSeenAt: now,
      lastIp: client.ip?.slice(0, 64) ?? null,
    };
    const dev = await this.db.$transaction(async (tx) => {
      // เครื่องเดิม (installationId เดิม ยังไม่เพิกถอน) → OTP ใหม่ = เริ่มจำใหม่ 30 วัน (token เดิมของเครื่องใช้ไม่ได้)
      const cur = await tx.driverDevice.findFirst({
        where: {
          tenantId: c.tenantId,
          driverId: c.driverId,
          deviceId: device.installationId,
          revokedAt: null,
        },
        select: { id: true },
      });
      const saved = cur
        ? await tx.driverDevice.update({ where: { id: cur.id }, data: fields })
        : await tx.driverDevice.create({
            data: {
              tenantId: c.tenantId,
              driverId: c.driverId,
              deviceId: device.installationId,
              ...fields,
            },
          });
      await tx.auditLog.create({
        data: {
          tenantId: c.tenantId,
          actorId: `driver:${c.driverId}`,
          action: 'driver_device.signed_in',
          entityType: 'driver_device',
          entityId: saved.id,
          after: {
            driverId: encodeId('driver', c.driverId),
            platform: device.platform,
            model: device.model ?? null,
            appVersion: device.appVersion,
            remembered: remember,
            trustedUntil: trustedUntil.toISOString(),
          },
          ip: client.ip ?? null,
        },
      });
      return saved;
    });
    return {
      status: 'authenticated',
      ...(await this.tokens(c, dev.id, token)),
      device: {
        id: encodeId('driverDevice', dev.id),
        remembered: dev.remembered,
        trustedUntil: dev.trustedUntil.toISOString(),
      },
    };
  }

  private async tokens(c: Candidate, deviceId: string, refreshToken: string) {
    const accessToken = await signAccessToken({
      sub: c.driverId,
      tid: c.tenantId,
      scope: DRIVER_SCOPE,
      pt: 'driver',
      dev: deviceId,
    });
    const [driver, tenant] = await Promise.all([
      this.db.driver.findUniqueOrThrow({
        where: { id: c.driverId },
        include: { defaultVehicle: { select: { plate: true } } },
      }),
      this.db.tenant.findUniqueOrThrow({
        where: { id: c.tenantId },
        select: { id: true, name: true },
      }),
    ]);
    return {
      accessToken,
      tokenType: 'Bearer' as const,
      expiresIn: ACCESS_TTL_SECONDS,
      refreshToken,
      driver: driverProfile(driver),
      tenant: { id: encodeId('tenant', tenant.id), name: tenant.name },
    };
  }

  // ───────────────────────── ต่ออายุ / ออกจากระบบ ─────────────────────────

  async refresh(
    input: { refreshToken: string; installationId: string; appVersion?: string },
    client: DriverClient,
  ): Promise<DriverAuthResultDto> {
    const now = this.clock.now();
    const hash = sha256(input.refreshToken);
    let dev = await this.db.driverDevice.findUnique({ where: { refreshTokenHash: hash } });
    if (!dev) {
      // token ตัวก่อน: ภายใน 30 วิหลังหมุน + เครื่องเดิม = response หาย (เน็ตหลุด) → หมุนใหม่ · นอกนั้น = ถูกขโมย → เพิกถอนเครื่อง
      const prev = await this.db.driverDevice.findUnique({
        where: { prevRefreshTokenHash: hash },
      });
      if (!prev || prev.revokedAt) throw new ProblemException('driver_reauth_required');
      const inGrace =
        !!prev.refreshRotatedAt &&
        now.getTime() - prev.refreshRotatedAt.getTime() <= REFRESH_REUSE_GRACE_MS &&
        prev.deviceId === input.installationId;
      if (!inGrace) {
        await this.revokeBySystem(prev.id, prev.tenantId, 'refresh_token_reuse', client);
        throw new ProblemException('driver_reauth_required');
      }
      dev = prev;
    }
    if (dev.revokedAt || dev.trustedUntil <= now || dev.deviceId !== input.installationId)
      throw new ProblemException('driver_reauth_required');
    const driver = await this.db.driver.findFirst({
      where: { id: dev.driverId, tenantId: dev.tenantId, ...DRIVER_USABLE },
      select: { id: true },
    });
    if (!driver) throw new ProblemException('driver_reauth_required');
    const p = await this.blocked(dev.tenantId);
    if (p) throw p;

    const { token, hash: next } = newOpaqueToken();
    const rotated = await this.db.driverDevice.updateMany({
      where: { id: dev.id, refreshTokenHash: dev.refreshTokenHash, revokedAt: null },
      data: {
        refreshTokenHash: next,
        prevRefreshTokenHash: dev.refreshTokenHash,
        refreshRotatedAt: now,
        lastSeenAt: now,
        lastIp: client.ip?.slice(0, 64) ?? null,
        ...(input.appVersion ? { appVersion: input.appVersion } : {}),
      },
    });
    // แพ้การแย่งกับคำขอที่มาพร้อมกัน → ให้แอปลองใหม่ด้วย token ล่าสุด (ไม่เพิกถอน)
    if (rotated.count !== 1) throw new ProblemException('invalid_grant');
    return {
      status: 'authenticated',
      ...(await this.tokens({ tenantId: dev.tenantId, driverId: dev.driverId }, dev.id, token)),
      device: {
        id: encodeId('driverDevice', dev.id),
        remembered: dev.remembered,
        trustedUntil: dev.trustedUntil.toISOString(),
      },
    };
  }

  /** คนขับออกจากระบบ (M9) — เพิกถอนเครื่องนี้ · token ผิด/ไม่มี = ไม่บอก (ตอบ 204 เหมือนกัน) */
  async logout(refreshToken: string, client: DriverClient): Promise<void> {
    const dev = await this.db.driverDevice.findUnique({
      where: { refreshTokenHash: sha256(refreshToken) },
    });
    if (!dev || dev.revokedAt) return;
    const now = this.clock.now();
    await this.db.$transaction(async (tx) => {
      const n = await tx.driverDevice.updateMany({
        where: { id: dev.id, revokedAt: null },
        data: {
          revokedAt: now,
          revokedBy: `driver:${dev.driverId}`,
          revokeReason: 'ออกจากระบบจากแอปคนขับ',
        },
      });
      if (n.count !== 1) return;
      await tx.auditLog.create({
        data: {
          tenantId: dev.tenantId,
          actorId: `driver:${dev.driverId}`,
          action: 'driver_device.revoked',
          entityType: 'driver_device',
          entityId: dev.id,
          after: { by: 'driver' },
          reason: 'ออกจากระบบจากแอปคนขับ',
          ip: client.ip ?? null,
        },
      });
    });
  }

  private async revokeBySystem(id: string, tenantId: string, why: string, client: DriverClient) {
    const reason = 'ตรวจพบ refresh token ถูกใช้ซ้ำ — เพิกถอนเครื่องอัตโนมัติ';
    await this.db.$transaction(async (tx) => {
      const n = await tx.driverDevice.updateMany({
        where: { id, revokedAt: null },
        data: { revokedAt: this.clock.now(), revokedBy: 'system', revokeReason: reason },
      });
      if (n.count !== 1) return;
      await tx.auditLog.create({
        data: {
          tenantId,
          actorId: 'system',
          action: 'driver_device.revoked',
          entityType: 'driver_device',
          entityId: id,
          after: { by: 'system', cause: why },
          reason,
          ip: client.ip ?? null,
        },
      });
    });
  }
}

/** โปรไฟล์คนขับที่แอปเห็น — ไม่มีเลขบัตร/ราคา (docs/01 §5.5 "สิ่งที่ scope นี้ไม่เห็น") */
export function driverProfile(d: {
  id: string;
  code: string;
  name: string;
  phone: string;
  employmentType: string;
  status: string;
  licenceClass: string | null;
  licenceExpiresAt: Date | null;
  defaultVehicle: { plate: string } | null;
}): DriverProfileDto {
  return {
    id: encodeId('driver', d.id),
    code: d.code,
    name: d.name,
    phone: d.phone,
    employmentType: d.employmentType,
    status: d.status.toLowerCase(),
    licenceClass: d.licenceClass,
    licenceExpiresOn: d.licenceExpiresAt ? d.licenceExpiresAt.toISOString().slice(0, 10) : null,
    defaultVehiclePlate: d.defaultVehicle?.plate ?? null,
  };
}
