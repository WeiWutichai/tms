// ภาพเทียบ "ต้นแบบ | ของจริง" ที่ 1440 px ของงาน follow-up 5 ธ.ค. 2569 (lane vprof) — เครื่อง dev เท่านั้น
// 1) โปรไฟล์รถ → แท็บซ่อมบำรุง (ต้นแบบ vFProf pr.is.pm)
// 2) ตั้งค่า → คะแนนการขับขี่ (ต้นแบบไม่มีหัวข้อนี้ — เทียบกับหัวข้อ "ความปลอดภัย" ของต้นแบบที่ใช้โครงเดียวกัน)
// 3) คะแนนการขับขี่ + กล่อง "ไม่ทราบคนขับ" (FLT-241 — ต้นแบบไม่มี)
// ข้อมูลตัวอย่าง (สมมติ): `SEED_DB=postgresql://tms:tms@localhost:54329/tms_x node scripts/compare-vprof.mjs --seed`
// ใช้: WEB=http://localhost:4420 node scripts/compare-vprof.mjs
import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const TENANT = '00000000-0000-4000-8000-00000000000a';
const VEH = '00000000-0000-4000-8000-0000000f7001';
const hex = (u) => u.replace(/-/g, '');

if (process.argv.includes('--seed')) {
  const url = process.env.SEED_DB;
  if (!url) throw new Error('ตั้ง SEED_DB (owner URL ของฐาน dev)');
  const month = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 7);
  const sql = [`SET app.tenant_id = '${TENANT}';`];
  for (const f of ['fleet', 'fleetx'])
    sql.push(
      `INSERT INTO tenant_entitlement_override (id, tenant_id, feature_key, mode, reason)
       SELECT gen_random_uuid(), '${TENANT}', '${f}', 'grant', 'ภาพเทียบ vprof'
       WHERE NOT EXISTS (SELECT 1 FROM tenant_entitlement_override WHERE tenant_id = '${TENANT}' AND feature_key = '${f}');`,
    );
  sql.push(
    `INSERT INTO vehicle (id, tenant_id, plate, plate_province, vehicle_type_id, ownership, plate_key, plate_norm,
                          brand, model, year, odometer_km, created_at)
     SELECT '${VEH}', '${TENANT}', '70-1234', 'TH-10', id, 'OWN', '701234|TH-10', '701234', 'ISUZU', 'FTR 240', 2021,
            119000, now() - interval '200 days'
       FROM vehicle_type WHERE tenant_id = '${TENANT}' AND code = '10W' ON CONFLICT DO NOTHING;`,
    `INSERT INTO vehicle_odometer_reading (id, tenant_id, vehicle_id, reading_km, read_at, source) VALUES
       (gen_random_uuid(), '${TENANT}', '${VEH}', 100000, now() - interval '200 days', 'MANUAL'),
       (gen_random_uuid(), '${TENANT}', '${VEH}', 112000, now() - interval '20 days', 'MANUAL'),
       (gen_random_uuid(), '${TENANT}', '${VEH}', 119000, now() - interval '1 day', 'MANUAL');`,
  );
  const plans = [
    ['เปลี่ยนน้ำมันเครื่อง + ไส้กรอง', 20000, 180, 0],
    ['ตรวจเบรกและผ้าเบรก', 40000, null, 1],
    ['ตรวจสภาพ 6 เดือน', null, 180, 2],
    ['เปลี่ยนไส้กรองอากาศ', 30000, 365, 3],
  ];
  for (const [name, km, days, i] of plans)
    sql.push(
      `INSERT INTO maintenance_plan (id, tenant_id, name, vehicle_type_id, interval_km, interval_days, lead_km, lead_days, sort_order, created_at)
       SELECT '00000000-0000-4000-8000-0000000f710${i}', '${TENANT}', '${name}', id, ${km ?? 'NULL'}, ${days ?? 'NULL'}, 1000, 14, ${i},
              now() - interval '200 days'
         FROM vehicle_type WHERE tenant_id = '${TENANT}' AND code = '10W' ON CONFLICT DO NOTHING;`,
    );
  const wos = [
    [
      'WO-6911-0007',
      'CLOSED',
      'BREAKDOWN',
      'MANUAL',
      'เปลี่ยนผ้าเบรกหน้า ล้อหน้าซ้ายมีเสียง',
      34,
      '4820.00',
    ],
    [
      'WO-6910-0012',
      'CLOSED',
      'PM',
      'PM',
      'เปลี่ยนน้ำมันเครื่อง + ไส้กรอง (รอบ 100,000 กม.)',
      70,
      '3650.00',
    ],
    ['WO-6912-0003', 'REPORTED', 'BREAKDOWN', 'MANUAL', 'แอร์ไม่เย็น มีลมออกแต่ไม่เย็น', 1, null],
  ];
  wos.forEach(([no, st, type, origin, sym, ago, amt], i) => {
    const closed = st === 'CLOSED';
    sql.push(
      `INSERT INTO work_order (id, tenant_id, wo_no, vehicle_id, origin, work_type, reported_at, symptom, status,
                               estimated_amount, total_amount, actual_in_at, actual_out_at, approved_at, approval_note, closed_at)
       VALUES ('00000000-0000-4000-8000-0000000f720${i}', '${TENANT}', '${no}', '${VEH}', '${origin}', '${type}',
               now() - interval '${ago} days', '${sym}', '${st}', ${amt ? `'${amt}'` : 'NULL'}, ${closed ? `'${amt}'` : 'NULL'},
               ${closed ? `now() - interval '${ago - 1} days'` : 'NULL'}, ${closed ? `now() - interval '${ago - 2} days'` : 'NULL'},
               ${closed ? `now() - interval '${ago} days'` : 'NULL'}, ${closed ? `'ตามใบเสนอราคาอู่'` : 'NULL'},
               ${closed ? `now() - interval '${ago - 2} days'` : 'NULL'})
       ON CONFLICT DO NOTHING;`,
    );
  });
  // คะแนนการขับ (snapshot) ของเดือนนี้ + กลุ่มไม่ทราบคนขับ
  const DR = [
    ['สมชาย ใจดี', 1240, 3, 0, 99],
    ['วิชัย แสงทอง', 980, 0, 0, 100],
    ['ประเสริฐ บุญมา', 860, 7, 2, 76],
    ['อนุชา ศรีสุข', 410, 12, 3, 55],
  ];
  DR.forEach(([name, km, sp, ov, sc], i) => {
    const drv = `00000000-0000-4000-8000-0000000f730${i}`;
    sql.push(
      `INSERT INTO driver (id, tenant_id, code, name, phone, phone_norm, employment_type) VALUES
       ('${drv}', '${TENANT}', 'DRV-V${i}', '${name}', '08160000${i}0', '08160000${i}0', 'EMPLOYEE_SALARIED') ON CONFLICT DO NOTHING;`,
      `INSERT INTO driving_score_monthly (id, tenant_id, driver_id, month, km, driving_minutes, driving_days, daily_exceeded,
                                         speeding_events, continuous_events, trips, points, score, params, computed_at)
       VALUES (gen_random_uuid(), '${TENANT}', '${drv}', '${month}-01', ${km}, ${Math.round(km / 55) * 60}, 4, 0, ${sp}, ${ov},
               ${2 + i}, ${km * 2}, ${sc}, '{}', now()) ON CONFLICT DO NOTHING;`,
    );
  });
  sql.push(
    `INSERT INTO driving_score_monthly (id, tenant_id, driver_id, month, km, driving_minutes, driving_days, daily_exceeded,
                                       speeding_events, continuous_events, trips, points, score, params, computed_at)
     VALUES (gen_random_uuid(), '${TENANT}', NULL, '${month}-01', 312.4, 390, 2, 0, 1, 0, 2, 600, NULL, '{}', now())
     ON CONFLICT DO NOTHING;`,
  );
  execFileSync('psql', [url, '-v', 'ON_ERROR_STOP=1', '-q', '-c', sql.join('\n')], {
    stdio: 'inherit',
  });
  console.log('seed เสร็จ');
  process.exit(0);
}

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
await P.locator('select')
  .filter({ has: P.locator('option', { hasText: 'องค์กร' }) })
  .first()
  .selectOption({ label: 'องค์กร' });
