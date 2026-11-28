import { Injectable } from '@nestjs/common';
import { Prisma, type PlatformInvoice } from '@prisma/client';
import { decimalFromSatang, satangFromDecimal } from '@tms/domain';
import { Clock } from '../../common/clock';
import { tryDecodeId } from '../../common/ids';
import { ProblemException, type FieldError } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { PrismaService } from '../../db/prisma.service';
import { defaultFileStore, putFileLocked } from '../../pdf/file-store';
import { ImportFileError, parseImportFile } from '../imports/parse';
import { TenantLifecycleService } from '../tenants/tenant-lifecycle.service';
import { bangkokToday } from '../vehicle-documents/expiry';

type Tx = Prisma.TransactionClient;

export const PLATFORM_INVOICE_STATUSES = ['open', 'partially_paid', 'paid', 'void'] as const;
export type PlatformInvoiceStatus = (typeof PLATFORM_INVOICE_STATUSES)[number];
/** ยังต้องเก็บเงิน (นับค้างชำระ/เลยกำหนด) */
export const UNPAID_STATUSES: PlatformInvoiceStatus[] = ['open', 'partially_paid'];
/** PDF จากระบบบัญชี ≤ 10 MB (เท่าไฟล์อัปโหลดอื่น — ST1-T08) */
export const PLATFORM_INVOICE_PDF_MAX = 10 * 1024 * 1024;
/** entity_type ของ stored_document ที่เป็น PDF ของใบ (กันแก้ด้วย trigger `stored_document_guard` — migration 0197) */
export const PLATFORM_INVOICE_ENTITY = 'platform_invoice';

export interface RecordInvoiceInput {
  tenantId: string;
  number: string;
  period: string;
  description?: string | null;
  issueDate: string;
  dueDate: string;
  subtotal: string;
  vatAmount: string;
  total: string;
  replacesInvoiceId?: string | null;
  reason: string;
  source?: 'console' | 'csv';
}

const YMD = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;
const MONEY = /^\d{1,12}(\.\d{1,2})?$/;

