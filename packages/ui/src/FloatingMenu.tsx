import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icon';

export interface FloatingMenuItem {
  label: string;
  icon: string;
  run: () => void;
}

const GAP = 4;

/**
 * เมนู ⋮ ของแถวตาราง (`tms-rowmenu`) แบบลอยเหนือหน้า — render ผ่าน portal ที่ body + `position: fixed`
 * ตามตำแหน่งปุ่ม เพื่อไม่ให้ถูกกรอบตาราง/การ์ดที่ `overflow` ตัดทิ้ง (ตารางแถวน้อย เมนูถูกซ่อนครึ่งหนึ่ง)
 * · ที่ด้านล่างไม่พอ → พลิกขึ้นเหนือปุ่ม · เลื่อนหน้า/ย่อขยายจอ → เมนูขยับตามปุ่ม
 * หน้าตาเดิมทุกอย่าง (คลาส `tms-rowmenu`) — เปลี่ยนแค่ตำแหน่ง
 */
export function FloatingMenu({
  anchor,
  items,
  onClose,
}: {
  anchor: HTMLElement;
  items: FloatingMenuItem[];
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<CSSProperties>({ visibility: 'hidden' });

  const place = useCallback(() => {
    const r = anchor.getBoundingClientRect();
    const h = ref.current?.offsetHeight ?? 0;
    const below = window.innerHeight - r.bottom;
    const top = below < h + GAP * 2 && r.top > below ? r.top - h - GAP : r.bottom + GAP;
    setPos({ top: Math.max(GAP, top), right: Math.max(GAP, window.innerWidth - r.right) });
  }, [anchor]);

  useLayoutEffect(place, [place, items.length]);

  // เลื่อนหน้า/ย่อขยายจอ → เมนูขยับตามปุ่ม (ไม่ปิด — เลื่อนนิดเดียวแล้วเมนูหายทำให้กดไม่ได้)
  useEffect(() => {
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [place]);

  return createPortal(
    <div
      ref={ref}
      className="tms-rowmenu"
      role="menu"
      style={{ position: 'fixed', zIndex: 60, ...pos }}
      onClick={(e) => e.stopPropagation()}
    >
      {items.map((m) => (
        <button
          key={m.label}
          type="button"
          role="menuitem"
          onClick={(e) => {
            // ปิดเมนูก่อนทำงาน (เช่น เปิด dialog) — ไม่ให้เมนูค้างทับ dialog
            e.stopPropagation();
            onClose();
            m.run();
          }}
        >
          <Icon n={m.icon} s={16} style={{ color: '#59606B' }} />
          {m.label}
        </button>
      ))}
    </div>,
    document.body,
  );
}
