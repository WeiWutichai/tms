import { Body, Controller, Get, HttpCode, Post, Query, Res } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { DriverApp } from '../../common/decorators';
import { PROBLEMS, type ProblemCode } from '../../common/problem';
import { ApiProblems } from '../../common/problem.dto';
import { requestContext } from '../../common/request-context';
import { DbService } from '../../db/db.service';
import { lockDriverFiles } from './driver-files';
import {
  DriverDvirReportDto,
  DriverDvirResultDto,
  DriverDvirTemplateDto,
  DriverDvirTemplateQuery,
  DriverExpenseItemDto,
  DriverExpenseResultDto,
  DriverExpensesDto,
  DriverExpensesQuery,
  DriverIssueItemDto,
  DriverIssueResultDto,
} from './driver-ops.dto';
import { DriverOpsService } from './driver-ops.service';
import { toDriverProblem } from './driver-session';

const P = (code: ProblemCode, extra: Record<string, unknown> = {}) => ({
  type: `https://docs.tms.example/problems/${code}`,
  title: PROBLEMS[code].th,
  status: PROBLEMS[code].status,
  code,
  requestId: 'b6a1c2d3-…',
  ...extra,
});
const D401 = {
  status: 401,
  description: 'token หมดอายุ / เครื่องถูกเพิกถอน / คนขับถูกปิดใช้งาน',
  examples: { unauthorized: P('unauthorized') },
};
const D403 = {
  status: 403,
  description:
    'ไม่ใช่ token แอปคนขับ · บริษัทไม่ได้เปิดแอปคนขับ / ระงับ / หมดวันใช้งาน / อ่านอย่างเดียว',
  examples: {
    driver_app_not_enabled: P('driver_app_not_enabled'),
    driver_tenant_unavailable: P('driver_tenant_unavailable'),
  },
};
const D404 = {
  status: 404,
  description: 'เที่ยว/จุด/รถ ไม่ใช่ของคนขับคนนี้ (หรือบริษัทอื่น)',
  examples: { not_found: P('not_found') },
};
const D422 = (field: string, code: string) => ({
  status: 422,
  description: 'ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง',
  examples: {
    validation_failed: P('validation_failed', { errors: [{ field, code, message: '…' }] }),
  },
});

/**
 * lane mops — endpoint แยกของแอปคนขับตาม docs/01 §5.5 (`/driver/issues`, `/driver/expenses`, `/driver/dvir`) — scope `driver` เท่านั้น
 * แอปส่งผ่านคิว (`POST /v1/driver/events` `issues[]`/`expenses[]`/`dvirReports[]`) เป็นหลัก · route นี้ = ส่งทันที 1 รายการ (ผลเดียวกัน)
 * · ส่งซ้ำด้วย `clientEventId` เดิม = 200 + ผลเดิม · ไม่ติด `@AllowReadOnlyTenant()` (ตาราง 1.6: read_only รับเฉพาะปิดงาน + POD)
 */
@ApiTags('driver')
@ApiBearerAuth()
@Controller('driver')
export class DriverOpsController {
  constructor(
    private readonly ops: DriverOpsService,
    private readonly db: DbService,
  ) {}

  private async locked<T>(fn: () => Promise<T>): Promise<T> {
    try {
      // ทีละรายการกับการอัปโหลดไฟล์ของคนขับคนนี้ (เหมือน batch)
      await lockDriverFiles(
        this.db.tx,
        requestContext.require().tenantId!,
        requestContext.require().driver!.id,
      );
      return await fn();
    } catch (e) {
      throw toDriverProblem(e);
    }
  }

