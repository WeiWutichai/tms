import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  PM_DUE_STATUSES,
  PM_INTERVAL_DAYS,
  PM_INTERVAL_KM,
  WORK_ORDER_STATUSES,
  type PmDueStatus,
} from '@tms/domain';
import { CleanText, IsNullable, IsOptionalNotNull } from '../master/master-kit';

const MONEY_RE = /^\d{1,12}(\.\d{1,2})?$/;
const csv = (values: readonly string[]) =>
  new RegExp(`^(${values.join('|')})(,(${values.join('|')}))*$`);

/** ฟิลด์ที่แก้ได้ของแผน PM (create / PATCH) */
export class MaintenancePlanFieldsDto {
  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    example: 10000,
    minimum: PM_INTERVAL_KM.min,
    maximum: PM_INTERVAL_KM.max,
    description: 'ทุก N กม. — อย่างน้อยหนึ่งในสอง (กม./วัน) · เงื่อนไขที่ถึงก่อน',
  })
  @IsNullable()
  @Type(() => Number)
  @IsInt()
  @Min(PM_INTERVAL_KM.min)
  @Max(PM_INTERVAL_KM.max)
  intervalKm?: number | null;

  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    example: 180,
    minimum: PM_INTERVAL_DAYS.min,
    maximum: PM_INTERVAL_DAYS.max,
    description: 'ทุก N วัน',
  })
  @IsNullable()
  @Type(() => Number)
  @IsInt()
  @Min(PM_INTERVAL_DAYS.min)
  @Max(PM_INTERVAL_DAYS.max)
  intervalDays?: number | null;

  @ApiPropertyOptional({
    example: 1000,
    minimum: 0,
    maximum: 100000,
    description: 'เตือนล่วงหน้า (กม.) · ค่าเริ่ม 1,000',
  })
  @IsOptionalNotNull()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100000)
  leadKm?: number;

  @ApiPropertyOptional({
    example: 14,
    minimum: 0,
    maximum: 365,
    description: 'เตือนล่วงหน้า (วัน) · ค่าเริ่ม 7',
  })
  @IsOptionalNotNull()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(365)
  leadDays?: number;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    example: '2800.00',
    description: 'ค่าใช้จ่ายประมาณ (บาท)',
  })
  @IsNullable()
  @Matches(MONEY_RE)
  estimatedCost?: string | null;

  @ApiPropertyOptional({ example: 0, description: 'ลำดับในตาราง' })
  @IsOptionalNotNull()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(9999)
  sortOrder?: number;
}

export class CreateMaintenancePlanDto extends MaintenancePlanFieldsDto {
  @ApiProperty({ example: 'เปลี่ยนน้ำมันเครื่อง', maxLength: 120 })
  @CleanText()
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    example: 'vty_…',
    description: 'ประเภทรถ — null/ไม่ส่ง = ทุกประเภท',
  })
  @IsNullable()
  @IsString()
  @MaxLength(80)
  vehicleTypeId?: string | null;
}

export class UpdateMaintenancePlanDto extends MaintenancePlanFieldsDto {
  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptionalNotNull()
  @CleanText()
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name?: string;
}

