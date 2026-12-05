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
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { formatMoney, useI18n } from '../../i18n';
import { can } from '../../nav';
import { PageHeader } from '../../shell/Header';
import { useMe } from '../../shell/AppShell';
import { tableLabels } from '../companies/CompanySample';
import { problemText } from '../master/problems';
import { listTotal, useSessionState } from '../master/useCursorList';
import { money } from '../rate-cards/rateFormat';
import { creditText, repairDaysText, scoreText, VendorDrawer } from './VendorDrawer';
import { VendorFormDrawer } from './VendorFormDrawer';
import {
  kindKey,
  mainKind,
  useVendor,
  useVendorList,
  useVendorStatus,
  useVendorSummary,
  vendorQuery,
  VENDOR_TYPES,
  type Vendor,
  type VendorFilters,
} from './useVendors';

const EMPTY: VendorFilters = { name: '', kind: '' };
const num = (n: number) => n.toLocaleString('th-TH');
const cell = { color: '#101418', whiteSpace: 'nowrap' } as const;
const sub = { color: '#3B424C', whiteSpace: 'nowrap' } as const;

/**
 * ข้อมูลหลัก → ผู้ขาย / อู่ซ่อม (PLAN §11.1 · spec/02 §7 · docs/01 §3.8 `vendor`) — ต้นแบบ TMS v4 specVend + kpisG('vend') + cfVend + vPanelG `vend`
 * - การ์ด: ผู้ขายทั้งหมด · อู่และร้านยาง (คลิก = แท็บอู่) · ยอดซื้อปีนี้ (฿) · คะแนนเฉลี่ย (ยังไม่มีการให้คะแนน = "—")
 * - แท็บ: ทั้งหมด + อู่ ร้านยาง ร้านอะไหล่ ปั๊ม ประกัน · ตาราง: ชื่อ (+รหัส) · เลขผู้เสียภาษี · ประเภท · เครดิตเทอม · ราคาประจำ ·
 *   ซ่อมเฉลี่ย · ยอดซื้อปีนี้ · คะแนน
 * - ยอดซื้อปีนี้ = ใบสั่งซ่อมที่ปิดงานปีนี้ (น้ำมัน/ยาง/อะไหล่ยังไม่ผูกผู้ขาย) [DECISION spec/12 §3]
 */
