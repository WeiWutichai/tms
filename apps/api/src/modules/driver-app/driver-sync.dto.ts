import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsUUID,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  POD_FILES_MAX,
  POD_PHOTOS_MAX,
  POD_STATUSES,
  STOP_EVENT_FLAGS,
  STOP_EVENT_KINDS,
  STOP_NOTE_MARKERS,
  STOP_OUTCOMES,
} from '@tms/domain';
import { IsDecimal, IsDateTimeWithOffset } from '../../common/validation';
import { IsNullable } from '../master/master-kit';
import { SubmitPodDto, PodMissingDto } from '../pod/pod.dto';
import { DRIVER_DOC_REF } from './driver-files';
import {
  DriverDvirOverrideDto,
  DriverDvirReportDto,
  DriverExpenseItemDto,
  DriverIssueItemDto,
  DriverSyncDvirDto,
  DriverSyncExpenseDto,
  DriverSyncIssueDto,
  DriverSyncTripResponseDto,
  DriverTripResponseItemDto,
} from './driver-ops.dto';

/** P2D-ST2-T04 วิธีอ้างไฟล์ในหลักฐานจากแอป */
const REF_NOTE =
  'อ้างด้วย id ของไฟล์ (`doc_…`) หรือ `clientDocumentId` (UUID) ของไฟล์ที่จะอัปโหลดตามมา (P2D-ST2-T04 — ไฟล์ส่งหลัง event) · ' +
  'ไฟล์ต้องเป็นของคนขับคนนี้ · ไฟล์ยังไม่มา = นับใน `attachmentsPending` (หลักฐานบันทึกเป็น PARTIAL แล้วบันทึกฉบับที่มีไฟล์ครบเมื่อไฟล์มาครบ)';
import { StopEventBaseDto } from '../stops/stop-event.dto';
const REF_NOTE_SHORT =
  'อ้างด้วย `doc_…` หรือ `clientDocumentId` (UUID) ของไฟล์ที่จะอัปโหลดตามมา (kind `POD_PHOTO` + `clientEventId` ของ event นี้) · ไฟล์ต้องเป็นของคนขับคนนี้';

/**
 * P2D-ST2-T03 sync ของแอปคนขับ (docs/01 §5.5 `POST /driver/events`, `/driver/stops/{id}/events`, `/driver/stops/{id}/pod`)
 * ไม่มี field ราคา/ต้นทุนในคำตอบ (docs/04 A3 role Driver) — ผลต่อรายการมีแค่สถานะ/id/ธง/สถานะ DO
 */
export const DRIVER_SYNC_MAX_ITEMS = 100;
export const DRIVER_SYNC_STATUSES = ['applied', 'duplicate', 'conflict', 'rejected'] as const;
export type DriverSyncStatus = (typeof DRIVER_SYNC_STATUSES)[number];
export const DRIVER_PODS_STATES = ['PENDING', 'WAITING', 'APPLIED', 'FAILED'] as const;
export const DRIVER_SYNC_KINDS = [
  'event',
  'odometerReading',
  /** lane mops (DR-24): แจ้งปัญหา M6 · ค่าใช้จ่าย M15 · ตรวจรถ M7 · ออกรถทั้งที่ตรวจไม่ผ่าน (DR-04) · รับ/ปฏิเสธงาน M11 */
  'issue',
  'expense',
  'dvirReport',
  'dvirOverride',
  'tripResponse',
] as const;
export type DriverSyncKind = (typeof DRIVER_SYNC_KINDS)[number];

/**
 * หลักฐานส่งของ DO หนึ่งใบที่จุดนี้ (ชื่อช่องเดียวกับ `PUT /v1/delivery-orders/{id}/pod` — docs/01 §5.3) ·
 * POD เก็บต่อ DO (D-81 · D68-38) จึงส่งเป็นรายการต่อ DO แทนช่องแบนของ docs/01 §5.5 — [DECISION — lead 30 พ.ย. 2569, ย้อนได้]
 * · ไม่มี `reason` (แอปแก้หลักฐานที่บันทึกแล้วไม่ได้ — แก้ = ผู้จัดรถในเว็บ) · ไม่มี `scanCodes` (ใช้ `barcodes`)
 */
