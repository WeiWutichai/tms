import type { TransitionTable } from './state-machine';

/**
 * ใบสั่งซ่อม (P2D-ST5-T01) — state machine ตาม docs/01 §4.6 (+ plan/00a §2.4.7 "ตาม docs")
 *
 * REPORTED → APPROVED → IN_PROGRESS → DONE → CLOSED · REPORTED → REJECTED · DONE → IN_PROGRESS (ตรวจรับไม่ผ่าน)
 * REPORTED / APPROVED → CANCELLED · CLOSED / REJECTED / CANCELLED = จบ (ไม่มีเปิดใหม่ — แก้ด้วย WO ใหม่หรือแถวกลับรายการใน vehicle_cost)
 *
 * ฟังก์ชันล้วน ใช้ได้ทั้ง API และเว็บ (ปุ่มตามสถานะ)
 */

export const WORK_ORDER_STATUSES = [
  'REPORTED',
  'APPROVED',
  'IN_PROGRESS',
  'DONE',
  'CLOSED',
  'REJECTED',
  'CANCELLED',
] as const;
export type WorkOrderStatus = (typeof WORK_ORDER_STATUSES)[number];

export const WORK_ORDER_EVENTS = [
  'approve',
  'reject',
  'start',
  'complete',
  'rework',
  'close',
  'cancel',
] as const;
export type WorkOrderEvent = (typeof WORK_ORDER_EVENTS)[number];

/** docs/01 §4.6 mermaid — ทุกเส้น (test ครบทุกคู่ใน work-order.test.ts) */
export const WORK_ORDER_TRANSITIONS: TransitionTable<WorkOrderStatus, WorkOrderEvent> = {
  REPORTED: { approve: 'APPROVED', reject: 'REJECTED', cancel: 'CANCELLED' },
  APPROVED: { start: 'IN_PROGRESS', cancel: 'CANCELLED' },
  IN_PROGRESS: { complete: 'DONE' },
  DONE: { rework: 'IN_PROGRESS', close: 'CLOSED' },
};

/** ที่มาของใบ (docs/01 §3.8 `origin`) */
export const WORK_ORDER_ORIGINS = ['PM', 'DRIVER_REPORT', 'INCIDENT', 'DVIR', 'MANUAL'] as const;
export type WorkOrderOrigin = (typeof WORK_ORDER_ORIGINS)[number];

/** ประเภทงาน (spec/06 FLT-E `type`) — หน้าเว็บเลือกได้ 3 แบบตามต้นแบบ (PM · แจ้งเสีย · อุบัติเหตุ) */
export const WORK_ORDER_TYPES = ['BREAKDOWN', 'PM', 'ACCIDENT', 'INSPECTION', 'OTHER'] as const;
export type WorkOrderType = (typeof WORK_ORDER_TYPES)[number];

/** อู่ภายใน / ภายนอก (docs/01 §3.8 `workshop_type`) */
export const WORKSHOP_TYPES = ['INTERNAL', 'EXTERNAL'] as const;
export type WorkshopType = (typeof WORKSHOP_TYPES)[number];

/** ความเร่งด่วน (docs/01 §3.8 `priority` — URGENT = รถวิ่งไม่ได้) */
export const WORK_ORDER_PRIORITIES = ['LOW', 'NORMAL', 'URGENT'] as const;
export type WorkOrderPriority = (typeof WORK_ORDER_PRIORITIES)[number];

/** สถานะจบ — ไม่มี transition ออก */
export const WORK_ORDER_FINAL: readonly WorkOrderStatus[] = ['CLOSED', 'REJECTED', 'CANCELLED'];

/** event ที่ต้องมีเหตุผล (CLAUDE.md "ทุกการยกเลิก/override/อนุมัติ ต้องมีเหตุผล") + ความยาวขั้นต่ำ */
export const WORK_ORDER_REASON_MIN: Partial<Record<WorkOrderEvent, number>> = {
  // ต้นแบบ vWap: "กรอกเหตุผลอย่างน้อย 5 ตัวอักษร"
  approve: 5,
  // spec/06 FLT-E cancelReason ≥ 10 — ไม่อนุมัติ/ส่งกลับซ่อมต่อใช้เกณฑ์เดียวกัน
  reject: 10,
  cancel: 10,
  rework: 10,
};

/** event ไหนใช้สิทธิ์อนุมัติ (`work-orders:approve`) — นอกนั้น `work-orders:write` */
export const WORK_ORDER_APPROVER_EVENTS: readonly WorkOrderEvent[] = ['approve', 'reject'];

/** event ที่ทำได้จากสถานะนี้ (เรียงตามลำดับปุ่มในหน้า) */
export function workOrderActions(status: WorkOrderStatus): WorkOrderEvent[] {
  const row = WORK_ORDER_TRANSITIONS[status];
  return row ? WORK_ORDER_EVENTS.filter((e) => row[e] !== undefined) : [];
}

/**
 * รถเป็น `MAINTENANCE` เมื่อใบเข้า IN_PROGRESS และคืนค่าเดิมเมื่อปิดงาน (CLOSED) — docs/01 §3.8 + docs/04 B2 ส่วน 4
 * (ตาราง §4.6 เขียน "DONE → คืนค่าเดิม" — docs ขัดกันเอง [OPEN — PO spec/12 §3])
 * → `hold` = ใบนี้ยังทำให้รถอยู่ในซ่อม (เข้าอู่แล้ว ยังไม่ปิด: IN_PROGRESS / DONE) · คืนสถานะเมื่อไม่มีใบอื่นของรถคันเดียวกันที่ยัง hold
 * (spec/06 FLT-086) · ระหว่าง hold เปลี่ยนรถเป็น "พร้อมใช้" ด้วยมือไม่ได้
 */
export function workOrderHoldsVehicle(status: WorkOrderStatus): boolean {
  return status === 'IN_PROGRESS' || status === 'DONE';
}

/** สถานะที่ทำให้รถอยู่ในซ่อม (ใช้กรองในฐานข้อมูล) */
export const WORK_ORDER_HOLDING_STATUSES: readonly WorkOrderStatus[] =
  WORK_ORDER_STATUSES.filter(workOrderHoldsVehicle);
