import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import type { PrismaClient } from '@prisma/client';
import { IsString, Matches, MaxLength } from 'class-validator';
import type { Request } from 'express';
import { decodeIdOr404 } from '../common/ids';
import { iEquals } from '../common/ilike';
import { ProblemException } from '../common/problem';
import { requestContext } from '../common/request-context';
import { PrismaService } from '../db/prisma.service';
import { LOGIN_TENANT_STATUSES } from '../modules/tenants/tenant-status';
import { AuthService, CODE_TTL_MS } from './auth.service';
import { TRUSTED_COOKIE } from './mfa.controller';
import { MFA_CHALLENGE_TTL_MS, MfaService } from './mfa.service';
import { recordAttempt } from './throttle';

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
 * - อีเมลเดียว = ตัวตนเดียวข้ามบริษัท (แบบเดียวกับลืมรหัสผ่าน/รับคำเชิญ — PLT-035) → ไม่ถามรหัสผ่านซ้ำ
 * - ใช้ได้เฉพาะ session ของผู้ใช้เอง (ไม่ใช่ API key / เข้าใช้งานแทน) · บริษัทปลายทางต้องมีผู้ใช้อีเมลนี้สถานะ ACTIVE และเป็นบริษัทจริง (ไม่ใช่ sandbox)
 *   ไม่พบ/ไม่ใช่สมาชิก = 404 (ไม่บอกว่าบริษัทมีอยู่)
 * - 2FA ของบริษัทปลายทาง (ตั้งไว้แล้ว / role บังคับ / องค์กรบังคับ) → ต้องผ่านก่อนได้ code (อุปกรณ์ที่จำไว้ข้ามได้ — เหมือน login)
 * - บันทึกประวัติเข้าระบบของบริษัทปลายทาง reason `tenant_switch` (ไม่เปิดเผยชื่อบริษัทต้นทางให้บริษัทปลายทาง)
 */
@ApiTags('auth')
@ApiBearerAuth()
@Controller('auth')
export class TenantSwitchController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly mfa: MfaService,
  ) {}

  @Post('switch-tenant')
  @HttpCode(200)
  @ApiOperation({
    summary: 'สลับบริษัท — ออก authorization code ของบริษัทปลายทาง (token ต่อ tenant)',
  })
  @ApiOkResponse({ type: SwitchTenantResultDto })
  @ApiNotFoundResponse({ description: 'not_found — ไม่ได้เป็นสมาชิกบริษัทนั้น' })
  @ApiForbiddenResponse({
    description: 'forbidden — ไม่ใช่ session ของผู้ใช้ (API key / เข้าใช้งานแทน)',
  })
  async switchTenant(
    @Body() body: SwitchTenantDto,
    @Req() req: Request,
  ): Promise<SwitchTenantResultDto> {
    const ctx = requestContext.require();
    if (!['user', 'dev'].includes(ctx.principalType ?? '') || !UUID.test(ctx.actorId ?? ''))
      throw new ProblemException('forbidden');
    const target = decodeIdOr404('tenant', body.tenantId);
    const db = this.prisma.platform as unknown as PrismaClient;
    const liveTid = ctx.sandbox?.liveTenantId ?? ctx.tenantId!;
    const me = await db.appUser.findFirst({
      where: { id: ctx.actorId!, tenantId: liveTid, status: 'ACTIVE' },
    });
    if (!me) throw new ProblemException('unauthorized');
    const [user, tenant] = await Promise.all([
      db.appUser.findFirst({
        where: { tenantId: target, email: iEquals(me.email), status: 'ACTIVE' },
      }),
      db.tenant.findFirst({
        where: { id: target, mode: 'live', status: { in: [...LOGIN_TENANT_STATUSES] } },
        select: { id: true },
      }),
    ]);
    if (!user || !tenant) throw new ProblemException('not_found');

    const client = { ip: req.ip ?? 'unknown', userAgent: req.header('user-agent') ?? undefined };
    const email = me.email.trim().toLowerCase();
    const need = await this.mfa.requirement(user);
    const trusted = req.cookies?.[TRUSTED_COOKIE] as string | undefined;
    // ผล 2FA บันทึกเป็นประวัติเข้าระบบโดยขั้น 2FA เอง (mfa_ok / otp_failed) — ไม่เขียนแถว "ผ่านรหัสผ่าน" (จะไปหักตัวนับครั้งผิด)
    if (need !== 'none' && !(need === 'verify' && (await this.mfa.isTrusted(trusted, user)))) {
      return {
        kind: 'mfa',
        mfaToken: await this.mfa.createChallenge(user, need, body.codeChallenge),
        purpose: need,
        expiresIn: MFA_CHALLENGE_TTL_MS / 1000,
      };
    }
    const code = await this.auth.issueAuthCode(user, body.codeChallenge);
    await recordAttempt(db, email, client, {
      success: true,
      reason: 'tenant_switch',
      tenantId: user.tenantId,
      userId: user.id,
    });
    return { kind: 'code', code, expiresIn: CODE_TTL_MS / 1000 };
  }
}
