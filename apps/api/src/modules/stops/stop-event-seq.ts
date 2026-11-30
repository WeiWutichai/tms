import type { StopEvent, StopEventResolution } from '@prisma/client';
import {
  STOP_EVENT_TYPES,
  type StopEventDecision,
  type StopEventLateReason,
  type StopEventType,
  type StopOutcome,
  type StopSeqEvent,
  type StopSeqResolution,
} from '@tms/domain';

/**
 * P2D-ST2-T03: where ของ event ที่อยู่ในลำดับสถานะของจุด — ตัด `DELAY` / `NOTE` (ข้อมูลประกอบจากแอปคนขับ ไม่ขับสถานะ)
 * ทุก query ที่ส่งแถวเข้า `effectiveStopSequence` ต้องใช้
 */
export const SEQ_EVENT_TYPES = { in: [...STOP_EVENT_TYPES] };

export type StopEventWithResolution = StopEvent & { resolutions: StopEventResolution[] };

/** แถว → อินพุตของ domain `effectiveStopSequence` (การตัดสินทุกแถว — domain เลือกตัวที่ธงตรง) */
export function toSeqEvent<E extends StopEventWithResolution>(
  e: E,
): E & StopSeqEvent<StopEventResolution & StopSeqResolution> {
  return {
    ...e,
    type: e.type as StopEventType, // ผู้เรียกกรองด้วย SEQ_EVENT_TYPES แล้ว
    outcome: e.outcome as StopOutcome | null,
    lateReason: e.lateReason as StopEventLateReason | null,
    resolutions: e.resolutions.map((r) => ({
      ...r,
      decision: r.decision as StopEventDecision,
      at: r.createdAt,
    })),
  };
}
