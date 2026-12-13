import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hashPassword } from '../src/auth/password';
import { currentStep, hotp } from '../src/auth/totp';
import { FieldCipher } from '../src/common/crypto';
import { encodeId } from '../src/common/ids';
import { bootApp, platform, stepUpHeaderFor, truncateAll } from './helpers';

const SECRET = 'JBSWY3DPEHPK3PXP';
const PW = 'platform-password-2569';
const WRONG = 'wrong-password-2569';

/**
 * review 12 ธ.ค. 2569 M3 — ล็อกบัญชี Platform Console: นับแบบหน้าต่างเวลา, ระหว่างล็อกไม่นับ/ไม่เลื่อนเวลา,
 * เพดานต่อ IP, และ SUPER_ADMIN คนอื่นปลดล็อกได้ (step-up + เหตุผล + audit)
 */
describe('platform console: ล็อกบัญชีทีมงาน (review M3)', () => {
  let app: NestExpressApplication;
  const db = platform();
  // login_attempt เป็น append-only สำหรับ role ของแอป — ย้อนเวลาแถวด้วย role เจ้าของฐาน (เฉพาะ test)
  const owner = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
  let n = 0;
  const ip = () => `10.93.${Math.floor(++n / 250)}.${n % 250}`;
  const http = () => request(app.getHttpServer());
  const login = (email: string, password: string, from = ip()) =>
    http().post('/v1/platform/auth/login').set('X-Forwarded-For', from).send({ email, password });
  const mfa = (challenge: string, code: string) =>
    http().post('/v1/platform/auth/mfa').set('X-Forwarded-For', ip()).send({ challenge, code });

  async function staff(role: 'SUPER_ADMIN' | 'SUPPORT' = 'SUPER_ADMIN') {
    return db.platformUser.create({
      data: {
        email: `staff${++n}@innovera.test`,
        name: `ทีมงาน ${n}`,
        role,
        passwordHash: await hashPassword(PW),
        totpSecret: new FieldCipher().encrypt(SECRET),
      },
    });
  }
  const row = (id: string) => db.platformUser.findUniqueOrThrow({ where: { id } });
  const failures = (id: string) =>
    db.loginAttempt.count({
      where: { userId: id, reason: { startsWith: 'platform_' }, success: false },
    });
  async function signIn(u: { id: string; email: string }) {
    await db.platformUser.update({ where: { id: u.id }, data: { totpLastStep: null } });
    const c = await login(u.email, PW).expect(200);
    const t = await mfa(c.body.challenge, hotp(SECRET, currentStep())).expect(200);
    return t.body.accessToken as string;
  }
  /** เลื่อนเวลาไปข้างหน้า m นาที = ย้อนเวลาของแถวที่มีอยู่ */
  async function advance(id: string, minutes: number) {
    await owner.$executeRaw`UPDATE login_attempt SET created_at = created_at - (${minutes}::int * interval '1 minute') WHERE user_id = ${id}::uuid`;
    await db.$executeRaw`UPDATE platform_user SET locked_until = locked_until - (${minutes}::int * interval '1 minute') WHERE id = ${id}::uuid`;
  }
  const as = (token: string, stepUp = true) => ({
    post: (p: string, b: object) => {
      const r = http().post(p).set('Authorization', `Bearer ${token}`);
      const su = stepUp ? stepUpHeaderFor(token) : null;
      return (su ? r.set('X-Step-Up', su) : r).send(b);
    },
  });
  const sid = (id: string) => encodeId('platformUser', id);

  beforeAll(async () => {
    await truncateAll();
    app = await bootApp();
  });
  beforeEach(async () => {
    await owner.loginAttempt.deleteMany({});
  });
  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
    await db.$disconnect();
  });

  it('ผิด 5 ครั้ง → ล็อก 15 นาที · ระหว่างล็อกรหัสผิดไม่ถูกนับและไม่เลื่อนเวลาล็อก · ครบเวลาแล้วเข้าได้เอง', async () => {
    const u = await staff();
    for (let i = 0; i < 4; i++) await login(u.email, WRONG).expect(401);
    expect((await row(u.id)).lockedUntil).toBeNull();
    await login(u.email, WRONG).expect(401);
    const locked = await row(u.id);
    expect(locked.failedLogins).toBe(5);
    const until = locked.lockedUntil!.getTime();
    expect(until - Date.now()).toBeGreaterThan(14 * 60_000);
    expect(until - Date.now()).toBeLessThanOrEqual(15 * 60_000);
    // รหัสถูกระหว่างล็อก → บอกว่าล็อก · รหัสผิด → ตอบเหมือนเดิม (ไม่เผยว่ามีบัญชี)
    const ok = await login(u.email, PW);
    expect(ok.status).toBe(429);
    expect(ok.body.code).toBe('account_locked');

    // ผู้โจมตียิงต่อระหว่างล็อก (เดิม: ทุกครั้งเลื่อน locked_until ออกไปอีก 15 นาที = ล็อกถาวร)
    await advance(u.id, 10);
    for (let i = 0; i < 6; i++) {
      const r = await login(u.email, WRONG);
      expect(r.status).toBe(401);
      expect(r.body.code).toBe('invalid_credentials');
    }
    const still = await row(u.id);
    expect(still.lockedUntil!.getTime()).toBe(until - 10 * 60_000);
    expect(still.failedLogins).toBe(5);
    expect(await failures(u.id)).toBe(5);
    // …แต่ยังนับต่อ IP ของผู้ยิง (แถวไม่ผูกบัญชี): IP เดียวยิงบัญชีที่ล็อกอยู่ซ้ำ ๆ ก็ถูกพัก
    const hammer = ip();
    for (let i = 0; i < 5; i++) await login(u.email, WRONG, hammer).expect(401);
    expect((await login(u.email, WRONG, hammer)).status).toBe(429);
    expect((await row(u.id)).lockedUntil!.getTime()).toBe(until - 10 * 60_000);
    expect(await failures(u.id)).toBe(5);

    // ครบ 15 นาทีนับจากครั้งที่ 5 → เข้าได้โดยไม่ต้องมีใครปลด แม้ถูกยิงตลอดช่วงล็อก
    await advance(u.id, 6);
    await signIn(u);
    expect(await row(u.id)).toMatchObject({ failedLogins: 0, lockedUntil: null });
  });

  it('นับเฉพาะในหน้าต่าง 15 นาที และเริ่มนับใหม่หลังเข้าสำเร็จ', async () => {
    const u = await staff();
    for (let i = 0; i < 4; i++) await login(u.email, WRONG).expect(401);
    await advance(u.id, 16);
    // 4 ครั้งเก่าเกิน 15 นาทีแล้ว — ครั้งใหม่นับเป็นครั้งที่ 1
    await login(u.email, WRONG).expect(401);
    expect(await row(u.id)).toMatchObject({ failedLogins: 1, lockedUntil: null });
    for (let i = 0; i < 3; i++) await login(u.email, WRONG).expect(401);
    expect((await row(u.id)).failedLogins).toBe(4);
    // เข้าสำเร็จ (ผ่าน TOTP) → 4 ครั้งก่อนหน้าไม่นับต่อ
    await signIn(u);
    for (let i = 0; i < 4; i++) await login(u.email, WRONG).expect(401);
    expect(await row(u.id)).toMatchObject({ failedLogins: 4, lockedUntil: null });
    await login(u.email, WRONG).expect(401);
    expect((await row(u.id)).lockedUntil).not.toBeNull();
  });

  it('TOTP ผิดนับรวมเพดานเดียวกัน · ระหว่างล็อกขั้น TOTP ตอบ account_locked โดยไม่นับเพิ่ม', async () => {
    const u = await staff();
    await login(u.email, WRONG).expect(401);
    const c = (await login(u.email, PW).expect(200)).body.challenge;
    for (let i = 0; i < 4; i++) await mfa(c, '000000').expect(401);
    const locked = await row(u.id);
    expect(locked.lockedUntil).not.toBeNull();
    const again = await mfa(c, '000000');
    expect(again.status).toBe(429);
    expect(again.body.code).toBe('account_locked');
    expect(await failures(u.id)).toBe(5);
    expect((await row(u.id)).lockedUntil!.getTime()).toBe(locked.lockedUntil!.getTime());
  });

  it('เพดานต่อ IP: IP เดียวไล่ยิงหลายบัญชีถูกพักก่อน — บัญชีทีมงานไม่ถูกล็อก และ IP อื่นยังเข้าได้', async () => {
    const a = await staff();
    const b = await staff();
    const bad = ip();
    for (const email of [a.email, a.email, b.email, 'nobody@innovera.test', b.email])
      await login(email, WRONG, bad).expect(401);
    // ครั้งที่ 6 จาก IP เดิม: ถูกพักไม่ว่าอีเมล/รหัสอะไร (ไม่ถึงขั้นตรวจรหัส — ไม่นับเพิ่มกับบัญชีใด)
    for (const [email, pw] of [
      [a.email, WRONG],
      [a.email, PW],
      ['nobody@innovera.test', WRONG],
    ] as const) {
      const r = await login(email, pw, bad);
      expect(r.status).toBe(429);
      expect(r.body).toMatchObject({ code: 'account_locked' });
      expect(r.body.retryAfter).toBeGreaterThan(0);
    }
    expect(await row(a.id)).toMatchObject({ failedLogins: 2, lockedUntil: null });
    expect(await row(b.id)).toMatchObject({ failedLogins: 2, lockedUntil: null });
    await signIn(a);
  });

  it('SUPER_ADMIN คนอื่นปลดล็อกได้: ต้อง step-up + เหตุผล · ลง audit · ปลดให้ตัวเอง/บัญชีที่ปิดแล้วไม่ได้', async () => {
    const admin = await staff();
    const support = await staff('SUPPORT');
    const target = await staff();
    for (let i = 0; i < 5; i++) await login(target.email, WRONG).expect(401);
    expect((await login(target.email, PW)).body.code).toBe('account_locked');
    const before = await row(target.id);

    const reason = 'ยืนยันตัวตนทางโทรศัพท์แล้ว ถูกยิงรหัสผิดจากภายนอก';
    const url = `/v1/platform/team/${sid(target.id)}/unlock`;
    await as(await signIn(support))
      .post(url, { reason })
      .expect(403);
    const adminToken = await signIn(admin);
    const noSu = await as(adminToken, false).post(url, { reason });
    expect(noSu.status).toBe(403);
    expect(noSu.body.code).toBe('step_up_required');
    await as(adminToken).post(url, { reason: 'สั้น' }).expect(422);
    await as(adminToken)
      .post(`/v1/platform/team/stf_${'0'.repeat(32)}/unlock`, { reason })
      .expect(404);
    const self = await as(adminToken).post(`/v1/platform/team/${sid(admin.id)}/unlock`, { reason });
    expect(self.status).toBe(403);
    expect(self.body.code).toBe('permission_denied');
    expect((await row(target.id)).lockedUntil).not.toBeNull();

    const done = await as(adminToken).post(url, { reason }).expect(200);
    expect(done.body).toMatchObject({ id: sid(target.id), status: 'active' });
    expect(await row(target.id)).toMatchObject({ failedLogins: 0, lockedUntil: null });
    const audit = await db.platformAuditLog.findFirstOrThrow({
      where: { action: 'platform.staff_unlocked', entityId: target.id },
    });
    expect(audit).toMatchObject({ platformUserId: admin.id, reason });
    expect(audit.before).toMatchObject({
      failedLogins: 5,
      lockedUntil: before.lockedUntil!.toISOString(),
    });
    // เข้าได้ทันที และความพยายามผิดก่อนปลดล็อกไม่นับต่อ (ผิดอีก 1 ครั้งไม่ล็อกซ้ำ)
    await login(target.email, WRONG).expect(401);
    expect(await row(target.id)).toMatchObject({ failedLogins: 1, lockedUntil: null });
    await signIn(target);

    await db.platformUser.update({ where: { id: target.id }, data: { status: 'DISABLED' } });
    await as(adminToken).post(url, { reason }).expect(409);
  });
});
