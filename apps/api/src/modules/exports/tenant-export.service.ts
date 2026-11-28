import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import type { Job } from '@prisma/client';
import archiver from 'archiver';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuditService } from '../../audit/audit.service';
import { Clock } from '../../common/clock';
import { assertHumanStepUp } from '../../auth/step-up';
import { encodeId } from '../../common/ids';
import { ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { DbService, type Tx } from '../../db/db.service';
import { JobQueue, type JobContext } from '../../jobs/job-queue.service';
import { defaultFileStore, putPathLocked } from '../../pdf/file-store';
import { NotificationService } from '../notifications/notification.service';
import { isOwner } from '../settings/settings.service';
import { EXPORT_RETENTION_DAYS, FINANCE_PDF_ENTITY_TYPES } from '../retention/retention-policy';
import { tenantStatusOut } from '../tenants/tenant-status';
import { ExportError, ExportsService, EXPORT_MIME, type ExportResult } from './exports.service';

export const TENANT_EXPORT_JOB_TYPE = 'export.tenant';
/** ค่า `resource` ของงานนี้ใน `GET /v1/exports/{id}` */
export const TENANT_EXPORT_RESOURCE = 'tenant';
/** แถวต่อรอบอ่าน (keyset ตาม id — transaction สั้นต่อรอบ ไม่ถือทั้งตารางในหน่วยความจำ) */
export const TENANT_EXPORT_BATCH = 2000;
/** PDF ต่อรอบอ่านรายการ */
const PDF_BATCH = 200;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type TenantExportGroup = 'master' | 'operations' | 'finance' | 'users';

/**
 * ชุดข้อมูลในไฟล์ส่งออกทั้งบริษัท (P1-ST3-T07 · docs/02 §4 "export ให้ลูกค้าก่อน" · docs/04 J) — 1 ตาราง = 1 ไฟล์ .xlsx
 * คอลัมน์ = ทุกคอลัมน์ของตาราง (ชื่อคอลัมน์ฐานข้อมูล) ยกเว้น `EXCLUDED_COLUMN` · id = uuid ภายใน (ใช้โยงตารางกันในไฟล์)
 * [DECISION — lead 28 พ.ย. 2569, ย้อนได้] เลือกตารางธุรกิจ (ข้อมูลหลัก/ปฏิบัติการ/เอกสารการเงิน/ผู้ใช้) · ไม่รวม log ระบบ
 * (audit log มีหน้าส่งออกของตัวเอง, จุด GPS ดิบ, คิว/แจ้งเตือน/token/ค่าเชื่อมต่อ) — เพิ่มตารางใหม่ที่นี่
 */
export const TENANT_EXPORT_DATASETS: readonly { table: string; group: TenantExportGroup }[] = [
  // ข้อมูลหลัก
  { table: 'company', group: 'master' },
  { table: 'branch', group: 'master' },
  { table: 'customer', group: 'master' },
  { table: 'customer_site', group: 'master' },
  { table: 'carrier', group: 'master' },
  { table: 'vehicle_type', group: 'master' },
  { table: 'vehicle', group: 'master' },
  { table: 'vehicle_document', group: 'master' },
  { table: 'vehicle_cost', group: 'master' },
  { table: 'vehicle_odometer_reading', group: 'master' },
  { table: 'driver', group: 'master' },
  { table: 'route', group: 'master' },
  { table: 'unit', group: 'master' },
  { table: 'product', group: 'master' },
  { table: 'product_alt_unit', group: 'master' },
  { table: 'service_item', group: 'master' },
  { table: 'rate_card', group: 'master' },
  { table: 'rate_card_accessorial', group: 'master' },
  { table: 'reason_code', group: 'master' },
  // งานขนส่ง
  { table: 'sales_order', group: 'operations' },
  { table: 'sales_order_stop', group: 'operations' },
  { table: 'sales_order_line', group: 'operations' },
  { table: 'sales_order_charge', group: 'operations' },
  { table: 'delivery_order', group: 'operations' },
  { table: 'delivery_order_line', group: 'operations' },
  { table: 'delivery_order_pod', group: 'operations' },
  { table: 'do_surcharge', group: 'operations' },
  { table: 'revenue_line', group: 'operations' },
  { table: 'trip', group: 'operations' },
  { table: 'trip_stop', group: 'operations' },
  { table: 'trip_cost', group: 'operations' },
  { table: 'stop_event', group: 'operations' },
  { table: 'subcon_offer', group: 'operations' },
  { table: 'schedule_entry', group: 'operations' },
  // เอกสารการเงิน
  { table: 'invoice', group: 'finance' },
  { table: 'invoice_line', group: 'finance' },
  { table: 'billing_note', group: 'finance' },
  { table: 'billing_note_invoice', group: 'finance' },
  { table: 'payment', group: 'finance' },
  { table: 'payment_allocation', group: 'finance' },
  { table: 'carrier_settlement', group: 'finance' },
  { table: 'settlement_line', group: 'finance' },
  // ผู้ใช้และบทบาท
  { table: 'app_user', group: 'users' },
  { table: 'role', group: 'users' },
  { table: 'user_role', group: 'users' },
];

/**
 * คอลัมน์ที่ไม่ใส่ในไฟล์ — tenant_id (ทั้งไฟล์เป็นบริษัทเดียว), ค่าที่เข้ารหัส (`*_enc` เลขบัตร/เลขบัญชี/PIN — ไฟล์มี 4 หลักท้าย),
 * hash/blind index, รหัสผ่าน/secret/token/TOTP · [DECISION — lead 28 พ.ย. 2569, ย้อนได้] เลขบัตรประชาชนเต็มของรถร่วม/คนขับ
 * ส่งออกได้จากหน้ารายการนั้น (ST9-T10 + audit `export.pii_included` — D-73) ไม่ใส่ในไฟล์รวม
 */
export const EXCLUDED_COLUMN = /^tenant_id$|_enc$|_hash$|secret|password|^token_version$|^totp_/;

interface TenantExportPayload {
  actorId: string;
  requestedAt: string;
}

export interface TenantExportResult extends ExportResult {
  datasets: { file: string; rows: number }[];
  documents: number;
}

/** วันเวลา Bangkok สำหรับชื่อไฟล์ เช่น 20261128-0930 */
function stamp(d: Date): string {
  const b = new Date(d.getTime() + 7 * 3600_000).toISOString();
  return `${b.slice(0, 10).replace(/-/g, '')}-${b.slice(11, 16).replace(':', '')}`;
}

/** ชื่อไฟล์ใน zip จาก filename ของเอกสาร — ตัดอักขระที่ใช้ในชื่อไฟล์ไม่ได้ + กันชื่อซ้ำ */
function entryName(seen: Set<string>, dir: string, filename: string | null, id: string): string {
  const base =
    (filename ?? '')
      .replace(/[/\\:*?"<>|\x00-\x1f]/g, '-')
      .trim()
      .slice(0, 120) || `${id}.pdf`;
  const withExt = /\.pdf$/i.test(base) ? base : `${base}.pdf`;
  let name = `${dir}/${withExt}`;
  for (let i = 2; seen.has(name); i++) name = `${dir}/${withExt.replace(/\.pdf$/i, '')}-${i}.pdf`;
  seen.add(name);
  return name;
}

/**
 * P1-ST3-T07 ส่งออกข้อมูลทั้งบริษัท (docs/02 §4 PDPA/ปิด tenant: "export ให้ลูกค้าก่อน" · docs/04 J ลบ tenant P1 ·
 * spec/01 ตาราง 1.6 "cancelled: ขอ export ถึง dataPurgeAt" · R-12)
 * - `POST /v1/exports/tenant` เฉพาะผู้ใช้บทบาท owner + ยืนยัน 2FA (D-67) — ทุกสถานะ tenant รวม suspended/cancelled
 *   (`/v1/exports/*` ยกเว้นจาก guard สถานะ) · cancelled ที่เลย `dataPurgeAt` แล้ว = 403 `tenant_cancelled`
 * - งานเบื้องหลัง: อ่านทีละรอบ (keyset ตาม id, transaction สั้น) เขียน .xlsx ต่อตาราง (streaming writer ลงไฟล์ชั่วคราว)
 *   + PDF ที่เก็บ ณ วันออกของเอกสารการเงิน → zip (stream ลงดิสก์) → เก็บเป็นเอกสาร kind EXPORT (ดาวน์โหลดได้ 7 วัน)
 * - ดาวน์โหลด: `GET /v1/exports/{jobId}` ชุดเดียวกับไฟล์ส่งออกอื่น (เฉพาะผู้สั่ง · ลิงก์ลายเซ็น 5 นาที) + หน้าเว็บ `/exports/{jobId}`
 */
@Injectable()
export class TenantExportService implements OnModuleInit {
  private readonly logger = new Logger('TenantExport');
  /** ขนาดรอบอ่าน (test ปรับได้) */
  batch = TENANT_EXPORT_BATCH;

  constructor(
    private readonly queue: JobQueue,
    private readonly db: DbService,
    private readonly exports: ExportsService,
    private readonly notifications: NotificationService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  onModuleInit() {
    this.queue.register(TENANT_EXPORT_JOB_TYPE, (ctx) => this.run(ctx), {
      outsideTransaction: true,
      timeoutMs: 60_000,
      onFinalFailure: ({ tx, job, error }) => this.notifyFailed(tx, job, error),
    });
    this.exports.registerFileJob(TENANT_EXPORT_JOB_TYPE, {
      describe: (job) => {
        const p = job.payload as unknown as TenantExportPayload | null;
        const done = job.status === 'SUCCEEDED';
        return {
          actorId: p?.actorId ?? null,
          resource: TENANT_EXPORT_RESOURCE,
          format: 'zip',
          filter: {},
          result: done ? ((job.result as unknown as TenantExportResult | null) ?? null) : null,
          // ผู้สั่งเห็นสถานะระหว่างรอ/ล้ม (หน้า /exports/{id} + รายการในหน้าตั้งค่า) — ไม่ใช่ 404 แบบงานที่ผลิตไฟล์เป็นผลพลอยได้
          visibleWhilePending: true,
        };
      },
    });
  }

  /** ตรวจสิทธิ์ผู้สั่ง: ผู้ใช้ (ไม่ใช่ API key) ที่มีบทบาท owner */
  private async assertOwner(): Promise<string> {
    const ctx = requestContext.require();
    const actorId = ctx.actorId ?? null;
    // ผู้ใช้ที่ login (token dev ของ test/dev ด้วย — production ปฏิเสธ token dev) · API key / เข้าใช้งานแทน = ไม่ใช่
    const human = ['user', 'dev'].includes(ctx.principalType ?? 'user');
    if (!human || !actorId || !UUID_RE.test(actorId) || !(await isOwner(this.db.tx, actorId)))
      throw new ProblemException('permission_denied', undefined, undefined, {
        module: 'export',
        action: 'tenant',
        required: ['owner'],
      });
    return actorId;
  }

  /** สั่งส่งออก — มีงานที่ยังไม่จบของผู้สั่งอยู่แล้ว = คืนงานเดิม (ไม่สร้างซ้ำ) */
  async create(): Promise<Job> {
    const ctx = requestContext.require();
    const actorId = await this.assertOwner();
    assertHumanStepUp();
    const tenantId = ctx.tenantId!;
    const t = await this.db.tx.tenant.findUnique({
      where: { id: tenantId },
      select: { status: true, dataPurgeAt: true },
    });
    if (t?.status === 'CANCELLED' && t.dataPurgeAt && t.dataPurgeAt <= this.clock.now())
      throw new ProblemException('tenant_cancelled', undefined, undefined, {
        tenantStatus: tenantStatusOut(t.status),
      });
    const open = await this.db.tx.job.findFirst({
      where: { type: TENANT_EXPORT_JOB_TYPE, status: { in: ['PENDING', 'RUNNING'] } },
      orderBy: { createdAt: 'desc' },
    });
    if (open && (open.payload as unknown as TenantExportPayload | null)?.actorId === actorId)
      return open;
    const payload: TenantExportPayload = { actorId, requestedAt: this.clock.now().toISOString() };
    const job = await this.queue.enqueue(this.db.tx, {
      tenantId,
      type: TENANT_EXPORT_JOB_TYPE,
      payload,
      maxAttempts: 1,
    });
    await this.audit.record({
      action: 'tenant.data_export_requested',
      entityType: 'job',
      entityId: job.id,
      after: { tenantStatus: t ? tenantStatusOut(t.status) : null },
    });
    return job;
  }

  /** งานส่งออกทั้งบริษัทของผู้เรียก (ล่าสุดก่อน) */
  async list(limit = 10): Promise<Job[]> {
    const actorId = await this.assertOwner();
    const jobs = await this.db.tx.job.findMany({
      where: { type: TENANT_EXPORT_JOB_TYPE, payload: { path: ['actorId'], equals: actorId } },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    return jobs;
  }

  /** handler ของ job — ไม่อยู่ใน transaction เดียว (เปิด transaction สั้นต่อรอบอ่านด้วย `ctx.withTx`) */
  async run(ctx: JobContext): Promise<TenantExportResult> {
    const p = ctx.job.payload as unknown as TenantExportPayload;
    const tenantId = ctx.tenantId;
    // ผู้สั่งยังเป็น owner ที่ใช้งานอยู่ (ถูกถอดบทบาท/ระงับระหว่างรอ = ไม่สร้างไฟล์)
    const ok = await ctx.withTx(async (tx) => {
      if (!p?.actorId || !UUID_RE.test(p.actorId)) return false;
      const u = await tx.appUser.findFirst({
        where: { id: p.actorId, status: 'ACTIVE', deletedAt: null },
        select: { id: true },
      });
      return !!u && (await isOwner(tx, p.actorId));
    });
    if (!ok) throw new ExportError('permission_denied');

    const dir = await mkdtemp(join(tmpdir(), 'tms-tenant-export-'));
    try {
      const zipPath = join(dir, 'export.zip');
      const out = createWriteStream(zipPath);
      const closed = new Promise<void>((res, rej) => {
        out.on('close', res);
        out.on('error', rej);
      });
      const zip = archiver('zip', { zlib: { level: 6 } });
      let failed: unknown = null;
      zip.on('error', (e: unknown) => (failed = e));
      zip.on('warning', (e: unknown) => this.logger.warn(`zip warning: ${String(e)}`));
      // backpressure: รอให้ zip เขียน entry ที่ส่งเข้าไปแล้วก่อนอ่านชิ้นถัดไป (ไม่กองไฟล์ไว้ในคิวของ archiver)
      let queued = 0;
      let written = 0;
      let wake: (() => void) | null = null;
      zip.on('entry', () => {
        written++;
        wake?.();
      });
      const drain = async () => {
        while (written < queued) {
          if (failed) throw failed;
          await new Promise<void>((r) => (wake = r));
          wake = null;
        }
        if (failed) throw failed;
      };
      zip.pipe(out);

      const total = TENANT_EXPORT_DATASETS.length + 1;
      let step = 0;
      let rows = 0;
      const datasets: TenantExportResult['datasets'] = [];
      for (const ds of TENANT_EXPORT_DATASETS) {
        const file = `${ds.group}/${ds.table}.xlsx`;
        const local = join(dir, `${ds.table}.xlsx`);
        const n = await this.writeTable(ctx, ds.table, local, async () => {
          await ctx.progress(((step + 0.5) / total) * 95);
        });
        rows += n;
        datasets.push({ file, rows: n });
        zip.file(local, { name: file });
        queued++;
        await drain();
        step++;
        await ctx.progress((step / total) * 95);
      }

      // PDF ที่เก็บ ณ วันออกของเอกสารการเงิน (ใบแจ้งหนี้/ใบกำกับ ใบวางบิล ใบสำคัญจ่ายรถร่วม — ST9-T15) ทีละไฟล์
      const files = defaultFileStore();
      const seen = new Set<string>();
      let documents = 0;
      let after: string | null = null;
      for (;;) {
        const cursor: string | null = after;
        const batch: {
          id: string;
          fileKey: string | null;
          filename: string | null;
          entityType: string | null;
        }[] = await ctx.withTx((tx) =>
          tx.storedDocument.findMany({
            where: {
              kind: 'PDF',
              status: 'READY',
              entityType: { in: [...FINANCE_PDF_ENTITY_TYPES] },
              fileKey: { not: null },
              ...(cursor ? { id: { gt: cursor } } : {}),
            },
            orderBy: { id: 'asc' },
            take: PDF_BATCH,
            select: { id: true, fileKey: true, filename: true, entityType: true },
          }),
        );
        if (!batch.length) break;
        for (const d of batch) {
          const data = await files.get(d.fileKey!);
          zip.append(data, {
            name: entryName(seen, `documents/${d.entityType}`, d.filename, d.id),
          });
          queued++;
          await drain();
          documents++;
        }
        after = batch[batch.length - 1]!.id;
        await ctx.progress(95);
        if (batch.length < PDF_BATCH) break;
      }

      const now = this.clock.now();
      zip.append(readme(now, datasets, documents), { name: 'README.txt' });
      queued++;
      await zip.finalize();
      await closed;
      if (failed) throw failed;

      const fileName = `company-export-${stamp(now)}.zip`;
      const bytes = (await stat(zipPath)).size;
      return await ctx.withTx(async (tx) => {
        const f = await putPathLocked(tx, tenantId, zipPath, 'zip');
        const doc = await tx.storedDocument.create({
          data: {
            tenantId,
            status: 'READY',
            kind: 'EXPORT',
            mimeType: EXPORT_MIME.zip,
            sizeBytes: f.size,
            fileKey: f.key,
            sha256: f.sha256,
            filename: fileName,
            entityType: 'job',
            entityId: ctx.job.id,
            createdBy: p.actorId,
          },
        });
        const jobRef = encodeId('job', ctx.job.id);
        await requestContext.run(
          {
            requestId: `export:${jobRef}`,
            locale: 'th',
            tenantId,
            actorId: p.actorId,
            principalType: 'user',
            tx,
          },
          () =>
            this.audit.record({
              action: 'tenant.data_export_ready',
              entityType: 'job',
              entityId: ctx.job.id,
              after: { rows, documents, bytes, document: encodeId('document', doc.id) },
            }),
        );
        await this.notifications.notify(tx, {
          tenantId,
          to: { userIds: [p.actorId] },
          template: 'export.ready',
          vars: { label: 'ข้อมูลทั้งบริษัท', rows, days: EXPORT_RETENTION_DAYS },
          link: `/exports/${jobRef}`,
          entity: { type: 'job', id: jobRef },
        });
        return {
          documentId: encodeId('document', doc.id),
          rows,
          fileName,
          bytes: f.size,
          datasets,
          documents,
        };
      });
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** คอลัมน์ของตาราง (ลำดับตามฐานข้อมูล) ที่ใส่ในไฟล์ */
  private async columns(tx: Tx, table: string): Promise<string[]> {
    const rows = await tx.$queryRaw<{ c: string }[]>`
      SELECT column_name::text AS c FROM information_schema.columns
       WHERE table_schema = current_schema() AND table_name = ${table}
       ORDER BY ordinal_position`;
    const cols = rows.map((r) => r.c).filter((c) => !EXCLUDED_COLUMN.test(c));
    if (!cols.includes('id')) throw new Error(`tenant export: ${table} has no id column`);
    return cols;
  }

  /** อ่านทั้งตารางของ tenant ทีละรอบ (keyset ตาม id) เขียนเป็น .xlsx แบบ stream ลงไฟล์ — คืนจำนวนแถว */
  private async writeTable(
    ctx: JobContext,
    table: string,
    path: string,
    tick: () => Promise<void>,
  ): Promise<number> {
    if (!/^[a-z_]+$/.test(table)) throw new Error(`bad table ${table}`);
    const cols = await ctx.withTx((tx) => this.columns(tx, table));
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.stream.xlsx.WorkbookWriter({
      filename: path,
      useSharedStrings: false,
      useStyles: true,
    });
    const ws = wb.addWorksheet(table.slice(0, 31));
    ws.columns = cols.map(() => ({ width: 20 }));
    const head = ws.addRow(cols);
    head.font = { bold: true };
    head.commit();
    // ค่าทุกช่องเป็นข้อความจากฐานข้อมูล (::text) — เงิน numeric ได้ค่าตรงตัว ไม่ผ่าน float · เวลาเป็น timestamptz พร้อม offset
    const select = cols.map((c) => `"${c}"::text AS "${c}"`).join(', ');
    let after: string | null = null;
    let n = 0;
    for (;;) {
      const cursor: string | null = after;
      const batch: Record<string, string | null>[] = await ctx.withTx((tx) =>
        cursor
          ? tx.$queryRawUnsafe(
              `SELECT ${select} FROM "${table}" WHERE tenant_id = $1::uuid AND id > $2::uuid ORDER BY id LIMIT ${this.batch}`,
              ctx.tenantId,
              cursor,
            )
          : tx.$queryRawUnsafe(
              `SELECT ${select} FROM "${table}" WHERE tenant_id = $1::uuid ORDER BY id LIMIT ${this.batch}`,
              ctx.tenantId,
            ),
      );
      for (const r of batch) ws.addRow(cols.map((c) => r[c] ?? null)).commit();
      n += batch.length;
      if (batch.length < this.batch) break;
      after = batch[batch.length - 1]!.id!;
      await tick();
    }
    ws.commit();
    await wb.commit();
    return n;
  }

  private async notifyFailed(tx: Tx, job: Job, error: unknown): Promise<void> {
    const p = job.payload as unknown as TenantExportPayload | null;
    if (!p?.actorId || !UUID_RE.test(p.actorId)) return;
    const m = /ExportError: ([a-z_]+)/.exec(String(error));
    await this.notifications.notify(tx, {
      tenantId: job.tenantId,
      to: { userIds: [p.actorId] },
      template: 'export.failed',
      vars: { label: 'ข้อมูลทั้งบริษัท', reason: m?.[1] ?? 'failed', max: 0 },
      entity: { type: 'job', id: encodeId('job', job.id) },
    });
  }
}

/** README.txt ในไฟล์ zip — รายการไฟล์ + จำนวนแถว (ภาษาไทย) */
function readme(now: Date, datasets: TenantExportResult['datasets'], documents: number): string {
  const lines = [
    'ข้อมูลทั้งบริษัทจาก TMS',
    `สร้างเมื่อ ${now.toISOString()}`,
    '',
    'master/      ข้อมูลหลัก (ลูกค้า สถานที่ รถร่วม รถ คนขับ เส้นทาง สินค้า รายการบริการ ราคา เหตุผล)',
    'operations/  งานขนส่ง (ใบสั่งขนส่ง SO, DO, POD, เที่ยว, จุดจอด, เหตุการณ์หน้างาน, การจ้างรถร่วม)',
    'finance/     เอกสารการเงิน (ใบแจ้งหนี้/ใบกำกับ, ใบวางบิล, รับชำระ, ใบสำคัญจ่ายรถร่วม)',
    'users/       ผู้ใช้และบทบาท',
    'documents/   PDF ของเอกสารที่ออกเลขแล้ว (ฉบับที่เก็บ ณ วันออก)',
    '',
    'แต่ละไฟล์ .xlsx = 1 ตาราง · แถวแรกเป็นชื่อคอลัมน์ · id เป็นรหัสภายในใช้โยงตารางกัน',
    'ไม่รวมค่าที่เข้ารหัส (เลขบัตรประชาชน/เลขบัญชีเต็ม — มี 4 หลักท้าย), รหัสผ่าน และ token',
    '',
    ...datasets.map((d) => `${d.file}\t${d.rows} แถว`),
    `documents/\t${documents} ไฟล์`,
    '',
  ];
  return lines.join('\r\n');
}
