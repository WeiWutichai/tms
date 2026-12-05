import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequireFeature, RequireScope, TenantResource } from '../../common/decorators';
import { decodeIdOr404 } from '../../common/ids';
import { ApiProblems } from '../../common/problem.dto';
import { DrivingScoreDto, DrivingScoreListDto, DrivingScoreListQuery } from './driving-score.dto';
import { DrivingScoresService } from './driving-scores.service';

const N404 = {
  status: 404,
  description: 'ไม่พบคะแนน (รวมของบริษัทอื่น)',
  examples: { not_found: { code: 'not_found', status: 404 } },
};
const F403 = {
  status: 403,
  description:
    'ไม่มีสิทธิ์ `driving-scores:read` หรือแพ็กเกจไม่มีฟีเจอร์ `fleetx` (fleet เต็ม — ยาง อะไหล่ ถังน้ำมัน คะแนนการขับ)',
  examples: { feature_not_in_plan: { code: 'feature_not_in_plan', status: 403 } },
};
const V422 = {
  status: 422,
  description: 'เดือน/รหัสคนขับผิดรูปแบบ',
  examples: { validation_failed: { code: 'validation_failed', status: 422 } },
};

/**
 * คะแนนการขับ (P2-FLEET-DSCORE — spec/06 §13 FLT-M · ต้นแบบ TMS v4 `dscore`) — อ่านอย่างเดียว
 * - snapshot รายเดือนจาก job รายวัน 02:00 (FLT-243) ที่คำนวณจากจุด GPS ของแอปคนขับ (`vehicle_position`)
 * - ฟีเจอร์ `fleetx` (spec/06 ตาราง: คะแนนการขับ = "fleet เต็ม") · สิทธิ์ `driving-scores:read` (owner, admin, manager)
 * - ข้อมูลส่วนบุคคลของคนขับ (FLT-245) — ไม่มี webhook · เพื่อโค้ช/จูงใจเท่านั้น ไม่ผูกการลงโทษ (spec/08)
 */
@ApiTags('driving-scores')
@ApiBearerAuth()
@RequireFeature('fleetx')
@Controller()
export class DrivingScoresController {
  constructor(private readonly svc: DrivingScoresService) {}

  @Get('driving-scores')
  @RequireScope('driving-scores:read')
  @ApiOperation({
    summary:
      'คะแนนการขับรายเดือนของทุกคนขับ (เรียงอันดับ) + สรุป KPI + จำนวนต่อระดับ — คำนวณจากจุด GPS แอปคนขับ ทุกวัน 02:00',
    description:
      'สูตร (spec/06 FLT-242): `max(0, 100 − น้ำหนักขับเร็ว × ครั้งต่อ 100 กม. − น้ำหนักขับต่อเนื่อง × ครั้ง)` · จัดอันดับเมื่อระยะ ≥ `minRankKm` · ' +
      'เกณฑ์/น้ำหนักตั้งได้ที่ค่าตั้ง `drivingScore.*` · เบรกแรง/เร่งแรง/จอดติดเครื่องต้องมี GPS connector — ตอนนี้เป็น `null`',
  })
  @ApiProblems(F403, V422)
  @ApiOkResponse({ type: DrivingScoreListDto })
  list(@Query() q: DrivingScoreListQuery): Promise<DrivingScoreListDto> {
    return this.svc.list(q);
  }

  @Get('driving-scores/:id')
  @TenantResource('drivingScore')
  @RequireScope('driving-scores:read')
  @ApiOperation({
    summary:
      'คะแนนการขับของคนขับหนึ่งคนในหนึ่งเดือน (อันดับ + แนวโน้ม 3 เดือน + คะแนนที่หักต่อหมวด)',
  })
  @ApiProblems(F403, N404)
  @ApiOkResponse({ type: DrivingScoreDto })
  get(@Param('id') id: string): Promise<DrivingScoreDto> {
    return this.svc.get(decodeIdOr404('drivingScore', id));
  }
}
