import { useQuery } from '@tanstack/react-query';
import { Icon, Toast } from '@tms/ui';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, unwrap } from '../api';
import { isImpersonating, switchTenant } from '../auth/session';
import { useI18n } from '../i18n';
import { signupHandoff } from '../public/signup/signupApi';
import { TENANT_BADGE } from './tenantBadge';

export interface Membership {
  id: string;
  name: string;
  branchLabel: string | null;
  status: string;
  planCode: string;
  planName: string;
  current: boolean;
}

export function useMemberships(enabled = true) {
  return useQuery({
    queryKey: ['me', 'tenants'],
    queryFn: () => unwrap(api.GET('/v1/me/tenants')).then((r) => r.data as Membership[]),
    enabled,
    staleTime: 60_000,
  });
}

/**
 * เมนูบริษัทหัว sidebar (P1-ST2-T07) — markup/ค่าจาก TMS v4 `vCo()` + `COS`: ปุ่มชื่อบริษัท + "TMS · {สาขา}" + chevrons-up-down
 * → กล่อง 264px "บริษัทที่คุณเป็นสมาชิก" (ชื่อ, "{สาขา} · {แพ็กเกจ}", ป้ายสถานะ) + เส้นคั่น + "สร้างบริษัทใหม่"
 * เลือกบริษัทอื่น = token ใหม่ของบริษัทนั้น (spec/01 PLT-030) แล้ว toast "สลับไปใช้งาน …" · ข้อมูลบริษัทเดิมถูกล้างโดย AppShell (onTenantChange)
 */
