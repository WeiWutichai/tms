import { __catalogs, type MessageKey } from '../i18n';
import type { Problem } from './types';

/**
 * error ของชั้น API — UI แสดงข้อความจาก `messageKey` (src/i18n/th.ts) ไม่ใช่จาก `title` ของ server
 * (กติกาเดียวกับเว็บ: problem+json → key `problem.<code>`)
 */

/** เรียกไม่ถึง server (ไม่มีสัญญาณ / DNS / timeout ของเครื่อง) — ลองใหม่ได้เสมอ */
export class NetworkError extends Error {
  override name = 'NetworkError';
  readonly messageKey: MessageKey = 'err.network';
  constructor(readonly cause?: unknown) {
    super('network request failed');
  }
}

/** server ตอบ 4xx/5xx — มี problem+json (หรือสร้างจาก status ถ้า body ไม่ใช่ problem) */
export class ApiProblemError extends Error {
  override name = 'ApiProblemError';
  readonly status: number;
  readonly code: string;
  readonly messageKey: MessageKey;
  /** วินาทีจาก header `Retry-After` หรือ `retryAfter` ใน body (429/503) */
  readonly retryAfterSec: number | null;
  constructor(
    readonly problem: Problem,
    retryAfterSec: number | null = null,
  ) {
    super(`${problem.status} ${problem.code}`);
    this.status = problem.status;
    this.code = problem.code;
    this.messageKey = problemMessageKey(problem);
    this.retryAfterSec =
      retryAfterSec ?? (typeof problem.retryAfter === 'number' ? problem.retryAfter : null);
  }
  /** 4xx ถาวร (DRV-065): ลองซ้ำไม่มีประโยชน์ — ยกเว้น 408 / 429 */
  get permanent(): boolean {
    return this.status >= 400 && this.status < 500 && this.status !== 408 && this.status !== 429;
  }
}

/** 426 upgrade_required (docs/01 §5.5 เวอร์ชันแอป) — แอปต้องไปจอบังคับอัปเดต */
export class UpgradeRequiredError extends ApiProblemError {
  override name = 'UpgradeRequiredError';
  get storeUrl(): string | null {
    const u = this.problem.storeUrl ?? this.problem.store_url;
    return typeof u === 'string' ? u : null;
  }
}

/** refresh ไม่ผ่าน (invalid_grant / driver_reauth_required) — S5 เซสชันหมดอายุ ต้อง OTP ใหม่ (คิวในเครื่องยังอยู่) */
export class SessionExpiredError extends ApiProblemError {
  override name = 'SessionExpiredError';
}

/** `problem.<code>` ถ้ามีใน catalog ไทย (th.ts หรือ problem.gen.ts จากเว็บ) · ไม่มี → ข้อความกลางตามช่วง status */
export function problemMessageKey(p: Pick<Problem, 'code' | 'status'>): MessageKey {
  const k = `problem.${p.code}`;
  if (k in __catalogs.th) return k as MessageKey;
  const local = `err.${p.code}`; // code ฝั่ง API ที่เว็บยังไม่มีข้อความ (th.ts ของแอป)
  if (local in __catalogs.th) return local as MessageKey;
  if (p.status >= 500) return 'err.server';
  return 'err.generic';
}

/** แปลง body + status เป็น Problem — body ที่ไม่ใช่ problem+json (เช่น HTML ของ proxy) ได้ code ตาม status */
export function toProblem(status: number, body: unknown): Problem {
  if (body && typeof body === 'object' && typeof (body as Problem).code === 'string') {
    return { ...(body as Problem), status };
  }
  const code =
    status === 426
      ? 'upgrade_required'
      : status === 401
        ? 'unauthorized'
        : status === 429
          ? 'rate_limited'
          : status >= 500
            ? 'server_error'
            : 'http_error';
  return { type: 'about:blank', title: `HTTP ${status}`, status, code };
}
