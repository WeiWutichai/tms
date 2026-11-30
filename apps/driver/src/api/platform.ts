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

export function createDeviceDriverApi(): DriverApi {
  return createDriverApi({
    tokens: createTokenStore(secureKv, randomUUID),
    appVersion: resolveAppVersion(),
    platform: Platform.OS === 'ios' ? 'ios' : 'android',
    newId: randomUUID,
  });
}
