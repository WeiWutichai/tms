import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res } from '@nestjs/common';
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
import { resolveRef } from '../../common/external-id';
import { decodeIdOr404, encodeId, tryDecodeId } from '../../common/ids';
import { VehiclesService } from '../vehicles/vehicles.service';
import { ProblemException } from '../../common/problem';
import { ApiProblems } from '../../common/problem.dto';
import { DbService } from '../../db/db.service';
import { entityHistory, HistoryQuery } from '../master/history';
import { T403, T409, T412, T422 } from '../trips/trip-problems';
import {
  ApproveWorkOrderDto,
  CloseWorkOrderDto,
  CreateWorkOrderDto,
  WorkOrderDto,
  WorkOrderListQuery,
  WorkOrderPageDto,
  RejectWorkOrderDto,
  VehicleWorkOrderListQuery,
  WorkOrderReasonDto,
  WorkOrderSummaryDto,
} from './work-order.dto';
import { WorkOrdersService } from './work-orders.service';

const W404 = {
  status: 404,
  description: 'ไม่พบใบสั่งซ่อม (รวมของบริษัทอื่น)',
  examples: { not_found: { code: 'not_found', status: 404 } },
};
const IF_MATCH = {
  name: 'If-Match',
  required: false,
  description: 'ETag (version) — ไม่ตรง → 412',
};

/**
 * ใบสั่งซ่อม (P2D-ST5-T01; docs/01 §3.8 + §4.6 state machine, docs/04 B2 ส่วน 4, spec/06 FLT-E)
 * อ่าน `work-orders:read` · เปิดใบ/เริ่มซ่อม/ซ่อมเสร็จ/ส่งกลับซ่อมต่อ/ปิดงาน/ยกเลิก `work-orders:write` ·
 * อนุมัติ/ไม่อนุมัติ `work-orders:approve` (ผู้แจ้งเองไม่ได้ — 403 `self_approval_forbidden`)
 * แจ้งเสียจากแอปคนขับ (`POST /v1/driver/issues` — P2D-ST5-T03) ใช้ `WorkOrdersService.report` ตัวเดียวกัน
 */
@ApiTags('work-orders')
@ApiBearerAuth()
@Controller('work-orders')
export class WorkOrdersController {
  constructor(
    private readonly svc: WorkOrdersService,
    private readonly db: DbService,
  ) {}

  private async send(res: Response, id: string): Promise<WorkOrderDto> {
    const [dto] = await this.svc.toDtos([await this.svc.get(id)]);
    setEtag(res, dto!.version);
    return dto!;
  }

  @Get()
  @RequireScope('work-orders:read')
  @ApiOkResponse({
    type: WorkOrderPageDto,
    description:
      'ใหม่สุดก่อน (วันที่แจ้ง) — กรองสถานะ/ประเภท/ที่มา/รถ/เลข WO/ทะเบียน/อาการ/อู่/การ์ดเดือนนี้',
  })
  list(@Query() q: WorkOrderListQuery): Promise<WorkOrderPageDto> {
    return this.svc.list(q);
  }

  /** ประกาศก่อน `:id` */
  @Get('summary')
  @RequireScope('work-orders:read')
  @ApiOkResponse({ type: WorkOrderSummaryDto })
  summary(): Promise<WorkOrderSummaryDto> {
    return this.svc.summary();
  }

