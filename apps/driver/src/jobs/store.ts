import type { DriverApi } from '../api/client';
import { ApiProblemError, NetworkError, SessionExpiredError } from '../api/errors';
import type {
  DriverChangeVehicle,
  DriverLocationState,
  DriverToday,
  DriverVehicleChangeResult,
} from '../api/types';
import type { MessageKey } from '../i18n';
import { getMeta, setMeta, type SqlDb } from '../offline/db';
import type { Gps, OdometerInput, StopEventInput, SyncEngine } from '../offline/sync';
import type { TodayCache } from '../offline/todayCache';
import { localEvents, localOdometers, planSignature, type LocalEvent } from './derive';
import type { GpsStatus, LocationGateway } from './location';

/**
 * ข้อมูลของจอ M2/M3 (P2D-ST3-T03) ต่อ session: งานวันนี้จาก cache (ETag — todayCache) + event ในเครื่อง (outbox) + สถานะ GPS
 * แยกจาก React เพื่อ test ได้ · ที่เก็บ/คิวได้จาก `workspace()` ทุกครั้ง (S5 / ออกจากระบบ ปิดฐานกลางทางได้ — ไม่ถือ reference ค้าง)
 *
 * ไม่ดึงเองเบื้องหลัง: ดึงเมื่อเปิดจอ / กลับมาที่แอป / ดึงลงรีเฟรช / เน็ตกลับมา / ทุก 5 นาทีเฉพาะตอนแอปอยู่หน้าจอ (useJobsLifecycle)
 * — เครื่องที่ไม่ได้เปิดแอปจึงไม่เรียก /today (ไม่นับเป็นคนขับ active — P2D-ST2-T07)
 */
export interface Workspace {
  engine: SyncEngine;
  today: TodayCache | null;
  db: SqlDb | null;
}

export interface JobsDeps {
  api: Pick<DriverApi, 'today' | 'changeVehicle'> & Partial<Pick<DriverApi, 'locationState'>>;
  /** คิว/ฐานของคนขับปัจจุบัน — null = ไม่มีคิว (คิวค้างของคนอื่น / เปิดฐานไม่ได้): ดูงานได้ บันทึกไม่ได้ */
  workspace: () => Workspace | null;
  location: LocationGateway;
  /** error ที่ต้องให้ controller จัดการ (SessionExpired → S5) */
  noteError?: (e: unknown) => void;
  onError?: (e: unknown) => void;
  /** UUIDv4 (Idempotency-Key ของการเปลี่ยนรถ) */
  newId?: () => string;
}

/** DEPART: รอพิกัดไม่เกินนี้ (ไม่ได้ = null) — ปุ่มต้องบันทึกทันที (review P2D-ST3-T03) */
export const QUICK_FIX_MS = 1_500;

export interface JobsSnapshot {
  data: DriverToday | null;
  /** อ่าน cache / ดึงครั้งแรกเสร็จแล้ว (ก่อนนี้ = ยังไม่รู้ว่ามีงานไหม — ไม่แสดง S1) */
  loaded: boolean;
  /** อ่านคิวในเครื่องครบแล้ว (ก่อนนี้ยังไม่รู้ว่ามีงานที่เริ่มแล้วแต่ยังไม่ส่งหรือไม่) */
  queueLoaded: boolean;
  refreshing: boolean;
  /** ดึงไม่สำเร็จรอบล่าสุด (ใช้ของเดิม) */
  error: MessageKey | null;
  events: LocalEvent[];
  /** เลขไมล์ปิดเที่ยวในเครื่อง (M16 — P2D-ST4-T05) */
  odometers: { tripId: string; readingKm: number; occurredAt: string }[];
  /** รายการค้างส่ง (ไอคอน sync) */
  pending: number;
  online: boolean;
  /** DRV-074: ส่งข้อมูลไม่ได้เกิน `offlineMaxHours` — ค้างมากี่ชั่วโมง (null = ไม่เตือน) */
  staleHours: number | null;
  gps: GpsStatus;
  ackedCancelled: ReadonlySet<string>;
  changed: ReadonlySet<string>;
}

const ACK_KEY = 'jobs.ackCancelled';
const CHANGED_KEY = 'jobs.changed';

/** คำตอบที่ใช้ได้ (กันคำตอบผิดรูปจาก proxy/server ทำจอล้ม — ใช้ของเดิมแทน) */
function isToday(x: unknown): x is DriverToday {
  const d = x as DriverToday | null;
  return !!d && typeof d === 'object' && Array.isArray(d.trips) && typeof d.today === 'string';
}

