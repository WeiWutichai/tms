import { createTmsClient, type TmsClient } from '@tms/contracts';
import { resolveApiBaseUrl } from '../config';

/**
 * client ของแอปคนขับ — เรียก /v1 ชุดเดียวกับเว็บและลูกค้า (API-first: ไม่มี endpoint ลับ)
 * type ของทุก path มาจาก packages/contracts/openapi.json · token ของคนขับ (scope `driver`) มาจาก login OTP (งานถัดไป)
 */
export function createDriverClient(opts: {
  getToken: () => string | null | Promise<string | null>;
  baseUrl?: string;
  fetch?: (input: Request) => Promise<Response>;
}): TmsClient {
  return createTmsClient({
    baseUrl: opts.baseUrl ?? resolveApiBaseUrl(),
    getToken: opts.getToken,
    locale: () => 'th',
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
  });
}
