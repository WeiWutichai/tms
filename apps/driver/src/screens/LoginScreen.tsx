import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BAR_PB, BottomBar } from '../components/BottomBar';
import { Icon } from '../components/Icon';
import { TextField } from '../components/TextField';
import { Toast, useToast } from '../components/Toast';
import { useT } from '../i18n';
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
 * P2D-ST1-T02: ใช้ component กลาง (TextField / BottomBar — ปุ่มหลักสูง 56 ตาม DR-05)
 */
export function LoginScreen({ onRequestOtp }: { onRequestOtp?: (phone: string) => void }) {
  const { t } = useT();
  const [phone, setPhone] = useState('');
  const [toast, say, toastSub] = useToast();
  const ok = phoneComplete(phone);
  const extra = Math.max(useSafeAreaInsets().bottom, BAR_PB.alone) - BAR_PB.alone;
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
      </View>
      <BottomBar
        primary={{
          testID: 'login-request-otp',
          label: t('login.requestOtp'),
          icon: 'message-square',
          ok,
          why: t('login.phoneIncomplete'),
          onPress: () => onRequestOtp?.(phone),
        }}
        onBlocked={say}
      />
      {/* ต้นแบบ toastB = 16 + 80 (แถบที่มีปุ่มหลักอย่างเดียว) เมื่อ padding-bottom 28 */}
      <Toast message={toast} sub={toastSub} bottom={16 + 80 + extra} />
    </View>
  );
}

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
});
