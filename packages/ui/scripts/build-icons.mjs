// PLAN §11 ข้อ 4 (bundle): สร้าง src/icons.gen.ts — ทะเบียนไอคอน lucide เฉพาะชื่อที่โค้ดใช้จริง
// เดิม Icon import `icons` (ทั้งชุด ~1,500 ไอคอน) เพื่อหาตามชื่อ string → bundle มีทุกไอคอน
// วิธีหาชื่อ: string literal ทุกตัวใน packages/ui/src + apps/web/src (ไม่รวม test / ชุดข้อความ i18n / ไฟล์ .gen)
// ที่เป็นชื่อไอคอน lucide (kebab-case) — ครอบคลุมชื่อที่มาจากข้อมูล (nav.ts, settings, CommandPalette, status map)
// โดยไม่ต้องรู้ว่าแต่ละตารางชื่อ field อะไร · ชื่อที่ประกอบด้วย template (`${x}-y`) หาไม่เจอ → ห้ามใช้ (ดู --check)
//
//   node scripts/build-icons.mjs          เขียน src/icons.gen.ts ใหม่
//   node scripts/build-icons.mjs --check  ตรวจว่าไฟล์ตรงกับโค้ดปัจจุบัน (lint/test) — ไม่ตรง → exit 1
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';

const uiRoot = new URL('..', import.meta.url).pathname;
const repoRoot = join(uiRoot, '../..');
const OUT = join(uiRoot, 'src/icons.gen.ts');
/** โฟลเดอร์ที่ใช้ `<Icon n=...>` ของ @tms/ui (apps/driver ไม่ใช้ @tms/ui) */
export const ROOTS = [join(uiRoot, 'src'), join(repoRoot, 'apps/web/src')];
/** ไอคอนที่ต้องมีเสมอ — `circle` = ค่าตกกลับเมื่อชื่อไม่รู้จัก (พฤติกรรมเดิม) */
const ALWAYS = ['circle'];

const SKIP_FILE = /(\.test\.tsx?|\.spec\.tsx?|\.gen\.ts|\.d\.ts)$/;
const SKIP_DIR = new Set(['node_modules', 'dist', 'i18n']);

/** ชื่อ kebab → ชื่อ export ของ lucide (ตรงกับ Icon.tsx) */
export function pascal(n) {
  return n
    .split('-')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join('');
}

function walk(dir, out = []) {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) {
      if (!SKIP_DIR.has(e)) walk(p, out);
    } else if (/\.(tsx?|mjs)$/.test(e) && !SKIP_FILE.test(e)) out.push(p);
  }
  return out;
}

/** ชื่อ export ของไอคอน lucide — ชื่อหลัก (`icons`) + ชื่อแฝง (เช่น MinusCircle = CircleMinus ที่ต้นแบบใช้) */
function lucideNames() {
  const req = createRequire(join(uiRoot, 'package.json'));
  const l = req('lucide-react');
  return new Set(
    Object.keys(l).filter(
      (k) =>
        /^[A-Z]/.test(k) &&
        !/^Lucide|Icon$|Provider$/.test(k) &&
        l[k] &&
        typeof l[k] === 'object' &&
        'render' in l[k],
    ),
  );
}

/** ชื่อไอคอนที่ใช้ (kebab) → ไฟล์แรกที่พบ */
export function scanIcons() {
  const known = lucideNames();
  const used = new Map();
  for (const n of ALWAYS) used.set(n, '(ค่าตกกลับ)');
  const LIT = /(['"`])([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\1/g;
  for (const root of ROOTS)
    for (const f of walk(root)) {
      const src = readFileSync(f, 'utf8');
      for (const m of src.matchAll(LIT)) {
        const n = m[2];
        if (!used.has(n) && known.has(pascal(n))) used.set(n, relative(repoRoot, f));
      }
    }
  return used;
}

/** ตำแหน่งที่ส่งชื่อไอคอนแบบ template literal ที่มี `${...}` — ตัวสแกนหาไม่เจอ */
export function dynamicIconNames() {
  const bad = [];
  const RE = /(?:\bn=\{|\bicon=\{|\b(?:icon|i)\s*:\s*)`[^`]*\$\{/g;
  for (const root of ROOTS)
    for (const f of walk(root)) {
      const src = readFileSync(f, 'utf8');
      for (const m of src.matchAll(RE)) {
        const line = src.slice(0, m.index).split('\n').length;
        bad.push(`${relative(repoRoot, f)}:${line}`);
      }
    }
  return bad;
}

export function render(used) {
  const names = [...used.keys()].sort();
  const imports = names.map((n) => `  ${pascal(n)} as I_${pascal(n)},`).join('\n');
  const entries = names.map((n) => `  ${pascal(n)}: I_${pascal(n)},`).join('\n');
  return `// สร้างอัตโนมัติโดย packages/ui/scripts/build-icons.mjs — อย่าแก้มือ
// ใช้ชื่อไอคอนใหม่ใน apps/web หรือ packages/ui แล้วรัน \`pnpm --filter @tms/ui icons:build\`
import type { LucideIcon } from 'lucide-react';
import {
${imports}
} from 'lucide-react';

/** ไอคอน lucide ที่โค้ดใช้จริง (${names.length} ตัว) — key = ชื่อ export (PascalCase) */
export const ICONS: Record<string, LucideIcon> = {
${entries}
};
`;
}

async function main() {
  const check = process.argv.includes('--check');
  const bad = dynamicIconNames();
  if (bad.length) {
    console.error(
      'ชื่อไอคอนแบบ template literal (ตัวสแกนหาไม่เจอ) — เขียนชื่อเต็มเป็น string แทน:\n  ' +
        bad.join('\n  '),
    );
    process.exit(1);
  }
  const { format, resolveConfig } = await import('prettier');
  const src = await format(render(scanIcons()), {
    ...(await resolveConfig(OUT)),
    filepath: OUT,
  });
  if (check) {
    let cur = '';
    try {
      cur = readFileSync(OUT, 'utf8');
    } catch {
      /* ยังไม่มีไฟล์ */
    }
    if (cur !== src) {
      console.error(
        'packages/ui/src/icons.gen.ts ไม่ตรงกับชื่อไอคอนที่โค้ดใช้ — รัน `pnpm --filter @tms/ui icons:build` แล้ว commit',
      );
      process.exit(1);
    }
    console.log('icons.gen.ts ตรงกับโค้ด');
    return;
  }
  writeFileSync(OUT, src);
  console.log(`เขียน ${relative(repoRoot, OUT)} (${scanIcons().size} ไอคอน)`);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) await main();
