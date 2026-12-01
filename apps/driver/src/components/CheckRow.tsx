import { Pressable, StyleSheet, Text, View } from 'react-native';
import { color, iconSize, radius, size, space, text } from '../theme';
import { Icon } from './Icon';

/**
 * แถวช่องติ๊ก (`chk()` ของต้นแบบ — "จำเครื่องนี้ 30 วัน" ใน M1, ยอมรับ PDPA ใน M10)
 * แถวสูง ≥ 56 · padding 10/16 · gap 14 · พื้นขาว เส้นล่าง lineSoft · ช่อง 24 มุม 6 กรอบ 2
 * ติ๊ก = กรอบ+พื้น accent เครื่องหมายถูก 16 ขาว · ไม่ติ๊ก = กรอบ text3 พื้นขาว · ข้อความ 16 / 1.5
 */
export function CheckRow({
  label,
  checked,
  onToggle,
  testID,
}: {
  label: string;
  checked: boolean;
  onToggle: () => void;
  testID?: string;
}) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      onPress={onToggle}
      style={s.row}
      testID={testID}
    >
      <View
        style={[
          s.box,
          {
            borderColor: checked ? color.accent : color.text3,
            backgroundColor: checked ? color.accent : color.surface,
          },
        ]}
      >
        {checked ? <Icon n="check" s={iconSize.xs} color={color.onAccent} /> : null}
      </View>
      <Text style={s.label}>{label}</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  row: {
    minHeight: size.row,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[14],
    paddingVertical: space[10],
    paddingHorizontal: space[16],
    borderBottomWidth: 1,
    borderBottomColor: color.lineSoft,
    backgroundColor: color.surface,
  },
  box: {
    width: size.checkbox,
    height: size.checkbox,
    borderRadius: radius.xs,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  label: { ...text.checkLabel, flex: 1, color: color.text },
});