export class DriverPodDto extends OmitType(SubmitPodDto, [
  'reason',
  'scanCodes',
  'signatureDocumentId',
  'photoDocumentIds',
  'fileDocumentIds',
] as const) {
  @ApiProperty({
    example: 'do_0123456789abcdef0123456789abcdef',
    description: 'DO ที่ส่งที่จุดนี้',
  })
  @Matches(/^do_[0-9a-f]{32}$/)
  deliveryOrderId!: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '0b8f3c52-6a1e-4f7d-9c2b-5e4a3d2c1b0a',
    description: `ลายเซ็นผู้รับ — kind \`POD_SIGNATURE\` · ${REF_NOTE}`,
  })
  @IsOptional()
  @IsNullable()
  @Matches(DRIVER_DOC_REF)
  signatureDocumentId?: string | null;

  @ApiPropertyOptional({
    type: [String],
    maxItems: POD_PHOTOS_MAX,
    description: `รูปหลักฐานส่ง — kind \`POD_PHOTO\` ไม่เกิน ${POD_PHOTOS_MAX} ใบ ไม่ซ้ำ · ${REF_NOTE}`,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(POD_PHOTOS_MAX)
  @Matches(DRIVER_DOC_REF, { each: true })
  photoDocumentIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    maxItems: POD_FILES_MAX,
    description: `ไฟล์อื่น — kind \`POD_FILE\` ไม่เกิน ${POD_FILES_MAX} ไฟล์ · ${REF_NOTE}`,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(POD_FILES_MAX)
  @Matches(DRIVER_DOC_REF, { each: true })
  fileDocumentIds?: string[];
}

/** P2D-ST4-T02 จำนวนที่ขึ้นรถจริงต่อบรรทัด DO (LOADED — docs/01 §3.9 `payload.lines[]` · DRV-153 ค่าตั้งต้นของ POD) */
export class DriverLoadedLineDto {
  @ApiProperty({
    example: 'dol_0123456789abcdef0123456789abcdef',
    description: 'บรรทัดของ DO ที่รับที่จุดนี้ (ไม่ใช่ = 422 `not_found`)',
  })
  @Matches(/^dol_[0-9a-f]{32}$/)
  doLineId!: string;

  @ApiProperty({
    example: '118',
    description:
      'จำนวนที่ขึ้นรถจริง (หน่วยเดียวกับบรรทัด) ทศนิยมไม่เกิน 3 ตำแหน่ง — สตริง (ห้าม float)',
  })
  @Matches(/^\d{1,11}(\.\d{1,3})?$/)
  qtyLoaded!: string;
}

/**
 * ข้อมูลเฉพาะชนิด (docs/01 §3.9 `payload`) — DELAY: `etaMinutes` · NOTE: `marker` (DR-15) ·
 * LOADED: `lines` + `photoDocumentIds` · FAIL: `photoDocumentIds` (จุดรับ — จุดส่งแนบรูปใน `pods[]`)
 */
export class DriverEventPayloadDto {
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: 0,
    maximum: 1440,
    description: 'DELAY: คาดว่าจะช้ากี่นาที',
  })
  @IsOptional()
  @IsNullable()
  @IsInt()
  @Min(0)
  @Max(1440)
  etaMinutes?: number | null;

  @ApiPropertyOptional({
    enum: STOP_NOTE_MARKERS,
    nullable: true,
    description: 'NOTE: WORK_START = เริ่มลงของ · WORK_FINISH = ลงของเสร็จ (M14 — DR-15)',
  })
  @IsOptional()
  @IsNullable()
  @IsIn(STOP_NOTE_MARKERS)
  marker?: (typeof STOP_NOTE_MARKERS)[number] | null;

  @ApiPropertyOptional({
    type: [DriverLoadedLineDto],
    maxItems: 500,
    description:
      'P2D-ST4-T02 LOADED เท่านั้น: จำนวนที่ขึ้นรถจริงต่อบรรทัด (ต่างจากแผน → แอปบังคับเหตุผลใน `note` — DRV-150) · เก็บใน event ไม่แก้จำนวนของ DO',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => DriverLoadedLineDto)
  lines?: DriverLoadedLineDto[];

  @ApiPropertyOptional({
    type: [String],
    maxItems: POD_PHOTOS_MAX,
    description:
      'P2D-ST4-T02/T04 LOADED / FAIL เท่านั้น: รูปตอนขึ้นของ / รูปหลักฐานรับไม่สำเร็จ (จุดส่งใช้ `pods[].photoDocumentIds`) — ' +
      REF_NOTE_SHORT,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(POD_PHOTOS_MAX)
  @Matches(DRIVER_DOC_REF, { each: true })
  photoDocumentIds?: string[];
}

/** event หนึ่งรายการของแอป (ช่องร่วมเหมือน `/v1/stops/{id}/*` + ช่องของแอป) — จุดมาจาก path หรือ `tripStopId` */
export class DriverStopEventDto extends StopEventBaseDto {
  @ApiProperty({
    enum: STOP_EVENT_KINDS,
    description:
      'DEPART ออกเดินทางไปจุดนี้ · ARRIVE ถึงจุด · LOADED ขึ้นของเสร็จ (จุดรับ) · COMPLETE ปิดงาน (มี outcome) · FAIL ส่งไม่สำเร็จ · ' +
      'DELAY แจ้งล่าช้า · NOTE บันทึกประกอบ (DELAY/NOTE ไม่เปลี่ยนสถานะจุด)',
  })
  @IsIn(STOP_EVENT_KINDS)
  type!: (typeof STOP_EVENT_KINDS)[number];

  @ApiPropertyOptional({
    enum: STOP_OUTCOMES,
    nullable: true,
    description: 'COMPLETE ต้องมี · FAIL มีได้',
  })
  @IsOptional()
  @IsNullable()
  @IsIn(STOP_OUTCOMES)
  outcome?: (typeof STOP_OUTCOMES)[number] | null;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 50,
    default: 0,
    description:
      '**ไม่ใช้แล้ว (deprecated — P2D-ST2-T04)** รับไว้เพื่อแอปรุ่นเก่า · server นับเองจากไฟล์ที่ `pods[]` อ้างแต่ยังไม่มา ' +
      '(อ้างด้วย `clientDocumentId`) → `attachments_pending` · `/pod` ยอมให้หลักฐานไม่ครบ (PARTIAL) เฉพาะเมื่อ server นับได้ > 0',
    deprecated: true,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(50)
  attachmentsPending?: number;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    example: -1250,
    description:
      'เวลาเครื่อง − เวลา server (มิลลิวินาที) ตอน sync ล่าสุด (`serverTime` ของ `/driver/today`) — ข้อมูลประกอบ **ไม่ใช้แก้เวลา** (DR-13)',
  })
  @IsOptional()
  @IsNullable()
  @IsInt()
  @Min(-1e13)
  @Max(1e13)
  deviceClockOffsetMs?: number | null;

  @ApiPropertyOptional({ type: DriverEventPayloadDto, nullable: true })
  @IsOptional()
  @IsNullable()
  @ValidateNested()
  @Type(() => DriverEventPayloadDto)
  payload?: DriverEventPayloadDto | null;

  @ApiPropertyOptional({
    type: [DriverPodDto],
    maxItems: 20,
    description:
      'หลักฐานส่งต่อ DO ที่จุดนี้ — ใช้กับ COMPLETE / FAIL ของจุดส่ง · เก็บใน event และบันทึกลง DO เมื่อการปิดงานมีผล (ทันที หรือภายหลังเมื่อ event มาครบลำดับ/ผู้จัดรถ "ใช้") · หลาย DO ที่จุดเดียวใช้รูป/ลายเซ็นชุดเดียวกันได้ (อ้างไฟล์เดียวกันในหลาย `pods[]` ของ event เดียวกัน — DRV-160) แต่ไฟล์เดียวซ้ำในหลักฐานของ DO เดียวกัน หรือไฟล์ของ event อื่น ไม่รับ',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => DriverPodDto)
  pods?: DriverPodDto[];
}

/** รายการ event ใน batch — ระบุจุดด้วย `tripStopId` */
export class DriverBatchEventDto extends DriverStopEventDto {
  @ApiProperty({ example: 'stp_0123456789abcdef0123456789abcdef' })
  @Matches(/^stp_[0-9a-f]{32}$/)
  tripStopId!: string;
}

/** เลขไมล์ปิดเที่ยว (M16 — DR-16/DR-25) → `vehicle_odometer_reading` source TRIP */
export class DriverOdometerReadingDto {
  @ApiProperty({ format: 'uuid', description: 'UUID ที่แอปสร้าง — ส่งซ้ำ = ผลเดิม' })
  @IsUUID('all')
  clientEventId!: string;

  @ApiProperty({ example: 'veh_0123456789abcdef0123456789abcdef', description: 'รถของเที่ยว' })
  @Matches(/^veh_[0-9a-f]{32}$/)
  vehicleId!: string;

  @ApiProperty({ example: 'trp_0123456789abcdef0123456789abcdef' })
  @Matches(/^trp_[0-9a-f]{32}$/)
  tripId!: string;

  @ApiProperty({
    example: 150320.5,
    description: 'เลขไมล์ (กม.) — ไม่น้อยกว่าเลขไมล์ก่อนหน้าของรถ',
  })
  @IsDecimal(1)
  @Min(0)
  @Max(99_999_999)
  readingKm!: number;

  @ApiProperty({ format: 'date-time', example: '2026-11-30T17:40:00+07:00' })
  @IsDateTimeWithOffset()
  occurredAt!: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'doc_0123456789abcdef0123456789abcdef',
    description:
      'รูปหน้าปัดที่อัปโหลดแล้ว (ถ้าบริษัทตั้งให้ถ่าย) · แอปส่งเลขไมล์ก่อนไฟล์: ไม่ต้องส่งช่องนี้ — รูป `ODOMETER_PHOTO` ที่จองด้วย `clientEventId` ของรายการนี้จะผูกให้อัตโนมัติเมื่ออัปโหลดเสร็จ',
  })
  @IsOptional()
  @IsNullable()
  @Matches(/^doc_[0-9a-f]{32}$/)
  photoDocumentId?: string | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    example: 2400000,
    description:
      'เวลาเครื่อง − เวลา server (มิลลิวินาที) ตอน sync ล่าสุด · `occurredAt` อยู่ในอนาคตเกิน 5 นาทีและ offset นี้อธิบายได้ (|offset| ≤ 72 ชม.) → server เก็บเวลาที่หัก offset แล้ว (ไม่ปฏิเสธ `future`) + audit `driver.clock_adjusted` · กรณีอื่นไม่ใช้แก้เวลา',
  })
  @IsOptional()
  @IsNullable()
  @IsInt()
  @Min(-1e13)
  @Max(1e13)
  deviceClockOffsetMs?: number | null;
}

