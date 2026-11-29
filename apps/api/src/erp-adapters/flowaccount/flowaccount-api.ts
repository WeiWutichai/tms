/**
 * P1-ST5-T02 ข้อเท็จจริงของ FlowAccount Open API ที่ adapter ใช้ — **จากเอกสารสาธารณะเท่านั้น** (อ่าน 29 พ.ย. 2569; ยังไม่มี sandbox จริง X-02)
 * สรุปพร้อมที่มาอยู่ใน `research/thai-tax-docs-research.md` §4.1.1 · ค่าที่เอกสารไม่ยืนยันติดป้าย `[UNVERIFIED — รอ sandbox X-02]`
 *
 * ที่มา:
 * - [SPEC]   https://developers.flowaccount.com/swagger.yml — OpenAPI 3.0.2 "FlowAccount Open API" (ไฟล์ที่หน้า API reference ใช้)
 *            สำเนาใน repo ทางการ https://github.com/flowaccount/open-api/blob/main/libs/api-mcp/spec/openapi.yaml (commit 18d382ba, 12 ต.ค. 2569)
 *            — path/schema ที่ใช้ในไฟล์นี้ตรงกันทั้งสองฉบับ (เทียบ 29 พ.ย. 2569)
 * - [MCP]    https://github.com/flowaccount/open-api/blob/main/libs/api-mcp/src/server.py — client ทางการของ FlowAccount
 *            (`ClientCredentialsAuth`: ขอ token / cache / ต่ออายุเมื่อ 401)
 * - [README] https://github.com/flowaccount/open-api/blob/main/libs/api-mcp/README.md §Credentials, §How it works
 * - [DEV]    https://flowaccount.com/developers §รายละเอียดแพ็กเกจ, §ทดสอบใน Sandbox
 */

/** [SPEC `servers`] [README §How it works "Base URL"] production = `/v1` · sandbox = `/test` (credential แยกกัน — [README §Credentials]) */
export const FLOWACCOUNT_BASE_URLS = Object.freeze({
  production: 'https://openapi.flowaccount.com/v1',
  sandbox: 'https://openapi.flowaccount.com/test',
} as const);
export type FlowAccountEnvironment = keyof typeof FLOWACCOUNT_BASE_URLS;
export const FLOWACCOUNT_ENVIRONMENTS = Object.keys(
  FLOWACCOUNT_BASE_URLS,
) as FlowAccountEnvironment[];
/** host จริง — test ห้ามเรียก (adapter ปฏิเสธเองเมื่อรันใน vitest) */
export const FLOWACCOUNT_REAL_HOST = 'openapi.flowaccount.com';

/**
 * [SPEC `POST /token` tag Authentication] header `Content-Type: application/x-www-form-urlencoded` ·
 * form `grant_type`, `scope`, `client_id`, `client_secret` · [README §How it works "Auth"] grant `client_credentials` scope `flowaccount-api`
 * (ช่อง `guid` ใน SPEC ไม่ได้ใช้ — client ทางการไม่ส่ง)
 */
export const FLOWACCOUNT_TOKEN_PATH = '/token';
export const FLOWACCOUNT_GRANT_TYPE = 'client_credentials';
export const FLOWACCOUNT_SCOPE = 'flowaccount-api';
/**
 * [SPEC `AuthenResponse`] `{access_token, expires_in, token_type, refresh_token, error}` ·
 * [MCP `_store`] "The gateway answers a rejected client with HTTP 200 and {"error": "invalid_client"}" →
 * HTTP 200 ที่ไม่มี `access_token` = ถูกปฏิเสธ · ไม่มี `expires_in` = 3600 วินาที (`body.get("expires_in", 3600)`)
 * · ใช้ token ถึงก่อนหมดอายุ 60 วินาที (`expires_in - 60`) · ได้ 401 = ขอ token ใหม่แล้วลองซ้ำ **ครั้งเดียว** (`async_auth_flow`)
 */
export const FLOWACCOUNT_DEFAULT_EXPIRES_IN_S = 3600;
export const FLOWACCOUNT_TOKEN_EARLY_REFRESH_S = 60;
/** [SPEC parameter `Authorization` ทุก endpoint] `Bearer accessToken` */
export const bearer = (token: string) => `Bearer ${token}`;

/** [SPEC `GET /company/info` tag Business Infomation] ใช้ใน healthCheck (อ่านอย่างเดียว ไม่สร้างเอกสาร) */
export const FLOWACCOUNT_COMPANY_INFO_PATH = '/company/info';
/** [SPEC tag Contacts] `GET/POST /contacts` · `GET/PUT/DELETE /contacts/{id}` (TMS ไม่เรียก DELETE — ไม่มี hard delete) */
export const FLOWACCOUNT_CONTACTS_PATH = '/contacts';
/**
 * [SPEC tag Product Master] `GET /product-masters` → `ListOfProductMasterResponse` ·
 * [SPEC `ProductItem.id`] "The value is able to GET by … ProductMaster > Get all Product Master … the field name is `id` in `productLists`"
 * → รหัสที่ใช้จับคู่ค่าบริการ (หน้า master code ST7-T18) = `productLists[].id`
 */
