import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { POD_STATUSES } from '@tms/domain';
import { PodFieldDto } from '../pod/pod-checklist.dto';
import { SiteAddressDto } from '../sites/site.dto';
import { DriverTodayDvirDto, DriverTripAcceptanceDto } from './driver-ops.dto';

/**
 * P2-ST2-T02 `GET /v1/driver/today` (docs/01 §5.5 · docs/04 E2 M2/M3) — ข้อมูลที่แอปคนขับ cache ไว้ใช้ทั้งวัน (ออฟไลน์)
 *
 * **ไม่มี field ราคา/ต้นทุนเลย** (docs/04 A3 role Driver · docs/01 §5.5 "ตัด field ที่ serializer"): ไม่มีราคาขาย ราคาซื้อ
 * รายได้ ต้นทุนปันส่วน ค่าจ้างรถร่วม — DTO ชุดนี้ไม่ประกาศ `@PriceField` และไม่ reuse DTO ของเว็บที่มีราคา
 * (test field-level: driver-today.test.ts) · ที่อยู่ = เฉพาะสถานที่ในจุดแวะของเที่ยวตัวเอง (ไม่มีที่อยู่ลูกค้า/สถานที่อื่น)
 */
export const DRIVER_TRIP_ROLES = ['PRIMARY', 'RELIEF'] as const;
export const DRIVER_TRIP_STATUSES_OUT = [
  'ASSIGNED',
  'DISPATCHED',
  'IN_PROGRESS',
  'COMPLETED',
  'COSTED',
  'SETTLED',
  'CANCELLED',
] as const;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export class DriverTodayQueryDto {
  @ApiPropertyOptional({
    example: '2026-11-30',
    description:
      'วันของเที่ยว (YYYY-MM-DD ตามเวลาไทย) — ได้เฉพาะ เมื่อวาน/วันนี้/พรุ่งนี้ (นอกช่วง → 422 `date` out_of_range) · ' +
      'ไม่ส่ง = เที่ยวของเมื่อวาน วันนี้ และพรุ่งนี้รวมกัน',
  })
  @IsOptional()
  @IsString()
  @Matches(DAY, { message: 'date must be YYYY-MM-DD' })
  date?: string;
}

export class DriverTodayContactDto {
  @ApiProperty({ example: 'คุณวิไล' }) name!: string;
  @ApiProperty({ type: String, nullable: true, example: '02-300-4100' }) phone!: string | null;
}

/** สถานที่ของจุดแวะ (เฉพาะที่อยู่ในเที่ยวของคนขับ) — พิกัด + รัศมี geofence + ผู้ติดต่อ + หมายเหตุหน้างาน */
export class DriverTodaySiteDto {
  @ApiProperty({ example: 'loc_0123456789abcdef0123456789abcdef' }) id!: string;
  @ApiProperty({ example: 'โรงงานสยามพลาสติก ชลบุรี' }) name!: string;
  @ApiProperty({ type: SiteAddressDto }) address!: SiteAddressDto;
  @ApiProperty({
    type: Number,
    nullable: true,
    example: 13.4291,
    description:
      'null = สถานที่ยังไม่มีพิกัด → นำทางด้วยที่อยู่ + ไม่มี geofence (spec/04 §9 ข้อ 8)',
  })
  lat!: number | null;
  @ApiProperty({ type: Number, nullable: true, example: 101.0198 }) lng!: number | null;
  @ApiProperty({ example: 200, description: 'รัศมี geofence (เมตร) ของสถานที่' })
  geofenceRadiusM!: number;
  @ApiProperty({ type: DriverTodayContactDto, nullable: true })
  contact!: DriverTodayContactDto | null;
  @ApiProperty({
    type: String,
    nullable: true,
    example: 'ลงของที่ dock 2 ต้องสวมหมวกนิรภัย',
    description: 'หมายเหตุหน้างานของสถานที่',
  })
  notes!: string | null;
  @ApiProperty({ type: String, nullable: true, example: '08:00', description: 'เวลาเปิดรับ' })
  openTime!: string | null;
  @ApiProperty({ type: String, nullable: true, example: '17:00' }) closeTime!: string | null;
}

