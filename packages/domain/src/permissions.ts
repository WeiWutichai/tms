/**
 * สิทธิ์และ role มาตรฐาน (docs/04 A3 + D-12 "ชุด docs + manager"; ค่าของ manager จาก spec/01 §12)
 *
 * รูปแบบสิทธิ์ = scope แบบ `resource:verb` ของ docs/01 §5.1 (ตัวเดียวกับที่ API key/OAuth client ใช้)
 * — `{module}.{view|manage}` ของ docs/04 แปลงเป็น `:read` / `:write` + verb พิเศษของแถวที่แยกการกระทำ
 * สิทธิ์ระดับฟิลด์ (ราคาขาย/ราคาซื้อ) เป็น scope `prices.sell:*` / `prices.buy:*` — ตัด field ที่ serializer ใน ST1-T13
 * `prices.buy:write` (ST2-T14 — แก้/อนุมัติ rate card ขาซื้อ): A3 มีแค่แถว "ดูราคาซื้อรถร่วม" → [DECISION — ย้อนได้ spec/12 §3]
 *   ให้ role ที่แก้ข้อมูลหลักได้ (`master:write`) และเห็นราคาซื้อ = owner, admin, manager, planner
 *
 * `orders:unlock` (ST3-T08 — docs/04 C Edit lock เขียน `orders.unlock`; A3 ไม่มีแถวนี้ ตั้งชื่อตามรูปแบบ `resource:verb`)
 *   → owner, admin, manager (spec/03 ORD-031 "manager ปลดล็อกได้") [DECISION — ย้อนได้ spec/12 §3]
 *
 * `trips:override` (ST3-T14 — D-07 PO 16 พ.ย. 2569: กฎเอกสารบล็อก ยกเว้นได้โดยผู้จัดการ/ผู้ดูแลพร้อมเหตุผล; A3 ไม่มีแถวนี้)
 *   → owner, admin, manager
 *
 * `deliveries:revert` (ST5-T06 — docs/04 F4 "DELIVERED ย้อนได้โดย Dispatcher (ภายใน 24 ชม.) / Admin"; A3 ไม่มีแถวนี้)
 *   → owner, admin เท่านั้น (ตาม F4 เคร่งครัด — manager ไม่ได้) — `BILLING_REVERT_RULES`
 *
 * `pii.national_id:read` (D-73 PO 22 พ.ย. 2569 — ส่งออกให้นักบัญชีที่มี**เลขบัตรประชาชนเต็ม**ของรถร่วมบุคคลธรรมดา; A3 ไม่มีแถวนี้)
 *   → owner + accounting เท่านั้น (admin ไม่ได้ — ข้อมูลส่วนบุคคล PDPA ให้เฉพาะผู้ทำบัญชี) · **ห้ามให้ API key** (`API_KEY_DENIED_SCOPES`)
 *   · ไม่มีสิทธิ์ = เห็นเลขท้าย 4 หลัก (`•••• 1234`) ตามเดิม [DECISION — ย้อนได้ spec/12 §3 แถว ST7-T23 / D-73]
 *
 * "เลือกได้" ในตาราง A3 = ค่าเริ่มต้นไม่ให้ (owner เปิดเพิ่มได้เมื่อมี custom role — P1)
 */
