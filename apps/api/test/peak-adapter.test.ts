import { type MockPeak, startMockPeak } from '@tms/mock-peak';
import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CONNECTOR_DEFINITIONS, ERP_ADAPTER_FACTORIES } from '../src/erp-adapters';
import {
  PEAK_BASE_URLS,
  PEAK_CLIENT_TOKEN_EARLY_REFRESH_S,
  PEAK_CLIENT_TOKEN_LIFETIME_S,
  PEAK_DOC_EXAMPLE_TIME_STAMP,
} from '../src/erp-adapters/peak/peak-api';
import {
  contactMatch,
  contactPatch,
  contactTypeOf,
  mergedFinanceType,
  newContactBody,
  normalizeBranch,
  type PeakParty,
} from '../src/erp-adapters/peak/peak-contacts';
import {
  pagingDone,
  peakHeaders,
  peakTimeSignature,
  peakTimeStamp,
  resCodeFail,
} from '../src/erp-adapters/peak/peak-http';
import { PeakAdapter } from '../src/erp-adapters/peak/peak.adapter';
import { ErpAdapterRegistry } from '../src/modules/erp/erp-adapter.registry';
import { ErpAdapterError, type ErpContext, type ErpHttpCall } from '../src/modules/erp/erp-adapter';
import { healthMessageTh } from '../src/modules/erp/connectors.service';

/**
 * P1-ST5-T07 PEAK adapter กับ mock ตามเอกสารสาธารณะ (`@tms/mock-peak`) — ไม่เรียก PEAK จริง (ยังไม่มี UAT — X-03)
 * ครอบคลุม: ลายเซ็น Time-Signature (ตัวอย่างในเอกสาร) + header 4 ตัว · Client Token (cache / ต่ออายุ / ถูกปฏิเสธแล้วขอใหม่ครั้งเดียว /
 * แยก UAT-production / แยก tenant) · healthCheck + แปลง error (resCode ใน HTTP 200, "แพ็กเกจไม่รองรับ API" — R-18) ·
 * upsert ผู้ติดต่อ (เลขภาษี + สาขา, ซ้ำ, หลายราย, ทางสำรองอ่านทุกหน้า) · ผังรหัสสินค้า/บริการ ITEM · credential/เลขภาษีไม่อยู่ใน log
 */

const T_A = '00000000-0000-4000-8000-0000000be0a1';
const T_B = '00000000-0000-4000-8000-0000000be0b1';
const C_A = '00000000-0000-4000-8000-0000000be0a2';
const C_B = '00000000-0000-4000-8000-0000000be0b2';
const UAT = {
  connectId: 'pk-uat-connect-7f2a',
  connectKey: 'pk-uat-KEY-c91e',
  userToken: 'pk-uat-USERTOKEN-55d0',
};
const PROD = {
  connectId: 'pk-prod-connect-1b8e',
  connectKey: 'pk-prod-KEY-60ad',
  userToken: 'pk-prod-USERTOKEN-a3f4',
};
const TAX = '0105561000013';
const TAX2 = '0105561000021';

let m: MockPeak;
let clock = Date.now();
beforeAll(async () => {
  m = await startMockPeak({
    uat: {
      ...UAT,
      products: [{ name: 'กล่องกระดาษ', code: 'P00001' }],
      services: Array.from({ length: 25 }, (_, i) => ({
        name: `ค่าขนส่งเส้นทาง ${i + 1}`,
        code: `S${String(i + 1).padStart(5, '0')}`,
      })),
    },
    production: PROD,
  });
  m.setClock(() => clock);
});
afterAll(async () => {
  await m.stop();
});

const make = () =>
  new PeakAdapter({
    allowPrivate: true,
    baseUrls: { uat: m.baseUrl('uat'), production: m.baseUrl('production') },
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
    config: Object.freeze({ environment: 'uat', ...UAT, ...over }),
    onHttpCall: (c) => calls.push(c),
  };
}

const tokenCalls = (env: 'uat' | 'production' = 'uat') =>
  m.requests.filter((r) => r.environment === env && r.route === '/ClientToken').length;

beforeEach(() => {
  m.requests.length = 0;
  m.pageSizeCap = 100;
  m.rejectTaxIdQuery = false;
  m.rejectSearchText = false;
  m.authFailure = 'resCode600';
  m.signatureEncoding = 'hex';
  m.editReturnsNoItem = false;
  m.clientTokenRateLimitPerMinute = null;
  m.envs.uat.contacts.clear();
  m.setPlanSupportsApi('uat', true);
  m.setUserTokenEnabled('uat', true);
});

