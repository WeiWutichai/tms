// ภาพเทียบ "ต้นแบบ | ของจริง" ของหน้าผลตรวจรถก่อนออก (P2D-ST7-T01) ที่ 1440 px — เครื่อง dev เท่านั้น
// ต้นแบบ: เมนู รถ → ผลตรวจรถก่อนออก (specDvr + kpisG('dvr') + vPanelG kind dvr + cfDvr)
// ต้องมี web dev + API dev ที่รันโค้ด P2D-ST7-T01 + seed · ใช้: WEB=http://localhost:4420 node scripts/compare-dvir.mjs
// ข้อมูลตัวอย่าง (สมมติ ตามต้นแบบ dvrs) — รถ PUT external DEMO-D0x ส่งซ้ำได้ · ผลตรวจสร้างเฉพาะรถที่ยังไม่ตรวจวันนี้
// ผลตรวจทั้งหมดบันทึกผ่านเว็บ (บันทึกแทนคนขับ) — ผลจากแอปคนขับต้องใช้งานแอป (P2D-ST7-T02)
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
  await vis(P, 'ผลตรวจรถก่อนออก').click();
  await P.waitForTimeout(1200);
};
await proto();
const a = { list: await P.screenshot() };
await P.locator('tbody tr').filter({ hasText: 'มีข้อวิกฤต' }).first().click();
await P.waitForTimeout(700);
a.drawer = await P.screenshot();
await proto();
await P.locator('button')
  .filter({ hasText: /^บันทึกผลตรวจแทนคนขับ$/ })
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
const call = async (method, url, data, h = H, req = R) => {
  const r = await req[method](url, { headers: h, ...(data ? { data } : {}) });
  if (!r.ok()) throw new Error(`${method} ${url}: ${r.status()} ${await r.text()}`);
  return r.json();
};
const types = (await call('get', '/v1/vehicle-types?limit=50')).data;
const vt = (c) => types.find((x) => x.code === c).id;
// PNG 1×1 (รูปข้อบกพร่อง)
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const upload = async () => {
  const d = await call('post', '/v1/documents', {
    kind: 'POD_PHOTO',
    mime: 'image/png',
    bytes: PNG.length,
    filename: 'defect.png',
  });
  const u = new URL(d.uploadUrl);
  const r = await R.put(u.pathname + u.search, {
    headers: { 'content-type': 'application/octet-stream' },
    data: PNG,
  });
  if (!r.ok()) throw new Error(`upload ${r.status()}`);
  return d.id;
};
const driver = async (name, phone) => {
  const has = (await call('get', `/v1/drivers?name=${encodeURIComponent(name)}&limit=5`)).data;
  if (has[0]) return has[0].id;
  return (
    await call('post', '/v1/drivers', {
      name,
      phone,
      employmentType: 'EMPLOYEE_SALARIED',
      licenceClass: 'T2',
      licenceExpiresOn: '2029-03-31',
    })
  ).id;
};
/** วันนี้เวลา hh:mm (ถ้ายังไม่ถึง = 10 นาทีก่อน) */
const today = (hm) => {
  const d = new Date();
  const [h, m] = hm.split(':').map(Number);
  d.setHours(h, m, 0, 0);
  return (d.getTime() > Date.now() ? new Date(Date.now() - 600_000) : d).toISOString();
};
// ตามรูปแบบ dvrs ของต้นแบบ (ทะเบียน/คนขับ/ข้อบกพร่อง สมมติ)
const DVRS = [
  { ext: 'DEMO-D01', plate: '70-1288', drv: ['สมชาย ใจดี', '0812100001'], at: '06:05', fails: [] },
  {
    ext: 'DEMO-D02',
    plate: '71-4410',
    drv: ['วีระ ศรีสุข', '0812100002'],
    at: '07:12',
    fails: [['TIRES', 'ยางหลังซ้ายนอกบวม']],
  },
  {
    ext: 'DEMO-D03',
    plate: '72-0915',
    drv: ['ประยุทธ แก้วดี', '0812100003'],
    at: '08:19',
    fails: [],
  },
  {
    ext: 'DEMO-D04',
    plate: '73-6627',
    drv: ['อนันต์ พรมมา', '0812100004'],
    at: '06:26',
    fails: [['MIRRORS_WIPERS', 'กระจกมองข้างขวาร้าว']],
  },
  { ext: 'DEMO-D05', plate: '74-3302', drv: ['สุชาติ บุญมี', '0812100005'], at: null, fails: [] },
];
const tpl = (await call('get', '/v1/dvir-reports/daily')).rows;
for (const c of DVRS) {
  const v = await call('put', `/v1/vehicles/external/${c.ext}`, {
    plate: c.plate,
    plateProvince: 'TH-10',
    vehicleTypeId: vt('6W'),
    ownership: 'OWN',
  });
  const drv = await driver(...c.drv);
  // คนขับประจำรถ (แถวที่ยังไม่ตรวจแสดงคนขับประจำรถ)
  const d = await call('get', `/v1/drivers/${drv}`);
  if (!d.defaultVehicle)
    await call(
      'patch',
      `/v1/drivers/${drv}`,
      { defaultVehicleId: v.id },
      { ...H, 'if-match': `"${d.version}"` },
    );
  if (!c.at || tpl.find((r) => r.vehicle.id === v.id)?.report) continue;
  const items = (await call('get', `/v1/dvir-reports/template?vehicleId=${v.id}`)).items;
  const veh = await call('get', `/v1/vehicles/${v.id}`);
  await call('post', '/v1/dvir-reports', {
    vehicleId: v.id,
    driverId: drv,
    inspectedAt: today(c.at),
    odometerKm: (veh.odometerKm ?? 120000) + 85,
    items: await Promise.all(
      items.map(async (x) => {
        const f = c.fails.find((y) => y[0] === x.code);
        return f
          ? {
              itemCode: x.code,
              status: 'FAIL',
              note: f[1],
              photoDocumentIds: [await upload(), await upload()],
            }
          : { itemCode: x.code, status: 'PASS' };
      }),
    ),
  });
}

