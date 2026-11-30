import type { DriverApi, LoginResult } from '../api/client';
import type { DriverSession } from '../api/session';
import type { DriverOtpRequestResult } from '../api/types';
import type { SignOutCheck, SyncEngine } from '../offline/sync';
import type { PermissionGateway } from './permissions';
import { PRIVACY_NOTICE_VERSION, permDone, type PermRecord, type Prefs } from './prefs';

/**
 * สถานะการเข้าใช้แอปคนขับ (P2D-ST3-T02 — M1 / M10 / S5 / บังคับอัปเดต) แยกจาก React เพื่อ test flow ได้โดยไม่ต้อง render
 *
 * signedOut → (M1 OTP → เลือกบริษัท) → perm (M10 ครั้งแรกของเครื่อง) → ready (M2)
 * ระหว่างใช้งาน: ชั้น API บอก `sessionExpired` → dialog S5 (คิวในเครื่องอยู่ครบ — engine หยุดเอง) → M1 ขั้น OTP เบอร์เดิม
 *   → login คนเดิม = `engine.resume()` ส่งคิวต่อ (DRV-254 / DRV-104 "ส่งคิวค้างก่อน")
 *   → login คนละคนใน tenant เดียวกัน = ไม่ส่งคิวเดิม (`foreignQueue`)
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
  /** DRV-254: คิวในเครื่องเป็นของคนขับคนอื่น — ไม่ส่ง (จำนวนรายการ) */
  foreignQueue: number;
}

export interface AppDeps {
  api: DriverApi;
  prefs: Prefs;
  permissions: PermissionGateway;
  /** เปิดฐาน + outbox ของ tenant (ไม่ส่ง = ไม่มีคิว เช่น test จอ) */
  openEngine?: (tenantId: string) => Promise<SyncEngine>;
  now?: () => number;
  /** error ที่กลืนไว้ไม่ให้แอปค้าง (log) */
  onError?: (e: unknown) => void;
}

export type SignOutResult = { ok: true } | { ok: false; check: SignOutCheck };

