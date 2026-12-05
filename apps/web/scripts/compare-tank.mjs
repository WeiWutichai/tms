// ภาพเทียบ "ต้นแบบ | ของจริง" ของหน้าถังน้ำมันบริษัท (P2-FLEET-T03) ที่ 1440 px — เครื่อง dev เท่านั้น
// ต้นแบบ: เมนู รถ → ถังน้ำมันบริษัท (specTank + kpisG('tank') + vPanelG kind tk + cfTank)
// ต้องมี web dev + API dev ที่รันโค้ด P2-FLEET-T03 + seed และบริษัทเดโม A ต้องเปิดฟีเจอร์ fleetx (Growth = add-on):
//   INSERT INTO tenant_entitlement_override (id, tenant_id, feature_key, mode, reason)
//     SELECT gen_random_uuid(), id, 'fleetx', 'grant', 'ภาพเทียบหน้าถังน้ำมันบริษัท' FROM tenant WHERE name LIKE 'ตัวอย่างเอ%' ON CONFLICT DO NOTHING;
// ใช้: WEB=http://localhost:4420 node scripts/compare-tank.mjs · ข้อมูลตัวอย่าง (สมมติ ตามต้นแบบ tankLog) สร้างครั้งแรกเท่านั้น
import { chromium } from '@playwright/test';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = process.env.WEB ?? `http://localhost:${process.env.WEB_PORT ?? 4420}`;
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
const vis = (page, text) => page.getByText(text, { exact: true }).filter({ visible: true }).first();

// ---------- ต้นแบบ ----------
const P = await (await b.newContext({ viewport: vp, locale: 'th-TH' })).newPage();
const proto = async () => {
  await P.goto(`http://localhost:${port}/TMS%20v4.dc.html`);
  await P.waitForTimeout(3000);
  // ต้นแบบเริ่มที่แพ็กเกจมาตรฐาน (ถังน้ำมัน = fleetx ล็อก) → สลับเป็นแพ็กเกจองค์กรจากแถบเดโม
  await P.locator('select')
    .filter({ has: P.locator('option', { hasText: 'องค์กร' }) })
    .first()
    .selectOption({ label: 'องค์กร' });
  await P.waitForTimeout(500);
  await vis(P, 'ถังน้ำมันบริษัท').click();
  await P.waitForTimeout(1200);
};
await proto();
const a = { list: await P.screenshot() };
await P.locator('tbody tr').filter({ hasText: 'TK-508' }).first().click();
await P.waitForTimeout(700);
a.drawer = await P.screenshot();
await proto();
await P.locator('button')
  .filter({ hasText: /^จ่ายน้ำมัน$/ })
  .first()
  .click();
await P.waitForTimeout(700);
a.form = await P.screenshot();

// ---------- ของจริง ----------
const login = async (ctx, email, uid) => {
  await ctx.addCookies([
    {
      name: 'tms_td',
      value: `demo-trusted-device-e2e-only-0000000000000:00000000-0000-4000-8000-0000000e0a${uid}`,
      url: `${WEB}/v1/auth`,
    },
  ]);
  const page = await ctx.newPage();
  const v = randomBytes(32).toString('base64url');
  const { code } = await (
    await page.request.post('/v1/auth/login', {
      data: {
        email,
        password: 'demo-password-2569',
        codeChallenge: createHash('sha256').update(v).digest('base64url'),
      },
    })
  ).json();
  const tok = await (
    await page.request.post('/v1/oauth/token', {
      data: { grantType: 'authorization_code', code, codeVerifier: v },
    })
  ).json();
  return { page, H: { authorization: `Bearer ${tok.accessToken ?? tok.access_token}` } };
};
const ctx = await b.newContext({ viewport: vp, locale: 'th-TH', baseURL: WEB });
const { page: W, H } = await login(ctx, 'owner@demo-a.test', '01');
const R = W.request;
const call = async (method, url, data, h = H) => {
  const r = await R[method](url, { headers: h, ...(data ? { data } : {}) });
  if (!r.ok()) throw new Error(`${method} ${url}: ${r.status()} ${await r.text()}`);
  return r.json();
};
const types = (await call('get', '/v1/vehicle-types?limit=50')).data;
const vt = (c) => types.find((x) => x.code === c).id;
const min = (m) => new Date(Date.now() - m * 60_000).toISOString();

