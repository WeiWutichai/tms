import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  CONNECTOR_KEY_RE,
  CONNECTOR_STATUSES,
  ERP_CAPABILITIES,
  ERP_MASTER_CODE_KINDS,
  SOR_CHANGE_MODES,
  SOR_FIELD_GROUPS,
  SOR_OWNERS,
  SOR_TAX_OWNER_WARNINGS,
} from '@tms/domain';
import { Transform, Type } from 'class-transformer';
import {
  CONNECTOR_AVAILABILITY,
  CONNECTOR_TIERS,
  type ConnectorAvailability,
  type ConnectorTier,
} from './connector-definition';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  CleanText,
  IsNullable,
  IsOptionalNotNull,
  MasterOptionalReasonDto,
  MasterReasonDto,
} from '../master/master-kit';

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const ERP_CODE_EXAMPLE = 'PP01';

export class ConnectorConfigFieldDto {
  @ApiProperty({ example: 'baseUrl' }) key!: string;
  @ApiProperty({ description: 'credential — ไม่ส่งค่ากลับ, แสดงได้แค่ "ตั้งแล้ว"' })
  secret!: boolean;
  @ApiProperty() required!: boolean;
  @ApiProperty({ enum: ['string', 'url'] }) kind!: 'string' | 'url';
  @ApiProperty({ nullable: true, type: Number }) maxLength!: number | null;
  @ApiProperty({
    nullable: true,
    type: [String],
    description: 'ค่าที่เลือกได้ (null = กรอกอิสระ) — ค่านอกรายการ → 422 `invalid_option`',
  })
  options!: string[] | null;
}

/** adapter ที่เปิดเป็น connector ได้ (catalog ในโค้ด — ไม่มีตัวใดเป็นค่าเริ่มต้น, spec/07 INT-010) */
export class ErpAdapterDto {
  @ApiProperty({ example: 'demo', description: '`adapterKey` ที่ใช้ตอนสร้าง connector' })
  key!: string;
  @ApiProperty({ example: 'Demo ERP' }) displayName!: string;
  @ApiProperty({
    description:
      'true = ERP จำลอง (DemoProvider — สำหรับสาธิต/ทดสอบ ไม่ส่งข้อมูลไปที่ใด) · มีเฉพาะ dev/test/staging ที่เปิด `ERP_DEMO_ADAPTERS` — หน้าจอต้องติดป้าย "จำลอง"',
  })
  demo!: boolean;
  @ApiProperty({
    type: [String],
    enum: ERP_CAPABILITIES,
    description: 'capability ที่ adapter รองรับ (docs/01 §6.1) — UI แสดงเฉพาะที่อยู่ในรายการนี้',
  })
  capabilities!: string[];
  @ApiProperty({
    type: [String],
    enum: ERP_CAPABILITIES,
    description:
      'ST8-T03 capability ที่ adapter ประกาศแต่ยังไม่ได้ทำ (อยู่ใน `capabilities` ด้วย) — แสดงเป็น "ยังไม่รองรับ" เปิดไม่ได้',
  })
  capabilitiesPending!: string[];
  @ApiProperty({
    type: [String],
    enum: ERP_MASTER_CODE_KINDS,
    description:
      'ST7-T18 ชนิดผังรหัสที่ดึงจาก ERP ได้ (`POST /connectors/{id}/master-codes/sync`) — ว่าง = นำเข้าไฟล์ (import `erp_master_code`)',
  })
  masterCodeKinds!: string[];
  @ApiProperty({
    nullable: true,
    type: String,
    enum: ['TMS', 'ERP'],
    description:
      'ST8-T16 เจ้าของเอกสารภาษีที่ระบบบัญชีนี้กำหนดตายตัว (D-55) — ตั้งให้ตอนสร้าง เปลี่ยนไม่ได้ (422 `sor_fixed`) · null = ผู้ดูแลเลือกเอง',
  })
  fixedTaxDocumentOwner!: 'TMS' | 'ERP' | null;
  @ApiProperty({ type: [ConnectorConfigFieldDto] }) configFields!: ConnectorConfigFieldDto[];
  @ApiProperty({
    enum: CONNECTOR_AVAILABILITY,
    description:
      'P1-ST5-T01b `AVAILABLE` = เชื่อมต่อได้ · `COMING_SOON` = ประกาศใน catalog (ConnectorDefinition) แต่ยังไม่มี adapter — ' +
      'หน้าจอแสดงการ์ดแต่ปิดปุ่มเชื่อมต่อ · `POST /connectors` ด้วย key นี้ → 422 `adapter_coming_soon` · ' +
      '`capabilities` = ที่วางแผนไว้ (อยู่ใน `capabilitiesPending` ทั้งหมด)',
  })
  availability!: ConnectorAvailability;
  @ApiProperty({
    example: 'conn',
    description:
      'feature ของแพ็กเกจที่ต้องเปิดจึงใช้ connector นี้ได้ (`conn` = การเชื่อมต่อระบบบัญชี)',
  })
  requiredFeature!: string;
  @ApiProperty({
    nullable: true,
    type: String,
    enum: CONNECTOR_TIERS,
    description:
      'แพ็กเกจขั้นต่ำที่ประกาศ (docs/02 §3.1) — ข้อมูลประกอบ ยังไม่บังคับแยกจาก `requiredFeature` จนกว่าจะมี tier ในแพ็กเกจ · null = ไม่กำหนด',
  })
  minTier!: ConnectorTier | null;
  @ApiProperty({
    description:
      'P1-ST5-T06 tenant นี้มีสิทธิ์ใช้ connector นี้ (แพ็กเกจ/add-on ที่ทีมงานเปิด/override — `assertConnector`) · false = หน้าจอไม่แสดงการ์ด · ' +
      'Console (ไม่ผูก tenant) = true เสมอ',
  })
  entitled!: boolean;
  @ApiProperty({
    description:
      'P1-ST5-T06 ใช้ขั้นตั้งค่า connector บัญชี: ต้องตั้ง `syncFromDate` ก่อนเปิดใช้ (422 `required` ที่ `syncFromDate`) · ' +
      'ดูความคืบหน้าที่ `GET /connectors/{id}/setup`',
  })
  setupFlow!: boolean;
  @ApiProperty({
    description:
      'P1-ST5-T06 มีช่อง `environment` (sandbox / production) — เปิดใช้ด้วย production ได้หลังทดสอบ sandbox ผ่านแล้ว (409 `sandbox_test_required`)',
  })
  sandboxFirst!: boolean;
}

