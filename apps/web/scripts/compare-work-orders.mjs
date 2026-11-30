// ภาพเทียบ "ต้นแบบ | ของจริง" ของหน้าใบสั่งซ่อม (P2D-ST5-T01) ที่ 1440 px — เครื่อง dev เท่านั้น
// ต้นแบบ: เมนู รถ → ใบสั่งซ่อม (specWO + kpisF('wo') + vPanelF kind wo + vWap)
// ต้องมี web dev + API dev ที่รันโค้ด P2D-ST5-T01 + seed · ใช้: WEB=http://localhost:4420 node scripts/compare-work-orders.mjs
// ข้อมูลตัวอย่าง (สมมติ ตามต้นแบบ wos) — รถ PUT external DEMO-W0x ส่งซ้ำได้ · ใบสั่งซ่อมสร้างเฉพาะรถที่ยังไม่มีใบ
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
await P.goto(`http://localhost:${port}/TMS%20v4.dc.html`);
await P.waitForTimeout(3000);
await vis(P, 'ใบสั่งซ่อม').click();
await P.waitForTimeout(1200);
const a = { list: await P.screenshot() };
// แถว WO-2611-0023 (รออนุมัติ) → drawer → อนุมัติ
await P.locator('tbody tr').filter({ hasText: 'WO-2611-0023' }).first().click();
await P.waitForTimeout(700);
a.drawer = await P.screenshot();
await P.locator('button')
  .filter({ hasText: /^อนุมัติ$/ })
  .last()
  .click();
await P.waitForTimeout(600);
a.approve = await P.screenshot();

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
// ใบเปิดโดยผู้จ่ายงาน (เจ้าของที่ถ่ายภาพไม่ใช่ผู้แจ้ง → เห็นปุ่มอนุมัติ — docs/01 §4.6) · อนุมัติโดยผู้อนุมัติ
const dp = await login(await b.newContext({ baseURL: WEB }), 'dispatcher@demo-a.test', '05');
const ap = await login(await b.newContext({ baseURL: WEB }), 'approver@demo-a.test', '08');
const types = (await (await W.request.get('/v1/vehicle-types?limit=50', { headers: H })).json())
  .data;
const vt = (c) => types.find((x) => x.code === c).id;
// ตามรูปแบบ wos ของต้นแบบ (ทะเบียน/อาการ/อู่ สมมติ)
// เลขไมล์ ณ วันแจ้ง (ต้นแบบคอลัมน์ "เลขไมล์" — docs/01 §3.8 work_order.odometer_km → ประวัติเลขไมล์ของรถ)
const ODO = {
  'DEMO-W01': 187140,
  'DEMO-W02': 119545,
  'DEMO-W03': 128900,
  'DEMO-W04': 401750,
  'DEMO-W05': 96320,
  'DEMO-W06': 154210,
  'DEMO-W07': 88760,
  'DEMO-W08': 233480,
};
const WOS = [
  [
    'DEMO-W01',
    '70-4521',
    '10W',
    'BREAKDOWN',
    'เกียร์ลงยาก มีเสียงดังที่เกียร์ 3',
    'EXTERNAL',
    'อู่ ช.เจริญการช่าง',
    '18600.00',
    'start',
  ],
  [
    'DEMO-W02',
    '71-2290',
    '6W',
    'PM',
    'เปลี่ยนน้ำมันเครื่องและไส้กรอง',
    'INTERNAL',
    null,
    '3620.00',
    'start',
  ],
  [
    'DEMO-W03',
    '70-8812',
    '6W',
    'PM',
    'เปลี่ยนน้ำมันเครื่อง ครบ 15,000 กม.',
    'INTERNAL',
    null,
    '4780.00',
    null,
  ],
  [
    'DEMO-W04',
    '82-1145',
    '10W',
    'ACCIDENT',
    'กันชนหน้าเสียหายจากการเฉี่ยวชน',
    'EXTERNAL',
    'อู่ ศรีนครการช่าง',
    '25500.00',
    null,
  ],
  ['DEMO-W05', '70-1234', '6W', 'BREAKDOWN', 'แอร์ไม่เย็น', null, null, null, null],
  [
    'DEMO-W06',
    '71-5530',
    '6W',
    'PM',
    'ตรวจเบรกและเปลี่ยนผ้าเบรก',
    'INTERNAL',
    null,
    '8600.00',
    null,
  ],
  [
    'DEMO-W07',
    '70-2281',
    '6W',
    'PM',
    'เปลี่ยนน้ำมันเครื่องและไส้กรอง',
    'INTERNAL',
    null,
    '3620.00',
    'close',
  ],
  [
    'DEMO-W08',
    '82-4410',
    '10W',
    'BREAKDOWN',
    'ยางหลังซ้ายรั่ว',
    'EXTERNAL',
    'ร้านยางบางนา',
    '1550.00',
    'complete',
  ],
];
const post = async (req, url, headers, data) => {
  const r = await req.post(url, { headers, data });
  if (!r.ok()) throw new Error(`${url}: ${r.status()} ${await r.text()}`);
  return r.json();
};
for (const [ext, plate, type, workType, symptom, shop, shopName, est, until] of WOS.reverse()) {
  const r = await W.request.put(`/v1/vehicles/external/${ext}`, {
    headers: H,
    data: { plate, plateProvince: 'TH-10', vehicleTypeId: vt(type), ownership: 'OWN' },
  });
  if (!r.ok()) throw new Error(`seed ${ext}: ${r.status()} ${await r.text()}`);
  const vid = (await r.json()).id;
  const has = (
    await (await W.request.get(`/v1/work-orders?vehicleId=${vid}`, { headers: H })).json()
  ).data;
  if (has.length) continue;
  let w = await post(dp.page.request, '/v1/work-orders', dp.H, {
    vehicleId: vid,
    odometerKm: ODO[ext],
    workType,
    symptom,
    ...(shop ? { workshopType: shop } : {}),
    ...(shopName ? { workshopName: shopName } : {}),
    ...(est ? { estimatedAmount: est } : {}),
  });
  if (!until) continue;
  w = await post(ap.page.request, `/v1/work-orders/${w.id}/approve`, ap.H, {
    reason: 'ตรวจแล้วตรงกับอาการที่แจ้ง',
  });
  w = await post(W.request, `/v1/work-orders/${w.id}/start`, H, {});
  if (until === 'start') continue;
  w = await post(W.request, `/v1/work-orders/${w.id}/complete`, H, {});
  if (until === 'complete') continue;
  await post(W.request, `/v1/work-orders/${w.id}/close`, H, { totalAmount: est });
}

