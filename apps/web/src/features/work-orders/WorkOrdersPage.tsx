import {
  Button,
  DataTable,
  EmptyState,
  KpiCard,
  ReasonDialog,
  StatusTabs,
  Tag,
  Toast,
  type Column,
} from '@tms/ui';
import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError } from '../../api';
import { formatMoney, useI18n } from '../../i18n';
import type { MessageKey } from '../../i18n/th';
import { can } from '../../nav';
import { PageHeader } from '../../shell/Header';
import { useMe } from '../../shell/AppShell';
import { tableLabels } from '../companies/CompanySample';
import { problemText } from '../master/problems';
import { money } from '../rate-cards/rateFormat';
import { listTotal, useSessionState } from '../master/useCursorList';
import { SavedViewMenu } from '../views/SavedViewMenu';
import { pick, useSavedViews } from '../views/useSavedViews';
import { vehPlate } from '../vehicles/useVehicles';
import {
  ApproveDialog,
  CloseDialog,
  CreateWorkOrderDrawer,
  DriverReportsDialog,
  RejectDialog,
} from './WorkOrderDialogs';
import { shopText, useWoDate, woCost, WoBadge, WorkOrderDrawer } from './WorkOrderDrawer';
import {
  statusKey,
  typeKey,
  useWorkOrder,
  useWorkOrderAction,
  useWorkOrderList,
  useWorkOrderSummary,
  WO_STATUSES,
  WO_TABS,
  WO_TYPES,
  woQuery,
  reportedByMe,
  type WoAction,
  type WoFilters,
  type WoPeriod,
  type WoTab,
  type WorkOrder,
} from './useWorkOrders';

const EMPTY_FILTERS: WoFilters = {
  woNo: '',
  plate: '',
  workType: '',
  symptom: '',
  workshop: '',
  status: '',
};
const EMPTY_VIEW = { tab: 'all', period: '', ...EMPTY_FILTERS };
const num = (n: number) => n.toLocaleString('th-TH');
/** ยอดเงินบนการ์ด: รูปเดียวกับการ์ดเงินหน้าอื่น (money ของ rate card — "27,370.00") · ยาวเกินการ์ด → ตัวเล็กลงแทนการตัด */
const kpiMoney = (v: string) => {
  const s = money(v);
  return s.length > 12 ? <span style={{ fontSize: s.length > 15 ? 18 : 22 }}>{s}</span> : s;
};
const cell = { color: '#101418', whiteSpace: 'nowrap' } as const;
const sub = { color: '#3B424C', whiteSpace: 'nowrap' } as const;
const clip = { overflow: 'hidden', textOverflow: 'ellipsis' } as const;

/**
 * รถ → ใบสั่งซ่อม (P2D-ST5-T01; docs/04 B2 ส่วน 4, docs/01 §3.8 + §4.6, spec/06 FLT-E) — ต้นแบบ TMS v4 specWO() + kpisF('wo') +
 * actions wo + vPanelF kind `wo` + vWap + vDrep · ส่วนที่แอปคนขับต้องใช้ (plan/14 DR-23): ไม่มีรายการงาน/อะไหล่/วงเงิน
 * - การ์ด: รออนุมัติ · กำลังซ่อม (= แท็บ) · เสร็จเดือนนี้ · ค่าซ่อมเดือนนี้ (กรองตาราง) — `GET /v1/work-orders/summary`
 * - "อ่านใบแจ้งหนี้อู่ด้วย AI" = นอกเฟส แสดงแต่กดไม่ได้ · "แจ้งซ่อมจากคนขับ" = ใบจากแอปที่รออนุมัติ · "เปิดใบสั่งซ่อม"
 * - เมนูแถว "แจ้งอุบัติเหตุ" (ใบประเภทอุบัติเหตุที่ยังไม่ผูกเคส — P2D-ST5-T02) · "พิมพ์ใบสั่งซ่อม" ยังไม่มี [OPEN spec/12 §3]
 */
