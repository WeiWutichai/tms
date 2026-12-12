import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SYSTEM_ROLES } from '@tms/domain';
import { ensureSystemRoles } from '../src/auth/system-roles';
import { signStepUpToken } from '../src/auth/tokens';
import { encodeId } from '../src/common/ids';
import { api, bootApp, createTenant, platform, tokenFor, truncateAll } from './helpers';

/**
 * review 12 ธ.ค. 2569 M1: ผู้ที่ไม่ใช่ owner มอบได้เฉพาะบทบาทที่สิทธิ์รวมไม่เกินของตัวเอง และแก้บทบาทตัวเองไม่ได้
 * (admin ไม่มี `credit-notes:approve` / `pii.national_id:read` — A3, D-73 — จึงมอบ accounting / manager / approver ไม่ได้)
 */
describe('มอบบทบาท: ไม่เกินสิทธิ์ของผู้มอบ', () => {
  let app: NestExpressApplication;
  const db = platform();
  let tenantId: string;
  let roleIds: Record<string, string>;
  let n = 0;

  async function member(...roles: string[]) {
    const u = await db.appUser.create({
      data: { tenantId, email: `u${++n}@grant.test`, name: `ผู้ใช้ ${n}`, status: 'ACTIVE' },
    });
    await db.userRole.createMany({
      data: roles.map((r) => ({ tenantId, userId: u.id, roleId: roleIds[r]! })),
    });
    return u.id;
  }
  /** ผู้เรียกในนามผู้ใช้จริง: scope = สิทธิ์ของบทบาท (เหมือน token ที่ได้จาก login) + step-up */
  async function as(userId: string, ...roles: (keyof typeof SYSTEM_ROLES)[]) {
    const scope = [...new Set(roles.flatMap((r) => SYSTEM_ROLES[r].permissions))].join(' ');
    const a = api(app, await tokenFor(tenantId, scope, userId));
    const su = await signStepUpToken(userId, tenantId);
    return {
      setRoles: (target: string, r: string[]) =>
        a
          .put(`/v1/users/${encodeId('user', target)}/roles`)
          .set('X-Step-Up', su)
          .send({ roles: r, reason: 'ปรับหน้าที่ตามโครงสร้างใหม่' }),
      invite: (r: string[]) =>
        a
          .post('/v1/users/invitations')
          .set('X-Step-Up', su)
          .send({ email: `inv${++n}@grant.test`, name: 'ผู้ถูกเชิญ', roles: r }),
    };
  }
  const codesOf = async (userId: string) => {
    const links = await db.userRole.findMany({ where: { userId } });
    const rows = await db.role.findMany({ where: { id: { in: links.map((l) => l.roleId) } } });
    return rows.map((r) => r.code).sort();
  };

  beforeAll(async () => {
    await truncateAll();
    app = await bootApp();
    tenantId = (await createTenant(db)).id;
    roleIds = await ensureSystemRoles(db, tenantId);
  });
  afterAll(async () => {
    await app.close();
    await db.$disconnect();
  });

  it('admin เพิ่ม accounting / manager / approver ให้ตัวเองไม่ได้ — บทบาทเดิมไม่เปลี่ยน, ไม่มี audit', async () => {
    const admin = await member('admin');
    const a = await as(admin, 'admin');
    const r = await a.setRoles(admin, ['admin', 'accounting', 'approver']);
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('role_self_change_forbidden');
    expect(r.body.title).toMatch(/[฀-๿]/);
    expect(await codesOf(admin)).toEqual(['admin']);
    expect(
      await db.auditLog.count({ where: { action: 'user.role_changed', entityId: admin } }),
    ).toBe(0);
    // ลดสิทธิ์ตัวเองก็ไม่ได้ (ให้ owner ทำ — ไม่มีทางแก้บทบาทตัวเองทุกทิศ)
    expect((await a.setRoles(admin, ['viewer'])).body.code).toBe('role_self_change_forbidden');
  });

  it('admin มอบบทบาทที่มีสิทธิ์ที่ตัวเองไม่มีให้คนอื่นไม่ได้ (บอกสิทธิ์ที่ขาด) แต่มอบบทบาทที่ไม่เกินได้', async () => {
    const admin = await member('admin');
    const target = await member('viewer');
    const a = await as(admin, 'admin');
    for (const [role, missing] of [
      ['accounting', 'pii.national_id:read'],
      ['manager', 'credit-notes:approve'],
      ['approver', 'credit-notes:approve'],
    ] as const) {
      const r = await a.setRoles(target, ['viewer', role]);
      expect(r.status).toBe(403);
      expect(r.body).toMatchObject({
        code: 'role_grant_exceeds_own',
        roles: [role],
        missing: [missing],
      });
    }
    expect(await codesOf(target)).toEqual(['viewer']);
    const ok = await a.setRoles(target, ['planner', 'invoicer']);
    expect(ok.status).toBe(200);
    expect(await codesOf(target)).toEqual(['invoicer', 'planner']);
    // admin มอบ admin ได้ (สิทธิ์เท่ากัน)
    expect((await a.setRoles(target, ['admin'])).status).toBe(200);
  });

  it('บทบาทที่ผู้ใช้มีอยู่แล้วไม่นับเป็นการมอบ: admin เพิ่ม/ถอดบทบาทอื่นของ accounting ได้ แต่ถอดแล้วมอบคืนเองไม่ได้', async () => {
    const admin = await member('admin');
    const acc = await member('accounting');
    const a = await as(admin, 'admin');
    expect((await a.setRoles(acc, ['accounting', 'viewer'])).status).toBe(200);
    expect(await codesOf(acc)).toEqual(['accounting', 'viewer']);
    expect((await a.setRoles(acc, ['viewer'])).status).toBe(200);
    expect((await a.setRoles(acc, ['accounting', 'viewer'])).body.code).toBe(
      'role_grant_exceeds_own',
    );
  });

  it('manager ที่ได้ users:write จากบทบาทอื่นก็มอบเกินสิทธิ์รวมของตัวเองไม่ได้', async () => {
    // ผู้ถือ manager + admin มี credit-notes:approve แต่ยังไม่มี pii.national_id:read
    const both = await member('admin', 'manager');
    const target = await member('viewer');
    const a = await as(both, 'admin', 'manager');
    expect((await a.setRoles(target, ['manager'])).status).toBe(200);
    expect((await a.setRoles(target, ['approver'])).status).toBe(200);
    const r = await a.setRoles(target, ['accounting']);
    expect(r.body).toMatchObject({
      code: 'role_grant_exceeds_own',
      missing: ['pii.national_id:read'],
    });
  });

  it('คำเชิญ: admin เชิญด้วย accounting ไม่ได้ (ไม่สร้างผู้ใช้/ไม่ส่งอีเมล) · เชิญ planner ได้', async () => {
    const admin = await member('admin');
    const a = await as(admin, 'admin');
    const users = await db.appUser.count({ where: { tenantId } });
    const r = await a.invite(['admin', 'accounting', 'approver']);
    expect(r.status).toBe(403);
    expect(r.body).toMatchObject({
      code: 'role_grant_exceeds_own',
      missing: ['credit-notes:approve', 'pii.national_id:read'],
    });
    expect(await db.appUser.count({ where: { tenantId } })).toBe(users);
    expect((await a.invite(['planner'])).status).toBe(201);
    expect((await a.invite(['admin'])).status).toBe(201);
  });

  it('owner ทำได้ทั้งหมด: มอบ accounting ให้คนอื่น, แก้บทบาทตัวเอง (ยังต้องเหลือ owner), เชิญ accounting', async () => {
    const owner = await member('owner');
    const target = await member('viewer');
    const o = await as(owner, 'owner');
    expect((await o.setRoles(target, ['accounting', 'approver'])).status).toBe(200);
    expect((await o.setRoles(owner, ['owner', 'accounting'])).status).toBe(200);
    expect(await codesOf(owner)).toEqual(['accounting', 'owner']);
    expect((await o.invite(['accounting'])).status).toBe(201);
  });
});
