import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { scopeAllows } from '@tms/domain';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Matches, Max, Min } from 'class-validator';
import { RequireScope } from '../common/decorators';
import { tryDecodeId } from '../common/ids';
import { ProblemException } from '../common/problem';
import { requestContext } from '../common/request-context';
import { DbService } from '../db/db.service';
import { AUDIT_ID_KIND as KIND, decodeAuditCursor, toAuditPage } from './audit-page';

/** entity ฝั่งบัญชีที่ role Accounting อ่าน audit ได้ (A3 "อ่านของบัญชี") — stage การเงินเพิ่มชนิดของตัวเอง */
export const ACCOUNTING_ENTITIES = [
  'company',
  'branch',
  'document_series',
  'invoice',
  'billing_note',
  'receipt',
  'credit_note',
  'debit_note',
  'settlement',
  'wht_certificate',
  // P2D-ST5-T04 เงินเบิกคนขับ (AP คนขับ — docs/04 F7)
  'advance',
];

export class AuditQuery {
  @ApiPropertyOptional({ example: 'company' })
  @IsOptional()
  @Matches(/^[a-z_]{1,40}$/)
  entityType?: string;

  @ApiPropertyOptional({ example: 'cmp_…', description: 'id ของ entity (ใช้คู่กับ entityType)' })
  @IsOptional()
  @IsString()
  entityId?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 200, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @ApiPropertyOptional({ description: 'ค่า nextCursor จากหน้าก่อน' })
  @IsOptional()
  @IsString()
  cursor?: string;
}

export class AuditActorDto {
  @ApiProperty() id!: string;
  @ApiProperty({ nullable: true, type: String }) name!: string | null;
}
export class AuditEntryDto {
  @ApiProperty({ example: 'aud_…' }) id!: string;
  @ApiProperty({ format: 'date-time' }) at!: string;
  @ApiProperty({ type: AuditActorDto, nullable: true }) actor!: AuditActorDto | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'ทีมผู้ให้บริการที่เข้าใช้งานแทน (impersonate — claim act) · null = ผู้ใช้ทำเอง',
  })
  actAs!: string | null;
  @ApiProperty({ example: 'company.updated' }) action!: string;
  @ApiProperty() entityType!: string;
  @ApiProperty({ nullable: true, type: String }) entityId!: string | null;
  @ApiProperty({
    nullable: true,
    type: 'object',
    additionalProperties: true,
    description: 'ค่าก่อนแก้ (เฉพาะ field ที่เปลี่ยน)',
  })
  before!: unknown;
  @ApiProperty({ nullable: true, type: 'object', additionalProperties: true }) after!: unknown;
  @ApiProperty({ nullable: true, type: String }) reason!: string | null;
  @ApiProperty({ nullable: true, type: String }) ip!: string | null;
  @ApiProperty({ nullable: true, type: String }) requestId!: string | null;
}
export class AuditPageDto {
  @ApiProperty({ type: [AuditEntryDto] }) data!: AuditEntryDto[];
  @ApiProperty({ nullable: true, type: String }) nextCursor!: string | null;
  @ApiProperty() hasMore!: boolean;
}

/** Audit log (ST1-T22; docs/04 A7) — อ่านอย่างเดียว ใหม่สุดก่อน; ไม่มี API แก้/ลบ (PLT-126) */
@ApiTags('audit')
@ApiBearerAuth()
@Controller('audit-logs')
export class AuditController {
  constructor(private readonly db: DbService) {}

  @Get()
  @RequireScope('audit:read', 'audit.accounting:read')
  @ApiOkResponse({ type: AuditPageDto })
  async list(@Query() q: AuditQuery): Promise<AuditPageDto> {
    const scopes = requestContext.require().scopes ?? [];
    const accountingOnly = !scopeAllows(scopes, 'audit:read');
    if (accountingOnly && q.entityType && !ACCOUNTING_ENTITIES.includes(q.entityType))
      throw new ProblemException('permission_denied', undefined, undefined, {
        module: 'audit',
        action: 'read',
        required: ['audit:read'],
      });
    const limit = q.limit ?? 50;
    let entityId: string | undefined;
    if (q.entityId) {
      const kind = q.entityType ? KIND[q.entityType] : undefined;
      entityId = (kind ? tryDecodeId(kind, q.entityId) : q.entityId) ?? '__none__';
    }
    const and: object[] = [];
    if (q.entityType) and.push({ entityType: q.entityType });
    else if (accountingOnly) and.push({ entityType: { in: ACCOUNTING_ENTITIES } });
    if (entityId) and.push({ entityId });
    // เรียงด้วย seq (ลำดับเขียน) — at ของแถวใน transaction เดียวเท่ากันจึงใช้แบ่งหน้าไม่ได้ (review 10 พ.ย. 2569 ข้อ 6)
    if (q.cursor) and.push({ seq: { lt: decodeAuditCursor(q.cursor) } });
    const rows = await this.db.tx.auditLog.findMany({
      where: and.length ? { AND: and } : {},
      orderBy: { seq: 'desc' },
      take: limit + 1,
    });
    return toAuditPage(this.db.tx, rows, limit);
  }
}
