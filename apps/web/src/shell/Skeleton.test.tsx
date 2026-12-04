import { act, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { lazy, type ComponentType, type ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isAppPath } from '../bootMode';
import { I18nProvider } from '../i18n';
import { PageBoundary } from './PageBoundary';
import { ContentSkeleton, PlainSkeleton, ShellSkeleton } from './Skeleton';

/** PLAN §11 ข้อ 4 — เปิด URL ตรง/รีเฟรชต้องไม่มีช่วงจอว่าง */

// session ที่ควบคุมได้ — RequireAuth อ่านสถานะผ่าน sessionStore
const ses = vi.hoisted(() => {
  let status: 'unknown' | 'in' | 'out' = 'unknown';
  const ls = new Set<() => void>();
  return {
    set(s: 'unknown' | 'in' | 'out') {
      status = s;
      ls.forEach((l) => l());
    },
    store: {
      subscribe: (fn: () => void) => {
        ls.add(fn);
        return () => ls.delete(fn);
      },
      get: () => status,
    },
    getAccessToken: vi.fn(() => new Promise<string | null>(() => {})),
  };
});
vi.mock('../auth/session', async (orig) => ({
  ...(await orig<typeof import('../auth/session')>()),
  sessionStore: ses.store,
  getAccessToken: ses.getAccessToken,
}));
const { RequireAuth } = await import('../auth/RequireAuth');

const wrap = (ui: ReactNode, path = '/plan') =>
  render(
    <I18nProvider lang="th">
      <MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>
    </I18nProvider>,
  );

describe('RequireAuth ระหว่างตรวจ session', () => {
  beforeEach(() => ses.set('unknown'));

  it('แสดงโครง shell (sidebar + หัวหน้า + เนื้อหา) แทนจอว่าง แล้วแสดงหน้าเมื่อ session ผ่าน', () => {
    const { container } = wrap(
      <RequireAuth>
        <p>เนื้อหาหน้า</p>
      </RequireAuth>,
    );
    expect(container).not.toBeEmptyDOMElement();
    const sk = screen.getByTestId('shell-skeleton');
    expect(sk.querySelector('.tms-sk-side')).not.toBeNull();
    expect(sk.querySelector('.tms-sk-head')).not.toBeNull();
    expect(screen.getByRole('progressbar', { name: 'กำลังโหลด…' })).toHaveAttribute(
      'aria-busy',
      'true',
    );
    expect(screen.queryByText('เนื้อหาหน้า')).toBeNull();
    expect(ses.getAccessToken).toHaveBeenCalled();

    act(() => ses.set('in'));
    expect(screen.getByText('เนื้อหาหน้า')).toBeInTheDocument();
    expect(screen.queryByTestId('shell-skeleton')).toBeNull();
  });

  it('session ไม่ผ่าน → ไปหน้า login (ไม่ค้างที่โครงหน้า)', () => {
    wrap(
      <Routes>
        <Route path="/login" element={<p>หน้าเข้าสู่ระบบ</p>} />
        <Route
          path="*"
          element={
            <RequireAuth>
              <p>เนื้อหาหน้า</p>
            </RequireAuth>
          }
        />
      </Routes>,
    );
    act(() => ses.set('out'));
    expect(screen.getByText('หน้าเข้าสู่ระบบ')).toBeInTheDocument();
    expect(screen.queryByTestId('shell-skeleton')).toBeNull();
  });
});

describe('PageBoundary (หน้าแยก chunk)', () => {
  let restoreError: () => void;
  beforeEach(() => {
    // React log error ของ boundary ลง console — ไม่ใช่ความผิดพลาดของ test
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    restoreError = () => spy.mockRestore();
  });
  afterEach(() => restoreError());

  function deferred() {
    let resolve!: (m: { default: ComponentType }) => void;
    let reject!: (e: Error) => void;
    const p = new Promise<{ default: ComponentType }>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { p, resolve, reject };
  }

  it('ระหว่างโหลด chunk แสดงโครงเนื้อหา แล้วแทนด้วยหน้าจริง', async () => {
    const d = deferred();
    const Page = lazy(() => d.p);
    wrap(
      <PageBoundary fallback={<ContentSkeleton />}>
        <Page />
      </PageBoundary>,
    );
    expect(screen.getByTestId('page-skeleton')).toBeInTheDocument();
    await act(async () => d.resolve({ default: () => <h1>กระดานวางแผน</h1> }));
    expect(await screen.findByRole('heading', { name: 'กระดานวางแผน' })).toBeInTheDocument();
    expect(screen.queryByTestId('page-skeleton')).toBeNull();
  });

  it('โหลด chunk ไม่สำเร็จ (deploy ใหม่) → หน้าผิดพลาดพร้อมปุ่มโหลดใหม่ ไม่ใช่จอว่าง', async () => {
    const d = deferred();
    const Page = lazy(() => d.p);
    const { container } = wrap(
      <PageBoundary fallback={<PlainSkeleton />}>
        <Page />
      </PageBoundary>,
    );
    expect(screen.getByTestId('plain-skeleton')).toBeInTheDocument();
    await act(async () => d.reject(new TypeError('Failed to fetch dynamically imported module')));
    expect(await screen.findByRole('button', { name: 'โหลดหน้าใหม่' })).toBeInTheDocument();
    expect(container).not.toBeEmptyDOMElement();
  });
});

describe('โครงหน้าใน index.html (ก่อน JS)', () => {
  const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
  const doc = new DOMParser().parseFromString(html, 'text/html');

  it('#root มีโครงหน้าอยู่แล้วตั้งแต่ HTML (ทั้งแบบกลางและแบบ shell) และลิงก์ boot.css', () => {
    const root = doc.getElementById('root')!;
    expect(root.querySelector('.tms-boot__neutral svg')).not.toBeNull();
    const app = root.querySelector('.tms-boot__app')!;
    expect(app.querySelector('.tms-sk-side')).not.toBeNull();
    expect(app.querySelector('.tms-sk-head')).not.toBeNull();
    expect(app.querySelector('.tms-sk-card')).not.toBeNull();
    expect(doc.querySelector('link[rel="stylesheet"][href="/src/boot.css"]')).not.toBeNull();
  });

  it('ไม่มี inline script (CSP script-src self) และไม่มีข้อความ (ภาษาเป็นกลาง)', () => {
    for (const s of doc.querySelectorAll('script')) expect(s.getAttribute('src')).toBeTruthy();
    expect(doc.getElementById('root')!.textContent!.trim()).toBe('');
  });

  it('โครงหน้า React ใช้ class ชุดเดียวกับ index.html', () => {
    const { container } = wrap(<ShellSkeleton />);
    for (const c of ['tms-sk-side', 'tms-sk-head', 'tms-sk-main', 'tms-sk-card', 'tms-sk-bar'])
      expect(container.querySelector(`.${c}`)).not.toBeNull();
  });
});

describe('isAppPath — แบบของโครงหน้าก่อน JS', () => {
  it.each([
    '/',
    '/plan',
    '/trips',
    '/so',
    '/bill',
    '/settings',
    '/master/customers',
    '/fleet/vehicles/abc',
  ])('%s = หน้าในแอป (โครง shell)', (p) => expect(isAppPath(p)).toBe(true));
  it.each([
    '/home',
    '/pricing',
    '/signup',
    '/login',
    '/forgot',
    '/reset-password',
    '/invite',
    '/impersonate',
    '/t/abc',
    '/link/pod/abc',
    '/console',
    '/console/tenants',
  ])('%s = ไม่ใช่แอป (ไอคอน loader)', (p) => expect(isAppPath(p)).toBe(false));
  it('ชื่อที่ขึ้นต้นเหมือนกันแต่เป็นหน้าในแอป ไม่ถูกจับผิด', () => {
    expect(isAppPath('/trips')).toBe(true);
    expect(isAppPath('/loginx')).toBe(true);
  });
});
