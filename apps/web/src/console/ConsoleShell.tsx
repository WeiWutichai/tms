import { useQuery } from '@tanstack/react-query';
import { Icon } from '@tms/ui';
import { useEffect, useState, type ReactNode } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { queryClient } from '../api';
import { useI18n, type Lang } from '../i18n';
import type { MessageKey } from '../i18n/th';
import {
  consoleApi,
  consoleLogout,
  cunwrap,
  useSignupQueue,
  useStaff,
  type StaffRole,
} from './session';
import './console.css';

/**
 * เมนูตามต้นแบบ (NAV ใน TMS Platform Console) — เฟสนี้ใช้ได้ "ลูกค้า" (ST1-T24), "แพ็กเกจ" (P1-ST4-T03), "Add-on และคูปอง" (P1-ST4-T04), "การใช้งาน API" (P1-ST4-T05), "Connector ระบบบัญชี" (ST7-T20), "ทีมงาน" + "Audit log" (P1-ST4-T06), "การเงิน" (P1-ST3-T01 + T02)
 * ต้นแบบไม่มีเมนู Connectors (docs/02 §5 มี) [DECISION spec/12 §3]: วางต่อจาก "การใช้งาน API และ AI" ไอคอน plug
 */
const NAV: ({ k: string; i: string; path?: string } | 'sep')[] = [
  // P1-ST4-T01 ภาพรวม (KPI + MRR 6 เดือน + ต้องจัดการวันนี้)
  { k: 'ov', i: 'layout-dashboard', path: '/console/overview' },
  { k: 'ten', i: 'building-2', path: '/console/tenants' },
  // P1-ST2-T06 คิวอนุมัติการสมัคร — ตัวเลขสีรอ (n[4] ของต้นแบบ) = รายการที่รอ
  { k: 'q', i: 'user-check', path: '/console/queue' },
  'sep',
  // P1-ST4-T03 แพ็กเกจ (feature matrix + เวอร์ชันราคา)
  { k: 'pkg', i: 'package', path: '/console/packages' },
  // P1-ST4-T04 Add-on และคูปอง
  { k: 'add', i: 'ticket-percent', path: '/console/add-ons' },
  { k: 'fin', i: 'wallet', path: '/console/finance' },
  // P1-ST4-T05 ต้นแบบ "การใช้งาน API และ AI" — ส่วน AI/MCP ไม่ทำ (D-48) จึงตัด "และ AI" ออกจากชื่อ [DECISION spec/12 §3]
  { k: 'use', i: 'activity', path: '/console/api-usage' },
  { k: 'conn', i: 'plug', path: '/console/connectors' },
  'sep',
  { k: 'team', i: 'users', path: '/console/team' },
  { k: 'aud', i: 'scroll-text', path: '/console/audit' },
  // P1-ST1-T04 ต้นแบบไม่มีเมนูนี้ — วางท้ายกลุ่มทีมงาน/audit ไอคอน settings (D-83) [DECISION — lead 27 พ.ย. 2569, ย้อนได้]
  { k: 'set', i: 'settings', path: '/console/settings' },
];

export const ROLE_LABEL: Record<StaffRole, MessageKey> = {
  SUPER_ADMIN: 'con.role.SUPER_ADMIN',
  SUPPORT: 'con.role.SUPPORT',
  BILLING: 'con.role.BILLING',
};

/** ตัวย่อ 2 ตัวจากชื่อ-นามสกุล (ต้นแบบ: "กิตติ วัฒนา" → "กว") */
function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => [...w][0] ?? '')
    .join('')
    .toUpperCase();
}

/** `trialEnds` (P1-ST4-T01) = เฉพาะ trial ที่หมดภายใน 7 วัน / พรุ่งนี้ — ชุดเดียวกับ KPI ภาพรวม */
export function useTenantList(q: string, trialEnds?: '7d' | 'tomorrow') {
  return useQuery({
    queryKey: ['console', 'tenants', q, trialEnds ?? ''],
    queryFn: () =>
      cunwrap(
        consoleApi.GET('/v1/platform/tenants', {
          params: { query: { limit: 200, q: q || undefined, trialEnds } },
        }),
      ),
  });
}

