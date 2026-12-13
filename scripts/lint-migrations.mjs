#!/usr/bin/env node
// review 12 ธ.ค. 2569 M2 — lint ของ migration ใหม่ (รันใน `pnpm lint` → ci:local และ GitHub CI)
//
// migration รันตอน deploy ขณะ API/worker รุ่นเก่ายังให้บริการ (scripts/deploy.sh ขั้น D-2) และ rollback = ถอย image ไม่ย้อน schema
// → migration ต้องเป็น "expand-only" และต้องไม่ถือ lock ยาวบนตารางที่มีข้อมูล เดิมเป็นแค่ช่องติ๊กใน release checklist
// สคริปต์นี้ทำให้ migration ใหม่ที่มีคำสั่งกลุ่มนี้ "แดง" จนกว่าผู้เขียนจะยืนยันเป็นลายลักษณ์อักษรในไฟล์ว่าตั้งใจและปลอดภัย
//
//   ทำลายข้อมูล / โค้ดรุ่นเก่าพัง (ไม่ expand-only):
//     drop-table · drop-column · rename (ตาราง/คอลัมน์) · truncate · delete-without-where
//   ถือ lock ยาวหรือสแกนทั้งตารางภายใต้ lock (เฉพาะตารางที่มีอยู่ก่อน — ตารางที่สร้างในไฟล์เดียวกันยังว่าง ไม่นับ):
//     alter-column-type · set-not-null · add-not-null-no-default · index-not-concurrent · constraint-validates
//   CREATE INDEX CONCURRENTLY (ทางที่ไม่ล็อก) มีเงื่อนไขของตัวเอง:
//     concurrent-index (ต้องยืนยัน — release ต้อง deploy ด้วย MIGRATE_LOCK_TIMEOUT=0) · concurrent-index-not-alone (ต้องเป็นคำสั่งเดียวของไฟล์)
//
// ยกเว้นอย่างตั้งใจ: ใส่ comment ในไฟล์ migration (ต้องมีเหตุผล ≥ 10 ตัวอักษร)
//     -- migration-lint-allow: drop-column, index-not-concurrent — เหตุผล เช่น "ตารางใหม่ของ release นี้ ยังไม่มีข้อมูล"
//
// migration เดิม (เลข ≤ GRANDFATHERED_UP_TO) ไม่ตรวจ — รันไปแล้วบนทุกฐาน แก้ไฟล์ไม่ได้ (checksum ของ Prisma)
//
//   node scripts/lint-migrations.mjs                 ตรวจ migration ใหม่ (exit 1 ถ้าพบ)
//   node scripts/lint-migrations.mjs --all           รายงานทุกไฟล์รวมของเดิม (ดูประวัติ — exit 0 เสมอ)
//   ตัวเลือกสำหรับ test: --dir <โฟลเดอร์ migrations> · --baseline <เลข>
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** migration ที่มีอยู่/กำลังทำอยู่ ณ วันที่เพิ่ม lint (12 ธ.ค. 2569: main ถึง 0243 · lane ที่ทำคู่ขนานจอง 0244–0248) */
export const GRANDFATHERED_UP_TO = 248;

