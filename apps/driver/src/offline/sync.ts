import {
  ApiProblemError,
  NetworkError,
  SessionExpiredError,
  UpgradeRequiredError,
} from '../api/errors';
import type {
  DriverBatchEvent,
  DriverOdometerReading,
  DriverSyncBatch,
  DriverSyncBatchResult,
  DriverSyncResult,
  StopEventType,
  StopOutcome,
} from '../api/types';
import type { MessageKey } from '../i18n/th';
import { getMeta, setMeta, type SqlDb } from './db';

/**
 * Outbox engine ของแอปคนขับ (P2D-ST3-T01 — docs/04 E1 Outbox, E2.2 Offline-first, J Mobile · spec/04 DRV-060–075)
 *
 * - ทุกการกระทำบันทึกลง SQLite ในเครื่องก่อน (optimistic) แล้วส่งเมื่อออนไลน์: `pending → sending → synced / failed`
 * - ส่งเรียงตาม `occurredAt` ทีละ batch ≤ 50 (server รับ ≤ 100 — DR-14) ผ่าน `POST /v1/driver/events` (207 ต่อรายการ)
 * - ทุกรายการมี `clientEventId` (UUIDv4) + `occurredAt` (เวลาเครื่อง) + lat/lng/accuracyM (null เมื่อไม่มีพิกัด)
 *   + `deviceClockOffsetMs` (ข้อมูลประกอบ ไม่ใช้แก้เวลา — DR-13)
 * - server idempotent ต่อ `clientEventId` → ส่งซ้ำ (เน็ตหลุดกลางทาง / แอปถูกฆ่า) ได้ผล `duplicate` = ไม่ซ้ำ ไม่หาย
 * - ล้มชั่วคราว (เน็ต / 5xx / 408 / 429) → backoff 5 วิ → 30 วิ → 2 นาที → 5 นาที ไม่จำกัดครั้ง (DRV-065)
 *   4xx ถาวร → `failed` + เหตุผล (ยังอยู่ในเครื่อง กด "ส่งซ้ำ" ได้) · `rejected` ต่อรายการ → `failed`
 * - ไฟล์ `queued → uploading → uploaded` ส่งหลัง event ที่อ้างถึง sync แล้วเท่านั้น (docs/01 §5.5)
 */

export interface Clock {
  now(): number;
}

export interface NetworkMonitor {
  isOnline(): Promise<boolean>;
  subscribe(cb: (online: boolean) => void): () => void;
}

