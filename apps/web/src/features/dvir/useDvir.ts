import type { Schemas } from '@tms/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, idempotent, unwrap } from '../../api';
import type { MessageKey } from '../../i18n/th';

export type DvirReport = Schemas['DvirReportDto'];
export type DvirRow = Schemas['DvirDailyRowDto'];
export type DvirDaily = Schemas['DvirDailyDto'];
export type DvirCreate = Schemas['CreateDvirReportDto'];

const KEY = 'dvir';

/**
 * ผลของแถว (ต้นแบบ specDvr `res`: ผ่าน · ไม่ผ่าน · ยังไม่ตรวจ)
 * ไม่ผ่าน = ผล FAIL (มีข้อวิกฤต) · มีข้อบกพร่องไม่วิกฤต = "ผ่าน" + คอลัมน์ข้อบกพร่องสีส้ม (ต้นแบบ `res: crit ? 'ไม่ผ่าน' : 'ผ่าน'`)
 */
export type DvrRes = 'PASS' | 'FAIL' | 'NONE';
export const resOf = (r: DvirRow): DvrRes =>
  !r.report ? 'NONE' : r.report.result === 'FAIL' ? 'FAIL' : 'PASS';
export const resKey = (r: DvrRes) => `dvr.res.${r}` as MessageKey;

/** แท็บ (ต้นแบบ: ทั้งหมด · ไม่ผ่าน · ข้อบกพร่องค้าง · ยังไม่ตรวจ · ผ่าน) */
export const DVR_TABS = ['all', 'fail', 'open', 'nd', 'ok'] as const;
export type DvrTab = (typeof DVR_TABS)[number];
export const tabFn: Record<DvrTab, (r: DvirRow) => boolean> = {
  all: () => true,
  fail: (r) => resOf(r) === 'FAIL',
  open: (r) => !!r.report?.defectsOpen,
  nd: (r) => !r.report,
  ok: (r) => resOf(r) === 'PASS',
};

export interface DvrFilters {
  plate: string;
  driver: string;
  res: string;
}

/** แท็บ ∩ ตัวกรองคอลัมน์ (ทะเบียน/คนขับ = ค้นบางส่วน · ผล = ตรงค่า) — กรองในหน้า (รถทั้งบริษัทในวันเดียว) */
export function dvrFilter(rows: DvirRow[], tab: DvrTab, f: DvrFilters): DvirRow[] {
  const q = (s: string) => s.trim().toLowerCase().replace(/[\s-]/g, '');
  return rows.filter(
    (r) =>
      tabFn[tab](r) &&
      (!f.plate || q(r.vehicle.plate).includes(q(f.plate))) &&
      (!f.driver || (r.driver?.name ?? '').toLowerCase().includes(f.driver.trim().toLowerCase())) &&
      (!f.res || resOf(r) === f.res),
  );
}

export function useDvirDaily() {
  return useQuery({
    queryKey: [KEY, 'daily'],
    queryFn: () => unwrap(api.GET('/v1/dvir-reports/daily')),
  });
}

export function useDvir(id: string | null) {
  return useQuery({
    queryKey: [KEY, 'one', id],
    enabled: !!id,
    queryFn: () => unwrap(api.GET('/v1/dvir-reports/{id}', { params: { path: { id: id! } } })),
  });
}

export function useDvirTemplate(vehicleId: string) {
  return useQuery({
    queryKey: [KEY, 'template', vehicleId],
    enabled: !!vehicleId,
    queryFn: () =>
      unwrap(api.GET('/v1/dvir-reports/template', { params: { query: { vehicleId } } })),
  });
}

/** ใบเปลี่ยน → ผลประจำวัน/ใบนั้น + ใบสั่งซ่อม + ประวัติ + badge เมนู */
function invalidate(qc: ReturnType<typeof useQueryClient>) {
  void qc.invalidateQueries({ queryKey: [KEY] });
  void qc.invalidateQueries({ queryKey: ['work-orders'] });
  void qc.invalidateQueries({ queryKey: ['vehicles'] });
  void qc.invalidateQueries({ queryKey: ['history'] });
}

export function useCreateDvir() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { body: DvirCreate; idempotencyKey: string }) =>
      idempotent(() =>
        api.POST('/v1/dvir-reports', {
          body: v.body,
          headers: { 'Idempotency-Key': v.idempotencyKey },
        }),
      ),
    onSuccess: () => invalidate(qc),
  });
}

/** เปิดใบสั่งซ่อม / อนุญาตออกรถ — ส่ง If-Match ตาม version ที่เห็น */
export function useDvirAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (
      v:
        | { r: DvirReport; action: 'work-order'; body: Schemas['OpenDvirWorkOrderDto'] }
        | { r: DvirReport; action: 'override'; body: Schemas['OverrideDvirReportDto'] },
    ) =>
      v.action === 'override'
        ? unwrap(
            api.POST('/v1/dvir-reports/{id}/override', {
              params: { path: { id: v.r.id } },
              headers: { 'If-Match': `"${v.r.version}"` },
              body: v.body,
            }),
          )
        : unwrap(
            api.POST('/v1/dvir-reports/{id}/work-order', {
              params: { path: { id: v.r.id } },
              headers: { 'If-Match': `"${v.r.version}"` },
              body: v.body,
            }),
          ),
    onSuccess: () => invalidate(qc),
  });
}
