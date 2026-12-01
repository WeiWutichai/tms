import { useEffect, useState, type ReactNode } from 'react';
import {
  BackHandler,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useT } from '../i18n';
import { color, radius, size, space, text } from '../theme';
import { primaryLook, type PrimaryAction } from './BottomBar';

/** ตัวเลือกแบบวิทยุในแผ่นล่าง (`radio()` ของต้นแบบ): วง 22 กรอบ 2 (accent เมื่อเลือก / text3) จุดใน 12 */
export function SheetOption({
  label,
  desc,
  selected,
  onPress,
  testID,
}: {
  label: string;
  desc?: string;
  selected: boolean;
  onPress: () => void;
  testID?: string;
}) {
  const rc = selected ? color.accent : color.text3;
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={s.opt}
      testID={testID}
    >
      <View style={[s.radio, { borderColor: rc }]}>{selected ? <View style={s.dot} /> : null}</View>
      <View style={s.optMid}>
        <Text style={s.optLabel}>{label}</Text>
        {desc ? <Text style={s.optDesc}>{desc}</Text> : null}
      </View>
    </Pressable>
  );
}

/**
 * แผ่นล่าง (`f.sh` ของต้นแบบ): พื้นหลัง scrim กดเพื่อปิด · แผ่นขาวมุมบน 28 สูงไม่เกิน 86% · padding 8 0 28
 * ขีดจับ 36×4 สี muted · หัว 18/600 + คำอธิบาย text2 · ตัวเลือก (มีเส้นบน) · ปุ่มยืนยัน (กติกา P() เดียวกับแถบล่าง) + "ยกเลิก"
 * วางไว้ท้ายจอ (ชั้นบนสุด) — ปุ่มย้อนกลับของ Android ปิดแผ่น
 */
export function BottomSheet({
  visible,
  title,
  sub,
  children,
  ok,
  onClose,
  onBlocked,
}: {
  visible: boolean;
  title: string;
  sub?: string;
  children?: ReactNode;
  ok: PrimaryAction;
  onClose: () => void;
  onBlocked: (why: string) => void;
}) {
  const { t } = useT();
  useEffect(() => {
    if (!visible) return;
    const h = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => h.remove();
  }, [visible, onClose]);
  if (!visible) return null;
  const can = ok.ok ?? true;
  const look = primaryLook(can, ok.danger);
  return (
    <View style={s.scrim} testID="sheet">
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={onClose}
        accessibilityRole="button"
        accessibilityLabel={t('common.cancel')}
        testID="sheet-scrim"
      />
      <View style={s.sheet} accessibilityViewIsModal>
        <ScrollView bounces={false} contentContainerStyle={s.content}>
          <View style={s.handle} />
          <View style={s.head}>
            <Text style={s.title} accessibilityRole="header">
              {title}
            </Text>
            {sub ? <Text style={s.sub}>{sub}</Text> : null}
          </View>
          {children}
          <View style={s.foot}>
            <Pressable
              testID="sheet-ok"
              accessibilityRole="button"
              accessibilityState={{ disabled: !can }}
              accessibilityHint={can ? undefined : (ok.why ?? t('common.fillRequired'))}
              onPress={can ? ok.onPress : () => onBlocked(ok.why ?? t('common.fillRequired'))}
              style={[s.ok, { backgroundColor: look.bg }]}
            >
              <Text style={[s.okText, { color: look.fg }]}>{ok.label}</Text>
            </Pressable>
            <Pressable
              testID="sheet-cancel"
              accessibilityRole="button"
              onPress={onClose}
              style={s.cancel}
            >
              <Text style={s.cancelText}>{t('common.cancel')}</Text>
            </Pressable>
          </View>
        </ScrollView>
      </View>
    </View>
  );
}

