import { useRef, useState } from 'react';
import { useT } from '../../i18n';
import { useJobs } from '../../jobs/context';
import type { TripView } from '../../jobs/derive';
import { checkGeofence, type GeofenceCheck } from '../../jobs/geo';
import type { Gps } from '../../offline/sync';
import { useApp } from '../../session/context';
import { nowHhmm } from './format';
import type { Reason } from './ReasonSheet';

/** ข้อความ toast ของการกระทำ (ส่งต่อให้จอถัดไปได้) */
export type Notice = { msg: string; sub?: string };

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
      app.onError(e);
      say(t('job.recordFailed'));
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  /**
   * DEPART ออกเดินทางไปจุดปัจจุบัน — "เริ่มงาน" = DEPART ของจุดแรก (ต้นแบบ start(): จุดแรก "กำลังไป")
   * `quiet` = ไม่แสดง toast เอง คืนข้อความให้จอถัดไปแสดง (M2 "เริ่มงาน" แล้วเปิด M3)
   */
  async function depart(v: TripView, start: boolean, quiet = false): Promise<Notice | null> {
    let out: Notice | null = null;
    const ok = await guard(async () => {
      const st = v.stops[v.cur];
      if (!st) return;
      const r = await store.record({ tripId: v.trip.id, tripStopId: st.stop.id, type: 'DEPART' });
      out = notice(
        r.online,
        start ? t('act.start', { no: v.no }) : t('act.depart', { place: st.stop.site.name }),
      );
      if (!quiet) say(out.msg, out.sub);
    });
    return ok ? out : null;
  }

  async function recordArrive(v: TripView, gps: Gps | null, reason: Reason | null, note: string) {
    const st = v.stops[v.cur]!;
    const r = await store.record({
      tripId: v.trip.id,
      tripStopId: st.stop.id,
      type: 'ARRIVE',
      gps,
      ...(reason ? { reasonCodeId: reason.id } : {}),
      ...(note ? { note } : {}),
    });
    const place = st.stop.site.name;
    const time = nowHhmm();
    done(
      r.online,
      reason || note
        ? t('act.arriveOut', { place, time, reason: reason?.label ?? note })
        : t('act.arrive', { place, time }),
    );
  }

  /** ARRIVE: ในรัศมี / สถานที่ไม่มีพิกัด → บันทึกทันที · นอกรัศมี / ไม่มี GPS → แผ่นเหตุผลก่อน (DRV-110 / DRV-243) */
  const arrive = (v: TripView) =>
    guard(async () => {
      const st = v.stops[v.cur];
      if (!st) return;
      const gps = await store.position();
      const check = checkGeofence(st.stop.site, gps);
      if (check.kind === 'outside' || check.kind === 'noGps') {
        setGeo({ v, check, gps });
        return;
      }
      await recordArrive(v, gps, null, '');
    });

  const confirmGeo = (r: { reason: Reason | null; note: string }) => {
    const g = geo;
    if (!g) return;
    setGeo(null);
    void guard(() => recordArrive(g.v, g.gps, r.reason, r.note));
  };

  return { busy, depart, arrive, geo, closeGeo: () => setGeo(null), confirmGeo };
}
