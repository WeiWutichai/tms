/**
 * P1-ST5-T02 — mock ของ FlowAccount Open API **ตามเอกสารสาธารณะเท่านั้น** (ยังไม่มี sandbox จริง — X-02)
 *
 * ที่มา (อ่าน 29 พ.ย. 2569):
 * - [SPEC] https://developers.flowaccount.com/swagger.yml (OpenAPI 3.0.2 "FlowAccount Open API") — สำเนาเดียวกับ
 *   https://github.com/flowaccount/open-api/blob/main/libs/api-mcp/spec/openapi.yaml (commit 18d382ba, 12 ต.ค. 2569)
 * - [MCP] https://github.com/flowaccount/open-api/blob/main/libs/api-mcp/src/server.py `ClientCredentialsAuth`
 *   (client ทางการของ FlowAccount — พฤติกรรม token)
 *
 * สิ่งที่จำลอง (FACT จากเอกสาร):
 * - servers: production `/v1` และ sandbox `/test` (SPEC `servers`) — credential และข้อมูลแยกกันต่อสภาพแวดล้อม (README ของ api-mcp)
 * - `POST /token` (SPEC tag Authentication): `application/x-www-form-urlencoded` — `grant_type`, `scope`, `client_id`, `client_secret`
 *   → `AuthenResponse` `{access_token, expires_in, token_type}` · client ผิด = **HTTP 200 + `{"error":"invalid_client"}`** (MCP คอมเมนต์ใน `_store`)
 * - ทุก endpoint อื่นต้องมี header `Authorization: Bearer <token>` (SPEC parameter `Authorization`) · ไม่ผ่าน = 401
 * - `GET/POST /contacts`, `GET/PUT /contacts/{id}` (SPEC tag Contacts) · body/response = `Contact` / `ContactResponse`
 *   `{status, message, code, data: {total, currentPage, list}}` · `searchString` = "Query contact name or code" (ค้นชื่อ/รหัส — **ไม่ค้นเลขภาษี**)
 * - `GET /product-masters` (SPEC tag Product Master) → `ListOfProductMasterResponse` (`productLists[].id` = id ที่ใช้ในบรรทัดเอกสาร)
 * - `GET /company/info` (SPEC tag Business Infomation) → `CompanyInfoResponse` (ชื่อช่อง `compnayName` สะกดตาม SPEC)
 *
 * สิ่งที่**เดา** (ไม่มีในเอกสาร — แสดงเป็น `[UNVERIFIED — รอ sandbox X-02]` อย่าถือเป็นข้อเท็จจริงของ FlowAccount):
 * - รูปคำตอบเมื่อแพ็กเกจไม่รองรับ API (`planSupportsApi: false`) → 403 + `{status:false, message, code}`
 * - คำตอบของ `POST /contacts` / `PUT /contacts/{id}` = ContactResponse ที่ `data.list[0]` เป็นผู้ติดต่อที่บันทึก
 * - `contactCode` ที่ระบบออกให้เอง (`C0001`…) เมื่อไม่ได้ส่ง
 * ไม่มีการเรียกเครือข่ายภายนอก — dev/test เท่านั้น
 */
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export const FLOWACCOUNT_STAGES = { production: 'v1', sandbox: 'test' } as const;
export type FlowAccountEnvironment = keyof typeof FLOWACCOUNT_STAGES;

/** ผู้ติดต่อตาม schema `Contact` ของ SPEC (ช่องที่ mock ใช้) */
export interface MockContact {
  id: number;
  contactGroup: number;
  contactType: number;
  contactCode: string;
  contactName: string;
  contactAddress?: string;
  contactZipCode?: string;
  contactTaxId?: string;
  contactBranchCode?: string;
  contactBranch?: string;
  contactEmail?: string;
  [k: string]: unknown;
}

/** สินค้า/บริการตาม `ListOfProductMasterResponse.data.list[]` */
export interface MockProductMaster {
  id: number;
  type: number;
  name: string;
  code: string;
  productLists: { id: number; unitName: string | null; isMainProduct: boolean }[];
}

export interface MockEnvironmentOptions {
  clientId?: string;
  clientSecret?: string;
  contacts?: Partial<MockContact>[];
  products?: Partial<MockProductMaster>[];
  companyName?: string;
  /** [UNVERIFIED] false = แพ็กเกจไม่รองรับ API (เช่น ไม่ใช่ Pro Business — flowaccount.com/developers) */
  planSupportsApi?: boolean;
}