await W.goto('/');
await W.evaluate(() => sessionStorage.clear());
const real = async () => {
  await W.goto('/fleet/dvir');
  await W.locator('tbody tr').filter({ hasText: '71-4410' }).first().waitFor({ timeout: 60_000 });
  await W.locator('.tms-kpi__value').filter({ hasText: /\d/ }).first().waitFor({ timeout: 60_000 });
  await W.waitForLoadState('networkidle');
};
await real();
const c = { list: await W.screenshot() };
await W.locator('tbody tr').filter({ hasText: '71-4410' }).first().click();
await W.locator('.tms-drawer').getByText('เลขไมล์เริ่ม').waitFor({ timeout: 60_000 });
await W.waitForLoadState('networkidle');
c.drawer = await W.screenshot();
await real();
await W.locator('button')
  .filter({ hasText: /^บันทึกผลตรวจแทนคนขับ$/ })
  .first()
  .click();
await W.getByRole('dialog').filter({ hasText: 'เลขไมล์เริ่ม' }).waitFor({ timeout: 60_000 });
await W.locator('select[name="res"]').selectOption('FAIL');
await W.locator('input[name="fail-TIRES"]').waitFor({ timeout: 60_000 });
await W.waitForLoadState('networkidle');
c.form = await W.screenshot();

const pair = async (tag, left, right) => {
  const M = await (await b.newContext({ viewport: { width: 2900, height: 960 } })).newPage();
  await M.setContent(
    `<body style="margin:0;display:flex;gap:20px;background:#333;font:16px sans-serif;color:#fff"><div><div style="padding:8px">ต้นแบบ (TMS v4)</div><img src="data:image/png;base64,${left.toString('base64')}"></div><div><div style="padding:8px">ของจริง (apps/web)</div><img src="data:image/png;base64,${right.toString('base64')}"></div></body>`,
  );
  await M.screenshot({ path: `${out}cmp-p2d-st7-t01-dvir-${tag}-1440.png` });
  console.log(`wrote design/compare/cmp-p2d-st7-t01-dvir-${tag}-1440.png`);
};
await pair('list', a.list, c.list);
await pair('drawer', a.drawer, c.drawer);
await pair('form', a.form, c.form);
await b.close();
srv.close();
