import {
  ApiProblemError,
  NetworkError,
  SessionExpiredError,
  UpgradeRequiredError,
} from '../api/errors';
import type { DriverPosition, DriverPositionBatch, DriverPositionBatchResult } from '../api/types';
import { getMeta, type SqlDb } from '../offline/db';
import { BACKOFF_MS, type Clock, type NetworkMonitor, type Scheduler } from '../offline/sync';
import type { BackgroundLocation, GpsNotice } from './background';
import {
  PROFILES,
  initialSampler,
  sameProfile,
  speedKmh,
  step,
  type GpsMode,
  type OsProfile,
  type RawFix,
  type SamplerState,
} from './policy';

/**
 * ส่งตำแหน่งรถจากแอปคนขับ (P2D-ST6-T04 — docs/04 E2.2 GPS adaptive / Background location, J · spec/04 DRV-062/242/243)
 *
 * - ทำงาน**เฉพาะช่วงมีเที่ยวที่กำลังวิ่ง** (DRV-242): ไม่มีเที่ยว / จบเที่ยว / ออกจากระบบ / S5 / 426 / บริษัทปิดแอปคนขับ = หยุดขอตำแหน่งทันที
 * - Android: foreground service + การแจ้งเตือนค้างระหว่างมีงาน (ไม่ขอ "ตำแหน่งตลอดเวลา" — ใช้สิทธิ์ขณะใช้แอปที่ M10 ขอแล้ว)
 *   ไม่ให้สิทธิ์ตำแหน่ง = ไม่เริ่ม แอปยังใช้ได้ (พิกัดเฉพาะตอนกดปุ่ม — DRV-243)
 * - ทุก fix ผ่าน `step()` (policy.ts) → จุดที่เก็บลงคิวในฐานของ tenant (ตาราง `positions` — ออฟไลน์ได้ แอปถูกฆ่าไม่หาย)
 * - ส่ง `POST /v1/driver/positions` เป็นชุด ≤ 100 จุด เมื่อครบ 50 จุด หรือจุดเก่าสุดรอ ≥ 2 นาที (docs/04 "batch ทุก 2 นาที/50 จุด")
 *   หรือจบเที่ยว / เน็ตกลับมา · 207 ผลต่อจุด: applied / duplicate / rejected = เอาออกจากคิว
 * - ส่งจุดของเที่ยวหลัง event ของเที่ยวนั้นใน outbox ส่งครบแล้ว (server รับจุดเฉพาะเที่ยวที่เริ่มแล้ว — "เริ่มงาน" ที่ยังค้างในคิว
 *   ทำให้จุดถูกปฏิเสธ `trip_not_in_progress`)
 * - ล้มชั่วคราว (เน็ต / 5xx / 408 / 429) → backoff เดียวกับ outbox (5 วิ → 30 วิ → 2 นาที → 5 นาที)
 *   401 S5 / 426 → หยุดทั้งเก็บและส่ง (controller แสดง dialog) · 403 แอปคนขับถูกปิด/บริษัทระงับ → หยุด (`featureOff`)
 *   4xx ระดับคำขออื่น → หยุดส่งชั่วคราวแล้วลองใหม่ตาม backoff (ยังเก็บจุด)
 * - คิวเก็บไม่เกิน 7 วัน / 10,000 จุด (เกิน = ลบจุดเก่าสุด — ตำแหน่งไม่ใช่หลักฐานงาน) [DECISION — lead 5 ธ.ค. 2569, ย้อนได้]
 */

export interface ActiveTrip {
  tripId: string;
  /** พิกัดจุดถัดไป — null = ไม่รู้ (สถานที่ไม่มีพิกัด / ทุกจุดจบ) */
  nextStop: { lat: number; lng: number } | null;
  /** /today บอกว่าเที่ยวนี้ IN_PROGRESS บน server (ไม่ใช่แค่ "เริ่มงาน" ในเครื่อง) */
  serverInProgress?: boolean;
  /** `serverTime` ของ /today ที่ใช้ (epoch ms เวลา server) — ใช้ปลดเที่ยวที่ server เคยปฏิเสธ */
  asOf?: number | null;
}

