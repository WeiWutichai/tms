import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodeId } from '../src/common/ids';
import { JobQueue } from '../src/jobs/job-queue.service';
import { api, bootApp, createTenant, platform, tokenFor, truncateAll } from './helpers';

describe('job framework (ST0-T11)', () => {
  let app: NestExpressApplication;
  let queue: JobQueue;
  const plat = platform();
  const order: string[] = [];
  const ran: string[] = [];
  const finalFailures: { id: string; error: string; visible: number }[] = [];
  const started: string[] = [];
  const gates = new Map<string, () => void>();
  const until = async (cond: () => boolean) => {
    for (let i = 0; i < 500 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
    expect(cond()).toBe(true);
  };

  beforeAll(async () => {
    await truncateAll();
    app = await bootApp();
    queue = app.get(JobQueue);
    queue.register('test.record', async ({ tenantId, tx, progress }) => {
      order.push(tenantId);
      await progress(50);
      // handler รันใต้ RLS ของ tenant นั้น — เห็นเฉพาะ job ของตัวเอง
      return { visibleJobs: await tx.job.count() };
    });
    // ST7-T10 heartbeat: lease ใกล้หมด → ctx.progress ต่อ lease (เวลาของฐาน + 5 นาที)
    queue.register('test.lease', async ({ job, progress }) => {
      await plat.job.update({
        where: { id: job.id },
        data: { lockedUntil: new Date(Date.now() - 1000) },
      });
      await progress(30);
      const j = await plat.job.findUniqueOrThrow({ where: { id: job.id } });
      return { lockedUntilMs: j.lockedUntil!.getTime(), progress: j.progress };
    });
    queue.register('test.fail', async () => {
      throw new Error('boom');
    });
    // review 12 ธ.ค. M2: งานที่ client เห็น + มี onFinalFailure — worker ตายระหว่างทำ (handler ไม่ได้ throw)
    queue.register(
      'test.dead',
      async () => {
        ran.push('test.dead');
        return {};
      },
      {
        publicEvent: true,
        onFinalFailure: async ({ job, tx, error }) => {
          finalFailures.push({ id: job.id, error: String(error), visible: await tx.job.count() });
        },
      },
    );
    // review 12 ธ.ค. M3: งานที่ค้างจนกว่า test จะปล่อย
    queue.register(
      'test.block',
      async ({ job }) => {
        started.push(job.id);
        await new Promise<void>((r) => gates.set(job.id, r));
        return { done: true };
      },
      {
        outsideTransaction: true,
        publicEvent: true,
        onFinalFailure: async ({ job, error }) => {
          finalFailures.push({ id: job.id, error: String(error), visible: -1 });
        },
      },
    );
    // รอบ 2 ข้อ 5: hook ของโมดูลเจ้าของล้ม — งานยังต้องจบ
    queue.register('test.badhook', async () => ({}), {
      publicEvent: true,
      onFinalFailure: async () => {
        throw new Error('hook down');
      },
    });
  });
  afterAll(async () => {
    await app.close();
    await plat.$disconnect();
  });

  it('งานของ 2 tenant ถูกหยิบสลับกัน (round-robin) แม้ A ใส่คิวก่อนทั้งหมด', async () => {
    const a = (await createTenant(plat, 'A')).id;
    const b = (await createTenant(plat, 'B')).id;
    const t0 = Date.now() - 60_000;
    for (let i = 0; i < 3; i++) {
      await plat.job.create({
        data: { tenantId: a, type: 'test.record', runAt: new Date(t0 + i) },
      });
    }
    for (let i = 0; i < 3; i++) {
      await plat.job.create({
        data: { tenantId: b, type: 'test.record', runAt: new Date(t0 + 100 + i) },
      });
    }
    while (await queue.runOnce());
    expect(order).toHaveLength(6);
    for (let i = 1; i < order.length; i++) expect(order[i]).not.toBe(order[i - 1]);
  });

  it('อ่านสถานะ pending → running → succeeded ผ่าน GET /v1/jobs/{id}', async () => {
    const t = (await createTenant(plat)).id;
    const tok = await tokenFor(t);
    const job = await plat.job.create({ data: { tenantId: t, type: 'test.record' } });
    const url = `/v1/jobs/${encodeId('job', job.id)}`;
    expect((await api(app, tok).get(url)).body.status).toBe('pending');

    await plat.job.update({ where: { id: job.id }, data: { status: 'RUNNING', progress: 40 } });
    const running = await api(app, tok).get(url);
    expect(running.body).toMatchObject({ status: 'running', progress: 40 });

    await plat.job.update({ where: { id: job.id }, data: { status: 'PENDING' } });
    while (await queue.runOnce());
    const done = await api(app, tok).get(url);
    expect(done.body).toMatchObject({
      status: 'succeeded',
      progress: 100,
      result: { visibleJobs: 1 },
    });
  });

  it('งานล้มเหลวถูกลองใหม่จนครบ maxAttempts แล้วเป็น failed', async () => {
    const t = (await createTenant(plat)).id;
    const job = await plat.job.create({ data: { tenantId: t, type: 'test.fail', maxAttempts: 2 } });
    await queue.runOnce();
    let j = await plat.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(j.status).toBe('PENDING');
    await plat.job.update({ where: { id: job.id }, data: { runAt: new Date(Date.now() - 1000) } });
    await queue.runOnce();
    j = await plat.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(j.status).toBe('FAILED');
    expect(j.attempts).toBe(2);
    expect(j.error).toMatchObject({ message: expect.stringContaining('boom') });
  });

  it('ctx.progress ต่อ lease ของงานที่กำลังทำ (heartbeat — ST7-T10)', async () => {
    const t = (await createTenant(plat)).id;
    const job = await plat.job.create({ data: { tenantId: t, type: 'test.lease' } });
    const before = Date.now();
    while (await queue.runOnce());
    const j = await plat.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(j.status).toBe('SUCCEEDED');
    const r = j.result as { lockedUntilMs: number; progress: number };
    expect(r.progress).toBe(30);
    expect(r.lockedUntilMs).toBeGreaterThan(before + 4 * 60_000);
  });

  it('review M2: lease หมด + ครบจำนวนครั้ง → FAILED (ไม่หยิบซ้ำ) + onFinalFailure + job.completed · ยังไม่ครบ → หยิบทำต่อ', async () => {
    const t = (await createTenant(plat)).id;
    const expired = { status: 'RUNNING' as const, lockedUntil: new Date(Date.now() - 1000) };
    const dead = await plat.job.create({
      data: { tenantId: t, type: 'test.dead', maxAttempts: 1, attempts: 1, ...expired },
    });
    const alive = await plat.job.create({
      data: { tenantId: t, type: 'test.dead', maxAttempts: 3, attempts: 1, ...expired },
    });
    while (await queue.runOnce());
    const d = await plat.job.findUniqueOrThrow({ where: { id: dead.id } });
    expect(d.status).toBe('FAILED');
    expect(d.attempts).toBe(1); // ไม่ถูกหยิบเป็นครั้งที่ 2
    expect(d.lockedUntil).toBeNull();
    expect(d.finishedAt).not.toBeNull();
    expect(d.error).toMatchObject({ code: 'lease_expired' });
    expect(finalFailures).toEqual([{ id: dead.id, error: 'Error: lease_expired', visible: 2 }]);
    const events = await plat.domainEvent.findMany({
      where: { tenantId: t, type: 'job.completed' },
    });
    expect(events.map((e) => e.localId).sort()).toEqual([dead.id, alive.id].sort());
    expect((events.find((e) => e.localId === dead.id)!.snapshot as { status: string }).status).toBe(
      'failed',
    );
    // งานที่ยังเหลือครั้ง: หยิบซ้ำแล้วทำจนจบ (handler รันครั้งเดียว — ของงานนี้เท่านั้น)
    const a = await plat.job.findUniqueOrThrow({ where: { id: alive.id } });
    expect(a).toMatchObject({ status: 'SUCCEEDED', attempts: 2 });
    expect(ran).toEqual(['test.dead']);
    // รอบถัดไปไม่ทำซ้ำ (ไม่มี onFinalFailure รอบสอง)
    while (await queue.runOnce());
    expect(finalFailures).toHaveLength(1);
  });

  it('review M3: tenant เดียวรันได้ทีละงาน — งานยาวของ A ไม่ขวาง B · หยิบพร้อมกันหลายตัวไม่เกินเพดาน', async () => {
    const a = (await createTenant(plat, 'MA')).id;
    const b = (await createTenant(plat, 'MB')).id;
    const mk = (tenantId: string, i: number) =>
      plat.job.create({
        data: { tenantId, type: 'test.block', runAt: new Date(Date.now() - 60_000 + i) },
      });
    const a1 = await mk(a, 0);
    const a2 = await mk(a, 1);
    const a3 = await mk(a, 2);
    const b1 = await mk(b, 3);
    // 8 ตัวหยิบพร้อมกัน (เหมือนหลาย slot / หลาย process) → ได้ 2 งาน: ของ A 1 งาน + ของ B 1 งาน
    const runs = Array.from({ length: 8 }, () => queue.runOnce());
    await until(() => started.length === 2);
    await new Promise((r) => setTimeout(r, 200));
    expect(started.sort()).toEqual([a1.id, b1.id].sort());
    expect(queue.active).toBe(2);
    expect(await plat.job.count({ where: { tenantId: a, status: 'RUNNING' } })).toBe(1);
    // A ยังรันอยู่ → งานถัดไปของ A ยังไม่ถูกหยิบ แม้มี slot ว่าง
    expect(await queue.claim()).toBeNull();
    // B จบ → slot ว่าง แต่ A ยังติดเพดานของตัวเอง
    gates.get(b1.id)!();
    await until(() => queue.active === 1);
    expect(await queue.claim()).toBeNull();
    // A จบงานแรก → งานถัดไปของ A จึงถูกหยิบ
    gates.get(a1.id)!();
    await Promise.all(runs);
    const next = queue.runOnce();
    await until(() => started.length === 3);
    expect(started[2]).toBe(a2.id);
    gates.get(a2.id)!();
    await next;
    const last = queue.runOnce();
    await until(() => started.length === 4);
    gates.get(a3.id)!();
    await last;
    expect(await plat.job.count({ where: { tenantId: { in: [a, b] }, status: 'SUCCEEDED' } })).toBe(
      4,
    );
  });

  it('review M3 + รอบ 2 ข้อ 1: ปิด worker ระหว่างงานยังไม่จบ — ยังเหลือครั้ง → PENDING ทันที (ผลรอบเก่าเขียนทับไม่ได้) · ครบครั้งแล้ว → FAILED + onFinalFailure ไม่รันซ้ำ', async () => {
    const t = (await createTenant(plat)).id;
    const t2 = (await createTenant(plat)).id;
    const job = await plat.job.create({
      data: { tenantId: t, type: 'test.block', maxAttempts: 2 },
    });
    const once = await plat.job.create({
      data: { tenantId: t2, type: 'test.block', maxAttempts: 1 },
    });
    const before = started.length;
    const failuresBefore = finalFailures.length;
    const run = queue.runOnce();
    const runOnce1 = queue.runOnce();
    await until(() => started.length === before + 2);
    expect(await queue.releaseInFlight()).toEqual({ released: 1, failed: 1 });
    let j = await plat.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(j).toMatchObject({ status: 'PENDING', attempts: 1, lockedUntil: null });
    expect(j.error).toMatchObject({ code: 'worker_shutdown' });
    // งาน maxAttempts 1 (เช่น ส่งออกข้อมูลทั้งบริษัท): ไม่คืน → FAILED + ทางล้มครั้งสุดท้าย + job.completed
    const o = await plat.job.findUniqueOrThrow({ where: { id: once.id } });
    expect(o).toMatchObject({ status: 'FAILED', attempts: 1, lockedUntil: null });
    expect(o.error).toMatchObject({ code: 'worker_shutdown' });
    expect(finalFailures.slice(failuresBefore).map((f) => f.id)).toEqual([once.id]);
    expect(
      await plat.domainEvent.count({
        where: { tenantId: t2, type: 'job.completed', localId: once.id },
      }),
    ).toBe(1);
    // worker ตัวใหม่หยิบรอบใหม่ (ครั้งที่ 2) ของงานที่คืน ระหว่างที่ handler รอบเก่ายังไม่จบ — งานที่ FAILED ไม่ถูกหยิบ
    const again = await queue.claim();
    expect(again).toMatchObject({ id: job.id, attempts: 2 });
    expect(await queue.claim()).toBeNull();
    // handler รอบเก่าจบทีหลัง → เขียนผลไม่ได้ (เลขครั้งไม่ตรง / ไม่ใช่ RUNNING แล้ว)
    gates.get(job.id)!();
    gates.get(once.id)!();
    await Promise.all([run, runOnce1]);
    j = await plat.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(j).toMatchObject({ status: 'RUNNING', attempts: 2, result: null });
    expect((await plat.job.findUniqueOrThrow({ where: { id: once.id } })).status).toBe('FAILED');
    await plat.job.update({
      where: { id: job.id },
      data: { status: 'SKIPPED', lockedUntil: null },
    });
  });

  it('รอบ 2 ข้อ 1: PENDING ที่ครบจำนวนครั้งแล้วไม่ถูกหยิบ (งานที่ทำ worker ล่มไม่วนไม่จบ) → FAILED attempts_exhausted', async () => {
    const t = (await createTenant(plat)).id;
    const job = await plat.job.create({
      data: { tenantId: t, type: 'test.dead', maxAttempts: 2, attempts: 2, status: 'PENDING' },
    });
    const ranBefore = ran.length;
    while (await queue.runOnce());
    expect(ran.length).toBe(ranBefore);
    const j = await plat.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(j).toMatchObject({ status: 'FAILED', attempts: 2 });
    expect(j.error).toMatchObject({ code: 'attempts_exhausted' });
    expect(finalFailures.some((f) => f.id === job.id)).toBe(true);
  });

  it('รอบ 2 ข้อ 5: ปิดสถานะ + onFinalFailure + job.completed อยู่ใน transaction เดียว — hook ล้ม = งานยังจบ (FAILED + event) ไม่ค้าง RUNNING', async () => {
    const t = (await createTenant(plat)).id;
    const job = await plat.job.create({
      data: {
        tenantId: t,
        type: 'test.badhook',
        maxAttempts: 1,
        attempts: 1,
        status: 'RUNNING',
        lockedUntil: new Date(Date.now() - 1000),
      },
    });
    expect(await queue.failExpired()).toBe(1);
    const j = await plat.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(j.status).toBe('FAILED');
    expect(j.error).toMatchObject({ code: 'lease_expired' });
    const ev = await plat.domainEvent.findMany({
      where: { tenantId: t, type: 'job.completed', localId: job.id },
    });
    expect(ev).toHaveLength(1);
    expect((ev[0]!.snapshot as { status: string }).status).toBe('failed');
    // ทำซ้ำไม่มีผล (ไม่มี event ที่สอง)
    expect(await queue.failExpired()).toBe(0);
    expect(await plat.domainEvent.count({ where: { tenantId: t, type: 'job.completed' } })).toBe(1);
  });
});
