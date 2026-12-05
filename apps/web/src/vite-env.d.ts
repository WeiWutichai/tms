/// <reference types="vite/client" />

// P2D-ST6-T05 MapLibre build CSP (ไม่มีไฟล์ type ของตัวเอง — ใช้ type ของแพ็กเกจหลัก)
declare module 'maplibre-gl/dist/maplibre-gl-csp.js' {
  const lib: typeof import('maplibre-gl');
  export default lib;
}
