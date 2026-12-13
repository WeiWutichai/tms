import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { isLocalEnv } from '../../auth/tokens';
import { EmailService } from '../email/email.service';

/**
 * ช่องทางส่ง OTP ของการสมัคร (P1-ST2-T03; spec/01 §2 ขั้น 1 ข้อ 8; plan/13 X-04)
 * interface กลาง — ไม่ผูกผู้ให้บริการ SMS ใด · เลือกด้วย env แยกตามการใช้ (`createOtpChannel`):
 * `SIGNUP_OTP_CHANNEL` (สมัคร) · `DRIVER_OTP_CHANNEL` (แอปคนขับ) · ไม่ตั้ง = `OTP_CHANNEL` (ค่าเริ่มของทั้งคู่)
 * - `email` (ค่าเริ่ม) — ส่งรหัสทางอีเมลผ่าน outbox (เนื้ออีเมลถูกลบหลังส่ง) จนกว่าจะได้ผู้ให้บริการ SMS (X-04)
 * - `sms` — `SmsOtpChannel` + `SmsSender` · **ยังไม่มีผู้ให้บริการ** (stub ปิดไว้): ตั้ง `sms` โดยไม่มี sender = API ไม่ยอมเริ่ม
 *   · ใช้กับการสมัครไม่ได้ (ไม่ได้พิสูจน์อีเมล — review 12 ธ.ค. 2569 M2)
 * ส่งใน transaction ของผู้เรียก (rollback = ไม่ส่ง)
 */
export type OtpChannelKind = 'email' | 'sms';

export interface OtpMessage {
  /** ปลายทางตามช่องทาง — อีเมล (lower-case) หรือเบอร์ E.164 (+66…) */
  to: string;
  code: string;
  locale: string;
  ttlMinutes: number;
  /** P2-ST2-T01 ข้อความตามจุดประสงค์ (ค่าเริ่ม = การสมัคร) — `driver_login` = เข้าสู่ระบบแอปคนขับ */
  purpose?: 'signup' | 'driver_login';
}

export type OtpWriter = Pick<Prisma.TransactionClient, 'emailOutbox'>;

export interface OtpChannel {
  readonly kind: OtpChannelKind;
  /** เลือกปลายทางจากข้อมูลผู้สมัคร */
  destination(applicant: { email: string; mobile: string }): string;
  send(tx: OtpWriter, msg: OtpMessage): Promise<void>;
}

export class EmailOtpChannel implements OtpChannel {
  readonly kind = 'email' as const;
  constructor(private readonly email: EmailService) {}
  destination(a: { email: string }) {
    return a.email;
  }
  async send(tx: OtpWriter, msg: OtpMessage) {
    await this.email.enqueue(tx, {
      tenantId: null,
      to: msg.to,
      template: 'signup_otp',
      locale: msg.locale === 'en' ? 'en' : 'th',
      vars: { code: msg.code, minutes: msg.ttlMinutes },
    });
  }
}

/** ผู้ให้บริการ SMS (X-04) — ต่อเมื่อได้สัญญา; ข้อความไม่ควรเกิน 1 segment */
export interface SmsSender {
  readonly name: string;
  send(to: string, text: string): Promise<void>;
}

/**
 * SMS adapter (stub — ปิดเป็นค่าเริ่ม) · ส่งนอก transaction ไม่ได้ย้อน → ส่งทันทีหลังบันทึก hash
 * [DECISION — lead 27 พ.ย. 2569, ย้อนได้] เมื่อได้ผู้ให้บริการ: ย้ายไปคิวแบบ outbox เหมือนอีเมล
 */
export class SmsOtpChannel implements OtpChannel {
  readonly kind = 'sms' as const;
  constructor(private readonly sender: SmsSender) {}
  destination(a: { mobile: string }) {
    return a.mobile;
  }
  async send(_tx: OtpWriter, msg: OtpMessage) {
    const driver = msg.purpose === 'driver_login';
    const text =
      msg.locale === 'en'
        ? `${driver ? 'TMS driver app sign-in code' : 'TMS sign-up code'}: ${msg.code} (valid ${msg.ttlMinutes} min). Do not share.`
        : `${driver ? 'รหัสเข้าสู่ระบบแอปคนขับ TMS' : 'รหัสยืนยันการสมัคร TMS'}: ${msg.code} (ใช้ได้ ${msg.ttlMinutes} นาที) ห้ามบอกผู้อื่น`;
    await this.sender.send(msg.to, text);
  }
}

