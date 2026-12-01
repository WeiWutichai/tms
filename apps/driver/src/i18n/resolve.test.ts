/// <reference types="node" />
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

// scripts/i18n-resolve.mjs เป็น ESM ของ node (jest ไม่แปลง .mjs) — รันผ่าน node แล้วอ่านผล JSON
const mod = join(__dirname, '../../scripts/i18n-resolve.mjs');
function run(
  th: Record<string, string>,
  raw: string,
  extra: Record<string, { en?: string; zh?: string }> = {},
) {
  const code = `import { buildDict, resolve } from ${JSON.stringify(mod)};
const [th, raw, extra] = JSON.parse(process.argv[1]);
console.log(JSON.stringify(resolve(th, buildDict(raw), extra)));`;
  const out = execFileSync(
    process.execPath,
    ['--input-type=module', '-e', code, JSON.stringify([th, raw, extra])],
    {
      encoding: 'utf8',
    },
  );
  return JSON.parse(out) as {
    out: { en: Record<string, string>; zh: Record<string, string> };
    missing: string[];
    errors: string[];
  };
}

describe('เลือกคำแปล EN/中文 (QA B2 — ไม่เดาความหมายจากข้อความไทย)', () => {
  it('ข้อความไทยที่พจนานุกรมมีหลายคำแปล = ล้ม จนกว่าจะกำหนดใน extra', () => {
    const raw = 'ปฏิเสธ|Rejected|已拒绝\nปฏิเสธ|Decline|拒绝\n';
    const r = run({ 'badge.rejected': 'ปฏิเสธ' }, raw);
    expect(r.errors.join('\n')).toMatch(/badge\.rejected \(en\).*Rejected \/ Decline/);
    const ok = run({ 'badge.rejected': 'ปฏิเสธ' }, raw, {
      'badge.rejected': { en: 'Rejected', zh: '已拒绝' },
    });
    expect(ok.errors).toEqual([]);
    expect(ok.out.en['badge.rejected']).toBe('Rejected');
  });

  it('ข้อความไทยต่างกันสอง key ได้คำแปลเดียวกัน = ล้ม', () => {
    const raw = 'รอตอบรับ|Awaiting response|待回复\nรอตอบ|Awaiting reply|待回复\n';
    const r = run({ 'badge.awaitAccept': 'รอตอบรับ', 'badge.awaitReply': 'รอตอบ' }, raw);
    expect(r.errors.join('\n')).toMatch(/badge\.awaitAccept \/ badge\.awaitReply \(zh\).*待回复/);
  });

  it('ไม่มีในพจนานุกรม = ไม่ใส่ (fallback ไทย) · ข้อความไทยเดียวกันสอง key ได้คำแปลเดียวกันได้', () => {
    const r = run({ a: 'งาน', b: 'งาน', c: 'ไม่มีคำแปล' }, 'งาน|Jobs|任务\n');
    expect(r.errors).toEqual([]);
    expect(r.out.en).toEqual({ a: 'Jobs', b: 'Jobs' });
    expect(r.missing).toEqual(['c (en)', 'c (zh)']);
  });
});

describe('คำแปลที่ commit ไว้ไม่มีคำผิดความหมายที่ QA พบ', () => {
  it('ไม่มี "Orders" / ป้ายสถานะซ้ำกัน', () => {
    const { en } = require('./en') as typeof import('./en');
    const { zh } = require('./zh') as typeof import('./zh');
    expect(Object.values(en)).not.toContain('Orders');
    expect(zh['badge.awaitAccept']).not.toBe(zh['badge.awaitReply']);
    expect(en['badge.failed']).not.toBe(en['badge.sendFailed']);
  });
});
