import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../i18n';
import { GROUPS, useAuditText } from './Audit';

/** P1-ST3-T05: action `subscription.*` (ลูกค้า + worker) มีป้ายไทยและกลุ่มในตัวกรองของหน้า Audit / แท็บ log */
describe('ป้าย audit ของการเปลี่ยนแพ็กเกจ (P1-ST3-T05)', () => {
  it('ทุก action subscription.* มีป้าย · มีกลุ่ม subscription. ในตัวกรอง', () => {
    const wrapper = ({ children }: { children: ReactNode }) => (
      <I18nProvider lang="th">{children}</I18nProvider>
    );
    const { result } = renderHook(() => useAuditText(), { wrapper });
    const actions = [
      'next_plan_applied',
      'first_invoice_due',
      'trial_converted',
      'cancelled',
      'upgrade',
      'downgrade',
      'downgrade_cancelled',
      'plan_selected',
      'cancel_requested',
      'cancel_undone',
    ].map((k) => `subscription.${k}`);
    for (const a of actions) expect(result.current.label(a)).not.toBe(a);
    expect(result.current.label('subscription.next_plan_applied')).toBe(
      'เปลี่ยนแพ็กเกจเมื่อสิ้นรอบบิล',
    );
    expect(result.current.label('subscription.first_invoice_due')).toBe(
      'ครบทดลองใช้ — รอออกใบงวดแรก',
    );
    expect(GROUPS.map(([p]) => p)).toContain('subscription.');
  });
});
