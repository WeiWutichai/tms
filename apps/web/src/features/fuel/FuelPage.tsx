import {
  Button,
  DataTable,
  EmptyState,
  Icon,
  KpiCard,
  ReasonDialog,
  StatusDot,
  StatusTabs,
  Tag,
  Toast,
  type Column,
} from '@tms/ui';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { formatDate, useI18n } from '../../i18n';
import type { MessageKey } from '../../i18n/th';
import { can } from '../../nav';
import { PageHeader } from '../../shell/Header';
import { useMe } from '../../shell/AppShell';
import { tableLabels } from '../companies/CompanySample';
import { problemText } from '../master/problems';
import { listTotal, useSessionState } from '../master/useCursorList';
import { bangkokToday, money, useDateText } from '../rate-cards/rateFormat';
import { SavedViewMenu } from '../views/SavedViewMenu';
import { pick, useSavedViews } from '../views/useSavedViews';
import { vehPlate } from '../vehicles/useVehicles';
import {
  fuelErrorText,
  kmText,
  litersText,
  lowPct,
  SOURCE_OPTS,
  sourceLabel,
  STATUS_OPTS,
  statusLabel,
  tabEntryTypes,
  TABS,
  vendorText,
  type Tab,
} from './fuel';
import { FuelDrawer } from './FuelDrawer';
import { NewFuelDrawer } from './NewFuelDrawer';
import { useFuelDecision, useFuelLogList, useFuelSummary, type FuelLog } from './useFuelLogs';

/** ต้นแบบ cM(): ตัวเลข 13px */
const MONO = { fontSize: 13, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } as const;
const DASH = <span style={{ color: '#3B424C' }}>—</span>;
const EMPTY_COL = { p: '', drv: '', vendor: '', src: '', st: '' };
const EMPTY_VIEW = { tab: '', bad: false, ...EMPTY_COL };

/**
 * รถ → น้ำมันและค่าใช้จ่าย (P2D-ST5-T06 — ต้นแบบ TMS v4 `fuel` = kpisF('fuel') + specFuel() + vPanelF 'fx')
 * docs/04 B2 ส่วน 6 · ตรวจแล้ว → ต้นทุนรถ (vehicle_cost) · แจ้งผิดปกติ = ตีกลับ (เหตุผลบังคับ)
 * ต่างจากต้นแบบ [DECISION spec/12 §3 แถว P2D-ST5-T06]: "นำเข้าจากบัตรฟลีท (CSV)" ซ่อน (plan/14 §9) ·
 * "อ่านใบเสร็จด้วย AI" แสดงแต่กดไม่ได้ (แบบเอกสารรถ) · "บันทึกเติมน้ำมัน" = ฟอร์มใน drawer (ต้นแบบสร้างข้อมูลตัวอย่าง) ·
 * "ส่งออกให้นักบัญชี" (bulk) = ส่งออก CSV ของแถวที่เลือก (X-07) · ทำเครื่องหมายตรวจแล้ว/แจ้งผิดปกติ ต้องมีเหตุผล
 */
