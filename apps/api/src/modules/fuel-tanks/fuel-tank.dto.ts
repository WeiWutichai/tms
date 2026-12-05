import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateBy,
} from 'class-validator';
import { TANK_MOVEMENT_TYPES, TANK_REASON_MIN, type TankMovementType } from '@tms/domain';
import { CleanText } from '../master/master-kit';

/** ลิตร numeric(10,2) */
const LITERS = /^\d{1,8}(\.\d{1,2})?$/;
/** ราคา/ลิตร numeric(14,4) — ไม่เกิน 9,999.9999 บาท/ลิตร (ยอด = ลิตร × ราคา ต้องอยู่ใน numeric(14,2)) */
const PRICE = /^\d{1,4}(\.\d{1,4})?$/;
/** % ค่าเผื่อ numeric(5,2) ≤ 100 */
const PCT = /^(100(\.0{1,2})?|\d{1,2}(\.\d{1,2})?)$/;
const FUEL_TYPES = ['DIESEL', 'GASOLINE', 'NGV', 'LPG', 'EV', 'HYBRID'] as const;
const csv = (values: readonly string[]) =>
  new RegExp(`^(${values.join('|')})(,(${values.join('|')}))*$`);

/** เหตุผล 10–500 ตัวอักษร (ยกเลิก / ปรับยอดตามวัด) */
const IsReason = () =>
  ValidateBy({
    name: 'reason',
    validator: {
      validate: (v: unknown) =>
        typeof v === 'string' && v.trim().length >= TANK_REASON_MIN && v.length <= 500,
      defaultMessage: () => `reason must be ${TANK_REASON_MIN}–500 characters`,
    },
  });

// ---------- ถัง ----------

/** ตั้งค่าถังน้ำมัน (spec/06 FLT-J `FuelTank`) — ยอดยกมาไม่บังคับ (ต้องมีราคา/ลิตรเมื่อระบุ) */
export class CreateFuelTankDto {
  @ApiProperty({ maxLength: 100, example: 'ถังน้ำมันบริษัท' })
  @CleanText()
  @IsString()
  @MaxLength(100)
  name!: string;

  @ApiProperty({ example: '20000.00', description: 'ความจุ (ลิตร)' })
  @Matches(LITERS, { message: 'capacityL must be liters with up to 2 decimals' })
  capacityL!: string;

  @ApiPropertyOptional({
    enum: FUEL_TYPES,
    description: 'ชนิดน้ำมันในถัง — ไม่ตรงกับรถที่จ่ายให้ = บันทึกน้ำมันเตือนผิดปกติ',
  })
  @IsOptional()
  @IsIn([...FUEL_TYPES])
  fuelType?: string;

  @ApiPropertyOptional({
    example: '20.00',
    description: 'ค่าเผื่อส่วนต่าง (ลิตร) — ค่าเริ่ม 20.00',
  })
  @IsOptional()
  @Matches(LITERS, { message: 'toleranceL must be liters with up to 2 decimals' })
  toleranceL?: string;

  @ApiPropertyOptional({
    example: '0.50',
    description:
      'ค่าเผื่อส่วนต่าง (% ของลิตรที่จ่ายออกตั้งแต่วัดครั้งก่อน) — ใช้ค่าที่มากกว่า · ค่าเริ่ม 0.50',
  })
  @IsOptional()
  @Matches(PCT, { message: 'tolerancePct must be 0–100 with up to 2 decimals' })
  tolerancePct?: string;

  @ApiPropertyOptional({ example: '4600.00', description: 'ยอดยกมา (ลิตร)' })
  @IsOptional()
  @Matches(LITERS, { message: 'openingLiters must be liters with up to 2 decimals' })
  openingLiters?: string;

  @ApiPropertyOptional({
    example: '31.4200',
    description: 'ต้นทุน/ลิตร ของยอดยกมา (บังคับเมื่อมียอดยกมา)',
  })
  @IsOptional()
  @Matches(PRICE, { message: 'openingPricePerLiter must be ≤ 9999.9999 with up to 4 decimals' })
  openingPricePerLiter?: string;
}

