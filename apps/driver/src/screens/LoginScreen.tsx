import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon } from '../components/Icon';
import { Toast, useToast } from '../components/Toast';
import { t } from '../i18n';
import { color, radius, size, space, text } from '../theme';

/** เลข 9 หลักขึ้นไป = ปุ่มขอรหัสกดได้ (ต้นแบบ: d.length >= 9) */
export function phoneComplete(phone: string): boolean {
  return phone.replace(/\D/g, '').length >= 9;
}

/** ต้นแบบรับเฉพาะตัวเลขกับช่องว่าง ยาวไม่เกิน 12 ตัว (onPhone) */
export function sanitizePhone(v: string): string {
  return v.replace(/[^\d ]/g, '').slice(0, 12);
}

/**
 * M1 เข้าสู่ระบบ — ขั้นกรอกเบอร์ (TMS Driver App.dc.html `is.login` / `lg.phoneStep`)
 * P2D-ST1-T01: โครงหน้าจอ — ขอ OTP / ยืนยันรหัส / เลือกบริษัท เป็นงานถัดไป (onRequestOtp ยังไม่ผูก) · กดตอนยังไม่ครบ = toast ตามต้นแบบ
 */
export function LoginScreen({ onRequestOtp }: { onRequestOtp?: (phone: string) => void }) {
  const [phone, setPhone] = useState('');
  const [toast, say] = useToast();
  const ok = phoneComplete(phone);
  // แถบปุ่มล่าง: ต้นแบบ padding-bottom 28 (จอที่ไม่มีแท็บ) — เครื่องที่มี gesture bar ใช้ระยะ safe area ถ้ามากกว่า (ไม่บวกซ้อน)
  const barPb = Math.max(useSafeAreaInsets().bottom, BAR_PB);
  return (
    <View style={s.root}>
      <View style={s.content}>
        <View style={s.brandRow}>
          <View style={s.logo}>
            <Icon n="truck" s={22} color={color.onAccent} />
          </View>
          <Text style={s.brand} numberOfLines={1}>
            {t('app.brand')}
          </Text>
        </View>
        <View style={s.headBlock}>
          <Text style={s.h1} accessibilityRole="header">
            {t('login.title')}
          </Text>
          <Text style={s.sub}>{t('login.sub')}</Text>
        </View>
        <View style={s.field}>
          <Text style={s.label} nativeID="login-phone-label">
            {t('login.phone')}
          </Text>
          <View style={s.inputBox}>
            <View style={s.ccBox}>
              <Text style={s.cc}>{t('login.phoneCc')}</Text>
            </View>
            <TextInput
              testID="login-phone"
              accessibilityLabelledBy="login-phone-label"
              accessibilityLabel={t('login.phone')}
              value={phone}
              onChangeText={(v) => setPhone(sanitizePhone(v))}
              placeholder={t('login.phonePh')}
              placeholderTextColor={color.text3}
              keyboardType="phone-pad"
              inputMode="numeric"
              autoComplete="tel-national"
              textContentType="telephoneNumber"
              style={s.input}
            />
          </View>
          <Text style={s.hint}>{t('login.phoneHint')}</Text>
        </View>
      </View>
      <View style={[s.bar, { paddingBottom: barPb }]}>
        <Pressable
          testID="login-request-otp"
          accessibilityRole="button"
          accessibilityState={{ disabled: !ok }}
          accessibilityHint={ok ? undefined : t('login.phoneIncomplete')}
          onPress={ok ? () => onRequestOtp?.(phone) : () => say(t('login.phoneIncomplete'))}
          style={[s.primary, { backgroundColor: ok ? color.accent : color.lineSoft }]}
        >
          <Icon n="message-square" s={20} color={ok ? color.onAccent : color.text3} />
          <Text style={[s.primaryText, { color: ok ? color.onAccent : color.text3 }]}>
            {t('login.requestOtp')}
          </Text>
        </Pressable>
      </View>
      {/* ต้นแบบ toastB = 16 + 80 (แถบที่มีปุ่มหลักอย่างเดียว) เมื่อ padding-bottom 28 */}
      <Toast message={toast} bottom={16 + 80 + (barPb - BAR_PB)} />
    </View>
  );
}

const BAR_PB = 28;

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.screenBg },
  // padding:24px 16px 8px; gap:20px
  content: {
    flex: 1,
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
  field: { gap: space[6] },
  label: { ...text.label, color: color.text2 },
  inputBox: {
    flexDirection: 'row',
    height: size.input,
    borderWidth: 1,
    borderColor: color.line,
    borderRadius: radius.md,
    backgroundColor: color.surface,
    overflow: 'hidden',
  },
  // +66: padding:0 14px; border-right:1px solid lineSoft; 16px/500 text2
  ccBox: {
    justifyContent: 'center',
    paddingHorizontal: space[14],
    borderRightWidth: 1,
    borderRightColor: color.lineSoft,
  },
  cc: {
    fontSize: 16,
    fontFamily: text.label.fontFamily,
    color: color.text2,
    fontVariant: ['tabular-nums'],
  },
  input: {
    flex: 1,
    minWidth: 0,
    paddingHorizontal: space[14],
    paddingVertical: 0,
    fontSize: 16,
    fontFamily: text.body.fontFamily,
    color: color.text,
    fontVariant: ['tabular-nums'],
  },
  hint: { ...text.caption, color: color.text3 }, // 14px / 1.6 = 22.4
  // แถบปุ่มล่าง: พื้นขาว เส้นบน padding:12px 16px 28px (จอที่ไม่มีแท็บ) gap:2px
  bar: {
    backgroundColor: color.surface,
    borderTopWidth: 1,
    borderTopColor: color.lineSoft,
    paddingTop: space[12],
    paddingHorizontal: space[16],
    gap: space[2],
  },
  primary: {
    height: size.input,
    borderRadius: radius.pill,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space[8],
  },
  primaryText: { ...text.button },
});