describe('PEAK: ยังไม่เปิดให้ tenant เชื่อมต่อ (ConnectorDefinition = COMING_SOON)', () => {
  it('ไม่อยู่ใน ERP_ADAPTER_FACTORIES · catalog ยังเป็น definition · credential schema เดียวกับ definition', () => {
    expect(ERP_ADAPTER_FACTORIES.map((f) => f().key)).not.toContain('peak');
    const def = CONNECTOR_DEFINITIONS.find((d) => d.key === 'peak');
    expect(def?.availability).toBe('COMING_SOON');
    const r = new ErpAdapterRegistry();
    r.define(def!);
    expect(r.comingSoon('peak')).not.toBeNull();
    const a = make();
    expect(a.configFields).toBe(def!.configFields);
    expect(a.configFields.map((f) => [f.key, f.secret])).toEqual([
      ['environment', false],
      ['connectId', true],
      ['connectKey', true],
      ['userToken', true],
    ]);
    expect(a.configFields[0]!.options).toEqual(['uat', 'production']);
    expect([...a.capabilities()].sort()).toEqual([...a.pendingCapabilities].sort());
    expect(a.masterCodeKinds).toEqual(['ITEM']);
  });

  it('base URL ของจริงตามเอกสาร (production api.peakaccount.com · UAT peakengineapidev) — test ห้ามยิงของจริง', async () => {
    expect(PEAK_BASE_URLS).toEqual({
      production: 'https://api.peakaccount.com/api/v1',
      uat: 'https://peakengineapidev.azurewebsites.net/api/v1',
    });
    const real = new PeakAdapter();
    for (const environment of ['uat', 'production'])
      expect(await real.healthCheck(ctx({ environment }))).toMatchObject({
        ok: false,
        errorClass: 'VALIDATION',
        problem: { code: 'url_not_allowed' },
      });
  });

  it('base URL มาจากช่อง environment เท่านั้น — ช่อง baseUrl ที่ผู้ใช้ใส่เองไม่มีผล (SSRF)', async () => {
    const calls: ErpHttpCall[] = [];
    const h = await make().healthCheck(ctx({ baseUrl: 'http://169.254.169.254/latest' }, calls));
    expect(h.ok).toBe(true);
    expect(calls.every((c) => c.url.startsWith(m.baseUrl('uat')))).toBe(true);
  });
});

describe('Time-Stamp / Time-Signature (เกณฑ์ตรวจรับ: ลายเซ็นตรงกับตัวอย่างในเอกสาร PEAK)', () => {
  it('ตัวอย่างในเอกสาร: Time-Stamp 20160830072630 (UTC) · Secret Key connectId · HMAC-SHA1', () => {
    // [CT-GUIDE §วิธีสร้าง Time-Signature] เอกสารให้ค่าเข้า (Time-Stamp, key) แต่ไม่แสดงค่าผลลัพธ์ —
    // ค่าคาดคำนวณแยกด้วย `printf 20160830072630 | openssl dgst -sha1 -hmac connectId`
    expect(PEAK_DOC_EXAMPLE_TIME_STAMP).toBe('20160830072630');
    expect(peakTimeSignature(PEAK_DOC_EXAMPLE_TIME_STAMP, 'connectId')).toBe(
      '596133551bfea801f965f674d0b710f7fbcdbb94',
    );
    // รูปแบบอื่นที่ยังไม่ยืนยัน (base64 ของไบต์เดียวกัน) — สลับได้ด้วย TIME_SIGNATURE_ENCODING_UNVERIFIED
    expect(peakTimeSignature(PEAK_DOC_EXAMPLE_TIME_STAMP, 'connectId', 'base64')).toBe(
      'WWEzVRv+qAH5ZfZ00LcQ9/vNu5Q=',
    );
    // อัลกอริทึม = HMAC-SHA1 มาตรฐาน (RFC 2202 test case 2)
    expect(peakTimeSignature('what do ya want for nothing?', 'Jefe')).toBe(
      'effcdf6ae5eb2fa2d27416d5f184df9c259a7c79',
    );
  });

  it('Time-Stamp = yyyyMMddHHmmss ตามเวลา UTC+0 (ไม่ใช่เวลาไทย)', () => {
    expect(peakTimeStamp(new Date(Date.UTC(2016, 7, 30, 7, 26, 30)))).toBe('20160830072630');
    // 30 ส.ค. 2016 14:26:30 เวลาไทย (+07:00) = 07:26:30 UTC
    expect(peakTimeStamp(new Date('2016-08-30T14:26:30+07:00'))).toBe('20160830072630');
    expect(peakTimeStamp(new Date('2027-01-01T06:59:59+07:00'))).toBe('20261231235959');
  });

  it('header: ClientToken มีแค่ Time-Stamp + Time-Signature · endpoint อื่นครบ 4 ตัว', () => {
    const at = new Date(Date.UTC(2016, 7, 30, 7, 26, 30));
    expect(peakHeaders(at, 'connectId')).toEqual({
      'Time-Stamp': '20160830072630',
      'Time-Signature': '596133551bfea801f965f674d0b710f7fbcdbb94',
    });
    expect(peakHeaders(at, 'connectId', { clientToken: 'ct', userToken: 'ut' })).toEqual({
      'Time-Stamp': '20160830072630',
      'Time-Signature': '596133551bfea801f965f674d0b710f7fbcdbb94',
      'Client-Token': 'ct',
      'User-Token': 'ut',
    });
  });

  it('คำขอจริงไป mock: ClientToken ส่ง body {PeakClientToken: {connectId, connectKey}} · คำขออื่นมี Client-Token จากคำตอบ + User-Token · ลายเซ็นใช้ connectId', async () => {
    const h = await make().healthCheck(ctx());
    expect(h).toMatchObject({ ok: true, detail: { environment: 'uat', package: 'ProPlus' } });
    const t = m.requests.find((r) => r.route === '/ClientToken')!;
    expect(t.method).toBe('POST');
    expect(JSON.parse(t.body)).toEqual({
      PeakClientToken: { connectId: UAT.connectId, connectKey: UAT.connectKey },
    });
    expect(t.clientToken).toBeNull();
    expect(t.userToken).toBeNull();
    const u = m.requests.find((r) => r.route === '/User')!;
    expect(u.timeStamp).toMatch(/^\d{14}$/);
    expect(u.timeSignature).toBe(
      createHmac('sha1', UAT.connectId).update(u.timeStamp!).digest('hex'),
    );
    expect(m.envs.uat.clientTokens.has(u.clientToken!)).toBe(true);
    expect(u.userToken).toBe(UAT.userToken);
  });
});

