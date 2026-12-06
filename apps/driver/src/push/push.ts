import type { MeApi } from '../api/me';
import { getMeta, setMeta, type SqlDb } from '../offline/db';

/**
 * push ถึงแอปคนขับ (P2D-ST2-T06 · docs/04 E2.2 Push · plan/14 §4.1 "ช่องทาง push")
 * server ส่ง FCM HTTP v1 ด้วย device token (`getDevicePushTokenAsync`) — payload มีแค่ id + ชนิด (+ tripId)
 * แตะ/ได้ push → แอปดึง `/v1/driver/notifications` + `/v1/driver/today` เอง · ไม่มี push (ไม่ได้ตั้ง FCM / ไม่ให้สิทธิ์) = poll เหมือนเดิม
 */
export interface PushData {
  id?: string;
  kind?: string;
  tripId?: string;
}

export interface PushGateway {
  /** ช่องแจ้งเตือนของ Android (งานใหม่เสียงต่าง — DRV-120) — ชื่อที่ผู้ใช้เห็นในการตั้งค่าเครื่อง */
  setup(names: { jobs: string; messages: string }): Promise<void>;
  /** token ของเครื่อง — null = ไม่ได้รับสิทธิ์แจ้งเตือน / เครื่องไม่มีบริการ push / build ไม่มี Firebase */
  token(): Promise<string | null>;
  /** ได้ push ขณะเปิดแอปอยู่ */
  onReceive(cb: (d: PushData) => void): () => void;
  /** แตะการแจ้งเตือน (รวมเปิดแอปจากการแจ้งเตือน) */
  onTap(cb: (d: PushData) => void): () => void;
}

/**
 * ส่ง token ของเครื่องให้ server เมื่อเปลี่ยน (ครั้งแรกของ session / ให้สิทธิ์ภายหลัง / token หมุน / ปิดสิทธิ์ = null)
 * จำค่าที่ส่งแล้วต่อ `driver_device` ของ server ในฐานของ tenant — login ใหม่ = เครื่องใหม่ฝั่ง server = ส่งใหม่
 */
export async function syncPushToken(o: {
  gateway: PushGateway;
  api: Pick<MeApi, 'setPushToken'>;
  db: SqlDb | null;
  serverDeviceId: string | null;
}): Promise<'sent' | 'same' | 'skipped'> {
  if (!o.db || !o.serverDeviceId) return 'skipped';
  const token = await o.gateway.token().catch(() => null);
  const key = `push.token:${o.serverDeviceId}`;
  const last = await getMeta(o.db, key);
  if (last !== null && last === (token ?? '')) return 'same';
  if (last === null && !token) {
    await setMeta(o.db, key, '');
    return 'same';
  }
  await o.api.setPushToken(token);
  await setMeta(o.db, key, token ?? '');
  return 'sent';
}

/** ของปลอมสำหรับ test / dev ที่ไม่มีบริการ push */
export function fakePush(initial: string | null = null) {
  let tok = initial;
  const rx = new Set<(d: PushData) => void>();
  const tap = new Set<(d: PushData) => void>();
  const g: PushGateway & {
    setToken(t: string | null): void;
    receive(d: PushData): void;
    tap(d: PushData): void;
    channels: { jobs: string; messages: string } | null;
  } = {
    channels: null,
    async setup(n) {
      g.channels = n;
    },
    token: async () => tok,
    onReceive(cb) {
      rx.add(cb);
      return () => rx.delete(cb);
    },
    onTap(cb) {
      tap.add(cb);
      return () => tap.delete(cb);
    },
    setToken(t) {
      tok = t;
    },
    receive(d) {
      rx.forEach((f) => f(d));
    },
    tap(d) {
      tap.forEach((f) => f(d));
    },
  };
  return g;
}