let tank = (await call('get', '/v1/fuel-tanks')).data[0];
if (!tank) {
  tank = await call('post', '/v1/fuel-tanks', {
    name: 'ถังน้ำมันบริษัท',
    capacityL: '20000',
    fuelType: 'DIESEL',
  });
  const veh = [];
  for (const [i, plate] of ['70-1288', '71-4410', '72-0915', '73-6627', '74-3302'].entries())
    veh.push(
      await call('put', `/v1/vehicles/external/DEMO-T0${i + 1}`, {
        plate,
        plateProvince: 'TH-10',
        vehicleTypeId: vt('6W'),
        ownership: 'OWN',
        fuelType: 'DIESEL',
        tankCapacityL: 400,
      }),
    );
  const id = tank.id;
  // ผู้ขายประเภทปั๊ม (ต้นแบบ vends type 'ปั๊ม')
  const pumps = (await call('get', '/v1/vendors?kind=FUEL_STATION&status=active&limit=5')).data;
  const pump =
    pumps[0] ??
    (await call('post', '/v1/vendors', { name: 'PTT สาขาบางนา กม.5', kinds: ['FUEL_STATION'] }));
  const T = `/v1/fuel-tanks/${id}`;
  const out_ = async (v, L, m) =>
    call('post', `${T}/dispenses`, {
      vehicleId: veh[v].id,
      liters: L,
      odometerKm: 120000 + m,
      dispensedAt: min(m),
    });
  // ตามลำดับ tankLog ของต้นแบบ (ย่อเวลาเป็นนาทีที่ผ่านมา)
  // ยอดตั้งต้น 4,600 ลิตรของต้นแบบ (tankBal) = รับเข้าก่อนรายการแรก (ยอดยกมาตอนตั้งค่าถังลงเวลาปัจจุบัน)
  await call('post', `${T}/receipts`, {
    liters: '4600',
    pricePerLiter: '31.20',
    vendorId: pump.id,
    docNo: 'IV6911-0388',
    receivedAt: min(700),
  });
  await call('post', `${T}/receipts`, {
    liters: '8000',
    pricePerLiter: '31.42',
    vendorId: pump.id,
    docNo: 'IV6911-0412',
    receivedAt: min(600),
  });
  await out_(0, '180', 590);
  await out_(2, '220', 580);
  await out_(4, '360', 570);
  await call('post', `${T}/dips`, { measuredLiters: '11850', measuredAt: min(560) });
  await out_(1, '200', 550);
  await out_(3, '410', 540);
  await call('post', `${T}/dips`, { measuredLiters: '11440', measuredAt: min(530) });
  await out_(0, '240', 520);
  await call('post', `${T}/receipts`, {
    liters: '6000',
    pricePerLiter: '31.94',
    vendorId: pump.id,
    docNo: 'IV6912-0058',
    receivedAt: min(510),
  });
  await call('post', `${T}/dips`, { measuredLiters: '17005', measuredAt: min(500) });
}

await W.goto('/');
await W.evaluate(() => sessionStorage.clear());
const real = async () => {
  await W.goto('/fleet/fuel-tank');
  await W.locator('tbody tr').filter({ hasText: 'TK-' }).first().waitFor({ timeout: 60_000 });
  await W.locator('.tms-kpi__value').filter({ hasText: /\d/ }).first().waitFor({ timeout: 60_000 });
  await W.waitForLoadState('networkidle');
};
await real();
const c = { list: await W.screenshot() };
await W.locator('tbody tr').filter({ hasText: '+210' }).first().click();
await W.locator('.tms-drawer').getByText('ยอดในระบบ').waitFor({ timeout: 60_000 });
await W.waitForLoadState('networkidle');
c.drawer = await W.screenshot();
await real();
await W.locator('button')
  .filter({ hasText: /^จ่ายน้ำมัน$/ })
  .first()
  .click();
await W.getByRole('dialog').filter({ hasText: 'เลขไมล์' }).waitFor({ timeout: 60_000 });
await W.waitForLoadState('networkidle');
c.form = await W.screenshot();

