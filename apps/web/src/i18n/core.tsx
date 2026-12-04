import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { MessageKey } from './th';

/**
 * แกนของ i18n (context + provider + hook) ที่ไม่ import ชุดข้อความ — ผู้ใช้ส่ง `catalogs` เอง
 * แอปใช้ `I18nProvider` ใน ./index (ชุดข้อความเต็ม) · landing (P1-ST2-T01) ใช้ชุดย่อย ./landing.gen
 * เพื่อไม่ต้องโหลดข้อความทั้งแอปในหน้าแรก (Lighthouse มือถือ ≥ 80)
 */
export type Lang = 'th' | 'en' | 'zh';
export type Catalog = Partial<Record<MessageKey, string>>;
export type Catalogs = Record<Lang, Catalog>;
const STORAGE_KEY = 'tms.lang';

/** ภาษาที่ผู้ใช้เลือกไว้ (localStorage) — ไม่มี/อ่านไม่ได้ → ไทย */
export function storedLang(): Lang {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v === 'th' || v === 'en' || v === 'zh') return v;
  } catch {
    /* private mode */
  }
  return 'th';
}

export type T = (key: MessageKey, params?: Record<string, string | number>) => string;

const Ctx = createContext<{ lang: Lang; setLang: (l: Lang) => void; t: T } | null>(null);

/**
 * i18n (ST0-T15): ทุกข้อความผ่าน key; ภาษาที่ไม่มีคำแปล → ไทย (D-11)
 * PLAN §11 ข้อ 4: `catalogs` ต้องมีไทยเสมอ ภาษาอื่นส่ง `load` มาโหลดทีหลังได้ (dynamic import) —
 * ระหว่างโหลดยังแสดงภาษาเดิม (ครั้งแรก = ไทย) ไม่มีจังหวะที่เห็นชื่อ key · `lang` ใน context = ภาษาที่แสดงจริง
 * โหลดไม่สำเร็จ → คงภาษาเดิม (ค่าที่เลือกยังจำไว้ ลองใหม่ตอนเปิดหน้าครั้งหน้า)
 */
export function I18nCoreProvider({
  children,
  lang: forced,
  catalogs,
  load,
}: {
  children: ReactNode;
  lang?: Lang;
  catalogs: Partial<Catalogs> & Pick<Catalogs, 'th'>;
  load?: (l: Lang) => Promise<Catalog>;
}) {
  const [want] = useState<Lang>(() => forced ?? storedLang());
  const [lang, setShown] = useState<Lang>(() => (catalogs[want] ? want : 'th'));
  // ชุดข้อความที่โหลดแล้ว (ไม่ต้อง re-render เอง — การเปลี่ยน `lang` ทำให้ t ใหม่)
  const loaded = useRef<Partial<Catalogs>>({ ...catalogs });
  // ภาษาที่ขอล่าสุด — กดสลับเร็ว ๆ (EN แล้ว 中文) ผลโหลดที่มาช้ากว่าต้องไม่ทับ
  const requested = useRef<Lang>(want);
  const show = useCallback(
    (l: Lang) => {
      requested.current = l;
      if (loaded.current[l] || !load) {
        setShown(l);
        return;
      }
      load(l).then(
        (c) => {
          loaded.current[l] = c;
          if (requested.current === l) setShown(l);
        },
        () => {
          /* โหลดไม่ได้ (เช่น offline) → คงภาษาที่แสดงอยู่ */
        },
      );
    },
    [load],
  );
  // ภาษาที่จำไว้ยังไม่ได้โหลด → โหลดตอนเปิดหน้า (ระหว่างนั้นแสดงไทย)
  useEffect(() => {
    if (want !== lang) show(want);
  }, []); // ครั้งเดียวตอน mount
  const setLang = useCallback(
    (l: Lang) => {
      try {
        localStorage.setItem(STORAGE_KEY, l);
      } catch {
        /* ignore */
      }
      show(l);
    },
    [show],
  );
  // ภาษาที่แสดง → `<html lang>` ตั้งแต่โหลดหน้าแรก (ไม่ใช่เฉพาะตอนกดสลับ)
  useEffect(() => {
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : lang;
  }, [lang]);
  const t = useCallback<T>(
    (key, params) => {
      let s = loaded.current[lang]?.[key] ?? loaded.current.th?.[key] ?? key;
      if (params)
        for (const [k, v] of Object.entries(params)) s = s.replaceAll(`{${k}}`, String(v));
      return s;
    },
    [lang],
  );
  const value = useMemo(() => ({ lang, setLang, t }), [lang, setLang, t]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useI18n() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useI18n outside I18nProvider');
  return v;
}
