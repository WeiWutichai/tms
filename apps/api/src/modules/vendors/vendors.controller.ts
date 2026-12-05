import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { AuditPageDto } from '../../audit/audit.controller';
import { RequireScope, TenantResource } from '../../common/decorators';
import { expectedVersion, setEtag } from '../../common/etag';
import { decodeIdOr404 } from '../../common/ids';
import { DbService } from '../../db/db.service';
import { entityHistory, HistoryQuery } from '../master/history';
import { MasterOptionalReasonDto, MasterReasonDto } from '../master/master-kit';
import {
  CreateVendorDto,
  UpdateVendorDto,
  VendorDto,
  VendorListQuery,
  VendorPageDto,
  VendorSummaryDto,
} from './vendor.dto';
import { VendorsService } from './vendors.service';

const IF_MATCH = { name: 'If-Match', required: false, description: 'ETag จาก GET — ไม่ตรง → 412' };

/**
 * ผู้ขาย / อู่ซ่อม (PLAN §11.1 · spec/02 §7 · docs/01 §3.8 `vendor`) — อู่ ร้านยาง ร้านอะไหล่ ปั๊ม บริษัทประกัน
 * อ่าน `master:read` · สร้าง/แก้/ปิดใช้ `master:write` · ไม่มีการลบ (ปิดใช้พร้อมเหตุผลแทน)
 * ใบสั่งซ่อมอู่ภายนอกเลือกผู้ขายจากที่นี่ (`vendorId` — MD-180)
 */
@ApiTags('vendors')
@ApiBearerAuth()
@Controller('vendors')
export class VendorsController {
  constructor(
    private readonly svc: VendorsService,
    private readonly db: DbService,
  ) {}

  @Get()
  @RequireScope('master:read')
  @ApiOkResponse({
    type: VendorPageDto,
    description: 'เรียงตามรหัส · รวมที่ปิดใช้ (กรองด้วย status)',
  })
  list(@Query() q: VendorListQuery) {
    return this.svc.list(q);
  }

  /** ประกาศก่อน `:id` */
  @Get('summary')
  @RequireScope('master:read')
  @ApiOkResponse({ type: VendorSummaryDto })
  summary(): Promise<VendorSummaryDto> {
    return this.svc.summary();
  }

  @Post()
  @RequireScope('master:write')
  @ApiOperation({
    summary: 'เพิ่มผู้ขาย / อู่ซ่อม',
    description:
      'ชื่อห้ามซ้ำ (ไม่สนตัวพิมพ์ → 409 `duplicate`) · เลขผู้เสียภาษี + สาขา ห้ามซ้ำ · รหัสไม่ส่ง = VEN-0001',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiCreatedResponse({ type: VendorDto })
  async create(
    @Body() body: CreateVendorDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<VendorDto> {
    const v = await this.svc.create(body);
    setEtag(res, v.version);
    return this.svc.dto(v);
  }

  @Get(':id')
  @TenantResource('vendor')
  @RequireScope('master:read')
  @ApiOkResponse({ type: VendorDto })
  async get(
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<VendorDto> {
    const v = await this.svc.get(decodeIdOr404('vendor', id));
    setEtag(res, v.version);
    return this.svc.dto(v);
  }

  @Get(':id/history')
  @TenantResource('vendor')
  @RequireScope('master:read')
  @ApiOkResponse({ type: AuditPageDto, description: 'ประวัติการแก้จาก audit log ใหม่สุดก่อน' })
  async history(@Param('id') id: string, @Query() q: HistoryQuery): Promise<AuditPageDto> {
    const v = await this.svc.get(decodeIdOr404('vendor', id));
    return entityHistory(this.db.tx, 'vendor', v.id, q);
  }

  @Patch(':id')
  @TenantResource('vendor')
  @RequireScope('master:write')
  @ApiHeader(IF_MATCH)
  @ApiOkResponse({ type: VendorDto })
  async update(
    @Param('id') id: string,
    @Body() body: UpdateVendorDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<VendorDto> {
    const v = await this.svc.update(decodeIdOr404('vendor', id), body, expectedVersion(req));
    setEtag(res, v.version);
    return this.svc.dto(v);
  }

  /** ปิดใช้ (เหตุผล ≥ 10) — เลือกในใบสั่งซ่อมใหม่ไม่ได้ · ใบเดิมไม่เปลี่ยน */
  @Post(':id/deactivate')
  @HttpCode(200)
  @TenantResource('vendor')
  @RequireScope('master:write')
  @ApiHeader(IF_MATCH)
  @ApiOkResponse({ type: VendorDto })
  async deactivate(
    @Param('id') id: string,
    @Body() body: MasterReasonDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<VendorDto> {
    const v = await this.svc.changeStatus(
      decodeIdOr404('vendor', id),
      'deactivate',
      body.reason,
      expectedVersion(req),
    );
    setEtag(res, v.version);
    return this.svc.dto(v);
  }

  @Post(':id/activate')
  @HttpCode(200)
  @TenantResource('vendor')
  @RequireScope('master:write')
  @ApiHeader(IF_MATCH)
  @ApiOkResponse({ type: VendorDto })
  async activate(
    @Param('id') id: string,
    @Body() body: MasterOptionalReasonDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<VendorDto> {
    const v = await this.svc.changeStatus(
      decodeIdOr404('vendor', id),
      'activate',
      body.reason,
      expectedVersion(req),
    );
    setEtag(res, v.version);
    return this.svc.dto(v);
  }
}
