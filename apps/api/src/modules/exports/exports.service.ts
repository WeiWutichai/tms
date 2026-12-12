import { Injectable, OnModuleInit } from '@nestjs/common';
import type { Job, StoredDocument } from '@prisma/client';
import { scopeAllows } from '@tms/domain';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PassThrough } from 'node:stream';
import { AuditService } from '../../audit/audit.service';
import { encodeId, tryDecodeId } from '../../common/ids';
import { redactPrices } from '../../common/price-fields';
import { ProblemException, type FieldError } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { Clock } from '../../common/clock';
import { assertExportWindow } from '../tenants/export-window';
import { DbService, type Tx } from '../../db/db.service';
import { JobQueue, type JobContext } from '../../jobs/job-queue.service';
import { putFileLocked } from '../documents/documents.controller';
import { PdfRenderer } from '../../pdf/pdf-renderer';
import { exportTableDocument } from './export-pdf';
import { csvCell, type ExportColumn } from '../master/export';
import { EntitlementService } from '../entitlements/entitlement.service';
import { NotificationService } from '../notifications/notification.service';
import { isOwner } from '../settings/settings.service';
import { EXPORT_RETENTION_DAYS } from '../retention/retention-policy';
import { ExportRegistry, type ExportSpec } from './export-spec';

export const EXPORT_JOB_TYPE = 'export.file';
/** [DECISION ST9-T10] เพดานต่อไฟล์ส่งออกแบบ job (เกิน = ไม่สร้างไฟล์ แจ้งให้กรองให้แคบลง) */
export const EXPORT_JOB_MAX_ROWS = 100_000;
/** [DECISION ST9-T10] ไฟล์ส่งออกดาวน์โหลดได้ 7 วันหลังสร้างเสร็จ (retention job ST9-T14 ลบไฟล์ตามค่านี้) */
export { EXPORT_RETENTION_DAYS };
/** อ่านทีละหน้า (keyset ต่อจาก id ของแถวสุดท้าย) */
export const EXPORT_BATCH = 1000;
/** transaction ของ job ส่งออก (100,000 แถว) — น้อยกว่า lease 5 นาทีของคิว */
const JOB_TIMEOUT_MS = 4 * 60_000;
/** ตัวกรองที่เกี่ยวกับการแบ่งหน้า — ไม่มีผลกับไฟล์ (ไฟล์มีทุกแถวตามตัวกรอง เรียงตามลำดับของการส่งออก) */
const PAGING_KEYS = ['limit', 'cursor', 'sort', 'fields', 'updatedAfter'] as const;

export const EXPORT_MIME = {
  csv: 'text/csv',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
  /** P1-ST3-T07 ส่งออกข้อมูลทั้งบริษัท (zip ของ .xlsx ต่อตาราง + PDF เอกสาร) — ไม่รับใน `POST /exports` */
  zip: 'application/zip',
} as const;
/** [DECISION ST9-T05] เพดานแถวของไฟล์ PDF (ตาราง A4 — รายงานสรุปเท่านั้น) · เกิน = `too_many_rows` ให้ใช้ Excel */
export const EXPORT_PDF_MAX_ROWS = 2_000;
export type ExportFormat = keyof typeof EXPORT_MIME;

/** ข้อผิดพลาดที่ผู้ใช้แก้ได้ — `String(err)` = `ExportError: <code>` (เก็บใน job.error แล้วแปลงกลับเป็น code) */
export class ExportError extends Error {
  constructor(
    readonly code: 'too_many_rows' | 'permission_denied' | 'unknown_resource' | 'too_large',
  ) {
    super(code);
    this.name = 'ExportError';
  }
}

interface ExportPayload {
  resource: string;
  format: ExportFormat;
  filter: Record<string, string>;
  actorId: string | null;
  scopes: string[];
  principalType?: string;
  actAs?: string;
}

