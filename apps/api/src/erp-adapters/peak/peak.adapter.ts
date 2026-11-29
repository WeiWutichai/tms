import type { ErpCapability, ErpMasterCodeKind } from '@tms/domain';
import {
  type CanonicalDocument,
  type CanonicalInvoice,
  type CanonicalSettlement,
  type ErpAdapter,
  ErpAdapterError,
  type ErpContext,
  type ErpMasterCodeEntry,
  type ExternalRef,
  type HealthResult,
  notImplementedError,
  notImplementedResult,
  type PaymentStatus,
  type PushResult,
} from '../../modules/erp/erp-adapter';
import {
  PEAK_MAX_PAGES,
  PEAK_PAGE_SIZE,
  PEAK_PRODUCTS_LIST_PATH,
  PEAK_SERVICES_LIST_PATH,
  PEAK_USER_PATH,
  type PeakItem,
} from './peak-api';
import { PeakContacts, type PeakParty, type UpsertContactResult } from './peak-contacts';
import {
  fail,
  listIn,
  PEAK_HEALTH_TIMEOUT_MS,
  pagingDone,
  PeakHttp,
  type PeakHttpOptions,
  pick,
  resCodeFail,
  resCodeOf,
  resDescOf,
  totalIn,
} from './peak-http';
import { PEAK_DEFINITION } from './peak.definition';

/**
 * PeakAdapter (P1-ST5-T07) — PEAK Open API หลัง `ErpAdapter` · core ไม่รู้จักไฟล์นี้ (lint-adapters กฎ 4)
 * **ทำตามเอกสารสาธารณะ ยังไม่ทดสอบกับระบบทดสอบ UAT จริง (X-03)** — ที่มาและรายการ UNVERIFIED: `peak-api.ts`,
 * `research/thai-tax-docs-research.md` §4.2.1
 *
 * **ยังไม่ลงทะเบียน** ใน `ERP_ADAPTER_FACTORIES` — catalog ยังแสดง `PEAK_DEFINITION` (COMING_SOON → tenant เชื่อมต่อไม่ได้)
 * จนกว่า UAT จริงผ่าน + มี pushInvoice (T08) · test สร้าง adapter ตรง ๆ กับ mock (`@tms/mock-peak`)
 *
 * ทำแล้ว (T07):
 * - header `Time-Stamp` (UTC yyyyMMddHHmmss) / `Time-Signature` (HMAC-SHA1 ของ Time-Stamp ด้วย connectId) / `Client-Token` / `User-Token`
 *   + ขอ Client Token (`POST /ClientToken`, อายุ 24 ชม.) cache/ต่ออายุ แยก UAT / production ตามช่อง `environment` (`peak-http.ts`)
 * - credential schema = `PEAK_DEFINITION.configFields` (`connectId`, `connectKey`, `userToken` เป็น secret → core เก็บเข้ารหัส)
 * - healthCheck = ขอ Client Token + `GET /User` (อ่านอย่างเดียว ไม่นับเป็นรายการคิดเงิน — [COUNT] นับเฉพาะ POST Create)
 *   · "แพ็กเกจไม่รองรับ API" → AUTH `plan_unsupported` [UNVERIFIED] (R-18 — core แปลงเป็นข้อความไทย)
 * - ผู้ติดต่อ: `upsertContact()` จับคู่เลขผู้เสียภาษี + สาขา (`peak-contacts.ts`) — ใช้ใน T08/T09
 * - ผังรหัสสินค้า/บริการ (`ITEM`) จาก `GET /Products/list` + `GET /Services/list` → หน้า master code + การจับคู่ค่าบริการเดิม (ST7-T18)
 *   รหัส = `code` ของ PEAK ([INV-POST] บรรทัดเอกสารส่ง `productCode` แทน `productId` ได้)
 *
 * ยังไม่ทำ (`pendingCapabilities` → core พักคำสั่ง): pushInvoice (T08), pushSettlement / อ่านกลับ / สถานะชำระ (T09) —
 * ชนิดเอกสารปลายทาง = [OPEN — นักบัญชี X-07] ห้ามเดา
 */
