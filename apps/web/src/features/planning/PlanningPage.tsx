import {
  Badge,
  Button,
  EmptyState,
  Icon,
  ReasonDialog,
  StatusTabs,
  SummaryStrip,
  Toast,
  tone as TONE,
  type Tone,
} from '@tms/ui';
import { useQueryClient } from '@tanstack/react-query';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { useNavigate } from 'react-router-dom';
import { useDeepOpen } from '../../shell/deepLink';
import { api, ApiError, unwrap } from '../../api';
import { formatDayHead, useI18n, type T } from '../../i18n';
import type { MessageKey } from '../../i18n/th';
import { can } from '../../nav';
import { PageHeader } from '../../shell/Header';
import { useMe } from '../../shell/AppShell';
import { fieldErrors, problemText } from '../master/problems';
import { useSessionState } from '../master/useCursorList';
import { HoldBadge, holdLabel } from '../orders/HoldPage';
import { OrderDrawer } from '../orders/OrderDrawer';
import { TripDrawer } from '../trips/TripDrawer';
import { tripProblemText } from '../trips/tripProblem';
import {
  useBulkAssign,
  usePrintDaySheet,
  useSendAll,
  useSendCheck,
  type BulkResults,
} from '../trips/useTrips';
import { OrderFormDrawer } from '../orders/OrderFormDrawer';
import { fromOrder, type Order, type OrderForm } from '../orders/orderForm';
import { bangkokToday, useDateText } from '../rate-cards/rateFormat';
import {
  addDays,
  isRedelivery,
  poolDue,
  axisBox,
  blocksOn,
  boardStats,
  CLASH,
  custShort,
  DAY_HOURS,
  DAY_START,
  dayDiff,
  fmtNum,
  hhmm,
  hourAt,
  hourOf,
  isoAt,
  kg,
  LANE_H,
  lanes,
  movable,
  movedWindow,
  onDay,
  placeText,
  POOL_FILTER,
  poolOptions,
  poolView,
  resizedWindow,
  rowLoad,
  scheduleBody,
  span,
  STATUS_COLOR,
  tripColor,
  pmWarn,
  tripMoveBlock,
  dropWindow,
  weekDropWindow,
  type BoardTrip,
  type BoardVehicle,
  type PoolFilter,
  type PoolOrder,
  cardLine,
  firstRule,
  RULE_OVERRIDDEN,
  RULE_PENDING,
  ruleState,
  DEFAULT_PREFS,
  orderVehicles,
  boardGroups,
  filterVehicles,
  vehTypeOptions,
  VEH_FILTER,
  type VehFilter,
  weekFields,
  type BoardView,
  DIM,
  issuesOn,
  LEVEL_COLOR,
  levelOn,
  moveNoneReason,
  moveTarget,
  orderDay,
  type EligItem,
  type EligLevel,
  dayComplete,
  unsentOn,
  cellState,
  driverLeaveOn,
  notesOn,
  tripLeaveNames,
  type ScheduleEntry,
  SNAP_H,
} from './board';
import { ScheduleDialog } from './ScheduleDialog';
import { BoardViewMenu } from './BoardViewMenu';
import { BulkFailDialog } from './BulkFailDialog';
import { SendAllDialog } from './SendAllDialog';
import { BlockedDialog, PmTag, ruleTagKey, type BlockedReason } from './RuleDialogs';
import {
  useAddScheduleEntry,
  useBoard,
  useBoardPrefs,
  useCancelScheduleEntry,
  searchLeaveDrivers,
  useDriverLeaves,
  useConfirmRules,
  useDropOrder,
  useEligibility,
  useFetchTripEligibility,
  useMoveTrip,
  useSaveBoardPrefs,
  type EligSubject,
  type Trip,
} from './usePlanning';

type Tab = 'today' | 'tomorrow' | '7d';

/** เลข DO ใบเดิมของ DO ส่งซ้ำบนการ์ด (คำอธิบายป้าย "ส่งซ้ำ") */
const redeliveryNos = (o: PoolOrder) =>
  o.deliveryOrders.flatMap((d) => (d.redeliveryOfNo ? [d.redeliveryOfNo] : [])).join(', ');
type Drag =
  { kind: 'order'; id: string } | { kind: 'trip'; id: string; day: string; grab: number } | null;
interface Resize {
  id: string;
  edge: 's' | 'e';
  day: string;
  left: number;
  width: number;
  s0: number;
  e0: number;
  s: number;
  e: number;
}

