import { type MockFlowAccount, startMockFlowAccount } from '@tms/mock-flowaccount';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CONNECTOR_DEFINITIONS, ERP_ADAPTER_FACTORIES } from '../src/erp-adapters';
import { FLOWACCOUNT_BASE_URLS } from '../src/erp-adapters/flowaccount/flowaccount-api';
import {
  contactMatches,
  contactPatch,
  mergedContactType,
  newContactBody,
  normalizeBranch,
  type FlowAccountParty,
} from '../src/erp-adapters/flowaccount/flowaccount-contacts';
import { FlowAccountAdapter } from '../src/erp-adapters/flowaccount/flowaccount.adapter';
import { ErpAdapterRegistry } from '../src/modules/erp/erp-adapter.registry';
import { ErpAdapterError, type ErpContext, type ErpHttpCall } from '../src/modules/erp/erp-adapter';
import { healthMessageTh } from '../src/modules/erp/connectors.service';

/**
 * P1-ST5-T02 FlowAccount adapter กับ mock ตามเอกสารสาธารณะ (`@tms/mock-flowaccount`) — ไม่เรียก FlowAccount จริง (ไม่มี sandbox — X-02)
 * ครอบคลุม: token client_credentials (แยก sandbox/production, cache, ต่ออายุ, 401 ลองซ้ำครั้งเดียว) · healthCheck + แปลง error
 * ("แพ็กเกจไม่รองรับ API" — R-18) · upsert ผู้ติดต่อ (เลขภาษี + สาขา, ซ้ำ, หลายราย) · ผังรหัสสินค้า ITEM · credential ไม่อยู่ใน log
 */

const T_A = '00000000-0000-4000-8000-0000000fa0a1';
const T_B = '00000000-0000-4000-8000-0000000fa0b1';
const C_A = '00000000-0000-4000-8000-0000000fa0a2';
const C_B = '00000000-0000-4000-8000-0000000fa0b2';
const SB = { clientId: 'fa-sb-client', clientSecret: 'fa-sb-SECRET-91c4' };
const PROD = { clientId: 'fa-prod-client', clientSecret: 'fa-prod-SECRET-2b7e' };

let m: MockFlowAccount;
let clock = Date.now();
beforeAll(async () => {
  m = await startMockFlowAccount({ sandbox: SB, production: PROD });
  m.setClock(() => clock);
});
afterAll(async () => {
  await m.stop();
});

const make = () =>
  new FlowAccountAdapter({
    allowPrivate: true,
    baseUrls: { sandbox: m.baseUrl('sandbox'), production: m.baseUrl('production') },
    now: () => clock,
  });

function ctx(
  over: Record<string, string> = {},
  calls: ErpHttpCall[] = [],
  tenant: 'A' | 'B' = 'A',
): ErpContext {
  return {
    tenantId: tenant === 'A' ? T_A : T_B,
    connectorId: tenant === 'A' ? C_A : C_B,
    companyId: null,
    erpCompanyCode: null,
    config: Object.freeze({ environment: 'sandbox', ...SB, ...over }),
    onHttpCall: (c) => calls.push(c),
  };
}

const tokenCalls = (env: 'sandbox' | 'production' = 'sandbox') =>
  m.requests.filter((r) => r.environment === env && r.path.endsWith('/token')).length;

beforeEach(() => {
  m.requests.length = 0;
});

