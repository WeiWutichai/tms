import { useRef, useState } from 'react';
import { OfflineDisabledError } from '../../offline/sync';
import { sayRecordError } from '../../offline/recordError';
import { useT } from '../../i18n';
import { useJobs } from '../../jobs/context';
import { deriveTrip, type StopPhase, type StopView, type TripView } from '../../jobs/derive';
import { checkGeofence, type GeofenceCheck } from '../../jobs/geo';
import type { Gps } from '../../offline/sync';
import { useApp } from '../../session/context';
import { nowHhmm } from './format';
import type { Reason } from './ReasonSheet';

/** งานเปลี่ยนไปแล้วตอนกด (ยกเลิก/จบ/ขั้นไม่ตรง) — ไม่บันทึก ไม่แจ้ง error */
class Stale extends Error {}

/** ข้อความ toast ของการกระทำ (ส่งต่อให้จอถัดไปได้) */
export type Notice = { msg: string; sub?: string; refused?: boolean };

/** ถึงจุดนอกรัศมี / ไม่มีพิกัด → แผ่นเหตุผล (เตือนไม่บล็อก) */
export type GeoAsk = {
  v: TripView;
  check: Extract<GeofenceCheck, { kind: 'outside' | 'noGps' }>;
  gps: Gps | null;
};

/**
 * การกระทำหน้างานของ M2/M3 — ทุกอย่างบันทึกลง outbox ก่อน (ทำงานออฟไลน์ — docs/04 E2.2) แล้วแจ้งแบบ act() ของต้นแบบ:
 * ออนไลน์ = toast ข้อความ · ออฟไลน์ = toast + "บันทึกแล้ว จะส่งเมื่อมีสัญญาณ"
 */
export function useJobActions(say: (m: string, sub?: string) => void) {
  const { t } = useT();
  const { app } = useApp();
  const { store } = useJobs();
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [geo, setGeo] = useState<GeoAsk | null>(null);

  const notice = (online: boolean, msg: string): Notice =>
    online ? { msg } : { msg, sub: t('sync.savedOffline') };
  const done = (online: boolean, msg: string) => {
    const n = notice(online, msg);
    say(n.msg, n.sub);
  };

  /** true = บันทึกสำเร็จ */
  async function guard(f: () => Promise<void>): Promise<boolean> {
    if (lock.current) return false; // กดซ้ำระหว่างบันทึก
    lock.current = true;
    setBusy(true);
    try {
      await f();
      return true;
    } catch (e) {
      if (e instanceof Stale) return false; // งานเปลี่ยนไปแล้ว — จอแสดงสถานะใหม่เอง
      app.onError(e);
      sayRecordError(say, t, e);
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  /**
   * งานล่าสุดจาก store ตอนกด (ไม่ใช่ snapshot ตอน render) — ฝ่ายจัดรถยกเลิก/งานจบ/จุดปัจจุบันเปลี่ยน/ขั้นไม่ตรง = null (ไม่บันทึก)
   * กันบันทึก event ของงานที่ยกเลิกระหว่างแผ่นเหตุผลเปิดค้าง และกดซ้ำหลังขั้นเปลี่ยนแล้ว (review P2D-ST3-T03)
   */
  function fresh(v: TripView, expect: readonly StopPhase[]): { v: TripView; st: StopView } | null {
    const snap = store.get();
    const trip = snap.data?.trips.find((x) => x.id === v.trip.id);
    if (!trip) return null;
    const nv = deriveTrip(trip, snap.events);
    if (nv.phase !== 'active' && nv.phase !== 'waitStart') return null;
    const st = nv.stops[nv.cur];
    const was = v.stops[v.cur];
    if (!st || !was || st.stop.id !== was.stop.id || !expect.includes(st.phase)) return null;
    return { v: nv, st };
  }

  /**
   * DEPART ออกเดินทางไปจุดปัจจุบัน — "เริ่มงาน" = DEPART ของจุดแรก (ต้นแบบ start(): จุดแรก "กำลังไป")
   * บันทึกทันที: พิกัดแบบเร็ว (ล่าสุดของเครื่อง / รอไม่เกิน 1.5 วิ — ไม่มี = null) · `quiet` = คืนข้อความให้จอถัดไปแสดง (M2 → M3)
   * เริ่มเที่ยวตอนไม่มีเน็ตแต่บริษัทปิด `offlineEnabled` → ไม่บันทึก คืน `refused` + เหตุผล
   */
  async function depart(v: TripView, start: boolean, quiet = false): Promise<Notice | null> {
    let out: Notice | null = null;
    await guard(async () => {
      const f = fresh(v, ['waiting']);
      if (!f) throw new Stale();
      const gps = await store.quickPosition();
      const r = await store
        .record({
          tripId: f.v.trip.id,
          tripStopId: f.st.stop.id,
          type: 'DEPART',
          gps,
          startsWork: f.v.phase === 'waitStart',
        })
        .catch((e: unknown) => {
          if (e instanceof OfflineDisabledError)
            out = {
              msg: t('sync.offlineDisabled'),
              sub: t('sync.offlineDisabledSub'),
              refused: true,
            };
          throw e;
        });
      out = notice(
        r.online,
        start ? t('act.start', { no: f.v.no }) : t('act.depart', { place: f.st.stop.site.name }),
      );
      if (!quiet) say(out.msg, out.sub);
    });
    return out;
  }

  async function recordArrive(v: TripView, gps: Gps | null, reason: Reason | null, note: string) {
    const f = fresh(v, ['enRoute']);
    if (!f) throw new Stale();
    const r = await store.record({
      tripId: f.v.trip.id,
      tripStopId: f.st.stop.id,
      type: 'ARRIVE',
      gps,
      ...(reason ? { reasonCodeId: reason.id } : {}),
      ...(note ? { note } : {}),
    });
    const place = f.st.stop.site.name;
    const time = nowHhmm();
    done(
      r.online,
      reason || note
        ? t('act.arriveOut', { place, time, reason: reason?.label ?? note })
        : t('act.arrive', { place, time }),
    );
  }

  /**
   * ARRIVE: ในรัศมี / สถานที่ไม่มีพิกัด → บันทึกทันที · นอกรัศมี / ไม่มี GPS → แผ่นเหตุผลก่อน (DRV-110 / DRV-243)
   * บริษัทตั้ง `allowArriveOutsideGeofence = false` → นอกรัศมีบันทึกไม่ได้ (แจ้งเหตุผล) · รัศมีค่าเริ่มจาก `appSettings.geofenceDefaultM`
   */
  const arrive = (v: TripView) =>
    guard(async () => {
      const f = fresh(v, ['enRoute']);
      if (!f) throw new Stale();
      const gps = await store.position();
      const cfg = store.get().data?.appSettings;
      const check = checkGeofence(f.st.stop.site, gps, cfg?.geofenceDefaultM);
      if (check.kind === 'outside' && cfg?.allowArriveOutsideGeofence === false) {
        say(t('job.mustBeInside'));
        return;
      }
      if (check.kind === 'outside' || check.kind === 'noGps') {
        setGeo({ v: f.v, check, gps });
        return;
      }
      await recordArrive(f.v, gps, null, '');
    });

  const confirmGeo = (r: { reason: Reason | null; note: string }) => {
    const g = geo;
    if (!g) return;
    setGeo(null);
    void guard(() => recordArrive(g.v, g.gps, r.reason, r.note));
  };

  return { busy, depart, arrive, geo, closeGeo: () => setGeo(null), confirmGeo };
}
