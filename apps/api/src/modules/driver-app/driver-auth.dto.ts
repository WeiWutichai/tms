import { DriverMonthSummaryDto } from './driver-notifications.dto';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { MasterReasonDto } from '../master/master-kit';
import { CHANNEL_KEYS, type ChannelKey } from '../messaging/messaging.dto';

/** P2-ST2-T01 DTO ของการเข้าสู่ระบบแอปคนขับ (docs/04 E2 M1 · spec/04 §8 DRV-M1) */

/** `DriverDeviceInputDto` ใช้ภายใน (ประกอบจากฟิลด์ของ `POST /v1/oauth/token` grant_type=otp) */
export class DriverOtpRequestDto {
  @ApiProperty({
    example: '0812345678',
    description: 'เบอร์มือถือไทยที่ลงทะเบียนกับบริษัท (08x/06x/09x หรือ +66…)',
  })
  @IsString()
  @MaxLength(20)
  phone!: string;
}

export class DriverOtpRequestResultDto {
  @ApiProperty({
    description:
      'รับคำขอแล้ว — ตอบเหมือนกันทุกเบอร์ (ไม่บอกว่าเบอร์ลงทะเบียนหรือไม่) · รหัสส่งทาง SMS เฉพาะเบอร์ของคนขับที่ใช้งานอยู่',
    example: true,
  })
  accepted!: boolean;
  @ApiProperty({ type: String, format: 'date-time', description: 'รหัสหมดอายุ (5 นาทีหลังส่ง)' })
  expiresAt!: string;
  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'ขอรหัสใหม่ได้ตั้งแต่เวลานี้ (60 วินาทีหลังส่ง)',
  })
  resendAvailableAt!: string;
}

export class DriverDeviceInputDto {
  @ApiProperty({
    example: '3f1c2a9e-5b7d-4e1a-9c2f-0a1b2c3d4e5f',
    description:
      'id ที่แอปสร้างตอนติดตั้งและเก็บในเครื่อง (คงอยู่ข้ามการเปิดแอป) — ติดตั้งใหม่ = id ใหม่ = ต้อง OTP ใหม่',
  })
  @IsString()
  @Matches(/^[A-Za-z0-9._:-]{8,100}$/)
  installationId!: string;

  @ApiProperty({ enum: ['android', 'ios'] })
  @IsIn(['android', 'ios'])
  platform!: 'android' | 'ios';

