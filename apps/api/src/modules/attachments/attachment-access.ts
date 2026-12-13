import { scopeAllows } from '@tms/domain';
import { assertBankStepUp } from '../../auth/step-up';
import { ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { nationalIdAllowed } from '../accounting-export/accounting-export.service';

/** สิทธิ์ดูเลขบัญชีเต็มของผู้รับเหมา (`POST /carriers/{id}/reveal` field bankAccountNo) — ใช้กับไฟล์หน้าสมุดบัญชี */
export const BANK_VIEW_SCOPE = 'settlements:pay';

/** ชนิดไฟล์แนบที่เป็นข้อมูลส่วนบุคคล → ด่านที่ใช้ */
export const PII_ATTACH: Record<string, 'bank' | 'nationalId'> = {
  BANK_BOOK: 'bank',
  ID_CARD: 'nationalId',
};

/** ชนิดไฟล์แนบของแถว stored_document (คนขับ/ผู้รับเหมาเท่านั้น) */
export function attachTypeOf(doc: { entityType: string | null; metadata: unknown }): string | null {
  if (doc.entityType !== 'driver' && doc.entityType !== 'carrier') return null;
  const t = (doc.metadata as { attachType?: unknown } | null)?.attachType;
  return typeof t === 'string' ? t : null;
}

/**
 * review round 2 (#1): เปิด/ดาวน์โหลดไฟล์แนบที่เป็นข้อมูลส่วนบุคคล ต้องผ่านด่านเดียวกับการดูค่าเต็มในระบบ
 * - หน้าสมุดบัญชี (BANK_BOOK) = ดูเลขบัญชีเต็ม: `settlements:pay` + step-up 2FA (D-67(4)) · API key / OAuth client ไม่ได้ (D-79)
 * - บัตรประชาชน (ID_CARD) = `pii.national_id:read` และเป็นผู้ใช้ที่ login (D-73 — API key / เข้าใช้งานแทนไม่ได้)
 *   (การดูเลขบัตรเต็มวันนี้ไม่บังคับ step-up → ไม่บังคับเพิ่ม)
 * ไม่มีสิทธิ์ = 404 (ไม่บอกใบ้ว่ามีไฟล์ — แบบไฟล์ส่งออก/นำเข้า) · ขาด step-up = 403 `step_up_required`
 * รายการไฟล์แนบไม่มี URL ไฟล์ — เปิดได้ทาง `GET /v1/documents/{id}` เท่านั้น (ด่านนี้)
 */
export function assertAttachmentAccess(doc: { entityType: string | null; metadata: unknown }) {
  const t = attachTypeOf(doc);
  const gate = t ? PII_ATTACH[t] : undefined;
  if (!gate) return;
  const ctx = requestContext.require();
  if (gate === 'bank') {
    if (!scopeAllows(ctx.scopes ?? [], BANK_VIEW_SCOPE)) throw new ProblemException('not_found');
    assertBankStepUp();
    return;
  }
  if (!nationalIdAllowed(ctx.scopes ?? [], ctx.principalType))
    throw new ProblemException('not_found');
}

/**
 * review 12 ธ.ค. 2569 (L1) [DECISION — lead 12 ธ.ค. 2569, ย้อนได้ · spec/12 §3]: docs/spec ไม่ได้ระบุว่าใครเปิดไฟล์ของเอกสารการเงิน
 * ผ่าน `GET /v1/documents/{id}` ได้ (spec/07 §5.2 ระบุแค่ `documents:read` ซึ่งทุก role มี) → กติกาแบบระวัง:
 * ไฟล์ที่ผูกกับ**เอกสารการเงิน** ต้องมีสิทธิ์อ่านของโมดูลเจ้าของเอกสารนั้นด้วย (ข้อใดข้อหนึ่งในรายการ) — ไม่มี = 404
 * ไฟล์ชนิดอื่น (POD, เอกสารรถ, รูปรถ, โลโก้, ไฟล์แนบคนขับ/ผู้รับเหมา, ใบสั่งซ่อม, ค่าใช้จ่ายหน้างาน ฯลฯ) คงเดิม
 */
export const FINANCE_FILE_SCOPES: Record<string, readonly string[]> = {
  invoice: ['invoices:read'],
  billing_note: ['invoices:read'],
  payment: ['invoices:read'],
  carrier_settlement: ['settlements:read'],
  settlement_line: ['settlements:read'],
  advance: ['cash-advances:read'],
  cash_advance_expense: ['cash-advances:read'],
  fuel_log: ['fuel-logs:read'],
  platform_invoice: ['billing:read'],
};
/** หนังสือรับรองหัก ณ ที่จ่าย (50 ทวิ) ที่อัปโหลด — ฝั่งรับ (ลูกหนี้) หรือฝั่งจ่าย (ผู้รับเหมา) */
const WHT_CERT_SCOPES = ['invoices:read', 'settlements:read'] as const;

export function financeFileScopes(doc: {
  kind: string;
  entityType: string | null;
}): readonly string[] | null {
  if (doc.kind === 'WHT_CERT') return WHT_CERT_SCOPES;
  return (doc.entityType && FINANCE_FILE_SCOPES[doc.entityType]) || null;
}

export function assertFinanceFileAccess(doc: {
  kind: string;
  entityType: string | null;
  createdBy: string | null;
}) {
  const need = financeFileScopes(doc);
  if (!need) return;
  const ctx = requestContext.require();
  // 50 ทวิ ที่ผู้ใช้อัปโหลดเอง: ผู้อัปโหลดเปิดไฟล์ของตัวเองได้เสมอ (ดูสถานะอัปโหลด/URL อัปโหลด — แบบเดียวกับไฟล์นำเข้า)
  if (doc.kind === 'WHT_CERT' && doc.createdBy !== null && doc.createdBy === (ctx.actorId ?? null))
    return;
  if (!need.some((s) => scopeAllows(ctx.scopes ?? [], s))) throw new ProblemException('not_found');
}