export class ErpAdapterListDto {
  @ApiProperty({ type: [ErpAdapterDto] }) data!: ErpAdapterDto[];
}

/** ST7-T22 webhook ขาเข้าของ connector (ไม่มีค่า token — แสดงครั้งเดียวตอนออก/หมุน) */
export class ConnectorInboundDto {
  @ApiProperty({
    description:
      'adapter รับ webhook ขาเข้าได้ไหม (false = ออก token ไม่ได้ — 409 `inbound_not_supported`)',
  })
  supported!: boolean;
  @ApiProperty({
    nullable: true,
    type: String,
    example: 'whin_Q2x9',
    description: 'ส่วนต้นของ token ปัจจุบัน · null = ยังไม่เปิดรับ (ไม่มี URL)',
  })
  tokenPrefix!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) tokenRotatedAt!:
    string | null;
}

/** ST7-T17 กลุ่ม field → AUTO_SYNC (แก้แล้วส่งการเปลี่ยนไป ERP เอง) / REGENERATE (ต้องสร้างเอกสารฝั่ง ERP ใหม่) */
export class SorFieldSyncDto {
  @ApiProperty({ enum: SOR_CHANGE_MODES, description: 'ราคา' }) PRICE!: string;
  @ApiProperty({ enum: SOR_CHANGE_MODES, description: 'วันที่' }) DATES!: string;
  @ApiProperty({ enum: SOR_CHANGE_MODES, description: 'ค่าใช้จ่ายเพิ่มเติม (accessorial)' })
  ACCESSORIAL!: string;
  @ApiProperty({
    enum: SOR_CHANGE_MODES,
    description: 'เปลี่ยนลูกค้า — REGENERATE เสมอ (docs/04 G3)',
  })
  CUSTOMER!: string;
}

