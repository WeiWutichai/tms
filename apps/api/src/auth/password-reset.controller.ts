import { Body, Controller, HttpCode, Injectable, Post, Req, Res } from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiNoContentResponse,
  ApiProperty,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import type { AppUser, Prisma } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsEmail, IsNotEmpty, IsString, MaxLength } from 'class-validator';
import type { Request, Response } from 'express';
import { ProblemException } from '../common/problem';
import { requestContext } from '../common/request-context';
import { PrismaService } from '../db/prisma.service';
import { EmailService } from '../modules/email/email.service';
import { Public } from '../common/decorators';
import { hashPassword } from './password';
import { PasswordPolicy } from './password-policy';
import { isLockTimeout } from './auth-tx';
import { isLocalEnv, newOpaqueToken, sha256 } from './tokens';
import { sameIdentity } from './identity';
import { iEquals } from '../common/ilike';
import { LOGIN_TENANT_STATUSES } from '../modules/tenants/tenant-status';

/** PLT-032: ลิงก์อายุ 30 นาที ใช้ครั้งเดียว */
export const RESET_TTL_MS = 30 * 60 * 1000;
/** ขอได้ 3 ครั้ง/15 นาทีต่ออีเมล และ 10 ครั้ง/15 นาทีต่อ IP (นับทุกคำขอ ไม่ว่าอีเมลมีในระบบหรือไม่ — ไม่เผยข้อมูล) */
export const RESET_WINDOW_MS = 15 * 60 * 1000;
export const RESET_MAX_PER_EMAIL = 3;
export const RESET_MAX_PER_IP = 10;

const lower = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

export class ForgotPasswordDto {
  @ApiProperty({ example: 'name@company.co.th' })
  @Transform(lower)
  @IsEmail()
  @MaxLength(320)
  email!: string;
}

export class ResetPasswordDto {
  @ApiProperty({ description: 'token จากลิงก์ในอีเมล' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  token!: string;

  @ApiProperty({
    format: 'password',
    description: '≥ 12 ตัว, ไม่อยู่ในรายการรหัสที่รั่ว, ไม่ซ้ำ 5 ครั้งล่าสุด (ST1-T02)',
  })
  @IsString()
  @MaxLength(1024)
  newPassword!: string;
}

/** ฐาน URL ของเว็บสำหรับลิงก์ในอีเมล — ห้ามเอาจาก Host header (ผู้โจมตีปลอม host ให้ลิงก์ชี้ไปเว็บตัวเองได้) */
export function webBaseUrl(env = process.env): string {
  const base = env.PUBLIC_WEB_BASE_URL ?? (isLocalEnv() ? 'http://localhost:4420' : undefined);
  if (!base) throw new Error('PUBLIC_WEB_BASE_URL is required outside development/test');
  return base.replace(/\/+$/, '');
}

@Injectable()
export class PasswordResetService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailService,
    private readonly policy: PasswordPolicy,
  ) {
    // ตรวจตอนเริ่มระบบ — ถ้าไปพังตอนมีผู้ใช้จริงเท่านั้น จะกลายเป็นช่องบอกว่าอีเมลมีในระบบ (500 vs 202)
    this.base = webBaseUrl();
  }
  private readonly base: string;

  /** ผู้ใช้ที่ส่งลิงก์ให้ได้: ACTIVE ในบริษัทที่ login ได้ (อีเมลเดียว = ตัวตนเดียวข้ามบริษัท — spec/01 §3) */
  private async usersOf(
    email: string,
    db: Pick<Prisma.TransactionClient, 'appUser' | 'tenant'> = this.prisma.platform,
  ): Promise<AppUser[]> {
    // ค้นแบบไม่สนตัวพิมพ์ แล้วยืนยันตัวตนด้วย identityEmail (NFKC — review M3)
    const users = (
      await db.appUser.findMany({ where: { email: iEquals(email), status: 'ACTIVE' } })
    ).filter((u) => sameIdentity(u.email, email));
    if (!users.length) return [];
    const ok = await db.tenant.findMany({
      where: {
        id: { in: users.map((u) => u.tenantId) },
        status: { in: [...LOGIN_TENANT_STATUSES] },
      },
      select: { id: true },
    });
    return users.filter((u) => ok.some((t) => t.id === u.tenantId));
  }

