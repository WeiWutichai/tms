// ภาพเทียบ "ต้นแบบ | ของจริง" ของ P2D-ST2-T05 (หลังบ้านแอปคนขับ) ที่ 1440 px — เครื่อง dev เท่านั้น
// ต้นแบบ TMS v4 ไม่มีหน้าจอเหล่านี้ (DR-20) — เทียบกับโครงที่ใช้ประกอบ: ตั้งค่า → ความปลอดภัย (การ์ด/สวิตช์/ปุ่มบันทึกลอย)
// และ drawer คนขับ (แท็บสรุป) · ต้องมี web dev + API dev (DRIVER_APP_INSTALL_URL ตั้งแล้ว) + seed + psql ถึงฐาน dev
// ใช้: WEB=http://localhost:7363 DATABASE_URL=… node scripts/compare-driver-app.mjs
// ข้อมูลตัวอย่าง (สมมติ): คนขับ DEMO-APP01 + เครื่อง 2 เครื่อง (ใช้งาน/เพิกถอนแล้ว) ใส่ตรงฐานด้วย psql (ไม่มี API สร้างเครื่อง — มาจาก OTP)
import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = process.env.WEB ?? `http://localhost:${process.env.WEB_PORT ?? 4420}`;
const DB = (process.env.DATABASE_URL ?? '').replace(/\?.*$/, '');
const out = fileURLToPath(new URL('../../../design/compare/', import.meta.url));
const protoDir = fileURLToPath(new URL('../../../design/prototype/', import.meta.url));
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const srv = createServer((req, res) => {
  const p = join(protoDir, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(protoDir) || !existsSync(p)) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': MIME[extname(p)] ?? 'application/octet-stream' });
  createReadStream(p).pipe(res);
}).listen(0);
const port = srv.address().port;
const vp = { width: 1440, height: 900 };
const b = await chromium.launch();

// ---------- ต้นแบบ ----------
const P = await (await b.newContext({ viewport: vp, locale: 'th-TH' })).newPage();
await P.goto(`http://localhost:${port}/TMS%20v4.dc.html`);
await P.waitForTimeout(3000);
for (const el of await P.getByText('ตั้งค่า', { exact: true }).filter({ visible: true }).all()) {
  await el.click();
  await P.waitForTimeout(600);
  if (await P.getByText('นิติบุคคลและสาขา', { exact: true }).filter({ visible: true }).count())
    break;
}
await P.getByText('ความปลอดภัย', { exact: true }).filter({ visible: true }).first().click();
await P.waitForTimeout(600);
const a = { settings: await P.screenshot() };
a.settings2 = a.settings;
await P.getByText('คนขับและผู้รับเหมา', { exact: true }).filter({ visible: true }).first().click();
await P.waitForTimeout(1000);
await P.locator('tbody tr').first().click();
await P.waitForTimeout(900);
a.drawer = await P.screenshot();
a.revoke = a.drawer;
a.send = a.drawer;
a.sent = a.drawer;

// ---------- ของจริง ----------
const ctx = await b.newContext({ viewport: vp, locale: 'th-TH', baseURL: WEB });
await ctx.addCookies([
  {
    name: 'tms_td',
    value: 'demo-trusted-device-e2e-only-0000000000000:00000000-0000-4000-8000-0000000e0a01',
    url: `${WEB}/v1/auth`,
  },
]);
const W = await ctx.newPage();
const v = randomBytes(32).toString('base64url');
const r1 = await W.request.post('/v1/auth/login', {
  data: {
    email: 'owner@demo-a.test',
    password: 'demo-password-2569',
    codeChallenge: createHash('sha256').update(v).digest('base64url'),
  },
});
const { code } = await r1.json();
const tok = await (
  await W.request.post('/v1/oauth/token', {
    data: { grantType: 'authorization_code', code, codeVerifier: v },
  })
).json();
const auth = { authorization: `Bearer ${tok.accessToken ?? tok.access_token}` };
const put = await W.request.put('/v1/drivers/external/DEMO-APP01', {
  headers: auth,
  data: {
    code: 'DRV-APP01',
    name: 'สมชาย ใจดี',
    phone: '081-234-5678',
    employmentType: 'EMPLOYEE_SALARIED',
    licenceClass: 'T2',
    licenceExpiresOn: '2028-03-31',
  },
});
if (!put.ok()) throw new Error(`seed driver: ${put.status()} ${await put.text()}`);
await W.request.patch('/v1/settings/messaging', { headers: auth, data: { smsEnabled: true } });
const sql = (q) =>
  execFileSync('psql', [DB, '-v', 'ON_ERROR_STOP=1', '-qtAc', q]).toString().trim();