/** วันที่ YYYY-MM-DD ที่มีอยู่จริง */
export function validYmd(s: string): boolean {
  if (!YMD.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/**
 * ตรวจยอดตามเอกสารของระบบบัญชี — TMS ไม่คำนวณภาษีของใบ (R-03) ตรวจแค่ ยอดก่อน VAT + VAT = รวม และรวม > 0
 * คืน error ต่อช่อง (ว่าง = ผ่าน)
 */
export function checkInvoiceFields(
  x: Pick<
    RecordInvoiceInput,
    'number' | 'period' | 'issueDate' | 'dueDate' | 'subtotal' | 'vatAmount' | 'total'
  > & { description?: string | null },
  prefix = '',
): FieldError[] {
  const e: FieldError[] = [];
  const f = (field: string, code: string, message: string) =>
    e.push({ field: `${prefix}${field}`, code, message });
  if ((x.description ?? '').length > 300)
    f('description', 'too_long', 'description must be at most 300 characters');
  if (!x.number.trim() || x.number.trim().length > 40)
    f('number', 'required', 'number from the accounting system is required (≤ 40)');
  if (!PERIOD.test(x.period)) f('period', 'format', 'period must be YYYY-MM');
  if (!validYmd(x.issueDate)) f('issueDate', 'format', 'issueDate must be YYYY-MM-DD');
  if (!validYmd(x.dueDate)) f('dueDate', 'format', 'dueDate must be YYYY-MM-DD');
  else if (validYmd(x.issueDate) && x.dueDate < x.issueDate)
    f('dueDate', 'due_before_issue', 'dueDate must not be before issueDate');
  const bad = (['subtotal', 'vatAmount', 'total'] as const).filter((k) => !MONEY.test(x[k]));
  for (const k of bad) f(k, 'money_format', `${k} must be a non-negative amount with ≤ 2 decimals`);
  if (!bad.length) {
    const sub = satangFromDecimal(x.subtotal);
    const vat = satangFromDecimal(x.vatAmount);
    const tot = satangFromDecimal(x.total);
    if (tot <= 0n) f('total', 'amount_positive', 'total must be greater than 0');
    else if (sub + vat !== tot)
      f('total', 'amount_mismatch', 'subtotal + vatAmount must equal total');
  }
  return e;
}

/** เงินจาก CSV: ตัด , และช่องว่าง ("1,234.50" → "1234.50") */
const moneyCell = (s: string) => s.replace(/[,\s฿]/g, '');
/** วันที่จาก CSV: YYYY-MM-DD หรือ DD/MM/YYYY (ปี > 2400 = พ.ศ.) */
export function dateCell(s: string): string {
  const v = s.trim();
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(v);
  if (!m) return v;
  const y = Number(m[3]) > 2400 ? Number(m[3]) - 543 : Number(m[3]);
  return `${y}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
}

/** หัวคอลัมน์ของไฟล์นำเข้า (ไม่สนตัวพิมพ์) — ชื่ออังกฤษ + ชื่อไทยที่ระบบบัญชีมักส่งออก */
export const CSV_COLUMNS = {
  tenant: ['tenant', 'tenant_id', 'รหัสลูกค้า'],
  taxId: ['tax_id', 'เลขผู้เสียภาษี', 'เลขประจำตัวผู้เสียภาษี'],
  number: ['number', 'invoice_no', 'เลขที่'],
  period: ['period', 'งวด'],
  description: ['description', 'รายการ'],
  issueDate: ['issue_date', 'วันที่ออก', 'วันที่'],
  dueDate: ['due_date', 'วันครบกำหนด'],
  subtotal: ['subtotal', 'ก่อน vat', 'ยอดก่อน vat'],
  vatAmount: ['vat', 'vat_amount', 'vat 7%'],
  total: ['total', 'รวม', 'ยอดรวม'],
} as const;
type CsvKey = keyof typeof CSV_COLUMNS;
const REQUIRED_COLUMNS: CsvKey[] = [
  'number',
  'period',
  'issueDate',
  'dueDate',
  'subtotal',
  'vatAmount',
  'total',
];

/**
 * ใบแจ้งหนี้ค่าบริการที่ออกนอก TMS (P1-ST3-T02 · plan/13 R-03 · spec/01 §10.6)
 * - บันทึกทีละใบ / นำเข้า CSV (ทั้งไฟล์หรือไม่บันทึกเลย) · เลขที่มาจากระบบบัญชีของ Innovera เสมอ (ไม่มี sequence ใน TMS)
 * - void + เหตุผล (เฉพาะใบที่ยังไม่มีรับชำระ) · บันทึกใหม่แทนใบที่ void ด้วย `replacesInvoiceId`
 * - บันทึกรับชำระ (ยอดรับรวมเพิ่มได้อย่างเดียว) → ชำระครบและไม่มีใบอื่นเลยกำหนด → tenant กลับ `active` ทันที (PLT-013)
 * - ทุกการกระทำ: audit_log ของ tenant (actor `platform:<id>` · entity `platform_invoice`) ในธุรกรรมเดียวกัน
 */
@Injectable()
export class PlatformInvoiceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly lifecycle: TenantLifecycleService,
    private readonly clock: Clock,
  ) {}

  private get db() {
    return this.prisma.platform;
  }

  private staffId(): string {
    return requestContext.require().platformUser!.id;
  }

  /** บันทึก 1 ใบ (ตรวจครบก่อนเขียน) */
  async record(input: RecordInvoiceInput): Promise<PlatformInvoice> {
    const errs = checkInvoiceFields(input);
    if (errs.length) throw new ProblemException('validation_failed', undefined, errs);
    return this.db.$transaction((tx) => this.insert(tx, input), { timeout: 30_000 });
  }

  private async insert(tx: Tx, input: RecordInvoiceInput, field = ''): Promise<PlatformInvoice> {
    const t = await tx.tenant.findUnique({ where: { id: input.tenantId } });
    if (!t || t.mode !== 'live')
      throw new ProblemException('validation_failed', undefined, [
        { field: `${field}tenantId`, code: 'unknown_tenant', message: 'tenant not found' },
      ]);
    const number = input.number.trim();
    if (input.replacesInvoiceId) {
      const old = await tx.platformInvoice.findUnique({ where: { id: input.replacesInvoiceId } });
      if (!old || old.tenantId !== t.id || old.status !== 'void')
        throw new ProblemException('validation_failed', undefined, [
          {
            field: `${field}replacesInvoiceId`,
            code: 'replaces_not_void',
            message: 'replaced invoice must be a void invoice of the same tenant',
          },
        ]);
    }
    const dup = await tx.platformInvoice.findFirst({
      where: { number: { equals: number, mode: 'insensitive' }, status: { not: 'void' } },
      select: { id: true },
    });
    if (dup)
      throw new ProblemException('duplicate', undefined, [
        { field: `${field}number`, code: 'duplicate', message: 'number already recorded' },
      ]);
    let row: PlatformInvoice;
    try {
      row = await tx.platformInvoice.create({
        data: {
          tenantId: t.id,
          number,
          period: input.period,
          description: input.description?.trim() || null,
          issueDate: new Date(`${input.issueDate}T00:00:00Z`),
          dueDate: new Date(`${input.dueDate}T00:00:00Z`),
          subtotal: new Prisma.Decimal(input.subtotal),
          vatAmount: new Prisma.Decimal(input.vatAmount),
          total: new Prisma.Decimal(input.total),
          replacesInvoiceId: input.replacesInvoiceId ?? null,
          source: input.source ?? 'console',
          createdBy: this.staffId(),
          createdAt: this.clock.now(),
        },
      });
    } catch (e) {
      // แข่งกันบันทึกเลขเดียวกัน — unique index ของใบที่ยังไม่ void / ใบเดิมถูกแทนแล้ว
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')
        throw new ProblemException('duplicate', undefined, [
          { field: `${field}number`, code: 'duplicate', message: 'number already recorded' },
        ]);
      throw e;
    }
    await this.audit(tx, row, 'platform.invoice_recorded', input.reason, {
      number: row.number,
      period: row.period,
      dueDate: input.dueDate,
      subtotal: row.subtotal.toFixed(2),
      vatAmount: row.vatAmount.toFixed(2),
      total: row.total.toFixed(2),
      source: row.source,
      ...(row.replacesInvoiceId ? { replaces: row.replacesInvoiceId } : {}),
    });
    return row;
  }

  /**
   * นำเข้า CSV จากระบบบัญชีของ Innovera — ตรวจทุกแถวก่อน มีแถวผิดแม้แถวเดียว = 422 พร้อมรายการ (`rows[n].field`) ไม่บันทึกเลย
   * ลูกค้าระบุด้วย `tenant` (ten_…) หรือ `tax_id` (เลขผู้เสียภาษีของนิติบุคคลใน tenant — ต้องตรง tenant เดียว)
   */
  async importCsv(csv: string, reason: string): Promise<PlatformInvoice[]> {
    let sheet;
    try {
      sheet = await parseImportFile(Buffer.from(csv, 'utf8'), 'text/csv');
    } catch (e) {
      if (e instanceof ImportFileError)
        throw new ProblemException('validation_failed', undefined, [
          { field: 'csv', code: e.code, message: e.message },
        ]);
      throw e;
    }
    const idx = {} as Record<CsvKey, number>;
    for (const k of Object.keys(CSV_COLUMNS) as CsvKey[])
      idx[k] = sheet.headers.findIndex((h) =>
        (CSV_COLUMNS[k] as readonly string[]).includes(h.trim().toLowerCase()),
      );
    const missing = REQUIRED_COLUMNS.filter((k) => idx[k] < 0);
    if (idx.tenant < 0 && idx.taxId < 0) missing.unshift('tenant');
    if (missing.length)
      throw new ProblemException(
        'validation_failed',
        undefined,
        missing.map((k) => ({
          field: `csv.${k}`,
          code: 'missing_column',
          message: `missing column ${CSV_COLUMNS[k][0]}`,
        })),
      );
    const cell = (r: string[], k: CsvKey) => (idx[k] >= 0 ? (r[idx[k]] ?? '').trim() : '');
    const errors: FieldError[] = [];
    const inputs: RecordInvoiceInput[] = [];
    const seen = new Map<string, number>();
    // tax id → tenant (live) — ค้นครั้งเดียวทั้งไฟล์
    const taxIds = [
      ...new Set(sheet.rows.map((r) => cell(r, 'taxId').replace(/\D/g, '')).filter(Boolean)),
    ];
    const companies = taxIds.length
      ? await this.db.company.findMany({
          where: { taxId: { in: taxIds } },
          select: { taxId: true, tenantId: true },
        })
      : [];
    const live = new Set(
      (
        await this.db.tenant.findMany({
          where: { id: { in: [...new Set(companies.map((c) => c.tenantId))] }, mode: 'live' },
          select: { id: true },
        })
      ).map((t) => t.id),
    );
    const byTax = new Map<string, Set<string>>();
    for (const c of companies.filter((c) => live.has(c.tenantId)))
      byTax.set(c.taxId, (byTax.get(c.taxId) ?? new Set()).add(c.tenantId));
    sheet.rows.forEach((r, i) => {
      const p = `rows[${sheet.rowNumbers[i]}].`;
      const ref = cell(r, 'tenant');
      const tax = cell(r, 'taxId').replace(/\D/g, '');
      let tenantId: string | null = null;
      if (ref) {
        tenantId = tryDecodeId('tenant', ref);
        if (!tenantId)
          errors.push({ field: `${p}tenant`, code: 'unknown_tenant', message: 'tenant not found' });
      } else if (tax) {
        const hit = byTax.get(tax);
        if (!hit || hit.size !== 1)
          errors.push({
            field: `${p}taxId`,
            code: hit ? 'ambiguous_tenant' : 'unknown_tenant',
            message: hit ? 'tax id matches more than one tenant' : 'no tenant with this tax id',
          });
        else tenantId = [...hit][0]!;
      } else errors.push({ field: `${p}tenant`, code: 'required', message: 'tenant is required' });
      const x: RecordInvoiceInput = {
        tenantId: tenantId ?? '',
        number: cell(r, 'number'),
        period: cell(r, 'period'),
        description: cell(r, 'description') || null,
        issueDate: dateCell(cell(r, 'issueDate')),
        dueDate: dateCell(cell(r, 'dueDate')),
        subtotal: moneyCell(cell(r, 'subtotal')),
        vatAmount: moneyCell(cell(r, 'vatAmount')),
        total: moneyCell(cell(r, 'total')),
        reason,
        source: 'csv',
      };
      errors.push(...checkInvoiceFields(x, p));
      const key = x.number.trim().toUpperCase();
      if (key && seen.has(key))
        errors.push({ field: `${p}number`, code: 'duplicate_in_file', message: 'number repeated' });
      seen.set(key, sheet.rowNumbers[i]!);
      inputs.push(x);
    });
    // review: ตรวจกับฐานทุกแถวก่อน (ลูกค้า live, เลขที่ซ้ำกับใบที่บันทึกแล้ว) — รายงานครบทุกแถว ไม่ใช่แถวแรกที่ชน
    const ids = [...new Set(inputs.map((x) => x.tenantId).filter(Boolean))];
    const liveIds = new Set(
      (
        await this.db.tenant.findMany({
          where: { id: { in: ids }, mode: 'live' },
          select: { id: true },
        })
      ).map((t) => t.id),
    );
    const keys = inputs.map((x) => x.number.trim().toUpperCase()).filter(Boolean);
    const taken = new Set(
      (
        await this.db.$queryRaw<{ k: string }[]>`
          SELECT upper(btrim(number)) AS k FROM platform_invoice
           WHERE status <> 'void' AND upper(btrim(number)) = ANY(${keys}::text[])`
      ).map((r) => r.k),
    );
    inputs.forEach((x, i) => {
      const p = `rows[${sheet.rowNumbers[i]}].`;
      if (x.tenantId && !liveIds.has(x.tenantId))
        errors.push({ field: `${p}tenant`, code: 'unknown_tenant', message: 'tenant not found' });
      if (taken.has(x.number.trim().toUpperCase()))
        errors.push({ field: `${p}number`, code: 'duplicate', message: 'number already recorded' });
    });
    if (errors.length)
      throw new ProblemException('validation_failed', undefined, errors.slice(0, 200));
    return this.db.$transaction(
      async (tx) => {
        const out: PlatformInvoice[] = [];
        for (const [i, x] of inputs.entries())
          out.push(await this.insert(tx, x, `rows[${sheet.rowNumbers[i]}].`));
        return out;
      },
      { timeout: 60_000 },
    );
  }

  /** void + เหตุผล — เฉพาะใบที่ยังไม่มีรับชำระ (open) · ใบ void แก้ไม่ได้อีก (trigger) */
  async void(id: string, reason: string): Promise<PlatformInvoice> {
    const inv = await this.db.$transaction(async (tx) => {
      const cur = await this.lock(tx, id);
      if (cur.status !== 'open') throw new ProblemException('invalid_state_transition');
      const next = await tx.platformInvoice.update({
        where: { id: cur.id },
        data: {
          status: 'void',
          voidReason: reason,
          voidedAt: this.clock.now(),
          voidedBy: this.staffId(),
          version: { increment: 1 },
        },
      });
      await this.audit(
        tx,
        next,
        'platform.invoice_voided',
        reason,
        { status: 'void' },
        { status: cur.status },
      );
      return next;
    });
    // review B1: ยกเลิกใบที่ค้างเลยกำหนด → ไม่มีใบค้างเหลือ = tenant กลับ active (ไม่นับเป็นการชำระ — ช่วงหลัง trial ไม่ปลด)
    await this.settle(
      inv,
      `ยกเลิกใบแจ้งหนี้ค่าบริการ ${inv.number} — ไม่มีใบค้างเลยกำหนดแล้ว`,
      false,
    );
    return inv;
  }

  /**
   * บันทึกรับชำระ (ยืนยันจากระบบบัญชี/รายการเดินบัญชี — คิวตรวจสลิป P1-ST3-T04 จะเรียกจุดเดียวกัน)
   * ยอดรับ ≤ ยอดค้าง · ครบ = paid · ไม่ครบ = partially_paid
   * ชำระครบ + tenant อยู่ในช่วงค้างชำระ (past_due/read_only/ระงับโดยระบบ) + ไม่มีใบอื่นเลยกำหนด → active ทันที
   */
  async recordPayment(
    id: string,
    amount: string,
    reason: string,
  ): Promise<{ invoice: PlatformInvoice; tenantActivated: boolean }> {
    if (!MONEY.test(amount) || satangFromDecimal(amount) <= 0n)
      throw new ProblemException('validation_failed', undefined, [
        { field: 'amount', code: 'amount_positive', message: 'amount must be greater than 0' },
      ]);
    const inv = await this.db.$transaction(async (tx) => {
      const cur = await this.lock(tx, id);
      if (!UNPAID_STATUSES.includes(cur.status as PlatformInvoiceStatus))
        throw new ProblemException('invalid_state_transition');
      const paid = satangFromDecimal(cur.paidAmount.toFixed(2)) + satangFromDecimal(amount);
      const total = satangFromDecimal(cur.total.toFixed(2));
      if (paid > total)
        throw new ProblemException('validation_failed', undefined, [
          {
            field: 'amount',
            code: 'amount_exceeds_outstanding',
            message: `amount exceeds outstanding ${decimalFromSatang(total - satangFromDecimal(cur.paidAmount.toFixed(2)))}`,
          },
        ]);
      const full = paid === total;
      const next = await tx.platformInvoice.update({
        where: { id: cur.id },
        data: {
          paidAmount: new Prisma.Decimal(decimalFromSatang(paid)),
          status: full ? 'paid' : 'partially_paid',
          ...(full ? { paidAt: this.clock.now() } : {}),
          version: { increment: 1 },
        },
      });
      await this.audit(
        tx,
        next,
        'platform.invoice_payment_recorded',
        reason,
        { status: next.status, amount, paidAmount: next.paidAmount.toFixed(2) },
        { status: cur.status, paidAmount: cur.paidAmount.toFixed(2) },
      );
      return next;
    });
    const tenantActivated =
      inv.status === 'paid'
        ? await this.settle(inv, `ชำระใบแจ้งหนี้ค่าบริการ ${inv.number} ครบแล้ว`, true)
        : false;
    return { invoice: inv, tenantActivated };
  }

  /**
   * หลังรับชำระ/ยกเลิกใบ: ปรับสถานะ tenant ตามใบที่ยังค้างเลยกำหนดจริง (review B1/S2/S4 — ตรวจซ้ำหลัง lock ใน TenantLifecycleService)
   * ไม่มีใบค้างเลยกำหนด → active (PLT-013/018) · ยังค้าง → เลื่อนวัน 0 ตามใบค้างที่เก่าสุด · แข่งกันไม่ error
   */
  private async settle(inv: PlatformInvoice, reason: string, payment: boolean): Promise<boolean> {
    const r = await this.lifecycle.reconcileInvoices(
      inv.tenantId,
      bangkokToday(this.clock.now()),
      { type: 'platform_user', id: this.staffId() },
      { includeTrial: payment, reason, auditAction: 'platform.tenant_activated' },
    );
    return r === 'released';
  }

  /** แนบ PDF จากระบบบัญชี (ครั้งเดียว — แทนไม่ได้) · เก็บเป็นไฟล์ของ tenant (ลูกค้าดาวน์โหลดได้ใน P1-ST3-T03) */
  async attachPdf(id: string, data: Buffer, reason: string): Promise<PlatformInvoice> {
    const bad = (code: string, message: string) =>
      new ProblemException('validation_failed', undefined, [{ field: 'content', code, message }]);
    if (!data.length) throw bad('empty_file', 'file is empty');
    if (data.length > PLATFORM_INVOICE_PDF_MAX)
      throw bad('file_too_large', `file must be at most ${PLATFORM_INVOICE_PDF_MAX} bytes`);
    if (data.subarray(0, 5).toString('latin1') !== '%PDF-')
      throw bad('mime_mismatch', 'file content is not a PDF');
    return this.db.$transaction(
      async (tx) => {
        const cur = await this.lock(tx, id);
        if (cur.status === 'void') throw new ProblemException('invalid_state_transition');
        if (cur.pdfDocumentId) throw new ProblemException('invalid_state_transition');
        const f = await putFileLocked(tx, cur.tenantId, data, 'pdf');
        const doc = await tx.storedDocument.create({
          data: {
            tenantId: cur.tenantId,
            status: 'READY',
            kind: 'PDF',
            mimeType: 'application/pdf',
            sizeBytes: f.size,
            fileKey: f.key,
            sha256: f.sha256,
            filename: `${cur.number.replace(/[^\w.\-]/g, '_')}.pdf`,
            entityType: PLATFORM_INVOICE_ENTITY,
            entityId: cur.id,
            createdBy: `platform:${this.staffId()}`,
          },
        });
        const next = await tx.platformInvoice.update({
          where: { id: cur.id },
          data: { pdfDocumentId: doc.id, version: { increment: 1 } },
        });
        await this.audit(tx, next, 'platform.invoice_pdf_attached', reason, {
          sha256: f.sha256,
          bytes: f.size,
        });
        return next;
      },
      { timeout: 30_000 },
    );
  }

  /** เนื้อไฟล์ PDF ที่แนบ */
  async pdf(id: string): Promise<{ data: Buffer; filename: string }> {
    const inv = await this.db.platformInvoice.findUnique({ where: { id } });
    if (!inv?.pdfDocumentId) throw new ProblemException('not_found');
    const doc = await this.db.storedDocument.findUnique({ where: { id: inv.pdfDocumentId } });
    if (!doc || doc.status !== 'READY' || !doc.fileKey) throw new ProblemException('not_found');
    return {
      data: await defaultFileStore().get(doc.fileKey),
      filename: doc.filename ?? `${inv.number}.pdf`,
    };
  }

  private async lock(tx: Tx, id: string): Promise<PlatformInvoice> {
    await tx.$queryRaw`SELECT id FROM platform_invoice WHERE id = ${id}::uuid FOR UPDATE`;
    const cur = await tx.platformInvoice.findUnique({ where: { id } });
    if (!cur) throw new ProblemException('not_found');
    return cur;
  }

  private audit(
    tx: Tx,
    inv: PlatformInvoice,
    action: string,
    reason: string,
    after: object,
    before?: object,
  ) {
    const ctx = requestContext.get();
    return tx.auditLog.create({
      data: {
        tenantId: inv.tenantId,
        actorId: `platform:${this.staffId()}`,
        action,
        entityType: PLATFORM_INVOICE_ENTITY,
        entityId: inv.id,
        before: (before ?? undefined) as Prisma.InputJsonValue | undefined,
        after: { number: inv.number, ...after } as Prisma.InputJsonValue,
        reason,
        requestId: ctx?.requestId ?? null,
        ip: ctx?.ip ?? null,
      },
    });
  }
}
