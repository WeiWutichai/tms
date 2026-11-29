import type { components } from '@tms/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Icon } from '@tms/ui';
import { useEffect, useState, type ReactNode } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ApiError, queryClient } from '../api';
import { formatMoney, useI18n, type Lang } from '../i18n';
import { th, type MessageKey } from '../i18n/th';
import { useTenantList } from './ConsoleShell';
import { StepUpBox } from '../features/settings/OrgSections';
import { TenantInvoices } from './PlatformInvoices';
import { TenantUsage } from './TenantUsage';
import {
  ApiRateDialog,
  ApiTab,
  DiscountDialog,
  ifMatch,
  refreshTenant,
  LogTab,
  OverridesTab,
  ProfileDialog,
  SubscriptionTab,
  ServiceUntilDialog,
  TrialDialog,
} from './TenantDrawerTabs';
import {
  can,
  consoleApi,
  consoleStepUp,
  consoleStepUpHeaders,
  cunwrap,
  dropConsoleStepUp,
  useStaff,
} from './session';

type Tenant = components['schemas']['PlatformTenantDto'];
type TenantDetail = components['schemas']['PlatformTenantDetailDto'];
type Status = Tenant['status'];

/** ป้ายสถานะ 7 ค่า (P1-ST1-T03 · spec/01 PLT-010) — statuses + tone ของ design/prototype/plans.js */
export const TENANT_STATUS: Record<string, { k: MessageKey; c: string; bg: string; i: string }> = {
  pending_verification: {
    k: 'tenantStatus.pending_verification',
    c: '#59606B',
    bg: '#EEF0EC',
    i: 'hourglass',
  },
  trialing: { k: 'tenantStatus.trialing', c: '#2257C4', bg: '#E9F0FA', i: 'flask-conical' },
  active: { k: 'tenantStatus.active', c: '#17733F', bg: '#E7F3EC', i: 'circle-check' },
  past_due: { k: 'tenantStatus.past_due', c: '#8F5500', bg: '#FCF0DC', i: 'circle-alert' },
  read_only: { k: 'tenantStatus.read_only', c: '#8F5500', bg: '#FCF0DC', i: 'eye' },
  suspended: { k: 'tenantStatus.suspended', c: '#B3322A', bg: '#FBE9E7', i: 'ban' },
  cancelled: { k: 'tenantStatus.cancelled', c: '#59606B', bg: '#EEF0EC', i: 'circle-x' },
};
const STATUS = TENANT_STATUS as Record<Status, (typeof TENANT_STATUS)[string]>;
const STATUSES = Object.keys(STATUS) as Status[];
const PLANS = ['start', 'std', 'biz', 'ent'] as const;

function StatusBadge({ s }: { s: Status }) {
  const { t } = useI18n();
  const b = STATUS[s] ?? STATUS.cancelled;
  return (
    <span className="con-badge" style={{ background: b.bg, color: b.c }}>
      <Icon n={b.i} s={12} strokeWidth={1.8} />
      {t(b.k)}
    </span>
  );
}

const planName = (t: (k: MessageKey) => string, code: string) =>
  (PLANS as readonly string[]).includes(code) ? t(`con.plan.${code}` as MessageKey) : code;

/** "ต.ค. 2569" — เดือน/ปีแบบต้นแบบ (ปี พ.ศ. เมื่อภาษาไทย) */
function monthYear(iso: string, lang: Lang): string {
  const loc = lang === 'th' ? 'th-TH-u-ca-buddhist' : lang === 'zh' ? 'zh-CN' : 'en-GB';
  return new Intl.DateTimeFormat(loc, {
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Bangkok',
  }).format(new Date(iso));
}

/** "28 พ.ย. 2569" (+ เวลา) ตามเวลาไทย (ปี พ.ศ. เมื่อภาษาไทย) */
function dayMonthYear(iso: string, lang: Lang, time = false): string {
  const loc = lang === 'th' ? 'th-TH-u-ca-buddhist' : lang === 'zh' ? 'zh-CN' : 'en-GB';
  return new Intl.DateTimeFormat(loc, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    ...(time ? { hour: '2-digit', minute: '2-digit' } : {}),
    timeZone: 'Asia/Bangkok',
  }).format(new Date(iso));
}

/**
 * "28 ก.พ. 2570 (อีก 90 วัน · ยังไม่ลบข้อมูล)" (P1-ST3-T07) — นับแบบเดียวกับ API (`/v1/me` retentionDaysLeft):
 * เวลาจริง ปัดขึ้น · เลย dataPurgeAt แล้ว = "ครบแล้ว"
 */
export function purgeText(
  iso: string,
  lang: Lang,
  t: (k: MessageKey, v?: Record<string, string | number>) => string,
  now = Date.now(),
): string {
  const days = Math.max(0, Math.ceil((Date.parse(iso) - now) / 86_400_000));
  const date = dayMonthYear(iso, lang);
  return days > 0 ? t('con.kv.purgeV', { date, n: days }) : t('con.kv.purgeDue', { date });
}

/** ข้อความ error จาก problem+json (field error ที่รู้จัก → ข้อความของ field) */
/** ข้อความถึงผู้ใช้ที่หน้าจอสร้างเอง (แปลแล้ว) — ActionDialog แสดงตรง ๆ (P1-ST4-T03) */
export class UserFacingError extends Error {}

export function useProblemText() {
  const { t } = useI18n();
  return (e: unknown) => {
    if (e instanceof UserFacingError) return e.message;
    const p = e instanceof ApiError ? e.problem : undefined;
    // P1-ST4-T02 optimistic lock: 412 + ชื่อทีมงานที่เปลี่ยนล่าสุด
    const by = (p as { changedBy?: unknown } | undefined)?.changedBy;
    if (p?.code === 'precondition_failed' && typeof by === 'string')
      return t('con.err.changedBy', { n: by });
    // P1-ST3-T09 review ข้อ 4: บริษัทหมดวันใช้งานได้ถึง — ปลด/เปิดใช้งานไม่ได้ ต้องต่อวันใช้งานได้ถึง
    if (
      p?.code === 'invalid_state_transition' &&
      (p as { serviceExpired?: unknown }).serviceExpired === true
    )
      return t('con.err.svcExpired');
    const f = p?.errors?.[0]?.code;
    if (f && `field.${f}` in th) return t(`field.${f}` as MessageKey);
    const c = p?.code ?? 'internal_error';
    return t((`problem.${c}` in th ? `problem.${c}` : 'problem.internal_error') as MessageKey);
  };
}

