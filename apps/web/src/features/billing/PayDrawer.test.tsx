import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n';
import { th } from '../../i18n/th';

/**
 * review 12 ธ.ค. C-1: บันทึกรับชำระส่ง Idempotency-Key — คำตอบหายแล้วกดซ้ำ = key เดิม (server ไม่ตัดยอดซ้ำ) · บันทึกสำเร็จแล้ว = key ใหม่
 * review 12 ธ.ค. M1 (BIL-052): WHT ต่างจากที่คาดเกิน 1.00 บาท → ช่องเหตุผล (บังคับ) ก่อนส่ง
 */
let inv: Record<string, unknown> = {};
vi.mock('./useInvoices', () => ({
  useInvoice: () => ({ data: inv }),
  openIssuedPdf: vi.fn(),
}));
const POST = vi.fn();
vi.mock('../../api', async (orig) => ({
  ...(await orig<typeof import('../../api')>()),
  api: {
    GET: () => Promise.resolve({ data: { data: [] }, response: { ok: true, status: 200 } }),
    POST: (p: string, o: unknown) => POST(p, o),
  },
}));
vi.mock('../../shell/AppShell', () => ({
  useMe: () => ({ data: { scopes: ['*'], tenant: { yearStyle: 'BE' } } }),
}));

const { PayDrawer } = await import('./PayDrawer');
const { dropPaymentKey, heldPaymentKey, whtNeedsReason } = await import('./usePayments');

const base = {
  id: 'ivc_1',
  version: 2,
  status: 'ISSUED',
  overdue: false,
  invoiceNo: 'INV-00000-6912-0001',
  customer: { id: 'cus_1', legalName: 'บริษัท ลูกค้า จำกัด', code: 'C001' },
  dueDate: '2027-01-10',
  issuedAt: '2026-12-01T03:00:00.000Z',
  sellTotal: '20000.00',
  sellPaidAmount: '0.00',
  sellOutstanding: '20000.00',
  sellWhtExpected: '0.00',
  lines: [],
  pdf: null,
};
const toast = vi.fn();
const open = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <I18nProvider>
        <PayDrawer
          id="ivc_1"
          canRecord
          canReverse
          onClose={() => {}}
          onOpenInvoice={() => {}}
          onToast={toast}
        />
      </I18nProvider>
    </QueryClientProvider>,
  );
const keyOf = (call: number) =>
  (POST.mock.calls[call]![1] as { headers: Record<string, string> }).headers['Idempotency-Key'];
const bodyOf = (call: number) =>
  (POST.mock.calls[call]![1] as { body: Record<string, unknown> }).body;
const save = () => fireEvent.click(screen.getByRole('button', { name: th['pay.save'] }));
const partial = (amount: string) => {
  fireEvent.click(screen.getByRole('radio', { name: th['pay.ptype.part'] }));
  fireEvent.change(screen.getByLabelText(th['pay.f.amt']), { target: { value: amount } });
};

