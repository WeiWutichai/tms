import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BackHandler,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  Pressable,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ApiProblemError, NetworkError, UpgradeRequiredError } from '../api/errors';
import type { DriverOtpRequestResult, DriverTenantChoice } from '../api/types';
import { BottomBar, toastBottom } from '../components/BottomBar';
import { SheetOption } from '../components/BottomSheet';
import { Callout } from '../components/Callout';
import { CheckRow } from '../components/CheckRow';
import { Icon } from '../components/Icon';
import { TextField } from '../components/TextField';
import { Toast, useToast } from '../components/Toast';
import { useT, type T } from '../i18n';
import { useApp } from '../session/context';
import { color, iconSize, radius, size, space, text } from '../theme';

/**
 * ครบ 9 หลักพอดีหลังตัด 0 นำหน้า = ปุ่มขอรหัสกดได้ (ต้นแบบ d.length >= 9 · spec/04 §8 +66 คงที่ + 9 หลัก ตัด 0 อัตโนมัติ)
 * ยาวเกิน (เช่น พิมพ์ 66 นำหน้า) = ยังไม่ครบ — ไม่ส่งเบอร์ที่ผิดรูปไป server
 */
export function phoneComplete(phone: string): boolean {
  return phone.replace(/\D/g, '').replace(/^0/, '').length === 9;
}

/** error ที่เกี่ยวกับตัวรหัส — ในขั้นเลือกบริษัทให้กลับไปกรอกรหัสใหม่ */
const OTP_CODES = new Set(['otp_invalid', 'otp_expired', 'otp_locked', 'invalid_otp']);

/**
 * ต้นแบบรับเฉพาะตัวเลขกับช่องว่าง ยาวไม่เกิน 12 ตัว (onPhone) · วางเบอร์ที่มีรหัสประเทศ ("+66 81 234 5678",
 * "+66812345678", "66812345678") → ตัด 66 ออกก่อน เพราะ +66 อยู่หน้าช่องแล้ว (กันส่ง +6666…)
 */
export function sanitizePhone(v: string): string {
  let x = v.trim();
  if (/^\+\s*66/.test(x)) x = x.replace(/^\+\s*66[\s-]*/, '');
  else if (/^66/.test(x) && x.replace(/\D/g, '').length >= 11) x = x.replace(/^66[\s-]*/, '');
  return x.replace(/[^\d ]/g, '').slice(0, 12);
}

/** +66 คงที่ (spec/04 §8): ตัด 0 นำหน้าอัตโนมัติ → E.164 ที่ส่งให้ `/v1/oauth/otp` และ `/v1/oauth/token` */
export function toE164(phone: string): string {
  return `+66${phone.replace(/\D/g, '').replace(/^0/, '')}`;
}

/** E.164 ที่จำไว้ → รูปที่แสดงในช่อง (ต้นแบบ "81 234 5678") */
export function nationalDisplay(e164: string): string {
  const d = e164.replace(/^\+66/, '').replace(/\D/g, '');
  return d.length === 9 ? `${d.slice(0, 2)} ${d.slice(2, 5)} ${d.slice(5)}` : d;
}

/**
 * OTP รับเฉพาะตัวเลข 6 หลัก (ต้นแบบ onOtp) · วางข้อความ SMS ทั้งก้อน → ใช้ตัวเลข 6 หลักที่อยู่ติดกัน
 * · วาง "123 456" / "123-456" → ตัดตัวคั่นออก
 */
export function sanitizeOtp(v: string): string {
  const m = /(?:^|\D)(\d{6})(?!\d)/.exec(v);
  if (m) return m[1]!;
  return v.replace(/\D/g, '').slice(0, 6);
}

/** ช่วงรอขอรหัสใหม่ (ms) จากคำตอบ server — ใช้ส่วนต่างของเวลา server เอง ไม่ขึ้นกับนาฬิกาเครื่อง */
export function resendWaitMs(r: DriverOtpRequestResult): number {
  const exp = Date.parse(r.expiresAt);
  const at = Date.parse(r.resendAvailableAt);
  const sent = exp - 5 * 60_000; // OTP อายุ 5 นาที (docs/01 §5.5)
  return Number.isFinite(at) && Number.isFinite(sent) ? Math.max(0, at - sent) : 60_000;
}

type Step = 'phone' | 'otp' | 'tenant';
type Err = { title: string; desc?: string } | null;

