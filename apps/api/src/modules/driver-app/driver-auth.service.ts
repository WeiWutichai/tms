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
import { ActiveDriverMeter, inDriverQueueGrace } from './active-driver-meter';
import { OtpChannelService } from '../signup/otp-channel';
import {
  OTP_LOCK_MS,
  OTP_MAX_FAILS,
  OTP_RESEND_MS,
  OTP_TTL_MS,
  otpKey,
  thaiMobileE164,
} from '../signup/signup.service';
import {
  carrierDriversAllowed,
  deviceTrustDays,
  DRIVER_APP_FEATURE,
  DRIVER_QR_TRUST_MS,
  DRIVER_USABLE,
  driverTenantProblem,
} from './driver-session';
import { hashDriverLoginCode } from './driver-login-code.service';
import type {
  DriverDeviceInputDto,
  DriverOtpRequestResultDto,
  DriverProfileDto,
  DriverTenantChoiceDto,
  DriverTenantRefDto,
  DriverSessionDeviceDto,
} from './driver-auth.dto';

/**
 * P2-ST2-T01 เข้าสู่ระบบแอปคนขับด้วย OTP + จำเครื่อง (docs/04 E2 M1 · A1 "Login คนขับ" · docs/01 §3.9 / §5.5 · spec/04 §8)
 *
 * ทางเข้า (docs/01 §5.5): `POST /v1/oauth/otp` ขอรหัส → `POST /v1/oauth/token` `grant_type=otp` (เบอร์ + รหัส + deviceId)
 *   → บริษัทเดียว = token · หลายบริษัท = **300** `{tenants}` แล้วส่งซ้ำพร้อม `tenantId` (รหัสเดิมใช้ได้จนหมดอายุ/ใช้สำเร็จ)
 *   → ต่ออายุ `grant_type=refresh_token` + `refreshToken` + `deviceId` (ไม่ใช้ cookie) · ออก `POST /v1/oauth/revoke` + `token` + `deviceId`
 *
 * - OTP 6 หลัก อายุ 5 นาที · ขอใหม่ได้หลัง 60 วิ · ผิด 5 ครั้ง → ล็อก 15 นาที (ค่าเดียวกับการสมัคร P1-ST2-T03)
 *   ตัวนับผิด: ปลดล็อกแล้วขอรหัสใหม่ = เริ่ม 0 · ไม่มีความเคลื่อนไหว 24 ชม. = เริ่ม 0 (แถวถูกลบโดยงานบำรุงรักษา)
 *   [DECISION — lead 30 พ.ย. 2569, ย้อนได้]
 * - เพดานขอรหัส: ต่อเบอร์ 3 ครั้ง/10 นาที (docs/01 §5.5) + 5 ครั้ง/ชม. (spec/04 DRV-100) · ต่อ IP 30 ครั้ง/ชม. ·
 *   ยืนยันรหัส ต่อ IP 60 ครั้ง/ชม. (กันไล่เดาข้ามเบอร์) — ปรับด้วย env `DRIVER_OTP_*`
 * - กันไล่หาเบอร์: ขอรหัสตอบ 202 เหมือนกันทุกเบอร์ · สร้างสถานะ OTP ทุกเบอร์ · SMS ส่ง**หลัง commit แบบไม่รอผล** (error ของผู้ให้บริการ
 *   = log เท่านั้น) และส่งเฉพาะเบอร์ของคนขับที่เข้าแอปได้จริง (ไม่ใช่รถร่วม — DR-19, บริษัทใช้งานได้ + มีฟีเจอร์ `driver_app`)
 * - token: access JWT 15 นาที (`pt=driver`, scope `driver`, `dev` = driver_device) + refresh token ผูกเครื่อง เก็บ sha256 เท่านั้น ·
 *   หมุนทุกครั้ง (DRV-102) · ใช้ตัวเก่าซ้ำหลัง 30 วิ = เพิกถอนเครื่อง · จำเครื่อง 30 วันนับจาก OTP (ต่ออายุไม่ยืดวัน)
 *   · เข้าด้วย QR (`grant_type=driver_qr` — D-85) 90 วันนับจากต่ออายุล่าสุด
 * - audit `driver.login` (ออก token จาก OTP) · `driver.otp_failed` (รหัสผิด — ลงเฉพาะบริษัทที่เบอร์นี้เป็นคนขับ;
 *   เบอร์ที่ไม่อยู่ในบริษัทใดไม่มี audit เพราะไม่รู้บริษัท [DECISION — lead 30 พ.ย. 2569, ย้อนได้])
 * - ทุกขั้นก่อนรู้บริษัท → client platform (BYPASSRLS) เหมือน AuthService
 */
