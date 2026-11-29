import type { Prisma } from '@prisma/client';
import type { Request } from 'express';
import { expectedVersion } from '../common/etag';
import { ProblemException } from '../common/problem';
import { requestContext } from '../common/request-context';

type Tx = Pick<Prisma.TransactionClient, 'tenant' | 'platformUser'>;

/**
 * P1-ST4-T02 optimistic lock ของ drawer ลูกค้าใน Console (spec/01 §10.2 ข้อ 8 "สองคนแก้ลูกค้ารายเดียวพร้อมกัน → optimistic lock
 * (version) แจ้ง 'ข้อมูลถูกเปลี่ยนโดย …'")
 * - ทุกการกระทำของทีมงานต่อ tenant เพิ่ม `tenant.version` + จด `version_by` (ในคำสั่งเดียว — สองคนพร้อมกันผ่านได้คนเดียว)
 * - ส่ง `If-Match: "<version>"` (ค่าจาก `GET /v1/platform/tenants/{id}` → `version`) แล้วไม่ตรง → 412 `precondition_failed`
 *   + `changedBy` (ชื่อทีมงานที่เปลี่ยนล่าสุด) + `currentVersion` · ไม่ส่ง = ไม่บังคับ (ไคลเอนต์เดิม/สคริปต์)
 * - เรียกหลังตรวจ validation แล้ว (คำขอที่ผิดไม่ทำให้ version ขยับ)
 */
export async function bumpTenantVersion(
  tx: Tx,
  tenantId: string,
  expected: number | undefined,
): Promise<void> {
  const staff = requestContext.require().platformUser!.id;
  const r = await tx.tenant.updateMany({
    where: { id: tenantId, ...(expected !== undefined ? { version: expected } : {}) },
    data: { version: { increment: 1 }, versionBy: staff },
  });
  if (r.count !== 1) throw await tenantConflict(tx, tenantId);
}

/** If-Match ของคำขอ (ETag = version ของ tenant) */
export function tenantIfMatch(req: Request): number | undefined {
  return expectedVersion(req);
}

async function tenantConflict(tx: Tx, tenantId: string): Promise<ProblemException> {
  const t = await tx.tenant.findUnique({
    where: { id: tenantId },
    select: { version: true, versionBy: true },
  });
  if (!t) return new ProblemException('not_found');
  const by = t.versionBy
    ? await tx.platformUser.findUnique({ where: { id: t.versionBy }, select: { name: true } })
    : null;
  return new ProblemException(
    'precondition_failed',
    by ? `changed by ${by.name}` : undefined,
    undefined,
    { changedBy: by?.name ?? null, currentVersion: t.version },
  );
}

/** คำอธิบาย header If-Match ใน OpenAPI ของ route การกระทำต่อ tenant */
export const TENANT_IF_MATCH = {
  name: 'If-Match',
  required: false,
  description:
    'ETag = `version` ของลูกค้า (GET /v1/platform/tenants/{id}) — ไม่ตรง → 412 `precondition_failed` + `changedBy` (P1-ST4-T02)',
};
