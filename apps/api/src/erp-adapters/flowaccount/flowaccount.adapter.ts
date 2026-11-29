import type { ErpCapability, ErpMasterCodeKind } from '@tms/domain';
import {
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
  type CanonicalDocument,
} from '../../modules/erp/erp-adapter';
import {
  FLOWACCOUNT_COMPANY_INFO_PATH,
  FLOWACCOUNT_MAX_PAGES,
  FLOWACCOUNT_PAGE_SIZE,
  FLOWACCOUNT_PRODUCT_MASTERS_PATH,
  type FlowAccountPage,
  type FlowAccountProductMaster,
} from './flowaccount-api';
import {
  FlowAccountContacts,
  type FlowAccountParty,
  type UpsertContactResult,
} from './flowaccount-contacts';
import {
  FA_HEALTH_TIMEOUT_MS,
  pagingDone,
  fail,
  FlowAccountHttp,
  type FlowAccountHttpOptions,
} from './flowaccount-http';
import { FLOWACCOUNT_DEFINITION } from './flowaccount.definition';

/**
 * FlowAccountAdapter (P1-ST5-T02) — FlowAccount Open API หลัง `ErpAdapter` · core ไม่รู้จักไฟล์นี้ (lint-adapters กฎ 4)
 * **ทำตามเอกสารสาธารณะ ยังไม่ทดสอบกับ sandbox จริง (X-02)** — ที่มาและรายการ UNVERIFIED: `flowaccount-api.ts`,
 * `research/thai-tax-docs-research.md` §4.1.1
 *
 * **ยังไม่ลงทะเบียน** ใน `ERP_ADAPTER_FACTORIES` — catalog ยังแสดง `FLOWACCOUNT_DEFINITION` (COMING_SOON → tenant เชื่อมต่อไม่ได้)
 * จนกว่า sandbox จริงผ่าน + มี pushInvoice (T03) · test สร้าง adapter ตรง ๆ กับ mock (`@tms/mock-flowaccount`)
 *
 * ทำแล้ว (T02):
 * - OAuth2 `client_credentials` แยก sandbox / production ตามช่อง `environment` + token cache/ต่ออายุ (`flowaccount-http.ts`)
 * - credential schema = `FLOWACCOUNT_DEFINITION.configFields` (`clientId`, `clientSecret` เป็น secret → core เก็บเข้ารหัส
 *   `connector.credentials_enc` / FieldCipher — ไม่มีโค้ดเก็บ credential ใน adapter)
 * - healthCheck = ขอ token + `GET /company/info` (อ่านอย่างเดียว) · "แพ็กเกจไม่รองรับ API" → AUTH `plan_unsupported` (R-18 —
 *   core แปลงเป็นข้อความไทย `HEALTH_CODE_TH`)
 * - ผู้ติดต่อ: `upsertContact()` จับคู่เลขผู้เสียภาษี + สาขา (`flowaccount-contacts.ts`) — ใช้ใน T03/T04
 * - ผังรหัสสินค้า/บริการ (`ITEM`) จาก `GET /product-masters` → หน้า master code + การจับคู่ค่าบริการเดิม (ST7-T18)
 *
 * ยังไม่ทำ (`pendingCapabilities` → core พักคำสั่ง ไม่เปิดเป็นค่าเริ่มต้น): pushInvoice (T03), pushSettlement (T04),
 * fetchDocument / fetchPaymentStatus (T05) — ชนิดเอกสารปลายทาง = [OPEN — นักบัญชี X-07] ห้ามเดา
 */
export const FLOWACCOUNT_ADAPTER_KEY = FLOWACCOUNT_DEFINITION.key;

const PENDING: readonly ErpCapability[] = Object.freeze([...FLOWACCOUNT_DEFINITION.capabilities]);

export class FlowAccountAdapter implements ErpAdapter {
  readonly key = FLOWACCOUNT_ADAPTER_KEY;
  readonly displayName = FLOWACCOUNT_DEFINITION.displayName;
  readonly configFields = FLOWACCOUNT_DEFINITION.configFields;
  readonly fixedSystemOfRecord = FLOWACCOUNT_DEFINITION.fixedSystemOfRecord!;
  readonly entitlement = FLOWACCOUNT_DEFINITION.entitlement;
  readonly pendingCapabilities = PENDING;
  readonly masterCodeKinds: readonly ErpMasterCodeKind[] = Object.freeze(['ITEM'] as const);

  readonly http: FlowAccountHttp;
  private readonly contacts: FlowAccountContacts;

