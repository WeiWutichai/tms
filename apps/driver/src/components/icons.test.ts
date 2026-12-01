import { icons } from 'lucide';
import { ICON_NODES } from './icons.gen';

describe('icons.gen.ts', () => {
  it('ตรงกับ lucide รุ่นเดียวกับต้นแบบ (สร้างใหม่ด้วย pnpm --filter @tms/driver icons:gen)', () => {
    const pas = (n: string) =>
      n
        .split('-')
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join('');
    for (const [name, kids] of Object.entries(ICON_NODES)) {
      const node = (icons as Record<string, readonly unknown[]>)[pas(name)];
      expect(node?.[2]).toEqual(kids);
    }
    expect(require('lucide/package.json').version).toBe('0.460.0');
  });
});