export interface PositionTransport {
  positions(batch: DriverPositionBatch, idempotencyKey: string): Promise<DriverPositionBatchResult>;
}

export interface GpsTrackerDeps {
  db: SqlDb;
  transport: PositionTransport;
  location: BackgroundLocation;
  clock: Clock;
  network: NetworkMonitor;
  scheduler: Scheduler;
  newId: () => string;
  notice: GpsNotice;
  /** คนขับของ session — เจ้าของจุดในคิว (ส่งเฉพาะของตน — DRV-254) */
  driverId?: string;
  /** S5 (refresh ไม่ผ่าน) → controller แสดง dialog */
  onSessionExpired?: (e: unknown) => void;
  onError?: (e: unknown) => void;
}

export const SEND_AT_COUNT = 50;
export const SEND_AFTER_MS = 120_000;
export const BATCH_MAX = 100;
export const QUEUE_MAX_AGE_MS = 7 * 24 * 3600_000;
export const QUEUE_MAX_ROWS = 10_000;
/** ไม่มี fix นานเท่านี้ขณะคิดว่ากำลังขอ → ตรวจว่า service ยังรันจริง (ตอนกลับมาหน้าจอ / recheck) */
export const STALE_FIX_MS = 5 * 60_000;
/** ผลต่อจุดที่แปลว่าเที่ยวไม่ได้วิ่งแล้ว / ไม่ใช่ของคนขับนี้ (server ปิด/ยกเลิก/ย้ายคนขับ) — หยุดเก็บของเที่ยวนั้น (DRV-242) */
const TRIP_ENDED = new Set(['trip_not_in_progress', 'not_found']);
/** 403 ที่แปลว่าบริษัทปิด/ระงับแอปคนขับ — หยุดเก็บตำแหน่ง */
const FEATURE_OFF = new Set(['driver_app_not_enabled', 'driver_tenant_unavailable']);

export type TrackerPause = 'sessionExpired' | 'upgradeRequired' | 'featureOff' | 'blocked';

export interface TrackerStatus {
  /** กำลังขอตำแหน่งจากระบบ */
  tracking: boolean;
  mode: GpsMode | null;
  tripId: string | null;
  paused: TrackerPause | null;
  nextRetryAt: number | null;
}

interface Row {
  seq: number;
  trip_id: string;
  body: string;
}

const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;

/**
 * fix → body ตามข้อจำกัดของ server (ทศนิยม/ช่วงค่า) — ค่าที่เกินช่วง = null แทนที่จะทำให้จุดถูกปฏิเสธ
 * `clockOffsetMs` = เวลาเครื่อง − เวลา server (outbox วัดจาก `serverTime`) → occurredAt เป็นเวลา server
 * (positions ไม่มีช่อง `deviceClockOffsetMs` แบบ events — นาฬิกาเครื่องเร็วเกิน 5 นาทีจะถูกปฏิเสธ `in_future`)
 */
export function toPosition(tripId: string, f: RawFix, clockOffsetMs = 0): DriverPosition {
  const v = speedKmh(f);
  const sp = v === null ? null : round(v, 1);
  const hd =
    f.heading === null || !Number.isFinite(f.heading) || f.heading < 0
      ? null
      : Math.round(f.heading) % 360;
  const ac =
    f.accuracyM === null || !Number.isFinite(f.accuracyM) || f.accuracyM < 0
      ? null
      : Math.min(100_000, Math.round(f.accuracyM));
  return {
    tripId,
    occurredAt: new Date(f.atMs - clockOffsetMs).toISOString(),
    lat: round(f.lat, 6),
    lng: round(f.lng, 6),
    speedKmh: sp !== null && sp <= 200 ? sp : null,
    heading: hd,
    accuracyM: ac,
  };
}

