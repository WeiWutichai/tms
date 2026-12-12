import { Injectable } from '@nestjs/common';
import { type Connector, Prisma } from '@prisma/client';
import { tryDecodeId } from '../../common/ids';
import type { Tx } from '../../db/db.service';
import { PaymentsService } from '../payments/payments.service';
import type { InboundEffect } from './erp-adapter';
import { MAP_ENTITY } from './erp-sync.service';
import { pullPaymentKeyPrefix } from './reconcile-results.service';

const MONEY_RE = /^\d{1,12}\.\d{2}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** เพดานต่อ event (งานอยู่ใน transaction เดียว) — เกิน = **ไม่ทำบางส่วน** ทั้ง event ขึ้นคิวตรวจ (review 12 ธ.ค. M4) */
export const INBOUND_MAX_EFFECTS = 20;
/** จำนวนใบต่อรายการรับ/จ่ายชำระ 1 รายการ — เกิน = คิวตรวจ `payment_too_many_allocations` (ไม่บันทึกเฉพาะ 100 ใบแรก) */
export const INBOUND_MAX_ALLOCATIONS = 100;
/** ความยาวสูงสุดของ id ฝั่งระบบบัญชีที่เก็บใน `external_mapping.external_id` */
const EXTERNAL_ID_MAX = 100;

/** ปัญหาที่ต้องให้คนตัดสิน (event ขึ้นคิว FAILED พร้อมรหัสนี้ — ไม่แก้เอกสาร TMS เอง) */
export interface InboundReview {
  code: string;
  message: string;
}

export interface InboundEffectsResult {
  applied: Record<string, unknown>[];
  review: InboundReview | null;
  /** review L1 ลองใหม่ภายหลังได้ (เช่น ผลการส่งยังไม่ถูกบันทึก) — core ลองใหม่ ครั้งสุดท้ายแล้วยังไม่ได้ = คิวตรวจ */
  retry?: InboundReview;
}

/**
 * ST8-T16 บันทึกผลทางธุรกิจของ webhook ขาเข้า (ไม่ผูก ERP ใด — adapter แปลง event เป็น `InboundEffect` แล้ว core ทำที่นี่)
 * ทำใน transaction เดียวกับการปิด event (rollback = ไม่มีผลและ event คง RECEIVED) · ต้องมี request context ของงานระบบ
 * - เอกสารลงบัญชี/ยกเลิกฝั่ง ERP → `external_mapping` (เลข + สถานะ) · ยกเลิกฝั่ง ERP แต่ใบ TMS ยังใช้อยู่ = คิวตรวจ (ไม่ยกเลิกใบ TMS)
 * - ลูกค้าชำระใน ERP (D-57) → `payment` source CONNECTOR + สถานะใบ (ST5-T18) · กันซ้ำด้วย mapping (payment, externalId)
 * - ERP จ่ายเจ้าหนี้ → เก็บเลขใบจ่าย/50 ทวิ ใน mapping ของใบสำคัญจ่าย
 */
@Injectable()
export class ErpInboundEffects {
  constructor(private readonly payments: PaymentsService) {}

  async apply(
    tx: Tx,
    c: Connector,
    effects: readonly InboundEffect[],
  ): Promise<InboundEffectsResult> {
    const out: InboundEffectsResult = { applied: [], review: null };
    const review = (code: string, message: string) => {
      out.review ??= { code, message: message.slice(0, 500) };
    };
    // review 12 ธ.ค. M4: เกินเพดาน = ไม่ตัดทิ้งเงียบ ๆ และไม่ทำบางส่วน — ตรวจก่อนลงมือทำ effect ใด ๆ แล้วส่งทั้ง event เข้าคิวตรวจ
    if (effects.length > INBOUND_MAX_EFFECTS) {
      review(
        'too_many_effects',
        `event carries ${effects.length} effects — over the limit of ${INBOUND_MAX_EFFECTS}; nothing was recorded`,
      );
      return out;
    }
    for (const e of effects) {
      if (e?.kind !== 'paymentReceived' && e?.kind !== 'paymentMade') continue;
      const n = Array.isArray(e.allocations) ? e.allocations.length : 0;
      if (n > INBOUND_MAX_ALLOCATIONS) {
        review(
          'payment_too_many_allocations',
          `payment ${e.externalDocNo ?? e.externalId} covers ${n} documents — over the limit of ${INBOUND_MAX_ALLOCATIONS} per event; nothing was recorded, record it in TMS manually`,
        );
        return out;
      }
    }
    for (const e of effects) {
      switch (e?.kind) {
        case 'externalDocument':
          await this.externalDocument(tx, c, e, out, review);
          break;
        case 'paymentReceived':
          await this.paymentReceived(tx, c, e, out, review);
          break;
        case 'paymentMade':
          await this.paymentMade(tx, c, e, out, review);
          break;
        default:
          review('unknown_effect', 'adapter returned an unknown effect');
      }
    }
    return out;
  }

