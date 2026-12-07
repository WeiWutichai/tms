/**
 * ฐานข้อมูลในเครื่องของแอปคนขับ (P2D-ST3-T01) — interface ย่อยของ expo-sqlite `SQLiteDatabase`
 * (ของจริง = SQLCipher เข้ารหัสต่อ tenant ใน expoDb.ts · test = node:sqlite ในหน่วยความจำ ใน testing.ts)
 * โค้ด outbox/cache ใช้แค่ interface นี้ จึง test ได้ใน node โดยไม่ต้องมีเครื่อง
 */
export type SqlParam = string | number | null;

export interface SqlDb {
  execAsync(sql: string): Promise<void>;
  runAsync(sql: string, params: SqlParam[]): Promise<{ changes: number; lastInsertRowId: number }>;
  getAllAsync<T>(sql: string, params: SqlParam[]): Promise<T[]>;
  getFirstAsync<T>(sql: string, params: SqlParam[]): Promise<T | null>;
  withTransactionAsync(task: () => Promise<void>): Promise<void>;
}

/**
 * migration ตามลำดับ — `PRAGMA user_version` = จำนวนที่ใช้แล้ว (เพิ่มต่อท้ายเท่านั้น ห้ามแก้ของเดิม)
 * เวลาเก็บเป็น epoch ms (`*_ms`) + `occurred_at` ISO ตามที่ส่ง server · body = JSON ของรายการที่ส่งจริง
 */
