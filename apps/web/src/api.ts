import { createTmsClient, type Problem } from '@tms/contracts';
import { MutationCache, QueryClient } from '@tanstack/react-query';
import {
  dropAccessToken,
  getRequestToken,
  onTenantChange,
  requireServiceRenewal,
  requireTwoFactorEnrolment,
} from './auth/session';
import { getApiMode, isSandboxPath } from './features/api-keys/mode';

/**
 * client เดียวที่ UI ใช้ — generate จาก OpenAPI ของ /v1 (API-first, ST0-T09)
 * token มาจาก session (login → Auth Code + PKCE — ST1-T01/T04)
 */
/** หน้าลิงก์สาธารณะ (/link/*, /t/*) — ไม่ใช้ session ของผู้ใช้ */
const onPublicLinkPage = () =>
  typeof location !== 'undefined' &&
  (location.pathname.startsWith('/link/') || location.pathname.startsWith('/t/'));

/**
 * review 12 ธ.ค. C-2: ต่ออายุ session ไม่ได้ชั่วคราว (เน็ตหลุด / API ล่ม) → คำขอนั้นล้มเป็น ApiError `internal_error` (503)
 * ให้ทุกหน้าแสดงผ่านทางข้อความเดิม ("ระบบขัดข้อง" — `problem.internal_error`) ไม่ต้องมีหน้าจอ/ข้อความใหม่ · ไม่ออกจากระบบ
 */
async function sessionToken(): Promise<string | null> {
  try {
    return await getRequestToken();
  } catch (e) {
    // เทียบด้วยข้อความ (SessionUnavailableError ของ auth/session) — ไม่ผูกกับ class ให้ test ที่ mock session ไม่ต้องรู้จัก
    if (e instanceof Error && e.message === 'session_unavailable')
      throw new ApiError({ code: 'internal_error', status: 503, title: '', type: '' } as Problem);
    throw e;
  }
}

export const api = createTmsClient({
  baseUrl: '',
  // หน้าลิงก์สาธารณะ (/link/*) ไม่ใช้ session ของผู้ใช้ — ไม่ต่ออายุ token (QA ST4-T08 L5)
  getToken: () => (onPublicLinkPage() ? null : sessionToken()),
  locale: () => (document.documentElement.lang === 'en' ? 'en' : 'th'),
});

// ST7-T09: หน้า นักพัฒนา / Open API ในโหมด Sandbox → ส่ง `X-Tms-Mode: test` เฉพาะ path ของหน้านั้น
// (คำขอที่ระบุ header เองแล้ว เช่น สร้าง key ของอีกโหมด ไม่ถูกทับ)
api.use({
  onRequest({ request }) {
    if (getApiMode() !== 'test' || request.headers.has('X-Tms-Mode')) return request;
    let path = '';
    try {
      path = new URL(request.url, 'http://x').pathname;
    } catch {
      return request;
    }
    if (isSandboxPath(path)) request.headers.set('X-Tms-Mode', 'test');
    return request;
  },
});

export class ApiError extends Error {
  constructor(readonly problem: Problem) {
    super(problem.code);
  }
}

/** แปลงผลจาก openapi-fetch → data หรือโยน ApiError (problem+json) */
export async function unwrap<T>(
  p: Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<T> {
  const r = await p;
  if (r.error !== undefined || !r.response.ok) {
    const problem = (r.error ?? {
      code: 'internal_error',
      status: r.response.status,
      title: '',
      type: '',
    }) as Problem;
    // 401 = session หมด/ถูกเพิกถอน → ทิ้ง token · ยกเว้นรหัส 2FA ผิด (`invalid_otp` เช่น step-up) — ผู้ใช้ยังเข้าระบบอยู่
    // ให้กรอกใหม่ ไม่เด้งออกจากระบบ (ST9-T12 QA Q1)
    if (r.response.status === 401 && problem.code !== 'invalid_otp') dropAccessToken();
    // D-78: ต้องตั้ง 2FA ก่อนใช้งาน → ออกจากระบบแล้วพาไปหน้าเข้าสู่ระบบ (login ใหม่ = ขั้นตั้ง 2FA)
    if (r.response.status === 403 && problem.code === 'two_factor_enrolment_required')
      void requireTwoFactorEnrolment();
    // P1-ST3-T09: บริษัทเลยวันใช้งานได้ถึง → ออกจากระบบ + หน้าเข้าสู่ระบบบอกให้ติดต่อ Innovera
    // review ข้อ 3: หน้าลิงก์สาธารณะไม่ออกจากระบบ (ไม่ใช่ session ของผู้ใช้ในแอป)
    if (
      r.response.status === 403 &&
      problem.code === 'tenant_service_expired' &&
      !onPublicLinkPage()
    )
      void requireServiceRenewal();
    throw new ApiError(problem);
  }
  return r.data as T;
}

/**
 * คำขอเขียนที่ส่ง Idempotency-Key (review ST2-T17): ถ้า server ตอบ 409 `idempotency_in_progress`
 * (คำขอเดิมด้วย key เดียวกันยังทำไม่เสร็จ — เช่นกดซ้ำ/เน็ตช้า) → รอแล้วส่งซ้ำด้วย key เดิม จนได้ผลของคำขอแรก
 * ผู้เรียกต้องไม่เปลี่ยน key ระหว่างนี้ (ส่งซ้ำ = ได้ผลเดิม ไม่สร้างซ้ำ)
 */
export async function idempotent<T>(
  call: () => Promise<{ data?: T; error?: unknown; response: Response }>,
  waitMs = [300, 600, 1000, 1500, 2000, 3000, 4000, 5000],
): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await unwrap(call());
    } catch (e) {
      const ms = waitMs[i];
      if (
        !(e instanceof ApiError) ||
        e.problem.code !== 'idempotency_in_progress' ||
        ms === undefined
      )
        throw e;
      await new Promise((r) => setTimeout(r, ms));
    }
  }
}

export const queryClient: QueryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, staleTime: 30_000, refetchOnWindowFocus: false } },
  // D-81 · D68-89 badge งานค้างบน sidebar: การเปลี่ยนข้อมูลใด ๆ สำเร็จ (ตัดสินธง / อนุมัติ settlement / rate card / ใบแจ้งหนี้ ฯลฯ)
  // → ดึงตัวนับใหม่ทันที (ไม่รอรอบ 60 วินาที) — คำขอเดียว `GET /v1/me/badges` ต่อการเปลี่ยน
  mutationCache: new MutationCache({
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['nav-badges'] }),
  }),
});

// P1-ST2-T07 (review B2/S1): token เปลี่ยนบริษัท (สลับในแท็บนี้ แท็บอื่น หรือผ่านหน้าเข้าสู่ระบบ/2FA) → ทิ้งข้อมูลบริษัทเดิมทั้งหมด
// (reset = ลบข้อมูลทุก query + ดึงใหม่เฉพาะที่แสดงอยู่) — ผู้ฟังถาวร ทำงานแม้ไม่อยู่ในหน้าแอป
// ยกเลิกคำขอที่ค้างของบริษัทเดิมก่อน (ผลมาถึงทีหลังจะไม่ถูกเขียนกลับลง cache — review M4)
onTenantChange(() => {
  void queryClient.cancelQueries().then(() => queryClient.resetQueries());
});
