import { Prisma } from '@prisma/client';
import { encodeId } from '../../common/ids';
import type { Month } from '../depreciation/depreciation-policy';
import { bangkokPeriod } from './active-vehicles';

/**
 * คนขับ active ต่อเดือน — add-on Driver app (P2-ST2-T07; plan/14 P2D-ST2-T07 · docs/02 §3.3 "80 บาท/คนขับ active/เดือน" · K1)
 *
 * - นิยาม (DR-18 [DECISION — lead 30 พ.ย. 2569, ย้อนได้] · [OPEN — PO]): คนขับที่ sync จากแอปสำเร็จ ≥ 1 ครั้งในเดือนปฏิทินเวลาไทย
 *   ค่าตั้งแพลตฟอร์ม `usage.activeDriverRule`: `app_sync` (ค่าเริ่ม — ตอนนี้ = ดึงงาน `GET /driver/today` สำเร็จ รวม 304 ·
 *   route ส่งคิว (P2D-ST2-T03/T04) จะเรียกตัวนับเพิ่มเมื่อรับ batch สำเร็จ) / `app_login` (ออก token: OTP หรือต่ออายุ) ·
 *   คำขอในช่วงผ่อนผันหลัง add-on สิ้นสุดไม่นับ · คนขับเดียวกันหลายเครื่อง = 1 แถว (unique tenant × เดือน × คนขับ)
 * - ทดลองใช้ (TRIALING / PENDING_VERIFICATION) นับแต่ไม่คิดเงิน: `billable_at` = ครั้งแรกที่เข้าเงื่อนไขขณะไม่อยู่ช่วงทดลอง ·
 *   ใช้ช่วงทดลองแล้วเปลี่ยนเป็นจ่ายเงินกลางเดือนแล้วใช้อีก = คิดเงิน
 * - sandbox (mode test) ไม่นับ · เดือนที่ปิดยอดแล้ว (มี usage_record `drivers.active`) ไม่เพิ่มแถว
 * - ยอดเงิน = ราคาต่อหน่วยของ add-on × คนขับที่คิดเงิน (`meteredAddOnCharge` ใน @tms/domain) — เก็บเงินนอกระบบ (D-84)
 */
export const ACTIVE_DRIVERS_METRIC = 'drivers.active';
export const ACTIVE_DRIVER_RULES = ['app_sync', 'app_login'] as const;
export type ActiveDriverRule = (typeof ACTIVE_DRIVER_RULES)[number];

type Db = Pick<Prisma.TransactionClient, '$executeRaw' | '$queryRaw'>;

/**
 * บันทึกว่าคนขับนี้ active ในเดือนของ `at` (insert ครั้งแรก · ซ้ำ = ไม่เปลี่ยน ยกเว้นแถวที่นับช่วงทดลองแล้วตอนนี้ไม่ใช่ช่วงทดลอง)
 * คืน 'billable' | 'trial' | null (ไม่นับ: sandbox / ไม่พบบริษัท / เดือนปิดยอดแล้ว) — ต้องเรียกด้วย client ของ role platform
 */
export async function recordActiveDriver(
  db: Db,
  input: {
    tenantId: string;
    driverId: string;
    deviceId: string | null;
    rule: ActiveDriverRule;
    at: Date;
  },
): Promise<'billable' | 'trial' | null> {
  const period = bangkokPeriod(input.at);
  const rows = await db.$queryRaw<{ billable: boolean }[]>`
    WITH t AS (
      SELECT t.id, t.status::text NOT IN ('TRIALING', 'PENDING_VERIFICATION') AS paid
        FROM tenant t
       WHERE t.id = ${input.tenantId}::uuid AND t.mode = 'live'
         AND NOT EXISTS (SELECT 1 FROM usage_record r WHERE r.tenant_id = t.id AND r.period = ${period}
                            AND r.metric = ${ACTIVE_DRIVERS_METRIC}))
    INSERT INTO active_driver_usage AS a (tenant_id, period, driver_id, driver_device_id, rule, first_counted_at, billable_at)
    SELECT t.id, ${period}, ${input.driverId}::uuid, ${input.deviceId}::uuid, ${input.rule}, ${input.at},
           CASE WHEN t.paid THEN ${input.at}::timestamptz END
      FROM t
    ON CONFLICT (tenant_id, period, driver_id) DO UPDATE
       SET billable_at = excluded.billable_at, updated_at = now()
     WHERE a.billable_at IS NULL AND excluded.billable_at IS NOT NULL
    RETURNING (a.billable_at IS NOT NULL) AS billable`;
  if (rows.length) return rows[0]!.billable ? 'billable' : 'trial';
  // ON CONFLICT ไม่ update (มีแถวแล้ว) → อ่านสถานะเดิม
  const [cur] = await db.$queryRaw<{ billable: boolean }[]>`
    SELECT billable_at IS NOT NULL AS billable FROM active_driver_usage
     WHERE tenant_id = ${input.tenantId}::uuid AND period = ${period} AND driver_id = ${input.driverId}::uuid`;
  return cur ? (cur.billable ? 'billable' : 'trial') : null;
}

