import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Clock } from '../common/clock';
import { PlatformAuth } from '../common/decorators';
import { encodeId } from '../common/ids';
import { ProblemException } from '../common/problem';
import { requestContext } from '../common/request-context';
import { PlatformOverviewService, type OverviewKpis } from './platform-overview.service';

/** snapshot เก่ากว่านี้ = รอบล่าสุดล้ม (worker สร้างทุกชั่วโมง) — หน้าจอยังแสดงค่าล่าสุดพร้อม "ข้อมูล ณ …" */
const STALE_AFTER_MS = 2 * 3600_000;

export class TenantsByStatusDto {
  @ApiProperty() pending_verification!: number;
  @ApiProperty() trialing!: number;
  @ApiProperty() active!: number;
  @ApiProperty() past_due!: number;
  @ApiProperty() read_only!: number;
  @ApiProperty() suspended!: number;
  @ApiProperty() cancelled!: number;
}

export class MrrPointDto {
  @ApiProperty({ example: '2026-10', description: 'งวดค่าบริการ YYYY-MM' }) period!: string;
  @ApiProperty({ example: '48250.00', description: 'ยอดก่อน VAT (รายปี ÷ 12)' }) amount!: string;
}

export class ConversionDto {
  @ApiProperty({ description: 'tenant ที่ trial จบในช่วง (ไม่รวม isInternal)' }) ended!: number;
  @ApiProperty({ description: 'ในนั้นที่ชำระ ≤ 14 วันหลัง trialEndsAt' }) paid!: number;
}

export class OverdueDto {
  @ApiProperty({
    example: '12840.00',
    description: 'Σ (total − paidAmount) ของใบ open/partially_paid ที่เลยวันครบกำหนด',
  })
  amount!: string;
  @ApiProperty({ description: 'จำนวนบริษัทที่มีใบค้างเลยกำหนด' }) tenants!: number;
}

export class OverviewTenantRefDto {
  @ApiProperty({ example: 'ten_…' }) id!: string;
  @ApiProperty() name!: string;
}

export class OverviewConnectorsFailedDto {
  @ApiProperty({ description: 'connector สถานะ error' }) count!: number;
  @ApiProperty({ type: [String], description: 'ชื่อบริษัทของ connector ที่ล้มเหลว' })
  tenants!: string[];
}

export class OverviewTodoDto {
  @ApiProperty({ type: [OverviewTenantRefDto], description: 'trial หมดพรุ่งนี้ (เวลาไทย)' })
  trialsTomorrow!: OverviewTenantRefDto[];
  @ApiProperty({ type: [OverviewTenantRefDto], description: 'เข้า read_only ภายใน 24 ชม.' })
  readOnlyNew!: OverviewTenantRefDto[];
  @ApiProperty({ type: OverviewConnectorsFailedDto })
  connectorsFailed!: OverviewConnectorsFailedDto;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'สลิปโอนรอตรวจ — null = ยังไม่เปิดใช้ (คิวตรวจสลิป P1-ST3-T04)',
  })
  slipsPending!: number | null;
}

export class PlatformOverviewDto {
  @ApiProperty({
    format: 'date-time',
    description: 'เวลาที่คำนวณ KPI (snapshot รายชั่วโมง — PLT-100)',
  })
  asOf!: string;
  @ApiProperty({ description: 'snapshot เก่ากว่า 2 ชม. (รอบล่าสุดล้ม — แสดงค่าล่าสุด)' })
  stale!: boolean;
  @ApiProperty({ type: TenantsByStatusDto, description: 'ลูกค้าตามสถานะ (ชุดเดียวกับตารางลูกค้า)' })
  tenantsByStatus!: TenantsByStatusDto;
  @ApiProperty() tenantsTotal!: number;
  @ApiProperty({
    type: String,
    nullable: true,
    example: '48250.00',
    description:
      'MRR ก่อน VAT (tenant active/past_due ไม่รวม isInternal · รายปี ÷ 12) — null สำหรับ SUPPORT',
  })
  mrr!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    example: '8.4',
    description: '% เปลี่ยนของงวดล่าสุดในกราฟเทียบงวดก่อน — null = งวดก่อนเป็น 0 หรือ SUPPORT',
  })
  mrrChangePct!: string | null;
  @ApiProperty({ type: [MrrPointDto], description: 'กราฟ MRR 6 งวด (SUPPORT = ว่าง)' })
  mrrSeries!: MrrPointDto[];
  @ApiProperty({ description: 'trialing ที่หมดภายใน 7 วัน' }) trialsEnding7d!: number;
  @ApiProperty({ type: ConversionDto }) conversion30!: ConversionDto;
  @ApiProperty({ type: ConversionDto }) conversion90!: ConversionDto;
  @ApiProperty({ description: 'รถ active รวมเดือนนี้ (ไม่รวม isInternal)' })
  activeVehicles!: number;
  @ApiProperty({ type: OverdueDto }) overdue!: OverdueDto;
  @ApiProperty({ type: OverviewTodoDto, description: '"ต้องจัดการวันนี้" — อ่านสด' })
  todo!: OverviewTodoDto;
}

/**
 * หน้า "ภาพรวม" ของ Platform Console (P1-ST4-T01 · spec/01 §10.1) — ทุก role
 * KPI จาก snapshot รายชั่วโมง (PLT-100) · SUPPORT ไม่เห็น MRR (spec/01 §10.1 ข้อ 2 [PROPOSED])
 */
@ApiTags('platform-console')
@ApiBearerAuth()
@Controller('platform/overview')
export class PlatformOverviewController {
  constructor(
    private readonly svc: PlatformOverviewService,
    private readonly clock: Clock,
  ) {}

  @Get()
  @PlatformAuth()
  @ApiOperation({ summary: 'KPI ภาพรวมของแพลตฟอร์ม + รายการต้องจัดการวันนี้' })
  @ApiOkResponse({ type: PlatformOverviewDto })
  async get(): Promise<PlatformOverviewDto> {
    const now = this.clock.now();
    const snap = await this.svc.forDisplay(now);
    if (!snap) throw new ProblemException('internal_error');
    const k = snap.data as unknown as OverviewKpis;
    const todo = await this.svc.todo(now);
    const support = requestContext.get()?.platformUser?.role === 'SUPPORT';
    const ref = (t: { id: string; name: string }) => ({
      id: encodeId('tenant', t.id),
      name: t.name,
    });
    return {
      asOf: snap.computedAt.toISOString(),
      stale: now.getTime() - snap.computedAt.getTime() > STALE_AFTER_MS,
      tenantsByStatus: k.tenantsByStatus,
      tenantsTotal: k.tenantsTotal,
      mrr: support ? null : k.mrr,
      mrrChangePct: support ? null : k.mrrChangePct,
      mrrSeries: support ? [] : k.mrrSeries,
      trialsEnding7d: k.trialsEnding7d,
      conversion30: k.conversion.d30,
      conversion90: k.conversion.d90,
      activeVehicles: k.activeVehicles,
      overdue: k.overdue,
      todo: {
        trialsTomorrow: todo.trialsTomorrow.map(ref),
        readOnlyNew: todo.readOnlyNew.map(ref),
        connectorsFailed: todo.connectorsFailed,
        slipsPending: null,
      },
    };
  }
}
