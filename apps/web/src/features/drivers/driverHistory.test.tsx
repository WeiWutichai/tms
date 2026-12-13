import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { I18nProvider, useI18n } from '../../i18n';
import { HistoryTab } from '../master/HistoryTab';
import { describeDriverEvent } from './driverHistory';

/** แท็บกิจกรรมของคนขับ: ใบตรวจรถที่ไม่เข้าระบบอ่านได้เป็นภาษาไทย */
vi.mock('../../api', async (orig) => ({
  ...(await orig<typeof import('../../api')>()),
  api: {
    GET: () =>
      Promise.resolve({
        response: { ok: true, status: 200 },
        data: {
          nextCursor: null,
          hasMore: false,
          data: [
            {
              id: 'aud_1',
              at: '2026-12-07T03:00:00.000Z',
              actor: { id: 'driver:x', name: 'สมชาย ใจดี' },
              action: 'driver.dvir_discarded',
              before: null,
              after: {
                kind: 'dvirReport',
                plate: '70-1234',
                inspectedAt: '2026-12-05T01:00:00.000Z',
                odometerKm: 245180,
                items: [
                  { label: 'เบรก', critical: true, status: 'FAIL', note: 'เบรกรั่ว', photos: 1 },
                  { label: 'พวงมาลัย', critical: true, status: 'NA', note: null, photos: 0 },
                  { label: 'ไฟหน้า', critical: false, status: 'PASS', note: null, photos: 0 },
                ],
              },
              reason: 'ตรวจรถใหม่แล้ว',
            },
          ],
        },
      }),
  },
}));

function View() {
  const { t } = useI18n();
  return (
    <HistoryTab
      path="/v1/drivers/{id}/history"
      id="drv_1"
      fieldLabel={(k) => k}
      describe={(r) => describeDriverEvent(t, (d) => d, r)}
    />
  );
}

it('ไม่ส่งผลตรวจรถ: หัวรายการ + ผลทุกข้อ + เหตุผล (ไม่ใช่ JSON)', async () => {
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nProvider lang="th">
        <View />
      </I18nProvider>
    </QueryClientProvider>,
  );
  const title = await screen.findByText(/ไม่ส่งผลตรวจรถ 70-1234 ที่ระบบไม่รับ/);
  fireEvent.click(title.closest('button') ?? title);
  for (const x of [
    'ไม่ผ่าน: เบรก (ข้อวิกฤต) — เบรกรั่ว',
    'ไม่ได้ตรวจ: พวงมาลัย (ข้อวิกฤต)',
    'ผ่าน: ไฟหน้า',
    'เลขไมล์ 245,180 กม.',
    'เหตุผล: ตรวจรถใหม่แล้ว',
  ])
    expect(container.textContent).toContain(x);
  expect(screen.getByText('ไม่เข้าระบบ')).toBeInTheDocument();
  expect(screen.queryByText('สำเร็จ')).toBeNull();
  expect(container.textContent).not.toContain('{');
});

it('ไม่ส่งรายการค่าใช้จ่าย: หัวรายการ + ประเภท/ยอด + ป้าย "ไม่เข้าระบบ"', () => {
  const t = (k: string, v?: Record<string, string | number>) =>
    k === 'fuel.type.TOLL' ? 'ทางด่วน' : `${k}${v ? JSON.stringify(v) : ''}`;
  const d = describeDriverEvent(t as never, (x) => x, {
    action: 'driver.expense_discarded',
    after: { kind: 'expense', entryType: 'TOLL', amount: '85.00', errorCode: 'validation_failed' },
  });
  expect(d).toMatchObject({
    title: 'drv.hist.expenseDiscarded',
    badge: 'drv.hist.notRecorded',
    tone: 'warn',
    lines: ['drv.hist.expenseLine{"type":"ทางด่วน","amt":"85.00"}'],
  });
});
