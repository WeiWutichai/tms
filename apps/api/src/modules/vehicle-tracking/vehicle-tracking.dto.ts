import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  TRACKING_FLAGS,
  TRACKING_STATES,
  type TrackingFlag,
  type TrackingState,
} from '@tms/domain';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import { IsDateTimeWithOffset } from '../../common/validation';
import { IsNullable } from '../master/master-kit';
import { DriverSyncErrorDto } from '../driver-app/driver-sync.dto';

/** P2D-ST6-T04 จุดต่อคำขอ (docs/04 E2.2 "ส่ง batch ทุก 2 นาที/50 จุด" — เผื่อคิวค้าง) */
export const DRIVER_POSITIONS_MAX = 100;
/** แหล่งตำแหน่ง (spec/04 §1 §4 `source`) — ตอนนี้มีตัวป้อนแค่แอปคนขับ */
export const POSITION_SOURCES = ['driver_app', 'gps_provider', 'subcon_web', 'manual'] as const;
export const DRIVER_POSITION_STATUSES = ['applied', 'duplicate', 'rejected'] as const;

/** ตำแหน่งหนึ่งจุดจากแอปคนขับ (spec/04 §1 §4 `VehiclePosition`) — รถมาจากเที่ยว (ไม่รับจาก body) */
export class DriverPositionDto {
  @ApiProperty({
    example: 'trp_0123456789abcdef0123456789abcdef',
    description:
      'เที่ยวที่กำลังวิ่ง (`IN_PROGRESS`) ที่คนขับนี้เป็นคนขับหลัก/สำรอง — รถ = รถของเที่ยว · จุดที่เกิดก่อนเที่ยวจบแต่ส่งหลังจบ (คิวออฟไลน์) รับได้',
  })
  @Matches(/^trp_[0-9a-f]{32}$/)
  tripId!: string;

  @ApiProperty({
    format: 'date-time',
    example: '2026-12-05T09:41:07+07:00',
    description:
      'เวลาที่เครื่องจับตำแหน่ง (ต้องมี offset) — อนาคตเกิน 5 นาทีจากเวลา server = ปฏิเสธ (spec/04 §1: occurredAt ≤ receivedAt + 5 นาที)',
  })
  @IsDateTimeWithOffset()
  occurredAt!: string;

  @ApiProperty({
    minimum: -90,
    maximum: 90,
    example: 13.668123,
    description: 'ละติจูด (เก็บทศนิยม 6 ตำแหน่ง)',
  })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-90)
  @Max(90)
  lat!: number;

  @ApiProperty({ minimum: -180, maximum: 180, example: 100.605456, description: 'ลองจิจูด' })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-180)
  @Max(180)
  lng!: number;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: 0,
    maximum: 200,
    description: 'ความเร็ว กม./ชม. (ทศนิยม 1 ตำแหน่ง)',
  })
  @IsOptional()
  @IsNullable()
  @IsNumber({ allowNaN: false, allowInfinity: false, maxDecimalPlaces: 1 })
  @Min(0)
  @Max(200)
  speedKmh?: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: 0,
    maximum: 359,
    description: 'ทิศ (องศา จากทิศเหนือ)',
  })
  @IsOptional()
  @IsNullable()
  @IsInt()
  @Min(0)
  @Max(359)
  heading?: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: 0,
    maximum: 100_000,
    description: 'ความแม่นยำ (เมตร) — > 200 ม. เก็บแต่ไม่ใช้ตรวจออกนอกเส้นทาง',
  })
  @IsOptional()
  @IsNullable()
  @IsInt()
  @Min(0)
  @Max(100_000)
  accuracyM?: number | null;
}

