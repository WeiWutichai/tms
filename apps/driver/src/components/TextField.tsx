import { useId, useState } from 'react';
import { StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native';
import { color, radius, size, space, text } from '../theme';

/**
 * ช่องกรอก (ต้นแบบ: label 14/500 text2 · gap 6 · กล่องสูง 52 padding 0 14 กรอบ line มุม 12 พื้นขาว 16px
 * โฟกัส = กรอบ accent + วง 3px accentFocus · ข้อความช่วย 14 text3) · `prefix` = ช่องหน้า เช่น +66 (เส้นคั่น lineSoft)
 */
export function TextField({
  label,
  hint,
  prefix,
  testID,
  style,
  onFocus,
  onBlur,
  ...input
}: TextInputProps & { label?: string; hint?: string; prefix?: string }) {
  const [focus, setFocus] = useState(false);
  const id = useId();
  return (
    <View style={s.field}>
      {label ? (
        <Text style={s.label} nativeID={`${id}-label`}>
          {label}
        </Text>
      ) : null}
      <View>
        {focus ? (
          <View
            style={s.ring}
            pointerEvents="none"
            testID={testID ? `${testID}-ring` : undefined}
          />
        ) : null}
        <View style={[s.box, focus && s.boxFocus]}>
          {prefix ? (
            <View style={s.prefix}>
              <Text style={s.prefixText}>{prefix}</Text>
            </View>
          ) : null}
          <TextInput
            testID={testID}
            accessibilityLabel={label}
            accessibilityLabelledBy={label ? `${id}-label` : undefined}
            placeholderTextColor={color.text3}
            {...input}
            onFocus={(e) => {
              setFocus(true);
              onFocus?.(e);
            }}
            onBlur={(e) => {
              setFocus(false);
              onBlur?.(e);
            }}
            style={[s.input, style]}
          />
        </View>
      </View>
      {hint ? <Text style={s.hint}>{hint}</Text> : null}
    </View>
  );
}

const RING = size.focusRing;
const s = StyleSheet.create({
  field: { gap: space[6] },
  label: { ...text.label, color: color.text2 },
  box: {
    flexDirection: 'row',
    height: size.input,
    borderWidth: 1,
    borderColor: color.line,
    borderRadius: radius.md,
    backgroundColor: color.surface,
    overflow: 'hidden',
  },
  boxFocus: { borderColor: color.accent },
  // box-shadow 0 0 0 3px accentFocus = วงนอกกรอบ 3px (RN ไม่มี spread shadow)
  ring: {
    position: 'absolute',
    top: -RING,
    left: -RING,
    right: -RING,
    bottom: -RING,
    borderWidth: RING,
    borderColor: color.accentFocus,
    borderRadius: radius.md + RING,
  },
  prefix: {
    justifyContent: 'center',
    paddingHorizontal: space[14],
    borderRightWidth: 1,
    borderRightColor: color.lineSoft,
  },
  prefixText: {
    ...text.body,
    lineHeight: undefined,
    fontFamily: text.label.fontFamily,
    color: color.text2,
    fontVariant: ['tabular-nums'],
  },
  input: {
    flex: 1,
    minWidth: 0,
    paddingHorizontal: space[14],
    paddingVertical: 0,
    ...text.body,
    lineHeight: undefined,
    color: color.text,
    fontVariant: ['tabular-nums'],
  },
  hint: { ...text.caption, color: color.text3 },
});