export type OtpUse = 'signup' | 'driver';
const USE_ENV: Record<OtpUse, string> = {
  signup: 'SIGNUP_OTP_CHANNEL',
  driver: 'DRIVER_OTP_CHANNEL',
};

/**
 * สร้างช่องทางจาก env — ค่าผิด / `sms` ที่ยังไม่มีผู้ให้บริการ = API ไม่ยอมเริ่ม (ไม่ส่ง OTP หายเงียบ)
 *
 * review 12 ธ.ค. 2569 M2 — แยกช่องทางตามการใช้ ([DECISION — lead 12 ธ.ค. 2569, ย้อนได้ spec/12 §3]):
 * - `SIGNUP_OTP_CHANNEL` (OTP สมัคร) / `DRIVER_OTP_CHANNEL` (OTP แอปคนขับ) · ไม่ตั้ง = ใช้ `OTP_CHANNEL` (ตัวเดิม) · ไม่ตั้งทั้งคู่ = `email`
 * - การสมัคร**ต้องเป็น `email`**: OTP คือสิ่งเดียวที่พิสูจน์ว่าผู้สมัครเป็นเจ้าของอีเมล แล้วระบบสร้าง owner สถานะ ACTIVE ด้วยอีเมลนั้น
 *   (อีเมลเดียว = ตัวตนเดียวข้ามบริษัท) — ส่งทาง SMS = พิสูจน์แค่เบอร์ที่ผู้สมัครกรอกเอง → API ไม่ยอมเริ่ม
 *   จนกว่าจะมีขั้นยืนยันอีเมลแยก (เปิดแอปคนขับด้วย SMS: ตั้ง `DRIVER_OTP_CHANNEL=sms` ตัวเดียว)
 */
export function createOtpChannel(
  email: EmailService,
  env: Record<string, string | undefined> = process.env,
  sms?: SmsSender,
  use: OtpUse = 'signup',
): OtpChannel {
  const own = env[USE_ENV[use]]?.trim();
  const name = own ? USE_ENV[use] : 'OTP_CHANNEL';
  const kind = (own || (env.OTP_CHANNEL ?? 'email')).trim().toLowerCase();
  if (kind === 'email' || kind === '') return new EmailOtpChannel(email);
  if (kind === 'sms') {
    if (use === 'signup')
      throw new Error(
        `${name}=sms ใช้กับ OTP การสมัครไม่ได้ — SMS ไม่ได้พิสูจน์อีเมลของผู้สมัคร (owner ถูกสร้างด้วยอีเมลนั้น) ` +
          '· ตั้ง SIGNUP_OTP_CHANNEL=email และใช้ DRIVER_OTP_CHANNEL=sms สำหรับแอปคนขับ',
      );
    if (!sms) throw new Error(`${name}=sms แต่ยังไม่มีผู้ให้บริการ SMS (X-04) — ใช้ ${name}=email`);
    return new SmsOtpChannel(sms);
  }
  throw new Error(`${name} ไม่รู้จัก: ${kind} (ใช้ email | sms)`);
}

/**
 * ตัวถือช่องทาง — แยกตามการใช้ (review 12 ธ.ค. 2569 M2): `signup` = OTP สมัคร (อีเมลเสมอ) · `driver` = OTP แอปคนขับ
 * (test เปลี่ยนเป็นของปลอมได้)
 */
@Injectable()
export class OtpChannelService {
  signup: OtpChannel;
  driver: OtpChannel;
  constructor(email: EmailService) {
    this.signup = createOtpChannel(email, process.env, undefined, 'signup');
    this.driver = createOtpChannel(email, process.env, undefined, 'driver');
    if (!isLocalEnv())
      new Logger('OtpChannel').log(
        'OTP การสมัครส่งทางอีเมล (SIGNUP_OTP_CHANNEL=email) — SMS รอผู้ให้บริการ X-04',
      );
  }
}