export function createGpsTracker(deps: GpsTrackerDeps) {
  const { db, location, clock, scheduler, network } = deps;
  let trip: ActiveTrip | null = null;
  let foreground = true;
  let stopped = false;
  let tracking = false;
  /** ค่าที่ขอจากระบบอยู่ตอนนี้ (null = ไม่ได้ขอ) */
  let profile: OsProfile | null = null;
  let sampler: SamplerState = initialSampler();
  let paused: TrackerPause | null = null;
  let failures = 0;
  let retryTimer: unknown = null;
  let nextRetryAt: number | null = null;
  let dueTimer: unknown = null;
  let unsubscribe: (() => void) | null = null;
  /** เที่ยวที่ server ปฏิเสธจุดว่าไม่ได้วิ่ง/ไม่ใช่ของตน → เวลา server ที่รู้ (ms) — หยุดเก็บจน /today ที่ใหม่กว่าบอก IN_PROGRESS */
  const endedByServer = new Map<string, number>();
  /** เวลาเครื่องของ fix ล่าสุด / ตอนเริ่มขอ — ตรวจ service ที่ตายเงียบ */
  let lastFixAt: number | null = null;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const l of listeners) l();
  };

  // งานทั้งหมด (ขอ/หยุดตำแหน่ง · เขียนคิว · ส่ง) ทำทีละงาน — fix ที่มาระหว่างส่งไม่ชนกับการลบแถว
  let chain: Promise<unknown> = Promise.resolve();
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = chain.then(fn, fn);
    chain = p.catch(() => undefined);
    return p;
  }
  const err = (e: unknown) => deps.onError?.(e);

  const collecting = () =>
    !stopped &&
    !!trip &&
    !endedByServer.has(trip.tripId) &&
    paused !== 'sessionExpired' &&
    paused !== 'upgradeRequired' &&
    paused !== 'featureOff';

  // ---------- ขอ / หยุดตำแหน่ง ----------
  async function stopLocation(): Promise<void> {
    if (!tracking) return;
    tracking = false;
    profile = null;
    try {
      await location.stop();
    } catch (e) {
      err(e);
    }
  }

  /** ให้สถานะการขอตำแหน่งตรงกับที่ควรเป็น (เรียกได้บ่อย — ไม่ทำซ้ำถ้าไม่มีอะไรเปลี่ยน) */
  async function reconcile(): Promise<void> {
    if (!collecting()) {
      await stopLocation();
      return;
    }
    const want = PROFILES[sampler.mode ?? 'far'];
    // Android เริ่ม/แก้ foreground service ได้เฉพาะตอนแอปอยู่หน้าจอ — เบื้องหลังใช้ค่าเดิมไปก่อน
    if (!foreground) return;
    if (tracking && clock.now() - (lastFixAt ?? 0) >= STALE_FIX_MS) {
      // ไม่มี fix นาน — service อาจถูกระบบ/ผู้ผลิตเครื่องฆ่า → ถ้าไม่รันจริงแล้วให้เริ่มใหม่
      const alive = await location.isRunning().catch(() => true);
      if (!alive) {
        tracking = false;
        profile = null;
      } else lastFixAt = clock.now();
    }
    if (tracking && sameProfile(profile, want)) return;
    let st: Awaited<ReturnType<BackgroundLocation['status']>>;
    try {
      st = await location.status();
    } catch (e) {
      err(e);
      return;
    }
    if (st === 'denied') {
      await stopLocation(); // ถอนสิทธิ์ระหว่างงาน → หยุด (DRV-243 ยังใช้แอปได้)
      return;
    }
    try {
      await location.start(want, deps.notice);
      // ระบบตอบสำเร็จแต่ service ไม่ขึ้น (เช่น ถูกปฏิเสธเงียบ ๆ) → ถือว่ายังไม่ได้ขอ ลองใหม่รอบหน้า
      if (!(await location.isRunning().catch(() => true))) {
        err(new Error('location service did not start'));
        return;
      }
      tracking = true;
      profile = want;
      lastFixAt = clock.now();
    } catch (e) {
      err(e); // เช่น แอปเพิ่งไปเบื้องหลัง — ลองใหม่เมื่อกลับมาหน้าจอ
    }
  }

  // ---------- เก็บจุด ----------
  async function ingest(fixes: RawFix[]): Promise<void> {
    if (!collecting() || !trip) return;
    const t = trip;
    const now = clock.now();
    lastFixAt = now;
    const off = await clockOffset();
    const sorted = [...fixes].sort((a, b) => a.atMs - b.atMs);
    const keep: DriverPosition[] = [];
    for (const f of sorted) {
      const r = step(sampler, f, t.nextStop);
      sampler = r.state;
      if (r.keep) keep.push(toPosition(t.tripId, f, off));
    }
    if (keep.length) {
      await db.withTransactionAsync(async () => {
        for (const p of keep) {
          await db.runAsync(
            `INSERT INTO positions (trip_id, occurred_ms, body, state, driver_id, created_ms)
             VALUES (?, ?, ?, 'pending', ?, ?)`,
            [p.tripId, Date.parse(p.occurredAt), JSON.stringify(p), deps.driverId ?? null, now],
          );
        }
      });
      armDue();
    }
  }

  async function clockOffset(): Promise<number> {
    const v = await getMeta(db, 'clockOffsetMs').catch(() => null);
    const n = v === null ? 0 : Number(v);
    return Number.isFinite(n) ? n : 0;
  }

  // ---------- ส่ง ----------
  const ownSql = deps.driverId ? 'AND driver_id = ?' : '';
  const ownArgs = deps.driverId ? [deps.driverId] : [];

  /** เที่ยวที่ยังมี event ค้างใน outbox — รอให้ event (เช่น "เริ่มงาน") ไปถึง server ก่อน */
  async function waitingTrips(): Promise<Set<string>> {
    const rows = await db.getAllAsync<{ trip_id: string }>(
      `SELECT DISTINCT trip_id FROM outbox WHERE state IN ('pending', 'sending') AND trip_id IS NOT NULL`,
      [],
    );
    return new Set(rows.map((r) => r.trip_id));
  }

  async function pendingInfo(): Promise<{ n: number; oldest: number | null }> {
    const r = await db.getFirstAsync<{ n: number; oldest: number | null }>(
      `SELECT COUNT(*) AS n, MIN(created_ms) AS oldest FROM positions WHERE state = 'pending' ${ownSql}`,
      ownArgs,
    );
    return { n: r?.n ?? 0, oldest: r?.oldest ?? null };
  }

  /** จุดค้างครบ 50 หรือรอนาน ≥ 2 นาที */
  async function due(): Promise<boolean> {
    const { n, oldest } = await pendingInfo();
    if (n === 0) return false;
    return n >= SEND_AT_COUNT || (oldest !== null && clock.now() - oldest >= SEND_AFTER_MS);
  }

  /** ตั้งเวลาส่งรอบถัดไป (ตอนอยู่หน้าจอ — เบื้องหลังใช้จังหวะที่ระบบส่ง fix มาแทน) */
  function armDue() {
    if (dueTimer !== null || stopped) return;
    dueTimer = scheduler.setTimeout(() => {
      dueTimer = null;
      void flush();
    }, SEND_AFTER_MS);
  }

  function scheduleRetry(retryAfterSec: number | null) {
    failures += 1;
    const base = BACKOFF_MS[Math.min(failures - 1, BACKOFF_MS.length - 1)]!;
    const delay = Math.max(base, (retryAfterSec ?? 0) * 1000);
    if (retryTimer !== null) scheduler.clearTimeout(retryTimer);
    nextRetryAt = clock.now() + delay;
    retryTimer = scheduler.setTimeout(() => {
      retryTimer = null;
      nextRetryAt = null;
      if (paused === 'blocked') paused = null;
      void flush({ all: true });
    }, delay);
  }

  function clearRetry() {
    failures = 0;
    nextRetryAt = null;
    if (retryTimer !== null) scheduler.clearTimeout(retryTimer);
    retryTimer = null;
    if (paused === 'blocked') paused = null;
  }

  async function backToPending(seqs: number[]) {
    for (const s of seqs)
      await db.runAsync(
        `UPDATE positions SET state = 'pending', attempts = attempts + 1 WHERE seq = ? AND state = 'sending'`,
        [s],
      );
  }

  type Outcome = 'ok' | 'stop';

  async function sendRows(rows: Row[]): Promise<Outcome> {
    const seqs = rows.map((r) => r.seq);
    for (const s of seqs)
      await db.runAsync(`UPDATE positions SET state = 'sending' WHERE seq = ?`, [s]);
    let res: DriverPositionBatchResult;
    try {
      res = await deps.transport.positions(
        { positions: rows.map((r) => JSON.parse(r.body) as DriverPosition) },
        deps.newId(),
      );
    } catch (e) {
      await backToPending(seqs);
      if (e instanceof UpgradeRequiredError) {
        paused = 'upgradeRequired';
        await stopLocation();
        return 'stop';
      }
      if (e instanceof SessionExpiredError) {
        paused = 'sessionExpired';
        await stopLocation();
        deps.onSessionExpired?.(e);
        return 'stop';
      }
      if (e instanceof ApiProblemError && e.permanent) {
        if (e.status === 403 && FEATURE_OFF.has(e.code)) {
          paused = 'featureOff'; // บริษัทปิด/ระงับแอปคนขับ — หยุดเก็บ (คิวคงไว้ ส่งได้เมื่อเปิดใหม่ใน session ถัดไป)
          await stopLocation();
          return 'stop';
        }
        if ((e.status === 400 || e.status === 413 || e.status === 422) && rows.length > 1) {
          // ทั้งชุดถูกปฏิเสธเพราะรูปแบบ (ไม่ควรเกิด — server ตรวจทีละจุด) → แบ่งครึ่งหาจุดเสีย
          const half = Math.ceil(rows.length / 2);
          const a = await sendRows(rows.slice(0, half));
          return a === 'ok' ? sendRows(rows.slice(half)) : a;
        }
        if (e.status === 400 || e.status === 413 || e.status === 422) {
          await db.runAsync(`DELETE FROM positions WHERE seq = ?`, [seqs[0]!]); // จุดเสียจุดเดียว — ทิ้ง
          return 'ok';
        }
        paused = 'blocked';
        scheduleRetry(e.retryAfterSec);
        return 'stop';
      }
      if (!(e instanceof NetworkError) && !(e instanceof ApiProblemError)) err(e);
      scheduleRetry(e instanceof ApiProblemError ? e.retryAfterSec : null);
      return 'stop';
    }
    const done = new Set<number>();
    const ended = new Set<string>();
    let future = 0;
    for (const r of res.results ?? []) {
      if (typeof r.index !== 'number' || r.index < 0 || r.index >= rows.length) continue;
      done.add(r.index);
      if (r.status !== 'rejected') continue;
      if (r.error && TRIP_ENDED.has(r.error.code)) ended.add(rows[r.index]!.trip_id);
      // in_future: นาฬิกาเครื่องเร็ว — ลบ (ไม่วนส่ง) แต่แจ้ง log
      else if (JSON.stringify(r.error ?? {}).includes('in_future')) future += 1;
    }
    if (future > 0) err(new Error(`positions rejected in_future: ${future}`));
    if (ended.size) {
      const off = await clockOffset();
      for (const id of ended) endedByServer.set(id, clock.now() - off);
      if (trip && ended.has(trip.tripId)) await stopLocation(); // server ปิด/ยกเลิก/ย้ายคนขับ — หยุดเก็บทันทีแม้อยู่เบื้องหลัง
    }
    await db.withTransactionAsync(async () => {
      for (const [i, r] of rows.entries()) {
        if (done.has(i)) await db.runAsync(`DELETE FROM positions WHERE seq = ?`, [r.seq]);
        else
          await db.runAsync(
            `UPDATE positions SET state = 'pending', attempts = attempts + 1 WHERE seq = ?`,
            [r.seq],
          );
      }
    });
    if (done.size < rows.length) {
      scheduleRetry(null); // server ไม่ตอบบางจุด — ส่งใหม่ภายหลัง
      return 'stop';
    }
    return 'ok';
  }

  async function prune(): Promise<void> {
    await db.runAsync(`DELETE FROM positions WHERE occurred_ms < ? AND state = 'pending'`, [
      clock.now() - QUEUE_MAX_AGE_MS,
    ]);
    const n = await db.getFirstAsync<{ n: number }>(`SELECT COUNT(*) AS n FROM positions`, []);
    const over = (n?.n ?? 0) - QUEUE_MAX_ROWS;
    if (over > 0)
      await db.runAsync(
        `DELETE FROM positions WHERE seq IN (SELECT seq FROM positions WHERE state = 'pending' ORDER BY occurred_ms, seq LIMIT ?)`,
        [over],
      );
  }

  /**
   * ส่งจุดที่ค้าง — `all` = ส่งหมดไม่รอเกณฑ์ 50 จุด/2 นาที (จบเที่ยว / เน็ตกลับมา / ลองซ้ำ)
   * `once` = ชุดเดียว (ก่อนออกจากระบบ — ไม่ให้รอนาน)
   */
  async function doFlush(o: { all?: boolean; once?: boolean } = {}): Promise<void> {
    if (stopped || paused) return;
    if (nextRetryAt !== null) return; // รอ backoff
    await prune();
    if (!o.all && !(await due())) return;
    if (!(await network.isOnline())) return;
    for (;;) {
      const wait = [...(await waitingTrips())];
      const rows = await db.getAllAsync<Row>(
        `SELECT seq, trip_id, body FROM positions WHERE state = 'pending' ${ownSql}
         ${wait.length ? `AND trip_id NOT IN (${wait.map(() => '?').join(',')})` : ''}
         ORDER BY occurred_ms, seq LIMIT ${BATCH_MAX}`,
        [...ownArgs, ...wait],
      );
      if (rows.length === 0) break;
      const o2 = await sendRows(rows);
      if (o2 !== 'ok') break;
      failures = 0;
      if (o.once) break;
    }
    notify();
  }

  const flush = (o: { all?: boolean; once?: boolean } = {}) =>
    serial(() => doFlush(o)).catch(async (e: unknown) => {
      err(e);
      await db
        .runAsync(`UPDATE positions SET state = 'pending' WHERE state = 'sending'`, [])
        .catch(() => undefined);
    });

  function onFixes(fixes: RawFix[]) {
    void serial(async () => {
      if (!collecting() || !tracking) {
        // ระบบยังส่งตำแหน่งมาทั้งที่ไม่ควรขอ (เช่น task ค้างจากรอบก่อน) → หยุด (DRV-242)
        await location.stop().catch(err);
        tracking = false;
        profile = null;
        return;
      }
      await ingest(fixes);
      const before = profile;
      await reconcile(); // โหมดเปลี่ยน → เปลี่ยนค่าที่ขอ (ทำได้ตอนอยู่หน้าจอ)
      if (before !== profile) notify();
      await doFlush();
    }).catch(err);
  }

  return {
    /** เริ่มต่อ session: คืนจุดที่ค้าง `sending` (แอปถูกฆ่าระหว่างส่ง) แล้วฟังเครือข่าย */
    async start(): Promise<void> {
      stopped = false;
      await db.runAsync(`UPDATE positions SET state = 'pending' WHERE state = 'sending'`, []);
      // ล้างการขอตำแหน่งที่ค้างจากรอบก่อน (ระบบคืน task ที่ลงทะเบียนไว้เมื่อเปิดแอปใหม่) — เริ่มใหม่เมื่อรู้ว่ามีเที่ยว
      await location.stop().catch(err);
      location.setSink(onFixes);
      unsubscribe?.();
      unsubscribe = network.subscribe((on) => {
        if (!on || stopped) return;
        if (paused === 'blocked' || nextRetryAt !== null) clearRetry();
        void flush({ all: true });
      });
      void flush({ all: true });
    },

    /**
     * เที่ยวที่กำลังวิ่ง (จาก M2/M3: /today + event ในเครื่อง) — null = ไม่มี → หยุดขอตำแหน่ง แล้วส่งจุดที่เหลือ
     * เปลี่ยนเที่ยว = เริ่มนับโหมดใหม่
     */
    setTrip(next: ActiveTrip | null): Promise<void> {
      return serial(async () => {
        const prev = trip;
        trip = next;
        const ended = next ? endedByServer.get(next.tripId) : undefined;
        // /today ที่ใหม่กว่าตอน server ปฏิเสธ ยังบอก IN_PROGRESS (เช่น ฝ่ายจัดรถคืนเที่ยว) → เก็บต่อได้
        if (next && ended !== undefined && next.serverInProgress && (next.asOf ?? 0) > ended)
          endedByServer.delete(next.tripId);
        if (!next || next.tripId !== prev?.tripId) sampler = initialSampler();
        await reconcile();
        notify();
        if (!next && prev) await doFlush({ all: true });
      }).catch(err);
    },

    /** แอปอยู่หน้าจอหรือไม่ (AppState) — กลับมาหน้าจอ = เริ่ม/ปรับค่าที่ค้างไว้ */
    setForeground(v: boolean): Promise<void> {
      foreground = v;
      if (!v) return Promise.resolve();
      return serial(() => reconcile()).catch(err);
    },

    /** ตรวจสิทธิ์/สถานะใหม่ (เช่น คนขับเพิ่งเปิดสิทธิ์ตำแหน่ง) */
    recheck(): Promise<void> {
      return serial(() => reconcile()).catch(err);
    },

    flush,

    /**
     * outbox เปลี่ยน (event ส่งแล้ว) — จุดที่รอ event ของเที่ยวส่งต่อได้ · ระหว่างเที่ยวยังใช้เกณฑ์ 50 จุด/2 นาที
     * ไม่มีเที่ยวแล้ว (จบเที่ยวแต่จุดรอ event "จบ" ค้างอยู่) = ส่งที่เหลือทั้งหมด
     */
    kick(): Promise<void> {
      return flush({ all: !trip });
    },

    /** จบ session (ออกจากระบบ / S5 / สลับบริษัท): หยุดขอตำแหน่งทันที — คิวคงอยู่ในฐาน */
    stop(): Promise<void> {
      stopped = true;
      trip = null;
      location.setSink(null);
      unsubscribe?.();
      unsubscribe = null;
      if (retryTimer !== null) scheduler.clearTimeout(retryTimer);
      if (dueTimer !== null) scheduler.clearTimeout(dueTimer);
      retryTimer = null;
      dueTimer = null;
      nextRetryAt = null;
      return serial(() => stopLocation()).catch(err);
    },

    status(): TrackerStatus {
      return {
        tracking,
        mode: tracking ? sampler.mode : null,
        tripId: trip?.tripId ?? null,
        paused,
        nextRetryAt,
      };
    },

    /** จำนวนจุดที่ยังไม่ส่ง (ของคนขับนี้) */
    async pending(): Promise<number> {
      return (await pendingInfo()).n;
    },

    onChange(cb: () => void): () => void {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
}

export type GpsTracker = ReturnType<typeof createGpsTracker>;
