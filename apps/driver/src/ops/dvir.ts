import { useEffect, useState } from 'react';
import type { DriverApi } from '../api/client';
import { NetworkError } from '../api/errors';
import type {
  DriverDvirOverrideItem,
  DriverDvirTemplate,
  DriverToday,
  DriverTodayVehicle,
} from '../api/types';
import { homeTrips, type LocalEvent } from '../jobs/derive';
import { getMeta, setMeta, type SqlDb } from '../offline/db';
import type { OutboxItem } from '../offline/sync';
import { useApp } from '../session/context';
import { bangkokDay, dvirsOf, live } from './outbox';

/**
 * ตรวจรถก่อนออก (M7 — P2D-ST7-T02): สถานะของวันนี้ = ผลจาก server (`/today.dvir`) + ใบในเครื่องที่ยังไม่ส่ง/เพิ่งส่ง
 * ตรวจเช้าแล้ว เที่ยวบ่ายไม่ต้องตรวจซ้ำ (ใบ PRE_TRIP ของรถคันเดียวกันในวันเดียวกัน — plan/14 เกณฑ์)
 */
export interface DvirToday {
  /** บริษัทบังคับตรวจ (`dvir.required`) */
  required: boolean;
  vehicleId: string | null;
  done: boolean;
  /** เวลาตรวจ (ISO) */
  doneAt: string | null;
  /** clientEventId ของใบล่าสุดวันนี้ (ใช้ผูก "ออกรถทั้งที่ไม่ผ่าน") */
  clientEventId: string | null;
  /** ข้อวิกฤตไม่ผ่าน (ชื่อข้อ — ว่าง = ไม่มี / ไม่รู้ชื่อ) */
  critical: boolean;
  criticalNames: string[];
  overridden: boolean;
  workOrderNo: string | null;
}

/** ก่อนเริ่มงาน: ตรวจรถก่อน / ข้อวิกฤตไม่ผ่าน (ต้องระบุเหตุผลก่อนออกรถ — DR-04) / ผ่าน */
export type DvirGate = 'ok' | 'check' | 'override';

const TEMPLATE_KEY = (vehicleId: string) => `ops.dvirTemplate.${vehicleId}`;
export const CRIT_KEY = 'ops.dvirCritical';

export function dvirToday(
  data: DriverToday | null,
  items: readonly OutboxItem[],
  crit: Record<string, string[]>,
  vehicleId: string | null,
): DvirToday {
  const d = data?.dvir;
  const vid = vehicleId ?? d?.vehicleId ?? null;
  const day = data?.today ?? null;
  const mine = dvirsOf(items)
    .filter(live)
    .filter(
      (x) => x.body.vehicleId === vid && day !== null && bangkokDay(x.body.inspectedAt) === day,
    )
    .sort((a, b) => a.body.inspectedAt.localeCompare(b.body.inspectedAt));
  const local = mine[mine.length - 1];
  const overrides = items
    .filter((x) => x.kind === 'dvirOverride' && live(x))
    .map((x) => (x.body as DriverDvirOverrideItem).dvirClientEventId);
  const server = d && d.vehicleId === vid ? d.last : null;
  const useLocal = !!local && (!server || local.body.inspectedAt >= server.inspectedAt);
  if (useLocal) {
    const names = crit[local.clientEventId] ?? [];
    const res = local.extra?.dvir;
    const critical = res ? res.criticalDefectCount > 0 : names.length > 0;
    return {
      required: d?.required ?? false,
      vehicleId: vid,
      done: true,
      doneAt: local.body.inspectedAt,
      clientEventId: local.clientEventId,
      critical,
      criticalNames: names,
      overridden:
        overrides.includes(local.clientEventId) ||
        (server?.clientEventId === local.clientEventId && server.overridden),
      workOrderNo: res?.workOrderNo ?? null,
    };
  }
  return {
    required: d?.required ?? false,
    vehicleId: vid,
    done: !!d && d.vehicleId === vid && d.doneToday,
    doneAt: server?.inspectedAt ?? null,
    clientEventId: server?.clientEventId ?? null,
    critical: !!server && server.criticalDefectCount > 0,
    criticalNames: [],
    overridden:
      !!server &&
      (server.overridden ||
        (server.clientEventId !== null && overrides.includes(server.clientEventId))),
    workOrderNo: server?.workOrderNo ?? null,
  };
}

export function dvirGate(s: DvirToday): DvirGate {
  if (s.done && s.critical && !s.overridden) return 'override';
  if (s.required && !s.done) return 'check';
  return 'ok';
}

/** ชื่อข้อวิกฤตที่ไม่ผ่านของใบในเครื่อง (เก็บตอนบันทึก — server ยังไม่ตอบผล) */
export function useDvirCritical(): [Record<string, string[]>, () => void] {
  const { app } = useApp();
  const db = app.workspace()?.db ?? null;
  const engine = app.engine();
  const [crit, setCrit] = useState<Record<string, string[]>>({});
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!db) return;
    let live = true;
    const load = () =>
      void getMeta(db, CRIT_KEY)
        .then((v) => live && setCrit(v ? (JSON.parse(v) as Record<string, string[]>) : {}))
        .catch(() => undefined);
    load();
    const off = engine?.onChange(load);
    return () => {
      live = false;
      off?.();
    };
  }, [db, engine, tick]);
  return [crit, () => setTick((x) => x + 1)];
}

export async function saveCritical(db: SqlDb | null, id: string, names: string[]): Promise<void> {
  if (!db || !names.length) return;
  const cur = await getMeta(db, CRIT_KEY);
  const m = cur ? (JSON.parse(cur) as Record<string, string[]>) : {};
  m[id] = names;
  await setMeta(db, CRIT_KEY, JSON.stringify(m));
}

/**
 * checklist ของรถ: ดึงจาก server แล้วเก็บในเครื่อง (ตรวจรถตอนออฟไลน์ได้ด้วยชุดที่เคยดึง) · ออฟไลน์และไม่เคยดึง = null
 */
export async function loadTemplate(
  api: Pick<DriverApi, 'dvirTemplate'>,
  db: SqlDb | null,
  vehicleId: string | null,
): Promise<{ template: DriverDvirTemplate | null; offline: boolean }> {
  try {
    const t = await api.dvirTemplate(vehicleId);
    if (db) await setMeta(db, TEMPLATE_KEY(t.vehicleId), JSON.stringify(t)).catch(() => undefined);
    return { template: t, offline: false };
  } catch (e) {
    if (!(e instanceof NetworkError) || !db || !vehicleId) throw e;
    const v = await getMeta(db, TEMPLATE_KEY(vehicleId));
    return { template: v ? (JSON.parse(v) as DriverDvirTemplate) : null, offline: true };
  }
}

/** รถวันนี้ (เหมือน M2): รถของงานแรกที่ยังทำอยู่ (คนขับหลัก) — ไม่มี = รถประจำ */
export function dayVehicle(
  data: DriverToday | null,
  events: readonly LocalEvent[],
): DriverTodayVehicle | null {
  if (!data) return null;
  const v = homeTrips(data, events, new Set()).find(
    (x) =>
      x.trip.vehicle && x.trip.role === 'PRIMARY' && x.phase !== 'cancelled' && x.phase !== 'done',
  );
  return v?.trip.vehicle ?? data.defaultVehicle;
}