export class DriverPositionBatchDto {
  @ApiProperty({
    type: [DriverPositionDto],
    minItems: 1,
    maxItems: DRIVER_POSITIONS_MAX,
    description: `จุดตำแหน่ง 1–${DRIVER_POSITIONS_MAX} จุด (ตรวจทีละจุด — จุดที่ผิดไม่ทำให้จุดอื่นตก)`,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(DRIVER_POSITIONS_MAX)
  positions!: unknown[];
}

export class DriverPositionResultDto {
  @ApiProperty({ description: 'ลำดับใน `positions[]` (เริ่ม 0)' }) index!: number;
  @ApiProperty({
    enum: DRIVER_POSITION_STATUSES,
    description:
      'applied = บันทึก · duplicate = จุดเดิม (รถ + เวลาเกิดเดียวกัน) เคยรับแล้ว · rejected = ไม่บันทึก (ข้อมูลผิด / ไม่ใช่เที่ยวของตน / เที่ยวไม่ได้วิ่ง) — แอปเอาออกจากคิว',
  })
  status!: (typeof DRIVER_POSITION_STATUSES)[number];
  @ApiPropertyOptional({ type: DriverSyncErrorDto, nullable: true })
  error!: DriverSyncErrorDto | null;
}

export class DriverPositionBatchResultDto {
  @ApiProperty({ type: [DriverPositionResultDto] }) results!: DriverPositionResultDto[];
  @ApiProperty() applied!: number;
  @ApiProperty() duplicate!: number;
  @ApiProperty() rejected!: number;
}

// ───────────── อ่าน (หน้าติดตามรถ) ─────────────

export class TrackingBoardQuery {
  @ApiPropertyOptional({
    example: '2026-12-05',
    description:
      'วันที่ของเที่ยว (เวลาไทย) — ไม่ส่ง = วันนี้ · เที่ยวที่ยังวิ่งอยู่จากวันก่อนแสดงด้วยเสมอ',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date?: string;

  @ApiPropertyOptional({ enum: ['OWN', 'SUBCONTRACT'], description: 'รถบริษัท / รถร่วม' })
  @IsOptional()
  @IsIn(['OWN', 'SUBCONTRACT'])
  ownership?: 'OWN' | 'SUBCONTRACT';
}

/** P2D-ST6-T05 เพดานต่อหน้า/ค่าเริ่มของเส้นวิ่งจริง · กระดาน */
export const TRAIL_PAGE_MAX = 5000;
export const TRAIL_PAGE_DEFAULT = 1000;
export const BOARD_MAX_TRIPS = 2000;

/** pagination มาตรฐาน docs/01 §5.1 (`limit`/`cursor` → `data`/`nextCursor`/`hasMore`) — cursor = (occurredAt, ลำดับแถว) */
export class TripPositionsQuery {
  @ApiPropertyOptional({ minimum: 1, maximum: TRAIL_PAGE_MAX, default: TRAIL_PAGE_DEFAULT })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(TRAIL_PAGE_MAX)
  limit?: number;

  @ApiPropertyOptional({ description: 'ค่า nextCursor จากหน้าก่อน' })
  @IsOptional()
  @IsString()
  cursor?: string;

  @ApiPropertyOptional({
    format: 'date-time',
    description:
      'ดึงส่วนเพิ่ม: เฉพาะจุดที่ server **รับ** หลังเวลานี้ (`receivedAt` — รวมจุดจากคิวออฟไลน์ที่เกิดก่อนหน้า) · ผู้เรียกควรเผื่อย้อน ~1 นาทีแล้วตัดซ้ำด้วย (`occurredAt`, `source`)',
  })
  @IsOptional()
  @IsDateTimeWithOffset()
  receivedAfter?: string;
}

export class TrackedPositionDto {
  @ApiProperty() lat!: number;
  @ApiProperty() lng!: number;
  @ApiProperty({ type: Number, nullable: true }) speedKmh!: number | null;
  @ApiProperty({ type: Number, nullable: true }) heading!: number | null;
  @ApiProperty({ type: Number, nullable: true }) accuracyM!: number | null;
  @ApiProperty({ format: 'date-time', description: 'เวลาที่อุปกรณ์จับตำแหน่ง' })
  occurredAt!: string;
  @ApiProperty({ format: 'date-time', description: 'เวลาที่ server รับ' }) receivedAt!: string;
  @ApiProperty({ enum: POSITION_SOURCES }) source!: string;
}

export class TrackedStopDto {
  @ApiProperty({ example: 'stp_0123456789abcdef0123456789abcdef' }) id!: string;
  @ApiProperty() sequence!: number;
  @ApiProperty({ enum: ['PICKUP', 'DELIVERY'] }) type!: string;
  @ApiProperty({ description: 'ชื่อสถานที่' }) name!: string;
  @ApiProperty({ enum: ['PENDING', 'ARRIVED', 'COMPLETED', 'FAILED', 'SKIPPED'] }) status!: string;
  @ApiProperty({ type: Number, nullable: true }) lat!: number | null;
  @ApiProperty({ type: Number, nullable: true }) lng!: number | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) windowEnd!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) plannedArrival!:
    string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) arrivedAt!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) departedAt!: string | null;
}

