import type { DriverBatchEvent, DriverOdometerReading } from '../api/types';
import type { SqlDb } from './db';
import { canDiscard, type SyncError } from './sync';

/**
 * รายการของ M17 คิวส่งข้อมูล (P2D-ST3-T04 — spec/04 §19 · DRV-220/221) — อ่านจากฐานในเครื่องอย่างเดียว (ไม่แก้คิว)
 * - แถวละ 1 การกระทำ (event / เลขไมล์) + แถวรูปของการกระทำนั้นแยก (ต้นแบบ "รูปหลักฐาน 3 รูป")
 * - เวลา = เวลาที่บันทึก (`occurredAt`) ไม่ใช่เวลาที่ส่ง (DRV-221)
 * - ส่งแล้ว: เฉพาะที่ส่งสำเร็จตั้งแต่ `sentSince` (ต้นแบบ "ส่งแล้ววันนี้")
 * ไม่มีการลบจากจอนี้ (DRV-220) — รายการที่ server ไม่รับถาวรเท่านั้นที่คนขับยืนยันไม่ส่งได้ (server เก็บรายการเดิม + เหตุผล)
 */
export type QueueState = 'pending' | 'sending' | 'failed' | 'synced';

export interface QueueRow {
  key: string;
  clientEventId: string;
  /** ชนิดอื่นใน outbox (issue / expense / dvirReport / dvirOverride / tripResponse — lane อื่นเพิ่ม) แสดงด้วยชื่อทั่วไป (`queue.kind.*`) */
  kind: 'event' | 'odometerReading' | 'files' | (string & {});
  tripId: string | null;
  tripStopId: string | null;
  occurredMs: number;
  state: QueueState;
  attempts: number;
  error: SyncError | null;
  /** ส่งไม่ได้เพราะ server ไม่รับข้อมูลเอง — คนขับยืนยันไม่ส่งได้ (รูปของรายการที่ถูกปฏิเสธ = จัดการที่ตัวรายการ) */
  canDiscard: boolean;
  /** event: ชนิด/ผล · เลขไมล์: กม. · รูป: จำนวน */
  event?: Pick<DriverBatchEvent, 'type' | 'outcome' | 'payload'>;
  readingKm?: number;
  files?: { total: number; uploaded: number };
}

interface OutRow {
  client_event_id: string;
  kind: string;
  trip_id: string | null;
  trip_stop_id: string | null;
  occurred_ms: number;
  body: string;
  state: QueueState;
  attempts: number;
  last_error: string | null;
  synced_ms: number | null;
}

interface FileAgg {
  client_event_id: string;
  trip_id: string | null;
  total: number;
  uploaded: number;
  failed: number;
  uploading: number;
  attempts: number;
  created_ms: number;
  last_ms: number | null;
  err: string | null;
  parent: string | null;
}

const parse = <T>(s: string | null): T | null => {
  if (!s) return null;
  try {
    return JSON.parse(s) as T;
  } catch {
    return null;
  }
};

export async function queueRows(
  db: SqlDb,
  sentSince: number,
): Promise<{ pending: QueueRow[]; sent: QueueRow[] }> {
  const out = await db.getAllAsync<OutRow>(
    `SELECT client_event_id, kind, trip_id, trip_stop_id, occurred_ms, body, state, attempts, last_error, synced_ms
       FROM outbox
      WHERE discarded_ms IS NULL AND (state != 'synced' OR synced_ms >= ?)
      ORDER BY occurred_ms DESC, seq DESC
      LIMIT 300`,
    [sentSince],
  );
  const files = await db.getAllAsync<FileAgg>(
    `SELECT client_event_id, MAX(trip_id) AS trip_id, COUNT(*) AS total,
            SUM(CASE WHEN state = 'uploaded' THEN 1 ELSE 0 END) AS uploaded,
            SUM(CASE WHEN state = 'failed' THEN 1 ELSE 0 END) AS failed,
            SUM(CASE WHEN state = 'uploading' THEN 1 ELSE 0 END) AS uploading,
            MAX(attempts) AS attempts, MIN(created_ms) AS created_ms, MAX(uploaded_ms) AS last_ms,
            MAX(CASE WHEN state = 'failed' THEN last_error END) AS err,
            (SELECT CASE WHEN o.discarded_ms IS NOT NULL THEN 'synced' ELSE o.state END FROM outbox o WHERE o.client_event_id = files.client_event_id) AS parent
       FROM files WHERE discarded_ms IS NULL GROUP BY client_event_id`,
    [],
  );
  const occurred = new Map(out.map((r) => [r.client_event_id, r.occurred_ms]));
  const rows: QueueRow[] = [];
  for (const r of out) {
    const body = parse<DriverBatchEvent & DriverOdometerReading>(r.body);
    rows.push({
      key: r.client_event_id,
      clientEventId: r.client_event_id,
      kind: r.kind,
      tripId: r.trip_id,
      tripStopId: r.trip_stop_id,
      occurredMs: r.occurred_ms,
      state: r.state,
      attempts: r.attempts,
      error: parse<SyncError>(r.last_error),
      canDiscard: r.state === 'failed' && canDiscard(parse<SyncError>(r.last_error)),
      ...(r.kind === 'event' && body
        ? {
            event: {
              type: body.type,
              outcome: body.outcome ?? null,
              payload: body.payload ?? null,
            },
          }
        : {}),
      ...(r.kind === 'odometerReading' && body ? { readingKm: body.readingKm } : {}),
    });
  }
  for (const f of files) {
    const done = f.uploaded >= f.total;
    if (done && (f.last_ms ?? 0) < sentSince) continue;
    rows.push({
      key: `files:${f.client_event_id}`,
      clientEventId: f.client_event_id,
      kind: 'files',
      tripId: f.trip_id,
      tripStopId: null,
      occurredMs: occurred.get(f.client_event_id) ?? f.created_ms,
      state: done ? 'synced' : f.failed > 0 ? 'failed' : f.uploading > 0 ? 'sending' : 'pending',
      attempts: f.attempts,
      error: null,
      canDiscard: f.failed > 0 && f.parent === 'synced' && canDiscard(parse<SyncError>(f.err)),
      files: { total: f.total, uploaded: f.uploaded },
    });
  }
  const isFile = (r: QueueRow) => (r.kind === 'files' ? 1 : 0);
  rows.sort((a, b) => b.occurredMs - a.occurredMs || isFile(a) - isFile(b));
  const rank = (s: QueueState) => (s === 'failed' ? 0 : 1);
  const pending = rows.filter((r) => r.state !== 'synced');
  pending.sort((a, b) => rank(a.state) - rank(b.state));
  return { pending, sent: rows.filter((r) => r.state === 'synced') };
}