/**
 * งานชนิดอื่น (ไม่ใช่ `export.file`) ที่ผลิตไฟล์ส่งออกเป็นผลพลอยได้ (ST5-T12b ไฟล์สรุปรอบวางบิล) — ลงทะเบียนเพื่อให้ดาวน์โหลดผ่าน
 * `GET /v1/exports/{jobId}` ชุดเดียวกัน (เฉพาะผู้สั่ง · ลิงก์ลายเซ็น 5 นาที · ไฟล์ 7 วัน · หน้าเว็บ `/exports/{jobId}` เดิม)
 * `describe` คืน null = งานนี้ไม่ผลิตไฟล์ (404) · `result` null = งานยังไม่จบ (ไฟล์อ่านจากเอกสาร kind EXPORT ของงานแทน — review L3:
 * แจ้งเตือนถูกเขียนก่อนงานปิดสถานะ ผู้สั่งกดลิงก์ระหว่างนั้นได้ `running` ไม่ใช่ 404)
 */
export interface FileJobAdapter {
  describe(job: Job): {
    actorId: string | null;
    resource: string;
    format: ExportFormat;
    filter: Record<string, string>;
    result: ExportResult | null;
    /** P1-ST3-T07 ผู้สั่งเห็นสถานะ pending/running/failed ก่อนมีไฟล์ (ไม่ใช่ 404) */
    visibleWhilePending?: boolean;
    /** P1-ST3-T07 ทีม Innovera ที่เข้าใช้งานแทนเห็นไม่ได้ (404) — ไฟล์ทั้งบริษัท */
    hiddenFromImpersonation?: boolean;
    /**
     * review 12 ธ.ค. M5: เห็นงาน/ได้ลิงก์ดาวน์โหลดเฉพาะเมื่อผู้เรียก **ยังเป็น** owner ณ ตอนขอ (ไม่ใช่แค่ตอนสั่ง) —
     * ถูกถอดบทบาทหลังสั่งแล้ว = 403 `permission_denied` (ไฟล์ทั้งบริษัท)
     */
    ownerOnly?: boolean;
  } | null;
}

