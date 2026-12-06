import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { Type } from 'class-transformer';

/**
 * P2D-ST6-T02 ข้อความ/แจ้งเตือนถึงคนขับ (M18 — spec/04 §20) + P2D-ST2-T06 push token
 * หัวข้อ/รายละเอียดแอป render เองจาก `kind` + `vars` (ภาษาของเครื่อง) — server ไม่ส่งข้อความสำเร็จรูป
 */
export const DRIVER_NOTIFICATION_KINDS = [
  'NEW_JOB',
  'TRIP_CHANGED',
  'TRIP_CANCELLED',
  'MESSAGE',
  'EXPENSE_RESULT',
  'DOC_EXPIRING',
] as const;
export type DriverNotificationKindValue = (typeof DRIVER_NOTIFICATION_KINDS)[number];

export class DriverNotificationVarsDto {
  @ApiPropertyOptional({ type: String, nullable: true, example: 'TRP-2611-0012' })
  tripNo?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'ชื่อจุดแรก (NEW_JOB)' })
  from?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'ชื่อจุดสุดท้าย (NEW_JOB)' })
  to?: string | null;
  @ApiPropertyOptional({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'NEW_JOB: เวลานัดจุดแรก · TRIP_CHANGED (time): เวลานัดใหม่ของจุดที่เปลี่ยน',
  })
  at?: string | null;
  @ApiPropertyOptional({
    enum: ['time', 'route'],
    description: 'TRIP_CHANGED: time = เวลานัดเปลี่ยน · route = จุด/ลำดับ/วันเปลี่ยน',
  })
  change?: 'time' | 'route';
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'TRIP_CHANGED: ชื่อจุดที่เวลาเปลี่ยน',
  })
  stop?: string | null;
  @ApiPropertyOptional({ description: 'TRIP_CANCELLED: true = ถูกถอนจากงาน (เที่ยวยังอยู่)' })
  removed?: boolean;
  @ApiPropertyOptional({ example: 'ADV-2611-0021', description: 'EXPENSE_RESULT: เลขใบเบิก' })
  no?: string;
  @ApiPropertyOptional({ enum: ['approved', 'returned'], description: 'EXPENSE_RESULT' })
  decision?: 'approved' | 'returned';
  @ApiPropertyOptional({ description: 'EXPENSE_RESULT: เหตุผลของผู้ตัดสิน' })
  reason?: string;
  @ApiPropertyOptional({ example: '2026-12-31', description: 'DOC_EXPIRING: วันหมดอายุใบขับขี่' })
  expiresOn?: string;
}

export class DriverNotificationDto {
  @ApiProperty({ example: 'dmsg_0123456789abcdef0123456789abcdef' })
  id!: string;
  @ApiProperty({ enum: DRIVER_NOTIFICATION_KINDS })
  kind!: DriverNotificationKindValue;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'เที่ยวที่เกี่ยวข้อง (แตะแล้วเปิดงาน)',
  })
  tripId!: string | null;
  @ApiProperty({ type: DriverNotificationVarsDto })
  vars!: DriverNotificationVarsDto;
  @ApiProperty({ type: String, nullable: true, description: 'ข้อความที่ผู้จัดรถพิมพ์ (MESSAGE)' })
  body!: string | null;
  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  readAt!: string | null;
}

export class DriverNotificationListDto {
  @ApiProperty({ type: [DriverNotificationDto], description: 'ใหม่สุดก่อน (≤ limit)' })
  data!: DriverNotificationDto[];
  @ApiProperty({ description: 'จำนวนที่ยังไม่อ่านทั้งหมด (badge กระดิ่ง)' })
  unread!: number;
}

export class DriverNotificationQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class DriverNotificationReadDto {
  @ApiPropertyOptional({
    type: [String],
    maxItems: 100,
    description: 'id ที่อ่านแล้ว — ไม่ส่ง = อ่านทั้งหมด ("อ่านทั้งหมด")',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  ids?: string[];
}

export class DriverNotificationReadResultDto {
  @ApiProperty({ description: 'จำนวนที่ยังไม่อ่านหลังบันทึก' })
  unread!: number;
}

export class DriverPushTokenDto {
  @ApiProperty({
    type: String,
    nullable: true,
    maxLength: 4096,
    description:
      'FCM registration token ของเครื่อง (`getDevicePushTokenAsync`) — null = ยกเลิกรับ push (ปิดการแจ้งเตือน)',
  })
  @ValidateIf((_o, v) => v !== null)
  @IsString()
  @MinLength(10)
  @MaxLength(4096)
  token!: string | null;
}

export class DriverPushTokenResultDto {
  @ApiProperty({ description: 'เครื่องนี้มี token แล้ว (รับ push ได้เมื่อ server ตั้ง FCM)' })
  registered!: boolean;
  @ApiProperty({ description: 'server ตั้งค่า push แล้ว (false = แอป poll เอง)' })
  pushEnabled!: boolean;
}

/** ผู้จัดรถส่งข้อความถึงคนขับของเที่ยว (DRV-231) */
export class SendDriverMessageDto {
  @ApiProperty({ minLength: 1, maxLength: 500, example: 'โทรหาลูกค้าก่อนถึง 30 นาที' })
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  text!: string;
}

export class TripDriverMessageDto {
  @ApiProperty({ example: 'dmsg_0123456789abcdef0123456789abcdef' })
  id!: string;
  @ApiProperty({ enum: DRIVER_NOTIFICATION_KINDS })
  kind!: DriverNotificationKindValue;
  @ApiProperty({ example: 'drv_0123456789abcdef0123456789abcdef' })
  driverId!: string;
  @ApiProperty({ type: String, nullable: true })
  body!: string | null;
  @ApiProperty({ type: DriverNotificationVarsDto })
  vars!: DriverNotificationVarsDto;
  @ApiProperty({ description: 'true = ส่งโดยระบบอัตโนมัติ (DRV-230)' })
  automatic!: boolean;
  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: string;
  @ApiProperty({
    enum: ['sent', 'delivered', 'read'],
    description: 'sent = ยังไม่ถึงเครื่อง · delivered = แอปดึงไปแล้ว · read = อ่านแล้ว (DRV-231)',
  })
  status!: 'sent' | 'delivered' | 'read';
  @ApiProperty({ enum: ['NONE', 'QUEUED', 'SENDING', 'SENT', 'SKIPPED', 'FAILED'] })
  pushStatus!: string;
}

export class TripDriverMessageListDto {
  @ApiProperty({ type: [TripDriverMessageDto], description: 'ใหม่สุดก่อน' })
  data!: TripDriverMessageDto[];
}

/** สรุปเดือนนี้ของคนขับ (M9 — เวลาไทย) */
export class DriverMonthSummaryDto {
  @ApiProperty({ example: '2026-12', description: 'เดือน (เวลาไทย)' })
  month!: string;
  @ApiProperty({ description: 'เที่ยวที่จบแล้ว (COMPLETED/COSTED/SETTLED) เป็นคนขับหลัก' })
  trips!: number;
  @ApiProperty({
    type: String,
    example: '3420.0',
    description: 'ระยะทางรวม กม. (ของจริง ไม่มี = ตามแผน — กติกาเดียวกับเลขไมล์ประมาณของรถ)',
  })
  km!: string;
  @ApiProperty({ description: 'จุดที่ส่ง/รับสำเร็จ' })
  stopsDone!: number;
  @ApiProperty({ description: 'จุดที่ไม่สำเร็จ' })
  stopsFailed!: number;
}