/**
 * ช่องข้อความในแผ่นล่าง (`f.sh.hasText` ของต้นแบบ): padding 12 16 0 · ป้าย 14/500 text2 gap 6
 * textarea 3 บรรทัด padding 12/14 กรอบ line มุม 12 16px · โฟกัส = กรอบ accent + วง 3px accentFocus
 */
export function SheetTextArea({
  label,
  value,
  onChangeText,
  testID,
  maxLength,
}: {
  label: string;
  value: string;
  onChangeText: (v: string) => void;
  testID?: string;
  maxLength?: number;
}) {
  const [focus, setFocus] = useState(false);
  return (
    <View style={s.textWrap}>
      <Text style={s.textLabel}>{label}</Text>
      <View>
        {focus ? <View style={s.textRing} pointerEvents="none" /> : null}
        <TextInput
          testID={testID}
          accessibilityLabel={label}
          multiline
          numberOfLines={3}
          maxLength={maxLength}
          value={value}
          onChangeText={onChangeText}
          onFocus={() => setFocus(true)}
          onBlur={() => setFocus(false)}
          style={[s.textarea, focus && s.textareaFocus]}
          textAlignVertical="top"
        />
      </View>
    </View>
  );
}

/** กลุ่มตัวเลือกในแผ่นล่าง (เส้นบน lineSoft) */
export function SheetOptions({ children }: { children: ReactNode }) {
  return <View style={s.opts}>{children}</View>;
}

const s = StyleSheet.create({
  scrim: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: color.scrim,
    justifyContent: 'flex-end',
    zIndex: 8,
  },
  sheet: {
    width: '100%',
    maxHeight: size.sheetMax,
    backgroundColor: color.surface,
    borderTopLeftRadius: radius.sheet,
    borderTopRightRadius: radius.sheet,
  },
  content: { paddingTop: space[8], paddingBottom: space[28] },
  handle: {
    width: size.handle.w,
    height: size.handle.h,
    borderRadius: radius.handle,
    backgroundColor: color.muted,
    alignSelf: 'center',
    marginTop: space[4],
    marginBottom: space[8],
  },
  head: {
    paddingTop: space[4],
    paddingHorizontal: space[16],
    paddingBottom: space[12],
    gap: space[2],
  },
  title: { ...text.sheetTitle, color: color.text },
  sub: { ...text.sheetSub, color: color.text2 },
  opts: { borderTopWidth: 1, borderTopColor: color.lineSoft },
  opt: {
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
  radio: {
    width: size.radio,
    height: size.radio,
    borderRadius: radius.pill,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dot: {
    width: size.radioDot,
    height: size.radioDot,
    borderRadius: radius.pill,
    backgroundColor: color.accent,
  },
  optMid: { flex: 1 },
  optLabel: { ...text.rowTitle, color: color.text },
  optDesc: { ...text.optDesc, color: color.text2 },
  foot: { paddingTop: space[16], paddingHorizontal: space[16], gap: space[2] },
  ok: {
    height: size.primary,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  okText: { ...text.button },
  cancel: {
    minHeight: size.touch,
    paddingHorizontal: space[12],
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelText: { ...text.textButton, color: color.accent },
  textWrap: { paddingTop: space[12], paddingHorizontal: space[16], gap: space[6] },
  textLabel: { ...text.label, color: color.text2 },
  textarea: {
    ...text.body,
    minHeight: text.body.lineHeight * 3 + space[12] * 2,
    paddingVertical: space[12],
    paddingHorizontal: space[14],
    borderWidth: 1,
    borderColor: color.line,
    borderRadius: radius.md,
    backgroundColor: color.surface,
    color: color.text,
  },
  textareaFocus: { borderColor: color.accent },
  textRing: {
    position: 'absolute',
    top: -size.focusRing,
    left: -size.focusRing,
    right: -size.focusRing,
    bottom: -size.focusRing,
    borderRadius: radius.md + size.focusRing,
    borderWidth: size.focusRing,
    borderColor: color.accentFocus,
  },
});
