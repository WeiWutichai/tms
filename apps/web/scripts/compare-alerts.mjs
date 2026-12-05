// ภาพเทียบ "ต้นแบบ | ของจริง" ป้าย "ซ่อม/ครบ PM" บนกระดานวางแผน (fleet-alerts 5 ธ.ค. 2569) ที่ 1440 px — เครื่อง dev เท่านั้น
// ต้องมี web dev + API dev ของ lane + seed · ใช้: WEB=http://localhost:6963 DATABASE_URL=… node scripts/compare-alerts.mjs
// ข้อมูลตัวอย่าง (สมมติ): รถ 2 คัน + เที่ยววันนี้คันละ 1 · แผน PM "ตรวจเบรก (ตัวอย่าง)" ทุก 30 วัน → คันแรกเกินกำหนด
// (ย้อนวันเริ่มนับของรถ/แผนผ่าน psql — เวลาเริ่มรอบมาจาก createdAt) · ต้นแบบ = กระดาน "วันนี้" (fleetWarn บังคับบางคันเกินกำหนด)
import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = process.env.WEB ?? `http://localhost:${process.env.WEB_PORT ?? 4420}`;
const DB = process.env.DATABASE_URL?.replace(/\?.*$/, '');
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
const bkk = (d = 0) =>
  new Date(Date.now() + 7 * 3600_000 + d * 86_400_000).toISOString().slice(0, 10);
const sql = (q) => execFileSync('psql', [DB, '-tAc', q], { encoding: 'utf8' }).trim();

const vp = { width: 1440, height: 1500 };
const b = await chromium.launch();

// ---------- ต้นแบบ ----------
const P = await (await b.newContext({ viewport: vp, locale: 'th-TH' })).newPage();
await P.goto(`http://localhost:${port}/TMS%20v4.dc.html`);
await P.waitForTimeout(3000);
await P.getByText('กระดานวางแผน', { exact: true }).filter({ visible: true }).first().click();
await P.waitForTimeout(1500);
await P.getByRole('button', { name: /^วันนี้/ })
  .first()
  .click();
await P.waitForTimeout(800);
const proto = await P.screenshot();

// ---------- ของจริง ----------
const ctx = await b.newContext({ viewport: vp, locale: 'th-TH', baseURL: WEB });
// อุปกรณ์ที่เชื่อถือของผู้ใช้เดโม (ข้าม 2FA — ชุดเดียวกับ compare-tank.mjs)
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
const H = { Authorization: `Bearer ${tok.accessToken}` };
const call = async (method, path, data) => {
  const r = await W.request[method](path, {
    headers: { ...H, 'Idempotency-Key': randomUUID() },
    data,
  });
  if (!r.ok()) console.error('seed failed', path, r.status(), (await r.text()).slice(0, 300));
  return r.ok() ? r.json() : null;
};
const cos = await call('get', '/v1/companies?status=active&limit=50');
const vts = (await call('get', '/v1/vehicle-types?limit=50')).data;
const vt6 = vts.find((x) => x.code === '6W')?.id ?? vts[0].id;
const ton = (await call('get', '/v1/units?limit=50')).data.find((u) => u.code === 'TON').id;
const veh = [];
for (const [i, plate] of ['70-4411', '70-4412'].entries())
  veh.push(
    await call('put', `/v1/vehicles/external/DEMO-PM-V${i + 1}`, {
      plate,
      plateProvince: 'TH-10',
      vehicleTypeId: vt6,
      ownership: 'OWN',
      payloadKg: 6000,
    }),
  );
const site = [];
for (const [i, [n, prov]] of [
  ['คลังกรุงเทพ PM (ตัวอย่าง)', 'กรุงเทพมหานคร'],
  ['คลังชลบุรี PM (ตัวอย่าง)', 'ชลบุรี'],
].entries())
  site.push(
    await call('put', `/v1/customer-sites/external/DEMO-PM-L${i + 1}`, {
      name: n,
      kind: i ? 'DROPOFF' : 'PICKUP',
      address: { line1: '99 ถนนตัวอย่าง', district: 'เมือง', province: prov, postcode: '20000' },
    }),
  );
