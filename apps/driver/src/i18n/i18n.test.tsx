/// <reference types="node" />
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useState } from 'react';
import { Pressable, Text } from 'react-native';
import { __catalogs, getLang, problemKey, setLang, t, useT } from '.';
import { en } from './en';
import { PROBLEM_TH } from './problem.gen';
import { th } from './th';
import { zh } from './zh';

const params = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

afterEach(() => act(() => setLang('th')));

describe('catalog ไทย (P2D-ST1-T03)', () => {
  it('ครบ 100%: ทุก key มีข้อความไทยที่ไม่ว่าง', () => {
    for (const [k, v] of Object.entries(th))
      expect([k, typeof v === 'string' && v.trim().length > 0]).toEqual([k, true]);
    for (const [k, v] of Object.entries(PROBLEM_TH))
      expect([k, v.trim().length > 0]).toEqual([k, true]);
  });

  it('EN/中文 มีเฉพาะ key ที่มีในไทย และ placeholder {x} ตรงกัน', () => {
    for (const cat of [en, zh])
      for (const [k, v] of Object.entries(cat)) {
        expect(k in th).toBe(true);
        expect([k, params(v!)]).toEqual([k, params(th[k as keyof typeof th])]);
      }
  });

  it('problem.* ใช้ key และข้อความไทยเดียวกับเว็บ (apps/web/src/i18n/th.ts)', () => {
    const web = readFileSync(join(__dirname, '../../../web/src/i18n/th.ts'), 'utf8');
    const webKeys = [...web.matchAll(/^\s+'(problem\.[^']+)':/gm)].map((m) => m[1]);
    expect(Object.keys(PROBLEM_TH).sort()).toEqual([...new Set(webKeys)].sort());
    expect(PROBLEM_TH['problem.invalid_otp']).toBe('รหัสยืนยันไม่ถูกต้องหรือหมดอายุ');
    expect(problemKey('invalid_otp')).toBe('problem.invalid_otp');
    expect(problemKey('no_such_code')).toBeNull();
    expect(t('problem.invalid_otp')).toBe('รหัสยืนยันไม่ถูกต้องหรือหมดอายุ');
  });

  it('ข้อความแอปไม่ทับ key problem.* ของเว็บ', () => {
    for (const k of Object.keys(th)) expect(k.startsWith('problem.')).toBe(false);
  });
});

describe('ภาษา EN/中文 แบบ fallback (DR-07, D-11)', () => {
  it('ไม่มีคำแปล → ไทย · มีคำแปล → ภาษาที่เลือก · แทนค่า {n}', () => {
    setLang('en');
    expect(getLang()).toBe('en');
    expect(t('tab.home')).toBe(en['tab.home']);
    expect(en['login.phoneIncomplete']).toBeDefined();
    expect(t('app.brand')).toBe(th['app.brand']); // ไม่มีคำแปล → ไทย
    expect(t('badge.expiresIn', { n: 25 })).toBe('Expires in 25 days');
    setLang('zh');
    expect(t('badge.expiresIn', { n: 25 })).toBe('25 天后到期');
    setLang('th');
    expect(t('badge.expiresIn', { n: 25 })).toBe('หมดใน 25 วัน');
    expect(Object.keys(__catalogs.th).length).toBe(
      Object.keys(th).length + Object.keys(PROBLEM_TH).length,
    );
  });

  it('เปลี่ยนภาษาได้ทันทีโดยไม่ restart — component render ใหม่และ state เดิมยังอยู่', async () => {
    function Probe() {
      const { t: tt, setLang: sl } = useT();
      const [n, setN] = useState(0);
      return (
        <>
          <Text testID="label">{tt('tab.home')}</Text>
          <Text testID="count">{n}</Text>
          <Pressable testID="inc" onPress={() => setN(n + 1)} />
          <Pressable testID="en" onPress={() => sl('en')} />
        </>
      );
    }
    await render(<Probe />);
    expect(screen.getByTestId('label')).toHaveTextContent('งาน');
    await fireEvent.press(screen.getByTestId('inc'));
    await fireEvent.press(screen.getByTestId('en'));
    expect(screen.getByTestId('label')).toHaveTextContent('Jobs');
    expect(screen.getByTestId('count')).toHaveTextContent('1');
    await act(() => setLang('zh'));
    expect(screen.getByTestId('label')).toHaveTextContent(zh['tab.home']!);
  });
});
