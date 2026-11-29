import type { ErpContext } from '../../modules/erp/erp-adapter';
import {
  CONTACT_ADDRESS_MAX,
  CONTACT_NAME_MAX,
  CONTACT_TYPE,
  FINANCE_TYPE_UNVERIFIED,
  HEAD_OFFICE_CODE,
  PEAK_CONTACTS_EDIT_PATH,
  PEAK_CONTACTS_LIST_PATH,
  PEAK_CONTACTS_PATH,
  PEAK_MAX_PAGES,
  PEAK_PAGE_SIZE,
  type PeakContact,
  PREFIX_NONE,
} from './peak-api';
import {
  fail,
  listIn,
  pagingDone,
  type PeakFail,
  type PeakHttp,
  resCodeFail,
  resCodeOf,
  resDescOf,
  totalIn,
} from './peak-http';

/**
 * P1-ST5-T07 upsert ผู้ติดต่อใน PEAK (R-01 ข้อ 1: "ลูกค้า/รถร่วม จับคู่ด้วยเลขผู้เสียภาษี + สาขา") — ใช้โดย pushInvoice/ค่าใช้จ่ายรถร่วม
 * (P1-ST5-T08/T09) ก่อนสร้างเอกสารร่าง เมื่อ canonical ยังไม่มีรหัสผู้ติดต่อฝั่ง PEAK (`externalId` จาก external_mapping)
 *
 * ที่มา (`peak-api.ts`): [C-GET] `GET /Contacts?taxId=&branchCode=` · [C-LIST] `GET /Contacts/list?searchText=&limit=&page=` ·
 * [C-POST] `POST /Contacts` body `{PeakContacts: {contacts: [...]}}` (บังคับ `name`, `type`) · [C-EDIT] `POST /Contacts/edit`
 * body `{PeakContacts: {id, contacts: {...}}}` · ผลต่อรายการอยู่ใน `contacts[].resCode` (ซองเป็น "200" แม้รายการล้ม — ตัวอย่าง "Bad request")
 *
 * กติกาจับคู่ (ของเรา — PEAK ไม่มี endpoint upsert):
 * 1. มีเลขผู้เสียภาษี: ตรงกันเมื่อเลข 13 หลักเท่ากัน **และ** สาขาเท่ากัน (สาขาว่าง = `00000`) — ค้น `GET /Contacts?taxId=<เลข>` (ทุกสาขา
 *    แล้วเทียบสาขาเอง) · ไม่พบ = ลองอีกครั้งพร้อม `branchCode` ([UNVERIFIED] ว่าต้องส่งคู่กันไหม) · PEAK ปฏิเสธช่องค้น = อ่านทุกหน้าของ
 *    `/Contacts/list` แล้วกรองเอง
 * 2. ไม่มีเลขผู้เสียภาษี (รถร่วมบุคคลธรรมดาที่ไม่ประกาศ `carrier.taxId` — D-80): ตรงกันเมื่อชื่อเท่ากัน (ตัดช่องว่าง/ตัวพิมพ์) —
 *    ค้น `searchText=<ชื่อ>` · ถูกปฏิเสธ = อ่านทุกหน้า · ไม่ส่งเลขภาษีที่ TMS ไม่มี
 * 3. พบ 1 ราย = ใช้รายนั้น · พบ > 1 ราย หรือเลขภาษีตรงแต่สาขาฝั่ง PEAK อ่านเป็นรหัสไม่ได้ = **ไม่เดา** → VALIDATION `contact_ambiguous`
 *    (ให้คนกำหนดรหัสผู้ติดต่อในหน้า mapping) · ไม่พบ = สร้างใหม่ (ไม่ส่ง `code` — PEAK ออกเอง)
 * 4. พบแล้ว: [DECISION — lead 29 พ.ย. 2569, ย้อนได้ — เหมือน FlowAccount] **ไม่ทับ**ข้อมูลที่ฝั่งบัญชีกรอกไว้ — แก้เฉพาะ
 *    `contactFinanceType` ให้ครอบคลุมบทบาท (รายรับ 1 + รายจ่าย 2 = 0 [UNVERIFIED]) และเติมที่อยู่/รหัสไปรษณีย์ที่ยังว่าง ·
 *    ส่งรายการเดิมเต็มไปกับ `/Contacts/edit` ([UNVERIFIED] แทนทั้งรายการหรือแก้บางช่อง — ส่งเต็มปลอดภัยทั้งสองแบบ)
 * - `type` (รูปแบบกิจการ [C-NUM]): บุคคลธรรมดา = 5 (+ `prefixNameType` 0 "ไม่มี") · นิติบุคคลดูจากคำนำหน้า/ท้ายชื่อที่ชัดเจนเท่านั้น
 *   (บริษัท … (มหาชน) = 3 · บริษัท / บจก. / Co., Ltd. = 2 · ห้างหุ้นส่วนจำกัด / หจก. = 1 · ห้างหุ้นส่วนสามัญ = 8) · ไม่ชัด = 7 "อื่นๆ"
 *   [DECISION — lead 29 พ.ย. 2569, ย้อนได้] (ไม่เดารูปแบบกิจการจากเลขภาษี — ฝั่งบัญชีแก้ใน PEAK ได้ และรายเดิมไม่ถูกทับ)
 * - เรียกซ้ำกับรายเดิม = ไม่สร้างซ้ำ · เรียกซ้อนกันใน process เดียวกัน (ทุกบทบาท) = เข้าคิวทีละคำขอ ·
 *   **ข้าม process ยังแข่งกันได้** — ผู้เรียก (T08/T09) ต้องถือ lock ต่อ connector+คู่ค้าก่อนเรียก
 * - สายหลุดหลังส่ง POST = AMBIGUOUS (อาจบันทึกแล้ว) — รอบถัดไปค้นก่อนสร้างเสมอ จึงไม่เกิดรายซ้ำ
 * - sync log ไม่มีเลขผู้เสียภาษี/เลขบัตร: URL ไม่มี query · body ที่บันทึกตัด `taxNumber` · คำตอบบันทึกแค่ resCode/จำนวน/id
 * - adapter ไม่เขียนฐาน TMS — ผล (`contactId`) ให้ผู้เรียกคืนใน PushResult/raw (core บันทึก mapping ใน T08)
 */