  @ApiPropertyOptional({ example: 'Samsung SM-A155F', description: 'รุ่นเครื่อง (ใช้ debug)' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  model?: string;

  @ApiPropertyOptional({ example: '14', description: 'เวอร์ชัน OS' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  osVersion?: string;

  @ApiProperty({ example: '1.0.0', description: 'เวอร์ชันแอป (semver)' })
  @IsString()
  @Matches(/^\d{1,4}\.\d{1,4}\.\d{1,6}([-+][0-9A-Za-z.-]{1,30})?$/)
  appVersion!: string;

  @ApiPropertyOptional({ description: 'FCM / APNs token (ไม่ส่ง = ไม่รับ push — แอป poll เอง)' })
  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(4096)
  pushToken?: string;
}

export class DriverTenantRefDto {
  @ApiProperty({ example: 'ten_0123456789abcdef0123456789abcdef' })
  id!: string;
  @ApiProperty({ example: 'ศรีไทยขนส่ง' })
  name!: string;
}

export class DriverTenantChoiceDto extends DriverTenantRefDto {
  @ApiProperty({
    example: 'ten_0123456789abcdef0123456789abcdef',
    description: 'docs/01 §5.5 — ส่งกลับใน `tenantId` ของ grant otp (ค่าเดียวกับ `id`)',
  })
  tenantId!: string;
  @ApiProperty({
    enum: ['EMPLOYEE_SALARIED', 'EMPLOYEE_PER_TRIP', 'CARRIER_DRIVER'],
    description: 'ประเภทคนขับในบริษัทนั้น (บรรทัดรองของตัวเลือก — ต้นแบบ M1)',
  })
  employmentType!: string;
  @ApiProperty({
    type: String,
    nullable: true,
    example: '70-1234',
    description: 'ทะเบียนรถประจำ (ถ้ามี)',
  })
  defaultVehiclePlate!: string | null;
}

export class DriverProfileDto {
  @ApiProperty({ example: 'drv_0123456789abcdef0123456789abcdef' })
  id!: string;
  @ApiProperty({ example: 'DRV-0001' })
  code!: string;
  @ApiProperty({ example: 'สมชาย ใจดี' })
  name!: string;
  @ApiProperty({ example: '0812345678' })
  phone!: string;
  @ApiProperty({ enum: ['EMPLOYEE_SALARIED', 'EMPLOYEE_PER_TRIP', 'CARRIER_DRIVER'] })
  employmentType!: string;
  @ApiProperty({ enum: ['active', 'on_leave'] })
  status!: string;
  @ApiProperty({ type: String, nullable: true, enum: ['PERSONAL', 'T1', 'T2', 'T3', 'T4'] })
  licenceClass!: string | null;
  @ApiProperty({ type: String, format: 'date', nullable: true })
  licenceExpiresOn!: string | null;
  @ApiProperty({ type: String, nullable: true, example: '70-1234', description: 'ทะเบียนรถประจำ' })
  defaultVehiclePlate!: string | null;
}

export class DriverSessionDeviceDto {
  @ApiProperty({ example: 'dev_0123456789abcdef0123456789abcdef' })
  id!: string;
  @ApiProperty({ description: 'ผู้ใช้เลือก "จำเครื่องนี้ 30 วัน"' })
  remembered!: boolean;
  @ApiProperty({
    type: String,
    format: 'date-time',
    description:
      'จำเครื่องถึงเวลานี้ — หลังจากนั้นต้องเข้าสู่ระบบใหม่ · เข้าด้วย OTP: ต่ออายุ token ไม่ยืดวัน · เข้าด้วย QR (D-85): 90 วันนับจากต่ออายุล่าสุด',
  })
  trustedUntil!: string;
}

export class DriverTenantChoicesDto {
  @ApiProperty({
    type: [DriverTenantChoiceDto],
    description:
      'HTTP 300 — เบอร์นี้เป็นคนขับหลายบริษัท: ส่ง `POST /v1/oauth/token` `grant_type=otp` ซ้ำ (เบอร์ + รหัสเดิม + deviceId) พร้อม `tenantId` ที่เลือก',
  })
  tenants!: DriverTenantChoiceDto[];
}

export class DriverMeDto {
  @ApiProperty({ type: DriverProfileDto })
  driver!: DriverProfileDto;
  @ApiProperty({ type: DriverTenantRefDto })
  tenant!: DriverTenantRefDto;
  @ApiProperty({ type: DriverSessionDeviceDto })
  device!: DriverSessionDeviceDto;
  @ApiProperty({
    type: String,
    nullable: true,
    example: '••••4127',
    description: 'P2D-ST6-T01 เลขใบขับขี่แบบปิดบางส่วน (4 ตัวท้าย) — M9',
  })
  licenceNoMasked!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    example: '6 ล้อ',
    description: 'P2D-ST6-T01 ประเภทรถประจำ (M9)',
  })
  defaultVehicleType!: string | null;
  @ApiProperty({ type: DriverMonthSummaryDto, description: 'P2D-ST6-T01 สรุปเดือนนี้ (M9)' })
  month!: DriverMonthSummaryDto;
  @ApiProperty({ description: 'P2D-ST6-T02 ข้อความที่ยังไม่อ่าน (badge กระดิ่ง)' })
  unreadNotifications!: number;
}

export class DriverDeviceDto {
  @ApiProperty({ example: 'dev_0123456789abcdef0123456789abcdef' })
  id!: string;
  @ApiProperty({ enum: ['android', 'ios', 'web'] })
  platform!: string;
  @ApiProperty({ type: String, nullable: true, example: 'Samsung SM-A155F' })
  model!: string | null;
  @ApiProperty({ type: String, nullable: true, example: '14' })
  osVersion!: string | null;
  @ApiProperty({ example: '1.0.0' })
  appVersion!: string;
  @ApiProperty({
    enum: ['active', 'expired', 'revoked'],
    description:
      'active = ใช้ได้ · expired = ครบวันที่จำไว้ (ต้องเข้าสู่ระบบใหม่) · revoked = ถูกเพิกถอน/ออกจากระบบ',
  })
  status!: 'active' | 'expired' | 'revoked';
  @ApiProperty({ description: 'เลือก "จำเครื่องนี้ 30 วัน"' })
  remembered!: boolean;
  @ApiProperty({
    enum: ['otp', 'qr'],
    description: 'D-85 วิธีเข้าสู่ระบบล่าสุด: otp = วันจำคงที่ · qr = 90 วันนับจากใช้งานล่าสุด',
  })
  loginMethod!: 'otp' | 'qr';
  @ApiProperty({ type: String, format: 'date-time' })
  trustedUntil!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  lastSeenAt!: string | null;
  @ApiProperty({ type: String, format: 'date-time', description: 'เข้าสู่ระบบครั้งแรกเมื่อ' })
  createdAt!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  revokedAt!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    enum: ['admin', 'driver', 'system'],
    description:
      'ผู้เพิกถอน: admin = ผู้ใช้ของบริษัท · driver = คนขับออกจากระบบเอง · system = ตรวจพบ token ถูกใช้ซ้ำ',
  })
  revokedByKind!: 'admin' | 'driver' | 'system' | null;
  @ApiProperty({ type: String, nullable: true })
  revokeReason!: string | null;
}

export class DriverDeviceListDto {
  @ApiProperty({ type: [DriverDeviceDto], description: 'ใหม่สุดก่อน (รวมที่เพิกถอนแล้ว)' })
  data!: DriverDeviceDto[];
}

/** เหตุผลบังคับ ≥ 10 ตัวอักษร (เหมือนการเปลี่ยนสถานะคนขับ — ลง audit log) */
export class RevokeDriverDeviceDto extends MasterReasonDto {}

/** P2D-ST2-T05 ส่งลิงก์ติดตั้งแอป — ช่องทาง (ผู้รับ = ช่องทางที่บันทึกของคนขับเท่านั้น) */
export class SendDriverAppInstallDto {
  @ApiProperty({ enum: CHANNEL_KEYS, description: 'ช่องทาง' })
  @IsIn(CHANNEL_KEYS)
  channel!: ChannelKey;
}