describe('Client Token: cache 24 ชม. / ต่ออายุ / แยกสภาพแวดล้อม / แยก tenant', () => {
  it('เรียกซ้ำใช้ token เดิม · ใกล้ครบ 24 ชม. ขอใหม่ · คำขอซ้อนกันขอ token ครั้งเดียว', async () => {
    const a = make();
    await Promise.all([a.healthCheck(ctx()), a.healthCheck(ctx()), a.healthCheck(ctx())]);
    expect(tokenCalls()).toBe(1);
    await a.healthCheck(ctx());
    expect(tokenCalls()).toBe(1);
    const saved = clock;
    try {
      clock += (PEAK_CLIENT_TOKEN_LIFETIME_S - PEAK_CLIENT_TOKEN_EARLY_REFRESH_S + 1) * 1000;
      expect((await a.healthCheck(ctx())).ok).toBe(true);
      expect(tokenCalls()).toBe(2);
    } finally {
      clock = saved;
    }
  });

  it('PEAK ปฏิเสธ token กลางทาง (resCode 600 หรือ HTTP 401) → ขอ token ใหม่แล้วลองซ้ำครั้งเดียว', async () => {
    for (const style of ['resCode600', 'http401'] as const) {
      m.authFailure = style;
      const a = make();
      expect((await a.healthCheck(ctx())).ok).toBe(true);
      m.expireClientTokens();
      m.requests.length = 0;
      expect((await a.healthCheck(ctx())).ok, style).toBe(true);
      expect(tokenCalls(), style).toBe(1);
      expect(
        m.requests.filter((r) => r.route === '/User'),
        style,
      ).toHaveLength(2);
    }
  });

  it('User-Token ผิด: ขอ token ใหม่ครั้งเดียวแล้วเป็น AUTH unauthorized (ไม่วนไม่จบ)', async () => {
    const h = await make().healthCheck(ctx({ userToken: 'wrong-user-token' }));
    expect(h).toMatchObject({ ok: false, errorClass: 'AUTH', problem: { code: 'unauthorized' } });
    expect(tokenCalls()).toBe(2);
    expect(m.requests.filter((r) => r.route === '/User')).toHaveLength(2);
  });

  it('UAT / production แยกกัน: credential ของ UAT ใช้กับ production ไม่ได้ (AUTH)', async () => {
    const a = make();
    expect((await a.healthCheck(ctx({ environment: 'production', ...PROD }))).ok).toBe(true);
    expect(m.requests.every((r) => r.environment === 'production')).toBe(true);
    const wrong = await a.healthCheck(ctx({ environment: 'production', ...UAT }));
    expect(wrong).toMatchObject({
      ok: false,
      errorClass: 'AUTH',
      problem: { code: 'unauthorized' },
    });
    expect(wrong.ok ? '' : wrong.problem.message).toContain('Validate User Failed');
  });

  it('token ไม่ค้างข้าม tenant / connector · forget ทิ้ง token ของ connector', async () => {
    const a = make();
    await a.healthCheck(ctx({}, [], 'A'));
    await a.healthCheck(ctx({}, [], 'B'));
    expect(tokenCalls()).toBe(2);
    expect(a.http.cachedTokens()).toBe(2);
    a.forget(T_A, C_A);
    expect(a.http.cachedTokens()).toBe(1);
  });

  it('ยกเลิกผู้เรียกคนแรกไม่ทำให้คำขอ token ที่ใช้ร่วมล้ม', async () => {
    const a = make();
    const ac = new AbortController();
    const first = a.healthCheck({ ...ctx(), signal: ac.signal });
    const second = a.healthCheck(ctx());
    ac.abort();
    await first;
    expect((await second).ok).toBe(true);
    expect(tokenCalls()).toBe(1);
  });
});

