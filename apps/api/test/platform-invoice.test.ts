import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaClient, type TenantStatus } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signPlatformToken } from '../src/auth/tokens';
import { Clock } from '../src/common/clock';
import { encodeId } from '../src/common/ids';
import { DbService } from '../src/db/db.service';
import {
  checkInvoiceFields,
  dateCell,
} from '../src/modules/platform-invoices/platform-invoice.service';
import { createTenantWithDefaults } from '../src/modules/tenants/bootstrap';
import { TenantLifecycleService } from '../src/modules/tenants/tenant-lifecycle.service';
import { isPlatformInvoicePdfUpload } from '../src/platform/platform-invoices.controller';
import { api, bootApp, platform, truncateAll, validTaxId } from './helpers';

/**
 * P1-ST3-T02 ใบแจ้งหนี้ค่าบริการที่ออกนอก TMS (plan/13 R-03 · docs/02 §5 · spec/01 §10.6)
 * เกณฑ์ตรวจรับ: บันทึกใบครบกำหนดเมื่อวาน → tenant `past_due` ใน cron ถัดไป · void ไม่มีเหตุผล → 422 ·
 * TMS ไม่ออกเลขเอกสารแพลตฟอร์มเอง (ไม่มี sequence) · ห้ามแก้ยอดหลังบันทึก (void แล้วบันทึกใหม่ + เหตุผล)
 */
describe('กติกาของใบ (pure)', () => {
  const base = {
    number: 'INV-1',
    period: '2026-10',
    issueDate: '2026-11-01',
    dueDate: '2026-11-08',
    subtotal: '1000.00',
    vatAmount: '70.00',
    total: '1070.00',
  };
  it('ยอดก่อน VAT + VAT = รวม · ไม่คำนวณภาษีเอง (VAT 0 ได้)', () => {
    expect(checkInvoiceFields(base)).toEqual([]);
    expect(checkInvoiceFields({ ...base, vatAmount: '0', total: '1000' })).toEqual([]);
    expect(checkInvoiceFields({ ...base, total: '1070.01' }).map((e) => e.code)).toEqual([
      'amount_mismatch',
    ]);
    expect(
      checkInvoiceFields({ ...base, subtotal: '0', vatAmount: '0', total: '0' })[0]!.code,
    ).toBe('amount_positive');
    expect(checkInvoiceFields({ ...base, subtotal: '1,000' })[0]!.code).toBe('money_format');
  });
  it('วันที่: มีจริง · ครบกำหนดไม่ก่อนวันออก · งวด YYYY-MM', () => {
    expect(checkInvoiceFields({ ...base, issueDate: '2026-02-30' })[0]!.field).toBe('issueDate');
    expect(checkInvoiceFields({ ...base, dueDate: '2026-10-31' })[0]!.code).toBe(
      'due_before_issue',
    );
    expect(checkInvoiceFields({ ...base, period: '2026-13' })[0]!.field).toBe('period');
    expect(checkInvoiceFields({ ...base, number: '  ' })[0]!.field).toBe('number');
  });
  it('วันที่จาก CSV: DD/MM/YYYY (พ.ศ./ค.ศ.) → YYYY-MM-DD', () => {
    expect(dateCell('8/11/2569')).toBe('2026-11-08');
    expect(dateCell('08/11/2026')).toBe('2026-11-08');
    expect(dateCell('2026-11-08')).toBe('2026-11-08');
  });
  it('body parser รับ PDF ดิบเฉพาะ PUT .../pdf ที่มี Bearer', () => {
    const url = `/v1/platform/invoices/pinv_${'a'.repeat(32)}/pdf`;
    const auth = { authorization: 'Bearer x' };
    expect(isPlatformInvoicePdfUpload({ method: 'PUT', url, headers: auth })).toBe(true);
    expect(isPlatformInvoicePdfUpload({ method: 'PUT', url, headers: {} })).toBe(false);
    expect(isPlatformInvoicePdfUpload({ method: 'POST', url, headers: auth })).toBe(false);
    expect(
      isPlatformInvoicePdfUpload({ method: 'PUT', url: `${url}?reason=x`, headers: auth }),
    ).toBe(true);
    expect(isPlatformInvoicePdfUpload({ method: 'PUT', url: `${url}/x`, headers: auth })).toBe(
      false,
    );
  });
});

