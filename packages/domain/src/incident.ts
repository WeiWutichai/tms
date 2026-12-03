import type { TransitionTable } from './state-machine';

/**
 * อุบัติเหตุ / เคลมประกัน (P2D-ST5-T02) — docs/01 §3.8 `incident` (ส่วนที่แอปคนขับต้องใช้ · plan/14 DR-23)
 *
 * docs กำหนดแค่ค่า enum (ไม่มีแผนภาพ state machine) → เส้นทางเติมช่องว่างจาก spec/06 FLT-K ข้อ 6 + ต้นแบบ TMS v4 `acc`
 * [DECISION — lead 30 พ.ย. 2569, ย้อนได้ spec/12 §3]:
 * - สถานะเคส `status`: OPEN (แจ้งเหตุ) → CLAIMING (ยื่นเคลมแล้ว) → CLOSED · OPEN → CLOSED (ไม่ยื่นเคลม) · CLOSED = จบ (แก้ไม่ได้)
 * - สถานะเคลม `claim_status` (เคลมเดียวต่อเคสตาม docs): NONE → FILED → (UNDER_REVIEW) → APPROVED → PAID · FILED/UNDER_REVIEW → REJECTED
 * - ปิดเคสได้เมื่อเคลมไม่ค้าง (NONE / PAID / REJECTED) + ระบุฝ่ายผิดแล้ว + ใบสั่งซ่อมที่ผูกจบแล้ว (spec/06 FLT-206)
 *
 * ฟังก์ชันล้วน ใช้ได้ทั้ง API และเว็บ
 */

export const INCIDENT_STATUSES = ['OPEN', 'CLAIMING', 'CLOSED'] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];

export const INCIDENT_EVENTS = ['file_claim', 'close'] as const;
export type IncidentEvent = (typeof INCIDENT_EVENTS)[number];

export const INCIDENT_TRANSITIONS: TransitionTable<IncidentStatus, IncidentEvent> = {
  OPEN: { file_claim: 'CLAIMING', close: 'CLOSED' },
  CLAIMING: { close: 'CLOSED' },
};

/** docs/01 §3.8 `claim_status` */
export const CLAIM_STATUSES = [
  'NONE',
  'FILED',
  'UNDER_REVIEW',
  'APPROVED',
  'PAID',
  'REJECTED',
] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

export const CLAIM_EVENTS = ['file', 'review', 'approve', 'reject', 'pay'] as const;
export type ClaimEvent = (typeof CLAIM_EVENTS)[number];

export const CLAIM_TRANSITIONS: TransitionTable<ClaimStatus, ClaimEvent> = {
  NONE: { file: 'FILED' },
  FILED: { review: 'UNDER_REVIEW', approve: 'APPROVED', reject: 'REJECTED' },
  UNDER_REVIEW: { approve: 'APPROVED', reject: 'REJECTED' },
  APPROVED: { pay: 'PAID' },
};

/** เคลมจบแล้ว (ไม่ขวางการปิดเคส) */
export const CLAIM_SETTLED: readonly ClaimStatus[] = ['NONE', 'PAID', 'REJECTED'];

/** docs/01 §3.8 `incident_type` */
export const INCIDENT_TYPES = ['COLLISION', 'THEFT', 'CARGO_DAMAGE', 'BREAKDOWN', 'OTHER'] as const;
export type IncidentType = (typeof INCIDENT_TYPES)[number];

/** ความรุนแรง (ต้นแบบ `sev` · spec/06 `injuries` — docs ไม่มี: เติมช่องว่าง) */
export const INCIDENT_SEVERITIES = ['MINOR', 'MODERATE', 'SEVERE', 'INJURY'] as const;
export type IncidentSeverity = (typeof INCIDENT_SEVERITIES)[number];

/** docs/01 §3.8 `at_fault` */
export const INCIDENT_FAULTS = ['US', 'THIRD_PARTY', 'SHARED', 'UNKNOWN'] as const;
export type IncidentFault = (typeof INCIDENT_FAULTS)[number];