const CARD_SHADOW = '0 1px 2px rgba(16,20,24,.06),0 2px 6px rgba(16,20,24,.04)';
const PANEL: CSSProperties = {
  background: '#FFFFFF',
  border: '1px solid #CDD1C8',
  borderRadius: 12,
  boxShadow: CARD_SHADOW,
};
const SELECT: CSSProperties = {
  height: 32,
  padding: '0 8px',
  border: '1px solid #CDD1C8',
  borderRadius: 8,
  background: '#FFFFFF',
  color: '#101418',
  fontSize: 13,
  minWidth: 0,
};
const NAV_BTN: CSSProperties = {
  width: 32,
  height: 32,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  border: '1px solid #D9DCD4',
  borderRadius: 999,
  background: '#FFFFFF',
  color: '#101418',
  cursor: 'pointer',
  font: 'inherit',
  fontWeight: 500,
  padding: 0,
};
const ELL: CSSProperties = { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' };

/** ป้ายสถานะช่องตารางรถ (ST3-T19) — สี/ขนาดเดียวกับ Badge ของต้นแบบ (24px, 12/600, radius เต็ม) แต่ตัดข้อความยาวด้วย … ในช่องแคบ */
function CellBadge({ label, tone, icon }: { label: string; tone: Tone; icon: string }) {
  return (
    <span
      className="tms-badge"
      style={{
        background: TONE[tone].bg,
        color: TONE[tone].c,
        maxWidth: '100%',
        minWidth: 0,
        flexShrink: 1,
      }}
    >
      <Icon n={icon} s={12} style={{ flexShrink: 0 }} />
      <span style={ELL}>{label}</span>
    </span>
  );
}
const HATCH = 'repeating-linear-gradient(135deg,rgba(179,50,42,.18) 0 2px,transparent 2px 5px)';
/** แถวรถติดกฎห้ามจ่ายงาน (ต้นแบบ vPlan HATCH) */
const HATCH_ROW = 'repeating-linear-gradient(135deg,rgba(179,50,42,.07) 0 2px,transparent 2px 9px)';
const GRID =
  'repeating-linear-gradient(90deg,transparent 0,transparent calc(100% / 14 - 1px),#EBEDE8 calc(100% / 14 - 1px),#EBEDE8 calc(100% / 14))';
const RING_OK = 'inset 0 0 0 2px #17733F';
const RING_BAD = 'inset 0 0 0 2px #B3322A';
/** ขอบเน้นตามระดับกฎ (ST3-T15) — ชุดสีเดียวกับขอบตอนลาก + ส้ม = คำเตือน (spec/03 PLN-041) */
const ringFor = (l: EligLevel) => `inset 0 0 0 2px ${LEVEL_COLOR[l]}`;
/** พื้นของสิ่งที่เลือก (ต้นแบบ: แถว/แท็บที่เลือก `#E9F0FA`) */
const SELECTED_BG = '#E9F0FA';
/** legend ตามสถานะเที่ยว (spec/03 §5 — สีสถานะ) + ซ้อนเวลา (docs/04 D2) */
const LEGEND: { c: string; k: MessageKey }[] = [
  { c: STATUS_COLOR.PLANNING!, k: 'plan.lg.PLANNING' },
  { c: STATUS_COLOR.ASSIGNED!, k: 'plan.lg.ASSIGNED' },
  { c: STATUS_COLOR.DISPATCHED!, k: 'plan.lg.DISPATCHED' },
  { c: STATUS_COLOR.IN_PROGRESS!, k: 'plan.lg.IN_PROGRESS' },
  { c: STATUS_COLOR.COMPLETED!, k: 'plan.lg.COMPLETED' },
  { c: CLASH, k: 'plan.lg.clash' },
  // ST3-T14 (ต้นแบบ legend): คำเตือนรอยืนยัน / ยกเว้นแล้ว
  { c: RULE_PENDING, k: 'plan.lg.pending' },
  { c: RULE_OVERRIDDEN, k: 'plan.lg.overridden' },
];

/** ปัญหาจาก API (problem+json) — `assignment_blocked` → รายการบล็อก (ST3-T14) */
const blockedOf = (err: unknown): BlockedReason[] | null =>
  err instanceof ApiError && err.problem.code === 'assignment_blocked'
    ? ((err.problem as unknown as { blocks?: BlockedReason[] }).blocks ?? [])
    : null;

/** ชั่วโมงทศนิยมของตอนนี้ (เวลาไทย) — อัปเดตทุก 1 นาที (spec/03 §5 เส้น "ตอนนี้") */
function useNowHour(): number {
  const calc = () => {
    const d = new Date(Date.now() + 7 * 3_600_000);
    return d.getUTCHours() + d.getUTCMinutes() / 60;
  };
  const [h, setH] = useState(calc);
  useEffect(() => {
    const id = setInterval(() => setH(calc()), 60_000);
    return () => clearInterval(id);
  }, []);
  return h;
}

const soText = (t: BoardTrip) => t.orders.map((o) => o.orderNo).join(', ') || t.tripNo;
const custText = (t: BoardTrip) => t.orders[0]?.customerName ?? '—';
const routeText = (t: BoardTrip) => `${placeText(t.origin)} → ${placeText(t.dest)}`;
const licence = (tr: T, c: string | null) =>
  c
    ? tr(`vt.lic.${c}` as MessageKey) === `vt.lic.${c}`
      ? c
      : tr(`vt.lic.${c}` as MessageKey)
    : '';

/**
 * ปฏิบัติการ → กระดานวางแผน (ST3-T12; docs/04 D2; spec/03 §5) — ต้นแบบ TMS v4 `is.plan` / vPlan:
 * หัว + แถบสรุป + แท็บ วันนี้/พรุ่งนี้/7 วัน + "SO รอจัด" ซ้าย (340px) / timeline รถ ขวา + แถบสรุปล่าง
 * ลาก SO ลงแถวรถ = สร้างเที่ยว PLANNING (POST /v1/trips + vehicleId) · ลากเที่ยว = ย้ายเวลา/รถ · ลากขอบ = ปรับเวลา
 * (POST /v1/trips/{id}/schedule) · ซ้อนเวลาบนรถเดียว = แถบแดง + "เวลาชนกัน" แต่บันทึกได้ (คำเตือน ไม่บล็อก)
 * ยังไม่ทำ (task อื่น): ส่งแผนให้คนขับ (T17/T18), เสนอรถ (P1), กำหนดคนขับ/ห้ามจ่ายงาน/ขออนุมัติ/ย้ายไปรถอื่น (T14),
 * มุมมองตามคนขับ/รถร่วม (T13)
 * ST3-T15 Filter รถที่รับได้สองทาง: คลิกการ์ด SO (หรือเริ่มลาก) → แถวรถขอบเขียว = ผ่านทุกกฎ · ส้ม = คำเตือน · แดง = ห้ามจ่ายงาน
 * (ที่ไม่ผ่านจาง) · คลิกรถ → การ์ด SO ที่รถรับได้ถูกเน้นแบบเดียวกัน · เลข SO บนการ์ด = เปิด drawer · Esc/คลิกซ้ำ = ยกเลิกการเลือก
 * · "ย้ายไปรถอื่น" บนเที่ยวที่ติดกฎ = ย้ายไปรถที่ผ่านกฎทั้งหมด (ประเภทเดียวกัน → ความจุพอดี)
 */
export function PlanningPage() {
  const { t, lang } = useI18n();
  const qc = useQueryClient();
  const nav = useNavigate();
  const me = useMe();
  const dateText = useDateText();
  const scopes = me.data?.scopes ?? [];
  const canPlan = can(scopes, 'trips:assign');
  const canWrite = can(scopes, 'orders:write');
  const canCancel = can(scopes, 'orders:cancel');
  const canSeePrice = can(scopes, 'prices.sell:read');
  const canEditPrice = can(scopes, 'prices.sell:write');
  const canUnlock = can(scopes, 'orders:unlock');
  // ST3-T14 D-07: ยกเว้นกฎเอกสาร (บล็อก) = ผู้จัดการ/ผู้ดูแล
  const canOverride = can(scopes, 'trips:override');
  const [tab, setTab] = useSessionState<Tab>('plan.tab', 'today');
  const [pf, setPf] = useSessionState<PoolFilter>('plan.pool', POOL_FILTER);
  // PLN-049 กลุ่มพับ "รถร่วมทั้งหมด" — ค่าเริ่ม = พับ (จำในแท็บเบราว์เซอร์)
  const [idleOpen, setIdleOpen] = useSessionState<boolean>('plan.idleOpen', false);
  // วันแรกของกระดาน (spec/03 §5 ข้อ 3 ตัวเลือกวัน ←/→ "วันนี้") — null = วันนี้ตาม server (เวลาไทย; review ST3-T12)
  const [start, setStart] = useSessionState<string | null>('plan.start', null);
  // ตัวกรองแถวรถ + ค้นหา (spec/03 §5 ข้อ 3)
  const [vf, setVf] = useSessionState<VehFilter>('plan.veh', VEH_FILTER);
  const board = useBoard(7, start);
  // มุมมอง + field บนการ์ด จำต่อผู้ใช้ฝั่ง server (ST3-T13) — โหลดไม่ได้ = ค่าเริ่มต้น "รถบริษัท + รถร่วม"
  const prefs = useBoardPrefs();
  const view = (prefs.data?.view ?? DEFAULT_PREFS.view) as BoardView;
  const cf: readonly string[] = prefs.data?.cardFields ?? DEFAULT_PREFS.cardFields;
  const wf = weekFields(cf);
  const savePrefs = useSaveBoardPrefs((conflict) =>
    setToast(t(conflict ? 'plan.view.conflict' : 'plan.view.saveError')),
  );
  const drop = useDropOrder();
  const move = useMoveTrip();
  const confirm = useConfirmRules();
  const tripElig = useFetchTripEligibility();
  /** สิ่งที่เลือกเพื่อดูรถ/งานที่รับได้ (ST3-T15) */
  const [sel, setSel] = useState<EligSubject | null>(null);
  /**
   * "ห้ามจ่ายงาน · {ทะเบียน}" (ต้นแบบ BP): เปิดจาก (i) ดูสาเหตุ หรือเมื่อ API ตอบ 409 `assignment_blocked`
   * `retry(reason, keys)` = ยกเว้นเฉพาะกฎที่แสดง (`reasons[].key`) — ส่งคำขอเดิมซ้ำ / `/confirm-rules` ของเที่ยว
   * ไม่มี `retry` (เปิดจาก (i) ของแถวรถ) = ยกเว้นเอกสารรถของเที่ยวที่ค้างบนรถคันนี้ (`tripsBlocked`) — ไม่มีเที่ยว = ยกเว้นไม่ได้
   * ไม่มีการยกเว้นทั้งคันข้ามเที่ยว (PO 17 พ.ย. 2569 — ทุกเที่ยวต้องยืนยันเอง; เติมเหตุผลล่าสุดของรถคันนั้นให้)
   */
  const [bp, setBp] = useState<{
    v: BoardVehicle;
    reasons: BlockedReason[];
    retry?: (reason: string, keys: string[]) => void;
  } | null>(null);
  const [bpErr, setBpErr] = useState<string | null>(null);
  /** เหตุผลยกเว้นล่าสุดต่อรถ (เติมให้ในครั้งถัดไป — ผู้ใช้ยังต้องกดยืนยันเองทุกเที่ยว) */
  const [lastReason, setLastReason] = useState<Record<string, string>>({});
  /** การ์ด "… · ขออนุมัติ" → dialog ยืนยันคำเตือนพร้อมเหตุผล */
  const [ack, setAck] = useState<BoardTrip | null>(null);
  const [ackErr, setAckErr] = useState<string | null>(null);
  const nowH = useNowHour();
  const [drag, setDrag] = useState<Drag>(null);
  const [over, setOver] = useState<{ v: string; d: string } | null>(null);
  const [resize, setResize] = useState<Resize | null>(null);
  const resizeRef = useRef<Resize | null>(null);
  const badRef = useRef('');
  const [pop, setPop] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  /** drawer เที่ยวรถ (ST3-T16) — เปิดจากเลขเที่ยวใน drawer SO (ต้นแบบ openTrp แทนที่ drawer เดิม) */
  // ST3-T24 (QA M1) / ST9-T09: ลิงก์จากแจ้งเตือนหรือค้นหา ⌘K `/plan?trip=trp_…` เปิด drawer เที่ยวนั้นทันที
  // (ทั้งตอนเข้าหน้าและตอนอยู่หน้านี้แล้ว) แล้วล้างพารามิเตอร์ — ไม่ค้างใน URL
  const [tripId, setTripId] = useState<string | null>(null);
  useDeepOpen('trip', 'trp', setTripId);
  const [form, setForm] = useState<{ key: number; initial: OrderForm; order: Order } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const canDispatch = can(scopes, 'trips:dispatch');
  /** ST3-T20 ใบงานประจำวัน: พิมพ์ใบคุมรถทุกเที่ยวของวันที่แสดง (สร้างไฟล์ = `documents:write`) */
  const canPrint = can(scopes, 'documents:write');
  const printDay = usePrintDaySheet();
  /** ST3-T17 bulk (spec/03 PLN-047): เที่ยวที่เลือก (Shift/⌘/Ctrl + คลิกการ์ด) → แถบ "เลือก N รายการ" */
  const [picked, setPicked] = useState<string[]>([]);
  const bulk = useBulkAssign();
  /** ผลที่ไม่สำเร็จของ bulk → dialog รายการ (ไม่ใช่ all-or-nothing) */
  const [bulkFail, setBulkFail] = useState<BulkResults['results'] | null>(null);
  /** ST3-T18 Send all: dialog "ส่งแผนให้คนขับ" (ปุ่มหัวหน้าตามต้นแบบ) */
  const [sendOpen, setSendOpen] = useState(false);
  const sendAll = useSendAll();
  const sendKey = useRef('');
  const sendingRef = useRef(false);
  /** ST3-T19 ตารางรถ/คนขับรายวัน: เมนูคลิกขวาของช่อง (รถ × วัน) → ใส่วันลา/โน้ต · ยกเลิกวันลา/ลบโน้ต */
  const [ctx, setCtx] = useState<{ v: BoardVehicle; d: string; x: number; y: number } | null>(null);
  const [sch, setSch] = useState<{ kind: 'LEAVE' | 'NOTE'; v: BoardVehicle; d: string } | null>(
    null,
  );
  const [schErr, setSchErr] = useState<unknown>(null);
  const [unsch, setUnsch] = useState<ScheduleEntry | null>(null);
  const [unschErr, setUnschErr] = useState<string | null>(null);
  const addSch = useAddScheduleEntry();
  /** วันลาของคนขับที่เลือกใน dialog (ตั้งแต่วันนี้ตาม server) */
  const useLeavesOf = (id: string | null) => useDriverLeaves(id, day0);
  const cancelSch = useCancelScheduleEntry();
  useEffect(() => {
    if (!ctx) return;
    const close = () => setCtx(null);
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      close();
      ctxOpener.current?.focus();
    };
    // เปิดแล้วโฟกัสรายการแรก (QA L3)
    ctxRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    // ปิดเมื่อคลิกที่อื่น / Esc / หมุนล้อเลื่อน / ย่อขยายจอ (ไม่ผูก scroll — การเลื่อนช่องเข้าจอก่อนคลิกขวาจะปิดเมนูทันที)
    window.addEventListener('click', close);
    window.addEventListener('wheel', close, { capture: true, passive: true });
    window.addEventListener('keydown', esc);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('wheel', close, { capture: true });
      window.removeEventListener('keydown', esc);
      window.removeEventListener('resize', close);
    };
  }, [ctx]);
  /** ตรวจล่วงหน้าใน dialog (dryRun — QA L2) */
  const useSendDialogCheck = (day: string, xs: BoardTrip[]) => useSendCheck(day, xs, sendOpen);

  const b = board.data;
  /** วันนี้จริง (เวลาไทยของ server) — เส้น "ตอนนี้", เกินกำหนด, ไฮไลต์หัววัน */
  const today = b?.today ?? bangkokToday();
  /** วันแรกของช่วงที่แสดง (ตัวเลือกวัน) — แท็บ "วันนี้/พรุ่งนี้/7 วัน" นับจากวันนี้ */
  const day0 = b?.from ?? start ?? today;
  const week = tab === '7d';
  const days = useMemo(
    () =>
      week
        ? Array.from({ length: 7 }, (_, i) => addDays(day0, i))
        : [tab === 'tomorrow' ? addDays(day0, 1) : day0],
    [week, tab, day0],
  );
  const dsel = days[0]!;
  const prefixes = t('plan.custPrefixes');
  const tripsBy = useMemo(() => {
    const m = new Map<string, BoardTrip[]>();
    for (const x of b?.trips ?? [])
      if (x.vehicleId) m.set(x.vehicleId, [...(m.get(x.vehicleId) ?? []), x]);
    return m;
  }, [b]);
  const pool = useMemo(() => (b ? poolView(b.pool, pf, today) : []), [b, pf, today]);
  const opts = useMemo(() => poolOptions(b?.pool ?? []), [b]);
  const stats = b ? boardStats(b, days) : null;
  /** แถวรถที่แสดง (ตัวกรอง/ค้นหา) + กลุ่ม — คำนวณใหม่เมื่อข้อมูล/มุมมอง/ตัวกรองเปลี่ยนเท่านั้น (review L) */
  const { shownVehicles, groups } = useMemo(() => {
    const visTrips = (v: BoardVehicle) =>
      (tripsBy.get(v.id) ?? []).filter((x) => days.some((d) => onDay(x, d)));
    const shown = b ? filterVehicles(orderVehicles(b.vehicles, view), visTrips, vf) : [];
    return {
      shownVehicles: shown,
      groups: boardGroups(shown, view, (v) => visTrips(v).length > 0),
    };
  }, [b, tripsBy, days, view, vf]);
  const vtOpts = useMemo(() => vehTypeOptions(b?.vehicles ?? []), [b]);
  // ---------------------------------------------------------------- รถ/งานที่รับได้ (ST3-T15)
  // การเลือกที่ยังอยู่บนกระดาน (SO ลงเที่ยวแล้ว/รถหายไป → เลิกเน้นเอง)
  const selOn =
    sel && b && (sel.kind === 'order' ? b.pool : b.vehicles).some((x) => x.id === sel.id)
      ? sel
      : null;
  const elig = useEligibility(selOn, 7, start);
  const eligBy = useMemo(() => {
    const m = new Map<string, EligItem>();
    for (const it of elig.data?.items ?? [])
      m.set((elig.data!.subject === 'VEHICLE' ? it.orderId : it.vehicleId) ?? '', it);
    return m;
  }, [elig.data]);
  /** ระดับของรถ `v` วัน `d` เมื่อเลือก SO (null = ไม่ได้เลือก/ยังโหลด) */
  const vehLevel = (v: string, d: string): EligLevel | null => {
    if (selOn?.kind !== 'order' || elig.data?.subject !== 'ORDER') return null;
    const it = eligBy.get(v);
    return it ? levelOn(it, d) : null;
  };
  /**
   * เหตุผลใน tooltip: กฎที่บังคับตอนวาง (น้ำหนัก/ปริมาตร = ของงานนี้ "ต่องาน") · ไม่มี = รับได้ ·
   * ข้อสังเกตคนขับประจำ (บังคับตอนจัดรถ /assign — ไม่เปลี่ยนสีขอบ) ต่อท้าย
   */
  const eligLines = (it: EligItem, d: string) => {
    const xs = issuesOn(it, d).map((i) =>
      i.code === 'OVERWEIGHT' || i.code === 'OVER_VOLUME'
        ? t('plan.elig.jobLoad', { m: i.message })
        : i.message,
    );
    return [
      ...(xs.length ? xs : [t('plan.elig.ok')]),
      ...issuesOn({ ...it, issues: it.driverHints }, d, true).map((i) =>
        t('plan.elig.driverHint', { m: i.message }),
      ),
    ];
  };
  const vehTip = (v: string, d: string) => {
    const it = selOn?.kind === 'order' ? eligBy.get(v) : undefined;
    if (!it || elig.data?.subject !== 'ORDER') return undefined;
    return eligLines(it, d).join('\n');
  };
  const pickVehicle = (v: BoardVehicle) =>
    setSel((s) => (s?.kind === 'vehicle' && s.id === v.id ? null : { kind: 'vehicle', id: v.id }));
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setSel(null);
      setPicked([]);
    };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, []);
  useEffect(() => {
    if (elig.isError) setToast(t('plan.elig.error', { m: problemText(elig.error, t) ?? '' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [elig.isError]);

  const tabCount = (ds: string[]) =>
    b ? b.trips.filter((x) => x.vehicleId && ds.some((d) => onDay(x, d))).length : undefined;

  // ---------------------------------------------------------------- ลากวาง
  const orderOf = (id: string) => b?.pool.find((o) => o.id === id);
  const tripOf = (id: string) => b?.trips.find((x) => x.id === id);
  const vehOf = (id: string | null) => b?.vehicles.find((v) => v.id === id);
  /** ต้นแบบ fleetWarn — เที่ยวบนรถที่ PM เกินกำหนด (เตือน ไม่บล็อก) */
  const pmOf = (x: BoardTrip) => pmWarn(x, b?.vehicles ?? []);
  const blkOn = blocksOn;
  /** เที่ยวบนรถ `v` (วันที่แสดง) ที่ค้างบล็อกเอกสารรถ + กฎเหล่านั้น — ยกเว้นจาก (i) ของแถวรถ */
  const docBlocked = (v: BoardVehicle) =>
    (tripsBy.get(v.id) ?? [])
      .filter((x) => days.some((d) => onDay(x, d)))
      .map((x) => ({
        x,
        rules: (x.pendingRules ?? []).filter(
          (r) => r.severity === 'block' && r.code.startsWith('DOC_'),
        ),
      }))
      .filter((e) => e.rules.length > 0);
  /**
   * วางไม่ได้จริงไหม — ผู้มีสิทธิ์ยกเว้น (`trips:override`) วางลงรถที่ติดเฉพาะกฎเอกสารได้ (server ตอบ 409 → dialog ยกเว้น
   * เฉพาะเที่ยวนี้) · ผู้วางแผนถูกกันฝั่ง client เหมือนเดิม (ขอบแดง + toast)
   */
  const stopsDrop = (d: Drag, v: BoardVehicle | undefined, day: string) => {
    const why = badOf(d, v, day);
    if (!why) return false;
    const blk = v ? blkOn(v, day) : [];
    const onlyBlocked = blk.length > 0 && why === t('plan.bad.blocked', { m: blk[0]!.message });
    return !(canOverride && onlyBlocked);
  };
  /**
   * เหตุที่วางสิ่งที่กำลังลากลงแถวรถ `v` วัน `day` ไม่ได้ (server ตรวจซ้ำเสมอ — PLN-042; กฎเต็ม = ST3-T14/T15):
   * รถติดกฎห้ามจ่ายงาน (ต้นแบบ "รถติดกฎห้ามจ่ายงาน (…)") · SO ต้นทางแก้รอตรวจ · เที่ยวปล่อยรถแล้ว
   * (เที่ยวจัดรถแล้ว (ASSIGNED) ย้ายไปรถอื่น = จัดรถใหม่ผ่าน /schedule คำขอเดียว — ST3-T17)
   */
  const badOf = (d: Drag, v: BoardVehicle | undefined, day: string): string => {
    if (!d || !canPlan) return '';
    if (d.kind === 'order' && orderOf(d.id)?.sourceChangePending) return t('plan.bad.source');
    if (d.kind === 'trip') {
      const x = tripOf(d.id);
      const why = x ? tripMoveBlock(x, v?.id ?? x.vehicleId ?? '') : null;
      if (x && why === 'locked') return t('plan.bad.locked', { no: x.tripNo });
      if (x && v && v.id === x.vehicleId) return '';
    }
    const blk = v ? blkOn(v, day) : [];
    return blk.length ? t('plan.bad.blocked', { m: blk[0]!.message }) : '';
  };
  const overVeh = over ? vehOf(over.v) : undefined;
  const bad = over ? badOf(drag, overVeh, over.d) : '';
  const ringOf = (v: string, d: string) => {
    if (drag && over && over.v === v && over.d === d) return bad ? RING_BAD : RING_OK;
    const l = vehLevel(v, d);
    return l ? ringFor(l) : 'none';
  };
  const dragOver = (v: string, d: string) => (e: DragEvent) => {
    if (!drag) return;
    e.preventDefault();
    const why = badOf(drag, vehOf(v), d);
    const stop = stopsDrop(drag, vehOf(v), d);
    badRef.current = stop ? why : '';
    e.dataTransfer.dropEffect = stop ? 'none' : 'move';
    if (!over || over.v !== v || over.d !== d) setOver({ v, d });
  };
  // ไม่ล้าง badRef ตอนออกจากแถว — ปล่อยบนแถวที่วางไม่ได้ Chromium ยิง dragleave ก่อน dragend
  const leave = () => setOver(null);
  const endDrag = () => {
    setDrag(null);
    setOver(null);
    badRef.current = '';
  };
  /** ปล่อยบนแถวที่วางไม่ได้ (dropEffect none → ไม่มี drop event) → ย้อนการ์ด + toast เหตุผล (PLN-042) */
  const dragEnd = () => {
    const why = badRef.current;
    endDrag();
    if (why) setToast(t('plan.cantDrop', { m: why }));
  };
  // ข้อความไทยรายช่อง/กฎ ชุดเดียวกับ dialog ผล bulk (QA ST3-T17 M)
  /**
   * ผลคนขับเมื่อย้ายเที่ยวที่จัดรถแล้วไปรถอื่น (ST3-T17 review M1): " · คนขับ: … (คงเดิม)" / "(เปลี่ยนเป็นคนขับประจำ)"
   * เที่ยวที่ยังไม่จัดรถไม่มีคนขับ = ไม่ต่อท้าย
   */
  const driverNote = (x: BoardTrip, r: Trip) =>
    x.status !== 'ASSIGNED' || !r.driver
      ? ''
      : t(r.driver.name === x.driverName ? 'plan.toast.driverKept' : 'plan.toast.driverChanged', {
          n: r.driver.name,
        });
  const fail = (err: unknown) => setToast(t('plan.cantDrop', { m: tripProblemText(err, t) }));
  /**
   * ผลปฏิเสธของ API: 409 `assignment_blocked` → toast "ห้ามจ่ายงานให้ …" + เปิด BP (ต้นแบบ assignToast) พร้อม `retry`
   * (ผู้จัดการกรอกเหตุผลแล้วส่งคำขอเดิมซ้ำพร้อมยกเว้น) · อื่น ๆ → toast "วางไม่ได้: …"
   */
  const failOn =
    (
      v: BoardVehicle,
      retry: (reason: string, keys: string[]) => void,
      other: (err: unknown) => void = fail,
    ) =>
    (err: unknown) => {
      const reasons = blockedOf(err);
      if (!reasons) return other(err);
      setToast(t('plan.cantDrop', { m: t('plan.bad.blocked', { m: reasons[0]?.message ?? '' }) }));
      setBpErr(null);
      setBp({ v, reasons, retry });
    };
  /** คำเตือนทั้งหมดของเที่ยว (QA ST3-T12) — ซ้อนเวลารถ = "เวลาชนกัน" */
  const issueText = (x: Trip) => {
    const ws = (x.warnings ?? []).map((w) =>
      w.code === 'vehicle_overlap' ? t('plan.clash') : w.message,
    );
    return ws.length ? [...new Set(ws)].join(' · ') : null;
  };

  /**
   * "ย้ายไปรถอื่น" (ต้นแบบ moveBlock; spec/03 PLN-093): ถามรถที่รับเที่ยวนี้ได้ (กฎเดียวกับตอนวาง) → ย้ายไปคันที่เหมาะสุด
   * ด้วย /schedule (คำขอเดียวกับการลากย้าย) · ไม่มีรถที่ผ่าน → toast ตามต้นแบบ · server ตรวจซ้ำเสมอ
   */
  const moveOther = async (x: BoardTrip) => {
    if (!b) return;
    setPop(null);
    let items: EligItem[];
    try {
      items = (await tripElig(x.id)).items;
    } catch (err) {
      return fail(err);
    }
    const v = moveTarget(x, items, b.vehicles);
    if (!v) {
      // เหตุหลักที่ไม่มีรถรับได้ — น้ำหนัก = ข้อความต้นแบบ · อื่น ๆ = เหตุจริงข้อที่พบมากสุด (QA L2)
      const why = moveNoneReason(x, items, b.vehicles);
      return setToast(
        why === null
          ? t('plan.move.none', { w: fmtNum(kg(x.weightKg)) })
          : t('plan.move.noneWhy', { m: why }),
      );
    }
    const send = (extra: object, viaDialog: boolean) =>
      move.mutate(
        { id: x.id, version: x.version, body: { vehicleId: v.id, ...extra } },
        {
          onSuccess: (r) => {
            if (viaDialog) setBp(null);
            const m =
              t('plan.toast.moved', {
                so: soText(x),
                from: x.vehiclePlate ?? '—',
                to: v.plate,
              }) + driverNote(x, r);
            const i = issueText(r);
            setToast(i ? t('plan.toast.issue', { m, i }) : m);
          },
          onError: viaDialog
            ? (e) => setBpErr(problemText(e, t))
            : failOn(
                v,
                (reason, keys) => {
                  setLastReason((m) => ({ ...m, [v.id]: reason }));
                  send({ ruleKeys: keys, overrideReason: reason }, true);
                },
                // ย้ายไม่สำเร็จ (เช่น 412 มีคนแก้เที่ยวก่อน) — ไม่ใช่ "วางไม่ได้" (QA L3)
                (e) => setToast(t('plan.move.fail', { m: problemText(e, t) ?? '' })),
              ),
        },
      );
    send({}, false);
  };
  /** ลิงก์ "ย้ายไปรถอื่น" — เที่ยวที่ยังไม่ปล่อยรถ (ASSIGNED = จัดรถใหม่ ST3-T17) */
  const canMoveOther = (x: BoardTrip) => canPlan && tripMoveBlock(x, '') === null;
  const moveLink = (x: BoardTrip, style: CSSProperties) => (
    <button
      type="button"
      data-testid={`plan-move-${x.tripNo}`}
      draggable={false}
      disabled={move.isPending}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        void moveOther(x);
      }}
      style={{
        border: 0,
        background: 'transparent',
        padding: 0,
        color: '#2257C4',
        fontWeight: 600,
        cursor: 'pointer',
        whiteSpace: 'nowrap',
        ...style,
      }}
    >
      {t('plan.move')}
    </button>
  );

  /** ปล่อยบนแถวรถ `v` วัน `d` — `hour` = ชั่วโมงที่ปล่อย (มุมมองวันนี้) หรือ null (มุมมอง 7 วัน) */
  const onDropAt = (v: BoardVehicle, d: string, hour: number | null, src?: Drag) => {
    const cur = src ?? drag;
    endDrag();
    if (!cur || !canPlan) return;
    const why = badOf(cur, v, d);
    if (why && stopsDrop(cur, v, d)) return setToast(t('plan.cantDrop', { m: why }));
    const own = tripsBy.get(v.id) ?? [];
    if (cur.kind === 'order') {
      const o = orderOf(cur.id);
      if (!o) return;
      const w = hour === null ? weekDropWindow(own, d) : dropWindow(hour);
      const send = (extra: object, viaDialog: boolean) =>
        drop.mutate(
          {
            idempotencyKey: crypto.randomUUID(),
            body: {
              tripDate: d,
              deliveryOrderIds: o.deliveryOrders.map((x) => x.id),
              vehicleId: v.id,
              plannedStartAt: isoAt(d, w.s),
              plannedEndAt: isoAt(d, w.e),
              ...extra,
            },
          },
          {
            onSuccess: (x) => {
              if (viaDialog) setBp(null);
              const m = t('plan.toast.assigned', { so: o.orderNo, plate: v.plate });
              const i = issueText(x);
              setToast(i ? t('plan.toast.issue', { m, i }) : m);
            },
            onError: viaDialog
              ? (e) => setBpErr(problemText(e, t))
              : failOn(v, (reason, keys) => {
                  setLastReason((m) => ({ ...m, [v.id]: reason }));
                  send({ ruleKeys: keys, overrideReason: reason }, true);
                }),
          },
        );
      send({}, false);
      return;
    }
    const x = tripOf(cur.id);
    if (!x) return;
    const sp = span(x, cur.day);
    const w =
      hour === null
        ? { s: sp.s + 24 * dayDiff(cur.day, d), e: sp.e + 24 * dayDiff(cur.day, d) }
        : movedWindow(x, cur.day, hour + 24 * dayDiff(cur.day, d), cur.grab);
    const body = scheduleBody(cur.day, w.s, w.e);
    const changeVeh = v.id !== x.vehicleId;
    if (
      !changeVeh &&
      body.plannedStartAt === x.plannedStartAt &&
      body.plannedEndAt === x.plannedEndAt
    )
      return;
    const sendMove = (extra: object, viaDialog: boolean) =>
      move.mutate(
        {
          id: x.id,
          version: x.version,
          body: { ...(changeVeh ? { ...body, vehicleId: v.id } : body), ...extra },
        },
        {
          onSuccess: (r) => {
            if (viaDialog) setBp(null);
            const m = changeVeh
              ? t('plan.toast.moved', {
                  so: soText(x),
                  from: x.vehiclePlate ?? '—',
                  to: v.plate,
                }) + driverNote(x, r)
              : t('plan.toast.time', {
                  so: soText(x),
                  t: `${hhmm(hourOf(body.plannedStartAt, d))}–${hhmm(hourOf(body.plannedEndAt, d))}`,
                });
            const i = issueText(r);
            setToast(i ? t('plan.toast.issue', { m, i }) : m);
          },
          onError: viaDialog
            ? (e) => setBpErr(problemText(e, t))
            : failOn(v, (reason, keys) => {
                setLastReason((m) => ({ ...m, [v.id]: reason }));
                sendMove({ ruleKeys: keys, overrideReason: reason }, true);
              }),
        },
      );
    sendMove({}, false);
  };

  // ---------------------------------------------------------------- ปรับขนาด (ลากขอบ)
  useEffect(() => {
    if (!resize) return;
    const mv = (e: MouseEvent) => {
      const r = resizeRef.current;
      if (!r) return;
      const w = resizedWindow(r.s0, r.e0, r.edge, hourAt((e.clientX - r.left) / r.width));
      resizeRef.current = { ...r, ...w };
      setResize(resizeRef.current);
    };
    const up = () => {
      const r = resizeRef.current;
      resizeRef.current = null;
      setResize(null);
      const x = r && tripOf(r.id);
      if (!r || !x || (r.s === r.s0 && r.e === r.e0)) return;
      // ปรับขนาดไม่เปลี่ยนวันเที่ยว (review ST3-T12)
      const body = scheduleBody(r.day, r.s, r.e, x.tripDate);
      move.mutate(
        { id: x.id, version: x.version, body },
        {
          onSuccess: (res) => {
            const m = t('plan.toast.time', { so: soText(x), t: `${hhmm(r.s)}–${hhmm(r.e)}` });
            const i = issueText(res);
            setToast(i ? t('plan.toast.issue', { m, i }) : m);
          },
          onError: fail,
        },
      );
    };
    window.addEventListener('mousemove', mv);
    window.addEventListener('mouseup', up, { once: true });
    return () => {
      window.removeEventListener('mousemove', mv);
      window.removeEventListener('mouseup', up);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resize?.id, resize?.edge]);

  const startResize = (x: BoardTrip, edge: 's' | 'e', d: string) => (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const track = (e.currentTarget as HTMLElement).closest('[data-track]') as HTMLElement | null;
    if (!track) return;
    const rc = track.getBoundingClientRect();
    const sp = span(x, d);
    resizeRef.current = {
      id: x.id,
      edge,
      day: d,
      left: rc.left,
      width: rc.width,
      s0: sp.s,
      e0: sp.e,
      s: sp.s,
      e: sp.e,
    };
    setResize(resizeRef.current);
  };

  // ---------------------------------------------------------------- SO drawer
  const openEdit = (o: Order) => setForm({ key: Date.now(), initial: fromOrder(o), order: o });
  const reloadEdit = async (id: string) => {
    const o = (await unwrap(api.GET('/v1/orders/{id}', { params: { path: { id } } }))) as Order;
    qc.setQueryData(['orders', 'one', id], o);
    openEdit(o);
  };

  // ---------------------------------------------------------------- ส่วนแสดงผล
  /** ทะเบียน + ตัวย่อจังหวัด (ต้นแบบ "70-1234 กทม.") */
  const plateText = (v: BoardVehicle) => {
    const k = `provAbbr.${v.plateProvince}` as MessageKey;
    return t(k) === k ? v.plate : `${v.plate} ${t(k)}`;
  };
  // ---------------------------------------------------------------- ตารางรถ/คนขับรายวัน (ST3-T19)
  /** คลิกขวาช่อง (รถ × วัน) → เมนูใส่วันลา/โน้ต (เฉพาะผู้จัดรถ `trips:assign`; คนอื่น = เมนูปกติของเบราว์เซอร์) */
  const openCtx = (v: BoardVehicle, d: string) => (e: ReactMouseEvent) => {
    if (!canPlan || !b) return;
    e.preventDefault();
    e.stopPropagation();
    ctxOpener.current = e.currentTarget as HTMLElement;
    setPop(null);
    setCtx({ v, d, x: e.clientX, y: e.clientY });
  };
  /** คีย์บอร์ด (QA L3): ปุ่ม ContextMenu หรือ Shift+F10 บนช่องที่โฟกัส = เปิดเมนูที่มุมช่อง */
  const ctxKey = (v: BoardVehicle, d: string) => (e: ReactKeyboardEvent<HTMLElement>) => {
    if (!canPlan || !b) return;
    if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return;
    e.preventDefault();
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    ctxOpener.current = e.currentTarget;
    setPop(null);
    setCtx({ v, d, x: r.left + 8, y: r.top + 8 });
  };
  /**
   * ST9-T20 ทางเลือกคีย์บอร์ดของการลากวาง (WCAG 2.1.1): เลือก SO ใน "SO รอจัด" (Enter/Space) แล้วกด Enter
   * บนแถว/ช่องรถ = วาง SO ลงรถนั้น (ช่วงเวลาเดียวกับการปล่อยในมุมมอง 7 วัน — ต่อท้ายเที่ยวสุดท้ายของวัน)
   * ปุ่มอื่นยังเป็นเมนูคลิกขวา (ContextMenu / Shift+F10)
   */
  const trackKey = (v: BoardVehicle, d: string) => (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.target === e.currentTarget && e.key === 'Enter' && canPlan && sel?.kind === 'order') {
      e.preventDefault();
      onDropAt(v, d, null, { kind: 'order', id: sel.id });
      setSel(null);
      return;
    }
    ctxKey(v, d)(e);
  };
  /** Enter/Space บน div ที่คลิกได้ (การ์ด SO/เที่ยว) — ทำเหมือนคลิก */
  const pressKey = (run: () => void) => (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    run();
  };
  /** โฟกัสเดิมก่อนเปิดเมนู — คืนโฟกัสเมื่อกด Esc */
  const ctxOpener = useRef<HTMLElement | null>(null);
  const ctxRef = useRef<HTMLDivElement | null>(null);
  const ctxTip = canPlan ? t('plan.cell.ctxTip') : undefined;
  const dayRange = (e: ScheduleEntry) =>
    e.startsOn === e.endsOn
      ? dateText(e.startsOn)
      : `${dateText(e.startsOn)} – ${dateText(e.endsOn)}`;
  /** ป้ายลาของคนขับประจำในวันนั้น (ไม่มี = null) */
  const leaveBadge = (v: BoardVehicle, d: string) => {
    if (!b || !v.driver) return null;
    const l = driverLeaveOn(b, v, d);
    if (!l) return null;
    return (
      <span
        data-testid={`plan-leave-${v.plate}-${d}`}
        title={
          l === 'STATUS'
            ? undefined
            : t('plan.cell.leaveTip', { n: v.driver.name, d: dayRange(l), r: l.note })
        }
        style={{ display: 'inline-flex', minWidth: 0, maxWidth: '100%' }}
      >
        <CellBadge
          label={t(l === 'STATUS' ? 'plan.cell.leaveStatus' : 'plan.cell.leave', {
            n: v.driver.name,
          })}
          tone="off"
          icon="coffee"
        />
      </span>
    );
  };
  /** สถานะช่อง: ว่าง / ซ่อม / จอด / ลา · มีเที่ยว (BUSY) = การ์ดเที่ยวคือภาระงาน — แสดงเฉพาะป้ายลาถ้าคนขับลา */
  const cellStatus = (v: BoardVehicle, d: string) => {
    if (!b) return null;
    const st = cellState(b, v, d);
    const badge =
      st === 'FREE' ? (
        <CellBadge label={t('plan.cell.free')} tone="ok" icon="circle-check" />
      ) : st === 'REPAIR' ? (
        <CellBadge label={t('plan.cell.repair')} tone="warn" icon="wrench" />
      ) : st === 'PARKED' ? (
        <CellBadge label={t('plan.cell.parked')} tone="off" icon="circle-pause" />
      ) : (
        leaveBadge(v, d)
      );
    if (!badge) return null;
    return (
      <div
        data-testid={`plan-cellstate-${v.plate}-${d}`}
        data-state={st}
        style={{ display: 'flex', flexWrap: 'wrap', gap: 4, minWidth: 0 }}
      >
        {badge}
      </div>
    );
  };
  /** ป้าย "คนขับลา" บนการ์ดเที่ยว — คนขับจริงของเที่ยว (หลัก/สำรอง) ไม่ใช่คนขับประจำรถ (QA M1) */
  const tripLeave = (x: BoardTrip, d: string) => {
    const ns = b ? tripLeaveNames(b, x, d) : [];
    return ns.length ? (
      <span
        data-testid={`plan-trip-leave-${x.tripNo}`}
        style={{ fontSize: 12, fontWeight: 600, color: '#8F5500', lineHeight: 1.45, ...ELL }}
      >
        {t('plan.card.leave', { n: ns.join(', ') })}
      </span>
    ) : null;
  };
  /** โน้ตรายวันของรถ/คนขับประจำ */
  const cellNotes = (v: BoardVehicle, d: string) =>
    b
      ? notesOn(b, v, d).map((n) => (
          <div
            key={n.id}
            data-testid={`plan-note-${v.plate}-${d}`}
            title={`${n.note}\n${dayRange(n)}`}
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: 4,
              fontSize: 12.5,
              color: '#3B424C',
              lineHeight: 1.45,
              minWidth: 0,
              overflowWrap: 'anywhere',
            }}
          >
            <Icon n="sticky-note" s={12} style={{ flexShrink: 0, marginTop: 3 }} />
            <span style={{ minWidth: 0 }}>
              {n.driver && !n.vehicle ? `${n.driver.name}: ` : ''}
              {n.note}
            </span>
          </div>
        ))
      : [];

  type Issue = BoardVehicle['blocks'][number]['issues'][number];
  const vehicleCell = (v: BoardVehicle, load: number, blk: Issue[], ctxDay?: string) => {
    const cap = kg(v.capacityKg);
    const overCap = cap > 0 && load > cap;
    const picked = selOn?.kind === 'vehicle' && selOn.id === v.id;
    return (
      <div
        data-testid={`plan-veh-${v.plate}`}
        // ST9-T20: role=group + aria-current (เดิม role=button ซ้อนปุ่ม "ทำไม" = axe nested-interactive) — Enter/Space เหมือนเดิม
        role="group"
        tabIndex={0}
        aria-current={picked ? 'true' : undefined}
        title={t('plan.elig.pickVehicle')}
        aria-label={t('plan.elig.pickVehicleAria', { plate: v.plate })}
        onClick={() => pickVehicle(v)}
        onContextMenu={openCtx(v, ctxDay ?? days[0]!)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            pickVehicle(v);
          } else ctxKey(v, ctxDay ?? days[0]!)(e);
        }}
        style={{
          position: 'relative',
          padding: '10px 12px',
          display: 'flex',
          flexDirection: 'column',
          gap: 4,
          minWidth: 0,
          borderRight: '1px solid #E4E6E0',
          background: picked ? SELECTED_BG : '#FFFFFF',
          cursor: 'pointer',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <span className="tms-num" style={{ fontWeight: 500, whiteSpace: 'nowrap' }}>
            {plateText(v)}
          </span>
          <span style={{ fontSize: 13, color: '#3B424C', whiteSpace: 'nowrap' }}>
            {v.vehicleTypeName}
          </span>
          {blk.length > 0 && (
            <button
              type="button"
              title={t('plan.why')}
              aria-label={t('plan.why')}
              onClick={(e) => {
                e.stopPropagation();
                setBpErr(null);
                setBp({ v, reasons: blk });
              }}
              className="tms-plan-why"
              style={{
                marginLeft: 'auto',
                width: 24,
                height: 24,
                border: 0,
                borderRadius: 999,
                background: 'transparent',
                color: '#B3322A',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
                padding: 0,
              }}
            >
              <Icon n="info" s={16} />
            </button>
          )}
        </div>
        {v.ownership === 'SUBCONTRACT' ? (
          <span style={{ fontSize: 13, color: '#3B424C', ...ELL }}>
            {t('plan.subcon', { n: v.carrierName ?? '—' })}
          </span>
        ) : v.driver ? (
          <span style={{ fontSize: 13, color: '#3B424C', ...ELL }}>
            {t('plan.driver', { n: v.driver.name, l: licence(t, v.driver.licenceClass) })}
          </span>
        ) : (
          <span style={{ fontSize: 13, color: '#8F5500', whiteSpace: 'nowrap' }}>
            {t('plan.noDriver')}
          </span>
        )}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div
            style={{
              flex: 1,
              height: 4,
              borderRadius: 2,
              background: '#EBEDE8',
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                height: '100%',
                width: `${cap > 0 ? Math.min(100, (load / cap) * 100).toFixed(0) : 0}%`,
                background: overCap ? '#B3322A' : '#2257C4',
              }}
            />
          </div>
          <span
            className="tms-num"
            style={{ fontSize: 12.5, color: overCap ? '#B3322A' : '#3B424C', whiteSpace: 'nowrap' }}
          >
            {cap > 0
              ? t('plan.load', { w: fmtNum(load), c: fmtNum(cap) })
              : t('plan.kg', { n: fmtNum(load) })}
          </span>
        </div>
        {blk.length > 0 && (
          <div
            data-testid={`plan-blocked-${v.plate}`}
            style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}
          >
            <span
              title={blk.map((i) => i.message).join('\n')}
              style={{
                height: 22,
                padding: '0 8px',
                borderRadius: 999,
                background: '#FBE9E7',
                color: '#B3322A',
                fontSize: 12,
                fontWeight: 600,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                minWidth: 0,
              }}
            >
              <Icon n="ban" s={12} />
              {blk[0]!.message}
            </span>
            {blk.length > 1 && (
              <span
                style={{
                  height: 22,
                  padding: '0 6px',
                  borderRadius: 999,
                  background: '#EEF0EC',
                  color: '#3B424C',
                  fontSize: 12,
                  fontWeight: 600,
                  display: 'inline-flex',
                  alignItems: 'center',
                  flexShrink: 0,
                }}
              >
                +{blk.length - 1}
              </span>
            )}
          </div>
        )}
      </div>
    );
  };

  const capOf = (x: BoardTrip) => kg(vehOf(x.vehicleId)?.capacityKg);
  const weightLine = (x: BoardTrip) => {
    const cap = capOf(x);
    const w = kg(x.weightKg);
    return {
      text:
        cap > 0 ? t('plan.load', { w: fmtNum(w), c: fmtNum(cap) }) : t('plan.kg', { n: fmtNum(w) }),
      color: cap > 0 && w > cap ? '#B3322A' : '#3B424C',
      short: t('plan.kg', { n: fmtNum(w) }),
    };
  };
  const timeText = (x: BoardTrip, d: string) => {
    const sp = resize?.id === x.id ? resize : span(x, d);
    return `${hhmm(sp.s)}–${hhmm(sp.e)}`;
  };
  const tipOf = (x: BoardTrip, d: string) =>
    [
      `${soText(x)} · ${custText(x)}`,
      `${timeText(x, d)} · ${routeText(x)}`,
      weightLine(x).text,
      ...(x.overlapsWith.length ? [`${t('plan.clash')}: ${x.overlapsWith.join(', ')}`] : []),
      ...((x.pendingRules ?? []).length
        ? [t('plan.rule.tip', { i: (x.pendingRules ?? []).map((r) => r.message).join(' · ') })]
        : []),
      ...(pmOf(x) ? [t('plan.rule.tip', { i: t('plan.tag.pm') })] : []),
      // ST3-T17 bulk (PLN-047) — วิธีเลือกหลายเที่ยว
      ...(canPlan && movable(x) ? [t('plan.bulk.hint')] : []),
    ].join('\n');
  const tripDragStart = (x: BoardTrip, d: string) => (e: DragEvent<HTMLDivElement>) => {
    const track = e.currentTarget.closest('[data-track]') as HTMLElement | null;
    let grab = 0;
    if (track && !week) {
      const rc = track.getBoundingClientRect();
      grab = hourAt((e.clientX - rc.left) / rc.width) - span(x, d).s;
    }
    e.dataTransfer.setData('text/plain', x.id);
    e.dataTransfer.effectAllowed = 'move';
    setPop(null);
    setDrag({ kind: 'trip', id: x.id, day: d, grab });
  };
  const clashBadge = (
    <span
      style={{
        alignSelf: 'flex-start',
        marginTop: 3,
        height: 22,
        padding: '0 8px',
        borderRadius: 999,
        background: '#FCF0DC',
        color: '#8F5500',
        fontSize: 12,
        fontWeight: 600,
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        whiteSpace: 'nowrap',
      }}
    >
      <Icon n="clock-alert" s={12} />
      {t('plan.clash')}
    </span>
  );

  /**
   * ป้ายกฎตอนจัดบนการ์ด (ST3-T14 — ต้นแบบ vPlan `mk`): บล็อกค้าง = "ต้องย้ายรถ" (แดง) · คำเตือนค้าง = ปุ่ม "{กฎ} · ขออนุมัติ"
   * (ส้ม — เปิด dialog ยืนยันพร้อมเหตุผล) · ยกเว้น/ยืนยันครบ = "อนุมัติยกเว้นแล้ว" (เทา)
   */
  const rulePill = (x: BoardTrip) => {
    const st = ruleState(x);
    if (pmOf(x)) return <PmTag trip={x.tripNo ?? x.id} />;
    if (st === 'block') {
      // บล็อกผูกรถ (เอกสารรถ) = "ต้องย้ายรถ" · ผูกคนขับ (ใบขับขี่) = "ต้องเปลี่ยนคนขับ" (QA L2)
      const blocks = (x.pendingRules ?? []).filter((r) => r.severity === 'block');
      const vehicleBound = blocks.some((r) => !r.code.startsWith('DRIVER_'));
      const label = t(vehicleBound ? 'plan.rule.mustMove' : 'plan.rule.mustChangeDriver');
      const style: CSSProperties = {
        alignSelf: 'flex-start',
        marginTop: 3,
        height: 22,
        padding: '0 8px',
        border: 0,
        borderRadius: 999,
        background: '#FBE9E7',
        color: '#B3322A',
        fontSize: 12,
        fontWeight: 600,
        display: 'inline-flex',
        alignItems: 'center',
        whiteSpace: 'nowrap',
        flexShrink: 0,
      };
      const v = vehOf(x.vehicleId);
      // ต้นแบบ mustMove: ป้าย "ต้องย้ายรถ" + ลิงก์ "ย้ายไปรถอื่น" (ST3-T15) — มุมมอง 7 วันอยู่ใน popover ของการ์ด
      const withMove = (pill: React.ReactNode) =>
        canMoveOther(x) && !week ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 3, minWidth: 0 }}>
            {pill}
            {moveLink(x, { fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis' })}
          </div>
        ) : (
          pill
        );
      if (canMoveOther(x) && !week) style.marginTop = 0;
      // ผู้มีสิทธิ์ยกเว้น: กดป้าย → "ห้ามจ่ายงาน" ของเที่ยวนี้ (ยกเว้นเฉพาะกฎที่แสดง)
      return withMove(
        canOverride && canPlan && v ? (
          <button
            type="button"
            data-testid={`plan-mustmove-${x.tripNo}`}
            title={t('plan.rule.overrideTitle')}
            draggable={false}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              setBpErr(null);
              setBp({
                v,
                reasons: blocks,
                retry: (reason, keys) =>
                  confirm.mutate(
                    { id: x.id, version: x.version, reason, ruleKeys: keys },
                    {
                      onSuccess: () => {
                        setLastReason((m) => ({ ...m, [v.id]: reason }));
                        setBp(null);
                        setToast(t('plan.ack.done', { so: soText(x) }));
                      },
                      onError: (er) => setBpErr(problemText(er, t)),
                    },
                  ),
              });
            }}
            style={{ ...style, cursor: 'pointer' }}
          >
            {label}
          </button>
        ) : (
          <span data-testid={`plan-mustmove-${x.tripNo}`} style={style}>
            {label}
          </span>
        ),
      );
    }
    if (st === 'pending') {
      const r = firstRule(x)!;
      const label = t('plan.rule.ask', { i: t(ruleTagKey(r.code)) });
      const pill: CSSProperties = {
        alignSelf: 'flex-start',
        marginTop: 3,
        height: 22,
        padding: '0 8px',
        border: 0,
        borderRadius: 999,
        background: '#FCF0DC',
        color: '#8F5500',
        fontSize: 12,
        fontWeight: 600,
        whiteSpace: 'nowrap',
        maxWidth: '100%',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        flexShrink: 0,
      };
      return canPlan ? (
        <button
          type="button"
          data-testid={`plan-ask-${x.tripNo}`}
          title={t('plan.rule.askTitle')}
          draggable={false}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            setAckErr(null);
            setAck(x);
          }}
          style={{ ...pill, cursor: 'pointer' }}
        >
          {label}
        </button>
      ) : (
        <span style={{ ...pill, display: 'inline-flex', alignItems: 'center' }}>{label}</span>
      );
    }
    if (st === 'overridden')
      return (
        <span
          data-testid={`plan-overridden-${x.tripNo}`}
          style={{
            marginTop: 3,
            fontSize: 12,
            fontWeight: 600,
            color: '#59606B',
            whiteSpace: 'nowrap',
          }}
        >
          {t('plan.rule.overridden')}
        </span>
      );
    return null;
  };

  // ---------------------------------------------------------------- เลือกหลายเที่ยว + จัดรถ/ปล่อยเที่ยว (ST3-T17)
  const pickable = (x: BoardTrip) => canPlan && movable(x);
  /** เที่ยวที่เลือกที่ยังอยู่บนกระดานและยังทำได้ (ปล่อยแล้ว/หายไป → หลุดเอง) */
  const pickedOn = (b?.trips ?? []).filter((x) => picked.includes(x.id) && pickable(x));
  const cardClick = (x: BoardTrip) => (e: React.MouseEvent) => {
    if ((e.shiftKey || e.metaKey || e.ctrlKey) && pickable(x)) {
      e.preventDefault();
      setPicked((p) => (p.includes(x.id) ? p.filter((i) => i !== x.id) : [...p, x.id]));
      return;
    }
    if (x.orders[0]) setOpenId(x.orders[0].id);
  };
  /** การ์ดที่เลือก (ต้นแบบ: พื้น `#E9F0FA` ขอบ `#9DB6E3`) — ระบุขอบทีละด้าน (ไม่ปน shorthand — QA) + เงาขอบให้เห็นชัด */
  const cardBorder = (x: BoardTrip): CSSProperties => {
    const on = picked.includes(x.id);
    const side = `1px solid ${on ? '#9DB6E3' : '#CDD1C8'}`;
    return {
      background: on ? '#E9F0FA' : '#FFFFFF',
      borderTop: side,
      borderRight: side,
      borderBottom: side,
      borderLeft: `3px solid ${tripColor(x, pmOf(x))}`,
      boxShadow: on
        ? '0 0 0 2px #9DB6E3, 0 1px 2px rgba(16,20,24,.06)'
        : '0 1px 2px rgba(16,20,24,.06)',
    };
  };
  const runBulk = (release: boolean) => {
    const xs = pickedOn;
    if (!xs.length || bulk.isPending) return;
    bulk.mutate(
      {
        items: xs.map((x) => ({ tripId: x.id, version: x.version })),
        ...(release ? { dispatch: true } : {}),
      },
      {
        onSuccess: (r) => {
          setPicked([]);
          const failed = r.results.filter((i) => !i.trip);
          if (failed.length) setBulkFail(r.results);
          else
            setToast(
              [
                ...(r.succeeded || !r.unchanged
                  ? [
                      t(release ? 'trip.toast.released' : 'plan.bulk.doneAssign', {
                        n: r.succeeded,
                      }),
                    ]
                  : []),
                // review L3: เที่ยวที่จัดรถแล้วอยู่ก่อนไม่นับเป็นสำเร็จ
                ...(r.unchanged ? [t('plan.bulk.unchanged', { n: r.unchanged })] : []),
              ].join(' · '),
            );
        },
        onError: fail,
      },
    );
  };

  /** ส่งเที่ยวที่ติ๊กของวัน `day` (ST3-T18) — ไม่สำเร็จบางเที่ยว → dialog รายการเหตุผล (ชุดเดียวกับ bulk) */
  const openSend = () => {
    sendKey.current = crypto.randomUUID();
    setSendOpen(true);
  };
  const runSendAll = (day: string, xs: BoardTrip[]) => {
    // ref กันกดซ้ำแบบ synchronous + key เดียวต่อการส่งหนึ่งครั้ง (QA M1)
    if (!xs.length || sendingRef.current) return;
    sendingRef.current = true;
    sendAll.mutate(
      {
        key: sendKey.current,
        date: day,
        items: xs.map((x) => ({ tripId: x.id, version: x.version })),
      },
      {
        onSuccess: (r) => {
          setSendOpen(false);
          setPicked([]);
          if (r.failed) setBulkFail(r.results);
          // เที่ยวของวันที่ไม่ได้อยู่ในรายการที่ส่ง (เกิดใหม่/ไม่ได้ติ๊ก — review L5) ยังค้างส่ง
          const left = Math.max(0, r.day.trips - r.day.sent - r.failed);
          const parts = [
            ...(r.succeeded ? [t('plan.send.done', { n: r.succeeded })] : []),
            ...(r.unchanged ? [t('plan.send.already', { n: r.unchanged })] : []),
            ...(r.day.complete ? [t('plan.send.doneDay', { d: formatDayHead(day, lang) })] : []),
            ...(left ? [t('plan.send.left', { n: left })] : []),
          ];
          if ((!r.failed || left) && parts.length) setToast(parts.join(' · '));
        },
        onError: fail,
        onSettled: () => {
          sendingRef.current = false;
          sendKey.current = crypto.randomUUID();
        },
      },
    );
  };
  /** วันส่งครบ → ป้ายเขียว (docs/04 D2 "ปฏิทินขึ้นเขียวเมื่อส่งครบ") บนแท็บวัน */
  const doneMark = (d: string) =>
    dayComplete(b, d) ? (
      <Icon
        n="circle-check"
        s={14}
        data-testid={`day-done-${d}`}
        role="img"
        aria-hidden={false}
        aria-label={t('plan.send.dayDone')}
        style={{ color: '#17733F', marginLeft: 6, verticalAlign: '-2px' }}
      />
    ) : null;

  const dayRow = (v: BoardVehicle) => {
    const ts = (tripsBy.get(v.id) ?? []).filter((x) => onDay(x, dsel));
    const items = ts.map((x) => {
      const sp = resize?.id === x.id ? resize : span(x, dsel);
      return { id: x.id, s: sp.s, e: sp.e, x };
    });
    const ln = lanes(items);
    const showNow = !week && dsel === today && nowH >= DAY_START && nowH < DAY_START + DAY_HOURS;
    const lv = vehLevel(v.id, dsel);
    return (
      <div
        key={v.id}
        data-testid={`plan-row-${v.plate}`}
        data-elig={lv ?? undefined}
        style={{
          display: 'grid',
          gridTemplateColumns: '220px minmax(0,1fr)',
          borderBottom: '1px solid #E4E6E0',
          opacity: lv && lv !== 'OK' ? DIM : 1,
        }}
      >
        {vehicleCell(v, rowLoad(ts), blkOn(v, dsel), dsel)}
        <div
          data-track
          data-testid={`plan-track-${v.plate}`}
          onContextMenu={openCtx(v, dsel)}
          tabIndex={canPlan ? 0 : undefined}
          role={canPlan ? 'group' : undefined}
          aria-label={
            canPlan ? t('plan.ctx.aria', { p: plateText(v), d: dateText(dsel) }) : undefined
          }
          onKeyDown={trackKey(v, dsel)}
          onDragOver={dragOver(v.id, dsel)}
          onDragLeave={leave}
          onDrop={(e) => {
            e.preventDefault();
            const rc = e.currentTarget.getBoundingClientRect();
            onDropAt(v, dsel, hourAt((e.clientX - rc.left) / rc.width));
          }}
          title={
            over?.v === v.id ? bad : (vehTip(v.id, dsel) ?? blkOn(v, dsel)[0]?.message ?? ctxTip)
          }
          style={{
            position: 'relative',
            minHeight: ln.count * LANE_H + 16,
            background: blkOn(v, dsel).length ? `${HATCH_ROW},${GRID}` : GRID,
            boxShadow: ringOf(v.id, dsel),
          }}
        >
          {/* ตารางรถ/คนขับรายวัน (ST3-T19): ว่าง/ซ่อม/จอด/ลา + โน้ต — มีเที่ยว = ป้ายลาอย่างเดียว */}
          {(() => {
            const status = cellStatus(v, dsel);
            const notes = cellNotes(v, dsel);
            if (!status && !notes.length) return null;
            return (
              <div
                style={{
                  position: 'absolute',
                  zIndex: 1,
                  pointerEvents: 'none',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                  maxWidth: 360,
                  ...(items.length ? { right: 8, bottom: 6 } : { left: 8, top: 8 }),
                }}
              >
                {status}
                {!items.length && notes}
              </div>
            );
          })()}
          {showNow && (
            <span
              style={{
                position: 'absolute',
                top: 0,
                bottom: 0,
                left: `${((nowH - DAY_START) / DAY_HOURS) * 100}%`,
                width: 2,
                background: '#B3322A',
                opacity: 0.6,
                zIndex: 2,
                pointerEvents: 'none',
              }}
            />
          )}
          {items.map(({ id, s, e, x }) => {
            const box = axisBox(s, e);
            const wl = weightLine(x);
            const canMove = canPlan && movable(x);
            return (
              <div
                key={id}
                data-testid={`plan-trip-${x.tripNo}`}
                data-clash={x.overlapsWith.length > 0 ? 'true' : 'false'}
                style={{
                  position: 'absolute',
                  top: 8 + ln.lane[id]! * LANE_H,
                  height: 100,
                  left: `${box.left * 100}%`,
                  width: `${box.width * 100}%`,
                  padding: '0 3px',
                  boxSizing: 'border-box',
                  zIndex: 1,
                  minWidth: 0,
                  opacity: drag?.kind === 'trip' && drag.id === id ? 0.5 : 1,
                }}
              >
                <div
                  draggable={canMove}
                  onDragStart={tripDragStart(x, dsel)}
                  onDragEnd={dragEnd}
                  onClick={cardClick(x)}
                  // ST9-T20: Tab ถึงการ์ดเที่ยว → Enter เปิด drawer SO · ←/→ เลื่อนเวลา 15 นาที (ทางเลือกของการลาก)
                  // การ์ดอาจมีปุ่มป้ายกฎซ้อน จึงใช้ role=group
                  role="group"
                  tabIndex={0}
                  aria-keyshortcuts={canMove ? 'ArrowLeft ArrowRight' : undefined}
                  onKeyDown={(e) => {
                    if (
                      canPlan &&
                      e.target === e.currentTarget &&
                      (e.key === 'ArrowLeft' || e.key === 'ArrowRight')
                    ) {
                      e.preventDefault();
                      // ปล่อยรถแล้ว = ย้ายไม่ได้ — บอกเหตุผลเดียวกับตอนลาก (toast = role=status)
                      if (!canMove) {
                        if (!e.repeat) setToast(t('plan.bad.locked', { no: x.tripNo }));
                        return;
                      }
                      // กดค้าง (repeat) / คำขอก่อนหน้ายังไม่จบ = ข้าม — กัน /schedule ด้วย version เก่า (412)
                      if (e.repeat || move.isPending) return;
                      const step = e.key === 'ArrowLeft' ? -SNAP_H : SNAP_H;
                      onDropAt(v, dsel, span(x, dsel).s + step, {
                        kind: 'trip',
                        id: x.id,
                        day: dsel,
                        grab: 0,
                      });
                      return;
                    }
                    pressKey(() => x.orders[0] && setOpenId(x.orders[0].id))(e);
                  }}
                  title={tipOf(x, dsel)}
                  className="tms-plan-card"
                  data-picked={picked.includes(x.id) ? 'true' : undefined}
                  style={{
                    height: '100%',
                    boxSizing: 'border-box',
                    borderRadius: 8,
                    padding: '6px 8px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 1,
                    overflow: 'hidden',
                    cursor: canMove ? 'grab' : 'pointer',
                    minWidth: 0,
                    ...cardBorder(x),
                  }}
                >
                  {(cf.includes('ORDER_NO') || cf.includes('CUSTOMER')) && (
                    <div style={{ ...ELL, lineHeight: 1.45 }}>
                      {cf.includes('ORDER_NO') && (
                        <span className="tms-num" style={{ color: '#2257C4', fontWeight: 500 }}>
                          {soText(x)}
                        </span>
                      )}
                      {cf.includes('ORDER_NO') && cf.includes('CUSTOMER') && ' · '}
                      {cf.includes('CUSTOMER') && custText(x)}
                    </div>
                  )}
                  {(cf.includes('TIME') || cf.includes('ROUTE')) && (
                    <div
                      className="tms-num"
                      style={{ fontSize: 12.5, color: '#3B424C', ...ELL, lineHeight: 1.45 }}
                    >
                      {cardLine(cf, [
                        ['TIME', timeText(x, dsel)],
                        ['ROUTE', routeText(x)],
                      ])}
                    </div>
                  )}
                  {cf.includes('WEIGHT') && (
                    <div
                      className="tms-num"
                      style={{ fontSize: 12.5, color: wl.color, ...ELL, lineHeight: 1.45 }}
                    >
                      {wl.text}
                    </div>
                  )}
                  {x.overlapsWith.length > 0 && clashBadge}
                  {tripLeave(x, dsel)}
                  {rulePill(x)}
                </div>
                {/* ขอบที่ล้นแกน 06:00–20:00 ไม่มีที่จับ (กันตัดเที่ยวนอกช่วง/ข้ามคืน — review ST3-T12) */}
                {canMove && !box.clipS && (
                  <span
                    role="separator"
                    aria-label={t('plan.resize.s')}
                    data-testid={`plan-resize-s-${x.tripNo}`}
                    onMouseDown={startResize(x, 's', dsel)}
                    style={{
                      position: 'absolute',
                      left: 0,
                      top: 0,
                      bottom: 0,
                      width: 8,
                      cursor: 'ew-resize',
                      zIndex: 2,
                    }}
                  />
                )}
                {canMove && !box.clipE && (
                  <span
                    role="separator"
                    aria-label={t('plan.resize.e')}
                    data-testid={`plan-resize-e-${x.tripNo}`}
                    onMouseDown={startResize(x, 'e', dsel)}
                    style={{
                      position: 'absolute',
                      right: 0,
                      top: 0,
                      bottom: 0,
                      width: 8,
                      cursor: 'ew-resize',
                      zIndex: 2,
                    }}
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  const weekRow = (v: BoardVehicle) => {
    const own = tripsBy.get(v.id) ?? [];
    const load = rowLoad(own.filter((x) => days.some((d) => onDay(x, d))));
    // จางเมื่อไม่มีวันไหนที่รับได้เลย (ขอบต่อวันบอกรายละเอียด)
    const lvs = days.map((d) => vehLevel(v.id, d));
    const dim = lvs.every((l) => l !== null && l !== 'OK');
    return (
      <div
        key={v.id}
        data-testid={`plan-row-${v.plate}`}
        data-elig={lvs[0] === null ? undefined : dim ? 'NONE' : 'SOME'}
        style={{
          display: 'grid',
          gridTemplateColumns: '220px repeat(7,minmax(130px,1fr))',
          borderBottom: '1px solid #E4E6E0',
          opacity: dim ? DIM : 1,
        }}
      >
        {vehicleCell(
          v,
          load,
          days
            .flatMap((d) => blkOn(v, d))
            .filter((i, n, a) => a.findIndex((j) => j.message === i.message) === n),
        )}
        {days.map((d) => {
          const ts = own.filter((x) => onDay(x, d)).sort((a, c) => span(a, d).s - span(c, d).s);
          return (
            <div
              key={d}
              data-testid={`plan-cell-${v.plate}-${d}`}
              data-elig={vehLevel(v.id, d) ?? undefined}
              onContextMenu={openCtx(v, d)}
              tabIndex={canPlan ? 0 : undefined}
              role={canPlan ? 'group' : undefined}
              aria-label={
                canPlan ? t('plan.ctx.aria', { p: plateText(v), d: dateText(d) }) : undefined
              }
              onKeyDown={trackKey(v, d)}
              onDragOver={dragOver(v.id, d)}
              onDragLeave={leave}
              onDrop={(e) => {
                e.preventDefault();
                onDropAt(v, d, null);
              }}
              title={
                over?.v === v.id && over.d === d
                  ? bad
                  : (vehTip(v.id, d) ?? blkOn(v, d)[0]?.message ?? ctxTip)
              }
              style={{
                borderLeft: '1px solid #E4E6E0',
                padding: 6,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                background: blkOn(v, d).length ? HATCH_ROW : d === today ? '#F7F8F5' : '#FFFFFF',
                boxShadow: ringOf(v.id, d),
                minWidth: 0,
                minHeight: 96,
              }}
            >
              {cellStatus(v, d)}
              {ts.map((x) => {
                const wl = weightLine(x);
                const canMove = canPlan && movable(x);
                const key = `${x.id}:${d}`;
                return (
                  <div key={x.id} style={{ position: 'relative' }}>
                    <div
                      data-testid={`plan-trip-${x.tripNo}`}
                      data-clash={x.overlapsWith.length > 0 ? 'true' : 'false'}
                      draggable={canMove}
                      onDragStart={tripDragStart(x, d)}
                      onDragEnd={dragEnd}
                      onClick={(e) => {
                        e.stopPropagation();
                        setPop((p) => (p === key ? null : key));
                      }}
                      role="group"
                      tabIndex={0}
                      onKeyDown={pressKey(() => setPop((p) => (p === key ? null : key)))}
                      title={tipOf(x, d)}
                      className="tms-plan-card"
                      style={{
                        background: '#FFFFFF',
                        border: '1px solid #CDD1C8',
                        borderLeft: `3px solid ${tripColor(x, pmOf(x))}`,
                        borderRadius: 8,
                        padding: '6px 8px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 1,
                        boxShadow: '0 1px 2px rgba(16,20,24,.06)',
                        cursor: canMove ? 'grab' : 'pointer',
                        minWidth: 0,
                        opacity: drag?.kind === 'trip' && drag.id === x.id ? 0.5 : 1,
                      }}
                    >
                      {wf.includes('ORDER_NO') && (
                        <span
                          className="tms-num"
                          title={soText(x)}
                          style={{
                            color: '#2257C4',
                            fontWeight: 500,
                            lineHeight: 1.45,
                            // ไม่ล้นไปทับช่องวันถัดไป (QA L5 — การ์ดต้นแบบตัดด้วย …)
                            ...ELL,
                          }}
                        >
                          {soText(x)}
                        </span>
                      )}
                      {wf.includes('CUSTOMER') && (
                        <span
                          style={{
                            fontSize: 12.5,
                            color: '#101418',
                            lineHeight: 1.45,
                            overflowWrap: 'normal',
                            wordBreak: 'normal',
                          }}
                        >
                          {custShort(custText(x), prefixes)}
                        </span>
                      )}
                      {wf.includes('WEIGHT') && (
                        <span
                          className="tms-num"
                          style={{
                            fontSize: 12.5,
                            color: wl.color,
                            lineHeight: 1.45,
                            ...ELL,
                          }}
                        >
                          {wl.short}
                        </span>
                      )}
                      {x.overlapsWith.length > 0 && (
                        <span
                          style={{
                            fontSize: 12,
                            fontWeight: 600,
                            color: '#8F5500',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {t('plan.clash')}
                        </span>
                      )}
                      {tripLeave(x, d)}
                      {rulePill(x)}
                    </div>
                    {pop === key && (
                      <div
                        onClick={(e) => {
                          e.stopPropagation();
                          setPop(null);
                        }}
                        style={{
                          position: 'absolute',
                          top: 'calc(100% + 4px)',
                          left: 0,
                          zIndex: 20,
                          width: 260,
                          background: '#FFFFFF',
                          border: '1px solid #CDD1C8',
                          borderRadius: 10,
                          boxShadow: '0 8px 24px rgba(16,20,24,.12)',
                          padding: 12,
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 4,
                          cursor: 'default',
                        }}
                      >
                        <span>
                          <span className="tms-num" style={{ color: '#2257C4', fontWeight: 600 }}>
                            {soText(x)}
                          </span>{' '}
                          · {custText(x)}
                        </span>
                        <span className="tms-num" style={{ fontSize: 12.5, color: '#3B424C' }}>
                          {timeText(x, d)} · {routeText(x)}
                        </span>
                        <span className="tms-num" style={{ fontSize: 12.5, color: wl.color }}>
                          {wl.text}
                        </span>
                        <div
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 8,
                            marginTop: 6,
                            paddingTop: 8,
                            borderTop: '1px solid #E4E6E0',
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => x.orders[0] && setOpenId(x.orders[0].id)}
                            style={{
                              border: 0,
                              background: 'transparent',
                              padding: 0,
                              color: '#2257C4',
                              fontSize: 13,
                              fontWeight: 600,
                              cursor: 'pointer',
                              textAlign: 'left',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {t('plan.pop.open')}
                          </button>
                          {canMoveOther(x) &&
                            (ruleState(x) === 'block' || ruleState(x) === 'pending') &&
                            moveLink(x, { fontSize: 13, textAlign: 'left' })}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
              {cellNotes(v, d)}
            </div>
          );
        })}
      </div>
    );
  };

  const poolCard = (o: PoolOrder) => {
    const due = poolDue(o);
    const retained = o.deliveryOrders.find((d) => d.retainedOn)?.retainedOn ?? null;
    const late = due < today;
    const route = `${placeText(o.origin)} → ${placeText(o.dest)}`;
    const w = fmtNum(kg(o.weightKg));
    const picked = selOn?.kind === 'order' && selOn.id === o.id;
    // เลือกรถอยู่ → ระดับกฎของ SO นี้กับรถคันนั้น (ST3-T15)
    const it =
      selOn?.kind === 'vehicle' && elig.data?.subject === 'VEHICLE' ? eligBy.get(o.id) : undefined;
    const day = orderDay(o, days);
    const lv = it ? levelOn(it, day) : null;
    const why = it ? eligLines(it, day) : [];
    return (
      <div
        key={o.id}
        data-testid={`plan-pool-${o.orderNo}`}
        data-elig={lv ?? undefined}
        aria-current={picked ? 'true' : undefined}
        draggable={canPlan}
        onDragStart={(e) => {
          e.dataTransfer.setData('text/plain', o.id);
          e.dataTransfer.effectAllowed = 'move';
          setDrag({ kind: 'order', id: o.id });
          // เริ่มลาก = เลือก SO นี้ → แถวรถที่รับได้ถูกเน้นระหว่างลาก (spec/03 PLN-041)
          setSel({ kind: 'order', id: o.id });
        }}
        onDragEnd={dragEnd}
        onClick={() =>
          setSel((x) => (x?.kind === 'order' && x.id === o.id ? null : { kind: 'order', id: o.id }))
        }
        // ST9-T20: Tab ถึงการ์ดแล้ว Enter/Space = เลือก · role=group + aria-current (เดิม aria-pressed บน div ไม่มี role
        // = axe critical; role=button ใช้ไม่ได้เพราะมีปุ่มเลข SO ซ้อนอยู่ — nested-interactive)
        role="group"
        tabIndex={0}
        onKeyDown={pressKey(() =>
          setSel((x) =>
            x?.kind === 'order' && x.id === o.id ? null : { kind: 'order', id: o.id },
          ),
        )}
        title={[
          `${o.orderNo} · ${o.customerName ?? '—'}`,
          route,
          dateText(due) + (late ? t('plan.pool.over') : ''),
          t('plan.kg', { n: w }),
          ...(it ? why : [t('plan.elig.pickOrder')]),
        ].join('\n')}
        className="tms-plan-card"
        style={{
          background: picked ? SELECTED_BG : '#FFFFFF',
          // กำหนดทีละด้าน — ไม่ผสม shorthand `border` กับ `borderLeft` (React ลบขอบซ้ายเมื่อเลือก — QA M2)
          borderTop: `1px solid ${picked ? '#9DB6E3' : '#CDD1C8'}`,
          borderRight: `1px solid ${picked ? '#9DB6E3' : '#CDD1C8'}`,
          borderBottom: `1px solid ${picked ? '#9DB6E3' : '#CDD1C8'}`,
          borderLeft: `3px solid ${late ? '#B3322A' : '#2257C4'}`,
          borderRadius: 8,
          padding: '8px 10px',
          display: 'flex',
          flexDirection: 'column',
          gap: 1,
          cursor: canPlan ? 'grab' : 'pointer',
          opacity: drag?.kind === 'order' && drag.id === o.id ? 0.5 : lv && lv !== 'OK' ? DIM : 1,
          boxShadow: lv
            ? `0 0 0 2px ${LEVEL_COLOR[lv]},0 1px 2px rgba(16,20,24,.06)`
            : '0 1px 2px rgba(16,20,24,.06)',
          minWidth: 0,
        }}
      >
        <div style={{ ...ELL, lineHeight: 1.45 }}>
          {/* เลข SO = เปิด drawer (คลิกการ์ด = เลือกเพื่อเน้นรถที่รับได้ — docs/04 D2, spec/03 §5) */}
          <button
            type="button"
            className="tms-num"
            title={t('plan.pop.open')}
            draggable={false}
            onClick={(e) => {
              e.stopPropagation();
              setOpenId(o.id);
            }}
            style={{
              border: 0,
              background: 'transparent',
              padding: 0,
              font: 'inherit',
              color: '#2257C4',
              fontWeight: 500,
              cursor: 'pointer',
            }}
          >
            {o.orderNo}
          </button>{' '}
          · {o.customerName ?? '—'}
        </div>
        <div style={{ fontSize: 12.5, color: '#3B424C', ...ELL, lineHeight: 1.45 }}>
          {t('plan.pool.l2', { d: dateText(due), r: route })}
          {late && <span style={{ color: '#B3322A', fontWeight: 600 }}>{t('plan.pool.over')}</span>}
        </div>
        {/* ST4-T12 review M2: ส่งไม่สำเร็จแบบของยังอยู่บนรถ — ของอยู่รถคันไหน (จุดรับยังเป็นต้นทางเดิม: spec/12 §3 [OPEN PO]) */}
        {retained && (
          <div
            data-testid="plan-pool-retained"
            style={{ fontSize: 12.5, color: '#8F5500', ...ELL, lineHeight: 1.45 }}
          >
            {t('plan.pool.retained', {
              plate: retained.plate ?? '—',
              trip: retained.tripNo ?? '—',
            })}
          </div>
        )}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span
            className="tms-num"
            style={{
              flex: 1,
              minWidth: 0,
              fontSize: 12.5,
              color: '#3B424C',
              ...ELL,
              lineHeight: 1.45,
            }}
          >
            {o.vehicleTypeName
              ? t('plan.pool.need', { w, vt: o.vehicleTypeName })
              : t('plan.kg', { n: w })}
          </span>
          {/* ป้ายเหตุค้าง (docs/04 D2 "badge reason code" — ต้นแบบไม่มี; spec/12 §3 ST3-T12) */}
          {(o.sourceChangePending || o.holdReason) && (
            <HoldBadge
              code={o.sourceChangePending ? 'SOURCE_CHANGED_AFTER_PLAN' : o.holdReason!}
              label={holdLabel(
                t,
                o.sourceChangePending ? 'SOURCE_CHANGED_AFTER_PLAN' : o.holdReason!,
              )}
            />
          )}
          {/* ป้าย "ส่งซ้ำ" (spec/03 ORD-087; ST4-T12 — ต้นแบบไม่มี: spec/12 §3) ต่อท้ายป้ายเหตุค้าง */}
          {isRedelivery(o) && (
            <span title={t('plan.pool.redeliveryOf', { no: redeliveryNos(o) })}>
              <Badge label={t('plan.pool.redelivery')} tone="info" icon="refresh-cw" />
            </span>
          )}
        </div>
      </div>
    );
  };

  const nowL = `${((nowH - DAY_START) / DAY_HOURS) * 100}%`;
  const showNowPill = !week && dsel === today && nowH >= DAY_START && nowH < DAY_START + DAY_HOURS;
  const skeleton = (h: number, n: number) =>
    Array.from({ length: n }, (_, i) => (
      <div key={i} style={{ height: h, borderRadius: 8, background: '#F4F5F2' }} />
    ));

  return (
    <>
      <PageHeader
        title={t('page.plan.title')}
        sub={t('page.plan.sub')}
        actions={
          canPrint || (canPlan && canDispatch) ? (
            <>
              {canPrint && (
                <Button
                  variant="secondary"
                  icon="printer"
                  disabled={!b || printDay.isPending}
                  onClick={() =>
                    printDay.mutate(
                      { date: dsel },
                      {
                        onSuccess: (r) =>
                          setToast(
                            t('plan.print.done', {
                              n: r.tripIds.length,
                              d: formatDayHead(dsel, lang),
                            }),
                          ),
                        onError: (e) =>
                          setToast(
                            e instanceof ApiError &&
                              e.problem.errors?.some((x) => x.code === 'no_trips')
                              ? t('plan.print.none', { d: formatDayHead(dsel, lang) })
                              : problemText(e, t),
                          ),
                      },
                    )
                  }
                >
                  {t('plan.print.btn')}
                </Button>
              )}
              {canPlan && canDispatch && (
                <Button variant="secondary" icon="send" disabled={!b} onClick={openSend}>
                  {t('plan.send.btn')}
                </Button>
              )}
            </>
          ) : undefined
        }
      />
      <SummaryStrip
        items={[
          { value: stats?.pend ?? '—', label: t('plan.kpi.pend'), color: '#8F5500' },
          { value: stats?.free ?? '—', label: t('plan.kpi.free'), color: '#17733F' },
          { value: stats ? fmtNum(stats.w) : '—', label: t('plan.kpi.weight'), color: '#101418' },
          {
            value: stats ? `${stats.kmIncomplete ? '≥ ' : ''}${fmtNum(stats.km)}` : '—',
            label: t('plan.kpi.km'),
            color: '#2257C4',
          },
        ]}
      />
      <StatusTabs
        value={tab}
        onChange={(k) => {
          setTab(k as Tab);
          setPop(null);
        }}
        items={[
          {
            key: 'today',
            label: (
              <>
                {day0 === today ? t('plan.tab.today') : formatDayHead(day0, lang)}
                {doneMark(day0)}
              </>
            ),
            count: tabCount([day0]),
          },
          {
            key: 'tomorrow',
            label: (
              <>
                {day0 === today ? t('plan.tab.tomorrow') : formatDayHead(addDays(day0, 1), lang)}
                {doneMark(addDays(day0, 1))}
              </>
            ),
            count: tabCount([addDays(day0, 1)]),
          },
          {
            key: '7d',
            label: t('plan.tab.week'),
            count: tabCount(Array.from({ length: 7 }, (_, i) => addDays(day0, i))),
          },
        ].map((x) => (x.count === undefined ? { key: x.key, label: x.label } : x))}
      />
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <BoardViewMenu
          view={view}
          fields={cf}
          disabled={prefs.isPending}
          onChange={(body) => void savePrefs(body)}
        />
        {/* ตัวเลือกวัน (spec/03 §5 ข้อ 3) — ←/→ เลื่อนทีละ 7 วันในแท็บ 7 วัน ไม่งั้นทีละวัน · "วันนี้" กลับวันนี้ */}
        <div
          role="group"
          aria-label={t('plan.nav.label')}
          style={{ display: 'flex', alignItems: 'center', gap: 4 }}
        >
          <button
            type="button"
            aria-label={t('plan.nav.prev')}
            title={t('plan.nav.prev')}
            onClick={() => {
              setStart(addDays(day0, week ? -7 : -1));
              setPop(null);
            }}
            style={NAV_BTN}
          >
            <Icon n="chevron-left" s={16} />
          </button>
          {/* แสดงวันที่ตามปี พ.ศ./ค.ศ. ของบริษัท (แบบหัวหน้า) — ช่องวันที่ของเบราว์เซอร์โปร่งใสซ้อนบนสำหรับเลือกวัน (review L) */}
          <span
            style={{
              ...SELECT,
              position: 'relative',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              width: 150,
              boxSizing: 'border-box',
            }}
          >
            <Icon n="calendar" s={14} style={{ color: '#59606B', flexShrink: 0 }} />
            <span className="tms-num" data-testid="plan-date-text">
              {dateText(day0)}
            </span>
            <input
              type="date"
              aria-label={t('plan.nav.date')}
              data-testid="plan-date"
              value={day0}
              onChange={(e) => {
                if (/^\d{4}-\d{2}-\d{2}$/.test(e.target.value)) setStart(e.target.value);
                setPop(null);
              }}
              onClick={(e) => {
                try {
                  (
                    e.currentTarget as HTMLInputElement & { showPicker?: () => void }
                  ).showPicker?.();
                } catch {
                  /* เบราว์เซอร์ที่ไม่รองรับ — คลิกปกติ */
                }
              }}
              style={{
                position: 'absolute',
                inset: 0,
                width: '100%',
                height: '100%',
                opacity: 0,
                cursor: 'pointer',
                border: 0,
                padding: 0,
              }}
            />
          </span>
          <button
            type="button"
            aria-label={t('plan.nav.next')}
            title={t('plan.nav.next')}
            onClick={() => {
              setStart(addDays(day0, week ? 7 : 1));
              setPop(null);
            }}
            style={NAV_BTN}
          >
            <Icon n="chevron-right" s={16} />
          </button>
          <button
            type="button"
            disabled={day0 === today}
            onClick={() => {
              setStart(null);
              setPop(null);
            }}
            style={{
              ...NAV_BTN,
              width: 'auto',
              padding: '0 12px',
              opacity: day0 === today ? 0.5 : 1,
              cursor: day0 === today ? 'default' : 'pointer',
            }}
          >
            {t('plan.nav.today')}
          </button>
        </div>
        <label
          style={{
            ...SELECT,
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            width: 240,
            boxSizing: 'border-box',
          }}
        >
          <Icon n="search" s={14} style={{ color: '#59606B', flexShrink: 0 }} />
          <input
            type="search"
            data-testid="plan-veh-q"
            aria-label={t('plan.vf.q')}
            placeholder={t('plan.vf.q')}
            value={vf.q}
            maxLength={60}
            onChange={(e) => setVf((f) => ({ ...f, q: e.target.value }))}
            style={{
              border: 0,
              outline: 'none',
              background: 'transparent',
              font: 'inherit',
              color: 'inherit',
              minWidth: 0,
              flex: 1,
            }}
          />
        </label>
        <select
          aria-label={t('plan.vf.vt')}
          value={vf.vt}
          onChange={(e) => setVf((f) => ({ ...f, vt: e.target.value }))}
          style={{ ...SELECT, width: 150 }}
        >
          <option value="">{t('plan.vf.allVt')}</option>
          {vtOpts.map((o) => (
            <option key={o.v} value={o.v}>
              {o.l}
            </option>
          ))}
        </select>
        <select
          aria-label={t('plan.vf.own')}
          value={vf.own}
          onChange={(e) => setVf((f) => ({ ...f, own: e.target.value as VehFilter['own'] }))}
          style={{ ...SELECT, width: 150 }}
        >
          <option value="">{t('plan.vf.allOwn')}</option>
          <option value="OWN">{t('plan.grp.own')}</option>
          <option value="SUB">{t('plan.grp.sub')}</option>
        </select>
        {(vf.q || vf.vt || vf.own) && (
          <button
            type="button"
            onClick={() => setVf(VEH_FILTER)}
            style={{
              height: 32,
              border: 0,
              background: 'transparent',
              color: '#2257C4',
              cursor: 'pointer',
              font: 'inherit',
              padding: '0 6px',
            }}
          >
            {t('plan.vf.clear')}
          </button>
        )}
      </div>
      <div
        onClick={() => setPop(null)}
        style={{
          display: 'grid',
          gridTemplateColumns: '340px minmax(0,1fr)',
          gridTemplateRows: 'minmax(0,1fr)',
          gap: 20,
          alignItems: 'stretch',
          flex: '1 1 0',
          minHeight: 'max(520px,calc(100vh - 360px))',
          maxHeight: 'calc(100vh - 104px)',
        }}
      >
        <section
          aria-label={t('plan.pool.title')}
          style={{
            ...PANEL,
            minHeight: 0,
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          <div
            style={{
              padding: '12px 14px',
              borderBottom: '1px solid #E4E6E0',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              flexShrink: 0,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600, whiteSpace: 'nowrap' }}>
                {t('plan.pool.title')}
              </h2>
              <span
                className="tms-num"
                style={{
                  minWidth: 22,
                  height: 20,
                  padding: '0 7px',
                  borderRadius: 999,
                  background: '#FFFFFF',
                  border: '1px solid #D9DCD4',
                  color: '#3B424C',
                  fontSize: 12,
                  fontWeight: 600,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  boxSizing: 'border-box',
                }}
              >
                {b?.pool.length ?? '—'}
              </span>
              <span
                style={{
                  marginLeft: 'auto',
                  fontSize: 12.5,
                  color: '#59606B',
                  whiteSpace: 'nowrap',
                }}
              >
                {t('plan.pool.hint')}
              </span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              <select
                aria-label={t('plan.f.day')}
                value={pf.d}
                onChange={(e) => setPf((f) => ({ ...f, d: e.target.value as PoolFilter['d'] }))}
                style={{ ...SELECT, gridColumn: 'span 2' }}
              >
                <option value="all">{t('plan.f.all')}</option>
                <option value="today">{t('plan.f.today')}</option>
                <option value="tomorrow">{t('plan.f.tomorrow')}</option>
              </select>
              <select
                aria-label={t('plan.f.vt')}
                value={pf.vt}
                onChange={(e) => setPf((f) => ({ ...f, vt: e.target.value }))}
                style={SELECT}
              >
                <option value="">{t('plan.f.allVt')}</option>
                {opts.vt.map((o) => (
                  <option key={o.v} value={o.v}>
                    {o.l}
                  </option>
                ))}
              </select>
              <select
                aria-label={t('plan.f.cust')}
                value={pf.c}
                onChange={(e) => setPf((f) => ({ ...f, c: e.target.value }))}
                style={SELECT}
              >
                <option value="">{t('plan.f.allCust')}</option>
                {opts.c.map((o) => (
                  <option key={o.v} value={o.v}>
                    {o.l}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div
            style={{
              overflowY: 'auto',
              padding: 10,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            {board.isLoading ? (
              skeleton(64, 4)
            ) : board.isError ? null : pool.length ? (
              pool.map(poolCard)
            ) : (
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
                <Icon n="inbox" s={40} style={{ color: '#C9CDC3' }} />
                <div style={{ fontSize: 15, fontWeight: 600 }}>{t('plan.empty.title')}</div>
                <div style={{ color: '#3B424C' }}>{t('plan.empty.desc')}</div>
                <button
                  type="button"
                  onClick={() => nav('/so')}
                  style={{
                    marginTop: 6,
                    height: 36,
                    padding: '0 14px',
                    border: '1px solid #9DB6E3',
                    borderRadius: 999,
                    background: '#FFFFFF',
                    color: '#2257C4',
                    fontWeight: 500,
                    cursor: 'pointer',
                  }}
                >
                  {t('plan.empty.go')}
                </button>
              </div>
            )}
          </div>
        </section>
        <section
          aria-label={t('page.plan.title')}
          style={{
            ...PANEL,
            overflow: 'auto',
            minWidth: 0,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          <div
            style={{
              position: 'sticky',
              left: 0,
              display: 'flex',
              alignItems: 'center',
              gap: 16,
              padding: '10px 16px',
              borderBottom: '1px solid #E4E6E0',
              flexWrap: 'wrap',
              flexShrink: 0,
              background: '#FFFFFF',
            }}
          >
            {LEGEND.map((lg) => (
              <span
                key={lg.k}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  fontSize: 12.5,
                  color: '#3B424C',
                  whiteSpace: 'nowrap',
                }}
              >
                <span style={{ width: 3, height: 14, borderRadius: 2, background: lg.c }} />
                {t(lg.k)}
              </span>
            ))}
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 12.5,
                color: '#3B424C',
                whiteSpace: 'nowrap',
              }}
            >
              <span
                style={{
                  width: 14,
                  height: 14,
                  borderRadius: 3,
                  border: '1px solid #E4E6E0',
                  background: HATCH,
                }}
              />
              {t('plan.lg.blocked')}
            </span>
            <span
              style={{ marginLeft: 'auto', fontSize: 12.5, color: '#59606B', whiteSpace: 'nowrap' }}
            >
              {t('plan.lg.hint')}
            </span>
          </div>
          {pickedOn.length > 0 && (
            <div
              className="tms-bulk"
              data-testid="plan-bulk"
              style={{ position: 'sticky', left: 0, flexShrink: 0 }}
            >
              <span className="tms-bulk__n">{t('plan.bulk.n', { n: pickedOn.length })}</span>
              <button
                type="button"
                className="tms-btn tms-btn--secondary tms-btn--sm"
                disabled={bulk.isPending}
                onClick={() => runBulk(false)}
              >
                <Icon n="truck" s={16} />
                {t('plan.bulk.assign')}
              </button>
              {canDispatch && (
                <button
                  type="button"
                  className="tms-btn tms-btn--secondary tms-btn--sm"
                  disabled={bulk.isPending}
                  onClick={() => runBulk(true)}
                >
                  <Icon n="send" s={16} />
                  {t('plan.bulk.release')}
                </button>
              )}
              <button
                type="button"
                onClick={() => setPicked([])}
                style={{
                  marginLeft: 'auto',
                  height: 32,
                  border: 0,
                  background: 'transparent',
                  color: '#3B424C',
                  cursor: 'pointer',
                  padding: '0 8px',
                }}
              >
                {t('plan.bulk.clear')}
              </button>
            </div>
          )}
          {board.isError ? (
            <EmptyState
              icon="circle-alert"
              title={t('plan.loadError')}
              description={problemText(board.error, t) ?? ''}
              action={
                <Button variant="secondary" icon="refresh-cw" onClick={() => board.refetch()}>
                  {t('cust.retry')}
                </Button>
              }
            />
          ) : b && !b.vehicles.length ? (
            <EmptyState
              icon="truck"
              title={t('plan.noVeh.title')}
              description={t('plan.noVeh.desc')}
              action={
                <Button variant="secondary" icon="plus" onClick={() => nav('/fleet/vehicles')}>
                  {t('plan.noVeh.add')}
                </Button>
              }
            />
          ) : (
            <div style={{ minWidth: 1180 }}>
              <div
                style={{
                  position: 'sticky',
                  top: 0,
                  zIndex: 3,
                  display: 'grid',
                  gridTemplateColumns: week
                    ? '220px repeat(7,minmax(130px,1fr))'
                    : '220px minmax(0,1fr)',
                  background: '#F4F5F2',
                  borderBottom: '1px solid #E4E6E0',
                }}
              >
                <div
                  style={{
                    padding: '10px 12px',
                    fontSize: 12.5,
                    fontWeight: 500,
                    color: '#3B424C',
                    borderRight: '1px solid #E4E6E0',
                  }}
                >
                  {t('plan.col.vehicle')}
                </div>
                {week ? (
                  days.map((d) => {
                    // ส่งครบ = หัววันเขียว (ST3-T18 "ปฏิทินขึ้นเขียว" — สีสำเร็จของต้นแบบ #E7F3EC / #17733F)
                    const done = dayComplete(b, d);
                    return (
                      <div
                        key={d}
                        data-testid={`week-day-${d}`}
                        data-done={done || undefined}
                        title={done ? t('plan.send.dayDone') : undefined}
                        style={{
                          padding: '10px 8px',
                          fontSize: 12.5,
                          fontWeight: d === today ? 600 : 500,
                          color: done ? '#17733F' : d === today ? '#2257C4' : '#3B424C',
                          background: done ? '#E7F3EC' : undefined,
                          borderLeft: '1px solid #E4E6E0',
                          whiteSpace: 'nowrap',
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                        }}
                      >
                        {done && <Icon n="circle-check" s={14} />}
                        {d === today
                          ? t('plan.col.today', { d: formatDayHead(d, lang) })
                          : formatDayHead(d, lang)}
                      </div>
                    );
                  })
                ) : (
                  <div
                    style={{
                      position: 'relative',
                      display: 'grid',
                      gridTemplateColumns: 'repeat(14,minmax(0,1fr))',
                    }}
                  >
                    {Array.from({ length: DAY_HOURS }, (_, i) => (
                      <div
                        key={i}
                        className="tms-num"
                        style={{
                          padding: '10px 6px',
                          fontSize: 12.5,
                          color: '#3B424C',
                          borderLeft: '1px solid #E4E6E0',
                        }}
                      >
                        {hhmm(DAY_START + i)}
                      </div>
                    ))}
                    {showNowPill && (
                      <span
                        className="tms-num"
                        style={{
                          position: 'absolute',
                          top: 4,
                          left: nowL,
                          transform: 'translateX(-50%)',
                          height: 20,
                          padding: '0 6px',
                          borderRadius: 999,
                          background: '#B3322A',
                          color: '#FFFFFF',
                          fontSize: 12,
                          fontWeight: 600,
                          display: 'flex',
                          alignItems: 'center',
                        }}
                      >
                        {hhmm(nowH)}
                      </span>
                    )}
                  </div>
                )}
              </div>
              {b && !prefs.isPending ? (
                shownVehicles.length === 0 ? (
                  <div
                    data-testid="plan-vf-none"
                    style={{ padding: '24px 12px', color: '#59606B', fontSize: 13 }}
                  >
                    {t('plan.vf.none')}
                  </div>
                ) : (
                  groups.flatMap((g) => {
                    const rows = g.vs.map((v) => (week ? weekRow(v) : dayRow(v)));
                    if (g.kind === 'all') return rows;
                    const fold = g.kind === 'idle';
                    const label =
                      g.kind === 'own'
                        ? t('plan.grp.own')
                        : g.kind === 'sub'
                          ? t('plan.grp.sub')
                          : g.kind === 'idle'
                            ? t('plan.grp.idle')
                            : g.carrier
                              ? t('plan.subcon', { n: g.carrier })
                              : t('plan.grp.sub');
                    const head = (
                      <div
                        key={`grp-${g.key}`}
                        data-testid={`plan-grp-${g.kind}`}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          height: 32,
                          padding: '0 12px',
                          background: '#F4F5F2',
                          borderBottom: '1px solid #E4E6E0',
                          fontSize: 12.5,
                          fontWeight: 500,
                          color: '#3B424C',
                          position: 'sticky',
                          left: 0,
                        }}
                      >
                        {fold ? (
                          <button
                            type="button"
                            aria-expanded={idleOpen}
                            onClick={() => setIdleOpen(!idleOpen)}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 6,
                              height: 28,
                              padding: 0,
                              border: 0,
                              background: 'transparent',
                              font: 'inherit',
                              color: 'inherit',
                              cursor: 'pointer',
                            }}
                          >
                            <Icon n={idleOpen ? 'chevron-down' : 'chevron-right'} s={14} />
                            {label}
                            <span className="tms-num" style={{ color: '#59606B' }}>
                              {t('plan.grp.n', { n: g.vs.length })}
                            </span>
                          </button>
                        ) : (
                          <>
                            {label}
                            <span className="tms-num" style={{ color: '#59606B' }}>
                              {t('plan.grp.n', { n: g.vs.length })}
                            </span>
                          </>
                        )}
                      </div>
                    );
                    return [head, ...(fold && !idleOpen ? [] : rows)];
                  })
                )
              ) : (
                Array.from({ length: 6 }, (_, i) => (
                  <div
                    key={i}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '220px minmax(0,1fr)',
                      borderBottom: '1px solid #E4E6E0',
                      height: 96,
                    }}
                  >
                    <div style={{ padding: '10px 12px', borderRight: '1px solid #E4E6E0' }}>
                      {skeleton(14, 1)}
                    </div>
                    <div style={{ background: GRID }} />
                  </div>
                ))
              )}
            </div>
          )}
        </section>
      </div>
      <div
        style={{
          position: 'sticky',
          bottom: 16,
          zIndex: 5,
          ...PANEL,
          height: 56,
          display: 'flex',
          alignItems: 'center',
          gap: 28,
          padding: '0 20px',
        }}
      >
        {[
          {
            l: t('plan.sum.free'),
            v: stats ? `${stats.free} / ${stats.total}` : '—',
            c: '#17733F',
          },
          { l: t('plan.sum.used'), v: stats ? String(stats.used) : '—', c: '#2257C4' },
          {
            l: t('plan.sum.weight'),
            v: stats ? t('plan.kg', { n: fmtNum(stats.w) }) : '—',
            c: '#101418',
          },
          {
            l: t('plan.sum.km'),
            v: stats
              ? t(stats.kmIncomplete ? 'plan.kmMin' : 'plan.km', { n: fmtNum(stats.km) })
              : '—',
            c: '#101418',
          },
          {
            l: t('plan.sum.iss'),
            v: stats ? String(stats.iss) : '—',
            c: stats?.iss ? '#8F5500' : '#101418',
          },
        ].map((x) => (
          <div key={x.l} style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
            <span style={{ fontSize: 12.5, fontWeight: 500, color: '#3B424C' }}>{x.l}</span>
            <span className="tms-num" style={{ fontWeight: 600, color: x.c }}>
              {x.v}
            </span>
          </div>
        ))}
      </div>
      {openId && !form && (
        <OrderDrawer
          key={openId}
          id={openId}
          canWrite={canWrite}
          canCancel={canCancel}
          canSeePrice={canSeePrice}
          canEditPrice={canEditPrice}
          canUnlock={canUnlock}
          canSeeTrips={can(scopes, 'trips:read')}
          onOpenTrip={(x) => {
            setOpenId(null);
            setTripId(x);
          }}
          onClose={() => setOpenId(null)}
          onEdit={openEdit}
          onDone={(m) => {
            setToast(m);
            void board.refetch();
          }}
        />
      )}
      {tripId && (
        <TripDrawer
          key={tripId}
          id={tripId}
          canEdit={can(scopes, 'trips:assign')}
          canDispatch={canDispatch}
          canOverride={canOverride}
          canPrint={canPrint}
          canHire={can(scopes, 'trips:assign') && can(scopes, 'prices.buy:read')}
          canClose={can(scopes, 'trips:close')}
          canSeeBuy={can(scopes, 'prices.buy:read')}
          canSeeSell={can(scopes, 'prices.sell:read')}
          onDone={setToast}
          onClose={() => setTripId(null)}
        />
      )}
      {form && (
        <OrderFormDrawer
          key={form.key}
          mode="edit"
          initial={form.initial}
          order={form.order}
          subtitle={t('ord.kind')}
          canSeePrice={canSeePrice}
          canUnlock={canUnlock}
          onClose={() => setForm(null)}
          onReload={() => void reloadEdit(form.order.id)}
          onSaved={(o) => {
            setForm(null);
            setOpenId(o.id);
            setToast(t('ord.toast.saved', { no: o.soNo ?? t('ord.draftNo') }));
            void board.refetch();
          }}
        />
      )}
      {ack &&
        (() => {
          const r = firstRule(ack);
          const ow = (ack.pendingRules ?? []).some((p) => p.code === 'OVERWEIGHT');
          const cap = capOf(ack);
          return (
            <ReasonDialog
              open
              title={t('plan.ack.title')}
              description={t('plan.ack.desc', {
                so: soText(ack),
                plate: ack.vehiclePlate ?? '—',
                i: r ? t(ruleTagKey(r.code)) : '',
                w:
                  ow && cap > 0
                    ? t('plan.ack.weight', { w: fmtNum(kg(ack.weightKg)), c: fmtNum(cap) })
                    : '',
              })}
              diff={{
                rows: (ack.pendingRules ?? [])
                  .filter((p) => p.severity === 'warning')
                  .map((p) => ({
                    f: t('plan.ack.field'),
                    b: p.message,
                    a: t('plan.ack.approve'),
                  })),
                labels: [t('plan.ack.field'), t('plan.ack.before'), t('plan.ack.after')],
              }}
              hint={(n, ok) => (ok ? t('ord.dlg.hintOk') : t('ord.dlg.hintMin', { n }))}
              label={t('ord.dlg.reason')}
              placeholder={t('plan.ack.ph')}
              okLabel={t('plan.ack.ok')}
              cancelLabel={t('common.cancel')}
              closeLabel={t('drawer.close')}
              busy={confirm.isPending}
              error={ackErr}
              onClose={() => setAck(null)}
              onOk={(reason) =>
                confirm.mutate(
                  {
                    id: ack.id,
                    version: ack.version,
                    reason,
                    // ยืนยันเฉพาะคำเตือนที่แสดงใน dialog
                    ruleKeys: (ack.pendingRules ?? [])
                      .filter((p) => p.severity === 'warning')
                      .map((p) => p.key),
                  },
                  {
                    onSuccess: () => {
                      setToast(t('plan.ack.done', { so: soText(ack) }));
                      setAck(null);
                    },
                    onError: (e) => setAckErr(problemText(e, t)),
                  },
                )
              }
            />
          );
        })()}
      {sendOpen && b && (
        <SendAllDialog
          board={b}
          days={Array.from({ length: 7 }, (_, i) => addDays(day0, i))}
          // 7 วัน: วันแรกที่ยังมีเที่ยวค้างส่ง · วันนี้/พรุ่งนี้: วันของแท็บ
          initialDay={week ? (days.find((d) => unsentOn(b.trips, d).length) ?? day0) : dsel}
          busy={sendAll.isPending}
          onSend={runSendAll}
          useCheck={useSendDialogCheck}
          onClose={() => setSendOpen(false)}
        />
      )}
      {bulkFail && (
        <BulkFailDialog
          results={bulkFail}
          tripNo={(id) => tripOf(id)?.tripNo ?? ''}
          onOpen={(id) => {
            setBulkFail(null);
            setTripId(id);
          }}
          onClose={() => setBulkFail(null)}
        />
      )}
      <BlockedDialog
        open={bp !== null}
        plate={bp ? plateText(bp.v) : ''}
        sub={
          bp
            ? t('plan.bp.sub', {
                type: bp.v.vehicleTypeName,
                driver:
                  bp.v.ownership === 'SUBCONTRACT'
                    ? t('plan.subcon', { n: bp.v.carrierName ?? '—' })
                    : (bp.v.driver?.name ?? t('plan.noDriver')),
              })
            : ''
        }
        reasons={bp?.reasons ?? []}
        canOverride={canOverride}
        initialReason={bp ? (lastReason[bp.v.id] ?? '') : ''}
        nothing={!!bp && !bp.retry && docBlocked(bp.v).length === 0}
        busy={drop.isPending || move.isPending || confirm.isPending}
        error={bpErr}
        onLink={(code) => {
          setBp(null);
          nav(code.startsWith('DRIVER_') ? '/fleet/drivers' : '/fleet/documents');
        }}
        onClose={() => setBp(null)}
        onOk={(reason, keys) => {
          if (!bp) return;
          setBpErr(null);
          if (bp.retry) return bp.retry(reason, keys);
          // จาก (i) ของแถวรถ: ยกเว้นเฉพาะเอกสารรถที่แสดง ของเที่ยวที่ค้างบนรถคันนี้ (ทีละเที่ยว — ไม่ยกเว้นทั้งคันล่วงหน้า)
          const v = bp.v;
          for (const { x, rules } of docBlocked(v))
            confirm.mutate(
              { id: x.id, version: x.version, reason, ruleKeys: rules.map((r) => r.key) },
              { onError: fail },
            );
          setLastReason((m) => ({ ...m, [v.id]: reason }));
          setBp(null);
          setToast(t('plan.bp.done', { plate: plateText(v) }));
        }}
      />
      {ctx && b && (
        <div
          className="tms-menu"
          role="menu"
          aria-label={t('plan.ctx.aria', { p: plateText(ctx.v), d: dateText(ctx.d) })}
          data-testid="plan-ctx"
          ref={ctxRef}
          onKeyDown={(e) => {
            const items = [
              ...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
            ];
            const i = items.indexOf(document.activeElement as HTMLButtonElement);
            const go =
              e.key === 'ArrowDown'
                ? (i + 1) % items.length
                : e.key === 'ArrowUp'
                  ? (i - 1 + items.length) % items.length
                  : e.key === 'Home'
                    ? 0
                    : e.key === 'End'
                      ? items.length - 1
                      : e.key === 'Tab'
                        ? -2
                        : -1;
            if (go === -2) setCtx(null);
            if (go < 0) return;
            e.preventDefault();
            items[go]?.focus();
          }}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
          style={{
            position: 'fixed',
            zIndex: 60,
            left: Math.min(ctx.x, window.innerWidth - 280),
            top: Math.min(ctx.y, window.innerHeight - 220),
            maxWidth: 320,
          }}
        >
          {(() => {
            const { v, d } = ctx;
            const close = () => setCtx(null);
            const l = driverLeaveOn(b, v, d);
            return (
              <>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    close();
                    setSchErr(null);
                    setSch({ kind: 'LEAVE', v, d });
                  }}
                >
                  <Icon n="coffee" s={16} />
                  {v.driver ? t('plan.ctx.leaveOf', { n: v.driver.name }) : t('plan.ctx.leave')}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    close();
                    setSchErr(null);
                    setSch({ kind: 'NOTE', v, d });
                  }}
                >
                  <Icon n="sticky-note" s={16} />
                  {t('plan.ctx.note')}
                </button>
                {l && l !== 'STATUS' && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      close();
                      setUnschErr(null);
                      setUnsch(l);
                    }}
                  >
                    <Icon n="calendar-x" s={16} />
                    {t('plan.ctx.cancelLeave', { n: l.driver?.name ?? '' })}
                  </button>
                )}
                {notesOn(b, v, d).map((n) => (
                  <button
                    key={n.id}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      close();
                      setUnschErr(null);
                      setUnsch(n);
                    }}
                    style={{ minWidth: 0 }}
                  >
                    <Icon n="x" s={16} />
                    <span style={ELL}>{t('plan.ctx.cancelNote', { n: n.note })}</span>
                  </button>
                ))}
              </>
            );
          })()}
        </div>
      )}
      {sch && (
        <ScheduleDialog
          key={`${sch.kind}:${sch.v.id}:${sch.d}`}
          kind={sch.kind}
          title={
            sch.kind === 'LEAVE'
              ? t('plan.sch.leaveTitle')
              : t('plan.sch.noteTitle', { p: plateText(sch.v) })
          }
          description={sch.kind === 'LEAVE' ? t('plan.sch.leaveDesc') : t('plan.sch.noteDesc')}
          initial={{
            driverId: sch.kind === 'LEAVE' ? (sch.v.driver?.id ?? '') : '',
            startsOn: sch.d,
            endsOn: sch.d,
            note: '',
          }}
          initialDriver={
            sch.kind === 'LEAVE' && sch.v.driver
              ? { id: sch.v.driver.id, label: sch.v.driver.name }
              : null
          }
          searchDrivers={searchLeaveDrivers}
          useLeaves={useLeavesOf}
          dayRange={dayRange}
          onCancelLeave={(e) => {
            setUnschErr(null);
            setUnsch(e);
          }}
          busy={addSch.isPending}
          error={
            schErr
              ? schErr instanceof ApiError &&
                schErr.problem.detail &&
                /[\u0E00-\u0E7F]/.test(schErr.problem.detail)
                ? schErr.problem.detail
                : Object.keys(fieldErrors(schErr, t)).length
                  ? null
                  : problemText(schErr, t)
              : null
          }
          // ช่องผิดเฉพาะ 422 — 409 วันลาทับ แสดงข้อความ server อย่างเดียว (QA L2)
          fieldErrors={
            schErr instanceof ApiError && schErr.problem.code === 'validation_failed'
              ? fieldErrors(schErr, t)
              : {}
          }
          onClose={() => setSch(null)}
          onOk={(x) => {
            const cur = sch;
            setSchErr(null);
            addSch.mutate(
              {
                kind: cur.kind,
                ...(cur.kind === 'LEAVE' ? { driverId: x.driverId } : { vehicleId: cur.v.id }),
                startsOn: x.startsOn,
                endsOn: x.endsOn,
                note: x.note,
              },
              {
                onSuccess: (e) => {
                  setSch(null);
                  setToast(
                    e.kind === 'LEAVE'
                      ? t('plan.sch.savedLeave', { n: e.driver?.name ?? '' })
                      : t('plan.sch.savedNote'),
                  );
                },
                onError: setSchErr,
              },
            );
          }}
        />
      )}
      <ReasonDialog
        open={unsch !== null}
        title={
          unsch?.kind === 'LEAVE'
            ? t('plan.sch.cancelLeaveTitle', { n: unsch.driver?.name ?? '' })
            : t('plan.sch.cancelNoteTitle')
        }
        description={unsch ? t('plan.sch.cancelDesc', { r: unsch.note, d: dayRange(unsch) }) : ''}
        label={t('plan.sch.cancelReason')}
        placeholder={t('plan.sch.cancelPh')}
        okLabel={t('plan.sch.cancelOk')}
        cancelLabel={t('plan.send.cancel')}
        closeLabel={t('drawer.close')}
        minLength={10}
        hint={(n, ok) => (ok ? t('ord.dlg.hintOk') : t('ord.dlg.hintMin', { n }))}
        busy={cancelSch.isPending}
        error={unschErr}
        onClose={() => setUnsch(null)}
        onOk={(reason) => {
          if (!unsch) return;
          cancelSch.mutate(
            { id: unsch.id, version: unsch.version, reason },
            {
              onSuccess: () => {
                setUnsch(null);
                setToast(t('plan.sch.cancelled'));
              },
              onError: (e) => setUnschErr(problemText(e, t)),
            },
          );
        }}
      />
      <Toast message={toast} onClose={() => setToast(null)} closeLabel={t('drawer.close')} />
    </>
  );
}