export interface MockFlowAccountOptions {
  sandbox?: MockEnvironmentOptions;
  production?: MockEnvironmentOptions;
  /** จำลองปลายทางที่จำกัด pageSize ต่ำกว่าที่ขอ (เช่น 20 = ค่าเริ่มใน SPEC) — [UNVERIFIED] ไม่ทราบเพดานจริง */
  pageSizeCap?: number;
  /**
   * จำลอง SPEC ที่ประกาศ `searchString` ของ /contacts เป็น `type: integer`: ค่าที่ไม่ใช่จำนวนเต็มบวก (มีตัวอักษร / ขึ้นต้น 0) = 400
   * — [UNVERIFIED] ไม่ทราบว่าตัวจริงทำแบบนี้ไหม
   */
  rejectNonIntegerContactSearch?: boolean;
  /** อายุ token (วินาที) ที่ตอบใน `expires_in` — ค่าเริ่ม 3600 (ค่าเริ่มเดียวกับ MCP `body.get("expires_in", 3600)`) */
  expiresIn?: number;
}

export interface MockRequestLog {
  method: string;
  /** path เต็มรวม stage เช่น `/test/contacts` (ไม่มี query) */
  path: string;
  query: Record<string, string>;
  environment: FlowAccountEnvironment | null;
  authorization: string | null;
  contentType: string | null;
  body: string;
}

interface EnvState {
  clientId: string;
  clientSecret: string;
  contacts: Map<number, MockContact>;
  products: MockProductMaster[];
  companyName: string;
  planSupportsApi: boolean;
  tokens: Map<string, number>;
  nextId: number;
  nextCode: number;
}

const PAGE_MAX = 100;

export class MockFlowAccount {
  private server: Server | null = null;
  private base = '';
  readonly envs: Record<FlowAccountEnvironment, EnvState>;
  readonly requests: MockRequestLog[] = [];
  expiresIn: number;
  pageSizeCap: number;
  rejectNonIntegerContactSearch: boolean;
  private failQueue: (number | 'reset')[] = [];
  private failRules: { method: string; path: string; f: number | 'reset' }[] = [];
  private nowMs: () => number = () => Date.now();

  constructor(opts: MockFlowAccountOptions = {}) {
    this.expiresIn = opts.expiresIn ?? 3600;
    this.pageSizeCap = opts.pageSizeCap ?? PAGE_MAX;
    this.rejectNonIntegerContactSearch = opts.rejectNonIntegerContactSearch ?? false;
    this.envs = {
      sandbox: this.makeEnv('sandbox', opts.sandbox),
      production: this.makeEnv('production', opts.production),
    };
  }

  private makeEnv(env: FlowAccountEnvironment, o: MockEnvironmentOptions = {}): EnvState {
    const s: EnvState = {
      clientId: o.clientId ?? `mock-${env}-client`,
      clientSecret: o.clientSecret ?? `mock-${env}-secret-${randomBytes(6).toString('hex')}`,
      contacts: new Map(),
      products: [],
      companyName: o.companyName ?? `บริษัท ทดสอบ (${env}) จำกัด`,
      planSupportsApi: o.planSupportsApi ?? true,
      tokens: new Map(),
      nextId: 1001,
      nextCode: 1,
    };
    for (const c of o.contacts ?? []) this.insertContact(s, c);
    let pid = 5001;
    for (const p of o.products ?? []) {
      const id = p.id ?? pid++;
      s.products.push({
        id,
        type: p.type ?? 1,
        name: p.name ?? `บริการ ${id}`,
        code: p.code ?? '',
        productLists: p.productLists ?? [{ id: id * 10, unitName: 'เที่ยว', isMainProduct: true }],
      });
    }
    return s;
  }

  private insertContact(s: EnvState, c: Partial<MockContact>): MockContact {
    const id = typeof c.id === 'number' ? c.id : s.nextId++;
    const row: MockContact = {
      contactGroup: 3,
      contactType: 3,
      contactName: '',
      contactBranch: 'สำนักงานใหญ่',
      ...c,
      id,
      contactCode: c.contactCode ?? `C${String(s.nextCode++).padStart(4, '0')}`,
    };
    s.contacts.set(id, row);
    return row;
  }

  /** origin ของ mock — base URL ของแต่ละสภาพแวดล้อม = `baseUrl(env)` */
  get url(): string {
    return this.base;
  }

  baseUrl(env: FlowAccountEnvironment): string {
    return `${this.base}/${FLOWACCOUNT_STAGES[env]}`;
  }

