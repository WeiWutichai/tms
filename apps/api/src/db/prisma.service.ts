import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { isLocalEnv } from '../auth/tokens';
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
/**
 * review 12 ธ.ค. 2569 L3 — role ของ `APP_DATABASE_URL` ต้อง**ไม่มี** BYPASSRLS / superuser: ถ้าวันหนึ่งชี้ไป user หลักของฐาน
 * (เช่นย้ายไป managed PostgreSQL แล้วใช้ user เดียว) RLS จะหายเงียบ ๆ — query ดิบไม่มีชั้นอื่นกัน
 * นอก dev/test: role ผิด หรือ**ตรวจไม่ได้** (ต่อฐานไม่ได้ตอนบูต) = ไม่ยอมเริ่ม (fail closed; container เริ่มใหม่เองเมื่อฐานพร้อม)
 * dev/test: role ผิด = เตือนอย่างเดียว · ต่อฐานไม่ได้ = ข้าม
 */
export async function assertAppRoleRestricted(
  db: { $queryRaw: (q: TemplateStringsArray, ...v: unknown[]) => PromiseLike<unknown> },
  local = isLocalEnv(),
  warn: (m: string) => void = (m) => new Logger('Prisma').warn(m),
): Promise<void> {
  let rows: { name: string; bypass: boolean }[];
  try {
    rows = (await db.$queryRaw`
      SELECT rolname AS name, (rolbypassrls OR rolsuper) AS bypass FROM pg_roles WHERE rolname = current_user`) as {
      name: string;
      bypass: boolean;
    }[];
  } catch (e) {
    const m = `ตรวจ role ของ APP_DATABASE_URL ไม่ได้ (${(e as Error).name}) — ยืนยันไม่ได้ว่า RLS บังคับอยู่`;
    if (!local) throw new Error(m);
    return; // dev/test: ไม่มีฐาน (เช่น openapi:export) = ข้ามเงียบ ๆ — ไม่บังคับในเครื่องอยู่แล้ว
  }
  const r = rows[0];
  if (!r || r.bypass) {
    const m = `role '${r?.name ?? '?'}' ของ APP_DATABASE_URL มี BYPASSRLS หรือเป็น superuser — RLS แยกข้อมูล tenant จะไม่ทำงาน (ต้องใช้ role แอปที่ NOBYPASSRLS เช่น tms_app)`;
    if (!local) throw new Error(m);
    warn(m);
  }
}

@Injectable()
export class PrismaService implements OnModuleInit, OnModuleDestroy {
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

  /** API และ worker (ทุก context ของ Nest) ตรวจ role แอปตอนเริ่ม — L3 */
  async onModuleInit(): Promise<void> {
    await assertAppRoleRestricted(this.app);
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all([this.app.$disconnect(), this.platform.$disconnect()]);
  }
}
