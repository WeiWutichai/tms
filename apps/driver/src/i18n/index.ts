import { useSyncExternalStore } from 'react';
import { en } from './en';
import { PROBLEM_EN, PROBLEM_TH, PROBLEM_ZH, type ProblemKey } from './problem.gen';
import { th, type MessageKey as AppKey } from './th';
import { zh } from './zh';

/**
 * i18n ของแอปคนขับ (P2D-ST1-T03) — กลไกเดียวกับ apps/web/src/i18n/core.tsx:
 * ไทยเป็นภาษาหลัก (ทุก key ต้องมี) · EN/中文 ไม่บังคับครบ ไม่มีคำแปล → ไทย (D-11, DR-07)
 * เปลี่ยนภาษาได้ทันทีไม่ต้องเปิดแอปใหม่: ภาษาปัจจุบันอยู่ใน store เดียว — component ที่เรียก useT() render ใหม่เมื่อเปลี่ยน
 */
export type Lang = 'th' | 'en' | 'zh';
export const LANGS: readonly Lang[] = ['th', 'en', 'zh'];
export type MessageKey = AppKey | ProblemKey;
export type { ProblemKey };
export type Params = Record<string, string | number>;
export type T = (key: MessageKey, params?: Params) => string;

const CATALOGS: Record<Lang, Partial<Record<MessageKey, string>>> = {
  th: { ...PROBLEM_TH, ...th },
  en: { ...PROBLEM_EN, ...en },
  zh: { ...PROBLEM_ZH, ...zh },
};

let current: Lang = 'th';
const listeners = new Set<() => void>();

export function getLang(): Lang {
  return current;
}

/** เปลี่ยนภาษาทั้งแอป (ไม่ต้อง restart) — ยังไม่จำข้ามการเปิดแอป (จอ M9 ของฉัน + ที่เก็บในเครื่อง เป็นงานถัดไป) */
export function setLang(l: Lang): void {
  if (l === current) return;
  current = l;
  listeners.forEach((f) => f());
}

function subscribe(f: () => void): () => void {
  listeners.add(f);
  return () => {
    listeners.delete(f);
  };
}

function translate(lang: Lang, key: MessageKey, params?: Params): string {
  const s = CATALOGS[lang][key] ?? CATALOGS.th[key] ?? key;
  if (!params) return s;
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m));
}

/** ข้อความตาม key ในภาษาปัจจุบัน — ใช้นอก React (ใน component ใช้ useT() เพื่อให้ render ใหม่ตอนเปลี่ยนภาษา) */
export function t(key: MessageKey, params?: Params): string {
  return translate(current, key, params);
}

/** ข้อความ error ของ API ตาม code ของ problem+json (key เดียวกับเว็บ `problem.<code>`) — ไม่รู้จัก code = null */
export function problemKey(code: string): ProblemKey | null {
  const k = `problem.${code}`;
  return k in PROBLEM_TH ? (k as ProblemKey) : null;
}

/** hook หลักของ component: { t, lang, setLang } — render ใหม่เมื่อเปลี่ยนภาษา */
export function useT(): { t: T; lang: Lang; setLang: (l: Lang) => void } {
  const lang = useSyncExternalStore(subscribe, getLang, getLang);
  return { t: (key, params) => translate(lang, key, params), lang, setLang };
}

/** ให้ test อ่าน catalog ที่รวมแล้ว */
export const __catalogs = CATALOGS;
