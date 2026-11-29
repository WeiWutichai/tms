import type { Prisma, PrismaClient } from '@prisma/client';
import { businessDaysBetween } from '../../common/business-days';

type Db = PrismaClient | Prisma.TransactionClient;

/** ชนิดเอกสารที่นับเป็น "ส่งเอกสารสำเร็จ" (แถว external_mapping ที่ได้ id ฝั่งระบบบัญชีแล้ว) — ไม่นับผู้ติดต่อ/ผังรหัส */
export const PUSHED_DOC_TYPES = [
  'INVOICE',
  'CREDIT_NOTE',
  'DEBIT_NOTE',
  'RECEIPT',
  'SETTLEMENT',
] as const;

export interface SetupTime {
  /** จุดเริ่มนับ: ทีมงานเปิด add-on ของ connector นี้ (ตัวล่าสุดที่เริ่มก่อน/พร้อมสร้าง connector) · ไม่มี add-on (แพ็กเกจรวมอยู่แล้ว) = เวลาสร้าง connector */
  startedAt: Date;
  startSource: 'add_on' | 'connector_created';
  /** เอกสารใบแรกที่ส่งเข้าระบบบัญชีสำเร็จ (null = ยังไม่มี — กำลังตั้งค่า) */
  firstPushAt: Date | null;
  /** วันทำการจาก startedAt → firstPushAt (ยังไม่ส่ง = ถึงตอนนี้) ทศนิยม 1 ตำแหน่ง · ไม่นับเสาร์–อาทิตย์ + `ops.holidays` */
  businessDays: number;
}

/**
 * P1-ST5-T06 "เวลาตั้งค่า" ต่อ connector (เกณฑ์ ข plan/13 §6: ตั้งค่า connector บัญชีให้ลูกค้าใหม่ ≤ 3 วันทำการ)
 * = เปิด add-on → ส่งเอกสารสำเร็จใบแรก — คำนวณตอนอ่าน (ไม่มีตารางใหม่): add-on จาก `subscription_add_on` (ฟีเจอร์ของ connector นั้น — `conn_acct` / `conn`),
 * ใบแรกจาก `external_mapping` (createdAt ต่ำสุดของเอกสารที่ได้ external_id) · ใช้ client ระดับแพลตฟอร์ม (Console ข้าม tenant)
 */
export async function connectorSetupTimes(
  db: Db,
  rows: readonly { id: string; tenantId: string; adapterKey: string; createdAt: Date }[],
  holidays: readonly string[],
  now: Date,
  /** ฟีเจอร์ของ add-on ที่เปิด connector นี้ (adapter ที่ประกาศ `entitlement` = `conn_acct` — migration 0216 · อื่น ๆ = `conn`) */
  featureOf: (adapterKey: string) => string = () => 'conn',
): Promise<Map<string, SetupTime>> {
  const out = new Map<string, SetupTime>();
  if (!rows.length) return out;
  const tenantIds = [...new Set(rows.map((r) => r.tenantId))];
  const [addOns, pushes] = await Promise.all([
    db.subscriptionAddOn.findMany({
      where: {
        tenantId: { in: tenantIds },
        addOn: { featureKey: { in: [...new Set(rows.map((r) => featureOf(r.adapterKey)))] } },
      },
      select: { tenantId: true, startAt: true, addOn: { select: { featureKey: true } } },
      orderBy: { startAt: 'asc' },
    }),
    db.externalMapping.groupBy({
      by: ['connectorId'],
      where: {
        connectorId: { in: rows.map((r) => r.id) },
        entityType: { in: [...PUSHED_DOC_TYPES] },
        externalId: { not: null },
        matchKind: null,
      },
      _min: { createdAt: true },
    }),
  ]);
  const first = new Map(pushes.map((p) => [p.connectorId, p._min.createdAt ?? null]));
  for (const r of rows) {
    const addOn = addOns
      .filter(
        (a) =>
          a.tenantId === r.tenantId &&
          a.addOn.featureKey === featureOf(r.adapterKey) &&
          a.startAt <= r.createdAt,
      )
      .at(-1);
    const startedAt = addOn?.startAt ?? r.createdAt;
    const firstPushAt = first.get(r.id) ?? null;
    out.set(r.id, {
      startedAt,
      startSource: addOn ? 'add_on' : 'connector_created',
      firstPushAt,
      businessDays: businessDaysBetween(startedAt, firstPushAt ?? now, holidays),
    });
  }
  return out;
}