/** บรรทัดสินค้าของ DO — จำนวนแผน/ส่งจริง ไม่มีราคา */
export class DriverTodayLineDto {
  @ApiProperty({ example: 'dol_0123456789abcdef0123456789abcdef' }) id!: string;
  @ApiProperty({ example: 1 }) lineNo!: number;
  @ApiProperty({ example: 'เม็ดพลาสติก PP 1102K' }) description!: string;
  @ApiProperty({ example: 'ถุง', description: 'ชื่อหน่วยที่แสดง' }) unit!: string;
  @ApiProperty({ example: '120' }) qtyPlanned!: string;
  @ApiProperty({
    type: String,
    nullable: true,
    example: '118',
    description: 'ส่งจริงจาก POD ฉบับล่าสุด — null = ยังไม่บันทึก',
  })
  qtyActual!: string | null;
  @ApiProperty({ type: String, nullable: true, example: '2400' }) weightKg!: string | null;
}

/** checklist POD ของลูกค้าของ DO (ชุดส่งสำเร็จ / ไม่สำเร็จ) — เฉพาะข้อที่ไม่ปิด (DISABLED ถูกตัด) */
export class DriverTodayPodRequirementsDto {
  @ApiProperty({ type: [PodFieldDto], description: 'ส่งสำเร็จ' }) success!: PodFieldDto[];
  @ApiProperty({ type: [PodFieldDto], description: 'ส่งไม่สำเร็จ' }) failure!: PodFieldDto[];
}

export class DriverTodayDeliveryOrderDto {
  @ApiProperty({ example: 'do_0123456789abcdef0123456789abcdef' }) id!: string;
  @ApiProperty({ type: String, nullable: true, example: 'DO-2611-00060' }) doNo!: string | null;
  @ApiProperty({ example: 'บจก. สยามพลาสติก', description: 'ชื่อลูกค้า (ไม่มีที่อยู่/เลขภาษี)' })
  customerName!: string;
  @ApiProperty({
    type: String,
    nullable: true,
    example: 'PO-88123',
    description: 'เลขอ้างอิงของลูกค้า',
  })
  customerRef!: string | null;
  @ApiProperty({ example: 'DISPATCHED' }) status!: string;
  @ApiProperty({ enum: POD_STATUSES }) podStatus!: string;
  @ApiProperty({ type: String, nullable: true, example: '8600' }) weightKg!: string | null;
  @ApiProperty({ type: String, nullable: true, example: '12.5' }) cbm!: string | null;
  @ApiProperty({ type: [DriverTodayLineDto] }) lines!: DriverTodayLineDto[];
  @ApiProperty({
    type: DriverTodayPodRequirementsDto,
    nullable: true,
    description:
      'checklist POD ของลูกค้า — มีเฉพาะ DO ที่ส่งที่จุดนี้ (จุดรับ = null) · POD ทำแยกต่อ DO (DRV-160)',
  })
  podRequirements!: DriverTodayPodRequirementsDto | null;
}

export class DriverTodayStopDto {
  @ApiProperty({ example: 'stp_0123456789abcdef0123456789abcdef' }) id!: string;
  @ApiProperty({ example: 1, description: 'ลำดับจุดในเที่ยว' }) sequence!: number;
  @ApiProperty({ enum: ['PICKUP', 'DELIVERY'] }) type!: string;
  @ApiProperty({ enum: ['PENDING', 'ARRIVED', 'COMPLETED', 'FAILED', 'SKIPPED'] }) status!: string;
  @ApiProperty({ type: String, nullable: true, example: 'DELIVERED' }) outcome!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    format: 'date-time',
    description: 'ช่วงเวลานัดของลูกค้า',
  })
  windowStart!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) windowEnd!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time', description: 'เวลาถึงตามแผน' })
  plannedArrival!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) plannedDeparture!:
    string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) arrivedAt!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) departedAt!: string | null;
  @ApiProperty({ type: DriverTodaySiteDto }) site!: DriverTodaySiteDto;
  @ApiProperty({
    type: [DriverTodayDeliveryOrderDto],
    description: 'DO ที่ขึ้นของที่จุดนี้ (จุดรับ) หรือส่งที่จุดนี้ (จุดส่ง) — ไม่รวมใบที่ยกเลิก',
  })
  deliveryOrders!: DriverTodayDeliveryOrderDto[];
}

