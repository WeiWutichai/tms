import {
  Button,
  DataTable,
  EmptyState,
  KpiCard,
  StatusDot,
  StatusTabs,
  Toast,
  type Column,
} from '@tms/ui';
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError } from '../../api';
import { formatDate, useI18n } from '../../i18n';
import type { MessageKey } from '../../i18n/th';
import { can } from '../../nav';
import { PageHeader } from '../../shell/Header';
import { useMe } from '../../shell/AppShell';
import { tableLabels } from '../companies/CompanySample';
import { problemText } from '../master/problems';
import { useSessionState } from '../master/useCursorList';
import { vehPlate } from '../vehicles/useVehicles';
import { SavedViewMenu } from '../views/SavedViewMenu';
import { pick, useSavedViews } from '../views/useSavedViews';
import { CreateDvirDrawer, OverrideDialog } from './DvirDialogs';
import { DvirDrawer, hm } from './DvirDrawer';
import {
  DVR_TABS,
  dvrFilter,
  resKey,
  resOf,
  tabFn,
  useDvir,
  useDvirAction,
  useDvirDaily,
  type DvirReport,
  type DvirRow,
  type DvrFilters,
  type DvrTab,
} from './useDvir';

const EMPTY_FILTERS: DvrFilters = { plate: '', driver: '', res: '' };
const EMPTY_VIEW = { tab: 'all', ...EMPTY_FILTERS };
const num = (n: number) => n.toLocaleString('th-TH');
const cell = { color: '#101418', whiteSpace: 'nowrap' } as const;
const sub = { color: '#3B424C', whiteSpace: 'nowrap' } as const;

/**
 * รถ → ผลตรวจรถก่อนออก (P2D-ST7-T01; docs/04 E2 M7 + B2 ส่วน 9, docs/01 §3.9) — ต้นแบบ TMS v4 specDvr() + kpisG('dvr') +
 * actions dvr + vPanelG kind dvr + cfDvr + dvrWo
 * - 1 แถวต่อรถบริษัทของวันนี้ (`GET /v1/dvir-reports/daily`) · การ์ด: ตรวจแล้ววันนี้ · ไม่ผ่าน · ข้อบกพร่องค้าง · ยังไม่ตรวจ
 * - "แจ้งเตือนคนขับ" (เมนูแถว/เลือกหลายแถว) ซ่อน — ยังไม่มีช่องทางแจ้งเตือนไปแอปคนขับ (push = งานแอปคนขับ) [DECISION spec/12 §3]
 * - ข้อวิกฤตไม่ผ่าน "ห้ามจ่ายงาน" ของต้นแบบ → ไม่บล็อก + อนุญาตออกรถด้วยเหตุผล (docs/04 E2 M7 · DR-04) [DECISION spec/12 §3]
 * - ลิงก์ `?dvr=<dvir_…>` เปิด drawer · `?new=<veh_…>` เปิดฟอร์มบันทึกแทนคนขับ
 */