export const PEAK_ADAPTER_KEY = PEAK_DEFINITION.key;

const PENDING: readonly ErpCapability[] = Object.freeze([...PEAK_DEFINITION.capabilities]);

export class PeakAdapter implements ErpAdapter {
  readonly key = PEAK_ADAPTER_KEY;
  readonly displayName = PEAK_DEFINITION.displayName;
  readonly configFields = PEAK_DEFINITION.configFields;
  readonly fixedSystemOfRecord = PEAK_DEFINITION.fixedSystemOfRecord!;
  readonly entitlement = PEAK_DEFINITION.entitlement;
  readonly pendingCapabilities = PENDING;
  readonly masterCodeKinds: readonly ErpMasterCodeKind[] = Object.freeze(['ITEM'] as const);

  readonly http: PeakHttp;
  private readonly contacts: PeakContacts;

  /** test: base URL ของ mock / ยอม 127.0.0.1 / นาฬิกา */
  constructor(opts: PeakHttpOptions = {}) {
    this.http = new PeakHttp(opts);
    this.contacts = new PeakContacts(this.http);
  }

  capabilities(): ReadonlySet<ErpCapability> {
    return new Set(PEAK_DEFINITION.capabilities);
  }

  forget(tenantId: string, connectorId: string): void {
    this.http.forget(tenantId, connectorId);
  }

  async healthCheck(ctx: ErpContext): Promise<HealthResult> {
    try {
      const r = await this.http.call(ctx, 'GET', PEAK_USER_PATH, {
        envelope: 'PeakUser',
        timeoutMs: PEAK_HEALTH_TIMEOUT_MS,
        // sync log: ไม่มีชื่อ/อีเมลผู้ใช้
        logResponse: (j) => {
          const u = pick(pick(j, 'PeakUser'), 'userMerchant');
          return {
            resCode: resCodeOf(pick(j, 'PeakUser')),
            userMerchant: {
              resCode: resCodeOf(u),
              isUserTokenEnable: pick(u, 'isUserTokenEnable'),
            },
          };
        },
      });
      if (!r.ok) return r;
      // [USER] `PeakUser.userMerchant` {user, merchant{package}, isUserTokenEnable, resCode}
      const um = pick(r.envelope, 'userMerchant');
      if (!um || typeof um !== 'object')
        return fail('VALIDATION', 'unexpected_response', 'PEAK user response has no userMerchant');
      const code = resCodeOf(um);
      if (code && code !== '200') return resCodeFail(code, resDescOf(um), 'GET /User');
      if (pick(um, 'isUserTokenEnable') === false)
        return fail(
          'AUTH',
          'unauthorized',
          'the PEAK User Token is disabled — connect the application again in PEAK and enter the new User Token',
        );
      const pkg = pick(pick(um, 'merchant'), 'package');
      return {
        ok: true,
        detail: {
          environment: this.http.environmentOf(ctx),
          ...(typeof pkg === 'string' && pkg.trim() ? { package: pkg.trim().slice(0, 40) } : {}),
        },
      };
    } catch (e) {
      return fail('TRANSIENT', 'health_error', String((e as Error)?.message ?? e));
    }
  }

  /** P1-ST5-T07 upsert ผู้ติดต่อ (ลูกค้า → contactFinanceType 1 · รถร่วม → 2 · ทั้งสอง → 0) — ผู้เรียก: T08/T09 */
  upsertContact(ctx: ErpContext, party: PeakParty): Promise<UpsertContactResult> {
    return this.contacts.upsert(ctx, party);
  }