export const MIGRATIONS: string[] = [
  `
  CREATE TABLE meta (k TEXT PRIMARY KEY NOT NULL, v TEXT NOT NULL);

  CREATE TABLE outbox (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    client_event_id TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL CHECK (kind IN ('event', 'odometerReading')),
    trip_id TEXT,
    trip_stop_id TEXT,
    occurred_at TEXT NOT NULL,
    occurred_ms INTEGER NOT NULL,
    body TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('pending', 'sending', 'synced', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    result_status TEXT,
    server_id TEXT,
    flags TEXT,
    created_ms INTEGER NOT NULL,
    synced_ms INTEGER
  );
  CREATE INDEX outbox_state_order ON outbox (state, occurred_ms, seq);
  CREATE INDEX outbox_trip ON outbox (trip_id);

  CREATE TABLE files (
    client_document_id TEXT PRIMARY KEY NOT NULL,
    client_event_id TEXT NOT NULL,
    trip_id TEXT,
    kind TEXT NOT NULL,
    uri TEXT NOT NULL,
    mime TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    meta TEXT,
    state TEXT NOT NULL CHECK (state IN ('queued', 'uploading', 'uploaded', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    document_id TEXT,
    created_ms INTEGER NOT NULL,
    uploaded_ms INTEGER
  );
  CREATE INDEX files_state_order ON files (state, created_ms);
  CREATE INDEX files_event ON files (client_event_id);

  CREATE TABLE today_cache (
    k TEXT PRIMARY KEY NOT NULL,
    etag TEXT,
    body TEXT NOT NULL,
    fetched_ms INTEGER NOT NULL
  );

  CREATE TABLE trip_seen (
    trip_id TEXT PRIMARY KEY NOT NULL,
    status TEXT NOT NULL,
    last_seen_ms INTEGER NOT NULL,
    closed_ms INTEGER
  );
  `,
  // 2: offset นาฬิกาตอนบันทึก — คิดอายุรายการค้างตามเวลา server (แบนเนอร์ 72 ชม. — DR-22)
  `ALTER TABLE outbox ADD COLUMN clock_offset_ms INTEGER;`,
  // 3: คนขับเจ้าของรายการ (DRV-254) — ส่งเฉพาะรายการของคนขับใน session ปัจจุบัน (null = ไม่รู้เจ้าของ → ไม่ส่งเมื่อ engine รู้ตัวคนขับ)
  `ALTER TABLE outbox ADD COLUMN driver_id TEXT;`,
  // 4: คิวตำแหน่ง GPS (P2D-ST6-T04) — แยกจาก outbox (ไม่ใช่ event ของงาน: ไม่อยู่ใน M17 / ไม่ขวางออกจากระบบ)
  //    ส่งแล้ว (applied / duplicate / rejected) = ลบแถว · body = DriverPosition ที่ส่งจริง
  `
  CREATE TABLE positions (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    trip_id TEXT NOT NULL,
    occurred_ms INTEGER NOT NULL,
    body TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('pending', 'sending')),
    attempts INTEGER NOT NULL DEFAULT 0,
    driver_id TEXT,
    created_ms INTEGER NOT NULL
  );
  CREATE INDEX positions_order ON positions (state, occurred_ms, seq);
  `,
  // 5: งานปฏิบัติการของคนขับ (lane mops — แจ้งปัญหา / ค่าใช้จ่าย / ตรวจรถ / รับงาน) — outbox รับรายการชนิดใหม่
  //    SQLite แก้ CHECK ไม่ได้ → สร้างตารางใหม่ (ไม่มี CHECK ของ kind: ชนิดตรวจในโค้ด `OutboxKind` — เพิ่มชนิดต่อไปไม่ต้องสร้างตารางใหม่)
  //    + `result_extra` = ผลเฉพาะชนิดจาก server (เลขอ้างอิงใบแจ้งปัญหา / ผลตรวจรถ / เลขบันทึกค่าใช้จ่าย)
  `
  CREATE TABLE outbox_v5 (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    client_event_id TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL,
    trip_id TEXT,
    trip_stop_id TEXT,
    occurred_at TEXT NOT NULL,
    occurred_ms INTEGER NOT NULL,
    body TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('pending', 'sending', 'synced', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    result_status TEXT,
    server_id TEXT,
    flags TEXT,
    created_ms INTEGER NOT NULL,
    synced_ms INTEGER,
    clock_offset_ms INTEGER,
    driver_id TEXT,
    result_extra TEXT
  );
  INSERT INTO outbox_v5 (seq, client_event_id, kind, trip_id, trip_stop_id, occurred_at, occurred_ms, body, state,
    attempts, last_error, result_status, server_id, flags, created_ms, synced_ms, clock_offset_ms, driver_id)
  SELECT seq, client_event_id, kind, trip_id, trip_stop_id, occurred_at, occurred_ms, body, state,
    attempts, last_error, result_status, server_id, flags, created_ms, synced_ms, clock_offset_ms, driver_id FROM outbox;
  DROP TABLE outbox;
  ALTER TABLE outbox_v5 RENAME TO outbox;
  CREATE INDEX outbox_state_order ON outbox (state, occurred_ms, seq);
  CREATE INDEX outbox_trip ON outbox (trip_id);
  `,
  // 6: รายการ/ไฟล์ที่ server ไม่รับถาวร และคนขับยืนยันไม่ส่ง (server เก็บรายการเดิม + เหตุผลแล้ว) — ไม่นับเป็นค้าง
  //    แถวยังเป็น 'failed' (ไม่มีผลกับงาน) · รูปของรายการยังส่งต่อ
  `
  ALTER TABLE outbox ADD COLUMN discarded_ms INTEGER;
  ALTER TABLE files ADD COLUMN discarded_ms INTEGER;
  `,
];

export async function migrate(db: SqlDb): Promise<void> {
  const row = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version', []);
  const from = row?.user_version ?? 0;
  for (let i = from; i < MIGRATIONS.length; i++) {
    await db.withTransactionAsync(async () => {
      await db.execAsync(MIGRATIONS[i]!);
      await db.execAsync(`PRAGMA user_version = ${i + 1}`);
    });
  }
}

export async function getMeta(db: SqlDb, k: string): Promise<string | null> {
  const r = await db.getFirstAsync<{ v: string }>('SELECT v FROM meta WHERE k = ?', [k]);
  return r?.v ?? null;
}

export async function setMeta(db: SqlDb, k: string, v: string): Promise<void> {
  await db.runAsync(
    'INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v',
    [k, v],
  );
}
