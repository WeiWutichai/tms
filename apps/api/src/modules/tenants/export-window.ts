import { ProblemException } from '../../common/problem';
import type { Tx } from '../../db/db.service';
import { tenantStatusOut } from './tenant-status';

/**
 * P1-ST3-T07 (spec/01 ตาราง 1.6 "cancelled: L — ขอ export ถึง dataPurgeAt") — `/v1/exports/*` ยกเว้นจาก guard สถานะ
 * ด่านนี้จึงอยู่ที่ตัวสั่งงานส่งออกทุกชนิด (ส่งออกตามตัวกรอง + ทั้งบริษัท): ยกเลิกแล้วและเลยวันครบระยะเก็บ = 403 `tenant_cancelled`
 * (อ่านสถานะบริษัทจริงของ sandbox ด้วย)
 */
export async function assertExportWindow(tx: Tx, tenantId: string, now: Date): Promise<void> {
  const t = await tx.tenant.findUnique({
    where: { id: tenantId },
    select: {
      status: true,
      dataPurgeAt: true,
      liveTenant: { select: { status: true, dataPurgeAt: true } },
    },
  });
  const s = t?.liveTenant ?? t;
  if (s?.status === 'CANCELLED' && s.dataPurgeAt && s.dataPurgeAt <= now)
    throw new ProblemException('tenant_cancelled', undefined, undefined, {
      tenantStatus: tenantStatusOut(s.status),
    });
}