  @Post('issues')
  @HttpCode(201)
  @DriverApp()
  @ApiOperation({
    summary:
      'แจ้งปัญหา (M6) — รถเสีย → ใบสั่งซ่อม · อุบัติเหตุ → เคส · ล่าช้า → event DELAY · แจ้งผู้จัดรถ',
    description:
      'body = รายการหนึ่งของ `issues[]` · BREAKDOWN/ACCIDENT ต้องมีรูป ≥ 1 (`photo_required`) · รูปอ้างด้วย clientDocumentId ได้ (อัปโหลดตามมา — ผูกให้อัตโนมัติ) · ' +
      'รถเสีย = ใบสั่งซ่อม REPORTED origin DRIVER_REPORT (แจ้งผู้จ่ายงาน/ผู้อนุมัติ) · อุบัติเหตุ = เคส OPEN source DRIVER_APP · ' +
      'ล่าช้า = stop_event DELAY ที่จุด (เที่ยวที่ยังวิ่ง) · ไม่มีรถบริษัท = เก็บเรื่องอย่างเดียว',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiCreatedResponse({ type: DriverIssueResultDto })
  @ApiOkResponse({ type: DriverIssueResultDto, description: 'ส่งซ้ำ (clientEventId เดิม)' })
  @ApiProblems(D401, D403, D404, D422('photoDocumentIds', 'photo_required'))
  async issue(
    @Body() body: DriverIssueItemDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DriverIssueResultDto> {
    const r = await this.locked(() => this.ops.applyIssue(body));
    if (!r.created) res.status(200);
    return r.extra;
  }

  @Get('expenses')
  @DriverApp()
  @ApiOperation({
    summary: 'เงินเบิกคงเหลือ + เงินเบิกที่ได้รับ + ค่าใช้จ่ายที่บันทึก (M8)',
    description:
      'คงเหลือ = ได้รับ − ใช้ไป (อนุมัติ + รอตรวจ) − คืนแล้ว ของเงินเบิกที่ยังเปิดอยู่ (เบิกแล้ว/รอเคลียร์/รออนุมัติ) · ' +
      'ค่าใช้จ่าย = รายการที่ตนบันทึกจากแอปในเดือน `month` (เวลาไทย) พร้อมสถานะตรวจ + เหตุผลเมื่อปฏิเสธ · เงินเป็น string ทศนิยม 2 ตำแหน่ง',
  })
  @ApiOkResponse({ type: DriverExpensesDto })
  @ApiProblems(D401, D403, D422('month', 'matches'))
  expenses(@Query() q: DriverExpensesQuery): Promise<DriverExpensesDto> {
    return this.ops.expenses(q.month);
  }

  @Post('expenses')
  @HttpCode(201)
  @DriverApp()
  @ApiOperation({
    summary:
      'บันทึกค่าใช้จ่าย/น้ำมัน (M15) → บันทึกน้ำมัน "รอตรวจ" (source DRIVER_APP) + ผูกเงินเบิกที่เปิดอยู่',
    description:
      'body = รายการหนึ่งของ `expenses[]` · ใบเสร็จบังคับ (อ้างด้วย clientDocumentId ได้ — ผูกเมื่ออัปโหลดเสร็จ) · ' +
      'น้ำมัน: ลิตร + เลขไมล์บังคับ · ลิตร ≤ ความจุถัง × 1.05 (`liters_exceed_tank`) · |ลิตร × ราคา/ลิตร − ยอด| ≤ 1.00 (`amount_mismatch`)',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiCreatedResponse({ type: DriverExpenseResultDto })
  @ApiOkResponse({ type: DriverExpenseResultDto, description: 'ส่งซ้ำ (clientEventId เดิม)' })
  @ApiProblems(D401, D403, D422('liters', 'liters_exceed_tank'))
  async expense(
    @Body() body: DriverExpenseItemDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DriverExpenseResultDto> {
    const r = await this.locked(() => this.ops.applyExpense(body));
    if (!r.created) res.status(200);
    return { id: r.serverId, ...r.extra };
  }

  @Get('dvir/template')
  @DriverApp()
  @ApiOperation({
    summary: 'checklist ตรวจรถก่อนออกของรถ (M7) + ต้องตรวจวันนี้ไหม + เลขไมล์ล่าสุด',
    description:
      'ไม่ส่ง `vehicleId` = รถของวันนี้ (เที่ยวแรกของวันที่ตนเป็นคนขับหลัก → รถประจำ) · รถต้องเป็นรถประจำหรือรถของเที่ยวตัวเอง (อื่น = 404) · ' +
      'รถร่วม = 422 `subcontract_vehicle`',
  })
  @ApiOkResponse({ type: DriverDvirTemplateDto })
  @ApiProblems(D401, D403, D404, D422('vehicleId', 'subcontract_vehicle'))
  dvirTemplate(@Query() q: DriverDvirTemplateQuery): Promise<DriverDvirTemplateDto> {
    return this.ops.dvirTemplate(q.vehicleId);
  }

  @Post('dvir')
  @HttpCode(201)
  @DriverApp()
  @ApiOperation({
    summary: 'ส่งผลตรวจรถก่อนออก (M7)',
    description:
      'body = รายการหนึ่งของ `dvirReports[]` · ครบทุกข้อ · ไม่ผ่าน = หมายเหตุ + รูป ≥ 1 (อ้างด้วย clientDocumentId ได้) · ' +
      'ข้อวิกฤตไม่ผ่าน → ผล FAIL + ใบสั่งซ่อมอัตโนมัติ — **ไม่บล็อก** ออกรถได้ด้วยเหตุผล (`overrideReason` หรือ `dvirOverrides[]` ภายหลัง — DR-04)',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiCreatedResponse({ type: DriverDvirResultDto })
  @ApiOkResponse({ type: DriverDvirResultDto, description: 'ส่งซ้ำ (clientEventId เดิม)' })
  @ApiProblems(D401, D403, D404, D422('items', 'incomplete'))
  async dvir(
    @Body() body: DriverDvirReportDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DriverDvirResultDto> {
    const r = await this.locked(() => this.ops.applyDvir(body));
    if (!r.created) res.status(200);
    return r.extra;
  }
}
