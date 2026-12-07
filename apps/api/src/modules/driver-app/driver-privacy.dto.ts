import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { IsNullable } from '../master/master-kit';

/** ข้อความของบริษัทในประกาศที่แสดงบนเครื่อง (`privacyNotice` ของ /driver/today โดยไม่มี version) */
export class DriverPrivacyContentDto {
  @ApiProperty()
  @IsString()
  @MaxLength(500)
  controllerName!: string;
  @ApiProperty({ type: String, nullable: true })
  @IsNullable()
  @IsString()
  @MaxLength(500)
  dpoName!: string | null;
  @ApiProperty({ type: String, nullable: true })
  @IsNullable()
  @IsString()
  @MaxLength(500)
  dpoContact!: string | null;
  @ApiProperty({ type: String, nullable: true })
  @IsNullable()
  @IsString()
  @MaxLength(500)
  retention!: string | null;
}

export class DriverPrivacyAckDto {
  @ApiProperty({ format: 'uuid', description: 'UUID ที่แอปสร้างต่อการรับทราบ 1 ครั้ง — กันซ้ำ' })
  @IsUUID()
  clientAckId!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '1.0123456789ab',
    description:
      '`privacyNotice.version` ที่แสดงตอนกด · null = เครื่องยังไม่ได้ประกาศของบริษัท (แสดงเฉพาะแม่แบบในแอป)',
  })
  @IsNullable()
  @Matches(/^\d{1,4}\.[0-9a-f]{12}$/)
  noticeVersion!: string | null;

  @ApiProperty({ example: 'draft-2026-12-01', description: 'เวอร์ชันข้อความแม่แบบในแอป' })
  @Matches(/^[A-Za-z0-9._-]{1,40}$/)
  templateVersion!: string;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description:
      'เวลาเครื่องที่คนขับกด (เก็บตามเครื่อง แม้ต่างจากเวลา server) · null = เครื่องไม่รู้เวลา · วันที่ไม่มีจริง / ปีผิดปกติ = เก็บเป็น null ไม่ปฏิเสธ',
  })
  @IsNullable()
  @IsString()
  @MaxLength(64)
  acknowledgedAt!: string | null;

  @ApiPropertyOptional({
    type: DriverPrivacyContentDto,
    nullable: true,
    description: 'ข้อความที่แสดงจริง — hash ต้องตรงกับ `noticeVersion` (ไม่ตรง = 422)',
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => DriverPrivacyContentDto)
  notice?: DriverPrivacyContentDto | null;

  @ApiProperty({
    enum: ['live', 'stored'],
    description:
      'live = กดในแอปรุ่นที่ส่งได้ · stored = ค่าที่แอปรุ่นก่อนเก็บไว้ในเครื่อง ส่งย้อนหลัง',
  })
  @IsIn(['live', 'stored'])
  source!: 'live' | 'stored';

  @ApiPropertyOptional({ enum: ['th', 'en', 'zh'], nullable: true, description: 'ภาษาของแอปตอนกด' })
  @IsOptional()
  @IsIn(['th', 'en', 'zh'])
  locale?: 'th' | 'en' | 'zh' | null;
}

export class DriverPrivacyAckResultDto {
  @ApiProperty({ example: 'dpa_0123456789abcdef0123456789abcdef' })
  id!: string;
  @ApiProperty({ type: String, nullable: true })
  noticeVersion!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  acknowledgedAt!: string | null;
  @ApiProperty({ type: String, format: 'date-time' })
  receivedAt!: string;
}

export class DriverPrivacyAckRecordDto extends DriverPrivacyAckResultDto {
  @ApiProperty({ enum: ['live', 'stored'] })
  source!: 'live' | 'stored';
  @ApiProperty({
    description: 'มีสำเนาข้อความที่แสดงตอนรับทราบ (false = มีเฉพาะเลขเวอร์ชัน)',
  })
  hasContent!: boolean;
  @ApiProperty({ type: String, nullable: true, example: 'Samsung SM-A155F' })
  deviceModel!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'รุ่นแอปที่ส่ง' })
  appVersion!: string | null;
}

export class DriverPrivacyStateDto {
  @ApiProperty({
    enum: ['acknowledged', 'outdated', 'none'],
    description:
      'acknowledged = รับทราบประกาศปัจจุบันแล้ว · outdated = เคยรับทราบ แต่ไม่ใช่ประกาศปัจจุบัน · none = ระบบยังไม่ได้รับ',
  })
  status!: 'acknowledged' | 'outdated' | 'none';
  @ApiProperty({ description: 'เวอร์ชันประกาศปัจจุบันของบริษัท' })
  currentVersion!: string;
  @ApiProperty({
    type: DriverPrivacyAckRecordDto,
    nullable: true,
    description: 'รายการล่าสุดของประกาศปัจจุบัน — ไม่มี = รายการล่าสุดของประกาศก่อนหน้า',
  })
  latest!: DriverPrivacyAckRecordDto | null;
}