  /** mapping ของเอกสารที่ TMS ส่งไป — หาจาก id ฝั่ง ERP ก่อน แล้วจึงเลข TMS */
  private async findMapping(
    tx: Tx,
    c: Connector,
    entityType: (typeof MAP_ENTITY)[keyof typeof MAP_ENTITY],
    externalId: string | null | undefined,
    localNumber: string | null | undefined,
  ) {
    if (externalId) {
      const m = await tx.externalMapping.findFirst({
        where: { connectorId: c.id, entityType, externalId: externalId.slice(0, 100) },
      });
      if (m) return m;
    }
    if (localNumber)
      return tx.externalMapping.findFirst({
        where: { connectorId: c.id, entityType, localNumber: localNumber.slice(0, 60) },
      });
    return null;
  }

  private async externalDocument(
    tx: Tx,
    c: Connector,
    e: Extract<InboundEffect, { kind: 'externalDocument' }>,
    out: InboundEffectsResult,
    review: (code: string, message: string) => void,
  ) {
    if (e.entityType === null) return this.unknownDocument(tx, c, e, out, review);
    if (e.entityType !== 'invoice' && e.entityType !== 'settlement')
      return review('unknown_entity', 'unknown entity type');
    const m = await this.findMapping(tx, c, MAP_ENTITY[e.entityType], e.externalId, e.localNumber);
    if (!m) {
      // เอกสารที่ไม่ได้มาจาก TMS (ไม่มีเลข TMS) = ไม่ใช่ของเรา ข้าม
      if (!e.localNumber) {
        out.applied.push({ kind: e.kind, skipped: 'not_from_tms' });
        return;
      }
      // review L1: webhook มาก่อนผลการส่งถูกบันทึก (mapping ยังไม่มี) → ลองใหม่ภายหลัง (ครั้งสุดท้ายยังไม่เจอ = คิวตรวจ)
      out.retry ??= {
        code: 'mapping_not_found',
        message: `${e.entityType} ${e.localNumber} was not sent from TMS to this connector (yet)`,
      };
      return;
    }
    const total = e.externalTotal && MONEY_RE.test(e.externalTotal) ? e.externalTotal : null;
    const prevDetail = (m.detail as Record<string, unknown> | null) ?? {};
    await tx.externalMapping.update({
      where: { id: m.id },
      data: {
        externalDocNo: e.externalDocNo?.slice(0, 100) ?? m.externalDocNo,
        externalStatus: e.status,
        ...(e.externalId && !m.externalId ? { externalId: e.externalId.slice(0, 100) } : {}),
        ...(e.status === 'VOIDED' || total
          ? {
              detail: {
                ...prevDetail,
                ...(total ? { externalTotal: total } : {}),
                ...(e.status === 'VOIDED' ? { voidReason: e.reason?.slice(0, 300) ?? null } : {}),
              } as Prisma.InputJsonValue,
            }
          : {}),
      },
    });
    out.applied.push({
      kind: e.kind,
      entityType: e.entityType,
      number: m.localNumber,
      status: e.status,
      externalDocNo: e.externalDocNo ?? null,
    });
    if (e.status === 'POSTED' && total) {
      // review M3: ยอดรวมที่ระบบบัญชีลงบัญชี ≠ ยอดใน TMS → คิวตรวจ (เทียบตัวเลขอย่างเดียว ไม่คำนวณภาษีแทน)
      const tms =
        e.entityType === 'invoice'
          ? (
              await tx.invoice.findUnique({
                where: { id: m.localId },
                select: { totalAmount: true },
              })
            )?.totalAmount
          : (
              await tx.carrierSettlement.findUnique({
                where: { id: m.localId },
                select: { netPayable: true },
              })
            )?.netPayable;
      if (tms && !tms.equals(new Prisma.Decimal(total)))
        review(
          'external_total_mismatch',
          `${e.entityType} ${m.localNumber ?? m.localId}: accounting system total ${total} ≠ TMS ${tms.toFixed(2)}${
            e.externalDocNo ? ` (${e.externalDocNo})` : ''
          }`,
        );
      return;
    }
    if (e.status !== 'VOIDED') return;
    // ERP ยกเลิกเอกสาร — ใบ TMS ที่ยังใช้อยู่ไม่ถูกยกเลิกอัตโนมัติ (acceptance ST8-T16 ข้อ 3) → คิวให้คนตัดสิน
    const tmsCancelled =
      e.entityType === 'invoice'
        ? (await tx.invoice.findUnique({ where: { id: m.localId }, select: { status: true } }))
            ?.status === 'CANCELLED'
        : (
            await tx.carrierSettlement.findUnique({
              where: { id: m.localId },
              select: { status: true },
            })
          )?.status === 'CANCELLED';
    if (!tmsCancelled)
      review(
        'external_document_voided',
        `${e.entityType} ${m.localNumber ?? m.localId} was voided in the accounting system${
          e.externalDocNo ? ` (${e.externalDocNo})` : ''
        } — decide in TMS`,
      );
  }