  credentials(env: FlowAccountEnvironment): { clientId: string; clientSecret: string } {
    return { clientId: this.envs[env].clientId, clientSecret: this.envs[env].clientSecret };
  }

  contacts(env: FlowAccountEnvironment): MockContact[] {
    return [...this.envs[env].contacts.values()];
  }

  addContact(env: FlowAccountEnvironment, c: Partial<MockContact>): MockContact {
    return this.insertContact(this.envs[env], c);
  }

  /** token ทุกตัวหมดอายุทันที (จำลอง token หมดก่อนเวลาที่ cache คิด) */
  expireTokens(): void {
    for (const e of Object.values(this.envs)) e.tokens.clear();
  }

  setPlanSupportsApi(env: FlowAccountEnvironment, ok: boolean): void {
    this.envs[env].planSupportsApi = ok;
  }

  /** คำขอถัดไป (ทุก path) ตอบ status นี้ หรือตัดสาย */
  failNext(...f: (number | 'reset')[]): void {
    this.failQueue.push(...f);
  }

  /** คำขอถัดไปที่ method + path (ไม่รวม stage) ตรงกันตอบ status นี้ หรือตัดสาย — คำขออื่นผ่านตามปกติ */
  failWhen(method: string, path: string, f: number | 'reset'): void {
    this.failRules.push({ method, path, f });
  }

  setClock(now: () => number): void {
    this.nowMs = now;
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
    const [, stage, ...rest] = u.pathname.split('/');
    const environment =
      (Object.entries(FLOWACCOUNT_STAGES).find(([, v]) => v === stage)?.[0] as
        FlowAccountEnvironment | undefined) ?? null;
    this.requests.push({
      method: req.method ?? 'GET',
      path: u.pathname,
      query: Object.fromEntries(u.searchParams),
      environment,
      authorization: (req.headers.authorization as string | undefined) ?? null,
      contentType: (req.headers['content-type'] as string | undefined) ?? null,
      body,
    });
    const subPath = `/${rest.join('/')}`;
    const ri = this.failRules.findIndex((x) => x.method === req.method && x.path === subPath);
    const fail = ri >= 0 ? this.failRules.splice(ri, 1)[0]!.f : this.failQueue.shift();
    if (fail === 'reset') return void req.socket.destroy();
    if (typeof fail === 'number') return this.json(res, fail, { status: false, message: 'fail' });
    if (!environment) return this.json(res, 404, { message: 'Not Found' });
    const env = this.envs[environment];
    const path = `/${rest.join('/')}`;
    if (path === '/token' && req.method === 'POST') return this.token(env, req, body, res);

    // SPEC: header Authorization "Bearer accessToken" บังคับทุก endpoint
    const auth = String(req.headers.authorization ?? '');
    const tok = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    const exp = env.tokens.get(tok);
    if (!tok || exp === undefined || exp <= this.nowMs())
      return this.json(res, 401, { message: 'Unauthorized' });
    // [UNVERIFIED — รอ sandbox X-02] รูปคำตอบเมื่อแพ็กเกจไม่รองรับ API
    if (!env.planSupportsApi)
      return this.json(res, 403, {
        status: false,
        code: 403,
        message: 'Your package does not support Open API. Please upgrade to Pro Business.',
      });

    const m = /^\/contacts(?:\/([^/]+))?$/.exec(path);
    if (m) return this.contactsRoute(env, req.method ?? 'GET', m[1] ?? null, u, body, res);
    if (path === '/product-masters' && req.method === 'GET')
      return this.productMasters(env, u, res);
    if (path === '/company/info' && req.method === 'GET')
      return this.json(res, 200, {
        status: true,
        message: '',
        code: 0,
        data: {
          companyId: 1,
          companyType: '10',
          compnayName: env.companyName,
          companyTaxId: '0105555000017',
          companyBranch: 'สำนักงานใหญ่',
          companyBranchCode: '00000',
        },
      });
    return this.json(res, 404, { message: 'Not Found' });
  }

  private token(env: EnvState, req: IncomingMessage, body: string, res: ServerResponse) {
    if (!String(req.headers['content-type'] ?? '').startsWith('application/x-www-form-urlencoded'))
      return this.json(res, 400, { error: 'invalid_request' });
    const f = new URLSearchParams(body);
    if (f.get('grant_type') !== 'client_credentials')
      return this.json(res, 200, { error: 'unsupported_grant_type' });
    if (f.get('client_id') !== env.clientId || f.get('client_secret') !== env.clientSecret)
      return this.json(res, 200, { error: 'invalid_client' }); // MCP: "HTTP 200 and {"error": "invalid_client"}"
    if (f.get('scope') !== 'flowaccount-api')
      return this.json(res, 200, { error: 'invalid_scope' });
    const access = `mock_at_${randomBytes(12).toString('hex')}`;
    env.tokens.set(access, this.nowMs() + this.expiresIn * 1000);
    return this.json(res, 200, {
      access_token: access,
      expires_in: this.expiresIn,
      token_type: 'Bearer',
    });
  }

