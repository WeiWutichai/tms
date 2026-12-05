import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SYSTEM_ROLES, type RoleCode } from '@tms/domain';
import { Clock } from '../src/common/clock';
import { tryDecodeId } from '../src/common/ids';
import { EntitlementService } from '../src/modules/entitlements/entitlement.service';
import { PmReminderService, PM_REMINDER_JOB } from '../src/modules/reminders/pm-reminder.service';
import { createTenantWithDefaults } from '../src/modules/tenants/bootstrap';
import { api, bootApp, platform, tokenFor, truncateAll } from './helpers';

/**
 * P2 fleet-alerts (spec/06 FLT-064) แจ้งเตือนครบกำหนดซ่อมบำรุง (PM) รายวัน 08:00
 * - ชุดรายการ = ปฏิทินซ่อมบำรุง OVERDUE + DUE_SOON (มีใบสั่งซ่อมแล้ว/ตามแผน ไม่นับ) · ไม่มีงาน = ไม่ส่ง
 * - ผู้รับ = ผู้มี `work-orders:write` (ACTIVE) · 1 ฉบับ/คน/วัน (สมุดเตือน) · ฟีเจอร์ `fleet` ปิด = ข้าม · ก่อน 08:00 ไม่สร้าง job
 * - บริษัทอื่นไม่ปน (RLS)
 */