/** ST7-T17 system-of-record ของ connector (docs/04 G3; docs/01 §8.1) — ตกลงกับลูกค้าก่อน go-live (plan/templates/sor-agreement.md) */
export class SystemOfRecordDto {
  @ApiProperty({
    enum: SOR_OWNERS,
    nullable: true,
    type: String,
    description: 'เจ้าของข้อมูลลูกค้า(หลัก) · null = ยังไม่เลือก',
  })
  customerOwner!: string | null;
  @ApiProperty({
    enum: SOR_OWNERS,
    nullable: true,
    type: String,
    description:
      'เจ้าของเอกสารภาษี — ERP (และใบแจ้งหนี้ไปถึง ERP) = TMS ไม่ออกเลขใบกำกับภาษี (ออกเฉพาะใบแจ้งหนี้/ใบวางบิล) · TMS ออกเลขเอกสารของตัวเองเสมอ (D-27) · null = ยังไม่เลือก: TMS ออกเลขตามปกติ แต่เปิด pushInvoice/pushCreditNote/replaceDocument ไม่ได้ (422 `sor_not_chosen`) และคำสั่งส่งเอกสารภาษีถูกพัก',
  })
  taxDocumentOwner!: string | null;
  @ApiProperty({
    type: SorFieldSyncDto,
    description: 'แก้แล้วส่งไป ERP ได้จนรับชำระ (กฎ docs/04 G3 — ไม่ใช่ค่าตั้ง; รับบางส่วนก็นับ)',
  })
  fieldSync!: SorFieldSyncDto;
}

export class EffectiveSystemOfRecordDto extends SystemOfRecordDto {
  @ApiProperty({
    description:
      'TMS ออกเลขใบกำกับภาษีให้เอกสารของนิติบุคคลนี้ได้ไหม — **false ทุกครั้งที่ taxDocumentOwner = ERP** แม้ connector ยังส่งไม่ถึง ERP (D68-04) · หน้าจอซ่อนเลขใบกำกับภาษีเมื่อ false',
  })
  canIssueTaxDocumentNumber!: boolean;
  @ApiProperty({
    nullable: true,
    enum: SOR_TAX_OWNER_WARNINGS,
    type: String,
    description:
      'D68-04: `ERP_NOT_CONNECTED` = ตั้งให้ ERP ออกใบกำกับภาษีแต่ใบแจ้งหนี้ยังไปไม่ถึง ERP (ยังไม่เคยเปิดใช้ / ไม่มี pushInvoice) — **ไม่มีใครออกใบกำกับภาษี** จนกว่าจะเชื่อมสำเร็จหรือผู้ใช้สลับเจ้าของเป็น TMS เอง (`PUT /connectors/{id}/system-of-record` + เหตุผล) · null = ไม่มีคำเตือน',
  })
  taxDocumentOwnerWarning!: string | null;
}

/** ST7-T17 เปลี่ยน system-of-record — ส่งเฉพาะที่เปลี่ยน · เหตุผลบังคับ (ลง audit) */
export class UpdateSystemOfRecordDto extends MasterReasonDto {
  @ApiPropertyOptional({ enum: SOR_OWNERS })
  @IsOptionalNotNull()
  @IsIn(SOR_OWNERS)
  customerOwner?: string;

  @ApiPropertyOptional({ enum: SOR_OWNERS })
  @IsOptionalNotNull()
  @IsIn(SOR_OWNERS)
  taxDocumentOwner?: string;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: { type: 'string', enum: [...SOR_CHANGE_MODES] },
    example: { PRICE: 'REGENERATE' },
    description: `กลุ่มที่เปลี่ยน (${SOR_FIELD_GROUPS.join(', ')}) — กลุ่มที่ไม่ส่งคงค่าเดิม · CUSTOMER ตั้ง AUTO_SYNC ไม่ได้ (422)`,
  })
  @IsOptionalNotNull()
  @IsObject()
  fieldSync?: Record<string, string>;
}

