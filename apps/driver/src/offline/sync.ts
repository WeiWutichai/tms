import {
  ApiProblemError,
  NetworkError,
  RefreshRefusedError,
  SessionExpiredError,
  UpgradeRequiredError,
} from '../api/errors';
import type {
  DriverBatchEvent,
  DriverDiscardItem,
  DriverDvirItem,
  DriverDvirOverrideItem,
  DriverExpenseItem,
  DriverIssueItem,
  DriverOdometerReading,
  DriverSyncBatch,
  DriverTripResponseItem,
  OutboxKind,
  DriverSyncBatchResult,
  DriverSyncResult,
  StopEventType,
  StopOutcome,
} from '../api/types';
import type { MessageKey } from '../i18n';
import { getMeta, setMeta, type SqlDb } from './db';

/**
 * Outbox engine ของแอปคนขับ (P2D-ST3-T01 — docs/04 E1 Outbox, E2.2 Offline-first, J Mobile · spec/04 DRV-060–075)
 *
 * - ทุกการกระทำบันทึกลง SQLite ในเครื่องก่อน (optimistic) แล้วส่งเมื่อออนไลน์: `pending → sending → synced / failed`
 * - ส่งเรียงตาม `occurredAt` ทีละ batch ≤ 50 (server รับ ≤ 100 — DR-14) ผ่าน `POST /v1/driver/events` (207 ต่อรายการ)
 * - ทุกรายการมี `clientEventId` (UUIDv4) + `occurredAt` (เวลาเครื่อง) + lat/lng/accuracyM (null เมื่อไม่มีพิกัด)
 *   + `deviceClockOffsetMs` = เวลาเครื่อง − เวลา server (server ใช้ `occurredAt − offset` ตรวจช่วงคิว · ไม่แก้ค่าที่เก็บ — DR-13)
 * - server idempotent ต่อ `clientEventId` → ส่งซ้ำ (เน็ตหลุดกลางทาง / แอปถูกฆ่า / หมดเวลา) ได้ผล `duplicate` = ไม่ซ้ำ ไม่หาย
 * - ล้มชั่วคราว (เน็ต / หมดเวลา / 5xx / 408 / 429) → backoff 5 วิ → 30 วิ → 2 นาที → 5 นาที ไม่จำกัดครั้ง (DRV-065)
 * - 4xx ของตัวข้อมูล (400 / 413 / 422) → แยกส่งทีละรายการ ตัวที่ผิด `failed` + เหตุผล (ยังอยู่ในเครื่อง กด "ส่งซ้ำ" ได้)
 *   4xx ระดับคำขอ (401 ที่ไม่ใช่ S5 / 403 / 404 / 409 / อื่น ๆ) → หยุดทั้งคิว (`blocked` + เหตุผล) แล้วลองใหม่ตาม backoff — ไม่มีรายการ failed
 *   S5 (refresh ไม่ผ่าน) / 426 / session คนละบริษัทกับฐาน → หยุดจน `resume()`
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
  /** บันทึกที่ server ว่าคนขับยืนยันไม่ส่งรายการนี้ — ส่งในนามคนขับเจ้าของคิวเท่านั้น */
  discardItem?(item: DriverDiscardItem): Promise<void>;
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
  /** DR-22: แบนเนอร์เมื่อส่งข้อมูลไม่ได้นานเกินนี้ — ค่าก่อนได้ค่าตั้งของบริษัท (`applySettings`) · ค่าเริ่ม 72 */
  offlineMaxHours?: number;
  /** tenant ของฐานนี้ (DRV-103) — คู่กับ `sessionTenant` : session คนละบริษัท → หยุดส่ง */
  tenantId?: string;
  /** tenant ของ session ปัจจุบัน (เช่น `api.sessionTenant`) */
  sessionTenant?: () => Promise<string | null>;
  /**
   * คนขับของ session ที่ใช้ engine นี้ (DRV-254) — บันทึกเป็นเจ้าของรายการ · ส่งเฉพาะรายการของคนนี้
   * ฐานมีรายการค้างของคนอื่น → `foreignOwner` · ไม่ส่ง = ไม่ตรวจเจ้าของ (test เดิมของ outbox)
   */
  driverId?: string;
  /** รอคำตอบ sync batch นานสุด (ms) — ค่าเริ่ม 60 วิ (ชั้น API มี timeout 30 วิ อยู่แล้ว นี่คือกันชั้นสุดท้าย) */
  requestTimeoutMs?: number;
  /** รออัปโหลดไฟล์นานสุด (ms) — ค่าเริ่ม 5 นาที */
  uploadTimeoutMs?: number;
}

/** บันทึกลงฐานที่มีรายการค้างของคนขับคนอื่น (DRV-254) — UI ต้องไม่ใช้ engine นี้ */
export class ForeignQueueError extends Error {
  override name = 'ForeignQueueError';
}

/** บริษัทปิด `driverApp.offlineEnabled` และไม่มีเน็ต — รับ/ปฏิเสธ/เริ่มงานใหม่ไม่ได้ (หลักฐานของงานที่ทำอยู่เข้าคิวเสมอ ไม่ปฏิเสธ) */
export class OfflineDisabledError extends Error {
  override name = 'OfflineDisabledError';
}

const META_OFFLINE_HOURS = 'offlineMaxHours';
const META_OFFLINE_ENABLED = 'offlineEnabled';

export const BATCH_SIZE = 50;
export const BACKOFF_MS = [5_000, 30_000, 120_000, 300_000] as const;
/** docs/04 J: ไฟล์ค้างส่ง ≥ 500 MB → เตือน */
export const FILE_WARN_BYTES = 500 * 1024 * 1024;
/** DRV-069: ลบเที่ยวที่ปิดและ sync ครบแล้วหลัง 7 วัน */
export const PURGE_AFTER_MS = 7 * 24 * 3600_000;
/** เตือนล่วงหน้าก่อนครบ offlineMaxHours (DR-22 ไม่ระบุ — DECISION: 12 ชม.) */
export const OFFLINE_SOON_BEFORE_MS = 12 * 3600_000;
/** review 12 ธ.ค. M-1: purge เรียกหลังดึง /today สำเร็จ — ไม่ถี่กว่านี้ (งานอ่าน/ลบหลายคำสั่ง ไม่ต้องทำทุกรอบ poll) */
export const PURGE_EVERY_MS = 6 * 3600_000;
const META_LAST_PURGE = 'lastPurgeMs';
/**
 * meta ที่อยู่ต่อเมื่อเจ้าของฐานเปลี่ยน (review 12 ธ.ค. M-2): ของ engine / ของเครื่อง / ค่าตั้งของบริษัท — key อื่นทั้งหมดเป็นข้อมูลของ
 * คนขับคนก่อน (โปรไฟล์ `me.cache` · ข้อความ `inbox.*` รวม "อ่านทั้งหมด" ที่ค้างส่ง · เงินเบิก `ops.expenses` · งานที่รับทราบ ฯลฯ) → ลบ
 * (รายการอนุญาต ไม่ใช่รายการห้าม — key ใหม่ที่จอเพิ่มภายหลังถูกลบโดยปริยาย)
 */
