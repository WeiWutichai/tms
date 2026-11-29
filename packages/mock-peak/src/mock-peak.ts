/**
 * P1-ST5-T07 — mock ของ PEAK Open API **ตามเอกสารสาธารณะเท่านั้น** (ยังไม่มีระบบทดสอบ UAT จริง — X-03)
 *
 * ที่มา (อ่าน 29 พ.ย. 2569 — developers.peakaccount.com; ไฟล์ `.md` ของแต่ละหน้าเป็น OpenAPI 3.0.1 "PeakAPIs.Core"):
 * - reference/peak-api-client-token-guide — Time-Stamp `yyyyMMddHHmmss` UTC+0 · `Time-Signature = HMAC-SHA1(Time-Stamp, connectId)` ·
 *   Client Token อายุ 24 ชม. · ClientToken 10 คำขอ/นาที
 * - reference/post_api-v1-clienttoken — `POST /api/v1/ClientToken` body `{PeakClientToken: {connectId, connectKey}}` →
 *   `{PeakClientToken: {token, resCode "200", resDesc "Token Authorized"}}` · ผิด = HTTP 200 + resCode "600"
 *   ("API Client Token Validate User Failed." / "TimeSignature Unauthorized") · header ขาด = resCode "400"
 * - reference/get_api-v1-user — `GET /api/v1/User` → `PeakUser.userMerchant {user, merchant{package}, isUserTokenEnable}`
 * - reference/get_api-v1-contacts (`taxId`, `branchCode`, `id`, `code`, `limit`, `page`) · reference/get_api-v1-contacts-list
 *   (`searchText`, `limit`, `page`) — `totalContact` = จำนวนทั้งหมด (ตัวอย่าง not found: contacts [] แต่ totalContact 3627)
 * - reference/post_api-v1-contacts — บังคับ `name`, `type` (type 5 บังคับ `prefixNameType`) · ผลต่อรายการใน `contacts[].resCode`
 *   ("Bad Json Request :: Contact name or type Missing.")
 * - reference/post_api-v1-contacts-edit — `{PeakContacts: {id | code, contacts: {...}}}` · ไม่พบ = รายการ resCode "311" "Contact not found."
 * - reference/get_api-v1-products-list / get_api-v1-services-list — `PeakProducts.products[]` / `PeakServices.services[]` + `total*`
 * - changelog/api-get-list-limit-update — Get List สูงสุด 100 รายการต่อคำขอ · `page` "each page will show 10 entries"
 * - reference/copy-of-api-rate-limiting-concurrency-control — HTTP 429 `{error: "RATE_LIMITED", type, policy, retryAfterSeconds}`
 * - reference/peak-api-implementation-go-live-guide — UAT / Production แยก credential
 *
 * สิ่งที่**เดา** (ไม่มีในเอกสาร — `[UNVERIFIED — รอ X-03]` อย่าถือเป็นข้อเท็จจริงของ PEAK):
 * - รูปผลลัพธ์ของ HMAC = hex ตัวพิมพ์เล็ก (`signatureEncoding`) · ช่วงเวลาที่ยอมให้ Time-Stamp คลาด (`signatureWindowS` 300 วินาที)
 * - คำตอบเมื่อ Client-Token หมดอายุ/User-Token ผิดตอนเรียก endpoint อื่น (`authFailure`: HTTP 200 + resCode "600" หรือ HTTP 401)
 * - คำตอบเมื่อแพ็กเกจไม่รองรับ API (`planSupportsApi: false`) → HTTP 403 + resCode "403"
 * - `contactFinanceType` 0 = ทั้งสองฝั่ง · รหัสผู้ติดต่อที่ออกเอง (`C00001`…) · `/Contacts/edit` แก้เฉพาะช่องที่ส่ง
 * ไม่มีการเรียกเครือข่ายภายนอก — dev/test เท่านั้น
 */