export class ConnectorDto {
  @ApiProperty({ example: 'con_8f3a…' }) id!: string;
  @ApiProperty({ example: 'demo' }) adapterKey!: string;
  @ApiProperty({
    example: 'Demo ERP',
    nullable: true,
    type: String,
    description: 'null = adapter ไม่ได้ติดตั้งในระบบนี้',
  })
  displayName!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: 'cmp_…',
    description:
      'นิติบุคคลที่ใช้ connector นี้ (Invoice As / Tender As) · null = ทุกนิติบุคคลที่ไม่มีของตัวเอง',
  })
  companyId!: string | null;
  @ApiProperty({ nullable: true, type: String, example: ERP_CODE_EXAMPLE }) erpCompanyCode!:
    string | null;
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'string' },
    example: { brn_8f3a: 'PP01-BKK' },
    description: 'สาขา TMS → รหัสบริษัท/สาขาฝั่ง ERP (ไม่มี = ใช้ erpCompanyCode)',
  })
  branchMap!: Record<string, string>;
  @ApiProperty({ enum: CONNECTOR_STATUSES }) status!: string;
  @ApiProperty({ nullable: true, type: String }) statusReason!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) statusChangedAt!:
    string | null;
  @ApiProperty({
    type: [String],
    enum: ERP_CAPABILITIES,
    description: 'capability ที่ adapter รองรับ (ใช้งานได้จริง — ไม่รวมที่ยังไม่ได้ทำ)',
  })
  capabilitiesSupported!: string[];
  @ApiProperty({
    type: [String],
    enum: ERP_CAPABILITIES,
    description:
      'ST8-T03 capability ที่ adapter ประกาศแต่ยังไม่ได้ทำ — เปิดไม่ได้ แสดงเป็น "ยังไม่รองรับ"',
  })
  capabilitiesPending!: string[];
  @ApiProperty({ type: [String], enum: ERP_CAPABILITIES, description: 'ที่ tenant เปิด' })
  capabilitiesEnabled!: string[];
  @ApiProperty({
    type: [String],
    enum: ERP_CAPABILITIES,
    description: 'ใช้ได้จริง = รองรับ ∩ เปิด (ว่างเมื่อยกเลิกการเชื่อม)',
  })
  capabilities!: string[];
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'string' },
    description: 'ค่าตั้งที่ไม่ลับ (base URL ฯลฯ)',
  })
  settings!: Record<string, string>;
  @ApiProperty({
    type: [String],
    example: ['apiKey'],
    description: 'ชื่อช่อง credential ที่ตั้งแล้ว — ค่าไม่ส่งกลับเด็ดขาด',
  })
  credentialKeys!: string[];
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) credentialsUpdatedAt!:
    string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date', example: '2026-12-01' })
  syncFromDate!: string | null;
  @ApiProperty({
    minimum: 0,
    maximum: 1440,
    example: 0,
    description:
      'หน่วงเวลาอ่านเอกสารกลับจากระบบบัญชีมาเทียบรอบหลังส่งสำเร็จ (AFTER_PUSH) ครั้งแรก — นาทีหลังส่งสำเร็จ · 0 = ทันที (ระบบตรวจทุก 1 นาที) · ' +
      'อ่านอีกครั้ง +60 นาทีจากครั้งแรก (docs/01 §6.5; PO 24 พ.ย. 2569)',
  })
  afterPushReconcileDelayMinutes!: number;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) lastHealthAt!: string | null;
  @ApiProperty({ nullable: true, type: Boolean }) lastHealthOk!: boolean | null;
  @ApiProperty({
    nullable: true,
    type: 'object',
    additionalProperties: true,
    description: '{errorClass, code, message} ของ healthCheck ล่าสุดที่ล้ม',
  })
  lastHealthError!: Record<string, unknown> | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) activatedAt!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date-time',
    description:
      'P1-ST5-T06 ทดสอบการเชื่อมต่อผ่านครั้งแรกขณะตั้ง environment = sandbox (null = ยังไม่เคย/ไม่มีช่อง environment)',
  })
  sandboxVerifiedAt!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) disconnectedAt!:
    string | null;
  @ApiProperty({ type: ConnectorInboundDto }) inbound!: ConnectorInboundDto;
  @ApiProperty({ type: SystemOfRecordDto }) systemOfRecord!: SystemOfRecordDto;
  @ApiProperty() version!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

/** ST7-T22 ผลการออก/หมุน token — `token`/`url` แสดงครั้งเดียว */
export class InboundTokenDto {
  @ApiProperty({
    example: 'whin_Q2x9…',
    description: 'token ใหม่ (แสดงครั้งเดียว ระบบเก็บเฉพาะ hash) — token เดิมใช้ไม่ได้ทันที',
  })
  token!: string;
  @ApiProperty({
    example: 'https://api.example.com/v1/inbound/demo/whin_Q2x9…',
    description: 'URL ที่ตั้งในระบบต้นทาง (ERP) ให้ส่ง webhook มา',
  })
  url!: string;
  @ApiProperty({ example: 'whin_Q2x9' }) tokenPrefix!: string;
  @ApiProperty({ format: 'date-time' }) tokenRotatedAt!: string;
  @ApiProperty({ type: ConnectorDto }) connector!: ConnectorDto;
}

export class ConnectorListDto {
  @ApiProperty({ type: [ConnectorDto] }) data!: ConnectorDto[];
}