export const OWNER_CHANGE_KEEP_META = [
  'ownerDriverId',
  'clockOffsetMs',
  'offlineMaxHours',
  'offlineEnabled',
  'recovery',
  META_LAST_PURGE,
] as const;
const CLOSED_TRIP = new Set(['COMPLETED', 'COSTED', 'SETTLED', 'CANCELLED']);
/** 4xx ที่เป็นปัญหาของตัวข้อมูล → แยกหาตัวที่ผิด · 4xx อื่นเป็นปัญหาระดับคำขอ/บัญชี → หยุดทั้งคิว */
const ITEM_LEVEL_4XX = new Set([400, 413, 422]);
/** ไฟล์: 415 (ชนิดไฟล์) ก็เป็นปัญหาของไฟล์นั้นเอง */
const FILE_LEVEL_4XX = new Set([400, 413, 415, 422]);

/** 4xx ที่ไม่ใช่ความผิดของรายการ (สิทธิ์/บัญชี/ชั่วคราว) — ทิ้งไม่ได้ ต้องส่งใหม่ */
const NEVER_DISCARD_4XX = new Set([401, 403, 408, 429]);

/**
 * รายการที่คนขับยืนยันไม่ส่งได้ (ข้อยกเว้นแคบของ DRV-220):
 * - ใบตรวจรถที่ server ไม่รับ (404 = ใบเก่าที่รถ/เที่ยวไม่ใช่ของคนขับแล้ว · 422) และคำขอออกรถที่อ้างใบซึ่งไม่ส่งแล้ว
 * - รายการค่าใช้จ่ายที่ server ปฏิเสธถาวร (4xx ที่ไม่ใช่ 401/403/408/429 — UAT 13 ธ.ค. 2569 เช่น `vehicle_required`)
 * server ตรวจซ้ำก่อนรับ · ชนิดอื่น (event หน้างาน / เลขไมล์ / แจ้งปัญหา / รับงาน) และไฟล์ = ไม่มีทางทิ้ง
 */
export function canDiscard(
  r: { kind: string; state: string; error: SyncError | null },
  dvirGone: boolean,
): boolean {
  const status = r.error?.status;
  if (r.state !== 'failed' || typeof status !== 'number') return false;
  if (r.kind === 'expense') return status >= 400 && status < 500 && !NEVER_DISCARD_4XX.has(status);
  if (status !== 422 && status !== 404) return false;
  return r.kind === 'dvirReport' || (r.kind === 'dvirOverride' && dvirGone);
}

export interface NewFile {
  /**
   * id ฝั่งเครื่องของไฟล์ (UUIDv4) — ส่ง = ใช้ค่านี้ (หลักฐานใน `pods[]` / `payload.photoDocumentIds` อ้างไฟล์ก่อนอัปโหลดได้
   * ด้วย id นี้ — P2D-ST2-T04) · ไม่ส่ง = สร้างใหม่
   */
  clientDocumentId?: string;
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
  /** DEPART แรกของเที่ยวที่ยังไม่เริ่ม — ออฟไลน์ทำไม่ได้เมื่อบริษัทปิด `offlineEnabled` */
  startsWork?: boolean;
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
  /** ช่อง + รหัสที่ server ปฏิเสธ (ผลต่อรายการของ 207 / problem ของทั้งคำขอ) — ใช้บอกเหตุผลเจาะจง (`itemErr.<code>`) · ไม่เก็บข้อความ */
  errors?: { field: string; code: string }[];
}

/** เก็บไม่เกินนี้ต่อรายการ (กันแถวในฐานบวม) */
const MAX_ERROR_FIELDS = 5;
function fieldErrors(p: { errors?: unknown }): Pick<SyncError, 'errors'> {
  if (!Array.isArray(p.errors)) return {};
  const errors = p.errors
    .filter(
      (x): x is { field: string; code: string } =>
        !!x && typeof x === 'object' && typeof x.field === 'string' && typeof x.code === 'string',
    )
    .slice(0, MAX_ERROR_FIELDS)
    .map((x) => ({ field: x.field.slice(0, 120), code: x.code.slice(0, 64) }));
  return errors.length ? { errors } : {};
}

/** รายการชนิดใหม่ของ outbox (lane mops — DR-24) → ชื่อ array ใน body ของ `POST /v1/driver/events` */
export const OPS_BATCH_KEY = {
  issue: 'issues',
  expense: 'expenses',
  dvirReport: 'dvirReports',
  dvirOverride: 'dvirOverrides',
  tripResponse: 'tripResponses',
} as const satisfies Partial<Record<OutboxKind, keyof DriverSyncBatch>>;
export type OpsKind = keyof typeof OPS_BATCH_KEY;
export interface OpsBody {
  issue: DriverIssueItem;
  expense: DriverExpenseItem;
  dvirReport: DriverDvirItem;
  dvirOverride: DriverDvirOverrideItem;
  tripResponse: DriverTripResponseItem;
}

export interface OpsItemInput<K extends OpsKind> {
  kind: K;
  tripId?: string | null;
  /** เวลาที่ทำจริง (epoch ms) — ไม่ส่ง = ตอนนี้ */
  occurredAt?: number;
  /** ส่ง = ใช้ค่านี้ (null = ไม่มีพิกัด) · ไม่ส่ง = ถาม LocationProvider */
  gps?: Gps | null;
  files?: NewFile[];
  /** สร้าง body ที่ส่งจริงจาก id/เวลา/พิกัดที่ engine กำหนด */
  body: (x: {
    clientEventId: string;
    occurredAt: string;
    gps: Gps | null;
    deviceClockOffsetMs: number | null;
  }) => OpsBody[K];
}

/** ผลเฉพาะชนิดจาก server (เลขอ้างอิง / ผลตรวจรถ / สถานะค่าใช้จ่าย) */
export type OutboxExtra = Pick<DriverSyncResult, 'issue' | 'expense' | 'dvir'>;

export interface OutboxItem {
  clientEventId: string;
  kind: OutboxKind;
  tripId: string | null;
  tripStopId: string | null;
  occurredAt: string;
  state: 'pending' | 'sending' | 'synced' | 'failed';
  attempts: number;
  error: SyncError | null;
  resultStatus: string | null;
  serverId: string | null;
  flags: string[];
  body: DriverBatchEvent | DriverOdometerReading | OpsBody[OpsKind];
  /** ผลเฉพาะชนิด (ได้หลัง sync) */
  extra: OutboxExtra | null;
}

/**
 * `foreignOwner` (DRV-254): ฐานนี้มีรายการค้างของคนขับคนอื่น — หยุดถาวรสำหรับ engine ตัวนี้ (resume / retry / ส่งซ้ำ ไม่ปลด)
 * ไม่ส่งด้วย token ของคนขับปัจจุบัน และไม่รับบันทึกใหม่ (กันรายการสองคนปนกัน) — คนขับเจ้าของ login กลับมาแล้วส่งต่อได้
 */
export type PauseReason =
  'sessionExpired' | 'upgradeRequired' | 'tenantMismatch' | 'blocked' | 'foreignOwner';

