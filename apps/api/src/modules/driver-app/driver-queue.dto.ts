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

export const DISCARD_KINDS = [
  'event',
  'odometerReading',
  'issue',
  'expense',
  'dvirReport',
  'dvirOverride',
  'tripResponse',
  'files',
] as const;
/** server ไม่รับตัวข้อมูลเอง — ไม่รวม 401/403/408/429/5xx (ยังส่งได้ภายหลัง) */
export const DISCARD_STATUSES = [400, 404, 409, 413, 415, 422];

export class DriverDiscardItemDto {
  @ApiProperty({
    enum: DISCARD_KINDS,
    description: 'ชนิดรายการในคิว · files = ไฟล์ของรายการที่ส่งแล้ว',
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
    type: Object,
    description:
      'รายการเดิมทั้งก้อนตามที่ส่ง (เก็บเป็นหลักฐานใน audit log ไม่นำไปใช้งาน) · ≤ 64 KB',
  })
  @IsObject()
  item!: Record<string, unknown>;
}

export class DriverDiscardResultDto {
  @ApiProperty({ type: String, format: 'date-time' })
  recordedAt!: string;
}
