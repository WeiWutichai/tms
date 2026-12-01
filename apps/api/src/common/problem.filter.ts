import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Request, Response } from 'express';
import { InvalidTransitionError } from '@tms/domain';
import { PROBLEMS, ProblemCode, ProblemException, type FieldError } from './problem';
import { requestContext } from './request-context';

const STATUS_TO_CODE: Record<number, ProblemCode> = {
  400: 'bad_request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  405: 'method_not_allowed',
  409: 'conflict',
  412: 'precondition_failed',
  422: 'validation_failed',
  429: 'rate_limited',
};

/** SQLSTATE ที่ลองใหม่ได้: 40P01 deadlock_detected, 40001 serialization_failure */
const RETRYABLE_SQLSTATE = /\b(40P01|40001)\b|deadlock detected|could not serialize access/i;

/**
 * ST9-T13 R2 (L-02): สรุป error ของ Prisma สำหรับ log — ชื่อ + รหัส + ชื่อ field ที่ชน (ถ้ามี) + บรรทัด stack ที่เป็นโค้ดเรา (`src/` ตอน dev · `dist/` ตอนรันจาก build)
 * ไม่ใส่ข้อความ (Prisma ใส่ค่า argument / ค่าที่ชน unique ลงในข้อความ)
 */
export function prismaSummary(e: Error & { code?: unknown; meta?: unknown }): string {
  const target = (e.meta as { target?: unknown } | undefined)?.target;
  const frames = (e.stack ?? '')
    .split('\n')
    .slice(1)
    .filter((l) => (l.includes('/src/') || l.includes('/dist/')) && !l.includes('node_modules'))
    .slice(0, 5)
    .map((l) => l.trim());
  return [
    `${e.name}${typeof e.code === 'string' ? ` ${e.code}` : ''}${
      Array.isArray(target) ? ` target=${target.map(String).join(',')}` : ''
    } (message hidden)`,
    ...frames,
  ].join('\n    ');
}

/** ฐานข้อมูลรับงานไม่ทัน/ต่อไม่ได้ชั่วคราว → 503 `service_busy` + Retry-After (ไม่ใช่บั๊ก → ไม่ log เป็น ERROR) */
const DB_BUSY_CODES = new Set(['P2024', 'P2028', 'P2037', 'P1001', 'P1017']);

/** error ของฐานข้อมูลที่ส่งคำขอซ้ำแล้วน่าจะผ่าน (Prisma P2034 หรือ SQLSTATE 40P01/40001 จาก raw query/driver) */
export function isRetryableDbError(e: unknown): boolean {
  if (e instanceof Prisma.PrismaClientKnownRequestError) {
    if (e.code === 'P2034') return true;
    const meta = JSON.stringify(e.meta ?? {});
    return (
      RETRYABLE_SQLSTATE.test(meta) || (e.code === 'P2010' && RETRYABLE_SQLSTATE.test(e.message))
    );
  }
  if (e instanceof Prisma.PrismaClientUnknownRequestError)
    return RETRYABLE_SQLSTATE.test(e.message);
  const c = (e as { code?: unknown } | null)?.code;
  return c === '40P01' || c === '40001';
}

