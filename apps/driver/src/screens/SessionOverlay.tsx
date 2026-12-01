import { Linking } from 'react-native';
import { AlertDialog } from '../components/AlertDialog';
import { useT } from '../i18n';
import { useApp } from '../session/context';

/**
 * dialog ระดับแอป ทับทุกจอ:
 * - S5 เซสชันหมดอายุ (ต้นแบบ `s_sess` — alert kind 'sess') ปุ่มเดียว "เข้าสู่ระบบ" → M1 ขั้น OTP เบอร์เดิม · คิวในเครื่องไม่หาย
 * - บังคับอัปเดต (426 — [DECISION — lead 30 พ.ย. 2569] รูปแบบเดียวกับ S5) ปุ่ม "อัปเดตแอป" เปิด `storeUrl` · ปิดไม่ได้
 */
export function SessionOverlay() {
  const { t } = useT();
  const { app, snap } = useApp();
  const o = snap.overlay;
  if (o?.kind === 'upgrade') {
    return (
      <AlertDialog
        visible
        testID="dialog-upgrade"
        title={t('upgrade.title')}
        body={t('upgrade.body')}
        buttons={[
          {
            label: t('upgrade.open'),
            bold: true,
            testID: 'dialog-upgrade-open',
            onPress: () => {
              if (o.storeUrl) void Linking.openURL(o.storeUrl).catch(() => undefined);
            },
          },
        ]}
      />
    );
  }
  if (o?.kind === 'sess') {
    return (
      <AlertDialog
        visible
        testID="dialog-sess"
        title={t('sess.title')}
        body={t('sess.body')}
        buttons={[
          {
            label: t('sess.login'),
            bold: true,
            testID: 'dialog-sess-login',
            onPress: () => void app.reloginFromS5(),
          },
        ]}
      />
    );
  }
  return null;
}
