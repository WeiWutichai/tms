import type { MessageKey } from '../../i18n/th';
import { BILLING_VIEW, canAny } from '../../nav';

/**
 * เมนูหน้า "ตั้งค่า" — ลำดับ/ไอคอนตาม vSet() ของต้นแบบ
 * เฉพาะหัวข้อในเฟส 0 (ฟิลด์เพิ่มเติม, AI, วงเงินอนุมัติซ่อม, แพ็กเกจ อยู่นอกเฟส — PLAN.md §3)
 * `stage` = งานที่ทำหัวข้อนั้น (หัวข้อที่ยังไม่ทำแสดง "ยังไม่เปิดใช้")
 * แยกจาก Settings.tsx (ไม่มี component) ให้ ⌘K ใช้รายการ/กฎสิทธิ์ชุดเดียวกันได้โดยไม่ดึงหน้าตั้งค่าทั้งหน้าเข้า shell
 */
export const SECTIONS: Array<{
  k: string;
  icon: string;
  perm?: string[];
  stage?: string;
  go?: string;
  /** เห็นเฉพาะผู้ใช้บทบาท owner (P1-ST3-T07) */
  owner?: boolean;
}> = [
  { k: 'org', icon: 'building-2', perm: ['settings:read'] },
  { k: 'ent', icon: 'landmark', perm: ['settings:read'] },
  { k: 'num', icon: 'hash', perm: ['settings:read'] },
  { k: 'users', icon: 'users', perm: ['users:read'] },
  { k: 'tax', icon: 'percent', perm: ['settings:read'] },
  // ST7-T20: การ์ดระบบบัญชี + ตั้งค่า connector (ต้นแบบ st.is.conn)
  { k: 'conn', icon: 'plug', perm: ['settings:read'] },
  // ST7-T01: ต้นแบบ vSet — กดแล้วไปหน้า "นักพัฒนา / Open API" (this.go('api')) · เห็นเฉพาะผู้ดูแล (canDev)
  { k: 'api', icon: 'code-xml', perm: ['settings:write'], go: '/settings/api' },
  // ST9-T08: ค่ารับแจ้งเตือนของผู้ใช้เอง (docs/04 I) — ทุก role ที่เข้าหน้าตั้งค่าได้ (ไม่ต้องมี settings:read) [DECISION spec/12 §3]
  { k: 'noti', icon: 'bell' },
  // ST2-T12: เหตุผลเป็นข้อมูลหลัก (docs/04 A3 แถว Master data) — อ่าน master:read แก้ master:write
  { k: 'reason', icon: 'list-checks', perm: ['master:read'] },
  // ST4-T05: POD checklist ค่าเริ่มต้น (docs/04 I) — ต้นแบบไม่มีหัวข้อนี้ [DECISION spec/12 §3] วางต่อจาก เหตุผล (งานหน้างาน)
  { k: 'pod', icon: 'clipboard-check', perm: ['settings:read'] },
  // PO 24 พ.ย. 2569 ประกอบจากโครงสร้างต้นแบบ: ค่าการจ่ายงาน/หน้าติดตามผู้รับที่ API มีแล้ว (ST4-T12/T14, docs/04 D3) — ต่อจาก POD (งานหน้างาน)
  { k: 'ops', icon: 'truck', perm: ['settings:read'] },
  // P2D-ST2-T05 ค่าตั้งแอปคนขับ (DR-20 — ต้นแบบไม่มีหัวข้อนี้ ประกอบจากโครงหัวข้อ ops ตาม D-83) · เห็นได้ก่อนเปิด add-on
  // (ต้องตั้งเบอร์ฝ่ายจัดรถก่อนเปิด add-on — plan/14 §4.1) [DECISION — lead 1 ธ.ค. 2569, ย้อนได้]
  { k: 'drvapp', icon: 'smartphone', perm: ['settings:read'] },
  // follow-up P2-FLEET-DSCORE เกณฑ์คะแนนการขับ `drivingScore.*` (spec/06 FLT-240/242) — ต้นแบบไม่มีหัวข้อนี้ ประกอบจากโครงหัวข้อ ops
  // เห็นได้ก่อนเปิดฟีเจอร์ Fleet เต็ม (ตั้งเกณฑ์ไว้ก่อนได้ — แบบแอปคนขับ) [DECISION — lead 5 ธ.ค. 2569, ย้อนได้]
  { k: 'dscore', icon: 'gauge', perm: ['settings:read'] },
  { k: 'sec', icon: 'shield', perm: ['settings:read'] },
  // #40 (PO 24 พ.ย. 2569 ประกอบจากโครงสร้างต้นแบบ): ค่าตั้ง reminders.expiryAlerts
  { k: 'docalert', icon: 'bell-ring', perm: ['settings:read'] },
  // ต้นแบบ vSet: "แพ็กเกจและการเรียกเก็บเงิน" (credit-card) ท้ายเมนู → หน้า /billing (P1-ST3-T03) · ยังใช้ได้เมื่อยกเลิก (ตาราง 1.6 / PLT-018)
  { k: 'billing', icon: 'credit-card', perm: [BILLING_VIEW], go: '/billing' },
  // P1-ST3-T07 ส่งออกข้อมูลทั้งบริษัท — owner เท่านั้น (ต้นแบบไม่มีหัวข้อนี้ — ประกอบจากโครงหน้าตั้งค่า [DECISION spec/12 §3])
  { k: 'export', icon: 'archive', perm: ['export:run'], owner: true },
];

export type SettingsSection = (typeof SECTIONS)[number];

/**
 * หัวข้อย่อยในแต่ละหัวข้อตั้งค่า (หัวการ์ด/หัวกลุ่มที่แสดงในหน้าจริง) — ให้ ⌘K ค้นเจอ (PLAN §11 ข้อ 3, PO สั่ง 4 ธ.ค. 2569)
 * เพิ่มหัวข้อย่อยในหน้าตั้งค่าเมื่อไร ให้เพิ่มคีย์เดียวกันที่นี่
 */
export const SECTION_TOPICS: Partial<Record<string, MessageKey[]>> = {
  tax: ['bill.defaults'],
  conn: ['cnx.title'],
  reason: ['rsn.title'],
  pod: ['pod.title'],
  ops: ['ops.dispatch', 'ops.tracking'],
  drvapp: ['dapp.set.work', 'dapp.set.contact', 'dapp.set.login', 'dapp.set.privacy'],
  dscore: ['dsset.events', 'dsset.score'],
  docalert: ['dal.title'],
};

/** หัวข้อที่ผู้ใช้เห็นในเมนูตั้งค่า — กฎเดียวกันทั้งหน้าตั้งค่าและ ⌘K (สิทธิ์ · owner · บัญชียกเลิกเหลือส่งออก/แพ็กเกจ) */
export function settingsMenu(
  scopes: readonly string[],
  who: { isOwner: boolean; cancelled: boolean },
): SettingsSection[] {
  return SECTIONS.filter(
    (s) =>
      canAny(scopes, s.perm) &&
      (!s.owner || who.isOwner) &&
      (!who.cancelled || s.k === 'export' || s.k === 'billing'),
  );
}
