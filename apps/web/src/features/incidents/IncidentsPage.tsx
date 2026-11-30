import {
  Button,
  DataTable,
  EmptyState,
  KpiCard,
  StatusTabs,
  Tag,
  Toast,
  type Column,
} from '@tms/ui';
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError } from '../../api';
import { formatDate, formatMoney, useI18n } from '../../i18n';
import { can } from '../../nav';
import { PageHeader } from '../../shell/Header';
import { useMe } from '../../shell/AppShell';
import { tableLabels } from '../companies/CompanySample';
import { problemText } from '../master/problems';
import { listTotal, useSessionState } from '../master/useCursorList';
import { money } from '../rate-cards/rateFormat';
import { vehPlate } from '../vehicles/useVehicles';
import { SavedViewMenu } from '../views/SavedViewMenu';
import { pick, useSavedViews } from '../views/useSavedViews';
import {
  ClaimActDrawer,
  CreateIncidentDrawer,
  FileClaimDrawer,
  SummaryDrawer,
  type ClaimAct,
} from './IncidentDialogs';
import { AccBadge, IncidentDrawer, partyText, useAccTime } from './IncidentDrawer';
import {
  ACC_SOURCES,
  ACC_STAGES,
  ACC_TABS,
  accQuery,
  faultKey,
  sevKey,
  sourceKey,
  stageKey,
  typeKey,
  useIncident,
  useIncidentAction,
  useIncidentList,
  useIncidentSummary,
  type AccAction,
  type AccFilters,
  type AccTab,
  type Incident,
} from './useIncidents';

const EMPTY_FILTERS: AccFilters = { incidentNo: '', source: '', plate: '', driver: '', stage: '' };
const EMPTY_VIEW = { tab: 'all', ...EMPTY_FILTERS };
const num = (n: number) => n.toLocaleString('th-TH');
/** ยอดเงินบนการ์ด (รูปเดียวกับการ์ดเงินหน้าอื่น) · ยาวเกินการ์ด → ตัวเล็กลงแทนการตัด */
const kpiMoney = (v: string) => {
  const s = money(v);
  return s.length > 12 ? <span style={{ fontSize: s.length > 15 ? 18 : 22 }}>{s}</span> : s;
};
const cell = { color: '#101418', whiteSpace: 'nowrap' } as const;
const sub = { color: '#3B424C', whiteSpace: 'nowrap' } as const;
const clip = { overflow: 'hidden', textOverflow: 'ellipsis' } as const;

/** ฟอร์มที่เปิดอยู่ (ต้นแบบ cf) */
type Asking = null | 'claim' | 'sum' | ClaimAct;

/**
 * รถ → อุบัติเหตุและเคลม (P2D-ST5-T02; docs/04 B2 ส่วน 8, docs/01 §3.8 `incident`, spec/06 FLT-K) — ต้นแบบ TMS v4 specAcc() +
 * kpisG('acc') + actions acc + vPanel kind acc + openAcc/openClaim/claimAct/openAccSum · ส่วนที่แอปคนขับต้องใช้ (plan/14 DR-23)
 * - การ์ด: เคสเปิดอยู่ · ยอดเคลมรวม · ได้รับจากประกัน · ส่วนที่เราจ่ายเอง (แทน "หักคนขับ" — ไม่ทำการหักเงินคนขับ) [DECISION spec/12 §3]
 * - แท็บตามขั้น (แจ้งเหตุ · ยื่นเคลม · ประกันอนุมัติ · ซ่อม · ปิด) — ไม่มีแท็บ/แถว "สัญญาณรอยืนยัน" (ยังไม่มี GPS)
 * - "จำลองแจ้งจากแอปคนขับ" (ปุ่มสาธิต) → "เคสจากแอปคนขับ" = กรองที่มาแอปคนขับ [DECISION spec/12 §3]
 * - ลิงก์จากโปรไฟล์รถ/ใบสั่งซ่อม: `?new=<veh_…>[&wo=<wo_…>]` เปิดฟอร์มแจ้งเหตุ · `?acc=<inc_…>` เปิด drawer
 */
