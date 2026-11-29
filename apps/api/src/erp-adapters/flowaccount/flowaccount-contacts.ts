import type { ErpContext } from '../../modules/erp/erp-adapter';
import {
  CONTACT_GROUP,
  CONTACT_TYPE,
  FLOWACCOUNT_CONTACTS_PATH,
  FLOWACCOUNT_MAX_PAGES,
  FLOWACCOUNT_PAGE_SIZE,
  type FlowAccountContact,
  type FlowAccountPage,
  HEAD_OFFICE_CODE,
  HEAD_OFFICE_NAME,
  SEARCH_STRING_MATCHES_TAX_ID_UNVERIFIED,
} from './flowaccount-api';
import { fail, type FaFail, type FlowAccountHttp, pagingDone } from './flowaccount-http';

/**
 * P1-ST5-T02 upsert ผู้ติดต่อใน FlowAccount (R-01 ข้อ 1: "ลูกค้า/รถร่วม จับคู่ด้วยเลขผู้เสียภาษี + สาขา") — ใช้โดย pushInvoice/pushSettlement
 * (P1-ST5-T03/T04) ก่อนสร้างเอกสารร่าง เมื่อ canonical ยังไม่มีรหัสผู้ติดต่อฝั่ง FlowAccount (`externalId` จาก external_mapping)
 *
 * ที่มา [SPEC tag Contacts]: `GET /contacts` (`currentPage`, `pageSize`, `searchString` = "contact name or code") ·
 * `POST /contacts` (body `Contact` — บังคับ `contactGroup`, `contactType`, `contactName`) · `PUT /contacts/{id}` (body `Contact`)
 *
 * กติกาจับคู่ (ของเรา — เอกสาร FlowAccount ไม่มี endpoint upsert):
 * 1. มีเลขผู้เสียภาษี: ตรงกันเมื่อเลข 13 หลักเท่ากัน **และ** สาขาเท่ากัน (สาขาว่าง/"สำนักงานใหญ่" = `00000`) —
 *    ค้นด้วย `searchString=<เลขภาษี>` ก่อน ([UNVERIFIED] ว่าค้นเลขภาษีได้) ไม่พบ = อ่านทุกหน้า (≤ 10,000 ราย) แล้วกรองเอง
 * 2. ไม่มีเลขผู้เสียภาษี (เช่น รถร่วมบุคคลธรรมดาที่ไม่ประกาศ `carrier.taxId` — D-80): ตรงกันเมื่อชื่อเท่ากัน (ตัดช่องว่าง/ตัวพิมพ์)
 *    — ค้นด้วยชื่อ (`searchString` ค้นชื่อได้ตามเอกสาร) · ไม่ส่งเลขภาษีที่ TMS ไม่มี (ฝั่งบัญชีกรอกเองได้)
 * 3. พบ 1 ราย = ใช้รายนั้น · พบ > 1 ราย = **ไม่เดา** → VALIDATION `contact_ambiguous` (ให้คนกำหนดรหัสผู้ติดต่อในหน้า mapping) ·
 *    ไม่พบ = สร้างใหม่ (`contactCode` ไม่ส่ง — SPEC ประกาศ type integer แต่ตัวอย่างเป็น "C0001" ขัดกันเอง: [UNVERIFIED])
 * 4. พบแล้ว: [DECISION — lead 29 พ.ย. 2569, ย้อนได้] **ไม่ทับ**ข้อมูลที่ฝั่งบัญชีกรอกไว้ — แก้เฉพาะ `contactType` ให้ครอบคลุมบทบาท
 *    (ลูกค้า 3 + ผู้จำหน่าย 5 = 7) และเติมที่อยู่/รหัสไปรษณีย์ที่ยังว่าง · ส่ง body เต็มของรายเดิมไปกับ PUT
 *    ([UNVERIFIED] PUT แทนทั้งรายการหรือแก้บางช่อง — ส่งเต็มปลอดภัยทั้งสองแบบ)
 * - เลขภาษีตรงแต่สาขาฝั่ง FlowAccount อ่านเป็นรหัสไม่ได้ = "ไม่แน่ใจ" → `contact_ambiguous` (ไม่สร้างใหม่)
 * - เรียกซ้ำกับรายเดิม = ไม่สร้างซ้ำ (ข้อ 1/2 หาเจอ) · เรียกซ้อนกันใน process เดียวกัน (ทุกบทบาท) = เข้าคิวทีละคำขอ ·
 *   **ข้าม process ยังแข่งกันได้** — ผู้เรียก (T03/T04) ต้องถือ lock ต่อ connector+คู่ค้าก่อนเรียก
 * - ข้อผิดพลาดเครือข่ายหลังส่ง POST/PUT = AMBIGUOUS (อาจบันทึกแล้ว) — รอบถัดไปค้นก่อนสร้างเสมอ จึงไม่เกิดรายซ้ำ
 * - adapter ไม่เขียนฐาน TMS — ผล (`contactId`) ให้ผู้เรียกคืนใน PushResult/raw (core บันทึก mapping ใน T03)
 */

