// P2D-ST1-T02 (review): ตรวจ bundle production ที่ `build` สร้าง (dist/ จาก expo export --platform android)
// ต้องไม่มีจอ gallery (dev เท่านั้น) — ค้นทั้ง UTF-8 และ UTF-16 (Hermes bytecode เก็บสตริงที่ไม่ใช่ ASCII เป็น UTF-16)
// และต้องเจอเครื่องหมายของจอจริง (กันกรณีค้นผิดไฟล์แล้วผ่านเพราะไม่เจออะไรเลย)
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const gsrc = readFileSync(new URL('../src/dev/i18n/th.ts', import.meta.url), 'utf8');
const gval = (k) => gsrc.match(new RegExp(`^\\s+'?${k.replace('.', '\\.')}'?: '([^']+)'`, 'm'))[1];
const dist = new URL('../dist/', import.meta.url).pathname;
const files = [];
(function walk(d) {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(hbc|js)$/.test(p)) files.push(p);
  }
})(dist);
if (!files.length) {
  console.error('check-bundle: ไม่พบ bundle ใน dist/ — รัน build ก่อน');
  process.exit(1);
}
const blobs = files.map((f) => readFileSync(f));
const has = (s) =>
  blobs.some((b) => b.includes(Buffer.from(s, 'utf8')) || b.includes(Buffer.from(s, 'utf16le')));

const MUST = ['login-request-otp']; // testID ของจอ M1
const MUST_NOT = [
  'gallery-open-sheet',
  'gallery-lang',
  'GalleryScreen',
  gval('title'),
  gval('c.sheet'),
];
const errors = [
  ...MUST.filter((s) => !has(s)).map((s) => `ไม่พบ "${s}" ใน bundle — ตัวตรวจอ่าน bundle ผิด?`),
  ...MUST_NOT.filter(has).map(
    (s) => `bundle production มี "${s}" — จอ gallery (dev) หลุดเข้า release`,
  ),
];
if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log(`check-bundle: ${files.length} ไฟล์ ไม่มีจอ gallery (dev) OK`);
