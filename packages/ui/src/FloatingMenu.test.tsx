import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { FloatingMenu } from './FloatingMenu';

/** เมนู ⋮ ต้องไม่ถูกกรอบตาราง (overflow) ตัด — render ที่ body แบบ fixed · ที่ด้านล่างไม่พอ → พลิกขึ้น */
function anchorAt(top: number, bottom: number): HTMLElement {
  const a = document.createElement('button');
  a.getBoundingClientRect = () =>
    ({
      top,
      bottom,
      left: 900,
      right: 940,
      width: 40,
      height: bottom - top,
      x: 900,
      y: top,
    }) as DOMRect;
  document.body.appendChild(a);
  return a;
}
const items = [{ label: 'แก้ไข', icon: 'pencil', run: vi.fn() }];

describe('FloatingMenu', () => {
  it('render ที่ body (ไม่อยู่ในกรอบตาราง) แบบ fixed ใต้ปุ่ม', () => {
    const box = document.createElement('div');
    box.style.overflow = 'hidden';
    document.body.appendChild(box);
    render(<FloatingMenu anchor={anchorAt(100, 132)} items={items} onClose={() => {}} />, {
      container: box,
    });
    const menu = screen.getByRole('menu');
    expect(box.contains(menu)).toBe(false);
    expect(menu.parentElement).toBe(document.body);
    expect(menu.style.position).toBe('fixed');
    expect(menu.style.top).toBe('136px');
  });

  it('ที่ด้านล่างไม่พอ → พลิกขึ้นเหนือปุ่ม', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(120);
    render(
      <FloatingMenu
        anchor={anchorAt(window.innerHeight - 40, window.innerHeight - 8)}
        items={items}
        onClose={() => {}}
      />,
    );
    expect(screen.getByRole('menu').style.top).toBe(`${window.innerHeight - 40 - 120 - 4}px`);
    vi.restoreAllMocks();
  });

  it('เลื่อนหน้า → เมนูขยับตามปุ่ม (ไม่ปิด) · กดรายการ → ปิดเมนูแล้วทำงาน', () => {
    const onClose = vi.fn();
    const a = anchorAt(100, 132);
    render(<FloatingMenu anchor={a} items={items} onClose={onClose} />);
    a.getBoundingClientRect = () =>
      ({
        top: 50,
        bottom: 82,
        left: 900,
        right: 940,
        width: 40,
        height: 32,
        x: 900,
        y: 50,
      }) as DOMRect;
    fireEvent.scroll(window);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('menu').style.top).toBe('86px');
    fireEvent.click(screen.getByRole('menuitem', { name: 'แก้ไข' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(items[0]!.run).toHaveBeenCalled();
  });
});