  /**
   * review M2 เอกสารที่ adapter ไม่รู้ว่าเป็นของ TMS (เช่น ใบรับเงินที่ระบบบัญชีออกเองจาก webhook รับชำระ) — หาจาก id ฝั่ง ERP:
   * การรับชำระที่ TMS สร้างจาก webhook ถูกยกเลิกฝั่งบัญชี (เช่น เช็คคืน) → คิวตรวจ `payment_voided_external` (ไม่กลับรายการเอง)
   */
  private async unknownDocument(
    tx: Tx,
    c: Connector,
    e: Extract<InboundEffect, { kind: 'externalDocument' }>,
    out: InboundEffectsResult,
    review: (code: string, message: string) => void,
  ) {
    const p = e.externalId
      ? await this.findMapping(tx, c, MAP_ENTITY.payment, e.externalId, null)
      : null;
    if (!p) {
      out.applied.push({ kind: e.kind, skipped: 'not_from_tms' });
      return;
    }
    await tx.externalMapping.update({
      where: { id: p.id },
      data: {
        externalStatus: e.status,
        ...(e.status === 'VOIDED'
          ? {
              detail: {
                ...((p.detail as Record<string, unknown> | null) ?? {}),
                voidReason: e.reason?.slice(0, 300) ?? null,
              } as Prisma.InputJsonValue,
            }
          : {}),
      },
    });
    out.applied.push({
      kind: e.kind,
      entityType: 'payment',
      number: p.localNumber,
      status: e.status,
    });
    if (e.status === 'VOIDED') {
      const pay = await tx.payment.findUnique({
        where: { id: p.localId },
        select: { status: true },
      });
      if (pay?.status !== 'REVERSED')
        review(
          'payment_voided_external',
          `payment ${p.localNumber ?? p.localId} (${e.externalDocNo ?? p.externalDocNo ?? p.externalId}) was voided in the accounting system — reverse it in TMS if correct`,
        );
    }
  }

