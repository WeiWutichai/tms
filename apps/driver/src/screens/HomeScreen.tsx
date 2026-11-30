import { StyleSheet, View } from 'react-native';
import { AppBar } from '../components/AppBar';
import { useT } from '../i18n';
import { color } from '../theme';

/**
 * M2 งานวันนี้ — ตอนนี้เป็นแค่ปลายทางของ M1/M10 (P2D-ST3-T02: "ไม่ผ่าน M10 ไม่เห็น M2")
 * เนื้อหาจอ (รายการงาน / เปลี่ยนรถ / S1 / S2) = P2D-ST3-T03
 */
export function HomeScreen() {
  const { t } = useT();
  return (
    <View style={s.root} testID="screen-home">
      <AppBar title={t('home.title')} />
    </View>
  );
}

const s = StyleSheet.create({ root: { flex: 1, backgroundColor: color.screenBg } });