export type PeakPartyRole = 'customer' | 'vendor';

export interface PeakParty {
  role: PeakPartyRole;
  /** รหัสคู่ค้าของ TMS (ใช้ในข้อความเท่านั้น) */
  code: string;
  legalName: string;
  taxId: string | null;
  branchCode: string | null;
  /** INDIVIDUAL = บุคคลธรรมดา (type 5) · อื่น/ไม่ระบุ = นิติบุคคล */
  entityType?: string | null;
  address?: string | null;
  zipCode?: string | null;
}

export type UpsertContactResult =
  { ok: true; contactId: string; created: boolean; updated: boolean } | PeakFail;

const digits = (v: string | null | undefined) => (v ?? '').replace(/\D/g, '');

/** สาขาเป็นรหัส 5 หลัก — ว่าง = `00000` · มีตัวเลข 1–5 หลัก = เติม 0 หน้า · อื่น ๆ = null (เทียบไม่ได้) */
export function normalizeBranch(code: string | null | undefined): string | null {
  const c = (code ?? '').trim();
  if (!c) return HEAD_OFFICE_CODE;
  if (/^\d{1,5}$/.test(c)) return c.padStart(5, '0');
  if (/^(สำนักงานใหญ่|head\s*office)$/i.test(c)) return HEAD_OFFICE_CODE;
  return null;
}

const normName = (v: string | null | undefined) =>
  (v ?? '').normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();

/** ชื่อสำหรับเก็บ/ส่ง — ช่องว่างซ้อนเหลือช่องเดียว */
const cleanName = (v: string) => v.normalize('NFC').replace(/\s+/g, ' ').trim();

/**
 * คำค้น `searchText` ของคู่ค้าที่ไม่มีเลขภาษี — คำที่ยาวที่สุดในชื่อ (ไม่ใช้ทั้งชื่อ: ช่องว่าง/คำนำหน้าที่บัญชีพิมพ์ต่างกันทำให้ค้นไม่เจอ)
 * ผลค้นกรองด้วยชื่อเต็มตรงตัวอีกชั้นเสมอ (กติกาข้อ 2)
 */
export function searchTokenOf(name: string): string {
  const words = cleanName(name).split(' ').filter(Boolean);
  return (words.sort((a, b) => b.length - a.length)[0] ?? '').slice(0, 100);
}

