import { ApiProperty } from '@nestjs/swagger';
import {
  IsIn,
  IsInt,
  IsObject,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { IsDateTimeWithOffset } from '../../common/validation';

/** ข้อยกเว้นแคบของ DRV-220: เฉพาะใบตรวจรถที่ server ไม่รับ และคำขอออกรถที่อ้างใบนั้น — ชนิดอื่นไม่รับ */
export const DISCARD_KINDS = ['dvirReport', 'dvirOverride'] as const;
/** 422 = ข้อมูลผิดกติกา · 404 = รถ/เที่ยวไม่ใช่ของคนขับแล้ว (server ลองเองอีกครั้ง) */
export const DISCARD_STATUSES = [404, 422];

export class DriverDiscardItemDto {
  @ApiProperty({
    enum: DISCARD_KINDS,
    description: 'dvirReport = ใบตรวจรถ · dvirOverride = ขอออกรถที่อ้างใบตรวจนั้น',
  })
  @IsIn(DISCARD_KINDS)
  kind!: (typeof DISCARD_KINDS)[number];

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  clientEventId!: string;

  @ApiProperty({ type: String, format: 'date-time', description: 'เวลาที่บันทึกรายการเดิม' })
  @IsDateTimeWithOffset()
  occurredAt!: string;

  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'เวลาเครื่องที่คนขับยืนยันไม่ส่ง',
  })
  @IsDateTimeWithOffset()
  discardedAt!: string;

  @ApiProperty({ minLength: 3, maxLength: 500 })
  @IsString()
  @Matches(/\S.*\S.*\S/s)
  @MinLength(3)
  @MaxLength(500)
  reason!: string;

  @ApiProperty({ example: 'validation_failed', description: 'รหัสที่ server ปฏิเสธ' })
  @Matches(/^[a-z0-9_]{1,64}$/)
  errorCode!: string;

  @ApiProperty({ enum: DISCARD_STATUSES, example: 422 })
  @IsInt()
  @IsIn(DISCARD_STATUSES)
  errorStatus!: number;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description:
      'รายการเดิมทั้งก้อนตาม `dvirReports[]` / `dvirOverrides[]` (เก็บเป็นหลักฐาน ไม่นำไปใช้งาน) · ≤ 64 KB',
  })
  @IsObject()
  item!: Record<string, unknown>;
}

export class DriverDiscardResultDto {
  @ApiProperty({ type: String, format: 'date-time' })
  recordedAt!: string;
}
