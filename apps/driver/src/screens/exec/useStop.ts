import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useMemo, useRef, useState } from 'react';
import { sayRecordError } from '../../offline/recordError';
import { useT } from '../../i18n';
import { useJobs } from '../../jobs/context';
import { deriveTrip } from '../../jobs/derive';
import type { RootStackParamList } from '../../navigation/types';
import { useApp } from '../../session/context';

export type Nav = NativeStackNavigationProp<RootStackParamList>;

/**
 * ข้อมูลร่วมของจองานหน้างาน: เที่ยว + จุด (จาก /today + event ในเครื่อง) · ไอคอน sync บนแถบหัว · ตัวล็อกกดซ้ำระหว่างบันทึก
 * บันทึกไม่ได้ (ไม่มีคิว / ฐานล้ม) → toast "บันทึกในเครื่องนี้ไม่ได้ ติดต่อฝ่ายจัดรถ" (ข้อความเดียวกับ M3)
 */
export function useStop(
  tripId: string,
  stopId: string | null,
  say: (m: string, sub?: string) => void,
) {
  const { t } = useT();
  const { app } = useApp();
  const { store, jobs } = useJobs();
  const nav = useNavigation<Nav>();
  const trip = jobs.data?.trips.find((x) => x.id === tripId) ?? null;
  const v = useMemo(() => (trip ? deriveTrip(trip, jobs.events) : null), [trip, jobs.events]);
  const st = v && stopId ? (v.stops.find((x) => x.stop.id === stopId) ?? null) : null;
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const sync = {
    pending: jobs.pending,
    online: jobs.online,
    onPress: () => nav.navigate('Queue'),
  } as const;
  /** บันทึกครั้งเดียว (กดซ้ำระหว่างบันทึกไม่มีผล) · true = สำเร็จ */
  async function save(f: () => Promise<void>): Promise<boolean> {
    if (lock.current) return false;
    lock.current = true;
    setBusy(true);
    try {
      await f();
      return true;
    } catch (e) {
      app.onError(e);
      sayRecordError(say, t, e);
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return { app, store, jobs, nav, trip, v, st, sync, busy, save };
}

/** ข้อความ toast หลังบันทึก (ต้นแบบ act()): ออฟไลน์ = + "บันทึกแล้ว จะส่งเมื่อมีสัญญาณ" */
export const noticeOf = (online: boolean, msg: string, offlineSub: string) =>
  online ? { msg } : { msg, sub: offlineSub };