await P.waitForTimeout(500);
const a = {};
await vis(P, 'ทะเบียนรถ').click();
await P.waitForTimeout(1200);
await P.locator('tbody tr').first().click();
await P.waitForTimeout(1000);
await vis(P, 'ซ่อมบำรุง').click();
await P.waitForTimeout(800);
a.pm = await P.screenshot();
await vis(P, 'ตั้งค่า').click();
await P.waitForTimeout(600);
await vis(P, 'ตั้งค่าระบบ').click();
await P.waitForTimeout(1000);
await vis(P, 'ความปลอดภัย').click();
await P.waitForTimeout(800);
a.set = await P.screenshot();
await vis(P, 'คะแนนการขับขี่').click();
await P.waitForTimeout(1200);
a.ds = await P.screenshot({ fullPage: true });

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
const { code } = await (
  await W.request.post('/v1/auth/login', {
    data: {
      email: 'owner@demo-a.test',
      password: 'demo-password-2569',
      codeChallenge: createHash('sha256').update(v).digest('base64url'),
    },
  })
).json();
await W.request.post('/v1/oauth/token', {
  data: { grantType: 'authorization_code', code, codeVerifier: v },
});
await W.goto('/');
await W.evaluate(() => sessionStorage.clear());
const c = {};
await W.goto(`/fleet/vehicles/veh_${hex(VEH)}?tab=pm`);
await W.getByTestId('vprof-pm').first().waitFor({ timeout: 90_000 });
await W.getByTestId('vprof-wo').first().waitFor({ timeout: 90_000 });
await W.waitForLoadState('networkidle');
c.pm = await W.screenshot();
await W.goto('/settings?sec=dscore');
await W.getByText('เกณฑ์เหตุการณ์').waitFor({ timeout: 90_000 });
await W.waitForLoadState('networkidle');
c.set = await W.screenshot();
await W.goto('/fleet/driving-score');
await W.getByTestId('dscore-unknown').waitFor({ timeout: 90_000 });
await W.waitForLoadState('networkidle');
c.ds = await W.screenshot({ fullPage: true });

const pair = async (tag, left, right) => {
  const M = await (await b.newContext({ viewport: { width: 2900, height: 960 } })).newPage();
  await M.setContent(
    `<body style="margin:0;display:flex;gap:20px;align-items:flex-start;background:#333;font:16px sans-serif;color:#fff"><div><div style="padding:8px">ต้นแบบ (TMS v4)</div><img src="data:image/png;base64,${left.toString('base64')}"></div><div><div style="padding:8px">ของจริง (apps/web)</div><img src="data:image/png;base64,${right.toString('base64')}"></div></body>`,
  );
  await M.screenshot({ path: `${out}cmp-vprof-${tag}-1440.png`, fullPage: true });
  console.log(`wrote design/compare/cmp-vprof-${tag}-1440.png`);
};
await pair('pm-tab', a.pm, c.pm);
await pair('settings-dscore', a.set, c.set);
await pair('dscore-unknown', a.ds, c.ds);
await b.close();
srv.close();
