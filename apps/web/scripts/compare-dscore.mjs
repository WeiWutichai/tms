// ภาพเทียบ "ต้นแบบ | ของจริง" ของหน้าคะแนนการขับขี่ (P2-FLEET-DSCORE) ที่ 1440 px — เครื่อง dev เท่านั้น
// ต้นแบบ: เมนู รถ → คะแนนการขับขี่ (specDs + kpisG('dscore') + vPanelG kind dscore) + แท็บคะแนนใน drawer คนขับ
// ต้องมี web dev + API dev ที่รันโค้ด P2-FLEET-DSCORE + seed และบริษัทเดโม A ต้องเปิดฟีเจอร์ fleetx (Growth = add-on)
// ข้อมูลตัวอย่าง (สมมติ — ชื่อคนขับตามต้นแบบ DR): `SEED_DB=postgresql://tms:tms@localhost:54329/tms_x node scripts/compare-dscore.mjs --seed`
//   สร้างคนขับ 10 คน + รถ + เที่ยว (ต.ค.–ธ.ค.) + จุด GPS แหล่ง driver_app ด้วย psql (ครั้งแรกเท่านั้น) → รัน worker
//   (`pnpm --filter @tms/api dev:worker` สักครู่ — job driving-score.daily คำนวณจากจุดจริง) แล้วรันสคริปต์นี้ซ้ำโดยไม่มี --seed
// ใช้: WEB=http://localhost:4420 MONTH=2026-11 node scripts/compare-dscore.mjs
import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const TENANT = '00000000-0000-4000-8000-00000000000a';
const DR = [
  'สมชาย ใจดี',
  'วิชัย แสงทอง',
  'ประเสริฐ บุญมา',
  'สุรชัย พรหมมา',
  'อนุชา ศรีสุข',
  'ธนากร มีชัย',
  'กิตติ ทองคำ',
  'สมศักดิ์ วงศ์ไทย',
  'ณัฐพล รุ่งเรือง',
  'บุญเลิศ คงดี',
];
/** ต่อเดือน: ครั้งขับเร็ว / ครั้งขับต่อเนื่องเกิน (ใกล้เคียงต้นแบบ sp/over4) */
const SP = [3, 0, 7, 1, 12, 2, 5, 0, 9, 4];
const OV = [0, 0, 2, 0, 3, 0, 1, 0, 1, 0];

if (process.argv.includes('--seed')) {
  const url = process.env.SEED_DB;
  if (!url) throw new Error('ตั้ง SEED_DB (owner URL ของฐาน dev)');
  const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const sql = [`SET app.tenant_id = '${TENANT}';`];
  sql.push(
    `INSERT INTO tenant_entitlement_override (id, tenant_id, feature_key, mode, reason)
     SELECT gen_random_uuid(), '${TENANT}', 'fleetx', 'grant', 'ภาพเทียบหน้าคะแนนการขับขี่'
     WHERE NOT EXISTS (SELECT 1 FROM tenant_entitlement_override WHERE tenant_id = '${TENANT}' AND feature_key = 'fleetx');`,
  );
  const months = [
    ['2026-10', [2, 5, 8, 11, 14, 17, 20, 23, 26]],
    ['2026-11', [2, 5, 8, 11, 14, 17, 20, 23, 26]],
    ['2026-12', [1, 3]],
  ];
  DR.forEach((name, i) => {
    const n = String(i + 1).padStart(2, '0');
    const drv = `00000000-0000-4000-8000-0000000d50${n}`;
    const veh = `00000000-0000-4000-8000-0000000e50${n}`;
    const plate = `7${i % 10}-${5100 + i}`;
    sql.push(
      `INSERT INTO driver (id, tenant_id, code, name, phone, phone_norm, employment_type) VALUES
       ('${drv}', '${TENANT}', 'DRV-D${n}', ${q(name)}, '08150000${n}', '08150000${n}', 'EMPLOYEE_SALARIED') ON CONFLICT DO NOTHING;`,
      `INSERT INTO vehicle (id, tenant_id, plate, plate_province, vehicle_type_id, ownership, plate_key, plate_norm)
       SELECT '${veh}', '${TENANT}', '${plate}', 'TH-10', id, 'OWN', '${plate.replace('-', '')}|TH-10', '${plate.replace('-', '')}'
         FROM vehicle_type WHERE tenant_id = '${TENANT}' AND code = '10W' ON CONFLICT DO NOTHING;`,
    );
    for (const [mi, [month, days]] of months.entries()) {
      // เดือนก่อน ๆ คะแนนต่างเล็กน้อย (ต้นแบบ prev = sc + [2, -1, 4, …])
      const sp = mi === 0 ? Math.max(0, SP[i] + ((i % 3) - 1)) : SP[i];
      const ov = OV[i];
      const share = days.length;
      days.forEach((day, k) => {
        const trip = `00000000-0000-4000-8000-${String(mi).padStart(2, '0')}${n}${String(k).padStart(2, '0')}0000d5`;
        const start = `${month}-${String(day).padStart(2, '0')}T06:00:00+07:00`;
        const base = 62 + ((i + k) % 5) * 2;
        const cont = month !== '2026-12' && k < ov; // เที่ยวที่ขับรวด 4 ชม. 20 นาที
        const dur = cont ? 260 : 290;
        // ขับเร็วเกิน: กระจายจำนวนครั้งของเดือนลงเที่ยว (ช่วงละ 3 นาที ความเร็ว 92)
        const fast = Array.from({ length: sp }, (_, x) => x).filter((x) => x % share === k);
        const fastAt = fast.map((x, j) => 30 + j * 40);
        const isFast = fastAt.length
          ? `(${fastAt.map((m) => `g BETWEEN ${m} AND ${m + 3}`).join(' OR ')})`
          : 'false';
        sql.push(
          `INSERT INTO trip (id, tenant_id, trip_no, trip_date, status, vehicle_id, vehicle_plate_snapshot, vehicle_type_id,
                             driver_id, driver_name_snapshot, dispatched_at, completed_at)
           SELECT '${trip}', '${TENANT}', 'TRP-DS-${month.slice(2).replace('-', '')}-${n}${k}', '${month}-${String(day).padStart(2, '0')}',
                  'COMPLETED', '${veh}', '${plate}', vehicle_type_id, '${drv}', ${q(name)},
                  timestamptz '${start}' - interval '5 minutes', timestamptz '${start}' + interval '10 hours'
             FROM vehicle WHERE id = '${veh}' ON CONFLICT DO NOTHING;`,
          // ไม่ขับต่อเนื่องเกิน: ขับ 150 นาที พัก 40 นาที แล้วขับต่อ · ขับต่อเนื่องเกิน: ขับรวด
          `INSERT INTO vehicle_position (tenant_id, vehicle_id, trip_id, source, lat, lng, speed_kmh, accuracy_m, occurred_at)
           SELECT '${TENANT}', '${veh}', '${trip}', 'driver_app',
                  13.6 + (LEAST(g, 150) + GREATEST(0, g - ${cont ? 9999 : 190})${cont ? ' + GREATEST(0, g - 150)' : ''}) * ${base} / 60.0 / 111.19,
                  100.55, CASE WHEN ${cont ? 'false' : 'g > 150 AND g <= 190'} THEN 0 WHEN ${isFast} THEN 92 ELSE ${base} END, 12,
                  timestamptz '${start}' + g * interval '1 minute'
             FROM generate_series(0, ${dur}) g
           ON CONFLICT DO NOTHING;`,
        );
      });
    }
  });
  execFileSync('psql', [url, '-v', 'ON_ERROR_STOP=1', '-q', '-c', sql.join('\n')], {
    stdio: 'inherit',
  });
  console.log(
    'seed เสร็จ — รัน worker ให้คำนวณ (job driving-score.daily) แล้วรันสคริปต์นี้อีกครั้ง',
  );
  process.exit(0);
}