export function DvirPage() {
  const { t, lang } = useI18n();
  const me = useMe();
  const scopes = me.data?.scopes ?? [];
  const canWrite = can(scopes, 'work-orders:write');
  const ys = (me.data?.tenant.yearStyle as 'BE' | 'CE') ?? 'BE';
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [filters, setFilters] = useSessionState<DvrFilters>('tms.dvr.filters', EMPTY_FILTERS);
  const [tab, setTab] = useSessionState<DvrTab>('tms.dvr.tab', 'all');
  const [hidden, setHidden] = useSessionState<string[] | null>('tms.dvr.hidden', null);
  const [pg, setPg] = useState({ index: 0, size: 50 });
  const views = useSavedViews({
    page: 'dvir',
    state: { tab, ...filters },
    hidden,
    empty: EMPTY_VIEW,
    apply: (v) => {
      const { tab: k, ...f } = pick(v.state, EMPTY_VIEW);
      setTab(DVR_TABS.includes(k as DvrTab) ? (k as DvrTab) : 'all');
      setFilters(f);
      setHidden(v.hidden);
    },
  });
  const daily = useDvirDaily();
  const all = daily.data?.rows ?? [];
  const sum = daily.data?.summary;
  const rows = dvrFilter(all, tab, filters);
  const [toast, setToast] = useState<string | null>(null);
  const [creating, setCreating] = useState<false | { vehicleId: string | null }>(false);
  const [dtab, setDtab] = useState('sum');
  const [asking, setAsking] = useState<null | 'override'>(null);
  const openId = params.get('dvr');
  const one = useDvir(openId);
  const act = useDvirAction();
  const r = one.data ?? null;

  useEffect(() => {
    const n = params.get('new');
    if (n && canWrite) {
      setCreating({ vehicleId: n.startsWith('veh_') ? n : null });
      params.delete('new');
      setParams(params, { replace: true });
    }
  }, [params, canWrite]);
  // เปลี่ยนแท็บ/ตัวกรอง → กลับหน้าแรก
  useEffect(() => setPg((p) => ({ ...p, index: 0 })), [tab, filters]);

  const openDvr = (id: string) => {
    setDtab('sum');
    setParams({ dvr: id });
  };
  const closeDvr = () => {
    setAsking(null);
    act.reset();
    setParams({});
  };
  const openWoPage = (id: string) => navigate(`/fleet/work-orders?wo=${id}`);
  const setF = (k: keyof DvrFilters, v: string) => setFilters((f) => ({ ...f, [k]: v }));
  const onErr = (e: unknown) => {
    if (e instanceof ApiError && e.problem.status === 412) {
      setAsking(null);
      setToast(t('dvr.stale'));
      void one.refetch();
    } else setToast(problemText(e, t) ?? t('dvr.loadError'));
  };
  const openWo = (x: DvirReport) =>
    act.mutate(
      { r: x, action: 'work-order', body: {} },
      {
        onSuccess: (y) =>
          setToast(t('dvr.done.wo', { no: y.workOrder?.woNo ?? '', p: vehPlate(t, y.vehicle) })),
        onError: onErr,
      },
    );
  /** เปิดใบสั่งซ่อมจากเมนูแถว — โหลดใบก่อน (ต้องใช้ version ล่าสุด) */
  const openWoFromRow = (x: DvirRow) => {
    if (!x.report) return;
    openWo(x.report);
  };

  const columns: Column<DvirRow>[] = [
    {
      key: 'plate',
      label: t('dvr.col.p'),
      width: '1%',
      filter: { type: 'text', placeholder: t('table.search') },
      render: (x) => (
        <span className="tms-num" style={cell}>
          {vehPlate(t, x.vehicle)}
        </span>
      ),
    },
    {
      key: 'driver',
      label: t('dvr.col.drv'),
      filter: { type: 'text', placeholder: t('table.search') },
      // ต้นแบบ cfDvr: บันทึกแทน → "ชื่อ (บันทึกแทนโดย …)"
      render: (x) => (
        <span style={x.driver ? cell : sub}>
          {x.report?.recordedVia === 'WEB'
            ? t('dvr.byProxy', { d: x.driver?.name ?? '—', u: x.report.recordedBy?.name ?? '—' })
            : (x.driver?.name ?? '—')}
        </span>
      ),
    },
    {
      key: 'at',
      label: t('dvr.col.at'),
      width: '1%',
      render: (x) =>
        x.report ? (
          <span style={cell}>{t('dvr.time', { t: hm(x.report.inspectedAt) })}</span>
        ) : (
          <span style={sub}>—</span>
        ),
    },
    {
      key: 'res',
      label: t('dvr.col.res'),
      width: '1%',
      filter: {
        type: 'select',
        options: [
          { value: '', label: t('table.all') },
          ...(['PASS', 'FAIL', 'NONE'] as const).map((k) => ({ value: k, label: t(resKey(k)) })),
        ],
      },
      render: (x) => <StatusDot label={t(resKey(resOf(x)))} />,
    },
    {
      key: 'defs',
      label: t('dvr.col.defs'),
      render: (x) => {
        const d = x.report?.defectCount ?? 0;
        const crit = (x.report?.criticalDefectCount ?? 0) > 0;
        return d ? (
          <span style={{ ...cell, color: crit ? '#B3322A' : '#8F5500' }}>
            {t(crit ? 'dvr.nDefCrit' : 'dvr.nDef', { n: d })}
          </span>
        ) : (
          <span style={sub}>—</span>
        );
      },
    },
    {
      key: 'ph',
      label: t('dvr.col.ph'),
      width: '1%',
      render: (x) =>
        x.report?.photoCount ? (
          <span style={sub}>{t('dvr.nPhoto', { n: x.report.photoCount })}</span>
        ) : (
          <span style={sub}>—</span>
        ),
    },
    {
      key: 'wo',
      label: t('dvr.col.wo'),
      width: '1%',
      render: (x) =>
        x.report?.workOrder ? (
          <span className="tms-num" style={{ ...cell, color: '#2257C4', fontWeight: 500 }}>
            {x.report.workOrder.woNo}
          </span>
        ) : x.report?.defectsOpen ? (
          <span style={{ ...cell, color: '#8F5500' }}>{t('dvr.unfixed')}</span>
        ) : (
          <span style={sub}>—</span>
        ),
    },
  ];

  const filtered = Object.values(filters).some((v) => v !== '');
  const tabCount = (k: DvrTab) => all.filter(tabFn[k]).length;
  const asOf = t('veh.kpi.asOf', { d: formatDate(new Date(), lang, ys) });
  const start = pg.index * pg.size;
  const pageRows = rows.slice(start, start + pg.size);

  return (
    <>
      <PageHeader
        title={t('page.dvr.title')}
        sub={t('page.dvr.sub')}
        actions={
          canWrite ? (
            <Button variant="primary" icon="plus" onClick={() => setCreating({ vehicleId: null })}>
              {t('dvr.new')}
            </Button>
          ) : null
        }
      />
      <div className="tms-kpis">
        <KpiCard
          label={t('dvr.kpi.done')}
          value={sum ? `${num(sum.inspected)}/${num(sum.vehicles)}` : '—'}
          sub={asOf}
        />
        <KpiCard
          label={t('dvr.kpi.fail')}
          tone="err"
          value={sum ? num(sum.failed) : '—'}
          sub={t('veh.kpi.click')}
          active={tab === 'fail'}
          onClick={() => setTab('fail')}
        />
        <KpiCard
          label={t('dvr.kpi.open')}
          tone="warn"
          value={sum ? num(sum.openDefects) : '—'}
          sub={t('veh.kpi.click')}
          active={tab === 'open'}
          onClick={() => setTab('open')}
        />
        <KpiCard
          label={t('dvr.kpi.nd')}
          value={sum ? num(sum.notInspected) : '—'}
          sub={t('veh.kpi.click')}
          active={tab === 'nd'}
          onClick={() => setTab('nd')}
        />
      </div>
      <div className="tms-listbody">
        <StatusTabs
          value={tab}
          onChange={(k) => setTab(k as DvrTab)}
          items={DVR_TABS.map((k) => ({
            key: k,
            label: t(`dvr.tab.${k}` as MessageKey),
            ...(daily.data ? { count: tabCount(k) } : {}),
          }))}
        />
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 32 }}>
          <SavedViewMenu b={views} onToast={setToast} />
          <span style={{ marginLeft: 'auto', color: '#3B424C', fontSize: 13 }}>
            {daily.data && t('table.total', { n: rows.length })}
          </span>
        </div>
        {daily.isError ? (
          <EmptyState
            icon="circle-alert"
            title={t('dvr.loadError')}
            description={problemText(daily.error, t) ?? ''}
            action={
              <Button variant="secondary" icon="refresh-cw" onClick={() => daily.refetch()}>
                {t('acc.retry')}
              </Button>
            }
          />
        ) : (
          <DataTable
            columns={columns}
            rows={daily.isLoading ? [] : pageRows}
            rowId={(x) => x.vehicle.id}
            activeId={r ? r.vehicle.id : null}
            loading={daily.isLoading}
            labels={tableLabels(t)}
            filters={{ plate: filters.plate, driver: filters.driver, res: filters.res }}
            hiddenColumns={hidden}
            onHiddenColumnsChange={setHidden}
            onFilterChange={(k, v) => setF(k as keyof DvrFilters, v)}
            onRowClick={(x) =>
              x.report ? openDvr(x.report.id) : canWrite && setCreating({ vehicleId: x.vehicle.id })
            }
            selectable={false}
            rowMenu={(x) => [
              ...(x.report
                ? [{ label: t('dvr.menu.view'), icon: 'eye', run: () => openDvr(x.report!.id) }]
                : []),
              ...(canWrite && x.report?.actions.includes('open_work_order')
                ? [{ label: t('dvr.act.openWo'), icon: 'wrench', run: () => openWoFromRow(x) }]
                : []),
              ...(canWrite && !x.report
                ? [
                    {
                      label: t('dvr.new'),
                      icon: 'plus',
                      run: () => setCreating({ vehicleId: x.vehicle.id }),
                    },
                  ]
                : []),
            ]}
            onExportCsv={false}
            empty={
              filtered || tab !== 'all' ? (
                <EmptyState
                  icon="search-x"
                  title={t('table.emptyTitle')}
                  description={t('table.noMatch')}
                />
              ) : (
                <EmptyState
                  icon="clipboard-check"
                  title={t('dvr.emptyTitle')}
                  description={t('dvr.emptyDesc')}
                />
              )
            }
            page={{
              index: pg.index,
              size: pg.size,
              hasNext: start + pg.size < rows.length,
              visited: Math.max(1, Math.ceil(rows.length / pg.size)),
              rowsOnPage: daily.isLoading ? 0 : pageRows.length,
              total: rows.length,
            }}
            onPageSize={(size) => setPg({ index: 0, size })}
            onNext={() => setPg((p) => ({ ...p, index: p.index + 1 }))}
            onPrev={() => setPg((p) => ({ ...p, index: Math.max(0, p.index - 1) }))}
            onGoto={(index) => setPg((p) => ({ ...p, index }))}
          />
        )}
      </div>
      {r && (
        <DvirDrawer
          r={r}
          tab={dtab}
          onTab={setDtab}
          canWrite={canWrite}
          busy={act.isPending}
          onClose={closeDvr}
          onOpenWo={() => openWo(r)}
          onOverride={() => {
            act.reset();
            setAsking('override');
          }}
          onWo={openWoPage}
          onVehicle={() => navigate(`/fleet/vehicles/${r.vehicle.id}`)}
        />
      )}
      {r && asking === 'override' && (
        <OverrideDialog
          r={r}
          busy={act.isPending}
          error={act.error}
          onClose={() => setAsking(null)}
          onOk={(reason) =>
            act.mutate(
              { r, action: 'override', body: { reason } },
              {
                onSuccess: () => {
                  setAsking(null);
                  setToast(t('dvr.done.override', { p: vehPlate(t, r.vehicle) }));
                },
                onError: (e) => {
                  if (e instanceof ApiError && e.problem.status === 412) onErr(e);
                },
              },
            )
          }
        />
      )}
      {creating && (
        <CreateDvirDrawer
          open
          rows={all}
          vehicleId={creating.vehicleId}
          onClose={() => setCreating(false)}
          onSaved={(x) => {
            setCreating(false);
            setToast(
              t(x.result === 'FAIL' ? 'dvr.done.createdFail' : 'dvr.done.created', {
                p: vehPlate(t, x.vehicle),
                res: t(resKey(x.result === 'FAIL' ? 'FAIL' : 'PASS')),
                wo: x.workOrder?.woNo ?? '',
              }),
            );
            openDvr(x.id);
          }}
        />
      )}
      <Toast message={toast} onClose={() => setToast(null)} closeLabel={t('drawer.close')} />
    </>
  );
}
