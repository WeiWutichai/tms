import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaClient } from '@prisma/client';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureSystemRoles } from '../src/auth/system-roles';
import { signAccessToken } from '../src/auth/tokens';
import { Clock } from '../src/common/clock';
import { FieldCipher } from '../src/common/crypto';
import { JobQueue } from '../src/jobs/job-queue.service';
import {
  CELL_MAX,
  redactKnownNationalIds,
  TenantExportService,
  TRUNCATED_MARK,
} from '../src/modules/exports/tenant-export.service';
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
  let owner2: string;
  let tC: string;
  let ownerC: string;
  const N = 10_000;
  const NID = validTaxId(901); // เลขบัตรประชาชนรถร่วมบุคคลธรรมดา (เข้ารหัสในฐาน)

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
  /** ทุก sheet ต่อกัน (หัวตารางของ sheet ถัดไปตัดออก) + ชื่อ sheet */
  async function book(buf: Buffer): Promise<{ rows: string[][]; names: string[] }> {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    const rows: string[][] = [];
    wb.worksheets.forEach((ws, i) =>
      ws.eachRow((row, n) => {
        if (i > 0 && n === 1) return;
        rows.push((row.values as unknown[]).slice(1).map((v) => (v == null ? '' : String(v))));
      }),
    );
    return { rows, names: wb.worksheets.map((w) => w.name) };
  }
  const sheet = async (buf: Buffer) => (await book(buf)).rows;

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
        // ข้อความจากระบบภายนอกที่มีเลขบัตรประชาชน (D-80) — ต้องถูกแทนด้วย *** ในไฟล์
        rawPayload: { remark: `คนขับบัตร ${NID.slice(0, 1)}-${NID.slice(1, 5)}-${NID.slice(5)}` },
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
    owner2 = await member(tA, 'owner2@tx.test', 'owner');
    tC = (await createTenantWithDefaults(db, { name: 'บริษัท ส่งออกทั้งหมด ซี' })).id;
    ownerC = await member(tC, 'owner@tx-c.test', 'owner');
    await db.carrier.create({
      data: {
        tenantId: tA,
        code: 'CR-NID',
        legalName: 'นายรถร่วม บุคคล',
        entityType: 'INDIVIDUAL',
        taxIdEnc: new FieldCipher().encrypt(NID),
        taxIdLast4: NID.slice(-4),
      },
    });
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
    svc.sheetRows = 4000; // แตก sheet (Excel 1,048,576 แถว/sheet — จริงตัดทุก 1,000,000)
    const started = Date.now();
    try {
      await drain();
    } finally {
      svc.batch = 2000;
      svc.sheetRows = 1_000_000;
    }
    expect(Date.now() - started).toBeLessThan(90_000);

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

    const dob = await book(await zip.file('operations/delivery_order.xlsx')!.async('nodebuffer'));
    expect(dob.names).toEqual(['delivery_order', 'delivery_order_2', 'delivery_order_3']);
    const dos = dob.rows;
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
    ).toEqual(['admin@tx.test', 'owner2@tx.test', 'owner@tx.test']);
    // เลขบัตรประชาชนในข้อความจากระบบภายนอก → *** · คอลัมน์เข้ารหัสไม่อยู่ในไฟล์
    const sos = await sheet(await zip.file('operations/sales_order.xlsx')!.async('nodebuffer'));
    const raw = sos[1]![sos[0]!.indexOf('raw_payload')]!;
    expect(raw).toContain('***');
    expect(raw.replace(/\D/g, '')).not.toContain(NID.slice(1, 7));
    const crs = await sheet(await zip.file('master/carrier.xlsx')!.async('nodebuffer'));
    expect(crs[0]).not.toContain('tax_id_enc');
    expect(crs.flat().some((v) => v.includes(NID))).toBe(false);
    const readme = await zip.file('README.txt')!.async('string');
    expect(readme).toContain(`operations/delivery_order.xlsx\t${N} แถว`);
    expect(readme).toContain('(UTC+7)');
    expect(readme).toMatch(/แทนด้วย \*\*\* \(1 ช่อง\)/);
    expect(readme).toContain('ถูกลบออกจากระบบแล้ว');
    expect(readme).toContain('=VALUE(');
    expect(readme).toContain('ไม่ใช่ภาพ ณ เวลาเดียวกัน');
    // ตารางที่เพิ่มตาม review (keyset ไม่ใช่ id: tenant_setting)
    expect(names).toEqual(
      expect.arrayContaining(['master/tenant_setting.xlsx', 'finance/doc_status_history.xlsx']),
    );

    // แจ้งเตือนผู้สั่งพร้อมลิงก์ + audit คำขอ/ไฟล์พร้อม
    const note = await db.notification.findFirst({
      where: { tenantId: tA, recipientId: owner, templateCode: 'tenant_export.ready' },
    });
    expect(note?.link).toBe(`/exports/${r.body.id}`);
    const audits = await db.auditLog.findMany({
      where: { tenantId: tA, action: { startsWith: 'tenant.data_export' } },
      orderBy: { at: 'asc' },
    });
    // ออกลิงก์ดาวน์โหลด (GET /exports/{id}) = audit ทุกครั้ง
    expect(audits.map((x) => x.action)).toEqual([
      'tenant.data_export_requested',
      'tenant.data_export_ready',
      'tenant.data_export_link_issued',
    ]);
    expect(audits.every((x) => x.actorId === owner)).toBe(true);

    // รายการงานของผู้สั่ง
    const list = (await a.get('/v1/exports/tenant').expect(200)).body.data;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: r.body.id, status: 'succeeded' });
    // รายการไม่ออกลิงก์ (ไม่ลง audit ทุกครั้งที่หน้าเว็บ poll)
    expect(list[0].downloadUrl).toBeUndefined();
    // /me บอกเว็บว่าเป็น owner (user.roles เป็นชื่อไทย — review B1)
    expect((await a.get('/v1/me').expect(200)).body.account).toMatchObject({
      canExportTenant: true,
      dataExportOpen: true,
      dataPurgeAt: null,
    });
  }, 180_000);

  it('ไม่ใช่ owner (admin มีทุกสิทธิ์อื่น) = 403 · ข้าม tenant = 404 · ไม่ยืนยัน 2FA = 403 step_up_required', async () => {
    const ad = await as(tA, admin);
    const r1 = await ad.post('/v1/exports/tenant').expect(403);
    expect(r1.body.code).toBe('permission_denied');
    await ad.get('/v1/exports/tenant').expect(403);
    expect((await ad.get('/v1/me').expect(200)).body.account.canExportTenant).toBe(false);

    const a = await as(tA, owner);
    const r = await a.post('/v1/exports/tenant').expect(202);
    // owner ของบริษัทอื่น / ผู้ใช้อื่นในบริษัทเดียวกัน ไม่เห็นงานนี้
    await (await as(tB, ownerB)).get(`/v1/exports/${r.body.id}`).expect(404);
    await ad.get(`/v1/exports/${r.body.id}`).expect(404);
    // 1 งานค้างต่อบริษัท: owner อีกคนสั่งระหว่างนั้น = 409
    const o2 = await as(tA, owner2);
    expect((await o2.post('/v1/exports/tenant').expect(409)).body.code).toBe(
      'tenant_export_in_progress',
    );
    await drain();
    // ทีม Innovera ที่เข้าใช้งานแทนในนาม owner ไม่เห็นงาน/ลิงก์ (404) และสั่งไม่ได้
    const staff = await db.platformUser.create({
      data: {
        email: `support-${Date.now()}@innovera.test`,
        name: 'ทีม SUPPORT',
        role: 'SUPPORT',
        passwordHash: 'x',
        totpSecret: 'x',
      },
    });
    const sess = await db.impersonationSession.create({
      data: {
        platformUserId: staff.id,
        tenantId: tA,
        asUserId: owner,
        reason: 'ตรวจปัญหาส่งออกของลูกค้า',
        expiresAt: new Date(Date.now() + 30 * 60_000),
      },
    });
    const imp = api(
      app,
      await signAccessToken({
        sub: owner,
        tid: tA,
        scope: '*',
        pt: 'imp',
        act: staff.id,
        sid: sess.id,
      }),
    );
    await imp.get(`/v1/exports/${r.body.id}`).expect(404);
    await imp.get('/v1/exports/tenant').expect(403);
    expect((await imp.get('/v1/me').expect(200)).body.account.canExportTenant).toBe(false);

    const raw = await request(app.getHttpServer())
      .post('/v1/exports/tenant')
      .set('Authorization', `Bearer ${await tokenFor(tA, '*', owner)}`)
      .expect(403);
    expect(raw.body.code).toBe('step_up_required');
  }, 120_000);

  it('review 12 ธ.ค. M5: ผู้สั่งถูกถอดบทบาท owner หลังสั่ง → ขอลิงก์ดาวน์โหลดไม่ได้ (403) ไม่มี audit ออกลิงก์ · ได้บทบาทคืน = ได้ลิงก์', async () => {
    // บริษัทใหม่ของ test นี้ (ไม่ปนกับไฟล์ส่งออกที่ test อื่นนับ)
    const tC = (await createTenantWithDefaults(db, { name: 'บริษัท ส่งออกทั้งหมด ดี' })).id;
    const ownerC = await member(tC, 'owner@tx-d.test', 'owner');
    const c = await as(tC, ownerC);
    const r = await c.post('/v1/exports/tenant').expect(202);
    await drain();
    const ok = (await c.get(r.body.statusUrl).expect(200)).body;
    expect(ok.status).toBe('succeeded');
    expect(ok.downloadUrl).toBeTruthy();
    const issued = () =>
      db.auditLog.count({ where: { tenantId: tC, action: 'tenant.data_export_link_issued' } });
    expect(await issued()).toBe(1);
    // ลดบทบาทเป็น admin (ยังมีสิทธิ์ export:run) — เช่น เจ้าของเดิมกำลังจะออกจากบริษัท
    const roles = await ensureSystemRoles(db, tC);
    await db.userRole.updateMany({
      where: { tenantId: tC, userId: ownerC },
      data: { roleId: roles.admin! },
    });
    try {
      const denied = await c.get(r.body.statusUrl).expect(403);
      expect(denied.body.code).toBe('permission_denied');
      expect(denied.body.downloadUrl).toBeUndefined();
      expect(JSON.stringify(denied.body)).not.toContain('/v1/files/');
      expect(await issued()).toBe(1);
      // ส่งออกตามตัวกรองของตัวเอง (ไม่ใช่ข้อมูลทั้งบริษัท) ยังใช้ได้ตามสิทธิ์
      const own = await c.post('/v1/exports').send({ resource: 'customers' }).expect(202);
      await drain();
      expect((await c.get(own.body.statusUrl).expect(200)).body.status).toBe('succeeded');
    } finally {
      await db.userRole.updateMany({
        where: { tenantId: tC, userId: ownerC },
        data: { roleId: roles.owner! },
      });
    }
    expect((await c.get(r.body.statusUrl).expect(200)).body.downloadUrl).toBeTruthy();
    expect(await issued()).toBe(2);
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
    expect(me.account.retentionDaysLeft).toBe(days);
    expect(me.account.dataExportOpen).toBe(true);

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
      // ส่งออกตามตัวกรองก็ปิดเหมือนกัน (ด่านเดียวกัน)
      expect(
        (await b.post('/v1/exports').send({ resource: 'customers' }).expect(403)).body.code,
      ).toBe('tenant_cancelled');
      expect((await b.get('/v1/me').expect(200)).body.account).toMatchObject({
        retentionDaysLeft: 0,
        dataExportOpen: false,
      });
    } finally {
      app.get(Clock).set(null);
    }
  }, 120_000);

  it('ดิสก์เต็ม/zip ล้ม → งาน failed (worker ไม่ล่ม, ไม่มีไฟล์ค้าง) · PDF หาย = ข้าม + README · เซลล์ยาวเกินตัด', async () => {
    const c = await as(tC, ownerC);
    const svc = app.get(TenantExportService);
    const orig = svc.openOutput;
    svc.openOutput = () =>
      new Writable({
        write(_chunk, _enc, cb) {
          cb(Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }));
        },
      });
    let r;
    try {
      r = await c.post('/v1/exports/tenant').expect(202);
      await drain();
    } finally {
      svc.openOutput = orig;
    }
    const st = (await c.get(r.body.statusUrl).expect(200)).body;
    expect(st).toMatchObject({ status: 'failed', error: { code: 'failed' } });
    expect(
      await db.notification.count({
        where: {
          tenantId: tC,
          recipientId: ownerC,
          templateCode: 'tenant_export.failed',
          channel: 'in_app',
        },
      }),
    ).toBe(1);
    expect(
      await db.storedDocument.count({
        where: { tenantId: tC, kind: 'EXPORT' },
      }),
    ).toBe(0);

    // PDF ที่ไฟล์หาย + ข้อความยาวเกิน Excel
    await db.storedDocument.create({
      data: {
        tenantId: tC,
        status: 'READY',
        kind: 'PDF',
        mimeType: 'application/pdf',
        sizeBytes: 10,
        fileKey: `${tC}/${'0'.repeat(64)}.pdf`,
        sha256: '0'.repeat(64),
        filename: 'INV-C-LOST.pdf',
        entityType: 'invoice',
        entityId: tC,
      },
    });
    await db.customer.create({
      data: { tenantId: tC, code: 'LONG', legalName: 'ก'.repeat(CELL_MAX + 5000) },
    });
    const r2 = await c.post('/v1/exports/tenant').expect(202);
    await drain();
    const ok = (await c.get(r2.body.statusUrl).expect(200)).body;
    expect(ok.status).toBe('succeeded');
    const zip = await JSZip.loadAsync(await download(ok.downloadUrl));
    const readme = await zip.file('README.txt')!.async('string');
    expect(readme).toContain('documents/invoice/INV-C-LOST.pdf');
    expect(Object.keys(zip.files)).not.toContain('documents/invoice/INV-C-LOST.pdf');
    const cus = await sheet(await zip.file('master/customer.xlsx')!.async('nodebuffer'));
    const name = cus[1]![cus[0]!.indexOf('legal_name')]!;
    expect(name.length).toBe(CELL_MAX + TRUNCATED_MARK.length);
    expect(name.endsWith(TRUNCATED_MARK)).toBe(true);
    expect(readme).toContain('(1 ช่อง)');
  }, 120_000);

  it('แทนเลขบัตร: เฉพาะเลข 13 หลักที่รู้จัก (คั่นได้) · พิกัด/วันที่/เบอร์/เลขนิติบุคคลอื่น/ตัวเลขยาวกว่าไม่ถูกแตะ · เร็วพอ', () => {
    const id = validTaxId(902);
    const other = validTaxId(903);
    const ids = new Set([id]);
    const keep = [
      '13.7563309,100.5017651',
      '2026-11-28T09:30:00+07:00',
      '081-234-5678',
      '+66 81 234 5678',
      other,
      `9${id}9`,
      'PO 45890',
    ];
    for (const k of keep)
      expect(redactKnownNationalIds(`x ${k} y`, ids)).toEqual({
        text: `x ${k} y`,
        hit: false,
      });
    for (const f of [
      id,
      `${id[0]}-${id.slice(1, 5)}-${id.slice(5, 10)}-${id.slice(10, 12)}-${id[12]}`,
      `${id.slice(0, 1)} ${id.slice(1, 5)} ${id.slice(5)}`,
    ])
      expect(redactKnownNationalIds(`{"remark":"บัตร ${f} ok"}`, ids)).toEqual({
        text: '{"remark":"บัตร *** ok"}',
        hit: true,
      });
    // ข้อความ 200 KB × เลขที่รู้จัก 5,000 เลข
    const many = new Set(Array.from({ length: 5000 }, (_, i) => validTaxId(10_000 + i)));
    many.add(id);
    const big =
      Array.from({ length: 4000 }, (_, i) => `แถว ${i} พิกัด 13.75${i},100.50 โทร 08${i}`).join(
        ' ',
      ) + ` ${id}`;
    const t0 = Date.now();
    const r = redactKnownNationalIds(big, many);
    expect(Date.now() - t0).toBeLessThan(500);
    expect(r.hit).toBe(true);
    expect(r.text.endsWith(' ***')).toBe(true);
  });

  it('zip ใหญ่เกินเพดาน (size_bytes int4 — 2 GB) → งานล้ม too_large ก่อนเขียนเข้าที่เก็บ + แจ้งเตือน', async () => {
    const c = await as(tC, ownerC);
    const svc = app.get(TenantExportService);
    svc.maxBytes = 10;
    let r;
    try {
      r = await c.post('/v1/exports/tenant').expect(202);
      await drain();
    } finally {
      svc.maxBytes = 2_147_483_647;
    }
    const st = (await c.get(r.body.statusUrl).expect(200)).body;
    expect(st).toMatchObject({ status: 'failed', error: { code: 'too_large' } });
    const n = await db.notification.findFirst({
      where: { tenantId: tC, templateCode: 'tenant_export.failed', channel: 'in_app' },
      orderBy: { createdAt: 'desc' },
    });
    expect(n?.body).toContain('2 GB');
  }, 120_000);

  it('purgeTenant ไม่มีโค้ดลบแถว (R-12 — จนกว่าทนายอนุมัติขอบเขต)', () => {
    const src = readFileSync(
      join(__dirname, '../src/modules/tenants/tenant-purge.service.ts'),
      'utf8',
    ).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    expect(src).not.toMatch(/\bDELETE\b|deleteMany|\.delete\(|TRUNCATE|\$executeRaw/i);
  });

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
