import Constants from 'expo-constants';

/**
 * ฐาน URL ของ API (ไม่รวม /v1 — path ใน @tms/contracts มี /v1 แล้ว)
 * ลำดับ: EXPO_PUBLIC_API_BASE_URL (ฝังตอน start/build) → app.json expo.extra.apiBaseUrl
 * release ต้องเป็น https (ไม่งั้น ConfigError) · ไม่ตั้งทั้งสอง: dev (__DEV__) = API ในเครื่องพอร์ต 4410 ผ่าน 10.0.2.2 (emulator Android เข้าเครื่อง host)
 *               release = ConfigError ตอนเปิดแอป (ไม่เดา URL — index.ts เรียก assertConfig ก่อนลงทะเบียนแอป)
 */
export const DEV_API_BASE_URL = 'http://10.0.2.2:4410';

export class ConfigError extends Error {
  override name = 'ConfigError';
}

export function resolveApiBaseUrl(
  env: string | undefined = process.env.EXPO_PUBLIC_API_BASE_URL,
  extra: unknown = Constants.expoConfig?.extra?.apiBaseUrl,
  dev: boolean = __DEV__,
): string {
  const v = env || (typeof extra === 'string' ? extra : '');
  if (v) {
    // release ส่ง token/ข้อมูลคนขับ — บังคับ https (http ได้เฉพาะ dev เช่น 10.0.2.2)
    if (!dev && !/^https:\/\//i.test(v)) {
      throw new ConfigError(`API base URL must use https in release builds: ${v}`);
    }
    return v.replace(/\/+$/, '');
  }
  if (dev) return DEV_API_BASE_URL;
  throw new ConfigError(
    'API base URL is not configured: set EXPO_PUBLIC_API_BASE_URL (or app.json expo.extra.apiBaseUrl) for release builds',
  );
}

/** ตรวจค่าตั้งตอนเปิดแอป — release ที่ไม่ได้ตั้งฐาน URL ล้มทันทีแทนที่จะยิง API ไปที่ผิด */
export function assertConfig(): void {
  resolveApiBaseUrl();
}

/** เวอร์ชันแอปที่ส่งใน `X-App-Version` (docs/01 §5.5) = `expo.version` ใน app.json */
export function resolveAppVersion(v: unknown = Constants.expoConfig?.version): string {
  return typeof v === 'string' && v ? v : '0.0.0';
}
