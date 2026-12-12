import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EmailDispatcher } from '../src/modules/email/email.service';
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

  it('ครั้งสุดท้าย (attempts = max): ไม่ FAILED ไม่ PENDING ไม่ส่งซ้ำ — คง SENDING พร้อมเนื้อหาเดิม', async () => {
    const t = new DeliveredButUnrecordable();
    dispatcher.use(t);
    const row = await db.emailOutbox.create({
      data: {
        tenantId: null,
        toAddress: 'customer@example.com',
        template: 'reset_password',
        locale: 'th',
        subject: 'หัวเรื่อง',
        textBody: 'เนื้อหา',
        htmlBody: '<p>เนื้อหา</p>',
        maxAttempts: 1,
      },
    });
    expect(await dispatcher.runOnce()).toBe(true);
    expect(t.sent).toHaveLength(1);
    const after = await db.emailOutbox.findUniqueOrThrow({ where: { id: row.id } });
    expect(after).toMatchObject({ status: 'SENDING', attempts: 1, error: null, sentAt: null });
    expect(after.textBody).toBe('เนื้อหา');
    expect(after.lockedUntil!.getTime()).toBeGreaterThan(Date.now());
    // รอบถัดไป (lease ยังไม่หมด) ไม่หยิบ ไม่ส่งซ้ำ
    expect(await dispatcher.runOnce()).toBe(false);
    expect(t.sent).toHaveLength(1);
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
