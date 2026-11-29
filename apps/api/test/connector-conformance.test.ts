import { type MockAccountSystem, startMockAccountSystem } from '@tms/mock-accountsystem';
import { type MockFlowAccount, startMockFlowAccount } from '@tms/mock-flowaccount';
import { type MockKrs, startMockKrs } from '@tms/mock-krs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERP_ADAPTER_FACTORIES } from '../src/erp-adapters';
import { AccountSystemAdapter } from '../src/erp-adapters/accountsystem/accountsystem.adapter';
import { DemoAdapter } from '../src/erp-adapters/demo/demo.adapter';
import { FlowAccountAdapter } from '../src/erp-adapters/flowaccount/flowaccount.adapter';
import { KrsAdapter } from '../src/erp-adapters/krs/krs.adapter';
import { STANDALONE_ADAPTER } from '../src/modules/erp/erp-adapter';
import { allFaultsSkipped, describeConnectorConformance } from './connector-kit/conformance';
import {
  krsContractContext,
  krsContractInvoice,
  sampleInvoice,
  sampleSettlement,
} from './connector-kit/samples';
import { docOf } from './erp-demo-fixtures';

/**
 * P1-ST5-T01 ชุด conformance กับ adapter ทุกตัวที่ลงทะเบียน (เกณฑ์ตรวจรับ plan/13: "Demo/KRS/AccountSystem adapter เดิมผ่านชุดนี้
 * หรือมีรายการข้อยกเว้นที่อธิบายได้") — ไม่ใช้ฐานข้อมูล · mock ในโปรเซส (พอร์ตสุ่ม) · ไม่ติดต่อระบบจริง
 * ส่วนที่ใช้ฐานข้อมูล (คิว / หยุด connector / external_mapping / แยก tenant ด้วย RLS) = connector-conformance-pipeline.test.ts
 */

describe('ทะเบียน adapter (P1-ST5-T01)', () => {
  it('adapter ทุกตัวใน ERP_ADAPTER_FACTORIES มีชุด conformance ในไฟล์นี้', () => {
    // flowaccount มีชุดด้านล่างแล้ว (ยังไม่ลงทะเบียน — P1-ST5-T02)
    const covered = new Set(['demo', 'krs', 'accountsystem', 'flowaccount']);
    for (const make of ERP_ADAPTER_FACTORIES) expect(covered).toContain(make().key);
  });
});

describeConnectorConformance('standalone', {
  make: () => STANDALONE_ADAPTER,
  config: {},
  exceptions: allFaultsSkipped(
    'Standalone ไม่มี capability และไม่ติดต่อภายนอก — ไม่มีคำขอให้ฉีดความผิดพลาด (healthCheck ผ่านเสมอ)',
  ),
});

// ---------- Demo (ST7-T14) — ไม่ใช้ HTTP: จำลอง fault ด้วยค่าตั้ง failMode / credential `invalid` ----------
describeConnectorConformance('demo (DemoProvider)', {
  make: () => new DemoAdapter(),
  config: { apiKey: 'demo-key' },
  badConfig: { apiKey: 'invalid' },
  samples: {
    invoice: docOf('inv-1', 'INV-00000-2611-0001', '1070.00'),
    creditNote: docOf('cn-1', 'CN-00000-2611-0001', '107.00'),
    settlement: docOf('stl-1', 'STL-2611-0001', '500.00'),
    ref: {
      entityType: 'invoice',
      localId: 'inv-1',
      number: 'INV-00000-2611-0001',
      externalId: null,
    },
  },
  simulate: (f): Record<string, string> | null => {
    switch (f) {
      case 'auth401':
      case 'auth403':
        return { apiKey: 'invalid' };
      case 'rateLimit429':
      case 'unavailable503':
      case 'serverError500':
        return { failMode: 'TRANSIENT' };
      case 'badRequest400':
      case 'rejected422':
        return { failMode: 'VALIDATION' };
      case 'resetAfterSend':
      case 'resetAfterForward':
        return { failMode: 'AMBIGUOUS' };
      case 'notFound404':
        return {}; // เอกสารที่ไม่มีใน demo = ไม่พบตามจริง
      case 'duplicate':
        return { failMode: 'DUPLICATE' };
      case 'periodClosed':
        return { failMode: 'PERIOD_CLOSED' };
      default:
        return null; // refused — ไม่มีปลายทางจริง
    }
  },
  exceptions: {
    refused: {
      expect: 'skip',
      reason:
        'Demo ไม่มีปลายทางเครือข่าย (ERP จำลองในโปรเซส) — ต่อไม่ติดไม่เกิดขึ้น · TRANSIENT ตรวจผ่าน failMode แล้ว',
    },
  },
});

