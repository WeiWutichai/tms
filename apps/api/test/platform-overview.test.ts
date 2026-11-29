import type { NestExpressApplication } from '@nestjs/platform-express';
import { Prisma, type TenantStatus } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signPlatformToken } from '../src/auth/tokens';
import { Clock } from '../src/common/clock';
import { encodeId } from '../src/common/ids';
import { createTenantWithDefaults } from '../src/modules/tenants/bootstrap';
import {
  changePct,
  hourStart,
  KPI_SNAPSHOT_VERSION,
  PlatformOverviewService,
} from '../src/platform/platform-overview.service';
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
        createdAt: at(-200 * D),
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
  const activated = (
    key: string,
    when: Date,
    from: TenantStatus = 'TRIALING',
    to: TenantStatus = 'ACTIVE',
  ) =>
    db.tenantStatusHistory.create({
      data: {
        tenantId: ids[key]!,
        fromStatus: from,
        toStatus: to,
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
    const row = await db.platformInvoice.create({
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
    return row.id;
  }
  /** audit "บันทึกรับชำระ" ของใบ (ทางที่ 3 ของการนับว่าจ่าย) */
  const paymentAudit = (key: string, invoiceId: string, when: Date) =>
    db.auditLog.create({
      data: {
        tenantId: ids[key]!,
        actorId: 'platform:test',
        action: 'platform.invoice_payment_recorded',
        entityType: 'platform_invoice',
        entityId: invoiceId,
        at: when,
      },
    });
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
    // ตัวหาร = trial จบใน [ตอนนี้ − N วัน, ตอนนี้ − 14 วัน] (ยังอยู่ในช่วงผ่อนผัน = ยังไม่นับ) · การชำระต้องหลังเริ่ม trial
    // A: จบ −16 วัน · active 3 วันหลังจบ → จ่าย (30, 90)
    await mk('A', { status: 'ACTIVE', trialEndsAt: at(-16 * D) });
    await activated('A', at(-13 * D));
    // B: จบ −16 วัน · ไม่จ่าย (เข้า read_only เมื่อ 2 ชม.ก่อน = "read_only ใหม่")
    await mk('B', {
      status: 'READ_ONLY',
      trialEndsAt: at(-16 * D),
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
    await mk('G1', { status: 'ACTIVE', trialEndsAt: at(-20 * D), internal: true });
    await activated('G1', at(-19 * D));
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
    // Q: ACTIVE ก่อนเริ่ม trial รอบนี้ (−150 วัน) → trial ใหม่เริ่ม −50 วัน จบ −20 วัน ไม่จ่าย → ไม่นับว่าจ่าย (30, 90)
    await mk('Q', { status: 'READ_ONLY', trialEndsAt: at(-20 * D), statusChangedAt: at(-3 * D) });
    await activated('Q', at(-150 * D), 'PENDING_VERIFICATION', 'ACTIVE');
    await activated('Q', at(-50 * D), 'ACTIVE', 'TRIALING');
    // R: จบ −5 วัน ยังไม่จ่าย → ยังอยู่ในช่วงผ่อนผัน 14 วัน ไม่อยู่ในตัวหาร
    await mk('R', { status: 'PAST_DUE', trialEndsAt: at(-5 * D) });
    // S: จบ −20 วัน · audit รับชำระของใบที่ถูก void ทีหลัง → ไม่นับ (30, 90)
    await mk('S', { status: 'READ_ONLY', trialEndsAt: at(-20 * D), statusChangedAt: at(-3 * D) });
    // T: จบ −20 วัน · audit รับชำระบางส่วน (ใบยังใช้อยู่) 10 วันหลังจบ → จ่าย (30, 90)
    await mk('T', { status: 'ACTIVE', trialEndsAt: at(-20 * D) });
    // U: trial หมด 17 พ.ย. 09:00 เวลาไทย (ทดสอบขอบวันเวลาไทยของ "หมดพรุ่งนี้")
    await mk('U', { status: 'TRIALING', trialEndsAt: new Date('2026-11-17T09:00:00+07:00') });
    // M: รายปี ใบรายปี มี.ค. + ใบครั้งเดียว ก.ย. (ค่าติดตั้ง) → MRR ใช้ใบรายปี (1,000) ไม่ใช่ใบล่าสุด
    await mk('M', { status: 'ACTIVE', annual: true });
    // N: รายปี ใบ พ.ย. 2568 → คุ้ม พ.ย. 68 – ต.ค. 69 แล้วออกจากกราฟ (ยังไม่ต่ออายุ)
    await mk('N', { status: 'ACTIVE', annual: true });
    // O: รายเดือน ใบล่าสุด ส.ค. → นับ ส.ค.–ก.ย. (ยกยอด 1 เดือน) แล้วไม่นับ (เก่าเกิน 2 งวด)
    await mk('O', { status: 'ACTIVE' });

    // ── ใบแจ้งหนี้ค่าบริการ ──
    await inv('A', '2026-09', '1000.00', { paid: 'all' });
    await inv('A', '2026-10', '1200.00', { dueDate: '2026-11-10', paid: '100.00' }); // ค้าง 1,184.00
    await inv('A', '2026-10', '5000.00', { void: true }); // void ไม่นับ
    await inv('C', '2026-06', '12000.00', { paid: 'all', paidAt: at(-26 * D - 3600_000) }); // ÷ 12 = 1,000
    await inv('D', '2026-10', '500.50', { dueDate: '2026-11-08' }); // ค้าง 535.54
    await inv('G2', '2026-10', '9999.00', { paid: 'all' });
    await inv('G3', '2026-10', '777.00', { dueDate: '2026-11-01' });
    await inv('I', '2026-08', '700.00', { paid: 'all' }); // ยกเลิกแล้ว: ไม่อยู่ใน MRR/กราฟ (ชุด tenant เดียวกับการ์ด)
    await inv('E', '2026-11', '300.00', { dueDate: '2026-11-20' }); // งวดเดือนนี้: ใบล่าสุดของ E
    await inv('M', '2026-03', '12000.00', { paid: 'all' });
    await inv('M', '2026-09', '5000.00', { paid: 'all' }); // ครั้งเดียว
    await inv('N', '2025-11', '6000.00', { paid: 'all' }); // ÷ 12 = 500
    await inv('O', '2026-08', '800.00', { paid: 'all' });
    const sVoid = await inv('S', '2026-04', '100.00', { void: true });
    await paymentAudit('S', sVoid, at(-18 * D));
    const tInv = await inv('T', '2026-04', '100.00', { paid: '50.00' }); // งวดเก่า: ไม่อยู่ในกราฟ
    await paymentAudit('T', tInv, at(-10 * D));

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
    // 30 วัน (จบ −30…−14 วัน): A, B, H, Q, S, T · จ่าย A, H, T — G1/G3 internal · R ยังในช่วงผ่อนผัน
    expect(k.conversion.d30).toEqual({ ended: 6, paid: 3 });
    // 90 วัน: + C, D, I · จ่าย + C (D เลย 14 วัน · Q active ก่อนเริ่ม trial · S ใบ void · E นอกช่วง)
    expect(k.conversion.d90).toEqual({ ended: 9, paid: 4 });
  });

  it('MRR: รายเดือน = ใบงวดล่าสุดใน [m−1, m] · รายปี = ใบรายปีที่ยังคุ้ม ÷ 12 (ใบครั้งเดียวไม่แทน) · ไม่รวม isInternal/void/ยกเลิก', async () => {
    const k = await svc.compute(NOW);
    // A 1,200 (ต.ค. ยกยอด) + C 1,000 + D 500.50 + E 300 + M 1,000 (ไม่ใช่ 5,000 ÷ 12) — N หมดคุ้ม · O เก่าเกิน
    expect(k.mrr).toBe('4000.50');
  });

  it('กราฟ MRR 6 เดือนจนถึงเดือนนี้ = สูตรเดียวกับการ์ด (แท่งสุดท้าย = การ์ด) · รายปีออกจากกราฟหลัง 12 งวด · % เทียบเดือนก่อน', async () => {
    const k = await svc.compute(NOW);
    expect(k.mrrSeries).toEqual([
      { period: '2026-06', amount: '2500.00' }, // C 1,000 + M 1,000 + N 500
      { period: '2026-07', amount: '2500.00' },
      { period: '2026-08', amount: '3300.00' }, // + O 800
      { period: '2026-09', amount: '4300.00' }, // + A 1,000 · O ยกยอด
      { period: '2026-10', amount: '4200.50' }, // A 1,200 + D 500.50 · O เก่าเกิน · N งวดสุดท้าย
      { period: '2026-11', amount: '4000.50' }, // N ออก · E 300 · A/D ยกยอด ต.ค.
    ]);
    expect(k.mrrSeries[5]!.amount).toBe(k.mrr);
    expect(k.mrrChangePct).toBe('-4.8');
    // รอบบิลอ่านจาก subscription ปัจจุบัน (ใบไม่มีชนิด — OPEN): เปลี่ยน C เป็นรายเดือน = ใบ มิ.ย. เก่าเกิน → ไม่นับ
    await db.subscription.update({
      where: { tenantId: ids.C! },
      data: { billingCycle: 'monthly' },
    });
    expect((await svc.mrrAt(['2026-11']))[0]!.amount).toBe('3000.50');
    await db.subscription.update({ where: { tenantId: ids.C! }, data: { billingCycle: 'annual' } });
  });

  it('ลูกค้าตามสถานะ (ชุดเดียวกับตารางลูกค้า) · trial ใกล้หมด 7 วัน · รถ active · ค้างชำระรวม', async () => {
    const k = await svc.compute(NOW);
    expect(k.v).toBe(KPI_SNAPSHOT_VERSION);
    expect(k.tenantsByStatus).toEqual({
      pending_verification: 0,
      trialing: 3,
      active: 10,
      past_due: 3,
      read_only: 4,
      suspended: 0,
      cancelled: 1,
    });
    expect(k.tenantsTotal).toBe(21);
    expect(k.trialsEnding7d).toBe(3); // F, J, U
    expect(k.activeVehicles).toBe(2); // A 1 คัน (อีกคันตัดออก) + C — G2 internal ไม่นับ
    // A 1,284.00 − 100 + D 535.54 — G3 internal ไม่นับ · E ยังไม่ถึงกำหนด
    expect(k.overdue).toEqual({ amount: '1719.54', tenants: 2 });
  });

  it('ตารางลูกค้า ?trialEnds= ให้ผลชุดเดียวกับ KPI/รายการ (คลิกแล้วตัวเลขตรง)', async () => {
    const ref = (k: string) => encodeId('tenant', ids[k]!);
    const w = await as('SUPPORT').get('/v1/platform/tenants?trialEnds=7d&limit=200').expect(200);
    expect(w.body.map((t: { id: string }) => t.id).sort()).toEqual(
      [ref('F'), ref('J'), ref('U')].sort(),
    );
    const tm = await as('SUPPORT').get('/v1/platform/tenants?trialEnds=tomorrow').expect(200);
    expect(tm.body.map((t: { id: string }) => t.id)).toEqual([ref('J')]);
    await as('SUPPORT').get('/v1/platform/tenants?trialEnds=30d').expect(422);
  });

  it('ต้องจัดการวันนี้: trial หมดพรุ่งนี้ (ตามวันเวลาไทย) · read_only ใหม่ (24 ชม.) · connector ล้มเหลว', async () => {
    const todo = await svc.todo(NOW);
    expect(todo.trialsTomorrow.map((t) => t.id)).toEqual([ids.J]);
    expect(todo.readOnlyNew.map((t) => t.id)).toEqual([ids.B]);
    expect(todo.connectorsFailed.count).toBe(1);
    expect(todo.connectorsFailed.tenants).toHaveLength(1);
    // 23:30 น. ของ 15 พ.ย. → พรุ่งนี้ = 16 (J) · 00:30 น. ของ 16 พ.ย. (UTC ยังเป็นวันที่ 15) → พรุ่งนี้ = 17 (F, U — ไม่ใช่ J)
    const late = await svc.todo(new Date('2026-11-15T23:30:00+07:00'));
    expect(late.trialsTomorrow.map((t) => t.id)).toEqual([ids.J]);
    const early = await svc.todo(new Date('2026-11-16T00:30:00+07:00'));
    expect(early.trialsTomorrow.map((t) => t.id).sort()).toEqual([ids.F!, ids.U!].sort()); // F หมด 17 พ.ย. 10:00
  });

  it('PLT-100: KPI จาก snapshot รายชั่วโมง (ไม่ query สด) + เวลา "ข้อมูล ณ" · ล้ม/ยังไม่ถึงรอบ = ค่าล่าสุด', async () => {
    // ยังไม่มี snapshot → หน้าจอคำนวณครั้งแรกทันที
    const r1 = await as('SUPER_ADMIN').get('/v1/platform/overview').expect(200);
    expect(r1.body.asOf).toBe(NOW.toISOString());
    expect(r1.body.stale).toBe(false);
    expect(r1.body.mrr).toBe('4000.50');
    expect(r1.body.mrrChangePct).toBe('-4.8');
    expect(r1.body.conversion30).toEqual({ ended: 6, paid: 3 });
    expect(r1.body.tenantsTotal).toBe(21);
    expect(r1.body.todo.trialsTomorrow).toEqual([
      { id: encodeId('tenant', ids.J!), name: expect.any(String) },
    ]);
    expect(r1.body.todo.slipsPending).toBeNull();

    // ชั่วโมงเดียวกัน worker ไม่สร้างซ้ำ · ลูกค้าใหม่ยังไม่ขึ้นใน KPI จนกว่าจะถึงรอบถัดไป
    expect(await svc.scheduleDue(at(20 * 60_000))).toBeNull();
    await mk('L', { status: 'TRIALING', trialEndsAt: at(30 * D) });
    clock.set(at(30 * 60_000));
    const r2 = await as('BILLING').get('/v1/platform/overview').expect(200);
    expect(r2.body.tenantsTotal).toBe(21);
    expect(r2.body.asOf).toBe(NOW.toISOString());

    // ชั่วโมงถัดไป → snapshot ใหม่
    const next = at(3600_000);
    const s = await svc.scheduleDue(next);
    expect(s?.computedAt.toISOString()).toBe(next.toISOString());
    clock.set(at(3600_000 + 60_000));
    const r3 = await as('BILLING').get('/v1/platform/overview').expect(200);
    expect(r3.body.tenantsTotal).toBe(22);
    expect(r3.body.asOf).toBe(next.toISOString());

    // worker ล้มหลายรอบ → ค่าล่าสุด + stale
    clock.set(at(4 * 3600_000));
    const r4 = await as('BILLING').get('/v1/platform/overview').expect(200);
    expect(r4.body.asOf).toBe(next.toISOString());
    expect(r4.body.stale).toBe(true);
    expect(await db.platformKpiSnapshot.count()).toBe(2);

    // หลาย process สร้างพร้อมกันในชั่วโมงเดียว → 1 แถว
    const h5 = at(5 * 3600_000);
    const [x1, x2] = await Promise.all([svc.snapshot(h5), svc.snapshot(h5)]);
    expect(x1.id).toBe(x2.id);
    expect(await db.platformKpiSnapshot.count()).toBe(3);

    // snapshot รูปแบบเก่า (version ไม่ตรง) → คำนวณสดแทน
    const h7 = at(7 * 3600_000);
    await db.platformKpiSnapshot.create({
      data: { hour: hourStart(h7), computedAt: h7, data: { tenantsTotal: 1 } },
    });
    clock.set(at(7 * 3600_000 + 60_000));
    const r5 = await as('BILLING').get('/v1/platform/overview').expect(200);
    expect(r5.body.tenantsTotal).toBe(22);
    expect(r5.body.asOf).toBe(at(7 * 3600_000 + 60_000).toISOString());
    expect(r5.body.stale).toBe(false);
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

  it('MRR รายปี: ฐาน = ใบยอดสูงสุดที่ยังคุ้ม — ใบรายเดือนก่อนเปลี่ยนเป็นรายปี / ใบครั้งเดียวที่ออกก่อนใบรายปี ไม่กลายเป็นฐาน', async () => {
    const m = '2026-11';
    const before = new Prisma.Decimal((await svc.mrrAt([m]))[0]!.amount);
    // P: รายเดือน ม.ค.–ก.พ. (900) แล้วเปลี่ยนเป็นรายปี ใบ มี.ค. 12,000 → 1,000 (ไม่ใช่ 900 ÷ 12)
    await mk('P', { status: 'ACTIVE', annual: true });
    await inv('P', '2026-01', '900.00', { paid: 'all' });
    await inv('P', '2026-02', '900.00', { paid: 'all' });
    await inv('P', '2026-03', '12000.00', { paid: 'all' });
    // V: ใบครั้งเดียว ก.พ. 3,000 แล้วใบรายปี เม.ย. 9,600 → 800 (ไม่ใช่ 3,000 ÷ 12)
    await mk('V', { status: 'ACTIVE', annual: true });
    await inv('V', '2026-02', '3000.00', { paid: 'all' });
    await inv('V', '2026-04', '9600.00', { paid: 'all' });
    const after = new Prisma.Decimal((await svc.mrrAt([m]))[0]!.amount);
    expect(after.sub(before).toFixed(2)).toBe('1800.00');
  });
});