const WEB = process.env.WEB ?? `http://localhost:${process.env.WEB_PORT ?? 4420}`;
const MONTH = process.env.MONTH ?? '2026-11';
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
  await P.locator('select')
    .filter({ has: P.locator('option', { hasText: 'องค์กร' }) })
    .first()
    .selectOption({ label: 'องค์กร' });
  await P.waitForTimeout(500);
  await vis(P, 'คะแนนการขับขี่').click();
  await P.waitForTimeout(1200);
};
await proto();
const a = { list: await P.screenshot() };
await P.locator('tbody tr').filter({ hasText: 'อนุชา ศรีสุข' }).first().click();
await P.waitForTimeout(700);
a.drawer = await P.screenshot();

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
  await page.request.post('/v1/oauth/token', {
    data: { grantType: 'authorization_code', code, codeVerifier: v },
  });
  return page;
};
const ctx = await b.newContext({ viewport: vp, locale: 'th-TH', baseURL: WEB });
const W = await login(ctx, 'owner@demo-a.test', '01');
await W.goto('/');
await W.evaluate(() => sessionStorage.clear());
const real = async () => {
  await W.goto(`/fleet/driving-score?month=${MONTH}`);
  await W.locator('tbody tr').first().waitFor({ timeout: 60_000 });
  await W.locator('.tms-kpi__value').filter({ hasText: /\d/ }).first().waitFor({ timeout: 60_000 });
  await W.waitForLoadState('networkidle');
};
await real();
const c = { list: await W.screenshot() };
await W.locator('tbody tr').filter({ hasText: 'อนุชา ศรีสุข' }).first().click();
await W.locator('.tms-drawer').getByText('เที่ยว / ระยะทาง').waitFor({ timeout: 60_000 });
await W.waitForLoadState('networkidle');
c.drawer = await W.screenshot();

const pair = async (tag, left, right) => {
  const M = await (await b.newContext({ viewport: { width: 2900, height: 960 } })).newPage();
  await M.setContent(
    `<body style="margin:0;display:flex;gap:20px;background:#333;font:16px sans-serif;color:#fff"><div><div style="padding:8px">ต้นแบบ (TMS v4)</div><img src="data:image/png;base64,${left.toString('base64')}"></div><div><div style="padding:8px">ของจริง (apps/web)</div><img src="data:image/png;base64,${right.toString('base64')}"></div></body>`,
  );
  await M.screenshot({ path: `${out}cmp-dscore-${tag}-1440.png` });
  console.log(`wrote design/compare/cmp-dscore-${tag}-1440.png`);
};
await pair('list', a.list, c.list);
await pair('drawer', a.drawer, c.drawer);
await b.close();
srv.close();
