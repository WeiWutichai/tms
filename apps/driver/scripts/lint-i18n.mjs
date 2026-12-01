// P2D-ST1-T01 lint ข้อความแอปคนขับ (กติกาเดียวกับ apps/web/scripts/lint-i18n.mjs ข้อ 1–2):
//   (1) ทุก key ที่ใช้ใน t('...') ต้องมีใน src/i18n/th.ts
//   (2) ห้ามมีข้อความไทย hard-code ในไฟล์ .ts/.tsx นอก src/i18n (รวม App.tsx, index.ts) — ไฟล์ .test.* ไม่ตรวจ
// ข้อ 3–7 ของเว็บ (template key, error code ของ API) เพิ่มเมื่อแอปเริ่มแสดง error จาก API
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { selfTest, stripComments } from '../../../scripts/i18n/strip-comments.mjs';

const app = new URL('..', import.meta.url).pathname;
const thSrc = readFileSync(join(app, 'src/i18n/th.ts'), 'utf8');
const keys = new Set([...thSrc.matchAll(/^\s+'([^']+)':/gm)].map((m) => m[1]));
const files = ['App.tsx', 'index.ts'].map((f) => join(app, f)).filter((p) => existsSync(p));
(function walk(d) {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) {
      if (!p.endsWith('/i18n')) walk(p);
    } else if (/\.(tsx?|mjs)$/.test(p) && !/\.test\.tsx?$/.test(p)) files.push(p);
  }
})(join(app, 'src'));

const errors = [...selfTest()]; // fixture ของตัวตัดคอมเมนต์ (ข้อความไทยหลัง // ในสตริงต้องถูกจับ)
const THAI = /[฀-๿]/;
for (const f of files) {
  const src = readFileSync(f, 'utf8');
  const at = relative(app, f);
  for (const m of src.matchAll(/\bt\(\s*'([^']+)'/g))
    if (!keys.has(m[1])) errors.push(`${at}: key '${m[1]}' ไม่มีใน src/i18n/th.ts`);
  // ตัดคอมเมนต์แบบรู้จักสตริง (scripts/i18n/strip-comments.mjs) — ข้อความไทยหลัง // ในสตริงยังถูกจับ
  stripComments(src)
    .split('\n')
    .forEach((code, i) => {
      if (THAI.test(code))
        errors.push(`${at}:${i + 1}: ข้อความไทย hard-code — ย้ายไป src/i18n/th.ts`);
    });
}
if (keys.size < 1) errors.push('อ่าน key จาก src/i18n/th.ts ไม่ได้ — รูปแบบไฟล์เปลี่ยน?');

if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log(`lint-i18n (driver): ${files.length} files, ${keys.size} keys OK`);