export interface Scheduler {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface Gps {
  lat: number;
  lng: number;
  accuracyM: number | null;
}

export interface LocationProvider {
  /** พิกัดล่าสุด — null เมื่อไม่ได้สิทธิ์/ปิด GPS (แอปยังใช้ได้ — docs/04 E2.2 Background location) */
  current(): Promise<Gps | null>;
}

export interface QueuedFile {
  clientDocumentId: string;
  clientEventId: string;
  /** serverId ของ event ที่อ้าง (ได้หลัง event sync) */
  eventServerId: string | null;
  kind: string;
  uri: string;
  mime: string;
  bytes: number;
  meta: Record<string, unknown> | null;
}

export interface SyncTransport {
  syncBatch(batch: DriverSyncBatch, idempotencyKey: string): Promise<DriverSyncBatchResult>;
  /** อัปโหลดไฟล์ (presigned `POST /v1/documents` + PUT) — idempotent ด้วย `clientDocumentId` · ต่อจริงใน P2D-ST4 */
  uploadFile(file: QueuedFile): Promise<{ documentId: string }>;
}

export interface SyncDeps {
  db: SqlDb;
  transport: SyncTransport;
  clock: Clock;
  network: NetworkMonitor;
  scheduler: Scheduler;
  /** UUIDv4 */
  newId: () => string;
  location?: LocationProvider;
  /** ลบไฟล์ในเครื่องตอน purge (ไม่ส่ง = ไม่ลบไฟล์จริง) */
  removeFile?: (uri: string) => Promise<void>;
  /** DR-22: แบนเนอร์เมื่อส่งข้อมูลไม่ได้นานเกินนี้ (ค่าตั้ง `driverApp.offlineMaxHours`, ค่าเริ่ม 72) */
  offlineMaxHours?: number;
}

export const BATCH_SIZE = 50;
export const BACKOFF_MS = [5_000, 30_000, 120_000, 300_000] as const;
/** docs/04 J: ไฟล์ค้างส่ง ≥ 500 MB → เตือน */
export const FILE_WARN_BYTES = 500 * 1024 * 1024;
/** DRV-069: ลบเที่ยวที่ปิดและ sync ครบแล้วหลัง 7 วัน */
export const PURGE_AFTER_MS = 7 * 24 * 3600_000;
const CLOSED_TRIP = new Set(['COMPLETED', 'COSTED', 'SETTLED', 'CANCELLED']);

export interface NewFile {
  kind: string;
  uri: string;
  mime: string;
  bytes: number;
  meta?: Record<string, unknown>;
}

export interface StopEventInput {
  tripId: string;
  tripStopId: string;
  type: StopEventType;
  outcome?: StopOutcome | null;
  reasonCodeId?: string | null;
  note?: string | null;
  payload?: DriverBatchEvent['payload'];
  pods?: DriverBatchEvent['pods'];
  files?: NewFile[];
  /** เวลาที่ทำจริง (epoch ms) — ไม่ส่ง = ตอนนี้ */
  occurredAt?: number;
  /** ส่ง = ใช้ค่านี้ (null = ไม่มีพิกัด) · ไม่ส่ง = ถาม LocationProvider */
  gps?: Gps | null;
}

export interface OdometerInput {
  tripId: string;
  vehicleId: string;
  readingKm: number;
  occurredAt?: number;
  file?: NewFile;
}

export interface SyncError {
  code: string;
  status: number | null;
  messageKey: MessageKey;
}

export interface OutboxItem {
  clientEventId: string;
  kind: 'event' | 'odometerReading';
  tripId: string | null;
  tripStopId: string | null;
  occurredAt: string;
  state: 'pending' | 'sending' | 'synced' | 'failed';
  attempts: number;
  error: SyncError | null;
  resultStatus: string | null;
  serverId: string | null;
  flags: string[];
  body: DriverBatchEvent | DriverOdometerReading;
}

export interface SyncStatus {
  online: boolean;
  pending: number;
  failed: number;
  pendingFiles: number;
  failedFiles: number;
  pendingFileBytes: number;
  /** docs/04 J: ไฟล์ค้าง ≥ 500 MB */
  fileWarning: boolean;
  /** ชั่วโมงที่ส่งข้อมูลค้างไม่ได้ (นับจาก sync สำเร็จล่าสุด หรือรายการค้างที่เก่าที่สุด ถ้าใหม่กว่า) */
  unsentHours: number;
  /** DR-22 / DRV-074: แบนเนอร์ "ไม่ได้ส่งข้อมูลมา X ชม." — ไม่หยุดบันทึก */
  offlineWarning: boolean;
  nextRetryAt: number | null;
  paused: null | 'sessionExpired' | 'upgradeRequired';
  clockOffsetMs: number | null;
  lastSyncAt: number | null;
}

interface OutboxRow {
  seq: number;
  client_event_id: string;
  kind: 'event' | 'odometerReading';
  trip_id: string | null;
  trip_stop_id: string | null;
  occurred_at: string;
  occurred_ms: number;
  body: string;
  state: OutboxItem['state'];
  attempts: number;
  last_error: string | null;
  result_status: string | null;
  server_id: string | null;
  flags: string | null;
  created_ms: number;
}

interface FileRow {
  client_document_id: string;
  client_event_id: string;
  trip_id: string | null;
  kind: string;
  uri: string;
  mime: string;
  bytes: number;
  meta: string | null;
  state: 'queued' | 'uploading' | 'uploaded' | 'failed';
  attempts: number;
  created_ms: number;
}

type Outcome = 'ok' | 'transient' | 'paused';

function errOf(e: unknown): SyncError {
  if (e instanceof ApiProblemError)
    return { code: e.code, status: e.status, messageKey: e.messageKey };
  if (e instanceof NetworkError) return { code: 'network', status: null, messageKey: e.messageKey };
  return { code: 'client_error', status: null, messageKey: 'problem.generic' };
}

export function createSyncEngine(deps: SyncDeps) {
  const { db, transport, clock, network, scheduler } = deps;
  const offlineMaxMs = (deps.offlineMaxHours ?? 72) * 3600_000;
  let online = false;
  let failures = 0;
  let timer: unknown = null;
  let nextRetryAt: number | null = null;
  let running: Promise<void> | null = null;
  let again = false;
  let paused: SyncStatus['paused'] = null;
  let unsubscribe: (() => void) | null = null;
  const listeners = new Set<() => void>();

  // งานเขียนฐานที่มีหลายคำสั่ง (transaction) ทำทีละงาน — กัน enqueue ซ้อนกับการ mark ผลของ sync
  let chain: Promise<unknown> = Promise.resolve();
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = chain.then(fn, fn);
    chain = p.catch(() => undefined);
    return p;
  }
  const notify = () => {
    for (const l of listeners) l();
  };

