import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../i18n';
import { LoginPage } from './Login';

/** P1-ST2-T07 หน้าเข้าสู่ระบบที่มาจากการสลับบริษัท (`/login?from=switch`) */
const show = (url: string) =>
  render(
    <I18nProvider lang="th">
      <MemoryRouter initialEntries={[url]}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
        </Routes>
      </MemoryRouter>
    </I18nProvider>,
  );

describe('เข้าสู่ระบบจากการสลับบริษัท', () => {
  it('รหัสผ่านต่างกัน → บอกเหตุในช่องข้อความของหน้าเข้าสู่ระบบ', () => {
    show('/login?from=switch&reason=switch_password_required');
    expect(screen.getByRole('alert')).toHaveTextContent(
      'บริษัทนี้ใช้รหัสผ่านต่างจากบริษัทปัจจุบัน เข้าสู่ระบบด้วยรหัสผ่านของบริษัทนั้น',
    );
  });
});
