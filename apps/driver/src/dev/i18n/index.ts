import { gth, type GalleryKey } from './th';

export type { GalleryKey };

/** ข้อความของจอ gallery (dev) — `{name}` แทนด้วย params */
export function gt(key: GalleryKey, params?: Record<string, string | number>): string {
  const s: string = gth[key];
  if (!params) return s;
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m));
}
