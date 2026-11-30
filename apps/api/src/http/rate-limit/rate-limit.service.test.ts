import { Prisma } from '@prisma/client';
import { afterEach, describe, expect, it } from 'vitest';
import { ProblemException } from '../../common/problem';
import { DEFAULT_PROFILE, profileOf } from './profiles';
import { gcra, RateLimitService } from './rate-limit.service';

/**
 * ตัวจำกัดอัตรา: ที่เก็บใช้ไม่ได้ "ทุกรูปแบบ" → ชั้น /v1 fail-open (ผ่าน) · ตัวกันเครื่องยิง fail-closed (503 service_busy)
 * ไม่ต้องใช้ฐาน — แทนที่เก็บด้วยของปลอมที่โยน error รูปเดียวกับที่ Prisma โยนจริง (ดู log merge CI 30 พ.ย. 2569:
 * 55P03 lock timeout ระหว่างแถวร้อน / P2037 connection เต็มเมื่อหลาย lane ใช้ PostgreSQL ตัวเดียวกัน)
 */
const V = '6.19.3';
const known = (code: string, message: string, meta?: Record<string, unknown>) =>
  new Prisma.PrismaClientKnownRequestError(message, { code, clientVersion: V, meta });

/** ชนิดความล้มเหลวของที่เก็บ — แต่ละตัวคืน "ผลของ $queryRaw" (promise ที่ล้ม / throw ทันที / ค้างไม่ตอบ) */
const SHAPES: Array<[string, () => Promise<never>]> = [
  [
    'P2010 + 55P03 (lock_timeout — แถวร้อนถูกล็อกค้าง)',
    () =>
      Promise.reject(
        known(
          'P2010',
          'Raw query failed. Code: `55P03`. Message: `ERROR: canceling statement due to lock timeout`',
          { code: '55P03', message: 'ERROR: canceling statement due to lock timeout' },
        ),
      ),
  ],
  [
    'P2010 + 57014 (statement_timeout — ฐานช้า)',
    () =>
      Promise.reject(
        known(
          'P2010',
          'Raw query failed. Code: `57014`. Message: `ERROR: canceling statement due to statement timeout`',
          { code: '57014', message: 'ERROR: canceling statement due to statement timeout' },
        ),
      ),
  ],
  [
    'P2037 (connection ของ PostgreSQL เต็ม — too many connections)',
    () =>
      Promise.reject(
        known('P2037', 'Too many database connections opened: sorry, too many clients already'),
      ),
  ],
  [
    'P2024 (รอ connection จาก pool ของตัวจำกัดเกิน pool_timeout)',
    () =>
      Promise.reject(
        known(
          'P2024',
          'Timed out fetching a new connection from the connection pool. (Current connection pool timeout: 1, connection limit: 4)',
        ),
      ),
  ],
  [
    'P1001 (ต่อฐานไม่ได้ — PrismaClientInitializationError)',
    () =>
      Promise.reject(
        new Prisma.PrismaClientInitializationError("Can't reach database server", V, 'P1001'),
      ),
  ],
  [
    'connection หลุดกลางคำสั่ง (PrismaClientUnknownRequestError)',
    () =>
      Promise.reject(
        new Prisma.PrismaClientUnknownRequestError('Server has closed the connection.', {
          clientVersion: V,
        }),
      ),
  ],
  [
    'engine panic (PrismaClientRustPanicError)',
    () => Promise.reject(new Prisma.PrismaClientRustPanicError('panicked', V)),
  ],
  ['reject ด้วยค่าที่ไม่ใช่ Error', () => Promise.reject('boom' as unknown as Error)],
  [
    'throw ทันที (ไม่คืน promise)',
    () => {
      throw new Error('sync failure');
    },
  ],
];

