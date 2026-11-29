import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signPlatformToken } from '../src/auth/tokens';
import { Clock } from '../src/common/clock';
import { encodeId, tryDecodeId } from '../src/common/ids';
import { agingBounds, agingBucket } from '../src/platform/platform-dunning.controller';
import { DbService } from '../src/db/db.service';
import {
  DunningService,
  dueReminderDay,
  groupThousands,
  nextDunningStage,
} from '../src/modules/platform-invoices/dunning.service';
import { renderNotification } from '../src/modules/notifications/templates';
import { createTenantWithDefaults } from '../src/modules/tenants/bootstrap';
import { TenantLifecycleService } from '../src/modules/tenants/tenant-lifecycle.service';
import { addDays } from '../src/modules/vehicle-documents/expiry';
import { api, bootApp, platform, truncateAll } from './helpers';

/**
 * P1-ST3-T06 Dunning (spec/01 §9 `dunning.reminderDays`, §10.6 · D-45)
 * เกณฑ์ตรวจรับ: tenant past_due วันที่ 3 ได้อีเมลเตือนครั้งที่ 2 (เลื่อนนาฬิกา test) · ยอด aging รวม = ยอด open ที่เกินกำหนด
 */
const SCHEDULE = { past_due: [1, 3, 6], read_only: [8, 14, 20], suspended: [22, 45, 55] };
const SETTINGS = {
  pastDueDays: 7,
  readOnlyUntilDay: 21,
  suspendUntilDay: 60,
  trialReadOnlyDays: 14,
};

describe('ตาราง dunning (pure)', () => {
  it('ช่วงอายุหนี้: ขอบ 7/8 · 21/22 · 60/61 ตามค่าตั้ง', () => {
    const b = agingBounds(SETTINGS);
    expect([1, 7, 8, 21, 22, 60, 61, 400].map((d) => agingBucket(b, d))).toEqual([
      0, 0, 1, 1, 2, 2, 3, 3,
    ]);
    expect(agingBucket(agingBounds({ ...SETTINGS, pastDueDays: 5 }), 6)).toBe(1);
  });
  it('ขั้นที่ถึงกำหนด = วันล่าสุดในตารางของสถานะนั้นที่ ≤ วันที่เลยกำหนด', () => {
    expect(dueReminderDay(SCHEDULE, 'past_due', 0)).toBeNull();
    expect(dueReminderDay(SCHEDULE, 'past_due', 1)).toBe(1);
    expect(dueReminderDay(SCHEDULE, 'past_due', 2)).toBe(1);
    expect(dueReminderDay(SCHEDULE, 'past_due', 3)).toBe(3);
    expect(dueReminderDay(SCHEDULE, 'past_due', 7)).toBe(6);
    expect(dueReminderDay(SCHEDULE, 'read_only', 8)).toBe(8);
    expect(dueReminderDay(SCHEDULE, 'suspended', 50)).toBe(45);
    expect(dueReminderDay(SCHEDULE, 'active', 5)).toBeNull();
  });
  it('สถานะถัดไป + วันที่มีผล ตามค่าตั้ง (past_due → read_only วันที่ 8 …)', () => {
    expect(nextDunningStage('past_due', '2026-11-14', SETTINGS)).toEqual({
      next: 'read_only',
      date: '2026-11-22',
    });
    expect(nextDunningStage('read_only', '2026-11-14', SETTINGS)).toEqual({
      next: 'suspended',
      date: '2026-12-06',
    });
    expect(nextDunningStage('suspended', '2026-11-14', SETTINGS)!.next).toBe('cancelled');
    expect(nextDunningStage('active', '2026-11-14', SETTINGS)).toBeNull();
  });
  it('ยอดเงินในข้อความเป็นสตริง (ไม่ผ่าน float) · ข้อความไทย', () => {
    expect(groupThousands('1234567.05')).toBe('1,234,567.05');
    expect(groupThousands('70.00')).toBe('70.00');
    const r = renderNotification('dunning.reminder', 'th', {
      stage: 'past_due',
      days: 3,
      count: 1,
      outstanding: '7,190.40',
      invoiceNos: ['INV-1'],
      next: 'read_only',
      nextDate: '2026-11-22',
    });
    expect(r.title).toBe('เตือนค้างชำระค่าบริการ TMS');
    expect(r.body).toContain('เลยกำหนดชำระ 3 วัน ยอดค้าง 7,190.40 บาท');
    expect(r.body).toContain('บัญชีจะเป็นแบบอ่านอย่างเดียวตั้งแต่วันที่');
  });
});

