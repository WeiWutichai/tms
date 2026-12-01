import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n';

/** P2D-ST2-T05 drawer คนขับ → ส่วน "แอปคนขับ": รายการเครื่อง · เพิกถอน + เหตุผล ≥ 10 ตัว · ส่งลิงก์ติดตั้งแอป */
const dev = (id: string, status: 'active' | 'expired' | 'revoked', extra = {}) => ({
  id,
  platform: 'android',
  model: 'Samsung SM-A155F',
  osVersion: '14',
  appVersion: '1.0.3',
  status,
  remembered: true,
  trustedUntil: '2026-12-31T03:00:00.000Z',
  lastSeenAt: '2026-12-01T03:14:00.000Z',
  createdAt: '2026-11-30T03:00:00.000Z',
  revokedAt: status === 'revoked' ? '2026-11-30T05:00:00.000Z' : null,
  revokedByKind: status === 'revoked' ? 'admin' : null,
  revokeReason: status === 'revoked' ? 'คนขับแจ้งเครื่องหาย' : null,
  ...extra,
});

const ok = (data: unknown) => Promise.resolve({ data, response: { ok: true, status: 200 } });
const GET = vi.fn((path: string) =>
  ok(
    path === '/v1/messages/channels'
      ? {
          data: [
            { channel: 'line', available: true, reason: null },
            { channel: 'sms', available: true, reason: null },
          ],
        }
      : { data: [dev('ddv_1', 'active'), dev('ddv_2', 'revoked', { model: 'OPPO A78' })] },
  ),
);
const DELETE = vi.fn((_p: string, _o: unknown) =>
  Promise.resolve({ data: undefined, response: { ok: true, status: 204 } }),
);
const POST = vi.fn((_p: string, _o: unknown) =>
  Promise.resolve({ data: { id: 'msg_1', status: 'queued' }, response: { ok: true, status: 202 } }),
);
vi.mock('../../api', async (orig) => ({
  ...(await orig<typeof import('../../api')>()),
  api: {
    GET: (p: string) => GET(p),
    DELETE: (p: string, o: unknown) => DELETE(p, o),
    POST: (p: string, o: unknown) => POST(p, o),
  },
}));
const me = { features: ['driver_app'] as string[] };
vi.mock('../../shell/AppShell', () => ({
  useMe: () => ({ data: { tenant: { yearStyle: 'BE' }, features: me.features } }),
}));

const { DriverAppSection } = await import('./DriverAppSection');

const show = (props: Partial<{ canWrite: boolean; phone: string; inactive: boolean }> = {}) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <I18nProvider lang="th">
        <DriverAppSection
          driverId="drv_1"
          phone={props.phone ?? '081-234-5678'}
          inactive={props.inactive ?? false}
          canWrite={props.canWrite ?? true}
        />
      </I18nProvider>
    </QueryClientProvider>,
  );

beforeEach(() => {
  GET.mockClear();
  DELETE.mockClear();
  POST.mockClear();
  me.features = ['driver_app'];
});

describe('drawer คนขับ → แอปคนขับ', () => {
  it('แสดงเครื่อง: รุ่น · เวอร์ชันแอป · ใช้ล่าสุด · ป้ายสถานะ · เครื่องที่เพิกถอนแสดงเหตุผล (ไม่มีปุ่มเพิกถอน)', async () => {
    show();
    const list = await screen.findByTestId('driver-app-devices');
    await within(list).findByText('Samsung SM-A155F · Android · 14');
    expect(within(list).getByText(/แอป 1\.0\.3 · ใช้ล่าสุด 1 ธ\.ค\. 2569/)).toBeInTheDocument();
    expect(within(list).getByText('ใช้งาน')).toBeInTheDocument();
    expect(within(list).getByText('เพิกถอนแล้ว')).toBeInTheDocument();
    expect(within(list).getByText(/คนขับแจ้งเครื่องหาย/)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^เพิกถอนเครื่อง / })).toHaveLength(1);
  });

  it('เพิกถอน: เหตุผลน้อยกว่า 10 ตัวกดไม่ได้ → ครบแล้วส่ง DELETE พร้อมเหตุผล', async () => {
    show();
    fireEvent.click(
      await screen.findByRole('button', { name: 'เพิกถอนเครื่อง Samsung SM-A155F · Android · 14' }),
    );
    const dlg = await screen.findByRole('dialog');
    const ok = within(dlg).getByRole('button', { name: 'เพิกถอนเครื่อง' });
    fireEvent.change(within(dlg).getByRole('textbox'), { target: { value: 'หาย' } });
    expect(ok).toBeDisabled();
    fireEvent.change(within(dlg).getByRole('textbox'), {
      target: { value: 'คนขับแจ้งเครื่องหาย' },
    });
    fireEvent.click(ok);
    await waitFor(() => expect(DELETE).toHaveBeenCalled());
    expect(DELETE.mock.calls[0]).toEqual([
      '/v1/drivers/{id}/devices/{deviceId}',
      {
        params: { path: { id: 'drv_1', deviceId: 'ddv_1' } },
        body: { reason: 'คนขับแจ้งเครื่องหาย' },
      },
    ]);
    expect(await screen.findByText('เพิกถอนเครื่องแล้ว')).toBeInTheDocument();
  });

  it('ส่งลิงก์ติดตั้งแอปทาง SMS (Idempotency-Key) · ไม่มี add-on/ไม่มีสิทธิ์/เบอร์บ้าน/ปิดใช้งาน = ไม่มีปุ่ม', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'ส่งลิงก์ติดตั้งแอป' }));
    await waitFor(() => expect(POST).toHaveBeenCalled());
    const [path, opts] = POST.mock.calls[0]! as [
      string,
      { body: unknown; headers: Record<string, string> },
    ];
    expect(path).toBe('/v1/drivers/{id}/app-install-link');
    expect(opts.body).toEqual({ channel: 'sms' });
    expect(opts.headers['Idempotency-Key']).toMatch(/[0-9a-f-]{36}/);
    expect(await screen.findByText('กำลังส่งลิงก์ติดตั้งแอปทาง SMS')).toBeInTheDocument();
  });

  it.each([
    ['ไม่มี add-on', { features: [] as string[] }, {}],
    ['ไม่มีสิทธิ์แก้', {}, { canWrite: false }],
    ['เบอร์บ้าน', {}, { phone: '02-123-4567' }],
    ['คนขับปิดใช้งาน', {}, { inactive: true }],
  ])('%s → ไม่มีปุ่มส่งลิงก์', async (_n, m, props) => {
    if ('features' in m) me.features = m.features!;
    show(props);
    await screen.findByText('Samsung SM-A155F · Android · 14');
    expect(screen.queryByRole('button', { name: 'ส่งลิงก์ติดตั้งแอป' })).toBeNull();
  });
});
