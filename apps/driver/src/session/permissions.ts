import type { PermKind } from './prefs';

/**
 * สิทธิ์ของเครื่องที่ M10 ขอ (P2D-ST3-T02) — interface แยกจาก Expo module เพื่อ test ได้ (ของจริงอยู่ใน devicePermissions.ts)
 *
 * ขอ 3 อย่าง ทีละตัวเมื่อคนขับกด "อนุญาต" (ไม่ขอรวดเดียวตอนเปิดแอป):
 * - `loc` ตำแหน่งขณะใช้แอป (foreground) — บันทึกเวลา/พิกัดถึงจุด (DRV-242) · ช่วงมีเที่ยวที่กำลังวิ่งส่งตำแหน่งด้วย
 *   foreground service ของ Android (P2D-ST6-T04 — ใช้สิทธิ์นี้ ไม่ขอ "ตำแหน่งตลอดเวลา") · ไม่ให้ = ยังใช้แอปได้ แต่ "ถึงจุด" ต้องใส่เหตุผล (DRV-243)
 * - `cam` กล้อง — รูปหลักฐานการส่ง/ใบเสร็จ · ไม่ให้ = ทำขั้นที่บังคับรูปไม่ได้ (S3, DRV-243)
 * - `noti` การแจ้งเตือน — งานใหม่/ข้อความจากฝ่ายจัดรถ · ไม่บังคับ (ไม่ให้ = แอปดึงเองเมื่อเปิด)
 */
export type PermStatus =
  /** ให้แล้ว */
  | 'granted'
  /** ยังไม่เคยถาม */
  | 'undetermined'
  /** ปฏิเสธแล้ว แต่ระบบยังถามซ้ำได้ */
  | 'denied'
  /** ปฏิเสธถาวร ("ไม่ต้องถามอีก") — ต้องไปเปิดในการตั้งค่าเครื่อง */
  | 'blocked';

export interface PermissionGateway {
  check(k: PermKind): Promise<PermStatus>;
  /** แสดงหน้าต่างขอสิทธิ์ของระบบ (ถ้ายังถามได้) แล้วคืนผล */
  request(k: PermKind): Promise<PermStatus>;
  /** เปิดหน้าตั้งค่าของแอปในเครื่อง */
  openSettings(): Promise<void>;
}

/** ผลจาก expo-modules-core `PermissionResponse` → PermStatus */
export function toPermStatus(r: {
  granted: boolean;
  status: string;
  canAskAgain: boolean;
}): PermStatus {
  if (r.granted) return 'granted';
  if (r.status === 'undetermined') return 'undetermined';
  return r.canAskAgain ? 'denied' : 'blocked';
}

/** สิทธิ์ปลอมสำหรับ test — `answer` = สิ่งที่คนขับตอบในหน้าต่างของระบบ */
export function fakePermissions(
  init: Partial<Record<PermKind, PermStatus>> = {},
  answer: Partial<Record<PermKind, PermStatus>> = {},
) {
  const state: Record<PermKind, PermStatus> = {
    loc: 'undetermined',
    cam: 'undetermined',
    noti: 'undetermined',
    ...init,
  };
  const requested: PermKind[] = [];
  let settingsOpened = 0;
  const g: PermissionGateway & {
    state: typeof state;
    requested: PermKind[];
    settingsOpened(): number;
  } = {
    state,
    requested,
    settingsOpened: () => settingsOpened,
    async check(k) {
      return state[k];
    },
    async request(k) {
      requested.push(k);
      if (state[k] === 'undetermined' || state[k] === 'denied') state[k] = answer[k] ?? 'granted';
      return state[k];
    },
    async openSettings() {
      settingsOpened += 1;
    },
  };
  return g;
}