export interface ExportResult {
  documentId: string;
  rows: number;
  fileName: string;
  bytes: number;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const anyScope = (scopes: readonly string[], need: string | string[]) =>
  (Array.isArray(need) ? need : [need]).some((s) => scopeAllows(scopes, s));

/** วันเวลา Bangkok สำหรับชื่อไฟล์ เช่น 20261118-0930 */
function stamp(d = new Date()): string {
  const b = new Date(d.getTime() + 7 * 3600_000).toISOString();
  return `${b.slice(0, 10).replace(/-/g, '')}-${b.slice(11, 16).replace(':', '')}`;
}

/** ชื่อไฟล์จาก spec: ตัดอักขระที่ใช้ในชื่อไฟล์ไม่ได้ (/ \\ : * ? " < > | และอักขระควบคุม) · ว่าง = ใช้ชื่อมาตรฐาน */
function safeName(name: string | undefined): string | null {
  const s = (name ?? '')
    .replace(/[/\\:*?"<>|\x00-\x1f]/g, '-')
    .trim()
    .slice(0, 120);
  return s || null;
}

/** ตัวเขียนไฟล์ทีละชุด — xlsx ใช้ streaming writer (ไม่ถือทั้ง workbook ในหน่วยความจำ) */
interface FileWriter<R> {
  add(rows: R[]): void;
  finish(): Promise<Buffer>;
}

function csvWriter<R>(columns: ExportColumn<R>[]): FileWriter<R> {
  const parts: Buffer[] = [
    Buffer.from('﻿' + columns.map((c) => csvCell(c.header)).join(',') + '\r\n', 'utf8'),
  ];
  return {
    add(rows) {
      const lines = rows.map((r) => columns.map((c) => csvCell(c.value(r))).join(','));
      if (lines.length) parts.push(Buffer.from(lines.join('\r\n') + '\r\n', 'utf8'));
    },
    finish: async () => Buffer.concat(parts),
  };
}

async function xlsxWriter<R>(columns: ExportColumn<R>[], sheet: string): Promise<FileWriter<R>> {
  const ExcelJS = (await import('exceljs')).default;
  const out = new PassThrough();
  const chunks: Buffer[] = [];
  out.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<void>((ok, fail) => {
    out.on('end', ok);
    out.on('error', fail);
  });
  const wb = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: out, useSharedStrings: false });
  const ws = wb.addWorksheet(sheet.slice(0, 31));
  ws.columns = columns.map(() => ({ width: 20 }));
  const head = ws.addRow(columns.map((c) => c.header));
  head.font = { bold: true };
  head.commit();
  return {
    add(rows) {
      // .xlsx เก็บค่าเป็นเซลล์ชนิดข้อความ/ตัวเลข (ไม่ถูกตีความเป็นสูตร) — เหมือน sendExport ของข้อมูลหลัก
      for (const r of rows) ws.addRow(columns.map((c) => c.value(r) ?? null)).commit();
    },
    async finish() {
      ws.commit();
      await wb.commit();
      await done;
      return Buffer.concat(chunks);
    },
  };
}

/** PDF (ST9-T05) — เก็บแถวในหน่วยความจำ (≤ EXPORT_PDF_MAX_ROWS) แล้ว render ครั้งเดียวด้วยแม่แบบ `exportTableDocument` */
function pdfWriter<R>(
  columns: ExportColumn<R>[],
  pdf: PdfRenderer,
  head: { title: string; subtitle?: string },
): FileWriter<R> {
  const rows: R[] = [];
  return {
    add(batch) {
      if (rows.length + batch.length > EXPORT_PDF_MAX_ROWS) throw new ExportError('too_many_rows');
      rows.push(...batch);
    },
    finish: () => pdf.pdf(exportTableDocument(columns, rows, { ...head, printedAt: new Date() })),
  };
}

/**
 * ส่งออกตามตัวกรองของหน้ารายการเป็นงานเบื้องหลัง (ST9-T10; docs/04 I, docs/01 §5.1 Bulk/async)
 * - `POST /v1/exports` ตรวจตัวกรองด้วย class ตัวกรองของรายการ + ลองอ่าน 1 แถว (ตัวกรองผิดตอบ 422 ทันที) → 202 + job
 * - job อ่านผ่าน service ของรายการ (where-builder/RLS/DTO เดียวกัน) ภายใต้ context ของผู้สั่ง (scope ปัจจุบัน ∩ ตอนสั่ง)
 *   เขียนไฟล์ .xlsx/.csv (UTF-8 BOM) เก็บเป็นเอกสาร kind EXPORT → แจ้งเตือนผู้สั่ง (in-app + อีเมล) พร้อมลิงก์ `/exports/{jobId}`
 * - ดาวน์โหลด: `GET /v1/exports/{id}` (เฉพาะผู้สั่ง) คืน URL ลายเซ็นอายุ 5 นาที · ไฟล์ใช้ได้ 7 วัน
 */
@Injectable()
export class ExportsService implements OnModuleInit {
  /** เพดานแถวต่อไฟล์ (test ปรับให้เล็กลงได้) */
  maxRows = EXPORT_JOB_MAX_ROWS;

  constructor(
    private readonly registry: ExportRegistry,
    private readonly queue: JobQueue,
    private readonly db: DbService,
    private readonly notifications: NotificationService,
    private readonly audit: AuditService,
    private readonly pdf: PdfRenderer,
    private readonly entitlements: EntitlementService,
    private readonly clock: Clock,
  ) {}

  onModuleInit() {
    this.queue.register(EXPORT_JOB_TYPE, (ctx) => this.run(ctx), {
      timeoutMs: JOB_TIMEOUT_MS,
      onFinalFailure: ({ tx, job, error }) => this.notifyFailed(tx, job, error),
    });
  }

  private readonly fileJobs = new Map<string, FileJobAdapter>();

  /** ลงทะเบียนชนิดงานที่ผลิตไฟล์ส่งออกเอง (ดู `FileJobAdapter`) */
  registerFileJob(type: string, adapter: FileJobAdapter): void {
    if (type === EXPORT_JOB_TYPE || this.fileJobs.has(type))
      throw new Error(`file job '${type}' already registered`);
    this.fileJobs.set(type, adapter);
  }

