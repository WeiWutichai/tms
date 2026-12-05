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
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { formatDate, useI18n } from '../../i18n';
import type { MessageKey } from '../../i18n/th';
import { can } from '../../nav';
import { PageHeader } from '../../shell/Header';
import { useMe } from '../../shell/AppShell';
import { tableLabels } from '../companies/CompanySample';
import { problemText } from '../master/problems';
import { useSessionState } from '../master/useCursorList';
import { money } from '../rate-cards/rateFormat';
import { vehPlate } from '../vehicles/useVehicles';
import { SavedViewMenu } from '../views/SavedViewMenu';
import { pick, useSavedViews } from '../views/useSavedViews';
import { EditTankDrawer, SetupTankDrawer, TankFormDrawer, type TankFormKind } from './TankDialogs';
import { TankDrawer } from './TankDrawer';
import {
  litersNum,
  ppl2,
  signedLiters,
  TABS,
  tabQuery,
  useTankMoves,
  useTanks,
  type Tab,
  type TankMove,
} from './useTank';

/** ต้นแบบ cM(): ตัวเลข 13px */
const MONO = { fontSize: 13, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } as const;
const DASH = <span style={{ color: '#3B424C' }}>—</span>;
const EMPTY_VIEW = { tab: 'all', who: '' };

/** ประเภทของต้นแบบ K = { in: 'รับเข้าถัง', out: 'จ่ายออก', meas: 'วัดถัง' } — ยอดยกมานับเป็นรับเข้า */
export const kindKey = (m: Pick<TankMove, 'type'>): MessageKey =>
  m.type === 'DISPENSE' ? 'tank.k.out' : m.type === 'DIP' ? 'tank.k.meas' : 'tank.k.in';

/**
 * รถ → ถังน้ำมันบริษัท (P2-FLEET-T03 — spec/06 FLT-J · ต้นแบบ TMS v4 `tank` = kpisG('tank') + specTank() + vPanelG 'tk' + cfTank)
 * - การ์ด: คงเหลือในถัง · รับเข้าเดือนนี้ · จ่ายออกเดือนนี้ · ส่วนต่างผิดปกติ (กดกรองแท็บ)
 * - ปุ่ม: จ่ายน้ำมัน · บันทึกวัดยอด · รับน้ำมันเข้าถัง (หลัก) → ฟอร์ม drawer (cfOpen) ตามช่องของ cfTank
 * - ส่วนที่ประกอบเพิ่ม [DECISION — lead 5 ธ.ค. 2569 spec/12 §3 แถว P2-FLEET-T03]: ยังไม่มีถัง = ปุ่ม "ตั้งค่าถังน้ำมัน"
 *   (ชื่อ ความจุ ชนิดน้ำมัน ยอดยกมา) แทนปุ่มทั้งสาม
 * - หลายถัง/ตั้งค่า [DECISION — lead 5 ธ.ค. 2569 spec/12 §3 แถว "ถังน้ำมันบริษัท — หลายถัง/ตั้งค่า"]: แถวเครื่องมือเหนือตาราง
 *   = ช่องเลือกถัง (เมื่อมี > 1 ถัง — ถังเดียวหน้าเหมือนต้นแบบ) · ปุ่มเล็ก "ตั้งค่าถัง" / "เพิ่มถัง" (สิทธิ์อนุมัติ) ·
 *   ข้อความ "น้ำมันสูญหายเดือนนี้" (FLT-183 — มีเมื่อมีการปรับยอดในเดือน)
 * - ลิงก์ `?tk=<ftmv_…>` เปิด drawer
 */