export class MaintenancePlanListQuery {
  @ApiPropertyOptional({ description: 'ประเภทรถ (`vty_…`) — รวมแผนที่ใช้กับทุกประเภท' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  vehicleTypeId?: string;

  @ApiPropertyOptional({ description: 'คั่นด้วย , (active,inactive) · ไม่ส่ง = เฉพาะ active' })
  @IsOptional()
  @Matches(/^(active|inactive)(,(active|inactive))*$/)
  status?: string;
}

export class MaintenancePlanVehicleTypeDto {
  @ApiProperty({ example: 'vty_…' }) id!: string;
  @ApiProperty({ example: '6 ล้อ' }) name!: string;
}

export class MaintenancePlanDto {
  @ApiProperty({ example: 'mpl_…' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({
    type: MaintenancePlanVehicleTypeDto,
    nullable: true,
    description: 'null = ทุกประเภท',
  })
  vehicleType!: MaintenancePlanVehicleTypeDto | null;
  @ApiProperty({ nullable: true, type: Number }) intervalKm!: number | null;
  @ApiProperty({ nullable: true, type: Number }) intervalDays!: number | null;
  @ApiProperty() leadKm!: number;
  @ApiProperty() leadDays!: number;
  @ApiProperty({ nullable: true, type: String }) estimatedCost!: string | null;
  @ApiProperty() sortOrder!: number;
  @ApiProperty({ enum: ['active', 'inactive'] }) status!: 'active' | 'inactive';
  @ApiProperty() version!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class MaintenancePlanListDto {
  @ApiProperty({ type: [MaintenancePlanDto] }) data!: MaintenancePlanDto[];
}

export class PmDueQuery {
  @ApiPropertyOptional({ description: 'รถ (`veh_…`)' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  vehicleId?: string;

  @ApiPropertyOptional({ description: `คั่นด้วย , (${PM_DUE_STATUSES.join(', ')})` })
  @IsOptional()
  @Matches(csv(PM_DUE_STATUSES))
  status?: string;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 400,
    description: 'เฉพาะรายการที่ครบกำหนดภายใน N วัน (รวมที่เกินกำหนดแล้ว) — ไม่ส่ง = ทั้งหมด',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(400)
  withinDays?: number;
}

export class PmDueVehicleDto {
  @ApiProperty({ example: 'veh_…' }) id!: string;
  @ApiProperty() plate!: string;
  @ApiProperty() plateProvince!: string;
  @ApiProperty({ type: MaintenancePlanVehicleTypeDto }) vehicleType!: MaintenancePlanVehicleTypeDto;
  @ApiProperty({ nullable: true, type: Number, description: 'เลขไมล์ปัจจุบัน' }) odometerKm!:
    number | null;
  @ApiProperty({
    nullable: true,
    type: Number,
    description: 'กม./วัน เฉลี่ย 30 วัน (มีไม่ถึง 2 ค่า = จาก 2 ค่าล่าสุด)',
  })
  avgKmPerDay!: number | null;
  @ApiProperty({ description: 'เลขไมล์ไม่อัปเดตเกิน 14 วัน (spec/06 FLT-D ข้อ 8)' })
  odometerStale!: boolean;
}

export class PmDuePlanDto {
  @ApiProperty({ example: 'mpl_…' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true, type: Number }) intervalKm!: number | null;
  @ApiProperty({ nullable: true, type: Number }) intervalDays!: number | null;
  @ApiProperty() leadKm!: number;
  @ApiProperty() leadDays!: number;
}

export class PmDueWorkOrderDto {
  @ApiProperty({ example: 'wo_…' }) id!: string;
  @ApiProperty() woNo!: string;
  @ApiProperty({ enum: WORK_ORDER_STATUSES }) status!: (typeof WORK_ORDER_STATUSES)[number];
}

export class PmDueItemDto {
  @ApiProperty({ type: PmDueVehicleDto }) vehicle!: PmDueVehicleDto;
  @ApiProperty({ type: PmDuePlanDto }) plan!: PmDuePlanDto;
  @ApiProperty({
    enum: PM_DUE_STATUSES,
    description:
      'OK = ตามแผน · DUE_SOON = ครบกำหนด (เข้าช่วงเตือน FLT-060) · OVERDUE = เกินกำหนด · SCHEDULED = มีใบสั่งซ่อมที่ยังไม่ปิด (วางแผนแล้ว)',
  })
  status!: PmDueStatus;
  @ApiProperty({ nullable: true, type: Number, description: 'จุดเริ่มรอบ (กม.)' }) lastDoneKm!:
    number | null;
  @ApiProperty({ format: 'date', description: 'จุดเริ่มรอบ (วันที่ไทย)' }) lastDoneOn!: string;
  @ApiProperty({
    description: 'true = ทำจริงจากใบสั่งซ่อมที่ปิดแล้ว · false = จุดเริ่มนับเมื่อเพิ่มรถ/แผน',
  })
  lastDoneFromWorkOrder!: boolean;
  @ApiProperty({
    description:
      'งานนับ กม. แต่รถยังไม่มีเลขไมล์ (หรือไม่รู้เลขไมล์จุดเริ่มรอบ) — คำนวณรอบ กม. ไม่ได้ (สถานะมาจากรอบวันเท่านั้น ถ้ามี) · แสดงป้าย "ไม่มีเลขไมล์"',
  })
  odometerMissing!: boolean;
  @ApiProperty({ nullable: true, type: Number }) dueKm!: number | null;
  @ApiProperty({ nullable: true, type: String, format: 'date' }) dueDate!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date',
    description: 'วันคาดจาก กม./วัน เฉลี่ย',
  })
  dueDateEstimated!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date',
    description: 'วันครบกำหนดที่ใช้แสดงบนปฏิทิน (ค่าที่ถึงก่อน) · null = ประมาณไม่ได้',
  })
  effectiveDate!: string | null;
  @ApiProperty({ nullable: true, type: Number, description: 'ติดลบ = เกินแล้ว' }) remainingKm!:
    number | null;
  @ApiProperty({ nullable: true, type: Number, description: 'ติดลบ = เกินแล้ว' }) remainingDays!:
    number | null;
  @ApiProperty({ enum: ['km', 'days'], description: 'เงื่อนไขที่ถึงก่อน' }) dueBy!: 'km' | 'days';
  @ApiProperty({
    type: PmDueWorkOrderDto,
    nullable: true,
    description: 'ใบสั่งซ่อมของรอบนี้ที่ยังไม่ปิด',
  })
  workOrder!: PmDueWorkOrderDto | null;
}

export class PmDueListDto {
  @ApiProperty({ format: 'date', description: 'วันนี้ (เวลาไทย) ที่ใช้คำนวณ' }) today!: string;
  @ApiProperty({ type: [PmDueItemDto], description: 'เรียงวันครบกำหนดก่อน (ประมาณไม่ได้อยู่ท้าย)' })
  data!: PmDueItemDto[];
}