  /**
   * เขียนไฟล์ .xlsx จากแถวในหน่วยความจำ แล้วเก็บเป็นเอกสาร kind EXPORT ของงาน `jobId` + แจ้งผู้สั่ง (`export.ready` ลิงก์ `/exports/{jobId}`)
   * — ตัวเขียน/ที่เก็บ/อายุไฟล์/แจ้งเตือนชุดเดียวกับ `export.file` · ผู้เรียกตัดคอลัมน์ราคาตามสิทธิ์ของผู้สั่งแล้ว (`dropUnpricedColumns`)
   * และแถวผ่าน `redactPrices` ที่นี่อีกชั้น (field ที่ลงทะเบียน `@PriceField`)
   */
  async storeJobFile<R extends object>(
    tx: Tx,
    o: {
      tenantId: string;
      jobId: string;
      actorId: string | null;
      scopes: readonly string[];
      principalType?: string;
      columns: ExportColumn<R>[];
      rows: R[];
      sheet: string;
      fileName: string;
      label: string;
    },
  ): Promise<ExportResult> {
    const w = await xlsxWriter(o.columns, o.sheet);
    w.add(redactPrices(o.rows, o.scopes, o.principalType ?? 'user') as R[]);
    const data = await w.finish();
    const f = await putFileLocked(tx, o.tenantId, data, 'xlsx');
    const fileName = `${safeName(o.fileName) ?? `export-${stamp()}`}.xlsx`;
    const doc = await tx.storedDocument.create({
      data: {
        tenantId: o.tenantId,
        status: 'READY',
        kind: 'EXPORT',
        mimeType: EXPORT_MIME.xlsx,
        sizeBytes: f.size,
        fileKey: f.key,
        sha256: f.sha256,
        filename: fileName,
        entityType: 'job',
        entityId: o.jobId,
        createdBy: o.actorId,
      },
    });
    const jobRef = encodeId('job', o.jobId);
    if (o.actorId && UUID_RE.test(o.actorId))
      await this.notifications.notify(tx, {
        tenantId: o.tenantId,
        to: { userIds: [o.actorId] },
        template: 'export.ready',
        vars: { label: o.label, rows: o.rows.length, days: EXPORT_RETENTION_DAYS },
        link: `/exports/${jobRef}`,
        entity: { type: 'job', id: jobRef },
      });
    return {
      documentId: encodeId('document', doc.id),
      rows: o.rows.length,
      fileName,
      bytes: f.size,
    };
  }

  spec(resource: string): ExportSpec {
    const spec = this.registry.get(resource);
    if (!spec)
      throw new ProblemException('validation_failed', undefined, [
        { field: 'resource', code: 'isIn', message: `unknown resource ${resource}` },
      ]);
    return spec;
  }

  /** ตัวกรองจากผู้ใช้ → instance ของ class ตัวกรองรายการ (กติกาเดียวกับ ValidationPipe: field แปลก = 422) */
  async parseFilter(spec: ExportSpec, filter: Record<string, string>): Promise<object> {
    const plain: Record<string, string> = {};
    for (const [k, v] of Object.entries(filter ?? {})) {
      if ((PAGING_KEYS as readonly string[]).includes(k)) continue;
      if (typeof v !== 'string')
        throw new ProblemException('validation_failed', undefined, [
          { field: `filter.${k}`, code: 'isString', message: `filter.${k} must be a string` },
        ]);
      if (v !== '') plain[k] = v;
    }
    const q = plainToInstance(spec.query, plain, { enableImplicitConversion: false }) as object;
    const errors = await validate(q, { whitelist: true, forbidNonWhitelisted: true });
    if (errors.length) {
      const fields: FieldError[] = errors.flatMap((e) =>
        Object.entries(e.constraints ?? {}).map(([code, message]) => ({
          field: `filter.${e.property}`,
          code,
          message,
        })),
      );
      throw new ProblemException('validation_failed', undefined, fields);
    }
    return q;
  }

