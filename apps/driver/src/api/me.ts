import type { DriverApi } from './client';
import type { DriverProfile } from './types';

/**
 * `/v1/driver/me` + ข้อความ (M18) + push token — P2D-ST6-T01/T02, P2D-ST2-T06
 * type ชื่อเดียวกับ schema ใน packages/contracts/openapi.json (ตัด `Dto`) — API-first ชุดเดียวกับเว็บ
 */

export interface DriverMonthSummary {
  month: string;
  trips: number;
  /** กม. ทศนิยม 1 ตำแหน่ง (string) */
  km: string;
  stopsDone: number;
  stopsFailed: number;
}

export interface DriverMe {
  driver: DriverProfile;
  tenant: { id: string; name: string };
  device: { id: string; remembered: boolean; trustedUntil: string };
  licenceNoMasked: string | null;
  defaultVehicleType: string | null;
  month: DriverMonthSummary;
  unreadNotifications: number;
}

export type DriverNotificationKind =
  'NEW_JOB' | 'TRIP_CHANGED' | 'TRIP_CANCELLED' | 'MESSAGE' | 'EXPENSE_RESULT' | 'DOC_EXPIRING';

export interface DriverNotificationVars {
  tripNo?: string | null;
  from?: string | null;
  to?: string | null;
  at?: string | null;
  change?: 'time' | 'route';
  stop?: string | null;
  removed?: boolean;
  no?: string;
  decision?: 'approved' | 'returned';
  reason?: string;
  expiresOn?: string;
}

export interface DriverNotification {
  id: string;
  kind: DriverNotificationKind;
  tripId: string | null;
  vars: DriverNotificationVars;
  body: string | null;
  createdAt: string;
  readAt: string | null;
}

export interface DriverNotificationList {
  data: DriverNotification[];
  unread: number;
}

export interface DriverPushTokenResult {
  registered: boolean;
  pushEnabled: boolean;
}

export function createMeApi(api: Pick<DriverApi, 'call'>) {
  return {
    async me(): Promise<DriverMe> {
      return (await api.call<DriverMe>('GET', '/v1/driver/me')).data;
    },
    async notifications(limit = 50): Promise<DriverNotificationList> {
      return (
        await api.call<DriverNotificationList>('GET', '/v1/driver/notifications', {
          query: { limit: String(limit) },
        })
      ).data;
    },
    /** ไม่ระบุ ids = อ่านทั้งหมด */
    async readNotifications(ids?: string[]): Promise<{ unread: number }> {
      return (
        await api.call<{ unread: number }>('POST', '/v1/driver/notifications/read', {
          body: ids ? { ids } : {},
        })
      ).data;
    },
    async setPushToken(token: string | null): Promise<DriverPushTokenResult> {
      return (
        await api.call<DriverPushTokenResult>('PUT', '/v1/driver/me/devices/current/push-token', {
          body: { token },
        })
      ).data;
    },
  };
}

export type MeApi = ReturnType<typeof createMeApi>;
