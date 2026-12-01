import type { Gps } from '../offline/sync';

/**
 * ตำแหน่งของเครื่องสำหรับ M2/M3 (S2 GPS ปิด · geofence ถึงจุด) — interface แยกจาก expo-location เพื่อ test ได้
 * ของจริงอยู่ใน deviceLocation.ts · `off` = ปิดระบบตำแหน่งของเครื่อง · `denied` = ไม่ได้ให้สิทธิ์ตำแหน่ง (DRV-243 ยังใช้แอปได้)
 */
export type GpsStatus = 'on' | 'off' | 'denied';

export interface LocationGateway {
  status(): Promise<GpsStatus>;
  /** พิกัดตอนนี้ — null เมื่อไม่ได้ (ปิด / ไม่ให้สิทธิ์ / หาไม่ทันเวลา) ไม่ throw */
  current(): Promise<Gps | null>;
  /** ปุ่ม "เปิด GPS": ขอสิทธิ์ / เปิดระบบตำแหน่ง / เปิดหน้าตั้งค่า แล้วแต่สถานะ */
  enable(): Promise<void>;
}

/** ไม่มีตำแหน่ง (เช่น controller ที่ไม่ได้ส่ง gateway มา) */
export const noLocation: LocationGateway = {
  status: async () => 'denied',
  current: async () => null,
  enable: async () => undefined,
};

/** ตำแหน่งปลอมสำหรับ test — `set()` เปลี่ยนสถานะ/พิกัด · `enable()` = เปิด GPS สำเร็จ */
export function fakeLocation(init: { status?: GpsStatus; at?: Gps | null } = {}) {
  let st: GpsStatus = init.status ?? 'on';
  let at: Gps | null = init.at === undefined ? null : init.at;
  let enabled = 0;
  const g: LocationGateway & {
    set(o: { status?: GpsStatus; at?: Gps | null }): void;
    enabled(): number;
  } = {
    status: async () => st,
    current: async () => (st === 'on' ? at : null),
    enable: async () => {
      enabled += 1;
      st = 'on';
    },
    set(o) {
      if (o.status) st = o.status;
      if (o.at !== undefined) at = o.at;
    },
    enabled: () => enabled,
  };
  return g;
}
