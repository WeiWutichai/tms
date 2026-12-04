import type { Schemas } from '@tms/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, unwrap } from '../../api';

/** P2D-ST6-T05 กระดานติดตามรถ (`GET /v1/tracking/vehicles`) — อัปเดตอัตโนมัติทุก 30 วินาที (ต้นแบบ setInterval 30000) */
export function useTrackingBoard(auto: boolean) {
  return useQuery({
    queryKey: ['tracking', 'vehicles'],
    queryFn: () => unwrap(api.GET('/v1/tracking/vehicles')),
    refetchInterval: auto ? 30_000 : false,
    staleTime: 10_000,
  });
}

type Pos = Schemas['TrackedPositionDto'];
export interface Trail {
  items: Pos[];
  plannedRoute: Schemas['TripPositionsDto']['plannedRoute'];
}
/** เผื่อย้อนเวลารับ (คำขอที่ commit ช้ากว่าการอ่าน) — ซ้ำตัดด้วย (occurredAt, source) */
const OVERLAP_MS = 60_000;
const MAX_PAGES = 20;
const keyOf = (p: Pos) => `${p.occurredAt}|${p.source}`;

async function pages(tripId: string, receivedAfter?: string) {
  const out: Pos[] = [];
  let cursor: string | undefined;
  let plannedRoute: Trail['plannedRoute'] = null;
  for (let i = 0; i < MAX_PAGES; i++) {
    const r = await unwrap(
      api.GET('/v1/trips/{id}/positions', {
        params: { path: { id: tripId }, query: { limit: 5000, cursor, receivedAfter } },
      }),
    );
    plannedRoute = r.plannedRoute;
    out.push(...r.data);
    if (!r.hasMore || !r.nextCursor) break;
    cursor = r.nextCursor;
  }
  return { out, plannedRoute };
}

/**
 * เส้นวิ่งจริงของเที่ยวที่เลือก (`GET /v1/trips/{id}/positions`) — ตำแหน่งที่เก็บจริงเท่านั้น (EXE-016)
 * ครั้งแรกดึงทุกหน้า (cursor) · รอบถัดไป (ทุก 30 วิ) ดึง**เฉพาะส่วนเพิ่ม** ด้วย `receivedAfter` แล้วรวมกับของเดิม (review 5 ธ.ค.)
 */
export function useTripTrail(tripId: string | null, auto: boolean) {
  const qc = useQueryClient();
  const key = ['tracking', 'trail', tripId];
  return useQuery({
    queryKey: key,
    enabled: !!tripId,
    queryFn: async (): Promise<Trail> => {
      const prev = qc.getQueryData<Trail>(key);
      if (!prev) {
        const { out, plannedRoute } = await pages(tripId!);
        return { items: out, plannedRoute };
      }
      const mark = prev.items.reduce((m, p) => Math.max(m, Date.parse(p.receivedAt)), 0);
      const since = mark ? new Date(mark - OVERLAP_MS).toISOString() : undefined;
      const { out, plannedRoute } = await pages(tripId!, since);
      const seen = new Set(prev.items.map(keyOf));
      const add = out.filter((p) => !seen.has(keyOf(p)));
      const items = add.length
        ? [...prev.items, ...add].sort(
            (a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt),
          )
        : prev.items;
      return { items, plannedRoute };
    },
    refetchInterval: auto ? 30_000 : false,
    staleTime: 10_000,
  });
}