export class ConnectorListQuery {
  @ApiPropertyOptional({
    enum: CONNECTOR_STATUSES,
    description: 'ไม่ระบุ = ทุกสถานะยกเว้น DISCONNECTED',
  })
  @IsOptional()
  @IsIn(CONNECTOR_STATUSES)
  status?: string;
}

export class CreateConnectorDto {
  @ApiPropertyOptional({
    enum: SOR_OWNERS,
    description:
      'ST7-T17 เจ้าของเอกสารภาษี — ไม่ส่ง = ยังไม่เลือก (ค่าเริ่มต้นของ capabilitiesEnabled ไม่รวม pushInvoice/pushCreditNote/replaceDocument)',
  })
  @IsOptionalNotNull()
  @IsIn(SOR_OWNERS)
  taxDocumentOwner?: string;

  @ApiPropertyOptional({ enum: SOR_OWNERS, description: 'ST7-T17 เจ้าของข้อมูลลูกค้า(หลัก)' })
  @IsOptionalNotNull()
  @IsIn(SOR_OWNERS)
  customerOwner?: string;

  @ApiProperty({
    example: 'demo',
    pattern: CONNECTOR_KEY_RE.source,
    description: 'จาก GET /connectors/adapters',
  })
  @IsString()
  @Matches(CONNECTOR_KEY_RE)
  adapterKey!: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    example: 'cmp_…',
    description: 'ไม่ส่ง/null = ทุกนิติบุคคล',
  })
  @IsNullable()
  @IsString()
  companyId?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, maxLength: 64, example: ERP_CODE_EXAMPLE })
  @IsNullable()
  @CleanText()
  @IsString()
  @MaxLength(64)
  erpCompanyCode?: string | null;

  @ApiPropertyOptional({ type: 'object', additionalProperties: { type: 'string' } })
  @IsOptionalNotNull()
  @IsObject()
  branchMap?: Record<string, string>;

  @ApiPropertyOptional({
    type: [String],
    enum: ERP_CAPABILITIES,
    description: 'ไม่ส่ง = เปิดทุกตัวที่ adapter รองรับ',
  })
  @IsOptionalNotNull()
  @IsArray()
  @ArrayMaxSize(ERP_CAPABILITIES.length)
  @IsIn(ERP_CAPABILITIES, { each: true })
  capabilitiesEnabled?: string[];

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: { type: 'string' },
    description: 'ค่าที่ไม่ลับตาม configFields',
  })
  @IsOptionalNotNull()
  @IsObject()
  settings?: Record<string, string>;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: { type: 'string' },
    description: 'ช่อง secret ตาม configFields — เก็บเข้ารหัส ไม่ส่งกลับ',
  })
  @IsOptionalNotNull()
  @IsObject()
  credentials?: Record<string, string>;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    format: 'date',
    description: '≤ วันนี้ (เวลาไทย)',
  })
  @IsNullable()
  @Matches(DATE_ONLY)
  @IsISO8601({ strict: true })
  syncFromDate?: string | null;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 1440,
    description:
      'หน่วงเวลาอ่านเอกสารกลับมาเทียบรอบ AFTER_PUSH ครั้งแรก (นาทีหลังส่งสำเร็จ) 0–1440 · ไม่ส่ง = ค่าเดิม (สร้างใหม่ = 0 ทันที)',
  })
  @IsOptionalNotNull()
  @IsInt()
  @Min(0)
  @Max(1440)
  afterPushReconcileDelayMinutes?: number;
}

/** แก้ค่าตั้ง (ไม่แก้นิติบุคคล/adapter — ยกเลิกแล้วสร้างใหม่) */
export class UpdateConnectorDto {
  @ApiPropertyOptional({
    maxLength: 500,
    description:
      'ST7-T21 เหตุผล (≥ 10 ตัวอักษร ลง audit) — **บังคับเมื่อเปิด `fetchPaymentStatus`** (ดึงสถานะรับชำระ: TMS จะบันทึกรายการรับชำระจากยอดที่ระบบบัญชีรายงาน) · ' +
      'capability นี้ไม่เปิดเป็นค่าเริ่มต้น ต้องเปิดเอง → ไม่มีเหตุผล = 422',
  })
  @IsOptional()
  @CleanText()
  @IsString()
  @MaxLength(500)
  @Transform(({ value }: { value: unknown }) => (value === '' ? undefined : value))
  reason?: string;