  async function clockOffset(): Promise<number | null> {
    const v = await getMeta(db, 'clockOffsetMs');
    return v === null ? null : Number(v);
  }

  async function gpsOf(g: Gps | null | undefined): Promise<Gps | null> {
    if (g !== undefined) return g;
    try {
      return (await deps.location?.current()) ?? null;
    } catch {
      return null; // GPS ล้มไม่ขวางการบันทึก
    }
  }

  async function insertFiles(files: NewFile[], clientEventId: string, tripId: string, now: number) {
    for (const f of files) {
      await db.runAsync(
        `INSERT INTO files (client_document_id, client_event_id, trip_id, kind, uri, mime, bytes, meta, state, created_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?)`,
        [
          deps.newId(),
          clientEventId,
          tripId,
          f.kind,
          f.uri,
          f.mime,
          f.bytes,
          f.meta ? JSON.stringify(f.meta) : null,
          now,
        ],
      );
    }
  }

  // ---------- บันทึกลง outbox ----------
  async function recordStopEvent(input: StopEventInput): Promise<string> {
    const now = clock.now();
    const at = input.occurredAt ?? now;
    const gps = await gpsOf(input.gps);
    const offset = await clockOffset();
    const clientEventId = deps.newId();
    const files = input.files ?? [];
    const body: DriverBatchEvent = {
      clientEventId,
      tripStopId: input.tripStopId,
      type: input.type,
      occurredAt: new Date(at).toISOString(),
      lat: gps?.lat ?? null,
      lng: gps?.lng ?? null,
      accuracyM: gps?.accuracyM ?? null,
      deviceClockOffsetMs: offset,
      attachmentsPending: files.length,
      ...(input.outcome !== undefined ? { outcome: input.outcome } : {}),
      ...(input.reasonCodeId !== undefined ? { reasonCodeId: input.reasonCodeId } : {}),
      ...(input.note !== undefined ? { note: input.note } : {}),
      ...(input.payload !== undefined ? { payload: input.payload } : {}),
      ...(input.pods !== undefined ? { pods: input.pods } : {}),
    };
    await serial(() =>
      db.withTransactionAsync(async () => {
        await db.runAsync(
          `INSERT INTO outbox (client_event_id, kind, trip_id, trip_stop_id, occurred_at, occurred_ms, body, state, created_ms)
           VALUES (?, 'event', ?, ?, ?, ?, ?, 'pending', ?)`,
          [
            clientEventId,
            input.tripId,
            input.tripStopId,
            body.occurredAt,
            at,
            JSON.stringify(body),
            now,
          ],
        );
        await insertFiles(files, clientEventId, input.tripId, now);
      }),
    );
    notify();
    kick();
    return clientEventId;
  }

