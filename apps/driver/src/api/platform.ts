import { randomUUID } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { resolveAppVersion } from '../config';
import { createDriverApi, type DriverApi } from './client';
import { createTokenStore, type SecureKv } from './session';

/**
 * ต่อชั้น API เข้ากับของจริงบนเครื่อง — expo-secure-store (Android Keystore / iOS Keychain) + UUIDv4 จาก expo-crypto
 * test ไม่ใช้ไฟล์นี้ (ใช้ createDriverApi + memoryKv + fetch ปลอม)
 */
export const secureKv: SecureKv = {
  getItemAsync: (k) => SecureStore.getItemAsync(k),
  // เปิดเครื่องแล้วครั้งแรกก็อ่านได้ (sync เบื้องหลัง) · ไม่ย้ายไปเครื่องอื่นผ่าน backup
  setItemAsync: (k, v) =>
    SecureStore.setItemAsync(k, v, {
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
    }),
  deleteItemAsync: (k) => SecureStore.deleteItemAsync(k),
};

/** token store ตัวเดียวทั้งแอป (cache เดียว — กัน 2 instance ถือ refresh token คนละตัวแล้วส่งตัวเก่าเกินช่วงผ่อนผัน) */
export const deviceTokenStore = createTokenStore(secureKv, randomUUID);

/** รุ่นเครื่อง/OS ที่แนบตอนเข้าด้วย QR (D-85 — บริษัทเห็นว่าเครื่องไหนใช้ QR) */
function deviceInfo(): { model?: string; osVersion?: string } {
  const c = Platform.constants as { Manufacturer?: string; Model?: string; Release?: string };
  const model = [c.Manufacturer, c.Model].filter(Boolean).join(' ').slice(0, 100);
  const osVersion = String(c.Release ?? Platform.Version ?? '').slice(0, 40);
  return { ...(model ? { model } : {}), ...(osVersion ? { osVersion } : {}) };
}

export function createDeviceDriverApi(): DriverApi {
  return createDriverApi({
    tokens: deviceTokenStore,
    appVersion: resolveAppVersion(),
    platform: Platform.OS === 'ios' ? 'ios' : 'android',
    newId: randomUUID,
    device: deviceInfo(),
  });
}
