import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useT } from '../i18n';
import { color, radius, size, space, text } from '../theme';
import { Icon } from './Icon';
import type { IconName } from './icons.gen';

/**
 * ปุ่มหลัก ตาม `P(l, i, fn, ok, why, red)` ของต้นแบบ: กดได้ = พื้น accent (หรือ err ถ้า danger) ตัวอักษรขาว
 * กดไม่ได้ = พื้น lineSoft ตัวอักษร text3 แต่ยังกดได้ — กดแล้วแจ้งเหตุผล (`why`, ค่าเริ่ม "กรอกข้อมูลให้ครบ") แทนการทำงาน
 */
export type PrimaryAction = {
  label: string;
  icon?: IconName;
  onPress: () => void;
  ok?: boolean;
  why?: string;
  danger?: boolean;
  testID?: string;
};
export type SecondaryAction = { label: string; onPress: () => void; danger?: boolean };

export function primaryLook(ok: boolean, danger?: boolean): { bg: string; fg: string } {
  if (!ok) return { bg: color.lineSoft, fg: color.text3 };
  return { bg: danger ? color.err : color.accent, fg: color.onAccent };
}

/** padding-bottom ของแถบ: มีแท็บล่างต่อ = 12 · ไม่มี = 28 (ต้นแบบ BAR pb) — เครื่องที่มี gesture bar ใช้ safe area ถ้ามากกว่า */
export const BAR_PB = { withTabs: 12, alone: 28 } as const;

/**
 * แถบปุ่มล่าง (`f.bar` ของต้นแบบ): พื้นขาว · เส้นบน lineSoft · padding 12 16 pb · gap 2
 * ปุ่มหลัก สูง 56 (DR-05) มุม 999 ไอคอน 20 + 16/600 · ปุ่มรอง = ปุ่มข้อความ min-height 48 16/600 สี accent (หรือ err)
 * `onBlocked(why)` = แสดงเหตุผลเมื่อกดปุ่มหลักตอนยังกดไม่ได้ (ปกติส่ง say ของ toast)
 */
export function BottomBar({
  primary,
  secondary,
  onBlocked,
  withTabs = false,
}: {
  primary?: PrimaryAction;
  secondary?: SecondaryAction;
  onBlocked: (why: string) => void;
  withTabs?: boolean;
}) {
  const { t } = useT();
  const inset = useSafeAreaInsets().bottom;
  const pb = withTabs ? BAR_PB.withTabs : Math.max(inset, BAR_PB.alone);
  const ok = primary?.ok ?? true;
  const look = primaryLook(ok, primary?.danger);
  return (
    <View style={[s.bar, { paddingBottom: pb }]} testID="bottom-bar">
      {primary ? (
        <Pressable
          testID={primary.testID ?? 'bottom-bar-primary'}
          accessibilityRole="button"
          accessibilityState={{ disabled: !ok }}
          accessibilityHint={ok ? undefined : (primary.why ?? t('common.fillRequired'))}
          onPress={ok ? primary.onPress : () => onBlocked(primary.why ?? t('common.fillRequired'))}
          style={[s.primary, { backgroundColor: look.bg }]}
        >
          <Icon n={primary.icon ?? 'check'} s={20} color={look.fg} />
          <Text style={[s.primaryText, { color: look.fg }]}>{primary.label}</Text>
        </Pressable>
      ) : null}
      {secondary ? (
        <Pressable
          testID="bottom-bar-secondary"
          accessibilityRole="button"
          onPress={secondary.onPress}
          style={s.secondary}
        >
          <Text style={[s.secondaryText, { color: secondary.danger ? color.err : color.accent }]}>
            {secondary.label}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  bar: {
    backgroundColor: color.surface,
    borderTopWidth: 1,
    borderTopColor: color.lineSoft,
    paddingTop: space[12],
    paddingHorizontal: space[16],
    gap: space[2],
  },
  primary: {
    height: size.primary,
    borderRadius: radius.pill,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space[8],
  },
  primaryText: { ...text.button },
  secondary: { minHeight: size.touch, alignItems: 'center', justifyContent: 'center' },
  secondaryText: { ...text.button },
});