  @ApiPropertyOptional({ nullable: true, type: String, maxLength: 64 })
  @IsNullable()
  @CleanText()
  @IsString()
  @MaxLength(64)
  erpCompanyCode?: string | null;

  @ApiPropertyOptional({ type: 'object', additionalProperties: { type: 'string' } })
  @IsOptionalNotNull()
  @IsObject()
  branchMap?: Record<string, string>;

  @ApiPropertyOptional({ type: [String], enum: ERP_CAPABILITIES })
  @IsOptionalNotNull()
  @IsArray()
  @ArrayMaxSize(ERP_CAPABILITIES.length)
  @IsIn(ERP_CAPABILITIES, { each: true })
  capabilitiesEnabled?: string[];

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: { type: 'string' },
    description: 'แทนค่าที่ไม่ลับทั้งชุด',
  })
  @IsOptionalNotNull()
  @IsObject()
  settings?: Record<string, string>;

  @ApiPropertyOptional({ nullable: true, type: String, format: 'date' })
  @IsNullable()
  @Matches(DATE_ONLY)
  @IsISO8601({ strict: true })
  syncFromDate?: string | null;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 1440,
    description:
      'หน่วงเวลาอ่านเอกสารกลับมาเทียบรอบ AFTER_PUSH ครั้งแรก (นาทีหลังส่งสำเร็จ) 0–1440 · ไม่ส่ง = ค่าเดิม (สร้างใหม่ = 0 ทันที)',
  })
  @IsOptionalNotNull()
  @IsInt()
  @Min(0)
  @Max(1440)
  afterPushReconcileDelayMinutes?: number;
}

export class ConnectorCredentialsDto {
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'string' },
    description:
      'credential ที่เปลี่ยน (อย่างน้อย 1 ช่อง) — รวมกับค่าเดิม: ช่องที่ไม่ส่งคงค่าเดิม · ช่อง secret ที่บังคับต้องมีค่าหลังรวม',
  })
  @IsObject()
  credentials!: Record<string, string>;

  @ApiPropertyOptional({
    enum: ['sandbox', 'production'],
    description:
      'P1-ST5-T06 เปลี่ยนช่อง `environment` ไปพร้อม credential ชุดใหม่ในคำขอเดียว (เฉพาะ adapter ที่มีช่องนี้ — ไม่มี = 422) · ' +
      'connector ที่เปิดอยู่จะหยุดเป็น PAUSED (ต้องเปิดใช้ใหม่ = ทดสอบกับปลายทางใหม่)',
  })
  @IsOptional()
  @IsIn(['sandbox', 'production'])
  environment?: 'sandbox' | 'production';

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @CleanText()
  @IsString()
  @MaxLength(500)
  @Transform(({ value }: { value: unknown }) => (value === '' ? undefined : value))
  reason?: string;
}

export class ConnectorActionDto extends MasterOptionalReasonDto {}
export class ConnectorReasonDto extends MasterReasonDto {}

export class ConnectorMasterCodeGapDto {
  @ApiProperty({
    enum: ['UNIT', 'SALESPERSON', 'ACCOUNT', 'ITEM', 'VAT_RATE', 'CUSTOMER', 'CARRIER'],
    example: 'UNIT',
  })
  kind!: string;
  @ApiProperty({ nullable: true, type: String, example: 'เที่ยว' }) value!: string | null;
  @ApiProperty({ type: [String], example: ['salePerson'] }) fields!: string[];
  @ApiProperty({ enum: ['MISSING', 'UNKNOWN', 'AMBIGUOUS', 'NO_CATALOGUE'] }) status!: string;
}

export const SETUP_STEP_KEYS = [
  'credentials',
  'sandbox_test',
  'test',
  'mapping',
  'sync_from_date',
  'enabled',
] as const;
export const SETUP_STEP_STATES = ['done', 'todo', 'warn', 'not_needed'] as const;
export const SETUP_BLOCKERS = [
  'credentials_missing',
  'sandbox_test_required',
  'sync_from_date_required',
] as const;

export class ConnectorSetupStepDto {
  @ApiProperty({ enum: SETUP_STEP_KEYS }) key!: string;
  @ApiProperty({
    enum: SETUP_STEP_STATES,
    description:
      '`done` ผ่านแล้ว · `todo` ยังไม่ทำ · `warn` ยังไม่ครบแต่ไม่ขวาง (ผังรหัส — เอกสารออกได้ตามปกติ คำสั่งส่งพักไว้จนผังพร้อม) · `not_needed` ไม่ต้องทำ',
  })
  state!: string;
  @ApiProperty({ nullable: true, type: String, format: 'date-time', description: 'เวลาที่ผ่าน' })
  at!: string | null;
}