  async function recordOdometer(input: OdometerInput): Promise<string> {
    const now = clock.now();
    const at = input.occurredAt ?? now;
    const clientEventId = deps.newId();
    const body: DriverOdometerReading = {
      clientEventId,
      vehicleId: input.vehicleId,
      tripId: input.tripId,
      readingKm: input.readingKm,
      occurredAt: new Date(at).toISOString(),
    };
    await serial(() =>
      db.withTransactionAsync(async () => {
        await db.runAsync(
          `INSERT INTO outbox (client_event_id, kind, trip_id, occurred_at, occurred_ms, body, state, created_ms)
           VALUES (?, 'odometerReading', ?, ?, ?, ?, 'pending', ?)`,
          [clientEventId, input.tripId, body.occurredAt, at, JSON.stringify(body), now],
        );
        if (input.file) await insertFiles([input.file], clientEventId, input.tripId, now);
      }),
    );
    notify();
    kick();
    return clientEventId;
  }

  // ---------- ส่ง ----------
  function scheduleRetry(retryAfterSec: number | null) {
    failures += 1;
    const base = BACKOFF_MS[Math.min(failures - 1, BACKOFF_MS.length - 1)]!;
    const delay = Math.max(base, (retryAfterSec ?? 0) * 1000);
    if (timer !== null) scheduler.clearTimeout(timer);
    nextRetryAt = clock.now() + delay;
    timer = scheduler.setTimeout(() => {
      timer = null;
      nextRetryAt = null;
      void syncNow();
    }, delay);
  }

  function clearRetry() {
    failures = 0;
    nextRetryAt = null;
    if (timer !== null) scheduler.clearTimeout(timer);
    timer = null;
  }

  async function markTransient(rows: OutboxRow[], e: unknown) {
    const err = JSON.stringify(errOf(e));
    for (const r of rows) {
      await db.runAsync(
        `UPDATE outbox SET state = 'pending', attempts = attempts + 1, last_error = ? WHERE seq = ? AND state = 'sending'`,
        [err, r.seq],
      );
    }
  }

  async function markFailed(seq: number, err: SyncError) {
    await db.runAsync(
      `UPDATE outbox SET state = 'failed', attempts = attempts + 1, last_error = ? WHERE seq = ?`,
      [JSON.stringify(err), seq],
    );
  }

