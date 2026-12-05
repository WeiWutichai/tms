import type { Schemas } from '@tms/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, unwrap } from '../../api';
import type { MessageKey } from '../../i18n/th';

export type PmDue = Schemas['PmDueItemDto'];
export type PmDueStatus = PmDue['status'];
export type MaintenancePlan = Schemas['MaintenancePlanDto'];

const KEY = 'maintenance';

/** กำหนดครบ PM ทุกคัน · `vehicleId` = เฉพาะรถคันนี้ (แท็บซ่อมบำรุงในโปรไฟล์รถ) */
export function usePmDue(enabled = true, vehicleId?: string) {
  return useQuery({
    enabled,
    queryKey: [KEY, 'due', vehicleId ?? ''],
    queryFn: () =>
      unwrap(
        api.GET('/v1/maintenance-schedules/due', {
          params: { query: vehicleId ? { vehicleId } : {} },
        }),
      ),
  });
}

export function usePlans(vehicleTypeId: string | null) {
  return useQuery({
    queryKey: [KEY, 'plans', vehicleTypeId],
    enabled: !!vehicleTypeId,
    queryFn: () =>
      unwrap(
        api.GET('/v1/maintenance-plans', {
          params: { query: { vehicleTypeId: vehicleTypeId! } as never },
        }),
      ),
  });
}

/** ประเภทรถที่ใช้งานอยู่ (แท็บของตารางแผน PM — ต้นแบบ 6 ล้อ / 10 ล้อ / พ่วง / ห้องเย็น = ประเภทรถของบริษัท) */
export function useActiveVehicleTypes() {
  return useQuery({
    queryKey: ['vehicle-types', 'pm-tabs'],
    queryFn: () =>
      unwrap(
        api.GET('/v1/vehicle-types', {
          params: { query: { status: 'active', limit: 200 } as never },
        }),
      ),
  });
}

/** แถวของตารางแผน PM ในหน้า (ค่าที่พิมพ์ = ข้อความ) */
export interface PlanRow {
  id: string | null;
  version: number;
  name: string;
  km: string;
  days: string;
  warn: string;
  /** แผนที่ใช้กับทุกประเภทรถ (vehicleType = null) — แสดงป้าย "ทุกประเภท" และแก้ในแท็บประเภทรถไม่ได้ */
  allTypes?: boolean;
}

export const toRow = (p: MaintenancePlan): PlanRow => ({
  id: p.id,
  version: p.version,
  name: p.name,
  km: p.intervalKm ? String(p.intervalKm) : '',
  days: p.intervalDays ? String(p.intervalDays) : '',
  warn: String(p.leadDays),
  allTypes: p.vehicleType === null,
});

const int = (s: string) => (s.replace(/,/g, '').trim() ? Number(s.replace(/,/g, '')) : null);

/** ตรวจตามขอบเขต spec/06 FLT-D (500–500,000 กม. · 7–1,825 วัน · อย่างน้อยหนึ่งค่า · เตือน 0–365 วัน) — คืน key ข้อความผิดแถวแรก */
export function planRowError(r: PlanRow): MessageKey | null {
  const km = int(r.km);
  const days = int(r.days);
  const warn = int(r.warn);
  if (!r.name.trim()) return 'fcal.v.name';
  if (km === null && days === null) return 'fcal.v.interval';
  if (km !== null && (!Number.isInteger(km) || km < 500 || km > 500_000)) return 'fcal.v.km';
  if (days !== null && (!Number.isInteger(days) || days < 7 || days > 1825)) return 'fcal.v.days';
  if (warn === null || !Number.isInteger(warn) || warn < 0 || warn > 365) return 'fcal.v.warn';
  return null;
}

