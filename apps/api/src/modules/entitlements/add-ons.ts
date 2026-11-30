import { Prisma, type PrismaClient } from '@prisma/client';
import {
  decimalFromSatang,
  meteredAddOnCharge,
  mulRateHalfUp,
  satangFromDecimal,
} from '@tms/domain';
import { ACTIVE_DRIVERS_METRIC, billableDriversFor } from '../usage/active-drivers';
import type { AddOnGrant } from './entitlement-layers';

/**
 * P1-ST4-T04 add-on ที่ซื้อ + คูปองของ subscription (spec/01 §10.5 PLT-110/111 · docs/02 §3.1)
 *
 * - entitlement ชั้น 2 (`SUBSCRIPTION_ADD_ONS`): แถว subscription_add_on ที่เริ่มแล้วและยังไม่สิ้นสุด ของ add-on ที่มี featureKey
 *   → +quantity × featureQuantity (เช่น connector บัญชีเพิ่ม 1 ตัว → `conn` limit +1 — เกณฑ์ตรวจรับ)
 * - ประมาณการค่าบริการ (P1-ST3-T01): add-on รายเดือนคิดเต็มเดือนในทุกเดือนที่มีผลอย่างน้อยหนึ่งช่วง · ครั้งเดียวคิดในเดือนที่ซื้อ ·
 *   นับตามการใช้จริง (metered — P2-ST2-T07) = ราคา × หน่วยที่ใช้จริงของเดือน (คนขับ active ที่คิดเงิน) ·
 *   คูปองที่มีผลในเดือนนั้น: percent = ร้อยละของค่าบริการรายเดือน (baseCharge) ก่อน VAT · amount = บาทต่อเดือน (ไม่เกินยอด — ตัดที่ 0)
 *   [DECISION — lead 29 พ.ย. 2569, ย้อนได้] ไม่ pro-rate add-on (เหมือน OPEN ขั้นต่ำ/เดือนของ P1-ST3-T01)
 */
type Db = PrismaClient | Prisma.TransactionClient;

/** แหล่ง add-on ของ EntitlementService (แทน NO_ADD_ONS ของ P1-ST1-T02) */
export const SUBSCRIPTION_ADD_ONS = {
  async active(db: Db, tenantId: string, now: Date): Promise<AddOnGrant[]> {
    const rows = await db.subscriptionAddOn.findMany({
      where: {
        tenantId,
        startAt: { lte: now },
        OR: [{ endAt: null }, { endAt: { gt: now } }],
        addOn: { featureKey: { not: null } },
      },
      select: {
        quantity: true,
        endAt: true,
        addOn: { select: { featureKey: true, featureQuantity: true } },
      },
    });
    return rows.map((r) => ({
      featureKey: r.addOn.featureKey!,
      quantity: r.quantity * r.addOn.featureQuantity,
      endAt: r.endAt,
    }));
  },
};

/** ช่วงเวลา [start, end) ของเดือน YYYY-MM ตามเวลาไทย */
export function bangkokMonthRange(period: string): { start: Date; end: Date } {
  const [y, m] = period.split('-').map(Number) as [number, number];
  const start = new Date(Date.UTC(y, m - 1, 1) - 7 * 3_600_000);
  const end = new Date(Date.UTC(m === 12 ? y + 1 : y, m === 12 ? 0 : m, 1) - 7 * 3_600_000);
  return { start, end };
}

/** ยอด add-on ต่อบริษัทของเดือน (บาท ก่อน VAT — รายการต่อแถว) */
export async function addOnChargesFor(
  db: Db,
  tenantIds: string[],
  period: string,
): Promise<Map<string, string[]>> {
  const { start, end } = bangkokMonthRange(period);
  const rows = await db.subscriptionAddOn.findMany({
    where: {
      tenantId: { in: tenantIds },
      OR: [
        // รายเดือน: ตั้งแต่เดือนแรกที่คิดเงิน (period) ทุกเดือนที่ยังมีผลอย่างน้อยหนึ่งช่วง
        {
          billing: 'monthly',
          period: { lte: period },
          OR: [{ endAt: null }, { endAt: { gt: start } }],
        },
        // ครั้งเดียว: เดือนที่เรียกเก็บ (period) · ยกเลิก (ใส่ผิด) = ไม่คิด
        { billing: 'one_time', period, endAt: null },
        // P2-ST2-T07 นับตามการใช้จริง: เดือนที่ add-on มีผลอย่างน้อยหนึ่งช่วง → ราคา × หน่วยที่ใช้จริงของเดือน (คนขับ active ที่คิดเงิน)
        // [DECISION — lead 1 ธ.ค. 2569, ย้อนได้] ปิด add-on กลางเดือน → เดือนนั้นยังคิดตามคนขับที่นับได้ทั้งเดือน (ไม่ pro-rate)
        {
          billing: 'metered',
          period: { lte: period },
          startAt: { lt: end },
          OR: [{ endAt: null }, { endAt: { gt: start } }],
        },
      ],
    },
    select: {
      tenantId: true,
      quantity: true,
      priceSnapshot: true,
      billing: true,
      addOn: { select: { meter: true } },
    },
  });
  const meteredTenants = [
    ...new Set(rows.filter((r) => r.billing === 'metered').map((r) => r.tenantId)),
  ];
  const drivers = await billableDriversFor(db, meteredTenants, period);
  const out = new Map<string, string[]>();
  for (const r of rows) {
    const amt =
      r.billing === 'metered'
        ? meteredAddOnCharge(
            r.priceSnapshot.toFixed(2),
            r.addOn.meter === ACTIVE_DRIVERS_METRIC ? (drivers.get(r.tenantId) ?? 0) : 0,
          )
        : decimalFromSatang(satangFromDecimal(r.priceSnapshot.toFixed(2)) * BigInt(r.quantity));
    out.set(r.tenantId, [...(out.get(r.tenantId) ?? []), amt]);
  }
  return out;
}

export interface CouponTerm {
  kind: string;
  value: string;
}

/** คูปองที่มีผลในเดือนนี้ต่อบริษัท (active หรือ ended/cancelled ที่ช่วงเดือนยังครอบ — เดือนที่ปิดยอดแล้วคงส่วนลดเดิม) */
export async function couponsFor(
  db: Db,
  tenantIds: string[],
  period: string,
): Promise<Map<string, CouponTerm>> {
  const rows = await db.subscriptionCoupon.findMany({
    where: {
      tenantId: { in: tenantIds },
      status: { in: ['active', 'ended'] },
      fromPeriod: { lte: period },
      toPeriod: { gte: period },
    },
    select: { tenantId: true, kind: true, value: true },
  });
  return new Map(rows.map((r) => [r.tenantId, { kind: r.kind, value: r.value.toFixed(2) }]));
}

/** ส่วนลดของคูปองเป็นบาท (ก่อน VAT) จากค่าบริการรายเดือน — percent ปัด half-up · amount ไม่เกินค่าบริการ */
export function couponDiscount(term: CouponTerm, baseCharge: string): string {
  const base = satangFromDecimal(baseCharge);
  const off =
    term.kind === 'percent'
      ? mulRateHalfUp(base, new Prisma.Decimal(term.value).div(100).toFixed(4))
      : satangFromDecimal(term.value);
  return decimalFromSatang(off > base ? base : off);
}
