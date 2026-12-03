/**
 * ตรวจรถก่อนออก — DVIR (P2D-ST7-T01; docs/01 §3.9 `dvir_report` / `dvir_item`, docs/04 E2 M7 + B2 ส่วน 9)
 *
 * - checklist ค่าเริ่มของระบบ 10 ข้อ: รหัสตาม docs/01 §3.9 `item_code` · ข้อวิกฤต = เบรก ยาง ไฟ (docs "ข้อร้ายแรง (เบรก, ยาง, ไฟ)")
 *   ข้อความไทยตามต้นแบบ Driver App `IT` เมื่อจับคู่ได้ 1:1 [DECISION — lead 1 ธ.ค. 2569, ย้อนได้ spec/12 §3]
 * - tenant ตั้ง checklist เองได้ต่อประเภทรถ (`dvir.template` — docs/01 §3.9 tenant_settings `dvir_template` jsonb ต่อ vehicle_type)
 * - ผล: มีข้อวิกฤต FAIL → `FAIL` · มี FAIL แต่ไม่วิกฤต → `PASS_WITH_DEFECTS` · ไม่มี → `PASS`
 *
 * ฟังก์ชันล้วน ใช้ได้ทั้ง API เว็บ และแอปคนขับ
 */

export const DVIR_INSPECTION_TYPES = ['PRE_TRIP', 'POST_TRIP'] as const;
export type DvirInspectionType = (typeof DVIR_INSPECTION_TYPES)[number];

export const DVIR_RESULTS = ['PASS', 'PASS_WITH_DEFECTS', 'FAIL'] as const;
export type DvirResult = (typeof DVIR_RESULTS)[number];

export const DVIR_ITEM_STATUSES = ['PASS', 'FAIL', 'NA'] as const;
export type DvirItemStatus = (typeof DVIR_ITEM_STATUSES)[number];

/** ช่องทางที่บันทึก: แอปคนขับ / หน้าเว็บ (บันทึกแทนคนขับ — ต้นแบบ cfDvr) */
export const DVIR_RECORDED_VIA = ['APP', 'WEB'] as const;
export type DvirRecordedVia = (typeof DVIR_RECORDED_VIA)[number];

export interface DvirTemplateItem {
  code: string;
  label: string;
  critical: boolean;
}

/** ชุดเริ่มต้น docs/01 §3.9 (ลำดับตาม docs) */
export const DVIR_DEFAULT_TEMPLATE: readonly DvirTemplateItem[] = [
  { code: 'TIRES', label: 'ยางและแรงดันลม', critical: true },
  { code: 'LIGHTS', label: 'ไฟหน้า ไฟเลี้ยว ไฟเบรก', critical: true },
  { code: 'BRAKES', label: 'เบรกและเบรกมือ', critical: true },
  { code: 'FLUIDS', label: 'น้ำมันเครื่องและน้ำหล่อเย็น', critical: false },
  { code: 'MIRRORS_WIPERS', label: 'กระจก ที่ปัดน้ำฝน และกระจกมองข้าง', critical: false },
  { code: 'HORN', label: 'แตร', critical: false },
  { code: 'SEATBELT', label: 'เข็มขัดนิรภัย', critical: false },
  { code: 'DOCUMENTS', label: 'เอกสารรถ ทะเบียน พ.ร.บ.', critical: false },
  { code: 'EMERGENCY_KIT', label: 'ถังดับเพลิงและป้ายสามเหลี่ยม', critical: false },
  { code: 'BODY_CARGO', label: 'สภาพตัวถังและตู้สินค้า', critical: false },
];

/** ขอบเขต checklist ที่ tenant ตั้งเอง */
export const DVIR_TEMPLATE_MAX_ITEMS = 30;
export const DVIR_LABEL_MAX = 120;
export const DVIR_CODE_RE = /^[A-Z][A-Z0-9_]{1,39}$/;
/** หมายเหตุข้อบกพร่อง — ขั้นต่ำ */
export const DVIR_NOTE_MIN = 3;
/** เหตุผลอนุญาตออกรถ = เกณฑ์เดียวกับ override อื่นของระบบ (`RULE_REASON_MIN_LENGTH` — ยกเว้นกฎจ่ายงาน) */
export const DVIR_OVERRIDE_REASON_MIN = 10;

