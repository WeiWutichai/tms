import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { queryClient } from '../api';
import { I18nProvider } from '../i18n';

/**
 * P1-ST3-T02 Console การเงิน แท็บ "ใบแจ้งหนี้/ใบกำกับ" (ต้นแบบ Console `fin` · plan/13 R-03)
 * ตารางตามต้นแบบ · บันทึก/นำเข้า/ยกเลิก/รับชำระเฉพาะ owner + finance · ยกเลิกต้องมีเหตุผล ≥ 10 ตัว · แท็บลูกค้า "ใบแจ้งหนี้"
 */
type Call = { method: string; path: string; opts?: { params?: unknown; body?: unknown } };
const calls: Call[] = [];
let role = 'BILLING';
let stepped = true;
const ok = (data: unknown) =>
  Promise.resolve({ data, response: new Response(null, { status: 200 }) });

const inv = (o: Record<string, unknown> = {}) => ({
  id: 'pinv_1',
  tenantId: 'ten_1',
  tenantName: 'บจก. ขนส่งดี',
  number: 'INV-2611-0012',
  period: '2026-10',
  description: null,
  issueDate: '2026-11-01',
  dueDate: '2026-11-08',
  subtotal: '6720.00',
  vatAmount: '470.40',
  total: '7190.40',
  paidAmount: '0.00',
  outstanding: '7190.40',
  status: 'open',
  overdue: true,
  paidAt: null,
  voidReason: null,
  voidedAt: null,
  voidedByName: null,
  replacesInvoiceId: null,
  replacedById: null,
  hasPdf: false,
  source: 'csv',
  createdByName: 'ทีมการเงิน',
  createdAt: '2026-11-01T03:00:00.000Z',
  ...o,
});
const LIST = [
  inv(),
  inv({
    id: 'pinv_2',
    number: 'INV-2610-0009',
    status: 'paid',
    overdue: false,
    outstanding: '0.00',
    description: 'ค่าบริการ TMS ก.ย. 2569 · 20 คัน',
  }),
  inv({ id: 'pinv_3', number: 'INV-2611-0013', overdue: false, dueDate: '2026-12-08' }),
];