  /** ส่ง rows เป็น batch เดียว — 4xx ถาวรทั้ง batch (เช่น 422 schema) → แยกส่งทีละรายการเพื่อหาตัวที่ผิด ไม่ให้ทั้ง batch failed */
  async function sendRows(rows: OutboxRow[]): Promise<Outcome> {
    const batch: DriverSyncBatch = {};
    for (const r of rows) {
      const b = JSON.parse(r.body) as DriverBatchEvent & DriverOdometerReading;
      if (r.kind === 'event') (batch.events ??= []).push(b);
      else (batch.odometerReadings ??= []).push(b);
    }
    const t0 = clock.now();
    let res: DriverSyncBatchResult;
    try {
      res = await transport.syncBatch(batch, deps.newId());
    } catch (e) {
      if (e instanceof UpgradeRequiredError || e instanceof SessionExpiredError) {
        await markTransient(rows, e);
        paused = e instanceof UpgradeRequiredError ? 'upgradeRequired' : 'sessionExpired';
        return 'paused';
      }
      if (e instanceof ApiProblemError && e.permanent) {
        if (rows.length > 1) {
          for (const r of rows) {
            const o = await sendRows([r]);
            if (o !== 'ok') {
              // ที่เหลือกลับเป็น pending (ยังไม่ได้ลอง)
              await db.runAsync(`UPDATE outbox SET state = 'pending' WHERE state = 'sending'`, []);
              return o;
            }
          }
          return 'ok';
        }
        await markFailed(rows[0]!.seq, errOf(e));
        return 'ok';
      }
      await markTransient(rows, e);
      scheduleRetry(e instanceof ApiProblemError ? e.retryAfterSec : null);
      return 'transient';
    }
    const t1 = clock.now();
    const server = Date.parse(res.serverTime);
    if (Number.isFinite(server)) {
      await setMeta(db, 'clockOffsetMs', String(Math.round(server - (t0 + t1) / 2)));
    }
    const byKey = new Map<string, DriverSyncResult>();
    for (const x of res.results) if (x.clientEventId) byKey.set(`${x.kind}:${x.clientEventId}`, x);
    let missing = 0;
    await serial(() =>
      db.withTransactionAsync(async () => {
        for (const r of rows) {
          const x = byKey.get(`${r.kind}:${r.client_event_id}`);
          if (!x) {
            missing += 1;
            await db.runAsync(
              `UPDATE outbox SET state = 'pending', attempts = attempts + 1 WHERE seq = ?`,
              [r.seq],
            );
          } else if (x.status === 'rejected') {
            const code = x.error?.code ?? 'rejected';
            const status = x.error?.status ?? 422;
            const e = new ApiProblemError({ type: 'about:blank', title: code, status, code });
            await markFailed(r.seq, errOf(e));
          } else {
            await db.runAsync(
              `UPDATE outbox SET state = 'synced', result_status = ?, server_id = ?, flags = ?, last_error = NULL, synced_ms = ?
               WHERE seq = ?`,
              [x.status, x.serverId, JSON.stringify(x.flags ?? []), clock.now(), r.seq],
            );
          }
        }
      }),
    );
    await setMeta(db, 'lastSyncMs', String(clock.now()));
    if (missing > 0) {
      scheduleRetry(null);
      return 'transient';
    }
    return 'ok';
  }

  async function sendEvents(): Promise<Outcome> {
    for (;;) {
      const rows = await db.getAllAsync<OutboxRow>(
        `SELECT * FROM outbox WHERE state = 'pending' ORDER BY occurred_ms, seq LIMIT ${BATCH_SIZE}`,
        [],
      );
      if (rows.length === 0) return 'ok';
      await serial(async () => {
        for (const r of rows)
          await db.runAsync(`UPDATE outbox SET state = 'sending' WHERE seq = ?`, [r.seq]);
      });
      const o = await sendRows(rows);
      notify();
      if (o !== 'ok') return o;
    }
  }