/** หน้า "ลูกค้า" (pg === 'ten' ในต้นแบบ) + drawer รายละเอียดที่ /console/tenants/:id */
export function TenantsPage() {
  const { t, lang } = useI18n();
  const nav = useNavigate();
  const loc = useLocation();
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const staff = useStaff();
  const role = staff.data?.role;
  // P1-ST4-T01 ภาพรวม → คลิก KPI/สถานะ = เปิดตารางที่กรองแล้ว: แท็บสถานะอยู่ใน URL (?status=) · ?trialEnds=7d|tomorrow
  // = เฉพาะ trial ที่หมดในช่วงเดียวกับ KPI (ป้ายตัวกรองกดล้างได้)
  const st = params.get('status');
  const tab: 'all' | Status = st && Object.hasOwn(STATUS, st) ? (st as Status) : 'all';
  const te = params.get('trialEnds');
  const trialEnds = te === '7d' || te === 'tomorrow' ? te : undefined;
  const list = useTenantList(q, trialEnds);
  const setTab = (k: 'all' | Status) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        if (k === 'all') n.delete('status');
        else n.set('status', k);
        n.delete('trialEnds');
        return n;
      },
      { replace: true },
    );
  const clearTrialEnds = () =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        n.delete('trialEnds');
        return n;
      },
      { replace: true },
    );
  const [creating, setCreating] = useState(false);
  const [toast, setToast] = useState('');

  useEffect(() => {
    if (!toast) return;
    const h = setTimeout(() => setToast(''), 3400);
    return () => clearTimeout(h);
  }, [toast]);

  const rows = list.data ?? [];
  const shown = rows.filter((r) => tab === 'all' || r.status === tab);
  const tabs: ['all' | Status, string, number][] = [
    ['all', t('con.ten.all'), rows.length],
    ...STATUSES.map(
      (s) =>
        [s, t(STATUS[s].k), rows.filter((r) => r.status === s).length] as [Status, string, number],
    ),
  ];

  return (
    <>
      <div className="con-title">
        <div style={{ flex: 1, minWidth: 260 }}>
          <h1>{t('con.ten.title')}</h1>
          <p>{t('con.ten.sub')}</p>
        </div>
        {can.create(role) && (
          <button type="button" className="con-act" onClick={() => setCreating(true)}>
            <Icon n="plus" s={16} strokeWidth={1.8} />
            {t('con.ten.create')}
          </button>
        )}
      </div>
      <div className="con-tabs" role="tablist">
        {tabs.map(([k, l, n]) => (
          <button
            key={k}
            type="button"
            role="tab"
            className="con-tab"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
          >
            {l}
            {n ? <span className="con-tab__n">{n}</span> : null}
          </button>
        ))}
        {trialEnds && (
          <button
            type="button"
            className="con-filterchip"
            onClick={clearTrialEnds}
            aria-label={t('con.ten.trialEnds.clear')}
          >
            {t(`con.ten.trialEnds.${trialEnds}`)}
            <Icon n="x" s={14} strokeWidth={1.8} />
          </button>
        )}
      </div>
      <section className="con-card">
        <table className="con-tbl">
          <thead>
            <tr>
              <th>{t('con.ten.col.co')}</th>
              <th>{t('con.ten.col.plan')}</th>
              <th>{t('con.ten.col.status')}</th>
              <th>{t('con.ten.col.veh')}</th>
              {/* P1-ST3-T09 ต้นแบบ `ten` คอลัมน์ "วันต่ออายุ" = วันใช้งานได้ถึงที่มีผล */}
              <th>{t('con.ten.col.renew')}</th>
            </tr>
          </thead>
          <tbody>
            {list.isLoading
              ? Array.from({ length: 6 }, (_, i) => (
                  <tr key={i} aria-hidden="true">
                    {[180, 80, 70, 90, 80].map((w, j) => (
                      <td key={j}>
                        <span className="con-skel" style={{ width: w }} />
                      </td>
                    ))}
                  </tr>
                ))
              : shown.map((r) => (
                  <tr
                    key={r.id}
                    aria-selected={r.id === id}
                    onClick={() => nav(`/console/tenants/${r.id}${loc.search}`)}
                  >
                    <td>
                      <div className="con-cell">
                        <span style={{ fontWeight: 500, whiteSpace: 'nowrap' }}>{r.name}</span>
                        <span className="con-cell__sub">
                          {t('con.ten.since', { d: monthYear(r.createdAt, lang) })}
                        </span>
                      </div>
                    </td>
                    <td>{planName(t, r.planCode)}</td>
                    <td>
                      <StatusBadge s={r.status} />
                    </td>
                    <td style={{ color: '#3B424C', fontVariantNumeric: 'tabular-nums' }}>
                      {t('con.ten.vehOf', {
                        q: r.vehicleQuota ?? t('con.unlimited'),
                      })}
                    </td>
                    <td
                      data-testid="con-ten-renew"
                      style={{
                        color: r.serviceExpired ? '#B3322A' : '#3B424C',
                        whiteSpace: 'nowrap',
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {r.serviceUntil ? dayMonthYear(r.serviceUntil, lang) : '—'}
                    </td>
                  </tr>
                ))}
          </tbody>
        </table>
        {list.isError && <div className="con-empty">{t('con.loadFailed')}</div>}
        {!list.isLoading && !list.isError && !shown.length && (
          <div className="con-empty">{q ? t('con.ten.noMatch') : t('con.ten.empty')}</div>
        )}
      </section>
      {id && (
        <TenantDrawer
          id={id}
          onClose={() => nav(`/console/tenants${loc.search}`)}
          onToast={setToast}
        />
      )}
      {creating && (
        <CreateTenantDialog
          onClose={() => setCreating(false)}
          onDone={(tn) => {
            setCreating(false);
            setToast(t('con.toast.created', { n: tn.name }));
            nav(`/console/tenants/${tn.id}`);
          }}
        />
      )}
      {toast && (
        <div className="con-toast" role="status">
          {toast}
        </div>
      )}
    </>
  );
}

type Dlg =
  | 'plan'
  | 'trial'
  | 'svc'
  | 'disc'
  | 'apiRate'
  | 'profile'
  | 'suspend'
  | 'reactivate'
  | 'activate'
  | 'imp'
  | { reset2fa: TenantDetail['members'][number] }
  | null;

/** สถานะที่ "บันทึกว่าชำระแล้ว" ได้ (API `POST /v1/platform/tenants/{id}/activate`) */
const ACTIVATABLE: string[] = ['trialing', 'past_due', 'read_only', 'suspended', 'cancelled'];

export function TenantDrawer({
  id,
  onClose,
  onToast,
  initialTab = 'ov',
}: {
  id: string;
  onClose: () => void;
  onToast: (m: string) => void;
  /** P1-ST3-T06: แท็บค้างชำระเปิด drawer ที่แท็บใบแจ้งหนี้ (ต้นแบบ `dtab: 'inv'`) */
  initialTab?: 'ov' | 'inv';
}) {
  const { t, lang } = useI18n();
  const role = useStaff().data?.role;
  const [tab, setTab] = useState<'ov' | 'sub' | 'use' | 'usr' | 'ovr' | 'inv' | 'api' | 'log'>(
    initialTab,
  );
  const [dlg, setDlg] = useState<Dlg>(null);
  const d = useQuery({
    queryKey: ['console', 'tenant', id],
    queryFn: () =>
      cunwrap(consoleApi.GET('/v1/platform/tenants/{id}', { params: { path: { id } } })),
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !dlg && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dlg, onClose]);
  const x = d.data;
  const refresh = (next?: Tenant) => {
    if (next) queryClient.setQueryData(['console', 'tenant', id], { ...x, ...next });
    void queryClient.invalidateQueries({ queryKey: ['console', 'tenants'] });
    void queryClient.invalidateQueries({ queryKey: ['console', 'tenant', id] });
  };

  const done = (m: string) => {
    setDlg(null);
    onToast(m);
  };

  const actions: { l: MessageKey; i: string; fn: () => void; danger?: boolean }[] = [];
  if (x && can.plan(role))
    actions.push({ l: 'con.act.plan', i: 'repeat', fn: () => setDlg('plan') });
  // P1-ST4-T02 ปุ่มตามต้นแบบ ov: ขยายทดลองใช้ · ให้ส่วนลด · ปิด API · rate limit (AI นอกเฟส — D-48)
  if (x && can.trial(role) && x.status === 'trialing')
    actions.push({ l: 'con.act.trial', i: 'calendar-plus', fn: () => setDlg('trial') });
  if (x && can.discount(role) && x.status !== 'cancelled')
    actions.push({ l: 'con.act.disc', i: 'percent', fn: () => setDlg('disc') });
  if (x && (can.api(role) || can.rateLimit(role)))
    actions.push({
      l: x.apiDisabled ? 'con.act.apiRateOn' : 'con.act.apiRate',
      i: 'gauge',
      fn: () => setDlg('apiRate'),
    });
  // P1-ST1-T03 บันทึกว่าชำระแล้ว → ใช้งาน (owner + finance) [DECISION — lead 27 พ.ย. 2569: ต้นแบบไม่มีปุ่มนี้ ประกอบจาก btns + vAct]
  // P1-ST3-T09 ตั้งวันใช้งานได้ถึง (owner + finance — แบบ Console การเงิน) [DECISION — lead 29 พ.ย. 2569: ประกอบจาก btns + vAct]
  if (x && can.finance(role) && x.status !== 'cancelled')
    actions.push({ l: 'con.act.svc', i: 'calendar-clock', fn: () => setDlg('svc') });
  // หมดวันใช้งานได้ถึง = ต่อวันเท่านั้น (บันทึกชำระแล้วไม่ปลด — API 409)
  if (x && can.activate(role) && ACTIVATABLE.includes(x.status) && !x.serviceExpired)
    actions.push({ l: 'con.act.activate', i: 'circle-check', fn: () => setDlg('activate') });
  // review N4: ปลดระงับได้เฉพาะที่ระงับด้วยมือ (ระงับเพราะค้างชำระ = "เปิดใช้งาน (ชำระแล้ว)")
  if (x && can.suspend(role) && x.status === 'suspended' && x.manualSuspension && !x.serviceExpired)
    actions.push({ l: 'con.act.reactivate', i: 'ban', fn: () => setDlg('reactivate') });
  if (x && can.suspend(role) && x.status !== 'suspended' && x.status !== 'cancelled')
    actions.push({ l: 'con.act.suspend', i: 'ban', fn: () => setDlg('suspend'), danger: true });
  // P1-ST4-T02 isInternal + sales ผู้ดูแล (spec/01 §10.2 — ต้นแบบไม่มีปุ่มนี้: ประกอบจาก btns + vAct) [DECISION spec/12 §3]
  if (x && can.profile(role))
    actions.push({ l: 'con.act.profile', i: 'user-pen', fn: () => setDlg('profile') });
  const canImp = !!x && can.impersonate(role) && x.status !== 'cancelled';
  // ตั้งวันในกล่อง "เปิดใช้งาน" สำเร็จแล้ว (version ใหม่) — null = ยังไม่ได้ตั้ง
  const [svcVersion, setSvcVersion] = useState<number | null>(null);
  const needSvc = !!x && x.status === 'trialing' && !x.serviceUntilSet && svcVersion === null;

  return (
    <>
      <div className="con-scrim" onClick={onClose} />
      <aside className="con-drawer" role="dialog" aria-modal="true" aria-label={x?.name}>
        <div className="con-drawer__head">
          <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span className="con-drawer__kind">{t('con.ten.kind', { id })}</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span className="con-drawer__t">{x?.name ?? '…'}</span>
                {x && <StatusBadge s={x.status} />}
                {/* P1-ST3-T05 เลือกแพ็กเกจจากทดลองใช้แล้ว ยังไม่เคยชำระ — ฝ่ายการเงินออกใบงวดแรก (โทน warn ของ soft() ต้นแบบ) [DECISION spec/12 §3] */}
                {x?.firstPaymentPending && (
                  <span
                    className="con-badge"
                    data-testid="con-first-payment"
                    style={{ background: '#FCF0DC', color: '#8F5500' }}
                  >
                    <Icon n="receipt" s={12} strokeWidth={1.8} />
                    {t('con.ten.firstPayment')}
                  </span>
                )}
              </div>
              {x && (
                <span style={{ color: '#3B424C' }}>
                  {typeof x.activeVehicles === 'number'
                    ? t('con.ten.dsubV', {
                        plan: planName(t, x.planCode),
                        v: x.activeVehicles,
                        n: x.users,
                      })
                    : t('con.ten.dsub', { plan: planName(t, x.planCode), n: x.users })}
                </span>
              )}
            </div>
            <button
              type="button"
              className="con-iconbtn"
              title={t('drawer.close')}
              aria-label={t('drawer.close')}
              onClick={onClose}
            >
              <Icon n="x" s={18} strokeWidth={1.8} />
            </button>
          </div>
          <div className="con-dtabs" role="tablist">
            {(
              [
                ['ov', 'con.dtab.ov'],
                ['sub', 'con.dtab.sub'],
                ['use', 'con.dtab.use'],
                ['usr', 'con.dtab.usr'],
                ['ovr', 'con.dtab.ovr'],
                ['inv', 'con.dtab.inv'],
                ['api', 'con.dtab.api'],
                ['log', 'con.dtab.log'],
              ] as const
            ).map(([k, l]) => (
              <button
                key={k}
                type="button"
                role="tab"
                className="con-dtab"
                aria-selected={tab === k}
                onClick={() => setTab(k)}
              >
                {t(l)}
              </button>
            ))}
          </div>
        </div>
        <div className="con-drawer__body">
          {d.isError && <span style={{ color: '#59606B' }}>{t('con.loadFailed')}</span>}
          {x && Number(x.outstanding) > 0 && (
            <div className="con-warn" style={{ background: '#FCF0DC', color: '#8F5500' }}>
              <Icon
                n="triangle-alert"
                s={16}
                strokeWidth={1.8}
                style={{ marginTop: 3, flexShrink: 0 }}
              />
              <span>{t('con.ten.dueWarn', { n: formatMoney(x.outstanding) })}</span>
            </div>
          )}
          {x && tab === 'ov' && (
            <>
              <section className="con-sec">
                <span className="con-sec__t">{t('drawer.info')}</span>
                <div className="con-kv">
                  {(
                    [
                      ['con.kv.tax', x.taxId ?? '—'],
                      ['con.kv.plan', planName(t, x.planCode)],
                      [
                        'con.kv.veh',
                        t('con.ten.vehOf', { q: x.vehicleQuota ?? t('con.unlimited') }),
                      ],
                      // P1-ST4-T02 ต้นแบบ ov: MRR (ประมาณการเดือนนี้ก่อน VAT) · ยอดค้าง · Sales ผู้ดูแล
                      ['con.kv.mrr', x.mrr ? t('con.fin.baht', { n: formatMoney(x.mrr) }) : '—'],
                      [
                        'con.kv.due',
                        Number(x.outstanding) > 0
                          ? t('con.fin.baht', { n: formatMoney(x.outstanding) })
                          : '—',
                      ],
                      ['con.kv.sales', x.salesOwner?.name ?? '—'],
                      ['con.kv.since', monthYear(x.createdAt, lang)],
                      ['con.kv.users', String(x.users)],
                      // ต้นแบบ ov: "ต่ออายุ / ทดลองถึง" — วันหมดทดลองใช้จาก subscription (P1-ST1-T03)
                      // ทดลองใช้/รอยืนยัน = วันหมดทดลอง · อื่น ๆ = สิ้นรอบบิล (วันต่ออายุ — review S6)
                      [
                        'con.kv.renew',
                        (() => {
                          // P1-ST3-T09 (PO 29 พ.ย. 2569) วันใช้งานได้ถึงที่มีผลมาก่อน (ทีมงานตั้ง / วันหมดทดลองใช้)
                          if (x.serviceUntil)
                            return x.serviceExpired
                              ? t('con.kv.svcExpiredV', { d: dayMonthYear(x.serviceUntil, lang) })
                              : dayMonthYear(x.serviceUntil, lang);
                          const d =
                            x.status === 'trialing' || x.status === 'pending_verification'
                              ? x.trialEndsAt
                              : x.currentPeriodEnd;
                          return d ? dayMonthYear(d, lang) : '—';
                        })(),
                      ],
                      // P1-ST3-T07 ยกเลิกแล้ว: วันครบระยะเก็บข้อมูล (retention.operationalDays) + นับถอยหลัง · งานลบปิดอยู่ (R-12)
                      ...(x.status === 'cancelled' && x.dataPurgeAt
                        ? [
                            ['con.kv.purge', purgeText(x.dataPurgeAt, lang, t)] as [
                              MessageKey,
                              string,
                            ],
                          ]
                        : []),
                    ] as [MessageKey, string][]
                  )
                    .concat(
                      x.isInternal
                        ? [['con.kv.internal', t('con.kv.internalV')] as [MessageKey, string]]
                        : [],
                    )
                    .map(([k, v]) => (
                      <div key={k} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                        <span className="con-kv__k">{t(k)}</span>
                        <span
                          className="con-kv__v"
                          style={
                            k === 'con.kv.due' && Number(x.outstanding) > 0
                              ? { color: '#B3322A' }
                              : undefined
                          }
                        >
                          {v}
                        </span>
                      </div>
                    ))}
                </div>
              </section>
              {actions.length > 0 && (
                <section className="con-sec">
                  <span className="con-sec__t">{t('con.sec.actions')}</span>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    {actions.map((a) => (
                      <button
                        key={a.l}
                        type="button"
                        className={`con-sbtn${a.danger ? ' con-sbtn--danger' : ''}`}
                        onClick={a.fn}
                      >
                        <Icon n={a.i} s={16} strokeWidth={1.8} />
                        {t(a.l)}
                      </button>
                    ))}
                  </div>
                </section>
              )}
              <StatusHistory x={x} />
            </>
          )}
          {x && tab === 'sub' && <SubscriptionTab x={x} onToast={onToast} />}
          {x && tab === 'use' && <TenantUsage x={x} onToast={onToast} />}
          {x && tab === 'ovr' && <OverridesTab x={x} onToast={onToast} />}
          {x && tab === 'api' && <ApiTab x={x} onToast={onToast} />}
          {x && tab === 'log' && <LogTab x={x} />}
          {x && tab === 'inv' && (
            <TenantInvoices tenantId={x.id} tenantName={x.name} onToast={onToast} />
          )}
          {x && tab === 'usr' && (
            <Members
              x={x}
              onReset={can.reset2fa(role) ? (m) => setDlg({ reset2fa: m }) : undefined}
            />
          )}
        </div>
        {x && (canImp || can.plan(role)) && (
          <div className="con-drawer__foot">
            {canImp && (
              <button type="button" className="con-fbtn" onClick={() => setDlg('imp')}>
                <Icon n="user-cog" s={16} strokeWidth={1.8} />
                {t('con.act.imp')}
              </button>
            )}
            {can.plan(role) && (
              <button
                type="button"
                className="con-fbtn con-fbtn--pri"
                onClick={() => setDlg('plan')}
              >
                <Icon n="repeat" s={16} strokeWidth={1.8} />
                {t('con.act.plan')}
              </button>
            )}
          </div>
        )}
      </aside>
      {x && dlg === 'plan' && (
        <PlanDialog
          x={x}
          onClose={() => setDlg(null)}
          onDone={(n) => {
            setDlg(null);
            refresh(n);
            onToast(t('con.toast.plan', { n: x.name, plan: planName(t, n.planCode) }));
          }}
        />
      )}
      {x && dlg === 'trial' && <TrialDialog x={x} onClose={() => setDlg(null)} onDone={done} />}
      {x && dlg === 'svc' && (
        <ServiceUntilDialog x={x} onClose={() => setDlg(null)} onDone={done} />
      )}
      {x && dlg === 'disc' && <DiscountDialog x={x} onClose={() => setDlg(null)} onDone={done} />}
      {x && dlg === 'apiRate' && <ApiRateDialog x={x} onClose={() => setDlg(null)} onDone={done} />}
      {x && dlg === 'profile' && <ProfileDialog x={x} onClose={() => setDlg(null)} onDone={done} />}
      {x && dlg === 'activate' && (
        <ActionDialog
          title={t('con.dlg.actT', { n: x.name })}
          desc={t('con.dlg.actD')}
          okL={t('con.act.activate')}
          // P1-ST3-T09 review ข้อ 14: ทดลองใช้ที่ยังไม่ได้ตั้งวันใช้งานได้ถึง — ต้องตั้งวันในกล่องเดียวกัน (ไม่งั้นหมดที่วันหมดทดลอง)
          fields={
            needSvc
              ? [
                  {
                    k: 'd',
                    l: 'con.f.svcDate',
                    type: 'date',
                    hint: t('con.f.actSvcHint'),
                  },
                ]
              : []
          }
          block={(v) => needSvc && !/^\d{4}-\d{2}-\d{2}$/.test(v.d ?? '')}
          onClose={() => {
            setSvcVersion(null);
            setDlg(null);
          }}
          onOk={async (v, reason) => {
            // re-review ข้อ 5: ตั้งวันสำเร็จแต่เปิดใช้งานล้ม → ลองใหม่ไม่ตั้งวันซ้ำ และใช้ version ใหม่
            let version = svcVersion !== null ? Math.max(svcVersion, x.version) : x.version;
            if (needSvc && svcVersion === null) {
              const r = await cunwrap(
                consoleApi.PUT('/v1/platform/tenants/{id}/service-until', {
                  params: { path: { id: x.id } },
                  headers: ifMatch(x),
                  body: { serviceUntil: v.d!, reason },
                }),
              );
              version = r.version;
              setSvcVersion(r.version);
              refreshTenant(x.id);
            }
            const n = await cunwrap(
              consoleApi.POST('/v1/platform/tenants/{id}/activate', {
                params: { path: { id: x.id } },
                headers: ifMatch({ version }),
                body: { reason },
              }),
            );
            setDlg(null);
            refresh(n);
            onToast(t('con.toast.activated', { n: x.name }));
          }}
        />
      )}
      {x && (dlg === 'suspend' || dlg === 'reactivate') && (
        <StatusDialog
          x={x}
          kind={dlg}
          onClose={() => setDlg(null)}
          onDone={(n) => {
            setDlg(null);
            refresh(n);
            onToast(
              t(dlg === 'suspend' ? 'con.toast.suspended' : 'con.toast.reactivated', {
                n: x.name,
              }),
            );
          }}
        />
      )}
      {x && dlg === 'imp' && <ImpersonateDialog x={x} onClose={() => setDlg(null)} />}
      {x && dlg && typeof dlg === 'object' && (
        <Reset2faDialog
          x={x}
          m={dlg.reset2fa}
          onClose={() => setDlg(null)}
          onDone={() => {
            setDlg(null);
            refresh();
            onToast(t('con.toast.reset2fa', { n: dlg.reset2fa.name }));
          }}
        />
      )}
    </>
  );
}

const ROLE_CODES = [
  'owner',
  'admin',
  'manager',
  'planner',
  'dispatcher',
  'invoicer',
  'accounting',
  'approver',
  'viewer',
] as const;

/**
 * P1-ST1-T03 ประวัติสถานะ (spec/01 §10.2 แท็บภาพรวม "สถานะ + ประวัติสถานะ" · PLT-019) — ต้นแบบ ov ไม่มีส่วนนี้ →
 * ประกอบจาก `rows(t, L, empty)` ของต้นแบบ (a = จาก → เป็น · s = เหตุผล · ผู้ทำ · b = วันเวลา) [DECISION — lead 27 พ.ย. 2569, ย้อนได้]
 */
function StatusHistory({ x }: { x: TenantDetail }) {
  const { t, lang } = useI18n();
  const label = (s: string | null) =>
    s ? t(STATUS[s as Status]?.k ?? 'tenantStatus.cancelled') : '—';
  return (
    <section className="con-sec">
      <span className="con-sec__t">{t('con.sec.statusHistory')}</span>
      {x.statusHistory.length ? (
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {x.statusHistory.map((h, i) => (
            <div key={i} className="con-row" style={{ gridTemplateColumns: 'minmax(0,1fr) auto' }}>
              <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                <span style={{ fontWeight: 500 }}>
                  {h.from ? `${label(h.from)} → ${label(h.to)}` : label(h.to)}
                </span>
                <span style={{ fontSize: 12.5, color: '#59606B' }}>
                  {h.reason} ·{' '}
                  {h.actorType === 'system' ? t('con.hist.system') : (h.actorName ?? '—')}
                </span>
              </div>
              <span style={{ color: '#3B424C', whiteSpace: 'nowrap' }}>
                {dayMonthYear(h.at, lang, true)}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <span style={{ color: '#59606B' }}>{t('con.hist.empty')}</span>
      )}
    </section>
  );
}

function Members({
  x,
  onReset,
}: {
  x: TenantDetail;
  /** #81 รีเซ็ต 2FA (SUPER_ADMIN เท่านั้น — docs/04 A6) · ไม่ส่ง = ไม่แสดงปุ่ม */
  onReset?: (m: TenantDetail['members'][number]) => void;
}) {
  const { t } = useI18n();
  const roleName = (c: string) =>
    (ROLE_CODES as readonly string[]).includes(c) ? t(`con.trole.${c}` as MessageKey) : c;
  // ต้นแบบ usr: "เข้าใช้ล่าสุดวันนี้ / เมื่อวาน / N วันก่อน" (นับวันตามเวลาไทย — P1-ST4-T02)
  const bkkDay = (ms: number) => Math.floor((ms + 7 * 3_600_000) / 86_400_000);
  const lastLogin = (iso?: string | null) => {
    if (!iso) return t('con.usr.never');
    const d = bkkDay(Date.now()) - bkkDay(Date.parse(iso));
    return t('con.usr.last', {
      d:
        d <= 0
          ? t('con.usr.lastToday')
          : d === 1
            ? t('con.usr.lastYesterday')
            : t('con.usr.lastDays', { n: d }),
    });
  };
  return (
    <section className="con-sec">
      <span className="con-sec__t">{t('con.usr.title', { n: x.members.length })}</span>
      <div style={{ display: 'flex', flexDirection: 'column' }}>
        {x.members.map((m) => (
          <div
            key={m.id}
            className="con-row"
            style={{ gridTemplateColumns: `minmax(0,1fr) 200px 150px${onReset ? ' 112px' : ''}` }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
              <span style={{ fontWeight: 500 }}>{m.name}</span>
              <span style={{ fontSize: 12.5, color: '#59606B' }}>
                {m.roles.map(roleName).join(', ') || '—'} · {lastLogin(m.lastLoginAt)}
              </span>
            </div>
            <span
              title={m.email}
              style={{
                color: '#3B424C',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              {m.email}
            </span>
            <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
              {m.status !== 'active' && (
                <span className="con-badge" style={{ background: '#FCF0DC', color: '#8F5500' }}>
                  {t(m.status === 'invited' ? 'users.invited' : 'con.usr.disabled')}
                </span>
              )}
              {m.status !== 'invited' && (
                <span
                  className="con-badge"
                  style={
                    m.twoFactorEnabled
                      ? { background: '#E6F4EC', color: '#17733F' }
                      : { background: '#EEF0EC', color: '#3B424C' }
                  }
                >
                  {t(m.twoFactorEnabled ? 'users.2faOn' : 'users.2faOff')}
                </span>
              )}
            </span>
            {onReset && m.twoFactorEnabled && m.status !== 'invited' ? (
              <button
                type="button"
                className="con-sbtn con-sbtn--danger"
                style={{ height: 30, padding: '0 10px' }}
                onClick={() => onReset(m)}
              >
                <Icon n="key-round" s={14} strokeWidth={1.8} />
                {t('con.act.reset2fa')}
              </button>
            ) : onReset ? (
              <span />
            ) : null}
          </div>
        ))}
        {!x.members.length && <span style={{ color: '#59606B' }}>{t('con.usr.empty')}</span>}
      </div>
    </section>
  );
}

export interface Field {
  k: string;
  /** ป้ายจาก i18n — หรือ `label` ข้อความตรง (ชื่อช่องของ adapter) */
  l: MessageKey;
  label?: string;
  /** `pw` = ช่องลับ (credential — ไม่แสดงค่า) ST7-T20 */
  /** `date` = เลือกวันที่ (YYYY-MM-DD — P1-ST3-T09 วันใช้งานได้ถึง) */
  type: 'sel' | 'in' | 'pw' | 'date';
  opts?: { v: string; l: string }[];
  hint?: string;
  im?: 'numeric' | 'email' | 'text';
}

/** dialog การกระทำ (vAct ในต้นแบบ): สรุปผลกระทบ + ช่องเหตุผล ≥ 10 ตัว (PLT-101) */
export function ActionDialog({
  title,
  desc,
  warn,
  fields = [],
  init = {},
  okL,
  danger,
  check,
  block,
  stepUpFirst,
  top,
  extra,
  onOk,
  onClose,
}: {
  title: string;
  desc: string;
  warn?: string;
  /** ช่องกรอก — ฟังก์ชัน = ช่องที่ขึ้นกับค่าที่เลือก (เช่น ช่อง credential ตามระบบ — ST7-T20) */
  fields?: Field[] | ((v: Record<string, string>) => Field[]);
  init?: Record<string, string>;
  okL: string;
  danger?: boolean;
  check?: (v: Record<string, string>) => string;
  /** ปิดปุ่มยืนยันโดยไม่ขึ้นข้อความ (เช่น ยังไม่ได้เปลี่ยนค่า — P1-ST3-T09) */
  block?: (v: Record<string, string>) => boolean;
  /** ST9-T13 R2-M02: ยืนยัน 2FA (StepUpBox) ก่อนส่งคำขอ เมื่อยังไม่มี step-up ของ Console ในหน่วยความจำ */
  stepUpFirst?: boolean;
  /** เนื้อหาเหนือช่องกรอก/ช่องเหตุผล (เช่น ปุ่มเลือกไฟล์ — P1-ST3-T02) */
  top?: ReactNode;
  /** เนื้อหาเพิ่มใต้ช่องกรอก (เช่น ลิงก์เปิดแท็บเมื่อเบราว์เซอร์บล็อกหน้าต่างใหม่) */
  extra?: ReactNode;
  onOk: (v: Record<string, string>, reason: string) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const text = useProblemText();
  const [v, setV] = useState(init);
  const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  // D-77: API ตอบ step_up_required → กล่องยืนยัน 2FA (StepUpBox เดิม) ในกล่องนี้ → ยืนยันแล้วส่งคำขอเดิมซ้ำ
  const [stepUp, setStepUp] = useState(false);
  const [suBusy, setSuBusy] = useState(false);
  const r = reason.trim();
  const ce = check ? check(v) : '';
  const ok = r.length >= 10 && !ce && !(block && block(v)) && !busy && !stepUp;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  async function send() {
    setBusy(true);
    setErr('');
    try {
      await onOk(v, r);
    } catch (e) {
      setBusy(false);
      // P1-ST4-T02 optimistic lock: ข้อมูลลูกค้าเปลี่ยนโดยคนอื่น → โหลดข้อมูลล่าสุด (ข้อความ "ข้อมูลถูกเปลี่ยนโดย …")
      if (e instanceof ApiError && e.problem.code === 'precondition_failed')
        void queryClient.invalidateQueries({ queryKey: ['console', 'tenant'] });
      if (e instanceof ApiError && e.problem.code === 'step_up_required') {
        dropConsoleStepUp();
        setStepUp(true);
        return;
      }
      setErr(text(e));
    }
  }
  async function submit() {
    if (!ok) return;
    if (stepUpFirst && !Object.keys(consoleStepUpHeaders()).length) {
      setStepUp(true);
      return;
    }
    await send();
  }
  async function confirmStepUp(code: string) {
    setSuBusy(true);
    setErr('');
    try {
      await consoleStepUp(code);
      setStepUp(false);
      await send();
    } catch (e) {
      setErr(text(e));
    } finally {
      setSuBusy(false);
    }
  }
  return (
    <div className="con-modal" onClick={onClose}>
      <div
        className="con-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ padding: '20px 24px 0', display: 'flex', flexDirection: 'column', gap: 4 }}>
          <h2>{title}</h2>
          <p className="con-dialog__desc">{desc}</p>
        </div>
        <div style={{ padding: '16px 24px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          {warn && (
            <div className="con-warn" style={{ background: '#FCF0DC', color: '#8F5500' }}>
              <Icon
                n="triangle-alert"
                s={16}
                strokeWidth={1.8}
                style={{ marginTop: 3, flexShrink: 0 }}
              />
              <span>{warn}</span>
            </div>
          )}
          {top}
          {(typeof fields === 'function' ? fields(v) : fields).map((f) => (
            <label key={f.k} className="con-field">
              <span className="con-field__l">{f.label ?? t(f.l)}</span>
              {f.type === 'sel' ? (
                <select
                  aria-label={f.label ?? t(f.l)}
                  value={v[f.k] ?? ''}
                  onChange={(e) => setV({ ...v, [f.k]: e.target.value })}
                >
                  {f.opts?.map((o) => (
                    <option key={o.v} value={o.v}>
                      {o.l}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  aria-label={f.label ?? t(f.l)}
                  value={v[f.k] ?? ''}
                  inputMode={f.im === 'email' ? 'email' : f.im}
                  type={
                    f.type === 'pw'
                      ? 'password'
                      : f.type === 'date'
                        ? 'date'
                        : f.im === 'email'
                          ? 'email'
                          : 'text'
                  }
                  autoComplete={f.type === 'pw' ? 'new-password' : undefined}
                  onChange={(e) => setV({ ...v, [f.k]: e.target.value })}
                />
              )}
              {f.hint && <span className="con-field__hint">{f.hint}</span>}
            </label>
          ))}
          <label className="con-field">
            <span className="con-field__l">
              {t('con.reason')} <span style={{ color: '#B3322A' }}>*</span>
            </span>
            <textarea
              aria-label={t('con.reason')}
              rows={3}
              value={reason}
              placeholder={t('con.reasonPh')}
              style={{ borderColor: r && r.length < 10 ? '#B3322A' : '#CDD1C8' }}
              onChange={(e) => setReason(e.target.value)}
            />
            <span
              className="con-field__hint"
              style={{ color: ce || (r && r.length < 10) ? '#B3322A' : '#59606B' }}
            >
              {ce ||
                (r.length < 10 ? t('con.reasonLeft', { n: 10 - r.length }) : t('con.reasonOk'))}
            </span>
          </label>
          {stepUp && (
            <StepUpBox
              desc={t('stepUp.descAction')}
              busy={suBusy}
              onConfirm={(code) => void confirmStepUp(code)}
              onCancel={() => setStepUp(false)}
            />
          )}
          {err && (
            <div
              className="con-warn"
              role="alert"
              style={{ background: '#FBE9E7', color: '#B3322A' }}
            >
              <Icon
                n="circle-alert"
                s={16}
                strokeWidth={1.8}
                style={{ marginTop: 3, flexShrink: 0 }}
              />
              <span>{err}</span>
            </div>
          )}
          {extra}
        </div>
        <div className="con-dialog__foot">
          <button type="button" className="con-dialog__cancel" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className={`con-dialog__ok${danger ? ' con-dialog__ok--danger' : ''}`}
            disabled={!ok}
            onClick={() => void submit()}
          >
            {okL}
          </button>
        </div>
      </div>
    </div>
  );
}

/** โควตารถ: ว่าง = ไม่จำกัด (null) · จำนวนเต็ม 1–100000 */
function quotaOf(s: string): number | null | 'bad' {
  const v = s.trim();
  if (!v) return null;
  if (!/^\d+$/.test(v)) return 'bad';
  const n = Number(v);
  return n >= 1 && n <= 100000 ? n : 'bad';
}

function usePlanFields(): Field[] {
  const { t } = useI18n();
  return [
    {
      k: 'plan',
      l: 'con.f.plan',
      type: 'sel',
      opts: PLANS.map((p) => ({ v: p, l: t(`con.plan.${p}` as MessageKey) })),
    },
    { k: 'quota', l: 'con.f.quota', type: 'in', im: 'numeric', hint: t('con.f.quotaHint') },
  ];
}

function PlanDialog({
  x,
  onClose,
  onDone,
}: {
  x: TenantDetail;
  onClose: () => void;
  onDone: (n: Tenant) => void;
}) {
  const { t, lang } = useI18n();
  const base = usePlanFields();
  // PLT-102: เลือก "มีผลทันที / รอบบิลถัดไป" ได้เมื่อมีรอบบิล (ไม่ใช่ทดลองใช้)
  const sub = x.subscription;
  // สิ้นรอบที่ผ่านไปแล้ว (worker ยังไม่ต่อรอบ) = ไม่มีตัวเลือก "รอบถัดไป"
  const end =
    sub &&
    ['active', 'past_due'].includes(sub.status) &&
    x.currentPeriodEnd &&
    Date.parse(x.currentPeriodEnd) > Date.now()
      ? x.currentPeriodEnd
      : null;
  const fields: Field[] = end
    ? [
        ...base,
        {
          k: 'eff',
          l: 'con.f.effective',
          type: 'sel',
          opts: [
            { v: 'now', l: t('con.f.effNow') },
            { v: 'next_period', l: t('con.f.effNext', { d: dayMonthYear(end, lang) }) },
          ],
        },
      ]
    : base;
  const quota = x.vehicleQuota == null ? '' : String(x.vehicleQuota);
  return (
    <ActionDialog
      title={t('con.dlg.planT', { n: x.name })}
      desc={t(end ? 'con.dlg.planDNext' : 'con.dlg.planD')}
      fields={fields}
      init={{ plan: x.planCode, quota, eff: 'now' }}
      okL={t('con.act.plan')}
      check={(v) =>
        quotaOf(v.quota ?? '') === 'bad'
          ? t('con.f.quotaBad')
          : v.eff === 'next_period' && (v.quota ?? '') !== quota
            ? t('con.f.effQuota')
            : ''
      }
      onClose={onClose}
      onOk={async (v, reason) => {
        const next = v.eff === 'next_period';
        const n = await cunwrap(
          consoleApi.PATCH('/v1/platform/tenants/{id}/plan', {
            params: { path: { id: x.id } },
            headers: ifMatch(x),
            body: next
              ? { planCode: v.plan, effective: 'next_period', reason }
              : {
                  planCode: v.plan,
                  vehicleQuota: quotaOf(v.quota ?? '') as number | null,
                  reason,
                },
          }),
        );
        onDone(n);
      }}
    />
  );
}

function StatusDialog({
  x,
  kind,
  onClose,
  onDone,
}: {
  x: TenantDetail;
  kind: 'suspend' | 'reactivate';
  onClose: () => void;
  onDone: (n: Tenant) => void;
}) {
  const { t } = useI18n();
  const susp = kind === 'suspend';
  return (
    <ActionDialog
      title={t(susp ? 'con.dlg.suspT' : 'con.dlg.reactT', { n: x.name })}
      desc={t(susp ? 'con.dlg.suspD' : 'con.dlg.reactD')}
      okL={t(susp ? 'con.act.suspend' : 'con.act.reactivate')}
      danger={susp}
      onClose={onClose}
      onOk={async (_v, reason) => {
        const opts = { params: { path: { id: x.id } }, headers: ifMatch(x), body: { reason } };
        const n = await cunwrap(
          susp
            ? consoleApi.POST('/v1/platform/tenants/{id}/suspend', opts)
            : consoleApi.POST('/v1/platform/tenants/{id}/reactivate', opts),
        );
        onDone(n);
      }}
    />
  );
}

/**
 * #81 รีเซ็ต 2FA ของผู้ใช้ลูกค้า (PO 24 พ.ย. 2569) — Console ไม่มีหน้านี้ในต้นแบบ → ประกอบจาก vAct (ActionDialog: สรุปผลกระทบ +
 * เหตุผล ≥ 10 ตัว + step-up D-77 ในกล่องเดียวกัน) [DECISION spec/12 §3] · SUPER_ADMIN เท่านั้น
 */
function Reset2faDialog({
  x,
  m,
  onClose,
  onDone,
}: {
  x: TenantDetail;
  m: TenantDetail['members'][number];
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useI18n();
  return (
    <ActionDialog
      title={t('con.dlg.reset2faT', { n: m.name, t: x.name })}
      desc={t('con.dlg.reset2faD')}
      warn={t('con.dlg.reset2faW')}
      okL={t('con.act.reset2fa')}
      danger
      onClose={onClose}
      onOk={async (_v, reason) => {
        await cunwrap(
          consoleApi.POST('/v1/platform/tenants/{id}/users/{userId}/reset-2fa', {
            params: { path: { id: x.id, userId: m.id }, header: consoleStepUpHeaders() } as never,
            body: { reason },
          }),
        );
        onDone();
      }}
    />
  );
}

/** เข้าใช้งานแทน (PLT-120): เลือกผู้ใช้ที่จะสวม + เหตุผล + ticket → เปิดแอปลูกค้าแท็บใหม่ (อ่านอย่างเดียว) */
export function ImpersonateDialog({ x, onClose }: { x: TenantDetail; onClose: () => void }) {
  const { t } = useI18n();
  const roleName = (c: string) =>
    (ROLE_CODES as readonly string[]).includes(c) ? t(`con.trole.${c}` as MessageKey) : c;
  const active = x.members.filter((m) => m.status === 'active');
  const owner = active.find((m) => m.roles.includes('owner')) ?? active[0];
  // เบราว์เซอร์บล็อกหน้าต่างใหม่ → แสดงลิงก์ให้กดเปิดเอง (session เริ่มแล้ว — ไม่ปิดเงียบ ๆ)
  const [blockedUrl, setBlockedUrl] = useState<string | null>(null);
  return (
    <ActionDialog
      title={t('con.dlg.impT', { n: x.name })}
      stepUpFirst
      extra={
        blockedUrl && (
          <div
            className="con-warn"
            role="status"
            style={{ background: '#FCF0DC', color: '#8F5500' }}
          >
            <Icon
              n="external-link"
              s={16}
              strokeWidth={1.8}
              style={{ marginTop: 3, flexShrink: 0 }}
            />
            <span>
              {t('con.dlg.impBlocked')}{' '}
              <a href={blockedUrl} target="_blank" rel="noopener noreferrer" onClick={onClose}>
                {t('con.act.openTab')}
              </a>
            </span>
          </div>
        )
      }
      desc={t('con.dlg.impD')}
      warn={active.length ? t('con.dlg.impW') : t('con.dlg.impNoUser')}
      fields={[
        {
          k: 'as',
          l: 'con.f.as',
          type: 'sel',
          opts: active.map((m) => ({
            v: m.id,
            l: `${m.name} · ${m.roles.map(roleName).join(', ')}`,
          })),
          hint: t('con.f.asHint'),
        },
        { k: 'ticket', l: 'con.f.ticket', type: 'in' },
      ]}
      init={{ as: owner?.id ?? '', ticket: '' }}
      okL={t('con.act.imp')}
      check={() => (active.length ? '' : t('con.dlg.impNoUser'))}
      onClose={onClose}
      onOk={async (v, reason) => {
        // ST9-T13 R2-M02: ยืนยัน 2FA ก่อน (stepUpFirst) → ได้ URL แล้วจึงเปิดแท็บ (ไม่เปิดแท็บเปล่าค้างระหว่างยืนยัน)
        const r = await cunwrap(
          consoleApi.POST('/v1/platform/tenants/{id}/impersonate', {
            params: { path: { id: x.id } },
            headers: consoleStepUpHeaders(), // ไม่มี/หมดอายุ → 403 step_up_required → กล่องยืนยันของ ActionDialog
            body: {
              reason,
              ...(v.as ? { asUserId: v.as } : {}),
              ...(v.ticket?.trim() ? { ticketRef: v.ticket.trim() } : {}),
            },
          }),
        );
        const w = window.open(r.url, '_blank');
        if (w) {
          w.opener = null;
          onClose();
        } else setBlockedUrl(r.url);
      }}
    />
  );
}

function CreateTenantDialog({
  onClose,
  onDone,
}: {
  onClose: () => void;
  onDone: (n: Tenant) => void;
}) {
  const { t } = useI18n();
  const planFields = usePlanFields();
  const create = useMutation({
    mutationFn: (body: components['schemas']['CreatePlatformTenantDto']) =>
      cunwrap(consoleApi.POST('/v1/platform/tenants', { body })),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['console', 'tenants'] }),
  });
  return (
    <ActionDialog
      title={t('con.dlg.createT')}
      desc={t('con.dlg.createD')}
      fields={[
        { k: 'name', l: 'con.f.name', type: 'in' },
        { k: 'ownerName', l: 'con.f.ownerName', type: 'in' },
        { k: 'ownerEmail', l: 'con.f.ownerEmail', type: 'in', im: 'email' },
        ...planFields,
      ]}
      init={{ name: '', ownerName: '', ownerEmail: '', plan: 'std', quota: '' }}
      okL={t('con.ten.create')}
      check={(v) =>
        v.name?.trim().length && v.ownerName?.trim() && v.ownerEmail?.trim()
          ? quotaOf(v.quota ?? '') === 'bad'
            ? t('con.f.quotaBad')
            : ''
          : t('con.f.required')
      }
      onClose={onClose}
      onOk={async (v, reason) => {
        const q = quotaOf(v.quota ?? '');
        const n = await create.mutateAsync({
          name: v.name!.trim(),
          ownerName: v.ownerName!.trim(),
          ownerEmail: v.ownerEmail!.trim(),
          planCode: v.plan,
          ...(q !== null ? { vehicleQuota: q as number } : {}),
          reason,
        });
        onDone(n);
      }}
    />
  );
}
