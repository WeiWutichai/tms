import type { ComponentType } from 'react';
import { isAppPath } from './bootMode';
import { reloadOnce } from './chunkReload';
import { mountRoot } from './mountRoot';

/**
 * P1-ST2-T01: landing สาธารณะ (`/home`) เป็น chunk แยก — ผู้เข้าชมหน้าแรกไม่ต้องโหลด bundle ของแอปทั้งก้อน
 * (Lighthouse ประสิทธิภาพมือถือ ≥ 80) · เส้นทางอื่นทั้งหมดโหลดแอปเดิม (App.tsx) ตามปกติ
 */
const path = window.location.pathname;

// PLAN §11 ข้อ 4: หน้าในแอป → โครง shell ระหว่างโหลด (index.html + src/boot.css)
if (isAppPath(path)) document.documentElement.classList.add('tms-boot-app');
// preload ของ vite (JS/CSS ที่ chunk ต้องใช้) ล้ม — มักเป็นหลัง deploy ใหม่ → reload 1 ครั้ง (ล้มซ้ำ = ส่ง error ต่อให้ผู้ import)
window.addEventListener('vite:preloadError', (e) => {
  if (reloadOnce()) e.preventDefault();
});

const root: Promise<ComponentType> = /^\/home\/?$/.test(path)
  ? import('./public/landing/LandingRoot').then((m) => m.LandingRoot)
  : // P1-ST2-T02: หน้าราคาสาธารณะ — chunk แยกเหมือน landing
    /^\/pricing\/?$/.test(path)
    ? import('./public/pricing/PricingRoot').then((m) => m.PricingRoot)
    : // P1-ST2-T03: หน้าสมัคร — chunk แยกเหมือน landing
      /^\/signup\/?$/.test(path)
      ? import('./public/signup/SignupRoot').then((m) => m.SignupRoot)
      : import('./AppRoot').then((m) => m.AppRoot);

void mountRoot(root, document.getElementById('root')!);