describe('Dunning: เตือนค้างชำระตามตาราง + aging (P1-ST3-T06)', () => {
  let app: NestExpressApplication;
  let clock: Clock;
  let lifecycle: TenantLifecycleService;
  let dunning: DunningService;
  const db = platform();
  const staff: Record<string, string> = {};
  const as = (role: string) => api(app, staff[role]!);
  const fin = () => as('BILLING');
  let seq = 0;
  /** วันทำการทดสอบ — ไม่ผูกกับวันจริง (นาฬิกาฉีดได้) */
  const D0 = '2026-11-14';
  const bkk = (day: string, hm = '08:00') => new Date(`${day}T${hm}:00+07:00`);
  /** รอบ cron ของวัน: สถานะ 00:30 แล้วเตือน 08:00 */
  async function cronDay(day: string) {
    clock.set(bkk(day, '00:30'));
    await lifecycle.sweep(bkk(day, '00:30'));
    clock.set(bkk(day));
    return dunning.sweep(bkk(day));
  }

  async function tenant() {
    const t = await createTenantWithDefaults(db, {
      name: `บริษัท ค้างชำระ ${randomUUID().slice(0, 6)} จำกัด`,
      status: 'ACTIVE',
    });
    const u = await db.appUser.create({
      data: {
        tenantId: t.id,
        email: `owner-${randomUUID().slice(0, 6)}@x.test`,
        name: 'เจ้าของ',
        status: 'ACTIVE',
      },
    });
    const role = await db.role.findFirstOrThrow({ where: { tenantId: t.id, code: 'owner' } });
    await db.userRole.create({ data: { tenantId: t.id, userId: u.id, roleId: role.id } });
    return { id: t.id, ref: encodeId('tenant', t.id), ownerId: u.id };
  }
  /** บันทึกใบผ่าน Console ณ วันที่ `recordedOn` (เวลาไทย 10:00) */
  async function invoice(
    tenantRef: string,
    dueDate: string,
    total = '7190.40',
    recordedOn = addDays(dueDate, -4),
  ) {
    clock.set(new Date(`${recordedOn}T10:00:00+07:00`));
    const [sub, vat] = total === '7190.40' ? ['6720.00', '470.40'] : [total, '0.00'];
    const r = await fin()
      .post('/v1/platform/invoices')
      .send({
        tenantId: tenantRef,
        number: `INV-DUN-${String(++seq).padStart(4, '0')}`,
        period: '2026-10',
        issueDate: addDays(dueDate, -7),
        dueDate,
        subtotal: sub,
        vatAmount: vat,
        total,
        reason: 'บันทึกใบแจ้งหนี้ประจำเดือน ต.ค. 2569',
      });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body as { id: string; number: string };
  }
  const inApp = (tenantId: string) =>
    db.notification.findMany({
      where: { tenantId, templateCode: 'dunning.reminder', channel: 'in_app' },
      orderBy: { createdAt: 'asc' },
    });
  const emails = (tenantId: string) =>
    db.notification.count({
      where: { tenantId, templateCode: 'dunning.reminder', channel: 'email' },
    });

  beforeAll(async () => {
    await truncateAll();
    app = await bootApp();
    clock = app.get(Clock);
    lifecycle = app.get(TenantLifecycleService);
    dunning = app.get(DunningService);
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
    await db.$disconnect();
  });

  it('เกณฑ์ตรวจรับ: past_due วันที่ 1 เตือนครั้งแรก · วันที่ 3 เตือนครั้งที่ 2 (อีเมล + ในแอป) · รันซ้ำ/พร้อมกันไม่ส่งซ้ำ', async () => {
    const t = await tenant();
    const inv = await invoice(t.ref, D0);
    // วันครบกำหนดยังไม่เลย → ไม่มีอะไร
    await cronDay(D0);
    expect(await inApp(t.id)).toHaveLength(0);
    // วันที่ 1: active → past_due (00:30) แล้วเตือนครั้งแรก (08:00)
    let r = await cronDay(addDays(D0, 1));
    expect(r.failed).toBe(0);
    expect((await db.tenant.findUniqueOrThrow({ where: { id: t.id } })).status).toBe('PAST_DUE');
    let n = await inApp(t.id);
    expect(n).toHaveLength(1);
    expect(n[0]!.recipientId).toBe(t.ownerId);
    expect(n[0]!.link).toBe('/billing');
    expect(n[0]!.body).toContain(inv.number);
    expect(await emails(t.id)).toBe(1);
    // ก่อน 08:00 ไม่ส่ง · รันซ้ำวันเดียวกัน (process ใหม่) ไม่ส่งซ้ำ
    expect(await dunning.scheduleDue(bkk(addDays(D0, 2), '07:59'))).toBeNull();
    r = await dunning.sweep(bkk(addDays(D0, 1), '09:00'));
    expect(r.sent).toBe(0);
    // วันที่ 2: ไม่อยู่ในตาราง
    await cronDay(addDays(D0, 2));
    expect(await inApp(t.id)).toHaveLength(1);
    // วันที่ 3: ครั้งที่ 2
    await cronDay(addDays(D0, 3));
    n = await inApp(t.id);
    expect(n).toHaveLength(2);
    expect(n[1]!.body).toContain('เลยกำหนดชำระ 3 วัน');
    expect(await emails(t.id)).toBe(2);
    // ขั้นที่ส่งแล้ว เรียกซ้ำอีก = 0
    expect(await dunning.autoRemind(t.id, addDays(D0, 3))).toBeNull();
    const rows = await db.dunningReminder.findMany({
      where: { tenantId: t.id },
      orderBy: { sentAt: 'asc' },
    });
    expect(rows.map((x) => [x.kind, x.stage, x.dayOffset])).toEqual([
      ['auto', 'past_due', 1],
      ['auto', 'past_due', 3],
    ]);
    expect(rows[1]!.outstanding.toFixed(2)).toBe('7190.40');
    // audit ของ tenant (actor system)
    expect(
      await db.auditLog.count({
        where: { tenantId: t.id, action: 'platform.dunning_reminder_sent', actorId: 'system' },
      }),
    ).toBe(2);
  });

  it('read_only / suspended ใช้ตารางของสถานะนั้น · cron หยุดหลายวัน = ส่งฉบับเดียวของขั้นล่าสุด', async () => {
    const t = await tenant();
    await invoice(t.ref, D0);
    await cronDay(addDays(D0, 1));
    expect(await inApp(t.id)).toHaveLength(1);
    // cron หยุดวันที่ 2–7 → วันที่ 8: read_only และเตือนขั้น read_only วันที่ 8 ฉบับเดียว (ไม่ย้อนส่ง 3, 6)
    await cronDay(addDays(D0, 8));
    expect((await db.tenant.findUniqueOrThrow({ where: { id: t.id } })).status).toBe('READ_ONLY');
    const n = await inApp(t.id);
    expect(n).toHaveLength(2);
    expect(n[1]!.title).toBe('บัญชีอ่านอย่างเดียว — ค้างชำระค่าบริการ TMS');
    expect(n[1]!.body).toContain('ถูกระงับการใช้งานตั้งแต่วันที่');
    await cronDay(addDays(D0, 22));
    expect((await db.tenant.findUniqueOrThrow({ where: { id: t.id } })).status).toBe('SUSPENDED');
    const last = (await inApp(t.id)).at(-1)!;
    expect(last.title).toBe('บัญชีถูกระงับ — ค้างชำระค่าบริการ TMS');
    const rows = await db.dunningReminder.findMany({
      where: { tenantId: t.id },
      orderBy: { sentAt: 'asc' },
    });
    expect(rows.map((x) => `${x.stage}:${x.dayOffset}`)).toEqual([
      'past_due:1',
      'read_only:8',
      'suspended:22',
    ]);
  });

  it('ชำระครบแล้ว → ไม่เตือนต่อ · ค่าตั้ง reminderDays ใหม่มีผลรอบถัดไป', async () => {
    const t = await tenant();
    const inv = await invoice(t.ref, D0);
    await cronDay(addDays(D0, 1));
    clock.set(bkk(addDays(D0, 2), '12:00'));
    const pay = await fin()
      .post(`/v1/platform/invoices/${inv.id}/payments`)
      .send({ amount: '7190.40', reason: 'รับโอนครบตามรายการเดินบัญชี' });
    expect(pay.status).toBe(200);
    expect(pay.body.tenantActivated).toBe(true);
    await cronDay(addDays(D0, 3));
    expect(await inApp(t.id)).toHaveLength(1);
    // ค่าตั้งใหม่ (owner) — ใบใหม่ของ tenant อื่นใช้ตารางใหม่
    const t2 = await tenant();
    await invoice(t2.ref, addDays(D0, 10));
    await db.platformSetting.upsert({
      where: { key: 'dunning.reminderDays' },
      create: {
        key: 'dunning.reminderDays',
        value: { past_due: [2], read_only: [8], suspended: [22] },
      },
      update: { value: { past_due: [2], read_only: [8], suspended: [22] } },
    });
    try {
      await cronDay(addDays(D0, 11));
      expect(await inApp(t2.id)).toHaveLength(0);
      await cronDay(addDays(D0, 12));
      expect(await inApp(t2.id)).toHaveLength(1);
    } finally {
      // คืนค่าเริ่มต้น (role platform ลบแถวค่าตั้งไม่ได้)
      await db.platformSetting.update({
        where: { key: 'dunning.reminderDays' },
        data: { value: SCHEDULE },
      });
    }
  });

  it('เกณฑ์ตรวจรับ: aging — ยอดรวมทุกช่วง = ยอดค้าง (open/partially_paid) ที่เลยกำหนด · ช่วงตามค่าตั้ง · ทุก role ดูได้', async () => {
    const today = addDays(D0, 70);
    const a = await tenant();
    const b = await tenant();
    // a: เลยกำหนด 3 วัน + 65 วัน · b: 10 วัน (ชำระบางส่วน) + ใบที่ยังไม่ครบกำหนด (ไม่นับ) + ใบที่ชำระครบ (ไม่นับ)
    await invoice(a.ref, addDays(today, -3), '1000.00');
    await invoice(a.ref, addDays(today, -65), '2500.55');
    const p = await invoice(b.ref, addDays(today, -10), '7190.40');
    await invoice(b.ref, today, '999.00');
    const paid = await invoice(b.ref, addDays(today, -30), '500.00');
    clock.set(bkk(today, '09:00'));
    await fin()
      .post(`/v1/platform/invoices/${p.id}/payments`)
      .send({ amount: '190.40', reason: 'รับชำระบางส่วนตามรายการเดินบัญชี' })
      .expect(200);
    await fin()
      .post(`/v1/platform/invoices/${paid.id}/payments`)
      .send({ amount: '500.00', reason: 'รับชำระครบตามรายการเดินบัญชี' })
      .expect(200);
    const res = await as('SUPPORT').get('/v1/platform/dunning/aging').expect(200);
    expect(res.body.asOf).toBe(today);
    expect(
      res.body.buckets.map((x: { fromDay: number; toDay: number | null }) => [x.fromDay, x.toDay]),
    ).toEqual([
      [0, 7],
      [8, 21],
      [22, 60],
      [61, null],
    ]);
    // ยอดรวม = ผลรวม (total - paid) ของใบค้างที่เลยกำหนดทั้งระบบ
    const open = await db.$queryRaw<{ s: string }[]>`
      SELECT coalesce(sum(total - paid_amount), 0)::text AS s FROM platform_invoice
       WHERE status IN ('open', 'partially_paid') AND due_date < ${today}::date`;
    expect(res.body.total).toBe(open[0]!.s);
    const sumBuckets = res.body.buckets.reduce(
      (s: bigint, x: { amount: string }) => s + BigInt(x.amount.replace('.', '')),
      0n,
    );
    expect(sumBuckets).toBe(BigInt(res.body.total.replace('.', '')));
    const ra = res.body.data.find((x: { tenantId: string }) => x.tenantId === a.ref);
    const rb = res.body.data.find((x: { tenantId: string }) => x.tenantId === b.ref);
    expect(ra).toMatchObject({ daysOverdue: 65, outstanding: '3500.55', invoiceCount: 2 });
    expect(rb).toMatchObject({ daysOverdue: 10, outstanding: '7000.00', invoiceCount: 1 });
  });

  it('ปุ่มส่งเตือน: owner/finance + เหตุผล ≥ 10 ตัว + audit · ไม่มีใบเลยกำหนด → 422 · support → 403', async () => {
    const t = await tenant();
    await invoice(t.ref, D0);
    await lifecycle.sweep(bkk(addDays(D0, 5), '00:30'));
    clock.set(bkk(addDays(D0, 5), '14:00'));
    const reason = 'โทรแล้วลูกค้าขอให้ส่งอีเมลเตือนอีกครั้ง';
    await fin().post('/v1/platform/dunning/reminders').send({ tenantId: t.ref }).expect(422);
    await fin()
      .post('/v1/platform/dunning/reminders')
      .send({ tenantId: t.ref, reason: 'สั้นไป' })
      .expect(422);
    await as('SUPPORT')
      .post('/v1/platform/dunning/reminders')
      .send({ tenantId: t.ref, reason })
      .expect(403);
    const ok = await fin().post('/v1/platform/dunning/reminders').send({ tenantId: t.ref, reason });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ tenantId: t.ref, recipients: 1 });
    const row = await db.dunningReminder.findFirstOrThrow({
      where: { tenantId: t.id, kind: 'manual' },
    });
    expect(row.reason).toBe(reason);
    expect(row.dayOffset).toBe(5);
    expect(row.sentBy).not.toBeNull();
    const audit = await db.auditLog.findFirstOrThrow({
      where: { tenantId: t.id, action: 'platform.dunning_reminder_sent', reason },
    });
    expect(audit.actorId).toMatch(/^platform:/);
    expect(await inApp(t.id)).toHaveLength(1);
    // นับใน aging (ช่วงค้างชำระเดียวกัน)
    const ag = await fin().get('/v1/platform/dunning/aging').expect(200);
    const mine = ag.body.data.find((x: { tenantId: string }) => x.tenantId === t.ref);
    expect(mine.remindersSent).toBe(1);
    expect(mine.lastReminderAt).not.toBeNull();
    // ส่งด้วยมือแล้วขั้นอัตโนมัติยังส่งตามตาราง (วันที่ 5 → ขั้นวันที่ 3 ยังไม่ส่ง = ส่ง)
    expect(await dunning.autoRemind(t.id, addDays(D0, 5))).not.toBeNull();
    // ไม่มีใบเลยกำหนด
    const clean = await tenant();
    const r = await fin()
      .post('/v1/platform/dunning/reminders')
      .send({ tenantId: clean.ref, reason });
    expect(r.status).toBe(422);
    expect(r.body.errors[0].code).toBe('no_overdue_invoice');
    await fin()
      .post('/v1/platform/dunning/reminders')
      .send({ tenantId: `ten_${'0'.repeat(32)}`, reason })
      .expect(404);
  });

  it('review: 2 process เรียกขั้นที่ยังไม่ส่งพร้อมกัน → ส่งครั้งเดียว (row lock + unique)', async () => {
    const t = await tenant();
    await invoice(t.ref, D0);
    await cronDay(addDays(D0, 1));
    // วันที่ 3 ยังไม่ส่ง — 2 process พร้อมกัน (ไม่ผ่าน cron)
    clock.set(bkk(addDays(D0, 3), '00:30'));
    await lifecycle.sweep(bkk(addDays(D0, 3), '00:30'));
    const both = await Promise.all([
      dunning.autoRemind(t.id, addDays(D0, 3)),
      dunning.autoRemind(t.id, addDays(D0, 3)),
    ]);
    expect(both.filter(Boolean)).toHaveLength(1);
    expect(await inApp(t.id)).toHaveLength(2);
  });

  it('QA 1: ใบค้างหลายใบวัน 0 เดียวกัน ชำระใบหลักทีละใบ → ไม่ส่งขั้นเดิมซ้ำ · "เตือนแล้ว" นับตามช่วงค้างชำระเดียวกัน', async () => {
    const t = await tenant();
    const invs = [];
    for (let i = 0; i < 4; i++) invs.push(await invoice(t.ref, D0, '1000.00'));
    await cronDay(addDays(D0, 3));
    expect(await inApp(t.id)).toHaveLength(1);
    for (const inv of invs.slice(0, 3)) {
      clock.set(bkk(addDays(D0, 3), '10:00'));
      await fin()
        .post(`/v1/platform/invoices/${inv.id}/payments`)
        .send({ amount: '1000.00', reason: 'รับโอนครบตามรายการเดินบัญชี' })
        .expect(200);
      const r = await dunning.sweep(bkk(addDays(D0, 3), '11:00'));
      expect(r.failed).toBe(0);
      expect(await inApp(t.id)).toHaveLength(1);
    }
    clock.set(bkk(addDays(D0, 3), '12:00'));
    const ag = await fin().get('/v1/platform/dunning/aging').expect(200);
    const mine = ag.body.data.find((x: { tenantId: string }) => x.tenantId === t.ref);
    expect(mine).toMatchObject({ invoiceCount: 1, outstanding: '1000.00', remindersSent: 1 });
  });

  it('review S1: รับชำระที่ถือ lock ใบอยู่ระหว่าง cron เตือน → cron รอแล้วไม่เตือนใบที่ชำระแล้ว', async () => {
    const t = await tenant();
    const inv = await invoice(t.ref, D0);
    await cronDay(addDays(D0, 1));
    clock.set(bkk(addDays(D0, 3), '00:30'));
    await lifecycle.sweep(bkk(addDays(D0, 3), '00:30'));
    const id = tryDecodeId('platformInvoice', inv.id)!;
    let reminder: Promise<unknown> | null = null;
    // ฝั่งชำระ (เหมือน PlatformInvoiceService.recordPayment): lock ใบ FOR UPDATE → cron เริ่มระหว่างนั้น → ชำระครบ → commit
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM platform_invoice WHERE id = ${id}::uuid FOR UPDATE`;
      reminder = dunning.autoRemind(t.id, addDays(D0, 3));
      await new Promise((r) => setTimeout(r, 400));
      await tx.$executeRaw`UPDATE platform_invoice SET paid_amount = total, status = 'paid', paid_at = now(),
                             version = version + 1 WHERE id = ${id}::uuid`;
    });
    expect(await reminder).toBeNull();
    expect(await inApp(t.id)).toHaveLength(1);
  });

  it('QA minor 4: ใบบันทึกย้อนหลัง — ตารางนับจากวัน 0 (วันบันทึก) แต่ข้อความแสดงวันเลยกำหนดจริงเท่ากับ Console', async () => {
    const t = await tenant();
    await invoice(t.ref, addDays(D0, -60), '1000.00', D0);
    await cronDay(addDays(D0, 1));
    const n = await inApp(t.id);
    expect(n).toHaveLength(1);
    expect(n[0]!.body).toContain('เลยกำหนดชำระ 61 วัน');
    const row = await db.dunningReminder.findFirstOrThrow({ where: { tenantId: t.id } });
    expect(row.dayOffset).toBe(1);
    clock.set(bkk(addDays(D0, 1), '12:00'));
    const ag = await fin().get('/v1/platform/dunning/aging').expect(200);
    expect(ag.body.data.find((x: { tenantId: string }) => x.tenantId === t.ref).daysOverdue).toBe(
      61,
    );
  });

  it('ส่งเตือนด้วยมือ + Idempotency-Key ซ้ำ → ผลเดิม ไม่ส่งซ้ำ', async () => {
    const t = await tenant();
    await invoice(t.ref, D0);
    clock.set(bkk(addDays(D0, 2), '14:00'));
    const body = { tenantId: t.ref, reason: 'ลูกค้าขอให้ส่งอีเมลเตือนอีกครั้ง' };
    const a = await fin()
      .post('/v1/platform/dunning/reminders')
      .set('Idempotency-Key', 'remind-1')
      .send(body)
      .expect(200);
    const b = await fin()
      .post('/v1/platform/dunning/reminders')
      .set('Idempotency-Key', 'remind-1')
      .send(body)
      .expect(200);
    expect(b.headers['idempotent-replayed']).toBe('true');
    expect(b.body).toEqual(a.body);
    expect(await db.dunningReminder.count({ where: { tenantId: t.id, kind: 'manual' } })).toBe(1);
  });

  it('ระงับด้วยมือระหว่างค้างชำระ: ไม่เตือนขั้น past_due ต่อ · ขั้น suspended บอกวันยกเลิก = วันที่ cron ยกเลิกจริง', async () => {
    const t = await tenant();
    await invoice(t.ref, D0);
    await cronDay(addDays(D0, 1));
    clock.set(bkk(addDays(D0, 2), '10:00'));
    const staffUser = await db.platformUser.findFirstOrThrow({ where: { role: 'SUPER_ADMIN' } });
    await lifecycle.suspend(t.id, 'ระงับด้วยมือ — ตรวจพบการใช้งานผิดเงื่อนไข', {
      type: 'platform_user',
      id: staffUser.id,
    });
    const x = await db.tenant.findUniqueOrThrow({ where: { id: t.id } });
    expect([x.status, x.dunningKind]).toEqual(['SUSPENDED', 'invoice']);
    await cronDay(addDays(D0, 3));
    expect(await inApp(t.id)).toHaveLength(1);
    await cronDay(addDays(D0, 22));
    const n = await inApp(t.id);
    expect(n).toHaveLength(2);
    // วัน 0 = D0 → ยกเลิกวันที่ 61
    const cancelOn = addDays(D0, 61);
    expect(n[1]!.payload).toMatchObject({ next: 'cancelled', nextDate: cancelOn });
    await cronDay(addDays(D0, 60));
    expect((await db.tenant.findUniqueOrThrow({ where: { id: t.id } })).status).toBe('SUSPENDED');
    await cronDay(cancelOn);
    expect((await db.tenant.findUniqueOrThrow({ where: { id: t.id } })).status).toBe('CANCELLED');
  });

  it('P1-ST3-T05: ลูกค้ายกเลิกแล้วแต่มีใบค้าง → ยังอยู่ใน aging (สถานะ cancelled) · ไม่เตือนอัตโนมัติ', async () => {
    const today = addDays(D0, 80);
    const c = await tenant();
    await invoice(c.ref, addDays(today, -5), '1234.00');
    await db.tenant.update({
      where: { id: c.id },
      data: {
        status: 'CANCELLED',
        cancelledAt: bkk(today, '00:00'),
        dataPurgeAt: bkk(addDays(today, 90), '00:00'),
      },
    });
    clock.set(bkk(today));
    await dunning.sweep(bkk(today));
    expect(await inApp(c.id)).toHaveLength(0);
    expect(await emails(c.id)).toBe(0);
    const ag = await fin().get('/v1/platform/dunning/aging').expect(200);
    const row = ag.body.data.find((x: { tenantId: string }) => x.tenantId === c.ref);
    expect(row).toMatchObject({ status: 'cancelled', outstanding: '1234.00', invoiceCount: 1 });
  });

  it('แยก tenant (RLS): role แอปเห็นเฉพาะแถวของตัวเองและเขียนไม่ได้ · append-only', async () => {
    const mine = await db.dunningReminder.findFirstOrThrow({});
    const other = await tenant();
    const dbs = app.get(DbService);
    expect(await dbs.withTenant(mine.tenantId, (tx) => tx.dunningReminder.count())).toBeGreaterThan(
      0,
    );
    expect(await dbs.withTenant(other.id, (tx) => tx.dunningReminder.count())).toBe(0);
    expect(
      await dbs.withTenant(other.id, (tx) =>
        tx.dunningReminder.count({ where: { tenantId: mine.tenantId } }),
      ),
    ).toBe(0);
    const priv = await db.$queryRaw<
      { ins: boolean; upd: boolean; del: boolean; pupd: boolean; pdel: boolean }[]
    >`
      SELECT has_table_privilege('tms_app', 'dunning_reminder', 'INSERT') AS ins,
             has_table_privilege('tms_app', 'dunning_reminder', 'UPDATE') AS upd,
             has_table_privilege('tms_app', 'dunning_reminder', 'DELETE') AS del,
             has_table_privilege('tms_platform', 'dunning_reminder', 'UPDATE') AS pupd,
             has_table_privilege('tms_platform', 'dunning_reminder', 'DELETE') AS pdel`;
    expect(priv[0]).toEqual({ ins: false, upd: false, del: false, pupd: false, pdel: false });
  });
});
