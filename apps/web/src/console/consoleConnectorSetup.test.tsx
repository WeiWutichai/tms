import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { queryClient } from '../api';
import { I18nProvider } from '../i18n';

/** P1-ST5-T06 คอลัมน์ "เวลาตั้งค่า" ในหน้า Connector ของ Console (เกณฑ์ ข — เปิด add-on → ส่งสำเร็จใบแรก เป็นวันทำการ) */
const ok = (data: unknown) =>
  Promise.resolve({ data, response: new Response(null, { status: 200 }) });
const row = (id: string, setupTime: Record<string, unknown>) => ({
  id,
  tenantId: 'ten_1',
  tenantName: `ขนส่ง ${id}`,
  adapterKey: 'acct',
  displayName: 'Acct',
  companyId: null,
  status: 'ACTIVE',
  credentialKeys: ['apiKey'],
  lastHealthAt: null,
  lastHealthOk: null,
  queue: { open: 0, failed: 0 },
  setupTime,
});

vi.mock('./session', async (orig) => {
  const real = await orig<typeof import('./session')>();
  const handle = () => (path: string) => {
    if (path === '/v1/platform/connectors')
      return ok({
        data: [
          row('con_1', {
            startedAt: '2026-10-22T03:00:00.000Z',
            startSource: 'add_on',
            firstPushAt: '2026-10-27T03:00:00.000Z',
            businessDays: 2,
          }),
          row('con_2', {
            startedAt: '2026-11-27T03:00:00.000Z',
            startSource: 'connector_created',
            firstPushAt: null,
            businessDays: 1.5,
          }),
        ],
      });
    return ok({ data: [] });
  };
  return {
    ...real,
    consoleApi: { GET: handle(), POST: handle(), PUT: handle() },
    useStaff: () => ({ data: { id: 'stf_1', role: 'SUPPORT', name: 'ทีม', email: 's@i.th' } }),
  };
});

const { ConnectorsPage } = await import('./Connectors');

describe('Console: เวลาตั้งค่า connector (P1-ST5-T06)', () => {
  it('แสดงวันทำการ ทศนิยม 1 ตำแหน่ง · ส่งใบแรกแล้ว = จบ · ยังไม่ส่ง = กำลังตั้งค่า · บอกจุดเริ่มนับ', async () => {
    queryClient.clear();
    render(
      <QueryClientProvider client={queryClient}>
        <I18nProvider lang="th">
          <MemoryRouter initialEntries={['/console/connectors']}>
            <Routes>
              <Route path="/console/connectors" element={<ConnectorsPage />} />
            </Routes>
          </MemoryRouter>
        </I18nProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole('columnheader', { name: 'เวลาตั้งค่า' })).toBeTruthy();
    const cells = await screen.findAllByTestId('setup-time');
    expect(cells).toHaveLength(2);
    expect(within(cells[0]!).getByText('2.0 วันทำการ')).toBeTruthy();
    expect(cells[0]!.textContent).toContain('นับจากเปิด add-on');
    expect(within(cells[1]!).getByText('กำลังตั้งค่า · 1.5 วันทำการ')).toBeTruthy();
    expect(cells[1]!.textContent).toContain('นับจากสร้างการเชื่อมต่อ');
  });
});
