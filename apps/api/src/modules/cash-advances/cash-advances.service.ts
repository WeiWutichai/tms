import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  CashAdvance,
  CashAdvanceExpense,
  CashAdvanceMovement,
  CashAdvanceReview,
  StoredDocument,
} from '@prisma/client';
import {
  cashAdvanceBalance,
  cashAdvanceNext,
  checkCashAdvanceMovement,
  satangFromDecimal,
  type CashAdvanceAction,
  type CashAdvanceExpenseStatus,
  type CashAdvanceStatus,
} from '@tms/domain';
import { AuditService } from '../../audit/audit.service';
import { sameHuman } from '../../common/actors';
import { Clock } from '../../common/clock';
import { encodeId, tryDecodeId } from '../../common/ids';
import { ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { DbService } from '../../db/db.service';
import { cleanLine } from '../master/master-kit';
import { readyDocumentDto } from '../documents/documents.controller';
import { issueNumber } from '../sequences/sequences.service';
import type {
  CashAdvanceCategory,
  CashAdvanceDto,
  CashAdvanceListQuery,
  CashAdvancePageDto,
  CashAdvanceSummaryDto,
  CashAdvanceSummaryRowDto,
  CreateCashAdvanceDto,
  CreateCashAdvanceMovementDto,
  SubmitCashAdvanceDto,
} from './cash-advance.dto';

/** audit entity — `advance` อยู่ในรายการที่ retention ไม่ลบอยู่แล้ว (AUDIT_PROTECTED_ENTITY_TYPES) */
const ENTITY = 'advance';
/** ชนิดไฟล์ใบเสร็จ (POST /v1/documents kind) — ชุดเดียวกับค่าใช้จ่ายหน้างาน */
const RECEIPT_KIND = 'RECEIPT';
const EXPENSE_ENTITY = 'cash_advance_expense';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Full = CashAdvance & {
  movements: CashAdvanceMovement[];
  expenses: (CashAdvanceExpense & { receiptDocument: StoredDocument | null })[];
  reviews: CashAdvanceReview[];
};
const INCLUDE = {
  movements: { orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }] },
  expenses: {
    include: { receiptDocument: true },
    orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }],
  },
  reviews: { orderBy: [{ decidedAt: 'asc' as const }, { id: 'asc' as const }] },
};

const field422 = (field: string, code: string, message: string) =>
  new ProblemException('validation_failed', undefined, [{ field, code, message }]);
const badState = (status: string) =>
  new ProblemException('invalid_state_transition', undefined, undefined, { status });
const day = (d: Date) => d.toISOString().slice(0, 10);

/** ค่าใช้จ่ายที่ผูกจากแหล่งอื่น (P2D-ST5-T06 `fuel_log` / แอป M15) — อินเทอร์เฟซให้งานถัดไปเรียก (ไม่มี route) */
export interface LinkedExpenseInput {
  cashAdvanceId: string;
  source: 'FUEL_LOG' | 'DRIVER_APP';
  /** id ของแถวต้นทาง (เช่น fuel_log.id) — 1 แถวต้นทางผูกได้ครั้งเดียว */
  sourceRefId: string;
  category: CashAdvanceCategory;
  amount: string;
  receiptDocumentId?: string | null;
  /** สถานะตามการอนุมัติของต้นทาง (ค่าเริ่ม PENDING) */
  status?: Exclude<CashAdvanceExpenseStatus, 'VOIDED'>;
  /**
   * P2D-ST5-T06 ไฟล์ใบเสร็จเป็นของแถวต้นทางอยู่แล้ว (เช่น fuel_log) — อ้างไฟล์เดียวกันโดยไม่ย้ายเจ้าของไฟล์
   * (ต้นทางตรวจไฟล์เองแล้ว) · false/ไม่ส่ง = ตรวจ + ผูกไฟล์กับรายการนี้ตามเดิม
   */
  receiptOwnedBySource?: boolean;
}

/** P2D-ST5-T06 ตรวจหมวดของรายการเคลียร์ (throw ProblemException เมื่อไม่ผ่าน) */
export type ClearingCheckHook = (x: {
  advance: CashAdvance;
  categories: string[];
}) => Promise<void>;

/**
 * P2D-ST5-T06 งานที่ต้องทำตอน "อนุมัติเคลียร์" (ก่อนเปลี่ยนสถานะเงินเบิก — ใน transaction เดียวกัน)
 * ส่งค่าใช้จ่ายที่ยังรอตรวจ ณ ก่อนอนุมัติ (ทุกแหล่ง) — บันทึกน้ำมันใช้สร้าง fuel_log + vehicle_cost ของรายการเคลียร์
 * และอนุมัติบันทึกน้ำมันที่ผูกไว้ (docs/04 F "เคลียร์บิลน้ำมัน = fuel_log + vehicle_cost ในขั้นเดียว")
 */
export type ClearingApprovedHook = (x: {
  advance: CashAdvance;
  pending: CashAdvanceExpense[];
  reason: string;
}) => Promise<void>;