  async create(input: {
    resource: string;
    format: ExportFormat;
    filter: Record<string, string>;
  }): Promise<Job> {
    const ctx = requestContext.require();
    await assertExportWindow(this.db.tx, ctx.tenantId!, this.clock.now());
    const spec = this.spec(input.resource);
    const scopes = ctx.scopes ?? [];
    if (!anyScope(scopes, spec.scope)) {
      const need = Array.isArray(spec.scope) ? spec.scope : [spec.scope];
      const [module, action] = need[0]!.split(':');
      throw new ProblemException('permission_denied', undefined, undefined, {
        module,
        action,
        required: need,
      });
    }
    if (spec.feature && !(await this.entitlements.enabled(ctx.tenantId!, spec.feature)))
      throw new ProblemException('feature_not_in_plan', undefined, undefined, {
        featureKey: spec.feature,
      });
    if (input.format === 'pdf' && !spec.pdf)
      throw new ProblemException('validation_failed', undefined, [
        { field: 'format', code: 'isIn', message: `pdf is not available for ${spec.resource}` },
      ]);
    const q = await this.parseFilter(spec, input.filter);
    // ลองอ่าน 1 แถว: ค่าตัวกรองที่ where-builder ปฏิเสธ (เช่น วันที่ผิด) ตอบ 422 ตอนสั่ง ไม่ใช่ตอน job ล้ม
    await spec.fetch(q, { after: null, take: 1 });
    const filter = Object.fromEntries(
      Object.entries(q as Record<string, unknown>).filter(([, v]) => typeof v === 'string'),
    ) as Record<string, string>;
    const payload: ExportPayload = {
      resource: spec.resource,
      format: input.format,
      filter,
      actorId: ctx.actorId ?? null,
      scopes,
      ...(ctx.principalType ? { principalType: ctx.principalType } : {}),
      ...(ctx.actAs ? { actAs: ctx.actAs } : {}),
    };
    const job = await this.queue.enqueue(this.db.tx, {
      tenantId: ctx.tenantId!,
      type: EXPORT_JOB_TYPE,
      payload,
      // ล้มแล้วไม่ลองซ้ำ (เกินเพดาน/ไม่มีสิทธิ์ ลองใหม่ก็ไม่ผ่าน) — ผู้ใช้กดส่งออกใหม่ได้
      maxAttempts: 1,
    });
    await this.audit.record({
      action: 'export.requested',
      entityType: 'job',
      entityId: job.id,
      after: { resource: spec.resource, format: input.format, filter },
    });
    return job;
  }

  /**
   * scope ที่ใช้ตอนรัน = ตอนสั่ง ∩ สิทธิ์ปัจจุบันของผู้ใช้ (ถูกถอดสิทธิ์/ระงับระหว่างรอ = ไม่ได้สิทธิ์นั้นแล้ว)
   * principal ที่ไม่ใช่ผู้ใช้ (token dev / API client) ใช้ scope ตอนสั่ง — แบบเดียวกับงานนำเข้า (ST2-T23)
   */
  private async effectiveScopes(tx: Tx, p: ExportPayload): Promise<string[]> {
    let scopes = Array.isArray(p.scopes) ? p.scopes.filter((s) => typeof s === 'string') : [];
    if ((p.principalType ?? 'user') === 'user' || p.principalType === 'imp') {
      if (!p.actorId || !UUID_RE.test(p.actorId)) return [];
      const user = await tx.appUser.findFirst({
        where: { id: p.actorId, deletedAt: null, status: 'ACTIVE' },
        select: { id: true },
      });
      const links = user ? await tx.userRole.findMany({ where: { userId: p.actorId } }) : [];
      const roles = links.length
        ? await tx.role.findMany({ where: { id: { in: links.map((l) => l.roleId) } } })
        : [];
      const current = roles.flatMap((r) => r.permissions);
      scopes = scopes.filter((x) => scopeAllows(current, x));
    }
    return scopes;
  }