describe('FlowAccount: ยังไม่เปิดให้ tenant เชื่อมต่อ (ConnectorDefinition = COMING_SOON)', () => {
  it('ไม่อยู่ใน ERP_ADAPTER_FACTORIES · catalog ยังเป็น definition · credential schema เดียวกับ definition', () => {
    expect(ERP_ADAPTER_FACTORIES.map((f) => f().key)).not.toContain('flowaccount');
    const def = CONNECTOR_DEFINITIONS.find((d) => d.key === 'flowaccount');
    expect(def?.availability).toBe('COMING_SOON');
    const r = new ErpAdapterRegistry();
    r.define(def!);
    expect(r.comingSoon('flowaccount')).not.toBeNull();
    const a = make();
    expect(a.configFields).toBe(def!.configFields);
    expect(a.configFields.filter((f) => f.secret).map((f) => f.key)).toEqual([
      'clientId',
      'clientSecret',
    ]);
    expect([...a.capabilities()].sort()).toEqual([...a.pendingCapabilities].sort());
    expect(a.masterCodeKinds).toEqual(['ITEM']);
  });

  it('base URL ของจริงตามเอกสาร: production /v1 · sandbox /test — test ห้ามยิงของจริง', async () => {
    expect(FLOWACCOUNT_BASE_URLS).toEqual({
      production: 'https://openapi.flowaccount.com/v1',
      sandbox: 'https://openapi.flowaccount.com/test',
    });
    const real = new FlowAccountAdapter();
    const h = await real.healthCheck(ctx());
    expect(h).toMatchObject({
      ok: false,
      errorClass: 'VALIDATION',
      problem: { code: 'url_not_allowed' },
    });
  });
});

describe('OAuth2 client_credentials + token cache', () => {
  it('ขอ token แบบ form-urlencoded ตามเอกสาร (grant_type, scope flowaccount-api, client_id, client_secret) แล้วใช้ Bearer', async () => {
    const a = make();
    const h = await a.healthCheck(ctx());
    expect(h.ok).toBe(true);
    const t = m.requests.find((r) => r.path === '/test/token')!;
    expect(t.method).toBe('POST');
    expect(t.contentType).toMatch(/^application\/x-www-form-urlencoded/);
    const f = new URLSearchParams(t.body);
    expect(Object.fromEntries(f)).toEqual({
      grant_type: 'client_credentials',
      scope: 'flowaccount-api',
      client_id: SB.clientId,
      client_secret: SB.clientSecret,
    });
    const info = m.requests.find((r) => r.path === '/test/company/info')!;
    expect(info.authorization).toMatch(/^Bearer mock_at_/);
  });

  it('sandbox / production แยกกัน: เลือก base ตาม environment · key ของ sandbox ใช้กับ production ไม่ได้ (AUTH)', async () => {
    const a = make();
    expect((await a.healthCheck(ctx({ environment: 'production', ...PROD }))).ok).toBe(true);
    expect(m.requests.every((r) => r.environment === 'production')).toBe(true);
    const wrong = await a.healthCheck(ctx({ environment: 'production', ...SB }));
    expect(wrong).toMatchObject({
      ok: false,
      errorClass: 'AUTH',
      problem: { code: 'unauthorized' },
    });
    // client ผิด = HTTP 200 + {"error":"invalid_client"} (client ทางการ server.py) — ต้องไม่ถือว่าสำเร็จ
    expect(wrong.ok ? '' : wrong.problem.message).toContain('invalid_client');
  });

  it('environment ไม่ถูก = VALIDATION config_missing · ไม่มี key = AUTH credentials_missing (ไม่ยิงคำขอ)', async () => {
    const a = make();
    expect(await a.healthCheck(ctx({ environment: '' }))).toMatchObject({
      ok: false,
      errorClass: 'VALIDATION',
      problem: { code: 'config_missing' },
    });
    expect(await a.healthCheck(ctx({ clientSecret: '' }))).toMatchObject({
      ok: false,
      errorClass: 'AUTH',
      problem: { code: 'credentials_missing' },
    });
    expect(m.requests).toHaveLength(0);
  });

  it('cache: ใช้ token เดิมจนก่อนหมดอายุ 60 วินาที แล้วขอใหม่ (expires_in 3600)', async () => {
    const a = make();
    await a.healthCheck(ctx());
    await a.healthCheck(ctx());
    expect(tokenCalls()).toBe(1);
    clock += (3600 - 61) * 1000;
    await a.healthCheck(ctx());
    expect(tokenCalls()).toBe(1);
    clock += 2000; // เหลือ < 60 วินาที
    await a.healthCheck(ctx());
    expect(tokenCalls()).toBe(2);
  });

  it('token ถูกเพิกถอน/หมดก่อนเวลา (401) → ขอใหม่แล้วลองซ้ำครั้งเดียว · 401 ซ้ำ = AUTH ไม่วนไม่จบ', async () => {
    const a = make();
    await a.healthCheck(ctx());
    m.expireTokens();
    m.requests.length = 0;
    expect((await a.healthCheck(ctx())).ok).toBe(true);
    expect(m.requests.map((r) => r.path)).toEqual([
      '/test/company/info',
      '/test/token',
      '/test/company/info',
    ]);
    m.requests.length = 0;
    m.failWhen('GET', '/company/info', 401);
    m.failWhen('GET', '/company/info', 401);
    const h = await a.healthCheck(ctx());
    expect(h).toMatchObject({ ok: false, errorClass: 'AUTH', problem: { code: 'unauthorized' } });
    expect(m.requests.length).toBe(3); // info(401) → token → info(401) — หยุด
  });

  it('คำขอพร้อมกันของ connector เดียวขอ token ครั้งเดียว · tenant/credential อื่นไม่ใช้ token ร่วม · forget ล้าง cache', async () => {
    const a = make();
    await Promise.all([a.healthCheck(ctx()), a.healthCheck(ctx()), a.healthCheck(ctx())]);
    expect(tokenCalls()).toBe(1);
    const bad = await a.healthCheck(ctx({ clientSecret: 'wrong' }, [], 'B'));
    expect(bad.ok).toBe(false);
    expect((await a.healthCheck(ctx({}, [], 'B'))).ok).toBe(true);
    expect(tokenCalls()).toBe(3);
    expect(a.http.cachedTokens()).toBe(2);
    a.forget(T_A, C_A);
    expect(a.http.cachedTokens()).toBe(1);
  });

  it('credential และ access token ไม่อยู่ใน sync log (onHttpCall) / ผล / ข้อความ error', async () => {
    const a = make();
    const calls: ErpHttpCall[] = [];
    await a.healthCheck(ctx({}, calls));
    const bad = await a.healthCheck(ctx({ clientSecret: 'fa-sb-WRONG-SECRET-x' }, calls));
    const text = JSON.stringify({ calls, bad });
    expect(calls.length).toBeGreaterThanOrEqual(3);
    for (const s of [SB.clientId, SB.clientSecret, 'fa-sb-WRONG-SECRET-x', 'mock_at_'])
      expect(text).not.toContain(s);
    expect(calls[0]!.requestBody).toEqual({
      grant_type: 'client_credentials',
      scope: 'flowaccount-api',
    });
  });
});