  async function sendFiles(): Promise<Outcome> {
    // event ที่อ้างถูก rejected / failed ถาวร → ไฟล์ส่งไม่ได้ (ไม่มี event ให้ผูก) — failed ตาม event
    await db.runAsync(
      `UPDATE files SET state = 'failed', last_error = ?
       WHERE state = 'queued' AND client_event_id IN (SELECT client_event_id FROM outbox WHERE state = 'failed')`,
      [
        JSON.stringify({
          code: 'event_failed',
          status: null,
          messageKey: 'problem.generic',
        } satisfies SyncError),
      ],
    );
    for (;;) {
      // ไฟล์ส่งหลัง event ที่อ้าง sync แล้วเท่านั้น (docs/04 E2.2 · docs/01 §5.5 "ไฟล์ส่งหลัง event เสมอ")
      const f = await db.getFirstAsync<FileRow & { server_id: string | null }>(
        `SELECT f.*, o.server_id FROM files f JOIN outbox o ON o.client_event_id = f.client_event_id
         WHERE f.state = 'queued' AND o.state = 'synced'
         ORDER BY o.occurred_ms, o.seq, f.created_ms LIMIT 1`,
        [],
      );
      if (!f) return 'ok';
      await db.runAsync(`UPDATE files SET state = 'uploading' WHERE client_document_id = ?`, [
        f.client_document_id,
      ]);
      try {
        const r = await transport.uploadFile({
          clientDocumentId: f.client_document_id,
          clientEventId: f.client_event_id,
          eventServerId: f.server_id,
          kind: f.kind,
          uri: f.uri,
          mime: f.mime,
          bytes: f.bytes,
          meta: f.meta ? (JSON.parse(f.meta) as Record<string, unknown>) : null,
        });
        await db.runAsync(
          `UPDATE files SET state = 'uploaded', document_id = ?, last_error = NULL, uploaded_ms = ? WHERE client_document_id = ?`,
          [r.documentId, clock.now(), f.client_document_id],
        );
        notify();
      } catch (e) {
        const permanent =
          e instanceof ApiProblemError && e.permanent && !(e instanceof SessionExpiredError);
        await db.runAsync(
          `UPDATE files SET state = ?, attempts = attempts + 1, last_error = ? WHERE client_document_id = ?`,
          [permanent ? 'failed' : 'queued', JSON.stringify(errOf(e)), f.client_document_id],
        );
        notify();
        if (permanent) continue;
        if (e instanceof UpgradeRequiredError || e instanceof SessionExpiredError) {
          paused = e instanceof UpgradeRequiredError ? 'upgradeRequired' : 'sessionExpired';
          return 'paused';
        }
        scheduleRetry(e instanceof ApiProblemError ? e.retryAfterSec : null);
        return 'transient';
      }
    }
  }

  async function runOnce(): Promise<void> {
    if (paused) return;
    online = await network.isOnline();
    if (!online) return;
    const o = await sendEvents();
    if (o !== 'ok') return;
    const f = await sendFiles();
    if (f === 'ok') clearRetry();
  }