/** ค่าเริ่ม "จำเครื่อง 30 วัน" — ค่าจริงต่อบริษัท = `driverApp.deviceTrustDays` (P2D-ST2-T05 · `deviceTrustDays()`) */
export const DRIVER_TRUST_MS = 30 * 86_400_000;
/** "จำเครื่องนี้ 30 วัน" ไม่ติ๊ก → จำถึงสิ้นกะ [DECISION — lead 30 พ.ย. 2569, ย้อนได้] */
export const DRIVER_SHIFT_TRUST_MS = 12 * 3_600_000;
/** เพดานรายวันต่อเบอร์: ผิดสะสม 15 ครั้งใน 24 ชม. → ล็อก 24 ชม. [DECISION — lead 30 พ.ย. 2569, ย้อนได้] */
export const DRIVER_OTP_DAILY_MAX_FAILS = 15;
export const DRIVER_OTP_DAY_MS = 24 * 3_600_000;
/** ลำดับ problem เมื่อไม่มีบริษัทใดเข้าได้ (ไม่ขึ้นกับลำดับแถวในฐาน) */
const PROBLEM_RANK = [
  'driver_tenant_unavailable',
  'driver_app_not_enabled',
  'driver_carrier_use_link',
  'not_found',
];
/** error ของผู้ให้บริการ/ระบบ → log เฉพาะชนิด/รหัส/สถานะ (ไม่ log ข้อความ — อาจมีเบอร์/รหัส) */
export function errInfo(e: unknown): string {
  const x = (e ?? {}) as { name?: unknown; code?: unknown; status?: unknown; statusCode?: unknown };
  const name = typeof x.name === 'string' ? x.name : typeof e;
  const code = typeof x.code === 'string' || typeof x.code === 'number' ? String(x.code) : '-';
  const st = x.status ?? x.statusCode;
  return `name=${name} code=${code} status=${typeof st === 'number' || typeof st === 'string' ? st : '-'}`;
}
/** ไม่มีความเคลื่อนไหวเท่านี้ → ตัวนับรหัสผิดเริ่มใหม่ / แถวถูกลบ */
export const DRIVER_OTP_IDLE_MS = 24 * 3_600_000;

const MIN_MS = 60_000;
const HOUR_MS = 3_600_000;
const env = (k: string, d: number) => {
  const v = Number(process.env[k]);
  return Number.isFinite(v) && v > 0 ? v : d;
};
export const driverOtpPerPhonePer10Min = () => env('DRIVER_OTP_RATE_LIMIT_PER_PHONE_10MIN', 3);
export const driverOtpPerPhonePerHour = () => env('DRIVER_OTP_RATE_LIMIT_PER_PHONE_HOUR', 5);
export const driverOtpPerIpPerHour = () => env('DRIVER_OTP_RATE_LIMIT_PER_IP_HOUR', 30);
/**
 * D-85 รหัส 8 หลัก: นับเฉพาะครั้งที่ผิด — ต่อ IP 10 ครั้ง/ชม. (กันไล่เดา) + ทั้งระบบ 300 ครั้ง/ชม. (กันไล่เดาจากหลาย IP)
 * เต็มแล้วกระทบเฉพาะการพิมพ์รหัส — สแกน QR (token 256 บิต) ไม่ผ่านตัวนับนี้
 */
export const driverLoginCodeFailsPerIpPerHour = () =>
  env('DRIVER_LOGIN_CODE_FAILS_PER_IP_HOUR', 10);
export const driverLoginCodeFailsPerHour = () => env('DRIVER_LOGIN_CODE_FAILS_PER_HOUR', 300);
export const driverVerifyPerIpPerHour = () => env('DRIVER_OTP_VERIFY_RATE_LIMIT_PER_IP_HOUR', 60);

/**
 * [PO สั่ง 5 ธ.ค. 2569] `DRIVER_OTP_LOG=1` — **staging เท่านั้น** (ทดสอบแอปคนขับบนมือถือจริงก่อนมีผู้ให้บริการ SMS X-04):
 * ช่อง OTP ไม่ใช่ `sms` → เขียนรหัสลง log ของ API (เบอร์ปิดบัง) · ไม่เปลี่ยนการเก็บ (HMAC) และการตรวจรหัส
 * ใช้ได้เมื่อ `NODE_ENV` = staging / development / test · ตั้งใน production (หรือ NODE_ENV อื่น/ไม่ตั้ง) = API ไม่ยอมเริ่ม
 * (fail closed — คู่กับ `scripts/deploy/check-env.sh` G-14) · ค่าอื่นนอกจาก `1`/`0`/ว่าง = ไม่ยอมเริ่ม
 */