describe('healthCheck + แปลง error เป็น ErrorClass / ข้อความไทย', () => {
  it('แพ็กเกจไม่รองรับ API (R-18 — รูปคำตอบ UNVERIFIED) → AUTH plan_unsupported + ข้อความไทย', async () => {
    const a = make();
    m.setPlanSupportsApi('sandbox', false);
    try {
      const h = await a.healthCheck(ctx());
      expect(h).toMatchObject({
        ok: false,
        errorClass: 'AUTH',
        problem: { code: 'plan_unsupported' },
      });
      expect(healthMessageTh('plan_unsupported', 'AUTH')).toContain(
        'แพ็กเกจของโปรแกรมบัญชีไม่รองรับการเชื่อมต่อผ่าน API',
      );
    } finally {
      m.setPlanSupportsApi('sandbox', true);
    }
  });

  it.each([
    [503, 'TRANSIENT', 'http_503'],
    [429, 'TRANSIENT', 'http_429'],
    [500, 'TRANSIENT', 'http_500'],
    [403, 'AUTH', 'plan_unsupported'],
    [404, 'NOT_FOUND', 'not_found'],
    [400, 'VALIDATION', 'rejected'],
    [422, 'VALIDATION', 'rejected'],
  ] as const)('HTTP %i ของ API → %s %s', async (status, cls, code) => {
    const a = make();
    await a.healthCheck(ctx()); // มี token แล้ว — fault โดนคำขอ API
    m.failNext(status);
    const r = await a.http.call(ctx(), 'GET', '/company/info');
    expect(r).toMatchObject({ ok: false, errorClass: cls, problem: { code } });
    if (!r.ok) expect(r.retryable).toBe(cls === 'TRANSIENT');
  });

  it('ข้อความเรื่องแพ็กเกจใน 400 / status:false ไม่ใช่ plan_unsupported (ตรวจเฉพาะ 401/403/token) ', async () => {
    const a = make();
    await a.healthCheck(ctx());
    m.failWhen('GET', '/company/info', 400);
    const r = await a.http.call(ctx(), 'GET', '/company/info');
    expect(r).toMatchObject({ ok: false, errorClass: 'VALIDATION' });
  });

  it('คำขอ token ที่ใช้ร่วมไม่ผูก abort signal ของผู้เรียกคนแรก', async () => {
    const a = make();
    const ctl = new AbortController();
    ctl.abort();
    const [first, second] = await Promise.all([
      a.healthCheck({ ...ctx(), signal: ctl.signal }),
      a.healthCheck(ctx()),
    ]);
    expect(first.ok).toBe(false);
    expect(second.ok).toBe(true);
  });

  it('ตัดสาย = TRANSIENT unreachable · token endpoint 503 = TRANSIENT (ไม่หยุด connector)', async () => {
    const a = make();
    m.failNext('reset');
    expect(await a.healthCheck(ctx())).toMatchObject({
      ok: false,
      errorClass: 'TRANSIENT',
      problem: { code: 'unreachable' },
    });
    m.failNext(503);
    expect(await a.healthCheck(ctx())).toMatchObject({ ok: false, errorClass: 'TRANSIENT' });
  });
});