/** ผู้ติดต่อฝั่ง PEAK ตรงกับคู่ค้านี้ไหม (กติกาข้อ 1/2) — `unsure` = เลขภาษีตรงแต่สาขาฝั่ง PEAK อ่านเป็นรหัสไม่ได้ */
export function contactMatch(c: PeakContact, p: PeakParty): 'yes' | 'no' | 'unsure' {
  const tax = digits(p.taxId);
  if (tax) {
    if (digits(c.taxNumber) !== tax) return 'no';
    const theirs = normalizeBranch(c.branchCode);
    if (theirs === null) return 'unsure';
    return theirs === (normalizeBranch(p.branchCode) ?? HEAD_OFFICE_CODE) ? 'yes' : 'no';
  }
  return normName(c.name) === normName(p.legalName) ? 'yes' : 'no';
}

export const contactMatches = (c: PeakContact, p: PeakParty) => contactMatch(c, p) === 'yes';

/** รูปแบบกิจการ ([C-NUM] ContactType) จากประเภทคู่ค้า + คำนำหน้า/ท้ายชื่อที่ชัดเจน — ไม่ชัด = 7 อื่นๆ */
export function contactTypeOf(p: PeakParty): number {
  if (p.entityType === 'INDIVIDUAL') return CONTACT_TYPE.individual;
  const n = p.legalName.normalize('NFC').trim();
  const lower = n.toLowerCase();
  if (/^ห้างหุ้นส่วนสามัญ/.test(n)) return CONTACT_TYPE.ordinaryPartnership;
  if (/^(ห้างหุ้นส่วนจำกัด|หจก\.?)/.test(n) || /limited partnership$/.test(lower))
    return CONTACT_TYPE.limitedPartnership;
  if (/^(บริษัท|บมจ\.?)/.test(n) && /\(มหาชน\)|มหาชน/.test(n)) return CONTACT_TYPE.publicCompany;
  if (/public company limited|\bpcl\.?$/.test(lower)) return CONTACT_TYPE.publicCompany;
  if (/^(บริษัท|บจก\.?)/.test(n) || /(co\.,?\s*ltd\.?|company limited)$/.test(lower))
    return CONTACT_TYPE.company;
  return CONTACT_TYPE.other;
}

const neededFinance = (role: PeakPartyRole) =>
  role === 'customer' ? FINANCE_TYPE_UNVERIFIED.revenue : FINANCE_TYPE_UNVERIFIED.expense;

/** contactFinanceType ที่ครอบคลุมบทบาทเดิม + บทบาทนี้ ([UNVERIFIED] 0 = ทั้งสองฝั่ง) · ไม่มีค่าเดิม = บทบาทนี้ */
export function mergedFinanceType(current: number | undefined, role: PeakPartyRole): number {
  const need = neededFinance(role);
  if (current === FINANCE_TYPE_UNVERIFIED.both || current === need) return current;
  if (current === FINANCE_TYPE_UNVERIFIED.revenue || current === FINANCE_TYPE_UNVERIFIED.expense)
    return FINANCE_TYPE_UNVERIFIED.both;
  return need;
}

/** body 1 รายการของ `POST /Contacts` ([C-POST] — บังคับ `name`, `type`; `prefixNameType` บังคับเมื่อ type 5) */
export function newContactBody(p: PeakParty): PeakContact {
  const tax = digits(p.taxId);
  const type = contactTypeOf(p);
  return {
    name: cleanName(p.legalName).slice(0, CONTACT_NAME_MAX),
    type,
    ...(type === CONTACT_TYPE.individual ? { prefixNameType: PREFIX_NONE } : {}),
    ...(tax
      ? { taxNumber: tax, branchCode: normalizeBranch(p.branchCode) ?? HEAD_OFFICE_CODE }
      : {}),
    ...(p.address?.trim() ? { address: p.address.trim().slice(0, CONTACT_ADDRESS_MAX) } : {}),
    ...(p.zipCode?.trim() ? { postCode: p.zipCode.trim() } : {}),
    contactFinanceType: neededFinance(p.role),
  };
}

