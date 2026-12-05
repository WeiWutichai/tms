import type { ReactNode } from 'react';
import {
  I18nCoreProvider,
  storedLang,
  type Catalog,
  type Catalogs,
  type Lang,
  type T,
} from './core';
import { th, type MessageKey } from './th';

export { useI18n, type Lang, type T } from './core';

/**
 * PLAN §11 ข้อ 4: ไทย (ภาษาหลัก) อยู่ใน bundle เสมอ · EN/中文 เป็น chunk แยก โหลดเมื่อผู้ใช้เลือกภาษานั้น
 * (เดิม import ทั้ง 3 ภาษาใน AppRoot) — ชุดที่โหลดแล้วเก็บไว้ที่นี่ ใช้ซ้ำทุก provider
 */
const CATALOG: Partial<Catalogs> & Pick<Catalogs, 'th'> = { th };
const pending: Partial<Record<Lang, Promise<Catalog>>> = {};

export function loadCatalog(l: Lang): Promise<Catalog> {
  const have = CATALOG[l];
  if (have) return Promise.resolve(have);
  const p =
    pending[l] ??
    (l === 'en'
      ? import('./en').then((m) => m.en)
      : l === 'zh'
        ? import('./zh').then((m) => m.zh)
        : Promise.resolve(th));
  pending[l] = p.then(
    (c) => (CATALOG[l] = c),
    (e: unknown) => {
      delete pending[l]; // ลองใหม่ได้ครั้งหน้า
      throw e;
    },
  );
  return pending[l]!;
}

// ภาษาที่จำไว้ไม่ใช่ไทย → เริ่มโหลดทันทีที่โมดูลนี้ถูกประเมิน (ขนานกับการ render ครั้งแรก)
{
  const l = storedLang();
  if (l !== 'th') loadCatalog(l).catch(() => undefined);
}

/**
 * ST7-T07 ป้ายของค่า enum จาก API — API เพิ่มค่า enum ใหม่ได้โดยไม่ถือว่า breaking (docs/04 G1)
 * ค่าที่ UI ยังไม่รู้จัก (ไม่มี key `${prefix}${value}`) → แสดงค่าดิบ แทนชื่อ key หรือพัง
 */
export function enumLabel(t: T, prefix: string, value: unknown): string {
  const v = value === null || value === undefined ? '' : String(value);
  if (!v) return '—';
  const key = `${prefix}${v}`;
  const s = t(key as MessageKey);
  return s === key ? v : s;
}

/** i18n (ST0-T15): ทุกข้อความผ่าน key; ภาษาที่ไม่มีคำแปล → ไทย (D-11) — ชุดข้อความเต็มของแอป */
export function I18nProvider({ children, lang }: { children: ReactNode; lang?: Lang }) {
  return (
    <I18nCoreProvider lang={lang} catalogs={CATALOG} load={loadCatalog}>
      {children}
    </I18nCoreProvider>
  );
}

const TH_DAYS = ['อาทิตย์', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์'];
/** เดือนย่อภาษาไทย (index 0 = ม.ค.) — ใช้ประกอบชื่องวด/ชื่อไฟล์ */
export const TH_MONTHS = [
  'ม.ค.',
  'ก.พ.',
  'มี.ค.',
  'เม.ย.',
  'พ.ค.',
  'มิ.ย.',
  'ก.ค.',
  'ส.ค.',
  'ก.ย.',
  'ต.ค.',
  'พ.ย.',
  'ธ.ค.',
];

/** วันที่ตามต้นแบบ: "อังคารที่ 3 พ.ย. 2569" (ไทย) — ปี พ.ศ./ค.ศ. ตาม tenant (D-30) */
export function formatLongDate(d: Date, lang: Lang, yearStyle: 'BE' | 'CE' = 'BE'): string {
  const y = d.getFullYear() + (yearStyle === 'BE' ? 543 : 0);
  if (lang === 'th')
    return `${TH_DAYS[d.getDay()]}ที่ ${d.getDate()} ${TH_MONTHS[d.getMonth()]} ${y}`;
  const loc = lang === 'zh' ? 'zh-CN' : 'en-GB';
  return new Intl.DateTimeFormat(loc, {
    weekday: 'long',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(d);
}

const TH_DAYS_SHORT = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.'];

/** หัวคอลัมน์วันของกระดานวางแผน (ต้นแบบ vPlan cols): "อ. 3 พ.ย." — `day` = YYYY-MM-DD */
export function formatDayHead(day: string, lang: Lang): string {
  const d = new Date(`${day}T00:00:00`);
  if (lang === 'th')
    return `${TH_DAYS_SHORT[d.getDay()]} ${d.getDate()} ${TH_MONTHS[d.getMonth()]}`;
  return new Intl.DateTimeFormat(lang === 'zh' ? 'zh-CN' : 'en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(d);
}

/** วันที่สั้น: "3 พ.ย. 2569" */
export function formatDate(d: Date, lang: Lang, yearStyle: 'BE' | 'CE' = 'BE'): string {
  if (lang === 'th')
    return `${d.getDate()} ${TH_MONTHS[d.getMonth()]} ${d.getFullYear() + (yearStyle === 'BE' ? 543 : 0)}`;
  return new Intl.DateTimeFormat(lang === 'zh' ? 'zh-CN' : 'en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(d);
}

/** เดือนสั้น: "พ.ย. 2569" — `month` = YYYY-MM (ST9-T05 รายงานรายได้) */
export function formatMonth(month: string, lang: Lang, yearStyle: 'BE' | 'CE' = 'BE'): string {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7)) - 1;
  if (lang === 'th') return `${TH_MONTHS[m]} ${y + (yearStyle === 'BE' ? 543 : 0)}`;
  return new Intl.DateTimeFormat(lang === 'zh' ? 'zh-CN' : 'en-GB', {
    month: 'short',
    year: 'numeric',
  }).format(new Date(y, m, 1));
}

/** วันเวลาแบบ caption: "3 พ.ย. 2569 09:42" */
export function formatDateTime(iso: string, lang: Lang, yearStyle: 'BE' | 'CE' = 'BE'): string {
  const d = new Date(iso);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (lang === 'th')
    return `${d.getDate()} ${TH_MONTHS[d.getMonth()]} ${d.getFullYear() + (yearStyle === 'BE' ? 543 : 0)} ${hh}:${mm}`;
  return `${new Intl.DateTimeFormat(lang === 'zh' ? 'zh-CN' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).format(d)} ${hh}:${mm}`;
}

/** ตัวเลขเงิน "1,234.50" — รับ string ทศนิยมจาก API (ไม่แปลงเป็น float) */
export function formatMoney(amount: string): string {
  const [w, f = '00'] = amount.replace('-', '').split('.');
  const grouped = (w ?? '0').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${amount.startsWith('-') ? '-' : ''}${grouped}.${f.padEnd(2, '0').slice(0, 2)}`;
}
