import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import type { PushData, PushGateway } from './push';

/**
 * push ของเครื่องจริง (expo-notifications — SDK 58) · test ไม่ใช้ไฟล์นี้ (ใช้ fakePush)
 * - token = FCM registration token (`getDevicePushTokenAsync`) — ไม่ผ่าน Expo push service ([DECISION] plan/14 §4.1)
 * - build ที่ไม่มี Firebase (`google-services.json` — X-13) ขอ token ไม่ได้ → null = ไม่รับ push (แอป poll เอง)
 * - ได้ push ขณะเปิดแอป: ไม่แสดงแบนเนอร์ซ้ำ (แอปอัปเดตกระดิ่ง/งานเอง)
 */
const data = (x: unknown): PushData => {
  const d = (x ?? {}) as Record<string, unknown>;
  const s = (k: string) => (typeof d[k] === 'string' ? (d[k] as string) : undefined);
  return { id: s('id'), kind: s('kind'), tripId: s('tripId') };
};

export const devicePush: PushGateway = {
  async setup(names) {
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowBanner: false,
        shouldShowList: true,
        shouldPlaySound: false,
        shouldSetBadge: false,
      }),
    });
    if (Platform.OS !== 'android') return;
    await Notifications.setNotificationChannelAsync('jobs', {
      name: names.jobs,
      importance: Notifications.AndroidImportance.MAX,
      sound: 'default',
      vibrationPattern: [0, 400, 200, 400],
    });
    await Notifications.setNotificationChannelAsync('messages', {
      name: names.messages,
      importance: Notifications.AndroidImportance.HIGH,
      sound: 'default',
    });
  },
  async token() {
    const p = await Notifications.getPermissionsAsync();
    if (!p.granted) return null;
    try {
      const t = await Notifications.getDevicePushTokenAsync();
      return typeof t.data === 'string' ? t.data : null;
    } catch {
      return null; // ไม่มี Firebase ใน build / ไม่มี Google Play services
    }
  },
  onReceive(cb) {
    const sub = Notifications.addNotificationReceivedListener((n) =>
      cb(data(n.request.content.data)),
    );
    return () => sub.remove();
  },
  onTap(cb) {
    const sub = Notifications.addNotificationResponseReceivedListener((r) =>
      cb(data(r.notification.request.content.data)),
    );
    // เปิดแอปจากการแจ้งเตือนตอนแอปปิดอยู่
    void Notifications.getLastNotificationResponseAsync()
      .then(async (r) => {
        if (!r) return;
        await Notifications.clearLastNotificationResponseAsync().catch(() => undefined);
        cb(data(r.notification.request.content.data));
      })
      .catch(() => undefined);
    return () => sub.remove();
  },
};