describe('ผู้ติดต่อ: จับคู่เลขผู้เสียภาษี + สาขา (R-01 ข้อ 1)', () => {
  it('normalizeBranch / contactMatches / mergedContactType', () => {
    expect(normalizeBranch(null)).toBe('00000');
    expect(normalizeBranch('', 'สำนักงานใหญ่')).toBe('00000');
    expect(normalizeBranch('', 'Head Office')).toBe('00000');
    expect(normalizeBranch('1')).toBe('00001');
    expect(normalizeBranch('', 'สาขา 00002')).toBe('00002');
    const p: FlowAccountParty = {
      role: 'customer',
      code: 'C1',
      legalName: 'บริษัท เอ จำกัด',
      taxId: '0105555000001',
      branchCode: '00000',
    };
    expect(
      contactMatches({ contactTaxId: '0-1055-55000-00-1', contactBranch: 'สำนักงานใหญ่' }, p),
    ).toBe(true);
    expect(contactMatches({ contactTaxId: '0105555000001', contactBranchCode: '00001' }, p)).toBe(
      false,
    );
    expect(contactMatches({ contactTaxId: '0105555000002', contactBranchCode: '00000' }, p)).toBe(
      false,
    );
    expect(contactMatches({ contactName: ' บริษัท  เอ จำกัด ' }, { ...p, taxId: null })).toBe(true);
    expect(mergedContactType(3, 'customer')).toBe(3);
    expect(mergedContactType(5, 'customer')).toBe(7);
    expect(mergedContactType(3, 'vendor')).toBe(7);
    expect(mergedContactType(7, 'vendor')).toBe(7);
    expect(mergedContactType(undefined, 'vendor')).toBe(5);
    expect(
      newContactBody({ ...p, role: 'vendor', entityType: 'INDIVIDUAL', branchCode: '2' }),
    ).toEqual({
      contactGroup: 1,
      contactType: 5,
      contactName: 'บริษัท เอ จำกัด',
      contactTaxId: '0105555000001',
      contactBranchCode: '00002',
      contactBranch: 'สาขา 00002',
    });
    // ไม่ทับข้อมูลที่ฝั่งบัญชีกรอก — เติมเฉพาะช่องว่าง
    expect(
      contactPatch(
        { contactType: 3, contactName: 'ชื่อในบัญชี', contactAddress: 'ที่อยู่เดิม' },
        { ...p, address: 'ใหม่' },
      ),
    ).toBeNull();
    expect(
      contactPatch({ contactType: 3, contactName: 'ชื่อในบัญชี' }, { ...p, address: 'ใหม่' }),
    ).toEqual({
      contactType: 3,
      contactName: 'ชื่อในบัญชี',
      contactAddress: 'ใหม่',
    });
  });

  const customers: FlowAccountParty[] = [1, 2, 3].map((n) => ({
    role: 'customer',
    code: `C-000${n}`,
    legalName: `บริษัท ลูกค้า ${n} จำกัด`,
    taxId: `010555500100${n}`,
    branchCode: '00000',
    address: `${n} ถนนตัวอย่าง`,
  }));

  it('ลูกค้า 3 ราย upsert ซ้ำ 2 รอบ → ผู้ติดต่อ 3 ราย (ไม่เกิดซ้ำ) · id เดิมทุกครั้ง', async () => {
    const env = 'sandbox';
    const before = m.contacts(env).length;
    const a = make();
    const first = [];
    for (const c of customers) first.push(await a.upsertContact(ctx(), c));
    const second = [];
    for (const c of customers) second.push(await a.upsertContact(ctx(), c));
    expect(first.every((r) => r.ok && r.created)).toBe(true);
    expect(second.every((r) => r.ok && !r.created && !r.updated)).toBe(true);
    expect(second.map((r) => r.ok && r.contactId)).toEqual(first.map((r) => r.ok && r.contactId));
    expect(m.contacts(env).length - before).toBe(3);
    const created = m.contacts(env).find((c) => c.contactTaxId === customers[0]!.taxId)!;
    expect(created).toMatchObject({
      contactGroup: 3,
      contactType: 3,
      contactBranchCode: '00000',
      contactBranch: 'สำนักงานใหญ่',
    });
  });

  it('เลขภาษีเดียวกันคนละสาขา = คนละราย · รถร่วมที่เป็นลูกค้าอยู่แล้ว → contactType 7 (ไม่สร้างใหม่ ไม่ทับชื่อ)', async () => {
    const a = make();
    const hq = await a.upsertContact(ctx(), { ...customers[0]!, code: 'C-HQ' });
    const br = await a.upsertContact(ctx(), {
      ...customers[0]!,
      code: 'C-BR1',
      branchCode: '00001',
    });
    expect(hq.ok && br.ok && hq.contactId !== br.contactId).toBe(true);
    const v = await a.upsertContact(ctx(), {
      ...customers[0]!,
      role: 'vendor',
      legalName: 'ชื่ออื่นใน TMS',
    });
    expect(v).toMatchObject({ ok: true, created: false, updated: true });
    const row = m.contacts('sandbox').find((c) => String(c.id) === (v.ok ? v.contactId : ''))!;
    expect(row.contactType).toBe(7);
    expect(row.contactName).toBe(customers[0]!.legalName);
  });

  it('ฝั่ง FlowAccount มีผู้ติดต่อเลขภาษี+สาขาเดียวกัน 2 ราย → VALIDATION contact_ambiguous (ไม่เดา ไม่สร้างเพิ่ม)', async () => {
    const tax = '0105555009991';
    m.addContact('sandbox', {
      contactName: 'ซ้ำ ก',
      contactTaxId: tax,
      contactBranchCode: '00000',
    });
    m.addContact('sandbox', {
      contactName: 'ซ้ำ ข',
      contactTaxId: tax,
      contactBranch: 'สำนักงานใหญ่',
    });
    const n = m.contacts('sandbox').length;
    const r = await make().upsertContact(ctx(), {
      role: 'customer',
      code: 'C-DUP',
      legalName: 'ซ้ำ',
      taxId: tax,
      branchCode: null,
    });
    expect(r).toMatchObject({
      ok: false,
      errorClass: 'VALIDATION',
      retryable: false,
      problem: { code: 'contact_ambiguous' },
    });
    expect(m.contacts('sandbox').length).toBe(n);
  });

  it('หาเจอแม้ searchString ไม่ค้นเลขภาษี (ไล่ทุกหน้า > 100 ราย) · ไม่มีเลขภาษี = จับคู่ชื่อ', async () => {
    for (let i = 0; i < 120; i++) m.addContact('sandbox', { contactName: `ผู้ติดต่อเติม ${i}` });
    const tax = '0105555008881';
    const target = m.addContact('sandbox', {
      contactName: 'อยู่หน้าท้าย จำกัด',
      contactTaxId: tax,
      contactBranchCode: '00000',
    });
    const r = await make().upsertContact(ctx(), {
      role: 'customer',
      code: 'C-LATE',
      legalName: 'ชื่อ TMS',
      taxId: tax,
      branchCode: '00000',
    });
    expect(r).toMatchObject({ ok: true, created: false, contactId: String(target.id) });
    const pages = m.requests.filter((q) => q.path === '/test/contacts' && !q.query.searchString);
    expect(pages.length).toBeGreaterThan(1);
    const named = await make().upsertContact(ctx(), {
      role: 'vendor',
      code: 'V-1',
      legalName: 'ผู้ติดต่อเติม 7',
      taxId: null,
      branchCode: null,
    });
    expect(named).toMatchObject({ ok: true, created: false });
  });

  it('upsert พร้อมกันด้วยคู่ค้าเดียวกัน = สร้างครั้งเดียว', async () => {
    const a = make();
    const p: FlowAccountParty = {
      role: 'customer',
      code: 'C-RACE',
      legalName: 'แข่งกัน จำกัด',
      taxId: '0105555007771',
      branchCode: '00000',
    };
    const rs = await Promise.all([a.upsertContact(ctx(), p), a.upsertContact(ctx(), p)]);
    expect(rs[0]).toMatchObject({ ok: true, created: true });
    expect(rs[1]).toMatchObject({ ok: true, created: false });
    expect(rs[1].ok && rs[1].contactId).toBe(rs[0].ok && rs[0].contactId);
    expect(m.contacts('sandbox').filter((c) => c.contactTaxId === p.taxId)).toHaveLength(1);
  });

  it('upsert พร้อมกันคนละบทบาท (ลูกค้า + รถร่วม) ของคู่ค้าเดียวกัน = ผู้ติดต่อเดียว contactType 7', async () => {
    const a = make();
    const p: FlowAccountParty = {
      role: 'customer',
      code: 'C-BOTH',
      legalName: 'สองบทบาท จำกัด',
      taxId: '0105555007772',
      branchCode: '00000',
    };
    const rs = await Promise.all([
      a.upsertContact(ctx(), p),
      a.upsertContact(ctx(), { ...p, role: 'vendor', code: 'V-BOTH' }),
    ]);
    expect(rs.every((r) => r.ok)).toBe(true);
    const rows = m.contacts('sandbox').filter((c) => c.contactTaxId === p.taxId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.contactType).toBe(7);
  });

  it('เลขภาษีตรงแต่สาขาฝั่ง FlowAccount อ่านเป็นรหัสไม่ได้ ("สาขาบางนา") = contact_ambiguous (ไม่สร้างใหม่)', async () => {
    const tax = '0105555005551';
    m.addContact('sandbox', {
      contactName: 'ไม่มีรหัสสาขา',
      contactTaxId: tax,
      contactBranch: 'สาขาบางนา',
    });
    const n = m.contacts('sandbox').length;
    const r = await make().upsertContact(ctx(), {
      role: 'customer',
      code: 'C-UNSURE',
      legalName: 'ไม่มีรหัสสาขา',
      taxId: tax,
      branchCode: '00000',
    });
    expect(r).toMatchObject({
      ok: false,
      errorClass: 'VALIDATION',
      problem: { code: 'contact_ambiguous' },
    });
    expect(m.contacts('sandbox').length).toBe(n);
  });

  it('sync log ไม่มีเลขผู้เสียภาษีใน URL (searchString ถูกตัด query ออก)', async () => {
    const calls: ErpHttpCall[] = [];
    const tax = '0105555004441';
    const r = await make().upsertContact(ctx({}, calls), {
      role: 'customer',
      code: 'C-LOG',
      legalName: 'บันทึก จำกัด',
      taxId: tax,
      branchCode: '00000',
    });
    expect(r.ok).toBe(true);
    expect(m.requests.some((q) => q.query.searchString === tax)).toBe(true);
    expect(calls.filter((c) => c.method === 'GET').length).toBeGreaterThan(0);
    for (const c of calls) expect(c.url).not.toContain(tax);
  });

  it('ข้อมูลไม่ครบ = VALIDATION ก่อนยิง · POST ถูกปฏิเสธ (400) = VALIDATION · ตัดสายตอนสร้าง = AMBIGUOUS (รอบหน้าค้นก่อน)', async () => {
    const a = make();
    expect(
      await a.upsertContact(ctx(), {
        role: 'customer',
        code: 'X',
        legalName: ' ',
        taxId: null,
        branchCode: null,
      }),
    ).toMatchObject({ ok: false, problem: { code: 'contact_invalid' } });
    expect(
      await a.upsertContact(ctx(), {
        role: 'customer',
        code: 'X',
        legalName: 'ก',
        taxId: '123',
        branchCode: null,
      }),
    ).toMatchObject({ ok: false, problem: { code: 'contact_invalid' } });
    const p: FlowAccountParty = {
      role: 'customer',
      code: 'C-ERR',
      legalName: 'ทดสอบ error จำกัด',
      taxId: '0105555006661',
      branchCode: '00000',
    };
    m.failWhen('POST', '/contacts', 400);
    expect(await a.upsertContact(ctx(), p)).toMatchObject({
      ok: false,
      errorClass: 'VALIDATION',
      retryable: false,
      problem: { code: 'rejected' },
    });
    m.failWhen('POST', '/contacts', 'reset');
    // สายหลุดหลังส่งคำขอเขียน = AMBIGUOUS (อาจบันทึกแล้ว — รอบหน้าค้นก่อนสร้าง)
    expect(await a.upsertContact(ctx(), p)).toMatchObject({
      ok: false,
      errorClass: 'AMBIGUOUS',
      retryable: true,
    });
    expect(m.contacts('sandbox').filter((c) => c.contactTaxId === p.taxId)).toHaveLength(0);
    expect(await a.upsertContact(ctx(), p)).toMatchObject({ ok: true, created: true });
    m.failWhen(
      'PUT',
      `/contacts/${m.contacts('sandbox').find((c) => c.contactTaxId === p.taxId)!.id}`,
      422,
    );
    expect(await a.upsertContact(ctx(), { ...p, role: 'vendor' })).toMatchObject({
      ok: false,
      errorClass: 'VALIDATION',
    });
  });

  it('error ของ FlowAccount ระหว่างค้น/สร้างผู้ติดต่อ → ErrorClass กลาง (503 TRANSIENT · 403 AUTH plan_unsupported)', async () => {
    const a = make();
    await a.healthCheck(ctx());
    m.failNext(503);
    expect(await a.upsertContact(ctx(), customers[1]!)).toMatchObject({
      ok: false,
      errorClass: 'TRANSIENT',
      retryable: true,
    });
    m.failNext(403);
    expect(await a.upsertContact(ctx(), customers[1]!)).toMatchObject({
      ok: false,
      errorClass: 'AUTH',
      problem: { code: 'plan_unsupported' },
    });
  });
});

