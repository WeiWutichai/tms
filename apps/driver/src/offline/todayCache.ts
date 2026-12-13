import { ApiProblemError, NetworkError } from '../api/errors';
import type { TodayResult } from '../api/client';
import type { DriverAppSettings, DriverToday } from '../api/types';
import { setMeta, type SqlDb } from './db';
import type { Clock } from './sync';

/**
 * cache งานวันนี้ (docs/01 §5.5: "response นี้คือสิ่งที่แอป cache ไว้ใช้ offline ทั้งวัน; รองรับ If-None-Match → 304")
 * เปิดแอป = อ่านจาก SQLite ทันที (ไม่รอเน็ต) แล้วค่อย refresh เบื้องหลัง
 */
export interface TodaySource {
  today(o: { date?: string; etag?: string | null }): Promise<TodayResult>;
}

export interface CachedToday {
  data: DriverToday;
  etag: string | null;
  fetchedAt: number;
  /** มาจากไหนรอบนี้: network = ได้ของใหม่ · notModified = 304 · cache = ต่อเน็ตไม่ได้ ใช้ของเดิม */
  source: 'network' | 'notModified' | 'cache';
}

export function createTodayCache(deps: {
  db: SqlDb;
  api: TodaySource;
  clock: Clock;
  /** เรียกทุกครั้งที่ได้ข้อมูลใหม่ (ให้ outbox รู้สถานะเที่ยว — purge) */
  onTrips?: (trips: { id: string; status: string }[]) => Promise<void>;
  /** ค่าตั้งแอปของบริษัท — ทุกครั้งที่ต่อ server ได้ (รวม 304) */
  onSettings?: (s: DriverAppSettings) => Promise<void>;
  /**
   * review 12 ธ.ค. M-1: งานเก็บกวาดหลังต่อ server ได้ (200 / 304) — ลบข้อมูลเที่ยวที่ปิดเกิน 7 วัน (DRV-069 `engine.purgeIfDue`)
   * ล้ม = ไม่กระทบผลของ refresh
   */
  afterRefresh?: () => Promise<unknown>;
}) {
  const { db, api, clock } = deps;
  const keyOf = (date?: string) => date ?? 'all';

  async function get(date?: string): Promise<Omit<CachedToday, 'source'> | null> {
    const r = await db.getFirstAsync<{ etag: string | null; body: string; fetched_ms: number }>(
      'SELECT etag, body, fetched_ms FROM today_cache WHERE k = ?',
      [keyOf(date)],
    );
    if (!r) return null;
    return { data: JSON.parse(r.body) as DriverToday, etag: r.etag, fetchedAt: r.fetched_ms };
  }

  return {
    get,
    /**
     * ดึงใหม่ด้วย ETag เดิม · ต่อเน็ตไม่ได้ / server ล้มชั่วคราว → คืน cache (ถ้ามี)
     * error ที่ต้องให้ผู้ใช้เห็น (401 → S5, 426, 4xx ถาวร) ส่งต่อ
     */
    async refresh(date?: string): Promise<CachedToday | null> {
      const cached = await get(date);
      const t0 = clock.now();
      let r: TodayResult;
      try {
        r = await api.today({ date, etag: cached?.etag ?? null });
      } catch (e) {
        const transient =
          e instanceof NetworkError || (e instanceof ApiProblemError && !e.permanent);
        if (transient) return cached ? { ...cached, source: 'cache' } : null;
        throw e;
      }
      const now = clock.now();
      if (r.notModified) {
        if (!cached) return null; // 304 โดยไม่มี cache ไม่ควรเกิด (ไม่ได้ส่ง ETag)
        await db.runAsync('UPDATE today_cache SET fetched_ms = ? WHERE k = ?', [now, keyOf(date)]);
        if (cached.data.appSettings) await deps.onSettings?.(cached.data.appSettings);
        // 304 = เที่ยวใน cache ยังเป็นของปัจจุบัน → บอก outbox ว่ายังเห็นอยู่ (ไม่ให้ purge นับว่าหายจาก /today ครบ 7 วัน)
        await deps.onTrips?.(cached.data.trips.map((t) => ({ id: t.id, status: t.status })));
        await deps.afterRefresh?.().catch(() => undefined);
        return { ...cached, fetchedAt: now, source: 'notModified' };
      }
      await db.runAsync(
        `INSERT INTO today_cache (k, etag, body, fetched_ms) VALUES (?, ?, ?, ?)
         ON CONFLICT (k) DO UPDATE SET etag = excluded.etag, body = excluded.body, fetched_ms = excluded.fetched_ms`,
        [keyOf(date), r.etag, JSON.stringify(r.data), now],
      );
      // offset = เวลาเครื่อง − เวลา server (สัญญาเดียวกับ server: occurredAt − offset · DR-13 ไม่แก้ occurredAt)
      const server = Date.parse(r.data.serverTime);
      if (Number.isFinite(server)) {
        await setMeta(db, 'clockOffsetMs', String(Math.round((t0 + now) / 2 - server)));
      }
      if (r.data.appSettings) await deps.onSettings?.(r.data.appSettings);
      await deps.onTrips?.(r.data.trips.map((t) => ({ id: t.id, status: t.status })));
      await deps.afterRefresh?.().catch(() => undefined);
      return { data: r.data, etag: r.etag, fetchedAt: now, source: 'network' };
    },
  };
}

export type TodayCache = ReturnType<typeof createTodayCache>;
