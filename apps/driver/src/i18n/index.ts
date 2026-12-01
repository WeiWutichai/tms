import { th, type MessageKey } from './th';

export type { MessageKey };

/** ข้อความตาม key — `{name}` ในข้อความแทนด้วย params (รูปแบบเดียวกับ apps/web) */
export function t(key: MessageKey, params?: Record<string, string | number>): string {
  const s: string = th[key];
  if (!params) return s;
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m));
}
