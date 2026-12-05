import type { Schemas } from '@tms/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, idempotent, unwrap } from '../../api';
import type { MessageKey } from '../../i18n/th';
import { refetchOnStale } from '../master/problems';
import { useCursorList } from '../master/useCursorList';

export type Vendor = Schemas['VendorDto'];
export type VendorKind = Vendor['kinds'][number];
export type VendorCreate = Schemas['CreateVendorDto'];
export type VendorUpdate = Schemas['UpdateVendorDto'];

/** ประเภทที่หน้าเว็บเลือกได้ — ลำดับตามต้นแบบ cfVend / specVend (อู่ ร้านยาง ร้านอะไหล่ ปั๊ม ประกัน) */
export const VENDOR_TYPES: VendorKind[] = [
  'GARAGE',
  'TYRE_SHOP',
  'PARTS_SHOP',
  'FUEL_STATION',
  'INSURER',
];
export const kindKey = (k: VendorKind) => `vend.kind.${k}` as MessageKey;
/** ประเภทหลัก (ตัวแรก) — ต้นแบบมีประเภทเดียวต่อผู้ขาย */
export const mainKind = (v: Pick<Vendor, 'kinds'>): VendorKind => v.kinds[0] ?? 'OTHER';

const KEY = 'vendors';

export interface VendorFilters {
  name: string;
  kind: string;
}
/** แท็บ (ประเภท) ∩ ตัวกรองคอลัมน์ประเภท → query · ขัดกัน = null (ตารางว่าง) */
export function vendorQuery(tab: string, f: VendorFilters): Record<string, string> | null {
  if (tab !== 'all' && f.kind && f.kind !== tab) return null;
  const q: Record<string, string> = {};
  if (f.name) q.name = f.name;
  const k = tab !== 'all' ? tab : f.kind;
  if (k) q.kind = k;
  return q;
}

export function useVendorList(query: Record<string, string> | null) {
  return useCursorList<Vendor>(
    KEY,
    query ?? {},
    (q) => unwrap(api.GET('/v1/vendors', { params: { query: q as never } })),
    { enabled: query !== null, persist: 'tms.vend.page' },
  );
}

export function useVendorSummary() {
  return useQuery({
    queryKey: [KEY, 'summary'],
    queryFn: () => unwrap(api.GET('/v1/vendors/summary')),
  });
}

export function useVendor(id: string | null) {
  return useQuery({
    queryKey: [KEY, 'one', id],
    enabled: !!id,
    queryFn: () => unwrap(api.GET('/v1/vendors/{id}', { params: { path: { id: id! } } })),
  });
}

/** ผู้ขายที่เลือกเป็นอู่ภายนอกของใบสั่งซ่อมได้ (ใช้งานอยู่ · อู่/ร้านยาง/ร้านอะไหล่) */
export function useWorkshopVendors(enabled = true) {
  return useQuery({
    queryKey: [KEY, 'workshops'],
    enabled,
    queryFn: () =>
      unwrap(
        api.GET('/v1/vendors', {
          params: { query: { workshop: 'true', status: 'active', limit: 200 } as never },
        }),
      ),
  });
}

export function useCreateVendor() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { body: VendorCreate; idempotencyKey: string }) =>
      idempotent(() =>
        api.POST('/v1/vendors', {
          body: v.body,
          headers: { 'Idempotency-Key': v.idempotencyKey },
        }),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: [KEY] }),
  });
}

export function useUpdateVendor() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; version: number; body: VendorUpdate }) =>
      unwrap(
        api.PATCH('/v1/vendors/{id}', {
          params: { path: { id: v.id }, header: { 'If-Match': `"${v.version}"` } as never },
          body: v.body,
        }),
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [KEY] });
      qc.invalidateQueries({ queryKey: ['history'] });
    },
    onError: refetchOnStale(qc, KEY),
  });
}

export function useVendorStatus() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; version: number; off: boolean; reason?: string }) =>
      v.off
        ? unwrap(
            api.POST('/v1/vendors/{id}/deactivate', {
              params: { path: { id: v.id }, header: { 'If-Match': `"${v.version}"` } as never },
              body: { reason: v.reason ?? '' },
            }),
          )
        : unwrap(
            api.POST('/v1/vendors/{id}/activate', {
              params: { path: { id: v.id }, header: { 'If-Match': `"${v.version}"` } as never },
              body: {},
            }),
          ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [KEY] });
      qc.invalidateQueries({ queryKey: ['history'] });
    },
    onError: refetchOnStale(qc, KEY),
  });
}
