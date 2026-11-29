import { Clock } from '../../common/clock';
import { serviceExpiredNow } from '../tenants/service-until';
import { Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { encodeId } from '../../common/ids';
import { iEquals } from '../../common/ilike';
import { ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { PrismaService } from '../../db/prisma.service';
import { sameIdentity } from '../../auth/identity';
import { ipKey, RateLimitService, slidingWindow } from '../../http/rate-limit/rate-limit.service';
import { SignupSessionDto } from '../signup/signup.dto';
import { SignupService, signupEnabled } from '../signup/signup.service';
import {
  LOGIN_TENANT_STATUSES,
  TENANT_STATUS_DOC,
  TENANT_STATUS_ENUM_DOC,
} from '../tenants/tenant-status';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class MeMembershipDto {
  @ApiProperty({ example: 'ten_…' }) id!: string;
  @ApiProperty({ example: 'บริษัท ศรีไทยขนส่ง จำกัด' }) name!: string;
  @ApiProperty({
    nullable: true,
    type: String,
    example: 'สำนักงานใหญ่',
    description: 'สาขาที่ออกเอกสารเป็นค่าเริ่มต้นของนิติบุคคลแรก (null = ยังไม่ตั้ง)',
  })
  branchLabel!: string | null;
  @ApiProperty({ enum: TENANT_STATUS_ENUM_DOC, description: TENANT_STATUS_DOC }) status!: string;
  @ApiProperty({ example: 'std' }) planCode!: string;
  @ApiProperty({ example: 'Growth' }) planName!: string;
  @ApiProperty({ description: 'บริษัทของ token ที่เรียกอยู่' }) current!: boolean;
}

export class MeMembershipListDto {
  @ApiProperty({
    type: [MeMembershipDto],
    description: 'เรียงตามใช้ล่าสุด (PLT-033) — บริษัทปัจจุบันอยู่ในรายการเสมอ',
  })
  data!: MeMembershipDto[];
}

export class MeCompanySignupDto {
  @ApiProperty({
    description:
      'token ทำต่อของการสมัคร — ส่งใน header `X-Signup-Token` ของ `/v1/public/signup/session*` (ขั้น 2–3) · แสดงครั้งเดียว',
  })
  token!: string;
  @ApiProperty({ type: SignupSessionDto }) session!: SignupSessionDto;
}

/**
 * P1-ST2-T07 บริษัทที่ผู้ใช้เป็นสมาชิก + สร้างบริษัทใหม่ (spec/01 §3 "เมนูสลับบริษัทที่หัว sidebar", PLT-033, PLT-035; docs/04 A2)
 *
 * สมาชิก = แถว app_user อีเมลเดียวกัน (ไม่สนตัวพิมพ์) สถานะ ACTIVE ในบริษัทจริง (ไม่ใช่ sandbox) ที่ login ได้ — อีเมลเดียว = ตัวตนเดียวข้ามบริษัท
 * ค้นข้ามบริษัทจึงใช้ client platform เฉพาะคอลัมน์ที่จำเป็น (ชื่อบริษัท/สาขา/สถานะ/แพ็กเกจ) — ไม่คืนข้อมูลอื่นของบริษัทนั้น
 * credential ที่ไม่ใช่ผู้ใช้ (API key / เข้าใช้งานแทน) เห็นเฉพาะบริษัทปัจจุบัน
 */
@ApiTags('platform')
@ApiBearerAuth()
@Controller('me/tenants')
export class MeTenantsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly signup: SignupService,
    private readonly limiter: RateLimitService,
    private readonly clock: Clock,
  ) {}

  @Get()
  @ApiOperation({ summary: 'บริษัทที่ผู้ใช้เป็นสมาชิก (เมนูสลับบริษัท)' })
  @ApiOkResponse({ type: MeMembershipListDto })
  async list(): Promise<MeMembershipListDto> {
    const ctx = requestContext.require();
    // sandbox: ผู้ใช้อยู่ที่บริษัทจริง (live) แต่ "ปัจจุบัน" = sandbox → บริษัทจริงในรายการไม่ใช่ current (กดกลับได้)
    const live = ctx.sandbox?.liveTenantId ?? ctx.tenantId!;
    const current = ctx.tenantId!;
    const human = ['user', 'dev'].includes(ctx.principalType ?? '') && UUID.test(ctx.actorId ?? '');
    const me = human
      ? await this.prisma.platform.appUser.findFirst({
          where: { id: ctx.actorId!, tenantId: live, status: 'ACTIVE' },
          select: { email: true },
        })
      : null;
    const users = me
      ? (
          await this.prisma.platform.appUser.findMany({
            where: { email: iEquals(me.email), status: 'ACTIVE' },
            select: { tenantId: true, lastLoginAt: true, email: true },
          })
        ).filter((u) => sameIdentity(u.email, me.email))
      : [];
    const ids = [...new Set([live, ...users.map((u) => u.tenantId)])];
    const tenants = await this.prisma.platform.tenant.findMany({
      where: {
        id: { in: ids },
        OR: [{ id: live }, { mode: 'live', status: { in: [...LOGIN_TENANT_STATUSES] } }],
      },
      select: {
        id: true,
        name: true,
        status: true,
        planCode: true,
        plan: { select: { nameTh: true } },
      },
    });
    // P1-ST3-T09 review ข้อ 10: บริษัทที่หมดวันใช้งานได้ถึงไม่อยู่ในเมนูสลับบริษัท (สลับไปก็ได้ 403)
    const now = this.clock.now();
    const shown: typeof tenants = [];
    for (const t of tenants)
      if (
        t.id === current ||
        t.id === live ||
        !(await serviceExpiredNow(this.prisma.platform, t.id, now))
      )
        shown.push(t);
    tenants.splice(0, tenants.length, ...shown);
    const branches = await this.prisma.platform.branch.findMany({
      where: { tenantId: { in: tenants.map((t) => t.id) }, isDefaultIssuer: true },
      orderBy: { createdAt: 'asc' },
      select: { tenantId: true, branchLabel: true },
    });
    const used = (id: string) => users.find((u) => u.tenantId === id)?.lastLoginAt?.getTime() ?? 0;
    const data = tenants
      .map((t) => ({
        id: encodeId('tenant', t.id),
        name: t.name,
        branchLabel: branches.find((b) => b.tenantId === t.id)?.branchLabel ?? null,
        status: t.status.toLowerCase(),
        planCode: t.planCode,
        planName: t.plan.nameTh,
        current: t.id === current,
        _used: used(t.id),
      }))
      .sort((a, b) => b._used - a._used || a.name.localeCompare(b.name, 'th'))
      .map(({ _used, ...x }) => x);
    return { data };
  }

  /**
   * "สร้างบริษัทใหม่" (ต้นแบบ v4 เมนูบริษัท → หน้าสมัคร) — ผู้ใช้เดิมข้ามขั้น 1 (บัญชี/อีเมลยืนยันแล้ว) ไปขั้น 2–3 ของหน้าสมัคร
   * บริษัทใหม่สร้างผู้ใช้ owner อีเมลเดียวกัน (รหัสผ่านเดียวกับบัญชีเดิม) → สลับไปมาได้จากเมนูบริษัท
   */
  @Post('signup')
  @HttpCode(201)
  @ApiOperation({ summary: 'เริ่มสร้างบริษัทใหม่ด้วยบัญชีเดิม (ข้ามขั้น 1 ของการสมัคร)' })
  @ApiCreatedResponse({ type: MeCompanySignupDto })
  @ApiForbiddenResponse({
    description: 'forbidden — ไม่ใช่ session ของผู้ใช้ (API key / เข้าใช้งานแทน)',
  })
  @ApiNotFoundResponse({ description: 'not_found — ปิดการสมัครอยู่ (`SIGNUP_ENABLED`)' })
  @ApiTooManyRequestsResponse({ description: 'rate_limited — 5/ชม./ผู้ใช้, 20/ชม./IP' })
  async startSignup(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<MeCompanySignupDto> {
    const ctx = requestContext.require();
    if (!signupEnabled()) throw new ProblemException('not_found');
    if (!['user', 'dev'].includes(ctx.principalType ?? '') || !UUID.test(ctx.actorId ?? ''))
      throw new ProblemException('forbidden');
    // เพดาน 5/ชม./ผู้ใช้ + 20/ชม./IP (แต่ละครั้งสร้างแถว signup_session)
    await this.limiter.assert(
      [
        slidingWindow(`mts:u:${ctx.actorId}`, 5, 3_600_000, 'user'),
        slidingWindow(`mts:ip:${ipKey(req.ip)}`, 20, 3_600_000, 'ip'),
      ],
      res,
    );
    res.setHeader('Cache-Control', 'no-store');
    return this.signup.startFromAccount(ctx.actorId!, ctx.sandbox?.liveTenantId ?? ctx.tenantId!, {
      ip: req.ip,
    }) as Promise<MeCompanySignupDto>;
  }
}
