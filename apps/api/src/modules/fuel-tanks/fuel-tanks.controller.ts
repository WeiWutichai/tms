import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Res,
  Req,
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
import { RequireFeature, RequireScope, TenantResource } from '../../common/decorators';
import { expectedVersion, setEtag } from '../../common/etag';
import { decodeIdOr404 } from '../../common/ids';
import { ApiProblems } from '../../common/problem.dto';
import { DbService } from '../../db/db.service';
import { entityHistory, HistoryQuery } from '../master/history';
import { T403, T409, T412, T422 } from '../trips/trip-problems';
import {
  CreateFuelTankDto,
  CreateTankDipDto,
  CreateTankDispenseDto,
  CreateTankReceiptDto,
  FuelTankDto,
  FuelTankListDto,
  FuelTankLossListDto,
  FuelTankLossQuery,
  FuelTankMovementDto,
  FuelTankMovementListQuery,
  FuelTankMovementPageDto,
  TankReasonDto,
  UpdateFuelTankDto,
} from './fuel-tank.dto';
import { FuelTanksService } from './fuel-tanks.service';

const N404 = {
  status: 404,
  description: 'ไม่พบถัง/รายการ (รวมของบริษัทอื่น)',
  examples: { not_found: { code: 'not_found', status: 404 } },
};
const F403 = {
  status: 403,
  description: 'ไม่มีสิทธิ์ หรือแพ็กเกจไม่มีฟีเจอร์ `fleetx` (ยาง อะไหล่ ถังน้ำมัน)',
  examples: { feature_not_in_plan: { code: 'feature_not_in_plan', status: 403 } },
};
const IF_MATCH = {
  name: 'If-Match',
  required: false,
  description: 'ETag (version) — ไม่ตรง → 412',
};
const IDEM = { name: 'Idempotency-Key', required: false };

/**
 * ถังน้ำมันบริษัท (P2-FLEET-T03 — spec/06 FLT-J · ต้นแบบ TMS v4 `tank`) — ฟีเจอร์แพ็กเกจ `fleetx` (ยาง อะไหล่ ถังน้ำมัน)
 * สิทธิ์ใช้ชุดเดียวกับน้ำมัน [DECISION — lead 5 ธ.ค. 2569 spec/12 §3 แถว P2-FLEET-T03 · spec เขียน `fuel_tank.*`]:
 * อ่าน `fuel-logs:read` · รับเข้า/จ่ายออก/วัดยอด `fuel-logs:write` · ตั้งค่าถัง/ปรับยอดตามวัด/ยกเลิก `fuel-logs:approve`
 */
@ApiTags('fuel-tanks')
@ApiBearerAuth()
@RequireFeature('fleetx')
@Controller()
export class FuelTanksController {
  constructor(
    private readonly svc: FuelTanksService,
    private readonly db: DbService,
  ) {}

  @Get('fuel-tanks')
  @RequireScope('fuel-logs:read')
  @ApiOperation({
    summary:
      'ถังน้ำมันบริษัท + คงเหลือตามระบบ / ต้นทุนเฉลี่ย / วัดล่าสุด / ตัวเลขเดือนนี้ / จำนวนต่อแท็บ',
  })
  @ApiProblems(F403)
  @ApiOkResponse({ type: FuelTankListDto })
  list(): Promise<FuelTankListDto> {
    return this.svc.list();
  }

