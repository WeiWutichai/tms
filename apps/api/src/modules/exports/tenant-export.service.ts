import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import type { Job } from '@prisma/client';
import archiver from 'archiver';
import { createWriteStream } from 'node:fs';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Writable } from 'node:stream';
import { AuditService } from '../../audit/audit.service';
import { Clock } from '../../common/clock';
import { FieldCipher } from '../../common/crypto';
import { assertHumanStepUp } from '../../auth/step-up';
import { encodeId } from '../../common/ids';
import { ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { DbService, type Tx } from '../../db/db.service';
import { JobQueue, type JobContext } from '../../jobs/job-queue.service';
import { defaultFileStore, FILE_KEY_LOCK_NS, sha256OfFile } from '../../pdf/file-store';
import { NotificationService } from '../notifications/notification.service';
import { isOwner } from '../settings/settings.service';
import { EXPORT_RETENTION_DAYS, FINANCE_PDF_ENTITY_TYPES } from '../retention/retention-policy';
import { assertExportWindow } from '../tenants/export-window';
import { tenantStatusOut } from '../tenants/tenant-status';
import { ExportError, ExportsService, EXPORT_MIME, type ExportResult } from './exports.service';

export const TENANT_EXPORT_JOB_TYPE = 'export.tenant';
/** ค่า `resource` ของงานนี้ใน `GET /v1/exports/{id}` */
export const TENANT_EXPORT_RESOURCE = 'tenant';
/** แถวต่อรอบอ่าน (keyset ตาม id — transaction สั้นต่อรอบ ไม่ถือทั้งตารางในหน่วยความจำ) */
export const TENANT_EXPORT_BATCH = 2000;
/** PDF ต่อรอบอ่านรายการ */
const PDF_BATCH = 200;
/** แถวต่อ sheet — Excel รับได้ 1,048,576 แถวต่อ sheet (รวมหัว) → แตก sheet ใหม่ทุก 1,000,000 แถว */
export const TENANT_EXPORT_SHEET_ROWS = 1_000_000;
/** Excel รับได้ 32,767 ตัวอักษรต่อเซลล์ → ตัดที่ 32,000 แล้วต่อท้าย `TRUNCATED_MARK` (README อธิบาย) */
export const CELL_MAX = 32_000;
export const TRUNCATED_MARK = '…[TRUNCATED]';
/** advisory lock ต่อ tenant ตอนสั่งงาน (1 งานค้างต่อบริษัท) */
const CREATE_LOCK_NS = 0x7e7f;
/** โฟลเดอร์ชั่วคราวที่ค้าง (worker ล่มกลางงาน) เก่ากว่านี้ลบตอนเริ่มงานถัดไป */
const STALE_TMP_MS = 24 * 3600_000;
const TMP_PREFIX = 'tms-tenant-export-';
/**
 * ไฟล์ zip ใหญ่สุดที่เก็บได้ — `stored_document.size_bytes` เป็น int4 [DECISION — lead 29 พ.ย. 2569, ย้อนได้]
 * (เปลี่ยนเป็น bigint กระทบ DTO/การ serialize หลายโมดูล) · เกิน = งานล้มด้วย `too_large` ก่อนเขียนเข้าที่เก็บ
 */
export const TENANT_EXPORT_MAX_BYTES = 2_147_483_647;
/**
 * เลข 13 หลักที่ยืนตัวเดียว (คั่น - หรือช่องว่างได้ · ไม่ติดตัวเลขอื่นหน้า/หลัง) — ตัวเลขสั้นกว่า (พิกัด วันที่ เบอร์โทร) ไม่ถูกแตะ
 * แทนเฉพาะเลขที่ตรงกับเลขบัตรประชาชนของรถร่วม/คนขับที่รู้จัก (Set lookup — ไม่สร้าง regex ต่อเลข)
 */
const THIRTEEN_DIGITS = /(?<!\d)\d(?:[ -]?\d){12}(?!\d)/g;

/** แทนเลขบัตรประชาชนที่รู้จักในข้อความด้วย `***` — คืนข้อความใหม่ + มีการแทนหรือไม่ */
export function redactKnownNationalIds(
  text: string,
  ids: ReadonlySet<string>,
): { text: string; hit: boolean } {
  if (!ids.size) return { text, hit: false };
  let hit = false;
  const out = text.replace(THIRTEEN_DIGITS, (m) => {
    if (!ids.has(m.replace(/[ -]/g, ''))) return m;
    hit = true;
    return '***';
  });
  return { text: out, hit };
}

/** คอลัมน์ JSON ที่มาจากระบบภายนอก/ผู้ใช้พิมพ์ — แทนเลขบัตรประชาชนที่รู้จักด้วย *** (D-80) */
const FREE_TEXT_COLUMNS = new Set(['raw_payload', 'input', 'payload', 'source_diff', 'changes']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type TenantExportGroup = 'master' | 'operations' | 'finance' | 'users';

/**
 * ชุดข้อมูลในไฟล์ส่งออกทั้งบริษัท (P1-ST3-T07 · docs/02 §4 "export ให้ลูกค้าก่อน" · docs/04 J) — 1 ตาราง = 1 ไฟล์ .xlsx
 * คอลัมน์ = ทุกคอลัมน์ของตาราง (ชื่อคอลัมน์ฐานข้อมูล) ยกเว้น `EXCLUDED_COLUMN` · id = uuid ภายใน (ใช้โยงตารางกันในไฟล์)
 * [DECISION — lead 28 พ.ย. 2569, ย้อนได้] เลือกตารางธุรกิจ (ข้อมูลหลัก/ปฏิบัติการ/เอกสารการเงิน/ผู้ใช้) · ไม่รวม log ระบบ
 * (audit log มีหน้าส่งออกของตัวเอง, จุด GPS ดิบ, คิว/แจ้งเตือน/token/ค่าเชื่อมต่อ) — เพิ่มตารางใหม่ที่นี่
 */
export const TENANT_EXPORT_DATASETS: readonly {
  table: string;
  group: TenantExportGroup;
  /** คอลัมน์ keyset (ค่าเริ่ม `id`) */
  key?: string;
}[] = [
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
  // P2D-ST5-T06 น้ำมัน/ค่าใช้จ่ายเดินรถ
  { table: 'fuel_log', group: 'master' },
  { table: 'fuel_tank', group: 'master' },
  { table: 'fuel_tank_movement', group: 'master' },
  { table: 'vehicle_odometer_reading', group: 'master' },
  { table: 'work_order', group: 'master' },
  { table: 'incident', group: 'master' },
  { table: 'dvir_report', group: 'master' },
  { table: 'dvir_item', group: 'master' },
  // P2-FLEET-DSCORE คะแนนการขับรายเดือน (snapshot — จุด GPS ดิบไม่ส่งออก)
  { table: 'driving_score_monthly', group: 'master' },
  { table: 'driver', group: 'master' },
  { table: 'route', group: 'master' },
  { table: 'unit', group: 'master' },
  { table: 'product', group: 'master' },
  { table: 'product_alt_unit', group: 'master' },
  { table: 'service_item', group: 'master' },
  { table: 'rate_card', group: 'master' },
  { table: 'rate_card_accessorial', group: 'master' },
  { table: 'reason_code', group: 'master' },
  { table: 'carrier_doc_submission', group: 'master' },
  { table: 'document_series', group: 'master' },
  { table: 'document_sequence', group: 'master' },
  { table: 'tenant_setting', group: 'master', key: 'key' },
  { table: 'order_template', group: 'master' },
  { table: 'external_mapping', group: 'master' },
  { table: 'erp_code_mapping', group: 'master' },
  // งานขนส่ง
  { table: 'sales_order', group: 'operations' },
  { table: 'sales_order_stop', group: 'operations' },
  { table: 'sales_order_line', group: 'operations' },
  { table: 'sales_order_charge', group: 'operations' },
  { table: 'order_source_change', group: 'operations' },
  { table: 'delivery_order', group: 'operations' },
  { table: 'delivery_order_line', group: 'operations' },
  { table: 'delivery_order_pod', group: 'operations' },
  { table: 'do_surcharge', group: 'operations' },
  { table: 'revenue_line', group: 'operations' },
  { table: 'trip', group: 'operations' },
  { table: 'trip_stop', group: 'operations' },
  { table: 'trip_cost', group: 'operations' },
  { table: 'stop_event', group: 'operations' },
  { table: 'stop_event_resolution', group: 'operations' },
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
  { table: 'settlement_line_review', group: 'finance' },
  { table: 'settlement_line_dispute', group: 'finance' },
  // P2D-ST5-T04 เงินเบิกคนขับ
  { table: 'cash_advance', group: 'finance' },
  { table: 'cash_advance_movement', group: 'finance' },
  { table: 'cash_advance_expense', group: 'finance' },
  { table: 'cash_advance_review', group: 'finance' },
  { table: 'doc_status_history', group: 'finance' },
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
  /** PDF ที่หาไฟล์ไม่เจอ (ข้ามแล้ว — ระบุใน README) */
  missingDocuments: string[];
  /** เซลล์ที่ยาวเกินและถูกตัด */
  truncatedCells: number;
  /** เซลล์ที่มีเลขบัตรประชาชนถูกแทนด้วย *** */
  redactedCells: number;
}

/** วันเวลา Bangkok สำหรับชื่อไฟล์ เช่น 20261128-0930 */
function stamp(d: Date): string {
  const b = new Date(d.getTime() + 7 * 3600_000).toISOString();
  return `${b.slice(0, 10).replace(/-/g, '')}-${b.slice(11, 16).replace(':', '')}`;
}

/** "2026-11-28 09:30:00 (เวลาไทย UTC+7)" */
function bkkTime(d: Date): string {
  const b = new Date(d.getTime() + 7 * 3600_000).toISOString();
  return `${b.slice(0, 10)} ${b.slice(11, 19)} (UTC+7)`;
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
  /** ขนาด zip สูงสุด (test ปรับได้) */
  maxBytes = TENANT_EXPORT_MAX_BYTES;
  /** แถวต่อ sheet (test ปรับได้) */
  sheetRows = TENANT_EXPORT_SHEET_ROWS;
  /** ปลายทางของไฟล์ zip (test แทนเพื่อจำลองดิสก์เต็ม) */
  openOutput: (path: string) => Writable = (path) => createWriteStream(path);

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
          // ข้อมูลทั้งบริษัท: ทีม Innovera ที่เข้าใช้งานแทนดาวน์โหลดไม่ได้ (review 29 พ.ย.)
          hiddenFromImpersonation: true,
          // review 12 ธ.ค. M5: ผู้สั่งที่ถูกถอดบทบาท owner แล้ว ดูงาน/ขอลิงก์ดาวน์โหลดไม่ได้ (เหมือน create/list ที่ตรวจ owner)
          ownerOnly: true,
        };
      },
    });
  }

  /** ตรวจสิทธิ์ผู้สั่ง: ผู้ใช้ (ไม่ใช่ API key / เข้าใช้งานแทน) ที่มีบทบาท owner */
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

  /**
   * สั่งส่งออก — 1 งานค้างต่อบริษัท (advisory lock ต่อ tenant): งานค้างของผู้สั่งเอง = คืนงานเดิม ·
   * ของ owner คนอื่น = 409 `tenant_export_in_progress`
   */
  async create(): Promise<Job> {
    const ctx = requestContext.require();
    const actorId = await this.assertOwner();
    assertHumanStepUp();
    const tenantId = ctx.tenantId!;
    const tx = this.db.tx;
    await assertExportWindow(tx, tenantId, this.clock.now());
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(${CREATE_LOCK_NS}::int, hashtext(${tenantId}))::text`;
    const open = await tx.job.findFirst({
      where: { type: TENANT_EXPORT_JOB_TYPE, status: { in: ['PENDING', 'RUNNING'] } },
      orderBy: { createdAt: 'desc' },
    });
    if (open) {
      if ((open.payload as unknown as TenantExportPayload | null)?.actorId === actorId) return open;
      throw new ProblemException('tenant_export_in_progress');
    }
    const t = await tx.tenant.findUnique({ where: { id: tenantId }, select: { status: true } });
    const payload: TenantExportPayload = { actorId, requestedAt: this.clock.now().toISOString() };
    const job = await this.queue.enqueue(tx, {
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
    return this.db.tx.job.findMany({
      where: { type: TENANT_EXPORT_JOB_TYPE, payload: { path: ['actorId'], equals: actorId } },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
  }

  /** ลบโฟลเดอร์ชั่วคราวที่ค้างจากงานที่ worker ล่มกลางทาง */
  private async sweepStaleTmp(): Promise<void> {
    const root = tmpdir();
    const names = await readdir(root).catch(() => [] as string[]);
    const now = Date.now();
    for (const n of names) {
      if (!n.startsWith(TMP_PREFIX)) continue;
      const path = join(root, n);
      const st = await stat(path).catch(() => null);
      if (!st) continue;
      // ใช้ mtime ล่าสุดของโฟลเดอร์และไฟล์ข้างใน (งานยาวที่ยังเขียนไฟล์อยู่ = ไม่ลบ)
      let last = st.mtimeMs;
      for (const f of await readdir(path).catch(() => [] as string[])) {
        const fs = await stat(join(path, f)).catch(() => null);
        if (fs) last = Math.max(last, fs.mtimeMs);
      }
      if (now - last > STALE_TMP_MS)
        await rm(path, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** เลขบัตรประชาชนเต็มของรถร่วมบุคคลธรรมดา/คนขับของ tenant (ถอดรหัส) — ใช้แทนด้วย *** ในคอลัมน์ข้อความอิสระ */
  private async nationalIds(ctx: JobContext): Promise<Set<string>> {
    const rows = await ctx.withTx(async (tx) => [
      ...(
        await tx.carrier.findMany({
          where: { taxIdEnc: { not: null } },
          select: { taxIdEnc: true },
        })
      ).map((r) => r.taxIdEnc!),
      ...(
        await tx.driver.findMany({
          where: { nationalIdEnc: { not: null } },
          select: { nationalIdEnc: true },
        })
      ).map((r) => r.nationalIdEnc!),
    ]);
    const out = new Set<string>();
    if (!rows.length) return out;
    // มีค่าที่เข้ารหัสแต่สร้างตัวถอดรหัสไม่ได้ (ไม่ได้ตั้งกุญแจ) = ล้มทั้งงาน (fail-closed — ไม่ส่งไฟล์ที่อาจมีเลขบัตรหลุด)
    const cipher = new FieldCipher();
    for (const enc of rows)
      try {
        const v = cipher.decrypt(enc).replace(/[ -]/g, '');
        if (/^\d{13}$/.test(v)) out.add(v);
      } catch {
        /* กุญแจเดิมถูกถอดออกแล้ว (ค่าเก่า) — ไม่มีค่าเต็มให้ค้น (README บอกข้อจำกัด) */
      }
    return out;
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
    await this.sweepStaleTmp();

    const dir = await mkdtemp(join(tmpdir(), TMP_PREFIX));
    const zipPath = join(dir, 'export.zip');
    const zip = archiver('zip', { zlib: { level: 6 } });
    const out = this.openOutput(zipPath);
    let finished = false;
    // error ของ zip / ดิสก์ (เต็ม ฯลฯ) → เก็บไว้ + ปลุกตัวรอ → งานล้มแบบปกติ (worker ไม่ล่ม — ไม่มี promise ที่ reject โดยไม่มีคนรับ)
    let failed: unknown = null;
    let wake: (() => void) | null = null;
    const fail = (e: unknown) => {
      failed ??= e;
      wake?.();
    };
    const closed = new Promise<void>((res) => {
      out.on('close', res);
      out.on('finish', res);
      out.on('error', (e) => {
        fail(e);
        res();
      });
    });
    zip.on('error', fail);
    zip.on('warning', (e: unknown) => this.logger.warn(`zip warning: ${String(e)}`));
    // backpressure: รอให้ zip เขียน entry ที่ส่งเข้าไปแล้วก่อนอ่านชิ้นถัดไป (ไม่กองไฟล์ไว้ในคิวของ archiver)
    let queued = 0;
    let written = 0;
    zip.on('entry', () => {
      written++;
      wake?.();
    });
    const drain = async () => {
      while (written < queued && !failed) {
        await new Promise<void>((r) => (wake = r));
        wake = null;
      }
      if (failed) throw failed;
    };
    zip.pipe(out);
    try {
      const secrets = await this.nationalIds(ctx);
      const total = TENANT_EXPORT_DATASETS.length + 1;
      let step = 0;
      let rows = 0;
      let truncatedCells = 0;
      let redactedCells = 0;
      const datasets: TenantExportResult['datasets'] = [];
      for (const ds of TENANT_EXPORT_DATASETS) {
        const file = `${ds.group}/${ds.table}.xlsx`;
        const local = join(dir, `${ds.table}.xlsx`);
        const r = await this.writeTable(ctx, ds.table, ds.key ?? 'id', local, secrets, async () => {
          await ctx.progress(((step + 0.5) / total) * 95);
        });
        rows += r.rows;
        truncatedCells += r.truncated;
        redactedCells += r.redacted;
        datasets.push({ file, rows: r.rows });
        zip.file(local, { name: file });
        queued++;
        await drain();
        await rm(local, { force: true }); // เข้า zip แล้ว — ไม่เก็บซ้ำบนดิสก์
        step++;
        await ctx.progress((step / total) * 95);
      }

      // PDF ที่เก็บ ณ วันออกของเอกสารการเงิน (ใบแจ้งหนี้/ใบกำกับ ใบวางบิล ใบสำคัญจ่ายรถร่วม — ST9-T15) ทีละไฟล์
      // หาไฟล์ไม่เจอ = ข้าม + ระบุใน README (ไม่ล้มทั้งงาน)
      const files = defaultFileStore();
      const seen = new Set<string>();
      const missingDocuments: string[] = [];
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
          const name = entryName(seen, `documents/${d.entityType}`, d.filename, d.id);
          let data: Buffer;
          try {
            data = await files.get(d.fileKey!);
          } catch (e) {
            this.logger.warn(`tenant export: missing PDF ${d.id}: ${String(e)}`);
            missingDocuments.push(name);
            continue;
          }
          // PDF บีบอัดอยู่แล้ว — เก็บแบบไม่บีบซ้ำ
          zip.append(data, { name, store: true });
          queued++;
          await drain();
          documents++;
        }
        after = batch[batch.length - 1]!.id;
        await ctx.progress(95);
        if (batch.length < PDF_BATCH) break;
      }

      const now = this.clock.now();
      zip.append(
        readme(now, datasets, documents, missingDocuments, truncatedCells, redactedCells),
        {
          name: 'README.txt',
        },
      );
      queued++;
      await zip.finalize();
      await closed;
      if (failed) throw failed;
      finished = true;

      // hash + คัดลอกเข้าที่เก็บก่อนเปิด transaction (ไฟล์ใหญ่ไม่ถือ transaction/lock ระหว่างอ่าน)
      const fileName = `company-export-${stamp(now)}.zip`;
      if ((await stat(zipPath)).size > this.maxBytes) throw new ExportError('too_large');
      const sha256 = await sha256OfFile(zipPath);
      const f = await files.putPath(tenantId, zipPath, sha256, 'zip');
      return await ctx.withTx(async (tx) => {
        // ล็อก key เดียวกับ retention job แล้วยืนยันว่าไฟล์ยังอยู่ (ถูกลบระหว่างนั้น = เขียนใหม่)
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(${FILE_KEY_LOCK_NS}::int, hashtext(${f.key}))::text`;
        if (!(await files.exists(f.key))) await files.putPath(tenantId, zipPath, sha256, 'zip');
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
              after: {
                rows,
                documents,
                missingDocuments: missingDocuments.length,
                bytes: f.size,
                document: encodeId('document', doc.id),
              },
            }),
        );
        await this.notifications.notify(tx, {
          tenantId,
          to: { userIds: [p.actorId] },
          template: 'tenant_export.ready',
          vars: { rows, documents, days: EXPORT_RETENTION_DAYS },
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
          missingDocuments,
          truncatedCells,
          redactedCells,
        };
      });
    } finally {
      if (!finished) {
        zip.abort();
        out.destroy();
      }
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** คอลัมน์ของตาราง (ลำดับตามฐานข้อมูล) ที่ใส่ในไฟล์ */
  private async columns(tx: Tx, table: string, key: string): Promise<string[]> {
    const rows = await tx.$queryRaw<{ c: string }[]>`
      SELECT column_name::text AS c FROM information_schema.columns
       WHERE table_schema = current_schema() AND table_name = ${table}
       ORDER BY ordinal_position`;
    const cols = rows.map((r) => r.c).filter((c) => !EXCLUDED_COLUMN.test(c));
    if (!cols.includes(key)) throw new Error(`tenant export: ${table} has no ${key} column`);
    return cols;
  }

  /**
   * อ่านทั้งตารางของ tenant ทีละรอบ (keyset ตาม `key`) เขียนเป็น .xlsx แบบ stream ลงไฟล์ — คืนจำนวนแถว
   * แตก sheet ทุก `sheetRows` แถว (`table`, `table_2`, …) · เซลล์ยาวเกินตัดท้าย · คอลัมน์ข้อความอิสระแทนเลขบัตรด้วย ***
   */
  private async writeTable(
    ctx: JobContext,
    table: string,
    key: string,
    path: string,
    secrets: ReadonlySet<string>,
    tick: () => Promise<void>,
  ): Promise<{ rows: number; truncated: number; redacted: number }> {
    if (!/^[a-z_]+$/.test(table) || !/^[a-z_]+$/.test(key)) throw new Error(`bad table ${table}`);
    const cols = await ctx.withTx((tx) => this.columns(tx, table, key));
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.stream.xlsx.WorkbookWriter({
      filename: path,
      useSharedStrings: false,
      useStyles: true,
    });
    let sheetNo = 0;
    let inSheet = 0;
    let ws: ReturnType<typeof wb.addWorksheet> | null = null;
    const newSheet = () => {
      ws?.commit();
      sheetNo++;
      const suffix = sheetNo === 1 ? '' : `_${sheetNo}`;
      ws = wb.addWorksheet(`${table.slice(0, 31 - suffix.length)}${suffix}`);
      ws.columns = cols.map(() => ({ width: 20 }));
      const head = ws.addRow(cols);
      head.font = { bold: true };
      head.commit();
      inSheet = 0;
      return ws;
    };
    newSheet();
    const redactCols = new Set(cols.filter((c) => FREE_TEXT_COLUMNS.has(c)));
    let truncated = 0;
    let redacted = 0;
    const cell = (c: string, v: string | null): string | null => {
      if (v == null) return null;
      let out = v;
      if (secrets.size && redactCols.has(c)) {
        const r = redactKnownNationalIds(out, secrets);
        if (r.hit) {
          redacted++;
          out = r.text;
        }
      }
      if (out.length > CELL_MAX) {
        truncated++;
        out = out.slice(0, CELL_MAX) + TRUNCATED_MARK;
      }
      return out;
    };
    // ค่าทุกช่องเป็นข้อความจากฐานข้อมูล (::text) — เงิน numeric ได้ค่าตรงตัว ไม่ผ่าน float · เวลาเป็น timestamptz พร้อม offset
    const select = cols.map((c) => `"${c}"::text AS "${c}"`).join(', ');
    // keyset: id = uuid (ใช้ index (tenant_id, id)) · คอลัมน์อื่น (tenant_setting.key) = ข้อความ
    const cast = key === 'id' ? '::uuid' : '';
    let after: string | null = null;
    let n = 0;
    for (;;) {
      const cursor: string | null = after;
      const batch: Record<string, string | null>[] = await ctx.withTx((tx) =>
        cursor !== null
          ? tx.$queryRawUnsafe(
              `SELECT ${select} FROM "${table}" WHERE tenant_id = $1::uuid AND "${key}" > $2${cast} ORDER BY "${key}" LIMIT ${this.batch}`,
              ctx.tenantId,
              cursor,
            )
          : tx.$queryRawUnsafe(
              `SELECT ${select} FROM "${table}" WHERE tenant_id = $1::uuid ORDER BY "${key}" LIMIT ${this.batch}`,
              ctx.tenantId,
            ),
      );
      for (const r of batch) {
        if (inSheet >= this.sheetRows) newSheet();
        ws!.addRow(cols.map((c) => cell(c, r[c] ?? null))).commit();
        inSheet++;
      }
      n += batch.length;
      if (batch.length < this.batch) break;
      after = batch[batch.length - 1]![key]!;
      await tick();
    }
    (ws as unknown as { commit(): void }).commit();
    await wb.commit();
    return { rows: n, truncated, redacted };
  }

  private async notifyFailed(tx: Tx, job: Job, error: unknown): Promise<void> {
    const p = job.payload as unknown as TenantExportPayload | null;
    if (!p?.actorId || !UUID_RE.test(p.actorId)) return;
    const m = /ExportError: ([a-z_]+)/.exec(String(error));
    await this.notifications.notify(tx, {
      tenantId: job.tenantId,
      to: { userIds: [p.actorId] },
      template: 'tenant_export.failed',
      vars: { reason: m?.[1] ?? 'failed' },
      entity: { type: 'job', id: encodeId('job', job.id) },
    });
  }
}

