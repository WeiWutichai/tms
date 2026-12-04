import type { DriverToday } from '../api/types';
import { deriveTrip, type LocalEvent } from '../jobs/derive';
import type { ActiveTrip } from './tracker';

/**
 * เที่ยวที่ต้องส่งตำแหน่ง (DRV-242 "ตั้งแต่ trip in_progress จนเที่ยวสุดท้ายปิด") จากข้อมูลของ M2/M3
 * = เที่ยวที่กำลังทำ (`active`): server บอก IN_PROGRESS หรือเครื่องนี้กด "เริ่มงาน" แล้ว (event ยังรอส่ง — offline-first)
 * จบทุกจุดในเครื่อง / server ปิด / ยกเลิก = ไม่ใช่ · หลายเที่ยวพร้อมกัน: เที่ยวที่ server บอก IN_PROGRESS ก่อน แล้วตามเวลานัด
 */
export function activeTrip(
  data: DriverToday | null,
  events: readonly LocalEvent[],
): ActiveTrip | null {
  if (!data) return null;
  const live = data.trips
    .map((t) => deriveTrip(t, events))
    .filter((v) => v.phase === 'active')
    .sort(
      (a, b) =>
        Number(b.trip.status === 'IN_PROGRESS') - Number(a.trip.status === 'IN_PROGRESS') ||
        (a.trip.plannedStartAt ?? '').localeCompare(b.trip.plannedStartAt ?? ''),
    );
  const v = live[0];
  if (!v) return null;
  const site = v.cur >= 0 ? v.stops[v.cur]?.stop.site : undefined;
  return {
    tripId: v.trip.id,
    nextStop:
      site && site.lat !== null && site.lng !== null ? { lat: site.lat, lng: site.lng } : null,
    serverInProgress: v.trip.status === 'IN_PROGRESS',
    asOf: Number.isFinite(Date.parse(data.serverTime)) ? Date.parse(data.serverTime) : null,
  };
}

/** เปลี่ยนเมื่อเที่ยว / จุดถัดไป / ข้อมูล /today ชุดใหม่ (ปลดเที่ยวที่ server เคยปฏิเสธ) */
export const tripKey = (t: ActiveTrip | null) =>
  t
    ? `${t.tripId}|${t.nextStop?.lat ?? ''}|${t.nextStop?.lng ?? ''}|${t.serverInProgress ? 1 : 0}|${t.asOf ?? ''}`
    : '';
