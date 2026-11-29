import type { TenantStatus } from '@prisma/client';
import { bangkokToday } from '../vehicle-documents/expiry';

/**
 * P1-ST3-T09 วันใช้งานได้ถึง (PO สั่ง 29 พ.ย. 2569 — D-84: เก็บเงินนอกระบบ ลูกค้าโอนตรงถึง Innovera)
 * วันสุดท้ายที่ใช้งานได้ = วันที่ตามปฏิทินไทย (รวมวันนั้น) · หมดเมื่อเริ่มวันถัดไป (00:00 เวลาไทย)
 *
 * วันที่มีผล (effective) [DECISION — lead 29 พ.ย. 2569, ย้อนได้]:
 * 1. ทีมงานตั้ง `subscription.serviceUntil` ไว้ → ใช้ค่านั้น (ทุกสถานะ)
 * 2. ไม่ได้ตั้ง + มีวันหมดทดลองใช้ → วันหมดทดลองใช้ (วันที่ไทยของ `trialEndsAt`) **ทุกสถานะ** — รวมลูกค้าที่เลือกแพ็กเกจ/ขอยกเลิก
 *    ระหว่างทดลองใช้ (lead 29 พ.ย. 2569 ตามคำสั่ง PO "ถ้าสิ้นสุดให้เข้าระบบไม่ได้": ไม่มีการใช้ไม่จำกัดโดยทีมงานไม่ได้ตั้งวัน)
 * 3. ไม่มีทั้งสองอย่าง (tenant เดิม/seed ที่สร้างก่อนงานนี้) = ไม่จำกัด (null) — ทีมงานต้องตั้งวันให้ (OPEN ใน PROGRESS)
 */
export interface ServiceUntilInput {
  status: TenantStatus | string;
  sub: {
    serviceUntil: Date | null;
    trialEndsAt: Date | null;
    planSelectedAt: Date | null;
    cancelAtPeriodEnd: boolean;
  } | null;
}

/** YYYY-MM-DD ของคอลัมน์ DATE (Prisma คืนเป็น 00:00 UTC ของวันนั้น) */
export const dateOnly = (d: Date) => d.toISOString().slice(0, 10);

export type ServiceUntilSource = 'set' | 'trial';

export function effectiveServiceUntil(
  x: ServiceUntilInput,
): { day: string; source: ServiceUntilSource } | null {
  const s = x.sub;
  if (!s) return null;
  if (s.serviceUntil) return { day: dateOnly(s.serviceUntil), source: 'set' };
  if (s.trialEndsAt) return { day: bangkokToday(s.trialEndsAt), source: 'trial' };
  return null;
}

/** เลยวันใช้งานได้ถึงแล้วหรือยัง ณ `now` — วันนั้นยังใช้ได้ทั้งวัน (เวลาไทย) */
export const serviceDayPassed = (day: string, now: Date) => day < bangkokToday(now);

/** จำนวนวันที่เหลือ (วันนี้ = 0 · หมดแล้ว = ติดลบ) */
export function serviceDaysLeft(day: string, now: Date): number {
  return Math.round(
    (Date.parse(`${day}T00:00:00Z`) - Date.parse(`${bangkokToday(now)}T00:00:00Z`)) / 86_400_000,
  );
}

const SUB_SELECT = {
  serviceUntil: true,
  trialEndsAt: true,
  planSelectedAt: true,
  cancelAtPeriodEnd: true,
} as const;
const ROW_SELECT = {
  status: true,
  serviceExpiredAt: true,
  subscription: { select: SUB_SELECT },
} as const;

type ExpiryRow = {
  status: TenantStatus;
  serviceExpiredAt: Date | null;
  subscription: ServiceUntilInput['sub'];
};

/**
 * หมดวันใช้งานได้ถึง ณ `now` (ไม่รอ worker — review R-M2): ธงที่ worker/ทีมงานตั้ง หรือคำนวณจากวันที่มีผลสด
 * - ยกเลิกแล้ว (cancelled) = ไม่ปิด — กติกาส่งออกได้ถึงวันครบระยะเก็บของ P1-ST3-T07 (review R-M1)
 * - ทดลองใช้ที่ขอยกเลิกและไม่ได้ตั้งวัน = ไม่ปิด — PlanChangeService ยกเลิกเมื่อครบทดลอง (review ข้อ 15)
 */
export function expiredRow(x: ExpiryRow | null | undefined, now: Date): boolean {
  if (!x || x.status === 'CANCELLED') return false;
  if (x.serviceExpiredAt) return true;
  const s = x.subscription;
  if (x.status === 'TRIALING' && s?.cancelAtPeriodEnd && !s.serviceUntil) return false;
  const eff = effectiveServiceUntil({ status: x.status, sub: s });
  return !!eff && serviceDayPassed(eff.day, now);
}

type TenantReader = { tenant: { findUnique: (a: never) => Promise<unknown> } };

/** แถวสถานะ + วันใช้งานได้ถึงของ tenant (sandbox = บริษัทจริง) — query เดียว ใช้ทั้งด่านวันใช้งานได้ถึงและด่านสถานะ */
export async function serviceRowOf(db: TenantReader, tenantId: string): Promise<ExpiryRow | null> {
  const t = (await db.tenant.findUnique({
    where: { id: tenantId },
    select: { ...ROW_SELECT, liveTenant: { select: ROW_SELECT } },
  } as never)) as (ExpiryRow & { liveTenant: ExpiryRow | null }) | null;
  return t?.liveTenant ?? t;
}

/** tenant (หรือบริษัทจริงของ sandbox) หมดวันใช้งานได้ถึงแล้ว — ด่าน login / ทุกคำขอ / API key (query เดียว) */
export async function serviceExpiredNow(
  db: TenantReader,
  tenantId: string,
  now: Date,
): Promise<boolean> {
  return expiredRow(await serviceRowOf(db, tenantId), now);
}

/** วันที่แบบไทย (พ.ศ.) สำหรับเหตุผล/ข้อความที่ผู้ใช้เห็น เช่น "31 ธ.ค. 2569" (review ข้อ 11) */
export function thaiDay(day: string): string {
  return new Intl.DateTimeFormat('th-TH-u-ca-buddhist', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${day}T00:00:00Z`));
}

export const SERVICE_EXPIRED_AUDIT = 'tenant.service_expired';
export const SERVICE_RENEWED_AUDIT = 'platform.tenant_service_renewed';
export const SERVICE_UNTIL_SET_AUDIT = 'platform.service_until_set';