const tid = sql(`SELECT tenant_id FROM driver WHERE code = 'DRV-APP01' LIMIT 1`);
const did = sql(`SELECT id FROM driver WHERE code = 'DRV-APP01' LIMIT 1`);
sql(`INSERT INTO tenant_entitlement_override (id, tenant_id, feature_key, mode, reason, created_at)
     SELECT gen_random_uuid(), '${tid}', 'driver_app', 'grant', 'compare screenshot', now()
     WHERE NOT EXISTS (SELECT 1 FROM tenant_entitlement_override WHERE tenant_id = '${tid}' AND feature_key = 'driver_app')`);
sql(`DELETE FROM driver_device WHERE driver_id = '${did}'`);
const dev = (inst, model, os, ver, extra) =>
  sql(`INSERT INTO driver_device (id, tenant_id, driver_id, device_id, platform, device_model, os_version, app_version,
         refresh_token_hash, remembered, trusted_until, last_seen_at, created_at, updated_at${extra ? ', revoked_at, revoked_by, revoke_reason' : ''})
       VALUES (gen_random_uuid(), '${tid}', '${did}', '${inst}', 'ANDROID', '${model}', '${os}', '${ver}',
         '${randomBytes(32).toString('base64url')}', true, now() + interval '29 days', now() - interval '2 hours',
         now() - interval '1 day', now()${extra ? `, now() - interval '3 days', 'demo-admin', 'คนขับแจ้งเครื่องหาย เปลี่ยนเครื่องใหม่'` : ''})`);
dev('inst-demo-1', 'Samsung SM-A155F', '14', '1.0.3', false);
dev('inst-demo-2', 'OPPO A78', '13', '1.0.0', true);

await W.goto('/settings?sec=drvapp');
await W.getByText('ประกาศความเป็นส่วนตัวของคนขับ').waitFor({ timeout: 60_000 });
await W.waitForTimeout(800);
const c = { settings: await W.screenshot() };
await W.mouse.move(800, 500);
await W.mouse.wheel(0, 1400);
await W.waitForTimeout(500);
c.settings2 = await W.screenshot();
await W.goto('/fleet/drivers');
await W.waitForTimeout(1800);
await W.locator('tbody tr', { hasText: 'สมชาย ใจดี' }).first().click();
await W.waitForTimeout(1200);
await W.getByTestId('driver-app-devices').scrollIntoViewIfNeeded();
await W.waitForTimeout(400);
c.drawer = await W.screenshot();
// ปุ่ม "ส่งลิงก์ติดตั้งแอป" (มี add-on + SMS เปิด + เบอร์มือถือ) → กดแล้วเห็น toast เข้าคิว
const sendBtn = W.getByRole('button', { name: 'ส่งลิงก์ติดตั้งแอป' });
await sendBtn.scrollIntoViewIfNeeded();
await W.waitForTimeout(300);
c.send = await W.screenshot();
await sendBtn.click();
await W.waitForTimeout(800);
c.sent = await W.screenshot();
await W.getByRole('button', { name: /^เพิกถอนเครื่อง Samsung/ }).click();
await W.waitForTimeout(500);
await W.getByRole('dialog').last().getByRole('textbox').fill('คนขับแจ้งเครื่องหาย');
await W.waitForTimeout(300);
c.revoke = await W.screenshot();

for (const tag of ['settings', 'settings2', 'drawer', 'send', 'sent', 'revoke']) {
  const M = await (await b.newContext({ viewport: { width: 2900, height: 960 } })).newPage();
  await M.setContent(
    `<body style="margin:0;display:flex;gap:20px;background:#333;font:16px sans-serif;color:#fff"><div><div style="padding:8px">ต้นแบบ (TMS v4 — โครงที่ใช้ประกอบ)</div><img src="data:image/png;base64,${a[tag].toString('base64')}"></div><div><div style="padding:8px">ของจริง (apps/web)</div><img src="data:image/png;base64,${c[tag].toString('base64')}"></div></body>`,
  );
  await M.screenshot({ path: `${out}p2-driver-app-${tag}-1440.png` });
  console.log(`wrote design/compare/p2-driver-app-${tag}-1440.png`);
}
await b.close();
srv.close();