const pair = async (tag, left, right) => {
  const M = await (await b.newContext({ viewport: { width: 2900, height: 960 } })).newPage();
  await M.setContent(
    `<body style="margin:0;display:flex;gap:20px;background:#333;font:16px sans-serif;color:#fff"><div><div style="padding:8px">ต้นแบบ (TMS v4)</div><img src="data:image/png;base64,${left.toString('base64')}"></div><div><div style="padding:8px">ของจริง (apps/web)</div><img src="data:image/png;base64,${right.toString('base64')}"></div></body>`,
  );
  await M.screenshot({ path: `${out}cmp-p2-fleet-t03-tank-${tag}-1440.png` });
  console.log(`wrote design/compare/cmp-p2-fleet-t03-tank-${tag}-1440.png`);
};
if (process.env.FOLLOWUPS) {
  // lane tank2 (follow-up #276): หลายถัง/ตั้งค่าถัง + ค่าใช้จ่ายน้ำมันสูญหาย — ต้นแบบมีถังเดียว จึงเทียบกับหน้า/drawer/ฟอร์มเดิมของต้นแบบ
  // ใช้: FOLLOWUPS=1 WEB=http://localhost:7023 node scripts/compare-tank.mjs → design/compare/cmp-tank2-*.png
  const all = (await call('get', '/v1/fuel-tanks')).data;
  let t2 = all.find((x) => x.name === 'ถังสาขาลาดกระบัง');
  if (!t2) {
    t2 = await call('post', '/v1/fuel-tanks', {
      name: 'ถังสาขาลาดกระบัง',
      capacityL: '5000',
      fuelType: 'DIESEL',
    });
    const T = `/v1/fuel-tanks/${t2.id}`;
    const pump = (await call('get', '/v1/vendors?kind=FUEL_STATION&status=active&limit=5')).data[0];
    const v0 = (await call('get', '/v1/vehicles?limit=50')).data.find((x) => x.ownership === 'OWN');
    await call('post', `${T}/receipts`, {
      liters: '3000',
      pricePerLiter: '31.50',
      vendorId: pump.id,
      docNo: 'IV6912-0101',
      receivedAt: min(300),
    });
    await call('post', `${T}/dispenses`, {
      vehicleId: v0.id,
      liters: '200',
      odometerKm: 130000,
      dispensedAt: min(280),
    });
    const d = await call('post', `${T}/dips`, { measuredLiters: '2770', measuredAt: min(260) });
    await call('post', `/v1/fuel-tank-movements/${d.id}/reconcile`, {
      reason: 'ปรับยอดตามวัด ตรวจแล้วมีรอยซึมที่วาล์ว',
    });
  }
  const real2 = async () => {
    await W.goto('/fleet/fuel-tank');
    await W.getByRole('combobox', { name: 'เลือกถัง' }).selectOption({ label: 'ถังสาขาลาดกระบัง' });
    await W.locator('tbody tr').filter({ hasText: 'TK-' }).first().waitFor({ timeout: 60_000 });
    await W.getByTestId('tank-loss').waitFor({ timeout: 60_000 });
    await W.waitForLoadState('networkidle');
  };
  await real2();
  const f = { list: await W.screenshot() };
  await W.locator('tbody tr').filter({ hasText: 'วัดถัง' }).first().click();
  await W.locator('.tms-drawer').getByText('ค่าใช้จ่ายน้ำมันสูญหาย').waitFor({ timeout: 60_000 });
  await W.waitForLoadState('networkidle');
  f.drawer = await W.screenshot();
  await real2();
  await W.getByRole('button', { name: /ตั้งค่าถัง/ }).click();
  await W.getByRole('dialog').filter({ hasText: 'ค่าเผื่อส่วนต่าง' }).waitFor({ timeout: 60_000 });
  f.form = await W.screenshot();
  const pair2 = async (tag, left, right) => {
    const M = await (await b.newContext({ viewport: { width: 2900, height: 960 } })).newPage();
    await M.setContent(
      `<body style="margin:0;display:flex;gap:20px;background:#333;font:16px sans-serif;color:#fff"><div><div style="padding:8px">ต้นแบบ (TMS v4)</div><img src="data:image/png;base64,${left.toString('base64')}"></div><div><div style="padding:8px">ของจริง (apps/web)</div><img src="data:image/png;base64,${right.toString('base64')}"></div></body>`,
    );
    await M.screenshot({ path: `${out}cmp-tank2-${tag}-1440.png` });
    console.log(`wrote design/compare/cmp-tank2-${tag}-1440.png`);
  };
  await pair2('list', a.list, f.list);
  await pair2('drawer', a.drawer, f.drawer);
  await pair2('settings', a.form, f.form);
} else {
  await pair('list', a.list, c.list);
  await pair('drawer', a.drawer, c.drawer);
  await pair('form', a.form, c.form);
}
await b.close();
srv.close();
