import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, Matches } from 'class-validator';
import { SCORE_TIERS } from '@tms/domain';

/** `GET /v1/driving-scores` — เดือน (ค่าเริ่ม = เดือนนี้ เวลาไทย) + กรองคนขับ (ใช้ในแท็บ "คะแนนการขับขี่" ของ drawer คนขับ) */
export class DrivingScoreListQuery {
  @ApiPropertyOptional({
    example: '2026-11',
    description: 'เดือน `YYYY-MM` (เวลาไทย) — ไม่ส่ง = เดือนนี้',
  })
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'month must be YYYY-MM' })
  month?: string;

  @ApiPropertyOptional({ example: 'drv_…', description: 'เฉพาะคนขับคนนี้' })
  @IsOptional()
  @IsString()
  driver?: string;
}

export class DrivingScoreDriverDto {
  @ApiProperty({ example: 'drv_…' }) id!: string;
  @ApiProperty({ example: 'DRV-0001' }) code!: string;
  @ApiProperty({ example: 'สมชาย ใจดี' }) name!: string;
}

export class DrivingScoreTrendDto {
  @ApiProperty({ example: '2026-09' }) month!: string;
  @ApiProperty({ type: Number, nullable: true, example: 88 }) score!: number | null;
}

export class DrivingScorePenaltiesDto {
  @ApiProperty({
    example: 2.5,
    description: 'คะแนนที่หักจากขับเร็วเกิน (น้ำหนัก × ครั้งต่อ 100 กม.)',
  })
  speeding!: number;
  @ApiProperty({
    example: 10,
    description: 'คะแนนที่หักจากขับต่อเนื่องเกินกำหนด (น้ำหนัก × ครั้ง)',
  })
  continuous!: number;
}

/** เกณฑ์/น้ำหนักที่ใช้คำนวณแถวนี้ (ค่าตั้ง `drivingScore.*` ณ เวลาคำนวณ) */
export class DrivingScoreParamsDto {
  @ApiProperty({ example: 80 }) speedLimitKmh!: number;
  @ApiProperty({ example: 30 }) speedingMinSeconds!: number;
  @ApiProperty({ example: 240 }) continuousMaxMinutes!: number;
  @ApiProperty({ example: 30 }) restMinMinutes!: number;
  @ApiProperty({ example: 8 }) dailyMaxHours!: number;
  @ApiProperty({ example: 5 }) weightSpeeding!: number;
  @ApiProperty({ example: 10 }) weightContinuous!: number;
  @ApiProperty({ example: 300 }) minRankKm!: number;
}

/**
 * คะแนนการขับของคนขับหนึ่งคนในเดือน (spec/06 FLT-M `DrivingScoreMonthly`) — ข้อมูลเพื่อโค้ช/จูงใจ ไม่ผูกการลงโทษใด ๆ (spec/08)
 * เบรกแรง/เร่งแรง/จอดติดเครื่อง = `null` เสมอ: จุด GPS จากมือถือไม่มี event ของ GPS provider/สถานะเครื่องยนต์ (FLT-240 · FLT-M §8)
 */
