import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ISSUED_INVOICE_STATUSES, scopeAllows } from '@tms/domain';
import { encodeId } from '../../common/ids';
import { ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { DbService } from '../../db/db.service';
import { CarriersService, mask } from '../carriers/carriers.service';
import {
  CANONICAL_INVOICE_INCLUDE,
  CANONICAL_SETTLEMENT_SELECT,
  canonicalInvoice,
  canonicalSettlement,
} from '../erp/canonical';
import type { ExportPage } from '../master/export';
import { SettlementsService } from '../settlements/settlements.service';
import type { AccountingExportQuery } from './accounting-export.dto';
import {
  ACCOUNTING_DATASETS,
  type AccountingDataset,
  type AccountingReceiptRow,
  type AccountingSalesRow,
  type AccountingSettlementRow,
  type AccountingWhtRow,
  FileExportAdapterRegistry,
} from './file-export-adapter';

const money = (d: Prisma.Decimal | null | undefined) => new Prisma.Decimal(d ?? 0).toFixed(2);
const ymd = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
/** วันที่ไทยของเวลา (timestamptz) — วันที่ยกเลิก/กลับรายการ */
const bkkDay = (d: Date | null | undefined) =>
  d ? new Date(d.getTime() + 7 * 3600_000).toISOString().slice(0, 10) : null;

/**
 * review 12 ธ.ค. M2 [DECISION spec/12 §3 — lead 12 ธ.ค. 2569, ย้อนได้; รอ PO/นักบัญชียืนยัน] — ยกเลิก/กลับรายการ**ข้ามงวด**:
 * งวด = [`dateFrom` 00:00, `dateTo` + 1 วัน 00:00) เวลาไทย · เอกสารที่ยกเลิก/กลับรายการ**หลังสิ้นงวด**ยังนับในงวดของวันที่เอกสาร
 * (ส่งออกงวดเดิมซ้ำ = ยอดเดิม) และงวดที่มีวันยกเลิก/กลับรายการได้ **แถวยกเลิก/กลับรายการยอดติดลบ** · ยกเลิกในงวดเดียวกัน = แบบเดิม (D-73)
 */
export function accountingPeriod(range: AccountingRange): { start: Date; end: Date } {
  return {
    start: new Date(range.from.getTime() - 7 * 3600_000),
    end: new Date(range.to.getTime() + 86_400_000 - 7 * 3600_000),
  };
}

/**
 * ผลของเอกสาร 1 ใบต่อยอดของงวด (review 12 ธ.ค. M2) — `docDate` = วันที่เอกสาร · `endedAt` = เวลายกเลิก/กลับรายการ (null = ยังใช้ หรือไม่รู้เวลา)
 * - `counted` นับในยอดงวดนี้ (ยังใช้ หรือยกเลิกหลังสิ้นงวด — `later`)
 * - `excluded` ออกและยกเลิกในงวดเดียวกัน (แถวแยก ไม่นับรวม — D-73)
 * - `reversal` เอกสารของงวดก่อน ยกเลิก/กลับรายการในงวดนี้ (แถวยอดติดลบ) — query เลือกเฉพาะรับชำระที่**บันทึกก่อนเริ่มงวด**
 *   (ลงวันที่ย้อนหลังแล้วบันทึก + กลับรายการในงวดเดียวกัน = ไม่มีแถวในงวดนั้น)
 */
export function accountingEffect(
  range: AccountingRange,
  docDate: Date,
  ended: boolean,
  endedAt: Date | null,
): { effect: 'counted' | 'excluded' | 'reversal'; later: boolean } {
  if (!ended) return { effect: 'counted', later: false };
  if (docDate < range.from) return { effect: 'reversal', later: false };
  const later = !!endedAt && endedAt >= accountingPeriod(range).end;
  return { effect: later ? 'counted' : 'excluded', later };
}

/** D-73 สถานะใบแจ้งหนี้ที่ "ออกแล้วยกเลิก" (มีเลข) — แสดงเป็นแถวเอกสารแยกยอด ไม่นับในยอดรวม */
export const CANCELLED_INVOICE_STATUSES = ['CANCELLED', 'VOIDED'] as const;

/** ใบในชุดรายการขาย: ออกแล้วยังใช้ + ออกแล้วยกเลิก (มีเลข — ร่างที่ยกเลิกไม่มีเลข ไม่อยู่ในไฟล์) */
const SALES_WHERE = {
  OR: [
    { status: { in: [...ISSUED_INVOICE_STATUSES] } },
    { status: { in: [...CANCELLED_INVOICE_STATUSES] }, invoiceNo: { not: null } },
  ],
} satisfies Prisma.InvoiceWhereInput;

/**
 * รับชำระฝั่ง "ลูกค้าหักเรา" ของสรุป WHT (review 12 ธ.ค. M2): `counted` = นับในช่วง (RECORDED หรือกลับรายการหลังสิ้นช่วง) ·
 * `reversals` = รับชำระของช่วงก่อนที่กลับรายการในช่วงนี้ (แถวยอดติดลบ)
 */
function customerWhtWhere(range: AccountingRange) {
  const { start, end } = accountingPeriod(range);
  const inRange = { receivedDate: { gte: range.from, lte: range.to } };
  const counted: Prisma.PaymentWhereInput[] = [
    { status: 'RECORDED', ...inRange },
    { status: 'REVERSED', ...inRange, reversedAt: { gte: end } },
  ];
  const reversals: Prisma.PaymentWhereInput[] = [
    {
      status: 'REVERSED',
      receivedDate: { lt: range.from },
      reversedAt: { gte: start, lt: end },
      // บันทึกก่อนเริ่มช่วง (ลงวันที่ย้อนหลัง + กลับรายการในช่วงเดียวกัน = ไม่มีแถว)
      createdAt: { lt: start },
    },
  ];
  return { counted, reversals, all: [...counted, ...reversals] };
}

/** ประเภทรถร่วมจาก snapshot — ค่าอื่น/ไม่มี = null (ไม่เดาว่าเป็นบุคคลธรรมดา — D-73 review L3) */
export function carrierEntityType(v: string | null | undefined): 'INDIVIDUAL' | 'JURISTIC' | null {
  return v === 'INDIVIDUAL' || v === 'JURISTIC' ? v : null;
}

/**
 * D-73 ฐานที่หักของใบสำคัญจ่าย 1 ใบ = Σ ฐานของอัตรา > 0 จากผลประมาณการ ST6-T08 (คำนวณจากข้อมูลที่ตรึงไว้ — ไม่ใช่คอลัมน์ที่เก็บ)
 * ใช้ได้เฉพาะเมื่อ Σ WHT ของผลประมาณการ = `wht_amount` ที่ตรึง (ข้อมูลชุดเดียวกัน) · ไม่ตรง / ไม่มีผลประมาณการ = null (ไม่เดา — review M1)
 */
export function settlementWhtBase(
  est: {
    byRate: { whtRate: string; buyBaseAmount?: string | null; buyWhtAmount?: string | null }[];
  } | null,
  frozenWht: Prisma.Decimal.Value,
): Prisma.Decimal | null {
  if (!est) return null;
  const wht = est.byRate.reduce((a, b) => a.plus(b.buyWhtAmount ?? 0), new Prisma.Decimal(0));
  if (!wht.eq(frozenWht)) return null;
  return est.byRate
    .filter((b) => new Prisma.Decimal(b.whtRate).gt(0))
    .reduce((a, b) => a.plus(b.buyBaseAmount ?? 0), new Prisma.Decimal(0));
}

/** สิทธิ์เห็นเลขบัตรประชาชนเต็มของรถร่วมบุคคลธรรมดาในไฟล์ส่งออกให้นักบัญชี (D-73) */
export const NATIONAL_ID_SCOPE = 'pii.national_id:read';

/**
 * D-73: ผู้สั่งได้เลขบัตรประชาชนเต็มไหม — ต้องมี `pii.national_id:read` และเป็นคนที่ login (`user`; `dev` = token พัฒนาในเครื่อง)
 * · API key / OAuth client (`client`) **ไม่ได้เสมอ** (สอดคล้อง D-79) · ทีม Innovera เข้าใช้งานแทน (`imp`) ไม่ได้ (PDPA — ทางระมัดระวัง)
 */
export function nationalIdAllowed(
  scopes: readonly string[],
  principalType: string | undefined,
): boolean {
  const pt = principalType ?? 'user';
  return (pt === 'user' || pt === 'dev') && scopeAllows(scopes, NATIONAL_ID_SCOPE);
}

/** ช่วงยาวสุดต่อไฟล์ (1 ปี) — ไตรมาส/เดือนของต้นแบบอยู่ในช่วงนี้ */
export const ACCOUNTING_EXPORT_MAX_DAYS = 366;

/**
 * สิทธิ์อ่านของแต่ละชุด (any-of — ชุดเดียวกับหน้ารายการ `GET /v1/invoices`, `/v1/payments`, `/v1/settlements`)
 * `wht` = อ่านได้ฝั่งใดฝั่งหนึ่ง — ฝั่งผู้รับเหมาต้อง `settlements:read` · ฝั่งลูกค้าต้อง `invoices:read` (ไฟล์มีเฉพาะฝั่งที่อ่านได้)
 */
export const ACCOUNTING_DATASET_SCOPE: Record<AccountingDataset, string[]> = {
  sales: ['invoices:read'],
  receipts: ['invoices:read'],
  settlements: ['settlements:read'],
  wht: ['settlements:read', 'invoices:read'],
};
const canRead = (scopes: readonly string[], d: AccountingDataset) =>
  ACCOUNTING_DATASET_SCOPE[d].some((x) => scopeAllows(scopes, x));

export interface AccountingDatasetCount {
  dataset: AccountingDataset;
  /** เอกสารที่ยังใช้ (นับในยอดรวม) */
  documents: number;
  /** D-73 เอกสารที่ยกเลิก/กลับรายการในงวด (แถวแยก ไม่นับรวม) */
  cancelledDocuments: number;
  rows: number;
}

export interface AccountingRange {
  from: Date;
  to: Date;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
function parseDay(v: string | undefined): Date | null {
  if (!v || !DAY_RE.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v ? null : d;
}

/**
 * อ่านข้อมูลของ "ส่งออกให้นักบัญชี" (ST7-T23) — ทีละหน้าเรียงตาม (วันที่เอกสาร, เลขที่, id) ไฟล์เดิม = ข้อมูลเดิม (deterministic —
 * งวดที่สิ้นแล้วส่งออกซ้ำได้ยอดเดิม: การยกเลิก/กลับรายการภายหลังไปอยู่ในงวดที่ยกเลิกเป็นแถวยอดติดลบ — `accountingEffect`)
 * อ่านภายใต้ RLS ของ tenant ใน transaction ของคำขอ/งาน (`db.tx`) · แต่ละเอกสาร = แถวเอกสาร 1 แถว + แถวรายการ
 */
@Injectable()
export class AccountingExportService {
  constructor(
    private readonly db: DbService,
    private readonly settlements: SettlementsService,
    private readonly adapters: FileExportAdapterRegistry,
    private readonly carriers: CarriersService,
  ) {}

  /** เลขบัตรประชาชนเต็มของรถร่วม (เฉพาะผู้สั่งที่ได้สิทธิ์ — `nationalIdAllowed`) · ไม่ได้สิทธิ์ = map ว่าง */
  private async nationalIds(carrierIds: string[]): Promise<Map<string, string>> {
    const ctx = requestContext.require();
    if (!nationalIdAllowed(ctx.scopes ?? [], ctx.principalType)) return new Map();
    return this.carriers.nationalIds(carrierIds);
  }

  /** ตรวจช่วงวันที่ + รูปแบบไฟล์ (422 ตอนสั่ง — ไม่ใช่ตอนงานล้ม) */
  check(q: AccountingExportQuery, dataset?: AccountingDataset): AccountingRange {
    const from = parseDay(q.dateFrom);
    const to = parseDay(q.dateTo);
    const errors = [];
    if (!from)
      errors.push({ field: 'dateFrom', code: 'isDate', message: 'dateFrom must be YYYY-MM-DD' });
    if (!to) errors.push({ field: 'dateTo', code: 'isDate', message: 'dateTo must be YYYY-MM-DD' });
    if (from && to && from > to)
      errors.push({ field: 'dateTo', code: 'range', message: 'dateTo must be ≥ dateFrom' });
    if (from && to && (to.getTime() - from.getTime()) / 86_400_000 + 1 > ACCOUNTING_EXPORT_MAX_DAYS)
      errors.push({
        field: 'dateTo',
        code: 'range',
        message: `range must be ≤ ${ACCOUNTING_EXPORT_MAX_DAYS} days`,
      });
    if (dataset && !this.adapters.resolve(q.template, dataset))
      errors.push({
        field: 'template',
        code: 'isIn',
        message: `unknown template ${q.template ?? '(default)'} for ${dataset}`,
      });
    if (errors.length) throw new ProblemException('validation_failed', undefined, errors);
    return { from: from!, to: to! };
  }

  /**
   * ชุด "รายการขาย": ใบแจ้งหนี้ที่ออกแล้ว วันที่ออกอยู่ในช่วง — ใบที่ยังใช้ (แถวเอกสาร + แถวรายการ) และ (D-73) ใบที่ออกในช่วงแล้ว
   * ยกเลิก**ในช่วงเดียวกัน** (มีเลข — แถวเอกสารอย่างเดียว ยอดตามที่ออกอยู่ในคอลัมน์ยกเลิก)
   * review 12 ธ.ค. M2: ใบที่ยกเลิกหลังสิ้นช่วง = ยังนับในช่วงนี้ (แถวเอกสาร + รายการ ณ วันยกเลิก) · ใบของช่วงก่อนที่ยกเลิกในช่วงนี้ =
   * แถวยกเลิกยอดติดลบ (`level` cancellation / cancellation-line)
   */
  async salesRows(q: AccountingExportQuery, page: ExportPage): Promise<AccountingSalesRow[]> {
    const range = this.check(q, 'sales');
    const { from, to } = range;
    const { start, end } = accountingPeriod(range);
    const tx = this.db.tx;
    const last = page.after
      ? await tx.invoice.findUnique({
          where: { id: page.after },
          select: { issueDate: true, invoiceNo: true },
        })
      : null;
    const rows = await tx.invoice.findMany({
      where: {
        AND: [
          SALES_WHERE,
          {
            OR: [
              { issueDate: { gte: from, lte: to } },
              // ใบของช่วงก่อน ยกเลิกในช่วงนี้ → แถวยกเลิก (ยอดติดลบ)
              {
                status: { in: [...CANCELLED_INVOICE_STATUSES] },
                issueDate: { lt: from },
                cancelledAt: { gte: start, lt: end },
              },
            ],
          },
          ...(last && page.after
            ? [
                {
                  OR: [
                    { issueDate: { gt: last.issueDate! } },
                    { issueDate: last.issueDate, invoiceNo: { gt: last.invoiceNo! } },
                    {
                      issueDate: last.issueDate,
                      invoiceNo: last.invoiceNo,
                      id: { gt: page.after },
                    },
                  ],
                },
              ]
            : []),
        ],
      },
      orderBy: [{ issueDate: 'asc' }, { invoiceNo: 'asc' }, { id: 'asc' }],
      take: page.take,
      include: {
        ...CANONICAL_INVOICE_INCLUDE,
        // ใบที่ยกเลิก: บรรทัดหยุดนับแล้ว (trigger 0144 — `released_with_invoice` = บรรทัดของเอกสาร ณ วันยกเลิก)
        lines: {
          ...CANONICAL_INVOICE_INCLUDE.lines,
          where: { OR: [{ active: true }, { releasedWithInvoice: true }] },
        },
        replaces: { select: { invoiceNo: true } },
      },
    });
    return rows.flatMap((inv) => {
      // ไฟล์ให้นักบัญชีไม่ผูก connector ใด → ไม่มีรหัสลูกค้าฝั่ง ERP
      const doc = canonicalInvoice(inv, null);
      const ended = (CANCELLED_INVOICE_STATUSES as readonly string[]).includes(inv.status);
      const { effect, later } = accountingEffect(range, inv.issueDate!, ended, inv.cancelledAt);
      const info = ended ? { date: bkkDay(inv.cancelledAt), reason: inv.cancelReason } : null;
      const base = {
        id: encodeId('invoice', inv.id),
        doc,
        status: inv.status,
        cancelled: effect === 'counted' ? null : info,
        cancelledLater: later ? info : null,
        issuerName: inv.issuingCompany?.legalName ?? null,
        replacesNumber: inv.replaces?.invoiceNo ?? null,
      };
      // ยกเลิกในช่วงเดียวกัน: แถวเอกสารอย่างเดียว (ยอดอยู่คอลัมน์ "ไม่นับรวม")
      if (effect === 'excluded') return [{ ...base, level: 'document' as const, line: null }];
      const [docLevel, lineLevel] =
        effect === 'reversal'
          ? (['cancellation', 'cancellation-line'] as const)
          : (['document', 'line'] as const);
      return [
        { ...base, level: docLevel, line: null },
        ...doc.lines.map((line) => ({ ...base, level: lineLevel, line })),
      ];
    });
  }

  /**
   * ชุด "รับชำระ": การรับชำระ วันที่รับอยู่ในช่วง — ที่ยังไม่กลับรายการ (แถวเอกสาร + แถวตัดหนี้) และ (D-73) ที่กลับรายการ/เช็คคืน
   * **ในช่วงเดียวกัน** (แถวเอกสารอย่างเดียว ยอดอยู่ในคอลัมน์กลับรายการ)
   * review 12 ธ.ค. M2: กลับรายการหลังสิ้นช่วง = ยังนับในช่วงนี้ · รับชำระของช่วงก่อนที่กลับรายการในช่วงนี้ = แถวกลับรายการยอดติดลบ
   */
  async receiptRows(q: AccountingExportQuery, page: ExportPage): Promise<AccountingReceiptRow[]> {
    const range = this.check(q, 'receipts');
    const { from, to } = range;
    const { start, end } = accountingPeriod(range);
    const tx = this.db.tx;
    const last = page.after
      ? await tx.payment.findUnique({
          where: { id: page.after },
          select: { receivedDate: true, paymentNo: true },
        })
      : null;
    const rows = await tx.payment.findMany({
      where: {
        AND: [
          { status: { in: ['RECORDED', 'REVERSED'] } },
          {
            OR: [
              { receivedDate: { gte: from, lte: to } },
              // รับชำระของช่วงก่อน กลับรายการ/เช็คคืนในช่วงนี้ → แถวกลับรายการ (ยอดติดลบ)
              // (บันทึกก่อนเริ่มช่วงเท่านั้น — รับชำระลงวันที่ย้อนหลังที่บันทึกและกลับรายการในช่วงเดียวกัน = ไม่เคยอยู่ในไฟล์ใด
              //  จึงไม่มีแถวติดลบ: สุทธิศูนย์ — review รอบ 2)
              {
                status: 'REVERSED',
                receivedDate: { lt: from },
                reversedAt: { gte: start, lt: end },
                createdAt: { lt: start },
              },
            ],
          },
          ...(last && page.after
            ? [
                {
                  OR: [
                    { receivedDate: { gt: last.receivedDate } },
                    { receivedDate: last.receivedDate, paymentNo: { gt: last.paymentNo } },
                    {
                      receivedDate: last.receivedDate,
                      paymentNo: last.paymentNo,
                      id: { gt: page.after },
                    },
                  ],
                },
              ]
            : []),
        ],
      },
      orderBy: [{ receivedDate: 'asc' }, { paymentNo: 'asc' }, { id: 'asc' }],
      take: page.take,
      include: {
        customer: { select: { code: true, legalName: true } },
        allocations: {
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          include: { invoice: { select: { invoiceNo: true } } },
        },
      },
    });
    return rows.flatMap((p) => {
      const allocated = p.allocations.reduce((a, x) => a.plus(x.amount), new Prisma.Decimal(0));
      const payment = {
        id: p.id,
        number: p.paymentNo,
        receivedDate: ymd(p.receivedDate)!,
        customer: { code: p.customer.code, legalName: p.customer.legalName },
        method: p.method,
        reference: p.reference,
        cheque: {
          number: p.chequeNo,
          bank: p.chequeBank,
          date: ymd(p.chequeDate),
          status: p.chequeStatus,
        },
        whtCertificateNo: p.whtCertificateNo,
        amountReceived: money(p.amountReceived),
        whtAmount: money(p.whtAmount),
        feeAmount: money(p.feeAmount),
        differenceAmount: money(p.differenceAmount),
        differenceReason: p.differenceReason,
        allocatedTotal: allocated.toFixed(2),
      };
      const id = encodeId('payment', p.id);
      const ended = p.status === 'REVERSED';
      const { effect, later } = accountingEffect(range, p.receivedDate, ended, p.reversedAt);
      const info = ended ? { date: bkkDay(p.reversedAt), reason: p.reverseReason } : null;
      const head = {
        id,
        payment,
        status: p.status,
        reversed: effect === 'counted' ? null : info,
        reversedLater: later ? info : null,
      };
      // กลับรายการในช่วงเดียวกัน: แถวเอกสารอย่างเดียว (ยอดอยู่คอลัมน์ "ไม่นับรวม")
      if (effect === 'excluded') return [{ ...head, level: 'document' as const, allocation: null }];
      const [docLevel, lineLevel] =
        effect === 'reversal'
          ? (['cancellation', 'cancellation-line'] as const)
          : (['document', 'line'] as const);
      return [
        { ...head, level: docLevel, allocation: null },
        ...p.allocations.map((a, i) => ({
          ...head,
          level: lineLevel,
          allocation: {
            lineNo: i + 1,
            invoiceNumber: a.invoice.invoiceNo,
            amount: money(a.amount),
            whtAmount: money(a.whtAmount),
          },
        })),
      ];
    });
  }

  /** ชุด "จ่ายรถร่วม": ใบสำคัญจ่ายที่บันทึกจ่ายแล้ว วันที่จ่ายอยู่ในช่วง */
  async settlementRows(
    q: AccountingExportQuery,
    page: ExportPage,
  ): Promise<AccountingSettlementRow[]> {
    const { from, to } = this.check(q, 'settlements');
    const tx = this.db.tx;
    const last = page.after
      ? await tx.carrierSettlement.findUnique({
          where: { id: page.after },
          select: { paidDate: true, settlementNo: true },
        })
      : null;
    const rows = await tx.carrierSettlement.findMany({
      where: {
        status: 'PAID',
        paidDate: { gte: from, lte: to },
        ...(last && page.after
          ? {
              OR: [
                { paidDate: { gt: last.paidDate! } },
                { paidDate: last.paidDate, settlementNo: { gt: last.settlementNo! } },
                {
                  paidDate: last.paidDate,
                  settlementNo: last.settlementNo,
                  id: { gt: page.after },
                },
              ],
            }
          : {}),
      },
      orderBy: [{ paidDate: 'asc' }, { settlementNo: 'asc' }, { id: 'asc' }],
      take: page.take,
      select: { ...CANONICAL_SETTLEMENT_SELECT, payingCompany: { select: { legalName: true } } },
    });
    const out: AccountingSettlementRow[] = [];
    const nid = await this.nationalIds(rows.map((r) => r.carrierId));
    for (const row of rows) {
      // DTO ตัวเดียวกับ `GET /v1/settlements/{id}` (ผลประมาณการ WHT + บรรทัด) → canonical ชุดเดียวกับที่ส่ง ERP
      const dto = await this.settlements.get(row.id);
      const doc = canonicalSettlement(dto, row);
      // เลขเต็มเฉพาะที่ snapshot ระบุ INDIVIDUAL ชัด (canonical ตีประเภทไม่รู้เป็นบุคคล — ไม่ใช้ตัดสิน PII)
      const full =
        carrierEntityType(dto.carrier.entityType) === 'INDIVIDUAL'
          ? nid.get(row.carrierId)
          : undefined;
      const base = {
        id: encodeId('settlement', row.id),
        doc,
        payerName: row.payingCompany?.legalName ?? null,
        // canonical ไม่มีเลขบัตรของบุคคล (PDPA) — ไฟล์นักบัญชีใส่เต็มเฉพาะผู้มีสิทธิ์ (D-73) ไม่งั้นเลขท้าย 4 หลัก
        carrierTaxId:
          doc.carrier.entityType === 'JURISTIC'
            ? doc.carrier.taxId
            : (full ?? mask(dto.carrier.taxIdLast4)),
        piiIncluded: !!full,
      };
      out.push({ ...base, level: 'document', line: null });
      for (const line of doc.lines) out.push({ ...base, level: 'line', line });
    }
    return out;
  }

  /**
   * ชุด "สรุปหัก ณ ที่จ่าย (ประมาณการ)" (D-73) — 1 แถวต่อ (ฝั่ง, คู่ค้า) รวม**ค่าที่บันทึกไว้**เท่านั้น (ไม่คำนวณภาษีใหม่):
   * ผู้รับเหมา = ใบสำคัญจ่าย PAID (วันที่จ่ายในช่วง, `wht_amount` ตรึง > 0) · ลูกค้า = รับชำระที่นับในช่วง (วันที่รับในช่วง, `wht_amount` > 0 —
   * RECORDED หรือกลับรายการหลังสิ้นช่วง) + (review 12 ธ.ค. M2) แถว**กลับรายการของงวดก่อน**ยอดติดลบ ต่อลูกค้า (รับชำระของช่วงก่อนที่กลับรายการในช่วงนี้)
   * แสดงเฉพาะฝั่งที่ผู้สั่งอ่านได้ · อ่านครั้งเดียวทั้งชุด (spec `single`) — ไม่ใช่แบบ ภ.ง.ด. / 50 ทวิ (ออกที่ระบบบัญชี D-54/D-58)
   */
  async whtRows(q: AccountingExportQuery, page: ExportPage): Promise<AccountingWhtRow[]> {
    const range = this.check(q, 'wht');
    const { from, to } = range;
    const tx = this.db.tx;
    const scopes = requestContext.require().scopes ?? [];
    const out: AccountingWhtRow[] = [];
    const byCode = (a: AccountingWhtRow, b: AccountingWhtRow) =>
      (a.code ?? '').localeCompare(b.code ?? '') || a.name.localeCompare(b.name, 'th');

    if (scopeAllows(scopes, 'settlements:read')) {
      const rows = await tx.carrierSettlement.findMany({
        where: { status: 'PAID', paidDate: { gte: from, lte: to }, whtAmount: { gt: 0 } },
        orderBy: [{ paidDate: 'asc' }, { settlementNo: 'asc' }, { id: 'asc' }],
        select: { id: true, carrierId: true, whtAmount: true },
      });
      const nid = await this.nationalIds(rows.map((r) => r.carrierId));
      const groups = new Map<string, AccountingWhtRow & { base: Prisma.Decimal | null }>();
      for (const r of rows) {
        // ผลประมาณการ ST6-T08 ตัวเดียวกับหน้าใบสำคัญจ่าย/canonical (แบบยื่น + ฐานต่ออัตรา) — ไม่คำนวณใหม่
        const s = await this.settlements.get(r.id);
        const est = s.whtEstimate;
        const base = settlementWhtBase(est, r.whtAmount!);
        const entityType = carrierEntityType(s.carrier.entityType);
        const full = entityType === 'INDIVIDUAL' ? nid.get(r.carrierId) : undefined;
        // ข้อมูลรถร่วม = snapshot ของใบล่าสุดในงวด (ใบเรียงตามวันที่จ่าย)
        const g = groups.get(r.carrierId) ?? {
          id: `carrier:${r.carrierId}`,
          side: 'carrier' as const,
          code: null,
          name: '',
          entityType: null,
          taxId: null,
          branchCode: null,
          forms: [],
          documents: 0,
          baseAmount: null,
          whtAmount: '0.00',
          piiIncluded: false,
          base: new Prisma.Decimal(0),
        };
        g.code = s.carrier.code;
        g.name = s.carrier.legalName;
        // ประเภทไม่รู้ (snapshot เก่า) = ว่าง — ไม่เดาว่าเป็นบุคคล · เลขยังแสดงแบบปิดไว้ (เลขเต็มเฉพาะ INDIVIDUAL ที่มีสิทธิ์)
        g.entityType = entityType;
        g.taxId =
          entityType === 'JURISTIC' ? s.carrier.taxId : (full ?? mask(s.carrier.taxIdLast4));
        g.piiIncluded = !!full;
        g.branchCode = s.carrier.branchCode;
        if (est?.form && !g.forms.includes(est.form)) g.forms = [...g.forms, est.form].sort();
        g.documents += 1;
        g.whtAmount = new Prisma.Decimal(g.whtAmount).plus(r.whtAmount!).toFixed(2);
        // ใบใดไม่มีผลประมาณการ หรือ WHT ของผลประมาณการไม่ตรงยอดที่ตรึง → ฐานของคู่ค้านี้ไม่ครบ = ว่าง (ไม่เดา)
        g.base = g.base && base ? g.base.plus(base) : null;
        groups.set(r.carrierId, g);
      }
      out.push(
        ...[...groups.values()]
          .map(({ base, ...g }) => ({ ...g, baseAmount: base ? base.toFixed(2) : null }))
          .sort(byCode),
      );
    }

    if (scopeAllows(scopes, 'invoices:read')) {
      const pays = await tx.payment.findMany({
        where: { whtAmount: { gt: 0 }, OR: customerWhtWhere(range).all },
        orderBy: [{ receivedDate: 'asc' }, { paymentNo: 'asc' }, { id: 'asc' }],
        select: {
          customerId: true,
          whtAmount: true,
          receivedDate: true,
          customer: { select: { code: true, legalName: true, taxId: true, branchCode: true } },
        },
      });
      const groups = new Map<string, AccountingWhtRow>();
      const reversals = new Map<string, AccountingWhtRow>();
      for (const p of pays) {
        // วันที่รับก่อนช่วง = รับชำระของงวดก่อนที่กลับรายการในช่วงนี้ (เงื่อนไขของ query) → แถวกลับรายการ ยอดติดลบ
        const reversal = p.receivedDate < from;
        const into = reversal ? reversals : groups;
        const g = into.get(p.customerId) ?? {
          id: `${reversal ? 'customer-reversal' : 'customer'}:${p.customerId}`,
          side: 'customer' as const,
          reversal,
          code: p.customer.code,
          name: p.customer.legalName,
          entityType: null,
          taxId: p.customer.taxId,
          branchCode: p.customer.branchCode,
          // แบบยื่น/ฐานของฝั่งลูกค้าไม่ได้เก็บในระบบ — [OPEN] spec/12 §3 แถว ST7-T23 (ไม่คำนวณเอง)
          forms: [],
          documents: 0,
          baseAmount: null,
          whtAmount: '0.00',
          piiIncluded: false,
        };
        g.documents += 1;
        g.whtAmount = new Prisma.Decimal(g.whtAmount)
          .plus(reversal ? p.whtAmount.negated() : p.whtAmount)
          .toFixed(2);
        into.set(p.customerId, g);
      }
      out.push(...[...groups.values()].sort(byCode), ...[...reversals.values()].sort(byCode));
    }
    return out.slice(0, page.take);
  }

  /** จำนวนเอกสาร/แถวต่อชุดที่ผู้เรียกมีสิทธิ์ (dialog "ส่งออกให้นักบัญชี" — ไฟล์ที่จะได้) */
  async summary(
    q: AccountingExportQuery,
    scopes: readonly string[],
  ): Promise<AccountingDatasetCount[]> {
    const range = this.check(q);
    const { from, to } = range;
    const { start, end } = accountingPeriod(range);
    const tx = this.db.tx;
    const out: AccountingDatasetCount[] = [];
    for (const dataset of ACCOUNTING_DATASETS) {
      if (!canRead(scopes, dataset)) continue;
      if (!this.adapters.resolve(q.template, dataset)) continue;
      let documents = 0;
      let cancelledDocuments = 0;
      let rows = 0;
      if (dataset === 'sales') {
        // review 12 ธ.ค. M2: นับตาม `accountingEffect` — ยังใช้ + ยกเลิกหลังสิ้นช่วง = นับ · ยกเลิกในช่วง + ยกเลิกของงวดก่อน = แถวแยก
        const inRange = { issueDate: { gte: from, lte: to } };
        const dead = { status: { in: [...CANCELLED_INVOICE_STATUSES] }, invoiceNo: { not: null } };
        const live = { status: { in: [...ISSUED_INVOICE_STATUSES] }, ...inRange };
        const later = { ...dead, ...inRange, cancelledAt: { gte: end } };
        const prior = { ...dead, issueDate: { lt: from }, cancelledAt: { gte: start, lt: end } };
        const same = {
          ...dead,
          ...inRange,
          OR: [{ cancelledAt: null }, { cancelledAt: { lt: end } }],
        };
        documents =
          (await tx.invoice.count({ where: live })) + (await tx.invoice.count({ where: later }));
        const priorDocs = await tx.invoice.count({ where: prior });
        cancelledDocuments = (await tx.invoice.count({ where: same })) + priorDocs;
        const lines =
          (await tx.invoiceLine.count({ where: { active: true, invoice: live } })) +
          (await tx.invoiceLine.count({
            where: { releasedWithInvoice: true, invoice: { OR: [later, prior] } },
          }));
        rows = documents + lines + cancelledDocuments;
      } else if (dataset === 'receipts') {
        const inRange = { receivedDate: { gte: from, lte: to } };
        const live = { status: 'RECORDED' as const, ...inRange };
        const later = { status: 'REVERSED' as const, ...inRange, reversedAt: { gte: end } };
        const prior = {
          status: 'REVERSED' as const,
          receivedDate: { lt: from },
          reversedAt: { gte: start, lt: end },
          createdAt: { lt: start },
        };
        const same = {
          status: 'REVERSED' as const,
          ...inRange,
          OR: [{ reversedAt: null }, { reversedAt: { lt: end } }],
        };
        documents = await tx.payment.count({ where: { OR: [live, later] } });
        cancelledDocuments = await tx.payment.count({ where: { OR: [same, prior] } });
        const lines = await tx.paymentAllocation.count({
          where: { payment: { OR: [live, later, prior] } },
        });
        rows = documents + lines + cancelledDocuments;
      } else if (dataset === 'settlements') {
        const where = { status: 'PAID', paidDate: { gte: from, lte: to } };
        documents = await tx.carrierSettlement.count({ where });
        const lines = await tx.settlementLine.count({
          where: { voidedAt: null, settlement: where },
        });
        rows = documents + lines;
      } else {
        // สรุป WHT: เอกสาร = ใบที่มี WHT · แถว = จำนวนคู่ค้า (ฝั่งที่อ่านได้)
        if (scopeAllows(scopes, 'settlements:read')) {
          const where = {
            status: 'PAID',
            paidDate: { gte: from, lte: to },
            whtAmount: { gt: 0 },
          };
          documents += await tx.carrierSettlement.count({ where });
          rows += (await tx.carrierSettlement.groupBy({ by: ['carrierId'], where })).length;
        }
        if (scopeAllows(scopes, 'invoices:read')) {
          const w = customerWhtWhere({ from, to });
          const counted = { whtAmount: { gt: 0 }, OR: w.counted };
          const reversed = { whtAmount: { gt: 0 }, OR: w.reversals };
          documents += await tx.payment.count({ where: counted });
          rows += (await tx.payment.groupBy({ by: ['customerId'], where: counted })).length;
          // แถวกลับรายการของงวดก่อน (ยอดติดลบ) — 1 แถวต่อลูกค้า
          cancelledDocuments += await tx.payment.count({ where: reversed });
          rows += (await tx.payment.groupBy({ by: ['customerId'], where: reversed })).length;
        }
      }
      out.push({ dataset, documents, cancelledDocuments, rows });
    }
    return out;
  }
}
