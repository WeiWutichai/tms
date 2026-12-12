import type { DriverApi, LoginResult, SignedIn } from '../api/client';
import { ApiProblemError, NetworkError, SessionExpiredError } from '../api/errors';
import type { DriverSession } from '../api/session';
import type { DriverOtpRequestResult, DriverPrivacyAck, DriverPrivacyNotice } from '../api/types';
import type { SqlDb } from '../offline/db';
import type { SignOutCheck, SyncEngine } from '../offline/sync';
import type { TodayCache } from '../offline/todayCache';
import { noLocation, type LocationGateway } from '../jobs/location';
import type { Workspace } from '../jobs/store';
import type { GpsTracker } from '../gps/tracker';
import type { MediaGateway } from '../media/gateway';
import type { PushGateway } from '../push/push';
import type { PermissionGateway } from './permissions';
import { PRIVACY_NOTICE_VERSION, ackCurrent, type PermRecord, type Prefs } from './prefs';

/** M10 กด "เริ่มใช้งาน" ก่อนประกาศโหลดเสร็จ: รอไม่เกินนี้ แล้วใช้แม่แบบ */
export const NOTICE_WAIT_MS = 3_000;
/** ส่งการรับทราบประกาศไม่สำเร็จ: ลองใหม่เมื่อมีจังหวะหลังจากนี้ (คิวขยับ / เน็ตกลับ / ดึงงานใหม่) */
export const ACK_RETRY_MS = 60_000;
/** ออกจากระบบ: รอส่งการรับทราบไม่เกินนี้ (ส่งไม่ทัน = คงไว้ในเครื่อง ส่งเมื่อคนเดิม login) */
export const ACK_SIGNOUT_WAIT_MS = 3_000;

const contentOf = (n: DriverPrivacyNotice) => ({
  controllerName: n.controllerName,
  dpoName: n.dpoName,
  dpoContact: n.dpoContact,
  retention: n.retention,
});

/**
 * สถานะการเข้าใช้แอปคนขับ (P2D-ST3-T02 — M1 / M10 / S5 / บังคับอัปเดต) แยกจาก React เพื่อ test flow ได้โดยไม่ต้อง render
 *
 * signedOut → (M1 OTP → เลือกบริษัท) → perm (M10 ครั้งแรกของบริษัท+คนขับ) → ready (M2)
 * ประกาศความเป็นส่วนตัวของบริษัทเปลี่ยน (DRV-241): `noticeDue` → M2 เรียก `reviewNotice()` เมื่อไม่มีเที่ยวที่กำลังทำ (ไม่ขัดงาน)
 * outbox: เปิด engine ใหม่ทุกครั้งที่ได้ session (ต่อ tenant + คนขับ) · ปิดทันทีเมื่อ S5 / ออกจากระบบ
 *   engine ตรวจเจ้าของคิวในฐานเอง (DRV-254): คิวค้างของคนขับคนอื่น → `foreignOwner` ไม่ส่ง ไม่รับบันทึก
 *   → controller ไม่คืน engine ตัวนั้นให้ UI (`engine()` = null) และบอกจำนวนใน `foreignQueue`
 * S5: ชั้น API บอก `sessionExpired` → ปิด engine + dialog → M1 ขั้น OTP เบอร์เดิม → login คนเดิม = engine ใหม่ส่งคิวต่อ
 * `upgradeRequired` (426) → dialog บังคับอัปเดต ปิดไม่ได้ (คงจนติดตั้งเวอร์ชันใหม่)
 */
export type Phase = 'booting' | 'signedOut' | 'perm' | 'ready';
export type Overlay = { kind: 'sess' } | { kind: 'upgrade'; storeUrl: string | null } | null;

