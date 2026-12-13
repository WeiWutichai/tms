import { ApiProblemError, NetworkError, SessionExpiredError } from '../api/errors';
import type { DriverMe, DriverNotification, MeApi } from '../api/me';
import { getMeta, setMeta, type SqlDb } from '../offline/db';

/**
 * ข้อมูลของ M9 ของฉัน (`/v1/driver/me`) + M18 ข้อความ (`/v1/driver/notifications`) ต่อ session — P2D-ST6-T01/T02
 *
 * - เก็บผลล่าสุดในฐานของ tenant (meta) → เปิดจอได้ตอนออฟไลน์ (offline-first docs/04 E2.2)
 * - "อ่านแล้ว" บันทึกในเครื่องทันที (optimistic) แล้วส่งเมื่อออนไลน์ — ส่งไม่ได้ = ค้างใน meta ส่งรอบถัดไป
 * - ดึงใหม่: เปิดจอ / กลับมาที่แอป / ทุก 4 นาทีตอนอยู่หน้าจอ / ได้ push (ไม่มี push = poll — docs/04 E2.2)
 */
export interface AccountSnapshot {
  me: DriverMe | null;
  /** `me` มาจาก server ในรอบล่าสุดของ session นี้ (false = ค่าจากเครื่อง / ดึงรอบล่าสุดไม่สำเร็จ — อย่าใช้ตัดสินแทน server) */
  meFresh: boolean;
  items: DriverNotification[];
  unread: number;
  /** ดึงรายการข้อความครั้งแรกเสร็จแล้ว (ก่อนนี้ไม่แสดงจอว่าง) */
  loaded: boolean;
}

export interface AccountDeps {
  api: MeApi;
  db: () => SqlDb | null;
  now?: () => number;
  noteError?: (e: unknown) => void;
  onError?: (e: unknown) => void;
}

const ME_KEY = 'me.cache';
const INBOX_KEY = 'inbox.cache';
const READ_KEY = 'inbox.pendingRead';

/** ไม่ใช่ปัญหาของเครื่อง (เน็ต / server ปฏิเสธ) — ไม่ต้อง log */
function quiet(e: unknown): boolean {
  return e instanceof NetworkError || e instanceof ApiProblemError;
}

export function createAccountStore(deps: AccountDeps) {
  let snap: AccountSnapshot = { me: null, meFresh: false, items: [], unread: 0, loaded: false };
  const listeners = new Set<() => void>();
  let stopped = false;
  const set = (p: Partial<AccountSnapshot>) => {
    snap = { ...snap, ...p };
    listeners.forEach((l) => l());
  };
  const fail = (e: unknown) => {
    if (e instanceof SessionExpiredError) deps.noteError?.(e);
    else if (!quiet(e)) deps.onError?.(e);
  };

  async function readMeta<T>(k: string): Promise<T | null> {
    const db = deps.db();
    if (!db) return null;
    try {
      const raw = await getMeta(db, k);
      return raw ? (JSON.parse(raw) as T) : null;
    } catch {
      return null;
    }
  }
  async function writeMeta(k: string, v: unknown) {
    const db = deps.db();
    if (db) await setMeta(db, k, JSON.stringify(v)).catch(() => undefined);
  }

  const unreadOf = (items: DriverNotification[], serverUnread: number, shown: number) =>
    // server นับทั้งหมด · รายการที่อ่านในเครื่องแต่ยังไม่ส่ง ถูกหักแล้วใน items
    Math.max(0, serverUnread - shown + items.filter((n) => !n.readAt).length);

  /** ส่ง "อ่านแล้ว" ที่ค้าง (null ใน list = อ่านทั้งหมด) */
  async function flushReads(): Promise<void> {
    const pend = (await readMeta<(string | null)[]>(READ_KEY)) ?? [];
    if (!pend.length) return;
    const all = pend.includes(null);
    await deps.api.readNotifications(all ? undefined : (pend as string[]));
    await writeMeta(READ_KEY, []);
  }

  async function refreshInbox(): Promise<void> {
    try {
      await flushReads().catch(fail);
      const r = await deps.api.notifications();
      if (stopped) return;
      const local = new Set(
        ((await readMeta<(string | null)[]>(READ_KEY)) ?? []).filter((x): x is string => !!x),
      );
      const allLocal = ((await readMeta<(string | null)[]>(READ_KEY)) ?? []).includes(null);
      const at = new Date(deps.now?.() ?? Date.now()).toISOString();
      const items = r.data.map((n) =>
        !n.readAt && (allLocal || local.has(n.id)) ? { ...n, readAt: at } : n,
      );
      const serverShownUnread = r.data.filter((n) => !n.readAt).length;
      set({ items, unread: unreadOf(items, r.unread, serverShownUnread), loaded: true });
      await writeMeta(INBOX_KEY, { items, unread: snap.unread });
    } catch (e) {
      set({ loaded: true });
      fail(e);
    }
  }

  async function refreshMe(): Promise<void> {
    try {
      const me = await deps.api.me();
      if (stopped) return;
      set({ me, meFresh: true });
      await writeMeta(ME_KEY, me);
    } catch (e) {
      if (!stopped) set({ meFresh: false });
      fail(e);
    }
  }

  return {
    get: () => snap,
    subscribe(cb: () => void): () => void {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    async start(): Promise<void> {
      const me = await readMeta<DriverMe>(ME_KEY);
      const box = await readMeta<{ items: DriverNotification[]; unread: number }>(INBOX_KEY);
      if (!stopped)
        set({
          ...(me ? { me } : {}),
          ...(box ? { items: box.items, unread: box.unread, loaded: true } : {}),
        });
      await Promise.all([refreshInbox(), refreshMe()]);
    },
    stop(): void {
      stopped = true;
      listeners.clear();
    },
    refreshInbox,
    refreshMe,
    refresh: () => Promise.all([refreshInbox(), refreshMe()]).then(() => undefined),
    /** อ่านแล้ว (ไม่ระบุ = ทั้งหมด) — ในเครื่องทันที แล้วส่ง (ออฟไลน์ = ค้างส่งรอบถัดไป) */
    async markRead(ids?: string[]): Promise<void> {
      const at = new Date(deps.now?.() ?? Date.now()).toISOString();
      const hit = new Set(ids ?? []);
      const items = snap.items.map((n) =>
        !n.readAt && (!ids || hit.has(n.id)) ? { ...n, readAt: at } : n,
      );
      const newly = snap.items.filter((n, i) => !n.readAt && items[i]!.readAt).length;
      if (!newly && ids) return;
      set({ items, unread: ids ? Math.max(0, snap.unread - newly) : 0 });
      await writeMeta(INBOX_KEY, { items, unread: snap.unread });
      const pend = (await readMeta<(string | null)[]>(READ_KEY)) ?? [];
      await writeMeta(READ_KEY, ids ? [...pend, ...ids] : [null]);
      try {
        await flushReads();
      } catch (e) {
        fail(e);
      }
    },
  };
}

export type AccountStore = ReturnType<typeof createAccountStore>;
