import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { tenantExtension } from './tenant-extension';

/**
 * ตัวนับ query ของ client app (P2D-ST2-T03 — งบ query แบบ deterministic ใน test/benchmark แทนเวลา wall-clock)
 * เปิดด้วย `TMS_QUERY_COUNT=1` ตอนสร้าง client เท่านั้น (ปิด = ไม่มี log event ไม่มีต้นทุน) · ใช้ใน test/bench ไม่ใช่ production
 */
export const appQueryStats = { count: 0 };

function plainAppClient(url: string) {
  return new PrismaClient({ datasources: { db: { url } } }).$extends(tenantExtension);
}
function createAppClient(url: string): ReturnType<typeof plainAppClient> {
  if (process.env.TMS_QUERY_COUNT !== '1') return plainAppClient(url);
  const c = new PrismaClient({
    datasources: { db: { url } },
    log: [{ emit: 'event', level: 'query' }],
  });
  c.$on('query', () => {
    appQueryStats.count++;
  });
  return c.$extends(tenantExtension) as unknown as ReturnType<typeof plainAppClient>;
}
export type AppClient = ReturnType<typeof createAppClient>;

/**
 * 2 connection:
 * - app: role `tms_app` (ไม่มี BYPASSRLS) — ทุก request ของ tenant
 * - platform: role `tms_platform` (BYPASSRLS) — worker หยิบงานข้าม tenant, admin portal, seed
 * ห้ามใช้ platform ใน controller ของ tenant
 */
@Injectable()
export class PrismaService implements OnModuleDestroy {
  readonly app: AppClient;
  readonly platform: PrismaClient;

  constructor() {
    const appUrl = process.env.APP_DATABASE_URL;
    const platformUrl = process.env.PLATFORM_DATABASE_URL;
    if (!appUrl || !platformUrl)
      throw new Error('APP_DATABASE_URL / PLATFORM_DATABASE_URL required');
    this.app = createAppClient(appUrl);
    this.platform = new PrismaClient({ datasources: { db: { url: platformUrl } } });
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all([this.app.$disconnect(), this.platform.$disconnect()]);
  }
}