export class ConnectorSetupDto {
  @ApiProperty({
    description: 'ใช้ขั้นตั้งค่า connector บัญชี (false = adapter เดิม — ทุกขั้นเป็นข้อมูลประกอบ)',
  })
  setupFlow!: boolean;
  @ApiProperty({ nullable: true, type: String, enum: ['sandbox', 'production'] })
  environment!: string | null;
  @ApiProperty({ type: [ConnectorSetupStepDto], description: 'เรียงตามลำดับขั้น' })
  steps!: ConnectorSetupStepDto[];
  @ApiProperty({
    type: [String],
    enum: SETUP_BLOCKERS,
    description:
      'สิ่งที่ขวางการเปิดใช้ (`POST /connectors/{id}/resume`) — ว่าง = เปิดได้เมื่อทดสอบผ่าน',
  })
  blockers!: string[];
  @ApiProperty({ type: () => [ConnectorMasterCodeGapDto] })
  masterCodeGaps!: ConnectorMasterCodeGapDto[];
}

export class ConnectorHealthDto {
  @ApiProperty() ok!: boolean;
  @ApiProperty({ nullable: true, type: String, example: 'AUTH' }) errorClass!: string | null;
  @ApiProperty({ nullable: true, type: String }) code!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'ข้อความภาษาไทยตามรหัสผล (ST8-T03) — แสดงผู้ใช้ได้',
  })
  message!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'ข้อความดิบจากปลายทาง (ตัด credential แล้ว) สำหรับผู้ดูแล/support',
  })
  detail!: string | null;
  @ApiProperty({
    type: () => [ConnectorMasterCodeGapDto],
    description:
      'ST8-T06 สิ่งที่ยังไม่พร้อมก่อนส่งเอกสารเข้า ERP (เช่น ยังไม่มีผังหน่วย / พนักงานขายไม่อยู่ในผัง) — ว่าง = พร้อม · ไม่ทำให้ผลทดสอบล้ม',
  })
  masterCodeGaps!: ConnectorMasterCodeGapDto[];
  @ApiProperty({ format: 'date-time' }) checkedAt!: string;
  @ApiProperty({ type: ConnectorDto }) connector!: ConnectorDto;
}

export class EffectiveConnectorQuery {
  @ApiPropertyOptional({
    example: 'cmp_…',
    description:
      'นิติบุคคล — ไม่ระบุทั้งนิติบุคคลและสาขา = ค่าเริ่มต้นระดับ tenant (connector ทุกนิติบุคคล หรือ Standalone)',
  })
  @IsOptional()
  @IsString()
  companyId?: string;

  @ApiPropertyOptional({ example: 'brn_…' })
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional({
    enum: ['invoice', 'tender'],
    default: 'invoice',
    description: 'ออกบิลในนาม / จ้างในนาม',
  })
  @IsOptional()
  @IsIn(['invoice', 'tender'])
  kind?: 'invoice' | 'tender';
}

/** connector ที่เอกสารของนิติบุคคล/สาขาใช้ (routing ตามนิติบุคคล) — standalone = ไม่มี */
const SYNC_MODES = ['NOT_APPLICABLE', 'PUSH', 'REPLACE', 'MANUAL'];

/** docs/01 §6.1 — PUSH = ส่งด้วย method ของประเภทนั้น · REPLACE = ใบปรับส่งเป็นภาพรวมหลังปรับ · MANUAL = SKIPPED + แจ้งบัญชีทำมือ */
export class DocumentSyncDto {
  @ApiProperty({ enum: SYNC_MODES }) invoice!: string;
  @ApiProperty({ enum: SYNC_MODES }) creditNote!: string;
  @ApiProperty({ enum: SYNC_MODES }) debitNote!: string;
  @ApiProperty({ enum: SYNC_MODES }) settlement!: string;
}

