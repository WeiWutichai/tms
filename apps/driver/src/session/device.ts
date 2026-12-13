import { randomUUID } from 'expo-crypto';
import { createDeviceDriverApi, secureKv } from '../api/platform';
import {
  deviceNetwork,
  deviceScheduler,
  openTenantDb,
  wipeDeviceTenantDb,
} from '../offline/device';
import { Linking } from 'react-native';
import { deviceLocation } from '../jobs/deviceLocation';
import { createSyncEngine } from '../offline/sync';
import { deviceBackgroundLocation } from '../gps/deviceBackground';
import { createGpsTracker } from '../gps/tracker';
import { t } from '../i18n';
import { createTodayCache } from '../offline/todayCache';
import { deviceMedia, devicePutFile, deviceRemoveFile } from '../media/device';
import { createUploader } from '../media/upload';
import { createAppController } from './controller';
import { devicePermissions } from './devicePermissions';
import { createPrefs } from './prefs';
import { devicePush } from '../push/devicePush';

/** controller ของแอปบนเครื่องจริง (test ใช้ createAppController + ของปลอม — ดู src/session/testing.ts) */
export function createDeviceApp() {
  const api = createDeviceDriverApi();
  return createAppController({
    api,
    prefs: createPrefs(secureKv),
    permissions: devicePermissions,
    location: deviceLocation,
    newId: randomUUID,
    openUrl: (url) => Linking.openURL(url),
    async openEngine(tenantId, driverId) {
      // ยังไม่แจ้งคนขับเมื่อ open คืน recovery (ฐานเดิมเปิดไม่ได้) — OPEN ใน spec/12 §3 P2D-ST3-T02
      const { db } = await openTenantDb(tenantId);
      const engine = createSyncEngine({
        db,
        transport: {
          // review 12 ธ.ค. L-2: ทุกคำขอของคิวส่งในนามคนขับเจ้าของคิวเท่านั้น (session เปลี่ยนคน = ไม่ส่ง)
          syncBatch: (b, k) => api.syncBatch(b, k, { tenantId, driverId }),
          discardItem: (b) => api.discardItem(b, { tenantId, driverId }),
          // P2D-ST4-T01 รูป/ลายเซ็น: POST /v1/documents (clientDocumentId) → PUT เนื้อไฟล์ — หลัง event ที่อ้าง sync แล้ว
          uploadFile: createUploader({
            api,
            putFile: devicePutFile,
            owner: { tenantId, driverId },
          }),
        },
        removeFile: deviceRemoveFile,
        clock: { now: Date.now },
        network: deviceNetwork,
        scheduler: deviceScheduler,
        newId: randomUUID,
        tenantId,
        sessionTenant: () => api.sessionTenant(),
        driverId,
        location: deviceLocation, // พิกัดแนบทุก event แม้ไม่ได้ส่งมาเอง (docs/04 E2.2)
      });
      // P2D-ST6-T04 ตำแหน่งระหว่างมีเที่ยว — คิวในฐานเดียวกัน · event ส่งแล้ว → ส่งจุดที่รอ event ของเที่ยวต่อ
      const gps = createGpsTracker({
        db,
        transport: { positions: (b, k) => api.positions(b, k, { tenantId, driverId }) },
        location: deviceBackgroundLocation,
        clock: { now: Date.now },
        network: deviceNetwork,
        scheduler: deviceScheduler,
        newId: randomUUID,
        notice: { title: t('gps.serviceTitle'), body: t('gps.serviceBody') },
        driverId,
        onError: (e) => console.warn('[driver-app gps]', e),
      });
      engine.onChange(() => void gps.kick());
      const today = createTodayCache({
        db,
        api,
        clock: { now: Date.now },
        onTrips: (trips) => engine.observeTrips(trips),
        onSettings: (st) => engine.applySettings(st),
        // review 12 ธ.ค. M-1: DRV-069 ลบข้อมูลเที่ยวที่ปิดเกิน 7 วัน (+ ไฟล์รูป) — ไม่ถี่กว่าทุก 6 ชม.
        afterRefresh: () => engine.purgeIfDue(),
      });
      return {
        engine,
        today,
        db,
        gps,
        close: () => db.closeAsync(),
        wipe: () => wipeDeviceTenantDb(tenantId),
      };
    },
    onError: (e) => console.warn('[driver-app]', e),
    media: deviceMedia,
    stopStaleGps: () => deviceBackgroundLocation.stop(),
    push: devicePush, // P2D-ST2-T06 (build ไม่มี Firebase = ไม่มี token → poll)
  });
}