describe('ใบแจ้งหนี้ค่าบริการ (P1-ST3-T02)', () => {
  let app: NestExpressApplication;
  let clock: Clock;
  let svc: TenantLifecycleService;
  const db = platform();
  const owner = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
  const staff: Record<string, string> = {};
  const as = (role: string) => api(app, staff[role]!);
  const fin = () => as('BILLING');
  /** เวลาไทย 2026-11-15 10:00 */
  const NOW = new Date('2026-11-15T10:00:00+07:00');
  let seq = 0;
  /** cron ณ เวลาที่กำหนด (นาฬิกาที่ฉีดได้ — เวลาในประวัติ = เวลารัน) */
  const cronAt = (iso: string) => {
    clock.set(new Date(iso));
    return svc.sweep(new Date(iso));
  };

  async function tenant(status: TenantStatus = 'ACTIVE', name?: string) {
    const t = await createTenantWithDefaults(db, {
      name: name ?? `บริษัท ใบแจ้งหนี้ ${randomUUID().slice(0, 6)} จำกัด`,
      status,
    });
    return { id: t.id, ref: encodeId('tenant', t.id) };
  }
  const body = (tenantRef: string, over: Record<string, unknown> = {}) => ({
    tenantId: tenantRef,
    number: `INV-2611-${String(++seq).padStart(4, '0')}`,
    period: '2026-10',
    description: 'ค่าบริการ TMS ต.ค. 2569 · 24 คัน',
    issueDate: '2026-11-01',
    dueDate: '2026-11-08',
    subtotal: '6720.00',
    vatAmount: '470.40',
    total: '7190.40',
    reason: 'บันทึกใบแจ้งหนี้ประจำเดือน ต.ค. 2569',
    ...over,
  });

  beforeAll(async () => {
    await truncateAll();
    app = await bootApp();
    clock = app.get(Clock);
    clock.set(NOW);
    svc = app.get(TenantLifecycleService);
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
  });
  afterAll(async () => {
    clock.set(null);
    await app.close();
    await owner.$disconnect();
    await db.$disconnect();
  });

  it('บันทึกใบ: เลขที่มาจากระบบบัญชี (ไม่มี sequence ของแพลตฟอร์ม) · support ดูได้แต่บันทึกไม่ได้', async () => {
    const t = await tenant();
    const seqBefore = await owner.documentSequence.count();
    const res = await fin()
      .post('/v1/platform/invoices')
      .send(body(t.ref, { number: 'ACC-77' }));
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      tenantId: t.ref,
      number: 'ACC-77',
      status: 'open',
      subtotal: '6720.00',
      vatAmount: '470.40',
      total: '7190.40',
      paidAmount: '0.00',
      outstanding: '7190.40',
      overdue: true, // ครบกำหนด 8 พ.ย. < วันนี้ 15 พ.ย.
      hasPdf: false,
      source: 'console',
      createdByName: 'ทีม BILLING',
    });
    expect(res.body.id).toMatch(/^pinv_[0-9a-f]{32}$/);
    // ไม่มีเลขที่ = บันทึกไม่ได้ (TMS ไม่ออกเลขแทน) · ไม่มีการใช้ document_sequence
    const { number: _n, ...noNumber } = body(t.ref);
    expect((await fin().post('/v1/platform/invoices').send(noNumber)).status).toBe(422);
    expect(await owner.documentSequence.count()).toBe(seqBefore);
    const seqs = await owner.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_class WHERE relkind = 'S' AND relname ILIKE '%platform_invoice%'`;
    expect(seqs[0]!.n).toBe(0);
    // support ดูได้ · บันทึกไม่ได้
    expect((await as('SUPPORT').get(`/v1/platform/invoices/${res.body.id}`)).status).toBe(200);
    expect((await as('SUPPORT').post('/v1/platform/invoices').send(body(t.ref))).status).toBe(403);
    // audit ของ tenant
    const audit = await owner.auditLog.findFirst({
      where: { tenantId: t.id, action: 'platform.invoice_recorded' },
    });
    expect(audit).toMatchObject({ entityType: 'platform_invoice', reason: body(t.ref).reason });
    expect(audit!.actorId).toMatch(/^platform:/);
  });

  it('ยอดไม่สอดคล้อง / เลขซ้ำ / tenant sandbox → ปฏิเสธ', async () => {
    const t = await tenant();
    expect(
      (
        await fin()
          .post('/v1/platform/invoices')
          .send(body(t.ref, { total: '7190.41' }))
      ).body.errors[0].code,
    ).toBe('amount_mismatch');
    const b = body(t.ref);
    expect((await fin().post('/v1/platform/invoices').send(b)).status).toBe(201);
    const dup = await fin()
      .post('/v1/platform/invoices')
      .send({ ...b, number: ` ${b.number.toLowerCase()} ` });
    expect(dup.status).toBe(409);
    const sb = await db.tenant.create({
      data: { name: 'sandbox', mode: 'test', liveTenantId: t.id },
    });
    const r = await fin()
      .post('/v1/platform/invoices')
      .send(body(encodeId('tenant', sb.id)));
    expect(r.status).toBe(422);
    expect(r.body.errors[0].code).toBe('unknown_tenant');
  });

  it('void: ไม่มีเหตุผล → 422 · มีเหตุผล → void · ยอดแก้ไม่ได้ (DB) · บันทึกใหม่แทนด้วยเลขเดิม', async () => {
    const t = await tenant();
    const b = body(t.ref);
    const inv = (await fin().post('/v1/platform/invoices').send(b)).body;
    const url = `/v1/platform/invoices/${inv.id}/void`;
    const empty = await fin().post(url).send({});
    expect(empty.status).toBe(422);
    expect(new Set(empty.body.errors.map((e: { field: string }) => e.field))).toEqual(
      new Set(['reason']),
    );
    expect(empty.body.errors.some((e: { code: string }) => /max/i.test(e.code))).toBe(false);
    expect((await fin().post(url).send({ reason: 'สั้น' })).status).toBe(422);
    // review S6: ต้อง step-up ของ Console (ไม่มี X-Step-Up → 403 step_up_required)
    const noSu = await request(app.getHttpServer())
      .post(url)
      .set('Authorization', `Bearer ${staff.BILLING}`)
      .send({ reason: 'ยอดผิดจากระบบบัญชี ต้องออกใหม่' });
    expect(noSu.status).toBe(403);
    expect(noSu.body.code).toBe('step_up_required');
    expect(
      (await as('SUPPORT').post(url).send({ reason: 'ยอดผิดจากระบบบัญชี ต้องออกใหม่' })).status,
    ).toBe(403);
    // ยอดแก้ไม่ได้แม้ role platform ตรง ๆ (trigger) · ลบไม่ได้
    const id = (await db.platformInvoice.findFirstOrThrow({ where: { number: b.number } })).id;
    await expect(
      db.platformInvoice.update({
        where: { id },
        data: { total: '1.00', subtotal: '1.00', vatAmount: '0' },
      }),
    ).rejects.toThrow(/immutable/);
    await expect(db.platformInvoice.delete({ where: { id } })).rejects.toThrow();
    const v = await fin().post(url).send({ reason: 'ยอดผิดจากระบบบัญชี ต้องออกใหม่' });
    expect(v.status).toBe(200);
    expect(v.body).toMatchObject({
      status: 'void',
      voidReason: 'ยอดผิดจากระบบบัญชี ต้องออกใหม่',
      outstanding: '0.00',
      overdue: false,
    });
    expect((await fin().post(url).send({ reason: 'ยกเลิกซ้ำอีกครั้งทดสอบ' })).status).toBe(409);
    await expect(
      db.platformInvoice.update({ where: { id }, data: { voidReason: 'แก้เหตุผลย้อนหลังทดสอบ' } }),
    ).rejects.toThrow(/void/);
    // บันทึกใหม่ด้วยเลขเดิม + อ้างใบที่ void
    const re = await fin()
      .post('/v1/platform/invoices')
      .send({
        ...b,
        total: '7200.00',
        vatAmount: '480.00',
        replacesInvoiceId: inv.id,
        reason: 'บันทึกใหม่แทนใบที่ยอดผิด',
      });
    expect(re.status).toBe(201);
    expect(re.body).toMatchObject({
      number: b.number,
      total: '7200.00',
      replacesInvoiceId: inv.id,
    });
    expect((await fin().get(`/v1/platform/invoices/${inv.id}`)).body.replacedById).toBe(re.body.id);
    // แทนใบเดิมซ้ำไม่ได้ · แทนใบที่ยังไม่ void ไม่ได้
    const again = await fin()
      .post('/v1/platform/invoices')
      .send(body(t.ref, { replacesInvoiceId: inv.id }));
    expect(again.status).toBe(409);
    const notVoid = await fin()
      .post('/v1/platform/invoices')
      .send(body(t.ref, { replacesInvoiceId: re.body.id }));
    expect(notVoid.body.errors[0].code).toBe('replaces_not_void');
  });

  it('เกณฑ์ตรวจรับ: บันทึกใบครบกำหนดเมื่อวาน → tenant past_due ใน cron ถัดไป (ครบกำหนดวันนี้ยังไม่เปลี่ยน)', async () => {
    const late = await tenant();
    const today = await tenant();
    const trial = await tenant('TRIALING');
    await fin()
      .post('/v1/platform/invoices')
      .send(body(late.ref, { issueDate: '2026-11-07', dueDate: '2026-11-14' }));
    await fin()
      .post('/v1/platform/invoices')
      .send(body(today.ref, { issueDate: '2026-11-08', dueDate: '2026-11-15' }));
    await fin()
      .post('/v1/platform/invoices')
      .send(body(trial.ref, { issueDate: '2026-11-07', dueDate: '2026-11-14' }));
    // บันทึกแล้วยังไม่เปลี่ยนทันที — เปลี่ยนใน cron
    expect((await db.tenant.findUniqueOrThrow({ where: { id: late.id } })).status).toBe('ACTIVE');
    const r = await svc.sweep(new Date('2026-11-15T00:30:00+07:00'));
    expect(r.failed).toBe(0);
    const l = await db.tenant.findUniqueOrThrow({
      where: { id: late.id },
      include: { subscription: true },
    });
    expect(l.status).toBe('PAST_DUE');
    expect(l.dunningKind).toBe('invoice');
    // B2: วัน 0 = max(วันครบกำหนด 14, วันที่บันทึก 15) = 15
    expect(l.pastDueSince!.toISOString().slice(0, 10)).toBe('2026-11-15');
    expect(l.subscription!.status).toBe('past_due');
    expect((await db.tenant.findUniqueOrThrow({ where: { id: today.id } })).status).toBe('ACTIVE');
    // สถานะอื่น (trial) ไม่เปลี่ยนจากใบ
    expect((await db.tenant.findUniqueOrThrow({ where: { id: trial.id } })).status).toBe(
      'TRIALING',
    );
    // รันซ้ำไม่เปลี่ยนผล
    const again = await svc.sweep(new Date('2026-11-15T01:00:00+07:00'));
    expect(again.transitions).toBe(0);
    // วันถัดไป ใบของ today เลยกำหนด
    await svc.sweep(new Date('2026-11-16T00:30:00+07:00'));
    expect((await db.tenant.findUniqueOrThrow({ where: { id: today.id } })).status).toBe(
      'PAST_DUE',
    );
  });

  it('B2: บันทึกย้อนหลัง (ครบกำหนดนานแล้ว) → เริ่มที่ past_due ไม่ข้ามขั้น (วัน 0 = วันที่บันทึก) แล้วเดินตามตาราง dunning', async () => {
    const t = await tenant();
    await fin()
      .post('/v1/platform/invoices')
      .send(body(t.ref, { issueDate: '2026-10-01', dueDate: '2026-10-08' }));
    await cronAt('2026-11-16T00:30:00+07:00');
    let x = await db.tenant.findUniqueOrThrow({ where: { id: t.id } });
    expect(x.status).toBe('PAST_DUE');
    expect(x.pastDueSince!.toISOString().slice(0, 10)).toBe('2026-11-15');
    // ระหว่าง past_due (วัน 1–7) ไม่เปลี่ยน · วันที่ 8 → read_only
    await cronAt('2026-11-22T00:30:00+07:00');
    expect((await db.tenant.findUniqueOrThrow({ where: { id: t.id } })).status).toBe('PAST_DUE');
    await cronAt('2026-11-23T00:30:00+07:00');
    clock.set(NOW);
    x = await db.tenant.findUniqueOrThrow({ where: { id: t.id } });
    expect(x.status).toBe('READ_ONLY');
    // ประวัติเรียงตามเวลา ไม่มีขั้นที่ข้าม · อีเมลแจ้งทุกขั้น
    const h = await db.tenantStatusHistory.findMany({
      where: { tenantId: t.id },
      orderBy: { seq: 'asc' },
    });
    expect(h.map((r) => r.toStatus)).toEqual(['PAST_DUE', 'READ_ONLY']);
    expect(h[0]!.at.getTime()).toBeLessThan(h[1]!.at.getTime());
  });

  it('S1: cron หยุดไปหลายวัน → past_due ประทับวันที่มีผลจริง + เหตุผลบันทึกย้อนหลัง (ประวัติเรียงเวลา)', async () => {
    const t = await tenant();
    await fin()
      .post('/v1/platform/invoices')
      .send(body(t.ref, { issueDate: '2026-11-08', dueDate: '2026-11-15' }));
    // บันทึก 15 พ.ย. · cron รอบแรกที่ได้รัน = 20 พ.ย. (วัน 5)
    await svc.sweep(new Date('2026-11-20T00:30:00+07:00'));
    const h = await db.tenantStatusHistory.findMany({
      where: { tenantId: t.id },
      orderBy: { seq: 'asc' },
    });
    expect(h.map((r) => r.toStatus)).toEqual(['PAST_DUE']);
    expect(h[0]!.at.toISOString()).toBe(new Date('2026-11-16T00:30:00+07:00').toISOString());
    expect(h[0]!.reason).toContain('บันทึกย้อนหลัง');
  });

  it('B1: ยกเลิกใบที่เลยกำหนดขณะ past_due → กลับ active · cron อ่านก่อนการชำระ commit → ไม่เปลี่ยน (การชำระชนะ)', async () => {
    const t = await tenant();
    const inv = (
      await fin()
        .post('/v1/platform/invoices')
        .send(body(t.ref, { issueDate: '2026-11-01', dueDate: '2026-11-08' }))
    ).body;
    await svc.sweep(new Date('2026-11-16T00:30:00+07:00'));
    expect((await db.tenant.findUniqueOrThrow({ where: { id: t.id } })).status).toBe('PAST_DUE');
    const v = await fin()
      .post(`/v1/platform/invoices/${inv.id}/void`)
      .send({ reason: 'ใบออกผิดลูกค้า ยกเลิกในระบบบัญชีแล้ว' });
    expect(v.status).toBe(200);
    const x = await db.tenant.findUniqueOrThrow({ where: { id: t.id } });
    expect(x.status).toBe('ACTIVE');
    expect(x.dunningKind).toBeNull();

    // race 1: cron อ่านรายการค้าง → ใบถูกชำระ → cron เปลี่ยนสถานะ (ตรวจซ้ำหลัง lock → ข้าม)
    const r = await tenant();
    const ri = (
      await fin()
        .post('/v1/platform/invoices')
        .send(body(r.ref, { issueDate: '2026-11-01', dueDate: '2026-11-08' }))
    ).body;
    const day = '2026-11-16';
    const stale = (await svc.overdueInvoices(day)).find((o) => o.tenantId === r.id)!;
    expect(stale).toBeTruthy();
    await fin()
      .post(`/v1/platform/invoices/${ri.id}/payments`)
      .send({ amount: '7190.40', reason: 'ยืนยันรับโอนจากรายการเดินบัญชี' });
    const n = await (
      svc as unknown as { pastDueFromInvoice: (a: string, b: string, c: string) => Promise<number> }
    ).pastDueFromInvoice(r.id, stale.since, day);
    expect(n).toBe(0);
    expect((await db.tenant.findUniqueOrThrow({ where: { id: r.id } })).status).toBe('ACTIVE');

    // race 2: tenant past_due · ใบถูกชำระ (commit แล้ว) ก่อน cron เดินต่อ → cron ปลดเป็น active แทน read_only
    const q = await tenant();
    const qi = (
      await fin()
        .post('/v1/platform/invoices')
        .send(body(q.ref, { issueDate: '2026-11-01', dueDate: '2026-11-08' }))
    ).body;
    await svc.sweep(new Date('2026-11-16T00:30:00+07:00'));
    expect((await db.tenant.findUniqueOrThrow({ where: { id: q.id } })).status).toBe('PAST_DUE');
    // จำลองการชำระที่ commit แล้วแต่ขั้นปลดสถานะยังไม่ได้ทำ
    await db.platformInvoice.update({
      where: {
        id: (await db.platformInvoice.findFirstOrThrow({ where: { number: qi.number } })).id,
      },
      data: { paidAmount: '7190.40', status: 'paid', paidAt: new Date() },
    });
    await svc.sweep(new Date('2026-11-25T00:30:00+07:00'));
    expect((await db.tenant.findUniqueOrThrow({ where: { id: q.id } })).status).toBe('ACTIVE');
  });

  it('S2/S4: ชำระครบ 2 ใบพร้อมกันไม่ error · ชำระใบเก่าสุดแล้วยังค้างใบอื่น → วัน 0 เลื่อนตามใบที่เหลือ', async () => {
    const t = await tenant();
    clock.set(new Date('2026-11-10T10:00:00+07:00'));
    const a = (
      await fin()
        .post('/v1/platform/invoices')
        .send(body(t.ref, { issueDate: '2026-11-01', dueDate: '2026-11-08' }))
    ).body;
    clock.set(new Date('2026-11-13T10:00:00+07:00'));
    const b = (
      await fin()
        .post('/v1/platform/invoices')
        .send(body(t.ref, { issueDate: '2026-11-01', dueDate: '2026-11-12' }))
    ).body;
    clock.set(NOW);
    await svc.sweep(new Date('2026-11-15T00:30:00+07:00'));
    let x = await db.tenant.findUniqueOrThrow({ where: { id: t.id } });
    expect(x.status).toBe('PAST_DUE');
    expect(x.pastDueSince!.toISOString().slice(0, 10)).toBe('2026-11-10');
    const pay = (id: string) =>
      fin()
        .post(`/v1/platform/invoices/${id}/payments`)
        .send({ amount: '7190.40', reason: 'ยืนยันรับโอนจากรายการเดินบัญชี' });
    expect((await pay(a.id)).body.tenantActivated).toBe(false);
    x = await db.tenant.findUniqueOrThrow({ where: { id: t.id } });
    expect(x.status).toBe('PAST_DUE');
    expect(x.pastDueSince!.toISOString().slice(0, 10)).toBe('2026-11-13');

    // ชำระ 2 ใบพร้อมกัน
    const u = await tenant();
    const c1 = (
      await fin()
        .post('/v1/platform/invoices')
        .send(body(u.ref, { issueDate: '2026-11-01', dueDate: '2026-11-08' }))
    ).body;
    const c2 = (
      await fin()
        .post('/v1/platform/invoices')
        .send(body(u.ref, { issueDate: '2026-11-01', dueDate: '2026-11-09' }))
    ).body;
    await svc.sweep(new Date('2026-11-16T00:30:00+07:00'));
    expect((await db.tenant.findUniqueOrThrow({ where: { id: u.id } })).status).toBe('PAST_DUE');
    const both = await Promise.all([pay(c1.id), pay(c2.id)]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(both.filter((r) => r.body.tenantActivated).length).toBeLessThanOrEqual(1);
    expect((await db.tenant.findUniqueOrThrow({ where: { id: u.id } })).status).toBe('ACTIVE');
  });

  it('S3: รับชำระด้วย Idempotency-Key ซ้ำ → ผลเดิม ไม่บันทึกซ้ำ · body ต่าง → 422', async () => {
    const t = await tenant();
    const inv = (await fin().post('/v1/platform/invoices').send(body(t.ref))).body;
    const url = `/v1/platform/invoices/${inv.id}/payments`;
    const send = (amount: string) =>
      fin()
        .post(url)
        .set('Idempotency-Key', 'pay-001')
        .send({ amount, reason: 'ยืนยันรับโอนจากรายการเดินบัญชี' });
    const r1 = await send('1000.00');
    expect(r1.status).toBe(200);
    expect(r1.body.invoice.paidAmount).toBe('1000.00');
    const r2 = await send('1000.00');
    expect(r2.status).toBe(200);
    expect(r2.headers['idempotent-replayed']).toBe('true');
    expect(r2.body.invoice.paidAmount).toBe('1000.00');
    expect((await send('2000.00')).status).toBe(422);
    const cur = await fin().get(`/v1/platform/invoices/${inv.id}`);
    expect(cur.body.paidAmount).toBe('1000.00');
  });

  it('PLT-018: ยกเลิกเพราะค้างชำระ (ยังไม่ถึงวันลบข้อมูล) แล้วชำระครบ → active', async () => {
    const t = await tenant();
    const inv = (
      await fin()
        .post('/v1/platform/invoices')
        .send(body(t.ref, { issueDate: '2026-11-01', dueDate: '2026-11-08' }))
    ).body;
    await svc.sweep(new Date('2026-11-16T00:30:00+07:00'));
    await svc.sweep(new Date('2027-01-20T00:30:00+07:00')); // วัน > 60 → cancelled
    const c = await db.tenant.findUniqueOrThrow({ where: { id: t.id } });
    expect(c.status).toBe('CANCELLED');
    clock.set(new Date('2027-01-21T10:00:00+07:00'));
    const r = await fin()
      .post(`/v1/platform/invoices/${inv.id}/payments`)
      .send({ amount: '7190.40', reason: 'ลูกค้ากลับมาชำระค่าบริการค้าง' });
    clock.set(NOW);
    expect(r.body.tenantActivated).toBe(true);
    expect((await db.tenant.findUniqueOrThrow({ where: { id: t.id } })).status).toBe('ACTIVE');
  });

  it('รับชำระ: บางส่วน → partially_paid · เกินยอดค้าง → 422 · ครบ → paid + tenant active ทันที (ไม่มีใบอื่นเลยกำหนด)', async () => {
    const t = await tenant();
    const a = (
      await fin()
        .post('/v1/platform/invoices')
        .send(body(t.ref, { issueDate: '2026-11-01', dueDate: '2026-11-08' }))
    ).body;
    const b = (
      await fin()
        .post('/v1/platform/invoices')
        .send(body(t.ref, { issueDate: '2026-11-02', dueDate: '2026-11-09' }))
    ).body;
    await svc.sweep(new Date('2026-11-15T00:30:00+07:00'));
    expect((await db.tenant.findUniqueOrThrow({ where: { id: t.id } })).status).toBe('PAST_DUE');
    const pay = (id: string, amount: string) =>
      fin()
        .post(`/v1/platform/invoices/${id}/payments`)
        .send({ amount, reason: 'ยืนยันรับโอนจากรายการเดินบัญชี' });
    expect((await pay(a.id, '0')).status).toBe(422);
    const p1 = await pay(a.id, '1000.00');
    expect(p1.body).toMatchObject({
      tenantActivated: false,
      invoice: { status: 'partially_paid', paidAmount: '1000.00', outstanding: '6190.40' },
    });
    expect((await pay(a.id, '6190.41')).body.errors[0].code).toBe('amount_exceeds_outstanding');
    const p2 = await pay(a.id, '6190.40');
    expect(p2.body).toMatchObject({
      tenantActivated: false,
      invoice: { status: 'paid', outstanding: '0.00' },
    });
    // ใบ b ยังเลยกำหนด → ยังค้างชำระ
    expect((await db.tenant.findUniqueOrThrow({ where: { id: t.id } })).status).toBe('PAST_DUE');
    expect((await pay(a.id, '1.00')).status).toBe(409); // ชำระครบแล้ว
    const p3 = await pay(b.id, '7190.40');
    expect(p3.body.tenantActivated).toBe(true);
    const x = await db.tenant.findUniqueOrThrow({ where: { id: t.id } });
    expect(x.status).toBe('ACTIVE');
    expect(x.dunningKind).toBeNull();
    // void ใบที่มีรับชำระแล้วไม่ได้
    expect(
      (
        await fin()
          .post(`/v1/platform/invoices/${b.id}/void`)
          .send({ reason: 'ทดสอบยกเลิกใบที่ชำระแล้ว' })
      ).status,
    ).toBe(409);
    // ไม่ถูกเปลี่ยนกลับใน cron ถัดไป
    await svc.sweep(new Date('2026-11-16T00:30:00+07:00'));
    expect((await db.tenant.findUniqueOrThrow({ where: { id: t.id } })).status).toBe('ACTIVE');
  });

  it('นำเข้า CSV: ระบุลูกค้าด้วย ten_… หรือเลขผู้เสียภาษี · มีแถวผิด = ไม่บันทึกเลย (422 พร้อมแถว)', async () => {
    const a = await tenant();
    const b = await tenant();
    const tax = validTaxId(9101);
    await db.company.create({ data: { tenantId: b.id, legalName: 'บริษัท บี จำกัด', taxId: tax } });
    const head = 'tenant,tax_id,เลขที่,งวด,รายการ,วันที่ออก,วันครบกำหนด,ก่อน VAT,VAT,รวม';
    const good = [
      head,
      `${a.ref},,CSV-0001,2026-10,"ค่าบริการ TMS ต.ค. 2569, 10 คัน",01/11/2569,08/11/2569,"2,800.00",196.00,"2,996.00"`,
      `,${tax},CSV-0002,2026-10,,2026-11-01,2026-11-30,4500,315,4815`,
    ].join('\n');
    const bad = [
      head,
      `${a.ref},,CSV-0003,2026-10,,2026-11-01,2026-11-08,100,7,107`,
      `,0000000000000,CSV-0004,2026-10,,2026-11-01,2026-11-08,100,7,108`,
    ].join('\n');
    const reason = 'นำเข้าใบแจ้งหนี้จากระบบบัญชีเดือน ต.ค.';
    const r1 = await fin().post('/v1/platform/invoices/import').send({ csv: bad, reason });
    expect(r1.status).toBe(422);
    const fields = r1.body.errors.map((e: { field: string }) => e.field);
    expect(fields).toEqual(expect.arrayContaining(['rows[3].taxId', 'rows[3].total']));
    expect(await db.platformInvoice.count({ where: { number: { startsWith: 'CSV-' } } })).toBe(0);
    const r2 = await fin().post('/v1/platform/invoices/import').send({ csv: good, reason });
    expect(r2.status).toBe(200);
    expect(r2.body.data).toHaveLength(2);
    expect(r2.body.data[0]).toMatchObject({
      tenantId: a.ref,
      number: 'CSV-0001',
      description: 'ค่าบริการ TMS ต.ค. 2569, 10 คัน',
      issueDate: '2026-11-01',
      dueDate: '2026-11-08',
      total: '2996.00',
      source: 'csv',
    });
    expect(r2.body.data[1]).toMatchObject({
      tenantId: b.ref,
      number: 'CSV-0002',
      total: '4815.00',
    });
    // นำเข้าซ้ำ = เลขซ้ำ → ไม่บันทึกเลย
    const rep = await fin().post('/v1/platform/invoices/import').send({ csv: good, reason });
    expect(rep.status).toBe(422);
    expect(
      rep.body.errors
        .filter((e: { code: string }) => e.code === 'duplicate')
        .map((e: { field: string }) => e.field),
    ).toEqual(['rows[2].number', 'rows[3].number']);
    // คอลัมน์ขาด
    const miss = await fin()
      .post('/v1/platform/invoices/import')
      .send({ csv: 'number,total\nX,1', reason });
    expect(miss.status).toBe(422);
    expect(miss.body.errors[0].code).toBe('missing_column');
    // ตัวกรองรายการ
    const list = await as('SUPPORT').get(`/v1/platform/invoices?tenantId=${b.ref}`);
    expect(list.body.data.map((x: { number: string }) => x.number)).toEqual(['CSV-0002']);
  });

  it('แนบ PDF ครั้งเดียว (ไฟล์ของ tenant แก้/ลบไม่ได้) · ไม่ใช่ PDF → 422 · ดาวน์โหลดได้', async () => {
    const t = await tenant();
    const inv = (await fin().post('/v1/platform/invoices').send(body(t.ref))).body;
    const url = `/v1/platform/invoices/${inv.id}/pdf`;
    const server = app.getHttpServer();
    const put = (
      data: Buffer,
      token = staff.BILLING!,
      reason = 'แนบ PDF จากระบบบัญชีของ Innovera',
    ) =>
      request(server)
        .put(`${url}?reason=${encodeURIComponent(reason)}`)
        .set('Authorization', `Bearer ${token}`)
        .set('Content-Type', 'application/pdf')
        .send(data);
    const pdf = Buffer.from('%PDF-1.4\n% ใบแจ้งหนี้ทดสอบ\n%%EOF\n');
    expect((await put(Buffer.from('not a pdf'))).status).toBe(422);
    expect((await put(Buffer.from('%PDF-1.4\n'), staff.BILLING!, 'สั้น')).status).toBe(422);
    expect((await put(pdf, staff.SUPPORT)).status).toBe(403);
    const ok = await put(pdf);
    expect(ok.status).toBe(200);
    expect(ok.body.hasPdf).toBe(true);
    expect((await put(pdf)).status).toBe(409);
    const dl = await as('SUPPORT')
      .get(url)
      .buffer(true)
      .parse((res, cb) => {
        const c: Buffer[] = [];
        res.on('data', (x: Buffer) => c.push(x));
        res.on('end', () => cb(null, Buffer.concat(c)));
      });
    expect(dl.status).toBe(200);
    expect(dl.headers['content-type']).toContain('application/pdf');
    expect(Buffer.compare(dl.body as Buffer, pdf)).toBe(0);
    const doc = await db.storedDocument.findFirstOrThrow({
      where: { tenantId: t.id, entityType: 'platform_invoice' },
    });
    expect(doc).toMatchObject({ kind: 'PDF', status: 'READY', mimeType: 'application/pdf' });
    await expect(
      db.storedDocument.update({ where: { id: doc.id }, data: { filename: 'x.pdf' } }),
    ).rejects.toThrow(/immutable/);
    // ใบที่แนบ PDF แล้วเปลี่ยน PDF ไม่ได้ (DB)
    await expect(
      db.platformInvoice.update({
        where: { id: doc.entityId! },
        data: { pdfDocumentId: null },
      }),
    ).rejects.toThrow(/PDF/);
  });

  it('แยก tenant (RLS): role แอปเห็นเฉพาะใบของตัวเอง และเขียนไม่ได้ · id ผิด/ไม่มี → 404', async () => {
    const a = await tenant();
    const b = await tenant();
    await fin().post('/v1/platform/invoices').send(body(a.ref));
    const dbs = app.get(DbService);
    expect(await dbs.withTenant(a.id, (tx) => tx.platformInvoice.count())).toBe(1);
    expect(await dbs.withTenant(b.id, (tx) => tx.platformInvoice.count())).toBe(0);
    expect(
      await dbs.withTenant(b.id, (tx) => tx.platformInvoice.count({ where: { tenantId: a.id } })),
    ).toBe(0);
    const priv = await db.$queryRaw<{ ins: boolean; upd: boolean; del: boolean; pdel: boolean }[]>`
      SELECT has_table_privilege('tms_app', 'platform_invoice', 'INSERT') AS ins,
             has_table_privilege('tms_app', 'platform_invoice', 'UPDATE') AS upd,
             has_table_privilege('tms_app', 'platform_invoice', 'DELETE') AS del,
             has_table_privilege('tms_platform', 'platform_invoice', 'DELETE') AS pdel`;
    expect(priv[0]).toEqual({ ins: false, upd: false, del: false, pdel: false });
    expect((await fin().get('/v1/platform/invoices/pinv_' + '0'.repeat(32))).status).toBe(404);
    expect((await fin().get('/v1/platform/invoices/nope')).status).toBe(404);
  });
});