export function WorkOrdersPage() {
  const { t } = useI18n();
  const me = useMe();
  const scopes = me.data?.scopes ?? [];
  const canWrite = can(scopes, 'work-orders:write');
  const canApprove = can(scopes, 'work-orders:approve');
  const canAcc = can(scopes, 'incidents:write');
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const dt = useWoDate();
  const [filters, setFilters] = useSessionState<WoFilters>('tms.wo.filters', EMPTY_FILTERS);
  const [tab, setTab] = useSessionState<WoTab>('tms.wo.tab', 'all');
  const [period, setPeriod] = useSessionState<WoPeriod>('tms.wo.period', '');
  const [hidden, setHidden] = useSessionState<string[] | null>('tms.wo.hidden', null);
  // มุมมองที่บันทึกไว้ (ST9-T11): แท็บ + การ์ดเดือนนี้ + ตัวกรองคอลัมน์ + คอลัมน์ที่ซ่อน
  const views = useSavedViews({
    page: 'work-orders',
    state: { tab, period, ...filters },
    hidden,
    empty: EMPTY_VIEW,
    apply: (v) => {
      const { tab: k, period: p, ...f } = pick(v.state, EMPTY_VIEW);
      setTab(WO_TABS.includes(k as WoTab) ? (k as WoTab) : 'all');
      setPeriod(p === 'done_month' || p === 'cost_month' ? p : '');
      setFilters(f);
      setHidden(v.hidden);
    },
  });
  const query = woQuery(tab, filters, period);
  const list = useWorkOrderList(query, 'tms.wo.page');
  const summary = useWorkOrderSummary();
  const sum = summary.data;
  const [toast, setToast] = useState<string | null>(null);
  const [creating, setCreating] = useState<false | { vehicleId: string | null }>(false);
  const [drep, setDrep] = useState(false);
  const [dtab, setDtab] = useState('sum');
  const [asking, setAsking] = useState<WoAction | null>(null);
  const openId = params.get('wo');
  const one = useWorkOrder(openId);
  const act = useWorkOrderAction();
  const w = one.data ?? null;

  // ลิงก์จากหน้าทะเบียนรถ/โปรไฟล์รถ: ?new=<veh_…> หรือ ?new=1 → เปิดฟอร์ม
  useEffect(() => {
    const n = params.get('new');
    if (n && canWrite) {
      setCreating({ vehicleId: n.startsWith('veh_') ? n : null });
      params.delete('new');
      setParams(params, { replace: true });
    }
  }, [params, canWrite]);

  const openWo = (id: string) => {
    setDtab('sum');
    setParams({ wo: id });
  };
  const closeWo = () => {
    setAsking(null);
    act.reset();
    setParams({});
  };
  // ต้นแบบ openFProf(w.p, 'pm') — เปิดโปรไฟล์รถที่แท็บซ่อมบำรุง
  const vehicle = (x: WorkOrder) => navigate(`/fleet/vehicles/${x.vehicle.id}?tab=pm`);
  const setF = (k: keyof WoFilters, v: string) => setFilters((f) => ({ ...f, [k]: v }));

  const doneText: Record<WoAction, MessageKey> = {
    approve: 'wo.done.approve',
    reject: 'wo.done.reject',
    start: 'wo.done.start',
    complete: 'wo.done.complete',
    rework: 'wo.done.rework',
    close: 'wo.done.close',
    cancel: 'wo.done.cancel',
  };
  const run = (x: WorkOrder, action: WoAction, body?: Parameters<typeof act.mutate>[0]['body']) =>
    act.mutate(
      { w: x, action, ...(body ? { body } : {}) },
      {
        onSuccess: (r) => {
          setAsking(null);
          setToast(t(doneText[action], { no: r.woNo }));
        },
        onError: (e) => {
          // คนอื่นเปลี่ยนก่อน → โหลดใบใหม่ (ไม่ทำซ้ำเอง)
          if (e instanceof ApiError && e.problem.status === 412) {
            setAsking(null);
            setToast(t('wo.stale'));
            void one.refetch();
          } else if (!asking) setToast(problemText(e, t));
        },
      },
    );
  const onAct = (a: WoAction) => {
    if (!w) return;
    act.reset();
    if (a === 'start' || a === 'complete') run(w, a);
    else setAsking(a);
  };

  const columns: Column<WorkOrder>[] = [
    {
      key: 'woNo',
      label: t('wo.col.no'),
      width: '1%',
      filter: { type: 'text', placeholder: t('table.search') },
      render: (x) => (
        <span className="tms-num" style={{ ...cell, color: '#2257C4', fontWeight: 500 }}>
          {x.woNo}
        </span>
      ),
    },
    {
      key: 'plate',
      label: t('wo.col.plate'),
      width: '1%',
      filter: { type: 'text', placeholder: t('table.search') },
      render: (x) => (
        <span className="tms-num" style={cell}>
          {vehPlate(t, x.vehicle)}
        </span>
      ),
    },
    {
      key: 'workType',
      label: t('wo.col.type'),
      width: '1%',
      filter: {
        type: 'select',
        options: [
          { value: '', label: t('table.all') },
          ...WO_TYPES.map((k) => ({ value: k, label: t(typeKey(k)) })),
        ],
      },
      render: (x) => <Tag>{t(typeKey(x.workType))}</Tag>,
    },
    {
      key: 'symptom',
      label: t('wo.col.job'),
      filter: { type: 'text', placeholder: t('table.search') },
      render: (x) => (
        <span title={x.symptom} style={{ ...cell, ...clip, display: 'block', maxWidth: 260 }}>
          {x.symptom}
        </span>
      ),
    },
    {
      key: 'workshop',
      label: t('wo.col.shop'),
      filter: { type: 'text', placeholder: t('table.search') },
      render: (x) => {
        const s = shopText(t, x);
        return (
          <span
            title={s ?? undefined}
            style={{ ...(s ? cell : sub), ...clip, display: 'block', maxWidth: 200 }}
          >
            {s ?? t('wo.noShop')}
          </span>
        );
      },
    },
    {
      key: 'date',
      label: t('wo.col.date'),
      width: '1%',
      render: (x) => (
        <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.4 }}>
          <span style={cell}>{dt(x.actualInAt ?? x.reportedAt)}</span>
          <span style={sub}>
            {x.actualOutAt ? t('wo.out', { d: dt(x.actualOutAt) }) : t('wo.notOut')}
          </span>
        </div>
      ),
    },
    {
      key: 'odo',
      label: t('wo.col.odo'),
      width: '1%',
      align: 'right',
      render: (x) => (
        <span className="tms-num" style={x.odometerKm === null ? sub : cell}>
          {x.odometerKm === null ? '—' : num(x.odometerKm)}
        </span>
      ),
    },
    {
      key: 'cost',
      label: t('wo.col.cost'),
      width: '1%',
      align: 'right',
      render: (x) => {
        const c = woCost(x);
        return (
          <span className="tms-num" style={c ? { ...cell, fontWeight: 500 } : sub}>
            {c ? formatMoney(c) : '—'}
          </span>
        );
      },
    },
    {
      key: 'appr',
      label: t('wo.col.appr'),
      render: (x) => (
        <span style={{ ...(x.approvedBy ? cell : sub), ...clip, display: 'block', maxWidth: 160 }}>
          {x.approvedBy?.name ?? '—'}
        </span>
      ),
    },
    {
      key: 'status',
      label: t('wo.col.st'),
      width: '1%',
      filter: {
        type: 'select',
        options: [
          { value: '', label: t('table.all') },
          ...WO_STATUSES.map((s) => ({ value: s, label: t(statusKey(s)) })),
        ],
      },
      render: (x) => <WoBadge w={x} />,
    },
  ];

  const filtered = Object.values(filters).some((v) => v !== '') || period !== '';
  const tabCount = (k: WoTab): number | undefined =>
    !sum
      ? undefined
      : (
          {
            all: sum.total,
            REPORTED: sum.reported,
            APPROVED: sum.approved,
            IN_PROGRESS: sum.inProgress,
            DONE: sum.done,
            CLOSED: sum.closed,
          } as const
        )[k];
  const periodCount =
    period === 'done_month'
      ? sum?.doneThisMonth
      : period === 'cost_month'
        ? sum?.closedThisMonth
        : undefined;
  const shownTotal = listTotal(
    list,
    filters,
    [],
    period ? (tab === 'all' && !filters.status ? periodCount : undefined) : tabCount(tab),
  );
  const tabLabel = (k: WoTab) => (k === 'all' ? t('table.all') : t(statusKey(k)));
  const kpiTab = (k: 'REPORTED' | 'IN_PROGRESS', label: MessageKey, tone: 'warn' | 'info') => (
    <KpiCard
      key={k}
      label={t(label)}
      tone={tone}
      value={sum ? num(tabCount(k)!) : '—'}
      sub={tab === k ? t('fdoc.kpi.clear') : t('fdoc.kpi.click')}
      active={tab === k}
      activeLabel={t('fdoc.kpi.on')}
      onClick={() => setTab((x) => (x === k ? 'all' : k))}
    />
  );
  const kpiPeriod = (
    p: Exclude<WoPeriod, ''>,
    label: MessageKey,
    tone: 'ok' | 'neutral',
    value: ReactNode | undefined,
  ) => (
    <KpiCard
      key={p}
      label={t(label)}
      tone={tone}
      value={value ?? '—'}
      sub={period === p ? t('fdoc.kpi.clear') : t('fdoc.kpi.click')}
      active={period === p}
      activeLabel={t('fdoc.kpi.on')}
      onClick={() => setPeriod((x) => (x === p ? '' : p))}
    />
  );

  return (
    <>
      <PageHeader
        title={t('page.wo.title')}
        sub={t('page.wo.sub')}
        actions={
          <>
            {/* อ่านใบแจ้งหนี้อู่ด้วย AI (OCR) = นอกเฟส — แสดงตามต้นแบบแต่กดไม่ได้ [OPEN spec/12 §3] */}
            <Button variant="secondary" icon="scan-text" disabled title={t('wo.ocrSoon')}>
              {t('wo.ocr')}
            </Button>
            <Button variant="secondary" icon="smartphone" onClick={() => setDrep(true)}>
              {t('wo.drep')}
            </Button>
            {canWrite && (
              <Button
                variant="secondary"
                icon="plus"
                onClick={() => setCreating({ vehicleId: null })}
              >
                {t('wo.new')}
              </Button>
            )}
          </>
        }
      />
      <div className="tms-kpis">
        {kpiTab('REPORTED', 'wo.kpi.pending', 'warn')}
        {kpiTab('IN_PROGRESS', 'wo.kpi.progress', 'info')}
        {kpiPeriod('done_month', 'wo.kpi.done', 'ok', sum ? num(sum.doneThisMonth) : undefined)}
        {kpiPeriod(
          'cost_month',
          'wo.kpi.cost',
          'neutral',
          sum ? kpiMoney(sum.costThisMonth) : undefined,
        )}
      </div>
      <div className="tms-listbody">
        <StatusTabs
          value={tab}
          onChange={(k) => setTab(k as WoTab)}
          items={WO_TABS.map((k) => {
            const n = tabCount(k);
            return { key: k, label: tabLabel(k), ...(n !== undefined ? { count: n } : {}) };
          })}
        />
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 32 }}>
          {/* ต้นแบบ: ชิป "มุมมอง: …" ซ้ายของจำนวนรายการ (ST9-T11 SavedViewMenu แบบทะเบียนรถ) */}
          <SavedViewMenu b={views} onToast={setToast} />
          <span style={{ marginLeft: 'auto', color: '#3B424C', fontSize: 13 }}>
            {shownTotal !== undefined && t('table.total', { n: shownTotal })}
          </span>
        </div>
        {list.q.isError ? (
          <EmptyState
            icon="circle-alert"
            title={t('wo.loadError')}
            description={problemText(list.q.error, t) ?? ''}
            action={
              <Button variant="secondary" icon="refresh-cw" onClick={() => list.q.refetch()}>
                {t('wo.retry')}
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
            onFilterChange={(k, v) => setF(k as keyof WoFilters, v)}
            onRowClick={(x) => openWo(x.id)}
            rowMenu={(x) => [
              { label: t('wo.menu.view'), icon: 'eye', run: () => openWo(x.id) },
              ...(x.status === 'REPORTED' && canApprove && !reportedByMe(x, me.data?.actorId)
                ? [
                    {
                      label: t('wo.act.approve'),
                      icon: 'circle-check',
                      run: () => {
                        openWo(x.id);
                        setAsking('approve');
                      },
                    },
                  ]
                : []),
              // ต้นแบบ specWO menu: ใบประเภทอุบัติเหตุ → "แจ้งอุบัติเหตุ" (เปิดฟอร์มแจ้งเหตุที่ผูกใบนี้ — P2D-ST5-T02)
              ...(x.workType === 'ACCIDENT' && !x.incidentId && canAcc
                ? [
                    {
                      label: t('wo.menu.acc'),
                      icon: 'siren',
                      run: () => navigate(`/fleet/incidents?new=${x.vehicle.id}&wo=${x.id}`),
                    },
                  ]
                : []),
              { label: t('wo.act.vehicle'), icon: 'truck', run: () => vehicle(x) },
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
                  icon="wrench"
                  title={t('wo.emptyTitle')}
                  description={t('wo.emptyDesc')}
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
      {w && (
        <WorkOrderDrawer
          w={w}
          tab={dtab}
          onTab={setDtab}
          can={{ write: canWrite, approve: canApprove, self: reportedByMe(w, me.data?.actorId) }}
          busy={act.isPending}
          onClose={closeWo}
          onAct={onAct}
          onVehicle={() => vehicle(w)}
        />
      )}
      {w && asking === 'approve' && (
        <ApproveDialog
          w={w}
          busy={act.isPending}
          error={act.error}
          onClose={() => setAsking(null)}
          onOk={(b) => run(w, 'approve', b)}
        />
      )}
      {w && asking === 'reject' && (
        <RejectDialog
          w={w}
          busy={act.isPending}
          error={act.error}
          onClose={() => setAsking(null)}
          onOk={(b) => run(w, 'reject', b)}
        />
      )}
      {w && asking === 'close' && (
        <CloseDialog
          w={w}
          busy={act.isPending}
          error={act.error}
          onClose={() => setAsking(null)}
          onOk={(b) => run(w, 'close', b)}
        />
      )}
      {w &&
        (['cancel', 'rework'] as const).map((a) => (
          <ReasonDialog
            key={a}
            open={asking === a}
            title={t(`wo.${a}.title` as MessageKey, { no: w.woNo })}
            description={t(`wo.${a}.desc` as MessageKey)}
            label={t('wo.reason')}
            okLabel={t(`wo.act.${a}` as MessageKey)}
            cancelLabel={t('common.cancel')}
            closeLabel={t('drawer.close')}
            minLength={10}
            hint={(n, ok) => (ok ? '' : t('wo.reasonHint', { n }))}
            busy={act.isPending}
            error={asking === a && act.error ? problemText(act.error, t) : null}
            onOk={(reason) => run(w, a, { reason })}
            onClose={() => setAsking(null)}
          />
        ))}
      {creating && (
        <CreateWorkOrderDrawer
          open
          vehicleId={creating.vehicleId}
          onClose={() => setCreating(false)}
          onSaved={(x) => {
            setCreating(false);
            setToast(t('wo.done.created', { no: x.woNo, p: vehPlate(t, x.vehicle) }));
            openWo(x.id);
          }}
        />
      )}
      {drep && (
        <DriverReportsDialog
          onClose={() => setDrep(false)}
          onOpen={(x) => {
            setDrep(false);
            openWo(x.id);
          }}
        />
      )}
      <Toast message={toast} onClose={() => setToast(null)} closeLabel={t('drawer.close')} />
    </>
  );
}