  @Post('fuel-tanks')
  @RequireScope('fuel-logs:approve')
  @ApiOperation({
    summary: 'ตั้งค่าถังน้ำมัน (ชื่อ ความจุ ชนิดน้ำมัน ค่าเผื่อส่วนต่าง) + ยอดยกมา (ไม่บังคับ)',
  })
  @ApiHeader(IDEM)
  @ApiProblems(F403, T422)
  @ApiCreatedResponse({ type: FuelTankDto })
  async create(
    @Body() body: CreateFuelTankDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<FuelTankDto> {
    const out = await this.svc.create(body);
    setEtag(res, out.version);
    return out;
  }

  @Get('fuel-tanks/losses')
  @RequireScope('fuel-logs:read')
  @ApiOperation({
    summary:
      'ค่าใช้จ่ายน้ำมันสูญหาย (หรือ gain) รายเดือนต่อถัง — ส่วนต่างของการวัดที่ปรับยอดแล้ว × ต้นทุนเฉลี่ย ณ เวลาวัด (FLT-183)',
  })
  @ApiProblems(F403, T422)
  @ApiOkResponse({ type: FuelTankLossListDto })
  losses(@Query() q: FuelTankLossQuery): Promise<FuelTankLossListDto> {
    return this.svc.losses(q);
  }

  @Get('fuel-tanks/:id')
  @TenantResource('fuelTank')
  @RequireScope('fuel-logs:read')
  @ApiProblems(F403, N404)
  @ApiOkResponse({ type: FuelTankDto })
  async get(
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<FuelTankDto> {
    const out = await this.svc.get(decodeIdOr404('fuelTank', id));
    setEtag(res, out.version);
    return out;
  }

  @Patch('fuel-tanks/:id')
  @TenantResource('fuelTank')
  @RequireScope('fuel-logs:approve')
  @ApiOperation({
    summary: 'แก้ชื่อ / ความจุ / ชนิดน้ำมัน / ค่าเผื่อส่วนต่าง (มีผลกับการวัดครั้งถัดไป)',
  })
  @ApiHeader(IF_MATCH)
  @ApiProblems(F403, N404, T412, T422)
  @ApiOkResponse({ type: FuelTankDto })
  async update(
    @Param('id') id: string,
    @Body() body: UpdateFuelTankDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<FuelTankDto> {
    const out = await this.svc.update(decodeIdOr404('fuelTank', id), body, expectedVersion(req));
    setEtag(res, out.version);
    return out;
  }

  @Get('fuel-tanks/:id/movements')
  @TenantResource('fuelTank')
  @RequireScope('fuel-logs:read')
  @ApiOperation({
    summary: 'รายการเข้า-ออกถัง (ใหม่สุดก่อน) — กรองชนิด / ส่วนต่างผิดปกติ / ค้นผู้ขาย-ทะเบียน',
  })
  @ApiProblems(F403, N404, T422)
  @ApiOkResponse({ type: FuelTankMovementPageDto })
  movements(
    @Param('id') id: string,
    @Query() q: FuelTankMovementListQuery,
  ): Promise<FuelTankMovementPageDto> {
    return this.svc.movements(decodeIdOr404('fuelTank', id), q);
  }

  @Post('fuel-tanks/:id/receipts')
  @TenantResource('fuelTank')
  @RequireScope('fuel-logs:write')
  @ApiOperation({
    summary:
      'รับน้ำมันเข้าถัง — ลิตร ≤ ความจุ × 102 % − คงเหลือ · ราคาซื้อเข้าต้นทุนเฉลี่ย (moving average)',
  })
  @ApiHeader(IDEM)
  @ApiProblems(F403, N404, T422)
  @ApiCreatedResponse({ type: FuelTankMovementDto })
  async receive(
    @Param('id') id: string,
    @Body() body: CreateTankReceiptDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<FuelTankMovementDto> {
    const out = await this.svc.receive(decodeIdOr404('fuelTank', id), body);
    setEtag(res, out.version);
    return out;
  }

  @Post('fuel-tanks/:id/dispenses')
  @TenantResource('fuelTank')
  @RequireScope('fuel-logs:write')
  @ApiOperation({
    summary:
      'จ่ายน้ำมันให้รถบริษัท → บันทึกน้ำมันของรถ (source COMPANY_TANK, ต้นทุนเฉลี่ย) "รอตรวจ"',
    description:
      'ลิตร > คงเหลือ = 422 `tank_insufficient` · รถร่วม = 422 `vehicle_not_own` · มิเตอร์หัวจ่าย (ไม่บังคับ) หลัง − ก่อน ≠ ลิตร ± 0.5 = 422 · ' +
      'ไม่ต่อเนื่องกับรายการก่อน = `meterGap` (เตือน) · บันทึกก่อนการวัดล่าสุด = 422 `tank_before_last_dip`',
  })
  @ApiHeader(IDEM)
  @ApiProblems(F403, N404, T422)
  @ApiCreatedResponse({ type: FuelTankMovementDto })
  async dispense(
    @Param('id') id: string,
    @Body() body: CreateTankDispenseDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<FuelTankMovementDto> {
    const out = await this.svc.dispense(decodeIdOr404('fuelTank', id), body);
    setEtag(res, out.version);
    return out;
  }

  @Post('fuel-tanks/:id/dips')
  @TenantResource('fuelTank')
  @RequireScope('fuel-logs:write')
  @ApiOperation({
    summary:
      'บันทึกวัดยอดถัง — ส่วนต่าง = วัดได้ − ยอดตามระบบ · เกิน max(ค่าเผื่อลิตร, ค่าเผื่อ % × ลิตรที่จ่ายตั้งแต่วัดครั้งก่อน) = ผิดปกติ',
  })
  @ApiHeader(IDEM)
  @ApiProblems(F403, N404, T422)
  @ApiCreatedResponse({ type: FuelTankMovementDto })
  async dip(
    @Param('id') id: string,
    @Body() body: CreateTankDipDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<FuelTankMovementDto> {
    const out = await this.svc.dip(decodeIdOr404('fuelTank', id), body);
    setEtag(res, out.version);
    return out;
  }

  @Get('fuel-tank-movements/:id')
  @TenantResource('fuelTankMovement')
  @RequireScope('fuel-logs:read')
  @ApiProblems(F403, N404)
  @ApiOkResponse({ type: FuelTankMovementDto })
  async getMovement(
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<FuelTankMovementDto> {
    const out = await this.svc.getMovement(decodeIdOr404('fuelTankMovement', id));
    setEtag(res, out.version);
    return out;
  }

  @Get('fuel-tank-movements/:id/history')
  @TenantResource('fuelTankMovement')
  @RequireScope('fuel-logs:read')
  @ApiProblems(F403, N404)
  @ApiOkResponse({ type: AuditPageDto })
  async history(@Param('id') id: string, @Query() q: HistoryQuery): Promise<AuditPageDto> {
    const uuid = decodeIdOr404('fuelTankMovement', id);
    await this.svc.getMovement(uuid);
    return (await entityHistory(this.db.tx, 'fuel_tank_movement', uuid, q)) as AuditPageDto;
  }

  @Post('fuel-tank-movements/:id/reconcile')
  @HttpCode(200)
  @TenantResource('fuelTankMovement')
  @RequireScope('fuel-logs:approve')
  @ApiOperation({
    summary: 'ปรับยอดตามวัด (การวัดล่าสุด) — ยอดตามระบบ = ที่วัดได้ · เหตุผล ≥ 10 ตัวอักษร + audit',
  })
  @ApiHeader(IF_MATCH)
  @ApiProblems(F403, N404, T409(), T412, T422)
  @ApiOkResponse({ type: FuelTankMovementDto })
  async reconcile(
    @Param('id') id: string,
    @Body() body: TankReasonDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<FuelTankMovementDto> {
    const out = await this.svc.reconcile(
      decodeIdOr404('fuelTankMovement', id),
      body.reason,
      expectedVersion(req),
    );
    setEtag(res, out.version);
    return out;
  }

  @Post('fuel-tank-movements/:id/void')
  @HttpCode(200)
  @TenantResource('fuelTankMovement')
  @RequireScope('fuel-logs:approve')
  @ApiOperation({
    summary: 'ยกเลิกรายการ (ไม่มีการลบ) — เหตุผล ≥ 10 ตัวอักษร + audit',
    description:
      'มีการวัดยอดหลังรายการนี้ = 409 (ยกเลิกการวัดก่อน) · จ่ายออกที่บันทึกน้ำมันตรวจแล้ว (ลงต้นทุนรถแล้ว) = 409 · ' +
      'จ่ายออกที่บันทึกน้ำมันยังรอตรวจ → บันทึกนั้นถูกแจ้งผิดปกติด้วยเหตุผลเดียวกัน · ยกเลิกรับเข้าแล้วคงเหลือติดลบ = 409',
  })
  @ApiHeader(IF_MATCH)
  @ApiProblems(F403, N404, T409(), T412, T422)
  @ApiOkResponse({ type: FuelTankMovementDto })
  async void(
    @Param('id') id: string,
    @Body() body: TankReasonDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<FuelTankMovementDto> {
    const out = await this.svc.void(
      decodeIdOr404('fuelTankMovement', id),
      body.reason,
      expectedVersion(req),
    );
    setEtag(res, out.version);
    return out;
  }
}
