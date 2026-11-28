import { expect, test } from '@playwright/test';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { DEMO_PASSWORD } from './fixtures';

/**
 * E2E P1-ST2-T07: ผู้ใช้ 1 คนอยู่ 2 บริษัท (DEMO A + DEMO B) → เมนูบริษัทหัว sidebar (ต้นแบบ v4 `vCo`) → สลับ → toast
 * "สลับไปใช้งาน …" → หน้าจอ/ข้อมูลเป็นของบริษัทใหม่ (token ใหม่ผูกบริษัทนั้น)
 * ผู้ใช้ของ spec นี้สร้างเอง (อีเมลเฉพาะ) — ไม่กระทบผู้ใช้เดโมที่ spec อื่นใช้ login พร้อมกัน
 */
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
const DEMO_A = '00000000-0000-4000-8000-00000000000a';
const DEMO_B = '00000000-0000-4000-8000-00000000000b';
const EMAIL = `multi-${Date.now()}@demo-a.test`;

test.beforeAll(async () => {
  const src = await db.appUser.findFirstOrThrow({ where: { email: 'viewer@demo-a.test' } });
  for (const tenantId of [DEMO_A, DEMO_B]) {
    const role = await db.role.findFirstOrThrow({ where: { tenantId, code: 'viewer' } });
    const u = await db.appUser.create({
      data: {
        tenantId,
        email: EMAIL,
        name: 'สมศรี หลายบริษัท',
        status: 'ACTIVE',
        passwordHash: src.passwordHash,
      },
    });
    await db.userRole.create({ data: { tenantId, userId: u.id, roleId: role.id } });
  }
});
test.afterAll(async () => {
  await db.appUser.updateMany({ where: { email: EMAIL }, data: { status: 'DISABLED' } });
  await db.$disconnect();
});

test('สลับบริษัทจากเมนูหัว sidebar → toast + หน้าจอเป็นของบริษัทใหม่', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // login: อีเมลอยู่ 2 บริษัท → 409 รายการบริษัท → เลือก DEMO A
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const pick = await page.request.post('/v1/auth/login', {
    data: { email: EMAIL, password: DEMO_PASSWORD, codeChallenge: challenge },
  });
  expect(pick.status()).toBe(409);
  const { tenants } = (await pick.json()) as { tenants: { id: string; name: string }[] };
  const a = tenants.find((t) => t.name === 'ตัวอย่างขนส่ง (DEMO)')!;
  const r1 = await page.request.post('/v1/auth/login', {
    data: { email: EMAIL, password: DEMO_PASSWORD, codeChallenge: challenge, tenantId: a.id },
  });
  expect(r1.status(), await r1.text()).toBe(200);
  const r2 = await page.request.post('/v1/oauth/token', {
    data: { grantType: 'authorization_code', code: (await r1.json()).code, codeVerifier: verifier },
  });
  expect(r2.status()).toBe(200);

  await page.goto('/');
  const head = page.getByTitle('สลับบริษัท');
  await expect(head).toContainText('ตัวอย่างขนส่ง (DEMO)');
  await expect(head).toContainText('TMS · สำนักงานใหญ่');
  await head.click();
  const menu = page.getByRole('menu');
  await expect(menu.getByText('บริษัทที่คุณเป็นสมาชิก')).toBeVisible();
  await expect(menu.getByRole('menuitem')).toHaveCount(2);
  await expect(menu.getByText('สร้างบริษัทใหม่')).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('company-menu-1440.png') });

  const me = page.waitForResponse(
    (r) => r.url().endsWith('/v1/me') && r.request().method() === 'GET',
  );
  await menu.getByRole('menuitem', { name: /ตัวอย่างบี \(DEMO\)/ }).click();
  await expect(page.getByRole('status')).toHaveText('สลับไปใช้งาน ตัวอย่างบี (DEMO)');
  expect(((await (await me).json()) as { tenant: { name: string } }).tenant.name).toBe(
    'ตัวอย่างบี (DEMO)',
  );
  await expect(head).toContainText('ตัวอย่างบี (DEMO)');
  // reload = refresh cookie ใหม่ผูกบริษัท B (token ต่อ tenant)
  await page.reload();
  await expect(page.getByTitle('สลับบริษัท')).toContainText('ตัวอย่างบี (DEMO)');
});
