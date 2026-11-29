#!/usr/bin/env node
/**
 * รัน mock PEAK Open API เป็น server แยก: `pnpm --filter @tms/mock-peak dev`
 * env: MOCK_PEAK_PORT (ค่าเริ่ม 4787) · MOCK_PEAK_HOST (127.0.0.1) ·
 * MOCK_PEAK_CONNECT_ID / MOCK_PEAK_CONNECT_KEY / MOCK_PEAK_USER_TOKEN (credential ของสภาพแวดล้อม UAT)
 * ไม่ต่อเครือข่ายภายนอก — ห้ามใช้แทน PEAK จริง · base URL ที่ใส่ใน adapter = `<url>/uat/api/v1` หรือ `<url>/production/api/v1`
 */
import { MockPeak } from './mock-peak';

async function main(): Promise<void> {
  const port = Number(process.env.MOCK_PEAK_PORT ?? 4787);
  const host = process.env.MOCK_PEAK_HOST ?? '127.0.0.1';
  const mock = new MockPeak({
    uat: {
      connectId: process.env.MOCK_PEAK_CONNECT_ID ?? 'mock-uat-connect-id',
      connectKey: process.env.MOCK_PEAK_CONNECT_KEY ?? 'mock-uat-connect-key',
      userToken: process.env.MOCK_PEAK_USER_TOKEN ?? 'mock-uat-user-token',
      services: [{ name: 'ค่าขนส่ง', code: 'S00001' }],
    },
  });
  await mock.start(port, host);
  console.log(`mock PEAK: uat ${mock.baseUrl('uat')} · production ${mock.baseUrl('production')}`);
  const shutdown = () => void mock.stop().then(() => process.exit(0));
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
