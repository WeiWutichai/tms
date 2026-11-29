import { Icon } from '@tms/ui';
import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  login,
  loginWithCode,
  peekLoginNotice,
  type MfaStep,
  type TenantChoice,
} from '../auth/session';
import { MfaEnroll, MfaVerify } from './TwoFactor';
import { useI18n } from '../i18n';
import type { MessageKey } from '../i18n/th';
import { PublicLayout } from './PublicLayout';
import { signupHandoff, signupToken } from './signup/signupApi';
import { TENANT_BADGE } from '../shell/tenantBadge';
import { helpConfig } from '../help/config';

/** ตัวย่อ 2 ตัวจากชื่อบริษัท (ตัดคำนำหน้านิติบุคคล + "จำกัด" และสระ/วรรณยุกต์) — แทน c.ini ที่ต้นแบบใส่มือ */
const PREFIX =
  /^(\u0E1A\u0E23\u0E34\u0E29\u0E31\u0E17|\u0E1A\u0E08\u0E01\.|\u0E2B\u0E08\u0E01\.|\u0E1A\u0E21\u0E08\.)\s*/;
const LIMITED = /\s*\u0E08\u0E33\u0E01\u0E31\u0E14.*$/;
const LETTER = /[\u0E01-\u0E2EA-Za-z0-9]/;
export function initials(name: string): string {
  const core = name.replace(PREFIX, '').replace(LIMITED, '');
  return [...core]
    .filter((ch) => LETTER.test(ch))
    .slice(0, 2)
    .join('')
    .toUpperCase();
}

/**
 * `?next=` หลัง login — รับเฉพาะ path ภายในแอป (ST9-T13 รอบสุดท้าย R2-L01): ต้องขึ้นต้น `/` ตัวเดียว และห้าม backslash
 * (เบราว์เซอร์แปลง `/\evil.com` เป็น `//evil.com` — react-router <7.18 GHSA-wrjc-x8rr-h8h6) และอักขระควบคุม/ช่องว่าง
 */
export function safeNextPath(n: string | null): string {
  if (!n || !n.startsWith('/') || n.startsWith('//')) return '/';
  if (/[\\\u0000-\u0020\u007f]/.test(n)) return '/';
  return n;
}

