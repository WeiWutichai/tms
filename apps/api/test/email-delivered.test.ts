import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { DELIVERED_UNRECORDED, EmailDispatcher } from '../src/modules/email/email.service';
import type { EmailMessage, EmailTransport } from '../src/modules/email/transport';
import { bootApp, platform, truncateAll } from './helpers';

/**
 * review 12 ธ.ค. L1: ส่งอีเมลถึงผู้ให้บริการแล้ว แต่บันทึก SENT ไม่สำเร็จ → ห้ามตั้งรอบส่งใหม่ (ส่งซ้ำ) และห้ามปิดเป็น FAILED
 * (ครั้งสุดท้าย = ล้างธง "ส่งลูกค้าแล้ว" ทั้งที่ลูกค้าได้รับ) — คงเป็น SENDING จน lease หมด
 */
describe('email outbox: ส่งถึงแล้วแต่บันทึกสถานะไม่ได้ (review L1)', () => {
  let app: NestExpressApplication;
  let dispatcher: EmailDispatcher;
  const db = platform();

  beforeAll(async () => {
    await truncateAll();
    app = await bootApp();
    dispatcher = app.get(EmailDispatcher);
  });
  afterAll(async () => {
    await app.close();
    await db.$disconnect();
  });

  /** ส่งสำเร็จ แต่คืน messageId ที่ฐานข้อมูลเก็บไม่ได้ (ไบต์ 0) → คำสั่งบันทึก SENT ล้มทุกครั้ง */
  class DeliveredButUnrecordable implements EmailTransport {
    readonly name = 'unrecordable';
    readonly sent: EmailMessage[] = [];
    async send(m: EmailMessage) {
      this.sent.push(m);
      return { messageId: 'bad\u0000id' };
    }
  }

  const row = (maxAttempts: number, to = 'customer@example.com') =>
    db.emailOutbox.create({
      data: {
        tenantId: null,
        toAddress: to,
        template: 'reset_password',
        locale: 'th',
        subject: 'หัวเรื่อง',
        textBody: 'เนื้อหา',
        htmlBody: '<p>เนื้อหา</p>',
        maxAttempts,
      },
    });
  /** เวลาผ่านไป 10 นาที (เกิน lease ปกติ 5 นาที) */
  const expireLease = (id: string) =>
    db.$executeRaw`UPDATE email_outbox SET locked_until = locked_until - interval '10 minutes'
                    WHERE id = ${id}::uuid`;

  it('ครั้งสุดท้าย (attempts = max): คำสั่งบันทึกชุดเต็มล้ม → บันทึก SENT แบบน้อยที่สุด · lease หมดแล้วก็ไม่ส่งซ้ำ ไม่ FAILED', async () => {
    const t = new DeliveredButUnrecordable();
    dispatcher.use(t);
    const r = await row(1);
    expect(await dispatcher.runOnce()).toBe(true);
    expect(t.sent).toHaveLength(1);
    const after = await db.emailOutbox.findUniqueOrThrow({ where: { id: r.id } });
    expect(after).toMatchObject({
      status: 'SENT',
      attempts: 1,
      error: null,
      lockedUntil: null,
      textBody: null,
      providerMessageId: null,
    });
    expect(after.sentAt).not.toBeNull();
    await expireLease(r.id);
    expect(await dispatcher.runOnce()).toBe(false);
    expect(t.sent).toHaveLength(1);
    expect((await db.emailOutbox.findUniqueOrThrow({ where: { id: r.id } })).status).toBe('SENT');
  }, 20_000);

  it('รอบ 2 ข้อ 3: บันทึก SENT ไม่ได้เลย → พักแถว (lease ไม่มีวันหมด + เครื่องหมาย) — หลัง lease เดิมหมด claim ไม่ส่งซ้ำและไม่ปิด FAILED', async () => {
    await db.emailOutbox.deleteMany({});
    // ฐานปฏิเสธการเปลี่ยนเป็น SENT ของผู้รับรายนี้ (จำลองคำสั่งบันทึกที่ล้มทุกแบบ) — trigger สร้างด้วย owner แล้วลบท้าย test
    const owner = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
    await owner.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION test_block_sent() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.status = 'SENT' AND NEW.to_address = 'blocked@example.com' THEN
          RAISE EXCEPTION 'status write blocked (test)';
        END IF;
        RETURN NEW;
      END $$`);
    await owner.$executeRawUnsafe(
      `CREATE TRIGGER test_block_sent BEFORE UPDATE ON email_outbox FOR EACH ROW EXECUTE FUNCTION test_block_sent()`,
    );
    try {
      const sent: EmailMessage[] = [];
      dispatcher.use({
        name: 'ok',
        send: async (m: EmailMessage) => {
          sent.push(m);
          return { messageId: 'ok-1' };
        },
      });
      const r = await row(1, 'blocked@example.com');
      expect(await dispatcher.runOnce()).toBe(true);
      expect(sent).toHaveLength(1);
      const parked = await db.$queryRaw<{ status: string; error: string; forever: boolean }[]>`
        SELECT status::text, error, locked_until > now() + interval '50 years' AS forever FROM email_outbox WHERE id = ${r.id}::uuid`;
      expect(parked[0]).toEqual({ status: 'SENDING', error: DELIVERED_UNRECORDED, forever: true });
      // เวลาผ่านไปเกิน lease เดิม: ไม่ถูกหยิบ ไม่ถูกปิด FAILED (attempts = max แล้ว) ไม่ส่งซ้ำ
      await expireLease(r.id);
      expect(await dispatcher.runOnce()).toBe(false);
      expect(sent).toHaveLength(1);
      const still = await db.emailOutbox.findUniqueOrThrow({ where: { id: r.id } });
      expect(still).toMatchObject({ status: 'SENDING', attempts: 1, textBody: 'เนื้อหา' });
      // แถวที่พักต้องอ่านผ่าน Prisma ได้ (เดิมใช้ 'infinity' — Prisma decode ไม่ได้)
      expect(still.lockedUntil!.getTime()).toBeGreaterThan(Date.now() + 50 * 365 * 86_400_000);
    } finally {
      await owner.$executeRawUnsafe(`DROP TRIGGER IF EXISTS test_block_sent ON email_outbox`);
      await owner.$executeRawUnsafe(`DROP FUNCTION IF EXISTS test_block_sent()`);
      await owner.$disconnect();
    }
  }, 20_000);

  it('ส่งไม่ถึง (transport ล้ม) ยังตั้งรอบลองใหม่ / FAILED ตามเดิม', async () => {
    await db.emailOutbox.deleteMany({});
    dispatcher.use({
      name: 'down',
      send: async () => {
        throw new Error('smtp down');
      },
    });
    const row = await db.emailOutbox.create({
      data: {
        tenantId: null,
        toAddress: 'customer@example.com',
        template: 'reset_password',
        locale: 'th',
        subject: 'หัวเรื่อง',
        textBody: 'เนื้อหา',
        htmlBody: '<p>เนื้อหา</p>',
        maxAttempts: 2,
      },
    });
    await dispatcher.runOnce();
    expect(await db.emailOutbox.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
      status: 'PENDING',
      attempts: 1,
      error: 'smtp down',
    });
    await db.emailOutbox.update({ where: { id: row.id }, data: { runAt: new Date(0) } });
    await dispatcher.runOnce();
    expect(await db.emailOutbox.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
      status: 'FAILED',
      attempts: 2,
      textBody: null,
    });
  });
});