describe('healthCheck + แปลง error (docs/01 §6.3)', () => {
  it('connectKey ผิด = HTTP 200 + resCode 600 → AUTH unauthorized (ไม่ถือว่าสำเร็จ)', async () => {
    const h = await make().healthCheck(ctx({ connectKey: 'wrong' }));
    expect(h).toMatchObject({ ok: false, errorClass: 'AUTH', problem: { code: 'unauthorized' } });
    expect(m.requests.filter((r) => r.route === '/User')).toHaveLength(0);
  });

  it('ลายเซ็นไม่ตรงรูปแบบที่ PEAK ใช้ (mock = base64) → AUTH พร้อมคำใบ้เรื่องนาฬิกา/ลายเซ็น', async () => {
    m.signatureEncoding = 'base64';
    const h = await make().healthCheck(ctx());
    expect(h).toMatchObject({ ok: false, errorClass: 'AUTH', problem: { code: 'unauthorized' } });
    expect(h.ok ? '' : h.problem.message).toContain('TimeSignature Unauthorized');
  });

  it('environment ไม่ถูก = VALIDATION config_missing · credential ไม่ครบ = AUTH credentials_missing (ไม่ยิงคำขอ)', async () => {
    const a = make();
    expect(await a.healthCheck(ctx({ environment: 'sandbox' }))).toMatchObject({
      ok: false,
      errorClass: 'VALIDATION',
      problem: { code: 'config_missing' },
    });
    for (const k of ['connectId', 'connectKey', 'userToken'])
      expect(await a.healthCheck(ctx({ [k]: ' ' }))).toMatchObject({
        ok: false,
        errorClass: 'AUTH',
        problem: { code: 'credentials_missing' },
      });
    expect(m.requests).toHaveLength(0);
  });

  it('แพ็กเกจไม่รองรับ API → AUTH plan_unsupported → ข้อความไทย (R-18) [UNVERIFIED รูปคำตอบ]', async () => {
    m.setPlanSupportsApi('uat', false);
    const h = await make().healthCheck(ctx());
    expect(h).toMatchObject({
      ok: false,
      errorClass: 'AUTH',
      problem: { code: 'plan_unsupported' },
    });
    if (!h.ok)
      expect(healthMessageTh(h.problem.code, h.errorClass)).toContain(
        'แพ็กเกจของโปรแกรมบัญชีไม่รองรับการเชื่อมต่อผ่าน API',
      );
  });

  it('isUserTokenEnable = false → AUTH unauthorized', async () => {
    m.setUserTokenEnabled('uat', false);
    expect(await make().healthCheck(ctx())).toMatchObject({
      ok: false,
      errorClass: 'AUTH',
      problem: { code: 'unauthorized' },
    });
  });

  it('503 / 429 / ตัดสาย → TRANSIENT (retryable)', async () => {
    for (const f of [503, 429, 'reset'] as const) {
      m.failNext(f);
      const h = await make().healthCheck(ctx());
      expect(h, String(f)).toMatchObject({ ok: false, errorClass: 'TRANSIENT', retryable: true });
    }
  });

  it('429 (rate limit ของ ClientToken) → TRANSIENT พร้อม retryAfterSeconds ในข้อความ', async () => {
    m.clientTokenRateLimitPerMinute = 0;
    const h = await make().healthCheck(ctx());
    expect(h).toMatchObject({ ok: false, errorClass: 'TRANSIENT', problem: { code: 'http_429' } });
    expect(h.ok ? '' : h.problem.message).toContain('retry after 60 s');
  });

  it('เลข 13 หลักใน resDesc ของ PEAK ถูกปิดในข้อความ error', () => {
    const f = resCodeFail('400', `duplicate taxNumber ${TAX} branch 00000`, 'x');
    expect(f.problem.message).not.toContain(TAX);
    expect(f.problem.message).toContain('[13-digit]');
  });

  it('resCode → ErrorClass (ตารางจากตัวอย่างในเอกสาร)', () => {
    expect(resCodeFail('500', 'PEAK internal server error', 'x')).toMatchObject({
      errorClass: 'TRANSIENT',
      retryable: true,
    });
    expect(resCodeFail('400', 'Bad Json Request', 'x')).toMatchObject({
      errorClass: 'VALIDATION',
      retryable: false,
      problem: { code: 'rejected' },
    });
    expect(resCodeFail('311', 'Contact not found.', 'x')).toMatchObject({
      errorClass: 'NOT_FOUND',
    });
    expect(resCodeFail('600', 'TimeSignature Unauthorized', 'x')).toMatchObject({
      errorClass: 'AUTH',
      problem: { code: 'unauthorized' },
    });
    expect(resCodeFail('403', 'please upgrade your package', 'x')).toMatchObject({
      errorClass: 'AUTH',
      problem: { code: 'plan_unsupported' },
    });
    // "แพ็กเกจ" ในข้อความของ error ที่ไม่ใช่เรื่องสิทธิ์ ≠ plan_unsupported
    expect(resCodeFail('400', 'package field is invalid', 'x')).toMatchObject({
      errorClass: 'VALIDATION',
    });
    expect(resCodeFail('999', '', 'x')).toMatchObject({
      errorClass: 'VALIDATION',
      problem: { code: 'rescode_999' },
    });
  });

  it('แบ่งหน้า: หน้าสั้นไม่ใช่หน้าสุดท้ายเมื่อมี total · อ่านแบบกรอง (ไม่มี total) จบเมื่อหน้าว่าง', () => {
    expect(pagingDone(10, 10, 25)).toBe(false);
    expect(pagingDone(5, 25, 25)).toBe(true);
    expect(pagingDone(0, 10, 25)).toBe(true);
    expect(pagingDone(3, 3, null)).toBe(false);
    expect(pagingDone(0, 3, null)).toBe(true);
  });
});

