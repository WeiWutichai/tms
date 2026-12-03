import type { Schemas } from '@tms/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, idempotent, unwrap } from '../../api';
import type { MessageKey } from '../../i18n/th';
import { useCursorList } from '../master/useCursorList';
import { DOC_FILE_MAX, DOC_FILE_MIME } from '../vehicles/useVehicleDocs';

export type Incident = Schemas['IncidentDto'];
export type IncidentStage = Incident['stage'];
export type IncidentCreate = Schemas['CreateIncidentDto'];
export type IncidentFileClaim = Schemas['FileIncidentClaimDto'];
export type IncidentApprove = Schemas['ApproveIncidentClaimDto'];
export type IncidentPay = Schemas['PayIncidentClaimDto'];
export type IncidentSummarize = Schemas['SummarizeIncidentDto'];
export type IncidentClose = Schemas['CloseIncidentDto'];

const KEY = 'incidents';

/**
 * แท็บของหน้า (ต้นแบบ specAcc: ทั้งหมด · สัญญาณรอยืนยัน · แจ้งเหตุ · ยื่นเคลม · ประกันอนุมัติ · ซ่อม · ปิด)
 * "สัญญาณรอยืนยัน" (GPS) ไม่แสดง — ยังไม่มีผู้ให้บริการ GPS (spec/06 FLT-200 ข้อ 4 = P1) [DECISION spec/12 §3]
 */
export const ACC_TABS = [
  'all',
  'REPORTED',
  'CLAIM_FILED',
  'INSURER_APPROVED',
  'REPAIRING',
  'CLOSED',
] as const;
export type AccTab = (typeof ACC_TABS)[number];
export const ACC_STAGES: IncidentStage[] = [
  'REPORTED',
  'CLAIM_FILED',
  'INSURER_APPROVED',
  'REPAIRING',
  'CLOSED',
];
/** ที่มาที่กรองได้ (ต้นแบบ: แอปคนขับ · สร้างเอง · GPS · ใบสั่งซ่อม — GPS ยังไม่มี) */
export const ACC_SOURCES = ['DRIVER_APP', 'WEB', 'WORK_ORDER'] as const;

export const stageKey = (s: IncidentStage) => `acc.st.${s}` as MessageKey;
export const sourceKey = (s: Incident['source']) => `acc.src.${s}` as MessageKey;
export const typeKey = (s: Incident['incidentType']) => `acc.type.${s}` as MessageKey;
export const sevKey = (s: NonNullable<Incident['severity']>) => `acc.sev.${s}` as MessageKey;
export const faultKey = (s: NonNullable<Incident['atFault']>) => `acc.fault.${s}` as MessageKey;
export const claimStKey = (s: Incident['claim']['status']) => `acc.cst.${s}` as MessageKey;
export const claimTypeKey = (s: NonNullable<Incident['claim']['claimType']>) =>
  `acc.ctype.${s}` as MessageKey;

/** ตัวกรองหน้า (ช่องคอลัมน์ของตาราง) */
export interface AccFilters {
  incidentNo: string;
  source: string;
  plate: string;
  driver: string;
  stage: string;
}

/** แท็บ ∩ ตัวกรองสถานะ → query · ขัดกันเอง = null (ตารางว่าง) */
export function accQuery(tab: AccTab, f: AccFilters): Record<string, string> | null {
  const q: Record<string, string> = {};
  for (const [k, v] of Object.entries(f)) if (v && k !== 'stage') q[k] = v;
  if (tab !== 'all' && f.stage && f.stage !== tab) return null;
  const st = tab !== 'all' ? tab : f.stage;
  if (st) q.stage = st;
  return q;
}

export function useIncidentList(query: Record<string, string> | null, persist?: string) {
  return useCursorList<Incident>(
    KEY,
    query ?? {},
    ({ sort: _sort, ...q }) => unwrap(api.GET('/v1/incidents', { params: { query: q as never } })),
    { enabled: query !== null, ...(persist ? { persist } : {}) },
  );
}

export function useIncidentSummary() {
  return useQuery({
    queryKey: [KEY, 'summary'],
    queryFn: () => unwrap(api.GET('/v1/incidents/summary')),
  });
}

export function useIncident(id: string | null) {
  return useQuery({
    queryKey: [KEY, 'one', id],
    enabled: !!id,
    queryFn: () => unwrap(api.GET('/v1/incidents/{id}', { params: { path: { id: id! } } })),
  });
}

/** เคสเปลี่ยน → รายการ/ตัวนับ/เคสนั้น + ใบสั่งซ่อม (ผูก/เปิดใหม่) + ประวัติ + badge เมนู */
function invalidate(qc: ReturnType<typeof useQueryClient>) {
  void qc.invalidateQueries({ queryKey: [KEY] });
  void qc.invalidateQueries({ queryKey: ['work-orders'] });
  void qc.invalidateQueries({ queryKey: ['history'] });
}

export function useCreateIncident() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { body: IncidentCreate; idempotencyKey: string }) =>
      idempotent(() =>
        api.POST('/v1/incidents', {
          body: v.body,
          headers: { 'Idempotency-Key': v.idempotencyKey },
        }),
      ),
    onSuccess: () => invalidate(qc),
  });
}

export type AccAction =
  'file-claim' | 'claim-approve' | 'claim-reject' | 'claim-pay' | 'summarize' | 'close';

/** การกระทำกับเคส — ส่ง If-Match ตาม version ที่เห็น (คนอื่นเปลี่ยนก่อน = 412 ให้โหลดใหม่) */
export function useIncidentAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { i: Incident; action: AccAction; body: object }) =>
      unwrap(
        api.POST(`/v1/incidents/{id}/${v.action}` as '/v1/incidents/{id}/close', {
          params: { path: { id: v.i.id } },
          headers: { 'If-Match': `"${v.i.version}"` },
          body: v.body as IncidentClose,
        }),
      ),
    onSuccess: () => invalidate(qc),
  });
}

/** ใบสั่งซ่อมอุบัติเหตุของรถคันนี้ที่ยังไม่ผูกเคส (ตัวเลือก "ผูกกับ WO-…" ในสรุปผล — ต้นแบบ openAccSum) */
export function useLinkableWorkOrders(vehicleId: string | null) {
  return useQuery({
    queryKey: ['work-orders', 'linkable', vehicleId],
    enabled: !!vehicleId,
    queryFn: () =>
      unwrap(
        api.GET('/v1/work-orders', {
          params: {
            query: { vehicleId: vehicleId!, workType: 'ACCIDENT', incidentId: 'none', limit: 50 },
          },
        }),
      ),
  });
}

/** อัปโหลดไฟล์ 1 ไฟล์ (รูปที่เกิดเหตุ = POD_PHOTO · เอกสาร = OTHER) คืน `doc_…` */
export async function uploadFile(f: File, photo: boolean): Promise<string> {
  const mime = DOC_FILE_MIME.find((m) => m === f.type);
  if (!mime || (photo && mime === 'application/pdf') || f.size > DOC_FILE_MAX || f.size === 0)
    throw new Error('bad_file');
  const doc = await unwrap(
    api.POST('/v1/documents', {
      body: { kind: photo ? 'POD_PHOTO' : 'OTHER', mime, bytes: f.size, filename: f.name },
    }),
  );
  const u = new URL(doc.uploadUrl!, location.origin);
  const up = await fetch(u.pathname + u.search, { method: 'PUT', body: f });
  if (!up.ok) throw new ApiError((await up.json()) as never);
  return doc.id;
}
