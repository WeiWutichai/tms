import { EmptyState, Icon, Toast } from '@tms/ui';
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { useNavigate } from 'react-router-dom';
import { formatDate, useI18n, type T } from '../../i18n';
import type { MessageKey } from '../../i18n/th';
import { can } from '../../nav';
import { PageHeader } from '../../shell/Header';
import { useMe } from '../../shell/AppShell';
import { problemText } from '../master/problems';
import { vehPlate } from '../vehicles/useVehicles';
import { CreateWorkOrderDrawer } from '../work-orders/WorkOrderDialogs';
import {
  monthCells,
  placeOn,
  planRowError,
  STATUS_TONE,
  statusKey,
  toRow,
  TONE,
  useActiveVehicleTypes,
  usePlans,
  usePmDue,
  useSavePlans,
  weekDays,
  type PlanRow,
  type PmDue,
} from './useMaintenance';

type View = 'month' | 'week' | 'list';
const card: CSSProperties = {
  background: '#FFFFFF',
  border: '1px solid #CDD1C8',
  borderRadius: 12,
  boxShadow: '0 1px 2px rgba(16,20,24,.06),0 2px 6px rgba(16,20,24,.04)',
  overflow: 'hidden',
};
const h2: CSSProperties = { margin: 0, fontSize: 15, fontWeight: 600, color: '#13213F' };
const num = (n: number) => Math.abs(n).toLocaleString('th-TH');
const parse = (d: string) => new Date(`${d}T00:00:00`);

/** ข้อความ "อีก N กม." / "เกิน N วัน" (ต้นแบบ pmItems `due`) */
export function dueText(t: T, e: PmDue): string {
  if (e.dueBy === 'km' && e.remainingKm !== null)
    return t(e.remainingKm < 0 ? 'fcal.overKm' : 'fcal.leftKm', { n: num(e.remainingKm) });
  if (e.remainingDays !== null)
    return t(e.remainingDays < 0 ? 'fcal.overDays' : 'fcal.leftDays', {
      n: num(e.remainingDays),
    });
  return '—';
}

/** segmented control ตามต้นแบบ (pill สีขาวบนพื้น #EEF0EC) */
function Seg<K extends string>({
  items,
  value,
  onChange,
  label,
  scroll,
}: {
  items: { k: K; l: string }[];
  value: K;
  onChange: (k: K) => void;
  label: string;
  /** แถวเดียว เลื่อนแนวนอน (ตัวเลือกประเภทรถมีได้หลายค่า) */
  scroll?: boolean;
}) {
  return (
    <div
      role="tablist"
      aria-label={label}
      style={{
        display: 'inline-flex',
        gap: 2,
        padding: 3,
        background: '#EEF0EC',
        border: '1px solid #D9DCD4',
        borderRadius: 999,
        flexWrap: scroll ? 'nowrap' : 'wrap',
        alignSelf: 'flex-start',
        ...(scroll ? { maxWidth: '100%', overflowX: 'auto', boxSizing: 'border-box' } : {}),
      }}
    >
      {items.map(({ k, l }) => {
        const on = k === value;
        return (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={on}
            onClick={() => onChange(k)}
            style={{
              height: 30,
              padding: '0 14px',
              border: 0,
              borderRadius: 999,
              background: on ? '#FFFFFF' : 'transparent',
              color: on ? '#2257C4' : '#3B424C',
              fontWeight: on ? 600 : 500,
              boxShadow: on ? '0 1px 2px rgba(16,24,40,.08), 0 0 0 1px #D9DCD4' : 'none',
              cursor: 'pointer',
              whiteSpace: 'nowrap',
              flexShrink: 0,
            }}
          >
            {l}
          </button>
        );
      })}
    </div>
  );
}

function Pill({ e, missing }: { e: PmDue; missing?: boolean }) {
  const { t } = useI18n();
  const b = TONE[missing ? 'warn' : STATUS_TONE[e.status]];
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        height: 24,
        padding: '0 10px',
        borderRadius: 999,
        background: b.bg,
        color: b.c,
        fontSize: 12,
        fontWeight: 600,
        whiteSpace: 'nowrap',
        flexShrink: 0,
      }}
    >
      {missing ? t('fcal.noOdo') : t(statusKey(e.status))}
    </span>
  );
}

