import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';

/**
 * PLAN §11 ข้อ 4 — เปิด URL ตรง (deep link / รีเฟรช) ต้องไม่มีช่วงจอขาว:
 * โครงหน้าใน index.html (ก่อน JS) → โครง shell ระหว่างตรวจ session → โครงเนื้อหาระหว่างโหลด chunk ของหน้า → หน้าจริง
 * ผูกกับ vite dev (playwright.config webServer = `vite`): route ถ่วง/ตัด chunk ด้วย path ต้นฉบับ (`/src/features/…/XPage.tsx`)
 * — build จริงชื่อ chunk เป็น `/assets/XPage-<hash>.js` ถ้าเปลี่ยน E2E ไปใช้ `vite preview` ต้องแก้ pattern ของ page.route
 * บันทึกสถานะ #root ทุกเฟรม (requestAnimationFrame) ตั้งแต่ก่อนโหลดหน้า แล้วตรวจว่าไม่มีช่วงที่ #root ว่าง
 */
const SKELETONS =
  '#root > .tms-boot__neutral, #root > .tms-boot__app, [data-testid="shell-skeleton"], [data-testid="page-skeleton"], [data-testid="plain-skeleton"]';

async function recordFrames(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __frames: string[] };
    w.__frames = [];
    const state = () => {
      const r = document.getElementById('root');
      if (!r) return null;
      if (r.childElementCount === 0) return 'empty';
      if (document.querySelector('[data-testid="shell-skeleton"]')) return 'shell';
      if (document.querySelector('[data-testid="page-skeleton"]')) return 'page';
      if (document.querySelector('[data-testid="plain-skeleton"]')) return 'plain';
      if (r.querySelector(':scope > .tms-boot__app'))
        return document.documentElement.classList.contains('tms-boot-app')
          ? 'boot-app'
          : 'boot-neutral';
      return 'content';
    };
    // "ว่าง" = #root ไม่มีอะไรเกิน 100 ms (เฟรมเดียวระหว่าง <Navigate> redirect มองไม่เห็น — มีมาก่อนงานนี้)
    let emptySince: number | null = null;
    const tick = (now: number) => {
      let s = state();
      if (s === 'empty') {
        emptySince ??= now;
        s = now - emptySince > 100 ? 'empty' : null;
      } else emptySince = null;
      if (s && w.__frames[w.__frames.length - 1] !== s) w.__frames.push(s);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}
const frames = (page: Page) =>
  page.evaluate(() => (window as unknown as { __frames: string[] }).__frames);

