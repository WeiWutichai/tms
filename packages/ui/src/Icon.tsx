import type { LucideProps } from 'lucide-react';
import { ICONS } from './icons.gen';

/** ชื่อ kebab-case → ชื่อ export ของ lucide ("circle-check" → "CircleCheck") */
export function iconKey(n: string): string {
  return n
    .split('-')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join('');
}

const env = (import.meta as { env?: { DEV?: boolean; MODE?: string } }).env;

/**
 * ชื่อที่ไม่อยู่ในทะเบียน → วงกลม (พฤติกรรมเดิมใน production) · dev แจ้งเตือนใน console ·
 * vitest โยน error ให้ test ล้มทันที (ลืมรัน `pnpm --filter @tms/ui icons:build`)
 */
export function unknownIcon(n: string, mode = env?.MODE, dev = env?.DEV) {
  const msg = `ไอคอน "${n}" ไม่อยู่ในทะเบียน icons.gen.ts — รัน \`pnpm --filter @tms/ui icons:build\``;
  if (mode === 'test') throw new Error(msg);
  if (dev) console.warn(msg);
  return ICONS.Circle!;
}

/**
 * ไอคอนตามชื่อ kebab-case ของต้นแบบ (`<lu-i n="truck" s="16">`)
 * PLAN §11 ข้อ 4: หาจากทะเบียน icons.gen.ts (เฉพาะไอคอนที่โค้ดใช้ — สร้างด้วย `pnpm --filter @tms/ui icons:build`)
 * แทน `icons` ทั้งชุดของ lucide · ชื่อที่ไม่รู้จัก → วงกลม (เหมือนเดิม)
 */
export function Icon({
  n,
  s = 16,
  ...rest
}: { n: string; s?: number } & Omit<LucideProps, 'size'>) {
  const C = ICONS[iconKey(n)] ?? unknownIcon(n);
  return <C size={s} strokeWidth={2} aria-hidden="true" {...rest} />;
}
