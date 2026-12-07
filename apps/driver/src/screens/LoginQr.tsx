import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, BackHandler, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ApiProblemError, NetworkError } from '../api/errors';
import { AppBar } from '../components/AppBar';
import { BottomBar, toastBottom } from '../components/BottomBar';
import { Callout } from '../components/Callout';
import { TextField } from '../components/TextField';
import { Toast, useToast } from '../components/Toast';
import { useT } from '../i18n';
import { useApp } from '../session/context';
import { parseLoginQr, sanitizeLoginCode, showLoginCode } from '../session/loginQr';
import type { PermStatus } from '../session/permissions';
import { color, radius, size, space, text } from '../theme';
import { loginError, type LoginErr } from './loginError';

/** QR เดิมลองซ้ำได้หลังเท่านี้ เมื่อล้มเพราะเน็ต/ระบบ (กล้องอ่านซ้ำหลายครั้งต่อวินาที) */
const RETRY_MS = 3_000;

/**
 * D-85 เข้าสู่ระบบด้วย QR ที่บริษัทออกให้ — ต้นแบบไม่มีจอนี้: ประกอบจากจอกล้อง (AB + ภาพกล้องเต็มพื้นที่) + กรอบเล็งของ sheet 'scan'
 * + ช่องกรอกของ M1 (D-83 · spec/12 §3)
 * กล้องใช้ไม่ได้ (ไม่ให้สิทธิ์ / เครื่องไม่มี Google Play services = อ่าน QR ไม่ได้แบบเงียบ ๆ) → กรอกรหัส 8 หลักแทนได้เสมอ
 */