/**
 * รถ → ปฏิทินซ่อมบำรุง (PLAN §11.1 · docs/04 B2 ข้อ 3 + B2.2 · spec/06 FLT-D) — ต้นแบบ TMS v4 vFCal (`fcal`)
 * - ซ้าย: ปฏิทิน เดือน / สัปดาห์ / รายการ (60 วันข้างหน้า) + คำอธิบายสี · คลิกงาน = โปรไฟล์รถ
 *   (ต้นแบบเปิดแท็บซ่อมบำรุงของโปรไฟล์ — โปรไฟล์ยังไม่มีแท็บนี้ [OPEN spec/12 §3])
 * - ขวา: ครบกำหนดใน 14 วัน (สร้างใบสั่งซ่อม / มีใบสั่งซ่อมแล้ว) · แผน PM ต่อประเภทรถ (ทุก N กม. · ทุก N วัน · เตือน (วัน)) + บันทึกแผน PM
 * - เดือน/สัปดาห์ = ของวันนี้ (ต้นแบบไม่มีปุ่มเลื่อนเดือน) · วันครบ = วันที่ถึงก่อนระหว่างรอบวันกับวันคาดจาก กม./วัน เฉลี่ย
 * - "เพิ่มงาน" ในตารางแผน PM ต้นแบบไม่มี (มีแต่ค่าตัวอย่าง) — บริษัทใหม่ยังไม่มีแผน [DECISION spec/12 §3]
 */
