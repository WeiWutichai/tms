import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { scopeAllows } from '@tms/domain';
import type { Request, Response } from 'express';
import { AuditPageDto } from '../../audit/audit.controller';
import { RequireScope, TenantResource } from '../../common/decorators';
import { expectedVersion, setEtag } from '../../common/etag';
import { decodeIdOr404, tryDecodeId, type IdKind } from '../../common/ids';
import { ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { ApiProblems } from '../../common/problem.dto';
import { DbService } from '../../db/db.service';
import { entityHistory, HistoryQuery } from '../master/history';
import { T403, T409, T412, T422 } from '../trips/trip-problems';
import {
  ApproveIncidentClaimDto,
  CloseIncidentDto,
  CreateIncidentDto,
  FileIncidentClaimDto,
  IncidentDto,
  IncidentListQuery,
  IncidentPageDto,
  IncidentSummaryDto,
  PayIncidentClaimDto,
  RejectIncidentClaimDto,
  SummarizeIncidentDto,
} from './incident.dto';
import { IncidentsService } from './incidents.service';

const I404 = {
  status: 404,
  description: 'ไม่พบเคสอุบัติเหตุ (รวมของบริษัทอื่น)',
  examples: { not_found: { code: 'not_found', status: 404 } },
};
const IF_MATCH = {
  name: 'If-Match',
  required: false,
  description: 'ETag (version) — ไม่ตรง → 412',
};
const W = 'incidents:write';
const BAD = [T403(W), I404, T409('invalid_state_transition'), T412, T422] as const;

/** id สาธารณะ → uuid ภายใน (ไม่พบ/ผิดรูป = 422 ที่ช่องนั้น) */
function ref(kind: IdKind, field: string, v: string | null | undefined): string | null {
  if (!v) return null;
  const id = tryDecodeId(kind, v);
  if (!id)
    throw new ProblemException('validation_failed', undefined, [
      { field, code: 'not_found', message: `${field} not found` },
    ]);
  return id;
}

/**
 * อุบัติเหตุ / เคลม (P2D-ST5-T02; docs/01 §3.8 `incident`, docs/04 B2 ส่วน 8, spec/06 FLT-K · plan/14 DR-23)
 * อ่าน `incidents:read` · แจ้งเหตุ/เคลม/สรุปผล/ปิดเคส `incidents:write`
 * แจ้งอุบัติเหตุจากแอปคนขับ (`POST /v1/driver/issues` category ACCIDENT — P2D-ST5-T03) ใช้ `IncidentsService.report` ตัวเดียวกัน
 */
@ApiTags('incidents')
@ApiBearerAuth()
@Controller('incidents')
export class IncidentsController {
  constructor(
    private readonly svc: IncidentsService,
    private readonly db: DbService,
  ) {}

  private async send(res: Response, id: string): Promise<IncidentDto> {
    const [dto] = await this.svc.toDtos([await this.svc.get(id)]);
    setEtag(res, dto!.version);
    return dto!;
  }

  @Get()
  @RequireScope('incidents:read')
  @ApiOkResponse({
    type: IncidentPageDto,
    description: 'เกิดเหตุล่าสุดก่อน — กรองขั้น/สถานะ/ที่มา/รถ/เลขเคส/ทะเบียน/คนขับ',
  })
  list(@Query() q: IncidentListQuery): Promise<IncidentPageDto> {
    return this.svc.list(q);
  }

  /** ประกาศก่อน `:id` */
  @Get('summary')
  @RequireScope('incidents:read')
  @ApiOkResponse({ type: IncidentSummaryDto })
  summary(): Promise<IncidentSummaryDto> {
    return this.svc.summary();
  }

  @Post()
  @RequireScope(W)
  @ApiOperation({
    summary:
      'แจ้งอุบัติเหตุ (สถานะ OPEN = แจ้งเหตุ) — ที่มา WEB หรือ WORK_ORDER (เมื่อส่ง workOrderId)',
    description:
      'รูปที่เกิดเหตุอย่างน้อย 1 รูป · เลขเคสออกตอนสร้าง · คู่กรณี 1 ราย (docs `third_party`) · เวลาเกิดเหตุต้องไม่อยู่ในอนาคต',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiProblems(T403(W), T422)
  @ApiCreatedResponse({ type: IncidentDto })
  async create(
    @Body() body: CreateIncidentDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<IncidentDto> {
    // ผูกใบสั่งซ่อม = แก้ใบสั่งซ่อมด้วย → ต้องมีสิทธิ์ใบสั่งซ่อม
    if (body.workOrderId) this.requireWoWrite();
    const docs = (field: string, ids: string[] | undefined) =>
      (ids ?? []).map((d) => ref('document', field, d)!);
    const { row } = await this.svc.report({
      vehicleId: ref('vehicle', 'vehicleId', body.vehicleId)!,
      source: 'WEB',
      driverId: ref('driver', 'driverId', body.driverId),
      tripId: ref('trip', 'tripId', body.tripId),
      occurredAt: new Date(body.occurredAt),
      locationText: body.locationText,
      lat: body.lat ?? null,
      lng: body.lng ?? null,
      incidentType: body.incidentType,
      severity: body.severity ?? null,
      description: body.description,
      photoDocumentIds: docs('photoDocumentIds', body.photoDocumentIds),
      policeReportNo: body.policeReportNo ?? null,
      policeStation: body.policeStation ?? null,
      policeReportDocumentId: ref(
        'document',
        'policeReportDocumentId',
        body.policeReportDocumentId,
      ),
      thirdParty: body.thirdParty ?? null,
      claimDocumentIds: docs('claimDocumentIds', body.claimDocumentIds),
      estimatedDamage: body.estimatedDamage ?? null,
      workOrderId: ref('workOrder', 'workOrderId', body.workOrderId),
    });
    return this.send(res, row.id);
  }

  @Get(':id')
  @TenantResource('incident')
  @RequireScope('incidents:read')
  @ApiProblems(I404)
  @ApiOkResponse({ type: IncidentDto })
  get(@Param('id') id: string, @Res({ passthrough: true }) res: Response): Promise<IncidentDto> {
    return this.send(res, decodeIdOr404('incident', id));
  }

  /** บันทึกระบบของเคส (audit ใหม่สุดก่อน) */
  @Get(':id/history')
  @TenantResource('incident')
  @RequireScope('incidents:read')
  @ApiProblems(I404)
  @ApiOkResponse({ type: AuditPageDto })
  async history(@Param('id') id: string, @Query() q: HistoryQuery): Promise<AuditPageDto> {
    const i = await this.svc.get(decodeIdOr404('incident', id));
    return (await entityHistory(this.db.tx, 'incident', i.id, q)) as AuditPageDto;
  }

  @Post(':id/file-claim')
  @HttpCode(200)
  @TenantResource('incident')
  @RequireScope(W)
  @ApiOperation({
    summary: 'ยื่นเคลม (เคส OPEN → CLAIMING · เคลม NONE → FILED) — เคลมเดียวต่อเคส (docs)',
    description: 'เลขกรมธรรม์บังคับเมื่อไม่ใช่ประกันคู่กรณี · เอกสารแนบอย่างน้อย 1 ไฟล์',
  })
  @ApiHeader(IF_MATCH)
  @ApiProblems(...BAD)
  @ApiOkResponse({ type: IncidentDto })
  async fileClaim(
    @Param('id') id: string,
    @Body() body: FileIncidentClaimDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<IncidentDto> {
    const i = await this.svc.fileClaim(decodeIdOr404('incident', id), body, expectedVersion(req));
    return this.send(res, i.id);
  }

  @Post(':id/claim-review')
  @HttpCode(200)
  @TenantResource('incident')
  @RequireScope(W)
  @ApiOperation({ summary: 'ประกันกำลังพิจารณา / ขอเอกสารเพิ่ม (เคลม FILED → UNDER_REVIEW)' })
  @ApiHeader(IF_MATCH)
  @ApiProblems(T403(W), I404, T409('invalid_state_transition'), T412)
  @ApiOkResponse({ type: IncidentDto })
  async reviewClaim(
    @Param('id') id: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<IncidentDto> {
    const i = await this.svc.reviewClaim(decodeIdOr404('incident', id), expectedVersion(req));
    return this.send(res, i.id);
  }

  @Post(':id/claim-approve')
  @HttpCode(200)
  @TenantResource('incident')
  @RequireScope(W)
  @ApiOperation({
    summary: 'ประกันอนุมัติ (เคลม FILED / UNDER_REVIEW → APPROVED) — ยอดอนุมัติ ≤ ยอดเรียกร้อง',
  })
  @ApiHeader(IF_MATCH)
  @ApiProblems(...BAD)
  @ApiOkResponse({ type: IncidentDto })
  async approveClaim(
    @Param('id') id: string,
    @Body() body: ApproveIncidentClaimDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<IncidentDto> {
    const i = await this.svc.approveClaim(
      decodeIdOr404('incident', id),
      body,
      expectedVersion(req),
    );
    return this.send(res, i.id);
  }

  @Post(':id/claim-reject')
  @HttpCode(200)
  @TenantResource('incident')
  @RequireScope(W)
  @ApiOperation({
    summary: 'ประกันปฏิเสธ (เคลม FILED / UNDER_REVIEW → REJECTED) — เหตุผล ≥ 5 ตัวอักษร',
  })
  @ApiHeader(IF_MATCH)
  @ApiProblems(...BAD)
  @ApiOkResponse({ type: IncidentDto })
  async rejectClaim(
    @Param('id') id: string,
    @Body() body: RejectIncidentClaimDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<IncidentDto> {
    const i = await this.svc.rejectClaim(
      decodeIdOr404('incident', id),
      body.reason,
      expectedVersion(req),
    );
    return this.send(res, i.id);
  }

  @Post(':id/claim-pay')
  @HttpCode(200)
  @TenantResource('incident')
  @RequireScope(W)
  @ApiOperation({ summary: 'รับเงินเคลมแล้ว (เคลม APPROVED → PAID)' })
  @ApiHeader(IF_MATCH)
  @ApiProblems(...BAD)
  @ApiOkResponse({ type: IncidentDto })
  async payClaim(
    @Param('id') id: string,
    @Body() body: PayIncidentClaimDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<IncidentDto> {
    const i = await this.svc.payClaim(decodeIdOr404('incident', id), body, expectedVersion(req));
    return this.send(res, i.id);
  }

  @Post(':id/summarize')
  @HttpCode(200)
  @TenantResource('incident')
  @RequireScope(W)
  @ApiOperation({
    summary: 'บันทึกสรุปผล — ฝ่ายผิด · ส่วนที่เราจ่ายเอง · ผูก/เปิดใบสั่งซ่อม (สถานะเคสไม่เปลี่ยน)',
    description:
      'เปิดใบสั่งซ่อมใหม่ต้องมีสิทธิ์ `work-orders:write` และเป็นรถบริษัท (รถร่วม → 422 `subcontract_vehicle`)',
  })
  @ApiHeader(IF_MATCH)
  @ApiProblems(...BAD)
  @ApiOkResponse({ type: IncidentDto })
  async summarize(
    @Param('id') id: string,
    @Body() body: SummarizeIncidentDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<IncidentDto> {
    if (body.openWorkOrder || body.workOrderId) this.requireWoWrite();
    const i = await this.svc.summarize(decodeIdOr404('incident', id), body, expectedVersion(req));
    return this.send(res, i.id);
  }

  @Post(':id/close')
  @HttpCode(200)
  @TenantResource('incident')
  @RequireScope(W)
  @ApiOperation({
    summary:
      'ปิดเคส (→ CLOSED · แก้ไม่ได้อีก) — ส่วนที่เราจ่ายเอง + ค่าเสียหายส่วนแรกลงต้นทุนรถ (vehicle_cost INCIDENT)',
    description:
      'ต้องระบุฝ่ายผิด · เคลมไม่ค้าง (409 `claim_pending`) · ใบสั่งซ่อมที่ผูกจบแล้ว (409 `work_order_open`) — spec/06 FLT-206',
  })
  @ApiHeader(IF_MATCH)
  @ApiProblems(...BAD)
  @ApiOkResponse({ type: IncidentDto })
  async close(
    @Param('id') id: string,
    @Body() body: CloseIncidentDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<IncidentDto> {
    if (body.openWorkOrder || body.workOrderId) this.requireWoWrite();
    const i = await this.svc.close(decodeIdOr404('incident', id), body, expectedVersion(req));
    return this.send(res, i.id);
  }

  /** เปิด/ผูกใบสั่งซ่อมจากเคส = สิทธิ์ใบสั่งซ่อมด้วย (403 permission_denied แบบเดียวกับ guard — spec/01 PLT-132) */
  private requireWoWrite() {
    if (!scopeAllows(requestContext.require().scopes ?? [], 'work-orders:write'))
      throw new ProblemException('permission_denied', undefined, undefined, {
        module: 'work-orders',
        action: 'write',
        required: ['work-orders:write'],
      });
  }
}