export class EffectiveConnectorDto {
  @ApiProperty({ description: 'true = ไม่เชื่อม ERP (ทุก flow ทำใน TMS)' }) standalone!: boolean;
  @ApiProperty({ nullable: true, type: String }) connectorId!: string | null;
  @ApiProperty({ example: 'standalone' }) adapterKey!: string;
  @ApiProperty({ nullable: true, type: String }) displayName!: string | null;
  @ApiProperty({
    description:
      'false = adapter ของ connector ไม่ได้ติดตั้ง/ปิดใน environment นี้ (เช่น demo ใน production) — ไม่ส่ง/ไม่ดึง',
  })
  adapterAvailable!: boolean;
  @ApiProperty({ nullable: true, enum: CONNECTOR_STATUSES }) status!: string | null;
  @ApiProperty({
    type: [String],
    enum: ERP_CAPABILITIES,
    description: 'ใช้ได้จริง (UI แสดงเฉพาะที่อยู่ในรายการนี้)',
  })
  capabilities!: string[];
  @ApiProperty({
    type: DocumentSyncDto,
    description:
      'มีขั้น sync ไหมต่อประเภทเอกสาร (ST7-T14) — `NOT_APPLICABLE` = ไม่แสดงสถานะ sync, เอกสารเดินสถานะใน TMS เอง (invoice ISSUED → PAID ไม่มี SENT)',
  })
  documentSync!: DocumentSyncDto;
  @ApiProperty({ description: 'ส่ง/ดึงได้ตอนนี้ (ACTIVE) — false = เอกสารเข้าคิวรอ' })
  sending!: boolean;
  @ApiProperty({ enum: ['company', 'tenant', 'none'] }) scope!: string;
  @ApiProperty({ nullable: true, type: String }) erpCompanyCode!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: 'cmp_…',
    description: 'นิติบุคคลที่ routing เลือก (null = ไม่ได้ระบุ — ค่าระดับ tenant)',
  })
  companyId!: string | null;
  @ApiProperty({ nullable: true, type: String, example: 'brn_…' }) branchId!: string | null;
  @ApiProperty({
    type: EffectiveSystemOfRecordDto,
    description:
      'ST7-T17 system-of-record ที่ใช้กับนิติบุคคลนี้ — connector ที่ยังไม่ยกเลิก (แม้หยุดชั่วคราว/แพ็กเกจปิดการเชื่อมต่อ) ใช้กฎของ connector · ไม่มี = TMS ทั้งหมด',
  })
  systemOfRecord!: EffectiveSystemOfRecordDto;
}

/** ST7-T22 ผลการรับ webhook ขาเข้า */
export class InboundReceiptDto {
  @ApiProperty({ example: true }) received!: boolean;
  @ApiProperty({
    description: 'true = event นี้ (provider + eventKey เดิม) เคยรับแล้ว — ไม่ประมวลผลซ้ำ',
  })
  duplicate!: boolean;
  @ApiProperty({ example: 'ibe_8f3a…', description: 'รายการใน ledger' }) id!: string;
}

// ---------- ST7-T20 คำสั่งที่ส่งผ่าน connector (บันทึกการซิงก์ย่อ) + Platform Console ----------

const COMMAND_STATUSES = [
  'PENDING',
  'IN_FLIGHT',
  'DONE',
  'FAILED_RETRYABLE',
  'FAILED_FINAL',
  'SKIPPED',
] as const;

export class ConnectorCommandQuery {
  @ApiPropertyOptional({ enum: COMMAND_STATUSES })
  @IsOptional()
  @IsIn(COMMAND_STATUSES)
  status?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 200, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

/**
 * คำสั่ง 1 รายการในคิว outbox ของ connector (sink `erp`) — ไม่มี payload/ผลลัพธ์ดิบ (request/response log ตัด secret = ST7-T19)
 */
export class ConnectorCommandDto {
  @ApiProperty({ example: 'obx_…' }) id!: string;
  @ApiProperty({ example: 'PUSH_INVOICE' }) operation!: string;
  @ApiProperty({ example: 'invoice' }) entityType!: string;
  @ApiProperty({ description: 'id ของเอกสารใน TMS (uuid)' }) localId!: string;
  @ApiProperty({ enum: COMMAND_STATUSES }) status!: string;
  @ApiProperty() attempt!: number;
  @ApiProperty({ nullable: true, type: String, example: 'TRANSIENT' }) errorClass!: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'รหัสผิดพลาดล่าสุด (ไม่มีข้อความดิบ)' })
  errorCode!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) doneAt!: string | null;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class ConnectorCommandListDto {
  @ApiProperty({ type: [ConnectorCommandDto] }) data!: ConnectorCommandDto[];
}