  /** handler ของ job — อ่านผ่าน service ของรายการภายใต้ context ของผู้สั่ง แล้วเก็บไฟล์ + แจ้งเตือน */
  async run(ctx: JobContext): Promise<ExportResult> {
    const p = ctx.job.payload as unknown as ExportPayload;
    const spec = this.registry.get(p.resource);
    if (!spec) throw new ExportError('unknown_resource');
    const scopes = await this.effectiveScopes(ctx.tx, p);
    if (!scopeAllows(scopes, 'export:run') || !anyScope(scopes, spec.scope))
      throw new ExportError('permission_denied');
    // แพ็กเกจถูกลดระหว่างรอคิว → ไม่สร้างไฟล์ (ตรวจซ้ำกับตอนสั่ง)
    if (spec.feature && !(await this.entitlements.enabled(ctx.tenantId, spec.feature)))
      throw new ExportError('permission_denied');
    const jobRef = encodeId('job', ctx.job.id);
    return requestContext.run(
      {
        requestId: `export:${jobRef}`,
        locale: 'th',
        tenantId: ctx.tenantId,
        ...(p.actorId ? { actorId: p.actorId } : {}),
        scopes,
        principalType: p.principalType ?? 'user',
        ...(p.actAs ? { actAs: p.actAs } : {}),
        tx: ctx.tx,
      },
      async () => {
        const q = await this.parseFilter(spec, p.filter);
        const columns = spec.columns(scopes, q);
        const format: ExportFormat =
          p.format === 'csv' ? 'csv' : p.format === 'pdf' && spec.pdf ? 'pdf' : 'xlsx';
        const w =
          format === 'csv'
            ? csvWriter(columns)
            : format === 'pdf'
              ? pdfWriter(columns, this.pdf, {
                  title: spec.pdf!.title(q),
                  ...(spec.pdf!.subtitle ? { subtitle: spec.pdf!.subtitle(q) } : {}),
                })
              : await xlsxWriter(columns, spec.fileBase);
        let after: string | null = null;
        let rows = 0;
        let pii = 0;
        if (spec.single) {
          // รายงานสรุป: อ่านครั้งเดียวทั้งชุด (ST9-T05)
          const batch = await spec.fetch(q, { after: null, take: this.maxRows + 1 });
          // จำนวนแถวข้อมูล — ไม่นับแถวสรุป "รวม" (id `total`) ที่ spec ต่อท้าย
          rows = batch.filter((r) => r.id !== 'total').length;
          if (rows > this.maxRows) throw new ExportError('too_many_rows');
          if (spec.pii) pii += spec.pii.count(batch);
          w.add(redactPrices(batch, scopes, p.principalType ?? 'user') as typeof batch);
        }
        for (; !spec.single;) {
          const batch = await spec.fetch(q, { after, take: EXPORT_BATCH });
          if (!batch.length) break;
          rows += batch.length;
          if (rows > this.maxRows) throw new ExportError('too_many_rows');
          if (spec.pii) pii += spec.pii.count(batch);
          // ชั้นที่สอง: ตัด field ราคาที่ผู้สั่งไม่มีสิทธิ์ (กติกาเดียวกับ response JSON — price-fields.ts ข้อ 3)
          w.add(redactPrices(batch, scopes, p.principalType ?? 'user') as typeof batch);
          after = tryDecodeId(spec.idKind, batch[batch.length - 1]!.id);
          if (!after) throw new Error(`export ${spec.resource}: cannot decode row id`);
          if (batch.length < EXPORT_BATCH) break;
          await ctx.progress(Math.min(95, (rows / this.maxRows) * 100));
        }
        const data = await w.finish();
        const f = await putFileLocked(ctx.tx, ctx.tenantId, data, format);
        const fileName = `${safeName(spec.fileName?.(q)) ?? `${spec.fileBase}-${stamp()}`}.${format}`;
        const doc = await ctx.tx.storedDocument.create({
          data: {
            tenantId: ctx.tenantId,
            status: 'READY',
            kind: 'EXPORT',
            mimeType: EXPORT_MIME[format],
            sizeBytes: f.size,
            fileKey: f.key,
            sha256: f.sha256,
            filename: fileName,
            entityType: 'job',
            entityId: ctx.job.id,
            createdBy: p.actorId,
          },
        });
        // D-73: ไฟล์มีข้อมูลส่วนบุคคลเต็ม (เลขบัตรประชาชน) → audit ทุกไฟล์ (transaction เดียวกับไฟล์)
        if (spec.pii && pii > 0)
          await this.audit.record({
            action: 'export.pii_included',
            entityType: 'job',
            entityId: ctx.job.id,
            after: {
              resource: spec.resource,
              format,
              filter: p.filter,
              fields: spec.pii.fields,
              count: pii,
              document: encodeId('document', doc.id),
            },
          });
        if (p.actorId && UUID_RE.test(p.actorId))
          await this.notifications.notify(ctx.tx, {
            tenantId: ctx.tenantId,
            to: { userIds: [p.actorId] },
            template: 'export.ready',
            vars: { label: spec.label, rows, days: EXPORT_RETENTION_DAYS },
            link: `/exports/${jobRef}`,
            entity: { type: 'job', id: jobRef },
          });
        return { documentId: encodeId('document', doc.id), rows, fileName, bytes: f.size };
      },
    );
  }

