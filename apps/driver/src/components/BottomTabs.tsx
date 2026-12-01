import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useT, type MessageKey } from '../i18n';
import { color, radius, size, space, text, iconSize } from '../theme';
import { Icon } from './Icon';
import type { IconName } from './icons.gen';

/** แท็บล่าง 4 ปุ่มตาม `TABS` ของต้นแบบ */
export const TABS = [
  { key: 'home', label: 'tab.home', icon: 'clipboard-list' },
  { key: 'issue', label: 'tab.issue', icon: 'triangle-alert' },
  { key: 'adv', label: 'tab.adv', icon: 'wallet' },
  { key: 'me', label: 'tab.me', icon: 'user-round' },
] as const satisfies readonly { key: string; label: MessageKey; icon: IconName }[];

export type TabKey = (typeof TABS)[number]['key'];

/**
 * แถบแท็บล่าง: grid 4 ช่อง · พื้นขาว · เส้นบน lineSoft · padding 6 4 24 (24 = ขอบล่างจอในต้นแบบ — ใช้ safe area ถ้ามากกว่า)
 * ปุ่ม min-height 56 · ไอคอน 22 บนพื้นมน 64×32 (accentSoft เมื่อเลือก) · ข้อความ 13 (600 เมื่อเลือก / 500) สี accent / text2
 */
export function BottomTabs({
  current,
  onChange,
  bottomInset = 0,
}: {
  current: TabKey;
  onChange: (k: TabKey) => void;
  bottomInset?: number;
}) {
  const { t } = useT();
  return (
    <View
      style={[s.bar, { paddingBottom: Math.max(bottomInset, space[24]) }]}
      accessibilityRole="tablist"
      testID="bottom-tabs"
    >
      {TABS.map((tab) => {
        const on = tab.key === current;
        const c = on ? color.accent : color.text2;
        return (
          <Pressable
            key={tab.key}
            testID={`tab-${tab.key}`}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            onPress={() => onChange(tab.key)}
            style={s.tab}
          >
            <View style={[s.pill, on && s.pillOn]}>
              <Icon n={tab.icon} s={iconSize.lg} color={c} />
            </View>
            <Text style={[on ? text.tabOn : text.tab, { color: c }]}>{t(tab.label)}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const s = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    backgroundColor: color.surface,
    borderTopWidth: 1,
    borderTopColor: color.lineSoft,
    paddingTop: space[6],
    paddingHorizontal: space[4],
  },
  tab: {
    flex: 1,
    minHeight: size.tab,
    alignItems: 'center',
    justifyContent: 'center',
    gap: space[4],
  },
  pill: {
    width: size.tabPill.w,
    height: size.tabPill.h,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pillOn: { backgroundColor: color.accentSoft },
});