export class TrackedVehicleDto {
  @ApiProperty({ type: String, nullable: true, example: 'veh_0123456789abcdef0123456789abcdef' })
  id!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'ทะเบียน ณ วันจ่ายงาน' }) plate!:
    string | null;
  @ApiProperty({ type: String, nullable: true, description: 'ประเภทรถ ณ วันจ่ายงาน' })
  typeName!: string | null;
  @ApiProperty({ enum: ['OWN', 'SUBCONTRACT'], nullable: true }) ownership!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    example: '6W',
    description:
      'ชั้นรถของประเภทรถ (4W/6W/10W/TRAILER/SEMI_TRAILER) — ใช้ขนาดโมเดลรถในแผนที่ 3 มิติ',
  })
  vehicleClass!: string | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'น้ำหนักบรรทุก (กก.) ของรถ / ประเภทรถ',
  })
  capacityKg!: number | null;
}

export class TrackedPersonDto {
  @ApiProperty({ type: String, nullable: true }) id!: string | null;
  @ApiProperty({ type: String, nullable: true }) name!: string | null;
  @ApiProperty({ type: String, nullable: true }) phone!: string | null;
}

/** P2-ALERTS (DRV-243) สถานะตำแหน่งของเครื่องคนขับ */
export const DRIVER_LOCATION_STATES = ['ON', 'PERMISSION_DENIED', 'SERVICE_OFF'] as const;
export type DriverLocationStateValue = (typeof DRIVER_LOCATION_STATES)[number];

/** `PUT /v1/driver/location-state` — แอปรายงานเมื่อเริ่มใช้งาน/สิทธิ์หรือระบบตำแหน่งเปลี่ยน */
export class DriverLocationStateDto {
  @ApiProperty({
    enum: DRIVER_LOCATION_STATES,
    description:
      '`ON` อนุญาตตำแหน่ง + เปิดระบบตำแหน่งของเครื่อง · `PERMISSION_DENIED` ไม่ให้สิทธิ์ตำแหน่ง · `SERVICE_OFF` ปิดระบบตำแหน่ง (GPS) ของเครื่อง',
  })
  @IsIn(DRIVER_LOCATION_STATES)
  state!: DriverLocationStateValue;

  @ApiProperty({
    format: 'date-time',
    example: '2026-12-05T09:41:07+07:00',
    description: 'เวลาที่เครื่องเห็นสถานะนี้ (ISO 8601 พร้อม offset) — ไม่เกินเวลา server + 5 นาที',
  })
  @IsDateTimeWithOffset()
  occurredAt!: string;
}

export class DriverLocationStateResultDto {
  @ApiProperty({ enum: DRIVER_LOCATION_STATES, description: 'สถานะล่าสุดที่เก็บของเครื่องนี้' })
  state!: DriverLocationStateValue;
  @ApiProperty({ format: 'date-time', description: 'เวลาของสถานะล่าสุด (เครื่อง)' })
  occurredAt!: string;
  @ApiProperty({
    description: 'false = รายงานนี้เก่ากว่าสถานะที่เก็บแล้ว (ไม่ทับ — คิวส่งช้า/สลับลำดับ)',
  })
  applied!: boolean;
}

