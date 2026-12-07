import { ApiProblemError, NetworkError, UpgradeRequiredError } from '../api/errors';
import type { T } from '../i18n';

export type LoginErr = { title: string; desc?: string } | null;

/** error ของ M1 → ข้อความ (problem.* ของเว็บ / err.* ของแอป) */
export function loginError(e: unknown, t: T, o: { firstLogin?: boolean } = {}): LoginErr {
  if (e instanceof UpgradeRequiredError) return null; // dialog บังคับอัปเดตแสดงแทน
  // "ครั้งแรก" (spec/04 §8) เฉพาะเครื่องที่ยังไม่เคยเข้าสู่ระบบ — เคยแล้วใช้ข้อความทั่วไป
  if (e instanceof NetworkError)
    return { title: t(o.firstLogin === false ? 'login.offlineAgain' : 'login.offline') };
  if (e instanceof ApiProblemError && e.code === 'otp_resend_too_soon' && e.retryAfterSec)
    return { title: t('login.resendIn', { s: e.retryAfterSec }) };
  if (e instanceof ApiProblemError) {
    const left = e.problem.attemptsLeft;
    let desc: string | undefined;
    if (e.code === 'otp_invalid' && typeof left === 'number')
      desc = t('login.attemptsLeft', { n: left });
    else if (e.retryAfterSec && e.code !== 'otp_resend_too_soon')
      desc =
        e.retryAfterSec >= 60
          ? t('login.retryInMin', { n: Math.ceil(e.retryAfterSec / 60) })
          : t('login.retryInSec', { n: e.retryAfterSec });
    return { title: t(e.messageKey), ...(desc ? { desc } : {}) };
  }
  return { title: t('apiErr.generic') };
}