describe('credential / เลขภาษีไม่รั่ว', () => {
  it('sync log ไม่มี connectId / connectKey / userToken / Client Token / เลขผู้เสียภาษี · error ไม่มี credential', async () => {
    const calls: ErpHttpCall[] = [];
    const a = make();
    await a.healthCheck(ctx({}, calls));
    const r = await a.upsertContact(ctx({}, calls), {
      role: 'customer',
      code: 'CU-1',
      legalName: 'บริษัท ลูกค้าหนึ่ง จำกัด',
      taxId: TAX,
      branchCode: null,
    });
    expect(r.ok).toBe(true);
    const bad = await a.healthCheck(ctx({ connectKey: 'pk-uat-WRONG-KEY' }, calls));
    const tokens = [...m.envs.uat.clientTokens.keys()];
    const dump = JSON.stringify({ calls, bad });
    for (const secret of [
      UAT.connectId,
      UAT.connectKey,
      UAT.userToken,
      'pk-uat-WRONG-KEY',
      TAX,
      ...tokens,
    ])
      expect(dump, secret).not.toContain(secret);
    expect(calls.length).toBeGreaterThanOrEqual(4);
    expect(calls.every((c) => !c.url.includes('?'))).toBe(true);
  });
});

const customer = (over: Partial<PeakParty> = {}): PeakParty => ({
  role: 'customer',
  code: 'CU-1',
  legalName: 'บริษัท ลูกค้าหนึ่ง จำกัด',
  taxId: TAX,
  branchCode: null,
  address: '1 ถนนพระราม 4',
  zipCode: '10500',
  ...over,
});