describe('drawer รับชำระ', () => {
  beforeEach(() => {
    POST.mockReset();
    toast.mockReset();
    inv = { ...base };
    dropPaymentKey('ivc_1');
  });

  it('C-1: คำตอบหาย → กดบันทึกซ้ำใช้ Idempotency-Key เดิม แม้ข้อมูลใบโหลดใหม่/ปิดเปิด drawer · สำเร็จหรือผู้ใช้แก้ฟอร์ม = key ใหม่', async () => {
    POST.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue({
      data: { id: 'pay_1' },
      response: { ok: true, status: 201 },
    });
    const first = open();
    partial('5000');
    save();
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
    expect(POST).toHaveBeenCalledTimes(1);
    expect(POST.mock.calls[0]![0]).toBe('/v1/payments');
    expect(keyOf(0)).toMatch(/^[0-9a-f-]{36}$/);
    expect(bodyOf(0)).toMatchObject({
      amountReceived: '5000.00',
      allocations: [{ invoiceId: 'ivc_1', amount: '5000.00' }],
    });
    // review รอบ 2: server บันทึกแล้วแต่คำตอบหาย → ข้อมูลใบโหลดใหม่ (คงค้างลด ค่าตั้งต้นเปลี่ยน) และผู้ใช้ปิด drawer แล้วเปิดใหม่
    // กดบันทึกโดยไม่แก้อะไร = key เดิม (ไม่ผูกกับเนื้อคำขอ · อยู่นอก component) → server ไม่บันทึกเป็นรายการใหม่
    first.unmount();
    inv = { ...base, sellPaidAmount: '5000.00', sellOutstanding: '15000.00', version: 3 };
    open();
    save();
    await waitFor(() => expect(POST).toHaveBeenCalledTimes(2));
    expect(keyOf(1)).toBe(keyOf(0));
    expect(bodyOf(1)).not.toEqual(bodyOf(0));
    // บันทึกสำเร็จ → การรับครั้งถัดไป = รายการใหม่ key ใหม่
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(2));
    partial('5000');
    save();
    await waitFor(() => expect(POST).toHaveBeenCalledTimes(3));
    expect(keyOf(2)).not.toBe(keyOf(0));
  });

  it('M1 (BIL-052): ไม่หัก ณ ที่จ่ายทั้งที่ใบคาดว่าจะถูกหัก → ช่องเหตุผลบังคับ · ส่ง whtDifferenceReason', async () => {
    POST.mockResolvedValue({ data: { id: 'pay_1' }, response: { ok: true, status: 201 } });
    inv = { ...base, sellWhtExpected: '200.00' };
    open();
    const reasonLabel = th['pay.wht.reason'].replace('{n}', '200.00');
    // ค่าเริ่ม = หักตามที่คาด → ไม่มีช่องเหตุผล
    expect(screen.queryByLabelText(reasonLabel)).toBeNull();
    fireEvent.click(screen.getByRole('checkbox'));
    const box = screen.getByLabelText(reasonLabel);
    save();
    expect(toast).toHaveBeenLastCalledWith(th['pay.need.whtReason']);
    expect(POST).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: 'ลูกค้ายังไม่หัก ณ ที่จ่ายในงวดนี้' } });
    save();
    await waitFor(() => expect(POST).toHaveBeenCalledTimes(1));
    expect(bodyOf(0)).toMatchObject({
      amountReceived: '20000.00',
      whtAmount: '0.00',
      whtDifferenceReason: 'ลูกค้ายังไม่หัก ณ ที่จ่ายในงวดนี้',
    });
  });

  it('M1: ค่าธรรมเนียม > 0 มีช่องเหตุผล (server บังคับเมื่อเกินวงเงิน) — กรอกแล้วส่ง feeReason · server ขอเหตุผล = ข้อความเฉพาะ', async () => {
    const { ApiError } = await import('../../api');
    POST.mockResolvedValueOnce({
      error: {
        code: 'validation_failed',
        status: 422,
        title: 'x',
        errors: [{ field: 'feeReason', code: 'required', message: 'feeReason is required' }],
      },
      response: { ok: false, status: 422 },
    }).mockResolvedValue({ data: { id: 'pay_1' }, response: { ok: true, status: 201 } });
    expect(ApiError).toBeDefined();
    open();
    expect(screen.queryByLabelText(th['pay.f.feeReason'])).toBeNull();
    fireEvent.change(screen.getByLabelText(th['pay.f.fee']), { target: { value: '35' } });
    save();
    await waitFor(() => expect(toast).toHaveBeenLastCalledWith(th['pay.need.feeReason']));
    expect(bodyOf(0)).not.toHaveProperty('feeReason');
    fireEvent.change(screen.getByLabelText(th['pay.f.feeReason']), {
      target: { value: 'ธนาคารหักค่าธรรมเนียมโอนต่างธนาคาร' },
    });
    save();
    await waitFor(() => expect(POST).toHaveBeenCalledTimes(2));
    expect(bodyOf(1)).toMatchObject({
      feeAmount: '35.00',
      feeReason: 'ธนาคารหักค่าธรรมเนียมโอนต่างธนาคาร',
    });
    // ข้อมูลเปลี่ยน (เพิ่มเหตุผล) = key ใหม่
    expect(keyOf(1)).not.toBe(keyOf(0));
  });

  it('ตัวช่วย: key ค้างต่อใบจนสำเร็จหรือผู้ใช้แก้ฟอร์ม · WHT ต่างเกิน 1.00 บาทจึงต้องมีเหตุผล', () => {
    let n = 0;
    const next = () => `k${++n}`;
    expect(heldPaymentKey('ivc_9', next)).toBe('k1');
    expect(heldPaymentKey('ivc_9', next)).toBe('k1');
    expect(heldPaymentKey('ivc_8', next)).toBe('k2');
    dropPaymentKey('ivc_9');
    expect(heldPaymentKey('ivc_9', next)).toBe('k3');
    dropPaymentKey('ivc_9');
    dropPaymentKey('ivc_8');
    expect(whtNeedsReason(10000, 10000)).toBe(false);
    expect(whtNeedsReason(10100, 10000)).toBe(false);
    expect(whtNeedsReason(10101, 10000)).toBe(true);
    expect(whtNeedsReason(0, 101)).toBe(true);
  });
});
