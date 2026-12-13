import { describe, expect, it } from 'vitest';
import type { EmailService } from '../email/email.service';
import { createOtpChannel, type SmsSender } from './otp-channel';

/** review 12 ธ.ค. 2569 M2: ช่องทาง OTP แยกตามการใช้ — การสมัครต้องพิสูจน์อีเมลเสมอ */
describe('createOtpChannel: แยกช่องทางสมัคร / แอปคนขับ', () => {
  const email = {} as EmailService;
  const sms: SmsSender = { name: 'fake', send: async () => undefined };
  const kind = (env: Record<string, string>, use: 'signup' | 'driver', s?: SmsSender) =>
    createOtpChannel(email, env, s, use).kind;

  it('ไม่ตั้งอะไร = email ทั้งคู่ · OTP_CHANNEL ตัวเดิมยังเป็นค่าเริ่มของทั้งคู่', () => {
    expect(kind({}, 'signup')).toBe('email');
    expect(kind({}, 'driver')).toBe('email');
    expect(kind({ OTP_CHANNEL: 'email' }, 'signup')).toBe('email');
    expect(kind({ OTP_CHANNEL: ' EMAIL ' }, 'driver')).toBe('email');
    expect(kind({ OTP_CHANNEL: 'sms' }, 'driver', sms)).toBe('sms');
  });

  it('เปิด SMS ให้แอปคนขับได้โดยการสมัครยังส่งทางอีเมล', () => {
    const env = { DRIVER_OTP_CHANNEL: 'sms' };
    expect(kind(env, 'driver', sms)).toBe('sms');
    expect(kind(env, 'signup', sms)).toBe('email');
    // ตัวแปรเฉพาะชนะ OTP_CHANNEL
    expect(kind({ OTP_CHANNEL: 'sms', SIGNUP_OTP_CHANNEL: 'email' }, 'signup', sms)).toBe('email');
    expect(kind({ OTP_CHANNEL: 'sms', DRIVER_OTP_CHANNEL: 'email' }, 'driver', sms)).toBe('email');
    // ตั้งว่าง = ไม่ตั้ง
    expect(kind({ OTP_CHANNEL: 'email', DRIVER_OTP_CHANNEL: '  ' }, 'driver')).toBe('email');
  });

  it('การสมัครทาง SMS = API ไม่ยอมเริ่ม (ไม่ได้พิสูจน์อีเมล) แม้มีผู้ให้บริการ — ทั้งจากตัวแปรเฉพาะและตัวเดิม', () => {
    expect(() => kind({ SIGNUP_OTP_CHANNEL: 'sms' }, 'signup', sms)).toThrow(
      /SIGNUP_OTP_CHANNEL=sms ใช้กับ OTP การสมัครไม่ได้/,
    );
    expect(() => kind({ OTP_CHANNEL: 'sms' }, 'signup', sms)).toThrow(
      /OTP_CHANNEL=sms ใช้กับ OTP การสมัครไม่ได้/,
    );
  });

  it('sms ที่ยังไม่มีผู้ให้บริการ / ค่าไม่รู้จัก = API ไม่ยอมเริ่ม (บอกชื่อตัวแปรที่ผิด)', () => {
    expect(() => kind({ DRIVER_OTP_CHANNEL: 'sms' }, 'driver')).toThrow(
      /DRIVER_OTP_CHANNEL=sms แต่ยังไม่มีผู้ให้บริการ SMS/,
    );
    expect(() => kind({ OTP_CHANNEL: 'sms' }, 'driver')).toThrow(/^OTP_CHANNEL=sms แต่ยังไม่มี/);
    expect(() => kind({ DRIVER_OTP_CHANNEL: 'line' }, 'driver')).toThrow(
      /DRIVER_OTP_CHANNEL ไม่รู้จัก: line/,
    );
    expect(() => kind({ OTP_CHANNEL: 'push' }, 'signup')).toThrow(/OTP_CHANNEL ไม่รู้จัก: push/);
  });
});
