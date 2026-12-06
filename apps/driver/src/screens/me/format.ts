import type { DriverNotification } from '../../api/me';
import type { DriverToday } from '../../api/types';
import type { MessageKey, T } from '../../i18n';
import type { QueueRow } from '../../offline/queueView';
import { num } from '../jobs/format';

/** วันที่ตามเวลาเครื่อง YYYY-MM-DD */
export function localDay(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** HH:MM ตามเวลาเครื่อง */
export function hhmm(at: number | string): string {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** "28 พ.ย. 2569" (พ.ศ.) จาก YYYY-MM-DD · `year: false` = "28 พ.ย." */
export function thaiDate(t: T, day: string, year = true): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const mon = t('months.short').split(',')[m - 1] ?? String(m);
  return year ? `${d} ${mon} ${y + 543}` : `${d} ${mon}`;
}

const addDay = (day: string, n: number) => {
  const d = new Date(`${day}T12:00:00`);
  d.setDate(d.getDate() + n);
  return localDay(d.getTime());
};

/** จำนวนวันจากวันนี้ถึง `day` (ติดลบ = เลยแล้ว) */
export function daysUntil(day: string, now: number): number {
  const a = new Date(`${localDay(now)}T12:00:00`).getTime();
  const b = new Date(`${day}T12:00:00`).getTime();
  return Math.round((b - a) / 86_400_000);
}

/** เวลานัด: "วันนี้ 14:00 น." / "พรุ่งนี้ 14:00 น." / "3 ธ.ค. 14:00 น." */
export function when(t: T, iso: string, now: number): string {
  const day = localDay(Date.parse(iso));
  const time = hhmm(iso);
  if (day === localDay(now)) return t('when.today', { time });
  if (day === addDay(localDay(now), 1)) return t('when.tomorrow', { time });
  return t('when.date', { date: thaiDate(t, day, false), time });
}

/** เวลาของข้อความ (ต้นแบบ: "10:05" / "เมื่อวาน 18:20") */
export function notifAt(t: T, iso: string, now: number): string {
  const day = localDay(Date.parse(iso));
  const time = hhmm(iso);
  if (day === localDay(now)) return time;
  if (day === addDay(localDay(now), -1)) return t('when.yesterday', { time });
  return `${thaiDate(t, day, false)} ${time}`;
}

/** หัวข้อ + รายละเอียดของข้อความ (render จาก kind + vars — server ไม่ส่งข้อความสำเร็จรูป) */
export function notifText(
  t: T,
  n: DriverNotification,
  now: number,
): { title: string; desc: string } {
  const v = n.vars;
  const no = v.tripNo ?? '';
  switch (n.kind) {
    case 'NEW_JOB': {
      const route = v.from && v.to ? t('notif.route2', { from: v.from, to: v.to }) : (v.from ?? '');
      return {
        title: t('notif.newJob', { no }),
        desc: [route, v.at ? when(t, v.at, now) : ''].filter(Boolean).join(' '),
      };
    }
    case 'TRIP_CHANGED':
      return v.change === 'time' && v.at
        ? {
            title: t('notif.time', { no }),
            desc: t('notif.timeDesc', { stop: v.stop ?? '', when: when(t, v.at, now) }).trim(),
          }
        : { title: t('notif.changed', { no }), desc: t('notif.changedDesc') };
    case 'TRIP_CANCELLED':
      return v.removed
        ? { title: t('notif.removed', { no }), desc: t('notif.removedDesc') }
        : { title: t('notif.cancel', { no }), desc: t('notif.cancelDesc') };
    case 'MESSAGE':
      return { title: t('notif.msg', { text: n.body ?? '' }), desc: no };
    case 'EXPENSE_RESULT':
      return v.decision === 'returned'
        ? { title: t('notif.expBack', { no: v.no ?? '' }), desc: v.reason ?? '' }
        : { title: t('notif.expOk', { no: v.no ?? '' }), desc: v.reason ?? '' };
    case 'DOC_EXPIRING': {
      const day = v.expiresOn ?? '';
      const d = day ? daysUntil(day, now) : 0;
      if (d < 0)
        return {
          title: t('notif.licGone'),
          desc: t('notif.licGoneDesc', { date: thaiDate(t, day) }),
        };
      return {
        title: d === 0 ? t('notif.licToday') : t('notif.lic', { n: d }),
        desc: t('notif.licDesc', { date: thaiDate(t, day) }),
      };
    }
    default:
      return { title: n.body ?? '', desc: no };
  }
}

const KIND_KEYS = new Set(['issue', 'expense', 'dvirReport', 'dvirOverride', 'tripResponse']);

/** ชื่อแถวในคิว (ต้นแบบ "ยืนยันส่ง DO-2611-00060 · โรงงานสยามพลาสติก ชลบุรี" / "รูปหลักฐาน 3 รูป" / "เวลาถึงจุด 09:12 น.") */
export function queueLabel(t: T, r: QueueRow, data: DriverToday | null): string {
  if (r.kind === 'files' && r.files) {
    const f = r.files;
    return f.uploaded > 0 && f.uploaded < f.total
      ? t('queue.filesPart', { done: f.uploaded, n: f.total })
      : t('queue.files', { n: f.total });
  }
  if (r.kind === 'odometerReading') return t('queue.odo', { km: num(r.readingKm ?? 0) });
  const e = r.event;
  if (r.kind !== 'event' || !e) {
    // ชนิดอื่นใน outbox (M6 แจ้งปัญหา / M15 ค่าใช้จ่าย / M7 ตรวจรถ / M11 ตอบรับงาน) — ชื่อทั่วไป ไม่รู้จัก = "รายการบันทึก"
    const k = `queue.kind.${r.kind}` as MessageKey;
    return t(KIND_KEYS.has(r.kind) ? k : 'queue.kind.other');
  }
  const trip = data?.trips.find((x) => x.id === r.tripId) ?? null;
  const stop = trip?.stops.find((s) => s.id === r.tripStopId) ?? null;
  const no = stop?.deliveryOrders.find((d) => d.doNo)?.doNo ?? trip?.tripNo ?? '';
  const marker = e.payload?.marker ?? null;
  let label: string;
  switch (e.type) {
    case 'ARRIVE':
      label = t('queue.ev.arrive', { time: hhmm(r.occurredMs) });
      break;
    case 'DEPART':
      label = t(marker === 'WORK_START' ? 'queue.ev.start' : 'queue.ev.depart', { no });
      break;
    case 'LOADED':
      label = t('queue.ev.loaded', { no });
      break;
    case 'COMPLETE':
      label =
        marker === 'WORK_FINISH'
          ? t('queue.ev.finish', { no })
          : e.outcome === 'DELIVERED'
            ? t('queue.ev.delivered', { no })
            : e.outcome === 'PARTIAL'
              ? t('queue.ev.partial', { no })
              : t('queue.ev.complete', { no });
      break;
    case 'FAIL':
      label = t('queue.ev.failed', { no });
      break;
    case 'DELAY':
      label = t('queue.ev.delay', { no });
      break;
    default:
      label = t('queue.ev.note', { no });
  }
  label = label.trim();
  return stop ? `${label} · ${stop.site.name}` : label;
}