export const PERMISSIONS = [
  'users:read',
  'users:write',
  'settings:read',
  'settings:write',
  'companies:read',
  'documents:read',
  'documents:write',
  'master:read',
  'master:write',
  'prices.sell:read',
  'prices.sell:write',
  'prices.buy:read',
  'prices.buy:write',
  'orders:read',
  'orders:write',
  'orders:cancel',
  'orders:unlock',
  'trips:read',
  'trips:assign',
  'trips:override',
  'trips:dispatch',
  'trips:close',
  /** ST5-T06 ย้อนผลส่งถึงของ DO **เกิน 24 ชม.** (ภายใน 24 ชม. ใช้ trips:close) — verb คำเดียวตามรูปแบบ scope (docs/04 F4 "DELIVERED ย้อนได้โดย … Admin") */
  'deliveries:revert',
  'invoices:read',
  'invoices:draft',
  'invoices:finalize',
  /**
   * ST5-T10 ยกเลิกใบแจ้งหนี้ที่ออกแล้ว (`POST /invoices/{id}/void`) — spec/05 §7 ข้อ 2 + §19 "ยกเลิกเอกสารที่ออกแล้ว": owner/admin/manager
   * (docs/04 A3 ไม่มีแถวนี้ — แยกจาก finalize ตามทางระมัดระวัง; API key ขอ scope นี้ได้ตาม G2) [DECISION spec/12 §3 แถว ST5-T10]
   */
  'invoices:void',
  /** ST5-T13 บันทึกรับชำระ + เช็คผ่าน (spec/05 §19 "รับชำระ": owner/admin/manager/accounting) — D-57 */
  'payments:record',
  /** ST5-T13 กลับรายการรับชำระ / เช็คคืน (spec/05 §19 "void payment": owner/admin/manager) */
  'payments:reverse',
  'credit-notes:request',
  'credit-notes:approve',
  'settlements:read',
  'settlements:create',
  'settlements:approve',
  'settlements:pay',
  /**
   * P2D-ST5-T04 เงินเบิกคนขับ (docs/04 F7 Cash advance) — A3 ไม่มีแถวนี้ → ใช้แถว "Settlement รถร่วม" (AP เหมือนกัน)
   * [DECISION — lead 30 พ.ย. 2569, ย้อนได้ spec/12 §3 แถว P2D-ST5-T04]:
   * อ่าน = ผู้อ่าน settlement ได้ทุก role · บันทึกจ่าย/รับคืน/เคลียร์/ยกเลิก (`write`) = คอลัมน์ "จ่าย" (owner, admin, accounting)
   * · อนุมัติ/ตีกลับการเคลียร์ (`approve`) = คอลัมน์ "อนุมัติ" (owner, admin, manager, accounting, approver) — ผู้ส่งเคลียร์อนุมัติเองไม่ได้
   */
  'cash-advances:read',
  'cash-advances:write',
  'cash-advances:approve',
  /**
   * P2D-ST5-T06 น้ำมัน/ค่าใช้จ่ายเดินรถ (docs/04 B2 ส่วน 6 — A3 ไม่มีแถว fleet)
   * [DECISION — lead 1 ธ.ค. 2569, ย้อนได้ spec/12 §3 แถว P2D-ST5-T06]:
   * - `fuel-logs:read` = ทุก role ที่ดูข้อมูลหลักได้ (`master:read`)
   * - `fuel-logs:write` (บันทึกด้วยมือ) = owner, admin, manager, planner, dispatcher, accounting (ผู้ดูแลรถ/ผู้จ่ายงาน + บัญชีที่คีย์ใบเสร็จ)
   * - `fuel-logs:approve` (ตรวจแล้ว / แจ้งผิดปกติ) = คอลัมน์ "อนุมัติ" ของแถว Settlement (owner, admin, manager, accounting, approver)
   *   — ผู้บันทึกตรวจรายการของตนเองไม่ได้ (403 `self_approval_forbidden` แบบเงินเบิก)
   */
  'fuel-logs:read',
  'fuel-logs:write',
  'fuel-logs:approve',
  'integrations:read',
  'integrations:retry',
  /** ST7-T11: อ่าน event สาธารณะ `GET /v1/events` (docs/01 §5.4 `events:read`) — เห็นเฉพาะ event ของ resource ที่อ่านได้ */
  'events:read',
  /**
   * D-81 · D68-49/62 (PO 23 พ.ย. 2569): จัดการ webhook ผ่าน Open API (CRUD + ทดสอบ + retry/redeliver) **โดยไม่ต้องมี `settings:write`**
   * — ให้ API key ได้ (`settings:write` ห้ามให้ key) · ผู้ใช้: owner/admin (ทุกสิทธิ์) · หมุน secret = ผู้ใช้ step-up เท่านั้น (D-67)
   */
  'webhooks:manage',
  'jobs:read',
  'reports.finance:read',
  'reports.ops:read',
  'export:run',
  'audit:read',
  'audit.accounting:read',
  /** D-73: เลขบัตรประชาชนเต็มของรถร่วมบุคคลธรรมดาในไฟล์ส่งออกให้นักบัญชี (audit `export.pii_included` ทุกไฟล์) */
  'pii.national_id:read',
  /**
   * P1-ST3-T03 หน้า "แพ็กเกจและการเรียกเก็บเงิน" (spec/01 §8 ข้อ 2): `billing.view` → `billing:read` (owner, admin, accounting) ·
   * `billing.manage` → `billing:write` (owner, admin — เปลี่ยนแพ็กเกจ/ชำระเงิน/ข้อมูลผู้ซื้อ) · ค่าบริการ TMS ที่ผู้ให้บริการเรียกเก็บ
   * (ไม่ใช่ใบแจ้งหนี้ที่บริษัทออกให้ลูกค้าของตัวเอง = `invoices:*`) · `billing:write` ห้ามให้ API key (`API_KEY_DENIED_SCOPES`)
   */
  'billing:read',
  'billing:write',
  /**
   * P2D-ST5-T01 ใบสั่งซ่อม (spec/06 FLT-E `work_order.view|create|edit|approve|close|cancel`; docs/04 A3 ไม่มีแถว fleet)
   * [DECISION — lead 30 พ.ย. 2569, ย้อนได้ spec/12 §3]
   * - `work-orders:read` = ทุก role ที่ดูข้อมูลหลักได้ (`master:read`)
   * - `work-orders:write` (เปิดใบ · เริ่มซ่อม · ซ่อมเสร็จ · ส่งกลับซ่อมต่อ · ปิดงาน · ยกเลิก) = owner, admin, manager, planner, dispatcher
   *   (spec "fleet/ช่าง" — ยังไม่มี role fleet; ผู้จ่ายงานรับแจ้งเสียจากคนขับ docs/01 §4.6)
   * - `work-orders:approve` (อนุมัติ / ไม่อนุมัติ) = owner, admin, manager, approver (spec "หัวหน้าช่าง/manager/owner")
   *   ผู้อนุมัติ ≠ ผู้แจ้ง (docs/01 §4.6 — 403 `self_approval_forbidden`)
   */
  'work-orders:read',
  'work-orders:write',
  'work-orders:approve',
  /**
   * P2D-ST5-T02 อุบัติเหตุ/เคลม (spec/06 FLT-K `accident.*`, `claim.*`; docs/04 A3 ไม่มีแถว fleet)
   * [DECISION — lead 30 พ.ย. 2569, ย้อนได้ spec/12 §3]
   * - `incidents:read` = ทุก role ที่ดูใบสั่งซ่อมได้
   * - `incidents:write` (แจ้งเหตุ · ยื่นเคลม/บันทึกผลเคลม · สรุปผล · ปิดเคส) = owner, admin, manager, planner, dispatcher,
   *   accounting (spec "manager, fleet" — ยังไม่มี role fleet; ผู้จ่ายงานรับแจ้งจากคนขับ; spec "accounting (เคลม)")
   * - ผูก/เปิดใบสั่งซ่อมจากเคส ต้องมี `work-orders:write` เพิ่ม (accounting จึงผูกใบสั่งซ่อมไม่ได้)
   */
  'incidents:read',
  'incidents:write',
  /**
   * P2-FLEET-DSCORE คะแนนการขับ (spec/06 FLT-M `driving_score.view` = manager, fleet; docs/04 A3 ไม่มีแถว fleet)
   * [DECISION — lead 5 ธ.ค. 2569, ย้อนได้ spec/12 §3 แถว P2-FLEET-DSCORE]: ข้อมูลพฤติกรรมการขับเป็นข้อมูลส่วนบุคคลของคนขับ
   * (FLT-245) → ให้เฉพาะ owner, admin, manager (ยังไม่มี role fleet) · อ่านอย่างเดียว — ไม่มีการกระทำใดผูกกับคะแนน
   */
  'driving-scores:read',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const ROLE_CODES = [
  'owner',
  'admin',
  'manager',
  'planner',
  'dispatcher',
  'invoicer',
  'accounting',
  'approver',
  'viewer',
] as const;
export type RoleCode = (typeof ROLE_CODES)[number];

/**
 * ทุก role ภายใน: อ่านนิติบุคคล/สาขา (หัวเอกสาร) และดูไฟล์แนบ; แนบไฟล์ได้ทุก role ยกเว้น Viewer (ST1-T08)
 * ไฟล์แนบเป็นส่วนประกอบของโมดูลอื่น (POD, เอกสารรถ, 50 ทวิ) — สิทธิ์ของ entity นั้นตรวจซ้ำที่โมดูลเจ้าของ
 */
const READ_BASE: Permission[] = ['companies:read', 'documents:read'];
const BASE: Permission[] = [...READ_BASE, 'documents:write'];
const ALL = [...PERMISSIONS] as Permission[];

export const SYSTEM_ROLES: Record<RoleCode, { th: string; en: string; permissions: Permission[] }> =
  {
    owner: { th: 'เจ้าของ', en: 'Owner', permissions: ALL },
    // A3: ใบลดหนี้/เพิ่มหนี้ ของ Admin = "✔ / (ว่าง)" → ขอได้ อนุมัติไม่ได้
    // D-73: เลขบัตรประชาชนเต็ม (pii.national_id:read) ให้เฉพาะ owner + accounting
    admin: {
      th: 'ผู้ดูแลระบบ',
      en: 'Admin',
      permissions: ALL.filter((p) => p !== 'credit-notes:approve' && p !== 'pii.national_id:read'),
    },
    // spec/01 §12 คอลัมน์ manager (D-12)
    manager: {
      th: 'ผู้จัดการ',
      en: 'Manager',
      permissions: [
        ...BASE,
        'users:read',
        'settings:read',
        'master:read',
        'master:write',
        'prices.sell:read',
        'prices.buy:read',
        'prices.buy:write',
        'orders:read',
        'orders:write',
        'orders:cancel',
        // ST3-T08: ปลดล็อกการแก้ของคนอื่น — spec/03 ORD-031 "manager ปลดล็อกได้"
        'orders:unlock',
        'trips:read',
        'trips:assign',
        // ST3-T14 D-07: ยกเว้นกฎเอกสาร (บล็อก) ตอนจัดรถ — ผู้จัดการ/ผู้ดูแล
        'trips:override',
        'trips:dispatch',
        'trips:close',
        'invoices:read',
        'invoices:finalize',
        // ST5-T10 ยกเลิกใบที่ออกแล้ว (spec/05 §19 — manager)
        'invoices:void',
        'payments:record',
        'payments:reverse',
        'credit-notes:approve',
        'settlements:read',
        'settlements:approve',
        'cash-advances:read',
        'cash-advances:approve',
        'fuel-logs:read',
        'fuel-logs:write',
        'fuel-logs:approve',
        'integrations:read',
        'reports.finance:read',
        'reports.ops:read',
        'export:run',
        'audit:read',
        'work-orders:read',
        'work-orders:write',
        'work-orders:approve',
        'incidents:read',
        'incidents:write',
        // P2-FLEET-DSCORE spec/06 FLT-M `driving_score.view` = manager, fleet
        'driving-scores:read',
      ],
    },
    planner: {
      th: 'ผู้วางแผน',
      en: 'Planner',
      permissions: [
        ...BASE,
        'master:read',
        'master:write',
        'prices.buy:read',
        'prices.buy:write',
        'orders:read',
        'orders:write',
        'orders:cancel',
        'trips:read',
        'trips:assign',
        'fuel-logs:read',
        'fuel-logs:write',
        'reports.ops:read',
        'export:run',
        'work-orders:read',
        'work-orders:write',
        'incidents:read',
        'incidents:write',
      ],
    },
    dispatcher: {
      th: 'ผู้จ่ายงาน',
      en: 'Dispatcher',
      permissions: [
        ...BASE,
        'master:read',
        'prices.buy:read',
        'orders:read',
        'trips:read',
        'trips:assign',
        'trips:dispatch',
        'trips:close',
        'settlements:read',
        'settlements:create',
        'cash-advances:read',
        'fuel-logs:read',
        'fuel-logs:write',
        'reports.ops:read',
        'work-orders:read',
        'work-orders:write',
        'incidents:read',
        'incidents:write',
      ],
    },
    invoicer: {
      th: 'ผู้วางบิล',
      en: 'Invoicer',
      permissions: [
        ...BASE,
        'master:read',
        'prices.sell:read',
        'prices.sell:write',
        'prices.buy:read',
        'orders:read',
        'trips:read',
        'invoices:read',
        'invoices:draft',
        'invoices:finalize',
        'credit-notes:request',
        'settlements:read',
        'settlements:create',
        'cash-advances:read',
        'fuel-logs:read',
        'integrations:read',
        'integrations:retry',
        'reports.finance:read',
        'reports.ops:read',
        'export:run',
        'work-orders:read',
        'incidents:read',
      ],
    },
    accounting: {
      th: 'บัญชี',
      en: 'Accounting',
      permissions: [
        ...BASE,
        'master:read',
        'prices.sell:read',
        'prices.sell:write',
        'prices.buy:read',
        'orders:read',
        'trips:read',
        'invoices:read',
        'invoices:draft',
        'invoices:finalize',
        'payments:record',
        'credit-notes:request',
        'settlements:read',
        'settlements:create',
        'settlements:approve',
        'settlements:pay',
        'cash-advances:read',
        'cash-advances:write',
        'cash-advances:approve',
        'fuel-logs:read',
        'fuel-logs:write',
        'fuel-logs:approve',
        'integrations:read',
        'integrations:retry',
        'reports.finance:read',
        'reports.ops:read',
        'export:run',
        'audit.accounting:read',
        // D-73: เลขบัตรประชาชนเต็มของรถร่วมบุคคลในไฟล์ส่งออกให้นักบัญชี
        'pii.national_id:read',
        // P1-ST3-T03 spec/01 §8: billing.view ค่าเริ่มต้น owner, admin, accounting
        'billing:read',
        'work-orders:read',
        'incidents:read',
        'incidents:write',
      ],
    },
    approver: {
      th: 'ผู้อนุมัติ',
      en: 'Approver',
      permissions: [
        ...BASE,
        'master:read',
        'prices.sell:read',
        'prices.buy:read',
        'orders:read',
        'trips:read',
        'invoices:read',
        'invoices:finalize',
        'credit-notes:approve',
        'settlements:read',
        'settlements:approve',
        'cash-advances:read',
        'cash-advances:approve',
        'fuel-logs:read',
        'fuel-logs:approve',
        'integrations:read',
        'integrations:retry',
        'reports.finance:read',
        'reports.ops:read',
        'work-orders:read',
        'work-orders:approve',
        'incidents:read',
      ],
    },
    viewer: {
      th: 'ดูอย่างเดียว',
      en: 'Viewer',
      permissions: [
        ...READ_BASE,
        'master:read',
        'orders:read',
        'trips:read',
        'invoices:read',
        'settlements:read',
        'cash-advances:read',
        'fuel-logs:read',
        'integrations:read',
        'reports.ops:read',
        'work-orders:read',
        'incidents:read',
      ],
    },
  };

/**
 * scope ที่ได้รับครอบ scope ที่ต้องการไหม — `*` = ทุกอย่าง, `resource:*` = ทุก verb ของ resource
 * (`resource:write` ไม่ครอบ `resource:read` โดยอัตโนมัติ — role ต้องให้ทั้งคู่ชัด ๆ)
 */
export function scopeAllows(granted: readonly string[], required: string): boolean {
  if (granted.includes('*') || granted.includes(required)) return true;
  const [resource] = required.split(':');
  return granted.includes(`${resource}:*`);
}

/**
 * สิทธิ์ "จัดการแพ็กเกจ/ชำระเงิน" (spec/01 §5/§8 `billing.manage`) — P1-ST1-T02/T05 ใช้ `settings:write` แทนชั่วคราว
 * → P1-ST3-T03 ใช้สิทธิ์จริง `billing:write` (owner, admin)
 */
export const BILLING_MANAGE_SCOPE: Permission = 'billing:write';
/** สิทธิ์ดูหน้าแพ็กเกจ/การใช้งาน/เอกสารจากผู้ให้บริการระบบ (spec/01 §8 `billing.view`) — P1-ST3-T03 */
export const BILLING_VIEW_SCOPE: Permission = 'billing:read';

/**
 * D-78 (PO 23 พ.ย. 2569): ผู้ใช้ที่ถือสิทธิ์ตัวใดตัวหนึ่งนี้ (ตั้งค่า / จ่ายเงินรถร่วม / ยกเลิกใบแจ้งหนี้ / ส่งออก)
 * **ต้องตั้ง 2FA (TOTP)** — login ครั้งถัดไปต้องผ่านขั้นตั้ง 2FA ก่อน · token ที่ออกก่อนหน้าได้ 403 `two_factor_enrolment_required`
 * (role ระบบที่เข้าเกณฑ์: owner, admin, manager, planner, invoicer, accounting) · API key / ทีม Innovera เข้าใช้งานแทน ไม่เกี่ยว
 */
export const TWO_FACTOR_SCOPES = [
  'settings:write',
  'settlements:pay',
  'invoices:void',
  'export:run',
] as const satisfies readonly Permission[];

/** สิทธิ์ชุดนี้บังคับตั้ง 2FA ไหม (D-78) */
export function requiresTwoFactor(granted: readonly string[]): boolean {
  return TWO_FACTOR_SCOPES.some((p) => scopeAllows(granted, p));
}

/**
 * scope ที่ห้ามให้ API key / OAuth client (ST7-T01 review M1) — งานบริหารผู้ใช้/บทบาท/ความปลอดภัย/การตั้งค่า
 * (รวมการจัดการ API key ซึ่งใช้ `settings:write`) ต้องทำโดยคนที่ login + 2FA เท่านั้น
 * [DECISION — ตามคำแนะนำ, PO อนุมัติล่วงหน้า 17 พ.ย. 2569 — ย้อนได้ spec/12 §3]
 */
export const API_KEY_DENIED_SCOPES: readonly Permission[] = [
  'users:read',
  'users:write',
  'settings:write',
  // ST6-T07 review H1: อนุมัติใบสำคัญจ่าย (+ ยืนยันค่าใช้จ่ายหน้างานฝั่งซื้อ) = คนที่ login เท่านั้น — กันออก key ให้ตัวเองแล้วอนุมัติใบตัวเอง
  // [DECISION — เข้มกว่า, ย้อนได้; PO ผ่อนได้ — spec/12 §3]
  'settlements:approve',
  // D-73 (PO 22 พ.ย. 2569): เลขบัตรประชาชนเต็ม = คนที่ login เท่านั้น (สอดคล้อง D-79 — key ดูเลขบัญชีเต็มไม่ได้)
  'pii.national_id:read',
  // P1-ST3-T03: เปลี่ยนแพ็กเกจ/ชำระเงิน/ข้อมูลผู้ซื้อของค่าบริการ TMS = คนที่ login เท่านั้น (แบบ settings:write)
  // [DECISION — lead 29 พ.ย. 2569, ย้อนได้ spec/12 §3] · `billing:read` ให้ key ได้ (API-first: อ่านแพ็กเกจ/การใช้งาน/เอกสาร)
  'billing:write',
];

/** scope ที่ให้ API key ได้ = PERMISSIONS − API_KEY_DENIED_SCOPES */
export const API_KEY_SCOPES: readonly Permission[] = PERMISSIONS.filter(
  (p) => !API_KEY_DENIED_SCOPES.includes(p),
);
