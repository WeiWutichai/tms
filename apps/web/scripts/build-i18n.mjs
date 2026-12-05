// สร้าง src/i18n/en.ts และ zh.ts จาก th.ts + พจนานุกรมของต้นแบบ (design/prototype/i18n.js: บรรทัด "ไทย|EN|中文")
// key ที่หาคำแปลไม่ได้จะไม่ถูกใส่ (fallback เป็นไทยตอนรัน) — ดูรายการใน output แล้วเติมใน src/i18n/extra.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { format, resolveConfig } from 'prettier';
import { EXTRA } from '../src/i18n/extra.mjs';

const root = new URL('..', import.meta.url).pathname;
const thSrc = readFileSync(root + 'src/i18n/th.ts', 'utf8');
const th = Object.fromEntries(
  [...thSrc.matchAll(/^\s+'([^']+)':\s+'((?:[^'\\]|\\.)*)',$/gm)].map((m) => [m[1], m[2]]),
);
const raw = readFileSync(root + '../../design/prototype/i18n.js', 'utf8');
const dict = new Map();
for (const line of raw.split('\n')) {
  const parts = line.split('|');
  if (parts.length === 3 && !dict.has(parts[0].trim()))
    dict.set(parts[0].trim(), [parts[1].trim(), parts[2].trim()]);
}
const out = { en: {}, zh: {} };
const missing = [];
for (const [k, v] of Object.entries(th)) {
  const d = dict.get(v);
  const ex = EXTRA[k];
  const en = ex?.en ?? d?.[0];
  const zh = ex?.zh ?? d?.[1];
  if (en) out.en[k] = en;
  else missing.push(`${k} (en)`);
  if (zh) out.zh[k] = zh;
  else missing.push(`${k} (zh)`);
}
for (const lang of ['en', 'zh']) {
  const body = Object.entries(out[lang])
    .map(([k, v]) => `  '${k}': ${JSON.stringify(v)},`)
    .join('\n');
  // จัดรูปแบบด้วย prettier ตาม config ของ repo — รันซ้ำแล้วไฟล์ไม่เปลี่ยน (QA ST2-T08: เดิมเขียน "…" แล้ว lint จัดใหม่ทุกครั้ง)
  const file = root + `src/i18n/${lang}.ts`;
  const src = `// สร้างอัตโนมัติโดย scripts/build-i18n.mjs — อย่าแก้มือ (แก้ใน th.ts หรือ extra.mjs แล้วรันใหม่)\nimport type { MessageKey } from './th';\n\nexport const ${lang}: Partial<Record<MessageKey, string>> = {\n${body}\n};\n`;
  writeFileSync(file, await format(src, { ...(await resolveConfig(file)), filepath: file }));
}
// P1-ST2-T01: ชุดข้อความย่อยของ landing (`land.*`, `pub.*`) — landing เป็น bundle แยก ไม่โหลดข้อความทั้งแอป
// P1-ST2-T03: + หน้าสมัคร (`su.*`) + error code ที่หน้าสมัครแสดง
const SIGNUP_PROBLEMS = [
  'account_exists',
  'signup_in_progress',
  'signup_session_invalid',
  'otp_invalid',
  'otp_expired',
  'otp_locked',
  'otp_resend_too_soon',
  // P1-ST2-T04 ขั้น 2
  'company_exists',
  'signup_lookup_limit',
  'rate_limited',
  'bot_check_failed',
  'service_busy',
  'validation_failed',
  'invalid_state_transition',
  'internal_error',
].map((c) => `problem.${c}`);
{
  const pick = (o) =>
    Object.fromEntries(
      Object.entries(o)
        .filter(
          ([k]) =>
            k.startsWith('land.') ||
            k.startsWith('pub.') ||
            k.startsWith('su.') ||
            SIGNUP_PROBLEMS.includes(k),
        )
        .map(([k, v]) => [k, v.replace(/\\'/g, "'")]),
    );
  const block = (o) =>
    Object.entries(pick(o))
      .map(([k, v]) => `    '${k}': ${JSON.stringify(v)},`)
      .join('\n');
  const file = root + 'src/i18n/landing.gen.ts';
  const src = `// สร้างอัตโนมัติโดย scripts/build-i18n.mjs — อย่าแก้มือ (แก้ใน th.ts หรือ extra.mjs แล้วรันใหม่)\nimport type { Catalogs } from './core';\n\n/** ข้อความของ landing (P1-ST2-T01) — ชุดย่อยของ th/en/zh */\nexport const LANDING_CATALOGS: Catalogs = {\n  th: {\n${block(th)}\n  },\n  en: {\n${block(out.en)}\n  },\n  zh: {\n${block(out.zh)}\n  },\n};\n`;
  writeFileSync(file, await format(src, { ...(await resolveConfig(file)), filepath: file }));
}
// PLAN §11 ข้อ 4: ข้อความหน้าผิดพลาดตอนโหลดแอปไม่สำเร็จ (main.tsx → BootError) — อยู่ใน entry chunk จึงเก็บเฉพาะ key ที่ใช้
{
  const BOOT_KEYS = ['error.title', 'error.desc', 'error.reload', 'shell.loading'];
  const block = (o) =>
    BOOT_KEYS.filter((k) => o[k])
      .map((k) => `    '${k}': ${JSON.stringify(o[k].replace(/\\'/g, "'"))},`)
      .join('\n');
  const file = root + 'src/i18n/boot.gen.ts';
  const src = `// สร้างอัตโนมัติโดย scripts/build-i18n.mjs — อย่าแก้มือ (แก้ใน th.ts หรือ extra.mjs แล้วรันใหม่)\nimport type { Catalogs } from './core';\n\n/** ข้อความของหน้าผิดพลาดตอนโหลดแอป (main.tsx → BootError) — ชุดย่อยของ th/en/zh */\nexport const BOOT_CATALOGS: Catalogs = {\n  th: {\n${block(th)}\n  },\n  en: {\n${block(out.en)}\n  },\n  zh: {\n${block(out.zh)}\n  },\n};\n`;
  writeFileSync(file, await format(src, { ...(await resolveConfig(file)), filepath: file }));
}
console.log(
  `en ${Object.keys(out.en).length}/${Object.keys(th).length}, zh ${Object.keys(out.zh).length}/${Object.keys(th).length}`,
);
if (missing.length) console.log('missing:', missing.join(', '));