export class DrivingScoreDto {
  @ApiProperty({ example: 'dscr_…' }) id!: string;
  @ApiProperty({ type: DrivingScoreDriverDto }) driver!: DrivingScoreDriverDto;
  @ApiProperty({ example: '2026-11' }) month!: string;
  @ApiProperty({
    enum: ['PROVISIONAL', 'FINAL'],
    description:
      'PROVISIONAL = เดือนยังไม่ปิด (คำนวณทุกวัน 02:00) · FINAL = ปิดแล้ววันที่ 3 ของเดือนถัดไป (FLT-243)',
  })
  status!: 'PROVISIONAL' | 'FINAL';
  @ApiProperty({
    enum: ['driver_app'],
    description: 'แหล่งจุด GPS — driver_app = มือถือคนขับ (ความแม่นต่ำกว่า GPS ติดรถ — FLT-M §8)',
  })
  source!: 'driver_app';
  @ApiProperty({ example: '1234.56', description: 'ระยะทาง (กม.) จากจุด GPS' }) km!: string;
  @ApiProperty({ example: 18, description: 'เที่ยวที่มีจุด GPS ในเดือน' }) trips!: number;
  @ApiProperty({ example: 152.5, description: 'ชั่วโมงขับรวม (ความเร็ว ≥ 5 กม./ชม.)' })
  drivingHours!: number;
  @ApiProperty({ example: 20, description: 'วันที่มีการขับ' }) drivingDays!: number;
  @ApiProperty({
    type: Number,
    nullable: true,
    example: 7.6,
    description: 'ชั่วโมงขับเฉลี่ยต่อวันที่ขับ',
  })
  avgHoursPerDay!: number | null;
  @ApiProperty({
    example: 1,
    description: 'วันที่ชั่วโมงขับเกิน `dailyMaxHours` (แสดงอย่างเดียว ไม่หักคะแนน)',
  })
  dailyExceeded!: number;
  @ApiProperty({ example: 3, description: 'ขับเร็วเกินกำหนด (ครั้ง)' }) speedingEvents!: number;
  @ApiProperty({
    type: Number,
    nullable: true,
    example: 0.24,
    description: 'ขับเร็วเกิน ครั้งต่อ 100 กม.',
  })
  speedingPer100Km!: number | null;
  @ApiProperty({ example: 1, description: 'ขับต่อเนื่องเกินกำหนด (ครั้ง)' })
  continuousEvents!: number;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'เบรกแรง — ไม่มีข้อมูล (ต้องมี GPS connector) = null',
  })
  harshBrakeEvents!: number | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'เร่งแรง — ไม่มีข้อมูล (ต้องมี GPS connector) = null',
  })
  harshAccelEvents!: number | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'จอดติดเครื่อง (นาที) — ไม่มีสถานะเครื่องยนต์ = null',
  })
  idlingMinutes!: number | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    example: 86,
    description: '0–100 · ไม่มีระยะ = null',
  })
  score!: number | null;
  @ApiProperty({
    enum: SCORE_TIERS,
    nullable: true,
    description: 'good = ดีมาก (≥ 85) · normal = ปกติ (70–84) · poor = ต้องปรับปรุง (< 70)',
  })
  tier!: (typeof SCORE_TIERS)[number] | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'อันดับในเดือน (คะแนนเท่ากันอันดับเดียวกัน) — ระยะ < `minRankKm` = null (FLT-242)',
  })
  rank!: number | null;
  @ApiProperty({ type: Number, nullable: true, description: 'คะแนนเดือนก่อน' }) prevScore!:
    number | null;
  @ApiProperty({
    type: [DrivingScoreTrendDto],
    description: 'แนวโน้ม 3 เดือน (เก่า → ใหม่ รวมเดือนนี้)',
  })
  trend!: DrivingScoreTrendDto[];
  @ApiProperty({ type: DrivingScorePenaltiesDto }) penalties!: DrivingScorePenaltiesDto;
  @ApiProperty({ type: DrivingScoreParamsDto }) params!: DrivingScoreParamsDto;
  @ApiProperty({ format: 'date-time' }) computedAt!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) finalizedAt!: string | null;
}

export class DrivingScoreSummaryDto {
  @ApiProperty({ example: 12, description: 'คนขับที่มีข้อมูลในเดือน' }) drivers!: number;
  @ApiProperty({
    type: Number,
    nullable: true,
    example: 84,
    description: 'คะแนนเฉลี่ย (ปัดเป็นจำนวนเต็ม)',
  })
  avgScore!: number | null;
  @ApiProperty({ example: '15230.50' }) km!: string;
  @ApiProperty({ example: 5 }) speedingEvents!: number;
  @ApiProperty({ type: Number, nullable: true, example: 0.03 }) speedingPer100Km!: number | null;
  @ApiProperty({ example: 2 }) continuousEvents!: number;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'จอดติดเครื่อง (ชม.) — ไม่มีข้อมูล = null',
  })
  idlingHours!: number | null;
}

