import { Pressable, StyleSheet, Text } from 'react-native';
import { color, radius, size, space, text, iconSize } from '../theme';
import { Icon } from './Icon';
import type { IconName } from './icons.gen';

/** ปุ่มขอบ (ต้นแบบ "ถ่ายรูป" / "เริ่มใหม่"): สูง 48 · padding 0 16 · กรอบ accentFocus · พื้นขาว · ไอคอน 20 + 15/600 สี accent */
export function OutlineButton({
  label,
  icon,
  onPress,
  testID,
}: {
  label: string;
  icon?: IconName;
  onPress: () => void;
  testID?: string;
}) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={s.btn} testID={testID}>
      {icon ? <Icon n={icon} s={iconSize.md} color={color.accent} /> : null}
      <Text style={s.text}>{label}</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  btn: {
    height: size.touch,
    paddingHorizontal: space[16],
    borderWidth: 1,
    borderColor: color.accentFocus,
    borderRadius: radius.pill,
    backgroundColor: color.surface,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space[8],
    alignSelf: 'flex-start',
  },
  text: { ...text.textButton, color: color.accent },
});
