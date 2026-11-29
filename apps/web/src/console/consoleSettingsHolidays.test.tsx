import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { queryClient } from '../api';
import { I18nProvider } from '../i18n';

/** P1-ST5-T06 ค่าตั้งแพลตฟอร์ม `ops.holidays` (ชนิด `dates`) — ปฏิทินวันหยุดของ "เวลาตั้งค่า connector" */
const puts: { path: string; body: unknown }[] = [];
const ok = (data: unknown) =>
  Promise.resolve({ data, response: new Response(null, { status: 200 }) });
const SETTING = {
  key: 'ops.holidays',
  group: 'ops',
  type: 'dates',
  value: ['2026-10-23', '2026-12-07'],
  default: [],
  isDefault: false,
  max: 200,
  source: 'plan/13 P1-ST5-T06',
  description: 'วันหยุด',
  version: 2,
  updatedAt: null,
  updatedBy: null,
};

vi.mock('./session', async (orig) => {
  const real = await orig<typeof import('./session')>();
  return {
    ...real,
    consoleApi: {
      GET: () => ok([SETTING]),
      PUT: (path: string, o: { body: unknown }) => {
        puts.push({ path, body: o.body });
        return ok(SETTING);
      },
    },
    useStaff: () => ({ data: { id: 'stf_1', role: 'SUPER_ADMIN', name: 'ทีม', email: 's@i.th' } }),
  };
});

const { SettingsPage } = await import('./Settings');

describe('Console: ปฏิทินวันหยุด (P1-ST5-T06)', () => {
  it('แสดงรายการวันที่ · ว่าง = "—" · แก้เป็นรายการคั่นจุลภาค → PUT ค่าเป็น array', async () => {
    queryClient.clear();
    render(
      <QueryClientProvider client={queryClient}>
        <I18nProvider lang="th">
          <SettingsPage />
        </I18nProvider>
      </QueryClientProvider>,
    );
    const cell = await screen.findByText('2026-10-23, 2026-12-07');
    expect(screen.getByText('วันหยุดนักขัตฤกษ์ (ไม่นับเป็นวันทำการ)')).toBeTruthy();
    expect(screen.getAllByText('—').length).toBeGreaterThan(0); // ค่าเริ่มต้น = ว่าง
    fireEvent.click(cell);
    const dlg = await screen.findByRole('dialog');
    const input = within(dlg).getAllByRole('textbox')[0]!;
    expect(input).toHaveValue('2026-10-23, 2026-12-07');
    fireEvent.change(input, { target: { value: '2026-10-23, 2026-02-30' } });
    expect(dlg.textContent).toContain('รวมช่วงที่ผ่านมาแล้ว');
    expect(dlg.textContent).not.toContain('ไม่ย้อนหลัง');
    fireEvent.change(input, { target: { value: '2026-10-23, 2026-12-31' } });
    const reason = within(dlg).getAllByRole('textbox').at(-1)!;
    fireEvent.change(reason, { target: { value: 'วันหยุดตามประกาศ ครม. ปี 2569' } });
    fireEvent.click(within(dlg).getByRole('button', { name: /บันทึก/ }));
    await waitFor(() =>
      expect(puts[0]).toMatchObject({
        path: '/v1/platform/settings/{key}',
        body: { value: ['2026-10-23', '2026-12-31'], reason: 'วันหยุดตามประกาศ ครม. ปี 2569' },
      }),
    );
  });
});
