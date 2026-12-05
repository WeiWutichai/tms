import { Icon, Toast } from '@tms/ui';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useI18n } from '../../i18n';
import { can } from '../../nav';
import { useMe } from '../../shell/AppShell';
import { PageHeader } from '../../shell/Header';
import { glSupport, prefersReducedMotion } from './mapLib';
import {
  TrackMap,
  type MapMode,
  type MapStatus,
  type ReplayView,
  type TrackMapHandle,
} from './TrackMap';
import {
  alertsOf,
  dropProgress,
  etaColor,
  etaIcon,
  etaText,
  hhmm,
  isSub,
  KPI,
  KPI_KEYS,
  pointAt,
  routeEnds,
  STATE_BADGE,
  TAB,
  TAB_KEYS,
  TONE,
  visibleTrips,
  type KpiKey,
  type SrcKey,
  type TabKey,
  type TrackedTrip,
} from './trackModel';
import { useTrackingBoard, useTripTrail } from './useTrack';

/** ค่าสไตล์ร่วมของแผงลอย (ต้นแบบ: ขาว ขอบ #CDD1C8 radius 12 เงา 2 ชั้น) */
const FLOAT: CSSProperties = {
  background: '#FFFFFF',
  border: '1px solid #CDD1C8',
  borderRadius: 12,
  boxShadow: '0 1px 2px rgba(16,20,24,.06),0 4px 14px rgba(16,20,24,.10)',
};
const MODE_KEY = 'tms_trk_mode';
/** ต้นแบบ fmt(): ทศนิยม 2 ตำแหน่ง */
const fmt = (n: number) =>
  n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** ค่าเริ่มต้นโหมด: จำต่อเครื่อง · ไม่เคยเลือก = 3 มิติ (ต้นแบบ) ยกเว้นไม่มี WebGL2 / ลดการเคลื่อนไหว (spec/04 EXE-013) */
function initialMode(): MapMode {
  try {
    const v = localStorage.getItem(MODE_KEY);
    if (v === '2d' || v === '3d') return v;
  } catch {
    /* ไม่มี storage */
  }
  return glSupport().gl2 && !prefersReducedMotion() ? '3d' : '2d';
}

function Badge({ trip, h = 22 }: { trip: TrackedTrip; h?: number }) {
  const { t } = useI18n();
  const b = STATE_BADGE[trip.trackingState];
  const tone = TONE[b.tone];
  return (
    <span
      style={{
        marginLeft: 'auto',
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        height: h,
        padding: '0 8px',
        borderRadius: 999,
        background: tone.bg,
        color: tone.c,
        fontSize: 12,
        fontWeight: 600,
        whiteSpace: 'nowrap',
      }}
    >
      <Icon n={b.icon} s={12} />
      {t(b.label)}
    </span>
  );
}

/**
 * DRV-243 ป้าย "คนขับปิดตำแหน่ง" — แอปคนขับรายงานว่าไม่ให้สิทธิ์/ปิด GPS ของเครื่อง (`driverLocation.state` ≠ ON)
 * ต้นแบบหน้าติดตามไม่มีป้ายนี้ → ใช้รูปป้ายเดียวกับ Badge (โทน err + ไอคอน locate-off ของต้นแบบแอปคนขับ S2) [DECISION spec/12 §3]
 */
export function LocOffBadge({ trip }: { trip: TrackedTrip }) {
  const { t } = useI18n();
  const l = trip.driverLocation;
  if (!l || l.state === 'ON') return null;
  return (
    <span
      data-testid="track-loc-off"
      title={t(`track.locOff.${l.state}` as const, { at: hhmm(l.since) })}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        height: 22,
        padding: '0 8px',
        borderRadius: 999,
        background: TONE.err.bg,
        color: TONE.err.c,
        fontSize: 12,
        fontWeight: 600,
        whiteSpace: 'nowrap',
        flexShrink: 0,
      }}
    >
      <Icon n="locate-off" s={12} />
      {t('track.locOff')}
    </span>
  );
}

function IconBtn({
  icon,
  title,
  onClick,
  size = 32,
  s = 18,
  style,
  disabled,
}: {
  icon: string;
  title: string;
  onClick(): void;
  size?: number;
  s?: number;
  style?: CSSProperties;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      disabled={disabled}
      className="trk-hover"
      style={{
        width: size,
        height: size,
        border: 0,
        borderRadius: 999,
        background: 'transparent',
        color: '#3B424C',
        cursor: disabled ? 'default' : 'pointer',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
        ...style,
      }}
    >
      <Icon n={icon} s={s} />
    </button>
  );
}

const outlineBtn: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
  height: 36,
  padding: '0 10px',
  border: '1px solid #9DB6E3',
  borderRadius: 999,
  background: '#FFFFFF',
  color: '#2257C4',
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
};

/**
 * ปฏิบัติการ → ติดตามรถ (P2D-ST6-T05; spec/04 §1 EXE-A + §1.1 EXE-A2) — หน้าตาตามต้นแบบ TMS v4 `vTrack()`:
 * แผนที่เต็มพื้นที่ + การ์ด KPI ลอยซ้ายบน + แผง "เที่ยววันนี้" ขวา (แท็บ/การ์ด/รายละเอียด) + แถบ "เที่ยวปัจจุบัน" ล่าง
 * + แจ้งเตือน/คำอธิบายสี/ตัวกรองซ้ายล่าง + ปุ่ม 2D/3D และกล้องขวาล่าง
 * ต่างจากต้นแบบ (spec/12 §3): ข้อมูลจริงเท่านั้น (ไม่มีรถวิ่งจำลอง/ปุ่มความเร็วเดโม) · ย้อนดูจากตำแหน่งที่เก็บจริง ·
 * ไม่มีปุ่ม "เปิดหน้าผู้รับ" ที่หัวหน้า (ลิงก์ผู้รับออกต่อ DO) · ETA โดยประมาณจากระยะเส้นตรง
 */