export const FLOWACCOUNT_PRODUCT_MASTERS_PATH = '/product-masters';

/**
 * [SPEC query `currentPage`, `pageSize` ของ /contacts และ /product-masters] — SPEC ไม่ระบุเพดาน pageSize
 * [UNVERIFIED — รอ sandbox X-02] ใช้ 100 ต่อหน้า (ค่าเริ่มใน SPEC ของ product-masters = 20)
 */
export const FLOWACCOUNT_PAGE_SIZE = 100;
/** เพดานจำนวนหน้าที่อ่านต่อครั้ง (กันวนไม่จบเมื่อ `total` ผิด) — 100 หน้า × 100 = 10,000 รายการ (DECISION ของเรา ไม่ใช่ของ FlowAccount) */
export const FLOWACCOUNT_MAX_PAGES = 100;

/** [SPEC `Contact.contactGroup`] 1 = บุคคลธรรมดา · 3 = นิติบุคคล */
export const CONTACT_GROUP = Object.freeze({ individual: 1, juristic: 3 } as const);
/** [SPEC `Contact.contactType`] 3 = ลูกค้า · 5 = ผู้จำหน่าย · 7 = ผู้จำหน่ายและลูกค้า */
export const CONTACT_TYPE = Object.freeze({ customer: 3, vendor: 5, both: 7 } as const);
/** [SPEC `Contact.contactBranch` default] "สำนักงานใหญ่" · [SPEC `CompanyInfoResponse.companyBranchCode` ตัวอย่าง] "00000" */
export const HEAD_OFFICE_NAME = 'สำนักงานใหญ่';
export const HEAD_OFFICE_CODE = '00000';

/**
 * [SPEC `searchString` ของ GET /contacts] "Query contact name or code" — เอกสาร**ไม่บอก**ว่าค้นเลขผู้เสียภาษีได้
 * และ SPEC ประกาศ `searchString` ของ /contacts เป็น **`type: integer`** (ของ /product-masters เป็น string) — ส่งสตริง (เลขภาษีที่ขึ้นต้น 0 / ชื่อ)
 * = [UNVERIFIED — รอ sandbox X-02] · ค้นแล้วถูกปฏิเสธ (4xx ที่ไม่ใช่เรื่องสิทธิ์) adapter ไล่ทุกหน้าแทน
 * [UNVERIFIED — รอ sandbox X-02] adapter ลองค้นด้วยเลขภาษีก่อน (ถ้าได้จะเร็ว) แล้วกรองตรงตัวเอง; ไม่พบ = ไล่ทุกหน้า (ถูกต้องเสมอ)
 * — ตั้งเป็น false เมื่อ sandbox ยืนยันว่าไม่ได้ผล (ลดคำขอ 1 ครั้ง)
 */
export const SEARCH_STRING_MATCHES_TAX_ID_UNVERIFIED = true;

/**
 * [UNVERIFIED — รอ sandbox X-02] รูปคำตอบเมื่อแพ็กเกจของลูกค้าไม่รองรับ API — [DEV] บอกแค่ว่าต้องแพ็กเกจ **Pro Business**
 * ไม่มีรหัส/ข้อความ error ในเอกสาร · ระหว่างรอ: HTTP 403 ทุกกรณี หรือข้อความ (`message`/`error`) ที่เข้ารูปนี้ = "แพ็กเกจไม่รองรับ API"
 */
export const PLAN_UNSUPPORTED_STATUS_UNVERIFIED = 403;
export const PLAN_UNSUPPORTED_TEXT_UNVERIFIED =
  /(pro\s*business|package|subscription|upgrade|plan\b|แพ็กเกจ|แพคเกจ|อัปเกรด|อัพเกรด)/i;

/**
 * [SPEC response schemas `ContactResponse`/`ProductResponse`/…] ซองคำตอบ `{status, message, code, data}`
 * [UNVERIFIED — รอ sandbox X-02] HTTP 2xx + `status:false` = ถูกปฏิเสธ (SPEC บรรยาย `status` = "action success")
 */
export interface FlowAccountEnvelope<T> {
  status?: boolean;
  message?: string;
  code?: number;
  data?: T;
}

/** [SPEC `Contact`] ช่องที่ adapter อ่าน/เขียน */
export interface FlowAccountContact {
  id?: number | string;
  contactGroup?: number;
  contactType?: number;
  contactCode?: string | number;
  contactName?: string;
  contactAddress?: string;
  contactZipCode?: string;
  contactTaxId?: string;
  contactBranchCode?: string;
  contactBranch?: string;
  contactEmail?: string;
  [k: string]: unknown;
}

/** [SPEC `ContactResponse.data`] / [SPEC `ListOfProductMasterResponse.data`] */
export interface FlowAccountPage<T> {
  total?: number;
  currentPage?: number;
  list?: T[];
}

/** [SPEC `ListOfProductMasterResponse.data.list[]`] */
export interface FlowAccountProductMaster {
  id?: number;
  type?: number;
  name?: string;
  code?: string;
  productLists?: { id?: number; unitName?: string | null; isMainProduct?: boolean }[];
}