/**
 * ที่มาของเคส — docs/01 §3.9 "เพิ่ม `source` enum ค่า `DRIVER_APP` / `DVIR` ใน … incident" + ต้นแบบ (สร้างเอง / ใบสั่งซ่อม)
 * GPS (สัญญาณเหตุ) ยังไม่มี — ไม่มีผู้ให้บริการ GPS (spec/06 FLT-200 ข้อ 4 = P1)
 */
export const INCIDENT_SOURCES = ['WEB', 'DRIVER_APP', 'WORK_ORDER', 'DVIR'] as const;
export type IncidentSource = (typeof INCIDENT_SOURCES)[number];

/** ประเภทเคลม (ต้นแบบ ประกันเรา / ประกันคู่กรณี / ประกันสินค้า · spec/06 claimType) */
export const CLAIM_TYPES = ['OWN_POLICY', 'THIRD_PARTY', 'CARGO'] as const;
export type ClaimType = (typeof CLAIM_TYPES)[number];

/**
 * ขั้นของเคสที่แสดง (แท็บ/ป้ายของต้นแบบ: แจ้งเหตุ · ยื่นเคลม · ประกันอนุมัติ · ซ่อม · ปิด = spec/06 FLT-K ข้อ 6)
 * คำนวณจาก `status` + `claim_status` + ใบสั่งซ่อมที่ผูกและกำลังซ่อม — ไม่ได้เก็บ (docs มีแค่ OPEN/CLAIMING/CLOSED)
 */
export const INCIDENT_STAGES = [
  'REPORTED',
  'CLAIM_FILED',
  'INSURER_APPROVED',
  'REPAIRING',
  'CLOSED',
] as const;
export type IncidentStage = (typeof INCIDENT_STAGES)[number];

/** ใบสั่งซ่อมที่ทำให้เคสอยู่ขั้น "ซ่อม" (spec/06 FLT-K "WO ที่ผูกเป็น in_progress" — รวมซ่อมเสร็จรอปิดงาน) */
export const INCIDENT_REPAIR_WO_STATUSES = ['IN_PROGRESS', 'DONE'] as const;
/** ใบสั่งซ่อมที่จบแล้ว (ไม่ขวางการปิดเคส) */
export const INCIDENT_WO_FINAL = ['CLOSED', 'REJECTED', 'CANCELLED'] as const;

export function incidentStage(
  status: IncidentStatus,
  claim: ClaimStatus,
  repairing: boolean,
): IncidentStage {
  if (status === 'CLOSED') return 'CLOSED';
  if (repairing) return 'REPAIRING';
  if (claim === 'APPROVED' || claim === 'PAID') return 'INSURER_APPROVED';
  if (claim === 'NONE') return 'REPORTED';
  return 'CLAIM_FILED';
}

export const INCIDENT_ACTIONS = [
  'file_claim',
  'claim_review',
  'claim_approve',
  'claim_reject',
  'claim_pay',
  'summarize',
  'close',
] as const;
export type IncidentAction = (typeof INCIDENT_ACTIONS)[number];

/** การกระทำที่สถานะนี้ทำได้ (สิทธิ์ของผู้เรียกตรวจแยก) · `close` ไม่ตรวจฝ่ายผิด/ใบสั่งซ่อม (ตรวจตอนปิด) */
export function incidentActions(status: IncidentStatus, claim: ClaimStatus): IncidentAction[] {
  if (status === 'CLOSED') return [];
  const out: IncidentAction[] = [];
  if (status === 'OPEN' && claim === 'NONE') out.push('file_claim');
  const row = CLAIM_TRANSITIONS[claim];
  if (row?.review) out.push('claim_review');
  if (row?.approve) out.push('claim_approve');
  if (row?.reject) out.push('claim_reject');
  if (row?.pay) out.push('claim_pay');
  out.push('summarize');
  if (CLAIM_SETTLED.includes(claim)) out.push('close');
  return out;
}

/** ข้อความเหตุผลขั้นต่ำ (ต้นแบบ "ระบุเหตุผลอย่างน้อย 5 ตัวอักษร" ของประกันปฏิเสธ · คำอธิบายเหตุ ≥ 10) */
export const INCIDENT_CLAIM_REJECT_MIN = 5;
export const INCIDENT_DESCRIPTION_MIN = 10;
