import { ApiProperty } from '@nestjs/swagger';

/** D-85 QR เข้าแอปคนขับ — ค่าจริงแสดงครั้งเดียวตอนสร้าง */
export class DriverLoginCodeDto {
  @ApiProperty({ example: 'dlc_0123456789abcdef0123456789abcdef' })
  id!: string;
  @ApiProperty({
    example: 'TMSDRV1:9f3kQ0b2m1yV8xR4tZ7wP6nL5cJ2hG1dS0aE3uI8oKk',
    description: 'ข้อความที่ใส่ใน QR (แสดงครั้งเดียว) — แอปคนขับอ่านได้เท่านั้น ไม่ใช่ URL',
  })
  qrPayload!: string;
  @ApiProperty({
    example: '40718265',
    description: 'รหัส 8 หลัก (แสดงครั้งเดียว) — คนขับพิมพ์ในแอปแทนการสแกนได้',
  })
  loginCode!: string;
  @ApiProperty({ type: String, format: 'date-time', description: 'หมดอายุ (10 นาทีหลังสร้าง)' })
  expiresAt!: string;
  @ApiProperty({
    example: 600,
    description: 'วินาทีที่เหลือตอนสร้าง — นับถอยหลังโดยไม่ขึ้นกับนาฬิกาเครื่อง',
  })
  expiresInSeconds!: number;
}

export class DriverLoginCodeStatusDto {
  @ApiProperty({ example: 'dlc_0123456789abcdef0123456789abcdef' })
  id!: string;
  @ApiProperty({
    enum: ['pending', 'used', 'expired', 'cancelled'],
    description:
      'pending = รอคนขับใช้ · used = คนขับเข้าแอปแล้ว · expired = เกิน 10 นาที · cancelled = ออกใบใหม่แทน / ปิดใช้คนขับ / เพิกถอนเครื่อง / เปลี่ยนเบอร์',
  })
  status!: 'pending' | 'used' | 'expired' | 'cancelled';
  @ApiProperty({ type: String, format: 'date-time' })
  expiresAt!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  usedAt!: string | null;
  @ApiProperty({ type: String, nullable: true, example: 'dev_0123456789abcdef0123456789abcdef' })
  deviceId!: string | null;
  @ApiProperty({ type: String, nullable: true, example: 'Samsung SM-A155F' })
  deviceModel!: string | null;
}

export class DriverLoginCodeStateDto {
  @ApiProperty({
    type: DriverLoginCodeStatusDto,
    nullable: true,
    description: 'ใบล่าสุดของคนขับ (null = ยังไม่เคยสร้าง) — ไม่มีค่า QR/รหัส',
  })
  latest!: DriverLoginCodeStatusDto | null;
}