/** error ของ M1 → ข้อความ (problem.* ของเว็บ / err.* ของแอป) */
export function loginError(e: unknown, t: T, o: { firstLogin?: boolean } = {}): Err {
  if (e instanceof UpgradeRequiredError) return null; // dialog บังคับอัปเดตแสดงแทน
  // "ครั้งแรก" (spec/04 §8) เฉพาะเครื่องที่ยังไม่เคยเข้าสู่ระบบ — เคยแล้วใช้ข้อความทั่วไป
  if (e instanceof NetworkError)
    return { title: t(o.firstLogin === false ? 'login.offlineAgain' : 'login.offline') };
  if (e instanceof ApiProblemError && e.code === 'otp_resend_too_soon' && e.retryAfterSec)
    return { title: t('login.resendIn', { s: e.retryAfterSec }) };
  if (e instanceof ApiProblemError) {
    const left = e.problem.attemptsLeft;
    let desc: string | undefined;
    if (e.code === 'otp_invalid' && typeof left === 'number')
      desc = t('login.attemptsLeft', { n: left });
    else if (e.retryAfterSec && e.code !== 'otp_resend_too_soon')
      desc =
        e.retryAfterSec >= 60
          ? t('login.retryInMin', { n: Math.ceil(e.retryAfterSec / 60) })
          : t('login.retryInSec', { n: e.retryAfterSec });
    return { title: t(e.messageKey), ...(desc ? { desc } : {}) };
  }
  return { title: t('apiErr.generic') };
}

/**
 * M1 เข้าสู่ระบบ (TMS Driver App.dc.html `is.login`) — 3 ขั้นตามต้นแบบ: เบอร์ (`lg.phoneStep`) → OTP (`lg.otpStep`)
 * → เลือกบริษัท (`lg.tenStep` — เฉพาะเมื่อ server ตอบ 300 เบอร์อยู่หลายบริษัท)
 * - กรอกครบ 6 หลัก = ยืนยันทันที (ต้นแบบเลื่อนไปขั้นถัดไปเอง) · ช่อง OTP รับ autofill จาก SMS (`sms-otp` / `oneTimeCode`)
 * - นับถอยหลังขอรหัสใหม่ 60 วิ (spec/04 §8) · error แสดงใน callout บนสุด (`f.co` — 1 อันต่อจอ)
 * - "จำเครื่องนี้" (ต้นแบบ "…30 วัน" — วันจริงตามค่าตั้งบริษัท) อยู่ขั้นเลือกบริษัทตามต้นแบบ — บริษัทเดียว (ไม่มีขั้นนี้) = จำ (ค่าเริ่มของต้นแบบ)
 * - หลัง S5: เปิดที่ขั้น OTP ด้วยเบอร์เดิมและขอรหัสให้ทันที (ต้นแบบ `lstep: 'otp'`, DRV-254)
 */
