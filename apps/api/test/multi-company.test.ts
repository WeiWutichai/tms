import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERMISSIONS, TWO_FACTOR_SCOPES } from '@tms/domain';
import { hashPassword } from '../src/auth/password';
import { newOpaqueToken, pkceChallenge } from '../src/auth/tokens';
import { FieldCipher } from '../src/common/crypto';
import { encodeId } from '../src/common/ids';
import {
  bootApp,
  createTenant,
  freshOtp,
  platform,
  tokenFor,
  truncateAll,
  validTaxId,
} from './helpers';

/**
 * P1-ST2-T07 ผู้ใช้หลายบริษัท (docs/04 A2 · spec/01 §3 PLT-030/033/035) — เกณฑ์ตรวจรับ (plan/13):
 * ผู้ใช้ 1 คน 2 บริษัท สลับแล้ว request ถัดไปเห็นเฉพาะข้อมูลบริษัทใหม่ · token เดิมใช้ข้ามบริษัทไม่ได้ (404)
 * + ผู้ใช้เดิมสร้างบริษัทที่สองผ่านขั้น 2–3 ของหน้าสมัคร (ข้ามขั้น 1)
 */
const NO_2FA = PERMISSIONS.filter((p) => !(TWO_FACTOR_SCOPES as readonly string[]).includes(p));
const PW = 'correct horse battery staple';
const FOUND = '0105567153766'; // fixture RD mock: ผู้จด VAT "บริษัท ตัวอย่างขนส่ง จำกัด"
const ADDRESS = {
  houseNo: '99/1',
  moo: '4',
  soi: '',
  street: 'พระราม 2',
  subDistrict: 'แสมดำ',
  district: 'บางขุนเทียน',
  province: 'กรุงเทพมหานคร',
  postalCode: '10150',
};

/** เลขนิติบุคคล checksum ถูก ที่ไม่อยู่ใน fixture RD (ไม่พบ → pending_verification) */
function jur(seed: number): string {
  const base = `01055${String(90_000_00 + seed).padStart(7, '0')}`;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(base[i]) * (13 - i);
  return base + String((11 - (sum % 11)) % 10);
}

