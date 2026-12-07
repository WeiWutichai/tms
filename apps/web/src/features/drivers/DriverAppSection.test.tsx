import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
const privacy = {
  data: { status: 'none', currentVersion: '1.bbbbbbbbbbbb', latest: null } as Record<
    string,
    unknown
  >,
};
const qrState = { latest: null as null | Record<string, unknown> };
const GET = vi.fn((path: string) =>
  ok(
    path === '/v1/drivers/{id}/app-login-code'
      ? qrState
      : path === '/v1/drivers/{id}/privacy-acknowledgement'
        ? privacy.data
        : path === '/v1/messages/channels'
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
const me = { features: ['driver_app'] as string[], scopes: [] as string[] };
vi.mock('../../shell/AppShell', () => ({
  useMe: () => ({
    data: { tenant: { yearStyle: 'BE' }, features: me.features, scopes: me.scopes },
  }),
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
          name="สมชาย ใจดี"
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
  qrState.latest = null;
  me.scopes = [];
});
afterEach(() => vi.useRealTimers());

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

  it.each([
    ['none', null, 'ยังไม่รับทราบ', /ยังไม่มีบันทึกจากแอป/],
    [
      'acknowledged',
      { noticeVersion: '1.bbbbbbbbbbbb', acknowledgedAt: '2026-12-01T03:14:00.000Z' },
      'รับทราบแล้ว',
      /ฉบับ 1\.bbbbbbbbbbbb · รับทราบ 1 ธ\.ค\. 2569/,
    ],
    [
      'acknowledged',
      { noticeVersion: '1.bbbbbbbbbbbb', acknowledgedAt: '2027-05-01T03:14:00.000Z' },
      'รับทราบแล้ว',
      /รับทราบ 1 พ\.ค\. 2570.* \(เวลาในเครื่อง\) · ระบบได้รับ 2 ธ\.ค\. 2569/,
    ],
    [
      'outdated',
      { noticeVersion: '1.aaaaaaaaaaaa', acknowledgedAt: null },
      'รอรับทราบฉบับใหม่',
      /ฉบับ 1\.aaaaaaaaaaaa · ไม่ทราบเวลาที่รับทราบ · ระบบได้รับ 2 ธ\.ค\. 2569/,
    ],
    [
      'outdated',
      { noticeVersion: null, acknowledgedAt: '2026-12-01T03:14:00.000Z' },
      'รอรับทราบฉบับใหม่',
      /ข้อความแม่แบบในแอป/,
    ],
  ])('ประกาศความเป็นส่วนตัว: %s (อ่านอย่างเดียว)', async (status, latest, pill, sub) => {
    privacy.data = {
      status,
      currentVersion: '1.bbbbbbbbbbbb',
      latest: latest && { receivedAt: '2026-12-02T03:14:00.000Z', ...latest },
    };
    show({ canWrite: false });
    const row = await screen.findByTestId('driver-privacy-ack');
    expect(within(row).getByText('ประกาศความเป็นส่วนตัว')).toBeInTheDocument();
    expect(within(row).getByText(pill)).toBeInTheDocument();
    expect(within(row).getByText(sub)).toBeInTheDocument();
    expect(within(row).queryByRole('button')).toBeNull();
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

/** D-85 QR เข้าแอปคนขับ */
describe('drawer คนขับ → สร้าง QR เข้าแอป', () => {
  const codes = ['40718265', '11112222'];
  let n = 0;
  let ttl = 600;
  beforeEach(() => {
    n = 0;
    ttl = 600;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    POST.mockImplementation((p: string) =>
      Promise.resolve({
        data:
          p === '/v1/drivers/{id}/app-login-code'
            ? {
                id: `dlc_${n + 1}`,
                qrPayload: `TMSDRV1:${'x'.repeat(43)}`,
                loginCode: codes[n++],
                expiresAt: '2020-01-01T00:00:00.000Z', // นาฬิกาเครื่องเพี้ยน — ต้องนับจาก expiresInSeconds
                expiresInSeconds: ttl,
              }
            : { id: 'msg_1', status: 'queued' },
        response: { ok: true, status: 201 },
      } as never),
    );
  });
  const open = async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'สร้าง QR เข้าแอป' }));
    return screen.findByTestId('driver-qr');
  };

  it('แสดง QR + รหัส 8 หลัก + นับถอยหลัง · ไม่ส่ง Idempotency-Key · หมดเวลาแล้วซ่อนทั้งคู่ · สร้างใหม่ได้', async () => {
    const d = await open();
    expect(await within(d).findByRole('img', { name: /QR เข้าแอปคนขับ/ })).toBeInTheDocument();
    expect(within(d).getByTestId('driver-qr-code')).toHaveTextContent('4071 8265');
    expect(within(d).getByText(/สมชาย ใจดี/)).toBeInTheDocument();
    expect(within(d).getByRole('timer')).toHaveTextContent(/ใช้ได้อีก (10:00|9:59) นาที/);
    expect(POST.mock.calls[0]).toEqual([
      '/v1/drivers/{id}/app-login-code',
      { params: { path: { id: 'drv_1' } } },
    ]);
    await act(() => vi.advanceTimersByTimeAsync(601_000));
    expect(within(d).getByText('QR หมดอายุแล้ว')).toBeInTheDocument();
    expect(within(d).queryByRole('img')).toBeNull();
    expect(within(d).queryByTestId('driver-qr-code')).toBeNull();
    expect(d.innerHTML).not.toContain('4071');
    fireEvent.click(within(d).getByRole('button', { name: 'สร้าง QR ใหม่' }));
    expect(await within(d).findByTestId('driver-qr-code')).toHaveTextContent('1111 2222');
  });

  it('คนขับสแกนแล้ว → ขึ้นเข้าแอปแล้ว + รุ่นเครื่อง + โหลดรายการเครื่องใหม่', async () => {
    const d = await open();
    await within(d).findByTestId('driver-qr-code');
    const before = GET.mock.calls.filter((c) => c[0] === '/v1/drivers/{id}/devices').length;
    qrState.latest = { id: 'dlc_1', status: 'used', deviceModel: 'OPPO A78' };
    await act(() => vi.advanceTimersByTimeAsync(3_500));
    expect(await within(d).findByText('คนขับเข้าแอปแล้ว')).toBeInTheDocument();
    expect(within(d).getByText('เครื่อง OPPO A78')).toBeInTheDocument();
    expect(within(d).queryByTestId('driver-qr-code')).toBeNull();
    await waitFor(() =>
      expect(GET.mock.calls.filter((c) => c[0] === '/v1/drivers/{id}/devices').length).toBe(
        before + 1,
      ),
    );
  });

  it('สแกนทันวินาทีท้าย ๆ หลังรอบถามล่าสุด → หมดเวลาแล้วยังขึ้นเข้าแอปแล้ว + โหลดรายการเครื่องใหม่', async () => {
    ttl = 2; // ถามตอนเปิด แล้วหมดเวลาก่อนรอบ 3 วิ — เหลือแค่การถามครั้งสุดท้าย
    const d = await open();
    await within(d).findByTestId('driver-qr-code');
    const asked = () =>
      GET.mock.calls.filter((c) => c[0] === '/v1/drivers/{id}/app-login-code').length;
    await waitFor(() => expect(asked()).toBe(1));
    const devices = () => GET.mock.calls.filter((c) => c[0] === '/v1/drivers/{id}/devices').length;
    const before = devices();
    qrState.latest = { id: 'dlc_1', status: 'used', deviceModel: 'OPPO A78' };
    // ทีละช่วงสั้น ๆ (แต่ละ act = render จริง) — ก้าวยาวใน act เดียว React ไม่ทันหยุดรอบ 3 วิ
    for (let i = 0; i < 25; i++) await act(() => vi.advanceTimersByTimeAsync(200));
    expect(asked()).toBe(2); // ครั้งสุดท้ายครั้งเดียว แล้วหยุดถาม
    expect(await within(d).findByText('คนขับเข้าแอปแล้ว')).toBeInTheDocument();
    await waitFor(() => expect(devices()).toBe(before + 1));
  });

  it('มีคนสร้างใบใหม่ที่อื่น → ซ่อน QR เดิม · ปิดแล้วเปิดใหม่ = ใบใหม่ · ใบใหม่ไม่ติดสถานะใบเดิม', async () => {
    const d = await open();
    await within(d).findByTestId('driver-qr-code');
    qrState.latest = { id: 'dlc_x', status: 'pending', deviceModel: null };
    await act(() => vi.advanceTimersByTimeAsync(3_500));
    expect(await within(d).findByText(/QR นี้ใช้ไม่ได้แล้ว/)).toBeInTheDocument();
    qrState.latest = { id: 'dlc_2', status: 'pending', deviceModel: null };
    fireEvent.click(within(d).getAllByRole('button', { name: 'ปิด' })[0]!);
    expect(screen.queryByTestId('driver-qr')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'สร้าง QR เข้าแอป' }));
    expect(await screen.findByTestId('driver-qr-code')).toHaveTextContent('1111 2222');
    await act(() => vi.advanceTimersByTimeAsync(6_500));
    expect(screen.getByTestId('driver-qr')).toHaveAttribute('data-phase', 'show');
  });

  it('สร้างไม่ได้ → บอกเหตุ ไม่มี QR', async () => {
    POST.mockImplementation(() =>
      Promise.resolve({
        error: { code: 'driver_carrier_use_link', status: 403 },
        response: { ok: false, status: 403 },
      } as never),
    );
    const d = await open();
    expect(await within(d).findByRole('alert')).toHaveTextContent('คนขับรถร่วมยังเข้าแอปไม่ได้');
    expect(within(d).queryByRole('img')).toBeNull();
  });

  it.each([
    ['ไม่มี add-on', { features: [] as string[] }, {}],
    ['ไม่มีสิทธิ์แก้', {}, { canWrite: false }],
    ['คนขับปิดใช้งาน', {}, { inactive: true }],
  ])('%s → ไม่มีปุ่ม', async (_n, m, props) => {
    if ('features' in m) me.features = m.features!;
    show(props);
    await screen.findByText('Samsung SM-A155F · Android · 14');
    expect(screen.queryByRole('button', { name: 'สร้าง QR เข้าแอป' })).toBeNull();
  });

  it('ฝ่ายจัดรถ (trips:dispatch ไม่มีสิทธิ์แก้) → มีปุ่ม QR เท่านั้น ไม่มีเพิกถอน/ส่งลิงก์', async () => {
    me.scopes = ['master:read', 'trips:dispatch'];
    show({ canWrite: false });
    expect(await screen.findByRole('button', { name: 'สร้าง QR เข้าแอป' })).toBeInTheDocument();
    await screen.findByText('Samsung SM-A155F · Android · 14');
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(screen.queryByRole('button', { name: /เพิกถอนเครื่อง/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'ส่งลิงก์ติดตั้งแอป' })).toBeNull();
  });

  it('เบอร์บ้าน → ยังสร้าง QR ได้ (ไม่ใช้เบอร์)', async () => {
    show({ phone: '02-123-4567' });
    expect(await screen.findByRole('button', { name: 'สร้าง QR เข้าแอป' })).toBeInTheDocument();
  });
});