/**
 * เงินเบิกคนขับ (P2D-ST5-T04 — docs/04 F7 Cash advance, E2 M8, E2.3 F7 · ต้นแบบ TMS v4 `adv`)
 * - บันทึกเบิก = สร้าง + จ่าย (PAYOUT) → "เบิกแล้ว" · เลข ADV จาก document_series
 * - ส่งเคลียร์ (รายการค่าใช้จ่าย + ใบเสร็จ) → "รออนุมัติ" · อนุมัติ → "เคลียร์แล้ว" · ตีกลับ → "รอเคลียร์" — เหตุผล + audit ทุกครั้ง;
 *   ผู้ส่งเคลียร์อนุมัติ/ตีกลับเองไม่ได้ (maker-checker แบบ ST4-T13)
 * - คืนส่วนต่าง/จ่ายเพิ่ม = movement REFUND / PAYOUT (คืนบางส่วนได้; ไม่เกินยอดที่ต้องคืน) — ไม่หักค่าเที่ยว (DR-17)
 * - ยอดทุกตัวจาก @tms/domain `cashAdvanceBalance` (สตางค์ bigint) · ไม่มีการลบ
 */
@Injectable()
export class CashAdvancesService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  private readonly approvedHooks: ClearingApprovedHook[] = [];
  private readonly checkHooks: ClearingCheckHook[] = [];

  /**
   * P2D-ST5-T06 ตรวจก่อนส่งเคลียร์ (หมวดของรายการที่กรอกในเว็บ) — เช่น หมวดค่าใช้จ่ายเดินรถต้องหารถได้ (422)
   * เรียกตอนส่งเคลียร์ และก่อนอนุมัติเคลียร์อีกครั้ง (ข้อมูลรถ/เที่ยวอาจเปลี่ยนระหว่างนั้น)
   */
  onClearingCheck(hook: ClearingCheckHook): void {
    this.checkHooks.push(hook);
  }

  private readonly decidedHooks: ((x: {
    advance: CashAdvance;
    action: 'approve' | 'return';
    reason: string;
  }) => Promise<void>)[] = [];

  /** P2D-ST6-T02 หลังอนุมัติ/ตีกลับเคลียร์ (ข้อความ "ผลอนุมัติค่าใช้จ่าย" ถึงคนขับ) — ใน transaction เดียวกัน */
  onClearingDecided(
    hook: (x: {
      advance: CashAdvance;
      action: 'approve' | 'return';
      reason: string;
    }) => Promise<void>,
  ): void {
    this.decidedHooks.push(hook);
  }

  /** P2D-ST5-T06 ลงทะเบียนงานตอนอนุมัติเคลียร์ (บันทึกน้ำมัน — กัน dependency วนระหว่างสองโมดูล) */
  onClearingApproved(hook: ClearingApprovedHook): void {
    this.approvedHooks.push(hook);
  }

  // ---------- read ----------

  async list(q: CashAdvanceListQuery): Promise<CashAdvancePageDto> {
    const limit = q.limit ?? 50;
    const and: object[] = [];
    if (q.status) and.push({ status: { in: q.status.split(',') as CashAdvanceStatus[] } });
    if (q.driverId) and.push({ driverId: tryDecodeId('driver', q.driverId) ?? randomUUID() });
    if (q.tripId) and.push({ tripId: tryDecodeId('trip', q.tripId) ?? randomUUID() });
    if (q.cursor) {
      let c: { k: string; i: string };
      try {
        c = JSON.parse(Buffer.from(q.cursor, 'base64url').toString('utf8')) as typeof c;
        if (Number.isNaN(Date.parse(String(c.k))) || typeof c.i !== 'string' || !UUID_RE.test(c.i))
          throw new Error();
      } catch {
        throw field422('cursor', 'invalid_cursor', 'cursor is invalid');
      }
      const k = new Date(c.k);
      and.push({ OR: [{ createdAt: { lt: k } }, { createdAt: k, id: { lt: c.i } }] });
    }
    const rows = await this.db.tx.cashAdvance.findMany({
      where: { AND: and },
      include: INCLUDE,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const hasMore = rows.length > limit;
    const slice = hasMore ? rows.slice(0, limit) : rows;
    const last = slice[slice.length - 1];
    return {
      data: slice.map((r) => this.row(r)),
      nextCursor:
        hasMore && last
          ? Buffer.from(JSON.stringify({ k: last.createdAt.toISOString(), i: last.id })).toString(
              'base64url',
            )
          : null,
      hasMore,
    };
  }

  async summary(): Promise<CashAdvanceSummaryDto> {
    const tx = this.db.tx;
    const groups = await tx.cashAdvance.groupBy({ by: ['status'], _count: { _all: true } });
    const counts = { PAID: 0, CLEARING: 0, SUBMITTED: 0, CLEARED: 0, CANCELLED: 0 };
    for (const g of groups) counts[g.status] = g._count._all;
    // ยอดเบิกค้าง = Σ เงินที่จ่ายให้คนขับของเงินเบิกที่ยังไม่เคลียร์ (ต้นแบบ: amt ของสถานะ ≠ เคลียร์แล้ว)
    const [s] = await tx.$queryRaw<{ total: string | null }[]>`
      SELECT coalesce(sum(m.amount), 0)::text AS total
        FROM cash_advance_movement m JOIN cash_advance a ON a.id = m.cash_advance_id
       WHERE m.kind = 'PAYOUT' AND a.status IN ('PAID', 'CLEARING', 'SUBMITTED')`;
    return { counts, outstandingAmount: money(s?.total ?? '0') };
  }

  /** จำนวน badge เมนู (ต้นแบบ counts().adv = รอเคลียร์ + รออนุมัติ) */
  badgeCount(): Promise<number> {
    return this.db.tx.cashAdvance.count({ where: { status: { in: ['CLEARING', 'SUBMITTED'] } } });
  }

  async get(id: string, origin: string): Promise<CashAdvanceDto> {
    const r = await this.db.tx.cashAdvance.findUnique({ where: { id }, include: INCLUDE });
    if (!r) throw new ProblemException('not_found');
    return this.dto(r, origin);
  }

  // ---------- create (บันทึกเบิก + จ่าย) ----------

  async create(input: CreateCashAdvanceDto, origin: string): Promise<CashAdvanceDto> {
    const tx = this.db.tx;
    const ctx = requestContext.require();
    const amount = satangFromDecimal(input.amount);
    if (amount <= 0n) throw field422('amount', 'out_of_range', 'amount must be > 0');
    const d = new Date(`${input.advanceDate}T00:00:00Z`);
    if (Number.isNaN(d.getTime()) || day(d) !== input.advanceDate)
      throw field422('advanceDate', 'invalid_date', 'advanceDate is not a real date');
    // วันที่เบิกห้ามเกินวันนี้ (เวลาไทย) — เงินจ่ายตอนบันทึก
    if (input.advanceDate > bangkokDay(this.clock.now()))
      throw field422('advanceDate', 'in_future', 'advanceDate cannot be in the future');
    const driverId = tryDecodeId('driver', input.driverId);
    const driver = driverId
      ? await tx.driver.findFirst({ where: { id: driverId, deletedAt: null } })
      : null;
    if (!driver) throw field422('driverId', 'invalid_reference', 'driver not found');
    // คนขับรถร่วม = เงินเบิกเป็นรายการหักใน settlement ของรถร่วม (F6) ไม่ใช่ที่นี่ [DECISION spec/12 §3 แถว P2D-ST5-T04]
    if (driver.employmentType === 'CARRIER_DRIVER')
      throw field422('driverId', 'driver_not_employee', 'carrier drivers cannot receive advances');
    if (driver.status === 'INACTIVE')
      throw field422('driverId', 'driver_inactive', 'driver is inactive');
    let trip: {
      id: string;
      tripNo: string | null;
      status: string;
      driverId: string | null;
      reliefDriverId: string | null;
    } | null = null;
    if (input.tripId) {
      const tripId = tryDecodeId('trip', input.tripId);
      trip = tripId
        ? await tx.trip.findUnique({
            where: { id: tripId },
            select: { id: true, tripNo: true, status: true, driverId: true, reliefDriverId: true },
          })
        : null;
      if (!trip) throw field422('tripId', 'invalid_reference', 'trip not found');
      // เบิกต่อเที่ยว = เที่ยวของคนขับคนนี้ (คนขับหลักหรือสำรอง)
      if (trip.driverId !== driver.id && trip.reliefDriverId !== driver.id)
        throw field422('tripId', 'trip_driver_mismatch', 'trip is not assigned to this driver');
      if (trip.status === 'CANCELLED')
        throw field422('tripId', 'trip_cancelled', 'trip is cancelled');
    }
    const advanceNo = await this.issueAdvanceNo(ctx.tenantId!);
    const actor = ctx.actorId ?? null;
    const row = await tx.cashAdvance.create({
      data: {
        tenantId: ctx.tenantId!,
        advanceNo,
        driverId: driver.id,
        driverNameSnapshot: driver.name,
        tripId: trip?.id ?? null,
        tripNoSnapshot: trip?.tripNo ?? null,
        advanceDate: new Date(`${input.advanceDate}T00:00:00Z`),
        purpose: input.purpose?.trim() || null,
        createdBy: actor,
        movements: {
          create: {
            tenantId: ctx.tenantId!,
            kind: 'PAYOUT',
            amount: input.amount,
            method: input.method,
            paidAt: this.clock.now(),
            reference: input.reference?.trim() || null,
            createdBy: actor,
          },
        },
      },
    });
    await this.audit.record({
      action: 'cash_advance.created',
      entityType: ENTITY,
      entityId: row.id,
      after: {
        advanceNo,
        driverId: driver.id,
        tripId: trip?.id ?? null,
        advanceDate: input.advanceDate,
        amount: input.amount,
        method: input.method,
        status: 'PAID',
      },
    });
    return this.get(row.id, origin);
  }

  // ---------- ส่งเคลียร์ ----------

  async submit(
    id: string,
    input: SubmitCashAdvanceDto,
    expected: number | undefined,
    origin: string,
  ): Promise<CashAdvanceDto> {
    const tx = this.db.tx;
    const ctx = requestContext.require();
    const a = await this.lock(id, expected);
    const to = this.next(a.status, 'submit');
    const current = await tx.cashAdvanceExpense.findMany({
      where: { cashAdvanceId: id, status: { not: 'VOIDED' } },
    });
    const manual = new Map(current.filter((e) => e.source === 'MANUAL').map((e) => [e.id, e]));
    const errors: { field: string; code: string; message: string }[] = [];
    const seen = new Set<string>();
    const wanted = input.expenses.map((e, i) => {
      const f = `expenses[${i}]`;
      const amt = satangFromDecimal(e.amount);
      if (amt <= 0n)
        errors.push({ field: `${f}.amount`, code: 'out_of_range', message: 'amount must be > 0' });
      let existing: CashAdvanceExpense | undefined;
      if (e.id) {
        const eid = tryDecodeId('cashAdvanceExpense', e.id);
        existing = eid ? manual.get(eid) : undefined;
        if (!existing || seen.has(existing.id))
          errors.push({
            field: `${f}.id`,
            code: 'invalid_reference',
            message: 'expense not found',
          });
        else seen.add(existing.id);
      }
      let docId: string | null = null;
      if (e.receiptDocumentId) {
        docId = tryDecodeId('document', e.receiptDocumentId);
        if (!docId)
          errors.push({
            field: `${f}.receiptDocumentId`,
            code: 'not_found',
            message: 'document not found',
          });
      }
      return { input: e, existing, docId, f };
    });
    const linkedActive = current.filter((e) => e.source !== 'MANUAL' && e.status !== 'REJECTED');
    if (!wanted.length && !linkedActive.length)
      errors.push({
        field: 'expenses',
        code: 'expenses_required',
        message: 'at least one expense is required',
      });
    if (errors.length) throw new ProblemException('validation_failed', undefined, errors);
    for (const hook of this.checkHooks)
      await hook({ advance: a, categories: wanted.map((w) => w.input.category) });

    // ใบเสร็จ: อัปโหลดเสร็จ, ชนิด RECEIPT, ยังไม่ผูกกับรายการอื่น (หรือผูกกับรายการเดิมของตัวเอง)
    for (const w of wanted)
      if (w.docId) await this.checkReceipt(`${w.f}.receiptDocumentId`, w.docId, w.existing?.id);

    const actor = ctx.actorId ?? null;
    const now = this.clock.now();
    // รายการ MANUAL เดิมที่ไม่อยู่ในชุด → VOIDED (เก็บประวัติ ไม่ลบ)
    const snap = (e: CashAdvanceExpense) => ({
      id: encodeId('cashAdvanceExpense', e.id),
      category: e.category,
      amount: e.amount.toFixed(2),
      receiptDocumentId: e.receiptDocumentId,
    });
    const before = [...manual.values()].map(snap);
    for (const e of manual.values()) {
      if (seen.has(e.id)) continue;
      // ปลดใบเสร็จ — ไฟล์นำไปใช้กับรายการใหม่ได้ (ค่าเดิมอยู่ใน audit `before`)
      await this.unbindReceipt(e);
      await tx.cashAdvanceExpense.update({
        where: { id: e.id },
        data: {
          status: 'VOIDED',
          voidedBy: actor,
          voidedAt: now,
          voidReason: 'แทนที่ด้วยรายการชุดใหม่ตอนส่งเคลียร์',
          version: { increment: 1 },
        },
      });
    }
    const after: {
      id: string;
      category: string;
      amount: string;
      receiptDocumentId: string | null;
    }[] = [];
    for (const w of wanted) {
      const data = {
        category: w.input.category,
        amount: w.input.amount,
        note: w.input.note?.trim() || null,
        status: 'PENDING',
      };
      let lineId: string;
      if (w.existing) {
        // ใบเสร็จเดิมที่ถูกเปลี่ยน/เอาออก → ปลดผูกไฟล์เดิม (ไฟล์ยังอยู่)
        if (w.existing.receiptDocumentId && w.existing.receiptDocumentId !== w.docId)
          await this.unbindReceipt(w.existing);
        await tx.cashAdvanceExpense.update({
          where: { id: w.existing.id },
          data: { ...data, version: { increment: 1 } },
        });
        lineId = w.existing.id;
      } else {
        lineId = randomUUID();
        await tx.cashAdvanceExpense.create({
          data: {
            id: lineId,
            tenantId: ctx.tenantId!,
            cashAdvanceId: id,
            ...data,
            source: 'MANUAL',
            createdBy: actor,
          },
        });
      }
      if (w.docId && w.existing?.receiptDocumentId !== w.docId)
        await this.bindReceipt(`${w.f}.receiptDocumentId`, w.docId, lineId);
      after.push({
        id: encodeId('cashAdvanceExpense', lineId),
        category: w.input.category,
        amount: w.input.amount,
        receiptDocumentId: w.docId,
      });
    }
    await tx.cashAdvance.update({
      where: { id },
      data: { status: to, submittedBy: actor, submittedAt: now, version: { increment: 1 } },
    });
    await this.audit.record({
      action: 'cash_advance.submitted',
      entityType: ENTITY,
      entityId: id,
      before: { status: a.status, expenses: before },
      after: { status: to, expenses: after },
    });
    return this.get(id, origin);
  }

  // ---------- อนุมัติ / ตีกลับ ----------

  async decide(
    id: string,
    action: 'approve' | 'return',
    reason: string,
    expected: number | undefined,
    origin: string,
  ): Promise<CashAdvanceDto> {
    const tx = this.db.tx;
    const ctx = requestContext.require();
    const a = await this.lock(id, expected);
    const to = this.next(a.status, action);
    // maker-checker: ผู้ส่งเคลียร์ (รวม API key ของผู้นั้น) อนุมัติ/ตีกลับเองไม่ได้
    if (await sameHuman(tx, a.submittedBy, ctx.actorId))
      throw new ProblemException('self_approval_forbidden');
    const actor = ctx.actorId ?? 'unknown';
    const now = this.clock.now();
    if (action === 'approve') {
      const pending = await tx.cashAdvanceExpense.findMany({
        where: { cashAdvanceId: id, status: 'PENDING' },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      // อนุมัติรายการที่กรอกในเว็บ — รายการจากแหล่งอื่นตามการอนุมัติของต้นทาง (T06: hook อนุมัติบันทึกน้ำมันที่ผูกไว้)
      await tx.cashAdvanceExpense.updateMany({
        where: { cashAdvanceId: id, source: 'MANUAL', status: 'PENDING' },
        data: { status: 'APPROVED', version: { increment: 1 } },
      });
      const manualCats = pending.filter((e) => e.source === 'MANUAL').map((e) => e.category);
      for (const hook of this.checkHooks) await hook({ advance: a, categories: manualCats });
      for (const hook of this.approvedHooks) await hook({ advance: a, pending, reason });
    }
    await tx.cashAdvanceReview.create({
      data: {
        tenantId: ctx.tenantId!,
        cashAdvanceId: id,
        decision: action === 'approve' ? 'APPROVE' : 'RETURN',
        reason,
        decidedBy: actor,
        decidedAt: now,
      },
    });
    await tx.cashAdvance.update({
      where: { id },
      data: {
        status: to,
        decidedBy: actor,
        decidedAt: now,
        decisionReason: reason,
        version: { increment: 1 },
      },
    });
    const after = await this.get(id, origin);
    await this.audit.record({
      action: action === 'approve' ? 'cash_advance.approved' : 'cash_advance.returned',
      entityType: ENTITY,
      entityId: id,
      before: { status: a.status },
      after: { status: to, amounts: after.amounts },
      reason,
    });
    for (const hook of this.decidedHooks) await hook({ advance: a, action, reason });
    return after;
  }

  // ---------- ยกเลิก ----------

  async cancel(
    id: string,
    reason: string,
    expected: number | undefined,
    origin: string,
  ): Promise<CashAdvanceDto> {
    const tx = this.db.tx;
    const ctx = requestContext.require();
    const a = await this.lock(id, expected);
    const to = this.next(a.status, 'cancel');
    // บันทึกผิดเท่านั้น — มีค่าใช้จ่ายหรือการคืนเงินแล้ว = ต้องเคลียร์ตามขั้นตอน
    const [expenses, refunds, payouts] = await Promise.all([
      tx.cashAdvanceExpense.count({ where: { cashAdvanceId: id, status: { not: 'VOIDED' } } }),
      tx.cashAdvanceMovement.count({ where: { cashAdvanceId: id, kind: 'REFUND' } }),
      tx.cashAdvanceMovement.count({ where: { cashAdvanceId: id, kind: 'PAYOUT' } }),
    ]);
    if (expenses > 0 || refunds > 0 || payouts > 1)
      throw new ProblemException(
        'invalid_state_transition',
        undefined,
        [
          {
            field: 'status',
            code: 'has_activity',
            message: 'advance already has expenses, refunds or top-ups',
          },
        ],
        { status: a.status },
      );
    await tx.cashAdvance.update({
      where: { id },
      data: {
        status: to,
        cancelledBy: ctx.actorId ?? null,
        cancelledAt: this.clock.now(),
        cancelReason: reason,
        version: { increment: 1 },
      },
    });
    await this.audit.record({
      action: 'cash_advance.cancelled',
      entityType: ENTITY,
      entityId: id,
      before: { status: a.status },
      after: { status: to },
      reason,
    });
    return this.get(id, origin);
  }

  // ---------- จ่ายเพิ่ม / รับคืน ----------

  async addMovement(
    id: string,
    input: CreateCashAdvanceMovementDto,
    expected: number | undefined,
    origin: string,
    source: 'MANUAL' | 'DRIVER_APP' = 'MANUAL',
  ): Promise<CashAdvanceDto> {
    const tx = this.db.tx;
    const ctx = requestContext.require();
    const a = await this.lock(id, expected);
    const now = this.clock.now();
    const paidAt = input.paidAt ? new Date(input.paidAt) : now;
    if (Number.isNaN(paidAt.getTime()) || paidAt.getTime() > now.getTime() + 60_000)
      throw field422('paidAt', 'in_future', 'paidAt cannot be in the future');
    // ย้อนหลังได้ถึงวันที่เบิก (เวลาไทย) — ก่อนวันเบิกไม่ได้ [DECISION spec/12 §3 แถว P2D-ST5-T04 — repo ไม่มีกฎกลาง]
    if (bangkokDay(paidAt) < day(a.advanceDate))
      throw field422('paidAt', 'before_advance_date', 'paidAt cannot be before the advance date');
    const cur = await this.get(id, origin);
    const err = checkCashAdvanceMovement(a.status, cur.amounts, input.kind, input.amount);
    if (err === 'invalid_state') throw badState(a.status);
    if (err) {
      const due = input.kind === 'REFUND' ? cur.amounts.refundDue : cur.amounts.topUpDue;
      throw new ProblemException(
        'validation_failed',
        undefined,
        [{ field: 'amount', code: err, message: `amount exceeds what is due (${due})` }],
        { due },
      );
    }
    const m = await tx.cashAdvanceMovement.create({
      data: {
        tenantId: ctx.tenantId!,
        cashAdvanceId: id,
        kind: input.kind,
        amount: input.amount,
        method: input.method,
        paidAt,
        reference: input.reference?.trim() || null,
        note: input.note?.trim() || null,
        source,
        createdBy: ctx.actorId ?? null,
      },
    });
    await tx.cashAdvance.update({ where: { id }, data: { version: { increment: 1 } } });
    const after = await this.get(id, origin);
    await this.audit.record({
      action: input.kind === 'REFUND' ? 'cash_advance.refunded' : 'cash_advance.paid',
      entityType: ENTITY,
      entityId: id,
      after: {
        movementId: m.id,
        kind: input.kind,
        amount: input.amount,
        method: input.method,
        source,
        balance: after.amounts.balance,
        diff: after.amounts.diff,
      },
    });
    return after;
  }

  // ---------- อินเทอร์เฟซให้แหล่งอื่นผูกค่าใช้จ่าย (P2D-ST5-T06 fuel_log / แอป M15) ----------

  /**
   * ผูกค่าใช้จ่ายจากแหล่งอื่นเข้ากับเงินเบิก (ทำใน transaction ของผู้เรียก) — 1 แถวต้นทางผูกได้ครั้งเดียว (unique source + ref)
   * เงินเบิก "เบิกแล้ว" → "รอเคลียร์" · เคลียร์แล้ว/ยกเลิก = ผูกไม่ได้ (409) · ยอดคงเหลือลดเมื่อสถานะเป็น APPROVED
   */
  async linkExpense(input: LinkedExpenseInput): Promise<{ id: string }> {
    const tx = this.db.tx;
    const ctx = requestContext.require();
    const a = await this.lock(input.cashAdvanceId, undefined);
    const to = this.next(a.status, 'link_expense');
    if (!/^\d{1,12}(\.\d{1,2})?$/.test(input.amount) || satangFromDecimal(input.amount) <= 0n)
      throw field422('amount', 'out_of_range', 'amount must be > 0');
    if (input.receiptDocumentId && !input.receiptOwnedBySource)
      await this.checkReceipt('receiptDocumentId', input.receiptDocumentId);
    const lineId = randomUUID();
    await tx.cashAdvanceExpense.create({
      data: {
        id: lineId,
        tenantId: ctx.tenantId!,
        cashAdvanceId: a.id,
        category: input.category,
        amount: input.amount,
        status: input.status ?? 'PENDING',
        source: input.source,
        sourceRefId: input.sourceRefId,
        ...(input.receiptOwnedBySource && input.receiptDocumentId
          ? { receiptDocumentId: input.receiptDocumentId }
          : {}),
        createdBy: ctx.actorId ?? null,
      },
    });
    if (input.receiptDocumentId && !input.receiptOwnedBySource)
      await this.bindReceipt('receiptDocumentId', input.receiptDocumentId, lineId);
    await tx.cashAdvance.update({
      where: { id: a.id },
      data: { status: to, version: { increment: 1 } },
    });
    await this.audit.record({
      action: 'cash_advance.expense_linked',
      entityType: ENTITY,
      entityId: a.id,
      before: { status: a.status },
      after: {
        status: to,
        expenseId: encodeId('cashAdvanceExpense', lineId),
        source: input.source,
        sourceRefId: input.sourceRefId,
        category: input.category,
        amount: input.amount,
        expenseStatus: input.status ?? 'PENDING',
        receiptDocumentId: input.receiptDocumentId ?? null,
      },
    });
    return { id: lineId };
  }

  /** ต้นทางอนุมัติ/ปฏิเสธแล้ว → สถานะของค่าใช้จ่ายที่ผูกไว้ (ไม่พบ = ไม่ได้ผูก → null) */
  async setLinkedExpenseStatus(
    source: LinkedExpenseInput['source'],
    sourceRefId: string,
    status: Exclude<CashAdvanceExpenseStatus, 'VOIDED'>,
    reason?: string | null,
  ): Promise<{ id: string } | null> {
    const tx = this.db.tx;
    const ctx = requestContext.require();
    reason = reason ? cleanLine(reason) : null;
    // ปฏิเสธต้องมีเหตุผล ≥ 10 ตัวอักษร (CLAUDE.md: ทุกการตัดสินต้องมีเหตุผล) — ข้อความถึงคนขับ
    if (status === 'REJECTED' && (!reason || reason.length < 10 || reason.length > 500))
      throw field422('reason', 'reason', 'reason must be 10–500 characters');
    const e = await tx.cashAdvanceExpense.findUnique({
      where: { tenantId_source_sourceRefId: { tenantId: ctx.tenantId!, source, sourceRefId } },
    });
    if (!e) return null;
    const a = await this.lock(e.cashAdvanceId, undefined);
    // เงินเบิกปิดแล้ว (เคลียร์แล้ว/ยกเลิก) หรือรายการถูกแทนที่ → เปลี่ยนไม่ได้ (ยอดที่อนุมัติไปแล้วต้องไม่ขยับ)
    if (a.status === 'CLEARED' || a.status === 'CANCELLED') throw badState(a.status);
    if (e.status === 'VOIDED') throw badState('VOIDED');
    await tx.cashAdvanceExpense.update({
      where: { id: e.id },
      data: { status, decisionReason: reason ?? null, version: { increment: 1 } },
    });
    await tx.cashAdvance.update({ where: { id: a.id }, data: { version: { increment: 1 } } });
    await this.audit.record({
      action: 'cash_advance.expense_status',
      entityType: ENTITY,
      entityId: e.cashAdvanceId,
      before: { expenseId: encodeId('cashAdvanceExpense', e.id), status: e.status },
      after: { expenseId: encodeId('cashAdvanceExpense', e.id), status },
      ...(reason ? { reason } : {}),
    });
    return { id: e.id };
  }

  // ---------- helpers ----------

  /** เลข ADV — ชุดเลขสร้างตอนตั้ง tenant (bootstrap) · tenant ที่ยังไม่มีชุดนี้ สร้างให้ตอนใช้ครั้งแรก (แบบ PAY ของ payments) */
  private async issueAdvanceNo(tenantId: string): Promise<string> {
    const tx = this.db.tx;
    await tx.documentSeries.upsert({
      where: { tenantId_docType: { tenantId, docType: 'ADV' } },
      create: {
        tenantId,
        docType: 'ADV',
        prefix: 'ADV-',
        resetPolicy: 'MONTHLY',
        perBranch: false,
      },
      update: {},
    });
    return issueNumber(tx, tenantId, { docType: 'ADV', markSandbox: true });
  }

  /** ตรวจไฟล์ใบเสร็จ: มีอยู่, อัปโหลดเสร็จ, ชนิด RECEIPT, ยังไม่ผูกกับรายการอื่น (ยกเว้น `ownerId`) → 422 */
  private async checkReceipt(field: string, docId: string, ownerId?: string): Promise<void> {
    const doc = await this.db.tx.storedDocument.findUnique({ where: { id: docId } });
    if (!doc) throw field422(field, 'not_found', 'document not found');
    if (doc.status !== 'READY')
      throw field422(field, 'not_uploaded', 'document upload is not complete');
    if (doc.kind !== RECEIPT_KIND)
      throw field422(field, 'invalid_kind', `document kind must be ${RECEIPT_KIND}`);
    if (doc.entityId !== null && doc.entityId !== ownerId)
      throw field422(field, 'document_in_use', 'document belongs to another record');
  }

  /** ผูกไฟล์ใบเสร็จกับรายการ (กันสองคำขอแย่งไฟล์เดียวกัน) */
  private async bindReceipt(field: string, docId: string, lineId: string): Promise<void> {
    const tx = this.db.tx;
    const bound = await tx.storedDocument.updateMany({
      where: { id: docId, OR: [{ entityId: null }, { entityId: lineId }] },
      data: { entityType: EXPENSE_ENTITY, entityId: lineId },
    });
    if (bound.count !== 1)
      throw field422(field, 'document_in_use', 'document belongs to another record');
    await tx.cashAdvanceExpense.update({
      where: { id: lineId },
      data: { receiptDocumentId: docId },
    });
  }

  /** ปลดไฟล์ใบเสร็จออกจากรายการ (ไฟล์ยังอยู่ — นำไปใช้กับรายการอื่นได้) */
  private async unbindReceipt(line: { id: string; receiptDocumentId: string | null }) {
    if (!line.receiptDocumentId) return;
    const tx = this.db.tx;
    await tx.cashAdvanceExpense.update({
      where: { id: line.id },
      data: { receiptDocumentId: null },
    });
    await tx.storedDocument.updateMany({
      where: { id: line.receiptDocumentId, entityId: line.id },
      data: { entityType: null, entityId: null },
    });
  }

  /** ล็อกแถว (FOR UPDATE) + ตรวจ If-Match */
  private async lock(id: string, expected: number | undefined): Promise<CashAdvance> {
    const tx = this.db.tx;
    const [r] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM cash_advance WHERE id = ${id}::uuid FOR UPDATE`;
    if (!r) throw new ProblemException('not_found');
    const a = await tx.cashAdvance.findUniqueOrThrow({ where: { id } });
    if (expected !== undefined && expected !== a.version)
      throw new ProblemException('precondition_failed');
    return a;
  }

  private next(from: CashAdvanceStatus, action: CashAdvanceAction): CashAdvanceStatus {
    const to = cashAdvanceNext(from, action);
    if (!to) throw badState(from);
    return to;
  }

  /** ยอดจาก @tms/domain — ยกเลิกแล้ว = ทุกรายการไม่นับ (ยอดทุกตัว 0.00 ทั้ง API/drawer/summary) */
  private amounts(r: Pick<Full, 'movements' | 'expenses' | 'status'>) {
    const cancelled = r.status === 'CANCELLED';
    return cashAdvanceBalance({
      movements: r.movements.map((m) => ({
        kind: m.kind as 'PAYOUT' | 'REFUND',
        amount: m.amount.toFixed(2),
        voided: cancelled,
      })),
      expenses: r.expenses.map((e) => ({
        amount: e.amount.toFixed(2),
        status: cancelled ? 'VOIDED' : (e.status as CashAdvanceExpenseStatus),
      })),
    });
  }

  private row(r: Full): CashAdvanceSummaryRowDto {
    return {
      id: encodeId('cashAdvance', r.id),
      advanceNo: r.advanceNo,
      status: r.status,
      driverId: encodeId('driver', r.driverId),
      driverName: r.driverNameSnapshot,
      tripId: r.tripId ? encodeId('trip', r.tripId) : null,
      tripNo: r.tripNoSnapshot,
      advanceDate: day(r.advanceDate),
      purpose: r.purpose,
      amounts: this.amounts(r),
      missingReceipts: r.expenses.filter(
        (e) => !e.receiptDocumentId && e.status !== 'VOIDED' && e.status !== 'REJECTED',
      ).length,
      createdAt: r.createdAt.toISOString(),
      version: r.version,
    };
  }

  private async dto(r: Full, origin: string): Promise<CashAdvanceDto> {
    const submittedBySelf = await sameHuman(
      this.db.tx,
      r.submittedBy,
      requestContext.get()?.actorId ?? null,
    );
    const names = await this.userNames([
      r.createdBy,
      r.submittedBy,
      ...r.movements.map((m) => m.createdBy),
      ...r.reviews.map((x) => x.decidedBy),
    ]);
    const nm = (id: string | null) => (id && names.get(id)) ?? null;
    // P2D-ST5-T06 กันคีย์ซ้ำ: รายการเคลียร์ที่กรอกเอง (น้ำมัน/ทางด่วน/จอด/ปรับ) ยอดเท่ากับบันทึกน้ำมันที่ผูกอยู่หมวดเดียวกัน → เตือน
    const live = r.expenses.filter((e) => e.status !== 'VOIDED' && e.status !== 'REJECTED');
    const linkedKeys = new Set(
      live
        .filter((e) => e.source === 'FUEL_LOG')
        .map((e) => `${e.category}|${e.amount.toFixed(2)}`),
    );
    const warnings = live.some(
      (e) => e.source === 'MANUAL' && linkedKeys.has(`${e.category}|${e.amount.toFixed(2)}`),
    )
      ? ['possible_duplicate_fuel' as const]
      : [];
    return {
      ...this.row(r),
      warnings,
      expenses: r.expenses.map((e) => ({
        id: encodeId('cashAdvanceExpense', e.id),
        category: e.category as CashAdvanceCategory,
        amount: e.amount.toFixed(2),
        status: e.status as CashAdvanceExpenseStatus,
        source: e.source as 'MANUAL' | 'FUEL_LOG' | 'DRIVER_APP',
        receipt: e.receiptDocument ? receipt(e.receiptDocument, origin) : null,
        note: e.note,
        createdAt: e.createdAt.toISOString(),
        voidedAt: e.voidedAt?.toISOString() ?? null,
        voidReason: e.voidReason,
        decisionReason: e.decisionReason,
      })),
      movements: r.movements.map((m) => ({
        id: encodeId('cashAdvanceMovement', m.id),
        kind: m.kind as 'PAYOUT' | 'REFUND',
        amount: m.amount.toFixed(2),
        method: m.method,
        paidAt: m.paidAt.toISOString(),
        reference: m.reference,
        note: m.note,
        source: m.source,
        createdByName: nm(m.createdBy),
        createdAt: m.createdAt.toISOString(),
      })),
      reviews: r.reviews.map((x) => ({
        decision: x.decision as 'APPROVE' | 'RETURN',
        reason: x.reason,
        decidedByName: nm(x.decidedBy),
        decidedAt: x.decidedAt.toISOString(),
      })),
      createdByName: nm(r.createdBy),
      submittedAt: r.submittedAt?.toISOString() ?? null,
      submittedByName: nm(r.submittedBy),
      submittedBySelf,
      decidedAt: r.decidedAt?.toISOString() ?? null,
      decisionReason: r.decisionReason,
      cancelledAt: r.cancelledAt?.toISOString() ?? null,
      cancelReason: r.cancelReason,
    };
  }

  private async userNames(ids: (string | null)[]): Promise<Map<string, string>> {
    const uuids = [...new Set(ids.filter((x): x is string => !!x && UUID_RE.test(x)))];
    if (!uuids.length) return new Map();
    const users = await this.db.tx.appUser.findMany({
      where: { id: { in: uuids } },
      select: { id: true, name: true },
    });
    return new Map(users.map((u) => [u.id, u.name]));
  }
}

/** วันที่เวลาไทย YYYY-MM-DD */
const bangkokDay = (d: Date) => new Date(d.getTime() + 7 * 3600_000).toISOString().slice(0, 10);

function receipt(doc: StoredDocument, origin: string) {
  const d = readyDocumentDto(doc, origin);
  return {
    id: d.id,
    mime: d.mime,
    filename: d.filename,
    downloadUrl: d.downloadUrl ?? '',
    urlExpiresAt: d.urlExpiresAt ?? '',
  };
}

/** "1234.5" → "1234.50" */
function money(v: string): string {
  const [i = '0', f = ''] = v.split('.');
  return `${i}.${(f + '00').slice(0, 2)}`;
}