/** body ของ `/Contacts/edit` เมื่อต้องแก้ (null = ไม่ต้องแก้) — ไม่ทับค่าที่มีอยู่ (ข้อ 4) · ตัดช่องผลลัพธ์ (resCode/resDesc/id) ออก */
export function contactPatch(c: PeakContact, p: PeakParty): PeakContact | null {
  const finance = mergedFinanceType(c.contactFinanceType, p.role);
  const addAddress = !c.address?.trim() && !!p.address?.trim();
  const addZip = !c.postCode?.trim() && !!p.zipCode?.trim();
  if (finance === c.contactFinanceType && !addAddress && !addZip) return null;
  const { resCode: _rc, resDesc: _rd, id: _id, ...rest } = c;
  void _rc;
  void _rd;
  void _id;
  return {
    ...rest,
    contactFinanceType: finance,
    ...(addAddress ? { address: p.address!.trim().slice(0, CONTACT_ADDRESS_MAX) } : {}),
    ...(addZip ? { postCode: p.zipCode!.trim() } : {}),
  };
}

/** ช่องที่ `contactPatch` เปลี่ยนจากรายการเดิม — sync log ของ edit บันทึกแค่ชื่อช่อง + id (ไม่มีบัญชีธนาคาร/โทร/อีเมล/ที่อยู่) */
export function changedKeys(before: PeakContact, after: PeakContact): string[] {
  return Object.keys(after).filter((k) => JSON.stringify(after[k]) !== JSON.stringify(before[k]));
}

/** body สำหรับ sync log — ไม่มีเลขผู้เสียภาษี/เลขบัตร */
function redacted(c: PeakContact): PeakContact {
  return c.taxNumber ? { ...c, taxNumber: '[redacted]' } : c;
}

/** คำตอบสำหรับ sync log — resCode/จำนวน/id เท่านั้น (ไม่มีชื่อ เลขภาษี ที่อยู่) */
function logContacts(j: unknown): unknown {
  const env = (j && typeof j === 'object' ? (j as Record<string, unknown>) : {}) as Record<
    string,
    unknown
  >;
  const k = Object.keys(env).find((x) => x.toLowerCase() === 'peakcontacts');
  const e = (k ? env[k] : null) as Record<string, unknown> | null;
  if (!e || typeof e !== 'object') return null;
  const list = listIn<PeakContact>(e, 'contacts');
  return {
    resCode: resCodeOf(e),
    resDesc: resDescOf(e),
    contacts: list.map((c) => ({ id: c.id, resCode: resCodeOf(c), resDesc: resDescOf(c) })),
  };
}

/** id ของผู้ติดต่อ (สตริงไม่ว่าง) — ไม่มี = null */
function idOf(c: PeakContact | undefined): string | null {
  const id = c?.id;
  return typeof id === 'string' && id.trim() ? id.trim() : null;
}

/** error ระหว่างค้นที่คืนทันที (ไล่ทุกหน้าก็จะล้มเหมือนกัน) — อื่น ๆ (VALIDATION / NOT_FOUND) = ค้นแบบนี้ไม่ได้ → ไล่ทุกหน้า */
const RAISE_DURING_SEARCH: ReadonlySet<string> = new Set(['TRANSIENT', 'AMBIGUOUS', 'AUTH']);

type Search =
  | { kind: 'taxId'; taxId: string; branchCode?: string }
  | { kind: 'text'; text: string }
  | { kind: 'all' };

export class PeakContacts {
  private readonly inflight = new Map<string, Promise<UpsertContactResult>>();

  constructor(private readonly http: PeakHttp) {}

  /** หน้าหนึ่งของการค้น */
  private async page(ctx: ErpContext, s: Search, page: number) {
    const byTax = s.kind === 'taxId';
    const r = await this.http.call(
      ctx,
      'GET',
      byTax ? PEAK_CONTACTS_PATH : PEAK_CONTACTS_LIST_PATH,
      {
        envelope: 'PeakContacts',
        query: {
          ...(s.kind === 'taxId' ? { taxId: s.taxId, branchCode: s.branchCode } : {}),
          ...(s.kind === 'text' ? { searchText: s.text } : {}),
          limit: PEAK_PAGE_SIZE,
          page,
        },
        logResponse: logContacts,
      },
    );
    if (!r.ok) return r;
    return {
      ok: true as const,
      list: listIn<PeakContact>(r.envelope, 'contacts'),
      // [C-LIST] ตัวอย่าง not found: totalContact เป็นจำนวนทั้งหมด — ใช้เฉพาะการอ่านแบบไม่กรอง
      total: s.kind === 'all' ? totalIn(r.envelope, 'totalContact') : null,
    };
  }