export function createAppController(deps: AppDeps) {
  const now = deps.now ?? Date.now;
  let snap: AppSnapshot = {
    phase: 'booting',
    overlay: null,
    relogin: null,
    session: null,
    foreignQueue: 0,
  };
  const listeners = new Set<() => void>();
  let engine: { tenantId: string; engine: SyncEngine; driverId: string | null } | null = null;
  /** คนขับของ session ที่หมดอายุ — login ใหม่คนเดิมจึงส่งคิวต่อ */
  let expiredDriverId: string | null = null;

  function set(p: Partial<AppSnapshot>) {
    snap = { ...snap, ...p };
    for (const l of listeners) l();
  }

  deps.api.onStateChange((s) => {
    if (s.kind === 'upgradeRequired') set({ overlay: { kind: 'upgrade', storeUrl: s.storeUrl } });
    else if (
      s.kind === 'sessionExpired' &&
      snap.phase !== 'signedOut' &&
      snap.phase !== 'booting'
    ) {
      expiredDriverId = snap.session?.driverId ?? null;
      set({ overlay: { kind: 'sess' } });
    }
  });

  async function phaseAfterLogin(): Promise<Phase> {
    return permDone(await deps.prefs.perm()) ? 'ready' : 'perm';
  }

  /** เปิด/ต่อ outbox ของ tenant ของ session — คิวของคนขับคนอื่นไม่ส่ง (DRV-254) */
  async function attachEngine(s: DriverSession): Promise<void> {
    if (!deps.openEngine || !s.tenantId) return;
    const driverId = s.driverId;
    if (engine && engine.tenantId !== s.tenantId) {
      engine.engine.stop(); // ฐานของ tenant เดิมอยู่ในเครื่อง กลับมา login บริษัทเดิมแล้วส่งต่อ (DRV-103)
      engine = null;
    }
    if (!engine) {
      try {
        engine = { tenantId: s.tenantId, engine: await deps.openEngine(s.tenantId), driverId };
      } catch (e) {
        // เปิดฐานไม่ได้ (เช่น build ไม่มี SQLCipher) — ยังเข้าแอปได้ แต่ไม่มีคิว (ไม่เปิดฐานแบบไม่เข้ารหัส)
        deps.onError?.(e);
        return;
      }
    }
    const owner = await deps.prefs.queueOwner(s.tenantId);
    if (owner && driverId && owner !== driverId) {
      const c = await engine.engine.signOutCheck();
      if (!c.safe) {
        engine.engine.stop();
        set({ foreignQueue: c.pending + c.failed });
        return;
      }
    }
    if (driverId) await deps.prefs.setQueueOwner(s.tenantId, driverId);
    set({ foreignQueue: 0 });
    engine.driverId = driverId;
    // คนเดิมหลัง S5 → ส่งคิวที่ค้างต่อ · เปิดใหม่ → start (คืน sending ค้างเป็นคิว + ฟังเครือข่าย)
    if (expiredDriverId && expiredDriverId === driverId) await engine.engine.resume();
    else await engine.engine.start();
    expiredDriverId = null;
  }

  return {
    get: (): AppSnapshot => snap,
    subscribe(cb: () => void): () => void {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    permissions: deps.permissions,
    engine: (): SyncEngine | null => engine?.engine ?? null,

    /** เปิดแอป: มี token ในเครื่อง = เข้าใช้ต่อได้ทันที (ไม่ต้องต่อเน็ต — offline-first) */
    async boot(): Promise<void> {
      const s = await deps.api.restore();
      if (!s) {
        set({ phase: 'signedOut', session: null, relogin: null });
        return;
      }
      set({ session: s });
      await attachEngine(s);
      set({ phase: await phaseAfterLogin() });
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
      if (r.kind === 'signedIn') {
        await deps.prefs.setLastPhone(input.phone);
        set({ session: r.session, overlay: null, relogin: null });
        await attachEngine(r.session);
        set({ phase: await phaseAfterLogin() });
      }
      return r;
    },

    /** S5 ปุ่ม "เข้าสู่ระบบ" → M1 ขั้น OTP ด้วยเบอร์เดิม (ต้นแบบ lstep: 'otp') */
    async reloginFromS5(): Promise<void> {
      const phone = (await deps.prefs.lastPhone()) ?? '';
      set({
        overlay: null,
        phase: 'signedOut',
        session: null,
        relogin: phone ? { phone } : null,
      });
    },

    /** M10 "เริ่มใช้งาน" — บันทึกเวอร์ชันประกาศที่รับทราบ + คำตอบสิทธิ์ (ต่อเครื่อง) */
    async completePerm(answers: PermRecord['answers']): Promise<void> {
      await deps.prefs.setPerm({
        noticeVersion: PRIVACY_NOTICE_VERSION,
        ackAt: new Date(now()).toISOString(),
        answers,
      });
      set({ phase: 'ready' });
    },

    /**
     * ออกจากระบบ (ใช้จาก M9 — DRV-246): ส่งคิวก่อน ยังค้าง = ไม่ออก (คืนจำนวนให้ UI เตือน)
     * `force` = ยืนยันออกทั้งที่ค้าง (คิวยังอยู่ในฐานของ tenant นั้น login คนเดิมแล้วส่งต่อได้)
     */
    async signOut(o: { force?: boolean } = {}): Promise<SignOutResult> {
      if (engine && !o.force) {
        const check = await engine.engine.prepareSignOut();
        if (!check.safe) return { ok: false, check };
      }
      await deps.api.logout();
      engine?.engine.stop();
      engine = null;
      set({ phase: 'signedOut', session: null, relogin: null, overlay: null });
      return { ok: true };
    },
  };
}

export type AppController = ReturnType<typeof createAppController>;
