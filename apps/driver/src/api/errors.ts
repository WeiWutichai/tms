import { problemKey, type MessageKey } from '../i18n';
import { th } from '../i18n/th';
import type { Problem } from './types';

/**
 * error ของชั้น API — UI แสดงข้อความจาก `messageKey` (problem.gen.ts / src/i18n/th.ts) ไม่ใช่จาก `title` ของ server
 * (กติกาเดียวกับเว็บ: problem+json → key `problem.<code>`)
 */

/** เรียกไม่ถึง server (ไม่มีสัญญาณ / DNS / timeout ของเครื่อง) — ลองใหม่ได้เสมอ */
export class NetworkError extends Error {
  override name = 'NetworkError';
  readonly messageKey: MessageKey = 'apiErr.network';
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

/** session ในเครื่องไม่ใช่ของเจ้าของข้อมูลที่จะส่งแล้ว (เปลี่ยนคนขับ/บริษัท) — ไม่ส่ง */
export class SessionOwnerError extends Error {
  override name = 'SessionOwnerError';
}

/** refresh ไม่ผ่าน (invalid_grant / driver_reauth_required) — S5 เซสชันหมดอายุ ต้อง OTP ใหม่ (คิวในเครื่องยังอยู่) */
export class SessionExpiredError extends ApiProblemError {
  override name = 'SessionExpiredError';
}

/**
 * ต่ออายุ token ถูกปฏิเสธด้วย 4xx ที่**ไม่ได้บอกว่า session ตาย** (บริษัทใช้แอปไม่ได้ชั่วคราว 403 / proxy 400·403·404 / เวอร์ชัน API 400)
 * — session ยังอยู่ · ไม่ใช่ความผิดของรายการ/ไฟล์ที่กำลังส่ง: คิวต้องหยุดแบบ `blocked` แล้วลองใหม่ ไม่ใช่ทำรายการเป็น failed
 * (status เดิมของคำตอบ refresh อาจเป็น 400/413/422 ซึ่งคิวตีความเป็นปัญหาของรายการ — จึงต้องแยกชนิด)
 */
export class RefreshRefusedError extends ApiProblemError {
  override name = 'RefreshRefusedError';
}

/** `problem.<code>` ถ้ามีในเว็บ (problem.gen.ts) · `apiErr.<code>` ถ้าแอปมีเอง (th.ts) · ไม่มี → ข้อความกลางตามช่วง status */
export function problemMessageKey(p: Pick<Problem, 'code' | 'status'>): MessageKey {
  const k = problemKey(p.code);
  if (k) return k;
  const own = `apiErr.${p.code}`;
  if (own in th) return own as MessageKey;
  if (p.status >= 500) return 'apiErr.server';
  return 'apiErr.generic';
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
