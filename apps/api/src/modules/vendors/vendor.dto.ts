import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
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
import { VENDOR_CREDIT_MAX, VENDOR_KINDS, type VendorKind } from '@tms/domain';
import { IsThaiTaxId } from '../../common/thai-tax-id';
import {
  CleanText,
  IsNullable,
  IsOptionalNotNull,
  MasterListQuery,
  NormalizeCode,
} from '../master/master-kit';

export { VENDOR_KINDS };
export type { VendorKind };

const CODE_RE = /^[A-Z0-9][A-Z0-9_\-./]{0,19}$/;

/** ฟิลด์ที่แก้ได้ (create / PATCH) — ช่องบังคับประกาศใน DTO ของแต่ละแบบ */
export class VendorFieldsDto {
  @ApiPropertyOptional({
    example: '0105548012345',
    nullable: true,
    type: String,
    description: 'เลขผู้เสียภาษี 13 หลัก (ตรวจ check digit) — ไม่บังคับ (spec/02 §7)',
  })
  @IsNullable()
  @IsThaiTaxId()
  taxId?: string | null;

  @ApiPropertyOptional({
    example: '00000',
    description:
      'รหัสสาขา 5 หลัก (00000 = สำนักงานใหญ่) — ใช้เมื่อมีเลขผู้เสียภาษี (ไม่ส่ง = 00000)',
  })
  @IsOptionalNotNull()
  @Matches(/^\d{5}$/)
  branchCode?: string;

  @ApiPropertyOptional({
    example: 30,
    minimum: 0,
    maximum: VENDOR_CREDIT_MAX,
    description: 'เครดิตเทอม (วัน) — 0 = เงินสด',
  })
  @IsOptionalNotNull()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(VENDOR_CREDIT_MAX)
  creditTermDays?: number;

  @ApiPropertyOptional({
    example: 'ค่าแรงเปลี่ยนชุดเกียร์ ฿6,500.00',
    nullable: true,
    type: String,
    maxLength: 300,
    description: 'ราคาตกลง / หมายเหตุ (ต้นแบบ "ราคาประจำ")',
  })
  @IsNullable()
  @CleanText()
  @IsString()
  @MaxLength(300)
  priceNote?: string | null;
}

export class CreateVendorDto extends VendorFieldsDto {
  @ApiProperty({ example: 'อู่ ช.เจริญการช่าง', maxLength: 200 })
  @CleanText()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name!: string;

