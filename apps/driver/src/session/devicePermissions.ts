import { Camera } from 'expo-camera';
import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import { Linking } from 'react-native';
import { toPermStatus, type PermissionGateway } from './permissions';

/**
 * สิทธิ์ของเครื่องจริง (Expo SDK 58) — test ไม่ใช้ไฟล์นี้ (ใช้ fakePermissions)
 * - ตำแหน่ง: `expo-location` ขอแบบ foreground ("ขณะใช้แอป") เท่านั้น — ช่วงมีเที่ยวใช้ foreground service + การแจ้งเตือน (P2D-ST6-T04 / DRV-242) ไม่ขอ background
 * - กล้อง: `expo-camera` (ใช้ถ่ายรูป POD / ใบเสร็จ / สแกน QR ในงานถัดไป) — ไม่ขอไมโครโฟน
 * - แจ้งเตือน: `expo-notifications` (Android 13+ ต้องขอ POST_NOTIFICATIONS)
 */
const get = {
  loc: () => Location.getForegroundPermissionsAsync(),
  cam: () => Camera.getCameraPermissionsAsync(),
  noti: () => Notifications.getPermissionsAsync(),
};
const req = {
  loc: () => Location.requestForegroundPermissionsAsync(),
  cam: () => Camera.requestCameraPermissionsAsync(),
  noti: () => Notifications.requestPermissionsAsync(),
};

export const devicePermissions: PermissionGateway = {
  async check(k) {
    return toPermStatus(await get[k]());
  },
  async request(k) {
    return toPermStatus(await req[k]());
  },
  openSettings: () => Linking.openSettings(),
};
