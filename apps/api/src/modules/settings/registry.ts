import {
  DEFAULT_EXPIRY_ALERTS,
  expiryAlertsError,
  normalizeExpiryAlerts,
  type ExpiryAlerts,
} from '../reminders/expiry-alerts';
/**
 * Registry ค่าตั้งองค์กร (ST1-T17; docs/04 I "ตั้งค่าองค์กร", spec/01 §13) — stage ถัดไปลงทะเบียน key เพิ่มที่นี่
 * ทุก key มี type + default; ค่าที่ผิด type ถูกปฏิเสธ (422) · ไม่มีแถวใน tenant_setting = ใช้ default
 * `store: 'tenant'` = เก็บในคอลัมน์ของตาราง tenant (ใช้ร่วมกับส่วนอื่นที่อ่านอยู่แล้ว)
 */
import {
  DEFAULT_MAX_AUTO_RESCHEDULES,
  DEFAULT_POD_REQUIREMENTS,
  DEFAULT_WHT_MINIMUM_BAHT,
  dvirTemplateErrors,
  normalizeDvirTemplate,
  type DvirTemplateSetting,
  MAX_AUTO_RESCHEDULES_LIMIT,
  parsePodRequirements,
} from '@tms/domain';
import { DRIVING_SCORE_DEFAULTS as DS } from '@tms/domain';
import {
  FINANCE_DOCUMENT_RETENTION,
  RETENTION_MAX,
  RETENTION_MIN,
} from '../retention/retention-policy';

/** ST6-T07 วงเงิน step-up อนุมัติใบสำคัญจ่าย (บาท, ยอดสุทธิ) — ค่าเริ่ม [DECISION spec/12 §3] */
export const SETTLEMENT_STEP_UP_DEFAULT = 100_000;
/** เพดาน = numeric(14,2) ส่วนจำนวนเต็ม */
export const SETTLEMENT_STEP_UP_MAX = 999_999_999_999;

/**
 * ST8-T13 แทนที่เอกสารในระบบบัญชีที่บอกสถานะลงบัญชีไม่ได้ (เช่น KRS) — ใบที่อายุ **เกิน** N วันต้องมีผู้อนุมัติก่อนส่ง (docs/01 A.2/A.6
 * "กฎอายุ N วัน") · docs ไม่ให้ค่า N → ค่าเริ่ม 0 = ทางระมัดระวัง (ใบที่ออกก่อนวันนี้ต้องอนุมัติทุกใบ) [OPEN — PO] spec/12 §3
 */
export const ERP_REPLACE_APPROVAL_DAYS_DEFAULT = 0;

/**
 * P2D-ST2-T05 ค่าตั้งแอปคนขับ (plan/14 §4.1 · docs/01 §3.9 `tenant_settings`) — ชื่อในตารางของ docs ↔ key ที่นี่:
 * `offline_enabled` ↔ `driverApp.offlineEnabled` · `dispatcher_phone` ↔ `driverApp.dispatcherPhone` ·
 * `driver_device_trust_days` ↔ `driverApp.deviceTrustDays` ([DECISION — lead 1 ธ.ค. 2569, ย้อนได้] ใช้รูปแบบ key เดียวกับ registry
 * `กลุ่ม.camelCase` แทน snake_case) · `dvir_required`/`dvir_template` มากับ P2D-ST7 · `messageRetentionDays` มากับงานข้อความ (DR-26)
 */
export const DRIVER_DEVICE_TRUST_DAYS_DEFAULT = 30;
export const DRIVER_OFFLINE_MAX_HOURS_DEFAULT = 72;
/** เวอร์ชันแม่แบบประกาศความเป็นส่วนตัว (ข้อความหลักอยู่ในแอป — "ร่าง รอทนาย" X-17) · แม่แบบเปลี่ยน = เพิ่มเลขนี้ */
export const DRIVER_PRIVACY_TEMPLATE_VERSION = 1;
/** `PRIVACY_NOTICE_VERSION` ของแอปคนขับรุ่นล่าสุด (test ตรวจว่าตรงกับ apps/driver) — รับทราบแม่แบบอื่น = ต้องรับทราบใหม่ */
export const DRIVER_PRIVACY_APP_TEMPLATE = 'draft-2026-12-01';
/** ค่าตั้งที่ประกอบเป็นประกาศความเป็นส่วนตัว (DRV-241) — แก้ key ใด = เวอร์ชันประกาศเปลี่ยน (แอปขอรับทราบใหม่ — M10) */
export const DRIVER_PRIVACY_KEYS = [
  'driverApp.privacyControllerName',
  'driverApp.privacyDpoName',
  'driverApp.privacyDpoContact',
  'driverApp.privacyRetention',
] as const;

/** ST9-T06 DO ส่งถึงแล้วเกินกี่วันจึงขึ้นรายงาน/แจ้งเตือน "ยังไม่วางบิล" — ค่าเริ่ม [DECISION spec/12 §3] */
export const UNBILLED_ALERT_DAYS_DEFAULT = 7;

