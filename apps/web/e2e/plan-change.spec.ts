import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test } from './fixtures';

/**
 * E2E P1-ST3-T05 เปลี่ยนแพ็กเกจ (spec/01 PLT-092 · ต้นแบบ v4 `vBl` m=plan) ผ่าน /v1 จริง (ฐาน e2e)
 * เกณฑ์ตรวจรับ: อัปเกรดกลางเดือน → dialog แสดงจำนวนวันต่อแพ็กเกจ (วันที่ d: แพ็กเกจเดิม d−1 วัน / แพ็กเกจใหม่ ถึงสิ้นเดือน — 15/30 เมื่อวันที่ 16
 * ของเดือน 30 วัน: apps/api/test/plan-change.test.ts) + ฟีเจอร์ใหม่ใช้ได้ทันที
 * demo-b อยู่ Starter (plan-lock.spec.ts / global-search.spec.ts ใช้) — จบแล้วคืนเป็น Starter ผ่านเส้นทางที่ล้าง cache สิทธิ์ทันที
 * (ระหว่างทดลองใช้ เลือกแพ็กเกจมีผลทันที) แล้วคืนสถานะเดิมในฐาน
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
const OWNER_B = '00000000-0000-4000-8000-0000000e0b01';

test.describe('เปลี่ยนแพ็กเกจ (demo-b)', () => {
  test.use({ loginEmail: 'owner@demo-b.test' });
  let tenantId = '';
  let orig: { status: string; trialEndsAt: Date | null; planSelectedAt: Date | null } | null = null;

  test.beforeAll(async () => {
    tenantId = (await db.appUser.findUniqueOrThrow({ where: { id: OWNER_B } })).tenantId;
    const sub = await db.subscription.findUniqueOrThrow({ where: { tenantId } });
    orig = { status: sub.status, trialEndsAt: sub.trialEndsAt, planSelectedAt: sub.planSelectedAt };
  });
  test.afterAll(async () => {
    // ทางสำรองเมื่อ test ล้มกลางทาง: คืน Starter + สถานะเดิมในฐาน (cache สิทธิ์หมดอายุเองใน 60 วิ)
    const t = await db.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    if (t.planCode !== 'start' || t.status !== 'ACTIVE') {
      const v = await db.planVersion.findFirstOrThrow({
        where: { planCode: 'start', status: 'published' },
        orderBy: { version: 'desc' },
      });
      await db.tenant.update({
        where: { id: tenantId },
        data: { planCode: 'start', status: 'ACTIVE' },
      });
      await db.subscription.update({
        where: { tenantId },
        data: { planVersionId: v.id, nextPlanVersionId: null, ...orig! },
      });
    }
    await db.$disconnect();
  });

  test('อัปเกรด Starter → Growth: dialog แสดงวันต่อแพ็กเกจ · ยืนยันแล้ว Open API ใช้ได้ทันที', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const bkk = new Date(Date.now() + 7 * 3600_000);
    const day = bkk.getUTCDate();
    const dim = new Date(Date.UTC(bkk.getUTCFullYear(), bkk.getUTCMonth() + 1, 0)).getUTCDate();

    // หน้าโมดูลที่ล็อก → "อัปเกรดเป็น Growth" = /settings/billing?plan=std → dialog เลือก Growth ไว้แล้ว
    await page.goto('/settings/billing?plan=std');
    const dlg = page.getByTestId('bla-pl');
    // เปิดหน้าแรกของ worker อาจช้า (โหลด bundle + /v1/me) — รอนานกว่าค่าเริ่มต้น
    await expect(dlg).toBeVisible({ timeout: 20_000 });
    await expect(dlg.getByTestId('bla-pl-share-start')).toContainText(
      `Starter: ${day - 1}/${dim} วัน`,
    );
    await expect(dlg.getByTestId('bla-pl-share-std')).toContainText(
      `Growth: ${dim - day + 1}/${dim} วัน`,
    );
    await expect(dlg.getByTestId('bla-pl-pro-head')).toContainText(
      `(${dim - day + 1} จาก ${dim} วัน)`,
    );
    await page.screenshot({ path: 'test-results/p1-st3-t05-plan-actual-1440.png' });
    await dlg.getByRole('button', { name: 'เปลี่ยนเป็นGrowth' }).click();
    await expect(page.getByText('เปลี่ยนเป็นแพ็กเกจGrowthแล้ว')).toBeVisible();
    await expect(dlg).toHaveCount(0);
    await expect(page.getByText('Growth', { exact: true }).first()).toBeVisible();

    // dialog ยกเลิก (ดูอย่างเดียว — ไม่ยืนยัน): ข้อเท็จจริง 90 วัน + เหตุผลบังคับ
    await page.getByTestId('bla-cancel').click();
    const cx = page.getByTestId('bla-cx');
    await expect(cx.getByText(/เก็บข้อมูลไว้ 90 วัน/)).toBeVisible();
    await expect(cx.getByTestId('bla-cx-ok')).toBeDisabled();
    await cx.getByTestId('bla-cx-why-price').click();
    await expect(cx.getByTestId('bla-cx-ok')).toBeEnabled();
    await page.screenshot({ path: 'test-results/p1-st3-t05-cancel-actual-1440.png' });
    await cx.getByRole('button', { name: 'ปิด', exact: true }).last().click();
    await expect(cx).toHaveCount(0);

    // ฟีเจอร์ใหม่ใช้ได้ทันที: หน้า Open API ไม่ใช่หน้า "ไม่รวมในแพ็กเกจ" แล้ว · เมนูไม่มี 🔒
    await page.goto('/settings/api');
    // หน้าจริงของ Open API (หัวข้อหน้า level 1 — หน้า "ไม่รวมในแพ็กเกจ" ใช้ level 2)
    await expect(
      page.getByRole('heading', { level: 1, name: 'นักพัฒนา / Open API' }),
    ).toBeVisible();
    await expect(page.getByText('ไม่รวมในแพ็กเกจ Starter')).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'นักพัฒนา / Open API' }).getByLabel('ไม่รวมในแพ็กเกจ'),
    ).toHaveCount(0);
    expect(
      await db.subscriptionChange.count({
        where: { tenantId, kind: 'upgrade', toPlanCode: 'std' },
      }),
    ).toBeGreaterThan(0);

    // คืน Starter: ระหว่างทดลองใช้ เลือกแพ็กเกจมีผลทันที (ล้าง cache สิทธิ์ของ API ทันที) แล้วคืนสถานะเดิม
    await db.tenant.update({ where: { id: tenantId }, data: { status: 'TRIALING' } });
    await db.subscription.update({
      where: { tenantId },
      data: { status: 'trialing', trialEndsAt: new Date(Date.now() + 10 * 86_400_000) },
    });
    await page.goto('/settings/billing');
    await page.getByTestId('bla-chg').click();
    await page.getByTestId('bla-pl-card-start').click();
    await page.getByRole('button', { name: 'เปลี่ยนเป็นStarter' }).click();
    await expect(
      page.getByText('เลือกแพ็กเกจStarterแล้ว · เริ่มคิดเงินเมื่อทดลองครบ'),
    ).toBeVisible();
    await db.tenant.update({ where: { id: tenantId }, data: { status: 'ACTIVE' } });
    await db.subscription.update({ where: { tenantId }, data: { ...orig! } });
    expect((await db.tenant.findUniqueOrThrow({ where: { id: tenantId } })).planCode).toBe('start');
  });
});