/** แก้ชื่อ/ความจุ/ค่าเผื่อ (spec/06 FLT-Q "ค่าเผื่อถังน้ำมัน — หน้าถัง") */
export class UpdateFuelTankDto {
  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @CleanText()
  @IsString()
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional({ example: '20000.00' })
  @IsOptional()
  @Matches(LITERS, { message: 'capacityL must be liters with up to 2 decimals' })
  capacityL?: string;

  @ApiPropertyOptional({ enum: FUEL_TYPES, nullable: true })
  @IsOptional()
  @IsIn([...FUEL_TYPES])
  fuelType?: string;

  @ApiPropertyOptional({ example: '20.00' })
  @IsOptional()
  @Matches(LITERS, { message: 'toleranceL must be liters with up to 2 decimals' })
  toleranceL?: string;

  @ApiPropertyOptional({ example: '0.50' })
  @IsOptional()
  @Matches(PCT, { message: 'tolerancePct must be 0–100 with up to 2 decimals' })
  tolerancePct?: string;
}

export class FuelTankLastDipDto {
  @ApiProperty({ format: 'date-time' }) measuredAt!: string;
  @ApiProperty({ example: '12120.00' }) measuredLiters!: string;
  @ApiProperty({ example: '40.00', description: 'วัดได้ − ยอดตามระบบ' }) varianceLiters!: string;
  @ApiProperty() flagged!: boolean;
}

export class FuelTankTabCountsDto {
  @ApiProperty({ description: 'ทั้งหมด (รวมแถวที่ยกเลิก — ตรงกับรายการ)' }) all!: number;
  @ApiProperty({ description: 'รับเข้าถัง (รวมยอดยกมา)' }) in!: number;
  @ApiProperty({ description: 'จ่ายออก' }) out!: number;
  @ApiProperty({ description: 'กระทบยอด (วัดยอด)' }) meas!: number;
  @ApiProperty({ description: 'ส่วนต่างผิดปกติ (ไม่นับที่ยกเลิก)' }) flag!: number;
}

export class FuelTankDto {
  @ApiProperty({ example: 'ftnk_…' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true, type: String, enum: FUEL_TYPES }) fuelType!: string | null;
  @ApiProperty({ example: '20000.00' }) capacityL!: string;
  @ApiProperty({ example: '20.00' }) toleranceL!: string;
  @ApiProperty({ example: '0.50' }) tolerancePct!: string;
  @ApiProperty({
    example: '12080.00',
    description: 'คงเหลือตามระบบ = รับ/ยกมา − จ่าย + ส่วนต่างที่ปรับยอดแล้ว (FLT-181)',
  })
  bookLiters!: string;
  @ApiProperty({
    nullable: true,
    type: String,
    example: '31.6429',
    description: 'ต้นทุนเฉลี่ย/ลิตร แบบ moving average (FLT-180) — null = ยังไม่มีการรับเข้า',
  })
  avgCostPerLiter!: string | null;
  @ApiProperty({ nullable: true, type: FuelTankLastDipDto }) lastDip!: FuelTankLastDipDto | null;
  @ApiProperty({ example: '2026-12', description: 'เดือนของตัวเลข "เดือนนี้" (เวลาไทย)' })
  month!: string;
  @ApiProperty({ example: '6000.00', description: 'รับเข้าเดือนนี้ (ลิตร — ไม่นับยอดยกมา)' })
  receivedThisMonthL!: string;
  @ApiProperty({ example: '1610.00', description: 'จ่ายออกเดือนนี้ (ลิตร)' })
  dispensedThisMonthL!: string;
  @ApiProperty({
    example: '170.00',
    description:
      'น้ำมันสูญหายเดือนนี้ (ลิตร) = −Σ ส่วนต่างของการวัดที่ปรับยอดแล้วในเดือน (ไม่นับที่ยกเลิก) · ลบ = เกิน (FLT-183)',
  })
  lossThisMonthL!: string;
  @ApiProperty({
    example: '5408.39',
    description:
      'ค่าใช้จ่ายน้ำมันสูญหายเดือนนี้ (บาท) = Σ lossAmount ของการวัดที่ปรับยอดแล้วในเดือน · ลบ = gain (FLT-183)',
  })
  lossThisMonthAmount!: string;
  @ApiProperty({ description: 'การวัดที่ส่วนต่างผิดปกติและยังไม่ปรับยอด (badge เมนู)' })
  flaggedOpen!: number;
  @ApiProperty({ type: FuelTankTabCountsDto }) counts!: FuelTankTabCountsDto;
  @ApiProperty() version!: number;
}

