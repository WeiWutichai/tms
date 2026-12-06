import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useState, type ReactNode } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import type { TabKey } from '../../components/BottomTabs';
import { OutlineButton } from '../../components/OutlineButton';
import type { T } from '../../i18n';
import type { RootStackParamList } from '../../navigation/types';
import { color, radius, size, space, text } from '../../theme';

type Nav = NativeStackNavigationProp<RootStackParamList>;

/** แท็บล่าง (TABS ของต้นแบบ): งาน → M2 · แจ้งปัญหา → M6 · เบิกเงิน → M8 · ของฉัน → (งานถัดไป P2D-ST6-T01) */
export function goTab(nav: Nav, k: TabKey, current: TabKey | null): void {
  if (k === current) return;
  if (k === 'home') nav.popToTop();
  else if (k === 'issue') nav.navigate('Issue');
  else if (k === 'adv') nav.navigate('Adv');
  else nav.navigate('Soon', { title: 'tab.me', tab: 'me' });
}

/** หัวกลุ่ม + ป้ายขวา (ต้นแบบ "รูปประกอบ | บังคับ": padding 20 16 8 · 14/600 · ขวาสีตามบังคับ) */
export function SectionHead({
  label,
  right,
  rightColor,
}: {
  label: string;
  right?: string;
  rightColor?: string;
}) {
  return (
    <View style={s.head}>
      <Text style={s.headText} accessibilityRole="header">
        {label}
      </Text>
      {right ? (
        <Text style={[s.headText, { color: rightColor ?? color.text3 }]}>{right}</Text>
      ) : null}
    </View>
  );
}

/** กล่องเนื้อหาพื้นขาว (ต้นแบบ: เส้นบน/ล่าง lineSoft · padding 12 16 · gap 12) */
export function Box({ children, gap = space[12] }: { children: ReactNode; gap?: number }) {
  return <View style={[s.box, { gap }]}>{children}</View>;
}

/** แถว key–value (ต้นแบบ r.k / r.v: min-height 56 · ซ้าย text2 · ขวา tabular) */
export function KvRow({
  k,
  v,
  strong,
  valueColor,
  testID,
}: {
  k: string;
  v: string;
  strong?: boolean;
  valueColor?: string;
  testID?: string;
}) {
  return (
    <View style={s.kv} testID={testID}>
      <Text style={s.kvK}>{k}</Text>
      <Text style={[strong ? s.kvVStrong : s.kvV, valueColor ? { color: valueColor } : null]}>
        {v}
      </Text>
    </View>
  );
}

/** รูปย่อ 72×72 มุม 10 พื้น text2 + เวลาถ่าย (ต้นแบบ ph.t) แล้วปุ่ม "ถ่ายรูป" — เลื่อนแนวนอน */
export function PhotoStrip({
  times,
  label,
  onAdd,
  testID,
}: {
  times: string[];
  label: string;
  onAdd: () => void;
  testID?: string;
}) {
  return (
    <ScrollView horizontal contentContainerStyle={s.strip} testID={testID}>
      {times.map((t, i) => (
        <View key={i} style={s.thumb} testID={testID ? `${testID}-photo` : undefined}>
          <Text style={s.thumbText}>{t}</Text>
        </View>
      ))}
      <OutlineButton
        icon="camera"
        label={label}
        onPress={onAdd}
        testID={testID ? `${testID}-add` : undefined}
      />
    </ScrollView>
  );
}

/** ช่องข้อความหลายบรรทัด (ต้นแบบ textarea rows=3: padding 12 14 · กรอบ line มุม 12 · โฟกัส accent + วง 3px) */
export function TextArea({
  value,
  onChangeText,
  placeholder,
  maxLength,
  testID,
}: {
  value: string;
  onChangeText: (v: string) => void;
  placeholder?: string;
  maxLength?: number;
  testID?: string;
}) {
  const [focus, setFocus] = useState(false);
  return (
    <View>
      {focus ? <View style={s.ring} pointerEvents="none" /> : null}
      <TextInput
        testID={testID}
        multiline
        numberOfLines={3}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        accessibilityLabel={placeholder}
        placeholderTextColor={color.text3}
        maxLength={maxLength}
        onFocus={() => setFocus(true)}
        onBlur={() => setFocus(false)}
        style={[s.area, focus && s.areaFocus]}
        textAlignVertical="top"
      />
    </View>
  );
}

/** ระยะท้ายเนื้อหา (ต้นแบบ `<div style="height:16px">`) */
export function EndGap() {
  return <View style={s.end} />;
}

const p2 = (n: number) => String(n).padStart(2, '0');

/** HH:MM ตามเวลาเครื่อง (= เวลาไทย) */
export function hhmm(ms: number): string {
  const d = new Date(ms);
  return `${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

/** "4 พ.ย. 2569" */
export function thaiDate(t: T, ms: number): string {
  const d = new Date(ms);
  return t('date.dmy', {
    d: d.getDate(),
    m: t(`month.${d.getMonth() + 1}` as 'month.1'),
    y: d.getFullYear() + 543,
  });
}

/** "วันนี้ 07:02 น." / "เมื่อวาน 18:40 น." / "2 พ.ย. 18:40 น." (ต้นแบบ odoNote / รายการค่าใช้จ่าย) */
export function whenText(t: T, iso: string, now: number = Date.now()): string {
  const ms = Date.parse(iso);
  const day = (x: number) => new Date(x).toDateString();
  const time = hhmm(ms);
  if (day(ms) === day(now)) return t('date.today', { time });
  if (day(ms) === day(now - 86_400_000)) return t('date.yesterday', { time });
  const d = new Date(ms);
  return t('date.dayTime', {
    d: d.getDate(),
    m: t(`month.${d.getMonth() + 1}` as 'month.1'),
    time,
  });
}

const s = StyleSheet.create({
  head: {
    paddingTop: space[20],
    paddingHorizontal: space[16],
    paddingBottom: space[8],
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  headText: { ...text.section, color: color.text3 },
  box: {
    backgroundColor: color.surface,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: color.lineSoft,
    paddingVertical: space[12],
    paddingHorizontal: space[16],
  },
  kv: {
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
  kvK: { ...text.body, flex: 1, color: color.text2 },
  kvV: { ...text.rowTitle, color: color.text, textAlign: 'right', fontVariant: ['tabular-nums'] },
  kvVStrong: {
    ...text.button,
    color: color.text,
    textAlign: 'right',
    fontVariant: ['tabular-nums'],
  },
  strip: { flexDirection: 'row', gap: space[8], alignItems: 'center', paddingVertical: space[2] },
  thumb: {
    width: size.thumb,
    height: size.thumb,
    borderRadius: radius.sm,
    backgroundColor: color.text2,
    justifyContent: 'flex-end',
    padding: space[5],
  },
  thumbText: { ...text.thumb, color: color.onAccent, fontVariant: ['tabular-nums'] },
  area: {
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
  areaFocus: { borderColor: color.accent },
  ring: {
    position: 'absolute',
    top: -size.focusRing,
    left: -size.focusRing,
    right: -size.focusRing,
    bottom: -size.focusRing,
    borderRadius: radius.md + size.focusRing,
    borderWidth: size.focusRing,
    borderColor: color.accentFocus,
  },
  end: { height: space[16] },
});