  private async notifyFailed(tx: Tx, job: Job, error: unknown): Promise<void> {
    const p = job.payload as unknown as ExportPayload;
    if (!p?.actorId || !UUID_RE.test(p.actorId)) return;
    const spec = this.registry.get(p.resource);
    await this.notifications.notify(tx, {
      tenantId: job.tenantId,
      to: { userIds: [p.actorId] },
      template: 'export.failed',
      vars: {
        label: spec?.label ?? p.resource,
        reason: errorCode(error) ?? 'failed',
        max: this.maxRows,
      },
      entity: { type: 'job', id: encodeId('job', job.id) },
    });
  }

  /** งานส่งออกของผู้เรียก (ผู้อื่น/ชนิดงานอื่น = 404) — รวมงานชนิดอื่นที่ผลิตไฟล์ส่งออก (`registerFileJob`) เมื่อไฟล์พร้อมแล้ว */
  async get(id: string): Promise<{
    job: Job;
    payload: Pick<ExportPayload, 'resource' | 'format' | 'filter'>;
    result: ExportResult | null;
    doc: StoredDocument | null;
  }> {
    const ctx = requestContext.require();
    const job = await this.db.tx.job.findUnique({ where: { id } });
    if (!job) throw new ProblemException('not_found');
    let payload: Pick<ExportPayload, 'resource' | 'format' | 'filter'>;
    let result: ExportResult | null;
    let visibleWhilePending = false;
    if (job.type === EXPORT_JOB_TYPE) {
      const p = job.payload as unknown as ExportPayload | undefined;
      if (!p || p.actorId !== (ctx.actorId ?? null)) throw new ProblemException('not_found');
      payload = p;
      result = job.result as ExportResult | null;
    } else {
      const d = this.fileJobs.get(job.type)?.describe(job);
      if (!d || d.actorId !== (ctx.actorId ?? null)) throw new ProblemException('not_found');
      if (d.hiddenFromImpersonation && ctx.principalType === 'imp')
        throw new ProblemException('not_found');
      if (d.ownerOnly && !(await isOwner(this.db.tx, ctx.actorId)))
        throw new ProblemException('permission_denied', undefined, undefined, {
          module: 'export',
          action: 'tenant',
          required: ['owner'],
        });
      payload = d;
      result = d.result;
      visibleWhilePending = d.visibleWhilePending === true;
    }
    const raw = result?.documentId ? tryDecodeId('document', result.documentId) : null;
    let doc = raw ? await this.db.tx.storedDocument.findUnique({ where: { id: raw } }) : null;
    if (!result && job.type !== EXPORT_JOB_TYPE && !visibleWhilePending) {
      // งานที่ผลิตไฟล์ยังไม่จบ: ไฟล์ (ถ้าเขียนแล้ว) = เอกสาร EXPORT ของงาน · ยังไม่มีไฟล์ = 404 (แจ้งเตือนส่งพร้อมไฟล์เท่านั้น)
      doc = await this.db.tx.storedDocument.findFirst({
        where: { kind: 'EXPORT', entityType: 'job', entityId: job.id },
        orderBy: { createdAt: 'desc' },
      });
      if (!doc || job.status === 'FAILED' || job.status === 'SKIPPED')
        throw new ProblemException('not_found');
    }
    return { job, payload, result, doc };
  }
}

/** `ExportError: too_many_rows` → `too_many_rows` */
export function errorCode(e: unknown): string | null {
  const m = /ExportError: ([a-z_]+)/.exec(
    typeof e === 'string' ? e : e instanceof Error ? `${e.name}: ${e.message}` : '',
  );
  return m?.[1] ?? null;
}
