import { afterEach, describe, expect, it, vi } from 'vitest';
import { navFor } from './nav';

/** เมนูหน้าทีมพัฒนา (ระบบดีไซน์) ไม่โผล่ใน build จริง — PO 4 ธ.ค. 2569 */
describe('navFor: เมนู devOnly', () => {
  afterEach(() => vi.unstubAllEnvs());
  const all = ['*'];

  it('build จริง (DEV = false): ไม่มีเมนู ระบบดีไซน์ ทั้ง sidebar และ ⌘K', () => {
    vi.stubEnv('DEV', false);
    expect(navFor(all).map((g) => g.key)).not.toContain('ds');
  });

  it('dev (DEV = true): ยังเห็นเมนู ระบบดีไซน์', () => {
    vi.stubEnv('DEV', true);
    expect(navFor(all).map((g) => g.key)).toContain('ds');
  });
});