  /**
   * ผู้ติดต่อที่ตรงกับคู่ค้า — ค้นด้วยช่องที่เอกสารมี (taxId / searchText) แล้วกรองเองเสมอ · PEAK ปฏิเสธช่องค้น (VALIDATION/NOT_FOUND)
   * = อ่านทุกหน้า (`all`) · error เรื่องเครือข่าย/สิทธิ์ (TRANSIENT / AMBIGUOUS / AUTH) คืนทันที
   * แบ่งหน้าด้วย `pagingDone` (หน้าสั้นไม่ใช่หน้าสุดท้าย) + หยุดเมื่อหน้าไม่มี id ใหม่ (ปลายทางไม่สน `page`)
   */
  async find(
    ctx: ErpContext,
    p: PeakParty,
  ): Promise<{ ok: true; matches: PeakContact[]; unsure: PeakContact[] } | PeakFail> {
    const tax = digits(p.taxId);
    const searches: Search[] = tax
      ? [
          { kind: 'taxId', taxId: tax },
          {
            kind: 'taxId',
            taxId: tax,
            branchCode: normalizeBranch(p.branchCode) ?? HEAD_OFFICE_CODE,
          },
        ]
      : [{ kind: 'text', text: searchTokenOf(p.legalName) }];
    let rejected = false;
    for (const s of [...searches, { kind: 'all' } as Search]) {
      // ไล่ทุกหน้าเฉพาะเมื่อช่องค้นถูกปฏิเสธ — ช่องค้นตามเอกสารตอบ "ไม่พบ" = ไม่พบ
      if (s.kind === 'all' && !rejected) break;
      const found = new Map<string, PeakContact>();
      const unsure = new Map<string, PeakContact>();
      const ids = new Set<string>();
      let seen = 0;
      let searchRejected = false;
      for (let page = 1; ; page++) {
        if (page > PEAK_MAX_PAGES)
          return fail(
            'VALIDATION',
            'contact_scan_limit',
            `more than ${PEAK_MAX_PAGES} pages of PEAK contacts to search — set the contact code of ${p.code} manually`,
          );
        const r = await this.page(ctx, s, page);
        if (!r.ok) {
          if (s.kind !== 'all' && !RAISE_DURING_SEARCH.has(r.errorClass)) {
            searchRejected = true; // ค้นแบบนี้ไม่ได้ → ไล่ทุกหน้าแทน
            break;
          }
          return r;
        }
        let fresh = 0;
        for (const c of r.list) {
          const id = idOf(c);
          if (id && !ids.has(id)) {
            ids.add(id);
            fresh++;
          }
          const m = contactMatch(c, p);
          if (m === 'no') continue;
          if (!id)
            return fail(
              'TRANSIENT',
              'invalid_response',
              'PEAK returned a matching contact without id',
            );
          (m === 'yes' ? found : unsure).set(id, c);
        }
        seen += r.list.length;
        if (!fresh || pagingDone(r.list.length, seen, r.total)) break;
      }
      if (searchRejected) {
        rejected = true;
        continue;
      }
      if (found.size || unsure.size)
        return { ok: true, matches: [...found.values()], unsure: [...unsure.values()] };
      if (s.kind === 'all') break;
    }
    return { ok: true, matches: [], unsure: [] };
  }

  /**
   * upsert 1 ราย — คำขอของคู่ค้าเดียวกัน (เลขภาษี+สาขา หรือชื่อ — **ไม่แยกบทบาท**) ใน process เดียวกันเข้าคิวทีละคำขอ:
   * คำขอที่สองเริ่มหลังคำขอแรกจบ จึงหาเจอรายที่เพิ่งสร้างและรวม contactFinanceType แทนการสร้างซ้ำ
   */
  upsert(ctx: ErpContext, p: PeakParty): Promise<UpsertContactResult> {
    const key = [
      ctx.tenantId,
      ctx.connectorId ?? '-',
      ctx.config.environment ?? '',
      digits(p.taxId)
        ? `${digits(p.taxId)}/${normalizeBranch(p.branchCode) ?? HEAD_OFFICE_CODE}`
        : `n:${normName(p.legalName)}`,
    ].join('|');
    const prev = this.inflight.get(key);
    const run: Promise<UpsertContactResult> = (
      prev ? prev.catch(() => null) : Promise.resolve(null)
    )
      .then(() => this.doUpsert(ctx, p))
      .finally(() => {
        if (this.inflight.get(key) === run) this.inflight.delete(key);
      });
    this.inflight.set(key, run);
    return run;
  }

