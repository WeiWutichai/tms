/**
 * ของสำหรับ test ของ outbox (ไม่ถูก import จากโค้ดแอป):
 * - SQLite ในหน่วยความจำผ่าน node:sqlite (Node 22) แทน expo-sqlite/SQLCipher — SQL ชุดเดียวกัน
 * - นาฬิกา / เครือข่าย / ตัวตั้งเวลา ที่ test คุมได้
 */
import { DatabaseSync } from 'node:sqlite';
import type { SqlDb, SqlParam } from './db';
import type { Clock, NetworkMonitor, Scheduler } from './sync';

export function nodeSqlite(path = ':memory:'): SqlDb & { raw: DatabaseSync } {
  const raw = new DatabaseSync(path);
  let depth = 0;
  return {
    raw,
    async execAsync(sql) {
      raw.exec(sql);
    },
    async runAsync(sql, params: SqlParam[]) {
      const r = raw.prepare(sql).run(...params);
      return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) };
    },
    async getAllAsync<T>(sql: string, params: SqlParam[]) {
      return raw.prepare(sql).all(...params) as T[];
    },
    async getFirstAsync<T>(sql: string, params: SqlParam[]) {
      return (raw.prepare(sql).get(...params) as T | undefined) ?? null;
    },
    async withTransactionAsync(task) {
      // ซ้อนกันได้ (savepoint) เหมือนการเรียกซ้อนใน expo-sqlite
      const sp = `sp${depth++}`;
      raw.exec(depth === 1 ? 'BEGIN' : `SAVEPOINT ${sp}`);
      try {
        await task();
        raw.exec(depth === 1 ? 'COMMIT' : `RELEASE ${sp}`);
      } catch (e) {
        raw.exec(depth === 1 ? 'ROLLBACK' : `ROLLBACK TO ${sp}`);
        throw e;
      } finally {
        depth--;
      }
    },
  };
}

export function fakeClock(
  start: number,
): Clock & { set(ms: number): void; advance(ms: number): void } {
  let t = start;
  return {
    now: () => t,
    set(ms) {
      t = ms;
    },
    advance(ms) {
      t += ms;
    },
  };
}

export function fakeNetwork(online = true): NetworkMonitor & { set(v: boolean): void } {
  let on = online;
  const subs = new Set<(v: boolean) => void>();
  return {
    isOnline: async () => on,
    subscribe(cb) {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    set(v) {
      on = v;
      for (const s of subs) s(v);
    },
  };
}

/** ตัวตั้งเวลาที่เดินตามนาฬิกาปลอม — `tick()` รันงานที่ถึงเวลาแล้ว */
export function fakeScheduler(clock: { now(): number }) {
  let id = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const s: Scheduler & { pending(): number[]; tick(): Promise<void> } = {
    setTimeout(fn, ms) {
      id += 1;
      timers.set(id, { at: clock.now() + ms, fn });
      return id;
    },
    clearTimeout(h) {
      timers.delete(h as number);
    },
    /** เวลาที่ตั้งไว้ (ms นับจากตอนนี้) เรียงน้อย→มาก */
    pending() {
      return [...timers.values()].map((x) => x.at - clock.now()).sort((a, b) => a - b);
    },
    async tick() {
      for (const [k, v] of [...timers]) {
        if (v.at <= clock.now()) {
          timers.delete(k);
          v.fn();
        }
      }
      // ปล่อยให้ promise ที่งานเริ่มไว้ทำจนจบ
      for (let i = 0; i < 20; i++) await Promise.resolve();
    },
  };
  return s;
}