  /**
   * P1-ST2-T07 (security re-review S2): แถวที่ตั้งรหัสใหม่ — ทุกแถวของอีเมลนี้ที่มีรหัสผ่านและไม่ถูกลบ (ACTIVE/DISABLED, ทุกสถานะบริษัท)
   * พิสูจน์ด้วยกล่องอีเมลแล้ว → รหัสเก่าไม่ค้างในแถวที่ถูกปิด/บริษัทถูกระงับ (เปิดคืนภายหลังแล้วใช้รหัสเก่าไม่ได้)
   */
  private async credentialRowsOf(email: string): Promise<AppUser[]> {
    return (
      await this.prisma.platform.appUser.findMany({
        where: {
          email: iEquals(email),
          status: { in: ['ACTIVE', 'DISABLED'] },
          passwordHash: { not: null },
        },
      })
    ).filter((u) => sameIdentity(u.email, email));
  }

  /**
   * ขอลิงก์ — ตอบเหมือนกันเสมอไม่ว่ามีอีเมลหรือไม่ (A1) · สร้างแถว token + ค้นผู้ใช้ + render ทุกครั้ง (ต่างกันแค่ insert outbox ~1 ms)
   * คืนวินาทีที่ต้องรอถ้าเกินเพดาน (0 = รับคำขอ)
   */
  async forgot(email: string, ip: string): Promise<number> {
    const now = Date.now();
    const since = new Date(now - RESET_WINDOW_MS);
    // render ทุกครั้ง (งานเท่ากันไม่ว่าอีเมลมีหรือไม่)
    const { token, hash } = newOpaqueToken();
    const link = `${this.base}/reset-password#token=${token}`;
    try {
      return await this.prisma.platform.$transaction(
        async (tx) => {
          // ล็อกต่ออีเมล → IP (ลำดับเดียวกันเสมอ) — คำขอพร้อมกันนับเพดานถูก
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(4, hashtext(${email}))`;
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(5, hashtext(${ip}))`;
          const [byEmail, byIp] = await Promise.all([
            tx.passwordResetToken.findMany({
              where: { email, createdAt: { gte: since } },
              orderBy: { createdAt: 'asc' },
              select: { createdAt: true },
            }),
            tx.passwordResetToken.findMany({
              where: { ip, createdAt: { gte: since } },
              orderBy: { createdAt: 'asc' },
              select: { createdAt: true },
            }),
          ]);
          const wait = (rows: { createdAt: Date }[], max: number) =>
            rows.length >= max
              ? Math.max(
                  1,
                  Math.ceil(
                    (rows[rows.length - max]!.createdAt.getTime() + RESET_WINDOW_MS - now) / 1000,
                  ),
                )
              : 0;
          const retry = Math.max(wait(byEmail, RESET_MAX_PER_EMAIL), wait(byIp, RESET_MAX_PER_IP));
          if (retry > 0) return retry;
          await tx.passwordResetToken.create({
            data: { tokenHash: hash, email, ip, expiresAt: new Date(now + RESET_TTL_MS) },
          });
          const users = await this.usersOf(email, tx);
          const latest = [...users].sort(
            (a, b) => (b.lastLoginAt?.getTime() ?? 0) - (a.lastLoginAt?.getTime() ?? 0),
          )[0];
          const mail = {
            tenantId: null,
            to: email,
            template: 'password_reset' as const,
            locale: latest?.locale ?? 'th',
            vars: { link, minutes: RESET_TTL_MS / 60_000 },
          };
          if (latest) await this.email.enqueue(tx, mail);
          else this.email.render(mail); // งานเท่ากัน — ไม่บันทึก
          return 0;
        },
        { maxWait: 2_000, timeout: 5_000 },
      );
    } catch (e) {
      // pool เต็ม/ล็อกนาน (ยิงถี่) → 429 แทน 500 (เหมือน login)
      const code = (e as { code?: string }).code;
      // P2010 เฉพาะรอ lock เกินเวลา (55P03) — P2010 อื่นเป็นบั๊ก ไม่กลบเป็น 429
      if (code === 'P2024' || code === 'P2028' || isLockTimeout(e)) return 60;
      throw e;
    }
  }