export type FlowAccountPartyRole = 'customer' | 'vendor';

export interface FlowAccountParty {
  role: FlowAccountPartyRole;
  /** รหัสคู่ค้าของ TMS (ใช้ในข้อความเท่านั้น) */
  code: string;
  legalName: string;
  taxId: string | null;
  branchCode: string | null;
  /** INDIVIDUAL = บุคคลธรรมดา (contactGroup 1) · อื่น/ไม่ระบุ = นิติบุคคล (3) */
  entityType?: string | null;
  address?: string | null;
  zipCode?: string | null;
}

export type UpsertContactResult =
  { ok: true; contactId: string; created: boolean; updated: boolean } | FaFail;

const digits = (v: string | null | undefined) => (v ?? '').replace(/\D/g, '');

/** สาขาเป็นรหัส 5 หลัก — ว่าง / "สำนักงานใหญ่" / "Head Office" = `00000` · มีตัวเลข = เลขนั้นเติม 0 หน้า · อื่น ๆ = null (เทียบไม่ได้) */
export function normalizeBranch(
  code: string | null | undefined,
  name?: string | null,
): string | null {
  const c = (code ?? '').trim();
  if (/^\d{1,5}$/.test(c)) return c.padStart(5, '0');
  const n = (name ?? '').trim();
  if (!c && (!n || n === HEAD_OFFICE_NAME || /^head\s*office$/i.test(n))) return HEAD_OFFICE_CODE;
  const m = /(\d{1,5})/.exec(c || n);
  return m ? m[1]!.padStart(5, '0') : null;
}

const normName = (v: string | null | undefined) =>
  (v ?? '').normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * ผู้ติดต่อฝั่ง FlowAccount ตรงกับคู่ค้านี้ไหม (กติกาข้อ 1/2) — `unsure` = เลขภาษีตรงแต่สาขาฝั่ง FlowAccount อ่านเป็นรหัสไม่ได้
 * (เช่น `contactBranch` "สาขาบางนา" ไม่มีรหัส) → ผู้เรียกถือเป็น "ไม่แน่ใจ" ไม่สร้างใหม่ ไม่เลือกเอง (`contact_ambiguous`)
 */
export function contactMatch(c: FlowAccountContact, p: FlowAccountParty): 'yes' | 'no' | 'unsure' {
  const tax = digits(p.taxId);
  if (tax) {
    if (digits(c.contactTaxId) !== tax) return 'no';
    const theirs = normalizeBranch(c.contactBranchCode, c.contactBranch);
    if (theirs === null) return 'unsure';
    return theirs === (normalizeBranch(p.branchCode) ?? HEAD_OFFICE_CODE) ? 'yes' : 'no';
  }
  return normName(c.contactName) === normName(p.legalName) ? 'yes' : 'no';
}

export const contactMatches = (c: FlowAccountContact, p: FlowAccountParty) =>
  contactMatch(c, p) === 'yes';

const neededType = (role: FlowAccountPartyRole) =>
  role === 'customer' ? CONTACT_TYPE.customer : CONTACT_TYPE.vendor;

/** contactType ที่ครอบคลุมบทบาทเดิม + บทบาทนี้ */
export function mergedContactType(current: number | undefined, role: FlowAccountPartyRole): number {
  const need = neededType(role);
  if (current === CONTACT_TYPE.both || current === need) return current;
  if (current === CONTACT_TYPE.customer || current === CONTACT_TYPE.vendor)
    return CONTACT_TYPE.both;
  return need;
}

function branchFields(p: FlowAccountParty) {
  const b = normalizeBranch(p.branchCode) ?? HEAD_OFFICE_CODE;
  return {
    contactBranchCode: b,
    contactBranch: b === HEAD_OFFICE_CODE ? HEAD_OFFICE_NAME : `สาขา ${b}`,
  };
}

