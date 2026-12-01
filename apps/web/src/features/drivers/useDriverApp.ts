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
