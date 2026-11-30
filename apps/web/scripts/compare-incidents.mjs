// ภาพเทียบ "ต้นแบบ | ของจริง" ของหน้าอุบัติเหตุและเคลม (P2D-ST5-T02) ที่ 1440 px — เครื่อง dev เท่านั้น
// ต้นแบบ: เมนู รถ → อุบัติเหตุและเคลม (specAcc + kpisG('acc') + vPanel kind acc + openAcc)
// ต้องมี web dev + API dev ที่รันโค้ด P2D-ST5-T02 + seed · ใช้: WEB=http://localhost:4420 [DATABASE_URL=…] node scripts/compare-incidents.mjs
// ข้อมูลตัวอย่าง (สมมติ ตามต้นแบบ accs) — รถ PUT external DEMO-I0x ส่งซ้ำได้ · เคสสร้างเฉพาะรถที่ยังไม่มีเคส
// เคสจากแอปคนขับ: REST สร้างได้แค่ที่มา WEB → ถ้าตั้ง DATABASE_URL จะเปลี่ยนที่มาของเคสแรกเป็น DRIVER_APP ด้วย psql (เฉพาะภาพเทียบ)
import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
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
  await vis(P, 'อุบัติเหตุและเคลม').click();
  await P.waitForTimeout(1200);
};
await proto();
const a = { list: await P.screenshot() };
await P.locator('tbody tr').filter({ hasText: 'ACC-2611-0007' }).first().click();
await P.waitForTimeout(700);
a.drawer = await P.screenshot();
await proto();
await P.locator('tbody tr').filter({ hasText: 'ACC-2610-0004' }).first().click();
await P.waitForTimeout(700);
a.claim = await P.screenshot();
await proto();
await P.locator('button')
  .filter({ hasText: /^แจ้งอุบัติเหตุ$/ })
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
const dp = await login(await b.newContext({ baseURL: WEB }), 'dispatcher@demo-a.test', '05');
const ap = await login(await b.newContext({ baseURL: WEB }), 'approver@demo-a.test', '08');
const R = W.request;
const call = async (method, url, data, h = H, req = R) => {
  const r = await req[method](url, { headers: h, ...(data ? { data } : {}) });
  if (!r.ok()) throw new Error(`${method} ${url}: ${r.status()} ${await r.text()}`);
  return r.json();
};
const types = (await call('get', '/v1/vehicle-types?limit=50')).data;
const vt = (c) => types.find((x) => x.code === c).id;
// PNG 1×1 (รูปที่เกิดเหตุ)
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const upload = async () => {
  const d = await call('post', '/v1/documents', {
    kind: 'POD_PHOTO',
    mime: 'image/png',
    bytes: PNG.length,
    filename: 'scene.png',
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
const ago = (days, hm) => {
  const d = new Date(Date.now() - days * 86400_000);
  const [h, m] = hm.split(':').map(Number);
  d.setHours(h, m, 0, 0);
  return d.toISOString();
};
const iso = (days) => ago(days, '12:00').slice(0, 10);
// ตามรูปแบบ accs ของต้นแบบ (ทะเบียน/คนขับ/สถานที่/คู่กรณี สมมติ) — ลำดับสร้างจากเก่าไปใหม่
const ACCS = [
  {
    ext: 'DEMO-I03',
    plate: '81-3390',
    drv: ['สมศักดิ์ วงศ์ไทย', '0812000003'],
    days: 33,
    tm: '06:15',
    loc: 'มอเตอร์เวย์ M7 กม.58',
    type: 'OTHER',
    sev: 'MINOR',
    desc: 'หินกระเด็นกระจกหน้าร้าว ขณะวิ่งช่องขวา',
    claim: ['OWN_POLICY', 'วิริยะประกันภัย', '9800.00', '0.00'],
    until: 'approve',
    fault: 'UNKNOWN',
  },
  {
    ext: 'DEMO-I04',
    plate: '72-9155',
    drv: ['วิชัย แสงทอง', '0812000004'],
    days: 26,
    tm: '17:40',
    loc: 'ลานตู้แหลมฉบัง โซน C',
    type: 'COLLISION',
    sev: 'MODERATE',
    desc: 'ถอยชนเสาไฟในลานตู้ กันชนท้ายบุบ',
    wo: 'ท้ายรถบุบจากการถอยชนเสาไฟ',
    claim: ['OWN_POLICY', 'กรุงเทพประกันภัย', '22400.00', '5000.00'],
    until: 'pay',
    fault: 'US',
  },
  {
    ext: 'DEMO-I05',
    plate: '71-0457',
    drv: ['ธนากร มีชัย', '0812000005'],
    days: 18,
    tm: '09:05',
    loc: 'ถ.สุขุมวิท ศรีราชา',
    type: 'COLLISION',
    sev: 'MINOR',
    desc: 'รถจักรยานยนต์เฉี่ยวกระจกข้าง',
    party: { name: 'นางสาวกนกพร ศรีสุข', phone: '081-555-7110', insurer: 'ทิพยประกันภัย' },
    claim: ['THIRD_PARTY', 'ทิพยประกันภัย', '4600.00', null],
    until: 'close',
    fault: 'THIRD_PARTY',
  },
  {
    ext: 'DEMO-I06',
    plate: '70-6612',
    drv: ['ประเสริฐ บุญมา', '0812000006'],
    days: 4,
    tm: '11:30',
    loc: 'หน้าคลังลาดกระบัง',
    type: 'COLLISION',
    sev: 'MINOR',
    desc: 'รถกระบะชนท้ายขณะจอดรอเข้าคลัง',
    party: {
      name: 'นายสมบัติ ทองคำ',
      phone: '081-550-7110',
      plate: '3ฒก 2210',
      insurer: 'เมืองไทยประกันภัย',
    },
    claim: ['THIRD_PARTY', 'เมืองไทยประกันภัย', '18200.00', null],
    until: 'file',
  },
  {
    ext: 'DEMO-I07',
    plate: '72-8803',
    drv: ['กิตติ ทองคำ', '0812000007'],
    days: 1,
    tm: '14:20',
    loc: 'ถ.บางนา-ตราด กม.42 ขาออก',
    type: 'COLLISION',
    sev: 'MODERATE',
    desc: 'เฉี่ยวท้ายรถเก๋ง ทะเบียน 6กข 4410 กทม. ไม่มีผู้บาดเจ็บ',
    party: {
      name: 'นางสาวกนกพร ศรีสุข',
      phone: '081-555-7111',
      plate: '6กข 4410 กทม.',
      insurer: 'ไทยวิวัฒน์',
    },
    police: ['2611/0457', 'บก.ทล.'],
    fault: 'US',
    app: true,
  },
];
let appCase = null;
for (const c of ACCS) {
  const v = await call('put', `/v1/vehicles/external/${c.ext}`, {
    plate: c.plate,
    plateProvince: 'TH-10',
    vehicleTypeId: vt('10W'),
    ownership: 'OWN',
  });
  if ((await call('get', `/v1/incidents?vehicleId=${v.id}`)).data.length) continue;
  const drv = await driver(...c.drv);
  let woId = null;
  if (c.wo) {
    const w = await call(
      'post',
      '/v1/work-orders',
      { vehicleId: v.id, workType: 'ACCIDENT', symptom: c.wo, workshopType: 'INTERNAL' },
      dp.H,
      dp.page.request,
    );
    await call(
      'post',
      `/v1/work-orders/${w.id}/approve`,
      { reason: 'ตรวจแล้วตรงกับความเสียหาย' },
      ap.H,
      ap.page.request,
    );
    await call('post', `/v1/work-orders/${w.id}/start`, {});
    woId = w.id;
  }
  const i = await call('post', '/v1/incidents', {
    vehicleId: v.id,
    driverId: drv,
    occurredAt: ago(c.days, c.tm),
    locationText: c.loc,
    incidentType: c.type,
    severity: c.sev,
    description: c.desc,
    photoDocumentIds: [await upload(), await upload()],
    ...(c.party ? { thirdParty: c.party } : {}),
    ...(c.police ? { policeReportNo: c.police[0], policeStation: c.police[1] } : {}),
    ...(woId ? { workOrderId: woId } : {}),
  });
  if (c.app) appCase = i.id;
  if (c.claim) {
    const [claimType, insurer, amt, ded] = c.claim;
    await call('post', `/v1/incidents/${i.id}/file-claim`, {
      claimType,
      insurer,
      ...(claimType === 'OWN_POLICY' ? { policyNo: `POL-26${10431 + c.days * 97}` } : {}),
      claimNo: c.until === 'file' ? null : `CL-26-${79000 + c.days * 31}`,
      filedOn: iso(c.days - 1),
      claimAmount: amt,
      ...(ded ? { deductibleAmount: ded } : {}),
      documentIds: [await upload()],
    });
    const appr = (Number(amt) - Number(ded ?? 0)).toFixed(2);
    if (c.until !== 'file')
      await call('post', `/v1/incidents/${i.id}/claim-approve`, {
        approvedAmount: appr,
        claimNo: `CL-26-${79000 + c.days * 31}`,
      });
    if (c.until === 'pay' || c.until === 'close')
      await call('post', `/v1/incidents/${i.id}/claim-pay`, {
        paidAmount: appr,
        paidOn: iso(c.days - 12),
      });
  }
  if (c.fault)
    await call('post', `/v1/incidents/${i.id}/${c.until === 'close' ? 'close' : 'summarize'}`, {
      atFault: c.fault,
      ...(c.until === 'close' ? {} : {}),
    });
}
if (appCase && process.env.DATABASE_URL)
  execFileSync('psql', [
    process.env.DATABASE_URL.replace(/\?.*$/, ''),
    '-c',
    `UPDATE incident SET source = 'DRIVER_APP' WHERE id = '${appCase.replace(/^inc_/, '').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')}'`,
  ]);

await W.goto('/');
await W.evaluate(() => sessionStorage.clear());
const real = async () => {
  await W.goto('/fleet/incidents');
  await W.locator('tbody tr').filter({ hasText: 'ACC-' }).first().waitFor({ timeout: 60_000 });
  await W.locator('.tms-kpi__value').filter({ hasText: /\d/ }).first().waitFor({ timeout: 60_000 });
  await W.waitForLoadState('networkidle');
};
await real();
const c = { list: await W.screenshot() };
const open = async (text) => {
  await W.locator('tbody tr').filter({ hasText: text }).first().click();
  await W.locator('.tms-drawer').getByText('ขั้นตอนเคส').waitFor({ timeout: 60_000 });
  await W.waitForLoadState('networkidle');
};
await open('72-8803');
c.drawer = await W.screenshot();
await real();
await open('72-9155');
c.claim = await W.screenshot();
await real();
await W.locator('button')
  .filter({ hasText: /^แจ้งอุบัติเหตุ$/ })
  .first()
  .click();
await W.getByRole('dialog').filter({ hasText: 'ก. เหตุการณ์' }).waitFor({ timeout: 60_000 });
await W.waitForLoadState('networkidle');
c.form = await W.screenshot();

const pair = async (tag, left, right) => {
  const M = await (await b.newContext({ viewport: { width: 2900, height: 960 } })).newPage();
  await M.setContent(
    `<body style="margin:0;display:flex;gap:20px;background:#333;font:16px sans-serif;color:#fff"><div><div style="padding:8px">ต้นแบบ (TMS v4)</div><img src="data:image/png;base64,${left.toString('base64')}"></div><div><div style="padding:8px">ของจริง (apps/web)</div><img src="data:image/png;base64,${right.toString('base64')}"></div></body>`,
  );
  await M.screenshot({ path: `${out}cmp-p2d-st5-t02-incidents-${tag}-1440.png` });
  console.log(`wrote design/compare/cmp-p2d-st5-t02-incidents-${tag}-1440.png`);
};
await pair('list', a.list, c.list);
await pair('drawer', a.drawer, c.drawer);
await pair('claim', a.claim, c.claim);
await pair('form', a.form, c.form);
await b.close();
srv.close();
