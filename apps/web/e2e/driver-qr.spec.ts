import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test } from './fixtures';

/** E2E D-85: drawer คนขับ → สร้าง QR เข้าแอป → แอป (จำลองด้วย API) ใช้รหัส 8 หลัก → dialog ขึ้นว่าเข้าแอปแล้ว + มีเครื่องในรายการ */
const env = Object.fromEntries(
  readFileSync(new URL('./.env.e2e', import.meta.url), 'utf8')
    .split('\n')
    .map((l) => /^([A-Z0-9_]+)=(.*)$/.exec(l.trim()))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => [m[1], m[2]]),
);
const { PrismaClient } = createRequire(new URL('../../api/package.json', import.meta.url))(
  '@prisma/client',
);
const db = new PrismaClient({ datasources: { db: { url: env.PLATFORM_DATABASE_URL } } });
const tenantId = '00000000-0000-4000-8000-00000000000a'; // DEMO A (seed)
const RUN = String(Date.now()).slice(-7);
const NAME = `นายคิวอาร์ ทดสอบ ${RUN}`;
let overrideId = '';

test.beforeAll(async () => {
  const o = await db.tenantEntitlementOverride.create({
    data: { tenantId, featureKey: 'driver_app', mode: 'grant', reason: 'e2e test D-85 driver qr' },
  });
  overrideId = o.id;
  await db.driver.create({
    data: {
      tenantId,
      code: `QR-${RUN}`,
      name: NAME,
      phone: `08${RUN}0`,
      phoneNorm: `08${RUN}0`,
      employmentType: 'EMPLOYEE_SALARIED',
    },
  });
});
test.afterAll(async () => {
  if (overrideId) await db.tenantEntitlementOverride.delete({ where: { id: overrideId } });
  await db.$disconnect();
});

test.describe.configure({ mode: 'serial' });

test('สร้าง QR เข้าแอป → คนขับใช้ → dialog ขึ้นว่าเข้าแอปแล้ว', async ({ page, request }) => {
  test.setTimeout(150_000);
  const btn = page.getByRole('button', { name: 'สร้าง QR เข้าแอป' });
  // สิทธิ์ add-on ของ API cache ≤ 60 วิ — เปิดใหม่จนเห็นปุ่ม
  await expect(async () => {
    await page.goto('/fleet/drivers');
    await page.getByRole('row', { name: new RegExp(NAME) }).click();
    await page.getByTestId('driver-app-devices').scrollIntoViewIfNeeded();
    await expect(btn).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 90_000, intervals: [3000] });
  await btn.click();
  const d = page.getByTestId('driver-qr');
  await expect(d.getByRole('img', { name: /QR เข้าแอปคนขับ/ })).toBeVisible();
  await expect(d.getByRole('timer')).toContainText('ใช้ได้อีก');
  const first = (await d.getByTestId('driver-qr-code').innerText()).replace(/\D/g, '');
  if (process.env.D85_SHOTS)
    await page.screenshot({ path: `${process.env.D85_SHOTS}/d85-qr-dialog-1440.png` });

  // สร้างใหม่ = รหัสเดิมใช้ไม่ได้ทันที
  await d.getByRole('button', { name: 'สร้าง QR ใหม่' }).click();
  const code = d.getByTestId('driver-qr-code');
  await expect(code).toBeVisible();
  await expect.poll(async () => (await code.innerText()).replace(/\D/g, '')).not.toBe(first);
  const redeem = (loginCode: string) =>
    request.post('/v1/oauth/token', {
      data: {
        grant_type: 'driver_qr',
        loginCode,
        deviceId: `e2e-inst-${RUN}`,
        platform: 'android',
        appVersion: '0.0.4',
        model: 'Samsung SM-A155F',
      },
    });
  expect((await (await redeem(first)).json()).code).toBe('driver_login_code_invalid');
  const ok = await redeem((await code.innerText()).replace(/\D/g, ''));
  expect(ok.status(), await ok.text()).toBe(200);

  await expect(d.getByText('คนขับเข้าแอปแล้ว')).toBeVisible({ timeout: 10_000 });
  await expect(code).toHaveCount(0);
  if (process.env.D85_SHOTS)
    await page.screenshot({ path: `${process.env.D85_SHOTS}/d85-qr-used-1440.png` });
  await d.getByRole('button', { name: 'ปิด', exact: true }).last().click();
  await expect(page.getByTestId('driver-app-devices')).toContainText('เข้าด้วย QR');
});

test.describe('ผู้จ่ายงาน', () => {
  test.use({ loginEmail: 'dispatcher@demo-a.test' });
  test('เปิด drawer คนขับ → สร้าง QR ได้ แต่แก้คนขับ/เพิกถอนเครื่องไม่ได้', async ({ page }) => {
    await page.goto('/fleet/drivers');
    await page.getByRole('row', { name: new RegExp(NAME) }).click();
    const devices = page.getByTestId('driver-app-devices');
    await expect(devices).toContainText('เข้าด้วย QR'); // เครื่องจาก test ก่อนหน้า
    await expect(page.getByRole('button', { name: /^เพิกถอนเครื่อง/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'บันทึก' })).toHaveCount(0);
    await page.getByRole('button', { name: 'สร้าง QR เข้าแอป' }).click();
    await expect(page.getByTestId('driver-qr-code')).toBeVisible();
  });
});
