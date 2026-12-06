import type {
  DriverPod,
  DriverStopReason,
  DriverTodayStop,
  PodField,
  PodFieldType,
  StopOutcome,
} from '../../api/types';
import type { LocalEvent } from '../../jobs/derive';
import type { Shot } from '../../media/pipeline';

/**
 * ข้อมูลและกฎของจองานหน้างาน (P2D-ST4 — M12/M14/M4/M13/M5/M16) แยกจาก UI เพื่อ test ได้
 * กฎ POD มาจาก `podRequirements` ของลูกค้าของ DO (ชุดสำเร็จ/ไม่สำเร็จ — docs/04 E2 POD checklist) · server ตรวจซ้ำตอนรับเสมอ
 */

/** บรรทัดสินค้าที่จุดนี้ (ทุก DO รวมกัน — POD แยกต่อ DO ตอนส่ง: DRV-160) */
export interface StopLine {
  doId: string;
  doNo: string | null;
  lineId: string;
  name: string;
  unit: string;
  plan: number;
}

export function stopLines(stop: DriverTodayStop): StopLine[] {
  return stop.deliveryOrders.flatMap((d) =>
    d.lines.map((l) => ({
      doId: d.id,
      doNo: d.doNo,
      lineId: l.id,
      name: l.description,
      unit: l.unit,
      plan: Number(l.qtyPlanned),
    })),
  );
}

/** จำนวนที่ขึ้นรถจริงจาก LOADED ในเครื่อง (ล่าสุดชนะ) — ค่าตั้งต้นของ POD (DRV-153) */
export function loadedQty(events: readonly LocalEvent[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const e of events)
    if (e.type === 'LOADED' && e.lines)
      for (const l of e.lines) m.set(l.doLineId, Number(l.qtyLoaded));
  return m;
}

/** ตัวเลขจำนวนแบบสตริงของ API (ทศนิยม ≤ 3 ตำแหน่ง — ห้าม float ในสัญญา) */
export const qtyStr = (n: number) => String(Math.round(n * 1000) / 1000);