/** สถานะตำแหน่งของคนขับบนกระดานติดตาม (DRV-243 ป้าย "คนขับปิดตำแหน่ง") */
export class TrackedDriverLocationDto {
  @ApiProperty({
    enum: DRIVER_LOCATION_STATES,
    description:
      'สถานะล่าสุดจากเครื่องของคนขับที่รายงานล่าสุด (ไม่นับเครื่องที่ถูกเพิกถอน) — ไม่ใช่ `ON` = แสดงป้าย "คนขับปิดตำแหน่ง"',
  })
  state!: DriverLocationStateValue;
  @ApiProperty({ format: 'date-time', description: 'เวลาที่เครื่องเห็นสถานะนี้' })
  since!: string;
}

export class PlannedRouteDto {
  @ApiProperty({ enum: ['LineString'] }) type!: 'LineString';
  @ApiProperty({
    type: 'array',
    items: { type: 'array', items: { type: 'number' } },
    description: '[lng, lat][]',
  })
  coordinates!: [number, number][];
}

export class TrackedTripDto {
  @ApiProperty({ example: 'trp_0123456789abcdef0123456789abcdef' }) tripId!: string;
  @ApiProperty({ type: String, nullable: true }) tripNo!: string | null;
  @ApiProperty({ example: '2026-12-05' }) tripDate!: string;
  @ApiProperty({ enum: ['DISPATCHED', 'IN_PROGRESS', 'COMPLETED', 'COSTED', 'SETTLED'] })
  tripStatus!: string;
  @ApiProperty({
    enum: TRACKING_STATES,
    description:
      'ป้ายบนหน้าติดตาม (ลำดับ: ARRIVED ถึงจุดแล้ว (เที่ยวจบ) > NOT_STARTED ยังไม่ออก > OFF_ROUTE ออกนอกเส้นทาง > LONG_STOP จอดนาน > LATE ล่าช้า > RUNNING กำลังวิ่ง) — คำนวณตอนอ่าน (spec/04 §1 EXE-005–008)',
  })
  trackingState!: TrackingState;
  @ApiProperty({
    enum: TRACKING_FLAGS,
    isArray: true,
    description: 'ธงทั้งหมด (รวม `no_signal` ไม่มีตำแหน่งใหม่ ≥ 30 นาที)',
  })
  flags!: TrackingFlag[];
  @ApiProperty({ type: TrackedVehicleDto }) vehicle!: TrackedVehicleDto;
  @ApiProperty({ type: String, nullable: true, description: 'ชื่อรถร่วม (เที่ยวรถร่วม)' })
  carrierName!: string | null;
  @ApiProperty({ type: TrackedPersonDto }) driver!: TrackedPersonDto;
  @ApiProperty({ type: [String], description: 'ลูกค้าของ DO ในเที่ยว (ไม่ซ้ำ ตามลำดับจุด)' })
  customers!: string[];
  @ApiProperty({ type: Number, nullable: true, description: 'น้ำหนักรวมของ DO (กก.)' })
  weightKg!: number | null;
  @ApiProperty({ type: [TrackedStopDto] }) stops!: TrackedStopDto[];
  @ApiProperty({ type: String, nullable: true, description: 'id จุดถัดไป (ยังไม่ปิด)' })
  nextStopId!: string | null;
  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description:
      'เวลาถึงจุดถัดไป — **โดยประมาณ** (ระยะเส้นตรง × 1.3 ÷ 50 กม./ชม. — EXE-003 ทางสำรอง; ยังไม่มี routing) · ไม่มีตำแหน่ง = เวลาตามแผนของจุด · จุดที่ถึงแล้ว = เวลาถึง',
  })
  etaAt!: string | null;
  @ApiProperty({ type: Number, nullable: true, description: 'นาทีที่ช้ากว่าปลายช่วงนัด (ธง late)' })
  lateMinutes!: number | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'จอดนิ่งต่อเนื่อง (นาที — ธง long_stop)',
  })
  stoppedMinutes!: number | null;
  @ApiProperty({ type: Number, nullable: true, description: 'ห่างเส้นทางแผน (กม. — ธง off_route)' })
  offRouteKm!: number | null;
  @ApiProperty({ type: Number, nullable: true, description: 'ระยะเส้นตรงที่เหลือ (กม.)' })
  remainingKm!: number | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) completedAt!: string | null;
  @ApiProperty({
    type: TrackedPositionDto,
    nullable: true,
    description:
      'ตำแหน่งล่าสุด (ตาม `occurredAt`) — ไม่มี = แสดงสถานะล่าสุดจาก event (`lastEvent`)',
  })
  position!: TrackedPositionDto | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'event ล่าสุดของจุดแวะ (DEPART/ARRIVE/LOADED/COMPLETE/FAIL/DELAY/NOTE)',
  })
  lastEventType!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) lastEventAt!: string | null;
  @ApiProperty({
    type: PlannedRouteDto,
    nullable: true,
    description:
      'เส้นทางแผน (`trip.planned_route`) — ไม่มี = ผู้ใช้เห็นเส้นประตรงระหว่างจุด + ป้าย "ไม่มีเส้นทางแผน" (EXE-014)',
  })
  plannedRoute!: PlannedRouteDto | null;
  @ApiProperty({
    type: TrackedDriverLocationDto,
    nullable: true,
    description:
      'สถานะตำแหน่งที่แอปคนขับรายงาน (DRV-243) — null = คนขับไม่ได้ใช้แอป/ยังไม่เคยรายงาน · เฉพาะเที่ยวที่ยังไม่จบ',
  })
  driverLocation!: TrackedDriverLocationDto | null;
}

