import type { Prisma, Role } from '@prisma/client';
import { scopeAllows } from '@tms/domain';
import { ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';

type Tx = Prisma.TransactionClient;
const UUID = /^[0-9a-f-]{36}$/i;

/**
 * ด่านมอบบทบาท (review 12 ธ.ค. 2569 M1 — [DECISION — lead 12 ธ.ค. 2569, ย้อนได้ spec/12 §3]):
 * ผู้ที่ไม่ใช่ owner มอบได้เฉพาะบทบาทที่สิทธิ์รวมกันไม่เกินสิทธิ์ที่ตัวเองถืออยู่ และแก้บทบาทของตัวเองไม่ได้
 * (กัน admin มอบ `credit-notes:approve` / `pii.national_id:read` ให้ตัวเองหรือบัญชีที่สองผ่าน accounting / manager / approver — A3, D-73)
 * owner มอบได้ทุกบทบาท · ใช้ทั้ง `PUT /users/{id}/roles` (เฉพาะบทบาทที่เพิ่มเข้ามา) และ `POST /users/invitations`
 */
export async function assertRoleGrant(
  tx: Tx,
  granted: Role[],
  opts: { targetUserId?: string } = {},
): Promise<void> {
  const ctx = requestContext.require();
  const actor = ctx.actorId ?? '';
  const owner = await tx.role.findFirst({ where: { code: 'owner' }, select: { id: true } });
  const actorIsOwner =
    !!owner &&
    UUID.test(actor) &&
    !!(await tx.userRole.findFirst({ where: { userId: actor, roleId: owner.id } }));
  if (actorIsOwner) return;
  if (opts.targetUserId && opts.targetUserId === actor)
    throw new ProblemException('role_self_change_forbidden');
  // สิทธิ์ที่ผู้ทำถือ = สิทธิ์รวมของบทบาทปัจจุบันในฐาน (ผู้ใช้จริง) · principal ที่ไม่มีแถวผู้ใช้ (token dev) = scope ของคำขอ
  const links = UUID.test(actor) ? await tx.userRole.findMany({ where: { userId: actor } }) : [];
  const held: string[] = links.length
    ? (await tx.role.findMany({ where: { id: { in: links.map((l) => l.roleId) } } })).flatMap(
        (r) => r.permissions,
      )
    : (ctx.scopes ?? []);
  const missing = [...new Set(granted.flatMap((r) => r.permissions))]
    .filter((p) => !scopeAllows(held, p))
    .sort();
  if (missing.length)
    throw new ProblemException('role_grant_exceeds_own', undefined, undefined, {
      module: 'users',
      action: 'grant_role',
      roles: granted.map((r) => r.code).sort(),
      missing,
    });
}