export type SettingType =
  | { kind: 'string'; max: number; nullable?: boolean }
  /** เลขรุ่นแอป `x.y.z` (P2D-ST2-T05 `driverApp.minAppVersion`) — null = ไม่บังคับ */
  | { kind: 'semver'; nullable: true }
  | { kind: 'enum'; values: readonly (string | number)[] }
  | { kind: 'bool' }
  | { kind: 'int'; min: number; max: number; nullable?: boolean }
  /** id ของ entity อื่น (เช่น `cmp_…`) — ตรวจว่ามีอยู่จริงที่ service */
  | { kind: 'ref'; entity: 'company' | 'document'; nullable: true }
  /** POD checklist ค่าเริ่มต้นของ tenant (ST4-T05) — ตรวจด้วย `parsePodRequirements` ของ @tms/domain */
  | { kind: 'podRequirements' }
  /** เบอร์โทร (ST4-T14 เบอร์บริษัทบนหน้าติดตาม) — null = ไม่ตั้ง */
  | { kind: 'phone'; nullable: true }
  /** แจ้งเตือนเอกสารรถ/ใบขับขี่ (#40) — ตรวจด้วย `expiryAlertsError` */
  | { kind: 'expiryAlerts' }
  /** checklist ตรวจรถก่อนออกต่อประเภทรถ (P2D-ST7-T01) — ตรวจด้วย `dvirTemplateErrors` ของ @tms/domain */
  | { kind: 'dvirTemplate' };

export interface SettingDef {
  type: SettingType;
  default: unknown;
  /** กลุ่มในหน้า ตั้งค่า (org / tax / sec / billing) */
  group:
    | 'org'
    | 'tax'
    | 'sec'
    | 'billing'
    | 'routing'
    | 'dispatch'
    | 'pod'
    | 'tracking'
    | 'retention'
    | 'settlement'
    | 'reminders'
    | 'driverApp'
    | 'drivingScore';
  store?: { table: 'tenant'; column: 'name' | 'yearStyle' };
  description: string;
}

