import { Body, Controller, HttpCode, Post, Req, Res } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import type { PrismaClient } from '@prisma/client';
import { IsString, Matches, MaxLength } from 'class-validator';
import type { Request, Response } from 'express';
import { NoIdempotentReplay } from '../common/decorators';
import { decodeIdOr404 } from '../common/ids';
import { iEquals } from '../common/ilike';
import { ProblemException } from '../common/problem';
import { requestContext } from '../common/request-context';
import { PrismaService } from '../db/prisma.service';
import { LOGIN_TENANT_STATUSES } from '../modules/tenants/tenant-status';
import { AuthService, CODE_TTL_MS } from './auth.service';
import { TRUSTED_COOKIE } from './mfa.controller';
import { MFA_CHALLENGE_TTL_MS, MfaService } from './mfa.service';
import { lockSeconds, recordAttempt } from './throttle';
import { sameIdentity } from './identity';
import { ipKey, RateLimitService, slidingWindow } from '../http/rate-limit/rate-limit.service';

export const SWITCH_PER_USER_PER_MIN = 20;
export const SWITCH_PER_IP_PER_MIN = 60;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class SwitchTenantDto {
  @ApiProperty({ example: 'ten_…', description: 'บริษัทปลายทาง (id จาก `GET /v1/me/tenants`)' })
  @IsString()
  @MaxLength(100)
  tenantId!: string;

  @ApiProperty({ description: 'PKCE S256: BASE64URL(SHA256(code_verifier)) — เหมือน login' })
  @Matches(/^[A-Za-z0-9\-._~]{43,128}$/)
  codeChallenge!: string;
}

export class SwitchTenantResultDto {
  @ApiProperty({
    enum: ['code', 'mfa'],
    description:
      'code = authorization code ของบริษัทปลายทาง (แลกที่ `POST /v1/oauth/token` ด้วย code_verifier → token ใหม่ผูกบริษัทนั้น) · ' +
      'mfa = บริษัทปลายทางต้องผ่าน 2FA ก่อน (ใช้ `mfaToken` ต่อที่ `/v1/auth/2fa/verify` หรือ `/v1/auth/2fa/enroll` เหมือน login)',
  })
  kind!: string;
  @ApiPropertyOptional() code?: string;
  @ApiPropertyOptional({ example: 60, description: 'วินาที (อายุ code หรือ mfaToken)' })
  expiresIn?: number;
  @ApiPropertyOptional() mfaToken?: string;
  @ApiPropertyOptional({ enum: ['verify', 'enroll'] }) purpose?: string;
}

/**
 * P1-ST2-T07 สลับบริษัท (spec/01 §3 PLT-030, docs/04 A2 "User เข้าได้หลาย tenant")
 *
 * token ผูก tenant เดียว — สลับ = ออก authorization code ใหม่ของผู้ใช้ (อีเมลเดียวกัน) ในบริษัทปลายทาง แล้ว client แลกเป็น token ใหม่
 * (token เดิมยังผูกบริษัทเดิม ใช้ข้ามบริษัทไม่ได้ — คำขอไปยังข้อมูลบริษัทอื่นได้ 404 ตาม RLS)
 *
 * - อีเมลเดียว = ตัวตนเดียวข้ามบริษัท (แบบเดียวกับลืมรหัสผ่าน/รับคำเชิญ — PLT-035; เทียบแบบ NFKC + ตัวพิมพ์เล็ก) → ไม่ถามรหัสผ่านซ้ำ
 *   **เฉพาะเมื่อ hash รหัสผ่านของแถวปลายทางเท่ากับแถวปัจจุบัน** (review B1) — ต่างกัน = 403 `switch_password_required`
 *   (เข้าสู่ระบบด้วยรหัสของบริษัทนั้น ผ่านเพดานผิดของ login) · เปลี่ยนรหัสผ่านมีผลทุกบริษัทของอีเมลนี้ (PasswordPolicy.setPassword)
 * - ใช้ได้เฉพาะ session ของผู้ใช้เอง (ไม่ใช่ API key / เข้าใช้งานแทน) · บริษัทปลายทางต้องมีผู้ใช้อีเมลนี้สถานะ ACTIVE และเป็นบริษัทจริง (ไม่ใช่ sandbox)
 *   ไม่พบ/ไม่ใช่สมาชิก = 404 (ไม่บอกว่าบริษัทมีอยู่) · อีเมลถูกล็อกจากใส่รหัสผิด = 429 `account_locked` · เพดาน 20/นาที/ผู้ใช้ + 60/นาที/IP
 * - 2FA ของบริษัทปลายทาง: ตั้งไว้แล้ว → ต้องผ่าน (อุปกรณ์ที่จำไว้ข้ามได้ — เหมือน login) · **ต้องตั้งใหม่ (enroll) → 409 `switch_login_required`**
 *   (ไม่ให้ session ของบริษัทอื่นผูกแอป 2FA ให้บริษัทนี้ — review B1)
 * - บันทึกประวัติเข้าระบบ reason `tenant_switch` + audit `auth.tenant_switched` ของบริษัทปลายทาง (ไม่เปิดเผยบริษัทต้นทาง)
 * - code ผูกผู้ใช้ต้นทาง → ตอนแลก token เพิกถอน session (refresh family) เดิมของบริษัทต้นทาง (review S2)
 */