export function LoginScreen() {
  const { t } = useT();
  const { app, snap } = useApp();
  const relogin = useRef(snap.relogin).current;
  const [step, setStep] = useState<Step>(relogin ? 'otp' : 'phone');
  const [phone, setPhone] = useState(relogin ? nationalDisplay(relogin.phone) : '');
  const [otp, setOtp] = useState('');
  const [tenants, setTenants] = useState<DriverTenantChoice[]>([]);
  const [tenant, setTenant] = useState(0);
  const [remember, setRemember] = useState(true);
  const [err, setErr] = useState<Err>(null);
  const [resendAt, setResendAt] = useState(0);
  const [, setTick] = useState(0);
  const busy = useRef(false);
  const [toast, say, toastSub] = useToast();
  const inset = useSafeAreaInsets().bottom;
  const left = Math.max(0, Math.ceil((resendAt - Date.now()) / 1000));

  useEffect(() => {
    if (step !== 'otp' || left <= 0) return;
    const h = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(h);
  }, [step, left]);

  const run = useCallback(async (f: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    try {
      await f();
    } finally {
      busy.current = false;
    }
  }, []);

  const send = useCallback(
    (resend: boolean) =>
      run(async () => {
        try {
          const r = await app.requestOtp(toE164(phone));
          setErr(null);
          setResendAt(Date.now() + resendWaitMs(r));
          setOtp('');
          setStep('otp');
          say(t(resend ? 'login.otpResent' : 'login.otpSent'));
        } catch (e) {
          if (e instanceof ApiProblemError && e.code === 'otp_resend_too_soon') {
            // รหัสเดิมยังใช้ได้ — ไปขั้น OTP และนับถอยหลังตาม server
            setResendAt(Date.now() + (e.retryAfterSec ?? 60) * 1000);
            setStep('otp');
          }
          setErr(loginError(e, t, { firstLogin: !snap.knownDevice }));
        }
      }),
    [app, phone, run, say, t],
  );

  const verify = useCallback(
    (code: string, tenantId?: string) =>
      run(async () => {
        try {
          const r = await app.login({
            phone: toE164(phone),
            otp: code,
            remember,
            ...(tenantId ? { tenantId } : {}),
          });
          setErr(null);
          if (r.kind === 'chooseTenant') {
            setTenants(r.tenants);
            setTenant(0);
            setStep('tenant');
          }
        } catch (e) {
          if (step === 'otp') setOtp('');
          else if (e instanceof ApiProblemError && OTP_CODES.has(e.code)) {
            // รหัสหมดอายุ/ล็อกระหว่างเลือกบริษัท → กลับขั้น OTP
            setOtp('');
            setStep('otp');
          }
          setErr(loginError(e, t, { firstLogin: !snap.knownDevice }));
        }
      }),
    [app, phone, remember, run, step, t],
  );

  // หลัง S5: ขอรหัสไปเบอร์เดิมทันที (ครั้งเดียว)
  const autoSent = useRef(false);
  useEffect(() => {
    if (relogin && !autoSent.current) {
      autoSent.current = true;
      void send(false);
    }
  }, [relogin, send]);

  // ปุ่มย้อนกลับของ Android ในขั้น OTP / เลือกบริษัท = "เปลี่ยนเบอร์" (กลับขั้นเบอร์ ไม่ออกจากแอป)
  useEffect(() => {
    if (step === 'phone') return;
    const h = BackHandler.addEventListener('hardwareBackPress', () => {
      setStep('phone');
      setOtp('');
      setErr(null);
      return true;
    });
    return () => h.remove();
  }, [step]);

  const onOtp = (v: string) => {
    const c = sanitizeOtp(v);
    setOtp(c);
    if (c.length === 6) void verify(c);
  };

  const backToPhone = () => {
    setStep('phone');
    setOtp('');
    setErr(null);
  };

  const tenantDesc = (c: DriverTenantChoice) =>
    c.employmentType === 'CARRIER_DRIVER'
      ? t('login.tenantCarrier')
      : [t('login.tenantEmployee'), c.defaultVehiclePlate].filter(Boolean).join(' · ');

  const bar =
    step === 'phone' ? (
      <BottomBar
        primary={{
          testID: 'login-request-otp',
          label: t('login.requestOtp'),
          icon: 'message-square',
          ok: phoneComplete(phone),
          why: t('login.phoneIncomplete'),
          onPress: () => void send(false),
        }}
        onBlocked={say}
      />
    ) : step === 'otp' ? (
      <BottomBar
        primary={{
          testID: 'login-verify',
          label: t('login.verify'),
          icon: 'check',
          ok: otp.length === 6,
          why: t('login.otpIncomplete'),
          onPress: () => void verify(otp),
        }}
        secondary={{
          label: t('login.resend'),
          onPress: () => (left > 0 ? say(t('login.resendIn', { s: left })) : void send(true)),
        }}
        onBlocked={say}
      />
    ) : (
      <BottomBar
        primary={{
          testID: 'login-sign-in',
          label: t('login.signIn'),
          icon: 'log-in',
          ok: tenants.length > 0,
          onPress: () => void verify(otp, tenants[tenant]?.tenantId),
        }}
        onBlocked={say}
      />
    );

  return (
    <View style={s.root} testID="screen-login">
      <ScrollView style={s.scroll} keyboardShouldPersistTaps="handled">
        {err ? <Callout tone="err" title={err.title} desc={err.desc} /> : null}
        <View style={s.content}>
          <View style={s.brandRow}>
            <View style={s.logo}>
              <Icon n="truck" s={iconSize.lg} color={color.onAccent} />
            </View>
            <Text style={s.brand} numberOfLines={1}>
              {t('app.brand')}
            </Text>
          </View>
          {step === 'phone' ? (
            <>
              <View style={s.headBlock}>
                <Text style={s.h1} accessibilityRole="header">
                  {t('login.title')}
                </Text>
                <Text style={s.sub}>{t('login.sub')}</Text>
              </View>
              <TextField
                testID="login-phone"
                label={t('login.phone')}
                prefix={t('login.phoneCc')}
                hint={t('login.phoneHint')}
                value={phone}
                onChangeText={(v) => setPhone(sanitizePhone(v))}
                placeholder={t('login.phonePh')}
                keyboardType="phone-pad"
                inputMode="numeric"
                autoComplete="tel-national"
                textContentType="telephoneNumber"
              />
            </>
          ) : null}
          {step === 'otp' ? (
            <>
              <View style={s.headBlock}>
                <Text style={s.h1} accessibilityRole="header">
                  {t('login.otpTitle')}
                </Text>
                <Text style={s.sentTo}>
                  {t('login.sentTo', { phone: nationalDisplay(toE164(phone)) })}
                </Text>
              </View>
              <View>
                <View style={s.digits}>
                  {Array.from({ length: 6 }, (_, i) => (
                    <View
                      key={i}
                      testID={`otp-digit-${i}`}
                      style={[
                        s.digit,
                        i === otp.length ? s.digitCur : otp[i] ? s.digitFilled : null,
                      ]}
                    >
                      <Text style={s.digitText}>{otp[i] ?? ''}</Text>
                    </View>
                  ))}
                </View>
                <TextInput
                  testID="login-otp"
                  value={otp}
                  onChangeText={onOtp}
                  inputMode="numeric"
                  keyboardType="number-pad"
                  autoComplete="sms-otp"
                  textContentType="oneTimeCode"
                  autoFocus
                  accessibilityLabel={t('login.otpLabel')}
                  caretHidden
                  style={s.otpInput}
                />
              </View>
              <View style={s.otpRow}>
                <Text style={s.otpNote} testID="login-resend-note">
                  {left > 0 ? t('login.resendIn', { s: left }) : t('login.resendReady')}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={backToPhone}
                  style={s.changeBtn}
                  testID="login-change-phone"
                >
                  <Text style={s.changeText}>{t('login.changePhone')}</Text>
                </Pressable>
              </View>
            </>
          ) : null}
          {step === 'tenant' ? (
            <View style={s.headBlock}>
              <Text style={s.h1} accessibilityRole="header">
                {t('login.tenantTitle')}
              </Text>
              <Text style={s.sub}>{t('login.tenantSub', { n: tenants.length })}</Text>
            </View>
          ) : null}
        </View>
        {step === 'tenant' ? (
          <View style={s.list}>
            {tenants.map((c, i) => (
              <SheetOption
                key={c.tenantId}
                testID={`login-tenant-${i}`}
                label={c.name}
                desc={tenantDesc(c)}
                selected={tenant === i}
                onPress={() => setTenant(i)}
              />
            ))}
            <CheckRow
              testID="login-remember"
              label={t('login.remember')}
              checked={remember}
              onToggle={() => setRemember((v) => !v)}
            />
          </View>
        ) : null}
      </ScrollView>
      {bar}
      <Toast
        message={toast}
        sub={toastSub}
        bottom={toastBottom({ bar: step === 'otp' ? 'pri+sec' : 'pri', inset })}
      />
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.screenBg },
  scroll: { flex: 1 },
  // padding:24px 16px 8px; gap:20px
  content: {
    paddingTop: space[24],
    paddingHorizontal: space[16],
    paddingBottom: space[8],
    gap: space[20],
  },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: space[10] },
  logo: {
    width: size.iconBox,
    height: size.iconBox,
    borderRadius: radius.md,
    backgroundColor: color.navy,
    alignItems: 'center',
    justifyContent: 'center',
  },
  brand: { ...text.brand, color: color.navy },
  headBlock: { gap: space[6] },
  h1: { ...text.h1, color: color.text },
  sub: { ...text.body, color: color.text2 },
  sentTo: { ...text.body, color: color.text2, fontVariant: ['tabular-nums'] },
  // grid 6 ช่อง gap 8 · ช่องสูง 56 มุม 12 พื้นขาว 22/600
  digits: { flexDirection: 'row', gap: space[8] },
  digit: {
    flex: 1,
    height: size.row,
    borderWidth: 1,
    borderColor: color.line,
    borderRadius: radius.md,
    backgroundColor: color.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  digitCur: { borderWidth: 2, borderColor: color.accent },
  digitFilled: { borderColor: color.text2 },
  digitText: { ...text.otpDigit, color: color.text, fontVariant: ['tabular-nums'] },
  // ช่องกรอกจริงซ้อนทับช่องแสดง (opacity 0 ตามต้นแบบ) — แตะตรงไหนก็เปิดแป้นตัวเลข
  otpInput: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    opacity: 0,
    ...text.body,
  },
  otpRow: { flexDirection: 'row', alignItems: 'center', gap: space[8] },
  otpNote: { ...text.body, flex: 1, color: color.text2, fontVariant: ['tabular-nums'] },
  changeBtn: {
    minHeight: size.touch,
    paddingHorizontal: space[12],
    borderRadius: radius.pill,
    justifyContent: 'center',
    flexShrink: 0,
  },
  changeText: { ...text.textButton, color: color.accent },
  list: { borderTopWidth: 1, borderTopColor: color.lineSoft },
});
