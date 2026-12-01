import { API_VERSION } from '@tms/contracts';
import { ConfigError, DEV_API_BASE_URL, resolveApiBaseUrl } from '../config';
import { createDriverClient } from './client';

describe('API client ของแอปคนขับ', () => {
  it('ฐาน URL: env ก่อน → app.json extra → ค่า dev (เฉพาะ __DEV__) และตัด / ท้าย', () => {
    expect(resolveApiBaseUrl('https://api.example.com/', 'https://x')).toBe(
      'https://api.example.com',
    );
    expect(resolveApiBaseUrl(undefined, 'https://extra.example')).toBe('https://extra.example');
    expect(resolveApiBaseUrl('', null, true)).toBe(DEV_API_BASE_URL);
  });

  it('release ที่ไม่ได้ตั้งฐาน URL → ConfigError (ไม่ใช้ 10.0.2.2 นอก dev)', () => {
    expect(() => resolveApiBaseUrl(undefined, null, false)).toThrow(ConfigError);
    expect(resolveApiBaseUrl(undefined, 'https://api.example.com', false)).toBe(
      'https://api.example.com',
    );
  });

  it('เรียก /v1 ชุดเดียวกับเว็บ พร้อม token, X-Api-Version และภาษาไทย', async () => {
    const seen: Request[] = [];
    const client = createDriverClient({
      baseUrl: 'https://api.example.com',
      getToken: () => 'tok-1',
      fetch: async (req) => {
        seen.push(req);
        return new Response(JSON.stringify({ status: 'ok' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });
    await client.GET('/v1/healthz');
    const req = seen[0]!;
    expect(req.url).toBe('https://api.example.com/v1/healthz');
    expect(req.headers.get('Authorization')).toBe('Bearer tok-1');
    expect(req.headers.get('X-Api-Version')).toBe(API_VERSION);
    expect(req.headers.get('Accept-Language')).toBe('th');
  });
});
