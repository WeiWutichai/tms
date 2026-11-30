// P2D-ST1-T03 สร้างไฟล์ข้อความของแอปคนขับ (ไม่แก้มือ — แก้ th.ts / extra.mjs หรือ th.ts ของเว็บ แล้วรันใหม่):
//   src/i18n/problem.gen.ts — ข้อความ error `problem.*` ไทย/EN/中文 คัดจาก apps/web/src/i18n/{th,en,zh}.ts
//                             (key เดียวกับเว็บ — แหล่งเดียวคือเว็บ ไม่ต้องแก้ build/Docker ของเว็บ)
//   src/i18n/en.ts, zh.ts    — แปลจาก th.ts ด้วย (1) src/i18n/extra.mjs (2) พจนานุกรมต้นแบบ design/prototype/i18n.js
//                             (3) ข้อความไทยเดียวกันในเว็บที่แปลแล้ว · หาไม่ได้ = ไม่ใส่ (fallback เป็นไทยตอนรัน — D-11/DR-07)
// `--check` = ไม่เขียนไฟล์ แต่ exit 1 ถ้าไฟล์ที่ commit ไว้ไม่ตรงกับที่สร้าง (lint เรียก — กันเว็บเพิ่ม problem.* แล้วแอปตกรุ่น)
import { readFileSync, writeFileSync } from 'node:fs';
import { format, resolveConfig } from 'prettier';
import { EXTRA } from '../src/i18n/extra.mjs';

const app = new URL('..', import.meta.url).pathname;
const repo = new URL('../../../', import.meta.url).pathname;
const check = process.argv.includes('--check');

/** อ่าน `'key': 'value',` (หนึ่งบรรทัดต่อ key) จากไฟล์ catalog แบบ TS — ค่าในสตริง ' หรือ " */
function readCatalog(path) {
  const src = readFileSync(path, 'utf8');
  const out = {};
  for (const m of src.matchAll(/^\s+'([^']+)':\s+('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"),?$/gm)) {
    const lit = m[2];
    out[m[1]] =
      lit[0] === '"'
        ? JSON.parse(lit)
        : JSON.parse('"' + lit.slice(1, -1).replace(/\\'/g, "'").replace(/"/g, '\\"') + '"');
  }
  return out;
}

const th = readCatalog(app + 'src/i18n/th.ts');
const web = {
  th: readCatalog(repo + 'apps/web/src/i18n/th.ts'),
  en: readCatalog(repo + 'apps/web/src/i18n/en.ts'),
  zh: readCatalog(repo + 'apps/web/src/i18n/zh.ts'),
};

// พจนานุกรมต้นแบบ: บรรทัด "ไทย|EN|中文"
const dict = new Map();
for (const line of readFileSync(repo + 'design/prototype/i18n.js', 'utf8').split('\n')) {
  const parts = line.split('|');
  if (parts.length === 3 && !dict.has(parts[0].trim()))
    dict.set(parts[0].trim(), [parts[1].trim(), parts[2].trim()]);
}
// ข้อความไทยของเว็บ → คำแปลที่เว็บใช้อยู่ (ให้สองแอปพูดคำเดียวกัน)
const webByText = { en: new Map(), zh: new Map() };
for (const [k, v] of Object.entries(web.th))
  for (const lang of ['en', 'zh'])
    if (web[lang][k] && !webByText[lang].has(v)) webByText[lang].set(v, web[lang][k]);

const out = { en: {}, zh: {} };
const missing = [];
for (const [k, v] of Object.entries(th)) {
  ['en', 'zh'].forEach((lang, i) => {
    const s = EXTRA[k]?.[lang] ?? dict.get(v)?.[i] ?? webByText[lang].get(v);
    if (s) out[lang][k] = s;
    else missing.push(`${k} (${lang})`);
  });
}

const HEAD = '// สร้างอัตโนมัติโดย scripts/build-i18n.mjs — อย่าแก้มือ';
const files = {};
for (const lang of ['en', 'zh']) {
  const body = Object.entries(out[lang])
    .map(([k, v]) => `  '${k}': ${JSON.stringify(v)},`)
    .join('\n');
  files[`src/i18n/${lang}.ts`] =
    `${HEAD} (แก้ใน th.ts หรือ extra.mjs แล้วรันใหม่)\nimport type { MessageKey } from './th';\n\nexport const ${lang}: Partial<Record<MessageKey, string>> = {\n${body}\n};\n`;
}
{
  const pick = (o) => Object.entries(o).filter(([k]) => k.startsWith('problem.'));
  const block = (o) =>
    pick(o)
      .map(([k, v]) => `    '${k}': ${JSON.stringify(v)},`)
      .join('\n');
  files['src/i18n/problem.gen.ts'] =
    `${HEAD} (แหล่งเดียวคือ apps/web/src/i18n/th.ts — แก้ที่เว็บแล้วรัน pnpm --filter @tms/driver i18n:build)\n` +
    `/** ข้อความ error ของ API (\`problem.<code>\`) — key เดียวกับเว็บ */\n` +
    `export const PROBLEM_TH = {\n${block(web.th).replace(/^ {2}/gm, '')}\n} as const;\n\n` +
    `export type ProblemKey = keyof typeof PROBLEM_TH;\n\n` +
    `export const PROBLEM_EN: Partial<Record<ProblemKey, string>> = {\n${block(web.en).replace(/^ {2}/gm, '')}\n};\n\n` +
    `export const PROBLEM_ZH: Partial<Record<ProblemKey, string>> = {\n${block(web.zh).replace(/^ {2}/gm, '')}\n};\n`;
}

const stale = [];
for (const [rel, src] of Object.entries(files)) {
  const file = app + rel;
  const formatted = await format(src, { ...(await resolveConfig(file)), filepath: file });
  let cur = '';
  try {
    cur = readFileSync(file, 'utf8');
  } catch {
    /* ยังไม่มีไฟล์ */
  }
  if (cur === formatted) continue;
  if (check) stale.push(rel);
  else writeFileSync(file, formatted);
}
if (check) {
  if (stale.length) {
    console.error(
      `i18n (driver): ${stale.join(', ')} ไม่ตรงกับที่สร้าง — รัน pnpm --filter @tms/driver i18n:build แล้ว commit`,
    );
    process.exit(1);
  }
  console.log('i18n (driver): ไฟล์ที่สร้างตรงกับต้นทาง');
} else {
  const n = Object.keys(th).length;
  console.log(`en ${Object.keys(out.en).length}/${n}, zh ${Object.keys(out.zh).length}/${n}`);
  if (missing.length) console.log('missing (fallback ไทย):', missing.join(', '));
}