  @Post()
  @RequireScope('work-orders:write')
  @ApiOperation({
    summary: 'เปิดใบสั่งซ่อม (สถานะ REPORTED = รออนุมัติ) — แจ้งผู้จ่ายงานและผู้อนุมัติ',
    description:
      'รถบริษัทที่ยังไม่ปลดระวางเท่านั้น (รถร่วม → 422 `subcontract_vehicle`) · เลข WO ออกตอนสร้าง · ที่มา MANUAL (หน้าเว็บ)',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiProblems(T403('work-orders:write'), T422)
  @ApiCreatedResponse({ type: WorkOrderDto })
  async create(
    @Body() body: CreateWorkOrderDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<WorkOrderDto> {
    const vehicleId = tryDecodeId('vehicle', body.vehicleId);
    if (!vehicleId)
      throw new ProblemException('validation_failed', undefined, [
        { field: 'vehicleId', code: 'not_found', message: 'vehicle not found' },
      ]);
    const photos = (body.photoDocumentIds ?? []).map((d) => tryDecodeId('document', d));
    if (photos.some((p) => !p))
      throw new ProblemException('validation_failed', undefined, [
        { field: 'photoDocumentIds', code: 'not_found', message: 'document not found' },
      ]);
    const { row } = await this.svc.report({
      vehicleId,
      origin: 'MANUAL',
      reportedVia: 'WEB',
      workType: body.workType,
      symptom: body.symptom,
      ...(body.priority ? { priority: body.priority } : {}),
      photoDocumentIds: photos as string[],
      ...(body.workshopType !== undefined ? { workshopType: body.workshopType } : {}),
      ...(body.workshopName !== undefined ? { workshopName: body.workshopName } : {}),
      ...(body.vendorId !== undefined
        ? {
            vendorId:
              body.vendorId === null
                ? null
                : (tryDecodeId('vendor', body.vendorId) ?? '00000000-0000-0000-0000-000000000000'),
          }
        : {}),
      ...(body.maintenancePlanId ? { maintenancePlanId: body.maintenancePlanId } : {}),
      ...(body.estimatedAmount !== undefined ? { estimatedAmount: body.estimatedAmount } : {}),
      ...(body.odometerKm !== undefined ? { odometerKm: body.odometerKm } : {}),
    });
    return this.send(res, row.id);
  }

  @Get(':id')
  @TenantResource('workOrder')
  @RequireScope('work-orders:read')
  @ApiProblems(W404)
  @ApiOkResponse({ type: WorkOrderDto })
  get(@Param('id') id: string, @Res({ passthrough: true }) res: Response): Promise<WorkOrderDto> {
    return this.send(res, decodeIdOr404('workOrder', id));
  }

  /** บันทึกระบบของใบ (audit ใหม่สุดก่อน) */
  @Get(':id/history')
  @TenantResource('workOrder')
  @RequireScope('work-orders:read')
  @ApiProblems(W404)
  @ApiOkResponse({ type: AuditPageDto })
  async history(@Param('id') id: string, @Query() q: HistoryQuery): Promise<AuditPageDto> {
    const w = await this.svc.get(decodeIdOr404('workOrder', id));
    return (await entityHistory(this.db.tx, 'work_order', w.id, q)) as AuditPageDto;
  }

  @Post(':id/approve')
  @HttpCode(200)
  @TenantResource('workOrder')
  @RequireScope('work-orders:approve')
  @ApiOperation({
    summary:
      'อนุมัติ (REPORTED → APPROVED) — เลือกอู่ภายใน/ภายนอก · เหตุผล ≥ 5 ตัวอักษร · ผู้แจ้งเองไม่ได้',
  })
  @ApiHeader(IF_MATCH)
  @ApiProblems(T403('work-orders:approve'), W404, T409('invalid_state_transition'), T412, T422)
  @ApiOkResponse({ type: WorkOrderDto })
  async approve(
    @Param('id') id: string,
    @Body() body: ApproveWorkOrderDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<WorkOrderDto> {
    const w = await this.svc.approve(decodeIdOr404('workOrder', id), body, expectedVersion(req));
    return this.send(res, w.id);
  }

  @Post(':id/reject')
  @HttpCode(200)
  @TenantResource('workOrder')
  @RequireScope('work-orders:approve')
  @ApiOperation({
    summary:
      'ไม่อนุมัติ (REPORTED → REJECTED · ไม่ซ่อม) — เหตุผลมาตรฐานหมวด WORK_ORDER_REJECT + รายละเอียด (รวม ≥ 10 ตัวอักษร)',
  })
  @ApiHeader(IF_MATCH)
  @ApiProblems(T403('work-orders:approve'), W404, T409('invalid_state_transition'), T412, T422)
  @ApiOkResponse({ type: WorkOrderDto })
  async reject(
    @Param('id') id: string,
    @Body() body: RejectWorkOrderDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<WorkOrderDto> {
    const w = await this.svc.reject(decodeIdOr404('workOrder', id), body, expectedVersion(req));
    return this.send(res, w.id);
  }

  @Post(':id/start')
  @HttpCode(200)
  @TenantResource('workOrder')
  @RequireScope('work-orders:write')
  @ApiOperation({
    summary: 'เริ่มซ่อม / รถเข้าอู่ (APPROVED → IN_PROGRESS) — รถเปลี่ยนเป็น "ซ่อม"',
  })
  @ApiHeader(IF_MATCH)
  @ApiProblems(T403('work-orders:write'), W404, T409('invalid_state_transition'), T412)
  @ApiOkResponse({ type: WorkOrderDto })
  async start(
    @Param('id') id: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<WorkOrderDto> {
    const w = await this.svc.start(decodeIdOr404('workOrder', id), expectedVersion(req));
    return this.send(res, w.id);
  }

  @Post(':id/complete')
  @HttpCode(200)
  @TenantResource('workOrder')
  @RequireScope('work-orders:write')
  @ApiOperation({
    summary: 'ซ่อมเสร็จ (IN_PROGRESS → DONE) — รถกลับสถานะเดิมเมื่อไม่มีใบอื่นที่ยังซ่อมอยู่',
  })
  @ApiHeader(IF_MATCH)
  @ApiProblems(T403('work-orders:write'), W404, T409('invalid_state_transition'), T412)
  @ApiOkResponse({ type: WorkOrderDto })
  async complete(
    @Param('id') id: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<WorkOrderDto> {
    const w = await this.svc.complete(decodeIdOr404('workOrder', id), expectedVersion(req));
    return this.send(res, w.id);
  }

  @Post(':id/rework')
  @HttpCode(200)
  @TenantResource('workOrder')
  @RequireScope('work-orders:write')
  @ApiOperation({
    summary: 'ตรวจรับไม่ผ่าน ส่งกลับซ่อมต่อ (DONE → IN_PROGRESS) — เหตุผล ≥ 10 ตัวอักษร',
  })
  @ApiHeader(IF_MATCH)
  @ApiProblems(T403('work-orders:write'), W404, T409('invalid_state_transition'), T412, T422)
  @ApiOkResponse({ type: WorkOrderDto })
  async rework(
    @Param('id') id: string,
    @Body() body: WorkOrderReasonDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<WorkOrderDto> {
    const w = await this.svc.rework(
      decodeIdOr404('workOrder', id),
      body.reason,
      expectedVersion(req),
    );
    return this.send(res, w.id);
  }

  @Post(':id/close')
  @HttpCode(200)
  @TenantResource('workOrder')
  @RequireScope('work-orders:write')
  @ApiOperation({
    summary:
      'ปิดงาน (DONE → CLOSED · แก้ไม่ได้อีก) — ค่าใช้จ่ายรวมลงต้นทุนรถ (vehicle_cost REPAIR)',
    description: 'อู่ภายนอกต้องมีเลขที่ + ไฟล์ใบเสร็จ/ใบแจ้งหนี้อู่ (FLT-083) · ไม่แยก VAT',
  })
  @ApiHeader(IF_MATCH)
  @ApiProblems(T403('work-orders:write'), W404, T409('invalid_state_transition'), T412, T422)
  @ApiOkResponse({ type: WorkOrderDto })
  async close(
    @Param('id') id: string,
    @Body() body: CloseWorkOrderDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<WorkOrderDto> {
    const w = await this.svc.close(decodeIdOr404('workOrder', id), body, expectedVersion(req));
    return this.send(res, w.id);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @TenantResource('workOrder')
  @RequireScope('work-orders:write')
  @ApiOperation({
    summary: 'ยกเลิก (REPORTED / APPROVED → CANCELLED · แจ้งซ้ำ/ผิดคัน) — เหตุผล ≥ 10 ตัวอักษร',
  })
  @ApiHeader(IF_MATCH)
  @ApiProblems(T403('work-orders:write'), W404, T409('invalid_state_transition'), T412, T422)
  @ApiOkResponse({ type: WorkOrderDto })
  async cancel(
    @Param('id') id: string,
    @Body() body: WorkOrderReasonDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<WorkOrderDto> {
    const w = await this.svc.cancel(
      decodeIdOr404('workOrder', id),
      body.reason,
      expectedVersion(req),
    );
    return this.send(res, w.id);
  }
}

/** docs/04 G "resource `vehicles` เพิ่ม sub-resource `/work-orders`" — รายการเดียวกับ `GET /v1/work-orders?vehicleId=` */
@ApiTags('work-orders')
@ApiBearerAuth()
@Controller('vehicles')
export class VehicleWorkOrdersController {
  constructor(
    private readonly svc: WorkOrdersService,
    private readonly vehicles: VehiclesService,
  ) {}

  @Get(':id/work-orders')
  @TenantResource('vehicle')
  @RequireScope('work-orders:read')
  @ApiProblems(W404)
  @ApiOkResponse({ type: WorkOrderPageDto, description: 'ใบสั่งซ่อมของรถคันนี้ ใหม่สุดก่อน' })
  async list(
    @Param('id') id: string,
    @Query() q: VehicleWorkOrderListQuery,
  ): Promise<WorkOrderPageDto> {
    // รับ `veh_…` และ `ext:{externalId}` เหมือน route อื่นของรถ (ST7-T08 resolveRef)
    const v = await resolveRef(
      'vehicle',
      id,
      (u) => this.vehicles.get(u),
      (e) => this.vehicles.getByExternalId(e),
    );
    return this.svc.list({ ...q, vehicleId: encodeId('vehicle', v.id) });
  }
}
