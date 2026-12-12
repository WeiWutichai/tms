import type { Schemas } from '@tms/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, idempotent, unwrap } from '../../api';
import { useCursorList } from '../master/useCursorList';
import type { InvoiceSummary } from './useInvoices';

export type Payment = Schemas['PaymentDto'];
export type PaymentInput = Schemas['CreatePaymentDto'];
export type AgingReport = Schemas['AgingReportDto'];
export type AgingBucketRow = Schemas['AgingBucketDto'];

/** ใบแจ้งหนี้ + การรับชำระ ใช้ key เดียวกัน — บันทึก/กลับรายการแล้วยอดคงค้าง/สถานะใบโหลดใหม่ทุกหน้า */
const KEY = 'invoices';

/** ใบที่ออกแล้วของหน้า "รับชำระ" (ST5-T13 — ต้นแบบ payRows: ไม่รวมร่าง/ยกเลิก) */
export function useReceivableList(filters: Record<string, string>) {
  return useCursorList<InvoiceSummary>(
    KEY,
    filters,
    (query) => unwrap(api.GET('/v1/invoices', { params: { query: query as never } })),
    { sort: '-updatedAt' },
  );
}

export function usePaymentSummary() {
  return useQuery({
    queryKey: [KEY, 'payments', 'summary'],
    queryFn: () => unwrap(api.GET('/v1/payments/summary')),
  });
}

/**
 * การ์ด "อายุลูกหนี้" (ST5-T22) — ใช้เฉพาะยอดรวม/ช่วง (ไม่ขึ้นกับหน้า) จึงขอลูกค้าแค่ 1 ราย · key เดียวกับใบ → รับชำระแล้วโหลดใหม่
 */
export function useAgingSummary() {
  return useQuery({
    queryKey: [KEY, 'payments', 'aging'],
    queryFn: () => unwrap(api.GET('/v1/payments/aging', { params: { query: { limit: 1 } } })),
  });
}

/** ประวัติรับชำระของใบ (รวมที่กลับรายการ) */
export function useInvoicePayments(invoiceId: string | null | undefined) {
  return useQuery({
    queryKey: [KEY, 'payments', 'of', invoiceId],
    enabled: !!invoiceId,
    queryFn: () =>
      unwrap(
        api.GET('/v1/payments', {
          params: { query: { invoiceId: invoiceId!, limit: 200, sort: '-updatedAt' } as never },
        }),
      ),
  });
}

/**
 * บันทึกรับชำระ — ส่ง `Idempotency-Key` (review 12 ธ.ค. C-1): server บันทึกแล้วแต่คำตอบหาย แล้วผู้ใช้กดบันทึกซ้ำ = ได้รายการเดิม
 * ไม่ตัดยอดซ้ำ (รับบางส่วนไม่มีด่าน "เกินคงค้าง" ช่วย) · key มาจาก `heldPaymentKey` (คงเดิมจนสำเร็จหรือผู้ใช้แก้ฟอร์ม)
 */
export function useRecordPayment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { body: PaymentInput; idempotencyKey: string }) =>
      idempotent(() =>
        api.POST('/v1/payments', {
          body: v.body,
          headers: { 'Idempotency-Key': v.idempotencyKey },
        }),
      ),
    onSettled: () => qc.invalidateQueries({ queryKey: [KEY] }),
  });
}

/**
 * Idempotency-Key ของการบันทึกรับชำระที่ยังไม่รู้ผล — **ต่อใบแจ้งหนี้ อยู่นอก component** (review รอบ 2):
 * ออกตอนกดบันทึกครั้งแรก แล้วใช้ซ้ำจนกว่า (ก) บันทึกสำเร็จ หรือ (ข) ผู้ใช้แก้ช่องใดช่องหนึ่ง (`dropPaymentKey`)
 * ไม่ผูกกับเนื้อคำขอ — ค่าตั้งต้นที่คำนวณจากข้อมูลที่โหลดใหม่ (คงค้าง / WHT ที่เหลือ) เปลี่ยนเองได้หลังคำตอบหาย ·
 * ปิด drawer แล้วเปิดใหม่ก็ยังได้ key เดิม · key เดิม + เนื้อคำขอต่าง = server ปฏิเสธ (ไม่บันทึกซ้ำ)
 */
const pendingPaymentKeys = new Map<string, string>();
export function heldPaymentKey(
  invoiceId: string,
  newKey: () => string = () => crypto.randomUUID(),
): string {
  let key = pendingPaymentKeys.get(invoiceId);
  if (!key) {
    key = newKey();
    pendingPaymentKeys.set(invoiceId, key);
  }
  return key;
}
export function dropPaymentKey(invoiceId: string): void {
  pendingPaymentKeys.delete(invoiceId);
}

/** 1.00 บาท — spec/05 BIL-052: WHT ต่างจากที่คาดเกินค่านี้ต้องมีเหตุผล (server ตรวจซ้ำ) */
export const WHT_TOLERANCE_SATANG = 100;
/** WHT ที่บันทึก (สตางค์) ต่างจากที่คาดของใบ (คาด − ที่หักไปแล้ว) เกิน 1.00 บาท → ต้องมีเหตุผล */
export function whtNeedsReason(whtSatang: number, expectedLeftSatang: number): boolean {
  return Math.abs(whtSatang - expectedLeftSatang) > WHT_TOLERANCE_SATANG;
}

/** กลับรายการ / เช็คคืน (เหตุผล + If-Match) · เช็คผ่าน (If-Match) */
export function usePaymentAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: {
      id: string;
      version: number;
      action: 'reverse' | 'bounce' | 'clear';
      reason?: string;
    }) => {
      const opts = {
        params: { path: { id: v.id }, header: { 'If-Match': `"${v.version}"` } },
      };
      if (v.action === 'clear') return unwrap(api.POST('/v1/payments/{id}/clear', opts));
      const body = { reason: v.reason ?? '' };
      return v.action === 'reverse'
        ? unwrap(api.POST('/v1/payments/{id}/reverse', { ...opts, body }))
        : unwrap(api.POST('/v1/payments/{id}/bounce', { ...opts, body }));
    },
    onSettled: () => qc.invalidateQueries({ queryKey: [KEY] }),
  });
}
