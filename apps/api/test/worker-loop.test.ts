import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { installProcessGuards, jobConcurrency, WorkerLoop } from '../src/jobs/worker-loop';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (cond: () => boolean) => {
  for (let i = 0; i < 300 && !cond(); i++) await sleep(5);
  expect(cond()).toBe(true);
};

describe('worker loops + process guards (review 12 ธ.ค. M1/M3)', () => {
  it('คิวละลูป: งานยาวของลูปหนึ่งไม่ทำให้อีกลูปรอ', async () => {
    let release!: () => void;
    const long = vi.fn(
      () => new Promise<boolean>((r) => (release = () => r(true))), // เช่น job ส่งออกทั้งบริษัท
    );
    let mails = 0;
    const slow = new WorkerLoop('job', long, { idleMs: 5 });
    const mail = new WorkerLoop('email', async () => ++mails <= 3, { idleMs: 5 });
    slow.start();
    mail.start();
    await until(() => mails > 3);
    expect(long).toHaveBeenCalledTimes(1); // ยังค้างอยู่ — อีเมล 3 ฉบับออกไปแล้ว
    expect(slow.active).toBe(1);
    expect(await mail.stop(1000)).toBe(true);
    // ปิดระหว่างงานยังไม่จบ: รอครบเวลาแล้วบอกว่ายังไม่จบ (ผู้เรียกคืน lease)
    expect(await slow.stop(30)).toBe(false);
    release();
    expect(await slow.stop(1000)).toBe(true);
    expect(long).toHaveBeenCalledTimes(1); // หยุดแล้วไม่หยิบงานใหม่
  });

  it('concurrency: หลาย slot ทำพร้อมกันไม่เกินที่ตั้ง · runOnce ล้ม = ลง log แล้ววนต่อ', async () => {
    let active = 0;
    let peak = 0;
    let calls = 0;
    const errors: unknown[] = [];
    const loop = new WorkerLoop(
      'job',
      async () => {
        calls++;
        if (calls === 2) throw new Error('db down');
        active++;
        peak = Math.max(peak, active);
        await sleep(10);
        active--;
        return calls < 12;
      },
      { concurrency: 3, idleMs: 5, onError: (e) => errors.push(e) },
    );
    loop.start();
    await until(() => calls >= 12);
    expect(await loop.stop(1000)).toBe(true);
    expect(peak).toBe(3);
    expect(errors).toHaveLength(1);
    expect(String(errors[0])).toContain('db down');
  });

  it('unhandledRejection = ลง log แล้วทำงานต่อ · uncaughtException = ลง log + สั่งปิดครั้งเดียว', () => {
    const target = new EventEmitter() as unknown as NodeJS.Process;
    const log = { error: vi.fn(), fatal: vi.fn() };
    const onFatal = vi.fn();
    const remove = installProcessGuards(log, onFatal, target);
    const err = new Error('connection terminated');
    expect(() =>
      (target as unknown as EventEmitter).emit('unhandledRejection', err, Promise.resolve()),
    ).not.toThrow();
    expect(log.error).toHaveBeenCalledWith(err, 'unhandled promise rejection');
    expect(onFatal).not.toHaveBeenCalled();
    (target as unknown as EventEmitter).emit('unhandledRejection', 'plain reason');
    expect(log.error).toHaveBeenLastCalledWith(
      { reason: 'plain reason' },
      'unhandled promise rejection',
    );
    const boom = new Error('boom');
    (target as unknown as EventEmitter).emit('uncaughtException', boom);
    (target as unknown as EventEmitter).emit('uncaughtException', boom);
    expect(log.fatal).toHaveBeenCalledTimes(2);
    expect(onFatal).toHaveBeenCalledTimes(1);
    remove();
    expect((target as unknown as EventEmitter).listenerCount('unhandledRejection')).toBe(0);
    expect((target as unknown as EventEmitter).listenerCount('uncaughtException')).toBe(0);
  });

  it('worker.ts: งานรายรอบทุกตัวมี .catch + ติดตั้งตัวรับระดับ process (M1)', () => {
    const src = readFileSync(resolve(__dirname, '../src/worker.ts'), 'utf8');
    expect(src).toContain('installProcessGuards(log');
    // งานรายรอบ = `const <ชื่อ> = () =>` ที่คืน promise chain — ทุกตัวต้องจบด้วย .catch (afterPush ใช้ block + .catch ข้างใน)
    const tasks = [...src.matchAll(/\n {2}const (\w+) = \(\) =>\n([\s\S]*?);\n(?= {2}\S)/g)].map(
      (m) => ({ name: m[1]!, body: m[2]! }),
    );
    expect(tasks.length).toBeGreaterThan(20);
    expect(tasks.map((t) => t.name)).toContain('runPlanMigrations');
    const missing = tasks.filter((t) => !/\.catch\(/.test(t.body)).map((t) => t.name);
    expect(missing).toEqual([]);
  });

  it('รอบ 2 ข้อ 4: slot ของ job ไม่เกินครึ่งของ connection pool (connection_limit ใน URL หรือ CPU × 2 + 1)', () => {
    const url = 'postgresql://u:p@db:5432/tms?schema=public';
    // 2 vCPU → pool 5 → 2 slot (ขอ 3)
    expect(jobConcurrency(undefined, url, 2)).toEqual({
      slots: 2,
      requested: 3,
      pool: 5,
      clamped: true,
    });
    expect(jobConcurrency('3', url, 4)).toMatchObject({ slots: 3, pool: 9, clamped: false });
    expect(jobConcurrency('8', `${url}&connection_limit=10`, 2)).toMatchObject({
      slots: 5,
      pool: 10,
      clamped: true,
    });
    expect(jobConcurrency('1', url, 1)).toMatchObject({ slots: 1, clamped: false });
    expect(jobConcurrency('abc', undefined, 1)).toMatchObject({ slots: 1, requested: 3, pool: 3 });
    expect(jobConcurrency('4', `${url}&connection_limit=1`, 8)).toMatchObject({ slots: 1 });
  });
});