/** บันทึกแถวที่เปลี่ยน (แก้ = PATCH · แถวใหม่ = POST) ตามลำดับ */
export function useSavePlans() {
  const qc = useQueryClient();
  return useMutation({
    /**
     * ไม่ atomic (ทีละแถว) — แถวที่ไม่สำเร็จไม่หยุดแถวอื่น · คืนชื่อแถวที่บันทึกไม่สำเร็จ (หน้าแจ้งผู้ใช้)
     * แถว "ทุกประเภท" ข้าม (แก้จากแท็บประเภทรถไม่ได้)
     */
    mutationFn: async (v: {
      vehicleTypeId: string;
      rows: PlanRow[];
      before: PlanRow[];
    }): Promise<{ failed: string[] }> => {
      const failed: string[] = [];
      for (const [i, r] of v.rows.entries()) {
        if (r.allTypes) continue;
        const body = {
          intervalKm: int(r.km),
          intervalDays: int(r.days),
          leadDays: int(r.warn) ?? 0,
        };
        const b = r.id ? v.before.find((x) => x.id === r.id) : undefined;
        if (b && b.km === r.km && b.days === r.days && b.warn === r.warn) continue;
        try {
          if (r.id)
            await unwrap(
              api.PATCH('/v1/maintenance-plans/{id}', {
                params: { path: { id: r.id }, header: { 'If-Match': `"${r.version}"` } as never },
                body,
              }),
            );
          else
            await unwrap(
              api.POST('/v1/maintenance-plans', {
                body: {
                  ...body,
                  name: r.name.trim(),
                  vehicleTypeId: v.vehicleTypeId,
                  sortOrder: i,
                },
              }),
            );
        } catch {
          failed.push(r.name.trim() || '—');
        }
      }
      return { failed };
    },
    onSettled: () => qc.invalidateQueries({ queryKey: [KEY] }),
  });
}

/** ป้ายสถานะ (ต้นแบบ vFCal): เกินกำหนด = err · ครบกำหนด = warn · วางแผนแล้ว/ตามแผน = info */
export const STATUS_TONE: Record<PmDueStatus, 'err' | 'warn' | 'info'> = {
  OVERDUE: 'err',
  DUE_SOON: 'warn',
  SCHEDULED: 'info',
  OK: 'info',
};
export const TONE = {
  err: { c: '#B3322A', bg: '#FBE9E7' },
  warn: { c: '#8F5500', bg: '#FCF0DC' },
  info: { c: '#2257C4', bg: '#E9F0FA' },
} as const;
export const statusKey = (s: PmDueStatus) => `fcal.st.${s}` as MessageKey;

/** YYYY-MM-DD + n วัน */
export const addDays = (d: string, n: number) =>
  new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** ช่องของปฏิทินเดือน (เริ่มวันอาทิตย์ · ครบสัปดาห์) ของเดือนที่มี `today` */
export function monthCells(today: string): { day: string; inMonth: boolean }[] {
  const first = `${today.slice(0, 8)}01`;
  const dow = new Date(`${first}T00:00:00Z`).getUTCDay();
  const start = addDays(first, -dow);
  const [y, m] = today.split('-').map(Number) as [number, number];
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const n = Math.ceil((dow + days) / 7) * 7;
  return Array.from({ length: n }, (_, i) => {
    const day = addDays(start, i);
    return { day, inMonth: day.slice(0, 7) === today.slice(0, 7) };
  });
}

/** สัปดาห์ (อา.–ส.) ที่มี `today` */
export function weekDays(today: string): string[] {
  const dow = new Date(`${today}T00:00:00Z`).getUTCDay();
  return Array.from({ length: 7 }, (_, i) => addDays(today, i - dow));
}

/**
 * วันที่ที่ใช้วางบนปฏิทิน: วันครบกำหนด · เกินกำหนดก่อนช่วงที่แสดง → วันแรกของช่วง (ต้นแบบ vFCal `Math.max(1, …)`)
 * ประมาณวันไม่ได้ (รอบ กม. แต่ยังไม่มีอัตรา กม./วัน) → ไม่วางบนปฏิทิน (ยังอยู่ในรายการและแผง "ครบกำหนดใน 14 วัน")
 */
export function placeOn(e: PmDue, first: string): string | null {
  if (!e.effectiveDate) return null;
  return e.effectiveDate < first ? first : e.effectiveDate;
}
