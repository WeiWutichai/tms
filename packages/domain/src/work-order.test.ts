import { describe, expect, it } from 'vitest';
import { canTransition, InvalidTransitionError, transition } from './state-machine';
import {
  WORK_ORDER_EVENTS,
  WORK_ORDER_FINAL,
  WORK_ORDER_STATUSES,
  WORK_ORDER_TRANSITIONS,
  workOrderActions,
  workOrderHoldsVehicle,
  type WorkOrderEvent,
  type WorkOrderStatus,
} from './work-order';

/** docs/01 §4.6 — ทุกเส้นที่อนุญาต */
const ALLOWED: [WorkOrderStatus, WorkOrderEvent, WorkOrderStatus][] = [
  ['REPORTED', 'approve', 'APPROVED'],
  ['REPORTED', 'reject', 'REJECTED'],
  ['REPORTED', 'cancel', 'CANCELLED'],
  ['APPROVED', 'start', 'IN_PROGRESS'],
  ['APPROVED', 'cancel', 'CANCELLED'],
  ['IN_PROGRESS', 'complete', 'DONE'],
  ['DONE', 'rework', 'IN_PROGRESS'],
  ['DONE', 'close', 'CLOSED'],
];

describe('ใบสั่งซ่อม state machine (docs/01 §4.6)', () => {
  it.each(ALLOWED)('%s --%s--> %s', (from, ev, to) => {
    expect(transition('work_order', WORK_ORDER_TRANSITIONS, from, ev)).toBe(to);
  });

  it('คู่ (สถานะ, event) อื่นทั้งหมดผิด → InvalidTransitionError', () => {
    let n = 0;
    for (const s of WORK_ORDER_STATUSES)
      for (const e of WORK_ORDER_EVENTS) {
        if (ALLOWED.some(([f, ev]) => f === s && ev === e)) continue;
        expect(canTransition(WORK_ORDER_TRANSITIONS, s, e)).toBe(false);
        expect(() => transition('work_order', WORK_ORDER_TRANSITIONS, s, e)).toThrow(
          InvalidTransitionError,
        );
        n++;
      }
    expect(n).toBe(WORK_ORDER_STATUSES.length * WORK_ORDER_EVENTS.length - ALLOWED.length);
  });

  it('สถานะจบไม่มีทางออก (ปิดแล้วเปิดใหม่ไม่ได้ — plan/00a §2.4.7)', () => {
    for (const s of WORK_ORDER_FINAL) expect(workOrderActions(s)).toEqual([]);
  });

  it('ปุ่มตามสถานะ', () => {
    expect(workOrderActions('REPORTED')).toEqual(['approve', 'reject', 'cancel']);
    expect(workOrderActions('APPROVED')).toEqual(['start', 'cancel']);
    expect(workOrderActions('IN_PROGRESS')).toEqual(['complete']);
    expect(workOrderActions('DONE')).toEqual(['rework', 'close']);
  });

  it('รถอยู่ในซ่อมตั้งแต่เข้าอู่จนปิดงาน (IN_PROGRESS, DONE)', () => {
    expect(WORK_ORDER_STATUSES.filter(workOrderHoldsVehicle)).toEqual(['IN_PROGRESS', 'DONE']);
  });
});