/** แปลงทุก error เป็น application/problem+json ที่มี code + requestId (ST0-T06) */
@Catch()
export class ProblemFilter implements ExceptionFilter {
  private readonly logger = new Logger('ProblemFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const res = http.getResponse<Response>();
    const req = http.getRequest<Request>();
    const ctx = requestContext.get();
    const locale = ctx?.locale ?? 'th';

    let code: ProblemCode = 'internal_error';
    let detail: string | undefined;
    let errors: FieldError[] | undefined;
    let extra: Record<string, unknown> | undefined;

    if (exception instanceof ProblemException) {
      code = exception.code;
      detail = exception.detail;
      errors = exception.errors;
      extra = exception.extra;
    } else if (exception instanceof InvalidTransitionError) {
      code = 'invalid_state_transition';
      detail = `${exception.entity}: '${exception.event}' from '${String(exception.from).toLowerCase()}'`;
    } else if (isRetryableDbError(exception)) {
      // deadlock / serialization failure — ไม่ใช่บั๊กของคำขอ ให้ client ส่งซ้ำ (review ST2-T09)
      code = 'concurrent_update';
      extra = { retryAfter: 1, retryable: true };
      this.logger.warn(`retryable db error: ${(exception as Error).message?.slice(0, 200)}`);
    } else if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      if (exception.code === 'P2002') code = 'duplicate';
      else if (exception.code === 'P2025') code = 'not_found';
      // connection pool เต็ม / transaction รอนานเกิน / PostgreSQL connection เต็ม (P2037 too many clients) /
      // ต่อฐานไม่ได้ (P1001) / ฐานปิด connection (P1017) = ระบบรับงานไม่ทัน (ไม่ใช่ผู้เรียกยิงถี่) → 503 + Retry-After
      else if (DB_BUSY_CODES.has(exception.code)) {
        code = 'service_busy';
        extra = { retryAfter: 2, retryable: true };
        this.logger.warn(`db busy: ${exception.code}`);
      } else this.logger.error(prismaSummary(exception));
    } else if (
      exception instanceof Prisma.PrismaClientInitializationError &&
      DB_BUSY_CODES.has(exception.errorCode ?? '')
    ) {
      code = 'service_busy';
      extra = { retryAfter: 2, retryable: true };
      this.logger.warn(`db busy: ${exception.errorCode}`);
    } else if (exception instanceof HttpException) {
      code = STATUS_TO_CODE[exception.getStatus()] ?? 'internal_error';
      if (exception.getStatus() === HttpStatus.NOT_FOUND) detail = undefined;
    } else if (
      typeof (exception as { type?: unknown })?.type === 'string' &&
      String((exception as { type: string }).type).startsWith('entity.')
    ) {
      // error จากตัวอ่าน body (body-parser): ใหญ่เกิน / JSON เสีย
      const t = (exception as { type: string }).type;
      code = t === 'entity.too.large' ? 'payload_too_large' : 'bad_request';
    } else if (
      (exception as { expose?: unknown })?.expose === true &&
      typeof (exception as { status?: unknown }).status === 'number'
    ) {
      // error อื่นของตัวอ่าน body (เช่น encoding ไม่รองรับ 415) → ส่งเป็น bad_request แทน 500
      code = 'bad_request';
    } else if (exception instanceof Prisma.PrismaClientValidationError) {
      // ST9-T13 R2 (L-02): ข้อความของ Prisma ใส่ค่า argument ทั้งก้อน (อาจมี hash / ค่าเข้ารหัส / ข้อมูลส่วนบุคคล) → log เฉพาะชื่อ + ตำแหน่งในโค้ด
      this.logger.error(prismaSummary(exception));
    } else {
      this.logger.error(exception instanceof Error ? exception.stack : String(exception));
    }

    const def = PROBLEMS[code];
    // ข้อความหัวเฉพาะ master (เช่น in_use ของรถร่วม "ใช้ ระงับชั่วคราว แทน") — extra.title = {th, en}
    const { title: titleOverride, ...extraRest } = (extra ?? {}) as {
      title?: { th: string; en: string };
    } & Record<string, unknown>;
    const body = {
      type: `https://docs.tms.example/problems/${code}`,
      title: titleOverride?.[locale as 'th' | 'en'] ?? def[locale],
      status: def.status,
      code,
      ...(detail ? { detail } : {}),
      // P1-ST4-T03 review: ไม่สะท้อน token ใน query (`?preview=` ของหน้าราคา) กลับใน problem
      instance: req.originalUrl.replace(/([?&]preview=)[^&]*/g, '$1…'),
      requestId: ctx?.requestId,
      ...(errors?.length ? { errors } : {}),
      ...extraRest,
    };
    if (typeof extra?.retryAfter === 'number')
      res.setHeader('Retry-After', String(extra.retryAfter));
    res.status(def.status).type('application/problem+json').send(JSON.stringify(body));
  }
}