export const DRIVER_OTP_LOG_ENVS = ['staging', 'development', 'test'] as const;
export function driverOtpLogEnabled(e: Record<string, string | undefined> = process.env): boolean {
  const v = (e.DRIVER_OTP_LOG ?? '').trim();
  if (v === '' || v === '0') return false;
  if (v !== '1') throw new Error(`DRIVER_OTP_LOG ไม่รู้จัก: '${v}' (ใช้ 1 หรือไม่ตั้ง)`);
  if (!(DRIVER_OTP_LOG_ENVS as readonly string[]).includes(e.NODE_ENV ?? ''))
    throw new Error(
      `DRIVER_OTP_LOG=1 ใช้ได้เฉพาะ NODE_ENV=staging/development (ตอนนี้ '${e.NODE_ENV ?? ''}') — ห้ามตั้งใน production (G-14)`,
    );
  return true;
}
/** บรรทัด log ของ `DRIVER_OTP_LOG` — เบอร์เหลือ 4 ตัวท้าย */
export const driverOtpLogLine = (e164: string, code: string) =>
  `driver OTP (staging log) phone=***${e164.slice(-4)} code=${code}`;

export interface DriverClient {
  ip?: string;
}

interface Candidate {
  tenantId: string;
  driverId: string;
  employmentType: string;
}

export interface DriverTokens {
  accessToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
  refreshToken: string;
  refreshExpiresAt: string;
  device: DriverSessionDeviceDto;
  driver: DriverProfileDto;
  tenant: DriverTenantRefDto;
}
export type OtpGrantResult =
  { kind: 'tokens'; tokens: DriverTokens } | { kind: 'choose'; tenants: DriverTenantChoiceDto[] };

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

/** งานบำรุงรักษารายวัน: ลบสถานะ OTP ที่ไม่เคลื่อนไหว 24 ชม. และไม่ได้ล็อกอยู่ (ไม่มีค่าเก็บต่อ) */
export async function purgeDriverOtp(db: PrismaClient, now = Date.now()): Promise<number> {
  const r = await db.driverOtp.deleteMany({
    where: {
      updatedAt: { lt: new Date(now - DRIVER_OTP_IDLE_MS) },
      OR: [{ otpLockedUntil: null }, { otpLockedUntil: { lt: new Date(now) } }],
    },
  });
  return r.count;
}

const retryS = (until: Date, now: number) => Math.max(1, Math.ceil((until.getTime() - now) / 1000));
const lockedErr = (until: Date, now: number) =>
  new ProblemException('otp_locked', undefined, undefined, { retryAfter: retryS(until, now) });
const invalidPhone = () =>
  new ProblemException('validation_failed', undefined, [
    { field: 'phone', code: 'invalid_mobile', message: 'Thai mobile number required' },
  ]);
const isUniqueViolation = (e: unknown) =>
  e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

@Injectable()
export class DriverAuthService {
  private readonly log = new Logger('DriverAuth');
  private readonly key = otpKey();
  /** ตรวจตอนสร้าง service — ตั้งผิดสภาพแวดล้อม = API ไม่ยอมเริ่ม */
  private readonly otpLog = driverOtpLogEnabled();

  constructor(
    private readonly prisma: PrismaService,
    private readonly limiter: RateLimitService,
    private readonly otp: OtpChannelService,
    private readonly entitlements: EntitlementService,
    private readonly clock: Clock,
    private readonly meter: ActiveDriverMeter,
  ) {}

  private get db(): PrismaClient {
    return this.prisma.platform;
  }