/**
 * ค่าตั้ง `dvir.template`: `{ "default"?: Item[], "<vty_…>"?: Item[] }` — key = `default` หรือ id ประเภทรถ
 * ไม่มี key ของประเภทรถ → `default` → ชุดของระบบ
 */
export type DvirTemplateSetting = Record<string, DvirTemplateItem[]>;

export interface DvirTemplateError {
  path: string;
  code: string;
  message: string;
}

const KEY_RE = /^(default|vty_[0-9a-f]{32})$/i;

/** ตรวจค่าตั้ง checklist — คืน error ราย path (ว่าง = ใช้ได้) */
export function dvirTemplateErrors(v: unknown): DvirTemplateError[] {
  const errs: DvirTemplateError[] = [];
  if (typeof v !== 'object' || v === null || Array.isArray(v))
    return [{ path: '', code: 'invalid', message: 'must be an object of checklists' }];
  for (const [k, items] of Object.entries(v as Record<string, unknown>)) {
    if (!KEY_RE.test(k)) {
      errs.push({
        path: k,
        code: 'invalid_key',
        message: 'key must be default or a vehicle type id (vty_…)',
      });
      continue;
    }
    if (!Array.isArray(items) || items.length < 1 || items.length > DVIR_TEMPLATE_MAX_ITEMS) {
      errs.push({
        path: k,
        code: 'invalid',
        message: `must be 1–${DVIR_TEMPLATE_MAX_ITEMS} items`,
      });
      continue;
    }
    const seen = new Set<string>();
    items.forEach((it: unknown, i) => {
      const p = `${k}[${i}]`;
      const x = it as Partial<DvirTemplateItem> | null;
      if (typeof x !== 'object' || x === null) {
        errs.push({ path: p, code: 'invalid', message: 'must be an item' });
        return;
      }
      if (typeof x.code !== 'string' || !DVIR_CODE_RE.test(x.code))
        errs.push({
          path: `${p}.code`,
          code: 'invalid',
          message: 'code must match ^[A-Z][A-Z0-9_]{1,39}$',
        });
      else if (seen.has(x.code))
        errs.push({ path: `${p}.code`, code: 'duplicate', message: 'code must be unique' });
      else seen.add(x.code);
      if (typeof x.label !== 'string' || !x.label.trim() || x.label.length > DVIR_LABEL_MAX)
        errs.push({
          path: `${p}.label`,
          code: 'invalid',
          message: `label must be 1–${DVIR_LABEL_MAX} chars`,
        });
      if (typeof x.critical !== 'boolean')
        errs.push({ path: `${p}.critical`, code: 'invalid', message: 'critical must be boolean' });
    });
  }
  return errs;
}

/** รูปมาตรฐาน (ตัดช่องว่างข้อความ) — เรียกหลังผ่าน `dvirTemplateErrors` */
export function normalizeDvirTemplate(v: DvirTemplateSetting): DvirTemplateSetting {
  return Object.fromEntries(
    Object.entries(v).map(([k, items]) => [
      k.toLowerCase() === 'default' ? 'default' : k.toLowerCase(),
      items.map((x) => ({ code: x.code, label: x.label.trim(), critical: x.critical })),
    ]),
  );
}

/** checklist ของรถประเภทนี้: ค่าตั้งของประเภท → `default` ของ tenant → ชุดระบบ (ค่าตั้งผิดรูป = ชุดระบบ) */
export function resolveDvirTemplate(
  setting: unknown,
  vehicleTypePublicId: string | null,
): { items: DvirTemplateItem[]; source: 'VEHICLE_TYPE' | 'TENANT' | 'SYSTEM' } {
  if (setting && dvirTemplateErrors(setting).length === 0) {
    const s = normalizeDvirTemplate(setting as DvirTemplateSetting);
    const vt = vehicleTypePublicId?.toLowerCase();
    if (vt && s[vt]) return { items: s[vt]!, source: 'VEHICLE_TYPE' };
    if (s.default) return { items: s.default, source: 'TENANT' };
  }
  return { items: DVIR_DEFAULT_TEMPLATE.map((x) => ({ ...x })), source: 'SYSTEM' };
}