describe('ตัวจำกัดอัตรา: ที่เก็บล้มทุกรูปแบบ → fail-open / fail-closed ตามที่ออกแบบ', () => {
  const services: RateLimitService[] = [];
  const make = (queryRaw: () => Promise<never>) => {
    const rl = new RateLimitService();
    services.push(rl);
    let calls = 0;
    rl.db = {
      $queryRaw: (() => {
        calls++;
        return queryRaw();
      }) as unknown as RateLimitService['db']['$queryRaw'],
      $executeRaw: (() => queryRaw()) as unknown as RateLimitService['db']['$executeRaw'],
      $disconnect: async () => undefined,
    };
    return { rl, calls: () => calls };
  };
  afterEach(async () => {
    for (const s of services.splice(0)) await s.onModuleDestroy();
  });

  for (const [name, fail] of SHAPES) {
    it(`${name}: failOpen → ผ่าน (null) · fail-closed → 503 service_busy · โปรไฟล์ → ค่าเริ่ม`, async () => {
      const { rl, calls } = make(fail);
      const b = gcra(`shape:${name}`, { rate: 1, burst: 1 }, 'tenant');
      expect(await rl.take([b], { failOpen: true })).toBeNull();
      expect(calls()).toBe(1);
      // bucket นั้นพัก 1 วิ: คำขอถัดไปไม่ถามฐานซ้ำ แต่ยังผ่าน
      expect(await rl.take([b], { failOpen: true })).toBeNull();
      expect(calls()).toBe(1);
      const other = gcra(`shape2:${name}`, { rate: 1, burst: 1 }, 'link');
      const closed = await rl.assert([other]).then(
        () => null,
        (e: unknown) => e,
      );
      expect(closed).toBeInstanceOf(ProblemException);
      expect(closed).toMatchObject({ code: 'service_busy', extra: { retryable: true } });
      expect((closed as ProblemException).getStatus()).toBe(503);
      // คืน (refund) ล้ม = แค่ log ไม่โยน
      await expect(rl.refund([other.key], 1)).resolves.toBeUndefined();
      // โปรไฟล์อ่านไม่ได้ → ค่าเริ่ม (ไม่ throw)
      expect(await rl.profile('00000000-0000-0000-0000-000000000001')).toEqual(
        profileOf(DEFAULT_PROFILE),
      );
    });
  }

  it('ที่เก็บค้างไม่ตอบ: เส้นตายฝั่ง JS (RATE_LIMIT_TIMEOUT_MS) → failOpen ผ่าน · fail-closed 503', async () => {
    const { rl } = make(() => new Promise<never>(() => undefined));
    const started = performance.now();
    expect(
      await rl.take([gcra('hang:a', { rate: 1, burst: 1 }, 'tenant')], { failOpen: true }),
    ).toBeNull();
    expect(performance.now() - started).toBeLessThan(5000);
    await expect(rl.assert([gcra('hang:b', { rate: 1, burst: 1 }, 'ip')])).rejects.toMatchObject({
      code: 'service_busy',
    });
  });

  it('freezeAt (NODE_ENV=test เท่านั้น) → ส่งเวลานั้นให้ฐาน · ไม่ตั้ง (ค่าเริ่ม) → NULL = นาฬิกาของฐาน', async () => {
    const seen: unknown[][] = [];
    const rl = new RateLimitService();
    services.push(rl);
    rl.db = {
      $queryRaw: ((_s: TemplateStringsArray, ...values: unknown[]) => {
        seen.push(values);
        return Promise.resolve([
          { idx: 0, allowed: true, remaining: 0, retry_ms: 0, reset_ms: 0, at_ms: 1 },
        ]);
      }) as unknown as RateLimitService['db']['$queryRaw'],
      $executeRaw: (() => Promise.resolve(0)) as unknown as RateLimitService['db']['$executeRaw'],
      $disconnect: async () => undefined,
    };
    await rl.take([gcra('clock:a', { rate: 1, burst: 1 }, 'tenant')], { failOpen: false });
    expect(seen[0]!.at(-1)).toBeNull();
    rl.freezeAt(new Date('2026-11-30T05:00:00.000Z'));
    await rl.take([gcra('clock:b', { rate: 1, burst: 1 }, 'tenant')], { failOpen: false });
    expect(seen[1]!.at(-1)).toBe(Date.parse('2026-11-30T05:00:00.000Z'));
    rl.freezeAt(null);
    await rl.take([gcra('clock:c', { rate: 1, burst: 1 }, 'tenant')], { failOpen: false });
    expect(seen[2]!.at(-1)).toBeNull();
    // allow-list: นอก NODE_ENV=test ใช้ไม่ได้ (production / staging / development / ไม่ตั้ง)
    const env = process.env.NODE_ENV;
    try {
      for (const v of ['production', 'staging', 'development', undefined]) {
        if (v === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = v;
        expect(() => rl.freezeAt(new Date()), String(v)).toThrow(/test-only/);
      }
    } finally {
      process.env.NODE_ENV = env;
    }
  });
});
