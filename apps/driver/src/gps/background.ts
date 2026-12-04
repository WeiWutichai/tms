import type { GpsStatus } from '../jobs/location';
import type { OsProfile, RawFix } from './policy';

/**
 * ตำแหน่งต่อเนื่องระหว่างมีเที่ยว (P2D-ST6-T04) — interface แยกจาก expo-location/expo-task-manager เพื่อ test ได้
 * ของจริงอยู่ใน deviceBackground.ts (Android foreground service + การแจ้งเตือนค้าง — docs/04 E2.2 Background location)
 */
export interface GpsNotice {
  title: string;
  body: string;
}

export interface BackgroundLocation {
  /** สิทธิ์ตำแหน่ง (ขณะใช้แอป) + ระบบตำแหน่งของเครื่อง — `denied` = ไม่เริ่ม (DRV-243 ยังใช้แอปได้) */
  status(): Promise<GpsStatus>;
  /** เริ่ม / เปลี่ยนค่าที่ขอ — Android เริ่ม foreground service ได้เฉพาะตอนแอปอยู่หน้าจอ (ไม่งั้น throw) */
  start(profile: OsProfile, notice: GpsNotice): Promise<void>;
  stop(): Promise<void>;
  /** ระบบยังขอตำแหน่งอยู่จริงไหม (service ถูกฆ่า / เริ่มไม่ขึ้น) */
  isRunning(): Promise<boolean>;
  /** ตัวรับ fix จากระบบ (task เบื้องหลังเรียก) — null = ไม่มีผู้รับ (task หยุดตัวเอง) */
  setSink(fn: ((fixes: RawFix[]) => void) | null): void;
}

/** ไม่มีตำแหน่งต่อเนื่อง (controller ที่ไม่ได้ส่งมา เช่น test จอ) */
export const noBackgroundLocation: BackgroundLocation = {
  status: async () => 'denied',
  start: async () => undefined,
  stop: async () => undefined,
  isRunning: async () => false,
  setSink: () => undefined,
};

/** ของปลอมสำหรับ test: `emit()` = ระบบส่ง fix มา · `failStart` = เริ่มไม่ได้ (เช่นแอปอยู่เบื้องหลัง) */
export function fakeBackgroundLocation(init: { status?: GpsStatus } = {}) {
  let st: GpsStatus = init.status ?? 'on';
  let sink: ((f: RawFix[]) => void) | null = null;
  const g = {
    running: false,
    profile: null as OsProfile | null,
    notice: null as GpsNotice | null,
    starts: [] as OsProfile[],
    stops: 0,
    failStart: false,
    async status() {
      return st;
    },
    async start(profile: OsProfile, notice: GpsNotice) {
      if (g.failStart) throw new Error('ForegroundServiceStartNotAllowedException');
      g.starts.push(profile);
      g.profile = profile;
      g.notice = notice;
      g.running = !g.silentFail;
    },
    /** start สำเร็จแต่ service ไม่ขึ้น */
    silentFail: false,
    async isRunning() {
      return g.running;
    },
    /** ระบบ/ผู้ผลิตเครื่องฆ่า service เงียบ ๆ */
    kill() {
      g.running = false;
    },
    async stop() {
      if (g.running) g.stops += 1;
      g.running = false;
      g.profile = null;
    },
    setSink(fn: ((f: RawFix[]) => void) | null) {
      sink = fn;
    },
    hasSink: () => sink !== null,
    setStatus(s: GpsStatus) {
      st = s;
    },
    /** ระบบส่ง fix (เฉพาะตอนทำงาน — หยุดแล้วไม่มี fix) */
    emit(fixes: RawFix[]) {
      if (g.running && sink) sink(fixes);
    },
  };
  return g satisfies BackgroundLocation;
}