/** body ของ POST /contacts ([SPEC `Contact`]) */
export function newContactBody(p: FlowAccountParty): FlowAccountContact {
  const tax = digits(p.taxId);
  return {
    contactGroup: p.entityType === 'INDIVIDUAL' ? CONTACT_GROUP.individual : CONTACT_GROUP.juristic,
    contactType: neededType(p.role),
    contactName: p.legalName.trim().slice(0, 250),
    ...(tax ? { contactTaxId: tax, ...branchFields(p) } : {}),
    ...(p.address?.trim() ? { contactAddress: p.address.trim().slice(0, 500) } : {}),
    ...(p.zipCode?.trim() ? { contactZipCode: p.zipCode.trim() } : {}),
  };
}

/** body ของ PUT เมื่อต้องแก้ (null = ไม่ต้องแก้) — ไม่ทับค่าที่มีอยู่ (ข้อ 4) */
export function contactPatch(
  c: FlowAccountContact,
  p: FlowAccountParty,
): FlowAccountContact | null {
  const type = mergedContactType(c.contactType, p.role);
  const addAddress = !c.contactAddress?.trim() && !!p.address?.trim();
  const addZip = !c.contactZipCode?.trim() && !!p.zipCode?.trim();
  if (type === c.contactType && !addAddress && !addZip) return null;
  return {
    ...c,
    contactType: type,
    ...(addAddress ? { contactAddress: p.address!.trim().slice(0, 500) } : {}),
    ...(addZip ? { contactZipCode: p.zipCode!.trim() } : {}),
  };
}

/** รายการจาก ContactResponse.data.list */
function listOf(data: unknown): FlowAccountContact[] {
  const l = (data as FlowAccountPage<FlowAccountContact> | undefined)?.list;
  return Array.isArray(l) ? l.filter((x) => x && typeof x === 'object') : [];
}

/** id ของผู้ติดต่อ (ตัวเลขหรือสตริงไม่ว่าง) — ไม่มี = null */
function idOf(c: FlowAccountContact | undefined): string | null {
  const id = c?.id;
  return (typeof id === 'number' && Number.isFinite(id)) || (typeof id === 'string' && id.trim())
    ? String(id).trim()
    : null;
}

/** error ระหว่างค้นที่คืนทันที (ไล่ทุกหน้าก็จะล้มเหมือนกัน) — อื่น ๆ = ค้นแบบนี้ไม่ได้ → ไล่ทุกหน้า */
const RAISE_DURING_SEARCH: ReadonlySet<string> = new Set(['TRANSIENT', 'AMBIGUOUS', 'AUTH']);

/** [UNVERIFIED] id ของผู้ติดต่อที่ POST/PUT บันทึก — `data.list[0].id` หรือ `data.id` */
function savedId(data: unknown): string | null {
  const first = listOf(data)[0] ?? (data as FlowAccountContact | undefined);
  const id = first?.id;
  return (typeof id === 'number' && Number.isFinite(id)) || (typeof id === 'string' && id.trim())
    ? String(id).trim()
    : null;
}

export class FlowAccountContacts {
  private readonly inflight = new Map<string, Promise<UpsertContactResult>>();

  constructor(private readonly http: FlowAccountHttp) {}

  /** หน้าหนึ่งของ GET /contacts */
  private async page(ctx: ErpContext, page: number, search: string | null) {
    const q = new URLSearchParams({
      currentPage: String(page),
      pageSize: String(FLOWACCOUNT_PAGE_SIZE),
    });
    if (search) q.set('searchString', search);
    const r = await this.http.call<FlowAccountPage<FlowAccountContact>>(
      ctx,
      'GET',
      `${FLOWACCOUNT_CONTACTS_PATH}?${q.toString()}`,
    );
    if (!r.ok) return r;
    const d = r.json.data;
    return { ok: true as const, list: listOf(d), total: Number(d?.total ?? NaN) };
  }