  /** test: base URL ของ mock / ยอม 127.0.0.1 / นาฬิกา */
  constructor(opts: FlowAccountHttpOptions = {}) {
    this.http = new FlowAccountHttp(opts);
    this.contacts = new FlowAccountContacts(this.http);
  }

  capabilities(): ReadonlySet<ErpCapability> {
    return new Set(FLOWACCOUNT_DEFINITION.capabilities);
  }

  forget(tenantId: string, connectorId: string): void {
    this.http.forget(tenantId, connectorId);
  }

  async healthCheck(ctx: ErpContext): Promise<HealthResult> {
    try {
      const r = await this.http.call<{ compnayName?: unknown }>(
        ctx,
        'GET',
        FLOWACCOUNT_COMPANY_INFO_PATH,
        undefined,
        FA_HEALTH_TIMEOUT_MS,
      );
      if (!r.ok) return r;
      if (!r.json.data || typeof r.json.data !== 'object')
        return fail('VALIDATION', 'unexpected_response', 'FlowAccount company info has no data');
      return { ok: true, detail: { environment: this.http.environmentOf(ctx) } };
    } catch (e) {
      return fail('TRANSIENT', 'health_error', String((e as Error)?.message ?? e));
    }
  }

  /** P1-ST5-T02 upsert ผู้ติดต่อ (ลูกค้า → contactType 3 · รถร่วม → 5 · ทั้งสอง → 7) — ผู้เรียก: pushInvoice/pushSettlement (T03/T04) */
  upsertContact(ctx: ErpContext, party: FlowAccountParty): Promise<UpsertContactResult> {
    return this.contacts.upsert(ctx, party);
  }

  /**
   * ผังรหัสสินค้า/บริการ (ITEM) — 1 รายการต่อ `productLists[]` ของแต่ละ product master
   * ([SPEC `ProductItem.id`]: บรรทัดเอกสารอ้าง `productLists[].id`) · ชื่อ = ชื่อสินค้า (+ หน่วยเมื่อมีหลายหน่วย, + รหัส SKU)
   */
  async fetchMasterCodes(ctx: ErpContext, kind: ErpMasterCodeKind): Promise<ErpMasterCodeEntry[]> {
    if (kind !== 'ITEM')
      throw new ErpAdapterError('CAPABILITY', {
        code: 'kind_not_supported',
        message: `FlowAccount has no ${kind} catalogue`,
      });
    const out: ErpMasterCodeEntry[] = [];
    let seen = 0;
    for (let page = 1; page <= FLOWACCOUNT_MAX_PAGES; page++) {
      const q = new URLSearchParams({
        currentPage: String(page),
        pageSize: String(FLOWACCOUNT_PAGE_SIZE),
      });
      const r = await this.http.call<FlowAccountPage<FlowAccountProductMaster>>(
        ctx,
        'GET',
        `${FLOWACCOUNT_PRODUCT_MASTERS_PATH}?${q.toString()}`,
      );
      if (!r.ok) throw new ErpAdapterError(r.errorClass, r.problem);
      const list = Array.isArray(r.json.data?.list) ? r.json.data!.list! : [];
      for (const pm of list) {
        const lists = (pm.productLists ?? []).filter(
          (l) => typeof l?.id === 'number' && Number.isFinite(l.id),
        );
        const name = (pm.name ?? '').trim();
        for (const l of lists) {
          const unit = lists.length > 1 && l.unitName ? ` (${l.unitName})` : '';
          const sku = pm.code?.trim() ? ` [${pm.code.trim()}]` : '';
          out.push({
            code: String(l.id),
            name: `${name}${unit}${sku}`.trim().slice(0, 200) || null,
          });
        }
      }
      seen += list.length;
      // หน้าสั้นไม่ใช่หน้าสุดท้ายเมื่อมี total (ปลายทางอาจจำกัด pageSize ต่ำกว่าที่ขอ — SPEC ค่าเริ่ม 20)
      if (pagingDone(list.length, seen, Number(r.json.data?.total ?? NaN), FLOWACCOUNT_PAGE_SIZE))
        return out;
    }
    throw new ErpAdapterError('VALIDATION', {
      code: 'catalogue_too_large',
      message: `more than ${FLOWACCOUNT_MAX_PAGES * FLOWACCOUNT_PAGE_SIZE} FlowAccount products — import the item codes from a file instead`,
    });
  }

  // ---------- T03–T05 (รอ sandbox X-02 + ชนิดเอกสาร X-07) ----------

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
