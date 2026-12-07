import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { AppState } from 'react-native';
import { activeTrip, tripKey } from '../gps/active';
import type { GpsTracker } from '../gps/tracker';
import { useApp } from '../session/context';
import { createJobsStore, type JobsSnapshot, type JobsStore } from './store';

/** ดึงงานใหม่ทุก 5 นาที เฉพาะตอนแอปอยู่หน้าจอ (ไม่มี push = poll — docs/04 E2.2) · ตรวจ GPS ทุก 15 วิ (S2) */
export const POLL_TODAY_MS = 5 * 60_000;
export const POLL_GPS_MS = 15_000;

const Ctx = createContext<JobsStore | null>(null);

/**
 * store ของ M2/M3 ต่อ session (tenant + คนขับ) — สร้างใหม่เมื่อ session เปลี่ยน · หยุดเมื่อออกจากจอชุด "ready"
 * ไม่มีงานเบื้องหลัง: AppState ไม่ใช่ active = ไม่ดึง /today และไม่ตรวจ GPS (เครื่องที่ไม่ได้ใช้ไม่นับเป็นคนขับ active — P2D-ST2-T07)
 */
export function JobsProvider({ children }: { children: ReactNode }) {
  const { app, snap } = useApp();
  const key = `${snap.session?.tenantId ?? ''}|${snap.session?.driverId ?? ''}`;
  const store = useMemo(
    () =>
      createJobsStore({
        api: app.api,
        workspace: app.workspace,
        location: app.location,
        noteError: app.noteError,
        onError: app.onError,
        newId: app.newId,
      }),
    [app, key],
  );
  useEffect(() => {
    void store.start();
    let active = AppState.currentState !== 'background' && AppState.currentState !== 'inactive';
    store.setForeground(active);
    const sub = AppState.addEventListener('change', (st) => {
      const was = active;
      active = st === 'active';
      store.setForeground(active);
      if (active && !was) {
        void store.checkGps();
        void store.refresh();
      }
    });
    const gps = setInterval(() => {
      if (active) void store.checkGps();
    }, POLL_GPS_MS);
    const today = setInterval(() => {
      if (active) void store.refresh();
    }, POLL_TODAY_MS);
    return () => {
      sub?.remove?.();
      clearInterval(gps);
      clearInterval(today);
      store.stop();
    };
  }, [store]);
  // ประกาศความเป็นส่วนตัวของบริษัท (DRV-241) → controller ตัดสินว่าต้องรับทราบใหม่ไหม
  useEffect(() => {
    const push = () => app.noteNotice(store.get().data?.privacyNotice);
    push();
    return store.subscribe(push);
  }, [app, store]);
  useGpsTracking(store);
  return <Ctx.Provider value={store}>{children}</Ctx.Provider>;
}

/**
 * P2D-ST6-T04: ป้อนเที่ยวที่กำลังวิ่ง + หน้าจอ/เบื้องหลัง + สถานะ GPS ให้ตัวส่งตำแหน่งของ session (app.gps())
 * อ่าน tracker ใหม่ทุกครั้ง (S5 / login ใหม่เปลี่ยนตัว) · ส่งเฉพาะเมื่อเที่ยว/จุดถัดไปเปลี่ยน
 */
function useGpsTracking(store: JobsStore) {
  const { app } = useApp();
  useEffect(() => {
    let last: { gps: GpsTracker; key: string; gpsStatus: string } | null = null;
    const push = () => {
      const gps = app.gps();
      if (!gps) {
        last = null;
        return;
      }
      const j = store.get();
      const t = activeTrip(j.data, j.events);
      const key = tripKey(t);
      if (last?.gps === gps && last.key === key) {
        if (last.gpsStatus !== j.gps) void gps.recheck(); // เพิ่งให้สิทธิ์ / เปิด GPS
      } else void gps.setTrip(t);
      last = { gps, key, gpsStatus: j.gps };
    };
    push();
    const a = store.subscribe(push);
    const b = app.subscribe(push);
    const sub = AppState.addEventListener('change', (st) => {
      void app.gps()?.setForeground(st === 'active');
    });
    return () => {
      a();
      b();
      sub?.remove?.(); // ออกจากจอชุด ready (ออกจากระบบ / S5) — controller หยุด tracker เอง
    };
  }, [app, store]);
}

export function useJobs(): { store: JobsStore; jobs: JobsSnapshot } {
  const store = useContext(Ctx);
  if (!store) throw new Error('useJobs() must be used inside <JobsProvider>');
  const jobs = useSyncExternalStore(store.subscribe, store.get, store.get);
  return { store, jobs };
}
