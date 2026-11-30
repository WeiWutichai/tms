import type { Prisma, PrismaClient } from '@prisma/client';
import type { AccessClaims } from '../../auth/tokens';
import { ProblemException } from '../../common/problem';
import { expiredRow, serviceRowOf } from '../tenants/service-until';
import { ACCESS_TENANT_STATUSES } from '../tenants/tenant-status';

/**
 * P2-ST2-T01 กติกากลางของ session แอปคนขับ — ใช้ทั้งตอน login (OTP/เลือกบริษัท/ต่ออายุ) และ AuthGuard ทุกคำขอ
 *
 * - ฟีเจอร์ `driver_app` = add-on "Driver app (ePOD บนมือถือ)" (docs/02 §3.3 · migration 0218)
 * - คนขับที่เข้าได้ = ไม่ถูกลบ และไม่ปิดใช้งาน (ACTIVE / ON_LEAVE — ชุดเดียวกับที่ห้ามเบอร์ซ้ำในบริษัท, drivers.service)
 *   [DECISION — lead 30 พ.ย. 2569, ย้อนได้] ลาพักยังเข้าแอปได้ (ดูสรุปเดือน/ใบจ่ายเงินของตน — M9) · ปิดใช้งาน = ออกทันที (DRV-104)
 * - บริษัทที่เข้าได้ = ตาราง 1.6 แถว "แอปคนขับปิดงานที่จ่ายไปแล้ว + POD": pending/trialing/active/past_due/read_only ✓ ·
 *   suspended/cancelled/หมดวันใช้งานได้ถึง ✗ · sandbox (mode test) ไม่มีแอปคนขับ
 */
export const DRIVER_APP_FEATURE = 'driver_app';

type Db = PrismaClient | Prisma.TransactionClient;

/** สถานะที่ไม่ให้เข้าแอป (ไม่ใช่ INACTIVE) */
export const DRIVER_USABLE = { deletedAt: null, status: { not: 'INACTIVE' as const } };

/** บริษัทนี้ใช้แอปคนขับไม่ได้เพราะสถานะ/วันใช้งาน → problem (null = ผ่าน) · ไม่ตรวจ add-on (ดู `EntitlementService`) */
export async function driverTenantProblem(
  db: Db,
  tenantId: string,
  now: Date,
): Promise<ProblemException | null> {
  const row = await serviceRowOf(db, tenantId);
  if (!row) return new ProblemException('not_found');
  if (expiredRow(row, now))
    return new ProblemException('tenant_service_expired', undefined, undefined, {
      tenantStatus: 'service_expired',
    });
  if ((ACCESS_TENANT_STATUSES as readonly string[]).includes(row.status)) return null;
  return new ProblemException(
    row.status === 'CANCELLED' ? 'tenant_cancelled' : 'tenant_suspended',
    undefined,
    undefined,
    { tenantStatus: row.status.toLowerCase() },
  );
}

/**
 * token แอปคนขับ: เครื่องต้องยังไม่ถูกเพิกถอน/ไม่หมดอายุ และคนขับยังใช้งาน — ไม่ผ่าน = 401 (แอปลองต่ออายุ → ต้อง OTP ใหม่)
 * อัปเดต `last_seen_at` ไม่เกินนาทีละครั้ง (ไม่เขียนทุกคำขอ)
 */
export async function assertDriverSession(
  db: PrismaClient,
  claims: AccessClaims,
  now: Date,
): Promise<void> {
  const d = await db.driverDevice.findFirst({
    where: { id: claims.dev!, tenantId: claims.tid, driverId: claims.sub },
    select: {
      revokedAt: true,
      trustedUntil: true,
      lastSeenAt: true,
      driver: { select: { status: true, deletedAt: true } },
    },
  });
  if (
    !d ||
    d.revokedAt ||
    d.trustedUntil <= now ||
    d.driver.deletedAt ||
    d.driver.status === 'INACTIVE'
  )
    throw new ProblemException('unauthorized');
  if (!d.lastSeenAt || now.getTime() - d.lastSeenAt.getTime() > 60_000)
    await db.driverDevice
      .updateMany({ where: { id: claims.dev! }, data: { lastSeenAt: now } })
      .catch(() => undefined);
}
