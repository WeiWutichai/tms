import type { Prisma, PrismaClient } from '@prisma/client';
import type { AccessClaims } from '../../auth/tokens';
import { encodeId } from '../../common/ids';
import { ProblemException } from '../../common/problem';
import { readSettings } from '../settings/settings.service';
import { cachedCarrierDrivers, rememberCarrierDrivers } from './carrier-setting-cache';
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

/**
 * DR-19 (plan/14): คนขับรถร่วม (`CARRIER_DRIVER`) ใช้ลิงก์ M10 ไม่ใช้แอป — เว้นแต่บริษัทเปิดค่าตั้ง `driverApp.allowCarrierDrivers`
 * (ค่าเริ่ม false · P2D-ST2-T05) · อ่านเฉพาะเมื่อเป็นคนขับรถร่วม (คนขับบริษัทไม่เสีย query เพิ่ม)
 */
export async function carrierDriversAllowed(db: Db, tenantId: string): Promise<boolean> {
  const hit = cachedCarrierDrivers(tenantId);
  if (hit !== undefined) return hit;
  const s = await readSettings(db, tenantId, ['driverApp.allowCarrierDrivers']);
  const v = s['driverApp.allowCarrierDrivers'] === true;
  rememberCarrierDrivers(tenantId, v);
  return v;
}

/** P2D-ST2-T05 "จำเครื่องนี้" กี่วัน (`driverApp.deviceTrustDays` — docs/01 §3.9 `driver_device_trust_days` ค่าเริ่ม 30) */
export async function deviceTrustDays(db: Db, tenantId: string): Promise<number> {
  const s = await readSettings(db, tenantId, ['driverApp.deviceTrustDays']);
  const n = s['driverApp.deviceTrustDays'];
  return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : 30;
}

/**
 * D-85 ยกเลิก QR เข้าแอปที่ยังค้างของคนขับ (ออกใบใหม่ / ปิดใช้คนขับ / ลบ / เพิกถอนเครื่อง / เปลี่ยนเบอร์)
 * เรียก**ก่อน**แก้ driver_device ใน transaction เดียวกัน (ลำดับล็อกเดียวกับตอนใช้ QR: ใบ → เครื่อง)
 */
export async function cancelDriverLoginCodes(
  tx: Prisma.TransactionClient,
  driverId: string,
  now: Date,
): Promise<number> {
  const r = await tx.driverLoginCode.updateMany({
    where: { driverId, usedAt: null, cancelledAt: null },
    data: { cancelledAt: now },
  });
  return r.count;
}

/** D-85 เข้าด้วย QR: ใช้ได้ 90 วันนับจากใช้งานล่าสุด (เลื่อนทุกครั้งที่ต่ออายุ token) */
export const DRIVER_QR_TRUST_MS = 90 * 86_400_000;

/** สถานะที่ไม่ให้เข้าแอป (ไม่ใช่ INACTIVE) */
export const DRIVER_USABLE = { deletedAt: null, status: { not: 'INACTIVE' as const } };

/**
 * บริษัทนี้ใช้แอปคนขับไม่ได้เพราะสถานะ/วันใช้งาน → problem (null = ผ่าน) · ไม่ตรวจ add-on (ดู `EntitlementService`)
 * คนขับไม่ใช่คู่สัญญาค่าบริการ → ไม่บอกเหตุผล: `driver_tenant_unavailable` "ติดต่อฝ่ายจัดรถของบริษัท" (plan/14 P2D-ST2-T01)
 */
export async function driverTenantProblem(
  db: Db,
  tenantId: string,
  now: Date,
): Promise<ProblemException | null> {
  const row = await serviceRowOf(db, tenantId);
  if (!row) return new ProblemException('not_found');
  if (expiredRow(row, now)) return driverTenantUnavailable();
  if ((ACCESS_TENANT_STATUSES as readonly string[]).includes(row.status)) return null;
  return driverTenantUnavailable();
}

/** ไม่มี `tenantStatus` ในคำตอบ — คนขับไม่ควรรู้สถานะการค้า/ชำระของบริษัท (security re-review) */
export const driverTenantUnavailable = () => new ProblemException('driver_tenant_unavailable');

/**
 * problem ของ guard กลางที่บอกเรื่องแพ็กเกจ/สถานะบริษัท (`tenant_*`, `feature_not_in_plan`) → แบบของคนขับ
 * (`driver_tenant_unavailable` — ไม่บอกเหตุผลการเงิน/แพ็กเกจ)
 */
export function toDriverProblem(e: unknown): unknown {
  if (!(e instanceof ProblemException)) return e;
  if (!e.code.startsWith('tenant_') && e.code !== 'feature_not_in_plan') return e;
  return driverTenantUnavailable();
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
      driver: { select: { status: true, deletedAt: true, employmentType: true } },
    },
  });
  if (
    !d ||
    d.revokedAt ||
    d.trustedUntil <= now ||
    d.driver.deletedAt ||
    d.driver.status === 'INACTIVE' ||
    (d.driver.employmentType === 'CARRIER_DRIVER' && !(await carrierDriversAllowed(db, claims.tid)))
  )
    throw new ProblemException('unauthorized');
  if (!d.lastSeenAt || now.getTime() - d.lastSeenAt.getTime() > 60_000)
    await db.driverDevice
      .updateMany({ where: { id: claims.dev! }, data: { lastSeenAt: now } })
      .catch(() => undefined);
}

/**
 * เบอร์คนขับเปลี่ยน (หน้าเว็บ/API) → เพิกถอนทุกเครื่องที่จำไว้ (เครื่องผูกกับเบอร์เดิม) — audit ผู้กระทำ `system` พร้อมเหตุผล
 * เรียกใน transaction ของคำขอ (RLS ของบริษัท)
 */
export async function revokeDevicesOnPhoneChange(
  tx: Prisma.TransactionClient,
  tenantId: string,
  driverId: string,
  meta: { requestId?: string; ip?: string },
): Promise<number> {
  const reason =
    'เบอร์โทรคนขับเปลี่ยน — เพิกถอนเครื่องที่จำไว้อัตโนมัติ (ต้องเข้าสู่ระบบใหม่ด้วย QR หรือ OTP เบอร์ใหม่)';
  await cancelDriverLoginCodes(tx, driverId, new Date());
  const active = await tx.driverDevice.findMany({
    where: { driverId, revokedAt: null },
    select: { id: true },
  });
  if (!active.length) return 0;
  const now = new Date();
  await tx.driverDevice.updateMany({
    where: { id: { in: active.map((d) => d.id) }, revokedAt: null },
    data: { revokedAt: now, revokedBy: 'system', revokeReason: reason, pushToken: null },
  });
  for (const d of active)
    await tx.auditLog.create({
      data: {
        tenantId,
        actorId: 'system',
        action: 'driver_device.revoked',
        entityType: 'driver_device',
        entityId: d.id,
        after: { by: 'system', cause: 'phone_changed', driverId: encodeId('driver', driverId) },
        reason,
        requestId: meta.requestId ?? null,
        ip: meta.ip ?? null,
      },
    });
  return active.length;
}