// ---------- AccountSystem (ST8-T16) — mock จาก contract + FaultProxy ----------
const AS_RETRY_SAFE =
  'AccountSystem กันซ้ำด้วย external_ref (เลข TMS) — ส่งซ้ำหลังสายหลุดได้ร่างเดิม จึงลองใหม่แบบ TRANSIENT ได้ปลอดภัย (docs/01 §6.3 ให้ AMBIGUOUS — spec/12 §3 [DECISION])';
const AS_KEY = 'inn_tms_conformance_5c2e';
const as: { m?: MockAccountSystem } = {};
const asGood: Record<string, string> = { baseUrl: '', apiKey: AS_KEY, webhookSecret: 'whsec_c0' };
const asBad: Record<string, string> = { baseUrl: '', apiKey: 'inn_wrong_key' };
beforeAll(async () => {
  as.m = await startMockAccountSystem({
    apiKey: AS_KEY,
    webhookSecret: 'whsec_c0',
    contacts: [{ code: 'C-0001', tax_id: '0105555000001', branch_code: '00000', kind: 'customer' }],
  });
  asGood.baseUrl = asBad.baseUrl = as.m.url;
});
afterAll(async () => {
  await as.m?.stop();
});
describeConnectorConformance('accountsystem (AccountSystemAdapter)', {
  profile: 'accounting',
  make: () => new AccountSystemAdapter({ allowPrivate: true }),
  config: asGood,
  badConfig: asBad,
  samples: { invoice: sampleInvoice(90), settlement: sampleSettlement(90) },
  http: {
    upstream: () => as.m!.url,
    writePath: /\/ext\/v1\/documents$/,
    documentsWithRef: (ref) =>
      [...as.m!.documents.values()].filter((d) => d.external_ref === ref).length,
  },
  exceptions: {
    resetAfterSend: {
      expect: ['TRANSIENT'],
      reason: AS_RETRY_SAFE,
    },
    resetAfterForward: {
      expect: ['TRANSIENT'],
      reason: `${AS_RETRY_SAFE} (ชุดนี้ส่งซ้ำจริง: ได้ created=false และ mock มีเอกสารใบเดียว)`,
    },
    duplicate: {
      expect: 'skip',
      reason:
        'AccountSystem ไม่ตอบ "เลขซ้ำ" — POST ซ้ำด้วย external_ref เดิมคืนร่างเดิม (created=false → applied false) ตามสัญญา ext/v1',
    },
    periodClosed: {
      expect: 'skip',
      reason:
        'สัญญา AccountSystem ext/v1 ไม่มีคำตอบ "งวดบัญชีปิด" (สร้างเฉพาะร่าง — งวดตรวจตอนผู้ใช้อนุมัติในระบบบัญชี)',
    },
  },
});

