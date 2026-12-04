import { Suspense, type ReactNode } from 'react';
import { ErrorBoundary, ErrorPage } from '../pages/Simple';

/**
 * หน้าแยก chunk (PLAN §11 ข้อ 4, src/lazyPages.ts): ระหว่างโหลด chunk แสดง `fallback` (shell/Skeleton)
 * · โหลดไม่สำเร็จ (เช่น deploy ใหม่แล้วไฟล์ chunk เก่าหาย) → ErrorPage ปุ่มโหลดใหม่ ไม่ใช่จอว่าง
 */
export function PageBoundary({ fallback, children }: { fallback: ReactNode; children: ReactNode }) {
  return (
    <ErrorBoundary render={() => <ErrorPage />}>
      <Suspense fallback={fallback}>{children}</Suspense>
    </ErrorBoundary>
  );
}