  /** ตั้งรหัสใหม่ด้วย token — ใช้ครั้งเดียว; รหัสไม่ผ่านนโยบาย → 422 โดย token ยังใช้ต่อได้ */
  async reset(token: string, password: string, meta: { ip?: string; requestId?: string }) {
    const db = this.prisma.platform;
    const invalid = () => new ProblemException('reset_link_invalid');
    const row = await db.passwordResetToken.findUnique({ where: { tokenHash: sha256(token) } });
    if (!row || row.usedAt || row.expiresAt.getTime() <= Date.now()) throw invalid();
    // ต้องมีบัญชีที่ใช้งานได้อย่างน้อย 1 แถว (เหมือนเดิม) แต่ตั้งรหัสให้ทุกแถวที่มีรหัสของอีเมลนี้
    if (!(await this.usersOf(row.email)).length) throw invalid();
    const users = await this.credentialRowsOf(row.email);
    if (!users.length) throw invalid();
    // ตรวจนโยบายกับทุกบัญชีของอีเมลนี้ (ประวัติรหัสแยกต่อบริษัท) ก่อนใช้ token
    for (const u of users) await this.policy.validate(password, u);
    const hash = await hashPassword(password);
    await db.$transaction(async (tx) => {
      const claimed = await tx.passwordResetToken.updateMany({
        where: { id: row.id, usedAt: null, expiresAt: { gt: new Date() } },
        data: { usedAt: new Date() },
      });
      if (claimed.count !== 1) throw invalid();
      for (const u of users) await this.policy.apply(tx, u, hash, 'auth.password_reset', meta);
      // ลิงก์อื่นที่ยังไม่ใช้ของอีเมลนี้ใช้ไม่ได้อีก
      await tx.passwordResetToken.updateMany({
        where: { email: row.email, usedAt: null },
        data: { usedAt: new Date() },
      });
    });
  }
}

/** ลืมรหัสผ่าน (ST1-T03; docs/04 A1; spec/01 PLT-032) — ไม่ต้อง login */
@ApiTags('auth')
@Public()
@Controller('auth/password')
export class PasswordResetController {
  constructor(private readonly svc: PasswordResetService) {}

  @Post('forgot')
  @HttpCode(202)
  @ApiAcceptedResponse({
    description:
      'รับคำขอแล้ว — ตอบแบบเดียวกันเสมอไม่ว่าอีเมลมีในระบบหรือไม่ ถ้ามีจะได้อีเมลลิงก์อายุ 30 นาที',
  })
  @ApiTooManyRequestsResponse({ description: 'rate_limited — ขอถี่เกินไป มี header Retry-After' })
  async forgot(
    @Body() body: ForgotPasswordDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    const retry = await this.svc.forgot(body.email, req.ip ?? 'unknown');
    res.setHeader('Cache-Control', 'no-store');
    if (retry > 0)
      throw new ProblemException('rate_limited', undefined, undefined, { retryAfter: retry });
  }

  @Post('reset')
  @HttpCode(204)
  @ApiNoContentResponse({
    description: 'ตั้งรหัสใหม่แล้ว — ทุก session ของทุกบริษัทที่ใช้อีเมลนี้หลุด ต้องเข้าระบบใหม่',
  })
  @ApiBadRequestResponse({ description: 'reset_link_invalid — ลิงก์ผิด หมดอายุ หรือใช้ไปแล้ว' })
  async reset(
    @Body() body: ResetPasswordDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    const ctx = requestContext.get();
    await this.svc.reset(body.token, body.newPassword, {
      ip: req.ip ?? undefined,
      requestId: ctx?.requestId,
    });
  }
}
