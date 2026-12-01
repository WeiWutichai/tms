import {
  Button,
  DataTable,
  DocNo,
  EmptyState,
  StatusDot,
  StatusTabs,
  SummaryStrip,
  Toast,
  type Column,
} from '@tms/ui';
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useI18n } from '../../i18n';
import { can } from '../../nav';
import { PageHeader } from '../../shell/Header';
import { useMe } from '../../shell/AppShell';
import { tableLabels } from '../companies/CompanySample';
import { problemText } from '../master/problems';
import { listTotal, useSessionState } from '../master/useCursorList';
import { money, useDateText } from '../rate-cards/rateFormat';
import { SavedViewMenu } from '../views/SavedViewMenu';
import { pick, useSavedViews } from '../views/useSavedViews';
import { abs, countOf, isNeg, listStatus, statusLabel, ST_OPTS, TABS, type Tab } from './adv';
import { CashAdvanceDrawer } from './CashAdvanceDrawer';
import { NewAdvanceDrawer } from './NewAdvanceDrawer';
import { useCashAdvanceList, useCashAdvanceSummary, type CashAdvanceRow } from './useCashAdvances';

/** ต้นแบบ cM(): ตัวเลข 13px น้ำหนักปกติ */
const MONO = { fontSize: 13, fontWeight: 400, fontVariantNumeric: 'tabular-nums' } as const;
const EMPTY_VIEW = { tab: 'all', no: '', d: '', trp: '', st: '' };

/**
 * บัญชี → เงินเบิกคนขับ (P2D-ST5-T04 — ต้นแบบ TMS v4 `adv` = kpisX('adv') + ตาราง specAdv + drawer vPanel 'adv')
 * docs/04 F7 Cash advance · ยอดทุกตัวจาก API (@tms/domain `cashAdvanceBalance`) · ไม่หักค่าเที่ยว (DR-17)
 * ต่างจากต้นแบบ [DECISION spec/12 §3 แถว P2D-ST5-T04]: "พิมพ์ใบเบิก" ซ่อน (ยังไม่มี PDF ใบเบิก) ·
 * "ส่งออกให้นักบัญชี" (bulk) = ส่งออก CSV ของแถวที่เลือก (ชุดส่งออกนักบัญชียังไม่รวมเงินเบิก — X-07) ·
 * "บันทึกเบิกเงิน" = ฟอร์มใน drawer (ต้นแบบสร้างข้อมูลตัวอย่าง) · ตัวกรองสถานะเพิ่ม "ยกเลิก"
 */
