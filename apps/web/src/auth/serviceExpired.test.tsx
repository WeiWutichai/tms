import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { ApiError, unwrap } from '../api';
import { I18nProvider } from '../i18n';
import { th } from '../i18n/th';
import { LoginPage } from '../public/Login';
import { peekLoginNotice, sessionStore } from './session';

/**
 * P1-ST3-T09 (PO 29 พ.ย. 2569) บริษัทเลยวันใช้งานได้ถึง: API ตอบ 403 `tenant_service_expired` ทุกคำขอ
 * → ออกจากระบบ → หน้าเข้าสู่ระบบบอกให้ติดต่อ Innovera (ช่องข้อความ error เดิมของต้นแบบ `pub-err`)
 */
describe('บริษัทหมดวันใช้งานได้ถึง (P1-ST3-T09)', () => {
  it('unwrap: 403 tenant_service_expired → ออกจากระบบ + ข้อความหน้าเข้าสู่ระบบ · error โยนต่อ', async () => {
    const r = unwrap(
      Promise.resolve({
        error: { code: 'tenant_service_expired', status: 403, title: '', type: '' },
        response: new Response(null, { status: 403 }),
      }),
    );
    await expect(r).rejects.toBeInstanceOf(ApiError);
    await waitFor(() => expect(sessionStore.get()).toBe('out'));
    expect(peekLoginNotice()).toBe('tenant_service_expired');
  });

  it('หน้าเข้าสู่ระบบแสดงข้อความ "ติดต่อ Innovera" ในช่อง error (role=alert)', () => {
    render(
      <I18nProvider>
        <MemoryRouter>
          <LoginPage />
        </MemoryRouter>
      </I18nProvider>,
    );
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(th['problem.tenant_service_expired']);
    expect(alert).toHaveClass('pub-err');
    expect(alert.textContent).toContain('ติดต่อ Innovera');
  });
});