  private async doUpsert(ctx: ErpContext, p: PeakParty): Promise<UpsertContactResult> {
    if (!p.legalName?.trim())
      return fail('VALIDATION', 'contact_invalid', `party ${p.code} has no name`);
    const tax = digits(p.taxId);
    if (p.taxId && tax.length !== 13)
      return fail('VALIDATION', 'contact_invalid', `party ${p.code}: tax id must have 13 digits`);
    const f = await this.find(ctx, p);
    if (!f.ok) return f;
    const all = [...f.matches, ...f.unsure];
    if (f.matches.length > 1 || f.unsure.length)
      return fail(
        'VALIDATION',
        'contact_ambiguous',
        `${all.length} PEAK contacts may match ${p.code} (ids ${all
          .map((c) => String(c.id))
          .slice(0, 5)
          .join(', ')}) — set the contact code manually`,
      );
    const match = f.matches[0];
    if (match) {
      const id = idOf(match)!;
      if (!contactPatch(match, p))
        return { ok: true, contactId: id, created: false, updated: false };
      // ต้องแก้: อ่านรายการเต็มก่อน (ผลค้น/รายการ list อาจมีไม่ครบทุกช่อง — edit อาจแทนทั้งรายการ [UNVERIFIED])
      const g = await this.http.call(ctx, 'GET', PEAK_CONTACTS_PATH, {
        envelope: 'PeakContacts',
        query: { id },
        logResponse: logContacts,
      });
      if (!g.ok) return g;
      const cur = listIn<PeakContact>(g.envelope, 'contacts').find((x) => idOf(x) === id);
      if (!cur)
        return fail(
          'TRANSIENT',
          'invalid_response',
          `PEAK GET /Contacts?id= did not return contact ${id} — try again`,
        );
      const patch = contactPatch(cur, p);
      if (!patch) return { ok: true, contactId: id, created: false, updated: false };
      const u = await this.http.call(ctx, 'POST', PEAK_CONTACTS_EDIT_PATH, {
        envelope: 'PeakContacts',
        body: { PeakContacts: { id, contacts: patch } },
        logBody: { PeakContacts: { id, changed: changedKeys(cur, patch) } },
        logResponse: logContacts,
      });
      if (!u.ok) return u;
      const item = listIn<PeakContact>(u.envelope, 'contacts')[0];
      // ซอง "200" แต่ไม่มีรายการ = ไม่รู้ผล (edit ซ้ำได้ — ค่าเดิมเขียนทับค่าเดิม)
      if (!item)
        return fail('TRANSIENT', 'invalid_response', 'PEAK /Contacts/edit returned no contact');
      const code = resCodeOf(item);
      if (code !== '200') return resCodeFail(code, resDescOf(item), 'POST /Contacts/edit');
      return { ok: true, contactId: id, created: false, updated: true };
    }
    const body = newContactBody(p);
    const c = await this.http.call(ctx, 'POST', PEAK_CONTACTS_PATH, {
      envelope: 'PeakContacts',
      body: { PeakContacts: { contacts: [body] } },
      logBody: { PeakContacts: { contacts: [redacted(body)] } },
      logResponse: logContacts,
    });
    if (!c.ok) return c;
    const item = listIn<PeakContact>(c.envelope, 'contacts')[0];
    // [C-POST] ตัวอย่าง "Bad request": ซอง "200" แต่รายการ resCode "400"
    const code = item ? resCodeOf(item) : '';
    if (item && code && code !== '200') return resCodeFail(code, resDescOf(item), 'POST /Contacts');
    const id = idOf(item);
    if (!id)
      return fail(
        'AMBIGUOUS',
        'invalid_response',
        'PEAK did not return the new contact id — search before creating again',
      );
    return { ok: true, contactId: id, created: true, updated: false };
  }
}
