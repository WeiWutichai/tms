import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppBar } from '../components/AppBar';
import { BottomTabs, type TabKey } from '../components/BottomTabs';
import { useT } from '../i18n';
import type { RootStackParamList } from '../navigation/types';
import { color, space, text } from '../theme';

type Nav = NativeStackNavigationProp<RootStackParamList>;

/**
 * ปลายทางชั่วคราวของจอที่อยู่ในงานถัดไปของ plan/14 (M17 คิวส่งข้อมูล P2D-ST3-T04 · M18 ข้อความ P2D-ST6-T02 · M12/M14/M16 P2D-ST4 ·
 * แท็บ แจ้งปัญหา/เบิกเงิน/ของฉัน P2D-ST5/ST6) — แถบหัว + ข้อความกลางจอแบบ empty state ของต้นแบบ · ไม่มีปุ่มทำงาน
 * [DECISION — lead 1 ธ.ค. 2569, ย้อนได้] spec/12 §3 P2D-ST3-T03 — ถูกแทนด้วยจอจริงทีละงาน
 */
export function SoonScreen() {
  const { t } = useT();
  const nav = useNavigation<Nav>();
  const { title, params, tab } = useRoute<RouteProp<RootStackParamList, 'Soon'>>().params;
  const inset = useSafeAreaInsets().bottom;
  const go = (k: TabKey) => {
    if (k === 'home') nav.popToTop();
    else if (k === 'me')
      nav.replace('Me'); // M9 (P2D-ST6-T01)
    else if (k !== tab) nav.setParams({ title: `tab.${k}`, tab: k });
  };
  return (
    <View style={s.root} testID="screen-soon">
      <AppBar title={t(title, params)} onBack={tab ? undefined : () => nav.goBack()} />
      <View style={s.body}>
        <Text style={s.text}>{t('ph.body')}</Text>
      </View>
      {tab ? <BottomTabs current={tab} onChange={go} bottomInset={inset} /> : null}
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.screenBg },
  body: { flex: 1, paddingVertical: space[56], paddingHorizontal: space[24], alignItems: 'center' },
  text: { ...text.body, color: color.text2, textAlign: 'center' },
});