export class TrackingSummaryDto {
  @ApiProperty({ description: 'RUNNING' }) running!: number;
  @ApiProperty({ description: 'ARRIVED' }) arrived!: number;
  @ApiProperty({ description: 'LATE' }) late!: number;
  @ApiProperty({ description: 'OFF_ROUTE + LONG_STOP' }) alert!: number;
  @ApiProperty({ description: 'NOT_STARTED' }) notStarted!: number;
  @ApiProperty() total!: number;
}

export class TrackingBoardDto {
  @ApiProperty({ example: '2026-12-05' }) date!: string;
  @ApiProperty({ format: 'date-time' }) generatedAt!: string;
  @ApiProperty({ type: [TrackedTripDto] }) items!: TrackedTripDto[];
  @ApiProperty({ type: TrackingSummaryDto }) summary!: TrackingSummaryDto;
  @ApiProperty({
    description: `มีเที่ยวเกิน ${BOARD_MAX_TRIPS.toLocaleString('en-US')} เที่ยว — ส่งเฉพาะ ${BOARD_MAX_TRIPS.toLocaleString('en-US')} เที่ยวแรก (เรียงวันที่ + เลขเที่ยว) · ตัวนับใน \`summary\` นับจากที่ส่งเท่านั้น`,
  })
  truncated!: boolean;
}

export class TripPositionsDto {
  @ApiProperty({ example: 'trp_0123456789abcdef0123456789abcdef' }) tripId!: string;
  @ApiProperty({ type: PlannedRouteDto, nullable: true }) plannedRoute!: PlannedRouteDto | null;
  @ApiProperty({ type: [TrackedPositionDto], description: 'เรียงตาม occurredAt จากเก่าไปใหม่' })
  data!: TrackedPositionDto[];
  @ApiProperty({ type: String, nullable: true, description: 'ส่งเป็น `cursor` เพื่อดึงหน้าถัดไป' })
  nextCursor!: string | null;
  @ApiProperty() hasMore!: boolean;
}