  /**
   * ผู้ติดต่อที่ตรงกับคู่ค้า — ลองค้นด้วย `searchString` ก่อน (เลขภาษี หรือชื่อเมื่อไม่มีเลขภาษี) แล้วไล่ทุกหน้า (`search=null`)
   * เมื่อค้นไม่พบ **หรือค้นแล้ว FlowAccount ปฏิเสธ** (เช่น 400 เพราะ SPEC ประกาศ `searchString` เป็น integer — [UNVERIFIED]) ·
   * error ที่เป็นเรื่องเครือข่าย/สิทธิ์ (TRANSIENT / AMBIGUOUS / AUTH) คืนทันที (ไล่หน้าก็ล้มเหมือนกัน)
   * แบ่งหน้าด้วย `pagingDone` (หน้าสั้นไม่ใช่หน้าสุดท้ายเมื่อมี `total`)
   */
  async find(
    ctx: ErpContext,
    p: FlowAccountParty,
  ): Promise<{ ok: true; matches: FlowAccountContact[]; unsure: FlowAccountContact[] } | FaFail> {
    const tax = digits(p.taxId);
    const searches: (string | null)[] = [
      ...(tax
        ? SEARCH_STRING_MATCHES_TAX_ID_UNVERIFIED
          ? [tax]
          : []
        : [p.legalName.trim().slice(0, 100)]),
      null,
    ];
    for (const search of searches) {
      const found = new Map<string, FlowAccountContact>();
      const unsure = new Map<string, FlowAccountContact>();
      let seen = 0;
      let rejected = false;
      for (let page = 1; ; page++) {
        if (page > FLOWACCOUNT_MAX_PAGES)
          return fail(
            'VALIDATION',
            'contact_scan_limit',
            `more than ${FLOWACCOUNT_MAX_PAGES} pages of FlowAccount contacts to search — set the contact code of ${p.code} manually`,
          );
        const r = await this.page(ctx, page, search);
        if (!r.ok) {
          if (search !== null && !RAISE_DURING_SEARCH.has(r.errorClass)) {
            rejected = true; // ค้นแบบนี้ไม่ได้ → ไล่ทุกหน้าแทน
            break;
          }
          return r;
        }
        for (const c of r.list) {
          const m = contactMatch(c, p);
          if (m === 'no') continue;
          const id = idOf(c);
          if (!id)
            return fail(
              'TRANSIENT',
              'invalid_response',
              'FlowAccount returned a matching contact without id',
            );
          (m === 'yes' ? found : unsure).set(id, c);
        }
        seen += r.list.length;
        if (pagingDone(r.list.length, seen, r.total, FLOWACCOUNT_PAGE_SIZE)) break;
      }
      if (!rejected && (found.size || unsure.size))
        return { ok: true, matches: [...found.values()], unsure: [...unsure.values()] };
    }
    return { ok: true, matches: [], unsure: [] };
  }

  /**
   * upsert 1 ราย — คำขอของคู่ค้าเดียวกัน (เลขภาษี+สาขา หรือชื่อ — **ไม่แยกบทบาท**) ใน process เดียวกันเข้าคิวทีละคำขอ:
   * คำขอที่สองเริ่มหลังคำขอแรกจบ จึงหาเจอรายที่เพิ่งสร้างและรวม contactType (ลูกค้า + ผู้จำหน่าย = 7) แทนการสร้างซ้ำ
   * ข้าม process (หลาย worker) ยังแข่งกันได้ — T03 ต้องกันด้วย lock ฝั่ง core (advisory lock ต่อ connector+คู่ค้า) ก่อนเรียก
   */
  upsert(ctx: ErpContext, p: FlowAccountParty): Promise<UpsertContactResult> {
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

  private async doUpsert(ctx: ErpContext, p: FlowAccountParty): Promise<UpsertContactResult> {
    if (!p.legalName?.trim())
      return fail('VALIDATION', 'contact_invalid', `party ${p.code} has no name`);
    const tax = digits(p.taxId);
    if (p.taxId && tax.length !== 13)
      return fail('VALIDATION', 'contact_invalid', `party ${p.code}: tax id must have 13 digits`);
    const f = await this.find(ctx, p);
    if (!f.ok) return f;
    // หลายราย หรือมีรายที่เลขภาษีตรงแต่สาขาเทียบไม่ได้ = ไม่เดา ไม่สร้างเพิ่ม
    const all = [...f.matches, ...f.unsure];
    if (f.matches.length > 1 || f.unsure.length)
      return fail(
        'VALIDATION',
        'contact_ambiguous',
        `${all.length} FlowAccount contacts may match ${p.code} (ids ${all
          .map((c) => String(c.id))
          .slice(0, 5)
          .join(', ')}) — set the contact code manually`,
      );
    const cur = f.matches[0];
    if (cur) {
      const id = idOf(cur)!;
      const patch = contactPatch(cur, p);
      if (!patch) return { ok: true, contactId: id, created: false, updated: false };
      const u = await this.http.call(
        ctx,
        'PUT',
        `${FLOWACCOUNT_CONTACTS_PATH}/${encodeURIComponent(id)}`,
        patch,
      );
      if (!u.ok) return u;
      return { ok: true, contactId: id, created: false, updated: true };
    }
    const c = await this.http.call(ctx, 'POST', FLOWACCOUNT_CONTACTS_PATH, newContactBody(p));
    if (!c.ok) return c;
    const id = savedId(c.json.data);
    if (!id)
      return fail('TRANSIENT', 'invalid_response', 'FlowAccount did not return the new contact id');
    return { ok: true, contactId: id, created: true, updated: false };
  }
}