// ---------- เวลา ----------
export function hhmm(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export const minutesBetween = (a: string, b: string | number) =>
  Math.max(0, Math.floor(((typeof b === 'number' ? b : Date.parse(b)) - Date.parse(a)) / 60_000));

/** เวลาของจุด (M14): ถึงจุด = ARRIVE ในเครื่อง หรือ arrivedAt ของ server · เริ่ม/เสร็จลงของ = NOTE + marker (DR-15) */
export function stopTimes(stop: DriverTodayStop, events: readonly LocalEvent[]) {
  const mine = events.filter((e) => e.tripStopId === stop.id);
  const first = (f: (e: LocalEvent) => boolean) => mine.find(f)?.occurredAt ?? null;
  return {
    arrived: first((e) => e.type === 'ARRIVE') ?? stop.arrivedAt,
    workStart: first((e) => e.type === 'NOTE' && e.marker === 'WORK_START'),
    workFinish: first((e) => e.type === 'NOTE' && e.marker === 'WORK_FINISH'),
  };
}

/** เวลารอลงของ (นาที) = เริ่มลงของ − ถึงจุด (ยังไม่เริ่ม = ถึงตอนนี้) — แสดงอย่างเดียว ค่ารอคิดที่ server ตามสูตร docs (DR-15) */
export function waitMinutes(t: ReturnType<typeof stopTimes>, now: number): number | null {
  if (!t.arrived) return null;
  return minutesBetween(t.arrived, t.workStart ?? now);
}

// ---------- POD checklist ----------
const LEVEL = { DISABLED: 0, ENABLED: 1, REQUIRED: 2 } as const;
type Level = keyof typeof LEVEL;

/** กฎรวมของทุก DO ที่จุดนี้ (ข้อที่เข้มสุดชนะ — ใช้หลักฐานชุดเดียวกับทุก DO: DRV-160) */
export interface PodRules {
  photo: { level: Level; min: number };
  signature: Level;
  note: Level;
  barcode: Level;
  pin: { level: Level; length: number };
  rating: { level: Level; max: number };
  checks: { key: string; label: string; level: Level }[];
  choices: { key: string; label: string; level: Level; options: string[] }[];
}

const SINGLE: PodFieldType[] = ['PHOTO', 'SIGNATURE', 'NOTE', 'BARCODE', 'PIN', 'RATING'];

export function podRules(sets: readonly (readonly PodField[] | null | undefined)[]): PodRules {
  const r: PodRules = {
    photo: { level: 'DISABLED', min: 0 },
    signature: 'DISABLED',
    note: 'DISABLED',
    barcode: 'DISABLED',
    pin: { level: 'DISABLED', length: 4 },
    rating: { level: 'DISABLED', max: 5 },
    checks: [],
    choices: [],
  };
  const up = (a: Level, b: Level): Level => (LEVEL[b] > LEVEL[a] ? b : a);
  for (const set of sets)
    for (const f of set ?? []) {
      if (f.level === 'DISABLED') continue;
      if (SINGLE.includes(f.type)) {
        if (f.type === 'PHOTO') {
          r.photo.level = up(r.photo.level, f.level);
          if (f.level === 'REQUIRED') r.photo.min = Math.max(r.photo.min, f.minCount ?? 1);
        } else if (f.type === 'SIGNATURE') r.signature = up(r.signature, f.level);
        else if (f.type === 'NOTE') r.note = up(r.note, f.level);
        else if (f.type === 'BARCODE') r.barcode = up(r.barcode, f.level);
        else if (f.type === 'PIN') {
          r.pin.level = up(r.pin.level, f.level);
          if (f.length) r.pin.length = f.length;
        } else if (f.type === 'RATING') {
          r.rating.level = up(r.rating.level, f.level);
          if (f.max) r.rating.max = f.max;
        }
      } else if (f.type === 'BOOLEAN') {
        const x = r.checks.find((c) => c.key === f.key);
        if (x) x.level = up(x.level, f.level);
        else r.checks.push({ key: f.key, label: f.label ?? f.key, level: f.level });
      } else if (f.type === 'SINGLE_CHOICE') {
        const x = r.choices.find((c) => c.key === f.key);
        if (x) x.level = up(x.level, f.level);
        else
          r.choices.push({
            key: f.key,
            label: f.label ?? f.key,
            level: f.level,
            options: f.options ?? [],
          });
      }
    }
  return r;
}

/** หลักฐานที่กรอกใน M4 (ส่งต่อให้ M13 โหมดบางส่วนได้ — serializable) */
export interface PodDraft {
  photos: Shot[];
  proof: 'sig' | 'paper';
  /** ลายเซ็นที่บันทึกเป็นไฟล์แล้ว (สร้างตอนกดยืนยัน) */
  sig: Shot | null;
  paper: Shot[];
  name: string;
  /** จำนวนส่งจริงต่อบรรทัด (lineId → จำนวน) */
  qty: Record<string, number>;
  weight: string;
  barcodes: string[];
  note: string;
  checks: Record<string, boolean>;
  choices: Record<string, string>;
  pin: string;
  rating: number | null;
}

export type PodNeed =
  | { k: 'photo'; n: number }
  | { k: 'sig' }
  | { k: 'paper' }
  | { k: 'name' }
  | { k: 'check'; label: string }
  | { k: 'choice'; label: string }
  | { k: 'note' }
  | { k: 'scan' }
  | { k: 'pin' }
  | { k: 'rating' };

/**
 * ความครบของ M4 ตามลำดับขั้นของต้นแบบ (รูป → หลักฐานผู้รับ → จำนวน → ข้อของลูกค้า)
 * บังคับตาม checklist ของลูกค้า (Disabled/Enabled/Required — docs/04 E2) ไม่ใช่ตามต้นแบบ (ต้นแบบบังคับรูป+ลายเซ็น+ชื่อเสมอ):
 * รูป = PHOTO REQUIRED (≥ minCount) · หลักฐานผู้รับ = SIGNATURE REQUIRED (ต้องเป็นลายเซ็น — รูปใบส่งของแทนไม่ได้ เพราะ server ตรวจ
 * signatureDocumentId) + ชื่อผู้รับ · วงขั้น "เสร็จ" = ครบตามที่บังคับ และมีข้อมูลแล้ว · `need` = สิ่งแรกที่ขาด (ข้อความปุ่มเทา)
 */
export function podProgress(d: Omit<PodDraft, 'sig'> & { hasSig: boolean }, r: PodRules) {
  const photoMin = r.photo.level === 'REQUIRED' ? Math.max(1, r.photo.min) : 0;
  const sigReq = r.signature === 'REQUIRED';
  const proofGiven = d.proof === 'sig' ? d.hasSig : d.paper.length > 0;
  const proofOk = sigReq ? d.proof === 'sig' && d.hasSig : true;
  const nameOk = !sigReq || !!d.name.trim();
  const s1 = d.photos.length >= Math.max(photoMin, 1);
  const s2 = proofOk && nameOk && proofGiven && !!d.name.trim();
  const extra: PodNeed[] = [];
  for (const c of r.checks)
    if (c.level === 'REQUIRED' && !d.checks[c.key]) extra.push({ k: 'check', label: c.label });
  for (const c of r.choices)
    if (c.level === 'REQUIRED' && !d.choices[c.key]) extra.push({ k: 'choice', label: c.label });
  if (r.note === 'REQUIRED' && !d.note.trim()) extra.push({ k: 'note' });
  if (d.pin.length > 0 ? d.pin.length !== r.pin.length : r.pin.level === 'REQUIRED')
    extra.push({ k: 'pin' });
  if (r.rating.level === 'REQUIRED' && !d.rating) extra.push({ k: 'rating' });
  if (r.barcode === 'REQUIRED' && d.barcodes.length === 0) extra.push({ k: 'scan' });
  const need: PodNeed | null =
    d.photos.length < photoMin
      ? { k: 'photo', n: photoMin }
      : !proofOk
        ? { k: 'sig' }
        : !nameOk
          ? { k: 'name' }
          : (extra[0] ?? null);
  const hasExtraStep =
    r.checks.length > 0 ||
    r.choices.length > 0 ||
    r.note !== 'DISABLED' ||
    r.pin.level !== 'DISABLED' ||
    r.rating.level !== 'DISABLED';
  const s4 = extra.filter((x) => x.k !== 'scan').length === 0;
  const steps = [s1, s2, true, ...(hasExtraStep ? [s4] : [])];
  return {
    s1,
    s2,
    s4,
    need,
    hasExtraStep,
    done: steps.filter(Boolean).length,
    total: steps.length,
  };
}

/** หลักฐานต่อ DO (ใช้รูป/ลายเซ็น/ชื่อร่วมกันทุก DO ที่จุดนี้ — DRV-160) */
export function buildPods(
  stop: DriverTodayStop,
  d: PodDraft,
  o: {
    /** จำนวนส่งจริง (lineId → จำนวน) — ไม่ส่ง = d.qty */
    qty?: Record<string, number>;
    /** เหตุผลปฏิเสธรับของบรรทัดที่ส่งไม่ครบ (หมวด REJECTED_BY_RECEIVER — D68-90) */
    rejectReasonId?: string | null;
    extraPhotos?: Shot[];
  } = {},
): DriverPod[] {
  const qty = o.qty ?? d.qty;
  const photos = [...d.photos, ...d.paper, ...(o.extraPhotos ?? [])].map((s) => s.clientDocumentId);
  return stop.deliveryOrders.map((x, i) => {
    const lines = x.lines.map((l) => {
      const q = qty[l.id] ?? Number(l.qtyPlanned);
      const short = q < Number(l.qtyPlanned);
      return {
        doLineId: l.id,
        qtyActual: qtyStr(q),
        ...(short && o.rejectReasonId ? { rejectReasonCodeId: o.rejectReasonId } : {}),
      };
    });
    return {
      deliveryOrderId: x.id,
      receiverName: d.name.trim() || null,
      signatureDocumentId: d.proof === 'sig' ? (d.sig?.clientDocumentId ?? null) : null,
      photoDocumentIds: photos,
      // น้ำหนักชั่งรวมของจุด → ใส่กับ DO แรก (กันนับซ้ำเมื่อมีหลาย DO)
      ...(i === 0 && /^\d+(\.\d+)?$/.test(d.weight.replace(/\.$/, '')) && d.weight.trim()
        ? { weighedKg: d.weight.replace(/\.$/, '') }
        : {}),
      ...(d.note.trim() ? { note: d.note.trim() } : {}),
      ...(Object.keys(d.checks).length ? { checks: d.checks } : {}),
      ...(Object.keys(d.choices).length ? { choices: d.choices } : {}),
      ...(d.barcodes.length ? { barcodes: d.barcodes } : {}),
      ...(d.pin ? { pin: d.pin } : {}),
      ...(d.rating ? { rating: d.rating } : {}),
      lines,
    };
  });
}

/** ไฟล์ทั้งหมดของหลักฐาน (เข้าคิวพร้อม event) */
export const podShots = (d: PodDraft, extra: Shot[] = []): Shot[] => [
  ...d.photos,
  ...d.paper,
  ...(d.proof === 'sig' && d.sig ? [d.sig] : []),
  ...extra,
];

// ---------- M13 ----------
export type After = 'res' | 'ret' | 'wait';

/**
 * ผลของการส่งไม่สำเร็จ: "นัดส่งใหม่ (ของยังอยู่บนรถ)" + เหตุผลหมวดส่งไม่สำเร็จ = `UNDELIVERED_RETAIN` (auto-reschedule ตามธงของเหตุผล
 * — D68-50 ใช้ service เดิม) · อื่น ๆ = `FAILED` (ฝ่ายจัดรถตัดสินต่อ — DRV-171) [DECISION — lead 6 ธ.ค. 2569, ย้อนได้]
 */
export function failOutcome(after: After, reason: DriverStopReason): StopOutcome {
  return after === 'res' && reason.category === 'DELIVERY_FAILED' ? 'UNDELIVERED_RETAIN' : 'FAILED';
}

/** เหตุผลที่เลือกได้ใน M13: ส่งไม่สำเร็จ = ทั้งสองหมวด (ส่งไม่สำเร็จก่อน) · บางส่วน = ปฏิเสธรับเท่านั้น (บรรทัดที่ขาด — D68-90) */
export function reasonsFor(
  mode: 'fail' | 'part',
  all: readonly DriverStopReason[],
): DriverStopReason[] {
  if (mode === 'part') return all.filter((r) => r.category === 'REJECTED_BY_RECEIVER');
  return [
    ...all.filter((r) => r.category === 'DELIVERY_FAILED'),
    ...all.filter((r) => r.category === 'REJECTED_BY_RECEIVER'),
  ];
}

/** วันนัดส่งใหม่ 3 ตัวเลือก (พรุ่งนี้ / +2 / +3 — ต้นแบบ DAYS) */
export function nextDays(now: Date): Date[] {
  return [1, 2, 3].map((k) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + k));
}

// ---------- M5 ----------
export interface DoneSummary {
  kind: 'ok' | 'part' | 'fail';
  /** HH:MM */
  at: string;
  place: string;
  receiver?: string;
  photos: number;
  items: number;
  qty: number;
  waitMin: number | null;
  reason?: string;
  after?: string;
}
