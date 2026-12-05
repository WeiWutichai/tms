import {
  Badge,
  Button,
  DataTable,
  EmptyState,
  KpiCard,
  StatusTabs,
  statusOf,
  Toast,
  type Column,
} from '@tms/ui';
import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { formatDate, formatDateTime, formatMonth, useI18n } from '../../i18n';
import type { MessageKey } from '../../i18n/th';
import { PageHeader } from '../../shell/Header';
import { useMe } from '../../shell/AppShell';
import { tableLabels } from '../companies/CompanySample';
import { problemText } from '../master/problems';
import { useSessionState } from '../master/useCursorList';
import { SavedViewMenu } from '../views/SavedViewMenu';
import { pick, useSavedViews } from '../views/useSavedViews';
import { DrivingScoreDrawer } from './DrivingScoreDrawer';
import {
  kmText,
  one,
  scoreColor,
  shiftMonth,
  TABS,
  thisMonth,
  useDrivingScores,
  type DrivingScore,
  type Tab,
} from './useDrivingScores';

/** ต้นแบบ cM(): ตัวเลข 13px */
const MONO = { fontSize: 13, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } as const;
const DASH = <span style={{ color: '#3B424C' }}>—</span>;
const EMPTY_VIEW = { tab: 'all', who: '', tier: '' };
/** เลือกย้อนหลังได้ 12 เดือน (snapshot เก็บถาวร — จุด GPS ดิบเก็บ ≥ 90 วัน) */
const MONTHS_BACK = 12;
const TIER_LABEL: Record<NonNullable<DrivingScore['tier']>, MessageKey> = {
  good: 'dscore.tab.good',
  normal: 'dscore.tab.normal',
  poor: 'dscore.tab.poor',
};

/**
 * รถ → คะแนนการขับขี่ (P2-FLEET-DSCORE — spec/06 §13 FLT-M · ต้นแบบ TMS v4 `dscore` = kpisG('dscore') + specDs() + vPanelG 'dscore')
 * - การ์ด: คะแนนเฉลี่ย · ดีมาก (≥ 85) · ต้องปรับปรุง (< 70) (กดกรองแท็บ) · ขับต่อเนื่องเกิน 4 ชม.
 * - ตาราง: อันดับ · คนขับ · คะแนน (+ ต่างจากเดือนก่อน) · ขับเร็วเกินกำหนด · เบรกแรง · จอดติดเครื่อง · ขับต่อเนื่องเกิน 4 ชม. · ชั่วโมงขับ/วัน · ระดับ
 * - เบรกแรง/จอดติดเครื่อง = "—" (จุด GPS จากมือถือไม่มีข้อมูล — FLT-M §8 ห้ามแต่งตัวเลข)
 * - ส่วนที่ประกอบเพิ่ม/ต่าง [DECISION — lead 5 ธ.ค. 2569 spec/12 §3 แถว P2-FLEET-DSCORE]: ตัวเลือกเดือน (spec "เลือกเดือน")
 *   ในแถวเครื่องมือแบบหน้ารายงาน · ไม่มี bulk "ส่งผลคะแนนให้คนขับ" (FLT-244 คนขับเห็นคะแนนเมื่อ tenant เปิด ค่าเริ่มปิด · M9 ยังไม่มี)
 * - ลิงก์ `?ds=<dscr_…>` เปิด drawer
 */