/** README.txt ในไฟล์ zip — คำอธิบาย + รายการไฟล์และจำนวนแถว (ภาษาไทย) */
function readme(
  now: Date,
  datasets: TenantExportResult['datasets'],
  documents: number,
  missing: string[],
  truncated: number,
  redacted: number,
): string {
  const lines = [
    'ข้อมูลทั้งบริษัทจาก TMS',
    `สร้างเมื่อ ${bkkTime(now)}`,
    '',
    'master/      ข้อมูลหลัก (ลูกค้า สถานที่ รถร่วม รถ คนขับ เส้นทาง สินค้า รายการบริการ ราคา เหตุผล เลขเอกสาร ค่าตั้ง การเชื่อมต่อ)',
    'operations/  งานขนส่ง (ใบสั่งขนส่ง SO, DO, POD, เที่ยว, จุดจอด, เหตุการณ์หน้างาน, การจ้างรถร่วม)',
    'finance/     เอกสารการเงิน (ใบแจ้งหนี้/ใบกำกับ, ใบวางบิล, รับชำระ, ใบสำคัญจ่ายรถร่วม, ประวัติสถานะเอกสาร)',
    'users/       ผู้ใช้และบทบาท',
    'documents/   PDF ของเอกสารที่ออกเลขแล้ว (ฉบับที่เก็บ ณ วันออก)',
    '',
    'วิธีอ่าน',
    '- แต่ละไฟล์ .xlsx = 1 ตาราง · แถวแรกเป็นชื่อคอลัมน์ · id เป็นรหัสภายในใช้โยงตารางกัน (เช่น delivery_order.customer_id = customer.id)',
    `- ตารางที่เกิน ${TENANT_EXPORT_SHEET_ROWS.toLocaleString('en-US')} แถวแยกเป็นหลาย sheet (ชื่อ sheet ต่อท้าย _2, _3, …)`,
    '- ทุกช่องเป็นข้อความตามค่าในระบบ: จำนวนเงินเป็นตัวเลขทศนิยมตรงตัว (ไม่ปัดเศษ) — แปลงเป็นตัวเลขใน Excel ได้ด้วย',
    '  Data > Text to Columns หรือสูตร =VALUE(A2) · วันเวลาเป็นรูป ISO พร้อมเขตเวลา (+00 = UTC; เวลาไทย = +7 ชั่วโมง)',
    '  · ข้อมูล JSON (ที่อยู่ รายละเอียด) เป็นข้อความ JSON',
    `- ข้อความที่ยาวเกิน ${CELL_MAX.toLocaleString('en-US')} ตัวอักษรถูกตัดและต่อท้ายด้วย ${TRUNCATED_MARK}` +
      (truncated ? ` (${truncated} ช่อง)` : ''),
    '- ไม่รวมค่าที่เข้ารหัส (เลขบัตรประชาชน/เลขบัญชีเต็ม — มี 4 หลักท้าย), รหัสผ่าน และ token',
    `- เลขบัตรประชาชนของรถร่วม/คนขับในข้อมูลที่รับจากระบบภายนอก (raw_payload ฯลฯ) แทนด้วย ***${redacted ? ` (${redacted} ช่อง)` : ''}` +
      ' — ข้อจำกัด: เลขบัตรที่ถูกลบออกจากระบบแล้ว (รถร่วม/คนขับที่ลบเลขหรือเข้ารหัสด้วยกุญแจที่ถอดออกแล้ว) จะไม่ถูกแทนใน payload เก่า',
    '- อ่านทีละตารางระหว่างสร้างไฟล์ (ไม่ใช่ภาพ ณ เวลาเดียวกันทั้งชุด) — รายการที่แก้ระหว่างสร้างไฟล์อาจไม่ตรงกันข้ามตาราง',
    '',
    ...datasets.map((d) => `${d.file}\t${d.rows} แถว`),
    `documents/\t${documents} ไฟล์`,
    ...(missing.length
      ? [
          '',
          `PDF ที่หาไฟล์ไม่พบ (${missing.length}) — ติดต่อทีมงาน:`,
          ...missing.map((m) => `- ${m}`),
        ]
      : []),
    '',
  ];
  return lines.join('\r\n');
}
