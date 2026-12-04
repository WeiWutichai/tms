/**
 * P2D-ST6-T05 ไลบรารีแผนที่ = MapLibre GL JS (open source, BSD-3) — [DECISION — lead 5 ธ.ค. 2569, ย้อนได้] X-16
 * - โหลดแบบ lazy เฉพาะหน้าติดตามรถ (spec/04 EXE-019b) · ใช้ build CSP (worker เป็นไฟล์ของเราเอง — CSP ไม่ต้องเปิด blob:)
 * - style: `VITE_MAP_STYLE_URL` (ค่าเริ่ม OpenFreeMap "liberty" — vector tile ฟรี ไม่ต้องมี key มีความสูงอาคารสำหรับ 3 มิติ)
 *   เปลี่ยนผู้ให้บริการ = ตั้ง env ตอน build + เพิ่ม host ใน CSP (`infra/deploy/caddy/Caddyfile.web` ตัวแปร MAP_TILE_HOSTS)
 */
export type MapLib = typeof import('maplibre-gl');

export const MAP_STYLE_URL: string =
  (import.meta.env.VITE_MAP_STYLE_URL as string | undefined) ||
  'https://tiles.openfreemap.org/styles/liberty';

let loading: Promise<MapLib> | null = null;

export function loadMapLib(): Promise<MapLib> {
  loading ??= Promise.all([
    import('maplibre-gl/dist/maplibre-gl-csp.js'),
    import('maplibre-gl/dist/maplibre-gl-csp-worker.js?url'),
    import('maplibre-gl/dist/maplibre-gl.css'),
  ])
    .then(([m, w]) => {
      const lib = ((m as { default?: MapLib }).default ?? m) as MapLib;
      lib.setWorkerUrl((w as { default: string }).default);
      return lib;
    })
    .catch((e: unknown) => {
      loading = null;
      throw e;
    });
  return loading;
}

/** มี WebGL (MapLibre ต้องใช้ทั้ง 2D และ 3D) · `webgl2` = เงื่อนไขค่าเริ่มต้นโหมด 3 มิติ (EXE-013) */
export function glSupport(): { gl: boolean; gl2: boolean } {
  try {
    const c = document.createElement('canvas');
    const gl2 = !!c.getContext('webgl2');
    return { gl: gl2 || !!c.getContext('webgl'), gl2 };
  } catch {
    return { gl: false, gl2: false };
  }
}

export function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}
