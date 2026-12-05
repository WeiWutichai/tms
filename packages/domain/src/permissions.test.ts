import { describe, expect, it } from 'vitest';
import {
  API_KEY_SCOPES,
  PERMISSIONS,
  ROLE_CODES,
  SYSTEM_ROLES,
  scopeAllows,
  type RoleCode,
} from './permissions';

/**
 * ตาราง A3 (docs/04) — แต่ละแถว: scope ตัวแทน → role ที่ต้องได้ (ที่เหลือต้องไม่ได้)
 * manager ตาม spec/01 §12 (D-12) · "เลือกได้" = ค่าเริ่มต้นไม่ได้
 */
const A3: Array<[string, string, RoleCode[]]> = [
  ['user / role / 2FA policy', 'users:write', ['owner', 'admin']],
  ['ตั้งค่าองค์กร / สาขา / connector / API key', 'settings:write', ['owner', 'admin']],
  ['Master data — แก้', 'master:write', ['owner', 'admin', 'manager', 'planner']],
  [
    'Master data — อ่าน',
    'master:read',
    [
      'owner',
      'admin',
      'manager',
      'planner',
      'dispatcher',
      'invoicer',
      'accounting',
      'approver',
      'viewer',
    ],
  ],
  [
    'ดูราคาขาย',
    'prices.sell:read',
    ['owner', 'admin', 'manager', 'invoicer', 'accounting', 'approver'],
  ],
  ['แก้ราคาขาย', 'prices.sell:write', ['owner', 'admin', 'invoicer', 'accounting']],
  [
    'ดูราคาซื้อรถร่วม',
    'prices.buy:read',
    ['owner', 'admin', 'manager', 'planner', 'dispatcher', 'invoicer', 'accounting', 'approver'],
  ],
  // ST2-T14 [DECISION — ย้อนได้]: A3 ไม่มีแถวแก้ราคาซื้อ → role ที่แก้ข้อมูลหลักได้และเห็นราคาซื้อ
  ['แก้ราคาซื้อ (rate card ขาซื้อ)', 'prices.buy:write', ['owner', 'admin', 'manager', 'planner']],
  ['Order: จัด', 'orders:write', ['owner', 'admin', 'manager', 'planner']],
  ['Order: ยกเลิก', 'orders:cancel', ['owner', 'admin', 'manager', 'planner']],
  // ST3-T08: docs/04 C `orders.unlock` (A3 ไม่มีแถว) — spec/03 ORD-031 "manager ปลดล็อกได้"
  ['Order: ปลดล็อกการแก้ของคนอื่น', 'orders:unlock', ['owner', 'admin', 'manager']],
  // ST5-T06: docs/04 F4 "DELIVERED ย้อนได้โดย Dispatcher (ภายใน 24 ชม.) / Admin" — เกิน 24 ชม. เฉพาะ owner/admin
  ['ย้อนผลส่งถึงเกิน 24 ชม.', 'deliveries:revert', ['owner', 'admin']],
  [
    'Order: ดู',
    'orders:read',
    [
      'owner',
      'admin',
      'manager',
      'planner',
      'dispatcher',
      'invoicer',
      'accounting',
      'approver',
      'viewer',
    ],
  ],
  ['Trip: assign', 'trips:assign', ['owner', 'admin', 'manager', 'planner', 'dispatcher']],
  ['Trip: dispatch', 'trips:dispatch', ['owner', 'admin', 'manager', 'dispatcher']],
  ['Trip: ปิด', 'trips:close', ['owner', 'admin', 'manager', 'dispatcher']],
  ['Invoice: draft', 'invoices:draft', ['owner', 'admin', 'invoicer', 'accounting']],
  [
    'Invoice: finalize',
    'invoices:finalize',
    ['owner', 'admin', 'manager', 'invoicer', 'accounting', 'approver'],
  ],
  [
    'Invoice: ยกเลิกใบที่ออกแล้ว (ST5-T10, spec/05 §19)',
    'invoices:void',
    ['owner', 'admin', 'manager'],
  ],
  [
    'Invoice: อ่าน',
    'invoices:read',
    ['owner', 'admin', 'manager', 'invoicer', 'accounting', 'approver', 'viewer'],
  ],
  // ST5-T13 spec/05 §19: รับชำระ owner/admin/manager/accounting · void payment owner/admin/manager
  ['รับชำระ: บันทึก', 'payments:record', ['owner', 'admin', 'manager', 'accounting']],
  ['รับชำระ: กลับรายการ/เช็คคืน', 'payments:reverse', ['owner', 'admin', 'manager']],
  ['ใบลด/เพิ่มหนี้: ขอ', 'credit-notes:request', ['owner', 'admin', 'invoicer', 'accounting']],
  ['ใบลด/เพิ่มหนี้: อนุมัติ', 'credit-notes:approve', ['owner', 'manager', 'approver']],
  [
    'Settlement: สร้าง',
    'settlements:create',
    ['owner', 'admin', 'dispatcher', 'invoicer', 'accounting'],
  ],
  [
    'Settlement: อนุมัติ',
    'settlements:approve',
    ['owner', 'admin', 'manager', 'accounting', 'approver'],
  ],
  ['Settlement: จ่าย', 'settlements:pay', ['owner', 'admin', 'accounting']],
  // P2D-ST5-T04 เงินเบิกคนขับ (F7) — ตามแถว Settlement ของ A3 [DECISION spec/12 §3]
  [
    'เงินเบิกคนขับ: อ่าน',
    'cash-advances:read',
    ['owner', 'admin', 'manager', 'dispatcher', 'invoicer', 'accounting', 'approver', 'viewer'],
  ],
  ['เงินเบิกคนขับ: จ่าย/รับคืน/เคลียร์', 'cash-advances:write', ['owner', 'admin', 'accounting']],
  [
    'เงินเบิกคนขับ: อนุมัติ/ตีกลับ',
    'cash-advances:approve',
    ['owner', 'admin', 'manager', 'accounting', 'approver'],
  ],
  // P2D-ST5-T06 น้ำมัน/ค่าใช้จ่ายเดินรถ — A3 ไม่มีแถว fleet [DECISION spec/12 §3]
  [
    'น้ำมัน/ค่าใช้จ่าย: อ่าน',
    'fuel-logs:read',
    [
      'owner',
      'admin',
      'manager',
      'planner',
      'dispatcher',
      'invoicer',
      'accounting',
      'approver',
      'viewer',
    ],
  ],
  [
    'น้ำมัน/ค่าใช้จ่าย: บันทึก',
    'fuel-logs:write',
    ['owner', 'admin', 'manager', 'planner', 'dispatcher', 'accounting'],
  ],
  [
    'น้ำมัน/ค่าใช้จ่าย: ตรวจ/แจ้งผิดปกติ',
    'fuel-logs:approve',
    ['owner', 'admin', 'manager', 'accounting', 'approver'],
  ],
  [
    'Integration retry',
    'integrations:retry',
    ['owner', 'admin', 'invoicer', 'accounting', 'approver'],
  ],
  [
    'Integration log อ่าน',
    'integrations:read',
    ['owner', 'admin', 'manager', 'invoicer', 'accounting', 'approver', 'viewer'],
  ],
  [
    'รายงานการเงิน',
    'reports.finance:read',
    ['owner', 'admin', 'manager', 'invoicer', 'accounting', 'approver'],
  ],
  [
    'รายงานปฏิบัติการ',
    'reports.ops:read',
    [
      'owner',
      'admin',
      'manager',
      'planner',
      'dispatcher',
      'invoicer',
      'accounting',
      'approver',
      'viewer',
    ],
  ],
  [
    'Export ข้อมูล',
    'export:run',
    ['owner', 'admin', 'manager', 'planner', 'invoicer', 'accounting'],
  ],
  ['Audit log', 'audit:read', ['owner', 'admin', 'manager']],
  ['Audit log ของบัญชี', 'audit.accounting:read', ['owner', 'admin', 'accounting']],
  // D-73: เลขบัตรประชาชนเต็มของรถร่วมบุคคลในไฟล์ส่งออกให้นักบัญชี — owner + accounting เท่านั้น
  ['เลขบัตรประชาชนเต็ม (ส่งออกให้นักบัญชี)', 'pii.national_id:read', ['owner', 'accounting']],
  // P2D-ST5-T01 ใบสั่งซ่อม (spec/06 FLT-E; A3 ไม่มีแถว) [DECISION — lead 30 พ.ย. 2569, ย้อนได้]
  [
    'ใบสั่งซ่อม: ดู',
    'work-orders:read',
    [
      'owner',
      'admin',
      'manager',
      'planner',
      'dispatcher',
      'invoicer',
      'accounting',
      'approver',
      'viewer',
    ],
  ],
  [
    'ใบสั่งซ่อม: เปิด/ดำเนินการ/ปิด/ยกเลิก',
    'work-orders:write',
    ['owner', 'admin', 'manager', 'planner', 'dispatcher'],
  ],
  [
    'ใบสั่งซ่อม: อนุมัติ/ไม่อนุมัติ',
    'work-orders:approve',
    ['owner', 'admin', 'manager', 'approver'],
  ],
  // P2D-ST5-T02 อุบัติเหตุ/เคลม (spec/06 FLT-K; A3 ไม่มีแถว) [DECISION — lead 30 พ.ย. 2569, ย้อนได้]
  [
    'อุบัติเหตุ: ดู',
    'incidents:read',
    [
      'owner',
      'admin',
      'manager',
      'planner',
      'dispatcher',
      'invoicer',
      'accounting',
      'approver',
      'viewer',
    ],
  ],
  [
    'อุบัติเหตุ: แจ้งเหตุ/เคลม/สรุปผล/ปิดเคส',
    'incidents:write',
    ['owner', 'admin', 'manager', 'planner', 'dispatcher', 'accounting'],
  ],
  // P2-FLEET-DSCORE คะแนนการขับ (spec/06 FLT-M; ข้อมูลส่วนบุคคล FLT-245) [DECISION — lead 5 ธ.ค. 2569, ย้อนได้]
  ['คะแนนการขับ: ดู', 'driving-scores:read', ['owner', 'admin', 'manager']],
];

describe('A3 role × permission', () => {
  it.each(A3)('%s (%s)', (_row, scope, allowed) => {
    for (const code of ROLE_CODES) {
      const got = scopeAllows(SYSTEM_ROLES[code].permissions, scope);
      expect([code, got]).toEqual([code, allowed.includes(code)]);
    }
  });

  it('ทุก role ใช้เฉพาะสิทธิ์ที่อยู่ในรายการ และไม่ซ้ำ', () => {
    for (const code of ROLE_CODES) {
      const ps = SYSTEM_ROLES[code].permissions;
      expect(new Set(ps).size).toBe(ps.length);
      for (const p of ps) expect(PERMISSIONS).toContain(p);
    }
  });

  it('D-73: pii.national_id:read ห้ามให้ API key', () => {
    expect(API_KEY_SCOPES).not.toContain('pii.national_id:read');
  });

  it('scopeAllows: * และ resource:*', () => {
    expect(scopeAllows(['*'], 'x:y')).toBe(true);
    expect(scopeAllows(['orders:*'], 'orders:cancel')).toBe(true);
    expect(scopeAllows(['orders:write'], 'orders:read')).toBe(false);
  });
});