  // ───────────────────────── ขอรหัส (POST /v1/oauth/otp) ─────────────────────────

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
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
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
      const id = cur?.id ?? randomUUID();
      // ตัวนับผิดรายรหัสเริ่มใหม่: ปลดล็อกแล้ว หรือไม่เคลื่อนไหว 24 ชม. (ตัวนับ 24 ชม. `dailyFailedCount` ไม่ล้าง)
      const reset =
        !!cur?.otpLockedUntil || (!!cur && cur.updatedAt.getTime() + DRIVER_OTP_IDLE_MS < now);
      const data = {
        otpHash: hashDriverOtp(id, code, this.key),
        otpSentAt: new Date(now),
        otpExpiresAt: new Date(now + OTP_TTL_MS),
        ...(reset ? { otpLockedUntil: null, otpFailedCount: 0 } : {}),
      };
      return cur
        ? tx.driverOtp.update({
            where: { id },
            data: { ...data, otpSendCount: { increment: 1 } },
          })
        : tx.driverOtp.create({ data: { id, phoneKey: pk, otpSendCount: 1, ...data } });
    });
    // หลัง commit · ไม่รอผล — การตรวจว่าเป็นคนขับที่เข้าแอปได้ + ส่ง SMS อยู่นอกเส้นทางตอบทั้งหมด
    // (คำตอบ/เวลาตอบ/งานฐานข้อมูลก่อนตอบ เท่ากันทุกเบอร์) · error = log เฉพาะชนิด/รหัส/สถานะ
    this.track(this.sendIfEligible(e164, code));
    return {
      accepted: true,
      expiresAt: row.otpExpiresAt!.toISOString(),
      resendAvailableAt: new Date(row.otpSentAt!.getTime() + OTP_RESEND_MS).toISOString(),
    };
  }

  /** งานหลังตอบที่ยังไม่จบ (test รอด้วย `idle()` · ปิดแอปไม่ต้องรอ — แต่ละงาน catch เองแล้ว) */
  private readonly background = new Set<Promise<void>>();
  private track(p: Promise<void>): void {
    this.background.add(p);
    void p.finally(() => this.background.delete(p));
  }
  /** รองานหลังตอบ (SMS / audit) ให้จบ — ใช้ใน test */
  async idle(): Promise<void> {
    while (this.background.size) await Promise.all([...this.background]);
  }

  private async sendIfEligible(e164: string, code: string): Promise<void> {
    try {
      if ((await this.eligible(await this.candidates(e164))).length > 0)
        await this.deliver(e164, code);
    } catch (e) {
      this.log.error(`ส่ง OTP แอปคนขับไม่สำเร็จ (${errInfo(e)})`);
    }
  }

  /** ช่องทาง OTP กลาง (P1-ST2-T03) — SMS เท่านั้นที่ถึงคนขับ (คนขับไม่มีอีเมล) */
  private async deliver(e164: string, code: string) {
    const ch = this.otp.driver;
    if (ch.kind === 'sms') {
      await ch.send(this.db, {
        to: e164,
        code,
        locale: 'th',
        ttlMinutes: OTP_TTL_MS / 60_000,
        purpose: 'driver_login',
      });
      return;
    }
    // [OPEN X-04] ยังไม่มีผู้ให้บริการ SMS — dev แสดงรหัสใน log ให้ทดสอบแอปได้ · นอก dev ส่งไม่ได้ (เตือนทีมงาน)
    // · staging ที่ตั้ง DRIVER_OTP_LOG=1 เขียนรหัสลง log (PO สั่ง 5 ธ.ค. 2569 — ระดับ warn ให้ออกแม้ LOG_LEVEL=warn)
    if (this.otpLog) this.log.warn(driverOtpLogLine(e164, code));
    else if (process.env.NODE_ENV === 'development')
      this.log.log(`[dev] รหัส OTP แอปคนขับของ ${e164.slice(0, 5)}•••${e164.slice(-3)}: ${code}`);
    else if (!isLocalEnv())
      this.log.warn(
        'ส่ง OTP แอปคนขับไม่ได้ — ยังไม่มีผู้ให้บริการ SMS (DRIVER_OTP_CHANNEL=sms, X-04)',
      );
  }

  /** คนขับที่ไม่ลบ/ไม่ปิด ของเบอร์นี้ในบริษัทจริง (ไม่รวม sandbox) — ยังไม่กรองรถร่วม/สถานะบริษัท */
  private async candidates(e164: string): Promise<Candidate[]> {
    const rows = await this.db.driver.findMany({
      // review L5: เบอร์ที่ API key เปลี่ยน (ยังไม่มีผู้ใช้ยืนยัน) ไม่นับเป็นเจ้าของเบอร์ — ไม่ส่ง OTP / เข้าด้วย OTP ไม่ได้ (QR ยังใช้ได้)
      where: { phoneNorm: phoneNorm(e164), appOtpHeldAt: null, ...DRIVER_USABLE },
      select: { id: true, tenantId: true, employmentType: true },
    });
    const live = rows.length
      ? await this.db.tenant.findMany({
          where: { id: { in: rows.map((r) => r.tenantId) }, mode: 'live' },
          select: { id: true },
        })
      : [];
    const ok = new Set(live.map((t) => t.id));
    return rows
      .filter((r) => ok.has(r.tenantId))
      .map((r) => ({ tenantId: r.tenantId, driverId: r.id, employmentType: r.employmentType }));
  }

  /** ปัญหาของคนขับ/บริษัทนี้สำหรับแอปคนขับ — null = เข้าได้ */
  private async blocked(c: Candidate): Promise<ProblemException | null> {
    // DR-19: คนขับรถร่วมใช้ลิงก์ M10 (ค่าเริ่ม `driverApp.allowCarrierDrivers = false`)
    if (
      c.employmentType === 'CARRIER_DRIVER' &&
      !(await carrierDriversAllowed(this.db, c.tenantId))
    )
      return new ProblemException('driver_carrier_use_link');
    const p = await driverTenantProblem(this.db, c.tenantId, this.clock.now());
    if (p) return p;
    if (!(await this.entitlements.enabled(c.tenantId, DRIVER_APP_FEATURE)))
      return new ProblemException('driver_app_not_enabled');
    return null;
  }

  private async eligible(cands: Candidate[]): Promise<Candidate[]> {
    const out: Candidate[] = [];
    for (const c of cands) if (!(await this.blocked(c))) out.push(c);
    return out;
  }

  // ───────────────────────── grant_type=otp ─────────────────────────

  async otpGrant(
    input: {
      phone: string;
      otp: string;
      device: DriverDeviceInputDto;
      remember?: boolean;
      tenantId?: string;
    },
    client: DriverClient,
    res?: Response,
  ): Promise<OtpGrantResult> {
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
      const a = Buffer.from(hashDriverOtp(row.id, input.otp, this.key));
      const b = Buffer.from(row.otpHash);
      if (a.length !== b.length || !timingSafeEqual(a, b)) {
        const fails = row.otpFailedCount + 1;
        // เพดานรายวัน: ผิดสะสม 15 ครั้งใน 24 ชม. → ล็อก 24 ชม. (หน้าต่างเริ่มที่ครั้งผิดแรก — ขอรหัสใหม่ไม่ล้าง)
        const inWindow =
          !!row.dailyWindowStart && row.dailyWindowStart.getTime() + DRIVER_OTP_DAY_MS > now;
        const windowStart = inWindow ? row.dailyWindowStart! : new Date(now);
        const daily = (inWindow ? row.dailyFailedCount : 0) + 1;
        const dailyLock = daily >= DRIVER_OTP_DAILY_MAX_FAILS;
        const locked = dailyLock || fails >= OTP_MAX_FAILS;
        const until = new Date(now + (dailyLock ? DRIVER_OTP_DAY_MS : OTP_LOCK_MS));
        await tx.driverOtp.update({
          where: { id: row.id },
          data: {
            otpFailedCount: fails,
            dailyFailedCount: daily,
            dailyWindowStart: windowStart,
            ...(locked ? { otpLockedUntil: until, otpHash: null } : {}),
          },
        });
        const attemptsLeft = Math.max(
          0,
          Math.min(OTP_MAX_FAILS - fails, DRIVER_OTP_DAILY_MAX_FAILS - daily),
        );
        return {
          failed: { attemptsLeft, locked },
          err: locked
            ? lockedErr(until, now)
            : new ProblemException('otp_invalid', undefined, undefined, { attemptsLeft }),
        };
      }
      return { row };
    });
    if ('err' in out) {
      // audit หลังตอบ (ไม่รอผล) — งานฐานข้อมูลก่อนตอบเท่ากันทุกเบอร์
      if ('failed' in out && out.failed) this.track(this.auditOtpFailed(e164, out.failed, client));
      throw out.err;
    }
    const row = out.row;
    const all = await this.candidates(e164);
    // รหัสถูกแล้ว (เป็นเจ้าของเบอร์) → บอกเหตุได้
    const consume = async () => {
      const n = await this.db.driverOtp.updateMany({
        where: { id: row.id, otpHash: row.otpHash },
        data: { otpHash: null, otpFailedCount: 0, otpLockedUntil: null },
      });
      // ใช้รหัสเดียวกันพร้อมกัน 2 คำขอ → ผ่านได้คำขอเดียว
      if (n.count !== 1) throw new ProblemException('otp_expired');
    };
    const problems = new Map<string, ProblemException>();
    const usable: Candidate[] = [];
    for (const c of all) {
      const p = await this.blocked(c);
      if (p) problems.set(c.tenantId, p);
      else usable.push(c);
    }
    if (input.tenantId !== undefined) {
      const tid = tryDecodeId('tenant', input.tenantId);
      const pick = usable.find((c) => c.tenantId === tid);
      if (!pick) {
        const p = tid ? problems.get(tid) : undefined;
        if (p) {
          await consume();
          throw p;
        }
        throw new ProblemException('validation_failed', undefined, [
          { field: 'tenantId', code: 'not_a_choice', message: 'tenant is not one of the choices' },
        ]);
      }
      await consume();
      return { kind: 'tokens', tokens: await this.issue(pick, input.device, input, client) };
    }
    if (!usable.length) {
      await consume();
      // ลำดับแน่นอน: บริษัทใช้ไม่ได้ > ไม่มีฟีเจอร์ > รถร่วม > ไม่ได้ลงทะเบียน
      const first = [...problems.values()].sort(
        (x, y) => PROBLEM_RANK.indexOf(x.code) - PROBLEM_RANK.indexOf(y.code),
      )[0];
      throw first ?? new ProblemException('driver_not_registered');
    }
    if (usable.length === 1) {
      await consume();
      return { kind: 'tokens', tokens: await this.issue(usable[0]!, input.device, input, client) };
    }
    // หลายบริษัท → 300 · รหัสยังใช้ได้ (ส่งซ้ำพร้อม tenantId) จนหมดอายุ
    return { kind: 'choose', tenants: await this.choices(usable) };
  }

  // ───────────────────────── grant_type=driver_qr (D-85) ─────────────────────────

  /**
   * เข้าด้วย QR / รหัส 8 หลักที่บริษัทออกให้ — ตรวจทุกอย่างเหมือน OTP ณ ตอนใช้ (ไม่ใช่ตอนออก) · ตรวจไม่ผ่าน = ไม่ใช้ใบ
   * ใบใช้ครั้งเดียว: ตัดใน transaction เดียวกับการจำเครื่อง (`issue`)
   */
  async qrGrant(
    input: { qrToken?: string; loginCode?: string; device: DriverDeviceInputDto },
    client: DriverClient,
  ): Promise<DriverTokens> {
    const invalid = () => new ProblemException('driver_login_code_invalid');
    let refund = async () => {};
    if (input.loginCode !== undefined) {
      // จองโควตาก่อนตรวจ (ยิงพร้อมกันก็ไม่เกิน) แล้วคืนเมื่อรหัสถูก · IP เต็ม = ไม่กินโควตารวม
      const buckets = [
        slidingWindow(
          `drv:lc:ip:${ipKey(client.ip)}`,
          driverLoginCodeFailsPerIpPerHour(),
          HOUR_MS,
          'ip',
        ),
        slidingWindow('drv:lc:all', driverLoginCodeFailsPerHour(), HOUR_MS, 'login_code'),
      ];
      const taken = await this.limiter.take(buckets, { failOpen: false });
      if (taken && !taken.allowed) {
        if (taken.scope === 'login_code' && Date.now() - this.loginCodeWarnedAt > MIN_MS) {
          this.loginCodeWarnedAt = Date.now(); // นาทีละครั้ง (ถูกยิงรัวไม่ท่วม log)
          this.log.warn('รหัสเข้าแอปคนขับ 8 หลักผิดเกินเพดานรวมของระบบ — พักการพิมพ์รหัส');
        }
        throw new ProblemException('rate_limited', undefined, undefined, {
          retryAfter: taken.retryAfterS,
          scope: taken.scope,
        });
      }
      refund = () =>
        this.limiter.refund(
          buckets.map((b) => b.key),
          taken?.atMs ?? null,
        );
    }
    const now = this.clock.now();
    const row = await this.db.driverLoginCode.findFirst({
      where: {
        ...(input.qrToken !== undefined
          ? { tokenHash: sha256(input.qrToken) }
          : { codeHash: hashDriverLoginCode(input.loginCode ?? '', this.key) }),
        usedAt: null,
        cancelledAt: null,
        expiresAt: { gt: now },
      },
      select: {
        id: true,
        tenantId: true,
        driverId: true,
        issuedBy: true,
      },
    });
    const [driver, tenant] = row
      ? await Promise.all([
          this.db.driver.findFirst({
            where: { id: row.driverId, tenantId: row.tenantId, ...DRIVER_USABLE },
            select: { employmentType: true },
          }),
          this.db.tenant.findFirst({
            where: { id: row.tenantId, mode: 'live' },
            select: { id: true },
          }),
        ])
      : [null, null];
    if (!row || !driver || !tenant) throw invalid();
    await refund();
    const c: Candidate = {
      tenantId: row.tenantId,
      driverId: row.driverId,
      employmentType: driver.employmentType,
    };
    const p = await this.blocked(c);
    if (p) throw p;
    return this.issue(
      c,
      input.device,
      {
        qr: {
          codeId: row.id,
          issuedBy: row.issuedBy,
          via: input.qrToken !== undefined ? 'qr' : 'code',
        },
      },
      client,
    );
  }

  private loginCodeWarnedAt = 0;

  private async auditOtpFailed(
    e164: string,
    f: { attemptsLeft: number; locked: boolean },
    client: DriverClient,
  ): Promise<void> {
    try {
      for (const c of await this.candidates(e164))
        await this.db.auditLog.create({
          data: {
            tenantId: c.tenantId,
            actorId: null,
            action: 'driver.otp_failed',
            entityType: 'driver',
            entityId: c.driverId,
            after: f,
            ip: client.ip ?? null,
          },
        });
    } catch (e) {
      this.log.error(`บันทึก audit driver.otp_failed ไม่สำเร็จ (${errInfo(e)})`);
    }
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
          tenantId: encodeId('tenant', t.id),
          id: encodeId('tenant', t.id),
          name: t.name,
          employmentType: d.employmentType,
          defaultVehiclePlate: d.defaultVehicle?.plate ?? null,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'th'));
  }

  // ───────────────────────── ออก token + จำเครื่อง ─────────────────────────

  private async issue(
    c: Candidate,
    device: DriverDeviceInputDto,
    opts: {
      remember?: boolean;
      qr?: { codeId: string; issuedBy: string; via: 'qr' | 'code' };
    },
    client: DriverClient,
  ): Promise<DriverTokens> {
    const qr = opts.qr;
    const remember = opts.remember !== false;
    const now = this.clock.now();
    const { token, hash } = newOpaqueToken();
    const trustMs = qr
      ? DRIVER_QR_TRUST_MS
      : remember
        ? (await deviceTrustDays(this.db, c.tenantId)) * 86_400_000
        : DRIVER_SHIFT_TRUST_MS;
    const trustedUntil = new Date(now.getTime() + trustMs);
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
      loginMethod: qr ? ('QR' as const) : ('OTP' as const),
      trustedUntil,
      lastSeenAt: now,
      lastIp: client.ip?.slice(0, 64) ?? null,
    };
    const where = {
      tenantId: c.tenantId,
      driverId: c.driverId,
      deviceId: device.installationId,
      revokedAt: null,
    };
    const save = () =>
      this.db.$transaction(async (tx) => {
        // D-85 ตัดใบก่อน (ล็อกแถว) — สแกนซ้อนกันผ่านคำขอเดียว
        if (qr) {
          const n = await tx.driverLoginCode.updateMany({
            where: { id: qr.codeId, usedAt: null, cancelledAt: null, expiresAt: { gt: now } },
            data: { usedAt: now },
          });
          if (n.count !== 1) throw new ProblemException('driver_login_code_invalid');
        }
        // เครื่องเดิม (installationId เดิม ยังไม่เพิกถอน) → OTP ใหม่ = เริ่มจำใหม่ (token เดิมของเครื่องใช้ไม่ได้)
        const cur = await tx.driverDevice.findFirst({ where, select: { id: true } });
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
        if (qr)
          await tx.driverLoginCode.update({
            where: { id: qr.codeId },
            data: { deviceId: saved.id },
          });
        await tx.auditLog.create({
          data: {
            tenantId: c.tenantId,
            actorId: `driver:${c.driverId}`,
            action: 'driver.login',
            entityType: 'driver_device',
            entityId: saved.id,
            after: {
              driverId: encodeId('driver', c.driverId),
              platform: device.platform,
              model: device.model ?? null,
              appVersion: device.appVersion,
              remembered: remember,
              trustedUntil: trustedUntil.toISOString(),
              method: qr?.via ?? 'otp',
              ...(qr
                ? { loginCodeId: encodeId('driverLoginCode', qr.codeId), issuedBy: qr.issuedBy }
                : {}),
            },
            ip: client.ip ?? null,
          },
        });
        return saved;
      });
    let dev;
    try {
      dev = await save();
    } catch (e) {
      // login พร้อมกันจากเครื่องเดียวกัน → แถวถูกสร้างโดยอีกคำขอ (unique บางส่วน) → รอบสองเป็นการ update
      if (!isUniqueViolation(e)) throw e;
      dev = await save();
    }
    await this.meter.record(
      { tenantId: c.tenantId, driverId: c.driverId, deviceRowId: dev.id },
      'app_login',
    );
    return this.tokens(c, dev, token);
  }

  private async tokens(
    c: { tenantId: string; driverId: string },
    dev: { id: string; remembered: boolean; trustedUntil: Date },
    refreshToken: string,
  ): Promise<DriverTokens> {
    const accessToken = await signAccessToken({
      sub: c.driverId,
      tid: c.tenantId,
      scope: DRIVER_SCOPE,
      pt: 'driver',
      dev: dev.id,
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
      tokenType: 'Bearer',
      expiresIn: ACCESS_TTL_SECONDS,
      refreshToken,
      refreshExpiresAt: dev.trustedUntil.toISOString(),
      device: {
        id: encodeId('driverDevice', dev.id),
        remembered: dev.remembered,
        trustedUntil: dev.trustedUntil.toISOString(),
      },
      driver: driverProfile(driver),
      tenant: { id: encodeId('tenant', tenant.id), name: tenant.name },
    };
  }

  // ───────────────────────── grant_type=refresh_token / revoke ─────────────────────────

  async refresh(
    input: { refreshToken: string; deviceId: string; appVersion?: string },
    client: DriverClient,
  ): Promise<DriverTokens> {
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
        prev.deviceId === input.deviceId;
      if (!inGrace) {
        await this.revokeBySystem(prev.id, prev.tenantId, 'refresh_token_reuse', client);
        throw new ProblemException('driver_reauth_required');
      }
      dev = prev;
    }
    if (dev.revokedAt || dev.trustedUntil <= now || dev.deviceId !== input.deviceId)
      throw new ProblemException('driver_reauth_required');
    const driver = await this.db.driver.findFirst({
      where: { id: dev.driverId, tenantId: dev.tenantId, ...DRIVER_USABLE },
      select: { id: true, employmentType: true },
    });
    if (!driver) throw new ProblemException('driver_reauth_required');
    const p = await this.blocked({
      tenantId: dev.tenantId,
      driverId: dev.driverId,
      employmentType: driver.employmentType,
    });
    // P2-ST2-T07 add-on สิ้นสุด → เครื่องที่จำไว้ก่อนสิ้นสุดต่ออายุได้ในช่วงผ่อนผัน (ส่งคิวค้างเท่านั้น — guard จำกัด route)
    const grace =
      p?.code === 'driver_app_not_enabled' &&
      (await inDriverQueueGrace(this.db, { tenantId: dev.tenantId, deviceRowId: dev.id }, now));
    if (p && !grace) throw p;

    // D-85 เข้าด้วย QR = เลื่อนวันหมดอายุทุกครั้งที่ต่ออายุ · OTP = วันเดิม (ช่วงผ่อนผันหลังถอด add-on ไม่เลื่อน)
    const trustedUntil =
      dev.loginMethod === 'QR' && !grace
        ? new Date(now.getTime() + DRIVER_QR_TRUST_MS)
        : dev.trustedUntil;
    const { token, hash: next } = newOpaqueToken();
    const rotated = await this.db.driverDevice.updateMany({
      where: { id: dev.id, refreshTokenHash: dev.refreshTokenHash, revokedAt: null },
      data: {
        refreshTokenHash: next,
        prevRefreshTokenHash: dev.refreshTokenHash,
        refreshRotatedAt: now,
        trustedUntil,
        lastSeenAt: now,
        lastIp: client.ip?.slice(0, 64) ?? null,
        ...(input.appVersion ? { appVersion: input.appVersion } : {}),
      },
    });
    // แพ้การแย่งกับคำขอที่มาพร้อมกัน → ให้แอปลองใหม่ด้วย token ล่าสุด (ไม่เพิกถอน)
    if (rotated.count !== 1) throw new ProblemException('invalid_grant');
    // DR-18 กติกา `app_login`: ต่ออายุ = ใช้แอป (ช่วงผ่อนผันไม่นับ — ไม่มี add-on แล้ว)
    if (!grace)
      await this.meter.record(
        { tenantId: dev.tenantId, driverId: dev.driverId, deviceRowId: dev.id },
        'app_login',
      );
    return this.tokens(
      { tenantId: dev.tenantId, driverId: dev.driverId },
      { ...dev, trustedUntil },
      token,
    );
  }

  /** คนขับออกจากระบบ (M9) — เพิกถอนเครื่องนี้ · token/เครื่องผิด = ไม่บอก (ตอบ 204 เหมือนกัน) */
  async logout(refreshToken: string, deviceId: string, client: DriverClient): Promise<void> {
    const dev = await this.db.driverDevice.findUnique({
      where: { refreshTokenHash: sha256(refreshToken) },
    });
    if (!dev || dev.revokedAt || dev.deviceId !== deviceId) return;
    const now = this.clock.now();
    const reason = 'ออกจากระบบจากแอปคนขับ';
    await this.db.$transaction(async (tx) => {
      const n = await tx.driverDevice.updateMany({
        where: { id: dev.id, revokedAt: null },
        data: {
          revokedAt: now,
          revokedBy: `driver:${dev.driverId}`,
          revokeReason: reason,
          pushToken: null, // P2D-ST2-T06 เครื่องที่ออกแล้วไม่รับ push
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
          reason,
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
        data: {
          revokedAt: this.clock.now(),
          revokedBy: 'system',
          revokeReason: reason,
          pushToken: null,
        },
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
