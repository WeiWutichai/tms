import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** P1-ST3-T07 ตั้งค่า → ส่งออกข้อมูลทั้งบริษัท + แถบ cancelled + วันครบระยะเก็บใน Console */
const calls: { method: string; path: string }[] = [];
let jobs: unknown[] = [];
let me: Record<string, unknown> = {};
const res = (data: unknown) =>
  Promise.resolve({ data, error: undefined, response: new Response(null, { status: 200 }) });
vi.mock('../../api', async (orig) => {
  const real = await orig<typeof import('../../api')>();
  const handle = (method: string) => (path: string) => {
    calls.push({ method, path });
    if (path === '/v1/me') return res(me);
    if (path === '/v1/exports/tenant' && method === 'GET') return res({ data: jobs });
    if (path === '/v1/exports/tenant' && method === 'POST')
      return res({
        id: 'job_new',
        jobId: 'job_new',
        statusUrl: '/v1/exports/job_new',
        status: 'pending',
      });
    return res({});
  };
  return { ...real, api: { GET: handle('GET'), POST: handle('POST') } };
});
import { I18nProvider } from '../../i18n';
import { th } from '../../i18n/th';
import { pickBanner, StatusBanner, TENANT_EXPORT_PATH } from '../../shell/StatusBanner';
import { purgeText } from '../../console/Tenants';
import { TenantExportSection } from './TenantExport';

const job = (o: Record<string, unknown>) => ({
  id: 'job_1',
  resource: 'tenant',
  format: 'zip',
  filter: {},
  status: 'succeeded',
  progress: 100,
  rows: 10_123,
  fileName: 'company-export-20261128-0930.zip',
  bytes: 2_400_000,
  error: null,
  createdAt: '2026-11-28T02:30:00.000Z',
  finishedAt: '2026-11-28T02:31:00.000Z',
  expiresAt: '2026-12-05T02:31:00.000Z',
  ...o,
});

function wrap(ui: React.ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nProvider lang="th">
        <MemoryRouter>{ui}</MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

describe('ส่งออกข้อมูลทั้งบริษัท (P1-ST3-T07)', () => {
  beforeEach(() => {
    calls.length = 0;
    jobs = [];
    me = {
      tenant: { id: 'ten_x', status: 'active' },
      account: { dataPurgeAt: null, retentionDaysLeft: null },
      user: { roles: ['owner'] },
    };
  });

  it('ยังไม่เคยส่งออก → สถานะว่าง · กดสร้างไฟล์ → POST /v1/exports/tenant + toast', async () => {
    wrap(<TenantExportSection />);
    expect(await screen.findByText(th['tex.emptyTitle'])).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: th['tex.create'] }));
    await waitFor(() =>
      expect(calls).toContainEqual({ method: 'POST', path: '/v1/exports/tenant' }),
    );
    expect(await screen.findByText(th['tex.queued'])).toBeTruthy();
  });

  it('รายการงาน: สถานะ/ขนาด/แถว/วันหมดอายุ + ปุ่มดาวน์โหลดเฉพาะที่พร้อม · มีงานค้าง = ปุ่มสร้างกดไม่ได้', async () => {
    jobs = [
      job({
        id: 'job_2',
        status: 'running',
        progress: 40,
        rows: null,
        bytes: null,
        expiresAt: null,
      }),
      job({}),
      job({ id: 'job_0', status: 'expired' }),
    ];
    wrap(<TenantExportSection />);
    const rows = await screen.findAllByRole('row');
    expect(rows).toHaveLength(4);
    expect(within(rows[1]!).getByText('กำลังสร้าง 40%')).toBeTruthy();
    expect(within(rows[1]!).queryByRole('button')).toBeNull();
    expect(within(rows[2]!).getByText(th['tex.st.succeeded'])).toBeTruthy();
    expect(within(rows[2]!).getByText('2.3 MB')).toBeTruthy();
    expect(within(rows[2]!).getByText(/10,123 แถว/)).toBeTruthy();
    expect(within(rows[2]!).getByRole('button', { name: th['tex.download'] })).toBeTruthy();
    expect(within(rows[3]!).getByText(th['tex.st.expired'])).toBeTruthy();
    expect(within(rows[3]!).queryByRole('button')).toBeNull();
    expect(
      (screen.getByRole('button', { name: th['tex.create'] }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('cancelled: แสดงวันครบระยะเก็บ + จำนวนวันที่เหลือ', async () => {
    me = {
      tenant: { id: 'ten_x', status: 'cancelled' },
      account: { dataPurgeAt: '2027-02-26T03:00:00.000Z', retentionDaysLeft: 90 },
      user: { roles: ['owner'] },
    };
    wrap(<TenantExportSection />);
    expect(
      await screen.findByText(/บัญชีถูกยกเลิก · เก็บข้อมูลถึง .* \(อีก 90 วัน\)/),
    ).toBeTruthy();
  });

  it('แถบ cancelled: มาก่อนแถบอื่น · owner เห็นปุ่มส่งออกข้อมูล · คนอื่นไม่มีปุ่ม', () => {
    const input = {
      impersonating: false,
      status: 'cancelled',
      account: {
        trialEndsAt: null,
        trialDaysLeft: null,
        pastDueSince: null,
        readOnlyInDays: null,
        cancelAtPeriodEnd: true,
        currentPeriodEnd: null,
        vehicles: { active: 19, limit: 20 },
        accountingSoftware: null,
        dataPurgeAt: '2027-02-26T03:00:00.000Z',
        retentionDaysLeft: 90,
      },
    };
    expect(pickBanner(input)).toBe('cancelled');
    expect(TENANT_EXPORT_PATH).toBe('/settings?sec=export');
    const { unmount } = wrap(
      <StatusBanner
        input={input}
        tenantId="ten_x"
        planName="มาตรฐาน"
        canManageBilling
        canExportTenant
        yearStyle="BE"
      />,
    );
    const bn = screen.getByRole('status');
    expect(bn.getAttribute('data-banner')).toBe('cancelled');
    expect(within(bn).getByText('บัญชีถูกยกเลิก · เก็บข้อมูลถึง 26 ก.พ. 2570')).toBeTruthy();
    expect(within(bn).getByText(/^อีก 90 วัน/)).toBeTruthy();
    expect(within(bn).getByRole('button', { name: th['acctBn.btn.export'] })).toBeTruthy();
    unmount();
    wrap(
      <StatusBanner
        input={input}
        tenantId="ten_x"
        planName="มาตรฐาน"
        canManageBilling={false}
        yearStyle="BE"
      />,
    );
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('Console: วันครบระยะเก็บข้อมูล + นับถอยหลัง (งานลบปิด)', () => {
    const t = (k: string, v?: Record<string, string | number>) =>
      (th as Record<string, string>)[k]!.replace(/\{(\w+)\}/g, (_, x) => String(v?.[x] ?? ''));
    const now = Date.parse('2026-11-28T05:00:00.000Z');
    expect(purgeText('2027-02-26T03:00:00.000Z', 'th', t as never, now)).toBe(
      '26 ก.พ. 2570 (อีก 90 วัน · ยังไม่ลบข้อมูล)',
    );
    expect(purgeText('2026-11-01T03:00:00.000Z', 'th', t as never, now)).toBe(
      '1 พ.ย. 2569 (ครบแล้ว · ยังไม่ลบข้อมูล)',
    );
  });
});