export class FuelTankListDto {
  @ApiProperty({ type: [FuelTankDto] }) data!: FuelTankDto[];
}

// ---------- รายการ ----------

export class FuelTankMovementListQuery {
  @ApiPropertyOptional({ minimum: 1, maximum: 200, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @ApiPropertyOptional({ description: 'ค่า nextCursor จากหน้าก่อน' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  cursor?: string;

  @ApiPropertyOptional({
    enum: ['-occurredAt'],
    default: '-occurredAt',
    description: 'เวลาเกิดใหม่สุดก่อน (ค่าเดียว)',
  })
  @IsOptional()
  @IsIn(['-occurredAt'])
  sort?: string;

  @ApiPropertyOptional({
    description: 'ชนิด คั่นด้วย , (OPENING, RECEIVE, DISPENSE, DIP) — แท็บของหน้า',
    example: 'OPENING,RECEIVE',
  })
  @IsOptional()
  @Matches(csv(TANK_MOVEMENT_TYPES))
  type?: string;

  @ApiPropertyOptional({ description: 'true = เฉพาะการวัดที่ส่วนต่างผิดปกติ (ไม่นับที่ยกเลิก)' })
  @IsOptional()
  @IsIn(['true', 'false'])
  flagged?: string;

  @ApiPropertyOptional({ description: 'ค้นผู้ขาย / ทะเบียนรถ (บางส่วน)' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;
}

/** รับน้ำมันเข้าถัง (ต้นแบบ cfTank('in'): ผู้ขาย · ลิตร · ฿/ลิตร · เลขใบกำกับ) */
export class CreateTankReceiptDto {
  @ApiProperty({ example: '6000.00' })
  @Matches(LITERS, { message: 'liters must be liters with up to 2 decimals' })
  liters!: string;

  @ApiProperty({ example: '31.94', description: 'ราคาซื้อ บาท/ลิตร (≤ 4 ตำแหน่ง)' })
  @Matches(PRICE, { message: 'pricePerLiter must be ≤ 9999.9999 with up to 4 decimals' })
  pricePerLiter!: string;

  @ApiPropertyOptional({
    example: 'ven_…',
    description:
      'ผู้ขาย (ทะเบียนผู้ขาย — ใช้งานอยู่ + ประเภท FUEL_STATION) · ต้องส่ง vendorId หรือ vendorName อย่างใดอย่างหนึ่ง',
  })
  @IsOptional()
  @IsString()
  vendorId?: string;

  @ApiPropertyOptional({
    maxLength: 200,
    example: 'PTT สาขาบางนา กม.5',
    deprecated: true,
    description: 'ชื่อผู้ขายพิมพ์เอง (เลิกใช้ — ใช้ vendorId) · ส่ง vendorId แล้วไม่ต้องส่ง',
  })
  @IsOptional()
  @CleanText()
  @IsString()
  @MaxLength(200)
  vendorName?: string;

  @ApiProperty({ maxLength: 100, example: 'IV6912-00412', description: 'เลขใบกำกับ' })
  @CleanText()
  @IsString()
  @MaxLength(100)
  docNo!: string;

  @ApiPropertyOptional({ format: 'date-time', description: 'เวลารับเข้า (ค่าเริ่ม = ตอนนี้)' })
  @IsOptional()
  @IsISO8601({ strict: true })
  receivedAt?: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @CleanText()
  @IsString()
  @MaxLength(500)
  note?: string;
}

/** จ่ายน้ำมันให้รถ (ต้นแบบ cfTank('out'): รถ · ลิตร · เลขไมล์) → บันทึกน้ำมันของรถ source COMPANY_TANK */
export class CreateTankDispenseDto {
  @ApiProperty({ example: 'veh_…', description: 'รถบริษัทเท่านั้น' })
  @IsString()
  vehicleId!: string;

  @ApiProperty({ example: '180.00' })
  @Matches(LITERS, { message: 'liters must be liters with up to 2 decimals' })
  liters!: string;

  @ApiProperty({ example: 125400, description: 'เลขไมล์รถ (กม.)' })
  @IsNumber({ maxDecimalPlaces: 1 })
  @Min(0)
  @Max(99_999_999)
  odometerKm!: number;

  @ApiPropertyOptional({ example: 'drv_…', description: 'คนขับที่รับน้ำมัน' })
  @IsOptional()
  @IsString()
  driverId?: string;

  @ApiPropertyOptional({ format: 'date-time', description: 'เวลาจ่าย (ค่าเริ่ม = ตอนนี้)' })
  @IsOptional()
  @IsISO8601({ strict: true })
  dispensedAt?: string;

  @ApiPropertyOptional({
    example: '12340.00',
    description:
      'มิเตอร์หัวจ่ายก่อนจ่าย (ไม่บังคับ — ใส่คู่กับ meterAfter; หลัง − ก่อน = ลิตร ± 0.5)',
  })
  @IsOptional()
  @Matches(/^\d{1,10}(\.\d{1,2})?$/, { message: 'meterBefore must have up to 2 decimals' })
  meterBefore?: string;

  @ApiPropertyOptional({ example: '12520.00' })
  @IsOptional()
  @Matches(/^\d{1,10}(\.\d{1,2})?$/, { message: 'meterAfter must have up to 2 decimals' })
  meterAfter?: string;

  @ApiPropertyOptional({
    description:
      'เติมเต็มถังรถ (คิด กม./ลิตร — spec/06 FuelTransaction.fullTank) · ไม่ส่ง = true · ฟอร์มเว็บส่ง false (ต้นแบบไม่มีช่อง)',
  })
  @IsOptional()
  @IsBoolean()
  isFullTank?: boolean;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @CleanText()
  @IsString()
  @MaxLength(500)
  note?: string;
}

/** บันทึกวัดยอดถัง (ต้นแบบ cfTank('meas'): ปริมาณที่วัดได้ · หมายเหตุ) */
export class CreateTankDipDto {
  @ApiProperty({ example: '12120.00', description: 'ปริมาณที่วัดได้ (ลิตร)' })
  @Matches(LITERS, { message: 'measuredLiters must be liters with up to 2 decimals' })
  measuredLiters!: string;

  @ApiPropertyOptional({ format: 'date-time', description: 'เวลาวัด (ค่าเริ่ม = ตอนนี้)' })
  @IsOptional()
  @IsISO8601({ strict: true })
  measuredAt?: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @CleanText()
  @IsString()
  @MaxLength(500)
  note?: string;
}

/** ปรับยอดตามวัด / ยกเลิกรายการ — เหตุผลบังคับ */
export class TankReasonDto {
  @ApiProperty({
    minLength: TANK_REASON_MIN,
    maxLength: 500,
    example: 'วัดซ้ำแล้วยอดตรง ปรับตามจริง',
  })
  @CleanText()
  @IsReason()
  reason!: string;
}

export class TankMovementVehicleDto {
  @ApiProperty({ example: 'veh_…' }) id!: string;
  @ApiProperty({ example: '70-1234' }) plate!: string;
  @ApiProperty({ example: 'TH-10' }) plateProvince!: string;
}

export class TankMovementFuelLogDto {
  @ApiProperty({ example: 'fuel_…' }) id!: string;
  @ApiProperty({ example: 'FX-2612-0001' }) logNo!: string;
  @ApiProperty({ enum: ['PENDING', 'APPROVED', 'REJECTED'] }) status!: string;
}

export class FuelTankMovementDto {
  @ApiProperty({ example: 'ftmv_…' }) id!: string;
  @ApiProperty({ example: 'TK-0001' }) movementNo!: string;
  @ApiProperty({ example: 'ftnk_…' }) tankId!: string;
  @ApiProperty({
    enum: TANK_MOVEMENT_TYPES,
    description: 'OPENING ยอดยกมา · RECEIVE รับเข้าถัง · DISPENSE จ่ายออก · DIP วัดยอด',
  })
  type!: TankMovementType;
  @ApiProperty({ format: 'date-time' }) occurredAt!: string;
  @ApiProperty({ nullable: true, type: String, example: '180.00' }) liters!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: '31.9400',
    description: 'รับเข้า/ยกมา = ราคาซื้อ · จ่ายออก = ต้นทุนเฉลี่ย ณ เวลาจ่าย',
  })
  pricePerLiter!: string | null;
  @ApiProperty({ nullable: true, type: String, example: '5749.20' }) amount!: string | null;
  @ApiProperty({ nullable: true, type: String, example: 'ven_…' }) vendorId!: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'ชื่อผู้ขาย ณ ตอนบันทึก' })
  vendorName!: string | null;
  @ApiProperty({ nullable: true, type: String }) docNo!: string | null;
  @ApiProperty({ nullable: true, type: TankMovementVehicleDto })
  vehicle!: TankMovementVehicleDto | null;
  @ApiProperty({ nullable: true, type: String, example: 'drv_…' }) driverId!: string | null;
  @ApiProperty({ nullable: true, type: String }) driverName!: string | null;
  @ApiProperty({ nullable: true, type: Number }) odometerKm!: number | null;
  @ApiProperty({ nullable: true, type: String }) meterBefore!: string | null;
  @ApiProperty({ nullable: true, type: String }) meterAfter!: string | null;
  @ApiProperty({ description: 'มิเตอร์หัวจ่ายไม่ต่อเนื่องกับรายการก่อน (FLT-185 — เตือน)' })
  meterGap!: boolean;
  @ApiProperty({
    nullable: true,
    type: TankMovementFuelLogDto,
    description: 'บันทึกน้ำมันของรถที่สร้างจากการจ่ายครั้งนี้',
  })
  fuelLog!: TankMovementFuelLogDto | null;
  @ApiProperty({ nullable: true, type: String, description: 'วัดยอด: ยอดตามระบบ ณ เวลาวัด' })
  bookLiters!: string | null;
  @ApiProperty({ nullable: true, type: String }) measuredLiters!: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'วัดได้ − ยอดตามระบบ' })
  varianceLiters!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'เกณฑ์ = max(ค่าเผื่อลิตร, ค่าเผื่อ % × ลิตรที่จ่ายตั้งแต่วัดครั้งก่อน)',
  })
  thresholdLiters!: string | null;
  @ApiProperty({ description: 'ส่วนต่างเกินเกณฑ์' }) flagged!: boolean;
  @ApiProperty({ description: 'ปรับยอดตามวัดแล้ว (ส่วนต่างเข้ายอดตามระบบ)' }) reconciled!: boolean;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) reconciledAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) reconciledByName!: string | null;
  @ApiProperty({ nullable: true, type: String }) reconcileReason!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: '31.8141',
    description: 'ปรับยอดแล้ว: ต้นทุนเฉลี่ย/ลิตร ณ เวลาวัด ที่ใช้คิดมูลค่าส่วนต่าง (FLT-183)',
  })
  lossCostPerLiter!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: '6680.96',
    description:
      'ปรับยอดแล้ว: ค่าใช้จ่ายน้ำมันสูญหายของเดือนที่วัด = −ส่วนต่าง × ต้นทุนเฉลี่ย (บวก = สูญหาย · ลบ = gain) — ยกเลิกการวัด = ไม่นับ',
  })
  lossAmount!: string | null;
  @ApiProperty({ nullable: true, type: String }) note!: string | null;
  @ApiProperty() voided!: boolean;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) voidedAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) voidedByName!: string | null;
  @ApiProperty({ nullable: true, type: String }) voidReason!: string | null;
  @ApiProperty({ nullable: true, type: String }) createdByName!: string | null;
  @ApiProperty({ format: 'date-time', description: 'เวลาที่ระบบรับ (receivedAt)' })
  createdAt!: string;
  @ApiProperty({
    enum: ['reconcile', 'void'],
    isArray: true,
    description: 'สิ่งที่ทำได้ตอนนี้ (ไม่รวมสิทธิ์ผู้เรียก)',
  })
  actions!: ('reconcile' | 'void')[];
  @ApiProperty() version!: number;
}