describe('upsert ผู้ติดต่อ (เลขผู้เสียภาษี + สาขา — R-01 ข้อ 1)', () => {
  it('ไม่พบ → สร้าง (type บริษัทจำกัด 2, contactFinanceType 1, branchCode 00000) · upsert ซ้ำ 3 ครั้ง ไม่เกิดรายซ้ำ', async () => {
    const a = make();
    const first = await a.upsertContact(ctx(), customer());
    expect(first).toMatchObject({ ok: true, created: true });
    for (let i = 0; i < 2; i++)
      expect(await a.upsertContact(ctx(), customer())).toMatchObject({
        ok: true,
        created: false,
        updated: false,
        contactId: first.ok ? first.contactId : '',
      });
    const all = m.contacts('uat');
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      name: 'บริษัท ลูกค้าหนึ่ง จำกัด',
      type: 2,
      taxNumber: TAX,
      branchCode: '00000',
      contactFinanceType: 1,
      address: '1 ถนนพระราม 4',
      postCode: '10500',
    });
    const created = m.requests.find((r) => r.method === 'POST' && r.route === '/Contacts')!;
    expect(Object.keys(JSON.parse(created.body))).toEqual(['PeakContacts']);
    // ค้นด้วย taxId ตามเอกสาร (GET /Contacts?taxId=)
    expect(
      m.requests.find((r) => r.route === '/Contacts' && r.method === 'GET')!.query,
    ).toMatchObject({
      taxId: TAX,
      limit: '100',
      page: '1',
    });
  });

  it('ลูกค้า 3 ราย upsert ซ้ำ (สลับลำดับ) → 3 ราย ไม่ซ้ำ', async () => {
    const a = make();
    const parties = [
      customer(),
      customer({ code: 'CU-2', legalName: 'ห้างหุ้นส่วนจำกัด สอง', taxId: TAX2 }),
      customer({ code: 'CU-3', legalName: 'บริษัท ลูกค้าหนึ่ง จำกัด สาขา 1', branchCode: '1' }),
    ];
    for (const p of [...parties, ...parties.reverse()])
      expect((await a.upsertContact(ctx(), p)).ok).toBe(true);
    expect(m.contacts('uat')).toHaveLength(3);
    expect(
      m
        .contacts('uat')
        .map((c) => c.branchCode)
        .sort(),
    ).toEqual(['00000', '00000', '00001']);
  });

  it('รายเดิมเป็นลูกค้า แล้วใช้เป็นรถร่วม → แก้ contactFinanceType เป็น 0 (ทั้งสองฝั่ง) ผ่าน /Contacts/edit · ไม่ทับชื่อที่บัญชีแก้', async () => {
    const pre = m.addContact('uat', {
      name: 'ชื่อที่บัญชีตั้งเอง',
      type: 2,
      taxNumber: TAX,
      branchCode: '00000',
      contactFinanceType: 1,
    });
    const r = await make().upsertContact(ctx(), customer({ role: 'vendor' }));
    expect(r).toMatchObject({ ok: true, contactId: pre.id, created: false, updated: true });
    const edit = m.requests.find((x) => x.route === '/Contacts/edit')!;
    expect(JSON.parse(edit.body).PeakContacts.id).toBe(pre.id);
    expect(m.contacts('uat')[0]).toMatchObject({
      name: 'ชื่อที่บัญชีตั้งเอง',
      contactFinanceType: 0,
      address: '1 ถนนพระราม 4',
    });
  });

  it('ก่อนแก้อ่านรายการเต็ม GET /Contacts?id= แล้วส่งรายการเต็ม (ช่องที่ไม่แก้ไม่หาย) · sync log ของ edit มีแค่ id + ชื่อช่องที่เปลี่ยน', async () => {
    const pre = m.addContact('uat', {
      name: 'บริษัท ลูกค้าหนึ่ง จำกัด',
      type: 2,
      taxNumber: TAX,
      branchCode: '00000',
      contactFinanceType: 1,
      address: 'ที่อยู่เดิม',
      postCode: '10110',
      contactPhoneNumber: '0812345678',
      contactEmail: 'acc@example.test',
      bankAccount: { bankId: 2, bankAccountNo: '1234567890' },
    });
    const calls: ErpHttpCall[] = [];
    const r = await make().upsertContact(ctx({}, calls), customer({ role: 'vendor' }));
    expect(r).toMatchObject({ ok: true, updated: true });
    const routes = m.requests.filter((x) => x.route !== '/ClientToken');
    const byId = routes.findIndex((x) => x.method === 'GET' && x.query.id === pre.id);
    const edit = routes.findIndex((x) => x.route === '/Contacts/edit');
    expect(byId).toBeGreaterThanOrEqual(0);
    expect(edit).toBeGreaterThan(byId);
    const sent = JSON.parse(routes[edit]!.body).PeakContacts.contacts;
    expect(sent).toMatchObject({
      contactPhoneNumber: '0812345678',
      contactEmail: 'acc@example.test',
      bankAccount: { bankId: 2, bankAccountNo: '1234567890' },
      address: 'ที่อยู่เดิม',
      contactFinanceType: 0,
    });
    const log = calls.find((c) => c.url.endsWith('/Contacts/edit'))!;
    expect(log.requestBody).toEqual({
      PeakContacts: { id: pre.id, changed: ['contactFinanceType'] },
    });
    for (const s of ['0812345678', 'acc@example.test', '1234567890', 'ที่อยู่เดิม', TAX])
      expect(JSON.stringify(calls), s).not.toContain(s);
  });

  it('edit ได้ซอง "200" แต่ไม่มีรายการ → TRANSIENT invalid_response', async () => {
    m.addContact('uat', {
      name: 'x',
      type: 2,
      taxNumber: TAX,
      branchCode: '00000',
      contactFinanceType: 1,
    });
    m.editReturnsNoItem = true;
    expect(await make().upsertContact(ctx(), customer({ role: 'vendor' }))).toMatchObject({
      ok: false,
      errorClass: 'TRANSIENT',
      problem: { code: 'invalid_response' },
    });
  });

  it('ลูกค้า + รถร่วมรายเดียวกันพร้อมกัน → ผู้ติดต่อรายเดียว (คิวต่อคู่ค้า ไม่แยกบทบาท)', async () => {
    const a = make();
    const [x, y] = await Promise.all([
      a.upsertContact(ctx(), customer()),
      a.upsertContact(ctx(), customer({ role: 'vendor' })),
    ]);
    expect(x.ok && y.ok).toBe(true);
    expect(m.contacts('uat')).toHaveLength(1);
    expect(m.contacts('uat')[0]!.contactFinanceType).toBe(0);
  });

  it('เลขภาษีเดียวกัน คนละสาขา → สร้างใหม่ (สาขาไม่ตรง)', async () => {
    m.addContact('uat', { name: 'x', type: 2, taxNumber: TAX, branchCode: '00002' });
    expect(await make().upsertContact(ctx(), customer())).toMatchObject({
      ok: true,
      created: true,
    });
    expect(m.contacts('uat')).toHaveLength(2);
  });

  it('เลขภาษีตรงแต่สาขาฝั่ง PEAK อ่านเป็นรหัสไม่ได้ → contact_ambiguous (ไม่สร้างใหม่)', async () => {
    m.addContact('uat', { name: 'x', type: 2, taxNumber: TAX, branchCode: 'บางนา' });
    expect(await make().upsertContact(ctx(), customer())).toMatchObject({
      ok: false,
      errorClass: 'VALIDATION',
      problem: { code: 'contact_ambiguous' },
    });
    expect(m.contacts('uat')).toHaveLength(1);
  });

  it('พบมากกว่า 1 ราย → contact_ambiguous (ไม่เดา)', async () => {
    m.addContact('uat', { name: 'a', type: 2, taxNumber: TAX, branchCode: '00000' });
    m.addContact('uat', { name: 'b', type: 2, taxNumber: TAX, branchCode: '' });
    expect(await make().upsertContact(ctx(), customer())).toMatchObject({
      ok: false,
      problem: { code: 'contact_ambiguous' },
    });
  });

  it('PEAK ไม่รับช่อง taxId → อ่านทุกหน้าของ /Contacts/list (ปลายทางตอบหน้าละ 10 — หน้าสั้นไม่หยุดเมื่อมี total)', async () => {
    m.rejectTaxIdQuery = true;
    m.pageSizeCap = 10;
    for (let i = 0; i < 23; i++)
      m.addContact('uat', {
        name: `ราย ${i}`,
        type: 2,
        taxNumber: `01055610001${String(i).padStart(2, '0')}`,
        branchCode: '00000',
      });
    const target = m.addContact('uat', {
      name: 'เป้าหมาย',
      type: 2,
      taxNumber: TAX,
      branchCode: '00000',
    });
    const r = await make().upsertContact(ctx(), customer({ role: 'vendor' }));
    expect(r).toMatchObject({ ok: true, contactId: target.id, created: false });
    const pages = m.requests.filter((x) => x.route === '/Contacts/list').map((x) => x.query.page);
    expect(pages).toEqual(['1', '2', '3']);
  });

  it('ไม่มีเลขภาษี (รถร่วมบุคคลธรรมดา) → จับคู่ด้วยชื่อ · สร้างเป็น type 5 + prefixNameType 0 ไม่ส่งเลขภาษี', async () => {
    const p: PeakParty = {
      role: 'vendor',
      code: 'CR-9',
      legalName: 'นายสมชาย  ขับดี',
      taxId: null,
      branchCode: null,
      entityType: 'INDIVIDUAL',
    };
    const a = make();
    expect(await a.upsertContact(ctx(), p)).toMatchObject({ ok: true, created: true });
    expect(await a.upsertContact(ctx(), { ...p, legalName: 'นายสมชาย ขับดี' })).toMatchObject({
      ok: true,
      created: false,
    });
    expect(m.contacts('uat')).toHaveLength(1);
    expect(m.contacts('uat')[0]).toMatchObject({
      type: 5,
      prefixNameType: 0,
      contactFinanceType: 2,
    });
    expect(m.contacts('uat')[0]!.taxNumber).toBeUndefined();
    m.rejectSearchText = true;
    expect(await a.upsertContact(ctx(), p)).toMatchObject({ ok: true, created: false });
  });

  it('สายหลุดหลัง PEAK บันทึกแล้ว (POST /Contacts) → AMBIGUOUS · รอบถัดไปหาเจอ ไม่สร้างซ้ำ', async () => {
    m.failWhen('POST', '/Contacts', 'resetAfter');
    const a = make();
    expect(await a.upsertContact(ctx(), customer())).toMatchObject({
      ok: false,
      errorClass: 'AMBIGUOUS',
      retryable: true,
    });
    expect(m.contacts('uat')).toHaveLength(1);
    expect(await a.upsertContact(ctx(), customer())).toMatchObject({ ok: true, created: false });
    expect(m.contacts('uat')).toHaveLength(1);
  });

  it('ค้นระหว่างเครือข่ายล่ม → TRANSIENT ทันที (ไม่ไล่ทุกหน้า ไม่สร้าง)', async () => {
    m.failWhen('GET', '/Contacts', 503);
    expect(await make().upsertContact(ctx(), customer())).toMatchObject({
      ok: false,
      errorClass: 'TRANSIENT',
    });
    expect(m.requests.some((r) => r.method === 'POST' && r.route === '/Contacts')).toBe(false);
  });

  it('ข้อมูลคู่ค้าไม่ครบ → VALIDATION contact_invalid (ไม่ยิงคำขอ)', async () => {
    const a = make();
    expect(await a.upsertContact(ctx(), customer({ taxId: '010556100001' }))).toMatchObject({
      ok: false,
      problem: { code: 'contact_invalid' },
    });
    expect(await a.upsertContact(ctx(), customer({ legalName: ' ' }))).toMatchObject({
      ok: false,
      problem: { code: 'contact_invalid' },
    });
    expect(m.requests).toHaveLength(0);
  });

  it('กติกาย่อย: สาขา / รูปแบบกิจการ / contactFinanceType / body', () => {
    expect(normalizeBranch(null)).toBe('00000');
    expect(normalizeBranch('1')).toBe('00001');
    expect(normalizeBranch('สำนักงานใหญ่')).toBe('00000');
    expect(normalizeBranch('สาขาบางนา')).toBeNull();
    const t = (legalName: string, entityType?: string) =>
      contactTypeOf({ ...customer(), legalName, entityType });
    expect(t('บริษัท ก จำกัด')).toBe(2);
    expect(t('บริษัท ข จำกัด (มหาชน)')).toBe(3);
    expect(t('ห้างหุ้นส่วนจำกัด ค')).toBe(1);
    expect(t('หจก. ง')).toBe(1);
    expect(t('ห้างหุ้นส่วนสามัญ จ')).toBe(8);
    expect(t('Example Trading Co., Ltd.')).toBe(2);
    expect(t('ร้านฉ')).toBe(7);
    expect(t('นายช', 'INDIVIDUAL')).toBe(5);
    expect(mergedFinanceType(undefined, 'customer')).toBe(1);
    expect(mergedFinanceType(1, 'vendor')).toBe(0);
    expect(mergedFinanceType(2, 'customer')).toBe(0);
    expect(mergedFinanceType(0, 'vendor')).toBe(0);
    expect(newContactBody(customer({ address: 'ก'.repeat(300) })).address).toHaveLength(250);
    expect(newContactBody(customer({ legalName: 'ข'.repeat(300) })).name).toHaveLength(256);
    expect(newContactBody(customer({ address: null, zipCode: null }))).toEqual({
      name: 'บริษัท ลูกค้าหนึ่ง จำกัด',
      type: 2,
      taxNumber: TAX,
      branchCode: '00000',
      contactFinanceType: 1,
    });
    expect(
      contactPatch(
        {
          id: 'x',
          name: 'n',
          type: 2,
          taxNumber: TAX,
          contactFinanceType: 1,
          address: 'a',
          postCode: 'z',
        },
        customer(),
      ),
    ).toBeNull();
    expect(contactMatch({ taxNumber: TAX, branchCode: '' }, customer())).toBe('yes');
  });
});

