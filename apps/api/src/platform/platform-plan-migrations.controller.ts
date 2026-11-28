import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { PlanMigration } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsDateString,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { PRICING_PREVIEW_TTL_SECONDS, signPricingPreviewToken } from '../auth/tokens';
import { PlatformAuth } from '../common/decorators';
import { decodeIdOr404, encodeId } from '../common/ids';
import { ProblemException } from '../common/problem';
import { requestContext } from '../common/request-context';
import { PrismaService } from '../db/prisma.service';
import { PlanMigrationService } from './plan-migration.service';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class SchedulePlanMigrationDto {
  @ApiPropertyOptional({
    type: [String],
    example: ['plv_…'],
    description:
      'เวอร์ชันต้นทาง (แพ็กเกจเดียวกัน เลขต่ำกว่า) — ไม่ส่ง = ทุกเวอร์ชันก่อนหน้าที่มีลูกค้า',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  fromVersionIds?: string[];
  @ApiPropertyOptional({
    format: 'date-time',
    description:
      'วันมีผล (ไม่ส่ง = ทันที) — ขึ้นราคาต้อง ≥ ตอนนี้ + `planMigration.noticeDays` วัน (PLT-109) ไม่งั้น 422 `plan_migration_notice_too_short`',
  })
  @IsOptional()
  @IsDateString()
  effectiveFrom?: string;
  @ApiPropertyOptional({ description: 'ข้อความแจ้งลูกค้า (ใส่ในอีเมล)', maxLength: 500 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  message?: string;
  @ApiProperty({ example: 'ย้ายลูกค้าเดิมตามราคาใหม่ที่ประกาศ', minLength: 10 })
  @Transform(trim)
  @IsString()
  @MinLength(10)
  @MaxLength(500)
  reason!: string;
}

export class CancelPlanMigrationDto {
  @ApiProperty({ example: 'ลูกค้าขอเลื่อนการปรับราคา', minLength: 10 })
  @Transform(trim)
  @IsString()
  @MinLength(10)
  @MaxLength(500)
  reason!: string;
}

export class PlanMigrationDto {
  @ApiProperty({ example: 'pmg_…' }) id!: string;
  @ApiProperty({ example: 'std' }) planCode!: string;
  @ApiProperty({ example: 'plv_…' }) fromVersionId!: string;
  @ApiProperty({ example: 1 }) fromVersion!: number;
  @ApiProperty({ example: 'plv_…' }) toVersionId!: string;
  @ApiProperty({ example: 2 }) toVersion!: number;
  @ApiProperty({ format: 'date-time' }) effectiveFrom!: string;
  @ApiProperty({ format: 'date-time', description: 'วันที่ส่งอีเมลแจ้งลูกค้า' })
  notifiedAt!: string;
  @ApiProperty({ description: 'ราคาเพิ่มสำหรับลูกค้าอย่างน้อย 1 กรณี (ต้องแจ้งล่วงหน้า)' })
  priceIncrease!: boolean;
  @ApiProperty({ example: 30, description: 'planMigration.noticeDays ณ ตอนตั้ง' })
  noticeDays!: number;
  @ApiProperty({ nullable: true, type: String }) message!: string | null;
  @ApiProperty() reason!: string;
  @ApiProperty({ description: 'จำนวนบริษัทที่ได้รับแจ้ง' }) tenants!: number;
  @ApiProperty({ enum: ['scheduled', 'executed', 'cancelled'] }) status!: string;
  @ApiProperty({ nullable: true, type: Number, description: 'ย้ายจริงกี่ราย (หลังมีผล)' })
  movedCount!: number | null;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) executedAt!: string | null;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) cancelledAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) cancelReason!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class PricingPreviewDto {
  @ApiProperty({
    description: 'ส่งเป็น `?preview=` ของ GET /v1/public/plans (หน้า /pricing?preview=…)',
  })
  token!: string;
  @ApiProperty({ example: 1800 }) expiresIn!: number;
  @ApiProperty({ example: '/pricing?preview=…', description: 'path หน้าราคาที่เปิดในแท็บใหม่' })
  path!: string;
}

/**
 * Console แพ็กเกจ (P1-ST4-T03; spec/01 §10.4) — ย้ายลูกค้าเดิม (PLT-060/109) + token ดูตัวอย่างหน้าราคาจากร่าง (PLT-108)
 * ดู: ทีมทุกบทบาท · ตั้ง/ยกเลิกการย้าย: owner (SUPER_ADMIN — spec/01 §10.4 "แก้: owner") พร้อมเหตุผล + platform_audit_log
 */
@ApiTags('platform-console')
@ApiBearerAuth()
@Controller('platform')
export class PlatformPlanMigrationsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly migrations: PlanMigrationService,
  ) {}

  /** token ดูตัวอย่างหน้าราคา (อ่านร่าง) — เปิดในแท็บใหม่ได้โดยไม่ต้องส่ง token Console (อยู่ในหน่วยความจำของแท็บเดิม) */
  @Post('pricing-preview')
  @HttpCode(200)
  @PlatformAuth()
  @ApiOkResponse({ type: PricingPreviewDto })
  async preview(): Promise<PricingPreviewDto> {
    const me = requestContext.get()!.platformUser!.id;
    const u = await this.prisma.platform.platformUser.findUniqueOrThrow({
      where: { id: me },
      select: { tokenVersion: true },
    });
    const token = await signPricingPreviewToken(me, u.tokenVersion);
    return {
      token,
      expiresIn: PRICING_PREVIEW_TTL_SECONDS,
      path: `/pricing?preview=${encodeURIComponent(token)}`,
    };
  }

  @Get('plan-migrations')
  @PlatformAuth()
  @ApiOkResponse({ type: [PlanMigrationDto], description: 'ใหม่ → เก่า' })
  async list(): Promise<PlanMigrationDto[]> {
    const rows = await this.prisma.platform.planMigration.findMany({
      orderBy: { createdAt: 'desc' },
      take: 500,
    });
    return this.toDtos(rows);
  }

  /**
   * ย้ายลูกค้าเดิมไปเวอร์ชันนี้ (ต้อง published) — ส่งอีเมลแจ้ง owner ทุกบริษัทที่จะย้าย
   * ขึ้นราคา: วันมีผล ≥ ตอนนี้ + planMigration.noticeDays → ไม่งั้น 422 · ไม่ขึ้นราคา: ทันทีได้
   * ไม่มีลูกค้าบนเวอร์ชันก่อนหน้า (และไม่ระบุต้นทาง) → [] · มีการย้ายรอมีผลของต้นทางเดียวกันอยู่ → 409
   */
  @Post('plan-versions/:id/migrations')
  @PlatformAuth('SUPER_ADMIN')
  @ApiCreatedResponse({ type: [PlanMigrationDto] })
  @ApiUnprocessableEntityResponse({
    description:
      '`plan_migration_notice_too_short` (ขึ้นราคา แจ้งล่วงหน้าไม่พอ) · `validation_failed`',
  })
  async schedule(
    @Param('id') id: string,
    @Body() body: SchedulePlanMigrationDto,
  ): Promise<PlanMigrationDto[]> {
    const toVersionId = decodeIdOr404('planVersion', id);
    const fromVersionIds = body.fromVersionIds?.map((f) => {
      try {
        return decodeIdOr404('planVersion', f);
      } catch {
        throw new ProblemException('validation_failed', undefined, [
          { field: 'fromVersionIds', code: 'invalid_from_version', message: f },
        ]);
      }
    });
    const rows = await this.migrations.schedule({
      toVersionId,
      fromVersionIds,
      effectiveFrom: body.effectiveFrom ? new Date(body.effectiveFrom) : undefined,
      message: body.message,
      reason: body.reason,
    });
    return this.toDtos(rows);
  }

  @Post('plan-migrations/:id/cancel')
  @HttpCode(200)
  @PlatformAuth('SUPER_ADMIN')
  @ApiOkResponse({ type: PlanMigrationDto })
  async cancel(
    @Param('id') id: string,
    @Body() body: CancelPlanMigrationDto,
  ): Promise<PlanMigrationDto> {
    const row = await this.migrations.cancel(decodeIdOr404('planMigration', id), body.reason);
    return (await this.toDtos([row]))[0]!;
  }

  private async toDtos(rows: PlanMigration[]): Promise<PlanMigrationDto[]> {
    const ids = [...new Set(rows.flatMap((r) => [r.fromPlanVersionId, r.toPlanVersionId]))];
    const versions = await this.prisma.platform.planVersion.findMany({
      where: { id: { in: ids } },
      select: { id: true, version: true },
    });
    const ver = new Map(versions.map((v) => [v.id, v.version]));
    return rows.map((r) => ({
      id: encodeId('planMigration', r.id),
      planCode: r.planCode,
      fromVersionId: encodeId('planVersion', r.fromPlanVersionId),
      fromVersion: ver.get(r.fromPlanVersionId) ?? 0,
      toVersionId: encodeId('planVersion', r.toPlanVersionId),
      toVersion: ver.get(r.toPlanVersionId) ?? 0,
      effectiveFrom: r.effectiveFrom.toISOString(),
      notifiedAt: r.notifiedAt.toISOString(),
      priceIncrease: r.priceIncrease,
      noticeDays: r.noticeDays,
      message: r.message,
      reason: r.reason,
      tenants: r.tenantIds.length,
      status: r.status,
      movedCount: r.movedCount,
      executedAt: r.executedAt?.toISOString() ?? null,
      cancelledAt: r.cancelledAt?.toISOString() ?? null,
      cancelReason: r.cancelReason,
      createdAt: r.createdAt.toISOString(),
    }));
  }
}