export class FuelTankMovementPageDto {
  @ApiProperty({ type: [FuelTankMovementDto] }) data!: FuelTankMovementDto[];
  @ApiProperty({ nullable: true, type: String }) nextCursor!: string | null;
  @ApiProperty() hasMore!: boolean;
}

// ---------- ค่าใช้จ่ายน้ำมันสูญหาย (FLT-183) ----------

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export class FuelTankLossQuery {
  @ApiPropertyOptional({
    example: '2026-07',
    description: 'เดือนแรก (YYYY-MM เวลาไทย) — ค่าเริ่ม = เดือนนี้',
  })
  @IsOptional()
  @Matches(MONTH, { message: 'from must be YYYY-MM' })
  from?: string;

  @ApiPropertyOptional({
    example: '2026-12',
    description:
      'เดือนสุดท้าย (รวม) — ค่าเริ่ม = เดือนนี้ (หรือ from ถ้าเลยเดือนนี้) · ช่วงไม่เกิน 24 เดือน',
  })
  @IsOptional()
  @Matches(MONTH, { message: 'to must be YYYY-MM' })
  to?: string;

  @ApiPropertyOptional({ example: 'ftnk_…', description: 'เฉพาะถังนี้' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  tankId?: string;
}

export class FuelTankLossRowDto {
  @ApiProperty({ example: '2026-12' }) month!: string;
  @ApiProperty({ example: 'ftnk_…' }) tankId!: string;
  @ApiProperty() tankName!: string;
  @ApiProperty({ description: 'จำนวนการวัดที่ปรับยอดแล้ว' }) dips!: number;
  @ApiProperty({ example: '170.00', description: 'ลิตรสูญหาย (ลบ = เกิน)' }) lossLiters!: string;
  @ApiProperty({ example: '5408.39', description: 'ค่าใช้จ่ายน้ำมันสูญหาย (บาท — ลบ = gain)' })
  lossAmount!: string;
  @ApiProperty({ description: 'การวัดที่ปรับยอดก่อนมีการคิดมูลค่า (ไม่มีมูลค่า — นับเป็น 0)' })
  unvalued!: number;
}

export class FuelTankLossListDto {
  @ApiProperty({ example: '2026-12' }) from!: string;
  @ApiProperty({ example: '2026-12' }) to!: string;
  @ApiProperty({ type: [FuelTankLossRowDto], description: 'ต่อเดือนต่อถัง (มีรายการเท่านั้น)' })
  data!: FuelTankLossRowDto[];
  @ApiProperty({ example: '170.00' }) totalLossLiters!: string;
  @ApiProperty({ example: '5408.39' }) totalLossAmount!: string;
}