describe('ผังรหัสสินค้า/บริการ (ITEM) → หน้า master code + จับคู่ค่าบริการ (ST7-T18)', () => {
  it('อ่านทุกหน้า · code = productLists[].id · หลายหน่วยได้หลายรหัส · ชนิดอื่น = CAPABILITY · error = ErpAdapterError', async () => {
    const mm = await startMockFlowAccount({
      sandbox: {
        ...SB,
        products: [
          ...Array.from({ length: 130 }, (_, i) => ({
            id: 9000 + i,
            name: `บริการ ${i}`,
            code: i === 0 ? 'FRT' : '',
          })),
          {
            id: 99999,
            name: 'ค่าขนส่งหลายหน่วย',
            productLists: [
              { id: 1, unitName: 'เที่ยว', isMainProduct: true },
              { id: 2, unitName: 'ตัน', isMainProduct: false },
            ],
          },
        ],
      },
    });
    try {
      const a = new FlowAccountAdapter({
        allowPrivate: true,
        baseUrls: { sandbox: mm.baseUrl('sandbox') },
      });
      const list = await a.fetchMasterCodes(ctx(), 'ITEM');
      expect(list).toHaveLength(132);
      expect(list[0]).toEqual({ code: '90000', name: 'บริการ 0 [FRT]' });
      expect(list.slice(-2)).toEqual([
        { code: '1', name: 'ค่าขนส่งหลายหน่วย (เที่ยว)' },
        { code: '2', name: 'ค่าขนส่งหลายหน่วย (ตัน)' },
      ]);
      expect(mm.requests.filter((r) => r.path === '/test/product-masters')).toHaveLength(2);
      await expect(a.fetchMasterCodes(ctx(), 'UNIT')).rejects.toMatchObject({
        errorClass: 'CAPABILITY',
      });
      const err = await a
        .fetchMasterCodes(ctx({ clientSecret: 'nope' }), 'ITEM')
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ErpAdapterError);
      expect((err as ErpAdapterError).errorClass).toBe('AUTH');
      expect(String((err as Error).message)).not.toContain('nope');
    } finally {
      await mm.stop();
    }
  });
});

