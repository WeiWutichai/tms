import { Pressable, StyleSheet, Text, View } from 'react-native';
import { color, radius, shadow, size, space, text } from '../theme';

/**
 * ตัวเลือกแบบแบ่งส่วน (`seg()` ของต้นแบบ): กรอบ padding 3 gap 2 พื้น chip มุม 999
 * ปุ่ม min-height 42 min-width 64 padding 0 12 · เลือก = พื้นขาว + เงา 0 1 3 .16 + สี accent (หรือสีเฉพาะตัวเลือก `colors`) · ไม่เลือก = text2
 */
export function Segmented<K extends string>({
  options,
  value,
  onChange,
  colors,
  testID,
}: {
  options: readonly (readonly [K, string])[];
  value: K | '';
  onChange: (k: K) => void;
  colors?: Partial<Record<K, string>>;
  testID?: string;
}) {
  return (
    <View style={s.box} accessibilityRole="radiogroup" testID={testID}>
      {options.map(([k, l]) => {
        const on = value === k;
        return (
          <Pressable
            key={k}
            testID={testID ? `${testID}-${k}` : undefined}
            accessibilityRole="radio"
            accessibilityState={{ selected: on }}
            onPress={() => onChange(k)}
            style={[s.btn, on && s.on]}
          >
            <Text style={[s.text, { color: on ? (colors?.[k] ?? color.accent) : color.text2 }]}>
              {l}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const s = StyleSheet.create({
  box: {
    flexDirection: 'row',
    alignSelf: 'flex-start',
    padding: space[3],
    gap: space[2],
    backgroundColor: color.chip,
    borderRadius: radius.pill,
    flexShrink: 0,
  },
  btn: {
    minHeight: size.seg,
    minWidth: size.segMin,
    paddingHorizontal: space[12],
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  on: { backgroundColor: color.surface, ...shadow.seg },
  text: { ...text.seg },
});