export class DriverTodayVehicleDto {
  @ApiProperty({ example: 'veh_0123456789abcdef0123456789abcdef' }) id!: string;
  @ApiProperty({ example: '70-1234', description: 'ทะเบียน (snapshot ของเที่ยว)' }) plate!: string;
  @ApiProperty({ type: String, nullable: true, example: '10 ล้อ' }) vehicleType!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    example: '200',
    description:
      'ความจุถังน้ำมัน (ลิตร) — แอปตรวจ "ลิตร ≤ ความจุ × 1.05" ตอนบันทึกน้ำมัน (M15) · null = ไม่ได้ตั้ง',
  })
  tankCapacityL!: string | null;
}

export class DriverTodayTrailerDto {
  @ApiProperty({ example: 'veh_0123456789abcdef0123456789abcdef' }) id!: string;
  @ApiProperty({ example: '70-5678' }) plate!: string;
}

/** P2D-ST4-T05 เลขไมล์ของเที่ยวสำหรับ M16 (DR-16 — กฎตรวจจริงอยู่ที่ server ตอนรับ `odometerReadings[]`) */
export class DriverTodayOdometerDto {
  @ApiProperty({
    type: Number,
    nullable: true,
    example: 245180,
    description:
      'เลขไมล์เริ่ม = เลขไมล์ล่าสุดของรถที่ไม่ใช่เลขไมล์ปิดของเที่ยวนี้ (กม.) — null = รถยังไม่มีเลขไมล์',
  })
  startKm!: number | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    example: 245366,
    description: 'เลขไมล์ปิดเที่ยวที่ server รับแล้ว (source TRIP) — null = ยังไม่บันทึก',
  })
  endKm!: number | null;
}

export class DriverTodayTripDto {
  @ApiProperty({ example: 'trp_0123456789abcdef0123456789abcdef' }) id!: string;
  @ApiProperty({ type: String, nullable: true, example: 'TRP-2611-0041' }) tripNo!: string | null;
  @ApiProperty({ example: '2026-11-30', format: 'date' }) tripDate!: string;
  @ApiProperty({
    enum: DRIVER_TRIP_STATUSES_OUT,
    description:
      'ASSIGNED = จัดรถแล้วรอปล่อยรถ · CANCELLED = ฝ่ายจัดรถยกเลิก (แอปแสดงขีดฆ่า — spec/04 §9 ข้อ 8)',
  })
  status!: string;
  @ApiProperty({
    enum: DRIVER_TRIP_ROLES,
    description: 'PRIMARY = คนขับหลัก · RELIEF = คนขับสำรอง',
  })
  role!: string;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) plannedStartAt!:
    string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) plannedEndAt!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) dispatchedAt!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) cancelledAt!: string | null;
  @ApiProperty({ type: DriverTodayVehicleDto, nullable: true })
  vehicle!: DriverTodayVehicleDto | null;
  @ApiProperty({ type: DriverTodayTrailerDto, nullable: true })
  trailer!: DriverTodayTrailerDto | null;
  @ApiProperty({
    type: String,
    nullable: true,
    example: 'สมศักดิ์ ขยัน',
    description: 'ชื่อคนขับอีกคนของเที่ยว (คนขับหลักเห็นคนขับสำรอง และกลับกัน) — ไม่มีเบอร์',
  })
  partnerName!: string | null;
  @ApiProperty({
    description:
      'เปลี่ยนรถของเที่ยวนี้ผ่าน `PATCH /v1/driver/today/vehicle` ได้ (คนขับหลัก + ยังไม่ปล่อยรถ — docs/01 §4.2)',
  })
  vehicleChangeable!: boolean;
  @ApiProperty({ type: [DriverTodayStopDto] }) stops!: DriverTodayStopDto[];
  @ApiProperty({
    type: DriverTripAcceptanceDto,
    description:
      'M11 รับ/ปฏิเสธงาน (ค่าตั้ง `driverApp.requireAcceptance` — ปิด = `required: false`)',
  })
  acceptance!: DriverTripAcceptanceDto;
  @ApiProperty({
    type: DriverTodayOdometerDto,
    nullable: true,
    description: 'P2D-ST4-T05 เลขไมล์ของเที่ยว (M16 จบเที่ยว — DR-16) · null = เที่ยวไม่มีรถ',
  })
  odometer!: DriverTodayOdometerDto | null;
}