export const SETTINGS = {
  'org.name': {
    group: 'org',
    type: { kind: 'string', max: 200 },
    default: '',
    store: { table: 'tenant', column: 'name' },
    description: 'ชื่อองค์กร (ชื่อที่แสดงในระบบ — ชื่อบนเอกสารภาษีใช้ชื่อนิติบุคคล)',
  },
  'org.timezone': {
    group: 'org',
    type: { kind: 'enum', values: ['Asia/Bangkok'] },
    default: 'Asia/Bangkok',
    description: 'เขตเวลา',
  },
  'org.logoDocumentId': {
    group: 'org',
    type: { kind: 'ref', entity: 'document', nullable: true },
    default: null,
    description:
      'P1-ST6-T04 โลโก้องค์กร (`doc_…` จาก POST /v1/documents kind LOGO · PNG/SVG ≤ 2 MB) — บน PDF ใบแจ้งหนี้/ใบวางบิล/ใบสำคัญจ่าย และหน้าติดตามของผู้รับ · null = ไม่มีโลโก้ (ใช้ตัวย่อชื่อตามเดิม)',
  },
  'org.yearStyle': {
    group: 'org',
    type: { kind: 'enum', values: ['BE', 'CE'] },
    default: 'BE',
    store: { table: 'tenant', column: 'yearStyle' },
    description: 'รูปแบบปีในเอกสาร: BE = พ.ศ., CE = ค.ศ. (D-30)',
  },
  'tax.vatDefault': {
    group: 'tax',
    type: { kind: 'enum', values: ['VAT_7', 'EXEMPT_TRANSPORT'] },
    default: 'VAT_7',
    description: 'VAT ค่าเริ่มต้นของบรรทัดใหม่ (แก้ได้ต่อบรรทัด — vat_type อยู่ที่บรรทัด)',
  },
  'tax.invoiceModePolicy': {
    group: 'tax',
    type: { kind: 'enum', values: ['ON_PAYMENT', 'ON_ISSUE', 'PER_CUSTOMER'] },
    default: 'PER_CUSTOMER',
    description:
      'โหมดออกใบกำกับภาษี: ออกเมื่อรับชำระ / ออกพร้อมใบแจ้งหนี้ / ตามค่าของลูกค้าแต่ละราย (ลูกค้าใหม่ = ON_PAYMENT — docs/01 §3.2)',
  },
  'tax.wht1Enabled': {
    group: 'tax',
    type: { kind: 'bool' },
    default: true,
    description: 'เปิดใช้หัก ณ ที่จ่าย 1% (ค่าขนส่ง)',
  },
  'tax.wht3Enabled': {
    group: 'tax',
    type: { kind: 'bool' },
    default: true,
    description: 'เปิดใช้หัก ณ ที่จ่าย 3% (ค่าบริการ)',
  },
  // ST5-T02 (D-54 ยอดภาษีใน TMS = ประมาณการ) — ค่าตั้งต้นที่รอนักบัญชี (docs/01 §8.2 ข้อ 7) · ไม่มีหน้าจอ (ต้นแบบไม่มีช่อง — spec/12 §3)
  // ใช้กับ computeDocumentTax ของ @tms/domain ผ่าน taxOptionsFromSettings
  'tax.whtMinimumAmount': {
    group: 'tax',
    type: { kind: 'int', min: 0, max: SETTLEMENT_STEP_UP_MAX },
    default: DEFAULT_WHT_MINIMUM_BAHT,
    description:
      'ขั้นต่ำหัก ณ ที่จ่าย (บาท) — ฐานก่อน VAT ของใบ (หรือยอดตามสัญญา) ตั้งแต่ค่านี้ขึ้นไปจึงแสดงยอดหัก · ค่าเริ่ม 0 = หักทุกยอด (ตรงกับระบบบัญชี) · ท.ป.4/2528 ข้อ 12/5 ขั้นต่ำ 1,000 "ตามสัญญา" (research §3.1) แต่ฐานนับต่อเที่ยว/ต่อปียังรอนักบัญชี [OPEN docs/01 §8.2 ข้อ 7] · ยอดประมาณการ (D-54)',
  },
  'tax.separateVatDocs': {
    group: 'tax',
    type: { kind: 'bool' },
    default: false,
    description: 'แยกเอกสารรายการ VAT 7% กับรายการยกเว้น VAT เป็นคนละใบ',
  },
  'billing.cycleDefault': {
    group: 'billing',
    type: { kind: 'enum', values: ['PER_DO', 'WEEKLY', 'MONTHLY', 'MANUAL'] },
    default: 'MONTHLY',
    description: 'รอบวางบิลเริ่มต้นของลูกค้าใหม่',
  },
  'billing.freeTimeMinutes': {
    group: 'billing',
    type: { kind: 'int', min: 0, max: 1440, nullable: true },
    default: null,
    description: 'free time ค่ารอเริ่มต้น (นาที) — null = ไม่ตั้ง (จุดส่ง/ลูกค้ากำหนดเอง)',
  },
  // ST5-T09 (docs/04 A3 "ผู้สร้างใบแจ้งหนี้ finalize ใบตัวเองไม่ได้ (ปิดได้สำหรับ tenant เล็กโดย owner ยอมรับความเสี่ยง)") —
  // ไม่มีหน้าจอ (ต้นแบบไม่มีช่อง — spec/12 §3) ตั้งผ่าน PATCH /v1/settings · เปิด = ลดการควบคุม ต้อง step-up 2FA
  'billing.allowSelfFinalize': {
    group: 'billing',
    type: { kind: 'bool' },
    default: false,
    description:
      'ให้ผู้สร้าง/ผู้แก้ร่างใบแจ้งหนี้ ออกเอกสารใบนั้นเองได้ (ปิดกฎแบ่งหน้าที่ — สำหรับบริษัทเล็กที่ owner ยอมรับความเสี่ยง) · ค่าเริ่ม ปิด · **แก้ได้เฉพาะ owner** · เปิด = ลดการควบคุม ต้อง step-up',
  },
  // ST9-T06 (docs/04 F3 "รายงาน 'ยังไม่วางบิลเกิน N วัน'", H "DO ยังไม่วางบิลเกิน N วัน … ส่งให้ Invoicer อัตโนมัติ") — ไม่มีหน้าจอ
  // (ต้นแบบไม่มีช่อง — spec/12 §3) ตั้งผ่าน PATCH /v1/settings · ค่าเริ่ม 7 วัน [DECISION spec/12 §3]
  'billing.unbilledAlertDays': {
    group: 'billing',
    type: { kind: 'int', min: 1, max: 365 },
    default: UNBILLED_ALERT_DAYS_DEFAULT,
    description:
      'รายงาน/แจ้งเตือน "DO ยังไม่วางบิล": DO ที่ส่งถึงแล้วเกินกี่วัน (นับวันตามเวลาไทยจากวันที่ส่งถึง) และยังไม่อยู่ในใบแจ้งหนี้ใด · ใช้เป็นเกณฑ์ "ร่างค้างเกิน N วัน" ด้วย (DO อยู่ในร่างใบแจ้งหนี้นานเกินกี่วัน — D-71) · ค่าเริ่ม 7',
  },
  // ST8-T13 (docs/01 A.2 "ต้องผ่าน approval ถ้า posted_at ไม่ว่าง หรืออายุใบ > N วัน"; A.6 "ปุ่ม ลงบัญชีแล้ว + กฎอายุ N วัน") — ไม่มีหน้าจอ
  // (ต้นแบบไม่มีช่อง — spec/12 §3) ตั้งผ่าน PATCH /v1/settings · เพิ่มค่า = คุมหลวมขึ้น ต้อง step-up · N ไม่มีใน docs [OPEN — PO]
  'billing.erpReplaceApprovalDays': {
    group: 'billing',
    type: { kind: 'int', min: 0, max: 3650 },
    default: ERP_REPLACE_APPROVAL_DAYS_DEFAULT,
    description:
      'แทนที่ใบแจ้งหนี้ในระบบบัญชีที่บอกสถานะลงบัญชีไม่ได้ (เช่น KRS): ใบที่อายุเกินกี่วัน (นับจากวันที่ใบ เวลาไทย) ต้องมีผู้อนุมัติ (คนละคนกับผู้ขอ) ก่อนส่ง — ใบที่กด "ลงบัญชีแล้ว" ต้องอนุมัติเสมอ · ค่าเริ่ม 0 = ใบที่ออกก่อนวันนี้ต้องอนุมัติทุกใบ (ทางระมัดระวัง — docs ไม่ระบุ N) · เพิ่มค่า = ลดการควบคุม ต้อง step-up',
  },
  // ST5-T13 review M1 (spec/05 BIL-059 [PROPOSED] "ผลต่างเล็กน้อย … ≤ ค่าที่ตั้ง เช่น 10.00 บาท → manager อนุมัติ") — ไม่มีหน้าจอ
  // (ต้นแบบไม่มีช่อง — spec/12 §3) ตั้งผ่าน PATCH /v1/settings · เพิ่มค่า = คุมหลวมขึ้น ต้อง step-up
  'payments.maxDifferenceAmount': {
    group: 'billing',
    type: { kind: 'int', min: 0, max: 1_000_000 },
    default: 10,
    description:
      'ยอดตัดจำหน่ายต่อการรับชำระ (บาท — ส่วนต่าง + ค่าธรรมเนียม + หัก ณ ที่จ่ายส่วนที่เกินจากที่คาด) ที่ผู้บันทึก (บัญชี) ทำเองได้ — เกินค่านี้ต้องมีสิทธิ์ `payments:reverse` (ผู้จัดการขึ้นไป) · ค่าเริ่ม 10 · เพิ่มค่า = ลดการควบคุม ต้อง step-up',
  },
  'routing.invoiceAsCompanyId': {
    group: 'routing',
    type: { kind: 'ref', entity: 'company', nullable: true },
    default: null,
    description:
      'ออกบิลในนาม (Invoice As) ค่าเริ่มต้นของ tenant — ลูกค้า override ได้ (ST2-T01); null = นิติบุคคลเดียวที่มี',
  },
  'routing.tenderAsCompanyId': {
    group: 'routing',
    type: { kind: 'ref', entity: 'company', nullable: true },
    default: null,
    description:
      'จ้างในนาม (Tender As) ค่าเริ่มต้นของ tenant — รถร่วม override ได้ (ST2-T05); null = นิติบุคคลเดียวที่มี',
  },
  'dispatch.subconResponseHours': {
    group: 'dispatch',
    type: { kind: 'int', min: 1, max: 47 },
    default: 2,
    description:
      'รถร่วมไม่ตอบข้อเสนองานภายในกี่ชั่วโมง → แจ้งผู้จัดรถ + ปุ่ม "ส่งรายถัดไป" (docs/04 D3 — ต้องน้อยกว่าอายุลิงก์ 48 ชม.; ใช้กับข้อเสนอใหม่)',
  },
  'dispatch.maxAutoReschedules': {
    group: 'dispatch',
    type: { kind: 'int', min: 0, max: MAX_AUTO_RESCHEDULES_LIMIT },
    default: DEFAULT_MAX_AUTO_RESCHEDULES,
    description:
      'นัดส่งใหม่อัตโนมัติได้กี่ครั้งต่อใบส่งของ (ST4-T12; docs/04 E2) — เกินแล้วใบสั่งขึ้นใบค้าง RESCHEDULES_EXHAUSTED · 0 = ขึ้นใบค้างทันที',
  },
  'pod.checklist': {
    group: 'pod',
    type: { kind: 'podRequirements' },
    default: DEFAULT_POD_REQUIREMENTS,
    description:
      'POD checklist ค่าเริ่มต้นของลูกค้าทุกราย (docs/04 E2) — ชุด success/failure; ชนิด PHOTO/SIGNATURE/NOTE/BARCODE/PIN/RATING/BOOLEAN/SINGLE_CHOICE ตั้ง DISABLED/ENABLED/REQUIRED; ลูกค้า override ได้ที่ `podRequirements` (แยกต่อชุด)',
  },
  // #40 (PO 24 พ.ย. 2569 ประกอบจากโครงสร้างต้นแบบ `docalert`): ระดับ/ช่องทางเตือนต่อประเภทเอกสารรถ + ใบขับขี่
  // P2D-ST7-T01 ตรวจรถก่อนออก (docs/01 §3.9 tenant_settings `dvir_required`, `dvir_template`)
  'dvir.required': {
    group: 'dispatch',
    type: { kind: 'bool' },
    default: false,
    description:
      'บังคับคนขับตรวจรถก่อนออก (DVIR) ก่อนงานแรกของวัน ต่อรถต่อคนขับ (docs/04 E2 M7) — ผลไม่ผ่านไม่บล็อกการเริ่มงาน แต่ต้องระบุเหตุผล · ค่าเริ่ม ปิด',
  },
  'dvir.template': {
    group: 'dispatch',
    type: { kind: 'dvirTemplate' },
    default: {},
    description:
      'checklist ตรวจรถก่อนออกต่อประเภทรถ: `{ "default": [...], "vty_…": [...] }` แต่ละข้อ `{code, label, critical}` (1–30 ข้อ) · ไม่ตั้ง = ชุดของระบบ 10 ข้อ (ยาง ไฟ เบรก = ข้อวิกฤต — docs/01 §3.9) · ข้อวิกฤตไม่ผ่าน → เปิดใบสั่งซ่อมอัตโนมัติ',
  },
  'reminders.expiryAlerts': {
    group: 'reminders',
    type: { kind: 'expiryAlerts' },
    default: DEFAULT_EXPIRY_ALERTS,
    description:
      'แจ้งเตือนเอกสารรถ/ใบขับขี่ใกล้หมด (ST2-T18) ต่อประเภท: `levels` ⊆ [60, 30, 7] วัน (ว่าง = ไม่เตือนประเภทนั้น) + ช่องทาง `inApp` / `email` · ผู้รับ = ผู้มีสิทธิ์แก้ข้อมูลรถ (master:write) · สรุปรายวัน 08:00 ระดับละครั้ง (spec/06 FLT-040) · rate card ใช้ 30/7 วันคงที่',
  },
  'tracking.contactPhone': {
    group: 'tracking',
    type: { kind: 'phone', nullable: true },
    default: null,
    description:
      'ST4-T14 เบอร์บริษัทขนส่งบนหน้าติดตามของผู้รับ (ปุ่มโทร + "ติดต่อ …" — spec/04 §4 ไม่ใช่เบอร์คนขับ) · null = ไม่แสดง',
  },
  'tracking.showPod': {
    group: 'tracking',
    type: { kind: 'bool' },
    default: false,
    description:
      'ST4-T14 แสดงหลักฐานส่ง (รูป ลายเซ็น ชื่อผู้รับ) บนหน้าติดตามของผู้รับเมื่อส่งแล้ว (docs/04 E2 "POD (ถ้าเปิด)") — ค่าเริ่ม ปิด',
  },
  'tracking.linkDays': {
    group: 'tracking',
    type: { kind: 'int', min: 7, max: 90 },
    default: 30,
    description:
      'ST4-T14 ลิงก์ติดตามใช้ได้ถึงกี่วันหลังงานจบ (ส่งแล้ว/ส่งไม่สำเร็จ/ยกเลิก — spec/04 §4 expiresAt 7–90 วัน ค่าเริ่ม 30)',
  },
  // P2D-ST2-T05 แอปคนขับ (plan/14 §4.1 · DR-20 หน้า "ตั้งค่า → แอปคนขับ") — แอปอ่านผ่าน GET /v1/driver/today `appSettings`
  'driverApp.offlineEnabled': {
    group: 'driverApp',
    type: { kind: 'bool' },
    default: true,
    description:
      'docs/01 §3.9 `offline_enabled` (docs/04 E1): คนขับรับและเริ่มงานใหม่ขณะไม่มีเน็ตได้ · ปิด = ไม่มีเน็ตรับ/ปฏิเสธ/เริ่มงานใหม่ไม่ได้ แต่งานที่เริ่มแล้ว แจ้งปัญหา ค่าใช้จ่าย ตรวจรถ บันทึกได้ตามปกติ · การปิดมีผลหลังแอปได้ค่าใหม่แล้วถูกเปิดใหม่ การเปิดกลับมีผลเมื่อแอปได้ค่า · ค่าเริ่ม เปิด [DECISION — lead 7 ธ.ค. 2569, ย้อนได้]',
  },
  'driverApp.offlineMaxHours': {
    group: 'driverApp',
    type: { kind: 'int', min: 12, max: 168 },
    default: DRIVER_OFFLINE_MAX_HOURS_DEFAULT,
    description:
      'DR-22: ออฟไลน์นานเกินกี่ชั่วโมงแอปแสดงแบนเนอร์เตือน (ไม่หยุดบันทึก) · ค่าเริ่ม 72 · ช่วง 12–168 [DECISION — lead 1 ธ.ค. 2569, ย้อนได้]',
  },
  'driverApp.dispatcherPhone': {
    group: 'driverApp',
    type: { kind: 'phone', nullable: true },
    default: null,
    description:
      'docs/01 §3.9 `dispatcher_phone`: เบอร์ปุ่ม "โทรฝ่ายจัดรถ" ในแอป · null = ใช้เบอร์บริษัทบนหน้าติดตาม (`tracking.contactPhone`)',
  },
  'driverApp.hideContactPhone': {
    group: 'driverApp',
    type: { kind: 'bool' },
    default: false,
    description:
      'spec/04 DRV-114: ซ่อนเบอร์ผู้ติดต่อของสถานที่ในแอป (แสดงเฉพาะปุ่มโทร) · ค่าเริ่ม ไม่ซ่อน [DECISION — lead 1 ธ.ค. 2569, ย้อนได้]',
  },
  'driverApp.deviceTrustDays': {
    group: 'driverApp',
    type: { kind: 'int', min: 1, max: 90 },
    default: DRIVER_DEVICE_TRUST_DAYS_DEFAULT,
    description:
      'docs/01 §3.9 `driver_device_trust_days`: "จำเครื่องนี้" ไม่ขอ OTP ซ้ำกี่วัน (docs/04 E2 M1 ค่าเริ่ม 30) · มีผลกับการเข้าสู่ระบบครั้งถัดไป (เครื่องที่จำไว้แล้วคงวันเดิม) · ช่วง 1–90 · ใช้กับการเข้าด้วย OTP เท่านั้น (เข้าด้วย QR = 90 วันนับจากใช้งานล่าสุด — D-85)',
  },
  'driverApp.allowCarrierDrivers': {
    group: 'driverApp',
    type: { kind: 'bool' },
    default: false,
    description:
      'DR-19: คนขับรถร่วมเข้าแอปได้ (ปิด = ใช้ลิงก์ M10 แทน) · ปิดจากที่เปิดอยู่ = คนขับรถร่วมออกจากระบบในคำขอถัดไป · ค่าเริ่ม ปิด',
  },
  'driverApp.requireAcceptance': {
    group: 'driverApp',
    type: { kind: 'bool' },
    default: false,
    description: 'DR-03: คนขับต้องกด "รับงาน" ก่อนเริ่มเที่ยว · ค่าเริ่ม ปิด',
  },
  'driverApp.geofenceDefaultM': {
    group: 'driverApp',
    type: { kind: 'int', min: 50, max: 5000 },
    default: 300,
    description:
      'spec/04 §6 `geofenceDefaultM`: รัศมี "ถึงจุด" (เมตร) ของสถานที่ที่ไม่ได้ตั้งรัศมีเอง · ค่าเริ่ม 300 · ช่วง 50–5,000',
  },
  'driverApp.allowArriveOutsideGeofence': {
    group: 'driverApp',
    type: { kind: 'bool' },
    default: true,
    description:
      'docs/04 E2 geofence: กด "ถึงจุด" นอกรัศมีได้โดยเลือกเหตุผล (ปิด = ต้องอยู่ในรัศมี) · ค่าเริ่ม เปิด',
  },
  'driverApp.allowAdvanceRequest': {
    group: 'driverApp',
    type: { kind: 'bool' },
    default: false,
    description: 'DR-21: คนขับขอเบิกเงินเพิ่มจากแอปได้ · ค่าเริ่ม ปิด',
  },
  'driverApp.allowGalleryPhotos': {
    group: 'driverApp',
    type: { kind: 'bool' },
    default: false,
    description: 'spec/04 DRV-166: แนบรูปจากคลังภาพได้ (ปิด = ถ่ายจากกล้องเท่านั้น) · ค่าเริ่ม ปิด',
  },
  'driverApp.minAppVersion': {
    group: 'driverApp',
    type: { kind: 'semver', nullable: true },
    default: null,
    description:
      'รุ่นแอปต่ำสุดที่ใช้ได้ (x.y.z) — ทางบังคับอัปเดตมากับ P2D-ST8-T03 · null = ไม่บังคับ (รุ่นแรกที่ปล่อย)',
  },
  'driverApp.privacyControllerName': {
    group: 'driverApp',
    type: { kind: 'string', max: 200, nullable: true },
    default: null,
    description:
      'DRV-241 ประกาศความเป็นส่วนตัว: ชื่อผู้ควบคุมข้อมูล (บริษัทขนส่ง) · null = ชื่อองค์กร',
  },
  'driverApp.privacyDpoName': {
    group: 'driverApp',
    type: { kind: 'string', max: 200, nullable: true },
    default: null,
    description:
      'DRV-241: ชื่อเจ้าหน้าที่คุ้มครองข้อมูลส่วนบุคคล (DPO) หรือผู้รับเรื่อง · null = ไม่ระบุ',
  },
  'driverApp.privacyDpoContact': {
    group: 'driverApp',
    type: { kind: 'string', max: 200, nullable: true },
    default: null,
    description: 'DRV-241: ช่องทางติดต่อ DPO (อีเมล/เบอร์) · null = ไม่ระบุ',
  },
  'driverApp.privacyRetention': {
    group: 'driverApp',
    type: { kind: 'string', max: 200, nullable: true },
    default: null,
    description:
      'DRV-241: ระยะเวลาเก็บข้อมูลที่แจ้งคนขับ (ข้อความ เช่น "ตลอดสัญญาจ้างและ 2 ปีหลังสิ้นสุด") · null = ไม่แสดงในแอป',
  },
  'security.require2faAll': {
    group: 'sec',
    type: { kind: 'bool' },
    default: false,
    description: 'บังคับ 2FA สำหรับผู้ใช้ทุกคน (owner/admin/accounting บังคับอยู่แล้ว)',
  },
  'security.autoLogout': {
    group: 'sec',
    type: { kind: 'bool' },
    default: true,
    description: 'ออกจากระบบอัตโนมัติเมื่อไม่ได้ใช้งาน',
  },
  'security.idleTimeoutMinutes': {
    group: 'sec',
    type: { kind: 'enum', values: [30, 60, 480] },
    default: 480,
    description: 'เวลาไม่ใช้งานก่อนออกจากระบบ (นาที) — docs/04 A1 ค่าเริ่ม 8 ชม.',
  },
  // ST6-T07 (docs/04 F6 "Approve (separation of duties)": step-up 2FA เกินวงเงินที่ตั้ง) — ไม่มีหน้าจอ (ต้นแบบไม่มีช่อง — spec/12 §3)
  'settlement.approvalStepUpAmount': {
    group: 'settlement',
    type: { kind: 'int', min: 0, max: SETTLEMENT_STEP_UP_MAX, nullable: true },
    default: SETTLEMENT_STEP_UP_DEFAULT,
    description:
      'อนุมัติใบสำคัญจ่ายรถร่วมที่ยอดสุทธิเกินกี่บาท ต้องยืนยัน 2FA ซ้ำ (step-up) — 0 = ทุกใบ · null = ไม่บังคับ · เพิ่มค่า/ปิด = ลดความปลอดภัย ต้อง step-up',
  },
  // ST6-T05 (docs/01 §4.5 "DRAFT → APPROVED: tenant ปิดขั้นให้รถร่วมตรวจ") — ไม่มีหน้าจอ (ต้นแบบไม่มีช่อง — spec/12 §3)
  'settlement.carrierReviewRequired': {
    group: 'settlement',
    type: { kind: 'bool' },
    default: false,
    description:
      'ใบสำคัญจ่ายรถร่วมต้องส่งให้รถร่วมตรวจผ่านลิงก์ก่อนอนุมัติ (ปิด = อนุมัติร่างได้ตรง ส่งตรวจหรือไม่ก็ได้) — ค่าเริ่ม ปิด · ปิดจากที่เปิดอยู่ = ลดการควบคุม ต้อง step-up',
  },
  // D-60 (PO 21 พ.ย. 2569, ST6-T09): ผู้บันทึกจ่ายต้องไม่ใช่ผู้อนุมัติใบนั้น — ปิดกฎได้เฉพาะ owner (แบบ `billing.allowSelfFinalize`)
  // ไม่มีหน้าจอ (ต้นแบบไม่มีช่อง — spec/12 §3) ตั้งผ่าน PATCH /v1/settings · เปิด = ลดการควบคุม ต้อง step-up 2FA
  'settlement.allowApproverMarkPaid': {
    group: 'settlement',
    type: { kind: 'bool' },
    default: false,
    description:
      'ให้ผู้อนุมัติใบสำคัญจ่ายรถร่วม บันทึกจ่ายใบนั้นเองได้ (ปิดกฎแบ่งหน้าที่ — สำหรับบริษัทเล็กที่ owner ยอมรับความเสี่ยง) · ค่าเริ่ม ปิด · **แก้ได้เฉพาะ owner** · เปิด = ลดการควบคุม ต้อง step-up',
  },
  // ST9-T14 ระยะเก็บ (docs/04 J — ตั้งต่อ tenant ไม่ต่ำกว่าขั้นต่ำ) · ค่าเริ่ม = ขั้นต่ำ · ต่ำกว่าขั้นต่ำ = 422 · ลดระยะต้อง step-up
  // ไม่มีหน้าจอ (ต้นแบบไม่มี — spec/12 §3) ตั้งผ่าน PATCH /v1/settings · เอกสารภาษีไม่อยู่ในกลุ่มนี้ (ST9-T15)
  'retention.auditLogYears': {
    group: 'retention',
    type: { kind: 'int', min: RETENTION_MIN.auditLogYears, max: RETENTION_MAX.auditLogYears },
    default: RETENTION_MIN.auditLogYears,
    description:
      'ระยะเก็บ audit log (ปี) — ขั้นต่ำ 5 ปี; เหตุการณ์ของเอกสารภาษี/นิติบุคคล/เลขเอกสาร/ค่าตั้ง ไม่ถูกลบตามค่านี้ (ST9-T15)',
  },
  'retention.integrationLogMonths': {
    group: 'retention',
    type: {
      kind: 'int',
      min: RETENTION_MIN.integrationLogMonths,
      max: RETENTION_MAX.integrationLogMonths,
    },
    default: RETENTION_MIN.integrationLogMonths,
    description:
      'ระยะเก็บ integration log (เดือน) — ขั้นต่ำ 24 เดือน; ครบแล้ว archive (วิธี archive ยังไม่ตัดสิน [OPEN — PO] — ตอนนี้ไม่ลบ)',
  },
  'retention.loginLogMonths': {
    group: 'retention',
    type: { kind: 'int', min: RETENTION_MIN.loginLogMonths, max: RETENTION_MAX.loginLogMonths },
    default: RETENTION_MIN.loginLogMonths,
    description: 'ระยะเก็บประวัติ login (เดือน) — ขั้นต่ำ 12 เดือน',
  },
  'retention.podFileYears': {
    group: 'retention',
    type: { kind: 'int', min: RETENTION_MIN.podFileYears, max: RETENTION_MAX.podFileYears },
    default: RETENTION_MIN.podFileYears,
    description:
      'ระยะเก็บไฟล์หลักฐานส่ง (รูป/ลายเซ็น/ไฟล์ POD) นับจากวันอัปโหลด (ปี) — ขั้นต่ำ 2 ปี; ครบแล้วลบไฟล์ (ข้อมูล POD ยังอยู่)',
  },
  'retention.gpsLogDays': {
    group: 'retention',
    type: { kind: 'int', min: RETENTION_MIN.gpsLogDays, max: RETENTION_MAX.gpsLogDays },
    default: RETENTION_MIN.gpsLogDays,
    description: 'ระยะเก็บจุด GPS ดิบ (วัน) นับจากเวลาที่ระบบรับ — ขั้นต่ำ 90 วัน',
  },
  // ST9-T15 (docs/04 J "เอกสารภาษี ≥ 5 ปี … default 7 ปี"; D-54) — ขั้นต่ำ 5 ปี ค่าเริ่ม 7 ปี · ไม่มี job ลบเอกสารกลุ่มนี้ (ฐานข้อมูลปฏิเสธ DELETE)
  'retention.financeDocumentYears': {
    group: 'retention',
    type: {
      kind: 'int',
      min: FINANCE_DOCUMENT_RETENTION.minYears,
      max: FINANCE_DOCUMENT_RETENTION.maxYears,
    },
    default: FINANCE_DOCUMENT_RETENTION.defaultYears,
    description:
      'ระยะเก็บเอกสารที่ออกเลขแล้ว (ใบแจ้งหนี้ ใบวางบิล ใบสำคัญจ่าย รับชำระ) และ PDF ณ วันออก (ปี) — ขั้นต่ำ 5 ปี ค่าเริ่ม 7 ปี; ระบบไม่ลบเอกสารกลุ่มนี้ระหว่างใช้งาน (ค่านี้ใช้เมื่อมีงานลบ/archive ภายหลัง)',
  },
  // P2-FLEET-DSCORE คะแนนการขับ (spec/06 FLT-240/242 "ทุกค่าเป็น config" — ค่าเริ่ม [PROPOSED]; 80 กม./ชม., 4 ชม./30 นาที/8 ชม. = [OPEN] FLT-Q5)
  // ตั้งระดับบริษัท (spec "ต่อประเภทรถ" = ภายหลัง) · ค่าใหม่มีผลกับการคำนวณรอบถัดไป (02:00) ของเดือนที่ยังไม่ปิด — เดือน FINAL คงค่าเดิม
  'drivingScore.speedLimitKmh': {
    group: 'drivingScore',
    type: { kind: 'int', min: 30, max: 150 },
    default: DS.speedLimitKmh,
    description:
      'คะแนนการขับ: เพดานความเร็ว (กม./ชม.) — เกินต่อเนื่องตาม `drivingScore.speedingMinSeconds` = ขับเร็วเกิน 1 ครั้ง (FLT-240 ค่าเริ่ม 80 · เพดานตามกฎหมายต่อประเภทรถ/ถนน = OPEN FLT-Q5)',
  },
  'drivingScore.speedingMinSeconds': {
    group: 'drivingScore',
    type: { kind: 'int', min: 0, max: 600 },
    default: DS.speedingMinSeconds,
    description: 'คะแนนการขับ: ขับเร็วเกินต้องต่อเนื่องอย่างน้อยกี่วินาที (FLT-240 ค่าเริ่ม 30)',
  },
  'drivingScore.continuousMaxMinutes': {
    group: 'drivingScore',
    type: { kind: 'int', min: 60, max: 720 },
    default: DS.continuousMaxMinutes,
    description:
      'คะแนนการขับ: ขับต่อเนื่อง (ความเร็ว ≥ 5 กม./ชม.) ได้ไม่เกินกี่นาทีโดยไม่พัก (FLT-240 ค่าเริ่ม 240 = 4 ชม. — OPEN FLT-Q5)',
  },
  'drivingScore.restMinMinutes': {
    group: 'drivingScore',
    type: { kind: 'int', min: 5, max: 180 },
    default: DS.restMinMinutes,
    description:
      'คะแนนการขับ: พักต่อเนื่องอย่างน้อยกี่นาทีจึงเริ่มนับขับต่อเนื่องใหม่ (FLT-240 ค่าเริ่ม 30 — OPEN FLT-Q5)',
  },
  'drivingScore.dailyMaxHours': {
    group: 'drivingScore',
    type: { kind: 'int', min: 1, max: 24 },
    default: DS.dailyMaxHours,
    description:
      'คะแนนการขับ: ชั่วโมงขับต่อวันไม่เกิน (FLT-240 ค่าเริ่ม 8 — OPEN FLT-Q5) · แสดงจำนวนวันที่เกินอย่างเดียว ไม่หักคะแนน (FLT-242 ไม่มีน้ำหนัก)',
  },
  'drivingScore.weightSpeeding': {
    group: 'drivingScore',
    type: { kind: 'int', min: 0, max: 100 },
    default: DS.weightSpeeding,
    description: 'คะแนนการขับ: น้ำหนักหักต่อการขับเร็วเกิน 1 ครั้งต่อ 100 กม. (FLT-242 ค่าเริ่ม 5)',
  },
  'drivingScore.weightContinuous': {
    group: 'drivingScore',
    type: { kind: 'int', min: 0, max: 100 },
    default: DS.weightContinuous,
    description:
      'คะแนนการขับ: น้ำหนักหักต่อการขับต่อเนื่องเกินกำหนด 1 ครั้ง (ไม่หารกม. — FLT-242 ค่าเริ่ม 10)',
  },
  'drivingScore.minRankKm': {
    group: 'drivingScore',
    type: { kind: 'int', min: 0, max: 100000 },
    default: DS.minRankKm,
    description:
      'คะแนนการขับ: ระยะขั้นต่ำต่อเดือน (กม.) จึงจัดอันดับ — น้อยกว่านี้มีคะแนนแต่ไม่อยู่ในอันดับ (FLT-242 ค่าเริ่ม 300)',
  },
} as const satisfies Record<string, SettingDef>;

