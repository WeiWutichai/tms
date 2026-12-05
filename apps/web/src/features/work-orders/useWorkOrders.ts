import type { Schemas } from '@tms/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, idempotent, unwrap } from '../../api';
import type { MessageKey } from '../../i18n/th';
import { useCursorList } from '../master/useCursorList';

export type WorkOrder = Schemas['WorkOrderDto'];
export type WorkOrderStatus = WorkOrder['status'];
export type WorkOrderCreate = Schemas['CreateWorkOrderDto'];
export type WorkOrderApprove = Schemas['ApproveWorkOrderDto'];
export type WorkOrderClose = Schemas['CloseWorkOrderDto'];
export type WorkOrderReject = Schemas['RejectWorkOrderDto'];

const KEY = 'work-orders';

/**
 * แท็บของหน้า (ต้นแบบ specWO: ทั้งหมด · แจ้งซ่อม · รออนุมัติ · กำลังซ่อม · เสร็จ · ปิดแล้ว) — สถานะตาม docs/01 §4.6:
 * REPORTED = "รออนุมัติ" (ไม่มีร่าง "แจ้งซ่อม" แยก — plan/00a §2.4.7) · APPROVED = "อนุมัติแล้ว" (รอเริ่มซ่อม) แทนแท็บแจ้งซ่อม
 * [DECISION — lead 30 พ.ย. 2569, ย้อนได้ spec/12 §3]
 */
export const WO_TABS = ['all', 'REPORTED', 'APPROVED', 'IN_PROGRESS', 'DONE', 'CLOSED'] as const;
export type WoTab = (typeof WO_TABS)[number];
/** ตัวกรองสถานะในคอลัมน์ (รวมสถานะจบ ไม่อนุมัติ / ยกเลิก) */
export const WO_STATUSES: WorkOrderStatus[] = [
  'REPORTED',
  'APPROVED',
  'IN_PROGRESS',
  'DONE',
  'CLOSED',
  'REJECTED',
  'CANCELLED',
];
/** ประเภทที่หน้าเว็บเลือกได้ (ต้นแบบ: PM · แจ้งเสีย · อุบัติเหตุ) */
export const WO_TYPES = ['PM', 'BREAKDOWN', 'ACCIDENT'] as const;

export const statusKey = (s: WorkOrderStatus) => `wo.st.${s}` as MessageKey;
export const typeKey = (s: WorkOrder['workType']) => `wo.type.${s}` as MessageKey;

/** ใบนี้ผู้ใช้ปัจจุบันเป็นผู้แจ้งไหม (docs/01 §4.6 ผู้อนุมัติ ≠ ผู้แจ้ง — ซ่อนปุ่มอนุมัติ) · actorId = uuid ของผู้ใช้ */
export function reportedByMe(w: WorkOrder, actorId: string | null | undefined): boolean {
  return !!actorId && !!w.reportedBy && w.reportedBy.id === `usr_${actorId.replace(/-/g, '')}`;
}

/** ตัวกรองหน้า (ช่องคอลัมน์ของตาราง) */
export interface WoFilters {
  woNo: string;
  plate: string;
  workType: string;
  symptom: string;
  workshop: string;
  status: string;
}
/** การ์ดที่กรองตาราง (ต้นแบบ kfs: เสร็จเดือนนี้ / ค่าซ่อมเดือนนี้) */
export type WoPeriod = '' | 'done_month' | 'cost_month';

/** แท็บ ∩ ตัวกรองสถานะ → query · ขัดกันเอง = null (ตารางว่าง) */
export function woQuery(tab: WoTab, f: WoFilters, period: WoPeriod): Record<string, string> | null {
  const q: Record<string, string> = {};
  for (const [k, v] of Object.entries(f)) if (v && k !== 'status') q[k] = v;
  if (tab !== 'all' && f.status && f.status !== tab) return null;
  const st = tab !== 'all' ? tab : f.status;
  if (st) q.status = st;
  if (period) q.period = period;
  return q;
}