export class DriverTodayReasonDto {
  @ApiProperty({ example: 'rsn_0123456789abcdef0123456789abcdef' }) id!: string;
  @ApiProperty({ example: 'ฉุกเฉินของลูกค้า' }) label!: string;
  @ApiProperty({ description: 'ต้องพิมพ์หมายเหตุ (`note`) ด้วย' }) requiresNote!: boolean;
}

/**
 * P2D-ST4-T03/T04 เหตุผลหน้างานที่แอปเลือกได้ (reason master — snapshot ข้อความเก็บที่ server ตอนรับ event: DRV-170)
 * DELIVERY_FAILED = ส่งไม่สำเร็จ (M13) · REJECTED_BY_RECEIVER = ปฏิเสธรับ (M13 ส่งบางส่วน / บรรทัดที่ส่งไม่ครบใน M4 — D68-90)
 */
export class DriverTodayStopReasonDto {
  @ApiProperty({ example: 'rsn_0123456789abcdef0123456789abcdef' }) id!: string;
  @ApiProperty({ enum: ['DELIVERY_FAILED', 'REJECTED_BY_RECEIVER'] })
  category!: 'DELIVERY_FAILED' | 'REJECTED_BY_RECEIVER';
  @ApiProperty({ example: 'ไม่มีผู้รับ' }) label!: string;
  @ApiProperty({ description: 'ต้องพิมพ์หมายเหตุ (`note`) ด้วย' }) requiresNote!: boolean;
  @ApiProperty({ description: 'ต้องมีรูปหลักฐานอย่างน้อย 1 รูป' }) requiresPhoto!: boolean;
  @ApiProperty({
    description:
      'นัดส่งใหม่อัตโนมัติเมื่อของยังอยู่บนรถ (`UNDELIVERED_RETAIN` — D68-50 · ใช้ได้กับ DELIVERY_FAILED เท่านั้น)',
  })
  autoReschedule!: boolean;
}

/** P2D-ST2-T05 ค่าตั้งแอปของบริษัท (ตั้งค่า → แอปคนขับ · plan/14 §4.1) — แอปใช้ตามที่ได้ในคำตอบล่าสุด */
export class DriverAppSettingsDto {
  @ApiProperty({
    description:
      'docs/04 E1 รับและเริ่มงานใหม่ขณะออฟไลน์ได้ (`offline_enabled`) — งานที่เริ่มแล้วบันทึกออฟไลน์ได้เสมอ · false มีผลเมื่อเปิดแอปใหม่หลังได้ค่า',
  })
  offlineEnabled!: boolean;
  @ApiProperty({
    example: 72,
    description: 'DR-22 ออฟไลน์เกินกี่ชั่วโมงแสดงแบนเนอร์เตือน (ไม่หยุดบันทึก)',
  })
  offlineMaxHours!: number;
  @ApiProperty({
    description:
      'DRV-114 ซ่อนเบอร์ผู้ติดต่อของสถานที่ — true = แสดงเฉพาะปุ่ม "โทร" ไม่แสดงตัวเลข (`site.contact.phone` ยังส่งมาเพื่อโทรออก)',
  })
  hideContactPhone!: boolean;
  @ApiProperty({ description: 'DR-03 ต้องกด "รับงาน" ก่อนเริ่มเที่ยว' })
  requireAcceptance!: boolean;
  @ApiProperty({
    example: 300,
    description: 'รัศมี "ถึงจุด" (เมตร) ของสถานที่ที่ไม่ได้ตั้งรัศมีเอง',
  })
  geofenceDefaultM!: number;
  @ApiProperty({ description: 'กด "ถึงจุด" นอกรัศมีได้โดยเลือกเหตุผล (false = ต้องอยู่ในรัศมี)' })
  allowArriveOutsideGeofence!: boolean;
  @ApiProperty({ description: 'DR-21 แสดงปุ่ม "ขอเบิกเพิ่ม"' }) allowAdvanceRequest!: boolean;
  @ApiProperty({ description: 'DRV-166 แนบรูปจากคลังภาพได้ (false = กล้องเท่านั้น)' })
  allowGalleryPhotos!: boolean;
  @ApiProperty({
    type: String,
    nullable: true,
    example: '1.0.0',
    description: 'รุ่นแอปต่ำสุด (x.y.z) — null = ไม่บังคับ · ทางบังคับอัปเดตมากับ P2D-ST8-T03',
  })
  minAppVersion!: string | null;
}

