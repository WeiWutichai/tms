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
import {
  FUEL_ANOMALIES,
  FUEL_ENTRY_TYPES,
  FUEL_SOURCES,
  FUEL_STATUSES,
  type FuelAnomaly,
  type FuelEntryType,
  type FuelSource,
  type FuelStatus,
} from '@tms/domain';
import { CleanText } from '../master/master-kit';
import { OWNERSHIPS, type OwnershipKind } from '../vehicles/vehicle.dto';

const MONEY = /^\d{1,12}(\.\d{1,2})?$/;
/** ลิตร / ราคาต่อลิตร — numeric(10,2) */
const QTY = /^\d{1,8}(\.\d{1,2})?$/;
const csv = (values: readonly string[]) =>
  new RegExp(`^(${values.join('|')})(,(${values.join('|')}))*$`);

/** ข้อความเหตุผล 10–500 ตัวอักษร — error เดียวต่อช่อง (แบบเงินเบิก) */
const IsReason = () =>
  ValidateBy({
    name: 'reason',
    validator: {
      validate: (v: unknown) => typeof v === 'string' && v.length >= 10 && v.length <= 500,
      defaultMessage: () => 'reason must be 10–500 characters',
    },
  });

export class FuelLogListQuery {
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
    enum: ['-filledAt'],
    default: '-filledAt',
    description: 'วันที่เติมใหม่สุดก่อน (ค่าเดียว)',
  })
  @IsOptional()
  @IsIn(['-filledAt'])
  sort?: string;

  @ApiPropertyOptional({
    description: 'ประเภท คั่นด้วย , (FUEL, TOLL, FINE, PARKING, OTHER) — แท็บของหน้า',
    example: 'FINE,PARKING',
  })
  @IsOptional()
  @Matches(csv(FUEL_ENTRY_TYPES))
  entryType?: string;

  @ApiPropertyOptional({ description: 'สถานะ คั่นด้วย , (PENDING, APPROVED, REJECTED)' })
  @IsOptional()
  @Matches(csv(FUEL_STATUSES))
  status?: string;

  @ApiPropertyOptional({ description: 'ที่มา คั่นด้วย , (MANUAL, DRIVER_APP, CASH_ADVANCE, …)' })
  @IsOptional()
  @Matches(csv(FUEL_SOURCES))
  source?: string;

  @ApiPropertyOptional({
    description: 'true = เฉพาะรายการผิดปกติ (ระบบตรวจพบ หรือถูกแจ้งผิดปกติ/ตีกลับ)',
  })
  @IsOptional()
  @IsIn(['true', 'false'])
  anomaly?: string;

  @ApiPropertyOptional({
    description:
      'true = เฉพาะรายการที่เกี่ยวกับเงินเบิก (ผูกเงินเบิก หรือมาจากการเคลียร์ — ป้ายที่มา "เบิกเงิน") · false = ไม่เกี่ยว',
  })
  @IsOptional()
  @IsIn(['true', 'false'])
  advance?: string;

  @ApiPropertyOptional({ description: 'ค้นทะเบียน (บางส่วน)' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  plate?: string;

  @ApiPropertyOptional({ description: 'ค้นชื่อคนขับ (บางส่วน)' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  driver?: string;

  @ApiPropertyOptional({ description: 'ค้นปั๊ม / ผู้ขาย (บางส่วน)' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  station?: string;

  @ApiPropertyOptional({
    format: 'date-time',
    description: 'เวลาที่เติมตั้งแต่ (รวม) — เช่น `from` ของ /fuel-logs/summary',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  filledFrom?: string;

  @ApiPropertyOptional({ format: 'date-time', description: 'เวลาที่เติมก่อน (ไม่รวม)' })
  @IsOptional()
  @IsISO8601({ strict: true })
  filledTo?: string;

  @ApiPropertyOptional({ example: 'veh_…' })
  @IsOptional()
  @IsString()
  vehicleId?: string;

  @ApiPropertyOptional({ example: 'drv_…' })
  @IsOptional()
  @IsString()
  driverId?: string;

  @ApiPropertyOptional({ example: 'cadv_…' })
  @IsOptional()
  @IsString()
  cashAdvanceId?: string;
}

/** บันทึกเติมน้ำมัน / ค่าใช้จ่ายด้วยมือ (ต้นแบบ v4 `fuel` "บันทึกเติมน้ำมัน") */
export class CreateFuelLogDto {
  @ApiProperty({ example: 'veh_…' })
  @IsString()
  vehicleId!: string;

  @ApiPropertyOptional({ example: 'drv_…', description: 'คนขับที่เติม/จ่าย' })
  @IsOptional()
  @IsString()
  driverId?: string;

  @ApiPropertyOptional({ example: 'trp_…', description: 'เที่ยวที่เกี่ยว (รถต้องตรงกับเที่ยว)' })
  @IsOptional()
  @IsString()
  tripId?: string;

  @ApiProperty({ enum: FUEL_ENTRY_TYPES, description: 'รายการที่ไม่ใช่น้ำมันใช้แค่ amount' })
  @IsIn([...FUEL_ENTRY_TYPES])
  entryType!: FuelEntryType;

  @ApiProperty({ format: 'date-time', description: 'เวลาที่เติม/จ่ายจริง — อนาคตไม่ได้' })
  @IsISO8601({ strict: true })
  filledAt!: string;

  @ApiPropertyOptional({ example: '62.00', description: 'ลิตร (เฉพาะน้ำมัน)' })
  @IsOptional()
  @Matches(QTY, { message: 'liters must be a number with up to 2 decimals' })
  liters?: string;

  @ApiPropertyOptional({ example: '31.94', description: 'บาท/ลิตร (เฉพาะน้ำมัน)' })
  @IsOptional()
  @Matches(QTY, { message: 'pricePerLiter must be a number with up to 2 decimals' })
  pricePerLiter?: string;

  @ApiProperty({
    example: '1980.28',
    description: 'ยอดรวมตามใบเสร็จ (บังคับ — เก็บตามที่กรอก ไม่แยก VAT)',
  })
  @Matches(MONEY, { message: 'amount must be money (2 decimals)' })
  amount!: string;

  @ApiPropertyOptional({
    example: 'DIESEL',
    description: 'ชนิดน้ำมัน (เฉพาะน้ำมัน) — ไม่ตรงกับรถ = เตือนผิดปกติ',
  })
  @IsOptional()
  @IsIn(['DIESEL', 'GASOLINE', 'NGV', 'LPG', 'EV', 'HYBRID'])
  fuelType?: string;

  @ApiPropertyOptional({ example: 125400, description: 'เลขไมล์ (กม.)' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 1 })
  @Min(0)
  @Max(99_999_999)
  odometerKm?: number;

  @ApiPropertyOptional({
    default: false,
    description: 'เติมเต็มถัง — ใช้คิด กม./ลิตร (เฉพาะน้ำมัน)',
  })
  @IsOptional()
  @IsBoolean()
  isFullTank?: boolean;

  @ApiPropertyOptional({ maxLength: 200, example: 'PTT สาขาบางนา กม.5' })
  @IsOptional()
  @CleanText()
  @IsString()
  @MaxLength(200)
  station?: string;

  @ApiPropertyOptional({
    example: 'doc_…',
    description: 'รูปใบเสร็จ (POST /v1/documents kind RECEIPT)',
  })
  @IsOptional()
  @IsString()
  receiptDocumentId?: string;

  @ApiPropertyOptional({
    example: 'cadv_…',
    description:
      'เงินเบิกที่ใช้จ่าย (ต้องเป็นของคนขับคนเดียวกัน · ยังไม่เคลียร์) — ผูกเป็นค่าใช้จ่ายของเงินเบิก',
  })
  @IsOptional()
  @IsString()
  cashAdvanceId?: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @CleanText()
  @IsString()
  @MaxLength(500)
  note?: string;
}

/** ตรวจแล้ว (อนุมัติ) / แจ้งผิดปกติ (ตีกลับ) — เหตุผลบังคับ */
export class FuelLogReasonDto {
  @ApiProperty({ minLength: 10, maxLength: 500, example: 'ตรวจใบเสร็จแล้ว ยอดตรงกับลิตร' })
  @CleanText()
  @IsReason()
  reason!: string;
}

/**
 * ค่าใช้จ่ายจากแอปคนขับ (docs/01 §5.5 `POST /driver/expenses` — แอป M15 เรียกผ่าน `FuelLogsService.recordFromDriver`)
 * ไม่มี route ในงานนี้ (P2D-ST4-T05 เพิ่ม route scope `driver`)
 */
export interface DriverExpenseInput {
  clientEventId: string;
  entryType: FuelEntryType;
  amount: string;
  liters?: string | null;
  pricePerLiter?: string | null;
  isFullTank?: boolean;
  odometerKm?: number | null;
  stationName?: string | null;
  gps?: { lat: number; lng: number } | null;
  /** id ไฟล์ใบเสร็จแบบ API (`doc_…`) หรือ clientDocumentId (UUID) ที่ยังไม่อัปโหลด — บังคับ (docs/04 E2 M8) */
  receiptDocumentId: string;
  /** id เที่ยวแบบ API (`trp_…`) */
  tripId?: string | null;
  occurredAt: string;
  note?: string | null;
}

export class FuelLogVehicleDto {
  @ApiProperty({ example: 'veh_…' }) id!: string;
  @ApiProperty({ example: '70-1234' }) plate!: string;
  @ApiProperty({ example: 'TH-10' }) plateProvince!: string;
  @ApiProperty({ enum: OWNERSHIPS }) ownership!: OwnershipKind;
}

export class FuelLogReceiptDto {
  @ApiProperty({ example: 'doc_…' }) id!: string;
  @ApiProperty() mime!: string;
  @ApiProperty({ nullable: true, type: String }) filename!: string | null;
  @ApiProperty() bytes!: number;
  @ApiProperty({ nullable: true, type: String, description: 'ลิงก์ดาวน์โหลด (หมดอายุ 5 นาที)' })
  downloadUrl!: string | null;
}

export class FuelLogDto {
  @ApiProperty({ example: 'fuel_…' }) id!: string;
  @ApiProperty({ example: 'FX-2612-0001' }) logNo!: string;
  @ApiProperty({ enum: FUEL_ENTRY_TYPES }) entryType!: FuelEntryType;
  @ApiProperty({
    enum: FUEL_STATUSES,
    description:
      'PENDING รอตรวจ · APPROVED ตรวจแล้ว (ลงต้นทุนรถแล้ว) · REJECTED แจ้งผิดปกติ (ไม่ลงต้นทุน)',
  })
  status!: FuelStatus;
  @ApiProperty({ enum: FUEL_SOURCES }) source!: FuelSource;
  @ApiProperty({ type: FuelLogVehicleDto }) vehicle!: FuelLogVehicleDto;
  @ApiProperty({ nullable: true, type: String, example: 'drv_…' }) driverId!: string | null;
  @ApiProperty({ nullable: true, type: String }) driverName!: string | null;
  @ApiProperty({ nullable: true, type: String, example: 'trp_…' }) tripId!: string | null;
  @ApiProperty({ nullable: true, type: String }) tripNo!: string | null;
  @ApiProperty({ format: 'date-time' }) filledAt!: string;
  @ApiProperty({ nullable: true, type: String, example: '62.00' }) liters!: string | null;
  @ApiProperty({ nullable: true, type: String, example: '31.94' }) pricePerLiter!: string | null;
  @ApiProperty({ example: '1980.28' }) amount!: string;
  @ApiProperty({ nullable: true, type: String }) fuelType!: string | null;
  @ApiProperty({ nullable: true, type: Number, example: 125400 }) odometerKm!: number | null;
  @ApiProperty() isFullTank!: boolean;
  @ApiProperty({ nullable: true, type: String }) station!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: '7.21',
    description: 'กม./ลิตร รอบนี้ (เต็มถัง → เต็มถัง)',
  })
  kmPerLiter!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: '7.40',
    description:
      'ค่าเฉลี่ย กม./ลิตร ของรถคันนี้ ณ ตอนบันทึก (Σ ระยะ ÷ Σ ลิตร) — ค่าที่ใช้ตัดสิน KMPL_LOW/HIGH และ "ต่ำกว่าเฉลี่ย N%"',
  })
  vehicleAvgKmPerLiter!: string | null;
  @ApiProperty() anomalyFlag!: boolean;
  @ApiProperty({ enum: FUEL_ANOMALIES, isArray: true }) anomalies!: FuelAnomaly[];
  @ApiProperty({ nullable: true, type: FuelLogReceiptDto }) receipt!: FuelLogReceiptDto | null;
  @ApiProperty({ nullable: true, type: String, example: 'cadv_…' }) cashAdvanceId!: string | null;
  @ApiProperty({ nullable: true, type: String, example: 'ADV-2611-0021' })
  cashAdvanceNo!: string | null;
  @ApiProperty({ nullable: true, type: String }) note!: string | null;
  @ApiProperty({ nullable: true, type: String }) createdByName!: string | null;
  @ApiProperty({ format: 'date-time', description: 'เวลาที่ระบบรับ (receivedAt)' })
  createdAt!: string;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) decidedAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) decidedByName!: string | null;
  @ApiProperty({ nullable: true, type: String }) decisionReason!: string | null;
  @ApiProperty({
    description:
      'ผู้เรียกคือผู้บันทึก (รวม API key ของผู้นั้น) — ตรวจ/แจ้งผิดปกติไม่ได้ (maker-checker)',
  })
  createdBySelf!: boolean;
  @ApiProperty() version!: number;
}

export class FuelLogPageDto {
  @ApiProperty({ type: [FuelLogDto] }) data!: FuelLogDto[];
  @ApiProperty({ nullable: true, type: String }) nextCursor!: string | null;
  @ApiProperty() hasMore!: boolean;
}

export class FuelLogTabCountsDto {
  @ApiProperty({ description: 'น้ำมัน' }) FUEL!: number;
  @ApiProperty({ description: 'ทางด่วน' }) TOLL!: number;
  @ApiProperty({ description: 'ค่าปรับ/จอด' }) FINE_PARKING!: number;
  @ApiProperty({ description: 'อื่นๆ' }) OTHER!: number;
}

/** KPI + จำนวนต่อแท็บของหน้า "น้ำมันและค่าใช้จ่าย" (ต้นแบบ kpisF('fuel')) — เดือนปัจจุบันตามเวลาไทย */
export class FuelLogSummaryDto {
  @ApiProperty({ example: '2026-12', description: 'เดือนของ KPI (เวลาไทย)' }) month!: string;
  @ApiProperty({
    format: 'date-time',
    description: 'ต้นเดือน (เวลาไทย) — ใช้กรองรายการ filledFrom',
  })
  from!: string;
  @ApiProperty({ format: 'date-time', description: 'ต้นเดือนถัดไป — ใช้กรองรายการ filledTo' })
  to!: string;
  @ApiProperty({ example: '1240.50', description: 'ลิตรเดือนนี้ (น้ำมัน ไม่นับที่แจ้งผิดปกติ)' })
  litersThisMonth!: string;
  @ApiProperty({ example: '48200.00', description: 'บาทเดือนนี้ (ทุกประเภท ไม่นับที่แจ้งผิดปกติ)' })
  amountThisMonth!: string;
  @ApiProperty({
    nullable: true,
    type: String,
    example: '7.18',
    description: 'กม./ลิตร เฉลี่ยเดือนนี้ ถ่วงน้ำหนัก (Σ ระยะ ÷ Σ ลิตร ของรอบเต็มถัง)',
  })
  avgKmPerLiter!: string | null;
  @ApiProperty({ description: 'รายการผิดปกติเดือนนี้ (ระบบตรวจพบ หรือแจ้งผิดปกติ)' })
  anomalyCount!: number;
  @ApiProperty({ type: FuelLogTabCountsDto, description: 'จำนวนต่อแท็บ (ทุกสถานะ)' })
  counts!: FuelLogTabCountsDto;
}