  @ApiProperty({
    enum: VENDOR_KINDS,
    isArray: true,
    example: ['GARAGE'],
    description:
      'ประเภท ≥ 1 (spec/02 §7): GARAGE อู่ · TYRE_SHOP ร้านยาง · PARTS_SHOP ร้านอะไหล่ · FUEL_STATION ปั๊ม · INSURER ประกัน · TOWING รถยก · OTHER อื่น ๆ',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(VENDOR_KINDS.length)
  @ArrayUnique()
  @IsIn(VENDOR_KINDS, { each: true })
  kinds!: VendorKind[];

  @ApiPropertyOptional({
    example: 'VEN-0001',
    description: 'รหัส (ไม่ส่ง = ระบบออกให้ VEN-0001)',
  })
  @IsOptional()
  @NormalizeCode()
  @Matches(CODE_RE)
  code?: string;
}

export class UpdateVendorDto extends VendorFieldsDto {
  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptionalNotNull()
  @CleanText()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name?: string;

  @ApiPropertyOptional({ enum: VENDOR_KINDS, isArray: true })
  @IsOptionalNotNull()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(VENDOR_KINDS.length)
  @ArrayUnique()
  @IsIn(VENDOR_KINDS, { each: true })
  kinds?: VendorKind[];

  @ApiPropertyOptional({ example: 'VEN-0001' })
  @IsOptionalNotNull()
  @NormalizeCode()
  @Matches(CODE_RE)
  code?: string;
}

export class VendorListQuery extends MasterListQuery {
  @ApiPropertyOptional({ enum: VENDOR_KINDS, description: 'มีประเภทนี้' })
  @IsOptional()
  @IsIn(VENDOR_KINDS)
  kind?: VendorKind;

  @ApiPropertyOptional({
    description:
      'ผู้ขายที่เลือกเป็นอู่ของใบสั่งซ่อมได้ (อู่ / ร้านยาง / ร้านอะไหล่) — true = เฉพาะกลุ่มนี้',
  })
  @IsOptional()
  @IsIn(['true', 'false'])
  workshop?: 'true' | 'false';

  @ApiPropertyOptional({ description: 'ชื่อมีคำนี้' })
  @IsOptional()
  @CleanText()
  @IsString()
  @MaxLength(100)
  name?: string;
}

export class VendorStatsDto {
  @ApiProperty({
    example: '486200.00',
    description:
      'ยอดซื้อปีนี้ = ยอดรวมใบสั่งซ่อมที่ปิดงานปีนี้ (เวลาไทย) ที่ใช้ผู้ขายรายนี้ + มูลค่ารับน้ำมันเข้าถังบริษัทปีนี้ (ไม่นับที่ยกเลิก) — ยอดตามใบเสร็จรวม VAT · ยาง/อะไหล่ยังไม่ผูกผู้ขาย',
  })
  purchaseYtd!: string;
  @ApiProperty({ description: 'จำนวนใบสั่งซ่อมที่ใช้ผู้ขายรายนี้ (ไม่นับไม่อนุมัติ/ยกเลิก)' })
  workOrders!: number;
  @ApiProperty({
    nullable: true,
    type: Number,
    example: 3.2,
    description: 'ระยะเวลาซ่อมเฉลี่ย (วัน — รถเข้าอู่ถึงซ่อมเสร็จ) · null = ยังไม่มีข้อมูล',
  })
  avgRepairDays!: number | null;
  @ApiProperty({
    nullable: true,
    type: Number,
    description: 'คะแนนเฉลี่ย 1–5 — ยังไม่มีการให้คะแนนหลังปิดใบสั่งซ่อม (null เสมอ)',
  })
  rating!: number | null;
}

export class VendorDto {
  @ApiProperty({ example: 'ven_…' }) id!: string;
  @ApiProperty({ example: 'VEN-0001' }) code!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true, type: String }) taxId!: string | null;
  @ApiProperty({ nullable: true, type: String }) branchCode!: string | null;
  @ApiProperty({ enum: VENDOR_KINDS, isArray: true }) kinds!: VendorKind[];
  @ApiProperty({ description: '0 = เงินสด' }) creditTermDays!: number;
  @ApiProperty({ nullable: true, type: String }) priceNote!: string | null;
  @ApiProperty({ enum: ['active', 'inactive'] }) status!: 'active' | 'inactive';
  @ApiProperty({ type: VendorStatsDto }) stats!: VendorStatsDto;
  @ApiProperty() version!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class VendorPageDto {
  @ApiProperty({ type: [VendorDto] }) data!: VendorDto[];
  @ApiProperty({ nullable: true, type: String }) nextCursor!: string | null;
  @ApiProperty() hasMore!: boolean;
}

export class VendorKindCountDto {
  @ApiProperty() GARAGE!: number;
  @ApiProperty() TYRE_SHOP!: number;
  @ApiProperty() PARTS_SHOP!: number;
  @ApiProperty() FUEL_STATION!: number;
  @ApiProperty() INSURER!: number;
  @ApiProperty() TOWING!: number;
  @ApiProperty() OTHER!: number;
}

export class VendorSummaryDto {
  @ApiProperty({ description: 'ผู้ขายทั้งหมด (รวมที่ปิดใช้ — ตรงกับรายการ)' }) total!: number;
  @ApiProperty() inactive!: number;
  @ApiProperty({ description: 'อู่และร้านยาง (ต้นแบบการ์ด "อู่และร้านยาง")' })
  garagesAndTyre!: number;
  @ApiProperty({ type: VendorKindCountDto, description: 'จำนวนต่อประเภท (ตัวนับแท็บ)' })
  byKind!: VendorKindCountDto;
  @ApiProperty({
    example: '1286400.00',
    description: 'ยอดซื้อปีนี้รวมทุกผู้ขาย (ใบสั่งซ่อม + รับน้ำมันเข้าถัง)',
  })
  purchaseYtd!: string;
  @ApiProperty({ nullable: true, type: Number, description: 'คะแนนเฉลี่ย — ยังไม่มี (null)' })
  avgRating!: number | null;
}
