import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n';

/** ลิงก์ ?driver= เปิด drawer ที่แท็บกิจกรรม และไม่ค้างข้อมูลเก่าหลังเปลี่ยนสถานะ */
const one = { id: 'drv_1', name: 'สมชาย ใจดี', status: 'active', version: 1 };
const POST = vi.fn(() => {
  Object.assign(one, { status: 'on_leave', version: 2 });
  return Promise.resolve({ data: { ...one }, response: { ok: true, status: 200 } });
});
vi.mock('../../api', async (orig) => ({
  ...(await orig<typeof import('../../api')>()),
  api: {
    GET: (p: string) =>
      Promise.resolve({
        data:
          p === '/v1/drivers/{id}' ? { ...one } : { data: [], hasMore: false, nextCursor: null },
        response: { ok: true, status: 200 },
      }),
    POST: () => POST(),
  },
}));
vi.mock('../../shell/AppShell', () => ({
  useMe: () => ({ data: { tenant: { name: 'x', yearStyle: 'BE' }, scopes: ['master:write'] } }),
}));
const drawer = vi.fn();
vi.mock('./DriverDrawer', async (orig) => ({
  ...(await orig<typeof import('./DriverDrawer')>()),
  DriverDrawer: (p: {
    driver: typeof one;
    initialTab: string;
    onStatusChange: (d: typeof one, s: string) => void;
  }) => {
    drawer(p);
    return (
      <button type="button" onClick={() => p.onStatusChange(p.driver, 'on_leave')}>
        {`drawer ${p.driver.status} v${p.driver.version} ${p.initialTab}`}
      </button>
    );
  },
}));
const { DriversTab } = await import('./DriversTab');

it('เปิดจากลิงก์ → แท็บกิจกรรม · เปลี่ยนสถานะแล้ว drawer ได้ค่าใหม่', async () => {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })}
    >
      <I18nProvider lang="th">
        <MemoryRouter initialEntries={['/fleet/drivers?tab=drv&driver=drv_1']}>
          <DriversTab creating={false} onCloseCreate={() => undefined} />
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByText('drawer active v1 act'));
  fireEvent.change(await screen.findByRole('textbox', { name: /เหตุผล/ }), {
    target: { value: 'คนขับขอลาพักสามวัน' },
  });
  const dlg = screen.getAllByRole('dialog').at(-1)!;
  await act(async () => {
    fireEvent.click([...dlg.querySelectorAll('button')].at(-1)!);
  });
  await waitFor(() => expect(POST).toHaveBeenCalled());
  expect(await screen.findByText('drawer on_leave v2 act')).toBeInTheDocument();
});