/**
 * กลุ่ม "ไม่ทราบคนขับ" ของเดือน (spec/06 FLT-241) — จุด GPS ของเที่ยวที่ไม่มีคนขับหลัก
 * ไม่นับเข้าคะแนนใคร · ไม่มีคะแนน/อันดับ · ไม่รวมใน `summary`/`counts`
 */
export class DrivingScoreUnknownDriverDto {
  @ApiProperty({ enum: ['PROVISIONAL', 'FINAL'] }) status!: 'PROVISIONAL' | 'FINAL';
  @ApiProperty({ example: '312.40', description: 'ระยะทาง (กม.) จากจุด GPS' }) km!: string;
  @ApiProperty({ example: 2, description: 'เที่ยวที่ไม่มีคนขับหลักที่มีจุด GPS ในเดือน' })
  trips!: number;
  @ApiProperty({ example: 6.5, description: 'ชั่วโมงขับรวม (ความเร็ว ≥ 5 กม./ชม.)' })
  drivingHours!: number;
  @ApiProperty({ example: 1, description: 'ขับเร็วเกินกำหนด (ครั้ง)' }) speedingEvents!: number;
  @ApiProperty({ type: Number, nullable: true, example: 0.32 }) speedingPer100Km!: number | null;
  @ApiProperty({ example: 0, description: 'ขับต่อเนื่องเกินกำหนด (ครั้ง)' })
  continuousEvents!: number;
  @ApiProperty({ format: 'date-time' }) computedAt!: string;
}

export class DrivingScoreCountsDto {
  @ApiProperty() all!: number;
  @ApiProperty({ description: 'ดีมาก (≥ 85)' }) good!: number;
  @ApiProperty({ description: 'ปกติ (70–84)' }) normal!: number;
  @ApiProperty({ description: 'ต้องปรับปรุง (< 70)' }) poor!: number;
}

export class DrivingScoreListDto {
  @ApiProperty({ example: '2026-11' }) month!: string;
  @ApiProperty({
    enum: ['PROVISIONAL', 'FINAL'],
    nullable: true,
    description: 'สถานะของเดือน — ยังไม่มีการคำนวณ = null',
  })
  status!: 'PROVISIONAL' | 'FINAL' | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true, description: 'คำนวณล่าสุด' })
  computedAt!: string | null;
  @ApiProperty({ example: 300, description: 'ระยะขั้นต่ำต่อเดือนเพื่อจัดอันดับ' })
  minRankKm!: number;
  @ApiProperty({ example: 240, description: 'เกณฑ์ขับต่อเนื่อง (นาที) ที่ใช้' })
  continuousMaxMinutes!: number;
  @ApiProperty({ type: DrivingScoreSummaryDto }) summary!: DrivingScoreSummaryDto;
  @ApiProperty({
    type: DrivingScoreUnknownDriverDto,
    nullable: true,
    description:
      'กลุ่ม "ไม่ทราบคนขับ" (FLT-241 — ไม่นับเข้าคะแนนใคร) · ไม่มีข้อมูลหรือกรอง `driver` = null',
  })
  unknownDriver!: DrivingScoreUnknownDriverDto | null;
  @ApiProperty({ type: DrivingScoreCountsDto }) counts!: DrivingScoreCountsDto;
  @ApiProperty({
    type: [DrivingScoreDto],
    description:
      'ทุกคนขับที่มีข้อมูลในเดือน เรียงตามอันดับ (ไม่จัดอันดับต่อท้าย เรียงคะแนน) — ไม่แบ่งหน้า (1 แถว/คนขับ)',
  })
  data!: DrivingScoreDto[];
}