/** P2D-ST2-T05 ประกาศความเป็นส่วนตัว (DRV-241) — ข้อความหลักเป็นแม่แบบในแอป ช่องเหล่านี้บริษัทแก้ได้ */
export class DriverPrivacyNoticeDto {
  @ApiProperty({
    example: '1.3f9a0c2b7d41',
    description:
      'เวอร์ชันประกาศ (`<แม่แบบ>.<hash ของข้อความที่แสดง>`) — ต่างจากที่คนขับรับทราบ = ต้องรับทราบใหม่ (M10) · เทียบเท่ากันเท่านั้น (ไม่เรียงลำดับ)',
  })
  version!: string;
  @ApiProperty({
    example: 'บริษัท ขนส่งตัวอย่าง จำกัด',
    description: 'ผู้ควบคุมข้อมูล (ไม่ตั้ง = ชื่อองค์กร)',
  })
  controllerName!: string;
  @ApiProperty({ type: String, nullable: true, example: 'คุณสมศรี ใจดี' }) dpoName!: string | null;
  @ApiProperty({ type: String, nullable: true, example: 'dpo@example.co.th' })
  dpoContact!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'ระยะเวลาเก็บข้อมูล (ข้อความ) — null = ใช้ข้อความแม่แบบ',
  })
  retention!: string | null;
}