export function DrivingScorePage() {
  const { t, lang } = useI18n();
  const me = useMe();
  const ys = (me.data?.tenant.yearStyle as 'BE' | 'CE') ?? 'BE';
  const [params, setParams] = useSearchParams();
  const current = thisMonth();
  const month = /^\d{4}-\d{2}$/.test(params.get('month') ?? '') ? params.get('month')! : current;
  const [tab, setTab] = useSessionState<Tab>('tms.dscore.tab', 'all');
  const [who, setWho] = useSessionState('tms.dscore.who', '');
  const [tier, setTier] = useSessionState('tms.dscore.tier', '');
  const [hidden, setHidden] = useSessionState<string[] | null>('tms.dscore.hidden', null);
  const [page, setPage] = useState({ index: 0, size: 10 });
  const views = useSavedViews({
    page: 'driving-score',
    state: { tab, who, tier },
    hidden,
    empty: EMPTY_VIEW,
    apply: (v) => {
      const x = pick(v.state, EMPTY_VIEW);
      setTab((TABS as readonly string[]).includes(x.tab) ? (x.tab as Tab) : 'all');
      setWho(x.who);
      setTier(x.tier);
      setHidden(v.hidden);
    },
  });
  const q = useDrivingScores(month);
  const [toast, setToast] = useState<string | null>(null);
  const open = params.get('ds');
  const setQuery = (next: Record<string, string>) =>
    setParams({ ...(month !== current ? { month } : {}), ...next });
  const openRow = (id: string) => setQuery({ ds: id });
  const closeRow = () => setQuery({});

  const d = q.data;
  const h = String((d?.continuousMaxMinutes ?? 240) / 60);
  const tierOf = (x: DrivingScore) => (x.tier ? t(TIER_LABEL[x.tier]) : '');
  const rows = useMemo(() => {
    const needle = who.trim().toLowerCase();
    return (d?.data ?? []).filter(
      (x) =>
        (tab === 'all' || x.tier === tab) &&
        (!tier || x.tier === tier) &&
        (!needle ||
          x.driver.name.toLowerCase().includes(needle) ||
          x.driver.code.toLowerCase().includes(needle)),
    );
  }, [d, tab, tier, who]);
  const shown = rows.slice(page.index * page.size, (page.index + 1) * page.size);
  const go = (index: number) => setPage((p) => ({ ...p, index }));
  const filtered = who.trim() !== '' || tier !== '';

  const columns: Column<DrivingScore>[] = [
    {
      key: 'rk',
      label: t('dscore.col.rk'),
      align: 'right',
      width: '1%',
      render: (x) => (
        <span
          style={{ ...MONO, color: '#3B424C' }}
          title={x.rank == null ? t('dscore.notRanked', { km: d?.minRankKm ?? 300 }) : undefined}
        >
          {x.rank ?? '—'}
        </span>
      ),
    },
    {
      key: 'n',
      label: t('dscore.col.n'),
      filter: { type: 'text', placeholder: t('table.search') },
      render: (x) => <span>{x.driver.name}</span>,
    },
    {
      key: 'sc',
      label: t('dscore.col.sc'),
      align: 'right',
      width: '1%',
      render: (x) => (
        <span style={{ whiteSpace: 'nowrap' }}>
          <span style={{ color: scoreColor(x.score) }}>{x.score ?? '—'}</span>
          {x.score != null && x.prevScore != null && (
            <span style={{ marginLeft: 6, color: '#B3322A', fontWeight: 500 }}>
              {t('dscore.delta', {
                d: `${x.score - x.prevScore >= 0 ? '+' : ''}${x.score - x.prevScore}`,
              })}
            </span>
          )}
        </span>
      ),
    },
    {
      key: 'sp',
      label: t('dscore.col.sp'),
      align: 'right',
      width: '1%',
      render: (x) => <span style={MONO}>{t('dscore.times', { n: x.speedingEvents })}</span>,
    },
    {
      key: 'hb',
      label: t('dscore.col.hb'),
      align: 'right',
      width: '1%',
      render: (x) =>
        x.harshBrakeEvents == null ? (
          DASH
        ) : (
          <span style={MONO}>{t('dscore.times', { n: x.harshBrakeEvents })}</span>
        ),
    },
    {
      key: 'idle',
      label: t('dscore.col.idle'),
      align: 'right',
      width: '1%',
      render: () => DASH,
    },
    {
      key: 'over4',
      label: t('dscore.col.over4', { h }),
      align: 'right',
      width: '1%',
      render: (x) =>
        x.continuousEvents ? (
          <span style={{ ...MONO, color: '#B3322A' }}>
            {t('dscore.times', { n: x.continuousEvents })}
          </span>
        ) : (
          DASH
        ),
    },
    {
      key: 'hrs',
      label: t('dscore.col.hrs'),
      align: 'right',
      width: '1%',
      render: (x) =>
        x.avgHoursPerDay == null ? (
          DASH
        ) : (
          <span style={MONO}>{t('dscore.hrs', { n: one(x.avgHoursPerDay) })}</span>
        ),
    },
    {
      key: 'st',
      label: t('dscore.col.st'),
      width: '1%',
      filter: {
        type: 'select',
        options: [
          { value: '', label: t('dscore.tab.all') },
          ...(['good', 'normal', 'poor'] as const).map((k) => ({
            value: k,
            label: t(TIER_LABEL[k]),
          })),
        ],
      },
      render: (x) => {
        const l = tierOf(x);
        if (!l) return DASH;
        const b = statusOf(l);
        return <Badge label={l} tone={b.tone} icon={b.icon} />;
      },
    },
  ];

  const kpiClick = (active: boolean) => (active ? t('fdoc.kpi.clear') : t('fdoc.kpi.click'));
  const pickTab = (k: Tab) => {
    setTab((cur) => (cur === k ? 'all' : k));
    go(0);
  };
  const monthText = (m: string) => formatMonth(m, lang, ys);
  const sub = d?.computedAt
    ? t('page.dscore.sub', { d: formatDateTime(d.computedAt, lang, ys), h })
    : t('page.dscore.subNone', { h });
  const counts = d?.counts;
  // ต้นแบบ: "ข้อมูล ณ <วันที่ซิงก์>" — ของจริง = วันที่คำนวณล่าสุด
  const asOf = d?.computedAt
    ? t('veh.kpi.asOf', { d: formatDate(new Date(d.computedAt), lang, ys) })
    : undefined;

  return (
    <>
      <PageHeader title={t('page.dscore.title')} sub={sub} />
      <div className="tms-kpis">
        <KpiCard
          label={t('dscore.kpi.avg')}
          tone="info"
          value={d?.summary.avgScore ?? '—'}
          sub={asOf}
        />
        <KpiCard
          label={t('dscore.kpi.good')}
          tone="ok"
          value={counts ? counts.good.toLocaleString('en-US') : '—'}
          sub={kpiClick(tab === 'good')}
          active={tab === 'good'}
          activeLabel={t('fdoc.kpi.on')}
          onClick={() => pickTab('good')}
        />
        <KpiCard
          label={t('dscore.kpi.poor')}
          tone="err"
          value={counts ? counts.poor.toLocaleString('en-US') : '—'}
          sub={kpiClick(tab === 'poor')}
          active={tab === 'poor'}
          activeLabel={t('fdoc.kpi.on')}
          onClick={() => pickTab('poor')}
        />
        <KpiCard
          label={t('dscore.kpi.cont', { h })}
          tone="warn"
          value={d ? t('dscore.times', { n: d.summary.continuousEvents }) : '—'}
          sub={asOf}
        />
      </div>
      <div className="tms-listbody">
        <StatusTabs
          value={tab}
          onChange={(k) => {
            setTab(k as Tab);
            go(0);
          }}
          items={TABS.map((k) => ({
            key: k,
            label: t(`dscore.tab.${k}` as MessageKey),
            ...(counts ? { count: (counts as Record<Tab, number>)[k] } : {}),
          }))}
        />
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 32 }}>
          <SavedViewMenu b={views} onToast={setToast} />
          {/* ตัวเลือกเดือน — select หน้าตาเป็นข้อความแบบหน้ารายงาน (ReportPage "งวด") */}
          <label style={{ marginLeft: 'auto', fontSize: 13, color: '#3B424C' }}>
            {t('dscore.month')}{' '}
            <select
              aria-label={t('dscore.monthLabel')}
              value={month}
              onChange={(e) => {
                const m = e.target.value;
                setParams(m === current ? {} : { month: m }, { replace: true });
                go(0);
              }}
              style={{
                border: 0,
                background: 'transparent',
                font: 'inherit',
                color: 'inherit',
                padding: 0,
                cursor: 'pointer',
              }}
            >
              {Array.from({ length: MONTHS_BACK }, (_, i) => shiftMonth(current, -i)).map((m) => (
                <option key={m} value={m}>
                  {monthText(m)}
                </option>
              ))}
            </select>
          </label>
          <span style={{ color: '#3B424C', fontSize: 13 }}>
            {d && t('table.total', { n: rows.length })}
          </span>
        </div>
        {q.isError ? (
          <EmptyState
            icon="circle-alert"
            title={t('dscore.loadError')}
            description={problemText(q.error, t) ?? ''}
            action={
              <Button variant="secondary" icon="refresh-cw" onClick={() => q.refetch()}>
                {t('cust.retry')}
              </Button>
            }
          />
        ) : (
          <DataTable
            columns={columns}
            rows={shown}
            rowId={(x) => x.id}
            activeId={open}
            loading={q.isLoading}
            labels={tableLabels(t)}
            filters={{ n: who, st: tier }}
            hiddenColumns={hidden}
            onHiddenColumnsChange={setHidden}
            onFilterChange={(k, v) => {
              if (k === 'n') setWho(v);
              if (k === 'st') setTier(v);
              go(0);
            }}
            onRowClick={(x) => openRow(x.id)}
            selectable={false}
            rowMenu={(x) => [
              { label: t('dscore.menu.view'), icon: 'eye', run: () => openRow(x.id) },
            ]}
            onExportCsv={false}
            empty={
              <EmptyState
                icon="gauge"
                title={t(d?.data.length ? 'table.emptyTitle' : 'dscore.empty')}
                description={t(d?.data.length ? 'table.noMatch' : 'dscore.emptyD')}
              />
            }
            page={{
              index: page.index,
              size: page.size,
              hasNext: (page.index + 1) * page.size < rows.length,
              visited: Math.max(1, Math.ceil(rows.length / page.size)),
              rowsOnPage: shown.length,
              ...(filtered ? {} : { total: rows.length }),
            }}
            onPageSize={(size) => setPage({ index: 0, size })}
            onNext={() => go(page.index + 1)}
            onPrev={() => go(Math.max(0, page.index - 1))}
            onGoto={go}
          />
        )}
        {/* FLT-241 กลุ่ม "ไม่ทราบคนขับ" — ต้นแบบไม่มี: กล่องเส้นประแบบ pmNote ใต้ตาราง (ไม่ใช่แถวในอันดับ) [DECISION spec/12 §3] */}
        {!q.isError && d?.unknownDriver && (
          <div
            data-testid="dscore-unknown"
            style={{
              border: '1px dashed #C9CDC3',
              borderRadius: 12,
              padding: '12px 16px',
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }}
          >
            <span style={{ fontWeight: 600 }}>{t('dscore.unknown.t')}</span>
            <span style={{ ...MONO, whiteSpace: 'normal' }}>
              {t('dscore.unknown.v', {
                t: d.unknownDriver.trips,
                km: kmText(d.unknownDriver.km),
                sp: d.unknownDriver.speedingEvents,
                h,
                c: d.unknownDriver.continuousEvents,
              })}
            </span>
            <span style={{ fontSize: 13, color: '#3B424C' }}>{t('dscore.unknown.d')}</span>
          </div>
        )}
      </div>
      {open && (
        <DrivingScoreDrawer
          id={open}
          row={d?.data.find((x) => x.id === open)}
          onClose={closeRow}
          onToast={setToast}
        />
      )}
      <Toast message={toast} onClose={() => setToast(null)} closeLabel={t('drawer.close')} />
    </>
  );
}