export interface SyncStatus {
  online: boolean;
  pending: number;
  failed: number;
  pendingFiles: number;
  failedFiles: number;
  pendingFileBytes: number;
  /** docs/04 J: ไฟล์ค้าง ≥ 500 MB */
  fileWarning: boolean;
  /** อายุ (ชม.) ของรายการ/ไฟล์ค้างที่เก่าที่สุด ตามเวลา server (หัก offset นาฬิกา) */
  unsentHours: number;
  /** DR-22 / DRV-074: แบนเนอร์ "ไม่ได้ส่งข้อมูลมา X ชม." ที่ offlineMaxHours — ไม่หยุดบันทึก */
  offlineWarning: boolean;
  /** เตือนล่วงหน้า 12 ชม. ก่อนครบ offlineMaxHours */
  offlineWarningSoon: boolean;
  nextRetryAt: number | null;
  paused: PauseReason | null;
  /** เหตุผลของการหยุด (`blocked`) */
  pauseError: SyncError | null;
  /** เวลาเครื่อง − เวลา server (ms) */
  clockOffsetMs: number | null;
  lastSyncAt: number | null;
}

export interface SignOutCheck {
  /** ไม่มีอะไรค้างในเครื่อง → ออกจากระบบ/สลับบริษัทได้โดยไม่ต้องเตือน */
  safe: boolean;
  pending: number;
  failed: number;
  pendingFiles: number;
  failedFiles: number;
}

interface OutboxRow {
  seq: number;
  client_event_id: string;
  kind: OutboxKind;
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
  result_extra?: string | null;
  discarded_ms?: number | null;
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
    return {
      code: e.code,
      status: e.status,
      messageKey: e.messageKey,
      ...fieldErrors(e.problem),
    };
  if (e instanceof NetworkError) return { code: 'network', status: null, messageKey: e.messageKey };
  return { code: 'client_error', status: null, messageKey: 'apiErr.generic' };
}

