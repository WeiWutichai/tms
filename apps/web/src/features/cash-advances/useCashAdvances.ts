import type { Schemas } from '@tms/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, idempotent, unwrap } from '../../api';
import { useCursorList } from '../master/useCursorList';

export type CashAdvanceRow = Schemas['CashAdvanceSummaryRowDto'];
export type CashAdvance = Schemas['CashAdvanceDto'];
export type CashAdvanceSummary = Schemas['CashAdvanceSummaryDto'];
export type CashAdvanceExpenseInput = Schemas['CashAdvanceExpenseInput'];
export type CashAdvanceStatus = CashAdvanceRow['status'];
export type CreateCashAdvanceInput = Schemas['CreateCashAdvanceDto'];
export type CashAdvanceMovementInput = Schemas['CreateCashAdvanceMovementDto'];

/** รายการ + สรุป + drawer ใช้ key เดียว — ทำรายการแล้วโหลดใหม่พร้อมกัน */
const KEY = 'cash-advances';

export function useCashAdvanceList(filters: Record<string, string>, enabled = true) {
  return useCursorList<CashAdvanceRow>(
    KEY,
    filters,
    (query) => unwrap(api.GET('/v1/cash-advances', { params: { query: query as never } })),
    { sort: '-createdAt', enabled },
  );
}

export function useCashAdvanceSummary() {
  return useQuery({
    queryKey: [KEY, 'summary'],
    queryFn: () => unwrap(api.GET('/v1/cash-advances/summary')),
  });
}

export function useCashAdvance(id: string | null) {
  return useQuery({
    queryKey: [KEY, 'one', id],
    enabled: !!id,
    queryFn: () => unwrap(api.GET('/v1/cash-advances/{id}', { params: { path: { id: id! } } })),
  });
}

const ifMatch = (version: number) => ({ 'If-Match': `"${version}"` }) as never;

export function useCreateCashAdvance() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { body: CreateCashAdvanceInput; idempotencyKey: string }) =>
      idempotent(() =>
        api.POST('/v1/cash-advances', {
          body: v.body,
          headers: { 'Idempotency-Key': v.idempotencyKey },
        }),
      ),
    onSettled: () => qc.invalidateQueries({ queryKey: [KEY] }),
  });
}

export function useSubmitCashAdvance() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; version: number; expenses: CashAdvanceExpenseInput[] }) =>
      unwrap(
        api.POST('/v1/cash-advances/{id}/submit', {
          params: { path: { id: v.id }, header: ifMatch(v.version) },
          body: { expenses: v.expenses },
        }),
      ),
    onSettled: () => qc.invalidateQueries({ queryKey: [KEY] }),
  });
}

/** อนุมัติ / ตีกลับ / ยกเลิก — เหตุผล ≥ 10 + If-Match */
export function useCashAdvanceDecision() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: {
      id: string;
      version: number;
      action: 'approve' | 'return' | 'cancel';
      reason: string;
    }) => {
      const opts = {
        params: { path: { id: v.id }, header: ifMatch(v.version) },
        body: { reason: v.reason },
      };
      return unwrap(
        v.action === 'approve'
          ? api.POST('/v1/cash-advances/{id}/approve', opts)
          : v.action === 'return'
            ? api.POST('/v1/cash-advances/{id}/return', opts)
            : api.POST('/v1/cash-advances/{id}/cancel', opts),
      );
    },
    onSettled: () => qc.invalidateQueries({ queryKey: [KEY] }),
  });
}

export function useCashAdvanceMovement() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; version: number; body: CashAdvanceMovementInput }) =>
      unwrap(
        api.POST('/v1/cash-advances/{id}/movements', {
          params: { path: { id: v.id }, header: ifMatch(v.version) },
          body: v.body,
        }),
      ),
    onSettled: () => qc.invalidateQueries({ queryKey: [KEY] }),
  });
}
