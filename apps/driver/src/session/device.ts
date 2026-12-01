import { randomUUID } from 'expo-crypto';
import { createDeviceDriverApi, secureKv } from '../api/platform';
import {
  deviceNetwork,
  deviceScheduler,
  openTenantDb,
  wipeDeviceTenantDb,
} from '../offline/device';
import { createSyncEngine } from '../offline/sync';
import { createAppController } from './controller';
import { devicePermissions } from './devicePermissions';
import { createPrefs } from './prefs';

/** controller ของแอปบนเครื่องจริง (test ใช้ createAppController + ของปลอม — ดู src/session/testing.ts) */
export function createDeviceApp() {
  const api = createDeviceDriverApi();
  return createAppController({
    api,
    prefs: createPrefs(secureKv),
    permissions: devicePermissions,
    async openEngine(tenantId, driverId) {
      // ยังไม่แจ้งคนขับเมื่อ open คืน recovery (ฐานเดิมเปิดไม่ได้) — OPEN ใน spec/12 §3 P2D-ST3-T02
      const { db } = await openTenantDb(tenantId);
      const engine = createSyncEngine({
        db,
        transport: {
          syncBatch: (b, k) => api.syncBatch(b, k),
          // อัปโหลดไฟล์ต่อจริงใน P2D-ST4 (ยังไม่มีจอที่สร้างไฟล์)
          uploadFile: () => Promise.reject(new Error('file upload is not wired yet (P2D-ST4)')),
        },
        clock: { now: Date.now },
        network: deviceNetwork,
        scheduler: deviceScheduler,
        newId: randomUUID,
        tenantId,
        sessionTenant: () => api.sessionTenant(),
        driverId,
      });
      return {
        engine,
        close: () => db.closeAsync(),
        wipe: () => wipeDeviceTenantDb(tenantId),
      };
    },
    onError: (e) => console.warn('[driver-app]', e),
  });
}