export function createSyncEngine(deps: SyncDeps) {
  const { db, transport, clock, network, scheduler } = deps;
  let offlineMaxMs = (deps.offlineMaxHours ?? 72) * 3600_000;
  /** docs/04 E1 "มีผล session ถัดไป": ใช้ค่าที่จำไว้ตอนเปิดแอป (ไม่มี = ค่าแรกจาก server) ตลอด session · ปิด → เปิด มีผลทันที */
  let offlineEnabled = true;
  let offlineEnabledLocked = false;
  const requestTimeoutMs = deps.requestTimeoutMs ?? 60_000;
  const uploadTimeoutMs = deps.uploadTimeoutMs ?? 300_000;
  let online = false;
  let failures = 0;
  let timer: unknown = null;
  let nextRetryAt: number | null = null;
  let running: Promise<void> | null = null;
  let again = false;
  /** เน็ตกลับมาระหว่างรอบที่กำลังส่ง (คำขออาจค้างกับเครือข่ายเดิม) → จบรอบแล้วส่งใหม่ทันที */
  let kickAfterRun = false;
  let paused: PauseReason | null = null;
  let pauseError: SyncError | null = null;
  let unsubscribe: (() => void) | null = null;
  /** review 12 ธ.ค. L-2: `stop()` แล้ว (S5 / ออกจากระบบ — ฐานกำลังจะปิด) → ไม่เริ่มรอบใหม่ ไม่ตั้ง timer อีก จน `start()` */
  let stopped = false;
  const listeners = new Set<() => void>();

  // งานเขียนฐานที่มีหลายคำสั่ง (transaction) ทำทีละงาน — กัน enqueue ซ้อนกับการ mark ผลของ sync / purge
  let chain: Promise<unknown> = Promise.resolve();
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = chain.then(fn, fn);
    chain = p.catch(() => undefined);
    return p;
  }
  const notify = () => {
    for (const l of listeners) l();
  };

  function pause(reason: PauseReason, err: SyncError | null = null) {
    paused = reason;
    pauseError = err;
  }

  /** รอผลไม่เกิน ms — เกิน = NetworkError (ผลที่มาช้าถูกทิ้ง: server idempotent จึงส่งซ้ำได้) */
  function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
    let h: unknown = null;
    return Promise.race([
      p,
      new Promise<never>((_, reject) => {
        h = scheduler.setTimeout(() => reject(new NetworkError(new Error('sync timeout'))), ms);
      }),
    ]).finally(() => scheduler.clearTimeout(h));
  }

  async function clockOffset(): Promise<number | null> {
    const v = await getMeta(db, 'clockOffsetMs');
    return v === null ? null : Number(v);
  }

  /** ลบไฟล์รูปในเครื่อง (ลบไม่ได้ = ข้าม — ไม่ทำให้งานหลักล้ม) */
  async function removeFiles(uris: string[]): Promise<void> {
    for (const u of new Set(uris)) await deps.removeFile?.(u).catch(() => undefined);
  }

  async function gpsOf(g: Gps | null | undefined): Promise<Gps | null> {
    if (g !== undefined) return g;
    try {
      return (await deps.location?.current()) ?? null;
    } catch {
      return null; // GPS ล้มไม่ขวางการบันทึก
    }
  }

  async function insertFiles(
    files: NewFile[],
    clientEventId: string,
    tripId: string | null,
    now: number,
  ) {
    for (const f of files) {
      await db.runAsync(
        `INSERT INTO files (client_document_id, client_event_id, trip_id, kind, uri, mime, bytes, meta, state, created_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?)`,
        [
          f.clientDocumentId ?? deps.newId(),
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

  // ---------- เจ้าของคิว (DRV-254) ----------
  /** รายการ + ไฟล์ที่ยังไม่ส่งของคนอื่น (หรือไม่รู้เจ้าของ) — ไฟล์ของ event ที่ synced แล้วแต่รูปยังไม่ขึ้นก็นับ */
  async function foreignUnsent(): Promise<number> {
    if (!deps.driverId) return 0;
    const r = await db.getFirstAsync<{ n: number }>(
      `SELECT
         (SELECT COUNT(*) FROM outbox WHERE state != 'synced' AND discarded_ms IS NULL AND (driver_id IS NULL OR driver_id != ?))
       + (SELECT COUNT(*) FROM files f LEFT JOIN outbox o ON o.client_event_id = f.client_event_id
          WHERE f.state != 'uploaded' AND (o.driver_id IS NULL OR o.driver_id != ?)) AS n`,
      [deps.driverId, deps.driverId],
    );
    return r?.n ?? 0;
  }

  /**
   * ตรวจเจ้าของก่อนส่ง/บันทึก: ฐานยังไม่มีเจ้าของ หรือเป็นของคนนี้ = ผ่าน · ของคนอื่นแต่ไม่มีอะไรค้าง = รับเป็นเจ้าของ
   * ของคนอื่นและมีค้าง = `foreignOwner` (หยุดถาวรใน engine นี้)
   */
  async function checkOwner(): Promise<boolean> {
    if (!deps.driverId) return true;
    if (paused === 'foreignOwner') return false;
    const owner = await getMeta(db, 'ownerDriverId');
    if (owner !== deps.driverId) {
      if ((await foreignUnsent()) > 0) {
        pause('foreignOwner');
        notify();
        return false;
      }
      // เปลี่ยนเจ้าของ (คิวของคนก่อนส่งครบแล้ว) — ล้างข้อมูลที่เหลือของคนก่อน: งานวันนี้ / เที่ยวที่เห็น / แถวที่ส่งแล้ว
      // review 12 ธ.ค.: + ไฟล์รูปที่อัปโหลดแล้ว (M-1) · cache โปรไฟล์/ข้อความ/เงินเบิก/"อ่านทั้งหมด" ที่ค้างส่งใน meta (M-2) · จุด GPS ที่ไม่ได้ส่ง (L-3)
      // ฐานที่ยังไม่มีเจ้าของ (owner = null): ล้างเฉพาะ meta + จุด GPS ของคนอื่น (แถวที่ส่งแล้ว/งานวันนี้คงตามเดิม)
      const uris: string[] = [];
      const keep = OWNER_CHANGE_KEEP_META.map(() => '?').join(',');
      const me = deps.driverId;
      await serial(() =>
        db.withTransactionAsync(async () => {
          if (owner !== null) {
            const fs = await db.getAllAsync<{ uri: string }>(
              `SELECT uri FROM files WHERE state = 'uploaded'`,
              [],
            );
            uris.push(...fs.map((x) => x.uri));
            await db.runAsync(`DELETE FROM files WHERE state = 'uploaded'`, []);
            // แถวที่ส่งแล้วเฉพาะที่ไม่มีไฟล์ค้าง (ไฟล์ค้างต้องมี event ให้ผูก — ป้องกันซ้ำแม้ foreignUnsent ตรวจแล้ว)
            await db.runAsync(
              `DELETE FROM outbox WHERE (state = 'synced' OR discarded_ms IS NOT NULL)
               AND client_event_id NOT IN (SELECT client_event_id FROM files WHERE state != 'uploaded')`,
              [],
            );
            await db.runAsync(`DELETE FROM today_cache`, []);
            await db.runAsync(`DELETE FROM trip_seen`, []);
          }
          await db.runAsync(`DELETE FROM meta WHERE k NOT IN (${keep})`, [
            ...OWNER_CHANGE_KEEP_META,
          ]);
          await db.runAsync(`DELETE FROM positions WHERE driver_id IS NULL OR driver_id != ?`, [
            me,
          ]);
          await setMeta(db, 'ownerDriverId', me);
        }),
      );
      // ไฟล์ที่ยังมีแถวค้างอ้างอยู่ (ไม่ควรมี — foreignUnsent ตรวจแล้ว) ไม่ลบ
      const left = new Set(
        (await db.getAllAsync<{ uri: string }>(`SELECT uri FROM files`, [])).map((x) => x.uri),
      );
      await removeFiles(uris.filter((u) => !left.has(u)));
    } else if ((await foreignUnsent()) > 0) {
      // แถวที่ไม่รู้เจ้าของ/ของคนอื่นปนอยู่ — ชั้นที่สอง (ไม่ควรเกิด)
      pause('foreignOwner');
      notify();
      return false;
    }
    return true;
  }

  async function assertOwner(): Promise<void> {
    if (!(await checkOwner())) throw new ForeignQueueError('outbox belongs to another driver');
  }

  // ---------- ค่าตั้งออฟไลน์ของบริษัท (จาก /driver/today appSettings — จำในฐานของ tenant ใช้ได้ตอนออฟไลน์) ----------
  const setOfflineHours = (h: number) => {
    if (Number.isFinite(h) && h > 0) offlineMaxMs = h * 3600_000;
  };
  async function loadSettings(): Promise<void> {
    const h = await getMeta(db, META_OFFLINE_HOURS);
    if (h !== null) setOfflineHours(Number(h));
    const e = await getMeta(db, META_OFFLINE_ENABLED);
    if (e !== null && !offlineEnabledLocked) {
      offlineEnabled = e !== '0';
      offlineEnabledLocked = true;
    }
  }
  async function applySettings(s: {
    offlineEnabled?: boolean;
    offlineMaxHours?: number;
  }): Promise<void> {
    if (typeof s.offlineMaxHours === 'number') {
      const was = offlineMaxMs;
      setOfflineHours(s.offlineMaxHours);
      await setMeta(db, META_OFFLINE_HOURS, String(s.offlineMaxHours));
      if (was !== offlineMaxMs) notify();
    }
    if (typeof s.offlineEnabled === 'boolean') {
      if (!offlineEnabledLocked || s.offlineEnabled) offlineEnabled = s.offlineEnabled;
      offlineEnabledLocked = true;
      await setMeta(db, META_OFFLINE_ENABLED, s.offlineEnabled ? '1' : '0');
    }
  }

  async function assertCanStartWork(): Promise<void> {
    if (offlineEnabled) return;
    // อ่านสถานะเน็ตไม่ได้ = ให้ทำได้ (ไม่ล็อกคนขับเพราะ OS ตอบผิด)
    if (!(await network.isOnline().catch(() => true)))
      throw new OfflineDisabledError('starting work offline is disabled by the company');
  }

  // ---------- บันทึกลง outbox ----------
  async function recordStopEvent(input: StopEventInput): Promise<string> {
    await assertOwner();
    if (input.startsWork) await assertCanStartWork();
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
          `INSERT INTO outbox (client_event_id, kind, trip_id, trip_stop_id, occurred_at, occurred_ms, clock_offset_ms, body, state, created_ms, driver_id)
           VALUES (?, 'event', ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
          [
            clientEventId,
            input.tripId,
            input.tripStopId,
            body.occurredAt,
            at,
            offset,
            JSON.stringify(body),
            now,
            deps.driverId ?? null,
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
    await assertOwner();
    const now = clock.now();
    const at = input.occurredAt ?? now;
    const offset = await clockOffset();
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
          `INSERT INTO outbox (client_event_id, kind, trip_id, occurred_at, occurred_ms, clock_offset_ms, body, state, created_ms, driver_id)
           VALUES (?, 'odometerReading', ?, ?, ?, ?, ?, 'pending', ?, ?)`,
          [
            clientEventId,
            input.tripId,
            body.occurredAt,
            at,
            offset,
            JSON.stringify(body),
            now,
            deps.driverId ?? null,
          ],
        );
        if (input.file) await insertFiles([input.file], clientEventId, input.tripId, now);
      }),
    );
    notify();
    kick();
    return clientEventId;
  }

  /**
   * รายการชนิดใหม่ (แจ้งปัญหา / ค่าใช้จ่าย / ตรวจรถ / ออกรถทั้งที่ไม่ผ่าน / ตอบรับงาน) — กติกาเดียวกับ event:
   * บันทึกในเครื่องก่อน · clientEventId + occurredAt + พิกัด · ไฟล์ส่งหลังรายการ sync แล้ว (อ้างด้วย clientDocumentId)
   */
  async function recordItem<K extends OpsKind>(input: OpsItemInput<K>): Promise<string> {
    await assertOwner();
    if (input.kind === 'tripResponse') await assertCanStartWork();
    const now = clock.now();
    const at = input.occurredAt ?? now;
    const gps = await gpsOf(input.gps);
    const offset = await clockOffset();
    const clientEventId = deps.newId();
    const body = input.body({
      clientEventId,
      occurredAt: new Date(at).toISOString(),
      gps,
      deviceClockOffsetMs: offset,
    });
    const tripId = input.tripId ?? null;
    await serial(() =>
      db.withTransactionAsync(async () => {
        await db.runAsync(
          `INSERT INTO outbox (client_event_id, kind, trip_id, occurred_at, occurred_ms, clock_offset_ms, body, state, created_ms, driver_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
          [
            clientEventId,
            input.kind,
            tripId,
            new Date(at).toISOString(),
            at,
            offset,
            JSON.stringify(body),
            now,
            deps.driverId ?? null,
          ],
        );
        if (input.files?.length) await insertFiles(input.files, clientEventId, tripId, now);
      }),
    );
    notify();
    kick();
    return clientEventId;
  }

  // ---------- ส่ง ----------
  function scheduleRetry(retryAfterSec: number | null) {
    if (stopped) return; // L-2: รอบที่ค้างอยู่ตอน stop() จบด้วย error (ฐานปิดแล้ว) — ไม่ตั้ง timer ลองใหม่
    failures += 1;
    const base = BACKOFF_MS[Math.min(failures - 1, BACKOFF_MS.length - 1)]!;
    const delay = Math.max(base, (retryAfterSec ?? 0) * 1000);
    if (timer !== null) scheduler.clearTimeout(timer);
    nextRetryAt = clock.now() + delay;
    timer = scheduler.setTimeout(() => {
      timer = null;
      nextRetryAt = null;
      // หยุดเพราะ 4xx ระดับคำขอ (เช่น บริษัทถูกระงับชั่วคราว) → ลองใหม่ตาม backoff
      if (paused === 'blocked') {
        paused = null;
        pauseError = null;
      }
      void syncNow();
    }, delay);
  }

  /**
   * ล้าง backoff — timer เป็นทางปลด `blocked` ทางหนึ่ง จึงปลด `blocked` ไปด้วย (เน็ตกลับมา / ส่งซ้ำ / resume = ลองใหม่ทันที)
   * ไม่ปลด S5 / 426 / tenantMismatch (ต้อง resume หลังแก้ต้นเหตุ)
   */
  function clearRetry() {
    failures = 0;
    nextRetryAt = null;
    if (timer !== null) scheduler.clearTimeout(timer);
    timer = null;
    if (paused === 'blocked') {
      paused = null;
      pauseError = null;
    }
  }

  async function backToPending(rows: OutboxRow[], e: unknown) {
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

  /** ส่ง rows เป็น batch เดียว */
  async function sendRows(rows: OutboxRow[]): Promise<Outcome> {
    const batch: DriverSyncBatch = {};
    for (const r of rows) {
      const b = JSON.parse(r.body) as DriverBatchEvent & DriverOdometerReading;
      if (r.kind === 'event') (batch.events ??= []).push(b);
      else if (r.kind === 'odometerReading') (batch.odometerReadings ??= []).push(b);
      else {
        const k = OPS_BATCH_KEY[r.kind as OpsKind];
        ((batch[k] ??= []) as unknown[]).push(JSON.parse(r.body));
      }
    }
    const t0 = clock.now();
    let res: DriverSyncBatchResult;
    try {
      res = await withTimeout(transport.syncBatch(batch, deps.newId()), requestTimeoutMs);
    } catch (e) {
      if (e instanceof UpgradeRequiredError || e instanceof SessionExpiredError) {
        await backToPending(rows, e);
        pause(e instanceof UpgradeRequiredError ? 'upgradeRequired' : 'sessionExpired', errOf(e));
        return 'paused';
      }
      if (e instanceof RefreshRefusedError) {
        // ต่ออายุ token ไม่ผ่านด้วยเหตุที่ไม่ใช่ session ตาย — ไม่เกี่ยวกับรายการ (แม้ status เป็น 400/422) → หยุดทั้งคิว ไม่ failed
        await backToPending(rows, e);
        pause('blocked', errOf(e));
        scheduleRetry(e.retryAfterSec);
        return 'paused';
      }
      if (e instanceof ApiProblemError && e.permanent && ITEM_LEVEL_4XX.has(e.status)) {
        if (rows.length > 1) {
          // ทั้ง batch ถูกปฏิเสธเพราะข้อมูล → แยกส่งทีละรายการ ให้ failed เฉพาะตัวที่ผิด
          for (const r of rows) {
            const o = await sendRows([r]);
            if (o !== 'ok') {
              await db.runAsync(`UPDATE outbox SET state = 'pending' WHERE state = 'sending'`, []);
              return o;
            }
          }
          return 'ok';
        }
        await markFailed(rows[0]!.seq, errOf(e));
        return 'ok';
      }
      if (e instanceof ApiProblemError && e.permanent) {
        // ปัญหาระดับคำขอ/บัญชี (401 ที่ไม่ใช่ S5, 403, 404, 409, …) — ไม่ใช่ความผิดของรายการ → หยุดทั้งคิว ไม่ failed
        await backToPending(rows, e);
        pause('blocked', errOf(e));
        scheduleRetry(e.retryAfterSec);
        return 'paused';
      }
      await backToPending(rows, e);
      scheduleRetry(e instanceof ApiProblemError ? e.retryAfterSec : null);
      return 'transient';
    }
    const t1 = clock.now();
    const server = Date.parse(res.serverTime);
    if (Number.isFinite(server)) {
      // เวลาเครื่อง − เวลา server (สัญญาเดียวกับ server: occurredAt − offset = เวลา server)
      await setMeta(db, 'clockOffsetMs', String(Math.round((t0 + t1) / 2 - server)));
    }
    const byKey = new Map<string, DriverSyncResult>();
    for (const x of res.results) if (x.clientEventId) byKey.set(`${x.kind}:${x.clientEventId}`, x);
    let missing = 0;
    let synced = 0;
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
            const e = new ApiProblemError({
              type: 'about:blank',
              title: code,
              status,
              code,
              ...(x.error?.errors ? { errors: x.error.errors } : {}),
            });
            await markFailed(r.seq, errOf(e));
          } else {
            synced += 1;
            const extra: OutboxExtra = {
              ...(x.issue ? { issue: x.issue } : {}),
              ...(x.expense ? { expense: x.expense } : {}),
              ...(x.dvir ? { dvir: x.dvir } : {}),
            };
            await db.runAsync(
              `UPDATE outbox SET state = 'synced', result_status = ?, server_id = ?, flags = ?, last_error = NULL, synced_ms = ?,
                 result_extra = ?
               WHERE seq = ?`,
              [
                x.status,
                x.serverId,
                JSON.stringify(x.flags ?? []),
                clock.now(),
                Object.keys(extra).length ? JSON.stringify(extra) : null,
                r.seq,
              ],
            );
          }
        }
      }),
    );
    // "ส่งสำเร็จล่าสุด" นับเฉพาะเมื่อมีรายการถูกรับจริง (207 ว่าง ๆ ไม่นับ)
    if (synced > 0) await setMeta(db, 'lastSyncMs', String(clock.now()));
    if (missing > 0) {
      scheduleRetry(null);
      return 'transient';
    }
    return 'ok';
  }

  async function sendEvents(): Promise<Outcome> {
    for (;;) {
      const rows = await db.getAllAsync<OutboxRow>(
        `SELECT * FROM outbox WHERE state = 'pending' ${deps.driverId ? 'AND driver_id = ? ' : ''}ORDER BY occurred_ms, seq LIMIT ${BATCH_SIZE}`,
        deps.driverId ? [deps.driverId] : [],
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
       WHERE state = 'queued' AND client_event_id IN (SELECT client_event_id FROM outbox WHERE state = 'failed' AND discarded_ms IS NULL)`,
      [
        JSON.stringify({
          code: 'event_failed',
          status: null,
          messageKey: 'apiErr.generic',
        } satisfies SyncError),
      ],
    );
    for (;;) {
      // ไฟล์ส่งหลัง event ที่อ้าง sync แล้วเท่านั้น (docs/04 E2.2 · docs/01 §5.5 "ไฟล์ส่งหลัง event เสมอ")
      const f = await db.getFirstAsync<FileRow & { server_id: string | null }>(
        `SELECT f.*, o.server_id FROM files f JOIN outbox o ON o.client_event_id = f.client_event_id
         WHERE f.state = 'queued' AND (o.state = 'synced' OR o.discarded_ms IS NOT NULL) ${deps.driverId ? 'AND o.driver_id = ?' : ''}
         ORDER BY o.occurred_ms, o.seq, f.created_ms LIMIT 1`,
        deps.driverId ? [deps.driverId] : [],
      );
      if (!f) return 'ok';
      await db.runAsync(`UPDATE files SET state = 'uploading' WHERE client_document_id = ?`, [
        f.client_document_id,
      ]);
      try {
        const r = await withTimeout(
          transport.uploadFile({
            clientDocumentId: f.client_document_id,
            clientEventId: f.client_event_id,
            eventServerId: f.server_id,
            kind: f.kind,
            uri: f.uri,
            mime: f.mime,
            bytes: f.bytes,
            meta: f.meta ? (JSON.parse(f.meta) as Record<string, unknown>) : null,
          }),
          uploadTimeoutMs,
        );
        await db.runAsync(
          `UPDATE files SET state = 'uploaded', document_id = ?, last_error = NULL, uploaded_ms = ? WHERE client_document_id = ?`,
          [r.documentId, clock.now(), f.client_document_id],
        );
        notify();
      } catch (e) {
        // 426 / S5 ก่อน — ไม่ใช่ความผิดของไฟล์ (ไม่ failed) หยุดรอ
        const stop = e instanceof UpgradeRequiredError || e instanceof SessionExpiredError;
        // 400/413/415/422 ของไฟล์นี้เอง = failed · 401/403/404/409 ระดับคำขอ = หยุดทั้งคิว
        // ต่ออายุ token ไม่ผ่าน (ไม่ใช่ session ตาย) ไม่ใช่ความผิดของไฟล์ แม้ status เป็น 400/422 → ระดับคำขอ
        const fileFailed =
          !stop &&
          !(e instanceof RefreshRefusedError) &&
          e instanceof ApiProblemError &&
          e.permanent &&
          FILE_LEVEL_4XX.has(e.status);
        const requestLevel = !stop && !fileFailed && e instanceof ApiProblemError && e.permanent;
        await db.runAsync(
          `UPDATE files SET state = ?, attempts = attempts + 1, last_error = ? WHERE client_document_id = ?`,
          [fileFailed ? 'failed' : 'queued', JSON.stringify(errOf(e)), f.client_document_id],
        );
        notify();
        if (fileFailed) continue;
        if (stop) {
          pause(e instanceof UpgradeRequiredError ? 'upgradeRequired' : 'sessionExpired', errOf(e));
          return 'paused';
        }
        if (requestLevel) {
          pause('blocked', errOf(e));
          scheduleRetry((e as ApiProblemError).retryAfterSec);
          return 'paused';
        }
        scheduleRetry(e instanceof ApiProblemError ? e.retryAfterSec : null);
        return 'transient';
      }
    }
  }

  /** DRV-103: ฐานนี้เป็นของ tenant หนึ่ง — session ของบริษัทอื่น (สลับบริษัท) ห้ามส่งคิวนี้ */
  async function checkTenant(): Promise<boolean> {
    if (!deps.tenantId || !deps.sessionTenant) return true;
    const t = await deps.sessionTenant();
    if (t === null) {
      pause('sessionExpired');
      return false;
    }
    if (t !== deps.tenantId) {
      pause('tenantMismatch');
      return false;
    }
    return true;
  }

  async function runOnce(): Promise<void> {
    if (paused || stopped) return;
    try {
      if (!(await checkOwner())) return; // ก่อนเช็กเน็ต — ออฟไลน์ก็รู้ว่าเป็นคิวของคนอื่น
      // อ่านสถานะเน็ตไม่ได้ = ลองส่งจริง (ล้มก็ backoff) — ไม่ให้ outbox เปิดไม่ได้/หยุดส่งเพราะ OS ตอบผิด
      online = await network.isOnline().catch(() => true);
      if (!online) return;
      if (!(await checkTenant())) return;
      const o = await sendEvents();
      if (o !== 'ok') return;
      const f = await sendFiles();
      if (f === 'ok') clearRetry();
    } catch (e) {
      // ผิดคาด (ฐาน/โค้ด) — คืนรายการที่ค้างกลางทางเข้าคิว แล้วลองใหม่ตาม backoff (ไม่มี unhandled rejection)
      await db
        .runAsync(`UPDATE outbox SET state = 'pending' WHERE state = 'sending'`, [])
        .catch(() => undefined);
      await db
        .runAsync(`UPDATE files SET state = 'queued' WHERE state = 'uploading'`, [])
        .catch(() => undefined);
      scheduleRetry(e instanceof ApiProblemError ? e.retryAfterSec : null);
    }
  }

  /** ส่งทันที (single-flight — เรียกซ้อนระหว่างส่ง = ส่งรอบใหม่อีกครั้งหลังรอบนี้จบ) */
  function syncNow(): Promise<void> {
    if (stopped) return running ?? Promise.resolve();
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          again = false;
          await runOnce();
          if (kickAfterRun) {
            kickAfterRun = false;
            if (!paused) {
              clearRetry();
              again = true;
            }
          }
        } while (again && !paused && !stopped && nextRetryAt === null);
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

  /** M17 "ส่งซ้ำ": failed → pending (รวมไฟล์ของรายการนั้น) · ไม่ระบุ = ทุกรายการที่ failed */
  async function retryFailed(clientEventIds?: string[]): Promise<void> {
    await serial(() =>
      db.withTransactionAsync(async () => {
        const where = clientEventIds
          ? `AND client_event_id IN (${clientEventIds.map(() => '?').join(',')})`
          : '';
        const ids = clientEventIds ?? [];
        await db.runAsync(
          `UPDATE outbox SET state = 'pending' WHERE state = 'failed' AND discarded_ms IS NULL ${where}`,
          ids,
        );
        await db.runAsync(`UPDATE files SET state = 'queued' WHERE state = 'failed' ${where}`, ids);
      }),
    );
    clearRetry();
    notify();
    await syncNow();
  }

  /**
   * M17 "ไม่ส่งรายการนี้": ทางออกของใบตรวจรถที่ server ไม่รับถาวร (แอป 0.0.2 — `critical_na`) ซึ่งขวางการออกจากระบบ
   * และรายการค่าใช้จ่ายที่ server ปฏิเสธถาวร (UAT 13 ธ.ค. 2569 — `vehicle_required`) · รูปใบเสร็จ/รูปของใบอัปโหลดต่อเป็นหลักฐานแล้วออกจากคิว
   * ลองส่งอีกครั้งก่อนเสมอ → ยังถูกปฏิเสธ จึงส่งใบเดิมทั้งก้อน + เหตุผลให้ server เก็บ แล้วค่อยเอาออกจากคิว (server ไม่รับ = ไม่เอาออก)
   * รูปของใบยังอยู่ในคิวและต้องอัปโหลดให้ครบ · `sent` = รอบนี้ส่งได้ · `pending` = ไม่เข้าเงื่อนไข ไม่เอาออก
   */
  async function discardFailed(input: {
    clientEventId: string;
    reason: string;
  }): Promise<'sent' | 'pending' | 'discarded'> {
    await assertOwner();
    const id = input.clientEventId;
    const read = () =>
      db.getFirstAsync<OutboxRow>(
        `SELECT * FROM outbox WHERE client_event_id = ? AND discarded_ms IS NULL`,
        [id],
      );
    const kind = (await read())?.kind;
    if (kind !== 'dvirReport' && kind !== 'dvirOverride' && kind !== 'expense') return 'pending';
    await retryFailed([id]);
    const row = await read();
    if (!row) return 'pending';
    if (row.state === 'synced') return 'sent';
    const body = JSON.parse(row.body) as
      DriverDvirItem | DriverDvirOverrideItem | DriverExpenseItem;
    const ref =
      'dvirClientEventId' in body
        ? await db.getFirstAsync(
            `SELECT 1 FROM outbox WHERE client_event_id = ? AND discarded_ms IS NULL`,
            [body.dvirClientEventId],
          )
        : null;
    const error = row.last_error ? (JSON.parse(row.last_error) as SyncError) : null;
    if (!error || !canDiscard({ kind, state: row.state, error }, !ref) || !transport.discardItem)
      return 'pending';
    await transport.discardItem({
      kind,
      clientEventId: id,
      occurredAt: row.occurred_at,
      discardedAt: new Date(clock.now()).toISOString(),
      reason: input.reason,
      errorCode: error.code,
      errorStatus: error.status!,
      item: body,
    });
    await serial(() =>
      db.withTransactionAsync(async () => {
        await db.runAsync(`UPDATE outbox SET discarded_ms = ? WHERE seq = ? AND state = 'failed'`, [
          clock.now(),
          row.seq,
        ]);
        await db.runAsync(
          `UPDATE files SET state = 'queued' WHERE state = 'failed' AND client_event_id = ?`,
          [id],
        );
      }),
    );
    notify();
    await syncNow(); // รูปของใบ
    return 'discarded';
  }

  async function signOutCheck(): Promise<SignOutCheck> {
    const s = await status();
    return {
      safe: s.pending + s.failed + s.pendingFiles + s.failedFiles === 0,
      pending: s.pending,
      failed: s.failed,
      pendingFiles: s.pendingFiles,
      failedFiles: s.failedFiles,
    };
  }

  async function status(): Promise<SyncStatus> {
    const now = clock.now();
    const offset = await clockOffset();
    const o = await db.getFirstAsync<{ pending: number; failed: number; oldest: number | null }>(
      `SELECT
         COALESCE(SUM(CASE WHEN state IN ('pending', 'sending') THEN 1 ELSE 0 END), 0) AS pending,
         COALESCE(SUM(CASE WHEN state = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
         MIN(CASE WHEN state IN ('pending', 'sending') THEN occurred_ms - COALESCE(clock_offset_ms, ?) END) AS oldest
       FROM outbox WHERE state != 'synced' AND discarded_ms IS NULL`,
      [offset ?? 0],
    );
    const f = await db.getFirstAsync<{ pending: number; failed: number; bytes: number }>(
      `SELECT
         COALESCE(SUM(CASE WHEN state IN ('queued', 'uploading') THEN 1 ELSE 0 END), 0) AS pending,
         COALESCE(SUM(CASE WHEN state = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
         COALESCE(SUM(CASE WHEN state IN ('queued', 'uploading') THEN bytes ELSE 0 END), 0) AS bytes
       FROM files WHERE state != 'uploaded'`,
      [],
    );
    // ไฟล์ที่ยังไม่ขึ้นของรายการที่ส่งแล้วก็นับเป็นค้าง (รายการส่งไม่ได้ถาวร → ไฟล์ไม่ขึ้นอยู่แล้ว ไม่นับ)
    const fo = await db.getFirstAsync<{ oldest: number | null }>(
      `SELECT MIN(COALESCE(o.occurred_ms, f.created_ms) - COALESCE(o.clock_offset_ms, ?)) AS oldest
       FROM files f LEFT JOIN outbox o ON o.client_event_id = f.client_event_id
       WHERE f.state IN ('queued', 'uploading') AND (o.state IS NULL OR o.state != 'failed' OR o.discarded_ms IS NOT NULL)`,
      [offset ?? 0],
    );
    const oldest = [o?.oldest, fo?.oldest].filter((x): x is number => typeof x === 'number');
    const lastSync = await getMeta(db, 'lastSyncMs');
    // อายุตามเวลา server: (ตอนนี้ − offset ปัจจุบัน) − (occurredAt − offset ตอนบันทึก) — ตรงกับที่ server ตรวจช่วงคิว 72 ชม.
    const serverNow = now - (offset ?? 0);
    const ageMs = oldest.length ? Math.max(0, serverNow - Math.min(...oldest)) : 0;
    const bytes = f?.bytes ?? 0;
    return {
      online,
      pending: o?.pending ?? 0,
      failed: o?.failed ?? 0,
      pendingFiles: f?.pending ?? 0,
      failedFiles: f?.failed ?? 0,
      pendingFileBytes: bytes,
      fileWarning: bytes >= FILE_WARN_BYTES,
      unsentHours: Math.floor(ageMs / 3600_000),
      offlineWarning: ageMs >= offlineMaxMs,
      offlineWarningSoon: ageMs > 0 && ageMs >= offlineMaxMs - OFFLINE_SOON_BEFORE_MS,
      nextRetryAt,
      paused,
      pauseError,
      clockOffsetMs: offset,
      lastSyncAt: lastSync === null ? null : Number(lastSync),
    };
  }

  /**
   * DRV-069: ลบเที่ยวที่ปิดแล้ว ≥ 7 วัน และ sync ครบ (ทุกรายการ synced + ทุกไฟล์ uploaded) ออกจากเครื่อง
   * เที่ยวที่หายจาก /today (นอกช่วง ±1 วัน) นาน ≥ 7 วัน นับเป็นปิด · รายการที่ค้าง/ส่งไม่ได้ ไม่ลบเด็ดขาด
   * ตรวจซ้ำใน transaction เดียวกับการลบ และลบเฉพาะแถว synced / uploaded (event ที่บันทึกระหว่าง purge ไม่หาย)
   */
  async function purge(): Promise<{ trips: number; items: number; files: number }> {
    const cutoff = clock.now() - PURGE_AFTER_MS;
    const due = await db.getAllAsync<{ trip_id: string }>(
      `SELECT trip_id FROM trip_seen t
       WHERE (t.closed_ms IS NOT NULL AND t.closed_ms <= ?) OR t.last_seen_ms <= ?`,
      [cutoff, cutoff],
    );
    const busySql = `SELECT (SELECT COUNT(*) FROM outbox WHERE trip_id = ? AND state != 'synced' AND discarded_ms IS NULL)
                          + (SELECT COUNT(*) FROM files WHERE trip_id = ? AND state != 'uploaded')`;
    let trips = 0;
    let items = 0;
    let files = 0;
    const uris: string[] = [];
    for (const { trip_id } of due) {
      // ตรวจเร็วนอก lock — มีค้างก็ข้าม
      const pre = await db.getFirstAsync<{ n: number }>(`${busySql} AS n`, [trip_id, trip_id]);
      if ((pre?.n ?? 0) > 0) continue;
      await serial(() =>
        db.withTransactionAsync(async () => {
          const busy = await db.getFirstAsync<{ busy: number }>(`${busySql} AS busy`, [
            trip_id,
            trip_id,
          ]);
          if ((busy?.busy ?? 0) > 0) return;
          const fs = await db.getAllAsync<{ uri: string }>(
            `SELECT uri FROM files WHERE trip_id = ? AND state = 'uploaded'`,
            [trip_id],
          );
          uris.push(...fs.map((x) => x.uri));
          files += (
            await db.runAsync(`DELETE FROM files WHERE trip_id = ? AND state = 'uploaded'`, [
              trip_id,
            ])
          ).changes;
          items += (
            await db.runAsync(
              `DELETE FROM outbox WHERE trip_id = ? AND (state = 'synced' OR discarded_ms IS NOT NULL)`,
              [trip_id],
            )
          ).changes;
          await db.runAsync(`DELETE FROM trip_seen WHERE trip_id = ?`, [trip_id]);
          trips += 1;
        }),
      );
    }
    // รายการที่ไม่ผูกเที่ยว (แจ้งปัญหา/ค่าใช้จ่าย/ตรวจรถ — lane mops): ส่งครบ ≥ 7 วัน และไฟล์ขึ้นครบแล้ว → ลบ
    await serial(() =>
      db.withTransactionAsync(async () => {
        const idle = `SELECT client_event_id FROM outbox WHERE trip_id IS NULL AND COALESCE(discarded_ms, CASE WHEN state = 'synced' THEN synced_ms END) <= ?
           AND client_event_id NOT IN (SELECT client_event_id FROM files WHERE state != 'uploaded')`;
        const fs = await db.getAllAsync<{ uri: string }>(
          `SELECT uri FROM files WHERE state = 'uploaded' AND client_event_id IN (${idle})`,
          [cutoff],
        );
        uris.push(...fs.map((x) => x.uri));
        files += (
          await db.runAsync(
            `DELETE FROM files WHERE state = 'uploaded' AND client_event_id IN (${idle})`,
            [cutoff],
          )
        ).changes;
        items += (
          await db.runAsync(`DELETE FROM outbox WHERE client_event_id IN (${idle})`, [cutoff])
        ).changes;
      }),
    );
    await db.runAsync(`DELETE FROM today_cache WHERE fetched_ms <= ?`, [cutoff]);
    await removeFiles(uris);
    return { trips, items, files };
  }

  /**
   * review 12 ธ.ค. M-1: เรียกหลังดึง /today สำเร็จทุกครั้ง — purge จริงไม่ถี่กว่า `PURGE_EVERY_MS` (จำเวลาล่าสุดในฐาน)
   * นาฬิกาเครื่องถอยหลัง (เวลาล่าสุดอยู่ในอนาคต) = ทำเลย · คืน null เมื่อยังไม่ถึงรอบ
   */
  async function purgeIfDue(): Promise<{ trips: number; items: number; files: number } | null> {
    if (stopped) return null;
    const now = clock.now();
    const last = Number((await getMeta(db, META_LAST_PURGE)) ?? NaN);
    if (Number.isFinite(last) && last <= now && now - last < PURGE_EVERY_MS) return null;
    await setMeta(db, META_LAST_PURGE, String(now));
    return purge();
  }

  /**
   * review 12 ธ.ค. M-1 (DRV-246): ก่อนลบฐานของ tenant ตอนออกจากระบบสำเร็จ — ลบไฟล์รูป/ลายเซ็น/ใบเสร็จในเครื่องที่ฐานนี้อ้างทั้งหมด
   * (ผู้เรียกตรวจแล้วว่าไม่มีอะไรค้างส่ง — ฐานถูกลบต่อจากนี้ จึงไม่เหลือแถวที่ชี้ไฟล์)
   */
  async function removeLocalFiles(): Promise<number> {
    const fs = await db.getAllAsync<{ uri: string }>(`SELECT uri FROM files`, []);
    await removeFiles(fs.map((x) => x.uri));
    return fs.length;
  }

  return {
    recordStopEvent,
    recordOdometer,
    recordItem,
    syncNow,
    status,
    /** ค่าตั้งของบริษัทจาก /driver/today (ทุกครั้งที่ต่อ server ได้) */
    applySettings,

    /**
     * เปิดแอป: รายการที่ค้าง `sending` / `uploading` (แอปถูกฆ่าระหว่างส่ง) กลับเป็นคิว — server idempotent จึงส่งซ้ำได้
     * แล้วฟังเครือข่าย: ออฟไลน์ → ออนไลน์ = ส่งทันที (ไม่ต้องรอ backoff)
     */
    async start(): Promise<void> {
      stopped = false;
      await loadSettings();
      await db.runAsync(`UPDATE outbox SET state = 'pending' WHERE state = 'sending'`, []);
      await db.runAsync(`UPDATE files SET state = 'queued' WHERE state = 'uploading'`, []);
      await checkOwner(); // DRV-254: ฐานมีคิวค้างของคนอื่น → foreignOwner ตั้งแต่เปิด (ไม่ขึ้นกับเน็ต)
      unsubscribe?.();
      unsubscribe = network.subscribe((on) => {
        const was = online;
        online = on;
        notify();
        if (on && !was) {
          if (running) {
            kickAfterRun = true;
            return;
          }
          clearRetry();
          void syncNow();
        }
      });
      await syncNow();
    },

    stop(): void {
      stopped = true;
      unsubscribe?.();
      unsubscribe = null;
      if (timer !== null) scheduler.clearTimeout(timer);
      timer = null;
      nextRetryAt = null;
    },

    /** login ใหม่ / ติดตั้งเวอร์ชันใหม่ / กลับมาบริษัทเดิม → ส่งต่อ */
    resume(): Promise<void> {
      if (paused === 'foreignOwner') return Promise.resolve(); // ปลดไม่ได้ — คนขับเจ้าของต้อง login (engine ใหม่)
      paused = null;
      pauseError = null;
      clearRetry();
      return syncNow();
    },

    /**
     * ก่อนออกจากระบบ / สลับบริษัท (DRV-104 "ส่งคิวค้างก่อน"): ลองส่งก่อน แล้วบอกว่าเหลืออะไรค้าง
     * `safe = false` → UI ต้องเตือน (ข้อมูลยังอยู่ในฐานของบริษัทนี้ กลับมา login บริษัทเดิมแล้วส่งต่อได้)
     */
    async prepareSignOut(): Promise<SignOutCheck> {
      await syncNow();
      return signOutCheck();
    },
    signOutCheck,

    retryFailed,

    discardFailed,

    onChange(cb: () => void): () => void {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },

    /** รายการในคิว (M17) — ค้าง/ส่งไม่ได้ก่อน แล้วที่ส่งแล้วล่าสุด */
    async items(o: { includeSynced?: boolean; limit?: number } = {}): Promise<OutboxItem[]> {
      const rows = await db.getAllAsync<OutboxRow>(
        `SELECT * FROM outbox WHERE discarded_ms IS NULL ${o.includeSynced ? '' : `AND state != 'synced'`}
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
        extra: r.result_extra ? (JSON.parse(r.result_extra) as OutboxExtra) : null,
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

    purge,
    purgeIfDue,
    removeLocalFiles,
  };
}

export type SyncEngine = ReturnType<typeof createSyncEngine>;
