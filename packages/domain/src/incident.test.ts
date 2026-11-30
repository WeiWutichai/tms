import { describe, expect, it } from 'vitest';
import { canTransition, InvalidTransitionError, transition } from './state-machine';
import {
  CLAIM_EVENTS,
  CLAIM_STATUSES,
  CLAIM_TRANSITIONS,
  INCIDENT_EVENTS,
  INCIDENT_STATUSES,
  INCIDENT_TRANSITIONS,
  incidentActions,
  incidentStage,
  type ClaimEvent,
  type ClaimStatus,
  type IncidentEvent,
  type IncidentStatus,
} from './incident';

const CASE: [IncidentStatus, IncidentEvent, IncidentStatus][] = [
  ['OPEN', 'file_claim', 'CLAIMING'],
  ['OPEN', 'close', 'CLOSED'],
  ['CLAIMING', 'close', 'CLOSED'],
];
const CLAIM: [ClaimStatus, ClaimEvent, ClaimStatus][] = [
  ['NONE', 'file', 'FILED'],
  ['FILED', 'review', 'UNDER_REVIEW'],
  ['FILED', 'approve', 'APPROVED'],
  ['FILED', 'reject', 'REJECTED'],
  ['UNDER_REVIEW', 'approve', 'APPROVED'],
  ['UNDER_REVIEW', 'reject', 'REJECTED'],
  ['APPROVED', 'pay', 'PAID'],
];

describe('อุบัติเหตุ state machine (docs/01 §3.8 + spec/06 FLT-K)', () => {
  it.each(CASE)('เคส %s --%s--> %s', (from, ev, to) => {
    expect(transition('incident', INCIDENT_TRANSITIONS, from, ev)).toBe(to);
  });
  it('เคส: คู่อื่นทั้งหมดผิด (CLOSED จบ)', () => {
    for (const s of INCIDENT_STATUSES)
      for (const e of INCIDENT_EVENTS) {
        const ok = CASE.some(([f, ev]) => f === s && ev === e);
        expect(canTransition(INCIDENT_TRANSITIONS, s, e)).toBe(ok);
        if (!ok)
          expect(() => transition('incident', INCIDENT_TRANSITIONS, s, e)).toThrow(
            InvalidTransitionError,
          );
      }
  });
  it.each(CLAIM)('เคลม %s --%s--> %s', (from, ev, to) => {
    expect(transition('incident_claim', CLAIM_TRANSITIONS, from, ev)).toBe(to);
  });
  it('เคลม: คู่อื่นทั้งหมดผิด (PAID/REJECTED จบ)', () => {
    for (const s of CLAIM_STATUSES)
      for (const e of CLAIM_EVENTS)
        expect(canTransition(CLAIM_TRANSITIONS, s, e)).toBe(
          CLAIM.some(([f, ev]) => f === s && ev === e),
        );
  });
  it('ขั้นที่แสดง (ต้นแบบ แจ้งเหตุ · ยื่นเคลม · ประกันอนุมัติ · ซ่อม · ปิด)', () => {
    expect(incidentStage('OPEN', 'NONE', false)).toBe('REPORTED');
    expect(incidentStage('CLAIMING', 'FILED', false)).toBe('CLAIM_FILED');
    expect(incidentStage('CLAIMING', 'UNDER_REVIEW', false)).toBe('CLAIM_FILED');
    expect(incidentStage('CLAIMING', 'REJECTED', false)).toBe('CLAIM_FILED');
    expect(incidentStage('CLAIMING', 'APPROVED', false)).toBe('INSURER_APPROVED');
    expect(incidentStage('CLAIMING', 'PAID', false)).toBe('INSURER_APPROVED');
    expect(incidentStage('CLAIMING', 'APPROVED', true)).toBe('REPAIRING');
    expect(incidentStage('OPEN', 'NONE', true)).toBe('REPAIRING');
    expect(incidentStage('CLOSED', 'PAID', true)).toBe('CLOSED');
  });
  it('ปุ่มตามสถานะ — ปิดเคสได้เมื่อเคลมไม่ค้าง', () => {
    expect(incidentActions('OPEN', 'NONE')).toEqual(['file_claim', 'summarize', 'close']);
    expect(incidentActions('CLAIMING', 'FILED')).toEqual([
      'claim_review',
      'claim_approve',
      'claim_reject',
      'summarize',
    ]);
    expect(incidentActions('CLAIMING', 'APPROVED')).toEqual(['claim_pay', 'summarize']);
    expect(incidentActions('CLAIMING', 'PAID')).toEqual(['summarize', 'close']);
    expect(incidentActions('CLAIMING', 'REJECTED')).toEqual(['summarize', 'close']);
    expect(incidentActions('CLOSED', 'PAID')).toEqual([]);
  });
});
