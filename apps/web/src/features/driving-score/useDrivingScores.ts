import type { Schemas } from '@tms/contracts';
import { useQuery } from '@tanstack/react-query';
import { api, unwrap } from '../../api';

export type DrivingScore = Schemas['DrivingScoreDto'];
export type DrivingScoreList = Schemas['DrivingScoreListDto'];
export type Tier = NonNullable<DrivingScore['tier']>;

/** แท็บของต้นแบบ v4 specDs(): ทั้งหมด · ดีมาก · ปกติ · ต้องปรับปรุง */
export const TABS = ['all', 'good', 'normal', 'poor'] as const;
export type Tab = (typeof TABS)[number];

const KEY = 'driving-scores';

/** เดือนนี้ (เวลาไทย) `YYYY-MM` */
export function thisMonth(now: Date = new Date()): string {
  return new Date(now.getTime() + 7 * 3600_000).toISOString().slice(0, 7);
}
export function shiftMonth(month: string, n: number): string {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7)) - 1 + n;
  return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
}

/** คะแนนทุกคนขับของเดือน (ไม่แบ่งหน้า — 1 แถวต่อคนขับ; ตารางแบ่งหน้าฝั่งเบราว์เซอร์) */
export function useDrivingScores(month: string, opts: { driver?: string; enabled?: boolean } = {}) {
  return useQuery({
    queryKey: [KEY, month, opts.driver ?? ''],
    enabled: opts.enabled ?? true,
    queryFn: () =>
      unwrap(
        api.GET('/v1/driving-scores', {
          params: { query: { month, ...(opts.driver ? { driver: opts.driver } : {}) } },
        }),
      ),
  });
}

/** สีคะแนนตามต้นแบบ: ≥ 85 เขียว · ≥ 70 ดำ · < 70 แดง */
export const scoreColor = (s: number | null) =>
  s == null ? '#3B424C' : s >= 85 ? '#17733F' : s >= 70 ? '#101418' : '#B3322A';

/** ทศนิยม 1 ตำแหน่ง (ชั่วโมง / คะแนนที่หัก) */
export const one = (n: number) => n.toFixed(1);
/** กม. ไม่มีทศนิยม คั่นหลักพัน (ต้นแบบ this.num(km)) */
export const kmText = (km: string) => Math.round(Number(km)).toLocaleString('en-US');
