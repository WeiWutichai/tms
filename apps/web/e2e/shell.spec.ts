import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';

/** กดสลับภาษาแล้วรอให้บันทึกลงโปรไฟล์เสร็จ (ภาษาอยู่ฝั่ง server — ไม่รอ = test ถัดไปอาจเริ่มด้วยภาษาผิด) */
async function setLangAndWait(page: Page, label: 'EN' | 'TH') {
  // รอ /v1/me โหลดก่อน (ภาษาจากโปรไฟล์) — ไม่งั้นคลิกเร็วกว่าแล้วถูกค่าจากโปรไฟล์ทับ
  await expect(page.getByText('ตัวอย่างขนส่ง (DEMO)')).toBeVisible();
  const saved = page.waitForResponse(
    (r) => r.url().includes('/v1/me/profile') && r.request().method() === 'PATCH',
  );
  await page.getByRole('button', { name: label, exact: true }).click();
  expect((await saved).status()).toBe(200);
}

/** E2E ST0: shell ตามต้นแบบ + routing + ภาษา (เส้นทางหลักตาม plan/03 §3 จะเพิ่มทีละ stage) */
test.describe('shell', () => {
  test('แสดง tenant จาก /v1/me, เมนูเฟส 0 และหัวหน้า/breadcrumb ตาม META ต้นแบบ', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.getByText('ตัวอย่างขนส่ง (DEMO)')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'ภาพรวม' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'breadcrumb' })).toContainText('หลัก');
    // PO 10 ธ.ค. 2569: เข้ามาครั้งแรกทุกกลุ่มหุบไว้ → กางกลุ่มปฏิบัติการก่อนตรวจเมนูลูก
    const ops = page.getByRole('button', { name: /^ปฏิบัติการ\s?\d*$/ });
    await expect(ops).toHaveAttribute('aria-expanded', 'false');
    await ops.click();
    // เมนูที่ยังนอกขอบเขต (กล่องรับงาน — D-48 หลังเฟส 1) ต้องไม่มี · ติดตามรถเปิดแล้ว (PO 5 ธ.ค. 2569)
    await expect(page.getByRole('button', { name: 'กล่องรับงาน', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'ติดตามรถ', exact: true })).toHaveCount(1);
    // D68-89: ชื่อปุ่มเมนูรวมตัวเลข badge งานค้าง
    await expect(page.getByRole('button', { name: /^ใบสั่งขนส่ง \(SO\)\s?\d*$/ })).toBeVisible();
  });

  // หน้า "ยังไม่เปิดใช้" (NotReady): ทุกเมนูเฟส 0 มีหน้าจริงแล้ว (/trips /do 24 พ.ย. 2569) — ทดสอบที่ unit test src/app.test.tsx แทน

  test('URL ที่ไม่มี → หน้าไม่พบ', async ({ page }) => {
    await page.goto('/no-such-page');
    await expect(page.getByText('ไม่พบหน้านี้')).toBeVisible();
  });

  test('สลับภาษาเป็น EN แล้วยังคงอยู่หลังโหลดใหม่', async ({ page }) => {
    await page.goto('/');
    await setLangAndWait(page, 'EN');
    await expect(page.getByRole('button', { name: /^Operations\s?\d*$/ })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('button', { name: /^Operations\s?\d*$/ })).toBeVisible();
    await setLangAndWait(page, 'TH');
    await expect(page.getByRole('button', { name: /^ปฏิบัติการ\s?\d*$/ })).toBeVisible();
  });

  test('ST1-T09: ภาษาเก็บในโปรไฟล์ — เปิดเครื่องใหม่ (ไม่มี localStorage) ก็ได้ภาษาเดิม', async ({
    page,
  }) => {
    await page.goto('/');
    await setLangAndWait(page, 'EN');
    await expect(page.getByRole('button', { name: /^Operations\s?\d*$/ })).toBeVisible();
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await expect(page.getByRole('button', { name: /^Operations\s?\d*$/ })).toBeVisible();
    await setLangAndWait(page, 'TH');
    await expect(page.getByRole('button', { name: /^ปฏิบัติการ\s?\d*$/ })).toBeVisible();
  });

  test('ย่อ/ขยาย sidebar', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'ย่อเมนู' }).click();
    await expect(page.getByText('ตัวอย่างขนส่ง (DEMO)')).toHaveCount(0);
    await page.getByRole('button', { name: 'ย่อ / ขยายเมนู' }).click();
    await expect(page.getByText('ตัวอย่างขนส่ง (DEMO)')).toBeVisible();
  });
});