export type SettingKey = keyof typeof SETTINGS;
export const SETTING_KEYS = Object.keys(SETTINGS) as SettingKey[];

/** ตรวจค่าตาม type — คืนข้อความ error หรือ null */
export function validateSetting(key: SettingKey, value: unknown): string | null {
  const t: SettingType = SETTINGS[key].type;
  switch (t.kind) {
    case 'string':
      if (value === null && t.nullable) return null;
      return typeof value === 'string' && value.trim().length > 0 && value.length <= t.max
        ? null
        : `must be a non-empty string up to ${t.max} chars${t.nullable ? ' or null' : ''}`;
    case 'semver':
      if (value === null) return null;
      return typeof value === 'string' && /^\d{1,4}\.\d{1,4}\.\d{1,6}$/.test(value.trim())
        ? null
        : 'must be a version x.y.z or null';
    case 'enum':
      return t.values.includes(value as never) ? null : `must be one of ${t.values.join(', ')}`;
    case 'bool':
      return typeof value === 'boolean' ? null : 'must be boolean';
    case 'ref': {
      const prefix = t.entity === 'document' ? 'doc' : 'cmp';
      return value === null ||
        (typeof value === 'string' && new RegExp(`^${prefix}_[0-9a-f]{32}$`, 'i').test(value))
        ? null
        : `must be a ${t.entity} id (${prefix}_…) or null`;
    }
    case 'expiryAlerts':
      return expiryAlertsError(value);
    case 'dvirTemplate': {
      const errs = dvirTemplateErrors(value);
      return errs.length ? errs.map((e) => `${e.path}: ${e.message}`).join('; ') : null;
    }
    case 'podRequirements': {
      const errs = settingFieldErrors(key, value);
      return errs.length ? errs.map((e) => `${e.path}: ${e.message}`).join('; ') : null;
    }
    case 'phone':
      if (value === null) return null;
      return typeof value === 'string' && /^\+?[0-9][0-9 -]{5,24}$/.test(value.trim())
        ? null
        : 'must be a phone number (digits, space, -) or null';
    case 'int':
      if (value === null && t.nullable) return null;
      return Number.isInteger(value) && (value as number) >= t.min && (value as number) <= t.max
        ? null
        : `must be an integer ${t.min}–${t.max}${t.nullable ? ' or null' : ''}`;
  }
}