export function VendorsPage() {
  const { t } = useI18n();
  const me = useMe();
  const canWrite = can(me.data?.scopes ?? [], 'master:write');
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [filters, setFilters] = useSessionState<VendorFilters>('tms.vend.filters', EMPTY);
  const [tab, setTab] = useSessionState<string>('tms.vend.tab', 'all');
  const [hidden, setHidden] = useSessionState<string[] | null>('tms.vend.hidden', null);
  const query = vendorQuery(tab, filters);
  const list = useVendorList(query);
  const summary = useVendorSummary();
  const sum = summary.data;
  const openId = params.get('vendor');
  const one = useVendor(openId);
  const v = one.data ?? null;
  const [dtab, setDtab] = useState('sum');
  const [form, setForm] = useState<false | { vendor: Vendor | null }>(false);
  const [askOff, setAskOff] = useState(false);
  const status = useVendorStatus();
  const [toast, setToast] = useState<string | null>(null);

  const openV = (id: string) => {
    setDtab('sum');
    setParams({ vendor: id });
  };
  const setF = (k: keyof VendorFilters, val: string) => setFilters((f) => ({ ...f, [k]: val }));
  const names = list.rows.map((r) => r.name);

  const columns: Column<Vendor>[] = [
    {
      key: 'name',
      label: t('vend.col.n'),
      filter: { type: 'text', placeholder: t('table.search') },
      render: (x) => (
        <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.4 }}>
          <span style={{ ...cell, fontWeight: 400 }}>{x.name}</span>
          <span style={sub}>{x.code}</span>
        </div>
      ),
    },
    {
      key: 'tax',
      label: t('vend.col.tax'),
      width: '1%',
      render: (x) => (
        <span className="tms-num" style={x.taxId ? { ...cell, fontSize: 13 } : sub}>
          {x.taxId ?? '—'}
        </span>
      ),
    },
    {
      key: 'kind',
      label: t('vend.col.type'),
      width: '1%',
      filter: {
        type: 'select',
        options: [
          { value: '', label: t('table.all') },
          ...VENDOR_TYPES.map((k) => ({ value: k, label: t(kindKey(k)) })),
        ],
      },
      render: (x) => <Tag>{t(kindKey(mainKind(x)))}</Tag>,
    },
    {
      key: 'credit',
      label: t('vend.col.credit'),
      width: '1%',
      render: (x) => <span style={cell}>{creditText(t, x.creditTermDays)}</span>,
    },
    {
      key: 'price',
      label: t('vend.col.price'),
      render: (x) => (
        <span
          title={x.priceNote ?? undefined}
          style={{
            ...(x.priceNote ? cell : sub),
            display: 'block',
            maxWidth: 280,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {x.priceNote ?? '—'}
        </span>
      ),
    },
    {
      key: 'days',
      label: t('vend.col.days'),
      width: '1%',
      align: 'right',
      render: (x) => <span style={cell}>{repairDaysText(t, x.stats.avgRepairDays)}</span>,
    },
    {
      key: 'buy',
      label: t('vend.col.buy'),
      width: '1%',
      align: 'right',
      render: (x) => (
        <span className="tms-num" style={{ ...cell, fontSize: 13 }}>
          {formatMoney(x.stats.purchaseYtd)}
        </span>
      ),
    },
    {
      key: 'score',
      label: t('vend.col.score'),
      width: '1%',
      align: 'right',
      render: (x) => <span style={cell}>{scoreText(t, x.stats.rating)}</span>,
    },
  ];

  const tabCount = (k: string): number | undefined =>
    !sum ? undefined : k === 'all' ? sum.total : sum.byKind[k as keyof typeof sum.byKind];
  const shownTotal = listTotal(list, { name: filters.name }, [], tabCount(tab));
  const filtered = !!filters.name || !!filters.kind;
  const shopOn = tab === 'GARAGE';

  return (
    <>
      <PageHeader
        title={t('page.vend.title')}
        sub={t('page.vend.sub')}
        actions={
          canWrite ? (
            <Button variant="primary" icon="plus" onClick={() => setForm({ vendor: null })}>
              {t('vend.new')}
            </Button>
          ) : undefined
        }
      />
      <div className="tms-kpis">
        <KpiCard label={t('vend.kpi.total')} value={sum ? num(sum.total) : '—'} />
        <KpiCard
          label={t('vend.kpi.shop')}
          tone="info"
          value={sum ? num(sum.garagesAndTyre) : '—'}
          sub={shopOn ? t('fdoc.kpi.clear') : t('fdoc.kpi.click')}
          active={shopOn}
          activeLabel={t('fdoc.kpi.on')}
          onClick={() => setTab((x) => (x === 'GARAGE' ? 'all' : 'GARAGE'))}
        />
        <KpiCard label={t('vend.kpi.buy')} value={sum ? money(sum.purchaseYtd) : '—'} />
        <KpiCard
          label={t('vend.kpi.score')}
          tone="ok"
          value={sum?.avgRating != null ? sum.avgRating.toFixed(1) : '—'}
        />
      </div>
      <div className="tms-listbody">
        <StatusTabs
          value={tab}
          onChange={setTab}
          items={['all', ...VENDOR_TYPES].map((k) => {
            const n = tabCount(k);
            return {
              key: k,
              label: k === 'all' ? t('table.all') : t(kindKey(k as Vendor['kinds'][number])),
              ...(n !== undefined ? { count: n } : {}),
            };
          })}
        />
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 32 }}>
          <span style={{ marginLeft: 'auto', color: '#3B424C', fontSize: 13 }}>
            {shownTotal !== undefined && t('table.total', { n: shownTotal })}
          </span>
        </div>
        {list.q.isError ? (
          <EmptyState
            icon="circle-alert"
            title={t('vend.loadError')}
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
            onFilterChange={(k, val) => setF(k as keyof VendorFilters, val)}
            onRowClick={(x) => openV(x.id)}
            rowMenu={(x) => [{ label: t('vend.menu.view'), icon: 'eye', run: () => openV(x.id) }]}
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
                  icon="store"
                  title={t('vend.emptyTitle')}
                  description={t('vend.emptyDesc')}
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
      {v && (
        <VendorDrawer
          v={v}
          tab={dtab}
          onTab={setDtab}
          canWrite={canWrite}
          onClose={() => setParams({})}
          onEdit={() => setForm({ vendor: v })}
          onToggle={() => {
            status.reset();
            if (v.status === 'active') setAskOff(true);
            else
              status.mutate(
                { id: v.id, version: v.version, off: false },
                {
                  onSuccess: (r) => setToast(t('vend.done.on', { n: r.name })),
                  onError: (e) => setToast(problemText(e, t)),
                },
              );
          }}
          onWo={(id) => navigate(`/fleet/work-orders?wo=${id}`)}
        />
      )}
      {v && (
        <ReasonDialog
          open={askOff}
          title={t('vend.off.title', { n: v.name })}
          description={t('vend.off.desc')}
          label={t('wo.reason')}
          okLabel={t('vend.menu.off')}
          cancelLabel={t('common.cancel')}
          closeLabel={t('drawer.close')}
          minLength={10}
          hint={(n, ok) => (ok ? '' : t('wo.reasonHint', { n }))}
          busy={status.isPending}
          error={askOff && status.error ? problemText(status.error, t) : null}
          onOk={(reason) =>
            status.mutate(
              { id: v.id, version: v.version, off: true, reason },
              {
                onSuccess: (r) => {
                  setAskOff(false);
                  setToast(t('vend.done.off', { n: r.name }));
                },
              },
            )
          }
          onClose={() => setAskOff(false)}
        />
      )}
      {form && (
        <VendorFormDrawer
          open
          vendor={form.vendor}
          names={names}
          onClose={() => setForm(false)}
          onSaved={(x, created) => {
            setForm(false);
            setToast(t(created ? 'vend.done.created' : 'vend.done.saved', { n: x.name }));
            openV(x.id);
          }}
        />
      )}
      <Toast message={toast} onClose={() => setToast(null)} closeLabel={t('drawer.close')} />
    </>
  );
}
