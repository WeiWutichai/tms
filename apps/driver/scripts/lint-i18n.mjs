// P2D-ST1-T01 lint ข้อความแอปคนขับ (กติกาเดียวกับ apps/web/scripts/lint-i18n.mjs ข้อ 1–2):
//   (1) ทุก key ที่ใช้ใน t('...') ต้องมีใน src/i18n/th.ts หรือ problem.gen.ts (problem.* ของเว็บ)
//   (2) ห้ามมีข้อความไทย hard-code ในไฟล์ .ts/.tsx นอก src/i18n (รวม App.tsx, index.ts) — ไฟล์ .test.* ไม่ตรวจ
// P2D-ST1-T02 lint token: (3) ห้ามสีตรง ๆ (#hex / rgb() / rgba()) และ (4) ห้าม fontSize/fontFamily เป็นค่าตรง นอก src/theme
//   — สีและตัวอักษรต้องมาจาก token ที่คัดจากต้นแบบ (src/theme/tokens.ts — tokens.test.ts ตรวจว่าทุกค่ามีในต้นแบบ)
//   (3b) review T02: ห้าม lineHeight/fontWeight เป็นค่าตรง และห้ามตัวเลข ≥ 3 ในขนาด/ระยะ (width/height/padding/margin/gap/
//        top…/borderRadius/borderWidth/hitSlop) หรือขนาดไอคอน `s={n}` — ใช้ size/space/radius/iconSize (0/1/2 = เส้น/ศูนย์ ยอมได้)
// P2D-ST1-T03 (5) problem.gen.ts / en.ts / zh.ts ต้องตรงกับที่ scripts/build-i18n.mjs สร้าง (เว็บเพิ่ม problem.* แล้วแอปต้องตาม)
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { selfTest, stripComments } from '../../../scripts/i18n/strip-comments.mjs';

const app = new URL('..', import.meta.url).pathname;
const thSrc = readFileSync(join(app, 'src/i18n/th.ts'), 'utf8');
const keys = new Set([...thSrc.matchAll(/^\s+'([^']+)':/gm)].map((m) => m[1]));
const appKeys = keys.size;
const problemSrc = readFileSync(join(app, 'src/i18n/problem.gen.ts'), 'utf8').split(
  'export type',
)[0];
for (const m of problemSrc.matchAll(/^\s+'(problem\.[^']+)':/gm)) keys.add(m[1]);
const files = ['App.tsx', 'index.ts'].map((f) => join(app, f)).filter((p) => existsSync(p));
// test (src/i18n/lint.test.ts) ส่งไฟล์ตัวอย่างเพิ่มเพื่อพิสูจน์ว่า lint จับได้จริง
if (process.env.LINT_I18N_EXTRA) files.push(...process.env.LINT_I18N_EXTRA.split(','));
(function walk(d) {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) {
      if (!p.endsWith('/i18n')) walk(p);
    } else if (/\.(tsx?|jsx?|mjs)$/.test(p) && !/\.test\.[jt]sx?$/.test(p)) files.push(p);
  }
})(join(app, 'src'));

const errors = [...selfTest()]; // fixture ของตัวตัดคอมเมนต์ (ข้อความไทยหลัง // ในสตริงต้องถูกจับ)
const COLOR = /#[0-9a-fA-F]{3,8}\b|\b(rgba?|hsla?)\(/;
// ชื่อสี CSS ใน prop สี (white/red/black …) — 'transparent' ยอมได้ (ไม่ใช่สี)
const COLOR_NAME = /\b(\w*[cC]olor)\s*[:=]\s*\{?\s*['"](?!transparent['"])[a-zA-Z]+['"]/;
const FONT = /\b(font(Size|Family|Weight)|lineHeight)\s*:\s*['"\d]/;
const DIM =
  /\b(width|height|(min|max)(Width|Height)|padding\w*|margin\w*|gap|rowGap|columnGap|top|left|right|bottom|border\w*(Radius|Width)|hitSlop)\s*:\s*-?(\d+(\.\d+)?)/g;
const ICON = /\bs=\{(\d+)\}/g;
const gSrc = readFileSync(join(app, 'src/dev/i18n/th.ts'), 'utf8');
const gKeys = new Set([...gSrc.matchAll(/^\s+'?([\w.]+)'?:/gm)].map((m) => m[1]));
const THAI = /[฀-๿]/;
for (const f of files) {
  const src = readFileSync(f, 'utf8');
  const at = relative(app, f);
  // key ใน t('…') / t("…") / t(`…`) (template ที่มี ${} ตรวจไม่ได้ — ข้าม)
  for (const m of src.matchAll(/\bt\(\s*(['"`])((?:(?!\1)[^$\\])+)\1/g))
    if (!keys.has(m[2])) errors.push(`${at}: key '${m[2]}' ไม่มีใน src/i18n/th.ts`);
  for (const m of src.matchAll(/\bgt\(\s*'([^']+)'/g))
    if (!gKeys.has(m[1])) errors.push(`${at}: key '${m[1]}' ไม่มีใน src/dev/i18n/th.ts`);
  const isTheme = at.startsWith('src/theme/');
  // ตัดคอมเมนต์แบบรู้จักสตริง (scripts/i18n/strip-comments.mjs) — ข้อความไทยหลัง // ในสตริงยังถูกจับ
  stripComments(src)
    .split('\n')
    .forEach((code, i) => {
      if (THAI.test(code))
        errors.push(`${at}:${i + 1}: ข้อความไทย hard-code — ย้ายไป src/i18n/th.ts`);
      if (!isTheme && (COLOR.test(code) || COLOR_NAME.test(code)))
        errors.push(`${at}:${i + 1}: สีตรง ๆ — ใช้ color.* จาก src/theme (ค่าจากต้นแบบ)`);
      if (!isTheme && FONT.test(code))
        errors.push(
          `${at}:${i + 1}: fontSize/fontFamily/fontWeight/lineHeight ตรง ๆ — ใช้ text.* จาก src/theme`,
        );
      if (!isTheme)
        for (const m of [...code.matchAll(DIM), ...code.matchAll(ICON)]) {
          const n = Number(m[m.length === 2 ? 1 : 5] ?? m[1]);
          if (Math.abs(n) >= 3)
            errors.push(
              `${at}:${i + 1}: ตัวเลขขนาด/ระยะ ${m[0]} — ใช้ size/space/radius/iconSize จาก src/theme`,
            );
        }
    });
}
if (appKeys < 1) errors.push('อ่าน key จาก src/i18n/th.ts ไม่ได้ — รูปแบบไฟล์เปลี่ยน?');
if (keys.size === appKeys) errors.push('อ่าน key problem.* จาก src/i18n/problem.gen.ts ไม่ได้');

if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log(
  `lint-i18n (driver): ${files.length} files, ${appKeys} + ${keys.size - appKeys} problem keys, สี/ตัวอักษรจาก token OK`,
);