/**
 * ค่าที่แสดงใน GET — ค่าที่มีโครงสร้างแสดงในรูปมาตรฐานปัจจุบัน (ST4-T06: ข้อมูล T05 ที่ไม่มีชุด failure/ชนิดใหม่
 * → เติมค่าระบบ/DISABLED) · ผิดรูป (ไม่ควรเกิด) = คืนค่าเดิม
 */
export function presentSetting(key: SettingKey, value: unknown): unknown {
  const t: SettingType = SETTINGS[key].type;
  if (t.kind === 'podRequirements') return parsePodRequirements(value, true).value ?? value;
  return value;
}

/** ทำค่าให้เป็นรูปมาตรฐานก่อนเก็บ (เรียกหลังผ่าน validateSetting) */
export function normalizeSetting(key: SettingKey, value: unknown): unknown {
  const t: SettingType = SETTINGS[key].type;
  if (t.kind === 'podRequirements') return parsePodRequirements(value, true).value;
  if (t.kind === 'expiryAlerts') return normalizeExpiryAlerts(value as ExpiryAlerts);
  if (t.kind === 'dvirTemplate') return normalizeDvirTemplate(value as DvirTemplateSetting);
  return typeof value === 'string' ? value.trim() : value;
}

/**
 * error ราย path ของค่าที่มีโครงสร้าง (POD checklist) — service ใส่ `values.<key>.<path>` ใน field
 * (QA L1: บอกช่องที่ผิดแบบเดียวกับ API ลูกค้า) · ค่าแบบ scalar คืน [] (ใช้ validateSetting)
 */
export function settingFieldErrors(
  key: SettingKey,
  value: unknown,
): { path: string; code: string; message: string }[] {
  const t: SettingType = SETTINGS[key].type;
  if (t.kind !== 'podRequirements') return [];
  return parsePodRequirements(value, true).errors;
}
