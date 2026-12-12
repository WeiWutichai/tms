import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { HTTP_CODE_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';
import { from, Observable, of } from 'rxjs';
import { catchError, mergeMap } from 'rxjs/operators';
import { IDEMPOTENCY_LOCK_MS, NO_IDEMPOTENT_REPLAY } from '../common/decorators';
import { ProblemException } from '../common/problem';
import { requestContext } from '../common/request-context';
import { DbService } from '../db/db.service';

const TTL_MS = 24 * 60 * 60 * 1000;
const LOCK_MS = 60 * 1000;
const KEY_RE = /^[\x21-\x7e]{1,255}$/;

function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`)
    .join(',')}}`;
}

/**
 * Idempotency-Key สำหรับทุก POST (ST0-T07, docs/01 §5.1)
 * - key + body เดิม → response เดิม + `Idempotent-Replayed: true`
 * - key เดิม body ต่าง → 422 idempotency_mismatch
 * - key เดิมกำลังประมวลผล → 409 idempotency_in_progress
 * scope = (tenant, key, path) เก็บ 24 ชม.; คำขอที่ error ไม่ถูกจำ (ลองใหม่ได้)
 * - key เดิมจากผู้เรียกคนอื่น (ผู้ใช้/คนขับ/API key คนละตัว) → 422 idempotency_mismatch — ผู้เรียกอยู่ใน request hash (review L2)
 * - route ที่ติด `@NoIdempotentReplay()` (คืนค่าลับ/token) ไม่จำและไม่เล่นซ้ำ
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    private readonly db: DbService,
    private readonly reflector: Reflector,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<Request>();
    const res = context.switchToHttp().getResponse<Response>();
    const key = req.header('idempotency-key');
    const ctx = requestContext.get();
    const tenantId = ctx?.tenantId;
    if (req.method !== 'POST' || !key || !tenantId) return next.handle();
    // review L2: route ที่คืนค่าลับ/token ไม่จำและไม่เล่นซ้ำ (ไม่มีอะไรถูกเก็บลงตาราง)
    if (this.reflector.get<boolean>(NO_IDEMPOTENT_REPLAY, context.getHandler()))
      return next.handle();
    if (!KEY_RE.test(key)) {
      throw new ProblemException(
        'bad_request',
        'Idempotency-Key must be 1-255 visible ASCII chars',
      );
    }

    const path = req.baseUrl + req.path;
    // body ดิบ (ไฟล์) hash ตรง ๆ — ไม่แปลงเป็น JSON ทีละ byte (QA P1-ST3-T04)
    // review 12 ธ.ค. 2569 L2: ผูก key กับผู้เรียก — ผู้เรียกคนอื่นในบริษัทเดียวกันที่ใช้ key + body เดิม = 422 idempotency_mismatch
    // (ไม่ได้ response ของคนแรก: การเล่นซ้ำตอบก่อนถึง handler จึงข้ามด่านใน handler เช่น step-up / "เฉพาะผู้สั่ง")
    // ผู้เรียก = ชนิด principal + actor (ผู้ใช้ / API key หรือ OAuth client ราย key / คนขับ / ลิงก์) + ทีมงานที่เข้าใช้งานแทน
    // (review รอบ 2 ข้อ 3: key B เล่นซ้ำ response ของ key A ไม่ได้ — หมุน key แล้วลองใหม่ด้วย key ใหม่ = 422 ต้องใช้ Idempotency-Key ใหม่)
    const caller = `${ctx?.principalType ?? ''}|${ctx?.actorId ?? ''}|${ctx?.actAs ?? ''}`;
    const digest = (prefix: string) => {
      const h = createHash('sha256').update(prefix);
      if (Buffer.isBuffer(req.body)) h.update('raw:').update(req.body);
      else h.update(stableStringify(req.body ?? null));
      return h.digest('hex');
    };
    const requestHash = digest(`${req.method} ${path}\n${caller}\n`);
    // review รอบ 2 ข้อ 4: แถวที่เก็บก่อน deploy สูตรนี้ใช้ hash แบบเดิม (ไม่มีผู้เรียก) — ยอมรับว่าตรงกัน เพื่อให้คำขอที่ลองใหม่
    // ข้ามการ deploy ยังได้ replay / 409 ตามเดิม ไม่ใช่ 422 · แถวใหม่เก็บสูตรใหม่เสมอ → ลบ fallback นี้ได้หลัง deploy production 24 ชม. (อายุแถว)
    const legacyHash = digest(`${req.method} ${path}\n`);
    const status = this.reflector.get<number>(HTTP_CODE_METADATA, context.getHandler()) ?? 201;
    // ST7-T10: route ที่ทำนาน (bulk sync) ตั้งเวลาจองยาวกว่าค่าเริ่ม — กันคำขอซ้ำทำงานซ้อนระหว่างที่ตัวแรกยังทำอยู่
    const lockMs = this.reflector.get<number>(IDEMPOTENCY_LOCK_MS, context.getHandler()) ?? LOCK_MS;

    return from(this.reserve(tenantId, key, path, requestHash, lockMs, legacyHash)).pipe(
      mergeMap((replay) => {
        if (replay) {
          // สถานะ + header เดิม (เช่น 200 ของ upsert ใบเดิม, ETag) — ไม่ใช่ค่าเริ่มต้นของ route
          res.status(replay.status);
          for (const [h, v] of Object.entries(replay.headers ?? {})) res.setHeader(h, v);
          res.setHeader('Idempotent-Replayed', 'true');
          return of(replay.body);
        }
        return next.handle().pipe(
          mergeMap((body) => {
            // handler อาจตั้งสถานะเอง (res.status ใน passthrough) — เก็บค่าจริงที่จะส่ง
            const sent = res.statusCode >= 200 && res.statusCode < 300 ? res.statusCode : status;
            // header ที่ต้องได้เหมือนเดิมตอน replay: ETag · Preference-Applied (202 ของ `Prefer: respond-async` — ST7-T10)
            const headers: Record<string, string> = {};
            for (const h of ['ETag', 'Preference-Applied']) {
              const v = res.getHeader(h);
              if (typeof v === 'string') headers[h] = v;
            }
            return from(
              this.complete(
                tenantId,
                key,
                path,
                sent,
                body,
                Object.keys(headers).length ? headers : null,
              ),
            ).pipe(mergeMap(() => of(body)));
          }),
          catchError((err) =>
            from(this.release(tenantId, key, path)).pipe(
              mergeMap(() => {
                throw err;
              }),
            ),
          ),
        );
      }),
    );
  }

  private async reserve(
    tenantId: string,
    key: string,
    path: string,
    requestHash: string,
    lockMs = LOCK_MS,
    legacyHash?: string,
  ) {
    return this.db.withTenant(tenantId, async (tx) => {
      // claim แบบ atomic: คำขอพร้อมกันที่ key เดียวกันรอกันที่ lock นี้ — คนแรกจองแถว (locked_until)
      // คนถัดไปเห็นแถวที่จองแล้ว → 409 idempotency_in_progress หรือ replay (SELECT … FOR UPDATE ของแถวที่ยังไม่มีล็อกอะไรไม่ได้)
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(11, hashtext(${`${tenantId}:${path}:${key}`}))`;
      const now = new Date();
      const rows = await tx.$queryRaw<
        {
          request_hash: string;
          response_status: number | null;
          response_body: unknown;
          response_headers: Record<string, string> | null;
          locked_until: Date | null;
          expires_at: Date;
        }[]
      >`SELECT request_hash, response_status, response_body, response_headers, locked_until, expires_at
          FROM idempotency_key WHERE tenant_id = ${tenantId}::uuid AND key = ${key} AND path = ${path} FOR UPDATE`;
      const row = rows[0];
      if (row && row.expires_at > now) {
        if (row.request_hash !== requestHash && row.request_hash !== legacyHash)
          throw new ProblemException('idempotency_mismatch');
        if (row.response_status !== null)
          return {
            status: row.response_status,
            body: row.response_body,
            headers: row.response_headers,
          };
        if (row.locked_until && row.locked_until > now)
          throw new ProblemException('idempotency_in_progress');
      }
      await tx.idempotencyKey.upsert({
        where: { tenantId_key_path: { tenantId, key, path } },
        create: {
          tenantId,
          key,
          path,
          requestHash,
          lockedUntil: new Date(now.getTime() + lockMs),
          expiresAt: new Date(now.getTime() + TTL_MS),
        },
        update: {
          requestHash,
          responseStatus: null,
          responseBody: undefined,
          responseHeaders: undefined,
          lockedUntil: new Date(now.getTime() + lockMs),
          createdAt: now,
          expiresAt: new Date(now.getTime() + TTL_MS),
        },
      });
      return null;
    });
  }

  private complete(
    tenantId: string,
    key: string,
    path: string,
    status: number,
    body: unknown,
    headers: Record<string, string> | null,
  ) {
    return this.db.withTenant(tenantId, (tx) =>
      tx.idempotencyKey.update({
        where: { tenantId_key_path: { tenantId, key, path } },
        data: {
          responseStatus: status,
          responseBody: (body ?? null) as any,
          responseHeaders: headers ?? undefined,
          lockedUntil: null,
        },
      }),
    );
  }

  private release(tenantId: string, key: string, path: string) {
    return this.db
      .withTenant(tenantId, (tx) =>
        tx.idempotencyKey.deleteMany({ where: { tenantId, key, path } }),
      )
      .catch(() => undefined);
  }
}
