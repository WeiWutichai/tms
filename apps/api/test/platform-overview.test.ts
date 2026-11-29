import type { NestExpressApplication } from '@nestjs/platform-express';
import { Prisma, type TenantStatus } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signPlatformToken } from '../src/auth/tokens';
import { Clock } from '../src/common/clock';
import { encodeId } from '../src/common/ids';
import { createTenantWithDefaults } from '../src/modules/tenants/bootstrap';
import { changePct, PlatformOverviewService } from '../src/platform/platform-overview.service';
import { api, bootApp, createTenant, platform, tokenFor, truncateAll } from './helpers';

/**
 * P1-ST4-T01 Console ภาพรวม (spec/01 §10.1 · PLT-100)
 * เกณฑ์ตรวจรับ: tenant isInternal 3 รายไม่ถูกนับใน MRR/อัตราเปลี่ยน · อัตราเปลี่ยนตรงกับตารางกรณี · KPI จาก snapshot รายชั่วโมง
 */
describe('changePct (pure — ไม่ใช้ float)', () => {
  it.each([
    ['2000.00', '2700.50', '35.0'],
    ['1000.00', '1084.00', '8.4'],
    ['1000.00', '900.00', '-10.0'],
    ['3.00', '4.00', '33.3'],
    ['3.00', '5.00', '66.7'],
    ['1000.00', '1000.00', '0.0'],
    ['0.00', '500.00', null],
  ])('%s → %s = %s', (a, b, out) => {
    expect(changePct(a, b)).toBe(out);
  });
});

