import * as Location from 'expo-location';
import { Linking } from 'react-native';
import type { Gps } from '../offline/sync';
import type { GpsStatus, LocationGateway } from './location';

/** หาพิกัดไม่ทันใน 8 วิ = ไม่มีพิกัด (ปุ่มต้องทำงานทันทีแม้ GPS จับสัญญาณไม่ได้ — offline-first) */
const FIX_TIMEOUT_MS = 8_000;
/** ใช้ตำแหน่งล่าสุดของระบบได้ถ้าอายุไม่เกิน 1 นาที (เร็ว + ประหยัดแบต — docs/04 E2.2 GPS adaptive) */
const LAST_KNOWN_MAX_AGE_MS = 60_000;

const toGps = (p: Location.LocationObject): Gps => ({
  lat: p.coords.latitude,
  lng: p.coords.longitude,
  accuracyM: p.coords.accuracy ?? null,
});

/** ตำแหน่งของเครื่องจริง (expo-location foreground — ไม่ขอ background ในงานนี้) — test ใช้ fakeLocation */
export const deviceLocation: LocationGateway = {
  async status(): Promise<GpsStatus> {
    const perm = await Location.getForegroundPermissionsAsync();
    if (!perm.granted) return 'denied';
    return (await Location.hasServicesEnabledAsync()) ? 'on' : 'off';
  },
  async current() {
    try {
      if ((await this.status()) !== 'on') return null;
      const last = await Location.getLastKnownPositionAsync({ maxAge: LAST_KNOWN_MAX_AGE_MS });
      if (last) return toGps(last);
      const fix = Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      const timeout = new Promise<null>((r) => setTimeout(() => r(null), FIX_TIMEOUT_MS));
      const p = await Promise.race([fix, timeout]);
      return p ? toGps(p) : null;
    } catch {
      return null;
    }
  },
  async enable() {
    const perm = await Location.getForegroundPermissionsAsync();
    if (!perm.granted) {
      if (perm.canAskAgain) await Location.requestForegroundPermissionsAsync();
      else await Linking.openSettings();
      return;
    }
    try {
      // Android: หน้าต่างของระบบ "เปิดตำแหน่ง" (Google Play services) — ไม่มี/ปฏิเสธ → เปิดหน้าตั้งค่าแอป
      await Location.enableNetworkProviderAsync();
    } catch {
      await Linking.openSettings();
    }
  },
};