@ApiTags('auth')
@ApiBearerAuth()
@Controller('auth')
export class TenantSwitchController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly mfa: MfaService,
    private readonly limiter: RateLimitService,
  ) {}

  @Post('switch-tenant')
  @NoIdempotentReplay() // review L2: authorization code / mfaToken ไม่เก็บ/ไม่เล่นซ้ำ
  @HttpCode(200)
  @ApiOperation({
    summary: 'สลับบริษัท — ออก authorization code ของบริษัทปลายทาง (token ต่อ tenant)',
  })
  @ApiOkResponse({ type: SwitchTenantResultDto })
  @ApiNotFoundResponse({ description: 'not_found — ไม่ได้เป็นสมาชิกบริษัทนั้น' })
  @ApiForbiddenResponse({
    description:
      'forbidden — ไม่ใช่ session ของผู้ใช้ (API key / เข้าใช้งานแทน) · switch_password_required — รหัสผ่านของบริษัทปลายทางต่างจากบริษัทปัจจุบัน (เข้าสู่ระบบด้วยรหัสนั้น)',
  })
  @ApiConflictResponse({
    description: 'switch_login_required — บริษัทปลายทางต้องตั้ง 2FA ก่อน (เข้าสู่ระบบด้วยรหัสผ่าน)',
  })
  @ApiTooManyRequestsResponse({ description: 'rate_limited / account_locked — มี Retry-After' })
  async switchTenant(
    @Body() body: SwitchTenantDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SwitchTenantResultDto> {
    const ctx = requestContext.require();
    if (!['user', 'dev'].includes(ctx.principalType ?? '') || !UUID.test(ctx.actorId ?? ''))
      throw new ProblemException('forbidden');
    await this.limiter.assert(
      [
        slidingWindow(`tsw:u:${ctx.actorId}`, SWITCH_PER_USER_PER_MIN, 60_000, 'user'),
        slidingWindow(`tsw:ip:${ipKey(req.ip)}`, SWITCH_PER_IP_PER_MIN, 60_000, 'ip'),
      ],
      res,
    );
    const target = decodeIdOr404('tenant', body.tenantId);
    const db = this.prisma.platform as unknown as PrismaClient;
    const liveTid = ctx.sandbox?.liveTenantId ?? ctx.tenantId!;
    const me = await db.appUser.findFirst({
      where: { id: ctx.actorId!, tenantId: liveTid, status: 'ACTIVE' },
    });
    if (!me) throw new ProblemException('unauthorized');
    const [candidates, tenant] = await Promise.all([
      db.appUser.findMany({
        where: { tenantId: target, email: iEquals(me.email), status: 'ACTIVE' },
      }),
      db.tenant.findFirst({
        where: { id: target, mode: 'live', status: { in: [...LOGIN_TENANT_STATUSES] } },
        select: { id: true },
      }),
    ]);
    const user = candidates.find((u) => sameIdentity(u.email, me.email));
    if (!user || !tenant) throw new ProblemException('not_found');
    // P1-ST3-T09 บริษัทปลายทางเลยวันใช้งานได้ถึง → 403 (ก่อนตรวจรหัส/2FA — สมาชิกยืนยันตัวแล้วใน session นี้)
    await this.auth.assertServiceActive(tenant.id);

    const client = { ip: req.ip ?? 'unknown', userAgent: req.header('user-agent') ?? undefined };
    const email = me.email.trim().toLowerCase();
    // อีเมลถูกล็อกจากใส่รหัส/2FA ผิด → ไม่ออก code ระหว่างล็อก (เหมือน login)
    const locked = await lockSeconds(db, email, null, Date.now());
    if (locked > 0)
      throw new ProblemException('account_locked', undefined, undefined, { retryAfter: locked });
    // รหัสผ่านของบริษัทปลายทางต่างจากที่ผู้ใช้พิสูจน์แล้วใน session นี้ → ต้องเข้าสู่ระบบด้วยรหัสของบริษัทนั้น
    if (!user.passwordHash || user.passwordHash !== me.passwordHash)
      throw new ProblemException('switch_password_required');
    const need = await this.mfa.requirement(user);
    if (need === 'enroll') throw new ProblemException('switch_login_required');
    const trusted = req.cookies?.[TRUSTED_COOKIE] as string | undefined;
    // ผล 2FA บันทึกเป็นประวัติเข้าระบบโดยขั้น 2FA เอง (mfa_ok / otp_failed) — ไม่เขียนแถว "ผ่านรหัสผ่าน" (จะไปหักตัวนับครั้งผิด)
    if (need !== 'none' && !(need === 'verify' && (await this.mfa.isTrusted(trusted, user)))) {
      return {
        kind: 'mfa',
        mfaToken: await this.mfa.createChallenge(user, need, body.codeChallenge, {
          switchedFromUserId: me.id,
        }),
        purpose: need,
        expiresIn: MFA_CHALLENGE_TTL_MS / 1000,
      };
    }
    const code = await this.auth.issueAuthCode(user, body.codeChallenge, {
      switchedFromUserId: me.id,
    });
    await recordAttempt(db, email, client, {
      success: true,
      reason: 'tenant_switch',
      tenantId: user.tenantId,
      userId: user.id,
    });
    await db.auditLog.create({
      data: {
        tenantId: user.tenantId,
        actorId: user.id,
        action: 'auth.tenant_switched',
        entityType: 'user',
        entityId: user.id,
        ip: client.ip,
        requestId: ctx.requestId ?? null,
      },
    });
    return { kind: 'code', code, expiresIn: CODE_TTL_MS / 1000 };
  }
}