export function TankPage() {
  const { t, lang } = useI18n();
  const me = useMe();
  const scopes = me.data?.scopes ?? [];
  const canWrite = can(scopes, 'fuel-logs:write');
  const canApprove = can(scopes, 'fuel-logs:approve');
  const ys = (me.data?.tenant.yearStyle as 'BE' | 'CE') ?? 'BE';
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useSessionState<Tab>('tms.tank.tab', 'all');
  const [who, setWho] = useSessionState('tms.tank.who', '');
  const [hidden, setHidden] = useSessionState<string[] | null>('tms.tank.hidden', null);
  const views = useSavedViews({
    page: 'fuel-tank',
    state: { tab, who },
    hidden,
    empty: EMPTY_VIEW,
    apply: (v) => {
      const x = pick(v.state, EMPTY_VIEW);
      setTab((TABS as readonly string[]).includes(x.tab) ? (x.tab as Tab) : 'all');
      setWho(x.who);
      setHidden(v.hidden);
    },
  });
  const tanks = useTanks();
  const [tankId, setTankId] = useSessionState('tms.tank.id', '');
  const all = tanks.data?.data ?? [];
  const tank = all.find((x) => x.id === tankId) ?? all[0] ?? null;
  const filters = { ...tabQuery(tab), ...(who.trim() ? { q: who.trim() } : {}) };
  const list = useTankMoves(tank?.id ?? null, filters);
  const [toast, setToast] = useState<string | null>(null);
  const [form, setForm] = useState<TankFormKind | null>(null);
  const [setup, setSetup] = useState(false);
  const [editing, setEditing] = useState(false);
  const open = params.get('tk');
  const openMove = (id: string) => setParams({ tk: id });
  const closeMove = () => setParams({});

  const dt = (iso: string) => formatDate(new Date(iso), lang, ys);
  const columns: Column<TankMove>[] = [
    {
      key: 'id',
      label: t('tank.col.id'),
      width: '1%',
      render: (x) => (
        <span className="tms-num" style={{ ...MONO, color: '#2257C4', fontWeight: 500 }}>
          {x.movementNo}
        </span>
      ),
    },
    {
      key: 'at',
      label: t('tank.col.at'),
      width: '1%',
      render: (x) => <span style={{ whiteSpace: 'nowrap' }}>{dt(x.occurredAt)}</span>,
    },
    {
      key: 'k',
      label: t('tank.col.k'),
      width: '1%',
      render: (x) => (
        <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
          <Tag>{t(kindKey(x))}</Tag>
          {x.voided && (
            <span style={{ color: '#B3322A', fontWeight: 500 }}>{t('tank.voided')}</span>
          )}
        </span>
      ),
    },
    {
      key: 'who',
      label: t('tank.col.who'),
      filter: { type: 'text', placeholder: t('table.search') },
      // ต้นแบบ: จ่ายออก = ทะเบียน (cM) · รับเข้า = ผู้ขาย · วัดถัง = "วัดถัง"
      render: (x) =>
        x.type === 'DISPENSE' && x.vehicle ? (
          <span style={MONO}>{vehPlate(t, x.vehicle)}</span>
        ) : x.type === 'DIP' ? (
          <span>{t('tank.k.meas')}</span>
        ) : x.type === 'OPENING' ? (
          <span>{t('tank.opening')}</span>
        ) : (
          <span>{x.vendorName ?? '—'}</span>
        ),
    },
    {
      key: 'L',
      label: t('tank.col.L'),
      align: 'right',
      width: '1%',
      render: (x) => <span style={MONO}>{x.liters ? litersNum(x.liters) : '—'}</span>,
    },
    {
      key: 'ppl',
      label: t('tank.col.ppl'),
      align: 'right',
      width: '1%',
      render: (x) => <span style={MONO}>{x.pricePerLiter ? ppl2(x.pricePerLiter) : '—'}</span>,
    },
    {
      key: 'amt',
      label: t('tank.col.amt'),
      align: 'right',
      width: '1%',
      render: (x) => <span style={MONO}>{x.amount ? money(x.amount) : '—'}</span>,
    },
    {
      key: 'diff',
      label: t('tank.col.diff'),
      render: (x) =>
        x.type === 'DIP' ? (
          <span style={{ whiteSpace: 'nowrap' }}>
            <span style={{ color: x.flagged ? '#B3322A' : '#17733F' }}>
              {t('tank.litersU', { n: signedLiters(x.varianceLiters) })}
            </span>
            <span style={{ marginLeft: 6, color: '#B3322A', fontWeight: 500 }}>
              {t('tank.diffNote', {
                s: litersNum(x.bookLiters),
                d: litersNum(x.measuredLiters),
              })}
            </span>
          </span>
        ) : (
          DASH
        ),
    },
  ];

  const kpiClick = (active: boolean) => (active ? t('fdoc.kpi.clear') : t('fdoc.kpi.click'));
  const pickTab = (k: Tab) => setTab((cur) => (cur === k ? 'all' : k));
  const asOf = t('veh.kpi.asOf', { d: formatDate(new Date(), lang, ys) });
  const counts = tank?.counts;
  const total = counts ? (counts as Record<Tab, number>)[tab] : undefined;
  // FLT-183: ซ่อนเมื่อทั้งลิตรและเงินเป็น 0 · สูญหาย/เกิน ตามเครื่องหมายของเงิน (เงิน 0 = ใช้เครื่องหมายลิตร)
  const isZero = (v: string) => /^-?0(\.0+)?$/.test(v);
  const loss =
    tank && !(isZero(tank.lossThisMonthL) && isZero(tank.lossThisMonthAmount)) ? tank : null;
  const gain = loss
    ? isZero(loss.lossThisMonthAmount)
      ? loss.lossThisMonthL.startsWith('-')
      : loss.lossThisMonthAmount.startsWith('-')
    : false;
  const lossText = loss
    ? t(gain ? 'tank.gainMonth' : 'tank.lossMonth', {
        l: litersNum(loss.lossThisMonthL.replace('-', '')),
        a: money(loss.lossThisMonthAmount.replace('-', '')),
      })
    : null;
  const filtered = who.trim() !== '';
  const actions = !tank ? (
    canApprove && tanks.isSuccess ? (
      <Button variant="primary" icon="plus" onClick={() => setSetup(true)}>
        {t('tank.setup')}
      </Button>
    ) : null
  ) : canWrite ? (
    <>
      <Button variant="secondary" icon="fuel" onClick={() => setForm('out')}>
        {t('tank.act.out')}
      </Button>
      <Button variant="secondary" icon="ruler" onClick={() => setForm('meas')}>
        {t('tank.act.meas')}
      </Button>
      <Button variant="primary" icon="plus" onClick={() => setForm('in')}>
        {t('tank.act.in')}
      </Button>
    </>
  ) : null;

  return (
    <>
      <PageHeader title={t('page.tank.title')} sub={t('page.tank.sub')} actions={actions} />
      <div className="tms-kpis">
        <KpiCard
          label={t('tank.kpi.bal')}
          tone="info"
          value={tank ? litersNum(tank.bookLiters) : '—'}
          sub={asOf}
        />
        <KpiCard
          label={t('tank.kpi.in')}
          value={tank ? litersNum(tank.receivedThisMonthL) : '—'}
          sub={kpiClick(tab === 'in')}
          active={tab === 'in'}
          activeLabel={t('fdoc.kpi.on')}
          onClick={() => pickTab('in')}
        />
        <KpiCard
          label={t('tank.kpi.out')}
          value={tank ? litersNum(tank.dispensedThisMonthL) : '—'}
          sub={kpiClick(tab === 'out')}
          active={tab === 'out'}
          activeLabel={t('fdoc.kpi.on')}
          onClick={() => pickTab('out')}
        />
        <KpiCard
          label={t('tank.kpi.flag')}
          tone="err"
          value={tank ? tank.counts.flag.toLocaleString('en-US') : '—'}
          sub={kpiClick(tab === 'flag')}
          active={tab === 'flag'}
          activeLabel={t('fdoc.kpi.on')}
          onClick={() => pickTab('flag')}
        />
      </div>
      <div className="tms-listbody">
        <StatusTabs
          value={tab}
          onChange={(k) => setTab(k as Tab)}
          items={TABS.map((k) => ({
            key: k,
            label: t(`tank.tab.${k}` as MessageKey),
            ...(counts ? { count: (counts as Record<Tab, number>)[k] } : {}),
          }))}
        />
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 32 }}>
          <SavedViewMenu b={views} onToast={setToast} />
          {all.length > 1 && tank && (
            <select
              aria-label={t('tank.pick')}
              className="tms-select"
              style={{ height: 32, width: 'auto', minWidth: 180 }}
              value={tank.id}
              onChange={(e) => {
                setTankId(e.target.value);
                closeMove();
              }}
            >
              {all.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
          )}
          {tank && canApprove && (
            <>
              <Button variant="ghost" size="sm" icon="settings" onClick={() => setEditing(true)}>
                {t('tank.settings')}
              </Button>
              <Button variant="ghost" size="sm" icon="plus" onClick={() => setSetup(true)}>
                {t('tank.add')}
              </Button>
            </>
          )}
          <span style={{ marginLeft: 'auto', color: '#3B424C', fontSize: 13 }}>
            {lossText && (
              <span
                style={{ marginRight: 12, color: gain ? '#17733F' : '#B3322A' }}
                data-testid="tank-loss"
              >
                {lossText}
              </span>
            )}
            {total !== undefined && !filtered && t('table.total', { n: total })}
          </span>
        </div>
        {tanks.isError || list.q.isError ? (
          <EmptyState
            icon="circle-alert"
            title={t('tank.loadError')}
            description={problemText(tanks.error ?? list.q.error, t) ?? ''}
            action={
              <Button
                variant="secondary"
                icon="refresh-cw"
                onClick={() => (tanks.isError ? tanks.refetch() : list.q.refetch())}
              >
                {t('cust.retry')}
              </Button>
            }
          />
        ) : (
          <DataTable
            key={JSON.stringify(filters)}
            columns={columns}
            rows={list.loading || !tank ? [] : list.rows}
            rowId={(x) => x.id}
            activeId={open}
            loading={tanks.isLoading || (!!tank && list.loading)}
            labels={tableLabels(t)}
            filters={{ who }}
            hiddenColumns={hidden}
            onHiddenColumnsChange={setHidden}
            onFilterChange={(k, v) => k === 'who' && setWho(v)}
            onRowClick={(x) => openMove(x.id)}
            selectable={false}
            rowMenu={(x) => [
              { label: t('tank.menu.view'), icon: 'eye', run: () => openMove(x.id) },
            ]}
            onExportCsv={false}
            empty={
              <EmptyState
                icon="search-x"
                title={t(tank ? 'table.emptyTitle' : 'tank.noTank')}
                description={t(tank ? 'table.noMatch' : 'tank.noTankDesc')}
                action={
                  !tank ? (
                    canApprove ? (
                      <Button variant="primary" icon="plus" onClick={() => setSetup(true)}>
                        {t('tank.setup')}
                      </Button>
                    ) : undefined
                  ) : canWrite && !filtered && tab === 'all' ? (
                    <Button variant="primary" icon="plus" onClick={() => setForm('in')}>
                      {t('tank.act.in')}
                    </Button>
                  ) : undefined
                }
              />
            }
            page={{
              ...list.page,
              ...(list.loading || !tank ? { rowsOnPage: 0 } : {}),
              ...(total !== undefined && !filtered ? { total } : {}),
            }}
            onPageSize={list.setSize}
            onNext={list.next}
            onPrev={list.prev}
            onGoto={list.goto}
          />
        )}
      </div>
      {open && tank && (
        <TankDrawer
          id={open}
          tanks={all}
          canApprove={canApprove}
          onClose={closeMove}
          onToast={setToast}
        />
      )}
      {form && tank && (
        <TankFormDrawer
          kind={form}
          tank={tank}
          onClose={() => setForm(null)}
          onDone={(msg) => {
            // ต้นแบบ cfDone: กลับแท็บทั้งหมด + toast
            setForm(null);
            setTab('all');
            setToast(msg);
          }}
        />
      )}
      {setup && (
        <SetupTankDrawer
          {...(all.length ? { defaultName: `${t('tank.defName')} ${all.length + 1}` } : {})}
          onClose={() => setSetup(false)}
          onDone={(name, id) => {
            setSetup(false);
            setTankId(id);
            setToast(t('tank.setupDone', { n: name }));
          }}
        />
      )}
      {editing && tank && (
        <EditTankDrawer
          tank={tank}
          onClose={() => setEditing(false)}
          onDone={(name) => {
            setEditing(false);
            setToast(t('tank.editDone', { n: name }));
          }}
        />
      )}
      <Toast message={toast} onClose={() => setToast(null)} closeLabel={t('drawer.close')} />
    </>
  );
}