export const RULES = {
  'drop-table': 'DROP TABLE — ข้อมูลหาย และโค้ดรุ่นเก่าที่ยังรันอยู่/หลัง rollback จะพัง',
  'drop-column':
    'DROP COLUMN — ข้อมูลหาย และโค้ดรุ่นเก่ายัง SELECT/INSERT คอลัมน์นี้ (ลบใน release ถัดจากที่เลิกใช้)',
  rename:
    'RENAME ตาราง/คอลัมน์ — โค้ดรุ่นเก่ายังใช้ชื่อเดิม (เพิ่มของใหม่ → ย้ายข้อมูล → ลบของเก่าใน release ถัดไป)',
  truncate: 'TRUNCATE — ลบข้อมูลทั้งตาราง',
  'delete-without-where': 'DELETE ไม่มี WHERE — ลบข้อมูลทั้งตาราง',
  'alter-column-type':
    'ALTER COLUMN ... TYPE — เขียนตารางใหม่ทั้งตารางภายใต้ ACCESS EXCLUSIVE lock',
  'set-not-null':
    'SET NOT NULL — สแกนทั้งตารางภายใต้ ACCESS EXCLUSIVE lock (ใช้ CHECK ... NOT VALID แล้ว VALIDATE แยก)',
  'add-not-null-no-default':
    'ADD COLUMN ... NOT NULL ไม่มี DEFAULT — ล้มทันทีถ้าตารางมีข้อมูล และโค้ดรุ่นเก่า INSERT ไม่ได้',
  'index-not-concurrent':
    'CREATE INDEX บนตารางที่มีอยู่แล้วโดยไม่ CONCURRENTLY — กันการเขียนทั้งตารางจนสร้างเสร็จ (CONCURRENTLY ต้องอยู่ใน migration ที่มีคำสั่งเดียว)',
  'constraint-validates':
    'ADD CONSTRAINT (FOREIGN KEY / CHECK / UNIQUE / PRIMARY KEY) บนตารางที่มีอยู่แล้ว — ตรวจ/สร้าง index ทั้งตารางภายใต้ lock (FK/CHECK: ใส่ NOT VALID แล้ว VALIDATE CONSTRAINT แยก)',
  'concurrent-index':
    'CREATE INDEX CONCURRENTLY — migrate ตอน deploy รันด้วย lock_timeout 5s: การรอ transaction เก่าจบนานกว่านั้น = ล้มและทิ้ง index สถานะ INVALID ' +
    '· ตั้งในไฟล์ไม่ได้ (SET + CONCURRENTLY ในไฟล์เดียว = "cannot run inside a transaction block") → release นี้ต้อง deploy ด้วย ' +
    'MIGRATE_LOCK_TIMEOUT=0 MIGRATE_STATEMENT_TIMEOUT=0 และผู้เขียนยืนยันด้วย migration-lint-allow: concurrent-index — <เหตุผล + หมายเหตุใน release checklist> (runbook §2.2)',
  'concurrent-index-not-alone':
    'CREATE INDEX CONCURRENTLY ต้องเป็นคำสั่งเดียวของไฟล์ migration (Prisma ส่งทั้งไฟล์เป็นก้อนเดียว = transaction → PostgreSQL ปฏิเสธ) — แยกเป็น migration ของตัวเอง (ยกเว้นไม่ได้)',
};

/** กฎที่ยกเว้นด้วย migration-lint-allow ไม่ได้ (รันจริงล้มแน่นอน) */
const NOT_ALLOWABLE = new Set(['concurrent-index-not-alone']);

const ALLOW_RE = /--\s*migration-lint-allow:\s*([a-z0-9,\s-]+?)\s*(?:—|--|:)\s*(.*)$/gim;

/** ตัด comment และเนื้อ string ออก (คงความยาว/บรรทัดไว้ให้เลขบรรทัดตรง) · คืนข้อความ + รายการ dollar-quote ของ DO block */
function mask(sql) {
  let out = '';
  let i = 0;
  const n = sql.length;
  const blank = (s) => s.replace(/[^\n]/g, ' ');
  while (i < n) {
    const two = sql.slice(i, i + 2);
    if (two === '--') {
      const e = sql.indexOf('\n', i);
      const end = e === -1 ? n : e;
      out += blank(sql.slice(i, end));
      i = end;
    } else if (two === '/*') {
      const e = sql.indexOf('*/', i + 2);
      const end = e === -1 ? n : e + 2;
      out += blank(sql.slice(i, end));
      i = end;
    } else if (sql[i] === "'") {
      let j = i + 1;
      while (j < n) {
        if (sql[j] === "'" && sql[j + 1] === "'") j += 2;
        else if (sql[j] === "'") break;
        else j++;
      }
      out += "'" + blank(sql.slice(i + 1, j)) + "'";
      i = j + 1;
    } else if (sql[i] === '"') {
      const e = sql.indexOf('"', i + 1);
      const end = e === -1 ? n : e + 1;
      out += sql.slice(i, end);
      i = end;
    } else if (sql[i] === '$') {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i, i + 64));
      if (!m) {
        out += sql[i++];
        continue;
      }
      const tag = m[0];
      const e = sql.indexOf(tag, i + tag.length);
      const end = e === -1 ? n : e + tag.length;
      const body = sql.slice(i + tag.length, e === -1 ? n : e);
      // เนื้อของ DO block รันตอน migrate จริง → ตรวจด้วย (คั่น ; ภายในกลายเป็น statement ย่อย) · เนื้อ function/trigger แค่ถูกนิยาม → ตัดทิ้ง
      const before = out.slice(Math.max(0, out.lastIndexOf(';') + 1));
      const isDo = /^\s*DO\b/i.test(before) && !/\bFUNCTION\b|\bPROCEDURE\b/i.test(before);
      // ใน DO block: ; และคำเปิดบล็อก (BEGIN/THEN/ELSE/LOOP/DECLARE) = ขอบ statement (คงความยาวไว้)
      //   ข้อจำกัด: SQL ที่ประกอบเป็น string แล้ว EXECUTE มองไม่เห็น (string ถูกตัดทิ้ง)
      const doBody = (b) =>
        mask(b)
          .replace(/;/g, '\u0001')
          .replace(
            /\b(BEGIN|THEN|ELSE|LOOP|DECLARE)\b/gi,
            (k) => '\u0001' + ' '.repeat(k.length - 1),
          );
      out += isDo
        ? ' '.repeat(tag.length) + doBody(body) + ' '.repeat(end - i - tag.length - body.length)
        : blank(sql.slice(i, end));
      i = end;
    } else out += sql[i++];
  }
  return out;
}