describe('ผังรหัสสินค้า/บริการ (ITEM) สำหรับจับคู่ค่าบริการ (หน้า master code ST7-T18)', () => {
  it('สินค้า + บริการทุกหน้า (ปลายทางตอบหน้าละ 10) · รหัส = code ของ PEAK', async () => {
    m.pageSizeCap = 10;
    const codes = await make().fetchMasterCodes(ctx(), 'ITEM');
    expect(codes).toHaveLength(26);
    expect(codes[0]).toEqual({ code: 'P00001', name: 'กล่องกระดาษ' });
    expect(codes.find((c) => c.code === 'S00025')).toEqual({
      code: 'S00025',
      name: 'ค่าขนส่งเส้นทาง 25',
    });
    expect(m.requests.filter((r) => r.route === '/Services/list').map((r) => r.query.page)).toEqual(
      ['1', '2', '3'],
    );
  });

  it('รายการที่ไม่มี id/code ไม่ทำให้หยุดอ่านก่อนเวลา (ข้ามรายการนั้น อ่านหน้าถัดไปต่อ)', async () => {
    m.pageSizeCap = 10;
    const saved = m.envs.uat.products;
    m.envs.uat.products = [
      ...Array.from({ length: 10 }, (_, i) => ({
        id: '',
        code: '',
        name: `ไม่มีรหัส ${i}`,
        type: 1,
      })),
      { id: 'p-x', code: 'P09999', name: 'หน้าที่สอง', type: 1 },
    ];
    try {
      const codes = await make().fetchMasterCodes(ctx(), 'ITEM');
      expect(codes.map((c) => c.code)).toContain('P09999');
    } finally {
      m.envs.uat.products = saved;
    }
  });

  it('ชนิดอื่น → CAPABILITY · ปลายทางล่ม → ErpAdapterError(TRANSIENT)', async () => {
    const a = make();
    await expect(a.fetchMasterCodes(ctx(), 'VAT_RATE')).rejects.toMatchObject({
      errorClass: 'CAPABILITY',
    });
    m.failWhen('GET', '/Products/list', 503);
    const e = await a.fetchMasterCodes(ctx(), 'ITEM').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ErpAdapterError);
    expect((e as ErpAdapterError).errorClass).toBe('TRANSIENT');
  });
});