/** หน้าเข้าสู่ระบบ (au.login) + เลือกบริษัท (au.pick) — ST1-T01 */
export function LoginPage() {
  const { t } = useI18n();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  // D-78: ถูกพาออกเพราะต้องตั้ง 2FA ก่อนใช้งาน → บอกเหตุในช่องข้อความเดิมของหน้า
  const [err, setErr] = useState(() => {
    const notice = peekLoginNotice();
    // P1-ST3-T09 ถูกพาออกเพราะบริษัทเลยวันใช้งานได้ถึง
    if (notice === 'tenant_service_expired') return t('problem.tenant_service_expired');
    if (notice) return t('login.enrolRequired');
    // P1-ST2-T07 สลับบริษัทที่ต้องเข้าสู่ระบบด้วยรหัสผ่าน (รหัสต่างกัน / ต้องตั้ง 2FA)
    const reason = params.get('reason');
    return params.get('from') === 'switch' &&
      (reason === 'switch_password_required' || reason === 'switch_login_required')
      ? t(`problem.${reason}`)
      : '';
  });
  const [busy, setBusy] = useState(false);
  // P1-ST3-T09 ช่องทางติดต่อ Innovera (ค่าตั้ง help — X-04 · ไม่ตั้ง = ไม่แสดง)
  const contact = [
    helpConfig.supportEmail,
    helpConfig.supportLineOa && `LINE ${helpConfig.supportLineOa}`,
  ]
    .filter(Boolean)
    .join(' · ');
  const [tenants, setTenants] = useState<TenantChoice[] | null>(null);
  const [mfa, setMfa] = useState<{ step: MfaStep; enroll: boolean } | null>(null);

  // P1-ST2-T07 (review B2): มาจากการสลับบริษัท → cache ของบริษัทเดิมถูกล้างโดยผู้ฟัง onTenantChange ใน api.ts ตอน token เปลี่ยน
  const next = () => nav(safeNextPath(params.get('next')), { replace: true });

  // P1-ST2-T05: ปุ่ม "เข้าใช้งาน TMS" หลังสมัครเสร็จ (`/login?from=signup`) — แลก code ทันที หรือทำ 2FA ต่อ (owner ต้องตั้ง 2FA)
  // P1-ST2-T07: สลับบริษัทที่บังคับ 2FA (`/login?from=switch`) — ขั้น 2FA ของบริษัทปลายทาง
  // code อายุ 60 วิ — หมด/ไม่มี = เข้าสู่ระบบด้วยอีเมล/รหัสผ่านตามปกติ
  useEffect(() => {
    if (params.get('from') !== 'signup' && params.get('from') !== 'switch') return;
    const h = signupHandoff.take();
    if (!h) return;
    if (h.signIn.kind === 'mfa') {
      setMfa({
        step: { mfaToken: h.signIn.mfaToken, verifier: h.verifier },
        enroll: h.signIn.purpose === 'enroll',
      });
      return;
    }
    if (Date.now() - h.at > 55_000) return;
    setBusy(true);
    void loginWithCode(h.signIn.code, h.verifier)
      .then((r) => (r.ok ? next() : setErr(t('login.signupHandoffFailed'))))
      .catch(() => setErr(t('login.signupHandoffFailed')))
      .finally(() => setBusy(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function attempt(tenantId?: string) {
    setBusy(true);
    try {
      const r = await login(email.trim(), pw, tenantId);
      if (r.ok) return next();
      if (r.mfa && (r.code === 'mfa_required' || r.code === 'mfa_enrollment_required')) {
        setTenants(null);
        setMfa({ step: r.mfa, enroll: r.code === 'mfa_enrollment_required' });
        return;
      }
      // P1-ST2-T03 (spec/01 §2 ข้อ 8): การสมัครค้าง → กลับไปขั้นที่ค้างที่หน้าสมัคร (chunk แยก — โหลดหน้าใหม่)
      if (r.code === 'signup_incomplete' && r.signupToken) {
        signupToken.set(r.signupToken);
        window.location.assign('/signup');
        return;
      }
      if (r.code === 'tenant_selection_required' && r.tenants?.length) {
        setTenants(r.tenants);
        return;
      }
      setTenants(null);
      setErr(t(`problem.${r.code}` as MessageKey));
    } catch {
      setErr(t('problem.internal_error'));
    } finally {
      setBusy(false);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!email || !pw) {
      setErr(t('login.required'));
      return;
    }
    void attempt();
  }

  if (mfa) {
    const back = (message?: string) => {
      setMfa(null);
      setPw('');
      setErr(message ?? '');
    };
    const done = (r: { ok: boolean }) => (r.ok ? next() : back());
    return (
      <PublicLayout>
        {mfa.enroll ? (
          <MfaEnroll step={mfa.step} onDone={done} onBack={back} />
        ) : (
          <MfaVerify step={mfa.step} onDone={done} onBack={back} />
        )}
      </PublicLayout>
    );
  }

  if (tenants)
    return (
      <PublicLayout>
        <div className="pub-head">
          <h1>{t('login.pickTitle')}</h1>
          <span>{t('login.pickSub', { email, n: tenants.length })}</span>
        </div>
        <div className="pub-cos">
          {tenants.map((c) => {
            const b = TENANT_BADGE[c.status];
            return (
              <button
                key={c.id}
                type="button"
                className="pub-co"
                disabled={busy}
                onClick={() => void attempt(c.id)}
              >
                <span className="pub-co__ini">{initials(c.name)}</span>
                <span className="pub-co__txt">
                  <span className="pub-co__n">{c.name}</span>
                </span>
                {b && (
                  <span className="pub-co__badge" style={{ background: b.bg, color: b.c }}>
                    <Icon n={b.i} s={12} />
                    {t(b.k)}
                  </span>
                )}
                <Icon n="chevron-right" s={16} style={{ color: '#59606B' }} />
              </button>
            );
          })}
        </div>
        <a
          href="/login"
          className="pub-link"
          onClick={(e) => {
            e.preventDefault();
            setTenants(null);
          }}
        >
          {t('login.back')}
        </a>
      </PublicLayout>
    );

  return (
    <PublicLayout>
      <form onSubmit={submit} style={{ display: 'contents' }} noValidate>
        <div className="pub-head">
          <h1>{t('login.title')}</h1>
        </div>
        <label className="pub-field">
          <span className="pub-field__l">{t('login.email')}</span>
          <input
            className="pub-input"
            type="email"
            autoComplete="username"
            value={email}
            placeholder={t('login.emailPh')}
            onChange={(e) => {
              setEmail(e.target.value);
              setErr('');
            }}
          />
        </label>
        <label className="pub-field">
          <span className="pub-field__l">
            {t('login.password')}
            <a href="/forgot">{t('login.forgot')}</a>
          </span>
          <input
            className="pub-input"
            type="password"
            autoComplete="current-password"
            value={pw}
            onChange={(e) => {
              setPw(e.target.value);
              setErr('');
            }}
          />
        </label>
        {err && (
          <span className="pub-err" role="alert">
            {err}
            {err === t('problem.tenant_service_expired') && contact ? ` · ${contact}` : ''}
          </span>
        )}
        <button type="submit" className="pub-btn" disabled={busy}>
          {t('login.submit')}
        </button>
      </form>
    </PublicLayout>
  );
}