await W.goto('/');
await W.evaluate(() => sessionStorage.clear());
await W.goto('/fleet/work-orders');
// รอแถวจริง + ตัวนับการ์ด (เดิมรอเวลาคงที่ — เครื่องช้าแล้วถ่ายได้หน้าว่าง: review)
await W.locator('tbody tr').filter({ hasText: 'WO-' }).first().waitFor({ timeout: 60_000 });
await W.locator('.tms-kpi__value').filter({ hasText: /\d/ }).first().waitFor({ timeout: 60_000 });
await W.waitForLoadState('networkidle');
const c = { list: await W.screenshot() };
await W.locator('tbody tr')
  .filter({ hasText: 'เปลี่ยนน้ำมันเครื่อง ครบ 15,000 กม.' })
  .first()
  .click();
await W.locator('.tms-drawer').getByText('สถานะใบสั่งซ่อม').waitFor({ timeout: 60_000 });
await W.waitForLoadState('networkidle');
c.drawer = await W.screenshot();
await W.locator('.tms-drawer__foot button')
  .filter({ hasText: /^อนุมัติ$/ })
  .click();
await W.getByRole('dialog').filter({ hasText: 'อนุมัติใบสั่งซ่อม' }).waitFor({ timeout: 60_000 });
c.approve = await W.screenshot();

const pair = async (tag, left, right) => {
  const M = await (await b.newContext({ viewport: { width: 2900, height: 960 } })).newPage();
  await M.setContent(
    `<body style="margin:0;display:flex;gap:20px;background:#333;font:16px sans-serif;color:#fff"><div><div style="padding:8px">ต้นแบบ (TMS v4)</div><img src="data:image/png;base64,${left.toString('base64')}"></div><div><div style="padding:8px">ของจริง (apps/web)</div><img src="data:image/png;base64,${right.toString('base64')}"></div></body>`,
  );
  await M.screenshot({ path: `${out}cmp-p2d-st5-t01-work-orders-${tag}-1440.png` });
  console.log(`wrote design/compare/cmp-p2d-st5-t01-work-orders-${tag}-1440.png`);
};
await pair('list', a.list, c.list);
await pair('drawer', a.drawer, c.drawer);
await pair('approve', a.approve, c.approve);
await b.close();
srv.close();
