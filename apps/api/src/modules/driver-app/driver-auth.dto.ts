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

/** P2-ST2-T01 DTO ของการเข้าสู่ระบบแอปคนขับ (docs/04 E2 M1 · spec/04 §8 DRV-M1) */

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

export class DriverOtpVerifyDto {
  @ApiProperty({ example: '0812345678', description: 'เบอร์เดียวกับที่ขอรหัส' })
  @IsString()
  @MaxLength(20)
  phone!: string;

  @ApiProperty({ example: '123456', description: 'รหัส 6 หลักจาก SMS' })
  @IsString()
  @Matches(/^\d{6}$/)
  code!: string;

  @ApiProperty({ type: DriverDeviceInputDto })
  @ValidateNested()
  @Type(() => DriverDeviceInputDto)
  device!: DriverDeviceInputDto;

  @ApiPropertyOptional({
    default: true,
    description: '"จำเครื่องนี้ 30 วัน" (ต้นแบบ M1) — false = จำถึงสิ้นกะ 12 ชั่วโมง',
  })
  @IsOptional()
  @IsBoolean()
  remember?: boolean;
}

export class DriverSelectTenantDto {
  @ApiProperty({
    description:
      '`selectionToken` จาก `POST /v1/driver-auth/otp/verify` (อายุ 5 นาที ใช้ครั้งเดียว)',
  })
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{20,200}$/)
  selectionToken!: string;

  @ApiProperty({ example: 'ten_0123456789abcdef0123456789abcdef', description: 'บริษัทที่เลือก' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  tenantId!: string;
}

export class DriverRefreshDto {
  @ApiProperty({ description: 'refresh token ล่าสุดของเครื่องนี้ (หมุนทุกครั้งที่ต่ออายุ)' })
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{20,200}$/)
  refreshToken!: string;

  @ApiProperty({ description: 'installationId เดิมของเครื่อง — ไม่ตรง = ต้อง OTP ใหม่' })
  @IsString()
  @Matches(/^[A-Za-z0-9._:-]{8,100}$/)
  installationId!: string;

  @ApiPropertyOptional({
    example: '1.0.1',
    description: 'เวอร์ชันแอปปัจจุบัน (อัปเดตในรายการเครื่อง)',
  })
  @IsOptional()
  @IsString()
  @Matches(/^\d{1,4}\.\d{1,4}\.\d{1,6}([-+][0-9A-Za-z.-]{1,30})?$/)
  appVersion?: string;
}

export class DriverLogoutDto {
  @ApiProperty({ description: 'refresh token ของเครื่องนี้' })
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{20,200}$/)
  refreshToken!: string;
}

export class DriverTenantRefDto {
  @ApiProperty({ example: 'ten_0123456789abcdef0123456789abcdef' })
  id!: string;
  @ApiProperty({ example: 'ศรีไทยขนส่ง' })
  name!: string;
}

export class DriverTenantChoiceDto extends DriverTenantRefDto {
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
    description: 'จำเครื่องถึงเวลานี้ — หลังจากนั้นต้อง OTP ใหม่ (ต่ออายุ token ไม่ยืดวัน)',
  })
  trustedUntil!: string;
}

export class DriverAuthResultDto {
  @ApiProperty({
    enum: ['authenticated', 'select_tenant'],
    description:
      '`authenticated` = ได้ token แล้ว · `select_tenant` = เบอร์อยู่หลายบริษัท → เลือกด้วย `POST /v1/driver-auth/select-tenant`',
  })
  status!: 'authenticated' | 'select_tenant';

  @ApiPropertyOptional({ description: 'access token (JWT 15 นาที · scope `driver` เท่านั้น)' })
  accessToken?: string;
  @ApiPropertyOptional({ enum: ['Bearer'] })
  tokenType?: 'Bearer';
  @ApiPropertyOptional({ example: 900, description: 'อายุ access token (วินาที)' })
  expiresIn?: number;
  @ApiPropertyOptional({
    description:
      'refresh token ของเครื่องนี้ (แสดงครั้งเดียว · หมุนทุกครั้งที่ต่ออายุ · server เก็บแค่ hash)',
  })
  refreshToken?: string;
  @ApiPropertyOptional({ type: DriverSessionDeviceDto })
  device?: DriverSessionDeviceDto;
  @ApiPropertyOptional({ type: DriverProfileDto })
  driver?: DriverProfileDto;
  @ApiPropertyOptional({ type: DriverTenantRefDto })
  tenant?: DriverTenantRefDto;

  @ApiPropertyOptional({ description: 'ใช้ครั้งเดียว อายุ 5 นาที (เฉพาะ `select_tenant`)' })
  selectionToken?: string;
  @ApiPropertyOptional({ example: 300, description: 'อายุ selectionToken (วินาที)' })
  selectionExpiresIn?: number;
  @ApiPropertyOptional({
    type: [DriverTenantChoiceDto],
    description: 'บริษัทที่เบอร์นี้เป็นคนขับและเข้าแอปได้ (เฉพาะ `select_tenant`)',
  })
  tenants?: DriverTenantChoiceDto[];
}

export class DriverMeDto {
  @ApiProperty({ type: DriverProfileDto })
  driver!: DriverProfileDto;
  @ApiProperty({ type: DriverTenantRefDto })
  tenant!: DriverTenantRefDto;
  @ApiProperty({ type: DriverSessionDeviceDto })
  device!: DriverSessionDeviceDto;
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
      'active = ใช้ได้ · expired = ครบวันที่จำไว้ (ต้อง OTP ใหม่) · revoked = ถูกเพิกถอน/ออกจากระบบ',
  })
  status!: 'active' | 'expired' | 'revoked';
  @ApiProperty({ description: 'เลือก "จำเครื่องนี้ 30 วัน"' })
  remembered!: boolean;
  @ApiProperty({ type: String, format: 'date-time' })
  trustedUntil!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  lastSeenAt!: string | null;
  @ApiProperty({ type: String, format: 'date-time', description: 'เข้าสู่ระบบด้วย OTP เมื่อ' })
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