export interface AppSnapshot {
  phase: Phase;
  overlay: Overlay;
  /** M1 เปิดที่ขั้น OTP ด้วยเบอร์เดิม (หลังกด "เข้าสู่ระบบ" ใน S5) */
  relogin: { phone: string } | null;
  session: DriverSession | null;
  /** เครื่องนี้เคยเข้าสู่ระบบสำเร็จ (M1 ไม่มีเน็ต: "ครั้งแรก" เฉพาะยังไม่เคย) */
  knownDevice: boolean;
  /** DRV-254: ฐานของ tenant นี้มีคิวค้างของคนขับคนอื่น — ไม่ส่ง และไม่มีคิวให้คนขับปัจจุบันใช้ (จำนวนรายการ) */
  foreignQueue: number;
  /** ประกาศความเป็นส่วนตัวของบริษัทใน session (จาก /driver/today หรือ cache) — null = ยังไม่รู้ */
  notice: DriverPrivacyNotice | null;
  /** ประกาศเปลี่ยนจากที่รับทราบไว้ — ต้องผ่าน M10 ใหม่เมื่อไม่ขัดงาน */
  noticeDue: boolean;
}

/** engine ของ tenant + คนขับหนึ่งคน พร้อมปิด/ลบฐาน */
export interface EngineHandle {
  engine: SyncEngine;
  /** cache งานวันนี้ (ฐานเดียวกับ outbox) — M2/M3 อ่านได้ออฟไลน์ (P2D-ST3-T03) */
  today?: TodayCache;
  /** ฐานของ tenant (meta ของจอ เช่น งานยกเลิกที่รับทราบแล้ว) */
  db?: SqlDb;
  /**
   * ตำแหน่งระหว่างมีเที่ยว (P2D-ST6-T04 — ฐานเดียวกับ outbox) · เริ่มเมื่อ engine ใช้ได้ · หยุดทันทีเมื่อ S5 / ออกจากระบบ
   * (DRV-242) · ไม่ส่ง = ไม่เก็บตำแหน่ง
   */
  gps?: GpsTracker;
  /** ปิด handle ของฐาน (ต้องปิดก่อนเปิดตัวใหม่บนไฟล์เดียวกัน) */
  close(): Promise<void>;
  /** ลบฐาน + กุญแจของ tenant (เรียกหลัง close — ออกจากระบบสำเร็จ DRV-246) */
  wipe(): Promise<void>;
}

export interface AppDeps {
  api: DriverApi;
  prefs: Prefs;
  permissions: PermissionGateway;
  /** เปิดฐาน + outbox ของ tenant สำหรับคนขับ (ไม่ส่ง = ไม่มีคิว เช่น test จอ) */
  openEngine?: (tenantId: string, driverId: string) => Promise<EngineHandle>;
  now?: () => number;
  /** ตำแหน่งของเครื่อง (S2 GPS ปิด / geofence ถึงจุด — P2D-ST3-T03) */
  location?: LocationGateway;
  /** เปิด URL นอกแอป: Google Maps (นำทาง) / dialer (โทร) */
  openUrl?: (url: string) => Promise<void>;
  /**
   * ค่าตั้งของบริษัทที่ /driver/today ยังไม่ส่งมา — hook ไว้ก่อน (ค่าเริ่ม false)
   * `hideContactPhone` = DRV-114 ซ่อนเบอร์ผู้ติดต่อ แสดงแค่ปุ่มโทร ([OPEN] spec/12 §3 P2D-ST3-T03)
   */
  flags?: { hideContactPhone?: boolean };
  /** UUIDv4 (Idempotency-Key ของคำขอที่จอสร้างเอง เช่น เปลี่ยนรถ) */
  newId?: () => string;
  /** error ที่กลืนไว้ไม่ให้แอปค้าง (log) */
  onError?: (e: unknown) => void;
  /**
   * หยุดการขอตำแหน่งที่ค้างจากรอบก่อน (ระบบคืน task เมื่อเปิดแอปใหม่) — เรียกเมื่อเปิดแอปแล้วไม่มี session
   * (มี session: tracker ของ session หยุด/เริ่มเองตามเที่ยว — DRV-242)
   */
  stopStaleGps?: () => Promise<void>;
  /** กล้อง/รูป/ลายเซ็นของเครื่อง (P2D-ST4-T01) — ไม่ส่ง = ถ่ายรูปไม่ได้ (จอแจ้ง) */
  media?: MediaGateway;
  /** P2D-ST2-T06 push ของเครื่อง (expo-notifications) — ไม่ส่ง = ไม่มี push (แอป poll เอง) */
  push?: PushGateway;
}

/**
 * `ok: false` = มีคิวค้าง ไม่ลบฐาน · `signedOut: true` = token ถูกเพิกถอนไปแล้ว (มีรายการเข้าคิวระหว่างรอ server)
 * — ออกจากระบบแล้วแต่คงฐานไว้ให้ login คนเดิมส่งต่อ
 */
