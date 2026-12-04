import { render } from '@testing-library/react';
import { Icon, iconKey } from './Icon';
import { ICONS } from './icons.gen';

describe('Icon (ทะเบียน icons.gen.ts — PLAN §11 ข้อ 4)', () => {
  it('ชื่อ kebab-case → ไอคอน lucide ตัวนั้น', () => {
    const { container } = render(<Icon n="circle-check" s={20} />);
    const svg = container.querySelector('svg')!;
    expect(svg.getAttribute('class')).toContain('lucide-circle-check');
    expect(svg.getAttribute('width')).toBe('20');
    expect(svg.getAttribute('aria-hidden')).toBe('true');
  });

  it('ชื่อที่ไม่รู้จัก/ไม่ได้ลงทะเบียน → วงกลม (ค่าตกกลับเดิม)', () => {
    const { container } = render(<Icon n="no-such-icon" />);
    expect(container.querySelector('svg')!.getAttribute('class')).toContain('lucide-circle');
  });

  it('iconKey แปลงตามกติกาเดิม (ตัวเลขในชื่อ)', () => {
    expect(iconKey('link-2-off')).toBe('Link2Off');
    expect(iconKey('building-2')).toBe('Building2');
    expect(ICONS[iconKey('building-2')]).toBeDefined();
  });
});