vi.mock('./session', async (orig) => {
  const real = await orig<typeof import('./session')>();
  const handle = (method: string) => (path: string, opts?: Call['opts']) => {
    calls.push({ method, path, opts });
    if (path === '/v1/platform/tenants')
      return ok([
        {
          id: 'ten_1',
          name: 'บจก. ขนส่งดี',
          status: 'past_due',
          planCode: 'std',
          vehicleQuota: 10,
          users: 1,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ]);
    if (path === '/v1/platform/tenants/{id}')
      return ok({
        id: 'ten_1',
        name: 'บจก. ขนส่งดี',
        status: 'past_due',
        planCode: 'std',
        vehicleQuota: 10,
        users: 1,
        createdAt: '2026-01-01T00:00:00.000Z',
        members: [],
        statusHistory: [],
      });
    if (path === '/v1/platform/dunning/aging')
      return ok({ asOf: '2026-11-29', total: '0.00', buckets: [], data: [] });
    if (path === '/v1/platform/dunning/reminders')
      return ok({ tenantId: 'ten_1', recipients: 1, sentAt: '2026-11-29T03:00:00.000Z' });
    if (path === '/v1/platform/invoices' && method === 'GET') return ok({ data: LIST });
    if (path === '/v1/platform/invoices/{id}' && method === 'GET') return ok(LIST[0]);
    if (path === '/v1/platform/invoices/{id}/void')
      return ok(inv({ status: 'void', voidReason: 'ยอดผิด', overdue: false }));
    return ok(inv());
  };
  return {
    ...real,
    consoleApi: { GET: handle('GET'), POST: handle('POST'), PUT: handle('PUT') },
    useStaff: () => ({ data: { id: 'stf_1', role, name: 'ทีม', email: 's@i.th' } }),
    // D-77: ยืนยัน 2FA ของ Console แล้ว (ไม่เปิดกล่อง step-up ก่อนยกเลิกใบ)
    consoleStepUpHeaders: () => (stepped ? { 'X-Step-Up': 'su' } : {}),
  };
});

const { FinancePage } = await import('./Finance');
const { TenantsPage } = await import('./Tenants');

function mount(url = '/console/finance') {
  queryClient.clear();
  return render(
    <QueryClientProvider client={queryClient}>
      <I18nProvider lang="th">
        <MemoryRouter initialEntries={[url]}>
          <Routes>
            <Route path="/console/finance" element={<FinancePage />} />
            <Route path="/console/tenants/:id" element={<TenantsPage />} />
          </Routes>
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

describe('Console: การเงิน — ใบแจ้งหนี้/ใบกำกับ (P1-ST3-T02)', () => {
  beforeEach(() => {
    cleanup();
    calls.length = 0;
    role = 'BILLING';
    stepped = true;
  });

  it('ตารางตามต้นแบบ: คอลัมน์ · ยอดตามเอกสาร · ป้ายสถานะ · แท็บอื่นยังไม่เปิด', async () => {
    mount();
    const table = await screen.findByRole('table');
    const heads = within(table)
      .getAllByRole('columnheader')
      .map((h) => h.textContent);
    expect(heads).toEqual(['เลขที่', 'ลูกค้า', 'รายการ', 'ก่อน VAT', 'VAT 7%', 'รวม', 'สถานะ']);
    await screen.findByText('INV-2611-0012');
    const row = screen.getByText('INV-2611-0012').closest('tr')!;
    expect(within(row).getByText('ค่าบริการ TMS ต.ค. 2569')).toBeTruthy();
    expect(within(row).getByText('7,190.40')).toBeTruthy();
    expect(within(row).getByText('ค้างชำระ')).toBeTruthy();
    const paid = screen.getByText('INV-2610-0009').closest('tr')!;
    expect(within(paid).getByText('ชำระแล้ว')).toBeTruthy();
    expect(within(paid).getByText('ค่าบริการ TMS ก.ย. 2569 · 20 คัน')).toBeTruthy();
    expect(
      within(screen.getByText('INV-2611-0013').closest('tr')!).getByText('รอชำระ'),
    ).toBeTruthy();
    expect(
      (screen.getByRole('tab', { name: 'ใบแจ้งหนี้/ใบกำกับ' }) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect((screen.getByRole('tab', { name: 'ตรวจสลิปโอน' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    // P1-ST3-T01 แท็บประมาณการอยู่หน้าเดียวกัน (?tab=est) — เปิดใช้ได้
    expect(
      (screen.getByRole('tab', { name: 'ประมาณการค่าบริการ' }) as HTMLButtonElement).disabled,
    ).toBe(false);
    // R-03: ไม่มีปุ่ม "ส่งออกรายงานภาษีขาย" ของต้นแบบ (TMS ไม่ออกใบกำกับค่าบริการ)
    expect(screen.queryByText('ส่งออกรายงานภาษีขาย')).toBeNull();
    expect(screen.getByRole('button', { name: /บันทึกใบแจ้งหนี้/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /นำเข้า CSV/ })).toBeTruthy();
  });

  it('support ดูได้แต่ไม่มีปุ่มบันทึก/ยกเลิก', async () => {
    role = 'SUPPORT';
    mount('/console/finance?inv=pinv_1');
    await screen.findByRole('dialog', { name: 'INV-2611-0012' });
    expect(screen.queryByRole('button', { name: /บันทึกใบแจ้งหนี้/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /ยกเลิกใบ/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /บันทึกรับชำระ/ })).toBeNull();
  });

  it('ยกเลิกใบ: ต้องมีเหตุผล ≥ 10 ตัว แล้วส่ง reason', async () => {
    mount('/console/finance?inv=pinv_1');
    const drawer = await screen.findByRole('dialog', { name: 'INV-2611-0012' });
    expect(within(drawer).getByText('นำเข้า CSV')).toBeTruthy(); // ที่มา
    fireEvent.click(within(drawer).getByRole('button', { name: /ยกเลิกใบ/ }));
    const dlg = await screen.findByRole('dialog', { name: 'ยกเลิกใบ INV-2611-0012' });
    const okBtn = within(dlg)
      .getAllByRole('button', { name: 'ยกเลิกใบ' })
      .at(-1) as HTMLButtonElement;
    expect(okBtn.disabled).toBe(true);
    fireEvent.change(within(dlg).getByLabelText('เหตุผล'), { target: { value: 'สั้น' } });
    expect(okBtn.disabled).toBe(true);
    fireEvent.change(within(dlg).getByLabelText('เหตุผล'), {
      target: { value: 'ยอดผิดจากระบบบัญชี ต้องออกใหม่' },
    });
    expect(okBtn.disabled).toBe(false);
    fireEvent.click(okBtn);
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/v1/platform/invoices/{id}/void')?.opts?.body).toEqual({
        reason: 'ยอดผิดจากระบบบัญชี ต้องออกใหม่',
      }),
    );
  });

  it('บันทึกใบ: ตรวจ ก่อน VAT + VAT = รวม ก่อนส่ง', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /บันทึกใบแจ้งหนี้/ }));
    const dlg = await screen.findByRole('dialog', { name: 'บันทึกใบแจ้งหนี้ค่าบริการ' });
    await waitFor(() =>
      expect(within(dlg).getByRole('option', { name: 'บจก. ขนส่งดี' })).toBeTruthy(),
    );
    const set = (l: string, v: string) =>
      fireEvent.change(within(dlg).getByLabelText(l), { target: { value: v } });
    set('ลูกค้า', 'ten_1');
    set('เลขที่ (จากระบบบัญชี)', 'INV-2611-0099');
    set('งวด (YYYY-MM)', '2026-10');
    set('วันที่ออก (YYYY-MM-DD)', '2026-11-01');
    set('วันครบกำหนด (YYYY-MM-DD)', '2026-11-08');
    set('ยอดก่อน VAT', '1,000.00');
    set('VAT ตามเอกสาร', '70.00');
    set('รวม', '1070.01');
    set('เหตุผล', 'บันทึกใบแจ้งหนี้ประจำเดือน ต.ค.');
    expect(within(dlg).getByText('ยอดก่อน VAT + VAT ต้องเท่ากับรวม')).toBeTruthy();
    set('รวม', '1070.00');
    const okBtn = within(dlg).getAllByRole('button', { name: 'บันทึกใบแจ้งหนี้' }).at(-1)!;
    fireEvent.click(okBtn);
    await waitFor(() =>
      expect(
        calls.find((c) => c.method === 'POST' && c.path === '/v1/platform/invoices')?.opts?.body,
      ).toMatchObject({
        tenantId: 'ten_1',
        number: 'INV-2611-0099',
        subtotal: '1000.00',
        vatAmount: '70.00',
        total: '1070.00',
        description: null,
      }),
    );
  });

  it('drawer ลูกค้า: แท็บ "ใบแจ้งหนี้" แสดงรายการของลูกค้า', async () => {
    mount('/console/tenants/ten_1');
    fireEvent.click(await screen.findByRole('tab', { name: 'ใบแจ้งหนี้' }));
    const list = await screen.findByTestId('tenant-invoices');
    await within(list).findByText('INV-2611-0012');
    expect(within(list).getAllByText('฿7,190.40').length).toBeGreaterThan(0);
    expect(
      calls.find((c) => c.path === '/v1/platform/invoices' && c.method === 'GET')?.opts?.params,
    ).toEqual({ query: { tenantId: 'ten_1' } });
  });

  it('P1-ST3-T06 drawer ลูกค้า แท็บใบแจ้งหนี้: ปุ่ม "ส่งเตือนชำระ" → dialog เหตุผล (ยอดค้างที่เลยกำหนด) → POST + Idempotency-Key', async () => {
    mount('/console/tenants/ten_1');
    fireEvent.click(await screen.findByRole('tab', { name: 'ใบแจ้งหนี้' }));
    await within(await screen.findByTestId('tenant-invoices')).findByText('INV-2611-0012');
    fireEvent.click(screen.getByRole('button', { name: 'ส่งเตือนชำระ' }));
    const dlg = await screen.findByRole('dialog', { name: 'ส่งเตือนชำระ · บจก. ขนส่งดี' });
    // ยอดค้างเฉพาะใบที่เลยกำหนด (ใบ 0013 ยังไม่ครบกำหนด / 0009 ชำระแล้ว)
    expect(dlg.textContent).toContain('฿7,190.40');
    fireEvent.change(within(dlg).getByLabelText('เหตุผล'), {
      target: { value: 'ลูกค้าขอให้ส่งอีเมลเตือนอีกครั้ง' },
    });
    fireEvent.click(within(dlg).getByRole('button', { name: 'ส่งเตือน' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/v1/platform/dunning/reminders')?.opts).toMatchObject({
        body: { tenantId: 'ten_1', reason: 'ลูกค้าขอให้ส่งอีเมลเตือนอีกครั้ง' },
        params: { header: { 'Idempotency-Key': expect.any(String) } },
      }),
    );
    expect((await screen.findByRole('status')).textContent).toBe(
      'ส่งอีเมลและแจ้งเตือนในแอปเตือนชำระ บจก. ขนส่งดี แล้ว',
    );
  });

  it('P1-ST3-T06 ปุ่ม "ส่งเตือนชำระ" ของ support: ทึบ + toast "เฉพาะ finance / owner" ไม่เปิด dialog', async () => {
    role = 'SUPPORT';
    mount('/console/tenants/ten_1');
    fireEvent.click(await screen.findByRole('tab', { name: 'ใบแจ้งหนี้' }));
    const b = await screen.findByRole('button', { name: 'ส่งเตือนชำระ' });
    expect(b.style.opacity).toBe('0.5');
    fireEvent.click(b);
    expect((await screen.findByRole('status')).textContent).toBe('เฉพาะ finance / owner');
    expect(calls.some((c) => c.path === '/v1/platform/dunning/reminders')).toBe(false);
  });

  it('ยกเลิกใบโดยยังไม่ยืนยัน 2FA → ขึ้นกล่องยืนยันก่อน ไม่ส่งคำขอ', async () => {
    stepped = false;
    mount('/console/finance?inv=pinv_1');
    const drawer = await screen.findByRole('dialog', { name: 'INV-2611-0012' });
    fireEvent.click(within(drawer).getByRole('button', { name: /ยกเลิกใบ/ }));
    const dlg = await screen.findByRole('dialog', { name: 'ยกเลิกใบ INV-2611-0012' });
    fireEvent.change(within(dlg).getByLabelText('เหตุผล'), {
      target: { value: 'ยอดผิดจากระบบบัญชี ต้องออกใหม่' },
    });
    fireEvent.click(within(dlg).getAllByRole('button', { name: 'ยกเลิกใบ' }).at(-1)!);
    await waitFor(() => expect(within(dlg).getAllByRole('textbox').length).toBeGreaterThan(1));
    expect(calls.some((c) => c.path === '/v1/platform/invoices/{id}/void')).toBe(false);
  });

  it('นำเข้า CSV: ปุ่ม "เลือกไฟล์" ภาษาไทยอยู่เหนือช่องเหตุผล · ไม่มีข้อความแดงก่อนผู้ใช้ทำอะไร', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /นำเข้า CSV/ }));
    const dlg = await screen.findByRole('dialog', { name: 'นำเข้าใบแจ้งหนี้จาก CSV' });
    const pick = within(dlg).getByRole('button', { name: /เลือกไฟล์/ });
    const reason = within(dlg).getByLabelText('เหตุผล');
    expect(pick.compareDocumentPosition(reason) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(dlg).queryByText('เลือกไฟล์ CSV')).toBeNull();
    expect(dlg.querySelector('input[type=file]')!.hasAttribute('hidden')).toBe(true);
    const ok = within(dlg)
      .getAllByRole('button', { name: 'นำเข้า CSV' })
      .at(-1) as HTMLButtonElement;
    expect(ok.disabled).toBe(true);
    // ไม่มีย่อหน้าหมายเหตุใต้ตาราง (ต้นแบบไม่มี — QA-2)
    expect(screen.queryByText(/TMS ไม่ออกเลขเอกสารค่าบริการเอง/)).toBeNull();
  });
});
