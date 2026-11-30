import { randomUUID } from 'node:crypto';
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
import { decodeIdOr404, tryDecodeId, type IdKind } from '../../common/ids';
import { ProblemException } from '../../common/problem';
import { ApiProblems } from '../../common/problem.dto';
import { DbService } from '../../db/db.service';
import { entityHistory, HistoryQuery } from '../master/history';
import { T403, T409, T412, T422 } from '../trips/trip-problems';
import {
  CreateDvirReportDto,
  DvirDailyDto,
  DvirDailyQuery,
  DvirListQuery,
  DvirPageDto,
  DvirReportDto,
  DvirTemplateDto,
  DvirTemplateQuery,
  OpenDvirWorkOrderDto,
  OverrideDvirReportDto,
} from './dvir.dto';
import { DvirService } from './dvir.service';

const D404 = {
  status: 404,
  description: 'ไม่พบใบตรวจรถ (รวมของบริษัทอื่น)',
  examples: { not_found: { code: 'not_found', status: 404 } },
};
const IF_MATCH = {
  name: 'If-Match',
  required: false,
  description: 'ETag (version) — ไม่ตรง → 412',
};
/**
 * สิทธิ์: ใช้สิทธิ์ใบสั่งซ่อม (อ่าน = `work-orders:read` · บันทึกแทนคนขับ/เปิดใบสั่งซ่อม/อนุญาตออกรถ = `work-orders:write`)
 * [DECISION — lead 1 ธ.ค. 2569, ย้อนได้ spec/12 §3] — docs/04 A3 ไม่มีแถว DVIR; ผู้ที่ดู/แจ้งซ่อมได้คือผู้ดูแลรถ/ผู้จ่ายงาน
 */
const R = 'work-orders:read';
const W = 'work-orders:write';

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
 * ตรวจรถก่อนออก — DVIR (P2D-ST7-T01; docs/01 §3.9 + §5.5, docs/04 E2 M7 + B2 ส่วน 9) — หน้าเว็บ "ผลตรวจรถก่อนออก" (ต้นแบบ v4 `dvr`)
 * แอปคนขับส่งผลผ่าน `POST /v1/driver/dvir` / `dvirReports[]` ของ `POST /v1/driver/events` (งานแอปคนขับ) ด้วย `DvirService.submit` ตัวเดียวกัน
 */
@ApiTags('dvir')
@ApiBearerAuth()
@Controller('dvir-reports')
export class DvirController {
  constructor(
    private readonly svc: DvirService,
    private readonly db: DbService,
  ) {}

  private async send(res: Response, id: string): Promise<DvirReportDto> {
    const [dto] = await this.svc.toDtos([await this.svc.get(id)]);
    setEtag(res, dto!.version);
    return dto!;
  }

  @Get()
  @RequireScope(R)
  @ApiOkResponse({ type: DvirPageDto, description: 'ตรวจล่าสุดก่อน — กรองรถ/คนขับ/ผล/ช่วงวันที่' })
  list(@Query() q: DvirListQuery): Promise<DvirPageDto> {
    return this.svc.list(q);
  }

  /** ประกาศก่อน `:id` */
  @Get('daily')
  @RequireScope(R)
  @ApiOperation({
    summary: 'ผลตรวจประจำวัน — 1 แถวต่อรถบริษัท (ใบ PRE_TRIP ล่าสุดของวัน หรือยังไม่ตรวจ) + ตัวนับ',
  })
  @ApiOkResponse({ type: DvirDailyDto })
  daily(@Query() q: DvirDailyQuery): Promise<DvirDailyDto> {
    return this.svc.daily(q.date);
  }

  @Get('template')
  @RequireScope(R)
  @ApiOperation({
    summary:
      'checklist ของรถ (ตามประเภทรถ → ค่าตั้งบริษัท → ชุดระบบ 10 ข้อ) + templateVersion + requiredToday',
  })
  @ApiProblems(T422)
  @ApiOkResponse({ type: DvirTemplateDto })
  template(@Query() q: DvirTemplateQuery): Promise<DvirTemplateDto> {
    return this.svc.template(
      ref('vehicle', 'vehicleId', q.vehicleId)!,
      ref('driver', 'driverId', q.driverId),
    );
  }