describe('P1-ST2-T07 ผู้ใช้หลายบริษัท: สลับบริษัท + สร้างบริษัทที่สอง', () => {
  let app: NestExpressApplication;
  const db = platform();
  const http = () => request(app.getHttpServer());
  let ipSeq = 0;
  const nextIp = () => `10.77.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}`;
  const verifier = () => randomBytes(32).toString('base64url');
  let tenantA: string;
  let tenantB: string;
  let tenantC: string;
  let companyA: string;
  let companyB: string;
  let pwHash: string;

  async function makeUser(
    tenantId: string,
    email: string,
    permissions: string[] = NO_2FA,
    passwordHash = pwHash,
  ) {
    const user = await db.appUser.create({
      data: { tenantId, email, name: 'สมศรี หลายบริษัท', status: 'ACTIVE', passwordHash },
    });
    const role = await db.role.upsert({
      where: { tenantId_code: { tenantId, code: 'tester' } },
      create: { tenantId, code: 'tester', nameTh: 'ทดสอบ', permissions, isSystem: true },
      update: {},
    });
    await db.userRole.create({ data: { tenantId, userId: user.id, roleId: role.id } });
    return user;
  }

  /** แลก code → access token + refresh cookie (เหมือนเว็บ) */
  async function exchange(code: string, v: string) {
    const r = await http()
      .post('/v1/oauth/token')
      .send({ grantType: 'authorization_code', code, codeVerifier: v });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body.accessToken as string;
  }

  async function loginTo(email: string, tenantId: string) {
    const v = verifier();
    const r = await http()
      .post('/v1/auth/login')
      .set('X-Forwarded-For', nextIp())
      .send({
        email,
        password: PW,
        codeChallenge: pkceChallenge(v),
        tenantId: encodeId('tenant', tenantId),
      });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return exchange(r.body.code, v);
  }

  const as = (token: string) => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${token}`),
    post: (url: string) => http().post(url).set('Authorization', `Bearer ${token}`),
  });

  function switchTo(token: string, tenantId: string, v = verifier()) {
    return as(token)
      .post('/v1/auth/switch-tenant')
      .send({ tenantId, codeChallenge: pkceChallenge(v) });
  }

  beforeAll(async () => {
    process.env.SIGNUP_COMPLETE_RATE_LIMIT_PER_IP_PER_HOUR = '1000';
    await truncateAll();
    pwHash = await hashPassword(PW);
    tenantA = (await createTenant(db, 'บริษัท เอ ขนส่ง จำกัด')).id;
    tenantB = (await createTenant(db, 'บริษัท บี โลจิสติกส์ จำกัด')).id;
    tenantC = (await createTenant(db, 'บริษัท ซี คาร์โก้ จำกัด')).id;
    companyA = (
      await db.company.create({
        data: { tenantId: tenantA, legalName: 'บริษัท เอ ขนส่ง จำกัด', taxId: validTaxId(101) },
      })
    ).id;
    companyB = (
      await db.company.create({
        data: {
          tenantId: tenantB,
          legalName: 'บริษัท บี โลจิสติกส์ จำกัด',
          taxId: validTaxId(202),
        },
      })
    ).id;
    await db.branch.create({
      data: {
        tenantId: tenantB,
        companyId: companyB,
        branchCode: '00001',
        branchLabel: 'สาขาที่ 00001',
        address: {},
        isDefaultIssuer: true,
      },
    });
    app = await bootApp();
  });
  afterAll(async () => {
    delete process.env.SIGNUP_COMPLETE_RATE_LIMIT_PER_IP_PER_HOUR;
    await app.close();
    await db.$disconnect();
  });

  it('GET /v1/me/tenants: บริษัทที่อีเมลนี้เป็นสมาชิก (ACTIVE) + สาขา/สถานะ/แพ็กเกจ · ไม่รวมบริษัทที่ถูกปิดผู้ใช้', async () => {
    await makeUser(tenantA, 'multi@example.co.th');
    await makeUser(tenantB, 'Multi@Example.co.th'); // ตัวพิมพ์ต่าง = คนเดียวกัน
    const off = await makeUser(tenantC, 'multi@example.co.th');
    await db.appUser.update({ where: { id: off.id }, data: { status: 'DISABLED' } });
    const tokenA = await loginTo('multi@example.co.th', tenantA);
    const r = await as(tokenA).get('/v1/me/tenants');
    expect(r.status).toBe(200);
    const ids = r.body.data.map((x: { id: string }) => x.id);
    expect(ids.sort()).toEqual([encodeId('tenant', tenantA), encodeId('tenant', tenantB)].sort());
    const a = r.body.data.find((x: { id: string }) => x.id === encodeId('tenant', tenantA));
    const b = r.body.data.find((x: { id: string }) => x.id === encodeId('tenant', tenantB));
    expect(a).toMatchObject({ current: true, status: 'trialing', branchLabel: null });
    expect(b).toMatchObject({
      current: false,
      name: 'บริษัท บี โลจิสติกส์ จำกัด',
      branchLabel: 'สาขาที่ 00001',
      planCode: 'std',
    });
    expect(typeof b.planName).toBe('string');
    // ใช้ล่าสุดก่อน (PLT-033) — เพิ่ง login บริษัท A
    expect(r.body.data[0].id).toBe(encodeId('tenant', tenantA));
  });

  it('สลับบริษัท A → B: request ถัดไปเห็นเฉพาะข้อมูล B · token เดิมของ A ยังผูก A และเรียกข้อมูล B ได้ 404 (harness)', async () => {
    const tokenA = await loginTo('multi@example.co.th', tenantA);
    // ก่อนสลับ: เห็นเฉพาะ A
    const beforeList = await as(tokenA).get('/v1/companies');
    expect(beforeList.body.data.map((c: { id: string }) => c.id)).toEqual([
      encodeId('company', companyA),
    ]);

    const v = verifier();
    const sw = await switchTo(tokenA, encodeId('tenant', tenantB), v);
    expect(sw.status, JSON.stringify(sw.body)).toBe(200);
    expect(sw.body).toMatchObject({ kind: 'code', expiresIn: 60 });
    const tokenB = await exchange(sw.body.code, v);

    // token ใหม่ผูก B
    const me = await as(tokenB).get('/v1/me');
    expect(me.body.tenant.id).toBe(encodeId('tenant', tenantB));
    const list = await as(tokenB).get('/v1/companies');
    expect(list.status).toBe(200);
    expect(list.body.data.map((c: { id: string }) => c.id)).toEqual([
      encodeId('company', companyB),
    ]);
    expect(list.text).not.toContain(encodeId('company', companyA));
    // ข้อมูลบริษัทเดิมด้วย token ใหม่ → 404
    const leakOld = await as(tokenB).get(`/v1/companies/${encodeId('company', companyA)}`);
    expect(leakOld.status).toBe(404);
    expect(leakOld.body.code).toBe('not_found');
    // token เดิม (A) ไปยังข้อมูล B → 404 (spec/01 §3 ข้อ 9 — ห้ามใช้ token เดียวข้าม tenant)
    const leakNew = await as(tokenA).get(`/v1/companies/${encodeId('company', companyB)}`);
    expect(leakNew.status).toBe(404);
    expect((await as(tokenA).get('/v1/me')).body.tenant.id).toBe(encodeId('tenant', tenantA));

    // ประวัติเข้าระบบของ B: tenant_switch (ไม่บอกบริษัทต้นทาง)
    const hist = await db.loginAttempt.findFirst({
      where: { tenantId: tenantB, reason: 'tenant_switch' },
    });
    expect(hist?.success).toBe(true);
    // code ใช้ซ้ำไม่ได้
    const again = await http()
      .post('/v1/oauth/token')
      .send({ grantType: 'authorization_code', code: sw.body.code, codeVerifier: v });
    expect(again.status).toBe(400);
  });

  it('สลับไปบริษัทที่ไม่ได้เป็นสมาชิก / ผู้ใช้ถูกปิด / id ผิด / sandbox → 404 · credential ที่ไม่ใช่ผู้ใช้ → 403', async () => {
    const tokenA = await loginTo('multi@example.co.th', tenantA);
    // C: ผู้ใช้ถูกปิด (DISABLED) — เหมือนไม่ได้เป็นสมาชิก
    expect((await switchTo(tokenA, encodeId('tenant', tenantC))).status).toBe(404);
    expect((await switchTo(tokenA, 'ten_nope')).status).toBe(404);
    const other = (await createTenant(db, 'บริษัทอื่น')).id;
    expect((await switchTo(tokenA, encodeId('tenant', other))).status).toBe(404);
    // sandbox ของ B (ผู้ใช้ไม่มีแถวใน sandbox — สลับไม่ได้; ใช้โหมดทดสอบผ่าน header ของบริษัทจริง)
    const sb = await db.tenant.create({
      data: { name: 'B sandbox', mode: 'test', liveTenantId: tenantB },
    });
    expect((await switchTo(tokenA, encodeId('tenant', sb.id))).status).toBe(404);
    // token dev ที่ไม่ใช่ผู้ใช้จริง (เหมือน API key) → 403
    const dev = await tokenFor(tenantA, '*', 'apikey:x');
    expect((await switchTo(dev, encodeId('tenant', tenantB))).status).toBe(403);
    const list = await as(dev).get('/v1/me/tenants');
    expect(list.body.data.map((x: { id: string }) => x.id)).toEqual([encodeId('tenant', tenantA)]);
  });

  it('บริษัทปลายทางต้องตั้ง 2FA (enroll) → 409 switch_login_required · ตั้ง 2FA ไว้แล้ว (verify) → mfaToken แทน code', async () => {
    const t2 = (await createTenant(db, 'บริษัท บังคับ 2FA')).id;
    const t3 = (await createTenant(db, 'บริษัท มี 2FA')).id;
    await makeUser(tenantA, 'secure@example.co.th');
    await makeUser(t2, 'secure@example.co.th', PERMISSIONS as unknown as string[]);
    const v3 = await makeUser(t3, 'secure@example.co.th');
    await db.appUser.update({
      where: { id: v3.id },
      data: { totpSecret: 'enc:dummy', totpEnabledAt: new Date() },
    });
    const tokenA = await loginTo('secure@example.co.th', tenantA);
    const enroll = await switchTo(tokenA, encodeId('tenant', t2));
    expect(enroll.status).toBe(409);
    expect(enroll.body.code).toBe('switch_login_required');
    expect(await db.mfaChallenge.count({ where: { tenantId: t2 } })).toBe(0);
    const sw = await switchTo(tokenA, encodeId('tenant', t3));
    expect(sw.status).toBe(200);
    expect(sw.body).toMatchObject({ kind: 'mfa', purpose: 'verify' });
    expect(sw.body.mfaToken).toBeTruthy();
    expect(sw.body.code).toBeUndefined();
  });

  it('รหัสผ่านของบริษัทปลายทางต่างกัน → 403 switch_password_required (ต้องเข้าสู่ระบบด้วยรหัสนั้น)', async () => {
    const t2 = (await createTenant(db, 'บริษัท รหัสอื่น')).id;
    await makeUser(tenantA, 'diffpw@example.co.th');
    await makeUser(
      t2,
      'diffpw@example.co.th',
      NO_2FA,
      await hashPassword('another long passphrase 77'),
    );
    const tokenA = await loginTo('diffpw@example.co.th', tenantA);
    const sw = await switchTo(tokenA, encodeId('tenant', t2));
    expect(sw.status).toBe(403);
    expect(sw.body.code).toBe('switch_password_required');
  });

  it('เปลี่ยนรหัสผ่านใน A → มีผลทุกบริษัทของอีเมลนี้: session ของ B หลุด สลับเข้า A ไม่ได้ · login B ด้วยรหัสเดิมไม่ได้', async () => {
    const t2 = (await createTenant(db, 'บริษัท เปลี่ยนรหัส')).id;
    await makeUser(tenantA, 'rotate@example.co.th');
    const ub = await makeUser(t2, 'rotate@example.co.th');
    const tokenB = await loginTo('rotate@example.co.th', t2); // ผู้โจมตีถือ session B (รหัสเดิม)
    const tokenA = await loginTo('rotate@example.co.th', tenantA);
    const ch = await as(tokenA)
      .post('/v1/me/password')
      .set('X-Forwarded-For', nextIp())
      .send({ currentPassword: PW, newPassword: 'brand new passphrase for 2569 rotate' });
    expect(ch.status, JSON.stringify(ch.body)).toBe(204);
    const b = await db.appUser.findUniqueOrThrow({ where: { id: ub.id } });
    const a = await db.appUser.findFirstOrThrow({
      where: { tenantId: tenantA, email: 'rotate@example.co.th' },
    });
    expect(b.passwordHash).toBe(a.passwordHash);
    expect(b.tokenVersion).toBeGreaterThan(ub.tokenVersion);
    expect((await switchTo(tokenB, encodeId('tenant', tenantA))).status).toBe(401);
    expect((await as(tokenB).get('/v1/me')).status).toBe(401);
    expect(await db.refreshToken.count({ where: { userId: ub.id, revokedAt: null } })).toBe(0);
  });

  it('อีเมลถูกล็อก (2FA ผิดครบ) → 429 ไม่ออก code · audit auth.tenant_switched ของบริษัทปลายทาง', async () => {
    const t2 = (await createTenant(db, 'บริษัท ล็อก')).id;
    await makeUser(tenantA, 'locked@example.co.th');
    const ub = await makeUser(t2, 'locked@example.co.th');
    const tokenA = await loginTo('locked@example.co.th', tenantA);
    const ok1 = await switchTo(tokenA, encodeId('tenant', t2));
    expect(ok1.status).toBe(200);
    const audit = await db.auditLog.findFirst({
      where: { tenantId: t2, action: 'auth.tenant_switched' },
    });
    expect(audit?.actorId).toBe(ub.id);
    await db.loginAttempt.createMany({
      data: Array.from({ length: 5 }, () => ({
        email: 'locked@example.co.th',
        ip: '10.0.0.1',
        success: false,
        reason: 'otp_failed',
      })),
    });
    const sw = await switchTo(tokenA, encodeId('tenant', t2));
    expect(sw.status).toBe(429);
    expect(sw.body.code).toBe('account_locked');
  });

  it('แลก code จากการสลับ → session (refresh) ของบริษัทเดิมถูกเพิกถอน · code หมดอายุ/ใช้ซ้ำ → 400', async () => {
    const t2 = (await createTenant(db, 'บริษัท เพิกถอน')).id;
    await makeUser(tenantA, 'revoke@example.co.th');
    await makeUser(t2, 'revoke@example.co.th');
    const v = verifier();
    const r1 = await http()
      .post('/v1/auth/login')
      .set('X-Forwarded-For', nextIp())
      .send({
        email: 'revoke@example.co.th',
        password: PW,
        codeChallenge: pkceChallenge(v),
        tenantId: encodeId('tenant', tenantA),
      });
    const r2 = await http()
      .post('/v1/oauth/token')
      .send({ grantType: 'authorization_code', code: r1.body.code, codeVerifier: v });
    const oldCookie = (r2.headers['set-cookie'] as unknown as string[])
      .find((c) => c.startsWith('tms_rt='))!
      .split(';')[0]!;
    const tokenA = r2.body.accessToken as string;

    // code หมดอายุ
    const ve = verifier();
    const exp = await switchTo(tokenA, encodeId('tenant', t2), ve);
    await db.authCode.updateMany({
      where: { switchedFromUserId: { not: null }, usedAt: null },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect(
      (
        await http()
          .post('/v1/oauth/token')
          .send({ grantType: 'authorization_code', code: exp.body.code, codeVerifier: ve })
      ).status,
    ).toBe(400);

    const vs = verifier();
    const sw = await switchTo(tokenA, encodeId('tenant', t2), vs);
    const ex = await http()
      .post('/v1/oauth/token')
      .set('Cookie', oldCookie)
      .send({ grantType: 'authorization_code', code: sw.body.code, codeVerifier: vs });
    expect(ex.status).toBe(200);
    // cookie เดิม (บริษัท A) ใช้ต่ออายุไม่ได้แล้ว
    const again = await http()
      .post('/v1/oauth/token')
      .set('Cookie', oldCookie)
      .send({ grantType: 'refresh_token' });
    expect(again.status).toBe(400);
  });

  it('token ของ sandbox: เมนูไม่ถือว่าบริษัทจริงเป็นปัจจุบัน (กดกลับได้) และสลับกลับบริษัทจริงได้', async () => {
    const u = await makeUser(tenantA, 'sbx@example.co.th');
    const sb = await db.tenant.create({
      data: { name: 'A sandbox', mode: 'test', liveTenantId: tenantA },
    });
    const tok = await tokenFor(sb.id, '*', u.id);
    const list = await as(tok).get('/v1/me/tenants');
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    const a = list.body.data.find((x: { id: string }) => x.id === encodeId('tenant', tenantA));
    expect(a).toMatchObject({ current: false });
    const v = verifier();
    const sw = await switchTo(tok, encodeId('tenant', tenantA), v);
    expect(sw.status, JSON.stringify(sw.body)).toBe(200);
    const live = await exchange(sw.body.code, v);
    expect((await as(live).get('/v1/me')).body.tenant.id).toBe(encodeId('tenant', tenantA));
  });

  it('ผู้ใช้เดิมสร้างบริษัทที่สอง: ข้ามขั้น 1 → ขั้น 2–3 → บริษัทใหม่มี owner อีเมล/รหัสผ่านเดิม → อยู่ในเมนูบริษัท + เลือกได้ตอน login', async () => {
    const src = await makeUser(tenantA, 'founder@example.co.th');
    const tokenA = await loginTo('founder@example.co.th', tenantA);
    const st = await as(tokenA).post('/v1/me/tenants/signup').set('X-Forwarded-For', '10.66.0.1');
    expect(st.status, JSON.stringify(st.body)).toBe(201);
    expect(st.headers['cache-control']).toBe('no-store');
    expect(st.body.session).toMatchObject({
      status: 'account_verified',
      step: 2,
      email: 'founder@example.co.th',
      name: 'สมศรี หลายบริษัท',
      existingAccount: true,
    });
    const token = st.body.token as string;
    const row = await db.signupSession.findFirstOrThrow({ where: { existingUserId: src.id } });
    expect(row.passwordHash).toBeNull(); // ไม่เก็บ hash ซ้ำใน session
    expect(row.verifiedAt).toBeTruthy();

    // กดซ้ำ = เริ่มใหม่ (token เดิมใช้ไม่ได้)
    const st2 = await as(tokenA).post('/v1/me/tenants/signup');
    expect(st2.status).toBe(201);
    expect(
      (await http().get('/v1/public/signup/session').set('X-Signup-Token', token)).status,
    ).toBe(401);
    const tok = st2.body.token as string;

    const look = await http()
      .post('/v1/public/signup/session/company/lookup')
      .set('X-Signup-Token', tok)
      .send({ taxId: FOUND });
    expect(look.status).toBe(200);
    const sub = await http()
      .post('/v1/public/signup/session/company')
      .set('X-Signup-Token', tok)
      .set('X-Forwarded-For', '10.66.0.2')
      .send({
        taxId: FOUND,
        branchType: 'hq',
        legalName: 'บริษัท ตัวอย่างขนส่ง จำกัด',
        address: ADDRESS,
        fleetSizeOwn: 12,
        fleetSizeSubcon: 3,
        accountingSoftware: 'none',
        acceptTerms: true,
        acceptPrivacy: true,
      });
    expect(sub.status, JSON.stringify(sub.body)).toBe(200);
    const done = await http()
      .post('/v1/public/signup/session/complete')
      .set('X-Signup-Token', tok)
      .set('X-Forwarded-For', '10.66.0.3')
      .send({ planCode: 'std', codeChallenge: pkceChallenge(verifier()) });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.completion).toMatchObject({ outcome: 'ready', tenantStatus: 'trialing' });
    // owner ต้องตั้ง 2FA (D-78) — เหมือนการสมัครปกติ
    expect(done.body.signIn).toMatchObject({ kind: 'mfa', purpose: 'enroll' });

    const created = await db.signupSession.findUniqueOrThrow({ where: { id: row.id } });
    expect(created.status).toBe('abandoned'); // แถวแรกถูกทิ้งตอนกดซ้ำ
    const fin = await db.signupSession.findFirstOrThrow({
      where: { existingUserId: src.id, status: 'completed' },
    });
    const owner = await db.appUser.findFirstOrThrow({
      where: { tenantId: fin.createdTenantId!, email: 'founder@example.co.th' },
    });
    expect(owner.passwordHash).toBe(src.passwordHash);
    expect(owner.status).toBe('ACTIVE');
    // audit ของบริษัทต้นทาง (ไม่ใส่ชื่อบริษัทใหม่)
    const au = await db.auditLog.findFirst({
      where: { tenantId: tenantA, action: 'user.company_created', actorId: src.id },
    });
    expect(au).toBeTruthy();
    expect(JSON.stringify(au?.after ?? null)).not.toContain('ตัวอย่างขนส่ง');

    // เมนูบริษัทของบัญชีเดิมเห็นบริษัทใหม่
    const list = await as(tokenA).get('/v1/me/tenants');
    expect(list.body.data.map((x: { id: string }) => x.id)).toContain(
      encodeId('tenant', fin.createdTenantId!),
    );
    // login ด้วยรหัสผ่านเดิม → เลือกบริษัท (2 บริษัท)
    const lg = await http()
      .post('/v1/auth/login')
      .set('X-Forwarded-For', nextIp())
      .send({
        email: 'founder@example.co.th',
        password: PW,
        codeChallenge: pkceChallenge(verifier()),
      });
    expect(lg.status).toBe(409);
    expect(lg.body.code).toBe('tenant_selection_required');
    expect(lg.body.tenants).toHaveLength(2);
    // หน้าสมัครสาธารณะด้วยอีเมลนี้ยังตอบ account_exists
    const pub = await http().post('/v1/public/signup').set('X-Forwarded-For', nextIp()).send({
      name: 'x',
      email: 'founder@example.co.th',
      mobile: '0812345678',
      password: 'another long passphrase 42',
    });
    expect(pub.body.code).toBe('account_exists');
  });

  it('บัญชีต้นทางถูกปิดระหว่างสมัคร → ขั้น 3 ไม่สร้างบริษัท (signup_session_invalid)', async () => {
    const src = await makeUser(tenantA, 'gone@example.co.th');
    const tokenA = await loginTo('gone@example.co.th', tenantA);
    const st = await as(tokenA).post('/v1/me/tenants/signup');
    const tok = st.body.token as string;
    const taxId = jur(7);
    await http()
      .post('/v1/public/signup/session/company/lookup')
      .set('X-Signup-Token', tok)
      .send({ taxId });
    const sub = await http()
      .post('/v1/public/signup/session/company')
      .set('X-Signup-Token', tok)
      .set('X-Forwarded-For', '10.66.1.2')
      .send({
        taxId,
        branchType: 'hq',
        legalName: 'บริษัท ปิดบัญชี จำกัด',
        address: ADDRESS,
        fleetSizeOwn: 1,
        fleetSizeSubcon: 0,
        accountingSoftware: 'none',
        acceptTerms: true,
        acceptPrivacy: true,
      });
    expect(sub.status, JSON.stringify(sub.body)).toBe(200);
    await db.appUser.update({ where: { id: src.id }, data: { status: 'DISABLED' } });
    const before = await db.tenant.count();
    const done = await http()
      .post('/v1/public/signup/session/complete')
      .set('X-Signup-Token', tok)
      .set('X-Forwarded-For', '10.66.1.3')
      .send({ planCode: 'std', codeChallenge: pkceChallenge(verifier()) });
    expect(done.status).toBe(401);
    expect(done.body.code).toBe('signup_session_invalid');
    expect(await db.tenant.count()).toBe(before);
  });

  it('บริษัทต้นทางถูกระงับ → เริ่มสร้างบริษัทใหม่จากบัญชีนี้ไม่ได้ (403)', async () => {
    const t2 = (await createTenant(db, 'บริษัท ระงับ')).id;
    await makeUser(t2, 'susp@example.co.th');
    const tok = await loginTo('susp@example.co.th', t2);
    await db.tenant.update({ where: { id: t2 }, data: { status: 'SUSPENDED' } });
    const st = await as(tok).post('/v1/me/tenants/signup');
    expect(st.status).toBe(403);
  });

  it('S1/S2 เปลี่ยนรหัสผ่าน: เขียนทับเฉพาะแถวที่รหัสเดียวกัน (รวมแถวที่ถูกปิด) · แถวที่รหัสต่างกันไม่ถูกแตะ', async () => {
    const tSame = (await createTenant(db, 'บริษัท รหัสเดียวกัน')).id;
    const tDiff = (await createTenant(db, 'บริษัท รหัสต่าง')).id;
    const tOff = (await createTenant(db, 'บริษัท ปิดผู้ใช้')).id;
    await makeUser(tenantA, 'scope@example.co.th');
    const same = await makeUser(tSame, 'scope@example.co.th');
    const otherHash = await hashPassword('a different long passphrase 99');
    const diff = await makeUser(tDiff, 'scope@example.co.th', NO_2FA, otherHash);
    const off = await makeUser(tOff, 'scope@example.co.th');
    await db.appUser.update({ where: { id: off.id }, data: { status: 'DISABLED' } });
    const tokenA = await loginTo('scope@example.co.th', tenantA);
    const ch = await as(tokenA)
      .post('/v1/me/password')
      .set('X-Forwarded-For', nextIp())
      .send({ currentPassword: PW, newPassword: 'scoped new passphrase for 2569' });
    expect(ch.status, JSON.stringify(ch.body)).toBe(204);
    const a = await db.appUser.findFirstOrThrow({
      where: { tenantId: tenantA, email: 'scope@example.co.th' },
    });
    expect((await db.appUser.findUniqueOrThrow({ where: { id: same.id } })).passwordHash).toBe(
      a.passwordHash,
    );
    expect((await db.appUser.findUniqueOrThrow({ where: { id: off.id } })).passwordHash).toBe(
      a.passwordHash,
    );
    expect((await db.appUser.findUniqueOrThrow({ where: { id: diff.id } })).passwordHash).toBe(
      otherHash,
    );
  });

  it('S2 ลืมรหัสผ่าน: ตั้งรหัสใหม่ให้ทุกแถวของอีเมล (รวมแถวที่ถูกปิดและบริษัทถูกระงับ) ไม่รวมแถวที่ลบแล้ว', async () => {
    const tSusp = (await createTenant(db, 'บริษัท ระงับ รีเซ็ต')).id;
    const tOff = (await createTenant(db, 'บริษัท ปิด รีเซ็ต')).id;
    const tDel = (await createTenant(db, 'บริษัท ลบ รีเซ็ต')).id;
    const a = await makeUser(tenantA, 'reset@example.co.th');
    const susp = await makeUser(tSusp, 'reset@example.co.th');
    await db.tenant.update({ where: { id: tSusp }, data: { status: 'SUSPENDED' } });
    const off = await makeUser(tOff, 'reset@example.co.th');
    await db.appUser.update({ where: { id: off.id }, data: { status: 'DISABLED' } });
    const del = await makeUser(tDel, 'reset@example.co.th');
    await db.appUser.update({ where: { id: del.id }, data: { status: 'DELETED' } });
    const { token, hash } = newOpaqueToken();
    await db.passwordResetToken.create({
      data: {
        tokenHash: hash,
        email: 'reset@example.co.th',
        ip: '10.0.0.9',
        expiresAt: new Date(Date.now() + 600_000),
      },
    });
    const r = await http()
      .post('/v1/auth/password/reset')
      .send({ token, newPassword: 'reset everything passphrase 2569' });
    expect(r.status, JSON.stringify(r.body)).toBe(204);
    const h = (await db.appUser.findUniqueOrThrow({ where: { id: a.id } })).passwordHash;
    expect(h).not.toBe(pwHash);
    for (const id of [susp.id, off.id])
      expect((await db.appUser.findUniqueOrThrow({ where: { id } })).passwordHash).toBe(h);
    expect((await db.appUser.findUniqueOrThrow({ where: { id: del.id } })).passwordHash).toBe(
      pwHash,
    );
  });

  it('สมัครสาธารณะด้วยอีเมลที่มีแถวผู้ใช้ถูกปิด → account_exists (ไม่สร้างบัญชีซ้ำโดยไม่พิสูจน์อีเมล)', async () => {
    const t2 = (await createTenant(db, 'บริษัท ปิด สมัคร')).id;
    const u = await makeUser(t2, 'offsignup@example.co.th');
    await db.appUser.update({ where: { id: u.id }, data: { status: 'DISABLED' } });
    const pub = await http().post('/v1/public/signup').set('X-Forwarded-For', nextIp()).send({
      name: 'x',
      email: 'offsignup@example.co.th',
      mobile: '0812345678',
      password: 'another long passphrase 42',
    });
    expect(pub.body.code).toBe('account_exists');
  });

  it('M1 สลับผ่าน 2FA: code หลังผ่าน 2FA แลกแล้วเพิกถอน session เดิมของบริษัทต้นทาง', async () => {
    const SECRET = 'JBSWY3DPEHPK3PXP';
    const t2 = (await createTenant(db, 'บริษัท 2FA เพิกถอน')).id;
    await makeUser(tenantA, 'mfarev@example.co.th');
    const ub = await makeUser(t2, 'mfarev@example.co.th');
    await db.appUser.update({
      where: { id: ub.id },
      data: { totpSecret: new FieldCipher().encrypt(SECRET), totpEnabledAt: new Date() },
    });
    const v = verifier();
    const r1 = await http()
      .post('/v1/auth/login')
      .set('X-Forwarded-For', nextIp())
      .send({
        email: 'mfarev@example.co.th',
        password: PW,
        codeChallenge: pkceChallenge(v),
        tenantId: encodeId('tenant', tenantA),
      });
    const r2 = await http()
      .post('/v1/oauth/token')
      .send({ grantType: 'authorization_code', code: r1.body.code, codeVerifier: v });
    const oldCookie = (r2.headers['set-cookie'] as unknown as string[])
      .find((c) => c.startsWith('tms_rt='))!
      .split(';')[0]!;
    const vs = verifier();
    const sw = await switchTo(r2.body.accessToken as string, encodeId('tenant', t2), vs);
    expect(sw.body).toMatchObject({ kind: 'mfa', purpose: 'verify' });
    const ok2 = await http()
      .post('/v1/auth/2fa/verify')
      .send({ mfaToken: sw.body.mfaToken, otp: await freshOtp(SECRET) });
    expect(ok2.status, JSON.stringify(ok2.body)).toBe(200);
    const ex = await http()
      .post('/v1/oauth/token')
      .set('Cookie', oldCookie)
      .send({ grantType: 'authorization_code', code: ok2.body.code, codeVerifier: vs });
    expect(ex.status).toBe(200);
    const again = await http()
      .post('/v1/oauth/token')
      .set('Cookie', oldCookie)
      .send({ grantType: 'refresh_token' });
    expect(again.status).toBe(400);
  });
});
