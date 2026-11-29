import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { queryClient } from '../api';
import { I18nProvider } from '../i18n';

/** P1-ST4-T01 ตารางลูกค้ารับตัวกรองจากหน้าภาพรวม: ?status= (แท็บอยู่ใน URL) + ?trialEnds= (ส่งไป API ให้ตรงกับ KPI) */
const queries: Record<string, unknown>[] = [];
const ok = (data: unknown) =>
  Promise.resolve({ data, response: new Response(null, { status: 200 }) });
const row = (id: string, status: string) => ({
  id,
  name: `บริษัท ${id}`,
  status,
  planCode: 'std',
  vehicleQuota: 10,
  createdAt: '2026-10-01T00:00:00.000Z',
});

vi.mock('./session', async (orig) => {
  const real = await orig<typeof import('./session')>();
  const GET = (path: string, opts?: { params?: { query?: Record<string, unknown> } }) => {
    if (path === '/v1/platform/tenants') {
      const q = opts?.params?.query ?? {};
      queries.push(q);
      return ok(
        q.trialEnds
          ? [row('ten_t1', 'trialing')]
          : [row('ten_t1', 'trialing'), row('ten_t2', 'trialing'), row('ten_a1', 'active')],
      );
    }
    return ok({});
  };
  return {
    ...real,
    consoleApi: { GET },
    useStaff: () => ({ data: { id: 'x', role: 'SUPPORT', name: 'ทีม', email: 's@i.th' } }),
    useSignupQueue: () => ({ data: { policy: 'auto_when_verified', data: [] } }),
  };
});

const { TenantsPage } = await import('./Tenants');
const { ConsoleShell } = await import('./ConsoleShell');

function Where() {
  const l = useLocation();
  return <div data-testid="where">{l.search}</div>;
}

function mount(url: string, shell = false) {
  queryClient.clear();
  queries.length = 0;
  return render(
    <QueryClientProvider client={queryClient}>
      <I18nProvider lang="th">
        <MemoryRouter initialEntries={[url]}>
          <Routes>
            <Route
              path="/console/tenants"
              element={
                shell ? (
                  <ConsoleShell>
                    <TenantsPage />
                    <Where />
                  </ConsoleShell>
                ) : (
                  <>
                    <TenantsPage />
                    <Where />
                  </>
                )
              }
            />
          </Routes>
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

describe('ตารางลูกค้า: ตัวกรองจากภาพรวม', () => {
  it('?status=trialing&trialEnds=7d → แท็บทดลองใช้ + ส่ง trialEnds ไป API + ป้ายตัวกรองกดล้างได้', async () => {
    mount('/console/tenants?status=trialing&trialEnds=7d');
    expect(await screen.findByText('บริษัท ten_t1')).toBeTruthy();
    expect(screen.queryByText('บริษัท ten_t2')).toBeNull();
    expect(queries.some((q) => q.trialEnds === '7d')).toBe(true);
    expect(screen.getByRole('tab', { name: /ทดลองใช้/ }).getAttribute('aria-selected')).toBe(
      'true',
    );
    fireEvent.click(screen.getByRole('button', { name: 'ล้างตัวกรองวันหมดทดลอง' }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('?status=trialing'));
    expect(await screen.findByText('บริษัท ten_t2')).toBeTruthy();
  });

  it('แท็บตาม URL · ค่าที่ไม่รู้จัก (เช่น toString) = ทั้งหมด · คลิกแท็บเปลี่ยน URL', async () => {
    mount('/console/tenants?status=toString');
    expect(await screen.findByText('บริษัท ten_a1')).toBeTruthy();
    expect(screen.getByText('บริษัท ten_t1')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: /ใช้งาน/ }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('?status=active'));
    expect(screen.queryByText('บริษัท ten_t1')).toBeNull();
  });

  it('ค้นหาจากแถบบนขณะอยู่หน้าลูกค้า → คง ?status= / ?trialEnds= ไว้ (ไม่ล้างตัวกรอง)', async () => {
    mount('/console/tenants?status=trialing&trialEnds=7d', true);
    expect(await screen.findByText('บริษัท ten_t1')).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ขนส่ง' } });
    await waitFor(() => {
      const p = new URLSearchParams(screen.getByTestId('where').textContent!);
      expect(p.get('q')).toBe('ขนส่ง');
      expect(p.get('status')).toBe('trialing');
      expect(p.get('trialEnds')).toBe('7d');
    });
  });
});
