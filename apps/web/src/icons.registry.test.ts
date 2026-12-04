import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { ICONS, STATUS_BADGES, iconKey } from '@tms/ui';
import { SECTIONS } from './features/settings/Settings';
import { NAV } from './nav';
import { PAGE_ICON } from './shell/CommandPalette';

/**
 * PLAN §11 ข้อ 4: Icon หาไอคอนจากทะเบียน icons.gen.ts (เฉพาะที่ใช้) แทนชุดเต็มของ lucide
 * ชื่อที่ใช้แต่ไม่ได้ลงทะเบียน → แสดงเป็นวงกลม (ผิดหน้าตาต้นแบบ) — test นี้กันไว้
 */
describe('ทะเบียนไอคอน (icons.gen.ts)', () => {
  it('ตรงกับชื่อไอคอนที่โค้ดใช้ทั้งหมด (build-icons --check)', () => {
    const script = resolve(__dirname, '../../../packages/ui/scripts/build-icons.mjs');
    // โยน error พร้อม stderr เมื่อไฟล์ไม่ตรง → ให้รัน `pnpm --filter @tms/ui icons:build`
    expect(() => execFileSync('node', [script, '--check'], { stdio: 'pipe' })).not.toThrow();
  });

  const has = (n: string) => iconKey(n) in ICONS;

  it('ไอคอนจากข้อมูล — เมนู (nav.ts), ค่าตั้ง, CommandPalette, status map — ลงทะเบียนครบ', () => {
    const names = [
      ...NAV.map((g) => g.icon),
      ...SECTIONS.map((s) => s.icon),
      ...PAGE_ICON.map(([, i]) => i),
      ...Object.values(STATUS_BADGES).map(([, i]) => i),
    ];
    expect(names.length).toBeGreaterThan(50);
    expect(names.filter((n) => !has(n))).toEqual([]);
  });

  it('ไม่รวมไอคอนที่ไม่ได้ใช้ (เช่น squirrel) และมีค่าตกกลับ circle', () => {
    expect(has('squirrel')).toBe(false);
    expect(has('circle')).toBe(true);
    expect(Object.keys(ICONS).length).toBeLessThan(400);
  });
});