/**
 * body ของ `POST /v1/driver/events` — รายการแต่ละตัวตรวจแยกกัน (รายการผิดรูปแบบ = `rejected` ไม่ทำให้ทั้ง batch ล้ม)
 * รวมทุกชนิด ≤ 100 รายการ · `issues[]` / `expenses[]` / `dvirReports[]` ตาม docs/01 §5.5 (DR-24) + `dvirOverrides[]` (DR-04) +
 * `tripResponses[]` (M11 — DR-03) [DECISION — lead 6 ธ.ค. 2569, ย้อนได้]
 */
export class DriverSyncBatchDto {
  @ApiPropertyOptional({ type: [DriverBatchEventDto], maxItems: DRIVER_SYNC_MAX_ITEMS })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(DRIVER_SYNC_MAX_ITEMS)
  events?: unknown[];

  @ApiPropertyOptional({ type: [DriverOdometerReadingDto], maxItems: DRIVER_SYNC_MAX_ITEMS })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(DRIVER_SYNC_MAX_ITEMS)
  odometerReadings?: unknown[];

  @ApiPropertyOptional({
    type: [DriverIssueItemDto],
    maxItems: DRIVER_SYNC_MAX_ITEMS,
    description: 'แจ้งปัญหา (M6) — ผล `issue`',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(DRIVER_SYNC_MAX_ITEMS)
  issues?: unknown[];

  @ApiPropertyOptional({
    type: [DriverExpenseItemDto],
    maxItems: DRIVER_SYNC_MAX_ITEMS,
    description: 'ค่าใช้จ่าย/น้ำมัน (M15) — ผล `expense`',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(DRIVER_SYNC_MAX_ITEMS)
  expenses?: unknown[];

  @ApiPropertyOptional({
    type: [DriverDvirReportDto],
    maxItems: DRIVER_SYNC_MAX_ITEMS,
    description: 'ตรวจรถก่อนออก (M7) — ผล `dvir`',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(DRIVER_SYNC_MAX_ITEMS)
  dvirReports?: unknown[];

  @ApiPropertyOptional({
    type: [DriverDvirOverrideDto],
    maxItems: DRIVER_SYNC_MAX_ITEMS,
    description: 'ออกรถทั้งที่ตรวจไม่ผ่าน + เหตุผล (DR-04) — ผล `dvir`',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(DRIVER_SYNC_MAX_ITEMS)
  dvirOverrides?: unknown[];

  @ApiPropertyOptional({
    type: [DriverTripResponseItemDto],
    maxItems: DRIVER_SYNC_MAX_ITEMS,
    description:
      'รับ/ปฏิเสธงาน (M11 — เฉพาะเมื่อบริษัทเปิด `driverApp.requireAcceptance` · ปิด = rejected `acceptance_disabled`)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(DRIVER_SYNC_MAX_ITEMS)
  tripResponses?: unknown[];
}

export class DriverSyncErrorFieldDto {
  @ApiProperty({ example: 'reasonCodeId' }) field!: string;
  @ApiProperty({ example: 'outside_geofence' }) code!: string;
  @ApiProperty() message!: string;
}

/** ข้อผิดพลาดของรายการที่ถูกปฏิเสธ — รูปเดียวกับ problem+json (ย่อ) */
export class DriverSyncErrorDto {
  @ApiProperty({ example: 'validation_failed' }) code!: string;
  @ApiProperty({ example: 422 }) status!: number;
  @ApiProperty({ example: 'ข้อมูลไม่ถูกต้อง' }) title!: string;
  @ApiPropertyOptional({ type: [DriverSyncErrorFieldDto] }) errors?: DriverSyncErrorFieldDto[];
  @ApiPropertyOptional({ type: [PodMissingDto], description: '`pod_incomplete`: สิ่งที่ยังขาด' })
  missing?: PodMissingDto[];
}

/** สถานะ DO หลังบันทึกหลักฐานส่ง (ไม่มีราคา/ชื่อผู้บันทึก/PIN) */
export class DriverPodResultDto {
  @ApiProperty({ example: 'do_0123456789abcdef0123456789abcdef' }) deliveryOrderId!: string;
  @ApiProperty({ example: 'UNBILLED' }) doStatus!: string;
  @ApiProperty({ enum: POD_STATUSES, nullable: true }) podStatus!: string | null;
  @ApiProperty({ type: [PodMissingDto] }) missing!: PodMissingDto[];
}

/** ผลต่อรายการ (docs/01 §5.5) — เรียงตามที่ส่ง (events ก่อน แล้ว odometerReadings) */
export class DriverSyncResultDto {
  @ApiProperty({ enum: DRIVER_SYNC_KINDS }) kind!: DriverSyncKind;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) clientEventId!: string | null;
  @ApiProperty({
    enum: DRIVER_SYNC_STATUSES,
    description:
      'applied = บันทึกและมีผล · duplicate = เคยรับแล้ว (ผลเดิม) · conflict = บันทึกแล้วแต่ติดธงรอผู้จัดรถตัดสิน (ขัดลำดับ/เวลาเพี้ยน/มาหลังปิด) · ' +
      'rejected = ไม่บันทึก (ข้อมูลผิด / ไม่ใช่งานของตน / ขัดกฎ) — แอปเอาออกจากคิวและแจ้งคนขับ',
  })
  status!: DriverSyncStatus;
  @ApiProperty({ type: String, nullable: true, example: 'evt_0123456789abcdef0123456789abcdef' })
  serverId!: string | null;
  @ApiPropertyOptional({ enum: STOP_EVENT_FLAGS, isArray: true, description: 'ธงของ event' })
  flags?: string[];
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'ระยะจากสถานที่ (เมตร)' })
  geofenceDistanceM?: number | null;
  @ApiPropertyOptional({
    description:
      'เกินรัศมี geofence ของสถานที่ (เตือนไม่บล็อก — นับผลตามปกติ, docs/01 §3.9 `geofence_warning`)',
  })
  geofenceWarning?: boolean;
  @ApiPropertyOptional({
    enum: DRIVER_PODS_STATES,
    description:
      'หลักฐานส่งที่แนบมา: PENDING = รอการปิดงานมีผล (บันทึกให้อัตโนมัติเมื่อมีผล หรือเมื่อผู้จัดรถ "ใช้" แม้เที่ยวจบแล้ว) · WAITING = บันทึกด้วยไฟล์ที่มาแล้ว รอไฟล์ที่อ้างด้วย `clientDocumentId` (ไฟล์ครบ → บันทึกฉบับที่มีไฟล์ครบอัตโนมัติ → APPLIED — P2D-ST2-T04) · APPLIED = บันทึกลง DO แล้ว · FAILED = บันทึกไม่ได้ (`podsError`) หรือผู้จัดรถ "ไม่ใช้" event — ผู้จัดรถเติมในเว็บ',
  })
  podsState?: (typeof DRIVER_PODS_STATES)[number];
  @ApiPropertyOptional({ type: [DriverPodResultDto] }) pods?: DriverPodResultDto[];
  @ApiPropertyOptional({
    type: DriverSyncErrorDto,
    description: 'ทำไมบันทึกหลักฐานไม่ได้ (`podsState = FAILED`)',
  })
  podsError?: DriverSyncErrorDto;
  @ApiPropertyOptional({ type: DriverSyncErrorDto }) error?: DriverSyncErrorDto;
  @ApiPropertyOptional({ type: DriverSyncIssueDto, description: '`issue`: เลขอ้างอิง' })
  issue?: DriverSyncIssueDto;
  @ApiPropertyOptional({
    type: DriverSyncExpenseDto,
    description: '`expense`: เลขบันทึก + สถานะตรวจ',
  })
  expense?: DriverSyncExpenseDto;
  @ApiPropertyOptional({
    type: DriverSyncDvirDto,
    description: '`dvirReport` / `dvirOverride`: ผลตรวจ',
  })
  dvir?: DriverSyncDvirDto;
  @ApiPropertyOptional({ type: DriverSyncTripResponseDto, description: '`tripResponse`' })
  tripResponse?: DriverSyncTripResponseDto;
}

export class DriverSyncBatchResultDto {
  @ApiProperty({ type: [DriverSyncResultDto] }) results!: DriverSyncResultDto[];
  @ApiProperty({ format: 'date-time', description: 'เวลาเซิร์ฟเวอร์ (แอปวัด clock offset)' })
  serverTime!: string;
}