export function CompanyMenu({ tenantName }: { tenantName: string }) {
  const { t } = useI18n();
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ m: string; err?: boolean } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const list = useMemberships();
  const cur = list.data?.find((x) => x.current);

  // ต้นแบบ close(): คลิกนอกเมนู / Esc ปิด
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', down);
      document.removeEventListener('keydown', key);
    };
  }, [open]);

  async function pick(x: Membership) {
    if (busy) return;
    if (x.current) return setOpen(false);
    setBusy(true);
    try {
      const r = await switchTenant(x.id);
      setOpen(false);
      if (r.ok) return setToast({ m: t('shell.coSwitched', { name: x.name }) });
      // บริษัทปลายทางบังคับ 2FA → ขั้น 2FA ของหน้าเข้าสู่ระบบ (แบบเดียวกับหลังสมัคร)
      if ('mfa' in r) {
        signupHandoff.set({
          signIn: {
            kind: 'mfa',
            mfaToken: r.mfa.mfaToken,
            purpose: r.enroll ? 'enroll' : 'verify',
          },
          verifier: r.mfa.verifier,
          at: Date.now(),
        });
        return nav('/login?from=switch');
      }
      // รหัสผ่านของบริษัทปลายทางต่างกัน / ต้องตั้ง 2FA ก่อน → เข้าสู่ระบบด้วยรหัสผ่าน (เลือกบริษัทในหน้าเลือกบริษัท)
      if (r.code === 'switch_password_required' || r.code === 'switch_login_required')
        return nav(`/login?from=switch&reason=${r.code}`);
      // P1-ST3-T09 review ข้อ 10: บริษัทปลายทางหมดวันใช้งานได้ถึง → บอกเหตุ (ติดต่อ Innovera)
      if (r.code === 'tenant_service_expired')
        return setToast({ m: t('problem.tenant_service_expired'), err: true });
      setToast({ m: t('shell.coSwitchFailed'), err: true });
    } finally {
      setBusy(false);
    }
  }

  /** ต้นแบบ: ลิงก์ไปหน้าสมัคร (แท็บใหม่) — บัญชีเดิมข้ามขั้น 1 (token ทำต่อส่งใน fragment) */
  async function createCompany() {
    if (busy) return;
    setBusy(true);
    // เปิดแท็บก่อน await (ตัวกัน popup ยอมเฉพาะในจังหวะคลิก)
    const w = window.open('', '_blank');
    if (w) w.opener = null; // noopener — แท็บหน้าสมัครอ้างกลับมาที่แอปไม่ได้
    try {
      const r = await api.POST('/v1/me/tenants/signup');
      if (!r.data) throw new Error('signup');
      const url = `/signup#resume=${r.data.token}`;
      setOpen(false);
      if (w) w.location.href = url;
      else window.location.assign(url);
    } catch {
      w?.close();
      setToast({ m: t('shell.coNewFailed'), err: true });
    } finally {
      setBusy(false);
    }
  }

  const name = cur?.name ?? tenantName;
  const sub = cur?.branchLabel ? t('shell.coSub', { branch: cur.branchLabel }) : t('shell.hq');
  const others = !isImpersonating();

  return (
    <div ref={box} style={{ position: 'relative', minWidth: 0, flex: 1 }}>
      <button
        type="button"
        title={t('shell.switchCompany')}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((o) => !o);
        }}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 4,
          width: '100%',
          border: 0,
          background: 'transparent',
          padding: 0,
          cursor: 'pointer',
          textAlign: 'left',
          minWidth: 0,
        }}
      >
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            lineHeight: 1.3,
            minWidth: 0,
            flex: 1,
          }}
        >
          <span
            style={{
              fontWeight: 600,
              color: '#13213F',
              fontSize: 15,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {name}
          </span>
          <span style={{ fontSize: 12, color: '#3B424C', whiteSpace: 'nowrap' }}>{sub}</span>
        </div>
        <Icon n="chevrons-up-down" s={14} style={{ color: '#59606B', flexShrink: 0 }} />
      </button>
      {open && (
        <div
          role="menu"
          style={{
            position: 'absolute',
            top: 'calc(100% + 10px)',
            left: -48,
            zIndex: 60,
            width: 264,
            background: '#FFFFFF',
            border: '1px solid #CDD1C8',
            borderRadius: 12,
            boxShadow: '0 8px 24px rgba(16,20,24,.12)',
            padding: 6,
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
            boxSizing: 'border-box',
          }}
        >
          <span style={{ padding: '6px 8px', fontSize: 12.5, fontWeight: 500, color: '#59606B' }}>
            {t('shell.coMember')}
          </span>
          {(list.data ?? []).map((x) => {
            const b = TENANT_BADGE[x.status];
            return (
              <button
                key={x.id}
                type="button"
                role="menuitem"
                className="tms-co-item"
                aria-current={x.current || undefined}
                disabled={busy}
                onClick={(e) => {
                  e.stopPropagation();
                  void pick(x);
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: 8,
                  border: 0,
                  borderRadius: 8,
                  background: x.current ? '#E9F0FA' : 'transparent',
                  cursor: 'pointer',
                  textAlign: 'left',
                  color: '#101418',
                  font: 'inherit',
                }}
              >
                <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                  <span
                    style={{
                      fontWeight: 500,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {x.name}
                  </span>
                  <span style={{ fontSize: 12.5, color: '#59606B' }}>
                    {x.branchLabel ? `${x.branchLabel} · ${x.planName}` : x.planName}
                  </span>
                </div>
                {b && (
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      height: 24,
                      padding: '0 8px',
                      borderRadius: 999,
                      background: b.bg,
                      color: b.c,
                      fontSize: 12,
                      fontWeight: 600,
                      whiteSpace: 'nowrap',
                      flexShrink: 0,
                    }}
                  >
                    <Icon n={b.i} s={12} />
                    {t(b.k)}
                  </span>
                )}
              </button>
            );
          })}
          {others && (
            <>
              <div style={{ height: 1, background: '#E4E6E0', margin: '4px 2px' }} />
              <a
                href="/signup"
                target="_blank"
                rel="noreferrer"
                onClick={(e) => {
                  e.preventDefault();
                  void createCompany();
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: 8,
                  borderRadius: 8,
                  fontWeight: 500,
                  textDecoration: 'none',
                }}
              >
                <Icon n="plus" s={16} />
                {t('shell.coNew')}
              </a>
            </>
          )}
        </div>
      )}
      <Toast
        message={toast?.m ?? null}
        tone={toast?.err ? 'err' : 'ok'}
        onClose={() => setToast(null)}
        closeLabel={t('notify.close')}
      />
    </div>
  );
}
