import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaClient } from '@prisma/client';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureSystemRoles } from '../src/auth/system-roles';
import { Clock } from '../src/common/clock';
import { JobQueue } from '../src/jobs/job-queue.service';
import { TenantExportService } from '../src/modules/exports/tenant-export.service';
import { createTenantWithDefaults } from '../src/modules/tenants/bootstrap';
import { TenantPurgeService } from '../src/modules/tenants/tenant-purge.service';
import { defaultFileStore } from '../src/pdf/file-store';
import { api, bootApp, platform, tokenFor, truncateAll, validTaxId } from './helpers';

/**
 * P1-ST3-T07 ส่งออกข้อมูลทั้งบริษัท + ยกเลิก — เกณฑ์ตรวจรับ:
 * export tenant ที่มี 10,000 DO สำเร็จเป็น job (test ขนาด) · purgeEnabled=false → ไม่มีแถวถูกลบเมื่อครบ 90 วัน
 * + owner เท่านั้น, ทุกสถานะรวม cancelled (ถึง dataPurgeAt), ข้าม tenant 404, ไฟล์มีเฉพาะข้อมูลของ tenant ตัวเอง, PDF เอกสาร
 */
describe('tenant export + cancellation (P1-ST3-T07)', () => {
  let app: NestExpressApplication;
  const db = platform();
  // ตาราง platform_setting เขียนได้เฉพาะเจ้าของฐาน (Console เขียนผ่าน API)
  const owner_ = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
  let tA: string;
  let tB: string;
  let owner: string;
  let admin: string;
  let ownerB: string;
  const N = 10_000;

  async function member(tenantId: string, email: string, role: string) {
    const roles = await ensureSystemRoles(db, tenantId);
    const u = await db.appUser.create({
      data: { tenantId, email, name: email, status: 'ACTIVE', passwordHash: 'argon-secret-x' },
    });
    await db.userRole.create({ data: { tenantId, userId: u.id, roleId: roles[role]! } });
    return u.id;
  }
  const as = async (tenantId: string, userId: string) =>
    api(app, await tokenFor(tenantId, '*', userId));
  const drain = async () => {
    while (await app.get(JobQueue).runOnce()) {
      /* drain */
    }
  };
  async function download(url: string): Promise<Buffer> {
    const u = new URL(url);
    const r = await request(app.getHttpServer())
      .get(u.pathname + u.search)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    return r.body as Buffer;
  }
  async function sheet(buf: Buffer): Promise<string[][]> {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    const out: string[][] = [];
    wb.worksheets[0]!.eachRow((row) =>
      out.push((row.values as unknown[]).slice(1).map((v) => (v == null ? '' : String(v)))),
    );
    return out;
  }

  /** ลูกค้า + สถานที่ + SO 1 ใบ + DO n ใบ */
  async function seedOps(tenantId: string, n: number, tag: string) {
    const co = await db.company.create({
      data: { tenantId, legalName: `นิติบุคคล ${tag}`, taxId: validTaxId(tag === 'A' ? 71 : 72) },
    });
    const cus = await db.customer.create({
      data: { tenantId, code: `C-${tag}`, legalName: `ลูกค้า ${tag}` },
    });
    const [a, b] = await Promise.all(
      ['A', 'B'].map((x) =>
        db.customerSite.create({
          data: {
            tenantId,
            customerId: cus.id,
            code: `S-${tag}-${x}`,
            name: `${tag}-${x}`,
            address: { line1: x },
          },
        }),
      ),
    );
    const so = await db.salesOrder.create({
      data: {
        tenantId,
        soNo: `SO-${tag}`,
        source: 'MANUAL',
        customerId: cus.id,
        billingCompanyId: co.id,
        requestedDate: new Date('2026-11-12'),
        status: 'RECEIVED',
        stops: {
          create: [
            { tenantId, sequence: 1, type: 'PICKUP', siteId: a!.id, siteText: 'A' },
            { tenantId, sequence: 2, type: 'DELIVERY', siteId: b!.id, siteText: 'B' },
          ],
        },
      },
    });
    for (let i = 0; i < n; i += 2000)
      await db.deliveryOrder.createMany({
        data: Array.from({ length: Math.min(2000, n - i) }, (_, k) => ({
          tenantId,
          doNo: `DO-${tag}-${String(i + k).padStart(5, '0')}`,
          doDate: new Date('2026-11-12'),
          salesOrderId: so.id,
          customerId: cus.id,
          originSiteId: a!.id,
          destSiteId: b!.id,
          originStopSeq: 1,
          destStopSeq: 2,
          revenueAmount: '1234.50',
          publicTokenHash: `tok-${tag}-${i + k}`,
        })),
      });
    return { cus };
  }

  beforeAll(async () => {
    await truncateAll();
    app = await bootApp();
    tA = (await createTenantWithDefaults(db, { name: 'บริษัท ส่งออกทั้งหมด เอ' })).id;
    tB = (await createTenantWithDefaults(db, { name: 'บริษัท ส่งออกทั้งหมด บี' })).id;
    owner = await member(tA, 'owner@tx.test', 'owner');
    admin = await member(tA, 'admin@tx.test', 'admin');
    ownerB = await member(tB, 'owner@tx-b.test', 'owner');
    await seedOps(tA, N, 'A');
    await seedOps(tB, 3, 'B');
    // PDF ณ วันออกของใบแจ้งหนี้ (tenant A) + ของ tenant B (ต้องไม่อยู่ในไฟล์ A)
    for (const [tenantId, name] of [
      [tA, 'INV-2611-0001.pdf'],
      [tB, 'INV-B-0001.pdf'],
    ] as const) {
      const f = await defaultFileStore().put(
        tenantId,
        Buffer.from(`%PDF-1.4 ${name} ${tenantId}`),
        'pdf',
      );
      await db.storedDocument.create({
        data: {
          tenantId,
          status: 'READY',
          kind: 'PDF',
          mimeType: 'application/pdf',
          sizeBytes: f.size,
          fileKey: f.key,
          sha256: f.sha256,
          filename: name,
          entityType: 'invoice',
          entityId: tenantId,
        },
      });
    }
  }, 120_000);
  afterAll(async () => {
    app.get(Clock).set(null);
    await app.close();
    await db.$disconnect();
    await owner_.$disconnect();
  });

  it('owner: 10,000 DO → job สำเร็จ → zip (.xlsx ต่อตาราง + PDF) เฉพาะข้อมูลบริษัทตัวเอง', async () => {
    const a = await as(tA, owner);
    const r = await a.post('/v1/exports/tenant').expect(202);
    expect(r.body).toMatchObject({ status: 'pending', statusUrl: `/v1/exports/${r.body.id}` });
    // ระหว่างรอ ผู้สั่งเห็นสถานะ pending (ไม่ใช่ 404)
    expect((await a.get(r.body.statusUrl).expect(200)).body).toMatchObject({
      status: 'pending',
      resource: 'tenant',
      format: 'zip',
    });
    // กดซ้ำระหว่างรอ = งานเดิม
    expect((await a.post('/v1/exports/tenant').expect(202)).body.id).toBe(r.body.id);

    const svc = app.get(TenantExportService);
    svc.batch = 1500; // หลายรอบอ่าน (keyset) ต่อตาราง
    const started = Date.now();
    await drain();
    expect(Date.now() - started).toBeLessThan(90_000);
    svc.batch = 2000;

    const st = (await a.get(r.body.statusUrl).expect(200)).body;
    expect(st).toMatchObject({
      status: 'succeeded',
      resource: 'tenant',
      format: 'zip',
      error: null,
    });
    expect(st.fileName).toMatch(/^company-export-\d{8}-\d{4}\.zip$/);
    expect(st.rows).toBeGreaterThanOrEqual(N);
    expect(new Date(st.expiresAt).getTime() - new Date(st.finishedAt).getTime()).toBe(
      7 * 86_400_000,
    );

    const zip = await JSZip.loadAsync(await download(st.downloadUrl));
    const names = Object.keys(zip.files);
    expect(names).toEqual(
      expect.arrayContaining([
        'README.txt',
        'master/customer.xlsx',
        'operations/delivery_order.xlsx',
        'operations/sales_order.xlsx',
        'finance/invoice.xlsx',
        'users/app_user.xlsx',
        'documents/invoice/INV-2611-0001.pdf',
      ]),
    );
    expect(names.some((n) => n.includes('INV-B'))).toBe(false);
    const pdf = await zip.file('documents/invoice/INV-2611-0001.pdf')!.async('string');
    expect(pdf).toContain(tA);

    const dos = await sheet(await zip.file('operations/delivery_order.xlsx')!.async('nodebuffer'));
    expect(dos.length).toBe(N + 1);
    const head = dos[0]!;
    expect(head).toContain('do_no');
    expect(head).not.toContain('tenant_id');
    expect(head).not.toContain('public_token_hash');
    const noCol = head.indexOf('do_no');
    const doNos = new Set(dos.slice(1).map((x) => x[noCol]));
    expect(doNos.size).toBe(N);
    expect([...doNos].every((x) => x!.startsWith('DO-A-'))).toBe(true);
    // เงิน numeric ตรงตัว (ข้อความ ไม่ผ่าน float)
    expect(dos[1]![head.indexOf('revenue_amount')]).toBe('1234.50');

    const users = await sheet(await zip.file('users/app_user.xlsx')!.async('nodebuffer'));
    expect(users[0]).not.toContain('password_hash');
    expect(users[0]).not.toContain('totp_secret');
    expect(users.flat().some((v) => v.includes('argon-secret'))).toBe(false);
    expect(
      users
        .slice(1)
        .map((u) => u[users[0]!.indexOf('email')])
        .sort(),
    ).toEqual(['admin@tx.test', 'owner@tx.test']);
    const readme = await zip.file('README.txt')!.async('string');
    expect(readme).toContain(`operations/delivery_order.xlsx\t${N} แถว`);

    // แจ้งเตือนผู้สั่งพร้อมลิงก์ + audit คำขอ/ไฟล์พร้อม
    const note = await db.notification.findFirst({
      where: { tenantId: tA, recipientId: owner, templateCode: 'export.ready' },
    });
    expect(note?.link).toBe(`/exports/${r.body.id}`);
    const audits = await db.auditLog.findMany({
      where: { tenantId: tA, action: { startsWith: 'tenant.data_export' } },
      orderBy: { at: 'asc' },
    });
    expect(audits.map((x) => x.action)).toEqual([
      'tenant.data_export_requested',
      'tenant.data_export_ready',
    ]);
    expect(audits.every((x) => x.actorId === owner)).toBe(true);

    // รายการงานของผู้สั่ง
    const list = (await a.get('/v1/exports/tenant').expect(200)).body.data;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: r.body.id, status: 'succeeded' });
    expect(list[0].downloadUrl).toContain('/v1/documents/doc_');
  }, 180_000);

  it('ไม่ใช่ owner (admin มีทุกสิทธิ์อื่น) = 403 · ข้าม tenant = 404 · ไม่ยืนยัน 2FA = 403 step_up_required', async () => {
    const ad = await as(tA, admin);
    const r1 = await ad.post('/v1/exports/tenant').expect(403);
    expect(r1.body.code).toBe('permission_denied');
    await ad.get('/v1/exports/tenant').expect(403);

    const a = await as(tA, owner);
    const r = await a.post('/v1/exports/tenant').expect(202);
    // owner ของบริษัทอื่น / ผู้ใช้อื่นในบริษัทเดียวกัน ไม่เห็นงานนี้
    await (await as(tB, ownerB)).get(`/v1/exports/${r.body.id}`).expect(404);
    await ad.get(`/v1/exports/${r.body.id}`).expect(404);
    await drain();

    const raw = await request(app.getHttpServer())
      .post('/v1/exports/tenant')
      .set('Authorization', `Bearer ${await tokenFor(tA, '*', owner)}`)
      .expect(403);
    expect(raw.body.code).toBe('step_up_required');
  }, 120_000);

  it('cancelled: ขอส่งออกได้ (เส้นทางอื่น 403 tenant_cancelled) จนถึง dataPurgeAt · /me นับถอยหลัง', async () => {
    const days = 90;
    const now = new Date();
    await db.tenant.update({
      where: { id: tB },
      data: {
        status: 'CANCELLED',
        cancelledAt: now,
        statusChangedAt: now,
        dataPurgeAt: new Date(now.getTime() + days * 86_400_000),
      },
    });
    const b = await as(tB, ownerB);
    // อ่านอย่างเดียว: สร้างงานใหม่ไม่ได้ / หน้ารายการอื่นไม่ได้
    expect((await b.get('/v1/customers').expect(403)).body.code).toBe('tenant_cancelled');
    const me = (await b.get('/v1/me').expect(200)).body;
    expect(me.account.dataPurgeAt).toBeTruthy();
    expect(me.account.retentionDaysLeft).toBeGreaterThanOrEqual(days - 1);
    expect(me.account.retentionDaysLeft).toBeLessThanOrEqual(days);

    const r = await b.post('/v1/exports/tenant').expect(202);
    await drain();
    const st = (await b.get(r.body.statusUrl).expect(200)).body;
    expect(st.status).toBe('succeeded');
    const zip = await JSZip.loadAsync(await download(st.downloadUrl));
    const dos = await sheet(await zip.file('operations/delivery_order.xlsx')!.async('nodebuffer'));
    expect(dos.length).toBe(3 + 1);
    expect(Object.keys(zip.files)).toContain('documents/invoice/INV-B-0001.pdf');

    // เลยวันครบระยะเก็บแล้ว → ขอไม่ได้
    app.get(Clock).set(new Date(now.getTime() + (days + 1) * 86_400_000));
    try {
      expect((await b.post('/v1/exports/tenant').expect(403)).body.code).toBe('tenant_cancelled');
    } finally {
      app.get(Clock).set(null);
    }
  }, 120_000);

  it('purgeEnabled=false (ค่าเริ่ม) → ครบ 90 วันแล้วไม่มีแถวถูกลบ · เปิดสวิตช์ก็ไม่ลบ (ขอบเขตยังไม่อนุมัติ — R-12)', async () => {
    const tables = ['delivery_order', 'customer', 'sales_order', 'stored_document', 'app_user'];
    const count = async () => {
      const out: Record<string, number> = {};
      for (const t of tables) {
        const [r] = await db.$queryRawUnsafe<{ n: number }[]>(
          `SELECT count(*)::int AS n FROM "${t}" WHERE tenant_id = $1::uuid`,
          tB,
        );
        out[t] = r!.n;
      }
      return out;
    };
    await db.tenant.update({
      where: { id: tB },
      data: { status: 'CANCELLED', dataPurgeAt: new Date(Date.now() - 86_400_000) },
    });
    const before = await count();
    expect(before.delivery_order).toBe(3);
    const purge = app.get(TenantPurgeService);
    const later = new Date(Date.now() + 91 * 86_400_000);

    await owner_.platformSetting.deleteMany({ where: { key: 'retention.purgeEnabled' } });
    const r1 = await purge.run(later);
    expect(r1).toMatchObject({ enabled: false, due: 1, purged: 0, held: [] });
    expect(await count()).toEqual(before);
    expect(await db.tenant.findUnique({ where: { id: tB } })).not.toBeNull();

    await owner_.platformSetting.create({ data: { key: 'retention.purgeEnabled', value: true } });
    try {
      const r2 = await purge.run(later);
      expect(r2).toMatchObject({ enabled: true, due: 1, purged: 0, held: [tB] });
      expect(await count()).toEqual(before);
    } finally {
      await owner_.platformSetting.deleteMany({ where: { key: 'retention.purgeEnabled' } });
    }
  });
});
