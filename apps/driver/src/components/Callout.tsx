import { Pressable, StyleSheet, Text, View } from 'react-native';
import { radius, size, space, text, tone as toneOf, type Tone, iconSize } from '../theme';
import { Icon } from './Icon';
import type { IconName } from './icons.gen';

/** ไอคอนเริ่มต้นตามโทน (CO() ของต้นแบบ: err → circle-alert, warn → triangle-alert, อื่น → info) */
export function calloutIcon(k: Tone): IconName {
  return k === 'err' ? 'circle-alert' : k === 'warn' ? 'triangle-alert' : 'info';
}

/**
 * กล่องแจ้งบนสุดของเนื้อหา (`f.co` ของต้นแบบ — จอหนึ่งมีได้ 1 อัน: ส่ง callout เดียวต่อจอ)
 * margin 12 16 0 · padding 12/14 · มุม 12 · พื้น/สีตามโทน · ไอคอน 22 · หัว 600 · รายละเอียด 15 · ปุ่มข้อความขีดเส้นใต้
 */
export function Callout({
  tone,
  title,
  desc,
  action,
  onAction,
  icon,
}: {
  tone: Tone;
  title: string;
  desc?: string;
  action?: string;
  onAction?: () => void;
  icon?: IconName;
}) {
  const c = toneOf[tone];
  return (
    <View style={[s.box, { backgroundColor: c.bg }]} testID={`callout-${tone}`}>
      <Icon n={icon ?? calloutIcon(tone)} s={iconSize.lg} color={c.c} />
      <View style={s.body}>
        <Text style={[s.title, { color: c.c }]}>{title}</Text>
        {desc ? <Text style={[s.desc, { color: c.c }]}>{desc}</Text> : null}
      </View>
      {action ? (
        <Pressable accessibilityRole="button" onPress={onAction} style={s.act} hitSlop={HIT}>
          <Text style={[s.actText, { color: c.c }]}>{action}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

// ปุ่มข้อความสูง 40 (ต้นแบบ) + ขอบกด 4 บน/ล่าง = เป้าสัมผัส 48
const HIT = { top: space[4], bottom: space[4] };

const s = StyleSheet.create({
  box: {
    marginTop: space[12],
    marginHorizontal: space[16],
    paddingVertical: space[12],
    paddingHorizontal: space[14],
    borderRadius: radius.md,
    flexDirection: 'row',
    gap: space[10],
    alignItems: 'flex-start',
  },
  body: { flex: 1, gap: space[2] },
  title: { ...text.calloutTitle },
  desc: { ...text.calloutDesc },
  act: { minHeight: size.calloutAct, paddingHorizontal: space[6], justifyContent: 'center' },
  actText: { ...text.textButton, textDecorationLine: 'underline' },
});