export class DriverTodayDto {
  @ApiProperty({
    format: 'date-time',
    description: 'เวลาเซิร์ฟเวอร์ — แอปใช้วัด clock skew (ไม่รวมใน ETag)',
  })
  serverTime!: string;
  @ApiProperty({
    example: '2026-11-30',
    format: 'date',
    description: 'วันนี้ตามเวลาไทย (ของเซิร์ฟเวอร์)',
  })
  today!: string;
  @ApiProperty({
    type: [String],
    example: ['2026-11-29', '2026-11-30', '2026-12-01'],
    description: 'วันที่ที่อยู่ในคำตอบนี้',
  })
  dates!: string[];
  @ApiProperty({
    type: String,
    nullable: true,
    example: '02-118-4400',
    description:
      'เบอร์ฝ่ายจัดรถ (ปุ่ม "โทรฝ่ายจัดรถ") = ค่าตั้ง `driverApp.dispatcherPhone` → ไม่ตั้ง = `tracking.contactPhone` (เบอร์บริษัท) · null = ไม่ตั้งทั้งคู่',
  })
  dispatcherPhone!: string | null;
  @ApiProperty({ type: DriverAppSettingsDto, description: 'ค่าตั้งแอปของบริษัท (P2D-ST2-T05)' })
  appSettings!: DriverAppSettingsDto;
  @ApiProperty({ type: DriverPrivacyNoticeDto, description: 'ประกาศความเป็นส่วนตัว (DRV-241)' })
  privacyNotice!: DriverPrivacyNoticeDto;
  @ApiProperty({
    type: DriverTodayVehicleDto,
    nullable: true,
    description: 'รถประจำของคนขับ (ค่าเริ่มต้นตอนจัดรถ) — ไม่ใช่รถของเที่ยว',
  })
  defaultVehicle!: DriverTodayVehicleDto | null;
  @ApiProperty({
    type: [DriverTodayVehicleDto],
    description:
      'รถที่เลือกใช้วันนี้ได้ (sheet "เลือกรถวันนี้") = รถประจำ + รถของเที่ยวตัวเองในช่วงนี้ — รถบริษัทที่พร้อมใช้ (READY) ไม่ใช่หาง · รถประจำอยู่ก่อน',
  })
  vehicleOptions!: DriverTodayVehicleDto[];
  @ApiProperty({
    type: [DriverTodayReasonDto],
    description:
      'เหตุผลที่เลือกได้เมื่อเปลี่ยนรถวันนี้ (reason master หมวด OVERRIDE ที่ใช้งานอยู่)',
  })
  vehicleChangeReasons!: DriverTodayReasonDto[];
  @ApiProperty({
    type: [DriverTodayStopReasonDto],
    description:
      'P2D-ST4-T03/T04 เหตุผลส่งไม่สำเร็จ/ปฏิเสธรับที่ใช้งานอยู่ (reason master หมวด DELIVERY_FAILED, REJECTED_BY_RECEIVER) เรียงตามลำดับที่ตั้ง',
  })
  stopReasons!: DriverTodayStopReasonDto[];
  @ApiProperty({
    type: [DriverTodayTripDto],
    description:
      'เที่ยวที่คนขับนี้เป็นคนขับหลักหรือคนขับสำรอง เรียงตามวัน → เวลาเริ่มตามแผน → เลขเที่ยว',
  })
  trips!: DriverTodayTripDto[];
  @ApiProperty({
    type: DriverTodayDvirDto,
    description:
      'M7 ตรวจรถก่อนออกของวันนี้ (การ์ดบังคับใน M2 เมื่อ `required` และยังไม่ `doneToday`)',
  })
  dvir!: DriverTodayDvirDto;
}

export class DriverChangeVehicleDto {
  @ApiProperty({
    example: 'veh_0123456789abcdef0123456789abcdef',
    description: 'รถบริษัทคันที่ใช้วันนี้',
  })
  @IsString()
  vehicleId!: string;

  @ApiProperty({
    example: 'rsn_0123456789abcdef0123456789abcdef',
    description: 'เหตุผล (จาก `vehicleChangeReasons` ของ `/driver/today`)',
  })
  @IsString()
  reasonCodeId!: string;

  @ApiPropertyOptional({
    maxLength: 500,
    description: 'หมายเหตุ — บังคับเมื่อเหตุผล `requiresNote` (เช่น "อื่นๆ")',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  note?: string;
}

export class DriverVehicleChangeTripDto {
  @ApiProperty({ example: 'trp_0123456789abcdef0123456789abcdef' }) id!: string;
  @ApiProperty({ type: String, nullable: true, example: 'TRP-2611-0041' }) tripNo!: string | null;
  @ApiProperty({
    enum: ['CHANGED', 'UNCHANGED', 'LOCKED'],
    description:
      'CHANGED = เปลี่ยนรถแล้ว · UNCHANGED = ใช้รถคันนี้อยู่แล้ว · LOCKED = ปล่อยรถแล้ว เปลี่ยนไม่ได้ (ให้ฝ่ายจัดรถจัดการ — docs/01 §4.2)',
  })
  result!: 'CHANGED' | 'UNCHANGED' | 'LOCKED';
}

export class DriverVehicleChangeResultDto {
  @ApiProperty({ type: DriverTodayVehicleDto }) vehicle!: DriverTodayVehicleDto;
  @ApiProperty({
    type: [DriverVehicleChangeTripDto],
    description: 'เที่ยววันนี้ที่คนขับนี้เป็นคนขับหลัก',
  })
  trips!: DriverVehicleChangeTripDto[];
}
