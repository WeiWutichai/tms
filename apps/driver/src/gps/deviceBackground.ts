import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { Platform } from 'react-native';
import type { BackgroundLocation, GpsNotice } from './background';
import { BACKGROUND_DEFER_MS, type OsProfile, type RawFix } from './policy';

/**
 * ตำแหน่งต่อเนื่องบนเครื่องจริง (P2D-ST6-T04) — test ไม่ใช้ไฟล์นี้ (ใช้ fakeBackgroundLocation)
 *
 * [DECISION — lead 5 ธ.ค. 2569, ย้อนได้] Android: `expo-location` `startLocationUpdatesAsync` + `foregroundService`
 * (การแจ้งเตือนค้างระหว่างมีงาน — docs/04 E2.2) ใช้สิทธิ์ "ขณะใช้แอป" ที่ M10 ขอแล้ว **ไม่ขอ ACCESS_BACKGROUND_LOCATION**
 * (Android อนุญาต foreground service ชนิด location ที่เริ่มตอนแอปอยู่หน้าจอ — `app.json` ยังบล็อกสิทธิ์นี้ จึงไม่ต้องยื่น
 * คำชี้แจง background location ของ Google Play) · `killServiceOnDestroy` = ปัดแอปทิ้งแล้วหยุด (เปิดแอปใหม่ = เริ่มใหม่ถ้ายังมีเที่ยว)
 * iOS (เฟส 3): ยังไม่เปิด background mode — ใช้ `watchPositionAsync` เฉพาะตอนแอปเปิด ("While Using") · significant-change = OPEN
 */
export const GPS_TASK = 'tms-driver-gps';

let sink: ((fixes: RawFix[]) => void) | null = null;
let iosWatch: Location.LocationSubscription | null = null;

const n = (v: number | null | undefined) =>
  v === null || v === undefined || !Number.isFinite(v) || v < 0 ? null : v;

export const toFix = (l: Location.LocationObject): RawFix => ({
  lat: l.coords.latitude,
  lng: l.coords.longitude,
  accuracyM: n(l.coords.accuracy),
  speedMps: n(l.coords.speed),
  heading: n(l.coords.heading),
  atMs: l.timestamp,
});

/**
 * ต้องเรียกตอนโหลด JS (index.ts) ก่อน render — ระบบเรียก task นี้ได้แม้จอยังไม่เปิด
 * ไม่มีผู้รับ (ยังไม่มี session / JS เปิดแบบไม่มีจอ) → หยุดขอตำแหน่งเอง กันการแจ้งเตือนค้างโดยไม่มีงาน (DRV-242)
 */
export function defineGpsTask(): void {
  if (TaskManager.isTaskDefined(GPS_TASK)) return;
  TaskManager.defineTask<{ locations?: Location.LocationObject[] }>(
    GPS_TASK,
    async ({ data, error }) => {
      if (error) return;
      if (!sink) {
        await Location.stopLocationUpdatesAsync(GPS_TASK).catch(() => undefined);
        return;
      }
      sink((data?.locations ?? []).map(toFix));
    },
  );
}

const accuracy = (p: OsProfile) =>
  p.accuracy === 'high' ? Location.Accuracy.High : Location.Accuracy.Balanced;

export const deviceBackgroundLocation: BackgroundLocation = {
  async status() {
    const perm = await Location.getForegroundPermissionsAsync();
    if (!perm.granted) return 'denied';
    return (await Location.hasServicesEnabledAsync()) ? 'on' : 'off';
  },
  async start(profile: OsProfile, notice: GpsNotice) {
    if (Platform.OS !== 'android') {
      iosWatch?.remove();
      iosWatch = await Location.watchPositionAsync(
        { accuracy: accuracy(profile), timeInterval: profile.intervalMs, distanceInterval: 0 },
        (l) => sink?.([toFix(l)]),
      );
      return;
    }
    // เรียกซ้ำด้วยชื่อ task เดิม = เปลี่ยนค่าที่ขอ (GPS adaptive)
    await Location.startLocationUpdatesAsync(GPS_TASK, {
      accuracy: accuracy(profile),
      timeInterval: profile.intervalMs,
      distanceInterval: 0,
      deferredUpdatesInterval: BACKGROUND_DEFER_MS,
      mayShowUserSettingsDialog: false,
      foregroundService: {
        notificationTitle: notice.title,
        notificationBody: notice.body,
        killServiceOnDestroy: true,
      },
    });
  },
  async stop() {
    iosWatch?.remove();
    iosWatch = null;
    if (Platform.OS !== 'android') return;
    if (await Location.hasStartedLocationUpdatesAsync(GPS_TASK).catch(() => false))
      await Location.stopLocationUpdatesAsync(GPS_TASK);
  },
  async isRunning() {
    if (Platform.OS !== 'android') return iosWatch !== null;
    return Location.hasStartedLocationUpdatesAsync(GPS_TASK);
  },
  setSink(fn) {
    sink = fn;
  },
};
