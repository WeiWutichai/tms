import { StrictMode, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { BootError } from './BootError';
import { reloadOnce } from './chunkReload';

/**
 * render root ของ entry (AppRoot/Landing/…) ลง #root — PLAN §11 ข้อ 4: โหลด chunk ไม่สำเร็จ → reload อัตโนมัติ 1 ครั้ง
 * (chunkReload) · ยังล้ม → หน้าผิดพลาดพร้อมปุ่มโหลดใหม่ (BootError) ไม่ค้างที่โครงหน้า
 */
export function mountRoot(
  load: Promise<ComponentType>,
  el: HTMLElement,
  reload?: () => void,
): Promise<void> {
  return load.then(
    (Root) => {
      createRoot(el).render(
        <StrictMode>
          <Root />
        </StrictMode>,
      );
    },
    () => {
      if (reloadOnce(reload)) return;
      createRoot(el).render(<BootError />);
    },
  );
}