  private async paymentReceived(
    tx: Tx,
    c: Connector,
    e: Extract<InboundEffect, { kind: 'paymentReceived' }>,
    out: InboundEffectsResult,
    review: (code: string, message: string) => void,
  ) {
    if (!e.externalId || !DATE_RE.test(e.receivedDate))
      return review('invalid_effect', 'payment without id/date');
    // review 12 ธ.ค. L4: id ยาวเกินที่เก็บได้ = กันซ้ำไม่ได้ (ค่าที่เก็บถูกตัด ไม่ตรงกับค่าที่ใช้ค้น) → ไม่บันทึก ส่งคิวตรวจ
    if (e.externalId.length > EXTERNAL_ID_MAX)
      return review(
        'invalid_effect',
        `payment id is longer than ${EXTERNAL_ID_MAX} characters — not recorded`,
      );
    // ST7-T21 รับชำระจากระบบบัญชีเข้าได้ทางเดียวต่อ connector: เปิด `fetchPaymentStatus` (TMS ดึงยอดสะสมเอง) แล้ว
    // ยังส่ง webhook รับชำระมาด้วย = ไม่บันทึก (กันนับเงินซ้ำ) → คิวตรวจ
    if (c.capabilitiesEnabled.includes('fetchPaymentStatus'))
      return review(
        'payment_channel_conflict',
        `payment ${e.externalDocNo ?? e.externalId}: this connector reports payments by status pull — webhook payment not recorded`,
      );
    const dup = await tx.externalMapping.findFirst({
      where: { connectorId: c.id, entityType: MAP_ENTITY.payment, externalId: e.externalId },
    });
    if (dup) {
      out.applied.push({ kind: e.kind, skipped: 'already_recorded' });
      return;
    }
    const allocations: { invoiceId: string; amount: Prisma.Decimal; whtAmount: Prisma.Decimal }[] =
      [];
    for (const a of e.allocations) {
      if (!MONEY_RE.test(a.amount) || !MONEY_RE.test(a.whtAmount))
        return review('invalid_effect', 'payment amount is not a money string');
      const m = await this.findMapping(tx, c, MAP_ENTITY.invoice, a.externalId, a.localNumber);
      if (!m) {
        if (!a.localNumber) continue; // ใบที่ไม่ได้มาจาก TMS
        return review(
          'payment_unmatched',
          `payment ${e.externalDocNo ?? e.externalId}: invoice ${a.localNumber} not found in TMS`,
        );
      }
      allocations.push({
        invoiceId: m.localId,
        amount: new Prisma.Decimal(a.amount),
        whtAmount: new Prisma.Decimal(a.whtAmount),
      });
    }
    if (!allocations.length) {
      out.applied.push({ kind: e.kind, skipped: 'not_from_tms' });
      return;
    }
    // ST7-T21 ใบที่มีรับชำระซึ่งรอบดึงสถานะ (Payment status pull) ของ connector นี้เคยสร้างไว้ (แม้ปิด capability ไปแล้ว/กลับรายการแล้ว)
    // = ยอดของใบนั้นถูกนับจากยอดสะสมไปแล้ว → webhook ไม่บันทึกเพิ่ม ส่งคิวตรวจ (กันนับเงินซ้ำ)
    for (const a of allocations) {
      const pulled = await tx.externalMapping.findFirst({
        where: {
          connectorId: c.id,
          entityType: MAP_ENTITY.payment,
          externalId: { startsWith: pullPaymentKeyPrefix(a.invoiceId) },
        },
        select: { id: true },
      });
      if (pulled)
        return review(
          'payment_channel_conflict',
          `payment ${e.externalDocNo ?? e.externalId}: an invoice already has payments created by status pull — webhook payment not recorded`,
        );
    }
    const r = await this.payments.recordFromConnector(tx, {
      receivedDate: e.receivedDate,
      reference: e.externalDocNo,
      note: e.externalDocNo ? `${e.externalDocNo}` : null,
      allocations,
    });
    if (!r.ok)
      return review(
        r.code === 'payment_exceeds_outstanding' ? 'payment_mismatch' : r.code,
        `payment ${e.externalDocNo ?? e.externalId}: ${r.message}`,
      );
    const paymentId = r.payment.id;
    const localId = tryDecodeId('payment', paymentId)!;
    await tx.externalMapping.create({
      data: {
        tenantId: c.tenantId,
        connectorId: c.id,
        entityType: MAP_ENTITY.payment,
        localId,
        localNumber: r.payment.paymentNo,
        externalId: e.externalId,
        externalDocNo: e.externalDocNo?.slice(0, 100) ?? null,
        externalStatus: 'POSTED',
        status: 'SYNCED',
        lastSyncedAt: new Date(),
        createdBy: 'system:connector-inbound',
      },
    });
    out.applied.push({ kind: e.kind, paymentId, paymentNo: r.payment.paymentNo });
  }

  private async paymentMade(
    tx: Tx,
    c: Connector,
    e: Extract<InboundEffect, { kind: 'paymentMade' }>,
    out: InboundEffectsResult,
    review: (code: string, message: string) => void,
  ) {
    let matched = 0;
    for (const a of e.allocations) {
      const m = await this.findMapping(tx, c, MAP_ENTITY.settlement, a.externalId, null);
      if (!m) continue; // บิลที่ไม่ได้มาจาก TMS
      matched++;
      const s = await tx.carrierSettlement.findUnique({
        where: { id: m.localId },
        select: { status: true },
      });
      await tx.externalMapping.update({
        where: { id: m.id },
        data: {
          externalStatus: 'PAID',
          detail: {
            ...((m.detail as Record<string, unknown> | null) ?? {}),
            paymentExternalId: e.externalId.slice(0, 100),
            paymentDocNo: e.externalDocNo?.slice(0, 100) ?? null,
            paidAmount: MONEY_RE.test(a.amount) ? a.amount : null,
            whtAmount: MONEY_RE.test(a.whtAmount) ? a.whtAmount : null,
            whtCertificates: e.certificates.slice(0, 20).map((x) => String(x).slice(0, 60)),
          } as Prisma.InputJsonValue,
        },
      });
      out.applied.push({ kind: e.kind, settlement: m.localNumber, paymentDocNo: e.externalDocNo });
      if (s?.status !== 'PAID')
        review(
          'settlement_not_paid_in_tms',
          `settlement ${m.localNumber ?? m.localId} was paid in the accounting system but is ${s?.status ?? 'missing'} in TMS`,
        );
    }
    if (!matched) out.applied.push({ kind: e.kind, skipped: 'not_from_tms' });
  }
}
