import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { queryClient } from '../api';
import { I18nProvider } from '../i18n';

/** P1-ST3-T06 Console การเงิน แท็บ "ค้างชำระ" — การ์ดช่วงอายุหนี้ + ตารางตามต้นแบบ + ปุ่มส่งเตือน (เหตุผล) */
type Call = { method: string; path: string; body?: unknown };
const calls: Call[] = [];
let role = 'BILLING';
let failRemind = false;
const ok = (data: unknown) =>
  Promise.resolve({ data, response: new Response(null, { status: 200 }) });

const AGING = {
  asOf: '2026-11-29',
  total: '10690.95',
  buckets: [
    { key: 'd1', fromDay: 0, toDay: 7, amount: '1000.00', count: 1 },
    { key: 'd2', fromDay: 8, toDay: 21, amount: '7190.40', count: 1 },
    { key: 'd3', fromDay: 22, toDay: 60, amount: '0.00', count: 0 },
    { key: 'd4', fromDay: 61, toDay: null, amount: '2500.55', count: 1 },
  ],
  data: [
    {
      tenantId: 'ten_a',
      tenantName: 'นครปฐมเอ็กซ์เพรส',
      status: 'suspended',
      daysOverdue: 62,
      outstanding: '3500.55',
      invoiceCount: 2,
      remindersSent: 3,
      lastReminderAt: '2026-11-28T01:00:00.000Z',
    },
    {
      tenantId: 'ten_b',
      tenantName: 'สยามโลจิสติกส์',
      status: 'past_due',
      daysOverdue: 10,
      outstanding: '7190.40',
      invoiceCount: 1,
      remindersSent: 0,
      lastReminderAt: null,
    },
  ],
};

vi.mock('./session', async (orig) => {
  const real = await orig<typeof import('./session')>();
  const GET = (path: string) => {
    calls.push({ method: 'GET', path });
    if (path === '/v1/platform/dunning/aging') return ok(AGING);
    if (path === '/v1/platform/tenants/{id}')
      return ok({
        id: 'ten_b',
        name: 'สยามโลจิสติกส์',
        status: 'past_due',
        planCode: 'std',
        vehicleQuota: 10,
        users: 1,
        createdAt: '2026-01-01T00:00:00.000Z',
        members: [],
        statusHistory: [],
      });
    return ok({ data: [] });
  };
  const POST = (path: string, opts?: { body?: unknown }) => {
    calls.push({ method: 'POST', path, body: opts?.body });
    if (failRemind)
      return Promise.resolve({
        error: {
          code: 'validation_failed',
          status: 422,
          errors: [{ field: 'tenantId', code: 'no_overdue_invoice', message: 'x' }],
        },
        response: new Response(null, { status: 422 }),
      });
    return ok({ tenantId: 'ten_b', recipients: 2, sentAt: '2026-11-29T03:00:00.000Z' });
  };
  return {
    ...real,
    consoleApi: { GET, POST },
    useStaff: () => ({ data: { id: 'x', role, name: 'สุดา พึ่งทอง', email: 's@i.th' } }),
  };
});

const { FinancePage } = await import('./Finance');