  /** ส่งทันที (single-flight — เรียกซ้อนระหว่างส่ง = ส่งรอบใหม่อีกครั้งหลังรอบนี้จบ) */
  function syncNow(): Promise<void> {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          again = false;
          await runOnce();
        } while (again && !paused && nextRetryAt === null);
      } finally {
        running = null;
        notify();
      }
    })();
    return running;
  }

  /** บันทึกใหม่ → ส่งทันทีถ้าไม่ได้อยู่ระหว่างรอ backoff */
  function kick() {
    if (nextRetryAt === null && !paused) void syncNow();
  }

  return {
    recordStopEvent,
    recordOdometer,
    syncNow,

    /**
     * เปิดแอป: รายการที่ค้าง `sending` / `uploading` (แอปถูกฆ่าระหว่างส่ง) กลับเป็นคิว — server idempotent จึงส่งซ้ำได้
     * แล้วฟังเครือข่าย: กลับมาออนไลน์ = ส่งทันที (ไม่ต้องรอ backoff)
     */
    async start(): Promise<void> {
      await db.runAsync(`UPDATE outbox SET state = 'pending' WHERE state = 'sending'`, []);
      await db.runAsync(`UPDATE files SET state = 'queued' WHERE state = 'uploading'`, []);
      unsubscribe?.();
      unsubscribe = network.subscribe((on) => {
        online = on;
        notify();
        if (on) {
          clearRetry();
          void syncNow();
        }
      });
      await syncNow();
    },

    stop(): void {
      unsubscribe?.();
      unsubscribe = null;
      if (timer !== null) scheduler.clearTimeout(timer);
      timer = null;
      nextRetryAt = null;
    },

    /** login ใหม่ / ติดตั้งเวอร์ชันใหม่แล้ว → ส่งต่อ */
    resume(): Promise<void> {
      paused = null;
      clearRetry();
      return syncNow();
    },

    /** M17 "ส่งซ้ำ": failed → pending (รวมไฟล์ของรายการนั้น) · ไม่ระบุ = ทุกรายการที่ failed */
    async retryFailed(clientEventIds?: string[]): Promise<void> {
      await serial(() =>
        db.withTransactionAsync(async () => {
          const where = clientEventIds
            ? `AND client_event_id IN (${clientEventIds.map(() => '?').join(',')})`
            : '';
          const ids = clientEventIds ?? [];
          await db.runAsync(
            `UPDATE outbox SET state = 'pending' WHERE state = 'failed' ${where}`,
            ids,
          );
          await db.runAsync(
            `UPDATE files SET state = 'queued' WHERE state = 'failed' ${where}`,
            ids,
          );
        }),
      );
      clearRetry();
      notify();
      await syncNow();
    },

    onChange(cb: () => void): () => void {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },

    async status(): Promise<SyncStatus> {
      const now = clock.now();
      const o = await db.getFirstAsync<{ pending: number; failed: number; oldest: number | null }>(
        `SELECT
           COALESCE(SUM(CASE WHEN state IN ('pending', 'sending') THEN 1 ELSE 0 END), 0) AS pending,
           COALESCE(SUM(CASE WHEN state = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
           MIN(CASE WHEN state IN ('pending', 'sending') THEN created_ms END) AS oldest
         FROM outbox WHERE state != 'synced'`,
        [],
      );
      const f = await db.getFirstAsync<{
        pending: number;
        failed: number;
        bytes: number;
        oldest: number | null;
      }>(
        `SELECT
           COALESCE(SUM(CASE WHEN state IN ('queued', 'uploading') THEN 1 ELSE 0 END), 0) AS pending,
           COALESCE(SUM(CASE WHEN state = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
           COALESCE(SUM(CASE WHEN state IN ('queued', 'uploading') THEN bytes ELSE 0 END), 0) AS bytes,
           MIN(CASE WHEN state IN ('queued', 'uploading') THEN created_ms END) AS oldest
         FROM files WHERE state != 'uploaded'`,
        [],
      );
      const lastSync = await getMeta(db, 'lastSyncMs');
      const lastSyncAt = lastSync === null ? null : Number(lastSync);
      const oldest = Math.min(o?.oldest ?? Infinity, f?.oldest ?? Infinity);
      const since = Number.isFinite(oldest) ? Math.max(oldest, lastSyncAt ?? 0) : null;
      const unsentMs = since === null ? 0 : Math.max(0, now - since);
      const bytes = f?.bytes ?? 0;
      return {
        online,
        pending: o?.pending ?? 0,
        failed: o?.failed ?? 0,
        pendingFiles: f?.pending ?? 0,
        failedFiles: f?.failed ?? 0,
        pendingFileBytes: bytes,
        fileWarning: bytes >= FILE_WARN_BYTES,
        unsentHours: Math.floor(unsentMs / 3600_000),
        offlineWarning: unsentMs >= offlineMaxMs,
        nextRetryAt,
        paused,
        clockOffsetMs: await clockOffset(),
        lastSyncAt,
      };
    },

    /** รายการในคิว (M17) — ค้าง/ส่งไม่ได้ก่อน แล้วที่ส่งแล้วล่าสุด */
    async items(o: { includeSynced?: boolean; limit?: number } = {}): Promise<OutboxItem[]> {
      const rows = await db.getAllAsync<OutboxRow>(
        `SELECT * FROM outbox ${o.includeSynced ? '' : `WHERE state != 'synced'`}
         ORDER BY CASE state WHEN 'failed' THEN 0 WHEN 'sending' THEN 1 WHEN 'pending' THEN 1 ELSE 2 END,
                  occurred_ms DESC, seq DESC
         LIMIT ?`,
        [o.limit ?? 200],
      );
      return rows.map((r) => ({
        clientEventId: r.client_event_id,
        kind: r.kind,
        tripId: r.trip_id,
        tripStopId: r.trip_stop_id,
        occurredAt: r.occurred_at,
        state: r.state,
        attempts: r.attempts,
        error: r.last_error ? (JSON.parse(r.last_error) as SyncError) : null,
        resultStatus: r.result_status,
        serverId: r.server_id,
        flags: r.flags ? (JSON.parse(r.flags) as string[]) : [],
        body: JSON.parse(r.body) as OutboxItem['body'],
      }));
    },

    /** อัปเดตสถานะเที่ยวจาก /today (ใช้ตัดสินว่าเที่ยวปิดแล้วหรือยัง — สำหรับ purge) */
    async observeTrips(trips: { id: string; status: string }[]): Promise<void> {
      const now = clock.now();
      await serial(() =>
        db.withTransactionAsync(async () => {
          for (const t of trips) {
            const closed = CLOSED_TRIP.has(t.status);
            await db.runAsync(
              `INSERT INTO trip_seen (trip_id, status, last_seen_ms, closed_ms) VALUES (?, ?, ?, ?)
               ON CONFLICT (trip_id) DO UPDATE SET status = excluded.status, last_seen_ms = excluded.last_seen_ms,
                 closed_ms = CASE WHEN excluded.closed_ms IS NULL THEN NULL ELSE COALESCE(trip_seen.closed_ms, excluded.closed_ms) END`,
              [t.id, t.status, now, closed ? now : null],
            );
          }
        }),
      );
    },

    /**
     * DRV-069: ลบเที่ยวที่ปิดแล้ว ≥ 7 วัน และ sync ครบ (ทุกรายการ synced + ทุกไฟล์ uploaded) ออกจากเครื่อง
     * เที่ยวที่หายจาก /today (นอกช่วง ±1 วัน) นาน ≥ 7 วัน นับเป็นปิด · รายการที่ค้าง/ส่งไม่ได้ ไม่ลบเด็ดขาด
     */
    async purge(): Promise<{ trips: number; items: number; files: number }> {
      const cutoff = clock.now() - PURGE_AFTER_MS;
      const due = await db.getAllAsync<{ trip_id: string }>(
        `SELECT trip_id FROM trip_seen t
         WHERE (t.closed_ms IS NOT NULL AND t.closed_ms <= ?) OR t.last_seen_ms <= ?`,
        [cutoff, cutoff],
      );
      let trips = 0;
      let items = 0;
      let files = 0;
      const uris: string[] = [];
      for (const { trip_id } of due) {
        const busy = await db.getFirstAsync<{ n: number }>(
          `SELECT (SELECT COUNT(*) FROM outbox WHERE trip_id = ? AND state != 'synced')
                + (SELECT COUNT(*) FROM files WHERE trip_id = ? AND state != 'uploaded') AS n`,
          [trip_id, trip_id],
        );
        if ((busy?.n ?? 0) > 0) continue;
        await serial(() =>
          db.withTransactionAsync(async () => {
            const fs = await db.getAllAsync<{ uri: string }>(
              `SELECT uri FROM files WHERE trip_id = ?`,
              [trip_id],
            );
            uris.push(...fs.map((x) => x.uri));
            files += (await db.runAsync(`DELETE FROM files WHERE trip_id = ?`, [trip_id])).changes;
            items += (await db.runAsync(`DELETE FROM outbox WHERE trip_id = ?`, [trip_id])).changes;
            await db.runAsync(`DELETE FROM trip_seen WHERE trip_id = ?`, [trip_id]);
          }),
        );
        trips += 1;
      }
      await db.runAsync(`DELETE FROM today_cache WHERE fetched_ms <= ?`, [cutoff]);
      for (const u of uris) await deps.removeFile?.(u).catch(() => undefined);
      return { trips, items, files };
    },
  };
}

export type SyncEngine = ReturnType<typeof createSyncEngine>;