export function useWorkOrderList(query: Record<string, string> | null, persist?: string) {
  return useCursorList<WorkOrder>(
    KEY,
    query ?? {},
    ({ sort: _sort, ...q }) =>
      unwrap(api.GET('/v1/work-orders', { params: { query: q as never } })),
    { enabled: query !== null, ...(persist ? { persist } : {}) },
  );
}

/** ใบสั่งซ่อมของรถคันหนึ่ง ใหม่สุดก่อน (แท็บซ่อมบำรุงในโปรไฟล์รถ — 100 ใบล่าสุด) */
export function useVehicleWorkOrders(vehicleId: string) {
  return useQuery({
    queryKey: [KEY, 'vehicle', vehicleId],
    queryFn: () =>
      unwrap(
        api.GET('/v1/vehicles/{id}/work-orders', {
          params: { path: { id: vehicleId }, query: { limit: 100 } },
        }),
      ),
  });
}

export function useWorkOrderSummary() {
  return useQuery({
    queryKey: [KEY, 'summary'],
    queryFn: () => unwrap(api.GET('/v1/work-orders/summary')),
  });
}

export function useWorkOrder(id: string | null) {
  return useQuery({
    queryKey: [KEY, 'one', id],
    enabled: !!id,
    queryFn: () => unwrap(api.GET('/v1/work-orders/{id}', { params: { path: { id: id! } } })),
  });
}

/** ใบที่คนขับแจ้งจากแอป/ลิงก์ที่ยังรออนุมัติ (ปุ่ม "แจ้งซ่อมจากคนขับ") */
export function useDriverReports(open: boolean) {
  return useQuery({
    queryKey: [KEY, 'driver-reports'],
    enabled: open,
    queryFn: () =>
      unwrap(
        api.GET('/v1/work-orders', {
          params: { query: { origin: 'DRIVER_REPORT', status: 'REPORTED', limit: 50 } },
        }),
      ),
  });
}

/** ใบเปลี่ยน → รายการ/ตัวนับ/ใบนั้น + รถ (สถานะซ่อม) + ประวัติ */
function invalidate(qc: ReturnType<typeof useQueryClient>) {
  void qc.invalidateQueries({ queryKey: [KEY] });
  void qc.invalidateQueries({ queryKey: ['vehicles'] });
  void qc.invalidateQueries({ queryKey: ['history'] });
}

export function useCreateWorkOrder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { body: WorkOrderCreate; idempotencyKey: string }) =>
      idempotent(() =>
        api.POST('/v1/work-orders', {
          body: v.body,
          headers: { 'Idempotency-Key': v.idempotencyKey },
        }),
      ),
    onSuccess: () => invalidate(qc),
  });
}

export type WoAction = 'approve' | 'reject' | 'start' | 'complete' | 'rework' | 'close' | 'cancel';

/** เปลี่ยนสถานะ — ส่ง If-Match ตาม version ที่เห็น (คนอื่นเปลี่ยนก่อน = 412 ให้โหลดใหม่) */
export function useWorkOrderAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: {
      w: WorkOrder;
      action: WoAction;
      body?: WorkOrderApprove | WorkOrderClose | WorkOrderReject | { reason: string };
    }) => {
      const params = { path: { id: v.w.id } };
      const headers = { 'If-Match': `"${v.w.version}"` };
      switch (v.action) {
        case 'approve':
          return unwrap(
            api.POST('/v1/work-orders/{id}/approve', {
              params,
              headers,
              body: v.body as WorkOrderApprove,
            }),
          );
        case 'close':
          return unwrap(
            api.POST('/v1/work-orders/{id}/close', {
              params,
              headers,
              body: v.body as WorkOrderClose,
            }),
          );
        case 'reject':
          return unwrap(
            api.POST('/v1/work-orders/{id}/reject', {
              params,
              headers,
              body: v.body as WorkOrderReject,
            }),
          );
        case 'rework':
        case 'cancel':
          return unwrap(
            api.POST(`/v1/work-orders/{id}/${v.action}`, {
              params,
              headers,
              body: v.body as { reason: string },
            }),
          );
        case 'start':
        case 'complete':
          return unwrap(api.POST(`/v1/work-orders/{id}/${v.action}`, { params, headers }));
      }
    },
    onSuccess: () => invalidate(qc),
  });
}