export function MaintenanceCalendarPage() {
  const { t, lang } = useI18n();
  const me = useMe();
  const ys = (me.data?.tenant.yearStyle as 'BE' | 'CE') ?? 'BE';
  const canWrite = can(me.data?.scopes ?? [], 'work-orders:write');
  const navigate = useNavigate();
  const due = usePmDue();
  const [view, setView] = useState<View>('month');
  const [toast, setToast] = useState<string | null>(null);
  const [making, setMaking] = useState<PmDue | null>(null);
  const today = due.data?.today ?? new Date().toISOString().slice(0, 10);
  const items = due.data?.data ?? [];
  const fd = (d: string) => formatDate(parse(d), lang, ys);

  const when = (e: PmDue) =>
    e.remainingDays === null || !e.effectiveDate
      ? '—'
      : e.remainingDays < 0
        ? t('fcal.whenOver', { n: -e.remainingDays })
        : e.remainingDays === 0
          ? t('fcal.today')
          : t('fcal.whenIn', { d: fd(e.effectiveDate), n: e.remainingDays });
  const open = (e: PmDue) => navigate(`/fleet/vehicles/${e.vehicle.id}`);
  const plate = (e: PmDue) => vehPlate(t, e.vehicle);

  const cells = useMemo(() => monthCells(today), [today]);
  const week = useMemo(() => weekDays(today), [today]);
  const firstOfMonth = `${today.slice(0, 8)}01`;
  const at = (day: string, first: string) => items.filter((e) => placeOn(e, first) === day);
  const dn = Array.from({ length: 7 }, (_, i) => t(`fcal.dn.${i}` as MessageKey));
  const title =
    view === 'week'
      ? t('fcal.weekTitle', { a: parse(week[0]!).getDate(), b: fd(week[6]!) })
      : view === 'list'
        ? t('fcal.listTitle')
        : t('fcal.monthTitle', {
            m: t(`fcal.month.${Number(today.slice(5, 7))}` as MessageKey),
            y: Number(today.slice(0, 4)) + (ys === 'BE' ? 543 : 0),
          });
  const soon = items.filter(
    (e) =>
      e.status === 'OVERDUE' ||
      e.status === 'DUE_SOON' ||
      e.odometerMissing ||
      (e.remainingDays !== null && e.remainingDays <= 14),
  );
  const list = items.filter((e) => e.remainingDays === null || e.remainingDays <= 60);

  const evBtn = (e: PmDue, big: boolean) => {
    const b = TONE[STATUS_TONE[e.status]];
    return (
      <button
        key={`${e.vehicle.id}|${e.plan.id}`}
        type="button"
        onClick={() => open(e)}
        title={`${plate(e)} · ${e.plan.name} · ${dueText(t, e)}`}
        style={{
          border: 0,
          borderLeft: `3px solid ${b.c}`,
          background: b.bg,
          borderRadius: big ? 8 : 6,
          padding: big ? '6px 8px' : '3px 6px',
          textAlign: 'left',
          cursor: 'pointer',
          display: 'flex',
          flexDirection: 'column',
          gap: big ? 2 : 0,
          minWidth: 0,
          color: '#101418',
        }}
      >
        <span className="tms-num" style={{ fontSize: 12, fontWeight: 600, color: b.c }}>
          {plate(e)}
        </span>
        <span
          style={{
            fontSize: big ? 13 : 12,
            fontWeight: big ? 500 : 400,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {e.plan.name}
        </span>
        {big && <span style={{ fontSize: 12, color: '#3B424C' }}>{dueText(t, e)}</span>}
      </button>
    );
  };

  return (
    <>
      <PageHeader title={t('page.fcal.title')} sub={t('page.fcal.sub')} />
      <div
        className="tms-fcal"
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(0,1fr) 360px',
          gap: 20,
          alignItems: 'start',
          flex: '1 1 0',
        }}
      >
        <div
          style={{
            ...card,
            display: 'flex',
            flexDirection: 'column',
            minHeight: 'calc(100vh - 220px)',
          }}
        >
          <div
            style={{
              padding: '14px 20px',
              borderBottom: '1px solid #E4E6E0',
              display: 'flex',
              alignItems: 'center',
              gap: 16,
              flexWrap: 'wrap',
            }}
          >
            <h2 style={{ ...h2, fontSize: 18 }}>{title}</h2>
            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', flex: 1 }}>
              {(
                [
                  ['fcal.lg.over', 'err'],
                  ['fcal.lg.due', 'warn'],
                  ['fcal.lg.plan', 'info'],
                ] as const
              ).map(([l, k]) => (
                <span
                  key={l}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    fontSize: 13,
                    color: '#3B424C',
                    whiteSpace: 'nowrap',
                  }}
                >
                  <span style={{ width: 10, height: 10, borderRadius: 3, background: TONE[k].c }} />
                  {t(l)}
                </span>
              ))}
            </div>
            <Seg
              label={t('fcal.view')}
              value={view}
              onChange={setView}
              items={[
                { k: 'month', l: t('fcal.v.month') },
                { k: 'week', l: t('fcal.v.week') },
                { k: 'list', l: t('fcal.v.list') },
              ]}
            />
          </div>
          {due.isError ? (
            <EmptyState
              icon="circle-alert"
              title={t('fcal.loadError')}
              description={problemText(due.error, t) ?? ''}
            />
          ) : view === 'month' ? (
            <>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(7,minmax(0,1fr))',
                  background: '#EEF0EC',
                  borderBottom: '1px solid #E4E6E0',
                }}
              >
                {dn.map((d) => (
                  <span
                    key={d}
                    style={{
                      padding: '8px 10px',
                      fontSize: 12.5,
                      fontWeight: 500,
                      color: '#3B424C',
                    }}
                  >
                    {d}
                  </span>
                ))}
              </div>
              <div
                data-testid="fcal-month"
                style={{
                  flex: 1,
                  display: 'grid',
                  gridTemplateColumns: 'repeat(7,minmax(0,1fr))',
                  gridAutoRows: 'minmax(120px,1fr)',
                }}
              >
                {cells.map(({ day, inMonth }) => {
                  const L = inMonth ? at(day, firstOfMonth) : [];
                  const isToday = day === today;
                  return (
                    <div
                      key={day}
                      style={{
                        background: inMonth ? '#FFFFFF' : '#FAFAF8',
                        borderRight: '1px solid #EEF0EC',
                        borderBottom: '1px solid #EEF0EC',
                        padding: 6,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                        minWidth: 0,
                      }}
                    >
                      <span
                        style={{
                          alignSelf: 'flex-start',
                          minWidth: 24,
                          height: 24,
                          padding: '0 6px',
                          boxSizing: 'border-box',
                          borderRadius: 999,
                          background: isToday ? '#2257C4' : 'transparent',
                          color: isToday ? '#FFFFFF' : inMonth ? '#101418' : '#8A9099',
                          fontSize: 13,
                          fontWeight: 600,
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        {parse(day).getDate()}
                      </span>
                      {L.slice(0, 3).map((e) => evBtn(e, false))}
                      {L.length > 3 && (
                        <span
                          style={{
                            fontSize: 12,
                            color: '#2257C4',
                            fontWeight: 500,
                            paddingLeft: 4,
                          }}
                        >
                          {t('fcal.more', { n: L.length - 3 })}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          ) : view === 'week' ? (
            <div
              style={{ flex: 1, display: 'grid', gridTemplateColumns: 'repeat(7,minmax(0,1fr))' }}
            >
              {week.map((day, i) => {
                const L = at(day, week[0]!);
                return (
                  <div
                    key={day}
                    style={{
                      borderRight: '1px solid #EEF0EC',
                      display: 'flex',
                      flexDirection: 'column',
                      minWidth: 0,
                    }}
                  >
                    <div
                      style={{
                        padding: 10,
                        borderBottom: '1px solid #E4E6E0',
                        background: '#F4F5F2',
                        fontWeight: 600,
                        color: day === today ? '#2257C4' : '#101418',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {t('fcal.weekHead', {
                        d: dn[i]!,
                        n: parse(day).getDate(),
                        m: t(`fcal.mshort.${Number(day.slice(5, 7))}` as MessageKey),
                      })}
                    </div>
                    <div style={{ padding: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {L.map((e) => evBtn(e, true))}
                      {!L.length && (
                        <span style={{ fontSize: 13, color: '#8A9099', padding: 4 }}>
                          {t('fcal.noJob')}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div style={{ flex: 1, overflow: 'auto' }}>
              {!list.length && !due.isLoading && (
                <EmptyState
                  icon="calendar-check"
                  title={t('fcal.emptyTitle')}
                  description={t('fcal.emptyDesc')}
                />
              )}
              {list.map((e) => (
                <div
                  key={`${e.vehicle.id}|${e.plan.id}`}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '140px 160px minmax(0,1fr) 200px auto',
                    gap: 12,
                    alignItems: 'center',
                    padding: '10px 20px',
                    borderBottom: '1px solid #EEF0EC',
                  }}
                >
                  <span
                    className="tms-num"
                    style={{ fontSize: 13, fontWeight: 500, color: '#2257C4' }}
                  >
                    {plate(e)}
                  </span>
                  <span style={{ fontSize: 13, color: '#3B424C' }}>{when(e)}</span>
                  <span style={{ fontWeight: 500 }}>{e.plan.name}</span>
                  <span style={{ fontSize: 13, color: '#3B424C' }}>{dueText(t, e)}</span>
                  <Pill e={e} />
                </div>
              ))}
            </div>
          )}
        </div>
        <div
          style={{ display: 'flex', flexDirection: 'column', gap: 20, position: 'sticky', top: 76 }}
        >
          <div
            style={{
              ...card,
              display: 'flex',
              flexDirection: 'column',
              maxHeight: 'calc(100vh - 420px)',
              minHeight: 280,
            }}
          >
            <div
              style={{
                padding: '14px 16px',
                borderBottom: '1px solid #E4E6E0',
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                flexShrink: 0,
              }}
            >
              <h2 style={{ ...h2, flex: 1 }}>{t('fcal.due14')}</h2>
              <span
                style={{
                  minWidth: 22,
                  height: 20,
                  padding: '0 7px',
                  borderRadius: 999,
                  background: '#FCF0DC',
                  color: '#8F5500',
                  fontSize: 12,
                  fontWeight: 600,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {soon.length}
              </span>
            </div>
            <div
              data-testid="fcal-due"
              style={{
                overflowY: 'auto',
                padding: 8,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              {!soon.length && !due.isLoading && (
                <span style={{ fontSize: 13, color: '#8A9099', padding: 8 }}>
                  {t('fcal.noDue')}
                </span>
              )}
              {soon.map((e) => (
                <div
                  key={`${e.vehicle.id}|${e.plan.id}`}
                  style={{
                    border: '1px solid #E4E6E0',
                    borderLeft: `3px solid ${TONE[STATUS_TONE[e.status]].c}`,
                    borderRadius: 10,
                    padding: '10px 12px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span
                      className="tms-num"
                      style={{ fontSize: 13, fontWeight: 600, color: '#13213F', flex: 1 }}
                    >
                      {plate(e)}
                    </span>
                    {e.odometerMissing && e.status !== 'OVERDUE' && e.status !== 'DUE_SOON' ? (
                      <Pill e={e} missing />
                    ) : (
                      <Pill e={e} />
                    )}
                  </div>
                  <span style={{ fontWeight: 500 }}>{e.plan.name}</span>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                  >
                    <span style={{ fontSize: 13, color: '#3B424C' }}>
                      {dueText(t, e)} · {when(e)}
                    </span>
                    {e.workOrder ? (
                      <button
                        type="button"
                        onClick={() => navigate(`/fleet/work-orders?wo=${e.workOrder!.id}`)}
                        style={{
                          border: 0,
                          background: 'transparent',
                          padding: 0,
                          fontSize: 13,
                          color: '#2257C4',
                          fontWeight: 500,
                          whiteSpace: 'nowrap',
                          cursor: 'pointer',
                        }}
                      >
                        {t('fcal.planned')}
                      </button>
                    ) : (
                      canWrite && (
                        <button
                          type="button"
                          onClick={() => setMaking(e)}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6,
                            height: 30,
                            padding: '0 12px',
                            border: '1px solid #9DB6E3',
                            borderRadius: 999,
                            background: '#FFFFFF',
                            color: '#2257C4',
                            fontWeight: 500,
                            cursor: 'pointer',
                            whiteSpace: 'nowrap',
                            fontSize: 13,
                          }}
                        >
                          {t('fcal.makeWo')}
                        </button>
                      )
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
          <PlanPanel canWrite={canWrite} onToast={setToast} />
        </div>
      </div>
      {making && (
        <CreateWorkOrderDrawer
          open
          vehicleId={making.vehicle.id}
          pm={{ planId: making.plan.id, name: making.plan.name }}
          onClose={() => setMaking(null)}
          onSaved={(w) => {
            setMaking(null);
            void due.refetch();
            navigate(`/fleet/work-orders?wo=${w.id}`);
          }}
        />
      )}
      <Toast message={toast} onClose={() => setToast(null)} closeLabel={t('drawer.close')} />
    </>
  );
}

/** แผง "แผน PM ต่อประเภทรถ" (ต้นแบบ vFCal types + rules + saveRules) */
export function PlanPanel({
  canWrite,
  onToast,
}: {
  canWrite: boolean;
  onToast: (s: string) => void;
}) {
  const { t } = useI18n();
  const types = useActiveVehicleTypes();
  const list = types.data?.data ?? [];
  const [type, setType] = useState<string | null>(null);
  const cur = type ?? list[0]?.id ?? null;
  const plans = usePlans(cur);
  const before = useMemo(() => (plans.data?.data ?? []).map(toRow), [plans.data]);
  const beforeKey = JSON.stringify(before);
  const [rows, setRows] = useState<PlanRow[]>([]);
  // โหลดใหม่/สลับประเภท → แถวตามค่าที่บันทึก (เทียบด้วยค่า ไม่ใช่ reference)
  useEffect(() => setRows(JSON.parse(beforeKey) as PlanRow[]), [beforeKey]);
  const save = useSavePlans();
  const [err, setErr] = useState<string | null>(null);
  const set = (j: number, k: keyof PlanRow, v: string) =>
    setRows((rs) => rs.map((r, i) => (i === j ? { ...r, [k]: v } : r)));
  const typeName = list.find((x) => x.id === cur)?.name ?? '';
  const inp: CSSProperties = {
    height: 30,
    padding: '0 6px',
    border: '1px solid #C9CDC3',
    borderRadius: 6,
    fontVariantNumeric: 'tabular-nums',
    fontSize: 13,
    textAlign: 'right',
    width: '100%',
    boxSizing: 'border-box',
  };
  const grid: CSSProperties = {
    display: 'grid',
    gridTemplateColumns: 'minmax(0,1fr) 72px 60px 56px',
    gap: 6,
  };
  const onSave = () => {
    const bad = rows.map(planRowError).find((x) => x);
    if (bad) {
      setErr(t(bad));
      return;
    }
    setErr(null);
    if (!cur) return;
    save.mutate(
      { vehicleTypeId: cur, rows, before },
      {
        onSuccess: (r) =>
          r.failed.length
            ? setErr(t('fcal.saveFail', { n: r.failed.join(', ') }))
            : onToast(t('fcal.saved', { t: typeName })),
        onError: (e) => setErr(problemText(e, t)),
      },
    );
  };
  return (
    <div
      style={{
        ...card,
        overflow: 'visible',
        padding: '14px 16px',
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      }}
    >
      <h2 style={h2}>{t('fcal.plan')}</h2>
      {list.length > 0 && cur && (
        <Seg
          label={t('fcal.plan')}
          scroll
          value={cur}
          onChange={(k) => {
            setType(k);
            setErr(null);
          }}
          items={list.map((x) => ({ k: x.id, l: x.name }))}
        />
      )}
      <div style={{ border: '1px solid #E4E6E0', borderRadius: 10, overflow: 'hidden' }}>
        <div
          style={{
            ...grid,
            padding: '8px 10px',
            background: '#EEF0EC',
            fontSize: 12.5,
            fontWeight: 500,
            color: '#3B424C',
          }}
        >
          <span>{t('fcal.col.job')}</span>
          <span>{t('fcal.col.km')}</span>
          <span>{t('fcal.col.days')}</span>
          <span>{t('fcal.col.warn')}</span>
        </div>
        {rows.map((x, j) => (
          <div
            key={x.id ?? `new-${j}`}
            style={{
              ...grid,
              padding: '6px 10px',
              borderTop: '1px solid #EEF0EC',
              alignItems: 'center',
            }}
          >
            {x.id ? (
              <span style={{ fontSize: 13, lineHeight: 1.35 }}>
                {x.name}
                {x.allTypes && (
                  <span
                    style={{
                      display: 'inline-flex',
                      marginLeft: 6,
                      height: 20,
                      padding: '0 6px',
                      borderRadius: 999,
                      background: '#EBEDE8',
                      color: '#3B424C',
                      fontSize: 11.5,
                      fontWeight: 500,
                      alignItems: 'center',
                      verticalAlign: 'middle',
                    }}
                  >
                    {t('fcal.allTypes')}
                  </span>
                )}
              </span>
            ) : (
              <input
                aria-label={t('fcal.col.job')}
                value={x.name}
                placeholder={t('fcal.newPh')}
                onChange={(e) => set(j, 'name', e.target.value)}
                style={{ ...inp, textAlign: 'left' }}
              />
            )}
            <input
              aria-label={`${x.name} ${t('fcal.col.km')}`}
              value={x.km}
              disabled={!canWrite || !!x.allTypes}
              placeholder="—"
              inputMode="numeric"
              onChange={(e) => set(j, 'km', e.target.value)}
              style={inp}
            />
            <input
              aria-label={`${x.name} ${t('fcal.col.days')}`}
              value={x.days}
              disabled={!canWrite || !!x.allTypes}
              placeholder="—"
              inputMode="numeric"
              onChange={(e) => set(j, 'days', e.target.value)}
              style={inp}
            />
            <input
              aria-label={`${x.name} ${t('fcal.col.warn')}`}
              value={x.warn}
              disabled={!canWrite || !!x.allTypes}
              inputMode="numeric"
              onChange={(e) => set(j, 'warn', e.target.value)}
              style={inp}
            />
          </div>
        ))}
        {!rows.length && !plans.isLoading && (
          <div
            style={{
              padding: '10px',
              borderTop: '1px solid #EEF0EC',
              fontSize: 13,
              color: '#8A9099',
            }}
          >
            {t('fcal.noPlan')}
          </div>
        )}
      </div>
      {err && (
        <span role="alert" className="tms-field-error">
          {err}
        </span>
      )}
      {canWrite && cur && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={onSave}
            disabled={save.isPending}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              height: 36,
              padding: '0 14px',
              border: '1px solid #9DB6E3',
              borderRadius: 999,
              background: '#FFFFFF',
              color: '#2257C4',
              fontWeight: 500,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            <Icon n="save" s={16} />
            {t('fcal.savePlan')}
          </button>
          <button
            type="button"
            onClick={() =>
              setRows((rs) => [
                ...rs,
                { id: null, version: 0, name: '', km: '', days: '', warn: '7' },
              ])
            }
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              height: 36,
              padding: '0 10px',
              border: 0,
              background: 'transparent',
              color: '#2257C4',
              fontWeight: 500,
              cursor: 'pointer',
            }}
          >
            <Icon n="plus" s={16} />
            {t('fcal.addJob')}
          </button>
        </div>
      )}
    </div>
  );
}