export function FuelPage() {
  const { t, lang } = useI18n();
  const me = useMe();
  const navigate = useNavigate();
  const scopes = me.data?.scopes ?? [];
  const canWrite = can(scopes, 'fuel-logs:write');
  const canApprove = can(scopes, 'fuel-logs:approve');
  const dateText = useDateText();
  const today = formatDate(new Date(), lang, (me.data?.tenant.yearStyle as 'BE' | 'CE') ?? 'BE');
  // '' = ยังไม่เลือก (แสดงแท็บเริ่ม "น้ำมัน" — ต้นแบบ defTab) · 'all' = ไม่กรองประเภท (กดการ์ดซ้ำ/การ์ดผิดปกติ)
  const [tab, setTab] = useSessionState<Tab | ''>('tms.fuel.tab', '');
  const [bad, setBad] = useSessionState<boolean>('tms.fuel.bad', false);
  const [col, setCol] = useSessionState('tms.fuel.cols', EMPTY_COL);
  const [hidden, setHidden] = useSessionState<string[] | null>('tms.fuel.hidden', null);
  const views = useSavedViews({
    page: 'fuel-logs',
    state: { tab, bad, ...col },
    hidden,
    empty: EMPTY_VIEW,
    apply: (v) => {
      const x = pick(v.state, EMPTY_VIEW);
      setTab(x.tab === 'all' || (TABS as readonly string[]).includes(x.tab) ? (x.tab as Tab) : '');
      setBad(x.bad);
      setCol({ p: x.p, drv: x.drv, vendor: x.vendor, src: x.src, st: x.st });
      setHidden(v.hidden);
    },
  });
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [bulk, setBulk] = useState<string[] | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const decide = useFuelDecision();
  const summary = useFuelSummary().data;
  const curTab: Tab =
    tab === 'all' || (TABS as readonly string[]).includes(tab) ? (tab as Tab) : 'FUEL';
  const filters: Record<string, string> = {
    entryType: tabEntryTypes(curTab),
    ...(bad ? { anomaly: 'true' } : {}),
    plate: col.p,
    driver: col.drv,
    station: col.vendor,
    source: col.src,
    status: col.st,
  };
  const list = useFuelLogList(filters);
  const tabCount = (k: Tab): number | undefined =>
    !summary ? undefined : k === 'all' ? undefined : summary.counts[k];
  const shownTotal = listTotal(
    list,
    { ...col, bad: bad ? '1' : '' },
    [],
    bad ? undefined : tabCount(curTab),
  );
  const pickTab = (k: Tab) => {
    setTab(k);
    setBad(false);
  };
  const dayOf = (iso: string) => dateText(bangkokToday(new Date(iso)));

  const columns: Column<FuelLog>[] = [
    {
      key: 'date',
      label: t('fuel.col.date'),
      width: '1%',
      render: (x) => <span style={{ whiteSpace: 'nowrap' }}>{dayOf(x.filledAt)}</span>,
      csv: (x) => x.filledAt,
    },
    {
      key: 'p',
      label: t('fuel.col.p'),
      width: '1%',
      filter: { type: 'text', placeholder: t('table.search') },
      render: (x) => <span style={{ ...MONO, color: '#101418' }}>{vehPlate(t, x.vehicle)}</span>,
      csv: (x) => vehPlate(t, x.vehicle),
    },
    {
      key: 'drv',
      label: t('fuel.col.drv'),
      filter: { type: 'text', placeholder: t('table.search') },
      render: (x) => <span style={{ color: '#101418' }}>{x.driverName ?? '—'}</span>,
      csv: (x) => x.driverName ?? '',
    },
    {
      key: 'vendor',
      label: t('fuel.col.vendor'),
      filter: { type: 'text', placeholder: t('table.search') },
      render: (x) => <span style={{ color: '#101418' }}>{vendorText(t, x)}</span>,
      csv: (x) => vendorText(t, x),
    },
    {
      key: 'L',
      label: t('fuel.col.L'),
      align: 'right',
      width: '1%',
      render: (x) =>
        x.entryType === 'FUEL' && x.liters !== null ? (
          <span style={MONO}>{litersText(x.liters)}</span>
        ) : (
          DASH
        ),
      csv: (x) => x.liters ?? '',
    },
    {
      key: 'ppl',
      label: t('fuel.col.ppl'),
      align: 'right',
      width: '1%',
      render: (x) =>
        x.entryType === 'FUEL' && x.pricePerLiter !== null ? (
          <span style={MONO}>{x.pricePerLiter}</span>
        ) : (
          DASH
        ),
      csv: (x) => x.pricePerLiter ?? '',
    },
    {
      key: 'amt',
      label: t('fuel.col.amt'),
      align: 'right',
      width: '1%',
      render: (x) => (
        <span style={{ ...MONO, color: '#101418', fontWeight: 500 }}>{money(x.amount)}</span>
      ),
      csv: (x) => x.amount,
    },
    {
      key: 'odo',
      label: t('fuel.col.odo'),
      align: 'right',
      width: '1%',
      render: (x) =>
        x.odometerKm !== null ? <span style={MONO}>{kmText(x.odometerKm)}</span> : DASH,
      csv: (x) => (x.odometerKm === null ? '' : String(x.odometerKm)),
    },
    {
      key: 'kmpl',
      label: t('fuel.col.kmpl'),
      align: 'right',
      width: '1%',
      render: (x) => {
        if (x.kmPerLiter === null) return DASH;
        const low = lowPct(x);
        return (
          <span style={{ whiteSpace: 'nowrap' }}>
            <span style={{ color: low !== null ? '#B3322A' : '#101418' }}>{x.kmPerLiter}</span>
            {low !== null && (
              <span style={{ marginLeft: 6, color: '#B3322A', fontWeight: 500 }}>
                {t('fuel.low', { n: low })}
              </span>
            )}
          </span>
        );
      },
      csv: (x) => x.kmPerLiter ?? '',
    },
    {
      key: 'src',
      label: t('fuel.col.src'),
      width: '1%',
      filter: {
        type: 'select',
        options: [
          { value: '', label: t('table.all') },
          ...SOURCE_OPTS.map((v) => ({ value: v, label: sourceLabel(t, v) })),
        ],
      },
      render: (x) => <Tag>{sourceLabel(t, x.source)}</Tag>,
      csv: (x) => sourceLabel(t, x.source),
    },
    {
      key: 'rc',
      label: t('fuel.col.rc'),
      width: '1%',
      render: (x) => (
        <span
          className="tms-icocell"
          style={{ color: x.receipt ? '#2257C4' : '#3B424C' }}
          title={t(x.receipt ? 'fuel.rc.yes' : 'fuel.rc.no')}
        >
          <span
            className="tms-icocell__i"
            style={{ background: x.receipt ? '#E9F0FA' : '#F4F5F2' }}
          >
            <Icon n={x.receipt ? 'receipt' : 'file-x'} s={16} />
          </span>
        </span>
      ),
      csv: (x) => t(x.receipt ? 'fuel.rc.yes' : 'fuel.rc.no'),
    },
    {
      key: 'st',
      label: t('fuel.col.st'),
      width: '1%',
      filter: {
        type: 'select',
        options: [
          { value: '', label: t('table.all') },
          ...STATUS_OPTS.map((v) => ({ value: v, label: statusLabel(t, v) })),
        ],
      },
      render: (x) => <StatusDot label={statusLabel(t, x.status)} />,
      csv: (x) => statusLabel(t, x.status),
    },
  ];
  const colKey: Record<string, keyof typeof EMPTY_COL> = {
    p: 'p',
    drv: 'drv',
    vendor: 'vendor',
    src: 'src',
    st: 'st',
  };

  const exportRows = (ids: string[]) => {
    const rows = list.rows.filter((x) => ids.includes(x.id));
    const esc = (raw: string) => {
      const v = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
      return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
    };
    const lines = [columns.map((c) => esc(c.label)).join(',')];
    for (const r of rows) lines.push(columns.map((c) => esc(c.csv?.(r) ?? '')).join(','));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(
      new Blob(['﻿' + lines.join('\n')], { type: 'text/csv;charset=utf-8' }),
    );
    a.download = 'fuel-logs.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    setToast(t('fuel.csvDone', { n: rows.length }));
  };

  const runBulk = async (reason: string) => {
    const ids = (bulk ?? []).filter((id) => {
      const r = list.rows.find((x) => x.id === id);
      return r && r.status === 'PENDING' && !r.createdBySelf;
    });
    let ok = 0;
    for (const id of ids) {
      try {
        await decide.mutateAsync({ id, action: 'approve', reason });
        ok++;
      } catch {
        /* รายการที่ทำไม่ได้ (สถานะเปลี่ยน/ผู้บันทึกเอง) ข้าม — แจ้งจำนวนที่ทำได้ */
      }
    }
    setBulk(null);
    setToast(t('fuel.bulk.done', { n: ok }));
  };

  const kpiClick = (active: boolean) => (active ? t('fdoc.kpi.clear') : t('fdoc.kpi.click'));
  // ต้นแบบ kpi(): การ์ดกดเลือกแท็บ "active" เฉพาะเมื่อเลือกแท็บนั้นเอง (แท็บเริ่มไม่นับ) · กดซ้ำ = ทั้งหมด
  const litersActive = tab === 'FUEL' && !bad;
  return (
    <>
      <PageHeader
        title={t('page.fuel.title')}
        sub={t('page.fuel.sub')}
        actions={
          <>
            {/* อ่านใบเสร็จด้วย AI (OCR) = นอกขอบเขต — แสดงตามต้นแบบแต่กดไม่ได้ (แบบเอกสารรถ) [DECISION spec/12 §3] */}
            <Button variant="secondary" icon="scan-text" disabled title={t('fdoc.ocrSoon')}>
              {t('fuel.ocr')}
            </Button>
            {canWrite && (
              <Button variant="secondary" icon="fuel" onClick={() => setCreating(true)}>
                {t('fuel.new')}
              </Button>
            )}
          </>
        }
      />
      <div className="tms-kpis">
        <KpiCard
          label={t('fuel.kpi.liters')}
          value={
            summary ? Math.round(Number(summary.litersThisMonth)).toLocaleString('en-US') : '—'
          }
          sub={kpiClick(litersActive)}
          active={litersActive}
          activeLabel={t('fdoc.kpi.on')}
          onClick={() => pickTab(litersActive ? 'all' : 'FUEL')}
        />
        <KpiCard
          label={t('fuel.kpi.amount')}
          value={summary ? money(summary.amountThisMonth) : '—'}
          sub={t('veh.kpi.asOf', { d: today })}
        />
        <KpiCard
          label={t('fuel.kpi.kmpl')}
          tone="info"
          value={summary?.avgKmPerLiter ?? '—'}
          sub={t('veh.kpi.asOf', { d: today })}
        />
        <KpiCard
          label={t('fuel.kpi.bad')}
          tone="err"
          value={summary ? summary.anomalyCount.toLocaleString('en-US') : '—'}
          sub={kpiClick(bad)}
          active={bad}
          activeLabel={t('fdoc.kpi.on')}
          onClick={() => {
            setBad((b) => !b);
            setTab('all');
          }}
        />
      </div>

      <div className="tms-listbody">
        <StatusTabs
          value={bad || curTab === 'all' ? '' : curTab}
          onChange={(k) => pickTab(k as Tab)}
          items={TABS.map((k) => {
            const n = tabCount(k);
            return {
              key: k,
              label: t(`fuel.tab.${k}` as MessageKey),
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
            title={t('fuel.loadError')}
            description={problemText(list.q.error, t) ?? ''}
            action={
              <Button variant="secondary" icon="refresh-cw" onClick={() => list.q.refetch()}>
                {t('cust.retry')}
              </Button>
            }
          />
        ) : (
          <DataTable
            key={JSON.stringify(filters)}
            columns={columns}
            rows={list.loading ? [] : list.rows}
            rowId={(x) => x.id}
            activeId={open}
            loading={list.loading}
            labels={tableLabels(t)}
            bulkActions={[
              ...(canApprove
                ? [
                    {
                      label: t('fuel.bulk.check'),
                      icon: 'check',
                      run: (ids: string[]) => setBulk(ids),
                    },
                  ]
                : []),
              { label: t('fuel.bulk.csv'), icon: 'file-down', run: exportRows },
            ]}
            filters={col}
            hiddenColumns={hidden}
            onHiddenColumnsChange={setHidden}
            onFilterChange={(k, v) => {
              const f = colKey[k];
              if (f) setCol((c) => ({ ...c, [f]: v }));
            }}
            onRowClick={(x) => setOpen(x.id)}
            rowMenu={(x) => [
              { label: t('fuel.menu.view'), icon: 'eye', run: () => setOpen(x.id) },
              ...(x.cashAdvanceId && x.cashAdvanceNo
                ? [
                    {
                      label: t('fuel.menu.adv', { no: x.cashAdvanceNo }),
                      icon: 'hand-coins',
                      run: () => navigate(`/adv?open=${encodeURIComponent(x.cashAdvanceId!)}`),
                    },
                  ]
                : []),
            ]}
            empty={
              Object.values(col).some((v) => v) || bad ? (
                <EmptyState
                  icon="search-x"
                  title={t('table.emptyTitle')}
                  description={t('table.noMatch')}
                />
              ) : (
                <EmptyState
                  icon="fuel"
                  title={t('fuel.emptyTitle')}
                  description={t('fuel.emptyDesc')}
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
      {open && (
        <FuelDrawer
          id={open}
          canApprove={canApprove}
          onClose={() => setOpen(null)}
          onToast={setToast}
        />
      )}
      {creating && (
        <NewFuelDrawer
          onClose={() => setCreating(false)}
          onCreated={(x) => {
            setCreating(false);
            setOpen(x.id);
            setToast(
              x.entryType === 'FUEL' && x.liters
                ? t('fuel.new.doneL', { p: vehPlate(t, x.vehicle), l: litersText(x.liters) })
                : t('fuel.new.done', { no: x.logNo }),
            );
          }}
        />
      )}
      {bulk && (
        <ReasonDialog
          open
          title={t('fuel.ask.bulk.title', { n: bulk.length })}
          description={t('fuel.ask.bulk.desc')}
          label={t('fuel.ask.reason')}
          placeholder={t('fuel.ask.ph')}
          okLabel={t('fuel.ask.approve.ok')}
          okIcon="check"
          cancelLabel={t('common.cancel')}
          closeLabel={t('drawer.close')}
          busy={decide.isPending}
          error={fuelErrorText(decide.error, t)}
          onClose={() => {
            decide.reset();
            setBulk(null);
          }}
          onOk={(reason) => void runBulk(reason)}
        />
      )}
      <Toast message={toast} onClose={() => setToast(null)} closeLabel={t('drawer.close')} />
    </>
  );
}