const so = [];
for (const [i, n] of ['บจก. ซ่อมบำรุงตัวอย่าง', 'บจก. ขนส่งปกติตัวอย่าง'].entries()) {
  const c = await call('put', `/v1/customers/external/DEMO-PM-C${i + 1}`, {
    legalName: n,
    billingCompanyId: cos.data[0].id,
  });
  so.push(
    await call('put', `/v1/orders/external/DEMO-PM-${i + 1}`, {
      customer: { id: c.id },
      requestedDate: bkk(),
      vehicleTypeId: vt6,
      stops: [
        { type: 'PICKUP', siteId: site[0].id },
        { type: 'DELIVERY', siteId: site[1].id },
      ],
      lines: [{ description: 'สินค้าตัวอย่าง', qty: '5', unitId: ton, weightKg: '4200' }],
    }),
  );
}
const board = await call('get', `/v1/planning/board?date=${bkk()}&days=1`);
for (const [i, s, e] of [
  [0, '08:00', '12:00'],
  [1, '09:00', '13:00'],
]) {
  const p = board.pool.find((x) => x.orderNo === so[i]?.soNo);
  if (!p || !veh[i]) continue;
  await call('post', '/v1/trips', {
    tripDate: bkk(),
    deliveryOrderIds: p.deliveryOrders.map((d) => d.id),
    vehicleId: veh[i].id,
    plannedStartAt: `${bkk()}T${s}:00+07:00`,
    plannedEndAt: `${bkk()}T${e}:00+07:00`,
  });
}
const plans = await call('get', `/v1/maintenance-plans?vehicleTypeId=${vt6}`);
if (!plans?.data?.some((p) => p.name === 'ตรวจเบรก (ตัวอย่าง)'))
  await call('post', '/v1/maintenance-plans', {
    name: 'ตรวจเบรก (ตัวอย่าง)',
    vehicleTypeId: vt6,
    intervalDays: 30,
    leadDays: 7,
  });
// ย้อนวันเริ่มนับ: แผน 400 วัน · คันแรก 45 วัน (เกินกำหนด) · คันที่สอง 5 วัน (ตามแผน)
sql(
  `UPDATE maintenance_plan SET created_at = now() - interval '400 days' WHERE name = 'ตรวจเบรก (ตัวอย่าง)'`,
);
sql(`UPDATE vehicle SET created_at = now() - interval '45 days' WHERE plate = '70-4411'`);
sql(`UPDATE vehicle SET created_at = now() - interval '5 days' WHERE plate = '70-4412'`);

await W.goto('/plan');
await W.waitForTimeout(2500);
await W.getByRole('tab', { name: /^วันนี้/ }).click();
await W.waitForTimeout(1500);
const real = await W.screenshot();

const M = await (await b.newContext({ viewport: { width: 2900, height: 1560 } })).newPage();
await M.setContent(
  `<body style="margin:0;display:flex;gap:20px;background:#333;font:16px sans-serif;color:#fff"><div><div style="padding:8px">ต้นแบบ (TMS v4) กระดานวางแผน · วันนี้ — การ์ด "ซ่อม/ครบ PM · ขออนุมัติ"</div><img src="data:image/png;base64,${proto.toString('base64')}"></div><div><div style="padding:8px">ของจริง (apps/web /plan) · การ์ดขอบส้ม "ซ่อม/ครบ PM" (ไม่มีขออนุมัติ — docs/04 B2 เตือนไม่บล็อก)</div><img src="data:image/png;base64,${real.toString('base64')}"></div></body>`,
);
await M.screenshot({ path: `${out}cmp-alerts-plan-pm-1440.png` });
console.log('wrote design/compare/cmp-alerts-plan-pm-1440.png');
await b.close();
srv.close();