test.describe('deep link ไม่มีช่วงจอขาว (PLAN §11 ข้อ 4)', () => {
  test('/plan: โครง shell ก่อนเนื้อหา และ #root ไม่ว่างเลยหลังเฟรมแรก', async ({
    page,
    loggedIn: _,
  }) => {
    await recordFrames(page);
    // ถ่วง refresh token และ chunk ของหน้า ให้เห็นแต่ละช่วงแน่นอน (ของจริงบน staging ~2–3 วิ)
    await page.route('**/v1/oauth/token', async (r) => {
      await new Promise((res) => setTimeout(res, 800));
      await r.continue();
    });
    await page.route('**/src/features/planning/PlanningPage.tsx*', async (r) => {
      await new Promise((res) => setTimeout(res, 800));
      await r.continue();
    });
    await page.goto('/plan', { waitUntil: 'commit' });
    // vite dev แปลงโค้ดครั้งแรกช้าได้ (spec แรกของรอบ) — รอ JS ของแอปนานกว่าค่าเริ่ม
    await expect(page.getByTestId('shell-skeleton')).toBeVisible({ timeout: 30_000 });
    // ระหว่างตรวจ session: sidebar + หัวหน้า + การ์ดโครงหน้า กว้างเต็ม shell
    const box = await page.getByTestId('shell-skeleton').boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(1280);
    // session ผ่าน → shell จริง (sidebar คงอยู่) + โครงเนื้อหาระหว่างโหลด chunk ของหน้า
    await expect(page.getByTestId('page-skeleton')).toBeVisible();
    await expect(
      page.getByRole('button', { name: /^ตัวอย่างขนส่ง \(DEMO\)/ }).first(),
    ).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'กระดานวางแผน' })).toBeVisible();
    await expect(page.locator(SKELETONS)).toHaveCount(0);

    const seen = await frames(page);
    expect(seen, seen.join(' → ')).not.toContain('empty');
    // ลำดับ: (โครงใน index.html) → โครง shell → โครงเนื้อหา → หน้าจริง
    const order = ['shell', 'page', 'content'].map((s) => seen.indexOf(s));
    expect(
      order.every((i) => i >= 0),
      seen.join(' → '),
    ).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(seen.indexOf('boot-neutral') === -1 || seen.indexOf('boot-neutral') < order[0]!).toBe(
      true,
    );
  });

  test('โหลด chunk ของหน้าไม่สำเร็จ (deploy ใหม่) → หน้าผิดพลาดพร้อมปุ่มโหลดใหม่ ไม่ใช่จอว่าง', async ({
    page,
    loggedIn: _,
  }) => {
    await page.route('**/src/features/trips/TripsPage.tsx*', (r) => r.abort());
    let loads = 0;
    page.on('load', () => loads++);
    await page.goto('/trips');
    // reload อัตโนมัติ 1 ครั้ง (chunkReload) แล้วยังล้ม → หน้าผิดพลาด (ไม่วน)
    await expect(page.getByRole('button', { name: 'โหลดหน้าใหม่' })).toBeVisible({
      timeout: 15_000,
    });
    expect(loads).toBe(2);
    // sidebar ของ shell ยังอยู่
    await expect(
      page.getByRole('button', { name: /^ตัวอย่างขนส่ง \(DEMO\)/ }).first(),
    ).toBeVisible();
  });

  test('โหลด chunk ของแอปไม่สำเร็จ → reload 1 ครั้ง แล้วหน้าผิดพลาดพร้อมปุ่มโหลดใหม่ (ไม่ค้างที่โครงหน้า)', async ({
    page,
  }) => {
    await page.route('**/src/AppRoot.tsx*', (r) => r.abort());
    let loads = 0;
    page.on('load', () => loads++);
    await page.goto('/plan');
    await expect(page.getByTestId('boot-error')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('button', { name: 'โหลดหน้าใหม่' })).toBeVisible();
    await expect(page.locator(SKELETONS)).toHaveCount(0);
    expect(loads).toBe(2);
  });

  const IN_APP = [
    '/trips',
    '/so',
    '/bill',
    '/settings',
    '/master/customers',
    '/fleet/vehicles',
    '/',
  ];
  for (const path of IN_APP)
    test(`${path}: ไม่มีเฟรมที่ #root ว่าง`, async ({ page, loggedIn: _ }) => {
      await recordFrames(page);
      await page.goto(path);
      await expect(
        page.getByRole('button', { name: /^ตัวอย่างขนส่ง \(DEMO\)/ }).first(),
      ).toBeVisible();
      await expect(page.locator(SKELETONS)).toHaveCount(0);
      const seen = await frames(page);
      expect(seen, seen.join(' → ')).not.toContain('empty');
      expect(seen).toContain('content');
    });

  // หน้านอกแอป (ไม่ login): ใช้โครงแบบกลาง (ไอคอน loader) ไม่ใช่โครง shell
  const PUBLIC: [string, RegExp][] = [
    ['/login', /\/login/],
    ['/t/no-such-token', /\/t\//],
    ['/link/pod/no-such-token', /\/link\/pod\//],
    ['/console/tenants', /\/console\/login/],
  ];
  for (const [path, url] of PUBLIC)
    test(`${path}: ไม่มีเฟรมที่ #root ว่าง และไม่แสดงโครง shell`, async ({ page }) => {
      await recordFrames(page);
      await page.goto(path);
      await expect(page).toHaveURL(url);
      await expect(page.locator(SKELETONS)).toHaveCount(0);
      const seen = await frames(page);
      expect(seen, seen.join(' → ')).not.toContain('empty');
      expect(seen).not.toContain('boot-app');
      expect(seen).not.toContain('shell');
      expect(seen).toContain('content');
    });
});