function mount() {
  queryClient.clear();
  return render(
    <QueryClientProvider client={queryClient}>
      <I18nProvider lang="th">
        <MemoryRouter initialEntries={['/console/finance?tab=aging']}>
          <FinancePage />
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

describe('Console: ค้างชำระ (P1-ST3-T06)', () => {
  beforeEach(() => {
    calls.length = 0;
    role = 'BILLING';
    failRemind = false;
  });

  it('การ์ดยอดตามช่วง 0–7 / 8–21 / 22–60 / > 60 วัน + ตารางคอลัมน์ตามต้นแบบ', async () => {
    mount();
    await screen.findByText('นครปฐมเอ็กซ์เพรส');
    expect(screen.getByText('ค้าง 0–7 วัน')).toBeTruthy();
    expect(screen.getByText('ค้าง 8–21 วัน')).toBeTruthy();
    expect(screen.getByText('ค้าง 22–60 วัน')).toBeTruthy();
    expect(screen.getByText('ค้างเกิน 60 วัน')).toBeTruthy();
    expect(screen.getByText('฿2,500.55')).toBeTruthy();
    expect(screen.getByText('ค้างชำระรวม ฿10,690.95 · 2 ราย')).toBeTruthy();
    const tab = screen.getByRole('tab', { name: /ค้างชำระ/ });
    expect(tab.getAttribute('aria-selected')).toBe('true');
    expect(tab.textContent).toBe('ค้างชำระ2');
    const head = within(screen.getByRole('table')).getAllByRole('row')[0]!;
    expect(head.textContent).toBe('ลูกค้าค้าง (วัน)ยอดค้างสถานะเตือนแล้ว');
    const a = screen.getByText('นครปฐมเอ็กซ์เพรส').closest('tr')!;
    expect(a.textContent).toBe('นครปฐมเอ็กซ์เพรส623,500.55ระงับ3 ครั้งส่งเตือน');
    expect(screen.getByText('สยามโลจิสติกส์').closest('tr')!.textContent).toContain('—');
  });

  it('ส่งเตือน: dialog เหตุผล ≥ 10 ตัว → POST /v1/platform/dunning/reminders + toast', async () => {
    mount();
    await screen.findByText('สยามโลจิสติกส์');
    const row = screen.getByText('สยามโลจิสติกส์').closest('tr')!;
    fireEvent.click(within(row).getByRole('button', { name: 'ส่งเตือน' }));
    const dlg = await screen.findByRole('dialog');
    expect(dlg.textContent).toContain('ส่งเตือนชำระ · สยามโลจิสติกส์');
    expect(dlg.textContent).toContain('฿7,190.40');
    const ok = within(dlg).getByRole('button', { name: 'ส่งเตือน' }) as HTMLButtonElement;
    expect(ok.disabled).toBe(true);
    fireEvent.change(within(dlg).getByRole('textbox'), {
      target: { value: 'ลูกค้าขอให้ส่งอีเมลเตือนอีกครั้ง' },
    });
    fireEvent.click(ok);
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST')).toEqual({
        method: 'POST',
        path: '/v1/platform/dunning/reminders',
        body: { tenantId: 'ten_b', reason: 'ลูกค้าขอให้ส่งอีเมลเตือนอีกครั้ง' },
      }),
    );
    expect((await screen.findByRole('status')).textContent).toBe(
      'ส่งอีเมลและแจ้งเตือนในแอปเตือนชำระ สยามโลจิสติกส์ แล้ว',
    );
  });

  it('ไม่มีใบเลยกำหนดแล้ว (422 no_overdue_invoice) → ข้อความเฉพาะ + โหลดรายการค้างชำระใหม่', async () => {
    failRemind = true;
    mount();
    await screen.findByText('สยามโลจิสติกส์');
    const row = screen.getByText('สยามโลจิสติกส์').closest('tr')!;
    fireEvent.click(within(row).getByRole('button', { name: 'ส่งเตือน' }));
    const dlg = await screen.findByRole('dialog');
    fireEvent.change(within(dlg).getByRole('textbox'), {
      target: { value: 'ลูกค้าขอให้ส่งอีเมลเตือนอีกครั้ง' },
    });
    const before = calls.filter((c) => c.path === '/v1/platform/dunning/aging').length;
    fireEvent.click(within(dlg).getByRole('button', { name: 'ส่งเตือน' }));
    expect(
      await within(dlg).findByText(
        'ลูกค้ารายนี้ไม่มีใบแจ้งหนี้ค่าบริการที่เลยกำหนดแล้ว — ไม่ต้องส่งเตือน',
      ),
    ).toBeTruthy();
    await waitFor(() =>
      expect(calls.filter((c) => c.path === '/v1/platform/dunning/aging').length).toBeGreaterThan(
        before,
      ),
    );
  });

  it('คลิกแถว → drawer ลูกค้าแท็บใบแจ้งหนี้ซ้อนบนหน้าการเงิน · ปิดแล้วกลับแท็บค้างชำระ', async () => {
    mount();
    fireEvent.click(await screen.findByText('สยามโลจิสติกส์'));
    const drawer = await screen.findByRole('dialog', { name: 'สยามโลจิสติกส์' });
    expect(
      within(drawer).getByRole('tab', { name: 'ใบแจ้งหนี้' }).getAttribute('aria-selected'),
    ).toBe('true');
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('tab', { name: /ค้างชำระ/ }).getAttribute('aria-selected')).toBe(
      'true',
    );
  });

  it('SUPPORT: ดูได้ · กดส่งเตือนไม่ได้ (แจ้งเฉพาะ finance / owner)', async () => {
    role = 'SUPPORT';
    mount();
    await screen.findByText('สยามโลจิสติกส์');
    const row = screen.getByText('สยามโลจิสติกส์').closest('tr')!;
    fireEvent.click(within(row).getByRole('button', { name: 'ส่งเตือน' }));
    expect((await screen.findByRole('status')).textContent).toBe('เฉพาะ finance / owner');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });
});
