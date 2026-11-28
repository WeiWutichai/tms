import type { PrismaClient } from '@prisma/client';
import type { Response } from 'express';
import { createHash } from 'node:crypto';
import { ProblemException } from '../common/problem';

const TTL_MS = 24 * 60 * 60 * 1000;
const LOCK_MS = 60 * 1000;
const KEY_RE = /^[\x21-\x7e]{1,255}$/;

function stable(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stable(o[k])}`)
    .join(',')}}`;
}

/**
 * Idempotency-Key ของ route Platform Console ที่เปลี่ยนเงิน (P1-ST3-T02 review S3) — กติกาเดียวกับ `IdempotencyInterceptor`
 * (ST0-T07: key + body เดิม → ผลเดิม + `Idempotent-Replayed: true` · body ต่าง → 422 · กำลังทำ → 409 · error ไม่ถูกจำ)
 * แต่ principal เป็นทีมงาน (ไม่มี tenant ใน context) → เก็บในตาราง `idempotency_key` ด้วย tenant ของเอกสารที่ถูกกระทำ ผ่าน role platform
 */
export async function platformIdempotent<T>(
  db: PrismaClient,
  a: { tenantId: string; key: string; path: string; body: unknown },
  res: Response,
  run: () => Promise<T>,
): Promise<T> {
  if (!KEY_RE.test(a.key))
    throw new ProblemException('bad_request', 'Idempotency-Key must be 1-255 visible ASCII chars');
  const hash = createHash('sha256')
    .update(`POST ${a.path}\n${stable(a.body ?? null)}`)
    .digest('hex');
  const where = { tenantId_key_path: { tenantId: a.tenantId, key: a.key, path: a.path } };
  const replay = await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(11, hashtext(${`${a.tenantId}:${a.path}:${a.key}`}))`;
    const now = new Date();
    const row = await tx.idempotencyKey.findUnique({ where });
    if (row && row.expiresAt > now) {
      if (row.requestHash !== hash) throw new ProblemException('idempotency_mismatch');
      if (row.responseStatus !== null)
        return { status: row.responseStatus, body: row.responseBody };
      if (row.lockedUntil && row.lockedUntil > now)
        throw new ProblemException('idempotency_in_progress');
    }
    const data = {
      requestHash: hash,
      responseStatus: null,
      responseBody: undefined,
      lockedUntil: new Date(now.getTime() + LOCK_MS),
      expiresAt: new Date(now.getTime() + TTL_MS),
    };
    await tx.idempotencyKey.upsert({
      where,
      create: { tenantId: a.tenantId, key: a.key, path: a.path, ...data },
      update: data,
    });
    return null;
  });
  if (replay) {
    res.status(replay.status);
    res.setHeader('Idempotent-Replayed', 'true');
    return replay.body as T;
  }
  try {
    const out = await run();
    await db.idempotencyKey.update({
      where,
      data: {
        responseStatus: res.statusCode >= 200 && res.statusCode < 300 ? res.statusCode : 200,
        responseBody: out as object,
        lockedUntil: null,
      },
    });
    return out;
  } catch (e) {
    await db.idempotencyKey.delete({ where }).catch(() => undefined);
    throw e;
  }
}