describe('FLT-064 แจ้งเตือน PM รายวัน', () => {
  let app: NestExpressApplication;
  const db = platform();
  let tenantId: string;
  let otherTenant: string;
  let vt: string;
  let seq = 0;
  const users: Partial<Record<RoleCode, string>> = {};
  const tokens: Partial<Record<RoleCode, string>> = {};
  const NOW = new Date('2026-12-05T02:00:00Z'); // 09:00 เวลาไทย
  const TODAY = '2026-12-05';

  async function member(role: RoleCode) {
    const r = await db.role.findFirstOrThrow({ where: { tenantId, code: role } });
    const u = await db.appUser.create({
      data: {
        tenantId,
        email: `pm${++seq}-${role}@pm.test`,
        name: `${role} ${seq}`,
        status: 'ACTIVE',
        locale: 'th',
      },
    });
    await db.userRole.create({ data: { tenantId, userId: u.id, roleId: r.id } });
    users[role] = u.id;
    tokens[role] = await tokenFor(tenantId, SYSTEM_ROLES[role].permissions.join(' '), u.id);
  }
  const as = (role: RoleCode) => api(app, tokens[role]!);
  const grant = async (tid: string, mode: 'grant' | 'revoke') => {
    await db.tenantEntitlementOverride.deleteMany({
      where: { tenantId: tid, featureKey: 'fleet' },
    });
    await db.tenantEntitlementOverride.create({
      data: { tenantId: tid, featureKey: 'fleet', mode, reason: 'ทดสอบแจ้งเตือน PM' },
    });
    app.get(EntitlementService).invalidate();
  };
  /** รถที่เริ่มนับรอบเมื่อ `daysAgo` วันก่อน */
  const vehicle = async (daysAgo: number) => {
    const v = (
      await as('owner')
        .post('/v1/vehicles')
        .send({
          plate: `85-${String(++seq).padStart(4, '0')}`,
          plateProvince: 'TH-10',
          vehicleTypeId: vt,
          ownership: 'OWN',
        })
        .expect(201)
    ).body as { id: string; plate: string };
    await db.vehicle.update({
      where: { id: tryDecodeId('vehicle', v.id)! },
      data: { createdAt: new Date(NOW.getTime() - daysAgo * 86_400_000) },
    });
    return v;
  };
  const pmNotes = (tid = tenantId) =>
    db.notification.findMany({
      where: { tenantId: tid, templateCode: 'maintenance.pm_due', channel: 'in_app' },
      orderBy: { createdAt: 'asc' },
    });

  beforeAll(async () => {
    await truncateAll();
    app = await bootApp();
    app.get(Clock).set(NOW);
    tenantId = (await createTenantWithDefaults(db, { name: 'บริษัท PM เตือน' })).id;
    otherTenant = (await createTenantWithDefaults(db, { name: 'บริษัท อื่น' })).id;
    for (const r of ['owner', 'dispatcher', 'approver', 'viewer'] as const) await member(r);
    await grant(tenantId, 'grant');
    await grant(otherTenant, 'grant');
    vt = (
      await as('owner')
        .post('/v1/vehicle-types')
        .send({ name: '6 ล้อ เตือน', vehicleClass: '6W', payloadKg: 6000, minLicenceClass: 'T2' })
        .expect(201)
    ).body.id;
  });
  afterAll(async () => {
    app.get(Clock).set(null);
    await app.close();
    await db.$disconnect();
  });

  it('ไม่มีงานครบกำหนด = ไม่ส่ง', async () => {
    const r = await app.get(PmReminderService).runForTenant(tenantId, TODAY);
    expect(r).toMatchObject({ overdue: 0, dueSoon: 0, digests: 0 });
    expect(await pmNotes()).toHaveLength(0);
  });

  it('เกินกำหนด + ครบกำหนด → สรุป 1 ฉบับ/คน (work-orders:write) · ส่งซ้ำวันเดียวกันไม่ได้ · ตามแผน/มีใบสั่งซ่อมแล้วไม่นับ', async () => {
    const plan = (
      await as('owner')
        .post('/v1/maintenance-plans')
        .send({ name: 'ตรวจเบรก', vehicleTypeId: vt, intervalDays: 30, leadDays: 7 })
        .expect(201)
    ).body;
    await db.maintenancePlan.update({
      where: { id: tryDecodeId('maintenancePlan', plan.id)! },
      data: { createdAt: new Date(NOW.getTime() - 400 * 86_400_000) },
    });
    const late = await vehicle(40); // เกิน 10 วัน
    const soon = await vehicle(25); // อีก 5 วัน (ช่วงเตือน 7 วัน)
    await vehicle(5); // ตามแผน
    const due = (
      await as('viewer').get('/v1/maintenance-schedules/due?status=OVERDUE,DUE_SOON').expect(200)
    ).body.data as { vehicle: { id: string }; status: string }[];
    expect(due.map((d) => [d.vehicle.id, d.status]).sort()).toEqual(
      [
        [late.id, 'OVERDUE'],
        [soon.id, 'DUE_SOON'],
      ].sort(),
    );

    const svc = app.get(PmReminderService);
    const r = await svc.runForTenant(tenantId, TODAY);
    expect(r).toMatchObject({ overdue: 1, dueSoon: 1, failedRecipients: 0 });
    const notes = await pmNotes();
    const recips = new Set(notes.map((n) => n.recipientId));
    // owner + dispatcher มี work-orders:write · approver/viewer ไม่มี
    expect(recips.has(users.owner!)).toBe(true);
    expect(recips.has(users.dispatcher!)).toBe(true);
    expect(recips.has(users.approver!)).toBe(false);
    expect(recips.has(users.viewer!)).toBe(false);
    expect(r.digests).toBe(recips.size);
    const mine = notes.find((n) => n.recipientId === users.dispatcher)!;
    expect(mine).toMatchObject({
      title: 'รถครบกำหนดซ่อมบำรุง 2 รายการ',
      link: '/fleet/maintenance',
    });
    expect(mine.body).toBe('เกินกำหนด 1 · ครบกำหนด 1 — เปิดปฏิทินซ่อมบำรุงเพื่อสร้างใบสั่งซ่อม');
    // ส่งซ้ำ (job ลองใหม่ / สอง worker) วันเดียวกัน = ไม่ส่งฉบับที่สอง
    const again = await svc.runForTenant(tenantId, TODAY);
    expect(again.digests).toBe(0);
    expect(await pmNotes()).toHaveLength(notes.length);
    // วันถัดไปยังมีงานค้าง → ส่งอีก (D-71 แบบเดียวกับ DO ยังไม่วางบิล)
    const next = await svc.runForTenant(tenantId, '2026-12-06');
    expect(next.digests).toBe(recips.size);
    // บริษัทอื่นไม่ได้รับ/ไม่นับรถของบริษัทนี้
    const foreign = await svc.runForTenant(otherTenant, TODAY);
    expect(foreign).toMatchObject({ overdue: 0, dueSoon: 0, digests: 0 });
    expect(await pmNotes(otherTenant)).toHaveLength(0);
  });

  it('ปิดรับ event `maintenance.due` ในระบบ = ไม่มีกระดิ่ง (ยังจองสมุดเตือน)', async () => {
    await as('dispatcher')
      .patch('/v1/me/notification-preferences')
      .send({ events: [{ event: 'maintenance.due', inApp: false, email: false }] })
      .expect((res) => expect([200, 204]).toContain(res.status));
    const before = (await pmNotes()).filter((n) => n.recipientId === users.dispatcher).length;
    await app.get(PmReminderService).runForTenant(tenantId, '2026-12-07');
    const after = (await pmNotes()).filter((n) => n.recipientId === users.dispatcher).length;
    expect(after).toBe(before);
  });

  it('ฟีเจอร์ `fleet` ปิด → job ข้าม · ก่อน 08:00 ไม่สร้าง job · 08:00 ขึ้นไปสร้าง 1 ชิ้น/บริษัท/วัน', async () => {
    const svc = app.get(PmReminderService);
    await grant(tenantId, 'revoke');
    try {
      expect(await svc.runJob(tenantId, '2026-12-08')).toEqual({
        skipped: 'feature_not_in_plan',
        day: '2026-12-08',
      });
    } finally {
      await grant(tenantId, 'grant');
    }
    expect(await svc.scheduleDue(new Date('2026-12-08T00:30:00Z'))).toBe(0); // 07:30 ไทย
    const n = await svc.scheduleDue(new Date('2026-12-08T01:30:00Z'));
    expect(n).toBeGreaterThanOrEqual(2);
    expect(await svc.scheduleDue(new Date('2026-12-08T01:40:00Z'))).toBe(0);
    const jobs = await db.job.findMany({ where: { type: PM_REMINDER_JOB, tenantId } });
    expect(jobs.filter((j) => (j.payload as { day?: string }).day === '2026-12-08')).toHaveLength(
      1,
    );
  });
});
