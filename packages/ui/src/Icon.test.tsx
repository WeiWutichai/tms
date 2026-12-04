import { render } from '@testing-library/react';
import { Icon, iconKey, unknownIcon } from './Icon';
import { ICONS } from './icons.gen';

describe('Icon (ทะเบียน icons.gen.ts — PLAN §11 ข้อ 4)', () => {
  it('ชื่อ kebab-case → ไอคอน lucide ตัวนั้น', () => {
    const { container } = render(<Icon n="circle-check" s={20} />);
    const svg = container.querySelector('svg')!;
    expect(svg.getAttribute('class')).toContain('lucide-circle-check');
    expect(svg.getAttribute('width')).toBe('20');
    expect(svg.getAttribute('aria-hidden')).toBe('true');
  });

  it('ชื่อที่ไม่อยู่ในทะเบียน → vitest โยน error (ลืม icons:build ต้องล้มทันที)', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => render(<Icon n="no-such-icon" />)).toThrow(/no-such-icon.*icons:build/);
  });

  it('นอก test: dev → console.warn + วงกลม · production → วงกลมเงียบ ๆ (ค่าตกกลับเดิม)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      expect(unknownIcon('no-such-icon', 'development', true)).toBe(ICONS.Circle);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('no-such-icon'));
      warn.mockClear();
      expect(unknownIcon('no-such-icon', 'production', false)).toBe(ICONS.Circle);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('iconKey แปลงตามกติกาเดิม (ตัวเลขในชื่อ)', () => {
    expect(iconKey('link-2-off')).toBe('Link2Off');
    expect(iconKey('building-2')).toBe('Building2');
    expect(ICONS[iconKey('building-2')]).toBeDefined();
  });
});
