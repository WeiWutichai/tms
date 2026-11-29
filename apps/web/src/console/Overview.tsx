import type { components } from '@tms/contracts';
import { useQuery } from '@tanstack/react-query';
import { Icon } from '@tms/ui';
import { useNavigate } from 'react-router-dom';
import { formatDateTime, formatMoney, TH_MONTHS, useI18n, type Lang } from '../i18n';
import { consoleApi, cunwrap, useSignupQueue } from './session';
import { TENANT_STATUS } from './Tenants';
import './overview.css';

type Overview = components['schemas']['PlatformOverviewDto'];

const STATUSES = Object.keys(TENANT_STATUS) as (keyof Overview['tenantsByStatus'])[];

/** "1,234" — ยอดเงินปัดเป็นบาท (ต้นแบบ T.num(Math.round(MRR))) จากสตริงทศนิยม ไม่แปลงเป็น float */
export function bahtRounded(amount: string): string {
  const neg = amount.startsWith('-');
  const [w = '0', f = '0'] = amount.replace('-', '').split('.');
  let n = BigInt(w);
  if (Number(f.padEnd(2, '0').slice(0, 2)) >= 50) n += 1n;
  return `${neg && n ? '-' : ''}${n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
}

/** "48k" — ป้ายบนแท่งกราฟ (ต้นแบบ T.num(Math.round(MRR * f / 1000)) + 'k') */
export function thousands(amount: string): string {
  const satang =
    BigInt(amount.replace('.', '').replace(/^-/, '')) * (amount.startsWith('-') ? -1n : 1n);
  const k = (satang + 50_000n) / 100_000n;
  return k.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** อัตรา x ÷ y เป็น % ทศนิยม 1 ตำแหน่ง (ไม่ใช่เงิน) · ตัวหาร 0 = "—" */
export function rate(paid: number, ended: number): string {
  if (!ended) return '—';
  return `${(Math.round((paid / ended) * 1000) / 10).toFixed(1)}%`;
}

function monthShort(period: string, lang: Lang): string {
  const m = Number(period.slice(5, 7)) - 1;
  if (lang === 'th') return TH_MONTHS[m] ?? period;
  return new Intl.DateTimeFormat(lang === 'zh' ? 'zh-CN' : 'en-GB', { month: 'short' }).format(
    new Date(Number(period.slice(0, 4)), m, 1),
  );
}

export function useOverview() {
  return useQuery({
    queryKey: ['console', 'overview'],
    queryFn: () => cunwrap(consoleApi.GET('/v1/platform/overview')),
    // snapshot ใหม่ทุกชั่วโมง — หน้าที่เปิดค้างไว้ดึงใหม่ทุก 5 นาที ให้ "ข้อมูล ณ" เดินตาม
    refetchInterval: 5 * 60_000,
  });
}

interface Kpi {
  l: string;
  v: string;
  c: string;
  s: string;
  to?: string;
  bar?: string;
}

/**
 * หน้า "ภาพรวม" (pg === 'ov' ในต้นแบบ TMS Platform Console) — P1-ST4-T01 · spec/01 §10.1
 * KPI 6 ใบ (คลิกได้ = มีแถบสีซ้าย) · กราฟ MRR 6 เดือน + ลูกค้าตามสถานะ · "ต้องจัดการวันนี้"
 * KPI มาจาก snapshot รายชั่วโมง (PLT-100) → หัวหน้า "ข้อมูล ณ …" · SUPPORT ไม่เห็น MRR (API คืน null)
 */
export function OverviewPage() {
  const { t, lang } = useI18n();
  const nav = useNavigate();
  const q = useOverview();
  const queue = useSignupQueue();
  const x = q.data;

  const kpis: Kpi[] = x
    ? [
        ...(x.mrr !== null
          ? [
              {
                l: t('con.ov.kpi.mrr'),
                v: t('con.fin.baht', { n: bahtRounded(x.mrr) }),
                c: '#13213F',
                s:
                  x.mrrChangePct !== null
                    ? t('con.ov.kpi.mrrSub', {
                        p: x.mrrChangePct.startsWith('-') ? x.mrrChangePct : `+${x.mrrChangePct}`,
                      })
                    : t('con.ov.kpi.mrrSubNone'),
              },
            ]
          : []),
        {
          l: t('con.ov.kpi.active'),
          v: String(x.tenantsByStatus.active),
          c: '#17733F',
          s: t('con.ov.kpi.activeSub', { n: x.tenantsTotal }),
          to: '/console/tenants?status=active',
          bar: '#17733F',
        },
        {
          l: t('con.ov.kpi.trial7'),
          v: String(x.trialsEnding7d),
          c: '#8F5500',
          s: t('con.ov.kpi.trial7Sub'),
          to: '/console/tenants?status=trialing&trialEnds=7d',
          bar: '#8F5500',
        },
        {
          l: t('con.ov.kpi.conv'),
          v: rate(x.conversion90.paid, x.conversion90.ended),
          c: '#101418',
          s: t('con.ov.kpi.convSub', {
            e: x.conversion90.ended,
            p: x.conversion90.paid,
            r: rate(x.conversion30.paid, x.conversion30.ended),
          }),
        },
        {
          l: t('con.ov.kpi.veh'),
          v: x.activeVehicles.toLocaleString('en-US'),
          c: '#2257C4',
          s: t('con.ov.kpi.vehSub'),
        },
        {
          l: t('con.ov.kpi.due'),
          v: t('con.fin.baht', { n: formatMoney(x.overdue.amount) }),
          c: '#B3322A',
          s: t('con.ov.kpi.dueSub', { n: x.overdue.tenants }),
          to: '/console/finance',
          bar: '#B3322A',
        },
      ]
    : [];

  // กราฟ: ความสูงตามสัดส่วนของแท่งสูงสุด (ต้นแบบ f × 150px) · แท่งล่าสุด #2257C4 ที่เหลือ #9DB6E3
  const series = x?.mrrSeries ?? [];
  const max = series.reduce((m, p) => {
    const v = BigInt(p.amount.replace('.', ''));
    return v > m ? v : m;
  }, 0n);
  const bars = series.map((p, i) => {
    const v = BigInt(p.amount.replace('.', ''));
    return {
      l: monthShort(p.period, lang),
      v: t('con.ov.chart.k', { n: thousands(p.amount) }),
      h: max > 0n ? `${Number((v * 15000n) / max) / 100}px` : '0px',
      c: i === series.length - 1 ? '#2257C4' : '#9DB6E3',
      period: p.period,
    };
  });

  const pend = (queue.data?.data ?? []).filter((r) => r.status === 'pending');
  const qErr = queue.isError;
  const dup = pend.filter((r) => r.check === 'duplicate').length;
  const nf = pend.filter((r) => r.check === 'not_found').length;
  const names = (l: { name: string }[]) =>
    l.length ? l.map((n) => n.name).join(', ') : t('con.ov.todo.none');
  const todo: {
    i: string;
    t: string;
    d: string;
    to?: string;
    bg: string;
    c: string;
  }[] = x
    ? [
        {
          i: 'user-check',
          t: t('con.ov.todo.q', { n: qErr ? '—' : pend.length }),
          d: qErr
            ? t('con.ov.todo.qErr')
            : [
                dup ? t('con.ov.todo.qDup', { n: dup }) : '',
                nf ? t('con.ov.todo.qNf', { n: nf }) : '',
              ]
                .filter(Boolean)
                .join(' · ') || (pend.length ? '' : t('con.ov.todo.none')),
          to: '/console/queue',
          bg: '#E9F0FA',
          c: '#2257C4',
        },
        {
          // P1-ST3-T04 คิวตรวจสลิปยังไม่เปิด [DECISION spec/12 §3] — แสดงแถวตามต้นแบบแต่กดไม่ได้
          i: 'receipt',
          t: t('con.ov.todo.slip', { n: x.todo.slipsPending ?? 0 }),
          d: x.todo.slipsPending === null ? t('con.nav.soon') : '',
          to: x.todo.slipsPending === null ? undefined : '/console/finance',
          bg: '#FCF0DC',
          c: '#8F5500',
        },
        {
          i: 'flask-conical',
          t: t('con.ov.todo.trial', { n: x.todo.trialsTomorrow.length }),
          d: names(x.todo.trialsTomorrow),
          to: '/console/tenants?status=trialing&trialEnds=tomorrow',
          bg: '#E9F0FA',
          c: '#2257C4',
        },
        {
          i: 'circle-alert',
          t: t('con.ov.todo.ro', { n: x.todo.readOnlyNew.length }),
          d: names(x.todo.readOnlyNew),
          to: '/console/tenants?status=read_only',
          bg: '#FBE9E7',
          c: '#B3322A',
        },
        {
          i: 'plug',
          t: t('con.ov.todo.conn', { n: x.todo.connectorsFailed.count }),
          d: x.todo.connectorsFailed.tenants.join(', ') || t('con.ov.todo.none'),
          to: '/console/connectors',
          bg: '#FBE9E7',
          c: '#B3322A',
        },
      ]
    : [];

  return (
    <>
      <div className="con-title">
        <div style={{ flex: 1, minWidth: 260 }}>
          <h1>{t('con.nav.ov')}</h1>
          <p>
            {x ? t('con.ov.asOf', { d: formatDateTime(x.asOf, lang) }) : ' '}
            {x?.stale ? ` · ${t('con.ov.stale')}` : ''}
          </p>
        </div>
      </div>
      {q.isError && <div className="con-empty">{t('con.loadFailed')}</div>}
      {q.isLoading && (
        <div className="con-kpis" aria-hidden="true">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="con-kpi">
              <span className="con-skel" style={{ width: 90 }} />
              <span className="con-skel" style={{ width: 120, height: 28, margin: '6px 0' }} />
              <span className="con-skel" style={{ width: 140 }} />
            </div>
          ))}
        </div>
      )}
      {x && (
        <>
          <div className="con-kpis">
            {kpis.map((k) => (
              <button
                key={k.l}
                type="button"
                className={`con-kpi${k.to ? ' con-kpi--link' : ''}`}
                onClick={k.to ? () => nav(k.to!) : undefined}
                tabIndex={k.to ? undefined : -1}
              >
                <span className="con-kpi__bar" style={{ background: k.bar ?? 'transparent' }} />
                <span className="con-kpi__l">
                  {k.bar && <span className="con-kpi__dot" style={{ background: k.bar }} />}
                  {k.l}
                </span>
                <span className="con-kpi__v" style={{ color: k.c }}>
                  {k.v}
                </span>
                <span className="con-kpi__s" title={k.s}>
                  {k.s}
                </span>
              </button>
            ))}
          </div>
          <div className="con-ov">
            <section className="con-ov__chart">
              {x.mrr !== null && (
                <>
                  <div className="con-ov__head">
                    <h2>{t('con.ov.chart.t')}</h2>
                    <span>{t('con.ov.chart.sub')}</span>
                  </div>
                  <div className="con-ov__bars" role="img" aria-label={t('con.ov.chart.t')}>
                    {bars.map((b) => (
                      <div key={b.period} className="con-ov__col" data-period={b.period}>
                        <span className="con-ov__v">{b.v}</span>
                        <div className="con-ov__bar" style={{ height: b.h, background: b.c }} />
                      </div>
                    ))}
                  </div>
                  <div className="con-ov__labels">
                    {bars.map((b) => (
                      <span key={b.period}>{b.l}</span>
                    ))}
                  </div>
                </>
              )}
              <div className={`con-ov__status${x.mrr === null ? ' con-ov__status--top' : ''}`}>
                {STATUSES.map((s) => {
                  const b = TENANT_STATUS[s]!;
                  return (
                    <button
                      key={s}
                      type="button"
                      className="con-ov__st"
                      onClick={() => nav(`/console/tenants?status=${s}`)}
                    >
                      <span className="con-badge" style={{ background: b.bg, color: b.c }}>
                        <Icon n={b.i} s={12} strokeWidth={1.8} />
                        {t(b.k)}
                      </span>
                      <span className="con-ov__n">{x.tenantsByStatus[s]}</span>
                    </button>
                  );
                })}
              </div>
            </section>
            <section className="con-ov__todo">
              <div className="con-ov__todoHead">
                <h2>{t('con.ov.todo.t')}</h2>
              </div>
              {todo.map((a) => (
                <button
                  key={a.i}
                  type="button"
                  className="con-ov__item"
                  disabled={!a.to}
                  onClick={a.to ? () => nav(a.to!) : undefined}
                >
                  <span className="con-ov__ico" style={{ background: a.bg, color: a.c }}>
                    <Icon n={a.i} s={16} strokeWidth={1.8} />
                  </span>
                  <span className="con-ov__txt">
                    <span className="con-ov__tt">{a.t}</span>
                    <span className="con-ov__td">{a.d}</span>
                  </span>
                  {a.to && (
                    <Icon n="chevron-right" s={16} strokeWidth={1.8} style={{ color: '#59606B' }} />
                  )}
                </button>
              ))}
            </section>
          </div>
        </>
      )}
    </>
  );
}
