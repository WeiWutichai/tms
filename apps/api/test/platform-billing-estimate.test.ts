import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaClient } from '@prisma/client';
import { decimalFromSatang, satangFromDecimal } from '@tms/domain';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signPlatformToken } from '../src/auth/tokens';
import { Clock } from '../src/common/clock';
import { encodeId } from '../src/common/ids';
import { ensureSubscription } from '../src/modules/entitlements/subscription';
import { BILLING_USAGE_CSV_HEADER } from '../src/platform/platform-billing.controller';
import { api, bootApp, platform, truncateAll } from './helpers';

/**
 * P1-ST3-T01 ประมาณการค่าบริการ + usage CSV ใน Console การเงิน (docs/02 §5 · R-03 · D-40/D-41)
 * เกณฑ์ตรวจรับ: ผลรวม CSV = ผลรวมประมาณการของทุก tenant · tenant isInternal/sandbox ไม่อยู่ในไฟล์ ·
 * (ตารางกรณีคำนวณอยู่ที่ packages/domain/src/billing-estimate.test.ts)
 */
describe('Console การเงิน: ประมาณการ + usage CSV (P1-ST3-T01)', () => {
  let app: NestExpressApplication;
  const db = platform();
  const owner = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
  const staff: Record<string, string> = {};
  const PERIOD = '2026-11';
  const ids: Record<string, string> = {};

  async function tenant(
    name: string,
    planCode: string,
    sub: { status?: string; currentPeriodStart?: Date; currentPeriodEnd?: Date } = {
      status: 'active',
    },
  ) {
    const t = await db.$transaction(async (tx) => {
      const t = await tx.tenant.create({ data: { name, planCode } });
      await ensureSubscription(tx, t.id);
      return t;
    });
    await owner.subscription.update({ where: { tenantId: t.id }, data: sub });
    return t;
  }
  async function vehicles(tenantId: string, own: number, sub: number, period = PERIOD) {
    const rows = [
      ...Array.from({ length: own }, (_, i) => ({ k: `OWN${i}`, sub: false })),
      ...Array.from({ length: sub }, (_, i) => ({ k: `SUB${i}`, sub: true })),
    ];
    await owner.activeVehicleUsage.createMany({
      data: rows.map((r) => ({
        tenantId,
        period,
        plateNormalized: `${r.k}-${tenantId.slice(0, 4)}`,
        plate: r.k,
        subcontract: r.sub,
        rule: 'trip_started',
        firstCountedAt: new Date('2026-11-05T10:00:00+07:00'),
      })),
    });
  }

  beforeAll(async () => {
    await truncateAll();
    app = await bootApp();
    app.get(Clock).set(new Date('2026-11-20T10:00:00+07:00'));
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
    // Starter 350/คัน ขั้นต่ำ 2,500 · 12 คัน = 4,200
    const a = await tenant('ก ขนส่ง', 'start');
    await vehicles(a.id, 12, 0);
    // Starter 5 คัน → ขั้นต่ำ 2,500 · แถวที่การเงินตัดออกไม่นับ
    const b = await tenant('ข ขนส่ง', 'start');
    await vehicles(b.id, 5, 0);
    await owner.activeVehicleUsage.create({
      data: {
        tenantId: b.id,
        period: PERIOD,
        plateNormalized: 'EXCL',
        rule: 'trip_started',
        firstCountedAt: new Date(),
        excludedAt: new Date(),
      },
    });
    // Growth รายปี committed 20, ใช้ 22 + รถร่วม 2 (ปิดยอดแล้ว weight 0.50) → เกิน 3 × 238 = 714
    const c = await tenant('ค ขนส่ง', 'std');
    await owner.subscription.update({
      where: { tenantId: c.id },
      data: { billingCycle: 'annual', committedVehicles: 20 },
    });
    await vehicles(c.id, 22, 2);
    await owner.usageRecord.create({
      data: {
        tenantId: c.id,
        metric: 'vehicles.active',
        period: PERIOD,
        value: 24,
        status: 'finalized',
        finalizedAt: new Date(),
        detail: { own: 22, subcontract: 2, subconWeight: '0.50' },
      },
    });
    // Enterprise ตกลงราคา → ประมาณการไม่ได้ (ยอด null)
    const d = await tenant('ง ขนส่ง', 'ent');
    await vehicles(d.id, 250, 0);
    // isInternal + sandbox ไม่อยู่ในไฟล์
    const internal = await tenant('demo ภายใน', 'start');
    await owner.tenant.update({ where: { id: internal.id }, data: { isInternal: true } });
    await vehicles(internal.id, 30, 0);
    const sb = await db.tenant.create({
      data: { name: 'sandbox ก', mode: 'test', liveTenantId: a.id, planCode: 'start' },
    });
    // docs/02 §2 + D-43: ทดลองใช้ไม่คิดเงิน · cancelled นับเฉพาะเมื่อรอบที่จ่ายแล้วยังคร่อมเดือน
    const trial = await tenant('ทดลอง ขนส่ง', 'start', { status: 'trialing' });
    await vehicles(trial.id, 8, 0);
    const cIn = await tenant('จ ขนส่ง', 'start', {
      status: 'cancelled',
      currentPeriodStart: new Date('2026-10-15T00:00:00+07:00'),
      currentPeriodEnd: new Date('2026-11-15T00:00:00+07:00'),
    });
    await vehicles(cIn.id, 3, 0);
    const cOut = await tenant('เลิกแล้ว ขนส่ง', 'start', {
      status: 'cancelled',
      currentPeriodStart: new Date('2026-10-01T00:00:00+07:00'),
      currentPeriodEnd: new Date('2026-11-01T00:00:00+07:00'),
    });
    await vehicles(cOut.id, 3, 0);
    const pd = await tenant('ฉ ขนส่ง', 'start', { status: 'past_due' });
    await vehicles(pd.id, 10, 0);
    // เดือนอื่นไม่ปน
    await vehicles(a.id, 40, 0, '2026-10');
    Object.assign(ids, { a: a.id, b: b.id, c: c.id, d: d.id, internal: internal.id, sb: sb.id });
  });
  afterAll(async () => {
    app.get(Clock).set(null);
    await app.close();
    await owner.$disconnect();
    await db.$disconnect();
  });

  it('ประมาณการตามแพ็กเกจ/รอบบิล · ไม่รวม isInternal/sandbox', async () => {
    const r = await api(app, staff.BILLING)
      .get(`/v1/platform/billing/estimates?period=${PERIOD}`)
      .expect(200);
    expect(r.body.period).toBe(PERIOD);
    const names = r.body.data.map((x: { tenantName: string }) => x.tenantName);
    // ไม่มี trial / cancelled ที่รอบจบก่อนเดือน / isInternal / sandbox
    expect(names).toEqual(['ก ขนส่ง', 'ข ขนส่ง', 'ค ขนส่ง', 'ง ขนส่ง', 'จ ขนส่ง', 'ฉ ขนส่ง']);
    const [a, b, c, d, e, f] = r.body.data;
    // [OPEN — PO] เลิกกลางเดือน = ขั้นต่ำเต็มเดือน (ไม่ pro-rate)
    expect(e).toMatchObject({ subscriptionStatus: 'cancelled', subtotal: '2500.00' });
    expect(f).toMatchObject({ subscriptionStatus: 'past_due', subtotal: '3500.00' });
    expect(a).toMatchObject({
      tenantId: encodeId('tenant', ids.a!),
      planCode: 'start',
      billingCycle: 'monthly',
      usageStatus: 'open',
      ownVehicles: 12,
      subtotal: '4200.00',
      vatEstimate: '294.00',
      minimumApplied: false,
    });
    expect(b).toMatchObject({ ownVehicles: 5, minimumApplied: true, subtotal: '2500.00' });
    expect(c).toMatchObject({
      billingCycle: 'annual',
      committedVehicles: 20,
      usageStatus: 'finalized',
      subconWeight: '0.50',
      billableVehicles: '23.00',
      // 3 คัน × 280 × 0.85 = 714
      subtotal: '714.00',
      annualPrepaid: '57120.00',
    });
    expect(d).toMatchObject({ planCode: 'ent', ownVehicles: 250, subtotal: null });
    expect(r.body.subtotal).toBe('13414.00');
  });

  it('ผลรวม CSV = ผลรวมประมาณการ · ไม่มี isInternal/sandbox · ลง platform audit', async () => {
    const est = await api(app, staff.SUPER_ADMIN)
      .get(`/v1/platform/billing/estimates?period=${PERIOD}`)
      .expect(200);
    const r = await api(app, staff.BILLING)
      .get(`/v1/platform/billing/usage-export?period=${PERIOD}`)
      .buffer(true)
      .parse((res, cb) => {
        let s = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => (s += c));
        res.on('end', () => cb(null, s));
      })
      .expect(200);
    expect(r.headers['content-type']).toMatch(/text\/csv/);
    expect(r.headers['content-disposition']).toContain(`tms-usage-${PERIOD}.csv`);
    const text = (r.body as string).replace(/^﻿/, '');
    const lines = text.trim().split('\r\n');
    expect(lines[0]).toBe(BILLING_USAGE_CSV_HEADER.join(','));
    expect(lines).toHaveLength(7);
    const col = BILLING_USAGE_CSV_HEADER.indexOf('ยอดก่อน VAT');
    const sum = lines
      .slice(1)
      .map((l) => l.split(',')[col] ?? '')
      .filter(Boolean)
      .reduce((s, v) => s + satangFromDecimal(v), 0n);
    expect(decimalFromSatang(sum)).toBe(est.body.subtotal);
    expect(text).not.toContain('demo ภายใน');
    expect(text).not.toContain('sandbox');
    expect(text).not.toContain('ทดลอง ขนส่ง');
    expect(text).not.toContain('เลิกแล้ว ขนส่ง');
    expect(text).not.toContain(encodeId('tenant', ids.internal!));
    const log = await db.platformAuditLog.findFirst({
      where: { action: 'platform.billing_usage_exported' },
      orderBy: { seq: 'desc' },
    });
    expect(log?.after).toMatchObject({ period: PERIOD, rows: 6, subtotal: '13414.00' });
  });

  it('สิทธิ์: SUPPORT → 403 · ไม่ login → 401 · period ผิดรูปแบบ → 422', async () => {
    await api(app, staff.SUPPORT).get('/v1/platform/billing/estimates').expect(403);
    await api(app, staff.SUPPORT).get('/v1/platform/billing/usage-export').expect(403);
    await api(app).get('/v1/platform/billing/estimates').expect(401);
    await api(app, staff.BILLING).get('/v1/platform/billing/estimates?period=2026-13').expect(422);
  });

  it('ไม่ส่ง period = เดือนนี้ (เวลาไทย)', async () => {
    const r = await api(app, staff.BILLING).get('/v1/platform/billing/estimates').expect(200);
    expect(r.body.period).toBe('2026-11');
  });
});
