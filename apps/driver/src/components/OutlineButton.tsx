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
  grow,
}: {
  label: string;
  icon?: IconName;
  onPress: () => void;
  testID?: string;
  /** เต็มช่อง (ปุ่ม นำทาง / โทร ใน M3 วางเป็น grid 2 คอลัมน์) */
  grow?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={[s.btn, grow && s.grow]}
      testID={testID}
    >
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
  grow: { flex: 1, alignSelf: 'stretch' },
  text: { ...text.textButton, color: color.accent },
});
