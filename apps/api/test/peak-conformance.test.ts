import { type MockPeak, startMockPeak } from '@tms/mock-peak';
import { afterAll, beforeAll } from 'vitest';
import { PeakAdapter } from '../src/erp-adapters/peak/peak.adapter';
import { describeConnectorConformance } from './connector-kit/conformance';

/**
 * P1-ST5-T07 PEAK ผ่านชุด conformance ของ P1-ST5-T01 (mock ตามเอกสารสาธารณะ + FaultProxy) — ยังไม่ลงทะเบียน (catalog = COMING_SOON)
 * แยกไฟล์จาก `connector-conformance.test.ts` (ข้อ "ทุก adapter ใน ERP_ADAPTER_FACTORIES มีชุด" ไม่รวม PEAK เพราะยังไม่ลงทะเบียน)
 * ทุก capability ยังค้าง (push T08/T09, อ่านกลับ T09) → ชุดนี้ตรวจรูป, R-01, healthCheck/Client Token ภายใต้ fault,
 * CAPABILITY not_implemented, credential ไม่รั่ว และไม่ค้างข้าม tenant · ขาเขียน (ผู้ติดต่อ) ตรวจ ErrorClass ใน peak-adapter.test.ts
 */
const pk: { m?: MockPeak } = {};
const PK_URL_KEY = 'testBaseUrl';
const pkGood: Record<string, string> = {
  environment: 'uat',
  connectId: '',
  connectKey: '',
  userToken: '',
};
const pkBad: Record<string, string> = {
  environment: 'uat',
  connectId: 'pk-wrong-connect-id',
  connectKey: 'pk-wrong-connect-key',
  userToken: 'pk-wrong-user-token',
};
beforeAll(async () => {
  pk.m = await startMockPeak({
    uat: {
      connectId: 'pk-conformance-connect',
      connectKey: 'pk-conformance-key-3e9b',
      userToken: 'pk-conformance-user-token-71c',
    },
  });
  Object.assign(pkGood, pk.m.credentials('uat'));
  pkGood[PK_URL_KEY] = pkBad[PK_URL_KEY] = pk.m.baseUrl('uat');
});
afterAll(async () => {
  await pk.m?.stop();
});
const PK_NO_PUSH =
  'PEAK ยังไม่มี push (pushInvoice T08 / ค่าใช้จ่าย T09 รอ UAT X-03 + ชนิดเอกสาร X-07) — ไม่มีรูปคำตอบ';
describeConnectorConformance('peak (PeakAdapter — mock ตามเอกสารสาธารณะ)', {
  profile: 'accounting',
  make: () => new PeakAdapter({ allowPrivate: true, baseUrlConfigKey: PK_URL_KEY }),
  config: pkGood,
  badConfig: pkBad,
  notImplemented: ['pushInvoice', 'pushSettlement', 'fetchDocument', 'fetchPaymentStatus'],
  http: { upstream: () => pk.m!.baseUrl('uat'), urlKey: PK_URL_KEY },
  exceptions: {
    duplicate: { expect: 'skip', reason: `${PK_NO_PUSH} "เลขอ้างอิงซ้ำ"` },
    periodClosed: {
      expect: 'skip',
      reason: `${PK_NO_PUSH} "งวดบัญชีปิด" (เอกสาร PEAK: "lock by period" — ใช้ใน T08)`,
    },
    notFound404: {
      expect: 'skip',
      reason:
        'fetchDocument ยังค้าง (P1-ST5-T09) — ตอบ CAPABILITY not_implemented แทน (ตรวจในข้อ CAPABILITY)',
    },
  },
});