describe('แบ่งหน้าเมื่อปลายทางจำกัด pageSize และ searchString ที่ถูกปฏิเสธ (review M1/M2)', () => {
  it('pageSize ถูกจำกัดที่ 20 (หน้าสั้นกว่าที่ขอ) → ยังอ่านครบตาม total ทั้งผู้ติดต่อและสินค้า · searchString ถูกปฏิเสธ (integer) → ไล่ทุกหน้า', async () => {
    const tax = '0105555003331';
    const mm = await startMockFlowAccount({
      pageSizeCap: 20,
      rejectNonIntegerContactSearch: true,
      sandbox: {
        ...SB,
        contacts: [
          ...Array.from({ length: 45 }, (_, i) => ({ contactName: `เติม ${i}` })),
          { contactName: 'หน้าสาม จำกัด', contactTaxId: tax, contactBranchCode: '00000' },
          { contactName: 'ชื่ออย่างเดียว' },
        ],
        products: Array.from({ length: 55 }, (_, i) => ({ id: 7000 + i, name: `บริการ ${i}` })),
      },
    });
    try {
      const a = new FlowAccountAdapter({
        allowPrivate: true,
        baseUrls: { sandbox: mm.baseUrl('sandbox') },
      });
      const before = mm.contacts('sandbox').length;
      const r = await a.upsertContact(ctx(), {
        role: 'customer',
        code: 'C-P3',
        legalName: 'ชื่อ TMS',
        taxId: tax,
        branchCode: '00000',
      });
      expect(r).toMatchObject({ ok: true, created: false });
      // เลขภาษีขึ้นต้น 0 ถูกปฏิเสธ (400) → ไล่ทุกหน้า 20 รายต่อหน้า
      const scans = mm.requests.filter((q) => q.path === '/test/contacts' && !q.query.searchString);
      expect(scans.length).toBe(3);
      const named = await a.upsertContact(ctx(), {
        role: 'vendor',
        code: 'V-N',
        legalName: 'ชื่ออย่างเดียว',
        taxId: null,
        branchCode: null,
      });
      expect(named).toMatchObject({ ok: true, created: false });
      expect(mm.contacts('sandbox').length).toBe(before);
      const items = await a.fetchMasterCodes(ctx(), 'ITEM');
      expect(items).toHaveLength(55);
    } finally {
      await mm.stop();
    }
  });
});
