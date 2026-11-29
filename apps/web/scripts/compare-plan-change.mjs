// ภาพเทียบ "ต้นแบบ | ของจริง" dialog เปลี่ยนแพ็กเกจ / ยกเลิกแพ็กเกจ (P1-ST3-T05) ที่ 1440 px — เครื่อง dev เท่านั้น
// ภาพของจริงมาจาก E2E `e2e/plan-change.spec.ts` (apps/web/test-results/p1-st3-t05-*-actual-1440.png)
// สคริปต์นี้ถ่ายต้นแบบ (TMS v4 → ตั้งค่า → แพ็กเกจและการเรียกเก็บเงิน → เปลี่ยนแพ็กเกจ / ยกเลิกเมื่อครบรอบ) แล้วต่อเป็นภาพคู่ใน design/compare
// ใช้: node scripts/compare-plan-change.mjs
import { chromium } from '@playwright/test';
import { createReadStream, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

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
const P = await (await b.newContext({ viewport: vp, locale: 'th-TH' })).newPage();
await P.goto(`http://localhost:${port}/TMS%20v4.dc.html`);
await P.waitForTimeout(3000);
const click = async (name) => {
  await P.getByText(name, { exact: true }).filter({ visible: true }).first().click();
  await P.waitForTimeout(900);
};
await click('ตั้งค่า');
await click('แพ็กเกจและการเรียกเก็บเงิน');
await click('เปลี่ยนแพ็กเกจ');
// เลือกแพ็กเกจที่สูงกว่า (การ์ดที่ 2) ให้กล่องยอดตามสัดส่วนแสดง
await P.getByText('มาตรฐาน', { exact: true }).filter({ visible: true }).last().click();
await P.waitForTimeout(600);
writeFileSync(`${out}p1-st3-t05-plan-proto-1440.png`, await P.screenshot());
await click('ปิด');
await click('ยกเลิกเมื่อครบรอบ');
await click('ราคาสูงเกินไป');
writeFileSync(`${out}p1-st3-t05-cancel-proto-1440.png`, await P.screenshot());

for (const name of ['plan', 'cancel']) {
  const a = `${out}p1-st3-t05-${name}-proto-1440.png`;
  const src = fileURLToPath(
    new URL(`../test-results/p1-st3-t05-${name}-actual-1440.png`, import.meta.url),
  );
  if (!existsSync(src)) continue;
  const c = `${out}p1-st3-t05-${name}-actual-1440.png`;
  writeFileSync(c, readFileSync(src));
  const img = (f) => `data:image/png;base64,${readFileSync(f).toString('base64')}`;
  const page = await (await b.newContext({ viewport: { width: 2900, height: 900 } })).newPage();
  await page.setContent(
    `<body style="margin:0;display:flex;gap:20px;background:#fff;align-items:flex-start">
       <img src="${img(a)}" style="width:1440px"><img src="${img(c)}" style="width:1440px"></body>`,
  );
  await page.waitForTimeout(300);
  writeFileSync(`${out}p1-st3-t05-${name}-1440.png`, await page.screenshot({ fullPage: true }));
}
await b.close();
srv.close();
