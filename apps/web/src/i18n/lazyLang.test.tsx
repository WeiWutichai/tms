import { act, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { I18nCoreProvider, useI18n, type Catalog, type Lang } from './core';
import { en } from './en';
import { I18nProvider, loadCatalog } from './index';
import { th, type MessageKey } from './th';

/** PLAN §11 ข้อ 4: EN/中文 โหลดเมื่อเลือกภาษา — ระหว่างโหลดแสดงภาษาเดิม ไม่เห็นชื่อ key */
const K: MessageKey = 'nav.ops.plan';

let api: ReturnType<typeof useI18n> | null = null;
function Probe() {
  api = useI18n();
  return (
    <span data-testid="v" data-lang={api.lang}>
      {api.t(K)}
    </span>
  );
}
const text = () => screen.getByTestId('v').textContent;
const shown = () => screen.getByTestId('v').getAttribute('data-lang');

/** loader ที่ควบคุมจังหวะเองได้ */
function deferredLoader() {
  const waits = new Map<Lang, { resolve: (c: Catalog) => void; reject: (e: unknown) => void }>();
  const calls: Lang[] = [];
  const load = (l: Lang) =>
    new Promise<Catalog>((resolve, reject) => {
      calls.push(l);
      waits.set(l, { resolve, reject });
    });
  return { load, waits, calls };
}

describe('สลับภาษา — โหลดชุดข้อความตามต้องการ', () => {
  beforeEach(() => localStorage.clear());

  it('กด EN → ระหว่างโหลดยังเป็นไทย แล้วเป็น EN เมื่อโหลดเสร็จ · บันทึกลง localStorage ทันที', async () => {
    const d = deferredLoader();
    render(
      <I18nCoreProvider catalogs={{ th }} load={d.load}>
        <Probe />
      </I18nCoreProvider>,
    );
    expect(text()).toBe(th[K]);
    act(() => api!.setLang('en'));
    expect(d.calls).toEqual(['en']);
    expect(text()).toBe(th[K]); // ไม่เห็นชื่อ key ระหว่างโหลด
    expect(shown()).toBe('th');
    expect(localStorage.getItem('tms.lang')).toBe('en');
    await act(async () => d.waits.get('en')!.resolve({ [K]: 'Planning board' }));
    expect(text()).toBe('Planning board');
    expect(shown()).toBe('en');
    expect(document.documentElement.lang).toBe('en');
    // กลับไทย → ทันที ไม่ต้องโหลด
    act(() => api!.setLang('th'));
    expect(text()).toBe(th[K]);
    // EN อีกครั้ง → ใช้ชุดที่โหลดแล้ว ไม่โหลดซ้ำ
    act(() => api!.setLang('en'));
    expect(text()).toBe('Planning board');
    expect(d.calls).toEqual(['en']);
  });

  it('กด EN แล้ว 中文 เร็ว ๆ — EN โหลดเสร็จทีหลังต้องไม่ทับ 中文', async () => {
    const d = deferredLoader();
    render(
      <I18nCoreProvider catalogs={{ th }} load={d.load}>
        <Probe />
      </I18nCoreProvider>,
    );
    act(() => api!.setLang('en'));
    act(() => api!.setLang('zh'));
    await act(async () => d.waits.get('zh')!.resolve({ [K]: '计划看板' }));
    expect(text()).toBe('计划看板');
    await act(async () => d.waits.get('en')!.resolve({ [K]: 'Planning board' }));
    expect(text()).toBe('计划看板');
    expect(shown()).toBe('zh');
  });

  it('โหลดไม่สำเร็จ → คงภาษาเดิม', async () => {
    const d = deferredLoader();
    render(
      <I18nCoreProvider catalogs={{ th }} load={d.load}>
        <Probe />
      </I18nCoreProvider>,
    );
    act(() => api!.setLang('zh'));
    await act(async () => d.waits.get('zh')!.reject(new Error('offline')));
    expect(text()).toBe(th[K]);
    expect(shown()).toBe('th');
  });

  it('เปิดหน้าโดยจำ EN ไว้ → แสดงไทยก่อน แล้วโหลด EN เอง', async () => {
    localStorage.setItem('tms.lang', 'en');
    const d = deferredLoader();
    render(
      <I18nCoreProvider catalogs={{ th }} load={d.load}>
        <Probe />
      </I18nCoreProvider>,
    );
    expect(text()).toBe(th[K]);
    expect(d.calls).toEqual(['en']);
    await act(async () => d.waits.get('en')!.resolve({ [K]: 'Planning board' }));
    expect(text()).toBe('Planning board');
  });

  it('I18nProvider ของแอป: EN มาจาก chunk ./en (dynamic import) และใช้ซ้ำ', async () => {
    const c = await loadCatalog('en');
    expect(c).toBe(en);
    expect(await loadCatalog('en')).toBe(c);
    render(
      <I18nProvider>
        <Probe />
      </I18nProvider>,
    );
    expect(text()).toBe(th[K]);
    // EN โหลดแล้ว → สลับทันที
    act(() => api!.setLang('en'));
    expect(text()).toBe(en[K]);
    act(() => api!.setLang('zh'));
    await waitFor(() => expect(shown()).toBe('zh'));
    expect(text()).not.toBe(K);
  });
});
