import type { Schemas } from '@tms/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, idempotent, unwrap } from '../../api';
import { useCursorList } from '../master/useCursorList';

export type FuelLog = Schemas['FuelLogDto'];
export type FuelSummary = Schemas['FuelLogSummaryDto'];
export type CreateFuelLogInput = Schemas['CreateFuelLogDto'];

/** รายการ + สรุป + drawer ใช้ key เดียว — ทำรายการแล้วโหลดใหม่พร้อมกัน (รวมเงินเบิกที่ผูกไว้) */
const KEY = 'fuel-logs';

export function useFuelLogList(filters: Record<string, string>, enabled = true) {
  return useCursorList<FuelLog>(
    KEY,
    filters,
    (query) => unwrap(api.GET('/v1/fuel-logs', { params: { query: query as never } })),
    { sort: '-filledAt', enabled, persist: 'tms.fuel.page' },
  );
}

export function useFuelSummary() {
  return useQuery({
    queryKey: [KEY, 'summary'],
    queryFn: () => unwrap(api.GET('/v1/fuel-logs/summary')),
  });
}

export function useFuelLog(id: string | null) {
  return useQuery({
    queryKey: [KEY, 'one', id],
    enabled: !!id,
    queryFn: () => unwrap(api.GET('/v1/fuel-logs/{id}', { params: { path: { id: id! } } })),
  });
}

const ifMatch = (version: number) => ({ 'If-Match': `"${version}"` }) as never;

export function useCreateFuelLog() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { body: CreateFuelLogInput; idempotencyKey: string }) =>
      idempotent(() =>
        api.POST('/v1/fuel-logs', {
          body: v.body,
          headers: { 'Idempotency-Key': v.idempotencyKey },
        }),
      ),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: [KEY] });
      void qc.invalidateQueries({ queryKey: ['cash-advances'] });
    },
  });
}

/** ตรวจแล้ว / แจ้งผิดปกติ — เหตุผล ≥ 10 + If-Match (version ไม่ส่ง = ทำหลายรายการจากตาราง) */
export function useFuelDecision() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: {
      id: string;
      version?: number;
      action: 'approve' | 'reject';
      reason: string;
    }) => {
      const opts = {
        params: {
          path: { id: v.id },
          ...(v.version !== undefined ? { header: ifMatch(v.version) } : {}),
        },
        body: { reason: v.reason },
      };
      return unwrap(
        v.action === 'approve'
          ? api.POST('/v1/fuel-logs/{id}/approve', opts)
          : api.POST('/v1/fuel-logs/{id}/reject', opts),
      );
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: [KEY] });
      void qc.invalidateQueries({ queryKey: ['cash-advances'] });
    },
  });
}