/** โครงหน้า Console: แถบบน navy #13213F + sidebar 248px (ต้นแบบ TMS Platform Console) */
export function ConsoleShell({ children }: { children: ReactNode }) {
  const { t, lang, setLang } = useI18n();
  const nav = useNavigate();
  const loc = useLocation();
  const [params] = useSearchParams();
  const staff = useStaff();
  const all = useTenantList('');
  const queue = useSignupQueue();
  const [q, setQ] = useState(params.get('q') ?? '');

  // ช่องค้นหาบนแถบบน → กรองตารางลูกค้า (?q=) หน่วง 250 ms
  useEffect(() => {
    const cur = new URLSearchParams(loc.search).get('q') ?? '';
    if (q.trim() === cur) return;
    const id = setTimeout(() => {
      // อยู่หน้าลูกค้าแล้ว = คงตัวกรองอื่น (?status= / ?trialEnds= — P1-ST4-T01) · มาจากหน้าอื่น = เริ่มใหม่
      const on = loc.pathname === '/console/tenants';
      const p = new URLSearchParams(on ? loc.search : '');
      if (q.trim()) p.set('q', q.trim());
      else p.delete('q');
      const qs = p.toString();
      nav(`/console/tenants${qs ? `?${qs}` : ''}`, { replace: on });
    }, 250);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const langs: [Lang, string][] = [
    ['th', 'TH'],
    ['en', 'EN'],
    ['zh', '中文'],
  ];
  const name = staff.data?.name ?? '…';
  const onTenants = loc.pathname.startsWith('/console/tenants');
  const onConn = loc.pathname.startsWith('/console/connectors');
  const onTeam = loc.pathname.startsWith('/console/team');
  const onAud = loc.pathname.startsWith('/console/audit');
  const onSet = loc.pathname.startsWith('/console/settings');
  const onPkg = loc.pathname.startsWith('/console/packages');
  const onFin = loc.pathname.startsWith('/console/finance');
  const onUse = loc.pathname.startsWith('/console/api-usage');
  const onQueue = loc.pathname.startsWith('/console/queue');
  const onOv = loc.pathname.startsWith('/console/overview');

  return (
    <div className="con">
      <header className="con-hd">
        <span className="con-hd__mark">
          <Icon n="truck" s={18} strokeWidth={1.8} />
        </span>
        <span className="con-hd__brand">TMS</span>
        <span className="con-hd__pill">PLATFORM CONSOLE</span>
        <span className="con-hd__crumb">
          {onOv
            ? t('con.nav.ov')
            : onTenants
              ? t('con.nav.ten')
              : onQueue
                ? t('con.nav.q')
                : onUse
                  ? t('con.nav.use')
                  : onConn
                    ? t('con.nav.conn')
                    : onTeam
                      ? t('con.nav.team')
                      : onAud
                        ? t('con.nav.aud')
                        : onSet
                          ? t('con.nav.set')
                          : onPkg
                            ? t('con.nav.pkg')
                            : onFin
                              ? t('con.nav.fin')
                              : ''}
        </span>
        <div style={{ flex: 1 }} />
        <label className="con-hd__search">
          <Icon n="search" s={16} strokeWidth={1.8} style={{ flexShrink: 0 }} />
          <input
            type="search"
            value={q}
            placeholder={t('con.search')}
            aria-label={t('con.search')}
            onChange={(e) => setQ(e.target.value)}
          />
        </label>
        <div className="con-hd__langs">
          {langs.map(([k, l]) => (
            <button
              key={k}
              type="button"
              aria-pressed={lang === k}
              className="con-hd__lang"
              onClick={() => setLang(k)}
            >
              {l}
            </button>
          ))}
        </div>
        <span className="con-hd__ava" title={name}>
          {initials(name)}
        </span>
      </header>
      <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
        <aside className="con-side">
          <nav className="con-nav" aria-label={t('con.navLabel')}>
            {NAV.map((n, i) => {
              if (n === 'sep') return <div key={`s${i}`} className="con-nav__sep" />;
              const on = !!n.path && loc.pathname.startsWith(n.path);
              const count =
                n.k === 'ten'
                  ? all.data?.length
                  : n.k === 'q'
                    ? queue.data?.data.filter((x) => x.status === 'pending').length
                    : undefined;
              return (
                <button
                  key={n.k}
                  type="button"
                  className="con-nav__item"
                  aria-current={on ? 'page' : undefined}
                  disabled={!n.path}
                  title={n.path ? undefined : t('con.nav.soon')}
                  onClick={() => n.path && nav(n.path)}
                >
                  <span className="con-nav__ico">
                    <Icon n={n.i} s={16} strokeWidth={1.8} />
                  </span>
                  <span className="con-nav__l">{t(`con.nav.${n.k}` as MessageKey)}</span>
                  {count ? (
                    <span className={`con-nav__badge${n.k === 'q' ? ' con-nav__badge--warn' : ''}`}>
                      {count}
                    </span>
                  ) : null}
                </button>
              );
            })}
            <div className="con-me">
              <span className="con-me__ava">{initials(name)}</span>
              <div className="con-me__txt">
                <span style={{ fontWeight: 600 }}>{name}</span>
                <span style={{ fontSize: 12.5, color: '#3B424C' }}>
                  {staff.data ? t(ROLE_LABEL[staff.data.role]) : ''}
                </span>
              </div>
              <button
                type="button"
                className="con-me__out"
                title={t('con.logout')}
                aria-label={t('con.logout')}
                onClick={() => {
                  void consoleLogout().then(() => {
                    queryClient.removeQueries({ queryKey: ['console'] });
                    nav('/console/login', { replace: true });
                  });
                }}
              >
                <Icon n="log-out" s={16} strokeWidth={1.8} />
              </button>
            </div>
          </nav>
        </aside>
        <main className="con-main">{children}</main>
      </div>
    </div>
  );
}