export type SignOutResult = { ok: true } | { ok: false; check: SignOutCheck; signedOut?: boolean };

export function createAppController(deps: AppDeps) {
  const now = deps.now ?? Date.now;
  let snap: AppSnapshot = {
    phase: 'booting',
    overlay: null,
    relogin: null,
    session: null,
    knownDevice: false,
    foreignQueue: 0,
    notice: null,
    noticeDue: false,
  };
  /** ที่รับทราบไว้ของ session ปัจจุบัน */
  let ack: PermRecord | null = null;
  const listeners = new Set<() => void>();
  let cur: { tenantId: string; driverId: string; h: EngineHandle; usable: boolean } | null = null;
  /** งานเปิด/ปิด engine ทำทีละงาน (S5 ระหว่างกำลังเปิด ฯลฯ) */
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const p = chain.then(fn, fn);
    chain = p.catch(() => undefined);
    return p;
  };

  function set(p: Partial<AppSnapshot>) {
    snap = { ...snap, ...p };
    const noticeDue = snap.phase === 'ready' && !!ack && !ackCurrent(ack, snap.notice);
    if (noticeDue !== snap.noticeDue) snap = { ...snap, noticeDue };
    for (const l of listeners) l();
  }

  async function detach(o: { wipe?: boolean } = {}): Promise<void> {
    const c = cur;
    if (!c) return;
    cur = null;
    c.h.engine.stop();
    try {
      await c.h.gps?.stop(); // หยุดขอตำแหน่งก่อนปิดฐาน
      // review 12 ธ.ค. M-1 (DRV-246): ลบฐานของ tenant = ลบไฟล์รูป/ลายเซ็น/ใบเสร็จในเครื่องที่ฐานอ้างด้วย (ก่อนปิดฐาน — ต้องอ่านรายการไฟล์)
      if (o.wipe) await c.h.engine.removeLocalFiles().catch((e: unknown) => deps.onError?.(e));
      await c.h.close();
      if (o.wipe) await c.h.wipe();
    } catch (e) {
      deps.onError?.(e);
    }
  }

  /** ระหว่าง boot ยังไม่แสดง S5 (จอยังไม่พร้อม) — จำไว้แล้วแสดงหลัง boot */
  let expiredDuringBoot = false;

  /** S5: หยุด outbox ทันที (ไม่ส่งอะไรจนกว่าจะ login และตรวจเจ้าของคิวใหม่) — คิวอยู่ในฐานครบ */
  function showExpired() {
    if (snap.phase === 'signedOut') return;
    if (snap.phase === 'booting') {
      expiredDuringBoot = true;
      return;
    }
    if (snap.overlay?.kind === 'upgrade') return; // บังคับอัปเดตสำคัญกว่า
    void serial(() => detach());
    if (snap.overlay?.kind !== 'sess') set({ overlay: { kind: 'sess' } });
  }

  deps.api.onStateChange((s) => {
    if (s.kind === 'upgradeRequired') set({ overlay: { kind: 'upgrade', storeUrl: s.storeUrl } });
    else if (s.kind === 'sessionExpired') showExpired();
  });

  const ownerOf = (s: DriverSession) => ({
    tenantId: s.tenantId ?? '-',
    driverId: s.driverId ?? '-',
  });

  // ---------- ส่งการรับทราบประกาศให้ server (หลักฐาน) — เบื้องหลัง ไม่ขวาง login / งาน / ออกจากระบบ ----------
  let ackFlush: Promise<void> | null = null;
  let ackRetryAt = 0;
  let ackWrites: Promise<void> = Promise.resolve();

  /** เขียนตามลำดับ (ค่าหลังสุดชนะ) · เก็บไม่ได้ = log */
  function saveAck(owner: ReturnType<typeof ownerOf>, r: PermRecord): Promise<void> {
    ackWrites = ackWrites
      .then(() => deps.prefs.setPerm(owner, r))
      .catch((e: unknown) => deps.onError?.(e));
    return ackWrites;
  }

  async function sendAcks(s: DriverSession, owner: ReturnType<typeof ownerOf>): Promise<void> {
    for (;;) {
      const item = snap.session === s ? ack?.pending?.[0] : undefined;
      if (!item) return;
      const known = snap.notice?.version === item.noticeVersion ? snap.notice : null;
      try {
        await deps.api.privacyAck(
          { ...item, notice: item.notice ?? (known ? contentOf(known) : null) },
          owner,
        );
      } catch (e) {
        const refused =
          e instanceof ApiProblemError && e.permanent && e.status !== 401 && e.status !== 403;
        if (snap.session === s) ackRetryAt = refused ? Infinity : now() + ACK_RETRY_MS; // ถูกปฏิเสธ = ลองใหม่เมื่อเปิดแอปครั้งหน้า
        if (!(e instanceof NetworkError)) deps.onError?.(e);
        return; // ไม่ทิ้ง — ยังอยู่ในเครื่อง
      }
      if (snap.session !== s || !ack) return; // ส่งแล้วแต่ session เปลี่ยน: ครั้งหน้าส่งซ้ำได้ (server กันซ้ำ)
      ack = { ...ack, pending: ack.pending?.filter((x) => x.clientAckId !== item.clientAckId) };
      await saveAck(owner, ack);
    }
  }

  function flushAcks(force = false): Promise<void> {
    const s = snap.session;
    if (ackFlush) return ackFlush;
    if (!s?.tenantId || !s.driverId || !ack?.pending?.length) return Promise.resolve();
    if (!force && now() < ackRetryAt) return Promise.resolve();
    const p = sendAcks(s, ownerOf(s)).finally(() => {
      ackFlush = null;
      if (snap.session !== s) void flushAcks(); // คนขับใหม่ login ระหว่างรอ
    });
    ackFlush = p;
    return p;
  }

  /** รายการที่จะส่ง — session ไม่รู้บริษัท/คนขับ = ไม่ส่ง */
  function ackItem(
    s: DriverSession | null,
    r: PermRecord,
    o: Pick<DriverPrivacyAck, 'source' | 'notice' | 'locale'>,
  ): DriverPrivacyAck | null {
    if (!s?.tenantId || !s.driverId || !deps.newId) return null;
    const at = Date.parse(r.ackAt);
    return {
      clientAckId: deps.newId(),
      noticeVersion: r.noticeVersion,
      templateVersion: r.templateVersion,
      acknowledgedAt: Number.isFinite(at) ? new Date(at).toISOString() : null,
      ...o,
    };
  }

  /**
   * แอป 0.0.3–0.0.4 เก็บไว้ในเครื่องอย่างเดียว → เข้าคิวส่งครั้งเดียว
   * เฉพาะที่มีเวอร์ชันประกาศของบริษัท: ค่าที่ไม่มีอาจย้ายมาจาก 0.0.2 ซึ่งเก็บต่อเครื่อง (ไม่รู้ว่าคนขับคนไหนกด)
   */
  function queueStoredAck(s: DriverSession): void {
    if (!ack || ack.ackId || !ack.noticeVersion) return;
    const item = ackItem(s, ack, { source: 'stored' });
    if (!item) return;
    ack = { ...ack, ackId: item.clientAckId, pending: [...(ack.pending ?? []), item] };
    void saveAck(ownerOf(s), ack);
  }

  /**
   * ยังไม่เคยรับทราบ (บริษัท + คนขับนี้) = M10 · เคยแล้ว = ใช้งานต่อ (ประกาศเปลี่ยน → `noticeDue`)
   * `boot`: แอป ≤ 0.0.2 เก็บต่อเครื่อง → นับเป็นของ session ที่ค้างอยู่ (ไม่ล็อกคนขับที่อัปเดตแอปกลางเที่ยว/ออฟไลน์)
   */
  async function phaseAfterLogin(s: DriverSession, boot: boolean): Promise<Phase> {
    ack = null;
    ackRetryAt = 0;
    await ackWrites;
    const log = (e: unknown) => {
      deps.onError?.(e);
      return null;
    };
    // อ่าน/เขียน/ลบไม่ได้ = ไม่ทำให้หลุดจากระบบ (อย่างมากผ่าน M10 ใหม่)
    ack = await deps.prefs.perm(ownerOf(s)).catch(log);
    let migrated = true;
    if (!ack && boot) {
      const legacy = await deps.prefs.legacyPerm().catch((e: unknown) => {
        migrated = false;
        return log(e);
      });
      if (legacy) {
        ack = legacy;
        await deps.prefs.setPerm(ownerOf(s), legacy).catch((e: unknown) => {
          migrated = false; // ยังไม่ได้เก็บแบบใหม่ → เก็บของเดิมไว้ให้รอบหน้า
          log(e);
        });
      }
    }
    if (migrated) await deps.prefs.clearLegacyPerm().catch(log);
    queueStoredAck(s);
    return ack ? 'ready' : 'perm';
  }

  function noteNotice(n: DriverPrivacyNotice | null | undefined): void {
    void flushAcks();
    if (!n || typeof n.version !== 'string' || n.version === snap.notice?.version) return;
    set({ notice: n });
  }

  /** กำลังดึงประกาศ (M10 เพิ่งเปิด) */
  let noticeLoad: Promise<void> | null = null;
  function startNotice(s: DriverSession): void {
    const p = fetchNotice(s).finally(() => {
      if (noticeLoad === p) noticeLoad = null;
    });
    noticeLoad = p;
  }

  /** M10: ดึงประกาศของบริษัทเบื้องหลัง — ต่อเน็ตไม่ได้ = ใช้แม่แบบในแอป (ไม่ล็อกคนขับ) */
  async function fetchNotice(s: DriverSession): Promise<void> {
    try {
      const cache = cur?.usable ? cur.h.today : undefined;
      let n: DriverPrivacyNotice | undefined;
      if (cache) n = (await cache.refresh())?.data.privacyNotice;
      else {
        const r = await deps.api.today({});
        if (!r.notModified) n = r.data.privacyNotice;
      }
      if (snap.session === s) noteNotice(n);
    } catch (e) {
      if (e instanceof SessionExpiredError) {
        if (snap.session === s) showExpired();
      } else if (!(e instanceof NetworkError)) deps.onError?.(e);
    }
  }

  /**
   * เปิด engine ใหม่ของ session (ปิดตัวเดิมก่อนเสมอ) — ไม่มี driverId = ไม่เปิด (fail-safe ไม่ส่งคิวที่ไม่รู้เจ้าของ)
   * เปิดไม่ได้ = ยังเข้าแอปได้แต่ไม่มีคิว (DECISION 6 ใน spec/12 §3)
   */
  function attachEngine(s: DriverSession): Promise<void> {
    return serial(async () => {
      await detach();
      set({ foreignQueue: 0 });
      if (!deps.openEngine || !s.tenantId) return;
      if (!s.driverId) {
        deps.onError?.(new Error('session has no driverId — outbox disabled'));
        return;
      }
      let h: EngineHandle;
      try {
        h = await deps.openEngine(s.tenantId, s.driverId);
      } catch (e) {
        deps.onError?.(e);
        return;
      }
      cur = { tenantId: s.tenantId, driverId: s.driverId, h, usable: false };
      try {
        await h.engine.start(); // ตรวจเจ้าของก่อนส่ง (foreignOwner = ไม่ส่ง)
        const st = await h.engine.status();
        if (st.paused === 'foreignOwner') {
          set({ foreignQueue: st.pending + st.failed + st.pendingFiles + st.failedFiles });
          return;
        }
        cur.usable = true;
        h.engine.onChange(() => void flushAcks()); // เน็ตกลับ / คิวขยับ
        await h.gps?.start();
      } catch (e) {
        deps.onError?.(e);
        await detach();
      }
    });
  }

  /** เข้าสู่ระบบสำเร็จ (OTP / QR) → เปิดคิวของคนขับ แล้วไป M10 / M2 */
  async function enter(r: SignedIn): Promise<void> {
    await deps.prefs.setKnownDevice().catch((e: unknown) => deps.onError?.(e));
    set({ knownDevice: true });
    set({ session: r.session, overlay: null, relogin: null, notice: null });
    await attachEngine(r.session); // ล้มภายใน = ไม่มีคิว แต่ยังเข้าแอป (ได้ token แล้ว)
    let phase: Phase = 'perm';
    try {
      phase = await phaseAfterLogin(r.session, false);
    } catch (e) {
      deps.onError?.(e);
    }
    set({ phase });
    if (phase === 'perm') startNotice(r.session);
    void flushAcks();
  }

  const ctl = {
    get: (): AppSnapshot => snap,
    subscribe(cb: () => void): () => void {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    permissions: deps.permissions,
    api: deps.api,
    location: deps.location ?? noLocation,
    openUrl: deps.openUrl ?? (async () => undefined),
    flags: deps.flags ?? {},
    /** P2D-ST2-T06 push ของเครื่อง — null = ไม่มี (แอป poll เอง) */
    push: deps.push ?? null,
    /** เวลาปัจจุบันของแอป (จอที่แสดงเวลา/วันที่ — test ควบคุมนาฬิกาได้) */
    now: (): number => now(),
    onError: (e: unknown) => deps.onError?.(e),
    newId: deps.newId,
    media: deps.media ?? null,
    /** outbox ของคนขับปัจจุบัน — null = ไม่มีคิวให้ใช้ (ยังไม่ login / เปิดฐานไม่ได้ / คิวค้างของคนอื่น) */
    engine: (): SyncEngine | null => (cur?.usable ? cur.h.engine : null),
    /** ตำแหน่งระหว่างมีเที่ยวของ session ปัจจุบัน (P2D-ST6-T04) — null เมื่อ engine() เป็น null */
    gps: (): GpsTracker | null => (cur?.usable ? (cur.h.gps ?? null) : null),
    /** outbox + cache งานวันนี้ + ฐาน ของคนขับปัจจุบัน (M2/M3) — null เมื่อ engine() เป็น null */
    workspace: (): Workspace | null =>
      cur?.usable
        ? { engine: cur.h.engine, today: cur.h.today ?? null, db: cur.h.db ?? null }
        : null,

    /** เปิดแอป: มี token ในเครื่อง = เข้าใช้ต่อได้ทันที (ไม่ต้องต่อเน็ต — offline-first) · ล้มผิดคาด = M1 */
    async boot(): Promise<void> {
      try {
        const known = await deps.prefs.knownDevice().catch(() => false);
        const s = await deps.api.restore();
        set({ knownDevice: known || !!s });
        if (!s) {
          await deps.stopStaleGps?.().catch((e: unknown) => deps.onError?.(e));
          set({ phase: 'signedOut', session: null, relogin: null });
          return;
        }
        set({ session: s, notice: null });
        expiredDuringBoot = false;
        await attachEngine(s);
        const phase = await phaseAfterLogin(s, true);
        const cached = cur?.usable ? await cur.h.today?.get().catch(() => null) : null;
        noteNotice(cached?.data.privacyNotice);
        set({ phase });
        if (phase === 'perm') startNotice(s);
        void flushAcks();
        // token หมดอายุ/ถูกเพิกถอนระหว่างเปิดแอป (outbox ส่งตอน start แล้ว refresh ถูกปฏิเสธ) → S5
        if (expiredDuringBoot || deps.api.state().kind === 'sessionExpired') showExpired();
      } catch (e) {
        deps.onError?.(e);
        await deps.stopStaleGps?.().catch((x: unknown) => deps.onError?.(x));
        set({ phase: 'signedOut', session: null, relogin: null });
      }
    },

    /**
     * จอ/งานที่เรียก API เองส่ง error มาที่นี่ — SessionExpiredError ขณะยังไม่มี dialog → S5
     * (ชั้น API แจ้ง `sessionExpired` ครั้งเดียวต่อการเปลี่ยนสถานะ — คำขอถัดไปที่ล้มซ้ำต้องขึ้น S5 ได้เหมือนกัน)
     */
    noteError(e: unknown): void {
      if (e instanceof SessionExpiredError) showExpired();
    },

    /** M1 "ขอรหัส OTP" / "ส่งรหัสอีกครั้ง" — `phone` เป็น E.164 */
    requestOtp(phone: string): Promise<DriverOtpRequestResult> {
      return deps.api.requestOtp(phone);
    },

    /** M1 ยืนยันรหัส / เลือกบริษัท — สำเร็จแล้วไป M10 (ครั้งแรกของเครื่อง) หรือ M2 */
    async login(input: {
      phone: string;
      otp: string;
      tenantId?: string;
      remember: boolean;
    }): Promise<LoginResult> {
      const r = await deps.api.login(input);
      // P2D-ST6-T01 M9 "สลับบริษัท" แสดงเมื่อเบอร์นี้อยู่หลายบริษัท (เลือกบริษัทแล้ว login ส่ง tenantId มา)
      if (r.kind === 'chooseTenant')
        await deps.prefs
          .setTenantCount?.(r.tenants.length)
          .catch((e: unknown) => deps.onError?.(e));
      else if (r.kind === 'signedIn' && !input.tenantId)
        await deps.prefs.setTenantCount?.(1).catch((e: unknown) => deps.onError?.(e));
      if (r.kind === 'signedIn') {
        await deps.prefs.setLastPhone(input.phone).catch((e: unknown) => deps.onError?.(e));
        await enter(r);
      }
      return r;
    },

    /**
     * D-85 เข้าด้วย QR / รหัส 8 หลัก — หลังได้ token ทำเหมือน OTP ทุกอย่าง (คิวค้างของคนขับอื่นไม่ถูกส่ง — DRV-254)
     * ไม่จำเบอร์: S5 ครั้งหน้ากลับ M1 ที่มีปุ่มสแกน QR และไม่ส่ง SMS เอง (เบอร์ที่จำไว้อาจเป็นของคนก่อน)
     */
    async loginQr(input: { qrToken: string } | { loginCode: string }): Promise<void> {
      const r = await deps.api.loginQr(input);
      await deps.prefs.clearLastPhone().catch((e: unknown) => deps.onError?.(e));
      await deps.prefs.setTenantCount?.(1).catch((e: unknown) => deps.onError?.(e));
      await enter(r);
    },

    /** S5 ปุ่ม "เข้าสู่ระบบ" → M1 ขั้น OTP ด้วยเบอร์เดิม (ต้นแบบ lstep: 'otp') */
    async reloginFromS5(): Promise<void> {
      const phone = (await deps.prefs.lastPhone().catch(() => null)) ?? '';
      set({
        overlay: null,
        phase: 'signedOut',
        session: null,
        relogin: phone ? { phone } : null,
      });
    },

    /** ประกาศความเป็นส่วนตัวของบริษัทจาก /driver/today */
    noteNotice,

    /** M2 ไม่มีเที่ยวที่กำลังทำ → M10 รับทราบประกาศใหม่ (ระหว่างเที่ยวไม่เรียก — spec/04 §21 ข้อ 8) */
    reviewNotice(): void {
      if (snap.noticeDue) set({ phase: 'perm' });
    },

    /**
     * M10 "เริ่มใช้งาน" — บันทึกเวอร์ชันประกาศที่แสดงบนจอ (`shown`) + คำตอบสิทธิ์ (ต่อบริษัท + คนขับ)
     * ประกาศกำลังโหลด → รอสั้น ๆ (กันถาม M10 ซ้ำ) · มาถึงและไม่ใช่ที่แสดง = `false` (จอแสดงของใหม่ให้ติ๊กอีกครั้ง)
     */
    async completePerm(
      answers: PermRecord['answers'],
      shown: DriverPrivacyNotice | null,
      locale?: DriverPrivacyAck['locale'],
    ): Promise<boolean> {
      const at = snap.session;
      if (!shown && noticeLoad) {
        let h: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          noticeLoad,
          new Promise<void>((resolve) => {
            h = setTimeout(resolve, NOTICE_WAIT_MS);
          }),
        ]);
        clearTimeout(h);
        if (snap.session !== at || snap.phase !== 'perm') return true;
        if (snap.notice) return false;
      }
      const r: PermRecord = {
        templateVersion: PRIVACY_NOTICE_VERSION,
        noticeVersion: shown?.version ?? null,
        ackAt: new Date(now()).toISOString(),
        answers,
      };
      const item = ackItem(snap.session, r, {
        source: 'live',
        notice: shown ? contentOf(shown) : null,
        locale: locale ?? null,
      });
      // เก็บลงเครื่องไม่ได้ก็ไม่ถามวนใน session นี้
      const kept = ack?.pending ?? [];
      ack = item
        ? { ...r, ackId: item.clientAckId, pending: [...kept, item] }
        : { ...r, pending: kept };
      if (snap.session) await saveAck(ownerOf(snap.session), ack);
      set({ phase: 'ready' });
      void flushAcks(true);
      return true;
    },

    /** P2D-ST6-T01 จำนวนบริษัทของเบอร์นี้ (M9) */
    tenantCount: (): Promise<number> => deps.prefs.tenantCount?.() ?? Promise.resolve(1),

    /**
     * P2D-ST6-T01 M9 สลับบริษัท: ออกจากบริษัทนี้ตามกติกาเดียวกับออกจากระบบ (DRV-246 คิวค้าง = ไม่ออก · ข้อมูลออฟไลน์แยกต่อบริษัท)
     * แล้วเปิด M1 ขั้น OTP ด้วยเบอร์เดิม → เลือกบริษัทอื่น
     */
    async switchCompany(): Promise<SignOutResult> {
      const phone = await deps.prefs.lastPhone().catch(() => null);
      return ctl.signOut({ relogin: phone ? { phone } : null });
    },

    /**
     * ออกจากระบบ (ใช้จาก M9 — DRV-246): ส่งคิวของตัวเองก่อน ยังค้าง = ไม่ออก (คืนจำนวนให้ UI แสดง "ส่งตอนนี้")
     * บังคับออกทั้งที่ค้างทำได้เฉพาะ admin จากเว็บ (ไม่มีในแอป) · ออกสำเร็จ = ลบฐาน + กุญแจของ tenant นั้น + เบอร์ที่จำไว้
     * คิวค้างของคนขับคนอื่น (foreignOwner) ไม่ใช่ของคนนี้ — ออกได้ และไม่ลบฐาน (เจ้าของ login แล้วส่งต่อได้)
     * `relogin` = เปิด M1 ขั้น OTP ด้วยเบอร์นี้หลังออก (สลับบริษัท) · มี push = ล้าง token ของเครื่องที่ server ก่อน revoke
     */
    async signOut(o: { relogin?: { phone: string } | null } = {}): Promise<SignOutResult> {
      const c = cur;
      const own = !!c?.usable;
      if (c && own) {
        const check = await c.h.engine.prepareSignOut();
        if (!check.safe) return { ok: false, check };
        // ตำแหน่งที่ค้าง: ส่งชุดเดียว (≤ 100 จุด) ไม่ขวางการออก (ไม่ใช่หลักฐานงาน — ลบไปพร้อมฐาน)
        await c.h.gps?.flush({ all: true, once: true });
      }
      if (ack?.pending?.length) {
        let h: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          flushAcks(true),
          new Promise<void>((resolve) => {
            h = setTimeout(resolve, ACK_SIGNOUT_WAIT_MS);
          }),
        ]);
        clearTimeout(h);
      }
      // ตั้งแต่นี้ UI ไม่ได้ engine แล้ว (กันบันทึกเพิ่มระหว่างรอ server) และหยุดส่ง
      if (c) {
        c.usable = false;
        c.h.engine.stop();
        await c.h.gps?.stop(); // DRV-242: ออกจากระบบ = หยุดขอตำแหน่งทันที
        set({});
      }
      // P2D-ST2-T06 เลิกรับ push ของเครื่องนี้ก่อน revoke (server ล้าง push_token ตอน revoke ด้วย — ทำซ้ำได้) · ออฟไลน์ = ข้าม
      if (deps.push)
        await deps.api
          .call('PUT', '/v1/driver/me/devices/current/push-token', { body: { token: null } })
          .catch(() => undefined);
      await deps.api.logout();
      // ตรวจซ้ำก่อนลบ (TOCTOU): มีรายการเข้าคิวระหว่างรอ revoke → ไม่ลบฐาน คงไว้ให้คนเดิม login แล้วส่งต่อ
      const left = await serial(async () => {
        if (c && own && cur === c) {
          const again = await c.h.engine.signOutCheck();
          if (!again.safe) {
            await detach();
            return again;
          }
        }
        await detach({ wipe: own && cur === c });
        return null;
      });
      if (!left) await deps.prefs.clearLastPhone().catch((e: unknown) => deps.onError?.(e));
      set({
        phase: 'signedOut',
        session: null,
        relogin: left ? null : (o.relogin ?? null),
        overlay: null,
        foreignQueue: 0,
      });
      return left ? { ok: false, check: left, signedOut: true } : { ok: true };
    },
  };
  return ctl;
}

export type AppController = ReturnType<typeof createAppController>;