const ident = (s) =>
  (s ?? '')
    .replace(/"/g, '')
    .replace(/^public\./i, '')
    .toLowerCase();

/** ตรวจ SQL ของ migration 1 ไฟล์ → [{ rule, line, statement }] (ยังไม่หักข้อยกเว้น) */
export function lintSql(sql) {
  const masked = mask(sql);
  const findings = [];
  const created = new Set();
  let statements = 0;
  let concurrentAt = null;
  let offset = 0;
  // \u0001 = ; ภายใน DO block
  for (const raw of masked.split(/[;\u0001]/)) {
    const start = offset + (raw.length - raw.trimStart().length);
    offset += raw.length + 1;
    const st = raw.replace(/\s+/g, ' ').trim();
    if (!st) continue;
    const line = sql.slice(0, start).split('\n').length;
    const add = (rule) => findings.push({ rule, line, statement: st.slice(0, 160) });
    statements++;
    let m;
    if (
      (m =
        /^CREATE (?:UNLOGGED |TEMP(?:ORARY)? )?TABLE (?:IF NOT EXISTS )?("?[\w.]+"?(?:\."?\w+"?)?)/i.exec(
          st,
        ))
    ) {
      created.add(ident(m[1]));
      continue;
    }
    if (/^DROP TABLE\b/i.test(st)) add('drop-table');
    else if (/^TRUNCATE\b/i.test(st)) add('truncate');
    else if (/^DELETE FROM\b/i.test(st) && !/\bWHERE\b/i.test(st) && !/\bUSING\b/i.test(st))
      add('delete-without-where');
    else if (
      (m =
        /^CREATE (UNIQUE )?INDEX (CONCURRENTLY )?(?:IF NOT EXISTS )?(?:"?[\w]+"? )?ON (?:ONLY )?("?[\w.]+"?(?:\."?\w+"?)?)/i.exec(
          st,
        ))
    ) {
      if (m[2]) {
        add('concurrent-index');
        concurrentAt ??= { line, statement: st.slice(0, 160) };
      } else if (!created.has(ident(m[3]))) add('index-not-concurrent');
    } else if (
      (m = /^ALTER TABLE (?:IF EXISTS )?(?:ONLY )?("?[\w.]+"?(?:\."?\w+"?)?) (.*)$/i.exec(st))
    ) {
      const isNew = created.has(ident(m[1]));
      // action คั่นด้วย , ระดับบนสุด (ไม่นับ , ในวงเล็บ)
      const actions = [];
      let depth = 0;
      let cur = '';
      for (const ch of m[2]) {
        if (ch === '(') depth++;
        if (ch === ')') depth--;
        if (ch === ',' && depth === 0) {
          actions.push(cur.trim());
          cur = '';
        } else cur += ch;
      }
      actions.push(cur.trim());
      for (const a of actions) {
        if (
          /^DROP COLUMN\b/i.test(a) ||
          /^DROP (?!CONSTRAINT|DEFAULT|NOT NULL|IDENTITY|EXPRESSION)/i.test(a)
        )
          add('drop-column');
        else if (/^RENAME\b/i.test(a)) add('rename');
        else if (/^ALTER (?:COLUMN )?"?\w+"? (?:SET DATA )?TYPE\b/i.test(a)) {
          if (!isNew) add('alter-column-type');
        } else if (/^ALTER (?:COLUMN )?"?\w+"? SET NOT NULL\b/i.test(a)) {
          if (!isNew) add('set-not-null');
        } else if (/^ADD (?:COLUMN )?(?:IF NOT EXISTS )?(?!CONSTRAINT\b)"?\w+"? /i.test(a)) {
          if (
            !isNew &&
            /\bNOT NULL\b/i.test(a) &&
            !/\bDEFAULT\b/i.test(a) &&
            !/\bGENERATED\b/i.test(a)
          )
            add('add-not-null-no-default');
          if (!isNew && /\b(REFERENCES|UNIQUE|PRIMARY KEY)\b/i.test(a)) add('constraint-validates');
        } else if (
          /^ADD (?:CONSTRAINT "?\w+"? )?(FOREIGN KEY|CHECK|UNIQUE|PRIMARY KEY|EXCLUDE)\b/i.test(a)
        ) {
          const usingIndex = /\bUSING INDEX\b/i.test(a);
          if (!isNew && !/\bNOT VALID\b/i.test(a) && !usingIndex) add('constraint-validates');
        }
      }
    }
  }
  if (concurrentAt && statements > 1)
    findings.push({ rule: 'concurrent-index-not-alone', ...concurrentAt });
  return findings;
}

/** ข้อยกเว้นในไฟล์: { rules:Set, problems:[ข้อความ] } */
export function allowances(sql) {
  const rules = new Set();
  const problems = [];
  for (const m of sql.matchAll(ALLOW_RE)) {
    const names = m[1]
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const reason = (m[2] ?? '').trim();
    if (reason.length < 10)
      problems.push('migration-lint-allow ต้องมีเหตุผลอย่างน้อย 10 ตัวอักษรหลังเครื่องหมาย —');
    for (const r of names) {
      if (!(r in RULES)) problems.push(`migration-lint-allow: ไม่รู้จักกฎ '${r}'`);
      else if (NOT_ALLOWABLE.has(r)) problems.push(`migration-lint-allow: กฎ '${r}' ยกเว้นไม่ได้`);
      else if (reason.length >= 10) rules.add(r);
    }
  }
  return { rules, problems };
}

function main() {
  const args = process.argv.slice(2);
  const opt = (name) => {
    const i = args.indexOf(name);
    return i === -1 ? undefined : args[i + 1];
  };
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const dir = resolve(opt('--dir') ?? join(root, 'apps/api/prisma/migrations'));
  const baseline =
    opt('--baseline') !== undefined ? Number(opt('--baseline')) : GRANDFATHERED_UP_TO;
  const all = args.includes('--all');
  if (!existsSync(dir)) {
    console.error(`lint-migrations: ไม่พบโฟลเดอร์ ${dir}`);
    process.exit(2);
  }
  const folders = readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^\d{4}_/.test(d.name))
    .map((d) => d.name)
    .sort();
  let bad = 0;
  let checked = 0;
  let reported = 0;
  for (const name of folders) {
    const num = Number(name.slice(0, 4));
    const isNew = num > baseline;
    if (!isNew && !all) continue;
    const file = join(dir, name, 'migration.sql');
    if (!existsSync(file)) continue;
    checked++;
    const sql = readFileSync(file, 'utf8');
    const allow = allowances(sql);
    const rel = relative(process.cwd(), file);
    if (isNew) for (const p of allow.problems) (console.error(`✘ ${rel}: ${p}`), bad++);
    for (const f of lintSql(sql)) {
      if (allow.rules.has(f.rule)) continue;
      reported++;
      if (isNew) bad++;
      console.error(`${isNew ? '✘' : '·'} ${rel}:${f.line} [${f.rule}] ${f.statement}`);
      if (isNew) console.error(`    ${RULES[f.rule]}`);
    }
  }
  if (all) {
    console.error(
      `lint-migrations --all: ${checked} ไฟล์ · พบ ${reported} จุด (ของเดิม ≤ ${String(baseline).padStart(4, '0')} ไม่นับเป็นแดง)`,
    );
  }
  if (bad) {
    console.error(
      `\n✘ migration ใหม่มีคำสั่งที่ทำลายข้อมูลหรือถือ lock ยาว ${bad} จุด — แก้ให้เป็น expand-only / ไม่ล็อกยาว\n` +
        `  หรือถ้าตั้งใจและปลอดภัยจริง ใส่ในไฟล์ migration:  -- migration-lint-allow: <กฎ>[, <กฎ>] — <เหตุผล>\n` +
        `  (รายละเอียด: scripts/lint-migrations.mjs · runbook docs/ops/st9-t23-go-live-runbook.md §2.2)`,
    );
    process.exit(1);
  }
  if (!all)
    console.log(
      `✔ migration lint: ตรวจ migration ใหม่ ${checked} ไฟล์ (เลข > ${String(baseline).padStart(4, '0')}) ไม่พบปัญหา`,
    );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
