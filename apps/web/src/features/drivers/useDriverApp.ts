import type { Schemas } from '@tms/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, idempotent, unwrap } from '../../api';

/** P2D-ST2-T05 เครื่องที่คนขับใช้แอป + ส่งลิงก์ติดตั้งแอป (drawer คนขับ → ส่วน "แอปคนขับ") */
export type DriverDevice = Schemas['DriverDeviceDto'];
export type InstallChannel = Schemas['SendDriverAppInstallDto']['channel'];

const KEY = 'driver-devices';

export function useDriverDevices(driverId: string) {
  return useQuery({
    queryKey: [KEY, driverId],
    queryFn: () =>
      unwrap(api.GET('/v1/drivers/{id}/devices', { params: { path: { id: driverId } } })),
    select: (r) => r.data,
  });
}

/** การรับทราบประกาศความเป็นส่วนตัว (M10 — อ่านอย่างเดียว) */
export function useDriverPrivacy(driverId: string, on: boolean) {
  return useQuery({
    queryKey: ['driver-privacy', driverId],
    enabled: on,
    queryFn: () =>
      unwrap(
        api.GET('/v1/drivers/{id}/privacy-acknowledgement', { params: { path: { id: driverId } } }),
      ),
  });
}

/** เพิกถอนเครื่อง — เหตุผล ≥ 10 ตัว (ลง audit) */
export function useRevokeDriverDevice(driverId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { deviceId: string; reason: string }) =>
      unwrap(
        api.DELETE('/v1/drivers/{id}/devices/{deviceId}', {
          params: { path: { id: driverId, deviceId: v.deviceId } },
          body: { reason: v.reason },
        }),
      ),
    onSettled: () => void qc.invalidateQueries({ queryKey: [KEY, driverId] }),
  });
}

/** D-85 QR เข้าแอปคนขับ — ค่าลับอยู่ในหน่วยความจำของหน้านี้เท่านั้น (gcTime 0 · ไม่ส่ง Idempotency-Key) */
export type DriverLoginCode = Schemas['DriverLoginCodeDto'];

export function useCreateDriverLoginCode(driverId: string) {
  return useMutation({
    gcTime: 0,
    mutationFn: () =>
      unwrap(
        api.POST('/v1/drivers/{id}/app-login-code', { params: { path: { id: driverId } } }),
      ).then((r) => ({ ...r, at: Date.now() })),
  });
}

/** สถานะใบล่าสุดทุก 3 วินาที (key แยกต่อใบ — ใบใหม่ไม่เห็นสถานะของใบเดิม) · `on` false = หยุดถาม ค่าล่าสุดยังอยู่ */
export function useDriverLoginCodeState(driverId: string, codeId: string | null, on: boolean) {
  return useQuery({
    queryKey: ['driver-login-code', driverId, codeId],
    enabled: !!codeId && on,
    staleTime: 0,
    gcTime: 0,
    refetchInterval: (q) => {
      const l = q.state.data?.latest;
      return l && (l.id !== codeId || l.status !== 'pending') ? false : 3000;
    },
    queryFn: () =>
      unwrap(api.GET('/v1/drivers/{id}/app-login-code', { params: { path: { id: driverId } } })),
  });
}

/** คนขับเข้าแอปแล้ว → รายการเครื่องใหม่ */
export function useRefreshDriverDevices(driverId: string) {
  const qc = useQueryClient();
  return () => void qc.invalidateQueries({ queryKey: [KEY, driverId] });
}

export function useSendInstallLink(driverId: string) {
  return useMutation({
    /** key ต่อการกด 1 ครั้ง — เน็ตช้าแล้วส่งซ้ำด้วย key เดิมได้ข้อความเดียว */
    mutationFn: (v: { channel: InstallChannel; idempotencyKey: string }) =>
      idempotent(() =>
        api.POST('/v1/drivers/{id}/app-install-link', {
          params: { path: { id: driverId } },
          body: { channel: v.channel },
          headers: { 'Idempotency-Key': v.idempotencyKey },
        }),
      ),
  });
}
