#!/usr/bin/env node
/**
 * รัน mock FlowAccount Open API เป็น server แยก: `pnpm --filter @tms/mock-flowaccount dev`
 * env: MOCK_FLOWACCOUNT_PORT (ค่าเริ่ม 4786) · MOCK_FLOWACCOUNT_HOST (127.0.0.1) ·
 * MOCK_FLOWACCOUNT_CLIENT_ID / MOCK_FLOWACCOUNT_CLIENT_SECRET (credential ของสภาพแวดล้อม sandbox `/test`)
 * ไม่ต่อเครือข่ายภายนอก — ห้ามใช้แทน FlowAccount จริง · base URL ที่ใส่ใน adapter = `<url>/test` (sandbox) หรือ `<url>/v1`
 */
import { MockFlowAccount } from './mock-flowaccount';

async function main(): Promise<void> {
  const port = Number(process.env.MOCK_FLOWACCOUNT_PORT ?? 4786);
  const host = process.env.MOCK_FLOWACCOUNT_HOST ?? '127.0.0.1';
  const mock = new MockFlowAccount({
    sandbox: {
      clientId: process.env.MOCK_FLOWACCOUNT_CLIENT_ID ?? 'mock-sandbox-client',
      clientSecret: process.env.MOCK_FLOWACCOUNT_CLIENT_SECRET ?? 'mock-sandbox-secret',
      products: [{ name: 'ค่าขนส่ง', code: 'FRT' }],
    },
  });
  await mock.start(port, host);
  console.log(
    `mock FlowAccount: sandbox ${mock.baseUrl('sandbox')} · production ${mock.baseUrl('production')}`,
  );
  const shutdown = () => void mock.stop().then(() => process.exit(0));
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
