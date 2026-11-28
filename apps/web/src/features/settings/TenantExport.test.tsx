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
import {
  allowedWhenCancelled,
  CancelledPage,
  pickBanner,
  StatusBanner,
  TENANT_EXPORT_PATH,
} from '../../shell/StatusBanner';
import { SettingsPage } from './Settings';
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

function wrap(ui: React.ReactNode, preloadMe = false) {
  const client = new QueryClient();
  if (preloadMe) client.setQueryData(['me'], me);
  return render(
    <QueryClientProvider client={client}>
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
    // รูปข้อมูลจริงของ GET /v1/me: user.roles = ชื่อไทย · ธง owner อยู่ที่ account.canExportTenant (review B1)
    me = {
      tenant: { id: 'ten_x', status: 'active' },
      account: {
        dataPurgeAt: null,
        retentionDaysLeft: null,
        dataExportOpen: true,
        canExportTenant: true,
      },
      user: { name: 'เจ้าของ', email: 'o@x.test', roles: ['เจ้าของ'], locale: 'th' },
      scopes: ['*'],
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

  it('cancelled เลยวันครบระยะเก็บ (API dataExportOpen=false) → ปุ่มสร้างไฟล์กดไม่ได้', async () => {
    me = {
      ...me,
      tenant: { id: 'ten_x', status: 'cancelled' },
      account: {
        dataPurgeAt: '2026-11-01T03:00:00.000Z',
        retentionDaysLeft: 0,
        dataExportOpen: false,
        canExportTenant: true,
      },
    };
    wrap(<TenantExportSection />);
    await screen.findByText(th['tex.emptyTitle']);
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: th['tex.create'] }) as HTMLButtonElement).disabled,
      ).toBe(true),
    );
  });

  it('ตั้งค่า: owner ตาม canExportTenant (ไม่ใช่ชื่อ role) · บัญชียกเลิก = เหลือเมนูส่งออกอย่างเดียว', async () => {
    me = {
      ...me,
      tenant: { id: 'ten_x', status: 'cancelled' },
      account: {
        dataPurgeAt: '2027-02-26T03:00:00.000Z',
        retentionDaysLeft: 90,
        dataExportOpen: true,
        canExportTenant: true,
      },
    };
    wrap(<SettingsPage />, true);
    const nav = await screen.findByRole('navigation');
    await within(nav).findByText(th['set.menu.export']);
    expect(
      within(nav)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual([th['set.menu.billing'], th['set.menu.export']]);
    expect(await screen.findByText(th['tex.title'], { selector: 'h2' })).toBeTruthy();
  });

  it('หน้าแทนเนื้อหาเมื่อยกเลิก: owner มีปุ่มไปหน้าส่งออก · คนอื่น/เลยกำหนดไม่มีปุ่ม · เส้นทางที่ยังเข้าได้', () => {
    const acc = {
      trialEndsAt: null,
      trialDaysLeft: null,
      pastDueSince: null,
      readOnlyInDays: null,
      cancelAtPeriodEnd: false,
      currentPeriodEnd: null,
      vehicles: { active: 0, limit: 20 },
      accountingSoftware: null,
      dataPurgeAt: '2027-02-26T03:00:00.000Z',
      retentionDaysLeft: 90,
      dataExportOpen: true,
    };
    const { unmount } = wrap(<CancelledPage account={acc} canExportTenant yearStyle="BE" />);
    expect(screen.getByText(th['acctBn.cancelledPage.t'])).toBeTruthy();
    expect(
      screen.getByText(/ส่งออกข้อมูลทั้งบริษัทได้จนถึง 26 ก.พ. 2570 \(อีก 90 วัน\)/),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: th['acctBn.cancelledPage.btn'] })).toBeTruthy();
    unmount();
    const r2 = wrap(<CancelledPage account={acc} canExportTenant={false} yearStyle="BE" />);
    expect(screen.queryByRole('button')).toBeNull();
    r2.unmount();
    wrap(
      <CancelledPage account={{ ...acc, dataExportOpen: false }} canExportTenant yearStyle="BE" />,
    );
    expect(screen.getByText(/ครบระยะเก็บข้อมูลแล้ว/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    expect(allowedWhenCancelled('/settings', '?sec=export', true)).toBe(true);
    // ไม่ใช่ owner เข้าหน้าส่งออกตรง ๆ → หน้าแจ้ง (ไม่ใช่หน้าที่กดอะไรไม่ได้)
    expect(allowedWhenCancelled('/settings', '?sec=export', false)).toBe(false);
    expect(allowedWhenCancelled('/exports/job_1', '', false)).toBe(true);
    expect(allowedWhenCancelled('/billing', '', false)).toBe(true);
    expect(allowedWhenCancelled('/settings/billing', '', false)).toBe(true);
    expect(allowedWhenCancelled('/settings', '?sec=org', true)).toBe(false);
    expect(allowedWhenCancelled('/', '', true)).toBe(false);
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
        dataExportOpen: true,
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

  it('แถบ cancelled เลยวันครบระยะเก็บ: ไม่บอกว่ายังส่งออกได้ + ไม่มีปุ่ม', () => {
    wrap(
      <StatusBanner
        input={{
          impersonating: false,
          status: 'cancelled',
          account: {
            trialEndsAt: null,
            trialDaysLeft: null,
            pastDueSince: null,
            readOnlyInDays: null,
            cancelAtPeriodEnd: false,
            currentPeriodEnd: null,
            vehicles: { active: 0, limit: 20 },
            accountingSoftware: null,
            dataPurgeAt: '2026-11-01T03:00:00.000Z',
            retentionDaysLeft: 0,
            dataExportOpen: false,
          },
        }}
        tenantId="ten_x"
        planName="มาตรฐาน"
        canManageBilling
        canExportTenant
        yearStyle="BE"
      />,
    );
    const bn = screen.getByRole('status');
    expect(
      within(bn).getByText('บัญชีถูกยกเลิก · ครบระยะเก็บข้อมูลแล้วเมื่อ 1 พ.ย. 2569'),
    ).toBeTruthy();
    expect(within(bn).getByText(th['acctBn.cancelledDue.d'])).toBeTruthy();
    expect(within(bn).queryByText(/ส่งออกข้อมูลทั้งบริษัทเป็น Excel ได้/)).toBeNull();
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
