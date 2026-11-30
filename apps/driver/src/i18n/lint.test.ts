/// <reference types="node" />
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const script = join(__dirname, '../../scripts/lint-i18n.mjs');
function lint(extra?: string): { ok: boolean; out: string } {
  try {
    const out = execFileSync(process.execPath, [script], {
      env: { ...process.env, LINT_I18N_EXTRA: extra ?? '' },
      encoding: 'utf8',
      stdio: 'pipe',
    });
    return { ok: true, out };
  } catch (e) {
    const x = e as { stdout: string; stderr: string };
    return { ok: false, out: x.stdout + x.stderr };
  }
}

describe('lint-i18n ของแอปคนขับ (P2D-ST1-T03 / T02 token)', () => {
  it('โค้ดปัจจุบันผ่าน', () => {
    expect(lint().ok).toBe(true);
  });

  it('จับข้อความไทย hard-code, key ที่ไม่มี, สีและตัวอักษรที่ไม่ผ่าน token', () => {
    const dir = mkdtempSync(join(tmpdir(), 'driver-lint-'));
    const f = join(dir, 'Bad.tsx');
    writeFileSync(
      f,
      [
        "const a = 'สวัสดี';",
        "const b = t('no.such.key');",
        "const c = { color: '#123456' };",
        'const d = { fontSize: 13 };',
        "const e = t('problem.invalid_otp'); // คอมเมนต์ภาษาไทยไม่นับ",
        'const f = { padding: 12, borderWidth: 1 };',
        'const g = <Icon n="x" s={22} />;',
        'const h = { lineHeight: 20 };',
        "const i = gt('no.such.gallery');",
        "const j = { backgroundColor: 'white', color: 'transparent' };",
        'const k = t("no.dq.key") + t(`no.tpl.key`) + t(`lang.${l}`);',
      ].join('\n'),
    );
    const r = lint(f);
    expect(r.ok).toBe(false);
    expect(r.out).toMatch(/Bad\.tsx:1: ข้อความไทย hard-code/);
    expect(r.out).toMatch(/key 'no\.such\.key' ไม่มี/);
    expect(r.out).toMatch(/Bad\.tsx:3: สีตรง ๆ/);
    expect(r.out).toMatch(/Bad\.tsx:4: fontSize\/fontFamily\/fontWeight\/lineHeight ตรง ๆ/);
    expect(r.out).not.toMatch(/Bad\.tsx:5/);
    expect(r.out).not.toMatch(/problem\.invalid_otp/);
    expect(r.out).toMatch(/Bad\.tsx:6: ตัวเลขขนาด\/ระยะ padding: 12/);
    expect(r.out).not.toMatch(/borderWidth: 1/);
    expect(r.out).toMatch(/Bad\.tsx:7: ตัวเลขขนาด\/ระยะ s=\{22\}/);
    expect(r.out).toMatch(/Bad\.tsx:8: fontSize\/fontFamily\/fontWeight\/lineHeight/);
    expect(r.out).toMatch(/key 'no\.such\.gallery' ไม่มีใน src\/dev\/i18n/);
    expect(r.out).toMatch(/Bad\.tsx:10: สีตรง ๆ/);
    expect(r.out).toMatch(/key 'no\.dq\.key' ไม่มี/);
    expect(r.out).toMatch(/key 'no\.tpl\.key' ไม่มี/);
    expect(r.out).not.toMatch(/lang\.\$\{l\}/);
  });

  it('ตรวจไฟล์ .js/.jsx ใต้ src ด้วย', () => {
    const dir = mkdtempSync(join(tmpdir(), 'driver-lint-js-'));
    const f = join(dir, 'Bad.jsx');
    writeFileSync(f, "export const a = 'ข้อความ';\n");
    const r = lint(f);
    expect(r.out).toMatch(/Bad\.jsx:1: ข้อความไทย hard-code/);
  });
});