export interface ActiveDriverItem {
  driverId: string;
  code: string | null;
  name: string | null;
  firstCountedAt: string;
  /** null = นับเฉพาะช่วงทดลองใช้ (ไม่คิดเงิน) */
  billableAt: string | null;
}

export interface ActiveDriverUsage {
  period: Month;
  status: 'open' | 'finalized' | 'invoiced';
  /** คนขับ active ที่คิดเงิน (ปิดยอดแล้ว = ค่าที่ปิด) */
  count: number;
  /** คนขับที่นับเฉพาะช่วงทดลองใช้ (ไม่คิดเงิน) */
  trial: number;
  items: ActiveDriverItem[];
}

/** คนขับ active ของเดือน (ใช้ได้ทั้ง client ของบริษัท — RLS — และ platform) */
export async function readActiveDrivers(
  db: Db,
  tenantId: string,
  period: Month,
): Promise<ActiveDriverUsage> {
  const rows = await db.$queryRaw<
    {
      driver_id: string;
      code: string | null;
      name: string | null;
      first_counted_at: Date;
      billable_at: Date | null;
    }[]
  >`
    SELECT a.driver_id, d.code, d.name, a.first_counted_at, a.billable_at
      FROM active_driver_usage a
      LEFT JOIN driver d ON d.id = a.driver_id AND d.tenant_id = a.tenant_id
     WHERE a.tenant_id = ${tenantId}::uuid AND a.period = ${period}
     ORDER BY a.first_counted_at, a.driver_id`;
  const [rec] = await db.$queryRaw<{ status: string; value: Prisma.Decimal; detail: unknown }[]>`
    SELECT status, value, detail FROM usage_record
     WHERE tenant_id = ${tenantId}::uuid AND period = ${period} AND metric = ${ACTIVE_DRIVERS_METRIC}`;
  const billable = rows.filter((r) => r.billable_at).length;
  const status = (rec?.status ?? 'open') as ActiveDriverUsage['status'];
  const trialRec = (rec?.detail as { trial?: unknown } | undefined)?.trial;
  return {
    period,
    status,
    count: rec ? Number(rec.value) : billable,
    trial: rec && typeof trialRec === 'number' ? trialRec : rows.length - billable,
    items: rows.map((r) => ({
      driverId: encodeId('driver', r.driver_id),
      code: r.code,
      name: r.name,
      firstCountedAt: r.first_counted_at.toISOString(),
      billableAt: r.billable_at?.toISOString() ?? null,
    })),
  };
}

/** ยอดปิดของเดือน (UsageFinalizeService) — `byRule` = คนขับที่คิดเงินแยกตามกติกาที่ใช้นับ (เปลี่ยนค่าตั้งกลางเดือนตรวจย้อนได้) */
export async function tallyActiveDrivers(
  db: Db,
  tenantId: string,
  period: Month,
): Promise<{ billable: number; trial: number; byRule: Record<string, number> }> {
  const rows = await db.$queryRaw<{ rule: string; billable: number; trial: number }[]>`
    SELECT rule, count(*) FILTER (WHERE billable_at IS NOT NULL)::int AS billable,
           count(*) FILTER (WHERE billable_at IS NULL)::int AS trial
      FROM active_driver_usage WHERE tenant_id = ${tenantId}::uuid AND period = ${period}
     GROUP BY rule ORDER BY rule`;
  return {
    billable: rows.reduce((n, r) => n + r.billable, 0),
    trial: rows.reduce((n, r) => n + r.trial, 0),
    byRule: Object.fromEntries(rows.filter((r) => r.billable).map((r) => [r.rule, r.billable])),
  };
}

/** คนขับ active ที่คิดเงินของหลายบริษัท (ประมาณการ Console) — ปิดยอดแล้ว = usage_record · เปิดอยู่ = นับสด */
export async function billableDriversFor(
  db: Db,
  tenantIds: string[],
  period: Month,
): Promise<Map<string, number>> {
  if (!tenantIds.length) return new Map();
  const ids = Prisma.join(tenantIds.map((id) => Prisma.sql`${id}::uuid`));
  const rows = await db.$queryRaw<{ tenant_id: string; n: number }[]>`
    SELECT x.id AS tenant_id,
           coalesce((SELECT r.value::int FROM usage_record r
                      WHERE r.tenant_id = x.id AND r.period = ${period} AND r.metric = ${ACTIVE_DRIVERS_METRIC}),
                    (SELECT count(*)::int FROM active_driver_usage a
                      WHERE a.tenant_id = x.id AND a.period = ${period} AND a.billable_at IS NOT NULL)) AS n
      FROM unnest(ARRAY[${ids}]) AS x(id)`;
  return new Map(rows.map((r) => [r.tenant_id, r.n]));
}