  @Post()
  @RequireScope(W)
  @ApiOperation({
    summary: 'บันทึกผลตรวจแทนคนขับ (ช่องทาง WEB — รถที่คนขับไม่มีแอป)',
    description:
      'ส่งครบทุกข้อของ checklist · ไม่ผ่าน = หมายเหตุ + รูป ≥ 1 · เลขไมล์ผิดลำดับเวลา = เก็บพร้อมธง `odometerFlag` (ไม่ลงประวัติเลขไมล์) · ' +
      'ข้อวิกฤตไม่ผ่าน → ใบสั่งซ่อม REPORTED อัตโนมัติ (ไม่บล็อกการออกรถ) · `clientEventId` ซ้ำ = ใบเดิม (200)',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiProblems(T403(W), T422)
  @ApiCreatedResponse({ type: DvirReportDto })
  async create(
    @Body() body: CreateDvirReportDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DvirReportDto> {
    const { row, created } = await this.svc.submit({
      clientEventId: body.clientEventId ?? randomUUID(),
      vehicleId: ref('vehicle', 'vehicleId', body.vehicleId)!,
      driverId: ref('driver', 'driverId', body.driverId)!,
      tripId: ref('trip', 'tripId', body.tripId),
      inspectionType: body.inspectionType ?? 'PRE_TRIP',
      ...(body.inspectedAt ? { inspectedAt: new Date(body.inspectedAt) } : {}),
      odometerKm: body.odometerKm,
      lat: body.lat ?? null,
      lng: body.lng ?? null,
      items: body.items.map((it, i) => ({
        itemCode: it.itemCode,
        status: it.status,
        note: it.note ?? null,
        photoDocumentIds: (it.photoDocumentIds ?? []).map((d) =>
          ref('document', `items[${i}].photoDocumentIds`, d)!,
        ),
      })),
      signatureDocumentId: ref('document', 'signatureDocumentId', body.signatureDocumentId),
      overrideReason: body.overrideReason ?? null,
      via: 'WEB',
    });
    if (!created) res.status(200);
    return this.send(res, row.id);
  }

  @Get(':id')
  @TenantResource('dvirReport')
  @RequireScope(R)
  @ApiProblems(D404)
  @ApiOkResponse({ type: DvirReportDto })
  get(@Param('id') id: string, @Res({ passthrough: true }) res: Response): Promise<DvirReportDto> {
    return this.send(res, decodeIdOr404('dvirReport', id));
  }

  /** บันทึกระบบของใบ (audit ใหม่สุดก่อน) */
  @Get(':id/history')
  @TenantResource('dvirReport')
  @RequireScope(R)
  @ApiProblems(D404)
  @ApiOkResponse({ type: AuditPageDto })
  async history(@Param('id') id: string, @Query() q: HistoryQuery): Promise<AuditPageDto> {
    const r = await this.svc.get(decodeIdOr404('dvirReport', id));
    return (await entityHistory(this.db.tx, 'dvir_report', r.id, q)) as AuditPageDto;
  }

  @Post(':id/work-order')
  @HttpCode(200)
  @TenantResource('dvirReport')
  @RequireScope(W)
  @ApiOperation({
    summary:
      'เปิดใบสั่งซ่อมจากข้อบกพร่อง (ใบที่มีข้อไม่ผ่านและยังไม่มีใบสั่งซ่อม) — origin DVIR สถานะ REPORTED',
  })
  @ApiHeader(IF_MATCH)
  @ApiProblems(T403(W), D404, T409('invalid_state_transition'), T412, T422)
  @ApiOkResponse({ type: DvirReportDto })
  async openWorkOrder(
    @Param('id') id: string,
    @Body() body: OpenDvirWorkOrderDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DvirReportDto> {
    const r = await this.svc.openWorkOrderFor(
      decodeIdOr404('dvirReport', id),
      body.note ?? null,
      expectedVersion(req),
    );
    return this.send(res, r.id);
  }

  @Post(':id/override')
  @HttpCode(200)
  @TenantResource('dvirReport')
  @RequireScope(W)
  @ApiOperation({
    summary:
      'อนุญาตออกรถทั้งที่ผลตรวจไม่ผ่าน (FAIL) — เหตุผลบังคับ + audit · ครั้งเดียวต่อใบ (docs/04 E2 M7 "ไม่บล็อก")',
  })
  @ApiHeader(IF_MATCH)
  @ApiProblems(T403(W), D404, T409('invalid_state_transition'), T412, T422)
  @ApiOkResponse({ type: DvirReportDto })
  async override(
    @Param('id') id: string,
    @Body() body: OverrideDvirReportDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DvirReportDto> {
    const r = await this.svc.override(
      decodeIdOr404('dvirReport', id),
      body.reason,
      expectedVersion(req),
    );
    return this.send(res, r.id);
  }
}