import { createHmac, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export const PEAK_MOCK_ENVIRONMENTS = ['uat', 'production'] as const;
export type PeakEnvironment = (typeof PEAK_MOCK_ENVIRONMENTS)[number];

export interface MockContact {
  id: string;
  code: string;
  name: string;
  type: number;
  prefixNameType?: number;
  taxNumber?: string;
  branchCode?: string;
  address?: string;
  postCode?: string;
  contactFinanceType?: number;
  [k: string]: unknown;
}

export interface MockItem {
  id: string;
  code: string;
  name: string;
  /** 1 = สินค้า · 2 = บริการ (Numeric Code Products/Services) */
  type: number;
}

export interface MockEnvironmentOptions {
  connectId?: string;
  connectKey?: string;
  userToken?: string;
  contacts?: Partial<MockContact>[];
  products?: Partial<MockItem>[];
  services?: Partial<MockItem>[];
  merchantName?: string;
  packageName?: string;
  /** [UNVERIFIED] false = แพ็กเกจไม่รองรับ API (research §4.2: ต้อง Pro Plus) */
  planSupportsApi?: boolean;
  /** `isUserTokenEnable` ของ GET /User */
  userTokenEnabled?: boolean;
}

export interface MockPeakOptions {
  uat?: MockEnvironmentOptions;
  production?: MockEnvironmentOptions;
  /** จำลองปลายทางที่ตอบน้อยกว่า `limit` (เช่น 10 = "each page will show 10 entries") */
  pageSizeCap?: number;
  /** [UNVERIFIED] Time-Stamp คลาดจากนาฬิกา mock ได้กี่วินาที (ค่าเริ่ม 300) */
  signatureWindowS?: number;
  /** [UNVERIFIED] รูปผลลัพธ์ HMAC ที่ mock ยอมรับ (ค่าเริ่ม hex) */
  signatureEncoding?: 'hex' | 'base64';
  /** [UNVERIFIED] รูปคำตอบเมื่อ token ใช้ไม่ได้ที่ endpoint อื่น (ค่าเริ่ม `resCode600`) */
  authFailure?: 'resCode600' | 'http401';
  /** จำลอง PEAK ที่ไม่รับ `taxId` ใน GET /Contacts (resCode 400) — ทดสอบทางสำรอง "อ่านทุกหน้า" */
  rejectTaxIdQuery?: boolean;
  /** จำลอง PEAK ที่ไม่รับ `searchText` ใน GET /Contacts/list (resCode 400) */
  rejectSearchText?: boolean;
  /** จำลอง `/Contacts/edit` ที่ตอบซอง "200" แต่ไม่มีรายการ (ผลไม่ชัด) */
  editReturnsNoItem?: boolean;
  /** เปิด rate limit ของ ClientToken (ต่อ mock — เอกสาร: 10 คำขอ/นาที ต่อ IP) · ไม่ระบุ = ไม่จำกัด */
  clientTokenRateLimitPerMinute?: number;
}

export interface MockRequestLog {
  method: string;
  /** path เต็มรวม prefix สภาพแวดล้อม เช่น `/uat/api/v1/Contacts` (ไม่มี query) */
  path: string;
  /** path หลัง `/api/v1` เช่น `/Contacts` */
  route: string;
  query: Record<string, string>;
  environment: PeakEnvironment | null;
  timeStamp: string | null;
  timeSignature: string | null;
  clientToken: string | null;
  userToken: string | null;
  contentType: string | null;
  body: string;
}

interface EnvState {
  connectId: string;
  connectKey: string;
  userToken: string;
  userTokenEnabled: boolean;
  contacts: Map<string, MockContact>;
  products: MockItem[];
  services: MockItem[];
  merchantName: string;
  packageName: string;
  planSupportsApi: boolean;
  clientTokens: Map<string, number>;
  nextCode: number;
}

const DEFAULT_PAGE = 10;
const LIST_MAX = 100;
const CLIENT_TOKEN_LIFETIME_MS = 24 * 3600 * 1000;

/** `yyyyMMddHHmmss` (UTC) → ms · ไม่ใช่รูปนี้ = null */
function parseTimeStamp(ts: string): number | null {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(ts);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m.map(Number) as number[];
  const ms = Date.UTC(y!, mo! - 1, d!, h!, mi!, s!);
  return Number.isFinite(ms) ? ms : null;
}

/** ค่าของ key แบบไม่สนตัวพิมพ์ (ตัวอย่างใช้ PascalCase, schema ใช้ camelCase) */
function pick(o: unknown, key: string): unknown {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return undefined;
  const rec = o as Record<string, unknown>;
  const k = Object.keys(rec).find((x) => x.toLowerCase() === key.toLowerCase());
  return k === undefined ? undefined : rec[k];
}

export class MockPeak {
  private server: Server | null = null;
  private base = '';
  readonly envs: Record<PeakEnvironment, EnvState>;
  readonly requests: MockRequestLog[] = [];
  pageSizeCap: number;
  signatureWindowS: number;
  signatureEncoding: 'hex' | 'base64';
  authFailure: 'resCode600' | 'http401';
  rejectTaxIdQuery: boolean;
  rejectSearchText: boolean;
  clientTokenRateLimitPerMinute: number | null;
  editReturnsNoItem: boolean;
  private tokenCalls: number[] = [];
  private failQueue: (number | 'reset')[] = [];
  private failRules: { method: string; route: string; f: number | 'reset' | 'resetAfter' }[] = [];
  private nowMs: () => number = () => Date.now();

  constructor(opts: MockPeakOptions = {}) {
    this.pageSizeCap = opts.pageSizeCap ?? LIST_MAX;
    this.signatureWindowS = opts.signatureWindowS ?? 300;
    this.signatureEncoding = opts.signatureEncoding ?? 'hex';
    this.authFailure = opts.authFailure ?? 'resCode600';
    this.rejectTaxIdQuery = opts.rejectTaxIdQuery ?? false;
    this.rejectSearchText = opts.rejectSearchText ?? false;
    this.clientTokenRateLimitPerMinute = opts.clientTokenRateLimitPerMinute ?? null;
    this.editReturnsNoItem = opts.editReturnsNoItem ?? false;
    this.envs = {
      uat: this.makeEnv('uat', opts.uat),
      production: this.makeEnv('production', opts.production),
    };
  }

  private makeEnv(env: PeakEnvironment, o: MockEnvironmentOptions = {}): EnvState {
    const s: EnvState = {
      connectId: o.connectId ?? `mock-${env}-connect-id`,
      connectKey: o.connectKey ?? `mock-${env}-connect-key-${randomUUID().slice(0, 8)}`,
      userToken: o.userToken ?? `mock-${env}-user-token-${randomUUID().slice(0, 8)}`,
      userTokenEnabled: o.userTokenEnabled ?? true,
      contacts: new Map(),
      products: [],
      services: [],
      merchantName: o.merchantName ?? `บริษัท ทดสอบ (${env}) จำกัด`,
      packageName: o.packageName ?? 'ProPlus',
      planSupportsApi: o.planSupportsApi ?? true,
      clientTokens: new Map(),
      nextCode: 1,
    };
    for (const c of o.contacts ?? []) this.insertContact(s, c);
    const item = (p: Partial<MockItem>, type: number, prefix: string, i: number): MockItem => ({
      id: p.id ?? randomUUID(),
      code: p.code ?? `${prefix}${String(i + 1).padStart(5, '0')}`,
      name: p.name ?? `${prefix} ${i + 1}`,
      type: p.type ?? type,
    });
    s.products = (o.products ?? []).map((p, i) => item(p, 1, 'P', i));
    s.services = (o.services ?? []).map((p, i) => item(p, 2, 'S', i));
    return s;
  }

  private insertContact(s: EnvState, c: Partial<MockContact>): MockContact {
    const id = typeof c.id === 'string' && c.id ? c.id : randomUUID();
    const row: MockContact = {
      name: '',
      type: 2,
      ...c,
      id,
      code: c.code ?? `C${String(s.nextCode++).padStart(5, '0')}`,
    };
    s.contacts.set(id, row);
    return row;
  }

  /** origin ของ mock */
  get url(): string {
    return this.base;
  }

  /** base URL ที่ adapter ใช้ (เทียบเท่า `https://api.peakaccount.com/api/v1`) */
  baseUrl(env: PeakEnvironment): string {
    return `${this.base}/${env}/api/v1`;
  }

  credentials(env: PeakEnvironment): { connectId: string; connectKey: string; userToken: string } {
    const e = this.envs[env];
    return { connectId: e.connectId, connectKey: e.connectKey, userToken: e.userToken };
  }

  contacts(env: PeakEnvironment): MockContact[] {
    return [...this.envs[env].contacts.values()];
  }

  addContact(env: PeakEnvironment, c: Partial<MockContact>): MockContact {
    return this.insertContact(this.envs[env], c);
  }

  /** Client Token ทุกตัวหมดอายุทันที */
  expireClientTokens(): void {
    for (const e of Object.values(this.envs)) e.clientTokens.clear();
  }

  setPlanSupportsApi(env: PeakEnvironment, ok: boolean): void {
    this.envs[env].planSupportsApi = ok;
  }

  setUserTokenEnabled(env: PeakEnvironment, ok: boolean): void {
    this.envs[env].userTokenEnabled = ok;
  }

  /** คำขอถัดไป (ทุก path) ตอบ HTTP status นี้ หรือตัดสาย */
  failNext(...f: (number | 'reset')[]): void {
    this.failQueue.push(...f);
  }

  /**
   * คำขอถัดไปที่ method + route (หลัง `/api/v1`) ตรงกัน: ตอบ status นี้ / ตัดสายก่อนทำงาน (`reset`) /
   * ทำงานแล้วตัดสายก่อนตอบ (`resetAfter` — จำลอง "PEAK บันทึกแล้วแต่ผู้ส่งไม่ได้คำตอบ")
   */
  failWhen(method: string, route: string, f: number | 'reset' | 'resetAfter'): void {
    this.failRules.push({ method, route, f });
  }

  setClock(now: () => number): void {
    this.nowMs = now;
  }

  /** ลายเซ็นที่ mock คาด — [UNVERIFIED] รูปผลลัพธ์ */
  expectedSignature(timeStamp: string, connectId: string): string {
    return createHmac('sha1', connectId).update(timeStamp, 'utf8').digest(this.signatureEncoding);
  }

  async start(port = 0, host = '127.0.0.1'): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((ok) => this.server!.listen(port, host, ok));
    const a = this.server.address() as AddressInfo;
    this.base = `http://${host}:${a.port}`;
  }

  async stop(): Promise<void> {
    const s = this.server;
    this.server = null;
    if (s) await new Promise<void>((ok) => s.close(() => ok()));
  }

  // ---------- HTTP ----------

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks).toString('utf8');
    const u = new URL(req.url ?? '/', 'http://mock');
    const m = /^\/(uat|production)\/api\/v1(\/.*)?$/.exec(u.pathname);
    const environment = (m?.[1] as PeakEnvironment | undefined) ?? null;
    const route = m?.[2] ?? u.pathname;
    const h = (k: string) => {
      const v = req.headers[k.toLowerCase()];
      return typeof v === 'string' ? v : null;
    };
    const log: MockRequestLog = {
      method: req.method ?? 'GET',
      path: u.pathname,
      route,
      query: Object.fromEntries(u.searchParams),
      environment,
      timeStamp: h('Time-Stamp'),
      timeSignature: h('Time-Signature'),
      clientToken: h('Client-Token'),
      userToken: h('User-Token'),
      contentType: h('Content-Type'),
      body,
    };
    this.requests.push(log);
    const ri = this.failRules.findIndex(
      (x) => x.method === req.method && x.route.toLowerCase() === route.toLowerCase(),
    );
    const f = ri >= 0 ? this.failRules.splice(ri, 1)[0]!.f : this.failQueue.shift();
    if (f === 'reset') return void req.socket.destroy();
    if (typeof f === 'number') return this.json(res, f, { message: 'fail' });
    if (!environment) return this.json(res, 404, { message: 'Not Found' });
    const env = this.envs[environment];
    const after = f === 'resetAfter' ? () => void req.socket.destroy() : null;
    const r = route.toLowerCase();
    const method = req.method ?? 'GET';
    if (r === '/clienttoken' && method === 'POST') return this.clientToken(env, log, body, res);

    // header ครบ + ลายเซ็นด้วย connectId ของ Client User + Client-Token/User-Token ใช้ได้
    const key = this.envelopeKey(r);
    const bad = this.checkSignature(log, env.connectId);
    if (bad) return this.json(res, 200, { [key]: bad });
    const exp = log.clientToken ? env.clientTokens.get(log.clientToken) : undefined;
    if (exp === undefined || exp <= this.nowMs() || log.userToken !== env.userToken) {
      // [UNVERIFIED — รอ X-03] รูปคำตอบเมื่อ token ใช้ไม่ได้
      if (this.authFailure === 'http401') return this.json(res, 401, { message: 'Unauthorized' });
      return this.json(res, 200, {
        [key]: { resCode: '600', resDesc: 'Client-Token or User-Token Unauthorized' },
      });
    }
    // [UNVERIFIED — รอ X-03] แพ็กเกจไม่รองรับ API
    if (!env.planSupportsApi)
      return this.json(res, 403, {
        [key]: {
          resCode: '403',
          resDesc: 'Your PEAK package does not support API. Please upgrade to Pro Plus.',
        },
      });

    let out: unknown;
    if (r === '/user' && method === 'GET') out = this.user(env);
    else if (r === '/contacts' && method === 'GET') out = this.getContacts(env, u);
    else if (r === '/contacts/list' && method === 'GET') out = this.listContacts(env, u);
    else if (r === '/contacts' && method === 'POST') out = this.createContacts(env, body);
    else if (r === '/contacts/edit' && method === 'POST') out = this.editContact(env, body);
    else if (r === '/products/list' && method === 'GET')
      out = this.items('PeakProducts', 'products', 'totalProduct', env.products, u);
    else if (r === '/services/list' && method === 'GET')
      out = this.items('PeakServices', 'services', 'totalService', env.services, u);
    else return this.json(res, 404, { message: 'Not Found' });
    if (after) return after();
    return this.json(res, 200, out);
  }

  private envelopeKey(route: string): string {
    if (route.startsWith('/contacts')) return 'PeakContacts';
    if (route.startsWith('/products')) return 'PeakProducts';
    if (route.startsWith('/services')) return 'PeakServices';
    if (route.startsWith('/user')) return 'PeakUser';
    return 'Peak';
  }

  /** header Time-Stamp/Time-Signature — คืนผลล้ม (resCode/resDesc) หรือ null */
  private checkSignature(
    log: MockRequestLog,
    connectId: string,
  ): { resCode: string; resDesc: string } | null {
    if (!log.timeStamp)
      return {
        resCode: '400',
        resDesc: 'Bad Json Request : Missing API Validate Data. (timeStamp)',
      };
    if (!log.timeSignature)
      return {
        resCode: '400',
        resDesc: 'Bad Json Request : Missing API Validate Data. (timeSignature)',
      };
    const at = parseTimeStamp(log.timeStamp);
    if (at === null || Math.abs(at - this.nowMs()) > this.signatureWindowS * 1000)
      return { resCode: '600', resDesc: 'TimeSignature Unauthorized' };
    if (log.timeSignature !== this.expectedSignature(log.timeStamp, connectId))
      return { resCode: '600', resDesc: 'TimeSignature Unauthorized' };
    return null;
  }

  private parse(body: string): unknown {
    try {
      return JSON.parse(body) as unknown;
    } catch {
      return null;
    }
  }

  private clientToken(env: EnvState, log: MockRequestLog, body: string, res: ServerResponse) {
    if (this.clientTokenRateLimitPerMinute !== null) {
      const now = this.nowMs();
      this.tokenCalls = this.tokenCalls.filter((t) => t > now - 60_000);
      if (this.tokenCalls.length >= this.clientTokenRateLimitPerMinute)
        return this.json(res, 429, {
          error: 'RATE_LIMITED',
          type: 'rate',
          policy: 'ClientTokenLimit',
          retryAfterSeconds: 60,
          message: 'Too many requests. Please retry later.',
          path: '/api/v1/clienttoken',
          timestamp: new Date(now).toISOString(),
        });
      this.tokenCalls.push(now);
    }
    const t = pick(this.parse(body), 'PeakClientToken');
    const connectId = pick(t, 'connectId');
    const connectKey = pick(t, 'connectKey');
    // ลายเซ็นใช้ connectId ที่ส่งมาใน body (คำขอนี้ยังไม่มี token)
    const bad = this.checkSignature(log, typeof connectId === 'string' ? connectId : '');
    if (bad) return this.json(res, 200, { PeakClientToken: bad });
    if (connectId !== env.connectId || connectKey !== env.connectKey)
      return this.json(res, 200, {
        PeakClientToken: { resCode: '600', resDesc: 'API Client Token Validate User Failed.' },
      });
    const token = randomUUID();
    env.clientTokens.set(token, this.nowMs() + CLIENT_TOKEN_LIFETIME_MS);
    return this.json(res, 200, {
      PeakClientToken: { token, resCode: '200', resDesc: 'Token Authorized' },
    });
  }

  private user(env: EnvState) {
    return {
      PeakUser: {
        userMerchant: {
          user: { email: 'peaker.dev@example.test', firstName: 'Mock', lastName: 'Peaker' },
          merchant: {
            isVat: true,
            name: env.merchantName,
            type: 2,
            package: env.packageName,
            expiredDateTime: '2190-10-08T16:59:59',
            createdDateTime: '2014-08-18T11:56:50.7',
          },
          isUserTokenEnable: env.userTokenEnabled,
          resCode: '200',
          resDesc: 'Success',
        },
        resDesc: 'PeakUser have Completed',
        resCode: '200',
      },
    };
  }

  /** หน้า: `limit` (สูงสุด 100 — changelog) · ไม่ส่ง = 10 ต่อหน้า · `pageSizeCap` จำลองปลายทางที่ตอบน้อยกว่า */
  private slice<T>(all: T[], u: URL): T[] {
    const page = Math.max(1, Number(u.searchParams.get('page') ?? 1) || 1);
    const size = Math.min(
      this.pageSizeCap,
      LIST_MAX,
      Math.max(1, Number(u.searchParams.get('limit') ?? DEFAULT_PAGE) || DEFAULT_PAGE),
    );
    return all.slice((page - 1) * size, page * size);
  }

  private contactOut(c: MockContact) {
    return { ...c, resCode: '200', resDesc: 'Success' };
  }

  private contactsEnvelope(env: EnvState, list: MockContact[]) {
    return {
      PeakContacts: {
        contacts: list.map((c) => this.contactOut(c)),
        // เอกสาร: จำนวนทั้งหมด (ไม่ใช่จำนวนที่กรอง)
        totalContact: env.contacts.size,
        resDesc: 'PeakContacts have Completed',
        resCode: '200',
      },
    };
  }

  private getContacts(env: EnvState, u: URL) {
    const taxId = u.searchParams.get('taxId');
    const branch = u.searchParams.get('branchCode');
    const id = u.searchParams.get('id');
    const code = u.searchParams.get('code');
    if (this.rejectTaxIdQuery && taxId !== null)
      return {
        PeakContacts: { contacts: [], resCode: '400', resDesc: 'Bad Json Request : taxId' },
      };
    const all = [...env.contacts.values()].filter(
      (c) =>
        (taxId === null || c.taxNumber === taxId) &&
        (branch === null || (c.branchCode ?? '') === branch) &&
        (id === null || c.id === id) &&
        (code === null || c.code === code),
    );
    return this.contactsEnvelope(env, this.slice(all, u));
  }

  private listContacts(env: EnvState, u: URL) {
    const raw = u.searchParams.get('searchText');
    if (this.rejectSearchText && raw !== null)
      return {
        PeakContacts: { contacts: [], resCode: '400', resDesc: 'Bad Json Request : searchText' },
      };
    const q = (raw ?? '').trim().toLowerCase();
    const all = [...env.contacts.values()].filter(
      (c) => !q || c.name.toLowerCase().includes(q) || c.code.toLowerCase().includes(q),
    );
    return this.contactsEnvelope(env, this.slice(all, u));
  }

  private createContacts(env: EnvState, body: string) {
    const list = pick(pick(this.parse(body), 'PeakContacts'), 'contacts');
    if (!Array.isArray(list))
      return {
        PeakContacts: { contacts: [], resCode: '400', resDesc: 'Bad Json Request' },
      };
    if (list.length > 100)
      return {
        PeakContacts: { contacts: [], resCode: '400', resDesc: 'contact_Limit 100 per request' },
      };
    const out = list.map((raw) => {
      const c = (raw && typeof raw === 'object' ? raw : {}) as Partial<MockContact>;
      if (typeof c.name !== 'string' || !c.name.trim() || typeof c.type !== 'number')
        return { resCode: '400', resDesc: 'Bad Json Request :: Contact name or type Missing.' };
      if (c.type === 5 && typeof c.prefixNameType !== 'number')
        return { resCode: '400', resDesc: 'Bad Json Request :: prefixNameType Missing.' };
      const { id: _ignored, ...rest } = c;
      void _ignored;
      return this.contactOut(this.insertContact(env, rest));
    });
    return {
      PeakContacts: { contacts: out, resDesc: 'PeakContacts have Completed', resCode: '200' },
    };
  }

  private editContact(env: EnvState, body: string) {
    const p = pick(this.parse(body), 'PeakContacts');
    const id = pick(p, 'id');
    const code = pick(p, 'code');
    const patch = pick(p, 'contacts');
    const cur = [...env.contacts.values()].find(
      (c) =>
        (typeof id === 'string' && c.id === id) || (typeof code === 'string' && c.code === code),
    );
    const done = (contacts: unknown[]) => ({
      PeakContacts: { contacts, resDesc: 'PeakContacts have Completed', resCode: '200' },
    });
    if (!cur) return done([{ resCode: '311', resDesc: 'Contact not found.' }]);
    if (!patch || typeof patch !== 'object' || Array.isArray(patch))
      return done([{ resCode: '400', resDesc: 'Bad Json Request' }]);
    const next: MockContact = { ...cur, ...(patch as Partial<MockContact>), id: cur.id };
    env.contacts.set(cur.id, next);
    return done(this.editReturnsNoItem ? [] : [this.contactOut(next)]);
  }

  private items(envelope: string, key: string, totalKey: string, all: MockItem[], u: URL) {
    return {
      [envelope]: {
        [key]: this.slice(all, u).map((i) => ({ ...i, resCode: '200', resDesc: 'Success' })),
        [totalKey]: all.length,
        resDesc: `${envelope} have Completed`,
        resCode: '200',
      },
    };
  }

  private json(res: ServerResponse, status: number, body: unknown) {
    const s = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(s),
    });
    res.end(s);
  }
}

export async function startMockPeak(
  opts: MockPeakOptions = {},
  port = 0,
  host = '127.0.0.1',
): Promise<MockPeak> {
  const m = new MockPeak(opts);
  await m.start(port, host);
  return m;
}