export function TrackPage() {
  const { t } = useI18n();
  const me = useMe();
  const navigate = useNavigate();
  const canCall = can(me.data?.scopes ?? [], 'trips:dispatch');
  const [auto, setAuto] = useState(true);
  const board = useTrackingBoard(auto);
  const [own, setOwn] = useState(true);
  const [sub, setSub] = useState(true);
  const [src, setSrc] = useState<SrcKey>('all');
  const [tab, setTab] = useState<TabKey>('all');
  const [kf, setKf] = useState<KpiKey | null>(null);
  const [selId, setSelId] = useState<string | null>(null);
  const [col, setCol] = useState(false);
  const [follow, setFollow] = useState(false);
  const [mode, setMode] = useState<MapMode>(initialMode);
  const [mapStatus, setMapStatus] = useState<MapStatus>('loading');
  const [noteX, setNoteX] = useState(false);
  const [bearing, setBearing] = useState(0);
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set());
  const [toast, setToast] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const mapRef = useRef<TrackMapHandle>(null);

  // ETA "ถึงใน N นาที" เดินตามนาฬิกา
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  useEffect(() => setNow(Date.now()), [board.dataUpdatedAt]);

  const trips = useMemo(() => board.data?.items ?? [], [board.data]);
  const base = useMemo(() => visibleTrips(trips, { own, sub, src }), [trips, own, sub, src]);
  const vis = useMemo(() => (kf ? base.filter(KPI[kf].fn) : base), [base, kf]);
  const list = vis.filter(TAB[tab].fn);
  const sel = trips.find((x) => x.tripId === selId) ?? null;

  // เส้นวิ่งจริง + ย้อนดู (ตำแหน่งที่เก็บจริง)
  const trail = useTripTrail(selId, auto);
  const items = useMemo(() => trail.data?.items ?? [], [trail.data]);
  const trailLine = useMemo(() => items.map((p) => [p.lng, p.lat] as [number, number]), [items]);
  const [rep, setRep] = useState(1);
  const [play, setPlay] = useState(false);
  const t0 = items[0] ? Date.parse(items[0].occurredAt) : null;
  const t1 = items.length ? Date.parse(items[items.length - 1]!.occurredAt) : null;
  const repAt = t0 !== null && t1 !== null ? t0 + (t1 - t0) * rep : null;
  const replay: ReplayView | null = useMemo(() => {
    if (rep >= 1 || repAt === null) return null;
    const p = pointAt(items, repAt);
    if (!p) return null;
    return {
      point: { lng: p.lng, lat: p.lat, heading: p.heading },
      cut: [...trailLine.slice(0, p.idx + 1), [p.lng, p.lat]],
    };
  }, [rep, repAt, items, trailLine]);
  useEffect(() => {
    if (!play) return;
    let last = performance.now();
    let raf = 0;
    const step = (ts: number) => {
      const dt = Math.min(0.25, (ts - last) / 1000);
      last = ts;
      // ต้นแบบ: เล่นจบใน 12 วินาที
      setRep((r) => {
        const n = Math.min(1, r + dt / 12);
        if (n >= 1) setPlay(false);
        return n;
      });
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [play]);

  const select = (id: string | null) => {
    setSelId(id);
    setFollow(false);
    setPlay(false);
    setRep(1);
    setCol(false);
  };
  const clearKf = () => {
    setKf(null);
    setTab('all');
  };
  const setModeKeep = (m: MapMode) => {
    try {
      localStorage.setItem(MODE_KEY, m);
    } catch {
      /* ไม่มี storage */
    }
    setMode(m);
    setFollow(false);
    setNoteX(false);
  };

  // ซูมให้เห็นรถทั้งหมดครั้งแรกที่แผนที่และข้อมูลพร้อม
  const fitted = useRef(false);
  useEffect(() => {
    if (fitted.current || mapStatus !== 'ready' || !board.data) return;
    fitted.current = true;
    mapRef.current?.fitAll();
  }, [mapStatus, board.data]);

  const noMap =
    mapStatus === 'no-gl' || mapStatus === 'load-failed' || mapStatus === 'render-failed';
  const note: [string, string, string, boolean] | null =
    mapStatus === 'no-gl'
      ? [t('track.note.noGl'), '#8F5500', 'triangle-alert', true]
      : mapStatus === 'load-failed' || mapStatus === 'render-failed'
        ? [t('track.note.mapFail'), '#8F5500', 'triangle-alert', true]
        : mapStatus === 'loading' && mode === '3d'
          ? [t('track.note.loading3d'), '#3B424C', 'loader', false]
          : null;

  const alerts = alertsOf(vis, dismissed, t);
  const AI: Record<string, [string, string]> = {
    LATE: ['clock', '#8F5500'],
    OFF_ROUTE: ['route-off', '#B3322A'],
    LONG_STOP: ['circle-pause', '#B3322A'],
  };
  const is3 = mode === '3d';
  const lastAt = board.dataUpdatedAt ? hhmm(new Date(board.dataUpdatedAt), true) : '—';

  return (
    <>
      <style>{`.trk-hover:hover:not(:disabled){background:#EEF0EC !important}.trk-card:hover{border-color:#2257C4 !important}.trk-blue:hover{background:#E9F0FA !important}`}</style>
      <PageHeader title={t('page.track.title')} sub={t('page.track.sub')} />
      <div
        data-screen-label="track"
        style={{
          position: 'relative',
          margin: '0 -24px -24px',
          height: 'max(600px, calc(100vh - 150px))',
          overflow: 'hidden',
          background: '#EBEDE8',
          borderTop: '1px solid #D9DCD4',
        }}
      >
        <div style={{ position: 'absolute', inset: 0, isolation: 'isolate', zIndex: 0 }}>
          {!noMap && (
            <TrackMap
              ref={mapRef}
              mode={mode}
              trips={vis}
              selectedId={selId}
              follow={follow}
              trail={selId ? trailLine : null}
              replay={replay}
              now={now}
              t={t}
              onSelect={(id) => select(id)}
              onOpenTrip={(id) => navigate(`/trips?open=${id}`)}
              onFollowOff={() => setFollow(false)}
              onBearing={setBearing}
              onStatus={setMapStatus}
            />
          )}
        </div>

        {note && !noteX && (
          <div
            role="status"
            style={{
              ...FLOAT,
              position: 'absolute',
              top: 16,
              left: '50%',
              transform: 'translateX(-50%)',
              zIndex: 4,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              height: 36,
              padding: '0 6px 0 14px',
              whiteSpace: 'nowrap',
              color: note[1],
              fontSize: 13,
              fontWeight: 500,
            }}
          >
            <Icon n={note[2]} s={16} />
            {note[0]}
            {note[3] && (
              <IconBtn
                icon="x"
                s={14}
                size={26}
                title={t('track.alert.close')}
                onClick={() => setNoteX(true)}
              />
            )}
          </div>
        )}

        {/* KPI ลอยซ้ายบน (ต้นแบบ trk.kpis) */}
        <div
          style={{
            position: 'absolute',
            left: 16,
            top: 16,
            zIndex: 2,
            display: 'flex',
            gap: 8,
            flexWrap: 'wrap',
            maxWidth: 'calc(100% - 520px)',
          }}
        >
          {KPI_KEYS.map((k) => {
            const on = kf === k;
            return (
              <button
                key={k}
                type="button"
                title={t('track.kpi.title')}
                onClick={() => setKf((cur) => (cur === k ? null : k))}
                className="trk-card"
                style={{
                  ...FLOAT,
                  position: 'relative',
                  overflow: 'hidden',
                  minWidth: 128,
                  textAlign: 'left',
                  padding: '8px 14px 8px 16px',
                  background: on ? '#E9F0FA' : '#FFFFFF',
                  borderColor: on ? '#2257C4' : '#CDD1C8',
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                }}
              >
                <span
                  style={{
                    position: 'absolute',
                    left: 0,
                    top: 0,
                    bottom: 0,
                    width: 3,
                    background: KPI[k].color,
                  }}
                />
                <span
                  style={{
                    fontSize: 22,
                    fontWeight: 600,
                    lineHeight: 1.3,
                    fontVariantNumeric: 'tabular-nums',
                    color: KPI[k].color,
                  }}
                >
                  {board.data ? base.filter(KPI[k].fn).length : '—'}
                </span>
                <span style={{ fontSize: 12.5, color: '#3B424C', whiteSpace: 'nowrap' }}>
                  {t(KPI[k].label)}
                </span>
              </button>
            );
          })}
        </div>

        {/* แผงขวา: รายการ / รายละเอียด */}
        <div
          style={{
            ...FLOAT,
            position: 'absolute',
            right: 16,
            top: 16,
            zIndex: 3,
            width: 360,
            height: col ? 'auto' : 'calc(100% - 32px)',
            maxHeight: 'calc(100% - 32px)',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          {!sel ? (
            <>
              <div
                style={{
                  padding: '12px 12px 0 16px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                  borderBottom: '1px solid #E4E6E0',
                  flexShrink: 0,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 32 }}>
                  <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>
                    {t('track.list.title')}
                  </h2>
                  <span style={{ color: '#3B424C' }}>{t('track.list.n', { n: list.length })}</span>
                  {kf && (
                    <span
                      style={{
                        height: 26,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 2,
                        padding: '0 4px 0 10px',
                        borderRadius: 999,
                        background: '#E9F0FA',
                        color: '#2257C4',
                        fontSize: 12.5,
                        fontWeight: 500,
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {t(KPI[kf].label)}
                      <IconBtn
                        icon="x"
                        s={13}
                        size={20}
                        title={t('track.empty.clear')}
                        onClick={clearKf}
                        style={{ color: '#2257C4' }}
                      />
                    </span>
                  )}
                  <IconBtn
                    icon={col ? 'chevron-down' : 'chevron-up'}
                    title={col ? t('track.panel.expand') : t('track.panel.collapse')}
                    onClick={() => setCol((c) => !c)}
                    style={{ marginLeft: 'auto' }}
                  />
                </div>
                {!col && (
                  <div role="tablist" style={{ display: 'flex', gap: 18 }}>
                    {TAB_KEYS.map((k) => {
                      const a = tab === k;
                      return (
                        <button
                          key={k}
                          type="button"
                          role="tab"
                          aria-selected={a}
                          onClick={() => setTab(k)}
                          style={{
                            height: 36,
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                            padding: 0,
                            marginBottom: -1,
                            border: 0,
                            borderBottom: `2px solid ${a ? '#2257C4' : 'transparent'}`,
                            background: 'transparent',
                            color: a ? '#2257C4' : '#3B424C',
                            fontWeight: a ? 600 : 500,
                            cursor: 'pointer',
                          }}
                        >
                          {t(TAB[k].label)}
                          <span style={{ color: '#3B424C', fontWeight: 500 }}>
                            {vis.filter(TAB[k].fn).length}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
              {!col && (
                <div
                  style={{
                    flex: 1,
                    overflowY: 'auto',
                    padding: 12,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                    minHeight: 0,
                  }}
                >
                  {board.isPending &&
                    [0, 1, 2, 3].map((i) => (
                      <div
                        key={i}
                        data-testid="track-skeleton"
                        style={{
                          height: 112,
                          borderRadius: 12,
                          background: '#EEF0EC',
                          flexShrink: 0,
                        }}
                      />
                    ))}
                  {board.isError && (
                    <Empty
                      icon="triangle-alert"
                      title={t('track.error.t')}
                      action={t('track.error.retry')}
                      onAction={() => void board.refetch()}
                    />
                  )}
                  {board.data &&
                    list.map((x) => (
                      <TripCard
                        key={x.tripId}
                        trip={x}
                        now={now}
                        onClick={() => select(x.tripId)}
                      />
                    ))}
                  {board.data && list.length === 0 && (
                    <Empty
                      icon="map-pin-off"
                      title={t('track.empty.t')}
                      body={t('track.empty.d')}
                      action={t('track.empty.clear')}
                      onAction={() => {
                        clearKf();
                        setOwn(true);
                        setSub(true);
                        setSrc('all');
                      }}
                    />
                  )}
                </div>
              )}
            </>
          ) : (
            <Detail
              trip={sel}
              now={now}
              col={col}
              follow={follow}
              canCall={canCall}
              canFollow={!!sel.position && !noMap}
              onBack={() => select(null)}
              onCol={() => setCol((c) => !c)}
              onFollow={() => {
                setPlay(false);
                setRep(1);
                setFollow((f) => !f);
              }}
              onAll={() => mapRef.current?.fitTrip(sel.tripId)}
              onOpen={() => navigate(`/trips?open=${sel.tripId}`)}
            />
          )}
        </div>

        {/* แถบ "เที่ยวปัจจุบัน" (ต้นแบบ trk.hasSel) */}
        {sel && (
          <div
            data-testid="track-bar"
            style={{
              ...FLOAT,
              position: 'absolute',
              left: 312,
              right: col ? 76 : 452,
              bottom: 16,
              zIndex: 2,
              margin: '0 auto',
              maxWidth: 760,
              padding: '12px 16px',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 13, fontWeight: 600 }}>{t('track.bar.title')}</span>
              <span
                style={{
                  fontSize: 13,
                  fontWeight: 600,
                  color: '#2257C4',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {sel.vehicle.plate ?? '—'}
              </span>
              <span
                style={{
                  marginLeft: 'auto',
                  fontSize: 12,
                  color: '#3B424C',
                  fontVariantNumeric: 'tabular-nums',
                  whiteSpace: 'nowrap',
                }}
              >
                {t('track.bar.updated')}{' '}
                {sel.position
                  ? hhmm(sel.position.occurredAt, true)
                  : sel.lastEventAt
                    ? hhmm(sel.lastEventAt, true)
                    : '—'}
              </span>
            </div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit,minmax(96px,1fr))',
                gap: '10px 14px',
              }}
            >
              <Stat label={t('track.bar.speed')} unit={t('track.bar.kmh')}>
                {(() => {
                  const sp = replay ? pointAt(items, repAt!)?.speedKmh : sel.position?.speedKmh;
                  return sp != null ? String(Math.round(sp)) : '—';
                })()}
              </Stat>
              <Stat label={t('track.bar.remain')} unit={t('track.bar.km')}>
                {sel.trackingState === 'ARRIVED'
                  ? '0.0'
                  : sel.remainingKm != null
                    ? sel.remainingKm.toFixed(1)
                    : '—'}
              </Stat>
              <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                <span style={{ fontSize: 12, color: '#3B424C' }}>{t('track.bar.eta')}</span>
                <span
                  title={t('track.eta.estimated')}
                  style={{
                    fontSize: 16,
                    fontWeight: 600,
                    fontVariantNumeric: 'tabular-nums',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {sel.trackingState === 'ARRIVED'
                    ? sel.completedAt
                      ? hhmm(sel.completedAt)
                      : '—'
                    : sel.etaAt
                      ? hhmm(sel.etaAt)
                      : '—'}
                </span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                <span style={{ fontSize: 12, color: '#3B424C' }}>{t('track.bar.next')}</span>
                <span
                  style={{
                    fontSize: 14,
                    fontWeight: 600,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {sel.stops.find((s) => s.id === sel.nextStopId)?.name ?? t('track.bar.nextDone')}
                </span>
              </div>
            </div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                paddingTop: 10,
                borderTop: '1px solid #E4E6E0',
              }}
            >
              <button
                type="button"
                disabled={items.length < 2}
                title={
                  items.length < 2
                    ? t('track.bar.noTrail')
                    : play
                      ? t('track.bar.pause')
                      : t('track.bar.play')
                }
                aria-label={play ? t('track.bar.pause') : t('track.bar.play')}
                onClick={() => {
                  if (play) return setPlay(false);
                  setFollow(false);
                  if (rep >= 0.999) setRep(0);
                  setPlay(true);
                }}
                style={{
                  width: 32,
                  height: 32,
                  border: '1px solid #2257C4',
                  borderRadius: 999,
                  background: '#2257C4',
                  color: '#FFFFFF',
                  cursor: items.length < 2 ? 'default' : 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                  opacity: items.length < 2 ? 0.4 : 1,
                }}
              >
                <Icon n={play ? 'pause' : 'play'} s={15} />
              </button>
              <span style={{ fontSize: 12, color: '#3B424C', fontVariantNumeric: 'tabular-nums' }}>
                {t0 !== null ? hhmm(new Date(t0)) : '—'}
              </span>
              <input
                type="range"
                min={0}
                max={1000}
                step={1}
                value={Math.round(rep * 1000)}
                disabled={items.length < 2}
                aria-label={t('track.bar.range')}
                title={items.length < 2 ? t('track.bar.noTrail') : t('track.bar.range')}
                onChange={(e) => {
                  setPlay(false);
                  setFollow(false);
                  setRep(Math.max(0, Math.min(1, Number(e.target.value) / 1000)));
                }}
                style={{ flex: 1, minWidth: 80, accentColor: '#2257C4', margin: 0 }}
              />
              <span
                style={{
                  fontSize: 12,
                  color: '#101418',
                  fontWeight: 500,
                  fontVariantNumeric: 'tabular-nums',
                  whiteSpace: 'nowrap',
                }}
              >
                {rep >= 1 || repAt === null
                  ? t('track.bar.now', { time: hhmm(new Date(now)) })
                  : t('track.bar.past', { time: hhmm(new Date(repAt)) })}
              </span>
              <button
                type="button"
                className="trk-blue"
                onClick={() => {
                  setPlay(false);
                  setRep(1);
                }}
                style={{ ...outlineBtn, height: 28, fontSize: 12.5 }}
              >
                {t('track.bar.live')}
              </button>
            </div>
          </div>
        )}

        {/* ซ้ายล่าง: แจ้งเตือน + คำอธิบายสี + ตัวกรอง (ต้นแบบ trk.alerts / legend) */}
        <div
          style={{
            position: 'absolute',
            left: 16,
            bottom: 16,
            zIndex: 2,
            width: 280,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          {alerts.map((al) => (
            <div
              key={al.tripId}
              style={{ ...FLOAT, display: 'flex', alignItems: 'stretch', overflow: 'hidden' }}
            >
              <span style={{ width: 3, background: AI[al.state]![1], flexShrink: 0 }} />
              <button
                type="button"
                onClick={() => select(al.tripId)}
                style={{
                  flex: 1,
                  minWidth: 0,
                  textAlign: 'left',
                  border: 0,
                  background: 'transparent',
                  padding: '8px 4px 8px 10px',
                  cursor: 'pointer',
                  display: 'flex',
                  gap: 8,
                  alignItems: 'flex-start',
                  color: '#101418',
                }}
              >
                <Icon
                  n={AI[al.state]![0]}
                  s={16}
                  style={{ color: AI[al.state]![1], marginTop: 2 }}
                />
                <span
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    minWidth: 0,
                    lineHeight: 1.45,
                  }}
                >
                  <span
                    style={{ fontSize: 13, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}
                  >
                    {al.plate}
                  </span>
                  <span style={{ fontSize: 12.5, color: AI[al.state]![1], fontWeight: 500 }}>
                    {al.msg}
                  </span>
                </span>
              </button>
              <button
                type="button"
                title={t('track.alert.close')}
                aria-label={t('track.alert.close')}
                onClick={() => setDismissed((d) => new Set(d).add(al.tripId))}
                style={{
                  width: 30,
                  border: 0,
                  background: 'transparent',
                  color: '#3B424C',
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'flex-start',
                  justifyContent: 'center',
                  paddingTop: 8,
                }}
              >
                <Icon n="x" s={14} />
              </button>
            </div>
          ))}
          <div
            style={{
              ...FLOAT,
              padding: '10px 12px',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(2,max-content)',
                gap: '4px 14px',
              }}
            >
              {(
                [
                  ['track.legend.run', '#2257C4'],
                  ['track.legend.done', '#17733F'],
                  ['track.legend.late', '#8F5500'],
                  ['track.legend.alert', '#B3322A'],
                  [
                    'track.legend.sub',
                    'linear-gradient(#2257C4 0 35%,#FFFFFF 35% 65%,#2257C4 65%)',
                  ],
                ] as const
              ).map(([l, c]) => (
                <span key={l} style={legendItem}>
                  <span
                    style={{
                      width: 14,
                      height: 10,
                      borderRadius: 2,
                      background: c,
                      boxShadow: '0 0 0 1px #C9CDC3',
                      flexShrink: 0,
                    }}
                  />
                  {t(l)}
                </span>
              ))}
              <span style={legendItem}>
                <span style={{ width: 14, borderTop: '2px dashed #59606B', flexShrink: 0 }} />
                {t('track.legend.plan')}
              </span>
              <span style={legendItem}>
                <span style={{ width: 14, borderTop: '3px solid #2257C4', flexShrink: 0 }} />
                {t('track.legend.actual')}
              </span>
            </div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 14,
                paddingTop: 8,
                borderTop: '1px solid #E4E6E0',
                flexWrap: 'wrap',
              }}
            >
              <label style={checkLabel}>
                <input
                  type="checkbox"
                  checked={own}
                  onChange={() => setOwn((v) => !v)}
                  style={checkBox}
                />
                {t('track.own')}
              </label>
              <label style={checkLabel}>
                <input
                  type="checkbox"
                  checked={sub}
                  onChange={() => setSub((v) => !v)}
                  style={checkBox}
                />
                {t('track.subcon')}
              </label>
              <select
                value={src}
                title={t('track.src.title')}
                aria-label={t('track.src.title')}
                onChange={(e) => setSrc(e.target.value as SrcKey)}
                style={{
                  marginLeft: 'auto',
                  height: 28,
                  padding: '0 4px',
                  border: '1px solid #C9CDC3',
                  borderRadius: 6,
                  background: '#FFFFFF',
                  color: '#101418',
                  fontSize: 12.5,
                }}
              >
                <option value="all">{t('track.src.all')}</option>
                <option value="gps">{t('track.src.gps')}</option>
                <option value="app">{t('track.src.app')}</option>
              </select>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <label style={{ ...checkLabel, fontSize: 12, color: '#3B424C' }}>
                <input
                  type="checkbox"
                  checked={auto}
                  onChange={() => setAuto((v) => !v)}
                  style={{ ...checkBox, width: 14, height: 14 }}
                />
                {t('track.auto')}
              </label>
              <span
                style={{
                  marginLeft: 'auto',
                  fontSize: 12,
                  color: '#3B424C',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {t('track.last', { time: lastAt })}
              </span>
              <IconBtn
                icon="refresh-cw"
                s={14}
                size={28}
                title={t('track.refresh')}
                onClick={() => {
                  void Promise.all([board.refetch(), selId ? trail.refetch() : null]).then(() =>
                    setToast(t('track.refreshed')),
                  );
                }}
                style={{ border: '1px solid #D9DCD4', background: '#FFFFFF' }}
              />
            </div>
          </div>
        </div>

        {/* ขวาล่าง: 2D/3D + กล้อง (ต้นแบบ trk.modes / north / zoom / fit) */}
        <div
          style={{
            position: 'absolute',
            right: col ? 16 : 392,
            bottom: 16,
            zIndex: 2,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            alignItems: 'stretch',
            width: 44,
          }}
        >
          <div style={{ ...FLOAT, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            {(['2d', '3d'] as const).map((m) => {
              const on = m === mode;
              return (
                <button
                  key={m}
                  type="button"
                  title={t(m === '2d' ? 'track.mode.2d' : 'track.mode.3d')}
                  aria-pressed={on}
                  disabled={noMap}
                  onClick={() => setModeKeep(m)}
                  style={{
                    height: 34,
                    border: 0,
                    background: on ? '#2257C4' : '#FFFFFF',
                    color: on ? '#FFFFFF' : '#3B424C',
                    fontSize: 13,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {m.toUpperCase()}
                </button>
              );
            })}
          </div>
          <div style={{ ...FLOAT, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            <IconBtn
              icon="navigation-2"
              size={40}
              title={t('track.ctl.north')}
              onClick={() => mapRef.current?.north()}
              disabled={noMap}
              style={{
                borderRadius: 0,
                opacity: is3 ? 1 : 0.4,
                transform: `rotate(${-bearing}deg)`,
              }}
            />
            <IconBtn
              icon="plus"
              size={40}
              title={t('track.ctl.zin')}
              onClick={() => mapRef.current?.zoomIn()}
              disabled={noMap}
              style={{ borderRadius: 0, borderTop: '1px solid #E4E6E0' }}
            />
            <IconBtn
              icon="minus"
              size={40}
              title={t('track.ctl.zout')}
              onClick={() => mapRef.current?.zoomOut()}
              disabled={noMap}
              style={{ borderRadius: 0, borderTop: '1px solid #E4E6E0' }}
            />
            <IconBtn
              icon="maximize"
              s={17}
              size={40}
              title={t('track.ctl.fit')}
              onClick={() => mapRef.current?.fitAll()}
              disabled={noMap}
              style={{ borderRadius: 0, borderTop: '1px solid #E4E6E0' }}
            />
          </div>
        </div>
      </div>
      <Toast message={toast} onClose={() => setToast(null)} closeLabel={t('drawer.close')} />
    </>
  );
}

const legendItem: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  fontSize: 12,
  color: '#3B424C',
  whiteSpace: 'nowrap',
};
const checkLabel: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  cursor: 'pointer',
  fontSize: 13,
};
const checkBox: CSSProperties = { width: 16, height: 16, accentColor: '#2257C4', margin: 0 };

function Stat({ label, unit, children }: { label: string; unit: string; children: ReactNode }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
      <span style={{ fontSize: 12, color: '#3B424C' }}>{label}</span>
      <span
        style={{
          fontSize: 16,
          fontWeight: 600,
          fontVariantNumeric: 'tabular-nums',
          whiteSpace: 'nowrap',
        }}
      >
        {children} <span style={{ fontSize: 12, fontWeight: 500, color: '#3B424C' }}>{unit}</span>
      </span>
    </div>
  );
}

function Empty({
  icon,
  title,
  body,
  action,
  onAction,
}: {
  icon: string;
  title: string;
  body?: string;
  action: string;
  onAction(): void;
}) {
  return (
    <div
      style={{
        padding: '40px 16px',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 8,
        textAlign: 'center',
      }}
    >
      <Icon n={icon} s={36} style={{ color: '#C9CDC3' }} />
      <div style={{ fontSize: 15, fontWeight: 600 }}>{title}</div>
      {body && <div style={{ color: '#3B424C', fontSize: 13 }}>{body}</div>}
      <button
        type="button"
        onClick={onAction}
        style={{ ...outlineBtn, marginTop: 6, padding: '0 14px', gap: 8 }}
      >
        {action}
      </button>
    </div>
  );
}

/** การ์ดเที่ยวในรายการ (ต้นแบบ trk.cards) */
function TripCard({ trip, now, onClick }: { trip: TrackedTrip; now: number; onClick(): void }) {
  const { t } = useI18n();
  const { a, b } = routeEnds(trip);
  const pr = dropProgress(trip);
  return (
    <button
      type="button"
      onClick={onClick}
      className="trk-card"
      data-testid="track-card"
      style={{
        textAlign: 'left',
        width: '100%',
        border: '1px solid #D9DCD4',
        borderRadius: 12,
        background: '#FFFFFF',
        padding: '10px 12px',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        cursor: 'pointer',
        color: '#101418',
        flexShrink: 0,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%' }}>
        <span style={{ fontVariantNumeric: 'tabular-nums', fontSize: 13, fontWeight: 600 }}>
          {trip.vehicle.plate ?? '—'}
        </span>
        <span style={{ color: '#3B424C', fontSize: 13 }}>{trip.vehicle.typeName ?? ''}</span>
        <Badge trip={trip} />
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            height: 26,
            padding: '0 10px',
            borderRadius: 999,
            background: '#EBEDE8',
            fontSize: 13,
            whiteSpace: 'nowrap',
            maxWidth: 220,
            overflow: 'hidden',
          }}
        >
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{a}</span>
          <Icon n="arrow-right" s={13} style={{ color: '#59606B', flexShrink: 0 }} />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{b}</span>
        </span>
        <span
          style={{
            color: '#3B424C',
            fontSize: 13,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            minWidth: 0,
            flex: 1,
          }}
        >
          {trip.customers.join(', ')}
        </span>
      </div>
      <div
        style={{ display: 'flex', alignItems: 'center', gap: 6, color: '#3B424C', fontSize: 13 }}
      >
        <Icon n="user" s={14} style={{ color: '#59606B' }} />
        {trip.driver.name ?? '—'}
        {isSub(trip) && trip.carrierName && <span>· {trip.carrierName}</span>}
        <LocOffBadge trip={trip} />
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%' }}>
        <span
          title={t('track.eta.estimated')}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            fontWeight: 600,
            fontSize: 13,
            color: etaColor(trip),
            whiteSpace: 'nowrap',
          }}
        >
          <Icon n={etaIcon(trip)} s={14} />
          {etaText(trip, now, t)}
        </span>
        <span style={{ flex: 1, display: 'flex', gap: 3, minWidth: 50 }}>
          {Array.from({ length: pr.total }, (_, i) => (
            <span
              key={i}
              style={{
                flex: 1,
                height: 6,
                borderRadius: 3,
                background: i < pr.done ? '#2257C4' : '#D9DCD4',
              }}
            />
          ))}
        </span>
        <span
          style={{
            fontSize: 12.5,
            color: '#3B424C',
            whiteSpace: 'nowrap',
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {t('track.stops', { done: pr.done, total: pr.total })}
        </span>
      </div>
    </button>
  );
}

/** รายละเอียดเที่ยวในแผงขวา (ต้นแบบ trk.isDet) */
function Detail({
  trip,
  now,
  col,
  follow,
  canCall,
  canFollow,
  onBack,
  onCol,
  onFollow,
  onAll,
  onOpen,
}: {
  trip: TrackedTrip;
  now: number;
  col: boolean;
  follow: boolean;
  canCall: boolean;
  canFollow: boolean;
  onBack(): void;
  onCol(): void;
  onFollow(): void;
  onAll(): void;
  onOpen(): void;
}) {
  const { t } = useI18n();
  const { a, b } = routeEnds(trip);
  const pr = dropProgress(trip);
  const closed = (s: { status: string }) => ['COMPLETED', 'FAILED', 'SKIPPED'].includes(s.status);
  const w = trip.weightKg;
  const c = trip.vehicle.capacityKg;
  const grid: CSSProperties = { color: '#3B424C' };
  return (
    <>
      <div
        style={{
          padding: 8,
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          borderBottom: '1px solid #E4E6E0',
          flexShrink: 0,
        }}
      >
        <button
          type="button"
          onClick={onBack}
          className="trk-blue"
          style={{
            height: 32,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '0 10px',
            border: 0,
            borderRadius: 999,
            background: 'transparent',
            color: '#2257C4',
            fontWeight: 500,
            cursor: 'pointer',
          }}
        >
          <Icon n="arrow-left" s={16} />
          {t('track.det.back')}
        </button>
        <IconBtn
          icon={col ? 'chevron-down' : 'chevron-up'}
          title={col ? t('track.panel.expand') : t('track.panel.collapse')}
          onClick={onCol}
          style={{ marginLeft: 'auto' }}
        />
      </div>
      {!col && (
        <div
          style={{
            flex: 1,
            overflowY: 'auto',
            padding: '14px 16px 16px',
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
            minHeight: 0,
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span
                style={{
                  fontSize: 16,
                  fontWeight: 600,
                  color: '#2257C4',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {trip.tripNo ?? '—'}
              </span>
              <Badge trip={trip} h={24} />
            </div>
            <span style={{ color: '#3B424C', fontSize: 13, fontVariantNumeric: 'tabular-nums' }}>
              {trip.vehicle.plate ?? '—'} · {trip.vehicle.typeName ?? '—'}
              {isSub(trip) &&
                trip.carrierName &&
                ` · ${t('track.sub', { name: trip.carrierName })}`}
            </span>
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'auto minmax(0,1fr)',
              gap: '8px 14px',
              fontSize: 13.5,
              alignItems: 'center',
            }}
          >
            <span style={grid}>{t('track.det.customer')}</span>
            <span style={{ textAlign: 'right' }}>{trip.customers.join(', ') || '—'}</span>
            <span style={grid}>{t('track.det.route')}</span>
            <span
              style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 6 }}
            >
              {a}
              <Icon n="arrow-right" s={13} style={{ color: '#59606B' }} />
              {b}
            </span>
            <span style={grid}>{t('track.det.driver')}</span>
            <span
              style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 8 }}
            >
              <span
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'flex-end',
                  lineHeight: 1.4,
                }}
              >
                <span>{trip.driver.name ?? '—'}</span>
                <LocOffBadge trip={trip} />
                {trip.driver.phone && (
                  <span
                    style={{ fontSize: 12, color: '#3B424C', fontVariantNumeric: 'tabular-nums' }}
                  >
                    {trip.driver.phone}
                  </span>
                )}
              </span>
              {canCall && trip.driver.phone && (
                <a
                  href={`tel:${trip.driver.phone.replace(/[^0-9+]/g, '')}`}
                  title={t('track.det.call')}
                  aria-label={t('track.det.call')}
                  className="trk-blue"
                  style={{
                    width: 32,
                    height: 32,
                    border: '1px solid #9DB6E3',
                    borderRadius: 999,
                    background: '#FFFFFF',
                    color: '#2257C4',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                    boxSizing: 'border-box',
                  }}
                >
                  <Icon n="phone" s={15} />
                </a>
              )}
            </span>
            <span style={grid}>{t('track.det.eta')}</span>
            <span
              title={t('track.eta.estimated')}
              style={{ textAlign: 'right', fontWeight: 600, color: etaColor(trip) }}
            >
              {etaText(trip, now, t)}
            </span>
          </div>
          {(!trip.plannedRoute || !trip.position) && (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
                fontSize: 12,
                color: '#3B424C',
              }}
            >
              {!trip.position && <span>{t('track.det.noPos')}</span>}
              {!trip.plannedRoute && <span>{t('track.det.noRoute')}</span>}
            </div>
          )}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              paddingTop: 12,
              borderTop: '1px solid #E4E6E0',
            }}
          >
            <span style={{ fontSize: 12.5, fontWeight: 600, color: '#3B424C', marginBottom: 8 }}>
              {t('track.det.progress', { done: pr.done, total: pr.total })}
            </span>
            {trip.stops.map((s, i) => {
              const done = closed(s);
              const next = s.id === trip.nextStopId;
              const nextDone = trip.stops[i + 1] ? closed(trip.stops[i + 1]!) : false;
              return (
                <div
                  key={s.id}
                  style={{ display: 'grid', gridTemplateColumns: '18px minmax(0,1fr)', gap: 10 }}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                    <span
                      style={{
                        width: 12,
                        height: 12,
                        borderRadius: '50%',
                        marginTop: 5,
                        background: done ? '#17733F' : next ? '#2257C4' : '#FFFFFF',
                        border: `2px solid ${done ? '#17733F' : next ? '#2257C4' : '#C9CDC3'}`,
                        boxSizing: 'border-box',
                        flexShrink: 0,
                      }}
                    />
                    <span
                      style={{
                        flex: 1,
                        width: 2,
                        minHeight: 14,
                        background:
                          i < trip.stops.length - 1
                            ? done && nextDone
                              ? '#17733F'
                              : '#D9DCD4'
                            : 'transparent',
                      }}
                    />
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      paddingBottom: 8,
                      minWidth: 0,
                    }}
                  >
                    <span
                      style={{
                        fontSize: 13.5,
                        color: done || next ? '#101418' : '#3B424C',
                        fontWeight: next ? 600 : 400,
                        minWidth: 0,
                      }}
                    >
                      {t(s.type === 'PICKUP' ? 'track.det.pickup' : 'track.det.drop', {
                        name: s.name,
                      })}
                    </span>
                    {(done || next) && (
                      <span
                        style={{
                          marginLeft: 'auto',
                          fontSize: 12,
                          fontWeight: 600,
                          color: next ? '#2257C4' : '#17733F',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {next ? t('track.det.tagNext') : t('track.det.tagDone')}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              paddingTop: 12,
              borderTop: '1px solid #E4E6E0',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
              <span style={{ fontSize: 12.5, fontWeight: 600, color: '#3B424C' }}>
                {t('track.det.load')}
              </span>
              <span
                style={{ marginLeft: 'auto', fontSize: 13, fontVariantNumeric: 'tabular-nums' }}
              >
                {t('track.det.kg', { w: w != null ? fmt(w) : '—', c: c != null ? fmt(c) : '—' })}
              </span>
            </div>
            <div style={{ height: 8, borderRadius: 4, background: '#E4E6E0', overflow: 'hidden' }}>
              <div
                style={{
                  height: '100%',
                  width: w != null && c ? `${Math.min(100, Math.round((w / c) * 100))}%` : '0%',
                  background: '#2257C4',
                  borderRadius: 4,
                }}
              />
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 4 }}>
            <button
              type="button"
              onClick={onFollow}
              disabled={!canFollow}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8,
                height: 38,
                padding: '0 14px',
                border: '1px solid #2257C4',
                borderRadius: 999,
                background: follow ? '#FFFFFF' : '#2257C4',
                color: follow ? '#2257C4' : '#FFFFFF',
                fontWeight: 500,
                cursor: canFollow ? 'pointer' : 'default',
                opacity: canFollow ? 1 : 0.5,
              }}
            >
              <Icon n={follow ? 'locate-off' : 'locate-fixed'} s={16} />
              {follow ? t('track.det.unfollow') : t('track.det.follow')}
            </button>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <button type="button" onClick={onAll} className="trk-blue" style={outlineBtn}>
                <Icon n="route" s={15} />
                {t('track.det.all')}
              </button>
              <button type="button" onClick={onOpen} className="trk-blue" style={outlineBtn}>
                <Icon n="external-link" s={15} />
                {t('track.det.open')}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