/** เวอร์ชัน checklist (docs `template_version`) = hash สั้นของเนื้อหา — เนื้อหาเดียวกันได้ค่าเดียวกันเสมอ */
export function dvirTemplateVersion(items: readonly DvirTemplateItem[]): string {
  const s = JSON.stringify(items.map((x) => [x.code, x.label, x.critical]));
  // FNV-1a 32 บิต (ไม่ต้องพึ่ง crypto — ใช้ได้ทั้งเว็บ/แอป)
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `v-${h.toString(16).padStart(8, '0')}`;
}

/** ผลรวมของใบ (docs/01 §3.9 `result`, `defect_count`, `critical_defect_count`) */
export function dvirResult(items: readonly { status: DvirItemStatus; isCritical: boolean }[]): {
  result: DvirResult;
  defectCount: number;
  criticalDefectCount: number;
} {
  const fails = items.filter((x) => x.status === 'FAIL');
  const crit = fails.filter((x) => x.isCritical).length;
  return {
    result: crit > 0 ? 'FAIL' : fails.length > 0 ? 'PASS_WITH_DEFECTS' : 'PASS',
    defectCount: fails.length,
    criticalDefectCount: crit,
  };
}

/** ใบสั่งซ่อมที่ถือว่าแก้ข้อบกพร่องแล้ว (ซ่อมเสร็จ / ปิดงาน) — ใช้คำนวณ "ข้อบกพร่องค้าง" ของต้นแบบ */
export const DVIR_WO_RESOLVED = ['DONE', 'CLOSED'] as const;
/** ใบสั่งซ่อมจาก DVIR ที่ยังเปิดอยู่ (ข้อวิกฤตไม่ผ่านซ้ำ → ผูกใบเดิม ไม่เปิดใหม่/ไม่แจ้งซ้ำ) */
export const DVIR_WO_OPEN = ['REPORTED', 'APPROVED', 'IN_PROGRESS'] as const;
/** ธงเลขไมล์ (docs/01 §3.9 "มิฉะนั้น flag"): น้อยกว่าค่าก่อนหน้า / มากกว่าค่าที่อ่านหลังจากนั้น */
export const DVIR_ODOMETER_FLAGS = ['BACKWARDS', 'AFTER_LATER'] as const;
export type DvirOdometerFlag = (typeof DVIR_ODOMETER_FLAGS)[number];

/**
 * ข้อบกพร่องค้าง (ต้นแบบ `open`): มีข้อไม่ผ่าน และยังไม่มีใบสั่งซ่อม หรือใบสั่งซ่อมยังไม่ซ่อมเสร็จ
 * (ใบที่ไม่อนุมัติ/ยกเลิก = ยังค้าง) [DECISION — lead 1 ธ.ค. 2569, ย้อนได้ spec/12 §3]
 */
export function dvirDefectsOpen(defectCount: number, woStatus: string | null): boolean {
  if (defectCount === 0) return false;
  return !woStatus || !(DVIR_WO_RESOLVED as readonly string[]).includes(woStatus);
}

/** การกระทำบนหน้าเว็บ: เปิดใบสั่งซ่อม (มีข้อบกพร่อง ยังไม่มีใบ) · อนุญาตออกรถ (ผล FAIL ยังไม่มีเหตุผล — DR-04) */
export const DVIR_ACTIONS = ['open_work_order', 'override'] as const;
export type DvirAction = (typeof DVIR_ACTIONS)[number];

export function dvirActions(r: {
  defectCount: number;
  result: DvirResult;
  hasWorkOrder: boolean;
  overridden: boolean;
}): DvirAction[] {
  const out: DvirAction[] = [];
  if (r.defectCount > 0 && !r.hasWorkOrder) out.push('open_work_order');
  if (r.result === 'FAIL' && !r.overridden) out.push('override');
  return out;
}
