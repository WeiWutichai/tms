import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as passwords from '../src/auth/password';
import { PasswordPolicy } from '../src/auth/password-policy';
import { ensureSystemRoles } from '../src/auth/system-roles';
import { pkceChallenge } from '../src/auth/tokens';
import { EmailDispatcher } from '../src/modules/email/email.service';
import { MemoryTransport } from '../src/modules/email/transport';
import { bootApp, createTenant, platform, truncateAll } from './helpers';

/** review 12 ธ.ค. 2569 — L1 (ขั้น 2FA / code ค้างตายเมื่อเปลี่ยนรหัสผ่าน) · L3 (จำนวนครั้งตรวจรหัสไม่ขึ้นกับจำนวนบริษัท) */
describe('auth review 12 ธ.ค.: L1 + L3', () => {
  let app: NestExpressApplication;
  const db = platform();
  let mail: MemoryTransport;
  let dispatcher: EmailDispatcher;
  let n = 0;
  const PW = 'review-original-2569';
  const ip = () => `10.94.${Math.floor(++n / 250)}.${n % 250}`;
  const srv = () => app.getHttpServer();

  async function user(tenantId: string, email: string, role: string, passwordHash?: string) {
    const roles = await ensureSystemRoles(db, tenantId);
    const u = await db.appUser.create({
      data: {
        tenantId,
        email,
        name: 'ทดสอบ',
        status: 'ACTIVE',
        passwordHash: passwordHash ?? (await passwords.hashPassword(PW)),
      },
    });
    await db.userRole.create({ data: { tenantId, userId: u.id, roleId: roles[role]! } });
    return u;
  }
  const start = async (email: string, password = PW) => {
    const v = randomBytes(32).toString('base64url');
    const res = await request(srv())
      .post('/v1/auth/login')
      .set('X-Forwarded-For', ip())
      .send({ email, password, codeChallenge: pkceChallenge(v) });
    return { res, v };
  };
  const exchange = (code: string, v: string) =>
    request(srv())
      .post('/v1/oauth/token')
      .send({ grantType: 'authorization_code', code, codeVerifier: v });
  async function resetByMail(email: string, newPassword: string) {
    await request(srv())
      .post('/v1/auth/password/forgot')
      .set('X-Forwarded-For', ip())
      .send({ email })
      .expect(202);
    await dispatcher.drain();
    const m = [...mail.sent].reverse().find((x) => x.to === email);
    const token = /reset-password#token=([A-Za-z0-9_-]+)/.exec(m?.text ?? '')?.[1];
    await request(srv())
      .post('/v1/auth/password/reset')
      .set('X-Forwarded-For', ip())
      .send({ token, newPassword })
      .expect(204);
  }

  beforeAll(async () => {
    await truncateAll();
    app = await bootApp();
    dispatcher = app.get(EmailDispatcher);
  });
  beforeEach(() => {
    mail = new MemoryTransport();
    dispatcher.use(mail);
  });
  afterAll(async () => {
    await app.close();
    await db.$disconnect();
  });

  it('L1: mfaToken ที่ค้างจากรหัสผ่านเดิมใช้ตั้ง 2FA ไม่ได้หลังเจ้าของรีเซ็ตรหัสผ่าน', async () => {
    const t = (await createTenant(db)).id;
    const u = await user(t, 'victim@l1.test', 'owner');
    // ผู้โจมตีรู้รหัสเดิม → ได้ขั้นตั้ง 2FA ค้างไว้ (บัญชียังไม่ตั้ง 2FA)
    const { res } = await start('victim@l1.test');
    expect(res.body.code).toBe('mfa_enrollment_required');
    const mfaToken = res.body.mfaToken as string;
    // เจ้าของรีเซ็ตรหัสผ่านทางอีเมล
    await resetByMail('victim@l1.test', 'review-brand-new-2569');
    const enroll = await request(srv()).post('/v1/auth/2fa/enroll').send({ mfaToken });
    expect(enroll.status).toBe(401);
    expect(enroll.body.code).toBe('mfa_expired');
    const confirm = await request(srv())
      .post('/v1/auth/2fa/enroll/confirm')
      .send({ mfaToken, otp: '123456' });
    expect(confirm.status).toBe(401);
    const row = await db.appUser.findUniqueOrThrow({ where: { id: u.id } });
    expect(row.totpSecret).toBeNull();
    expect(row.totpEnabledAt).toBeNull();
    // รหัสใหม่ยังเริ่มขั้นตั้ง 2FA ได้ตามปกติ
    const fresh = await start('victim@l1.test', 'review-brand-new-2569');
    expect(fresh.res.body.code).toBe('mfa_enrollment_required');
    await request(srv())
      .post('/v1/auth/2fa/enroll')
      .send({ mfaToken: fresh.res.body.mfaToken })
      .expect(200);
  });

  it('L1: authorization code ที่ยังไม่แลกใช้ไม่ได้หลังเปลี่ยนรหัสผ่าน (ทุกบริษัทของอีเมลนั้น)', async () => {
    const hash = await passwords.hashPassword(PW);
    const t1 = (await createTenant(db)).id;
    const t2 = (await createTenant(db)).id;
    const u1 = await user(t1, 'code@l1.test', 'viewer', hash);
    const u2 = await user(t2, 'code@l1.test', 'viewer', hash);
    const codes: { code: string; v: string }[] = [];
    for (const tenantId of [t1, t2]) {
      const v = randomBytes(32).toString('base64url');
      const r = await request(srv())
        .post('/v1/auth/login')
        .set('X-Forwarded-For', ip())
        .send({
          email: 'code@l1.test',
          password: PW,
          codeChallenge: pkceChallenge(v),
          tenantId: (await import('../src/common/ids')).encodeId('tenant', tenantId),
        });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      codes.push({ code: r.body.code, v });
    }
    // เปลี่ยนรหัสจากบริษัทที่ 1 → แถวของบริษัทที่ 2 (hash เดียวกัน) เปลี่ยนตาม
    await app.get(PasswordPolicy).setPassword(u1, 'review-changed-2569');
    for (const c of codes) {
      const r = await exchange(c.code, c.v);
      expect(r.status).toBe(400);
      expect(r.body.code).toBe('invalid_grant');
    }
    expect(
      await db.authCode.count({ where: { userId: { in: [u1.id, u2.id] }, usedAt: null } }),
    ).toBe(0);
    // code ใหม่จากรหัสใหม่แลกได้
    const v = randomBytes(32).toString('base64url');
    const again = await request(srv())
      .post('/v1/auth/login')
      .set('X-Forwarded-For', ip())
      .send({
        email: 'code@l1.test',
        password: 'review-changed-2569',
        codeChallenge: pkceChallenge(v),
        tenantId: (await import('../src/common/ids')).encodeId('tenant', t2),
      });
    await exchange(again.body.code, v).expect(200);
  });

  it('L3: อีเมลที่อยู่หลายบริษัท (hash เดียวกัน) ตรวจรหัสครั้งเดียวเท่ากับอีเมลที่อยู่บริษัทเดียว/ไม่มีบัญชี', async () => {
    const hash = await passwords.hashPassword(PW);
    for (let i = 0; i < 3; i++)
      await user((await createTenant(db)).id, 'many@l3.test', 'viewer', hash);
    await user((await createTenant(db)).id, 'single@l3.test', 'viewer');
    const spy = vi.spyOn(passwords, 'verifyPassword');
    const count = async (email: string, password: string) => {
      spy.mockClear();
      const { res } = await start(email, password);
      return { calls: spy.mock.calls.length, code: res.body.code as string };
    };
    try {
      expect(await count('nobody@l3.test', 'wrong-password-2569')).toEqual({
        calls: 1,
        code: 'invalid_credentials',
      });
      expect(await count('single@l3.test', 'wrong-password-2569')).toEqual({
        calls: 1,
        code: 'invalid_credentials',
      });
      expect(await count('many@l3.test', 'wrong-password-2569')).toEqual({
        calls: 1,
        code: 'invalid_credentials',
      });
      // รหัสถูก: ยังได้ทุกบริษัทที่รหัสตรง (พฤติกรรมเดิม)
      const ok = await start('many@l3.test');
      expect(ok.res.body.code).toBe('tenant_selection_required');
      expect(ok.res.body.tenants).toHaveLength(3);
    } finally {
      spy.mockRestore();
    }
  });

  it('L3: แถวที่รหัสต่างกันจริง (hash คนละตัว) ยังเข้าได้เฉพาะบริษัทที่รหัสตรง', async () => {
    const tA = (await createTenant(db)).id;
    const tB = (await createTenant(db)).id;
    await user(tA, 'split@l3.test', 'viewer');
    await user(tB, 'split@l3.test', 'viewer', await passwords.hashPassword('review-other-2569'));
    const a = await start('split@l3.test');
    expect(a.res.status, JSON.stringify(a.res.body)).toBe(200);
    const b = await start('split@l3.test', 'review-other-2569');
    expect(b.res.status).toBe(200);
    const tokA = await exchange(a.res.body.code, a.v).expect(200);
    const tokB = await exchange(b.res.body.code, b.v).expect(200);
    const tid = (t: string) =>
      JSON.parse(Buffer.from(t.split('.')[1]!, 'base64url').toString('utf8')).tid as string;
    expect(tid(tokA.body.accessToken)).toBe(tA);
    expect(tid(tokB.body.accessToken)).toBe(tB);
  });
});
