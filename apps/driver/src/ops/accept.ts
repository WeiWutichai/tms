import type { DriverToday, DriverTodayTrip } from '../api/types';
import type { OutboxItem } from '../offline/sync';
import { responsesOf } from './outbox';

/**
 * M11 รับ/ปฏิเสธงาน (P2D-ST6-T03 · DR-03): ค่าตั้ง `driverApp.requireAcceptance` (ค่าเริ่ม false = ไม่มีจอนี้ ไม่มีผลข้างเคียง)
 * เที่ยวที่รอตอบ = server บอก `acceptance.required` + `status = PENDING` และเครื่องยังไม่ได้ตอบ
 * ตอบในเครื่องแล้ว (ยังไม่ส่ง) ถือตามที่ตอบทันที: รับ = เป็นงานปกติ · ปฏิเสธ = ไม่แสดง
 */
export type OfferState = 'none' | 'offer' | 'accepted' | 'rejected';

export function offerState(
  data: DriverToday | null,
  trip: DriverTodayTrip,
  items: readonly OutboxItem[],
): OfferState {
  const a = trip.acceptance;
  const on = data?.appSettings?.requireAcceptance === true;
  if (!on || !a?.required) return 'none';
  const local = responsesOf(items)
    .filter((x) => x.body.tripId === trip.id)
    .sort((x, y) => x.body.occurredAt.localeCompare(y.body.occurredAt));
  const last = local[local.length - 1];
  if (last) return last.body.response === 'ACCEPT' ? 'accepted' : 'rejected';
  if (a.status === 'ACCEPTED') return 'accepted';
  if (a.status === 'REJECTED') return 'rejected';
  return 'offer';
}

/** แยกเที่ยว: รอตอบ (การ์ด "งานใหม่รอตอบรับ") / ซ่อน (ปฏิเสธแล้ว) */
export function splitOffers(
  data: DriverToday | null,
  items: readonly OutboxItem[],
): { offers: Set<string>; hidden: Set<string> } {
  const offers = new Set<string>();
  const hidden = new Set<string>();
  for (const t of data?.trips ?? []) {
    const st = offerState(data, t, items);
    if (st === 'offer') offers.add(t.id);
    else if (st === 'rejected') hidden.add(t.id);
  }
  return { offers, hidden };
}
