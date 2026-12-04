import { useQuery } from '@tanstack/react-query';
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

/** เส้นวิ่งจริงของเที่ยวที่เลือก (`GET /v1/trips/{id}/positions`) — ตำแหน่งที่เก็บจริงเท่านั้น (EXE-016) */
export function useTripTrail(tripId: string | null, auto: boolean) {
  return useQuery({
    queryKey: ['tracking', 'trail', tripId],
    enabled: !!tripId,
    queryFn: () =>
      unwrap(api.GET('/v1/trips/{id}/positions', { params: { path: { id: tripId! } } })),
    refetchInterval: auto ? 30_000 : false,
    staleTime: 10_000,
  });
}