export function LoginQr({ onBack }: { onBack: () => void }) {
  const { t } = useT();
  const { app, snap } = useApp();
  const [mode, setMode] = useState<'scan' | 'code'>('scan');
  const [code, setCode] = useState('');
  const [err, setErr] = useState<LoginErr>(null);
  const [working, setWorking] = useState(false);
  const [cam, setCam] = useState<PermStatus | null>(null);
  const busy = useRef(false);
  /** QR ล่าสุดที่จัดการแล้ว — ไม่ทำซ้ำจนถึง `until` */
  const seen = useRef<{ data: string; until: number } | null>(null);
  const [toast, say, toastSub] = useToast();
  const inset = useSafeAreaInsets().bottom;
  const { knownDevice } = snap;

  const askCam = useCallback(async () => {
    try {
      const s = await app.permissions.check('cam');
      setCam(s === 'granted' || s === 'blocked' ? s : await app.permissions.request('cam'));
    } catch (e) {
      app.onError(e);
      setCam('denied');
    }
  }, [app]);
  useEffect(() => {
    void askCam();
    // กลับจากการตั้งค่าเครื่อง → ดูสิทธิ์ใหม่ (ไม่ถามซ้ำเอง)
    const h = AppState.addEventListener('change', (s) => {
      if (s === 'active') void app.permissions.check('cam').then(setCam, () => undefined);
    });
    return () => h.remove();
  }, [app, askCam]);

  const back = useCallback(() => {
    setErr(null);
    if (mode === 'code') setMode('scan');
    else onBack();
  }, [mode, onBack]);
  useEffect(() => {
    const h = BackHandler.addEventListener('hardwareBackPress', () => {
      back();
      return true;
    });
    return () => h.remove();
  }, [back]);

  async function submit(input: { qrToken: string } | { loginCode: string }): Promise<boolean> {
    busy.current = true;
    setWorking(true);
    setErr(null);
    try {
      await app.loginQr(input);
      return true;
    } catch (e) {
      setErr(loginError(e, t, { firstLogin: !knownDevice }));
      // ลองใบเดิมซ้ำได้เฉพาะเมื่อ server ยังไม่ได้ปฏิเสธใบ
      return !(
        e instanceof NetworkError ||
        (e instanceof ApiProblemError && (e.status >= 500 || e.status === 429))
      );
    } finally {
      busy.current = false;
      setWorking(false);
    }
  }

  async function onScan(data: string) {
    if (busy.current) return;
    const last = seen.current;
    if (last && last.data === data && Date.now() < last.until) return;
    seen.current = { data, until: Infinity };
    const q = parseLoginQr(data);
    if (q.kind === 'ok') {
      if (!(await submit({ qrToken: q.qrToken })))
        seen.current = { data, until: Date.now() + RETRY_MS };
    } else
      setErr(
        q.kind === 'newer'
          ? { title: t('qr.newer'), desc: t('qr.newerDesc') }
          : { title: t('qr.notOurs'), desc: t('qr.notOursDesc') },
      );
  }

  const Camera = app.media?.Camera;
  const callout = err ? <Callout tone="err" title={err.title} desc={err.desc} /> : null;

  if (mode === 'code')
    return (
      <View style={s.root} testID="login-code-step">
        <AppBar title={t('qr.codeTitle')} onBack={back} />
        <ScrollView style={s.flex} keyboardShouldPersistTaps="handled">
          {callout}
          <View style={s.content}>
            <TextField
              testID="login-code"
              label={t('qr.codeLabel')}
              hint={t('qr.codeHint')}
              value={showLoginCode(code)}
              onChangeText={(v) => setCode(sanitizeLoginCode(v))}
              keyboardType="number-pad"
              inputMode="numeric"
              autoComplete="off"
              autoFocus
            />
          </View>
        </ScrollView>
        <BottomBar
          primary={{
            testID: 'login-code-submit',
            label: working ? t('qr.busy') : t('login.signIn'),
            icon: 'log-in',
            ok: code.length === 8 && !working,
            why: working ? t('qr.busy') : t('qr.codeIncomplete'),
            onPress: () => {
              if (!busy.current) void submit({ loginCode: code });
            },
          }}
          onBlocked={say}
        />
        <Toast message={toast} sub={toastSub} bottom={toastBottom({ bar: 'pri', inset })} />
      </View>
    );

  const noCam = !Camera ? (
    <Callout tone="warn" icon="camera-off" title={t('cam.unavailable')} desc={t('qr.codeHint')} />
  ) : cam === 'denied' || cam === 'blocked' || cam === 'undetermined' ? (
    <Callout
      tone="warn"
      icon="camera-off"
      title={t('cam.denied')}
      desc={t('qr.camDeniedDesc')}
      action={t(cam === 'blocked' ? 'cam.openSettings' : 'perm.allow')}
      onAction={() => void (cam === 'blocked' ? app.permissions.openSettings() : askCam())}
    />
  ) : null;

  return (
    <View style={s.root} testID="login-qr-step">
      <AppBar title={t('qr.title')} onBack={back} />
      {callout ?? noCam}
      {noCam ? (
        <View style={s.flex} />
      ) : (
        <View style={[s.view, callout ? s.gap : null]}>
          {Camera && cam === 'granted' ? (
            <Camera
              mode="scan"
              qrOnly
              onBarcode={(d) => void onScan(d)}
              style={StyleSheet.absoluteFill}
            />
          ) : null}
          <View style={s.frame} pointerEvents="none" />
          <Text style={s.hint}>{t(working ? 'qr.busy' : 'qr.hint')}</Text>
        </View>
      )}
      <BottomBar
        secondary={{
          label: t('qr.useCode'),
          onPress: () => {
            setErr(null);
            seen.current = null; // กลับมาสแกนใหม่ = เริ่มใหม่
            setMode('code');
          },
        }}
        onBlocked={say}
      />
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.screenBg },
  flex: { flex: 1 },
  content: { paddingTop: space[24], paddingHorizontal: space[16], paddingBottom: space[8] },
  gap: { marginTop: space[12] },
  view: {
    flex: 1,
    backgroundColor: color.text,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  // กรอบเล็งของ sheet 'scan' ทำเป็นสี่เหลี่ยมจัตุรัส (QR)
  frame: {
    width: size.scanBox,
    height: size.scanBox,
    borderWidth: size.scanFrameLine,
    borderColor: color.onAccent,
    borderRadius: radius.md,
  },
  hint: {
    ...text.body,
    marginTop: space[16],
    paddingHorizontal: space[16],
    color: color.onAccent,
    textAlign: 'center',
  },
});
