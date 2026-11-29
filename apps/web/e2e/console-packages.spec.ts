import { expect, test, type Page } from '@playwright/test';
import { DEMO_PASSWORD, E2E_WEB, freshCode } from './fixtures';

/**
 * P1-ST4-T03 Console แพ็กเกจ — feature matrix (ต้นแบบ TMS Platform Console pg === 'pkg') + "Preview หน้าราคา"
 * ใช้บทบาทการเงิน (ดูอย่างเดียว) → ไม่สร้างร่าง/ไม่เปลี่ยนแคตตาล็อก (pricing.spec ยึดราคา seed) · preview = endpoint
 * เดียวกับหน้าราคาจริงอ่านร่าง (PLT-108) ดูได้แม้ pricing.publicVisible = false
 */
async function consoleLogin(page: Page, email: `${string}@platform.test`) {
  await page.goto('/console');
  await expect(page).toHaveURL(/\/console\/login/);
  await page.getByLabel('อีเมล').fill(email);
  await page.getByLabel('รหัสผ่าน').fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.getByLabel('รหัส 6 หลัก').fill(await freshCode(email));
  await page.getByRole('button', { name: 'ยืนยัน' }).click();
  await expect(page).toHaveURL(/\/console\/tenants$/);
}

test.beforeEach(async ({ page }) => {
  await page.context().route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, (r) => r.abort());
});

test('การเงิน: เมนูแพ็กเกจ → matrix 4 แพ็กเกจ ดูอย่างเดียว · เวอร์ชันราคา · Preview หน้าราคาเปิดแท็บใหม่ (ร่าง)', async ({
  page,
  context,
}) => {
  await consoleLogin(page, 'billing@platform.test');
  await page
    .getByRole('navigation', { name: 'เมนู Platform Console' })
    .getByRole('button', { name: 'แพ็กเกจ' })
    .click();
  await expect(page).toHaveURL(/\/console\/packages$/);
  await expect(page.getByRole('heading', { name: 'แพ็กเกจ', level: 1 })).toBeVisible();
  await expect(page.getByText(/ดูได้อย่างเดียว/)).toBeVisible();
  for (const code of ['start', 'std', 'biz', 'ent'])
    await expect(page.getByTestId(`pkg-head-${code}`)).toBeVisible();
  await expect(page.getByLabel('Growth ราคา / รถ / เดือน (บาท)')).toHaveValue('280');
  await expect(page.getByLabel('Growth ราคา / รถ / เดือน (บาท)')).toBeDisabled();
  // ฟีเจอร์พื้นฐาน (ปิดเดือน: Settlement รถร่วม) ล็อก ✓ ทุกแพ็กเกจ
  await expect(
    page.getByTestId('pkg-row-settle').getByRole('button', { name: /· มี$/ }),
  ).toHaveCount(4);

  await page.getByRole('tab', { name: 'เวอร์ชันราคา' }).click();
  await expect(page.getByTestId('pkg-ver-std-1')).toContainText('เวอร์ชันปัจจุบัน · ลูกค้าใหม่');

  const popupP = context.waitForEvent('page');
  await page.getByRole('button', { name: 'Preview หน้าราคา' }).click();
  const pricing = await popupP;
  await pricing.waitForURL(new RegExp(`^${E2E_WEB}/pricing\\?preview=`));
  await expect(pricing.getByTestId('prc-preview')).toHaveText('ตัวอย่างจากร่าง — ยังไม่เผยแพร่');
  await expect(pricing.getByTestId('plan-std')).toContainText('฿280');
  await pricing.close();
});