function errKey(e: unknown): MessageKey {
  if (e instanceof ApiProblemError || e instanceof NetworkError) return e.messageKey;
  return 'apiErr.generic';
}

export function createJobsStore(deps: JobsDeps) {
  let snap: JobsSnapshot = {
    data: null,
    loaded: false,
    queueLoaded: false,
    refreshing: false,
    error: null,
    events: [],
    odometers: [],
    pending: 0,
    online: true,
    staleHours: null,
    gps: 'on',
    ackedCancelled: new Set(),
    changed: new Set(),
  };
  const listeners = new Set<() => void>();
  const set = (p: Partial<JobsSnapshot>) => {
    snap = { ...snap, ...p };
    for (const l of listeners) l();
  };
  let refreshing: Promise<void> | null = null;
  let unsubEngine: (() => void) | null = null;
  let boundEngine: SyncEngine | null = null;
  let stopped = false;
  /** แอปอยู่หน้าจอ (JobsProvider ตั้งจาก AppState) — เบื้องหลังไม่ดึง /today แม้เน็ตกลับมา */
  let foreground = true;
  /** เที่ยวที่คนขับเพิ่งเปลี่ยนรถเอง — แผนที่เปลี่ยนรอบถัดไปไม่นับเป็น "ฝ่ายจัดรถแก้" (DRV-070) */
  const ownChange = new Set<string>();

  async function readSet(db: SqlDb | null, k: string): Promise<Set<string>> {
    if (!db) return new Set();
    try {
      const v = await getMeta(db, k);
      return new Set(v ? (JSON.parse(v) as string[]) : []);
    } catch {
      return new Set();
    }
  }
  async function writeSet(k: string, v: ReadonlySet<string>) {
    const db = deps.workspace()?.db;
    if (db) await setMeta(db, k, JSON.stringify([...v])).catch((e: unknown) => deps.onError?.(e));
  }

  /** อ่าน outbox ใหม่ (event ในเครื่อง + จำนวนค้าง + ออนไลน์) — engine เปลี่ยนสถานะเมื่อไร อ่านใหม่ */
  async function loadQueue(): Promise<void> {
    const ws = deps.workspace();
    if (!ws) return;
    bindEngine(ws.engine);
    try {
      const [items, st] = await Promise.all([
        ws.engine.items({ includeSynced: true, limit: 1000 }),
        ws.engine.status(),
      ]);
      const wasOffline = !snap.online;
      set({
        events: localEvents(items),
        odometers: localOdometers(items),
        pending: st.pending + st.failed,
        online: st.online,
        staleHours: st.offlineWarning ? st.unsentHours : null,
      });
      if (wasOffline && st.online && foreground) void refresh(); // เน็ตกลับมา (ตอนอยู่หน้าจอ) → ดึงงานใหม่ด้วย
    } catch (e) {
      deps.onError?.(e);
    }
  }

  let queueChain: Promise<void> = Promise.resolve();
  const reloadQueue = () => {
    queueChain = queueChain.then(loadQueue, loadQueue);
    return queueChain;
  };

  function bindEngine(engine: SyncEngine) {
    if (boundEngine === engine) return;
    unsubEngine?.();
    boundEngine = engine;
    unsubEngine = engine.onChange(() => {
      if (!stopped) void reloadQueue();
    });
  }

  /** งานถูกแก้ (DRV-070): แผนของเที่ยวเดิมเปลี่ยนจากที่เครื่องเคยเห็น → จำไว้จนคนขับกดรับทราบใน M3 */
  function detectChanged(prev: DriverToday | null, next: DriverToday): Set<string> {
    const changed = new Set(snap.changed);
    if (!prev) return changed;
    const before = new Map(prev.trips.map((t) => [t.id, planSignature(t)]));
    for (const t of next.trips) {
      if (t.status === 'CANCELLED') continue;
      const b = before.get(t.id);
      if (b === undefined || b === planSignature(t)) continue;
      if (ownChange.has(t.id)) ownChange.delete(t.id);
      else changed.add(t.id);
    }
    return changed;
  }

  async function doRefresh(): Promise<void> {
    set({ refreshing: true });
    try {
      const ws = deps.workspace();
      let data: DriverToday | null = null;
      if (ws?.today) {
        const r = await ws.today.refresh();
        data = isToday(r?.data) ? r.data : null;
        set({ error: !r || r.source === 'cache' ? 'apiErr.network' : null });
      } else {
        const r = await deps.api.today({});
        if (!r.notModified && isToday(r.data)) data = r.data;
        set({ error: null });
      }
      if (data) {
        const changed = detectChanged(snap.data, data);
        if (changed.size !== snap.changed.size) void writeSet(CHANGED_KEY, changed);
        set({ data, changed });
      }
      // /today ตอบจาก server สำเร็จ = session/เน็ตใช้ได้ → ส่งสถานะตำแหน่งที่ค้างได้ (DRV-243)
      if (!snap.error) {
        online = true;
        if (gpsKnown && !stopped) reportGps(snap.gps);
      }
    } catch (e) {
      if (e instanceof SessionExpiredError) deps.noteError?.(e);
      else if (!(e instanceof NetworkError)) deps.onError?.(e);
      set({ error: errKey(e) });
    } finally {
      set({ refreshing: false, loaded: true });
      if (!stopped) void reloadQueue(); // อายุรายการค้างเปลี่ยนตามเวลา (แถบเตือน DRV-074)
    }
  }

  function refresh(): Promise<void> {
    if (stopped) return Promise.resolve();
    if (!refreshing) refreshing = doRefresh().finally(() => (refreshing = null));
    return refreshing;
  }

  /**
   * สถานะตำแหน่งที่ส่งให้ server แล้ว (DRV-243) — undefined = ยังไม่ส่ง/ส่งไม่สำเร็จ (ลองใหม่รอบตรวจถัดไป)
   * ส่งหลัง /today ตอบสำเร็จอย่างน้อยครั้งหนึ่งเท่านั้น (ไม่เป็นคำขอแรกตอนเปิดแอป — ไม่ไปกระตุ้น S5/ต่อ token ก่อนจองาน)
   */
  let reported: GpsStatus | undefined;
  let online = false;
  let gpsKnown = false;
  function reportGps(gps: GpsStatus): void {
    if (!online || gps === reported || !deps.api.locationState) return;
    reported = gps;
    const state: DriverLocationState =
      gps === 'on' ? 'ON' : gps === 'off' ? 'SERVICE_OFF' : 'PERMISSION_DENIED';
    deps.api.locationState(state, new Date().toISOString()).catch((e: unknown) => {
      // เน็ตหลุด/token หมด → ส่งใหม่รอบตรวจถัดไป · ปัญหาอื่น (เช่น 422 นาฬิกาเครื่องเพี้ยน) ไม่ส่งซ้ำจนกว่าสถานะเปลี่ยน
      if (e instanceof NetworkError || e instanceof SessionExpiredError) {
        if (reported === gps) reported = undefined;
      } else deps.onError?.(e);
    });
  }

  async function checkGps(): Promise<GpsStatus> {
    let gps: GpsStatus = 'denied';
    let known = true;
    try {
      gps = await deps.location.status();
    } catch (e) {
      known = false;
      deps.onError?.(e);
    }
    if (gps !== snap.gps) set({ gps });
    if (known) gpsKnown = true;
    // DRV-243 ผู้จ่ายงานเห็นป้าย "คนขับปิดตำแหน่ง" — ส่งเมื่อเริ่ม/สถานะเปลี่ยน (ไม่ส่งตอนอ่านสถานะไม่ได้)
    if (known && !stopped) reportGps(gps);
    return gps;
  }

  return {
    get: (): JobsSnapshot => snap,
    subscribe(cb: () => void): () => void {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },

    /** เปิดจอ: แสดง cache ทันที (ไม่รอเน็ต — เปิดแอปถึงงานวันนี้ < 2 วิ docs/04 J) แล้วดึงใหม่ */
    async start(): Promise<void> {
      stopped = false;
      const ws = deps.workspace();
      const [cached, acked, changed] = await Promise.all([
        ws?.today?.get().catch(() => null) ?? null,
        readSet(ws?.db ?? null, ACK_KEY),
        readSet(ws?.db ?? null, CHANGED_KEY),
      ]);
      set({
        ackedCancelled: acked,
        changed,
        ...(cached && isToday(cached.data) ? { data: cached.data, loaded: true } : {}),
      });
      await Promise.all([reloadQueue().then(() => set({ queueLoaded: true })), checkGps()]);
      await refresh();
    },
    stop(): void {
      stopped = true;
      unsubEngine?.();
      unsubEngine = null;
      boundEngine = null;
    },
    refresh,
    checkGps,
    setForeground(v: boolean): void {
      foreground = v;
    },
    newKey: (): string =>
      deps.newId?.() ?? `vc-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    /** พิกัดแบบเร็วสำหรับ DEPART (ไม่รอ GPS นาน) */
    quickPosition(): Promise<Gps | null> {
      return new Promise<Gps | null>((resolve) => {
        const timer = setTimeout(() => resolve(null), QUICK_FIX_MS);
        deps.location
          .current()
          .catch(() => null)
          .then((g) => {
            clearTimeout(timer);
            resolve(g);
          });
      });
    },

    /** พิกัดตอนนี้ (ใช้ทั้งตรวจ geofence และแนบกับ event เดียวกัน) */
    position(): Promise<Gps | null> {
      return deps.location.current().catch(() => null);
    },
    enableGps: async (): Promise<void> => {
      await deps.location.enable().catch((e: unknown) => deps.onError?.(e));
      await checkGps();
    },

    /**
     * บันทึก event หน้างานลง outbox (ทำงานออฟไลน์ — docs/04 E2.2) · คืน online = ส่งได้ทันทีหรือไม่ (toast "จะส่งเมื่อมีสัญญาณ")
     * ไม่มีคิว (คิวค้างของคนขับคนอื่น / เปิดฐานไม่ได้) → throw ให้จอแจ้ง
     */
    async record(input: StopEventInput): Promise<{ online: boolean }> {
      const ws = deps.workspace();
      if (!ws) throw new Error('no outbox for this session');
      const at = Date.now();
      // แสดงผลทันที (optimistic) ก่อนรอฐาน
      set({
        events: [
          ...snap.events,
          {
            tripStopId: input.tripStopId,
            type: input.type,
            outcome: input.outcome ?? null,
            occurredAt: new Date(at).toISOString(),
            ...(input.payload?.marker ? { marker: input.payload.marker } : {}),
            ...(input.payload?.lines ? { lines: input.payload.lines } : {}),
          },
        ],
      });
      try {
        await ws.engine.recordStopEvent(input);
      } catch (e) {
        await reloadQueue(); // บันทึกไม่ได้ → ถอนสถานะที่แสดงล่วงหน้า (อ่านจากฐานจริง)
        throw e;
      }
      const st = await ws.engine.status();
      await reloadQueue();
      return { online: st.online };
    },

    /** M16 เลขไมล์ปิดเที่ยว (+ รูปหน้าปัด) ลง outbox — `odometerReadings[]` ของ batch (DR-16/DR-25) */
    async recordOdometer(input: OdometerInput): Promise<{ online: boolean }> {
      const ws = deps.workspace();
      if (!ws) throw new Error('no outbox for this session');
      await ws.engine.recordOdometer(input);
      const st = await ws.engine.status();
      await reloadQueue();
      return { online: st.online };
    },

    /** M2 เปลี่ยนรถวันนี้ — ต้องออนไลน์ (ไม่เข้าคิว: DECISION spec/12 §3) แล้วดึงงานใหม่ */
    async changeVehicle(
      body: DriverChangeVehicle,
      idempotencyKey?: string,
    ): Promise<DriverVehicleChangeResult> {
      const r = await deps.api.changeVehicle(body, idempotencyKey);
      // คนขับเปลี่ยนเอง = ยอมรับแผนใหม่ของเที่ยวที่เปลี่ยน ไม่ขึ้น "มีการแก้ไข"
      for (const x of r.trips) if (x.result === 'CHANGED') ownChange.add(x.id);
      await refresh();
      return r;
    },

    /** งานที่ยกเลิก: กดรับทราบแล้วการ์ดหาย (spec/04 §9 ข้อ 8) */
    async ackCancelled(tripId: string): Promise<void> {
      const next = new Set(snap.ackedCancelled).add(tripId);
      set({ ackedCancelled: next });
      await writeSet(ACK_KEY, next);
    },
    /** งานถูกแก้: กดรับทราบใน M3 (DRV-070) */
    async ackChanged(tripId: string): Promise<void> {
      const next = new Set(snap.changed);
      next.delete(tripId);
      set({ changed: next });
      await writeSet(CHANGED_KEY, next);
    },
  };
}

export type JobsStore = ReturnType<typeof createJobsStore>;