  /**
   * ผังรหัสสินค้า/บริการ (ITEM) — สินค้า ([P-LIST]) + บริการ ([S-LIST]) ทุกหน้า · รหัส = `code` (ไม่มี code = ข้าม — อ้างในบรรทัดไม่ได้)
   * รหัสซ้ำระหว่างสินค้ากับบริการ = เก็บตัวแรก (บรรทัดเอกสารอ้าง `productCode` ได้ตัวเดียว)
   */
  async fetchMasterCodes(ctx: ErpContext, kind: ErpMasterCodeKind): Promise<ErpMasterCodeEntry[]> {
    if (kind !== 'ITEM')
      throw new ErpAdapterError('CAPABILITY', {
        code: 'kind_not_supported',
        message: `PEAK has no ${kind} catalogue`,
      });
    const out = new Map<string, ErpMasterCodeEntry>();
    const sources = [
      {
        path: PEAK_PRODUCTS_LIST_PATH,
        envelope: 'PeakProducts',
        list: 'products',
        total: 'totalProduct',
      },
      {
        path: PEAK_SERVICES_LIST_PATH,
        envelope: 'PeakServices',
        list: 'services',
        total: 'totalService',
      },
    ] as const;
    for (const s of sources) {
      let seen = 0;
      let done = false;
      const ids = new Set<string>();
      for (let page = 1; page <= PEAK_MAX_PAGES; page++) {
        const r = await this.http.call(ctx, 'GET', s.path, {
          envelope: s.envelope,
          query: { limit: PEAK_PAGE_SIZE, page },
          logResponse: (j) => {
            const e = pick(j, s.envelope);
            const l = pick(e, s.list);
            return { resCode: resCodeOf(e), count: Array.isArray(l) ? l.length : null };
          },
        });
        if (!r.ok) throw new ErpAdapterError(r.errorClass, r.problem);
        const list = listIn<PeakItem>(r.envelope, s.list);
        let fresh = 0;
        for (const it of list) {
          // ไม่มี id/code = ใช้ทั้งรายการเป็น key (กันไม่ให้รายการไม่มี key ทำให้ "ไม่มีรายการใหม่" หยุดก่อนเวลา)
          const key =
            typeof it.id === 'string' && it.id
              ? `id:${it.id}`
              : typeof it.code === 'string' && it.code
                ? `code:${it.code}`
                : `raw:${JSON.stringify(it)}`;
          if (!ids.has(key)) {
            ids.add(key);
            fresh++;
          }
          const code = typeof it.code === 'string' ? it.code.trim() : '';
          if (!code || code.length > 64 || out.has(code)) continue;
          out.set(code, {
            code,
            name: (typeof it.name === 'string' ? it.name.trim().slice(0, 200) : '') || null,
          });
        }
        seen += list.length;
        // หน้าสั้นไม่ใช่หน้าสุดท้ายเมื่อมี total ([C-LIST] "each page will show 10 entries") · หน้าไม่มีรายการใหม่ = ปลายทางไม่สน `page`
        if (!fresh || pagingDone(list.length, seen, totalIn(r.envelope, s.total))) {
          done = true;
          break;
        }
      }
      if (!done)
        throw new ErpAdapterError('VALIDATION', {
          code: 'catalogue_too_large',
          message: `more than ${PEAK_MAX_PAGES * PEAK_PAGE_SIZE} PEAK ${s.list} — import the item codes from a file instead`,
        });
    }
    return [...out.values()];
  }

  // ---------- T08–T09 (รอ UAT X-03 + ชนิดเอกสาร X-07) ----------

  async pushInvoice(_ctx: ErpContext, _inv: CanonicalInvoice): Promise<PushResult> {
    return notImplementedResult('pushInvoice');
  }

  async pushSettlement(_ctx: ErpContext, _stl: CanonicalSettlement): Promise<PushResult> {
    return notImplementedResult('pushSettlement');
  }

  async fetchDocument(
    _ctx: ErpContext,
    _ref: ExternalRef,
    _hint?: CanonicalDocument,
  ): Promise<CanonicalDocument | null> {
    throw notImplementedError('fetchDocument');
  }

  async fetchPaymentStatus(_ctx: ErpContext, _ref: ExternalRef): Promise<PaymentStatus | null> {
    throw notImplementedError('fetchPaymentStatus');
  }
}
