import { Body, Controller, Get, HttpCode, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { ApiBearerAuth, ApiOkResponse, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsString, Matches, MaxLength } from 'class-validator';
import { dummyHash, verifyPassword } from '../auth/password';
import {
  PLATFORM_TTL_SECONDS,
  signPlatformChallenge,
  signPlatformStepUpToken,
  signPlatformToken,
  STEP_UP_TTL_SECONDS,
  verifyPlatformChallenge,
} from '../auth/tokens';
import { verifyTotp } from '../auth/totp';
import {
  type ClientInfo,
  LOGIN_MAX_FAILURES,
  LOGIN_WINDOW_MS,
  recordAttempt,
} from '../auth/throttle';
import { FieldCipher } from '../common/crypto';
import { PlatformAuth, Public } from '../common/decorators';
import { ProblemException } from '../common/problem';
import { requestContext } from '../common/request-context';
import { PrismaService } from '../db/prisma.service';
import { StepUpDto } from '../auth/mfa.controller';

/**
 * เพดานของ Console (review 12 ธ.ค. 2569 M3) — นับแบบหน้าต่างเวลาเหมือนผู้ใช้ลูกค้า (`auth/throttle.ts`; docs/04 A1):
 * ผิด 5 ครั้งใน 15 นาที (ต่อบัญชี: รหัสผ่าน/TOTP/step-up · ต่อ IP: รหัสผ่าน) → ล็อก 15 นาที
 * - ระหว่างล็อก ความพยายามที่ผิดไม่ถูกนับและ**ไม่เลื่อน** `locked_until` (เดิม: ยิง 1 ครั้งทุก < 15 นาที = ล็อกถาวร)
 * - นับจากแถว `login_attempt` (ไม่มี tenant · reason ขึ้นต้น `platform_` ไม่ปนกับเพดานของลูกค้า) หลังครั้งที่สำเร็จ/ปลดล็อกล่าสุด
 * - SUPER_ADMIN คนอื่นปลดล็อกได้: `POST /v1/platform/team/{id}/unlock` (step-up + เหตุผล + audit)
 */
export const PLATFORM_MAX_FAILED = LOGIN_MAX_FAILURES;
export const PLATFORM_LOCK_MS = LOGIN_WINDOW_MS;
/** ความพยายามที่ผิดของบัญชี Console (นับเข้าเพดานต่อบัญชี) */
export const PLATFORM_FAILED = [
  'platform_login_failed',
  'platform_mfa_failed',
  'platform_step_up_failed',
];
const LOGIN_FAILED = 'platform_login_failed';
/** แถวที่เริ่มนับใหม่: ผ่าน TOTP (login / step-up) หรือถูกปลดล็อก */
export const PLATFORM_UNLOCKED = 'platform_unlocked';
const PLATFORM_RESET = ['platform_login_ok', 'platform_step_up_ok', PLATFORM_UNLOCKED];

export class PlatformLoginDto {
  @ApiProperty({ example: 'admin@innovera.test' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsEmail()
  @MaxLength(254)
  email!: string;
  @ApiProperty() @IsString() @MaxLength(256) password!: string;
}
export class PlatformChallengeDto {
  @ApiProperty({ description: 'ส่งต่อไป POST /v1/platform/auth/mfa (อายุ 5 นาที)' })
  challenge!: string;
}
export class PlatformMfaDto {
  @ApiProperty() @IsString() @MaxLength(2000) challenge!: string;
  @ApiProperty({ example: '123456' }) @Matches(/^\d{6}$/) code!: string;
}
export class PlatformStepUpRequestDto {
  @ApiProperty({ example: '123456', description: 'รหัส 6 หลักจากแอป Authenticator' })
  @Matches(/^\d{6}$/)
  code!: string;
}
export class PlatformTokenDto {
  @ApiProperty() accessToken!: string;
  @ApiProperty({ example: PLATFORM_TTL_SECONDS }) expiresIn!: number;
}
export class PlatformMeDto {
  @ApiProperty() id!: string;
  @ApiProperty() email!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: ['SUPER_ADMIN', 'SUPPORT', 'BILLING'] }) role!: string;
}

/**
 * login ของ Platform Console (ST1-T24; docs/04 A6) — แยกจากลูกค้าทั้งตารางและ token, บังคับ 2FA ทุกคน
 * รหัสผ่านถูก → challenge (5 นาที) → TOTP ถูก → token Console 8 ชม. · ตอบเหมือนกันเมื่อไม่พบอีเมล/รหัสผิด
 */
@ApiTags('platform-console')
@Controller('platform/auth')
export class PlatformAuthController {
  private cipher?: FieldCipher;
  constructor(private readonly prisma: PrismaService) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  @ApiOkResponse({ type: PlatformChallengeDto })
  async login(@Body() body: PlatformLoginDto, @Req() req: Request): Promise<PlatformChallengeDto> {
    const db = this.prisma.platform;
    const client = clientOf(req);
    // เพดานต่อ IP (ไม่ขึ้นกับบัญชี — ไม่บอกว่าอีเมลใดมีจริง): IP เดียวไล่ล็อกทีมงานทีละคนไม่ได้
    const ipWait = await this.ipLockSeconds(client.ip);
    if (ipWait > 0)
      throw new ProblemException('account_locked', undefined, undefined, { retryAfter: ipWait });
    const u = await db.platformUser.findUnique({ where: { email: body.email } });
    if (!u) {
      await verifyPassword(await dummyHash(), body.password); // เวลาตอบเท่ากัน
      await recordAttempt(db, body.email, client, { success: false, reason: LOGIN_FAILED });
      throw new ProblemException('invalid_credentials');
    }
    const ok = await verifyPassword(u.passwordHash, body.password);
    // บอกว่าถูกล็อกเฉพาะเมื่อรหัสถูก — ไม่ให้ใช้การล็อกแยกอีเมลที่มีจริงออกจากที่ไม่มี
    if (ok && u.lockedUntil && u.lockedUntil > new Date())
      throw new ProblemException('account_locked');
    if (!ok || u.status !== 'ACTIVE' || (u.lockedUntil && u.lockedUntil > new Date())) {
      // รหัสถูกแต่บัญชีใช้ไม่ได้ (รอรับคำเชิญ/ปิดแล้ว) ไม่ใช่การเดารหัส — ไม่นับ
      // รหัสผิด: นับต่อบัญชีเฉพาะบัญชีที่ใช้งานอยู่และยังไม่ล็อก · นอกนั้นนับต่อ IP อย่างเดียว (แถวไม่ผูกบัญชี)
      if (!ok && !(u.status === 'ACTIVE' && (await this.fail(u, LOGIN_FAILED, client))))
        await recordAttempt(db, body.email, client, { success: false, reason: LOGIN_FAILED });
      throw new ProblemException('invalid_credentials');
    }
    return { challenge: await signPlatformChallenge(u.id) };
  }

  @Public()
  @Post('mfa')
  @HttpCode(200)
  @ApiOkResponse({ type: PlatformTokenDto })
  async mfa(@Body() body: PlatformMfaDto, @Req() req: Request): Promise<PlatformTokenDto> {
    const db = this.prisma.platform;
    const id = await verifyPlatformChallenge(body.challenge);
    if (!id) throw new ProblemException('mfa_expired');
    const u = await db.platformUser.findUnique({ where: { id } });
    if (!u || u.status !== 'ACTIVE') throw new ProblemException('mfa_expired');
    if (u.lockedUntil && u.lockedUntil > new Date()) throw new ProblemException('account_locked');
    const secret = (this.cipher ??= new FieldCipher()).decrypt(u.totpSecret);
    const last = u.totpLastStep === null ? null : Number(u.totpLastStep);
    const step = verifyTotp(secret, body.code, last);
    if (step === null) {
      await this.fail(u, 'platform_mfa_failed', clientOf(req));
      throw new ProblemException('invalid_otp');
    }
    // บันทึก step ที่ใช้แล้ว (กันใช้รหัสเดิมซ้ำ) แบบมีเงื่อนไข — สอง request พร้อมกันผ่านได้ครั้งเดียว
    const claimed = await db.platformUser.updateMany({
      where: {
        id: u.id,
        OR: [{ totpLastStep: null }, { totpLastStep: { lt: BigInt(step) } }],
      },
      data: {
        totpLastStep: BigInt(step),
        failedLogins: 0,
        lockedUntil: null,
        lastLoginAt: new Date(),
      },
    });
    if (claimed.count !== 1) throw new ProblemException('invalid_otp');
    // แถวสำเร็จ = จุดเริ่มนับใหม่ของเพดาน (ความพยายามผิดก่อนหน้านี้ไม่นับต่อ)
    await recordAttempt(db, u.email.toLowerCase(), clientOf(req), {
      success: true,
      reason: 'platform_login_ok',
      userId: u.id,
    });
    return {
      accessToken: await signPlatformToken({ sub: u.id, role: u.role, tv: u.tokenVersion }),
      expiresIn: PLATFORM_TTL_SECONDS,
    };
  }

  @PlatformAuth()
  @Get('me')
  @ApiBearerAuth()
  @ApiOkResponse({ type: PlatformMeDto })
  async me(): Promise<PlatformMeDto> {
    const id = requestContext.require().platformUser!.id;
    const u = await this.prisma.platform.platformUser.findUniqueOrThrow({ where: { id } });
    return { id: u.id, email: u.email, name: u.name, role: u.role };
  }

  /**
   * D-77 (PO 23 พ.ย. 2569): step-up ของ Console — ยืนยัน TOTP ซ้ำก่อนรายการเสี่ยง (ใส่/หมุน credential / ตั้งค่า connector ของลูกค้า)
   * ได้ `stepUpToken` (5 นาที) ส่งใน header `X-Step-Up` · รหัสผิด = นับรวมเพดานล็อกเดียวกับ login Console
   */
  @PlatformAuth()
  @Post('step-up')
  @HttpCode(200)
  @ApiBearerAuth()
  @ApiOkResponse({ type: StepUpDto })
  async stepUp(@Body() body: PlatformStepUpRequestDto, @Req() req: Request): Promise<StepUpDto> {
    const db = this.prisma.platform;
    const id = requestContext.require().platformUser!.id;
    const u = await db.platformUser.findUniqueOrThrow({ where: { id } });
    // บันทึกเหตุการณ์ความปลอดภัย (สำเร็จ/ไม่สำเร็จ) ใน login_attempt — ไม่มี tenant · reason แยก ไม่นับเข้าเพดานล็อกของลูกค้า
    // (รหัสผิด = `fail` เขียนแถว `platform_step_up_failed` เอง — นับเข้าเพดานของ Console)
    const log = (success: boolean, reason: string) =>
      recordAttempt(
        db,
        u.email.toLowerCase(),
        { ip: req.ip ?? 'unknown', userAgent: req.header('user-agent') ?? undefined },
        { success, reason, userId: u.id },
      ).catch(() => undefined);
    if (u.lockedUntil && u.lockedUntil > new Date()) {
      await log(false, 'platform_step_up_locked');
      throw new ProblemException('account_locked');
    }
    const secret = (this.cipher ??= new FieldCipher()).decrypt(u.totpSecret);
    const last = u.totpLastStep === null ? null : Number(u.totpLastStep);
    const step = verifyTotp(secret, body.code, last);
    if (step === null) {
      await this.fail(u, 'platform_step_up_failed', clientOf(req));
      throw new ProblemException('invalid_otp');
    }
    const claimed = await db.platformUser.updateMany({
      where: { id: u.id, OR: [{ totpLastStep: null }, { totpLastStep: { lt: BigInt(step) } }] },
      data: { totpLastStep: BigInt(step), failedLogins: 0 },
    });
    if (claimed.count !== 1) {
      await log(false, 'platform_step_up_failed');
      throw new ProblemException('invalid_otp');
    }
    await log(true, 'platform_step_up_ok');
    return {
      stepUpToken: await signPlatformStepUpToken(u.id, u.tokenVersion),
      expiresIn: STEP_UP_TTL_SECONDS,
    };
  }

  /** ออกจากระบบทุกเครื่อง: bump tokenVersion (token เดิมใช้ไม่ได้ทันที) */
  @PlatformAuth()
  @Post('logout')
  @HttpCode(204)
  @ApiBearerAuth()
  async logout(): Promise<void> {
    const id = requestContext.require().platformUser!.id;
    await this.prisma.platform.$transaction([
      this.prisma.platform.platformUser.update({
        where: { id },
        data: { tokenVersion: { increment: 1 } },
      }),
      // การเข้าใช้งานแทนที่คนนี้เปิดไว้จบด้วย (ไม่ค้างถึง 60 นาที)
      this.prisma.platform.impersonationSession.updateMany({
        where: { platformUserId: id, endedAt: null },
        data: { endedAt: new Date(), endReason: 'revoked' },
      }),
    ]);
  }

  /** วินาทีที่ IP นี้ยังถูกพัก (รหัสผ่าน Console ผิดครบ 5 ครั้งใน 15 นาที — นับทุกอีเมลรวมที่ไม่มีจริง) */
  private async ipLockSeconds(ip: string): Promise<number> {
    const now = Date.now();
    const rows = await this.prisma.platform.loginAttempt.findMany({
      where: { ip, reason: LOGIN_FAILED, createdAt: { gt: new Date(now - PLATFORM_LOCK_MS) } },
      orderBy: { createdAt: 'desc' },
      take: PLATFORM_MAX_FAILED,
      select: { createdAt: true },
    });
    if (rows.length < PLATFORM_MAX_FAILED) return 0;
    return Math.max(1, Math.ceil((rows[0]!.createdAt.getTime() + PLATFORM_LOCK_MS - now) / 1000));
  }

  /**
   * ความพยายามที่ผิด 1 ครั้งของบัญชี — ทีละรายต่อบัญชี (advisory lock) · ระหว่างล็อก = ไม่นับ ไม่เลื่อนเวลา (คืน false)
   * ครบ 5 ครั้งในหน้าต่าง 15 นาที (นับหลังครั้งที่สำเร็จ/ปลดล็อกล่าสุด) → ล็อก 15 นาทีจากครั้งนี้
   */
  private async fail(
    u: { id: string; email: string },
    reason: string,
    client: ClientInfo,
  ): Promise<boolean> {
    return this.prisma.platform.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(41, hashtext(${u.id}))`;
      const cur = await tx.platformUser.findUnique({
        where: { id: u.id },
        select: { lockedUntil: true },
      });
      const now = new Date();
      if (!cur || (cur.lockedUntil && cur.lockedUntil > now)) return false;
      await recordAttempt(tx as never, u.email.toLowerCase(), client, {
        success: false,
        reason,
        userId: u.id,
      });
      const reset = await tx.loginAttempt.findFirst({
        where: { userId: u.id, reason: { in: PLATFORM_RESET } },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      });
      const windowStart = new Date(now.getTime() - PLATFORM_LOCK_MS);
      const since = reset && reset.createdAt > windowStart ? reset.createdAt : windowStart;
      const failed = await tx.loginAttempt.count({
        where: { userId: u.id, reason: { in: PLATFORM_FAILED }, createdAt: { gt: since } },
      });
      await tx.platformUser.update({
        where: { id: u.id },
        data: {
          failedLogins: failed,
          ...(failed >= PLATFORM_MAX_FAILED
            ? { lockedUntil: new Date(now.getTime() + PLATFORM_LOCK_MS) }
            : {}),
        },
      });
      return true;
    });
  }
}

const clientOf = (req: Request): ClientInfo => ({
  ip: req.ip ?? 'unknown',
  userAgent: req.header('user-agent') ?? undefined,
});