export function CashAdvancesPage() {
  const { t } = useI18n();
  const me = useMe();
  const scopes = me.data?.scopes ?? [];
  const canWrite = can(scopes, 'cash-advances:write');
  const canApprove = can(scopes, 'cash-advances:approve');
  const dateText = useDateText();
  const [tab, setTab] = useSessionState<Tab>('adv.tab', 'all');
  const [col, setCol] = useSessionState('adv.cols', { no: '', d: '', trp: '', st: '' });
  const [hidden, setHidden] = useSessionState<string[] | null>('adv.hidden', null);
  const views = useSavedViews({
    page: 'cash-advances',
    state: { tab, ...col },
    hidden,
    empty: EMPTY_VIEW,
    apply: (v) => {
      const x = pick(v.state, EMPTY_VIEW);
      setTab(TABS.includes(x.tab as Tab) ? (x.tab as Tab) : 'all');
      setCol({ no: x.no, d: x.d, trp: x.trp, st: x.st });
      setHidden(v.hidden);
    },
  });
  // P2D-ST5-T06 เปิด drawer จากลิงก์ `/adv?open=cadv_…` (เมนู "ดูเงินเบิก" ของหน้าน้ำมันและค่าใช้จ่าย)
  const [params] = useSearchParams();
  const [open, setOpen] = useState<string | null>(() => params.get('open'));
  const [creating, setCreating] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const summary = useCashAdvanceSummary().data;
  const curTab = TABS.includes(tab) ? tab : 'all';
  const status = listStatus(curTab, col.st);
  const list = useCashAdvanceList(status ? { status } : {}, status !== null);
  const shown = list.rows.filter(
    (x) =>
      (!col.no || x.advanceNo.includes(col.no)) &&
      (!col.d || x.driverName.includes(col.d)) &&
      (!col.trp || (x.tripNo ?? '').includes(col.trp)),
  );
  const statusTotal =
    summary && status !== null
      ? status
        ? summary.counts[status as keyof typeof summary.counts]
        : countOf(summary, 'all')
      : status === null
        ? 0
        : undefined;
  const shownTotal = listTotal(list, { tab: curTab, ...col }, ['tab', 'st'], statusTotal);
  const changeTab = (k: Tab) => {
    setTab(k);
    setCol((c) => (c.st && k !== 'all' && c.st !== k ? { ...c, st: '' } : c));
  };
  const pickTab = (k: Tab) => changeTab(curTab === k ? 'all' : k);

  const usedText = (x: CashAdvanceRow) => (x.amounts.used === '0.00' ? '—' : money(x.amounts.used));
  const diffText = (x: CashAdvanceRow) =>
    x.amounts.used === '0.00'
      ? '—'
      : t(isNeg(x.amounts.diff) ? 'adv.diff.pay' : 'adv.diff.back', {
          n: money(abs(x.amounts.diff)),
        });
  const columns: Column<CashAdvanceRow>[] = [
    {
      key: 'no',
      label: t('adv.col.no'),
      width: '1%',
      filter: { type: 'text', placeholder: t('table.search') },
      render: (x) => <DocNo>{x.advanceNo}</DocNo>,
      csv: (x) => x.advanceNo,
    },
    {
      key: 'd',
      label: t('adv.col.d'),
      filter: { type: 'text', placeholder: t('table.search') },
      render: (x) => <span style={{ color: '#101418' }}>{x.driverName}</span>,
      csv: (x) => x.driverName,
    },
    {
      key: 'trp',
      label: t('adv.col.trp'),
      width: '1%',
      filter: { type: 'text', placeholder: t('table.search') },
      render: (x) => <span style={MONO}>{x.tripNo ?? '—'}</span>,
      csv: (x) => x.tripNo ?? '',
    },
    {
      key: 'date',
      label: t('adv.col.date'),
      width: '1%',
      render: (x) => <span style={{ whiteSpace: 'nowrap' }}>{dateText(x.advanceDate)}</span>,
      csv: (x) => x.advanceDate,
    },
    {
      key: 'amt',
      label: t('adv.col.amt'),
      align: 'right',
      width: '1%',
      render: (x) => <span style={MONO}>{money(x.amounts.received)}</span>,
      csv: (x) => x.amounts.received,
    },
    {
      key: 'used',
      label: t('adv.col.used'),
      align: 'right',
      width: '1%',
      render: (x) => (
        <span style={{ ...MONO, color: x.amounts.used === '0.00' ? '#59606B' : '#101418' }}>
          {usedText(x)}
        </span>
      ),
      csv: (x) => (x.amounts.used === '0.00' ? '' : x.amounts.used),
    },
    {
      key: 'diff',
      label: t('adv.col.diff'),
      align: 'right',
      width: '1%',
      render: (x) => (
        <span
          style={{
            whiteSpace: 'nowrap',
            color:
              x.amounts.used === '0.00' ? '#59606B' : isNeg(x.amounts.diff) ? '#8F5500' : '#101418',
          }}
        >
          {diffText(x)}
        </span>
      ),
      csv: (x) => (x.amounts.used === '0.00' ? '' : x.amounts.diff),
    },
    {
      key: 'st',
      label: t('adv.col.st'),
      width: '1%',
      filter: {
        type: 'select',
        options: [
          { value: '', label: t('table.all') },
          ...ST_OPTS.map((v) => ({ value: v, label: statusLabel(t, v) })),
        ],
      },
      render: (x) => <StatusDot label={statusLabel(t, x.status)} />,
      csv: (x) => statusLabel(t, x.status),
    },
  ];

  const exportRows = (ids: string[]) => {
    const rows = shown.filter((x) => ids.includes(x.id));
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
    a.download = 'cash-advances.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    setToast(t('adv.csvDone', { n: rows.length }));
  };

  return (
    <>
      <PageHeader
        title={t('page.adv.title')}
        sub={t('page.adv.sub')}
        actions={
          canWrite && (
            <Button variant="secondary" icon="plus" onClick={() => setCreating(true)}>
              {t('adv.new')}
            </Button>
          )
        }
      />
      {/* ต้นแบบ kpisX('adv') = แถบสรุปบรรทัดเดียว (ตัวเลข + ป้าย) กดเพื่อกรองแท็บ */}
      <SummaryStrip
        items={[
          {
            value: summary?.counts.PAID ?? '—',
            label: t('adv.st.PAID'),
            color: '#2257C4',
            onClick: () => pickTab('PAID'),
            pressed: curTab === 'PAID',
          },
          {
            value: summary?.counts.CLEARING ?? '—',
            label: t('adv.st.CLEARING'),
            color: '#8F5500',
            onClick: () => pickTab('CLEARING'),
            pressed: curTab === 'CLEARING',
          },
          {
            value: summary?.counts.SUBMITTED ?? '—',
            label: t('adv.st.SUBMITTED'),
            color: '#8F5500',
            onClick: () => pickTab('SUBMITTED'),
            pressed: curTab === 'SUBMITTED',
          },
          {
            value: summary ? money(summary.outstandingAmount) : '—',
            label: t('adv.kpi.out'),
          },
        ]}
      />

      <div className="tms-listbody">
        <StatusTabs
          value={curTab}
          onChange={(k) => changeTab(k as Tab)}
          items={TABS.map((k) => {
            const n = countOf(summary, k);
            return {
              key: k,
              label: k === 'all' ? t('adv.tab.all') : statusLabel(t, k),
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
            title={t('adv.loadError')}
            description={problemText(list.q.error, t) ?? ''}
            action={
              <Button variant="secondary" icon="refresh-cw" onClick={() => list.q.refetch()}>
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
            loading={list.loading}
            labels={tableLabels(t)}
            bulkActions={[{ label: t('adv.bulk.csv'), icon: 'file-down', run: exportRows }]}
            filters={col}
            hiddenColumns={hidden}
            onHiddenColumnsChange={setHidden}
            onFilterChange={(k, v) => setCol((c) => ({ ...c, [k]: v }))}
            onRowClick={(x) => setOpen(x.id)}
            rowMenu={(x) => [{ label: t('adv.menu.view'), icon: 'eye', run: () => setOpen(x.id) }]}
            empty={
              <EmptyState
                icon="hand-coins"
                title={t('adv.list.emptyTitle')}
                description={t('adv.list.emptyDesc')}
              />
            }
            page={{
              ...list.page,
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
        <CashAdvanceDrawer
          id={open}
          canWrite={canWrite}
          canApprove={canApprove}
          onClose={() => setOpen(null)}
          onToast={setToast}
        />
      )}
      {creating && (
        <NewAdvanceDrawer
          onClose={() => setCreating(false)}
          onCreated={(id, no, amount) => {
            setCreating(false);
            setOpen(id);
            setToast(t('adv.new.done', { no, n: money(amount) }));
          }}
        />
      )}
      {toast && (
        <Toast message={toast} onClose={() => setToast(null)} closeLabel={t('drawer.close')} />
      )}
    </>
  );
}