describe('Console ภาพรวม (P1-ST4-T01)', () => {
  let app: NestExpressApplication;
  let clock: Clock;
  let svc: PlatformOverviewService;
  const db = platform();
  const staff: Record<string, string> = {};
  const as = (role: string) => api(app, staff[role]!);
  /** เวลาไทย 2026-11-15 10:00 (นาฬิกาที่ฉีดได้ — ทุกแถวในชุดข้อมูลตั้งเวลาเทียบจากค่านี้) */
  const NOW = new Date('2026-11-15T10:00:00+07:00');
  const D = 86_400_000;
  const at = (ms: number) => new Date(NOW.getTime() + ms);
  const ids: Record<string, string> = {};
  let invSeq = 0;

  async function mk(
    key: string,
    o: {
      status: TenantStatus;
      trialEndsAt?: Date | null;
      internal?: boolean;
      annual?: boolean;
      statusChangedAt?: Date;
    },
  ) {
    const t = await createTenantWithDefaults(db, {
      name: `บริษัท ${key} ${randomUUID().slice(0, 4)} จำกัด`,
      status: o.status,
    });
    await db.tenant.update({
      where: { id: t.id },
      data: {
        isInternal: !!o.internal,
        statusChangedAt: o.statusChangedAt ?? at(-60 * D),
      },
    });
    await db.subscription.update({
      where: { tenantId: t.id },
      data: {
        trialEndsAt: o.trialEndsAt ?? null,
        billingCycle: o.annual ? 'annual' : 'monthly',
      },
    });
    ids[key] = t.id;
    return t.id;
  }
  /** ประวัติ → active (Console "เปิดใช้งาน (ชำระแล้ว)" / รับชำระ) */
  const activated = (key: string, when: Date) =>
    db.tenantStatusHistory.create({
      data: {
        tenantId: ids[key]!,
        fromStatus: 'TRIALING',
        toStatus: 'ACTIVE',
        reason: 'ชำระค่าบริการแล้ว',
        actorType: 'platform_user',
        at: when,
      },
    });
  async function inv(
    key: string,
    period: string,
    subtotal: string,
    o: { dueDate?: string; paid?: string; paidAt?: Date; void?: boolean } = {},
  ) {
    const sub = new Prisma.Decimal(subtotal);
    const vat = sub.mul('0.07').toDecimalPlaces(2);
    const total = sub.add(vat);
    const paid = o.paid === 'all' ? total : new Prisma.Decimal(o.paid ?? '0');
    const status = o.void
      ? 'void'
      : paid.eq(total)
        ? 'paid'
        : paid.gt(0)
          ? 'partially_paid'
          : 'open';
    await db.platformInvoice.create({
      data: {
        tenantId: ids[key]!,
        number: `OV-${++invSeq}`,
        period,
        issueDate: new Date(`${period}-01T00:00:00Z`),
        dueDate: new Date(`${o.dueDate ?? '2026-12-31'}T00:00:00Z`),
        subtotal: sub,
        vatAmount: vat,
        total,
        paidAmount: paid,
        status,
        paidAt: status === 'paid' ? (o.paidAt ?? at(-30 * D)) : null,
        ...(o.void ? { voidedAt: at(-D), voidReason: 'บันทึกยอดผิด ออกใบใหม่แทน' } : {}),
      },
    });
  }
  const vehicle = (key: string, period: string, plate: string, excluded = false) =>
    db.activeVehicleUsage.create({
      data: {
        tenantId: ids[key]!,
        period,
        plateNormalized: plate,
        plate,
        rule: 'trip_started',
        firstCountedAt: at(-D),
        excludedAt: excluded ? at(-D) : null,
      },
    });

  beforeAll(async () => {
    await truncateAll();
    app = await bootApp();
    clock = app.get(Clock);
    clock.set(NOW);
    svc = app.get(PlatformOverviewService);
    for (const role of ['SUPER_ADMIN', 'SUPPORT', 'BILLING'] as const) {
      const u = await db.platformUser.create({
        data: {
          email: `${role.toLowerCase()}-${randomUUID().slice(0, 6)}@innovera.test`,
          name: `ทีม ${role}`,
          role,
          passwordHash: 'x',
          totpSecret: 'x',
        },
      });
      staff[role] = await signPlatformToken({ sub: u.id, role, tv: u.tokenVersion });
    }

    // ── ตารางกรณีอัตราเปลี่ยน trial → paid (spec/01 §10.1: ชำระ ≤ 14 วันหลัง trialEndsAt ÷ trial ที่จบในช่วง) ──
    // A: จบ −10 วัน · active +3 วันหลังจบ → จ่าย (30, 90)
    await mk('A', { status: 'ACTIVE', trialEndsAt: at(-10 * D) });
    await activated('A', at(-7 * D));
    // B: จบ −10 วัน · ไม่จ่าย (เข้า read_only เมื่อ 2 ชม.ก่อน = "read_only ใหม่")
    await mk('B', {
      status: 'READ_ONLY',
      trialEndsAt: at(-10 * D),
      statusChangedAt: at(-2 * 3600_000),
    });
    // C: จบ −40 วัน · ใบชำระครบ 14 วันหลังจบ − 1 ชม. (ขอบ) → จ่าย (90) · รอบรายปี
    await mk('C', { status: 'ACTIVE', trialEndsAt: at(-40 * D), annual: true });
    // D: จบ −40 วัน · active 15 วันหลังจบ (เลย 14 วัน) → ไม่นับ (90) · past_due
    await mk('D', { status: 'PAST_DUE', trialEndsAt: at(-40 * D) });
    await activated('D', at(-25 * D));
    // E: จบ −100 วัน (นอกช่วง 90 วัน) · จ่าย
    await mk('E', { status: 'ACTIVE', trialEndsAt: at(-100 * D) });
    await activated('E', at(-99 * D));
    // F: ยังทดลอง หมดอีก 2 วัน → ไม่อยู่ในตัวหาร · นับ "ทดลองใกล้หมด 7 วัน"
    await mk('F', { status: 'TRIALING', trialEndsAt: at(2 * D) });
    // G1–G3: isInternal 3 ราย (เกณฑ์ตรวจรับ) — ทั้ง trial ที่จ่าย, ใบรายเดือน, ใบค้างชำระ ต้องไม่ถูกนับ
    await mk('G1', { status: 'ACTIVE', trialEndsAt: at(-5 * D), internal: true });
    await activated('G1', at(-4 * D));
    await mk('G2', { status: 'ACTIVE', trialEndsAt: at(-50 * D), internal: true });
    await activated('G2', at(-49 * D));
    await mk('G3', { status: 'PAST_DUE', trialEndsAt: at(-20 * D), internal: true });
    // H: จบ −20 วัน · จ่ายก่อนหมด trial 5 วัน → จ่าย (30, 90)
    await mk('H', { status: 'ACTIVE', trialEndsAt: at(-20 * D) });
    await activated('H', at(-25 * D));
    // I: จบ −60 วัน · ไม่จ่าย ถูกยกเลิก (90)
    await mk('I', { status: 'CANCELLED', trialEndsAt: at(-60 * D) });
    // J: trial หมดพรุ่งนี้ (16 พ.ย. 15:00 เวลาไทย)
    await mk('J', { status: 'TRIALING', trialEndsAt: new Date('2026-11-16T15:00:00+07:00') });
    // K: read_only มา 3 วันแล้ว (ไม่ใช่ "ใหม่") · ไม่มี trial
    await mk('K', { status: 'READ_ONLY', statusChangedAt: at(-3 * D) });

    // ── ใบแจ้งหนี้ค่าบริการ (MRR = subtotal ก่อน VAT ของงวดล่าสุด · รายปี ÷ 12) ──
    await inv('A', '2026-09', '1000.00', { paid: 'all' });
    await inv('A', '2026-10', '1200.00', { dueDate: '2026-11-10', paid: '100.00' }); // ค้าง 1,184.00
    await inv('A', '2026-10', '5000.00', { void: true }); // void ไม่นับ
    await inv('C', '2026-06', '12000.00', { paid: 'all', paidAt: at(-26 * D - 3600_000) }); // ÷ 12 = 1,000
    await inv('D', '2026-10', '500.50', { dueDate: '2026-11-08' }); // ค้าง 535.54
    await inv('G2', '2026-10', '9999.00', { paid: 'all' });
    await inv('G3', '2026-10', '777.00', { dueDate: '2026-11-01' });
    await inv('I', '2026-08', '700.00', { paid: 'all' }); // ยกเลิกแล้ว: ไม่อยู่ใน MRR แต่อยู่ในกราฟย้อนหลัง
    await inv('E', '2026-11', '300.00', { dueDate: '2026-11-20' }); // งวดเดือนนี้: ใบล่าสุดของ E

    // ── รถ active เดือนนี้ ──
    await vehicle('A', '2026-11', '1กข1234');
    await vehicle('A', '2026-11', '1กข9999', true); // ตัดออก
    await vehicle('A', '2026-10', '1กข5555'); // เดือนก่อน
    await vehicle('C', '2026-11', '70-1234');
    await vehicle('G2', '2026-11', '80-1111'); // internal

    // ── connector ล้มเหลว ──
    await db.connector.create({ data: { tenantId: ids.E!, adapterKey: 'krs', status: 'ERROR' } });
    await db.connector.create({ data: { tenantId: ids.A!, adapterKey: 'krs', status: 'ACTIVE' } });
  });
  afterAll(async () => {
    clock.set(null);
    await app.close();
    await db.$disconnect();
  });

  it('อัตราเปลี่ยน trial → paid ตรงตารางกรณี · isInternal 3 รายไม่ถูกนับ', async () => {
    const k = await svc.compute(NOW);
    // 30 วัน: A, B, H จบในช่วง · จ่าย A, H (G1 internal ไม่นับ)
    expect(k.conversion.d30).toEqual({ ended: 3, paid: 2 });
    // 90 วัน: A, B, C, D, H, I · จ่าย A, C, H (D เลย 14 วัน · E นอกช่วง · G1/G2/G3 internal)
    expect(k.conversion.d90).toEqual({ ended: 6, paid: 3 });
  });

  it('MRR = subtotal งวดล่าสุดของ active/past_due (รายปี ÷ 12) ไม่รวม isInternal/void/ยกเลิก', async () => {
    const k = await svc.compute(NOW);
    // A 1,200 (งวด ต.ค.) + C 12,000 ÷ 12 + D 500.50 + E 300 (งวด พ.ย.) — G2/G3 internal · I ยกเลิก · void ไม่นับ
    expect(k.mrr).toBe('3000.50');
  });

  it('กราฟ MRR 6 งวด จนถึงงวดล่าสุดที่มีใบ · รายปีกระจาย 12 งวด · % เปลี่ยนจากงวดก่อน', async () => {
    const k = await svc.compute(NOW);
    expect(k.mrrSeries).toEqual([
      { period: '2026-06', amount: '1000.00' },
      { period: '2026-07', amount: '1000.00' },
      { period: '2026-08', amount: '1700.00' },
      { period: '2026-09', amount: '2000.00' },
      { period: '2026-10', amount: '2700.50' },
      { period: '2026-11', amount: '1300.00' },
    ]);
    expect(k.mrrChangePct).toBe('-51.9');
  });

  it('ลูกค้าตามสถานะ (ชุดเดียวกับตารางลูกค้า) · trial ใกล้หมด 7 วัน · รถ active · ค้างชำระรวม', async () => {
    const k = await svc.compute(NOW);
    expect(k.tenantsByStatus).toEqual({
      pending_verification: 0,
      trialing: 2,
      active: 6,
      past_due: 2,
      read_only: 2,
      suspended: 0,
      cancelled: 1,
    });
    expect(k.tenantsTotal).toBe(13);
    expect(k.trialsEnding7d).toBe(2); // F, J
    expect(k.activeVehicles).toBe(2); // A 1 คัน (อีกคันตัดออก) + C — G2 internal ไม่นับ
    // A 1,284.00 − 100 + D 535.54 — G3 internal ไม่นับ · E ยังไม่ถึงกำหนด
    expect(k.overdue).toEqual({ amount: '1719.54', tenants: 2 });
  });

  it('ต้องจัดการวันนี้: trial หมดพรุ่งนี้ · read_only ใหม่ (24 ชม.) · connector ล้มเหลว', async () => {
    const todo = await svc.todo(NOW);
    expect(todo.trialsTomorrow.map((t) => t.id)).toEqual([ids.J]);
    expect(todo.readOnlyNew.map((t) => t.id)).toEqual([ids.B]);
    expect(todo.connectorsFailed.count).toBe(1);
    expect(todo.connectorsFailed.tenants).toHaveLength(1);
  });

  it('PLT-100: KPI จาก snapshot รายชั่วโมง (ไม่ query สด) + เวลา "ข้อมูล ณ" · ล้ม/ยังไม่ถึงรอบ = ค่าล่าสุด', async () => {
    // ยังไม่มี snapshot → หน้าจอคำนวณครั้งแรกทันที
    const r1 = await as('SUPER_ADMIN').get('/v1/platform/overview').expect(200);
    expect(r1.body.asOf).toBe(NOW.toISOString());
    expect(r1.body.stale).toBe(false);
    expect(r1.body.mrr).toBe('3000.50');
    expect(r1.body.conversion30).toEqual({ ended: 3, paid: 2 });
    expect(r1.body.tenantsTotal).toBe(13);
    expect(r1.body.todo.trialsTomorrow).toEqual([
      { id: encodeId('tenant', ids.J!), name: expect.any(String) },
    ]);
    expect(r1.body.todo.slipsPending).toBeNull();

    // ชั่วโมงเดียวกัน worker ไม่สร้างซ้ำ · ลูกค้าใหม่ยังไม่ขึ้นใน KPI จนกว่าจะถึงรอบถัดไป
    expect(await svc.scheduleDue(at(20 * 60_000))).toBeNull();
    await mk('L', { status: 'TRIALING', trialEndsAt: at(30 * D) });
    clock.set(at(30 * 60_000));
    const r2 = await as('BILLING').get('/v1/platform/overview').expect(200);
    expect(r2.body.tenantsTotal).toBe(13);
    expect(r2.body.asOf).toBe(NOW.toISOString());

    // ชั่วโมงถัดไป → snapshot ใหม่
    const next = at(3600_000);
    const s = await svc.scheduleDue(next);
    expect(s?.computedAt.toISOString()).toBe(next.toISOString());
    clock.set(at(3600_000 + 60_000));
    const r3 = await as('BILLING').get('/v1/platform/overview').expect(200);
    expect(r3.body.tenantsTotal).toBe(14);
    expect(r3.body.asOf).toBe(next.toISOString());

    // worker ล้มหลายรอบ → ค่าล่าสุด + stale
    clock.set(at(4 * 3600_000));
    const r4 = await as('BILLING').get('/v1/platform/overview').expect(200);
    expect(r4.body.asOf).toBe(next.toISOString());
    expect(r4.body.stale).toBe(true);
    expect(await db.platformKpiSnapshot.count()).toBe(2);
    clock.set(NOW);
  });

  it('สิทธิ์: ทุก role ดูได้ · SUPPORT ไม่เห็น MRR (spec/01 §10.1 ข้อ 2) · token ลูกค้าเรียกไม่ได้', async () => {
    const sup = await as('SUPPORT').get('/v1/platform/overview').expect(200);
    expect(sup.body.mrr).toBeNull();
    expect(sup.body.mrrChangePct).toBeNull();
    expect(sup.body.mrrSeries).toEqual([]);
    expect(sup.body.overdue.amount).toEqual(expect.any(String));
    const fin = await as('BILLING').get('/v1/platform/overview').expect(200);
    expect(fin.body.mrrSeries).toHaveLength(6);
    const t = await createTenant(db);
    const res = await api(app, await tokenFor(t.id)).get('/v1/platform/overview');
    expect([401, 403]).toContain(res.status);
    await api(app).get('/v1/platform/overview').expect(401);
  });

  it('role แอปอ่าน/เขียน platform_kpi_snapshot ไม่ได้', async () => {
    const [p] = await db.$queryRaw<{ sel: boolean; ins: boolean }[]>`
      SELECT has_table_privilege('tms_app', 'platform_kpi_snapshot', 'SELECT') AS sel,
             has_table_privilege('tms_app', 'platform_kpi_snapshot', 'INSERT') AS ins`;
    expect(p).toEqual({ sel: false, ins: false });
    await expect(db.$executeRaw`DELETE FROM platform_kpi_snapshot`).rejects.toThrow();
  });
});