// ---------- KRS (ST8-T03…T13) — mock KRS + FaultProxy · tenant อื่น = mock ตัวที่สอง ----------
const KRS_KEY = 'krs-conformance-key-1e7c';
const krs: { a?: MockKrs; b?: MockKrs } = {};
const krsGood: Record<string, string> = { baseUrl: '', apiKey: KRS_KEY, salePerson: 'S001' };
const krsBad: Record<string, string> = { baseUrl: '', apiKey: 'wrong-key' };
beforeAll(async () => {
  krs.a = await startMockKrs({ apiKey: KRS_KEY });
  krs.b = await startMockKrs({ apiKey: KRS_KEY });
  krsGood.baseUrl = krsBad.baseUrl = krs.a.apiBaseUrl;
});
afterAll(async () => {
  await krs.a?.stop();
  await krs.b?.stop();
});
describeConnectorConformance('krs (KrsAdapter)', {
  make: () => new KrsAdapter({ allowPrivate: true }),
  config: krsGood,
  badConfig: krsBad,
  samples: { invoice: krsContractInvoice() },
  context: krsContractContext(),
  http: {
    upstream: () => krs.a!.apiBaseUrl,
    writePath: /\/invoice$/,
    fixtures: {
      // docs/01 A.5: 409 = tmsVoucherNo ซ้ำ (รูป error ของ KRS)
      duplicate: {
        status: 409,
        body: { status: 409, error: 'CONFLICT', message: 'tmsVoucherNo already exists' },
      },
    },
  },
  exceptions: {
    periodClosed: {
      expect: 'skip',
      reason:
        'ตาราง error ของ KRS (docs/01 A.1/A.5) ไม่มีกรณี "งวดบัญชีปิด" — ไม่มีรูปคำตอบจริงให้ทำ fixture (เพิ่มเมื่อ KRS ระบุ)',
    },
  },
  isolation: {
    config: () => ({ ...krsGood, baseUrl: krs.b!.apiBaseUrl }),
    label: 'tenant B ชี้ mock KRS ตัวที่สอง — เอกสารของ tenant A ต้องไม่พบ',
  },
});

// ---------- FlowAccount (P1-ST5-T02) — mock ตามเอกสารสาธารณะ + FaultProxy · ยังไม่ลงทะเบียน (catalog = COMING_SOON) ----------
// ทุก capability ยังค้าง (push T03/T04, อ่านกลับ T05) → ชุดนี้ตรวจรูป, R-01, healthCheck/token ภายใต้ fault, CAPABILITY not_implemented,
// credential ไม่รั่ว และไม่ค้างข้าม tenant · ขาเขียน (ผู้ติดต่อ) ตรวจ ErrorClass ใน flowaccount-adapter.test.ts
const fa: { m?: MockFlowAccount } = {};
const FA_URL_KEY = 'testBaseUrl';
const faGood: Record<string, string> = { environment: 'sandbox', clientId: '', clientSecret: '' };
const faBad: Record<string, string> = {
  environment: 'sandbox',
  clientId: 'fa-wrong-client',
  clientSecret: 'fa-wrong-secret',
};
beforeAll(async () => {
  fa.m = await startMockFlowAccount({
    sandbox: { clientId: 'fa-conformance-client', clientSecret: 'fa-conformance-secret-7d1' },
  });
  Object.assign(faGood, fa.m.credentials('sandbox'));
  faGood[FA_URL_KEY] = faBad[FA_URL_KEY] = fa.m.baseUrl('sandbox');
});
afterAll(async () => {
  await fa.m?.stop();
});
const FA_NO_PUSH =
  'FlowAccount ยังไม่มี push (pushInvoice T03 / pushSettlement T04 รอ sandbox X-02 + ชนิดเอกสาร X-07) — ไม่มีรูปคำตอบ';
describeConnectorConformance('flowaccount (FlowAccountAdapter — mock ตามเอกสารสาธารณะ)', {
  profile: 'accounting',
  make: () => new FlowAccountAdapter({ allowPrivate: true, baseUrlConfigKey: FA_URL_KEY }),
  config: faGood,
  badConfig: faBad,
  notImplemented: ['pushInvoice', 'pushSettlement', 'fetchDocument', 'fetchPaymentStatus'],
  http: { upstream: () => fa.m!.baseUrl('sandbox'), urlKey: FA_URL_KEY },
  exceptions: {
    duplicate: { expect: 'skip', reason: `${FA_NO_PUSH} "เลขอ้างอิงซ้ำ"` },
    periodClosed: { expect: 'skip', reason: `${FA_NO_PUSH} "งวดบัญชีปิด"` },
    notFound404: {
      expect: 'skip',
      reason:
        'fetchDocument ยังค้าง (P1-ST5-T05) — ตอบ CAPABILITY not_implemented แทน (ตรวจในข้อ CAPABILITY)',
    },
  },
});
