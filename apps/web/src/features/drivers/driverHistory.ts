import type { Schemas } from '@tms/contracts';
import { th, type MessageKey } from '../../i18n/th';

type T = (k: MessageKey, v?: Record<string, string | number>) => string;
interface Discarded {
  kind?: string;
  plate?: string | null;
  inspectedAt?: string | null;
  odometerKm?: number | null;
  overrideReason?: string | null;
  items?: {
    label: string;
    critical: boolean;
    status: string;
    note: string | null;
    photos: number;
  }[];
}

/** แท็บกิจกรรมของคนขับ: เหตุการณ์จากแอปคนขับ (ใบตรวจรถที่ไม่ส่งแสดงผลตรวจครบทุกข้อ) */
export function describeDriverEvent(
  t: T,
  dt: (iso: string) => string,
  r: Pick<Schemas['AuditEntryDto'], 'action' | 'after'>,
) {
  if (r.action === 'driver.privacy_acknowledged')
    return { title: t('drv.hist.ack'), tone: 'ok' as const, icon: 'check' };
  if (r.action === 'driver.events_synced')
    return { title: t('drv.hist.synced'), tone: 'info' as const, icon: 'refresh-cw' };
  if (r.action === 'driver.expense_discarded') {
    // รายการค่าใช้จ่ายที่ระบบไม่รับและคนขับยืนยันไม่ส่ง (UAT 13 ธ.ค. 2569) — ไม่มีรายการในน้ำมัน/ค่าใช้จ่าย
    const e = (r.after ?? {}) as { entryType?: string | null; amount?: string | null };
    const typeKey = `fuel.type.${e.entryType ?? ''}`;
    return {
      title: t('drv.hist.expenseDiscarded'),
      tone: 'warn' as const,
      icon: 'triangle-alert',
      badge: t('drv.hist.notRecorded'),
      lines: e.amount
        ? [
            t('drv.hist.expenseLine', {
              type: typeKey in th ? t(typeKey as MessageKey) : (e.entryType ?? '—'),
              amt: e.amount,
            }),
          ]
        : [],
    };
  }
  if (r.action !== 'driver.dvir_discarded') return undefined;
  const a = (r.after ?? {}) as Discarded;
  if (a.kind === 'dvirOverride')
    return {
      title: t('drv.hist.overrideDiscarded'),
      tone: 'warn' as const,
      icon: 'triangle-alert',
      badge: t('drv.hist.notRecorded'),
      lines: a.overrideReason ? [t('drv.hist.overrideReason', { r: a.overrideReason })] : [],
    };
  const items = a.items ?? [];
  const name = (i: (typeof items)[number]) =>
    `${i.label}${i.critical ? ` (${t('drv.hist.critical')})` : ''}`;
  const of = (s: string) => items.filter((i) => i.status === s);
  const lines = [
    a.inspectedAt
      ? t('drv.hist.inspected', {
          d: dt(a.inspectedAt),
          km: a.odometerKm?.toLocaleString('en-US') ?? '—',
        })
      : '',
    ...of('FAIL').map(
      (i) =>
        t('drv.hist.fail', { i: name(i), n: i.note ?? '—' }) +
        (i.photos ? ` · ${t('dvr.nPhoto', { n: i.photos })}` : ''),
    ),
    of('NA').length ? t('drv.hist.na', { l: of('NA').map(name).join(', ') }) : '',
    of('PASS').length ? t('drv.hist.pass', { l: of('PASS').map(name).join(', ') }) : '',
    items.some((i) => i.photos) ? t('drv.hist.photos') : '',
  ].filter(Boolean);
  return {
    title: t('drv.hist.dvirDiscarded', { p: a.plate ?? '—' }),
    tone: (of('FAIL').length ? 'err' : 'warn') as 'err' | 'warn',
    icon: 'triangle-alert',
    badge: t('drv.hist.notRecorded'),
    lines,
  };
}
