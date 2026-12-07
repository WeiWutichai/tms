import { createHash } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import {
  DRIVER_PRIVACY_KEYS,
  DRIVER_PRIVACY_TEMPLATE_VERSION,
  type SettingKey,
} from '../settings/registry';
import { readSettings } from '../settings/settings.service';

type Db = PrismaClient | Prisma.TransactionClient;

/** ค่าตั้งที่แอปคนขับใช้ (plan/14 §4.1) — ส่งใน `GET /v1/driver/today` `appSettings` */
export const DRIVER_APP_SETTING_KEYS = [
  'driverApp.offlineEnabled',
  'driverApp.offlineMaxHours',
  'driverApp.hideContactPhone',
  'driverApp.requireAcceptance',
  'driverApp.geofenceDefaultM',
  'driverApp.allowArriveOutsideGeofence',
  'driverApp.allowAdvanceRequest',
  'driverApp.allowGalleryPhotos',
  'driverApp.minAppVersion',
] as const satisfies readonly SettingKey[];

export interface DriverAppSettings {
  offlineEnabled: boolean;
  offlineMaxHours: number;
  hideContactPhone: boolean;
  requireAcceptance: boolean;
  geofenceDefaultM: number;
  allowArriveOutsideGeofence: boolean;
  allowAdvanceRequest: boolean;
  allowGalleryPhotos: boolean;
  minAppVersion: string | null;
}

export interface DriverPrivacyNotice {
  version: string;
  controllerName: string;
  dpoName: string | null;
  dpoContact: string | null;
  retention: string | null;
}

export interface DriverAppConfig {
  dispatcherPhone: string | null;
  appSettings: DriverAppSettings;
  privacyNotice: DriverPrivacyNotice;
}

export type DriverPrivacyContent = Omit<DriverPrivacyNotice, 'version'>;

/** hash 12 ตัวของข้อความประกาศ (ส่วนหลังของ `version`) — ลำดับ key คงที่ */
export function privacyContentHash(n: DriverPrivacyContent): string {
  const { controllerName, dpoName, dpoContact, retention } = n;
  return createHash('sha256')
    .update(JSON.stringify({ controllerName, dpoName, dpoContact, retention }))
    .digest('hex')
    .slice(0, 12);
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

/**
 * P2D-ST2-T05 ค่าตั้งแอปคนขับของบริษัท (ใช้ใน transaction ของคำขอ — RLS ของบริษัท)
 * - `dispatcherPhone` = `driverApp.dispatcherPhone` → ไม่ตั้ง = `tracking.contactPhone` (พฤติกรรมเดิมของ P2D-ST2-T02)
 * - ประกาศความเป็นส่วนตัว (DRV-241): ชื่อผู้ควบคุมข้อมูลไม่ตั้ง = ชื่อองค์กร · `version` = `<แม่แบบ>.<hash 12 ตัวของข้อความที่แสดงจริง>`
 *   (review: รวมชื่อองค์กรที่ใช้แทน — เปลี่ยนชื่อองค์กรแล้วข้อความเปลี่ยน = เวอร์ชันเปลี่ยน) · ข้อความเปลี่ยน → แอปขอรับทราบใหม่ (M10, P2D-ST3-T02)
 * - query เดียว (readSettings — แถว tenant_setting + tenant)
 */
export async function driverAppConfig(db: Db, tenantId: string): Promise<DriverAppConfig> {
  const keys: SettingKey[] = [
    ...DRIVER_APP_SETTING_KEYS,
    ...DRIVER_PRIVACY_KEYS,
    'driverApp.dispatcherPhone',
    'tracking.contactPhone',
    'org.name',
  ];
  const s = await readSettings(db, tenantId, keys);
  const notice = {
    controllerName: str(s['driverApp.privacyControllerName']) ?? String(s['org.name'] ?? ''),
    dpoName: str(s['driverApp.privacyDpoName']),
    dpoContact: str(s['driverApp.privacyDpoContact']),
    retention: str(s['driverApp.privacyRetention']),
  };
  return {
    dispatcherPhone: str(s['driverApp.dispatcherPhone']) ?? str(s['tracking.contactPhone']),
    appSettings: {
      offlineEnabled: s['driverApp.offlineEnabled'] !== false,
      offlineMaxHours: Number(s['driverApp.offlineMaxHours']),
      hideContactPhone: s['driverApp.hideContactPhone'] === true,
      requireAcceptance: s['driverApp.requireAcceptance'] === true,
      geofenceDefaultM: Number(s['driverApp.geofenceDefaultM']),
      allowArriveOutsideGeofence: s['driverApp.allowArriveOutsideGeofence'] !== false,
      allowAdvanceRequest: s['driverApp.allowAdvanceRequest'] === true,
      allowGalleryPhotos: s['driverApp.allowGalleryPhotos'] === true,
      minAppVersion: str(s['driverApp.minAppVersion']),
    },
    privacyNotice: {
      version: `${DRIVER_PRIVACY_TEMPLATE_VERSION}.${privacyContentHash(notice)}`,
      ...notice,
    },
  };
}
