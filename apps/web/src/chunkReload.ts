/**
 * PLAN §11 ข้อ 4: โหลด chunk ไม่สำเร็จ — ส่วนใหญ่เกิดหลัง deploy ใหม่ (ไฟล์ hash เก่าถูกลบ แต่หน้าเปิดค้างไว้ยังอ้างถึง)
 * → โหลดหน้าใหม่อัตโนมัติ 1 ครั้งเพื่อรับ index.html ชุดใหม่ · กันวน: จำเวลาที่ reload ไว้ใน sessionStorage
 * ถ้าเพิ่ง reload ไปภายใน RELOAD_WINDOW_MS แล้วยังล้ม = ปัญหาจริง → ผู้เรียกแสดงหน้าผิดพลาดพร้อมปุ่มโหลดใหม่แทน
 */
const KEY = 'tms.chunkReloadAt';
export const RELOAD_WINDOW_MS = 30_000;

/** error จาก dynamic import / preload ของ vite (Chrome, Firefox, Safari) */
export function isChunkLoadError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return (
    err.name === 'ChunkLoadError' ||
    /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS|Loading (CSS )?chunk .* failed/i.test(
      err.message,
    )
  );
}

/**
 * โหลดหน้าใหม่ถ้ายังไม่ได้ทำภายใน RELOAD_WINDOW_MS — คืน true เมื่อสั่ง reload แล้ว (ผู้เรียกไม่ต้องแสดงอะไรต่อ)
 * sessionStorage ใช้ไม่ได้ (private mode ฯลฯ) → ไม่ reload (กันวนไม่ได้) ให้แสดงหน้าผิดพลาด
 */
export function reloadOnce(reload: () => void = () => window.location.reload()): boolean {
  try {
    const last = Number(sessionStorage.getItem(KEY) ?? 0);
    if (Date.now() - last < RELOAD_WINDOW_MS) return false;
    sessionStorage.setItem(KEY, String(Date.now()));
  } catch {
    return false;
  }
  reload();
  return true;
}
