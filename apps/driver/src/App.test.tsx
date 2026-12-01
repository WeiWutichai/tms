import { fireEvent, render, screen } from '@testing-library/react-native';
import { AppRoot as App } from '../App';
import { testApp } from './session/testing';
import { t } from './i18n';
import { color } from './theme';

describe('โครงแอปคนขับ (P2D-ST1-T01)', () => {
  it('เปิดแอปแล้วเห็นจอ M1 เข้าสู่ระบบ ด้วยข้อความตามต้นแบบ', async () => {
    await render(<App app={testApp(() => new Response(null, { status: 500 })).app} />);
    expect(await screen.findByText(t('login.title'))).toBeOnTheScreen();
    expect(screen.getByText('TMS · คนขับ')).toBeOnTheScreen();
    expect(
      screen.getByText('กรอกเบอร์โทรที่ลงทะเบียนกับบริษัท ระบบจะส่งรหัส 6 หลักทาง SMS'),
    ).toBeOnTheScreen();
    expect(screen.getByText('เบอร์โทรศัพท์มือถือ')).toBeOnTheScreen();
    expect(screen.getByText('+66')).toBeOnTheScreen();
    expect(screen.getByPlaceholderText('81 234 5678')).toBeOnTheScreen();
    expect(screen.getByText('ไม่ต้องใส่ 0 นำหน้า')).toBeOnTheScreen();
    expect(screen.getByText('ขอรหัส OTP')).toBeOnTheScreen();
    expect(screen.getByTestId('icon-truck')).toBeOnTheScreen();
  });

  it('ปุ่มขอรหัส OTP กดไม่ได้จนกรอกเบอร์ครบ 9 หลัก (สีตามต้นแบบ)', async () => {
    await render(<App app={testApp(() => new Response(null, { status: 500 })).app} />);
    const btn = await screen.findByTestId('login-request-otp');
    expect(btn).toBeDisabled();
    expect(btn).toHaveStyle({ backgroundColor: color.lineSoft });
    // ต้นแบบ: กดตอนยังไม่ครบ → toast "กรอกเบอร์โทรให้ครบ 9 หลัก"
    await fireEvent(btn, 'press');
    expect(screen.getByTestId('toast')).toHaveTextContent('กรอกเบอร์โทรให้ครบ 9 หลัก');
    await fireEvent.changeText(screen.getByTestId('login-phone'), '81-234-55a07x99');
    expect(screen.getByTestId('login-phone')).toHaveDisplayValue('81234550799');
    expect(btn).toBeDisabled(); // 11 หลัก = เกิน 9
    await fireEvent.changeText(screen.getByTestId('login-phone'), '81-234-55a07');
    expect(btn).toBeEnabled();
    expect(btn).toHaveStyle({ backgroundColor: color.accent });
  });
});
