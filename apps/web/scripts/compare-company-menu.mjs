// ภาพเทียบ "ต้นแบบ | ของจริง" เมนูบริษัทหัว sidebar (ต้นแบบ v4 `vCo()` + `COS` — P1-ST2-T07) ที่ 1440 px — เครื่อง dev เท่านั้น
// ต้องมี web dev + API dev + seed · ใช้: node scripts/compare-company-menu.mjs (web อื่น: WEB=http://localhost:6603 node …)
// ต้นแบบ: เปิดเมนูบริษัท + กดเลือกบริษัทที่สอง (toast) · ของจริง: ผู้ใช้ที่อยู่ทั้ง DEMO A และ DEMO B (สคริปต์สร้างให้ในฐาน dev)
import { chromium } from '@playwright/test';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = process.env.WEB ?? `http://localhost:${process.env.WEB_PORT ?? 4420}`;
const out = fileURLToPath(new URL('../../../design/compare/', import.meta.url));
const protoDir = fileURLToPath(new URL('../../../design/prototype/', import.meta.url));

// ---------- ผู้ใช้ 2 บริษัทในฐาน dev ----------
const env = Object.fromEntries(
  readFileSync(new URL('../../../.env', import.meta.url), 'utf8')
    .split('\n')
    .map((l) => /^([A-Z0-9_]+)=(.*)$/.exec(l.trim()))
    .filter(Boolean)
    .map((m) => [m[1], m[2]]),
);
const { PrismaClient } = createRequire(new URL('../../api/package.json', import.meta.url))(
  '@prisma/client',
);
const db = new PrismaClient({ datasources: { db: { url: env.PLATFORM_DATABASE_URL } } });
const EMAIL = 'multi-compare@demo-a.test';
const src = await db.appUser.findFirstOrThrow({ where: { email: 'viewer@demo-a.test' } });
for (const tenantId of [src.tenantId, '00000000-0000-4000-8000-00000000000b']) {
  const have = await db.appUser.findFirst({ where: { tenantId, email: EMAIL } });
  if (have) continue;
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
await db.$disconnect();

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
const shots = { menu: {}, toast: {} };

// ---------- ต้นแบบ ----------
const P = await (await b.newContext({ viewport: vp, locale: 'th-TH' })).newPage();
await P.goto(`http://localhost:${port}/TMS%20v4.dc.html`);
await P.waitForTimeout(3000);
await P.getByTitle('สลับบริษัท').first().click();
await P.waitForTimeout(500);
shots.menu.a = await P.screenshot();
await P.getByText('บจก. ศรีไทยโลจิสติกส์', { exact: true }).first().click();
await P.waitForTimeout(600);
shots.toast.a = await P.screenshot();

// ---------- ของจริง ----------
const W = await (await b.newContext({ viewport: vp, locale: 'th-TH', baseURL: WEB })).newPage();
const v = randomBytes(32).toString('base64url');
const challenge = createHash('sha256').update(v).digest('base64url');
const pick = await W.request.post('/v1/auth/login', {
  data: { email: EMAIL, password: 'demo-password-2569', codeChallenge: challenge },
});
const { tenants } = await pick.json();
const r1 = await W.request.post('/v1/auth/login', {
  data: {
    email: EMAIL,
    password: 'demo-password-2569',
    codeChallenge: challenge,
    tenantId: tenants.find((t) => t.name === 'ตัวอย่างขนส่ง (DEMO)').id,
  },
});
const { code } = await r1.json();
await W.request.post('/v1/oauth/token', {
  data: { grantType: 'authorization_code', code, codeVerifier: v },
});
await W.goto('/');
await W.waitForTimeout(2000);
await W.getByTitle('สลับบริษัท').click();
await W.waitForTimeout(500);
shots.menu.c = await W.screenshot();
await W.getByRole('menuitem', { name: /ตัวอย่างบี/ }).click();
await W.waitForTimeout(1500);
shots.toast.c = await W.screenshot();

for (const [tag, s] of Object.entries(shots)) {
  const M = await (await b.newContext({ viewport: { width: 2900, height: 960 } })).newPage();
  await M.setContent(
    `<body style="margin:0;display:flex;gap:20px;background:#333;font:16px sans-serif;color:#fff"><div><div style="padding:8px">ต้นแบบ (TMS v4)</div><img src="data:image/png;base64,${s.a.toString('base64')}"></div><div><div style="padding:8px">ของจริง (apps/web)</div><img src="data:image/png;base64,${s.c.toString('base64')}"></div></body>`,
  );
  await M.screenshot({ path: `${out}p1-st2-t07-company-${tag}-1440.png` });
  console.log(`wrote design/compare/p1-st2-t07-company-${tag}-1440.png`);
}
await b.close();
srv.close();