export function IncidentsPage() {
  const { t, lang } = useI18n();
  const me = useMe();
  const scopes = me.data?.scopes ?? [];
  const canWrite = can(scopes, 'incidents:write');
  const canWo = can(scopes, 'work-orders:write');
  const ys = (me.data?.tenant.yearStyle as 'BE' | 'CE') ?? 'BE';
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const tm = useAccTime();
  const [filters, setFilters] = useSessionState<AccFilters>('tms.acc.filters', EMPTY_FILTERS);
  const [tab, setTab] = useSessionState<AccTab>('tms.acc.tab', 'all');
  const [hidden, setHidden] = useSessionState<string[] | null>('tms.acc.hidden', null);
  const views = useSavedViews({
    page: 'incidents',
    state: { tab, ...filters },
    hidden,
    empty: EMPTY_VIEW,
    apply: (v) => {
      const { tab: k, ...f } = pick(v.state, EMPTY_VIEW);
      setTab(ACC_TABS.includes(k as AccTab) ? (k as AccTab) : 'all');
      setFilters(f);
      setHidden(v.hidden);
    },
  });
  const query = accQuery(tab, filters);
  const list = useIncidentList(query, 'tms.acc.page');
  const summary = useIncidentSummary();
  const sum = summary.data;
  const [toast, setToast] = useState<string | null>(null);
  const [creating, setCreating] = useState<false | { vehicleId: string | null; wo: string | null }>(
    false,
  );
  const [dtab, setDtab] = useState('sum');
  const [asking, setAsking] = useState<Asking>(null);
  const openId = params.get('acc');
  const one = useIncident(openId);
  const act = useIncidentAction();
  const i = one.data ?? null;

  // ลิงก์จากโปรไฟล์รถ / ใบสั่งซ่อม: ?new=<veh_…>&wo=<wo_…> หรือ ?new=1 → เปิดฟอร์มแจ้งเหตุ
  useEffect(() => {
    const n = params.get('new');
    if (n && canWrite) {
      setCreating({ vehicleId: n.startsWith('veh_') ? n : null, wo: params.get('wo') });
      params.delete('new');
      params.delete('wo');
      setParams(params, { replace: true });
    }
  }, [params, canWrite]);

  const openAcc = (id: string) => {
    setDtab('sum');
    setParams({ acc: id });
  };
  const closeAcc = () => {
    setAsking(null);
    act.reset();
    setParams({});
  };
  const openWo = (id: string) => navigate(`/fleet/work-orders?wo=${id}`);
  const setF = (k: keyof AccFilters, v: string) => setFilters((f) => ({ ...f, [k]: v }));

  const run = (x: Incident, action: AccAction, body: object, done: string) =>
    act.mutate(
      { i: x, action, body },
      {
        onSuccess: () => {
          setAsking(null);
          setToast(done);
        },
        onError: (e) => {
          // คนอื่นเปลี่ยนก่อน → โหลดเคสใหม่ (ไม่ทำซ้ำเอง)
          if (e instanceof ApiError && e.problem.status === 412) {
            setAsking(null);
            setToast(t('acc.stale'));
            void one.refetch();
          }
        },
      },
    );

  const columns: Column<Incident>[] = [
    {
      key: 'incidentNo',
      label: t('acc.col.no'),
      width: '1%',
      filter: { type: 'text', placeholder: t('table.search') },
      render: (x) => (
        <span className="tms-num" style={{ ...cell, color: '#2257C4', fontWeight: 500 }}>
          {x.incidentNo}
        </span>
      ),
    },
    {
      key: 'source',
      label: t('acc.col.src'),
      width: '1%',
      filter: {
        type: 'select',
        options: [
          { value: '', label: t('table.all') },
          ...ACC_SOURCES.map((k) => ({ value: k, label: t(sourceKey(k)) })),
        ],
      },
      render: (x) => <Tag>{t(sourceKey(x.source))}</Tag>,
    },
    {
      key: 'at',
      label: t('acc.col.at'),
      width: '1%',
      render: (x) => (
        <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.4 }}>
          <span style={cell}>{formatDate(new Date(x.occurredAt), lang, ys)}</span>
          <span style={sub}>{t('acc.time', { t: tm(x.occurredAt) })}</span>
        </div>
      ),
    },
    {
      key: 'plate',
      label: t('acc.col.plate'),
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
      label: t('acc.col.drv'),
      filter: { type: 'text', placeholder: t('table.search') },
      render: (x) => (
        <span style={{ ...(x.driver ? cell : sub), ...clip, display: 'block', maxWidth: 160 }}>
          {x.driver?.name ?? '—'}
        </span>
      ),
    },
    {
      key: 'loc',
      label: t('acc.col.loc'),
      render: (x) => (
        <span title={x.locationText} style={{ ...cell, ...clip, display: 'block', maxWidth: 220 }}>
          {x.locationText}
        </span>
      ),
    },
    {
      key: 'party',
      label: t('acc.col.party'),
      render: (x) => {
        const head = [t(typeKey(x.incidentType)), x.severity ? t(sevKey(x.severity)) : null]
          .filter(Boolean)
          .join(' · ');
        const p = partyText(t, x);
        return (
          <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.4, maxWidth: 260 }}>
            <span style={{ ...cell, ...clip }}>{head}</span>
            <span title={p} style={{ ...sub, ...clip }}>
              {p}
            </span>
          </div>
        );
      },
    },
    {
      key: 'amt',
      label: t('acc.col.amt'),
      width: '1%',
      align: 'right',
      render: (x) => (
        <span className="tms-num" style={x.claim.claimAmount ? cell : { ...sub, color: '#59606B' }}>
          {x.claim.claimAmount ? formatMoney(x.claim.claimAmount) : '—'}
        </span>
      ),
    },
    {
      key: 'fault',
      label: t('acc.col.fault'),
      width: '1%',
      render: (x) => (
        <span style={{ ...cell, color: x.atFault === 'US' ? '#B3322A' : '#101418' }}>
          {x.atFault ? t(faultKey(x.atFault)) : t('acc.fault.none')}
        </span>
      ),
    },
    {
      key: 'stage',
      label: t('acc.col.st'),
      width: '1%',
      filter: {
        type: 'select',
        options: [
          { value: '', label: t('table.all') },
          ...ACC_STAGES.map((s) => ({ value: s, label: t(stageKey(s)) })),
        ],
      },
      render: (x) => <AccBadge i={x} />,
    },
  ];

  const filtered = Object.values(filters).some((v) => v !== '');
  const tabCount = (k: AccTab): number | undefined =>
    !sum
      ? undefined
      : (
          {
            all: sum.total,
            REPORTED: sum.reported,
            CLAIM_FILED: sum.claimFiled,
            INSURER_APPROVED: sum.insurerApproved,
            REPAIRING: sum.repairing,
            CLOSED: sum.closed,
          } as const
        )[k];
  const shownTotal = listTotal(list, filters, [], tabCount(tab));
  const asOf = t('veh.kpi.asOf', { d: formatDate(new Date(), lang, ys) });
  const fromApp = filters.source === 'DRIVER_APP';

  return (
    <>
      <PageHeader
        title={t('page.acc.title')}
        sub={t('page.acc.sub')}
        actions={
          <>
            <Button
              variant="secondary"
              icon="smartphone"
              aria-pressed={fromApp}
              onClick={() => setF('source', fromApp ? '' : 'DRIVER_APP')}
            >
              {t('acc.fromApp')}
            </Button>
            {canWrite && (
              <Button
                variant="primary"
                icon="plus"
                onClick={() => setCreating({ vehicleId: null, wo: null })}
              >
                {t('acc.new')}
              </Button>
            )}
          </>
        }
      />
      <div className="tms-kpis">
        <KpiCard
          label={t('acc.kpi.open')}
          tone="warn"
          value={sum ? num(sum.open) : '—'}
          sub={asOf}
        />
        <KpiCard
          label={t('acc.kpi.claim')}
          value={sum ? kpiMoney(sum.claimAmount) : '—'}
          sub={asOf}
        />
        <KpiCard
          label={t('acc.kpi.paid')}
          tone="ok"
          value={sum ? kpiMoney(sum.insurerPaid) : '—'}
          sub={asOf}
        />
        <KpiCard
          label={t('acc.kpi.own')}
          tone="err"
          value={sum ? kpiMoney(sum.ownExpense) : '—'}
          sub={asOf}
        />
      </div>
      <div className="tms-listbody">
        <StatusTabs
          value={tab}
          onChange={(k) => setTab(k as AccTab)}
          items={ACC_TABS.map((k) => {
            const n = tabCount(k);
            return {
              key: k,
              label: k === 'all' ? t('table.all') : t(stageKey(k)),
              ...(n !== undefined ? { count: n } : {}),
            };
          })}
        />
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 32 }}>
          <SavedViewMenu b={views} onToast={setToast} />
          <span style={{ marginLeft: 'auto', color: '#3B424C', fontSize: 13 }}>
            {shownTotal !== undefined && t('table.total', { n: shownTotal })}
          </span>
        </div>
        {list.q.isError ? (
          <EmptyState
            icon="circle-alert"
            title={t('acc.loadError')}
            description={problemText(list.q.error, t) ?? ''}
            action={
              <Button variant="secondary" icon="refresh-cw" onClick={() => list.q.refetch()}>
                {t('acc.retry')}
              </Button>
            }
          />
        ) : (
          <DataTable
            key={JSON.stringify(query)}
            columns={columns}
            rows={list.loading ? [] : list.rows}
            rowId={(x) => x.id}
            activeId={openId}
            loading={list.loading}
            labels={tableLabels(t)}
            filters={{ ...filters }}
            hiddenColumns={hidden}
            onHiddenColumnsChange={setHidden}
            onFilterChange={(k, v) => setF(k as keyof AccFilters, v)}
            onRowClick={(x) => openAcc(x.id)}
            rowMenu={(x) => [
              { label: t('acc.menu.view'), icon: 'eye', run: () => openAcc(x.id) },
              ...(canWrite && x.actions.includes('file_claim')
                ? [
                    {
                      label: t('acc.menu.claim'),
                      icon: 'file-plus',
                      run: () => {
                        openAcc(x.id);
                        setAsking('claim');
                      },
                    },
                  ]
                : []),
              ...(x.workOrders[0]
                ? [
                    {
                      label: t('acc.menu.wo', { no: x.workOrders[0].woNo }),
                      icon: 'wrench',
                      run: () => openWo(x.workOrders[0]!.id),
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
                  icon="siren"
                  title={t('acc.emptyTitle')}
                  description={t('acc.emptyDesc')}
                  {...(canWrite
                    ? {
                        action: (
                          <Button
                            variant="primary"
                            icon="plus"
                            onClick={() => setCreating({ vehicleId: null, wo: null })}
                          >
                            {t('acc.new')}
                          </Button>
                        ),
                      }
                    : {})}
                />
              )
            }
            page={{
              ...list.page,
              ...(list.loading ? { rowsOnPage: 0 } : {}),
              ...(shownTotal !== undefined ? { total: shownTotal } : {}),
            }}
            onPageSize={list.setSize}
            onNext={list.next}
            onPrev={list.prev}
            onGoto={list.goto}
          />
        )}
      </div>
      {i && (
        <IncidentDrawer
          i={i}
          tab={dtab}
          onTab={setDtab}
          canWrite={canWrite}
          busy={act.isPending}
          onClose={closeAcc}
          onClaim={() => {
            act.reset();
            setAsking('claim');
          }}
          onClaimAct={(a) => {
            act.reset();
            setAsking(a);
          }}
          onSummary={() => {
            act.reset();
            setAsking('sum');
          }}
          onWo={openWo}
          onVehicle={() => navigate(`/fleet/vehicles/${i.vehicle.id}`)}
        />
      )}
      {i && asking === 'claim' && (
        <FileClaimDrawer
          i={i}
          busy={act.isPending}
          error={act.error}
          onClose={() => setAsking(null)}
          onOk={(b, type) =>
            run(
              i,
              'file-claim',
              b,
              t('acc.done.claim', {
                no: i.incidentNo,
                type,
                n: formatMoney(b.claimAmount),
              }),
            )
          }
        />
      )}
      {i && (asking === 'appr' || asking === 'got' || asking === 'rej') && (
        <ClaimActDrawer
          i={i}
          act={asking}
          busy={act.isPending}
          error={act.error}
          onClose={() => setAsking(null)}
          onOk={(action, b, done) => run(i, action, b, done)}
        />
      )}
      {i && asking === 'sum' && (
        <SummaryDrawer
          i={i}
          canWo={canWo}
          busy={act.isPending}
          error={act.error}
          onClose={() => setAsking(null)}
          onOk={(close, b) =>
            run(
              i,
              close ? 'close' : 'summarize',
              b,
              t(close ? 'acc.done.close' : 'acc.done.sum', { no: i.incidentNo }),
            )
          }
        />
      )}
      {creating && (
        <CreateIncidentDrawer
          open
          vehicleId={creating.vehicleId}
          workOrderId={creating.wo}
          onClose={() => setCreating(false)}
          onSaved={(x, claim) => {
            setCreating(false);
            setToast(
              x.workOrders[0]
                ? t('acc.done.createdWo', {
                    no: x.incidentNo,
                    p: vehPlate(t, x.vehicle),
                    wo: x.workOrders[0].woNo,
                  })
                : t('acc.done.created', { no: x.incidentNo, p: vehPlate(t, x.vehicle) }),
            );
            openAcc(x.id);
            if (claim) setAsking('claim');
          }}
        />
      )}
      <Toast message={toast} onClose={() => setToast(null)} closeLabel={t('drawer.close')} />
    </>
  );
}
