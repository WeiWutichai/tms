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
import { PROBLEMS } from '../../common/problem';
import { IsDateTimeWithOffset } from '../../common/validation';

/**
 * ข้อยกเว้นแคบของ DRV-220: ใบตรวจรถที่ server ไม่รับ + คำขอออกรถที่อ้างใบนั้น + รายการค่าใช้จ่ายที่ server ไม่รับ
 * (UAT 13 ธ.ค. 2569 — เช่น `vehicle_required`) — ชนิดอื่น (event หน้างาน / เลขไมล์ / แจ้งปัญหา / รับงาน) ไม่รับ
 */
export const DISCARD_KINDS = ['dvirReport', 'dvirOverride', 'expense'] as const;
/** ใบตรวจรถ: 422 = ข้อมูลผิดกติกา · 404 = รถ/เที่ยวไม่ใช่ของคนขับแล้ว (server ลองเองอีกครั้ง) */
export const DISCARD_STATUSES = [404, 422];
/** 4xx ที่ไม่ใช่ความผิดของรายการ (สิทธิ์/บัญชี/ชั่วคราว) — ทิ้งไม่ได้ ต้องส่งใหม่ */
export const DISCARD_NEVER_STATUSES = [401, 403, 408, 429];
/** ค่าใช้จ่าย: 4xx ถาวรของตัวรายการ (ไม่ใช่ 401/403/408/429) — เฉพาะสถานะที่ `PROBLEMS` ใช้จริง + 400/413 ของทั้งคำขอ */
export const EXPENSE_DISCARD_STATUSES = [
  ...new Set([400, 413, ...Object.values(PROBLEMS).map((x) => x.status)]),
]
  .filter((s) => s >= 400 && s < 500 && !DISCARD_NEVER_STATUSES.includes(s))
  .sort((a, b) => a - b);
export const isExpenseDiscardStatus = (s: number) => EXPENSE_DISCARD_STATUSES.includes(s);

export class DriverDiscardItemDto {
  @ApiProperty({
    enum: DISCARD_KINDS,
    description:
      'dvirReport = ใบตรวจรถ · dvirOverride = ขอออกรถที่อ้างใบตรวจนั้น · expense = รายการค่าใช้จ่าย (`expenses[]`)',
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

  @ApiProperty({
    enum: EXPENSE_DISCARD_STATUSES,
    example: 422,
    description:
      'ใบตรวจรถ/คำขอออกรถ: 404 หรือ 422 · ค่าใช้จ่าย: 4xx ถาวรของรายการ (ไม่รับ 401/403/408/429)',
  })
  @IsInt()
  @IsIn(EXPENSE_DISCARD_STATUSES)
  errorStatus!: number;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description:
      'รายการเดิมทั้งก้อนตาม `dvirReports[]` / `dvirOverrides[]` / `expenses[]` (เก็บเป็นหลักฐาน ไม่นำไปใช้งาน) · ≤ 64 KB',
  })
  @IsObject()
  item!: Record<string, unknown>;
}

export class DriverDiscardResultDto {
  @ApiProperty({ type: String, format: 'date-time' })
  recordedAt!: string;
}
