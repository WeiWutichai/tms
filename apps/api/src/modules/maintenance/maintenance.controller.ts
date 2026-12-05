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
  CreateMaintenancePlanDto,
  MaintenancePlanDto,
  MaintenancePlanListDto,
  MaintenancePlanListQuery,
  PmDueListDto,
  PmDueQuery,
  UpdateMaintenancePlanDto,
} from './maintenance.dto';
import { MaintenanceService, toPlanDto } from './maintenance.service';

const IF_MATCH = { name: 'If-Match', required: false, description: 'ETag จาก GET — ไม่ตรง → 412' };

/**
 * แผนซ่อมบำรุงตามระยะ (PM) ต่อประเภทรถ (PLAN §11.1 · docs/01 §3.8 `maintenance_plan` · docs/04 B2 ข้อ 3 · spec/06 FLT-D)
 * อ่าน `work-orders:read` · ตั้งแผน `work-orders:write` (spec "fleet (ตั้งแผน, สร้าง WO)" — ยังไม่มี role fleet)
 * ไม่มีการลบ — ปิดใช้พร้อมเหตุผล
 */
@ApiTags('maintenance')
@ApiBearerAuth()
@Controller('maintenance-plans')
export class MaintenancePlansController {
  constructor(
    private readonly svc: MaintenanceService,
    private readonly db: DbService,
  ) {}

  @Get()
  @RequireScope('work-orders:read')
  @ApiOkResponse({ type: MaintenancePlanListDto, description: 'เรียงตามลำดับในตาราง' })
  async list(@Query() q: MaintenancePlanListQuery): Promise<MaintenancePlanListDto> {
    return { data: await this.svc.listPlans(q) };
  }

  @Post()
  @RequireScope('work-orders:write')
  @ApiOperation({
    summary: 'เพิ่มงานในแผน PM',
    description:
      'อย่างน้อยหนึ่งในสอง: ทุก N กม. (500–500,000) / ทุก N วัน (7–1,825) — เงื่อนไขที่ถึงก่อน · ชื่องานห้ามซ้ำในประเภทรถเดียวกัน',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiCreatedResponse({ type: MaintenancePlanDto })
  async create(
    @Body() body: CreateMaintenancePlanDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<MaintenancePlanDto> {
    const p = await this.svc.createPlan(body);
    setEtag(res, p.version);
    return toPlanDto(p);
  }

  @Get(':id')
  @TenantResource('maintenancePlan')
  @RequireScope('work-orders:read')
  @ApiOkResponse({ type: MaintenancePlanDto })
  async get(
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<MaintenancePlanDto> {
    const p = await this.svc.getPlan(decodeIdOr404('maintenancePlan', id));
    setEtag(res, p.version);
    return toPlanDto(p);
  }

  @Get(':id/history')
  @TenantResource('maintenancePlan')
  @RequireScope('work-orders:read')
  @ApiOkResponse({ type: AuditPageDto })
  async history(@Param('id') id: string, @Query() q: HistoryQuery): Promise<AuditPageDto> {
    const p = await this.svc.getPlan(decodeIdOr404('maintenancePlan', id));
    return entityHistory(this.db.tx, 'maintenance_plan', p.id, q);
  }

  @Patch(':id')
  @TenantResource('maintenancePlan')
  @RequireScope('work-orders:write')
  @ApiOperation({
    summary: 'แก้รอบ/เตือนล่วงหน้า — กำหนดครบทุกคันคำนวณใหม่จากจุดเริ่มรอบเดิม',
  })
  @ApiHeader(IF_MATCH)
  @ApiOkResponse({ type: MaintenancePlanDto })
  async update(
    @Param('id') id: string,
    @Body() body: UpdateMaintenancePlanDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<MaintenancePlanDto> {
    const p = await this.svc.updatePlan(
      decodeIdOr404('maintenancePlan', id),
      body,
      expectedVersion(req),
    );
    setEtag(res, p.version);
    return toPlanDto(p);
  }

  @Post(':id/deactivate')
  @HttpCode(200)
  @TenantResource('maintenancePlan')
  @RequireScope('work-orders:write')
  @ApiOperation({ summary: 'ปิดใช้งานในแผน (เหตุผล ≥ 10) — ไม่แสดงในปฏิทินอีก · ประวัติคงเดิม' })
  @ApiHeader(IF_MATCH)
  @ApiOkResponse({ type: MaintenancePlanDto })
  async deactivate(
    @Param('id') id: string,
    @Body() body: MasterReasonDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<MaintenancePlanDto> {
    const p = await this.svc.changePlanStatus(
      decodeIdOr404('maintenancePlan', id),
      'deactivate',
      body.reason,
      expectedVersion(req),
    );
    setEtag(res, p.version);
    return toPlanDto(p);
  }

  @Post(':id/activate')
  @HttpCode(200)
  @TenantResource('maintenancePlan')
  @RequireScope('work-orders:write')
  @ApiHeader(IF_MATCH)
  @ApiOkResponse({ type: MaintenancePlanDto })
  async activate(
    @Param('id') id: string,
    @Body() body: MasterOptionalReasonDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<MaintenancePlanDto> {
    const p = await this.svc.changePlanStatus(
      decodeIdOr404('maintenancePlan', id),
      'activate',
      body.reason,
      expectedVersion(req),
    );
    setEtag(res, p.version);
    return toPlanDto(p);
  }
}

/**
 * กำหนดครบ PM ต่อคัน — ใช้กับปฏิทินซ่อมบำรุง/รายการครบกำหนด (docs/04 B2.2 "ปฏิทินซ่อมบำรุง")
 * เปิดใบสั่งซ่อมจากรายการ: `POST /v1/work-orders` + `maintenancePlanId` (origin PM)
 */
@ApiTags('maintenance')
@ApiBearerAuth()
@Controller('maintenance-schedules')
export class MaintenanceSchedulesController {
  constructor(private readonly svc: MaintenanceService) {}

  @Get('due')
  @RequireScope('work-orders:read')
  @ApiOperation({
    summary: 'กำหนดครบ PM ทุกคัน × ทุกงานในแผนของประเภทรถนั้น (คำนวณตอนอ่าน)',
    description:
      'จากเลขไมล์จริง + กม./วัน เฉลี่ย 30 วัน · ครบกำหนด = เข้าช่วงเตือน (กม.ปัจจุบัน ≥ ครบ − เตือนกม. หรือ วันนี้ ≥ ครบ − เตือนวัน — FLT-060) · รถร่วม/ปลดระวางไม่มี PM',
  })
  @ApiOkResponse({ type: PmDueListDto })
  due(@Query() q: PmDueQuery): Promise<PmDueListDto> {
    return this.svc.due(q);
  }
}