  private contactsRoute(
    env: EnvState,
    method: string,
    id: string | null,
    u: URL,
    body: string,
    res: ServerResponse,
  ) {
    const ok = (list: MockContact[], total = list.length, currentPage = 1) =>
      this.json(res, 200, {
        status: true,
        message: '',
        code: 0,
        data: { total, currentPage, list },
      });
    if (method === 'GET' && !id) {
      const page = Math.max(1, Number(u.searchParams.get('currentPage') ?? 1) || 1);
      const size = Math.min(
        this.pageSizeCap,
        Math.max(1, Number(u.searchParams.get('pageSize') ?? 20) || 20),
      );
      const raw = u.searchParams.get('searchString');
      if (this.rejectNonIntegerContactSearch && raw !== null && !/^[1-9]\d*$/.test(raw))
        return this.json(res, 400, {
          status: false,
          code: 400,
          message: 'searchString must be an integer',
        });
      const q = (raw ?? '').trim().toLowerCase();
      // SPEC: searchString = "Query contact name or code" — ไม่ค้นเลขผู้เสียภาษี
      const all = [...env.contacts.values()]
        .filter(
          (c) =>
            !q ||
            c.contactName.toLowerCase().includes(q) ||
            c.contactCode.toLowerCase().includes(q),
        )
        .sort((a, b) => a.id - b.id);
      return ok(all.slice((page - 1) * size, page * size), all.length, page);
    }
    const parse = (): Partial<MockContact> | null => {
      try {
        const j = JSON.parse(body) as unknown;
        return j && typeof j === 'object' && !Array.isArray(j) ? (j as Partial<MockContact>) : null;
      } catch {
        return null;
      }
    };
    if (method === 'POST' && !id) {
      const c = parse();
      // SPEC Contact.required: contactGroup, contactType, contactName
      if (
        !c ||
        typeof c.contactName !== 'string' ||
        !c.contactName.trim() ||
        !c.contactType ||
        !c.contactGroup
      )
        return this.json(res, 400, {
          status: false,
          code: 400,
          message: 'contactName is required',
        });
      const { id: _ignored, ...rest } = c;
      void _ignored;
      return ok([this.insertContact(env, rest)]);
    }
    const cur = id ? env.contacts.get(Number(id)) : undefined;
    if (!cur)
      return this.json(res, 404, { status: false, code: 404, message: 'Contact not found' });
    if (method === 'GET') return ok([cur]);
    if (method === 'PUT') {
      const c = parse();
      if (!c) return this.json(res, 400, { status: false, code: 400, message: 'invalid body' });
      const next: MockContact = { ...cur, ...c, id: cur.id, contactCode: cur.contactCode };
      env.contacts.set(cur.id, next);
      return ok([next]);
    }
    return this.json(res, 405, { message: 'Method Not Allowed' });
  }

  private productMasters(env: EnvState, u: URL, res: ServerResponse) {
    const page = Math.max(1, Number(u.searchParams.get('currentPage') ?? 1) || 1);
    const size = Math.min(
      this.pageSizeCap,
      Math.max(1, Number(u.searchParams.get('pageSize') ?? 20) || 20),
    );
    const list = env.products.slice((page - 1) * size, page * size).map((p) => ({
      id: p.id,
      type: p.type,
      name: p.name,
      code: p.code,
      categoryId: 0,
      categoryName: '',
      mainProductId: p.productLists.find((l) => l.isMainProduct)?.id ?? null,
      productLists: p.productLists.map((l) => ({ ...l, unitId: null, convertRatio: 1 })),
    }));
    return this.json(res, 200, {
      status: true,
      message: '',
      code: 0,
      data: { total: env.products.length, currentPage: page, list },
    });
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

export async function startMockFlowAccount(
  opts: MockFlowAccountOptions = {},
  port = 0,
  host = '127.0.0.1',
): Promise<MockFlowAccount> {
  const m = new MockFlowAccount(opts);
  await m.start(port, host);
  return m;
}
