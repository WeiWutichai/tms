import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { color, radius, size, space, text, iconSize } from '../theme';
import { Icon } from './Icon';
import type { IconName } from './icons.gen';
import { CountPill } from './StatusBadge';

/** หัวกลุ่มของรายการ (ต้นแบบ: padding 20 16 8 · 14/600 สี text3) */
export function SectionLabel({ children }: { children: string }) {
  return (
    <Text style={s.section} accessibilityRole="header">
      {children}
    </Text>
  );
}

/** กลุ่มแถว — เส้นบน lineSoft (แถวแต่ละแถวมีเส้นล่างเอง) */
export function ListGroup({ children }: { children: ReactNode }) {
  return <View style={s.group}>{children}</View>;
}

/**
 * แถวรายการ (me.links / เอกสาร / ใบจ่าย ในต้นแบบ): min-height 56 (สองบรรทัด 64) · padding 10/16 · gap 14 · พื้นขาว · เส้นล่าง lineSoft
 * ซ้าย: วงไอคอน 40 มุม 12 พื้น chip (ถ้ามี) · กลาง: ชื่อ 16/500 + บรรทัดรอง 14 text2 · ขวา: `right` / ตัวเลข / ลูกศร chevron-right 20 text3
 */
export function ListRow({
  title,
  sub,
  icon,
  right,
  count,
  chevron,
  onPress,
  testID,
}: {
  title: string;
  sub?: string;
  icon?: IconName;
  right?: ReactNode;
  count?: number;
  chevron?: boolean;
  onPress?: () => void;
  testID?: string;
}) {
  const body = (
    <>
      {icon ? (
        <View style={s.iconBox}>
          <Icon n={icon} s={iconSize.lg} color={color.text2} />
        </View>
      ) : null}
      <View style={s.mid}>
        <Text style={s.title}>{title}</Text>
        {sub ? <Text style={s.sub}>{sub}</Text> : null}
      </View>
      {right}
      {count ? <CountPill n={count} /> : null}
      {chevron ? <Icon n="chevron-right" s={iconSize.md} color={color.text3} /> : null}
    </>
  );
  const style = [s.row, sub || icon ? s.tall : null];
  return onPress ? (
    <Pressable accessibilityRole="button" onPress={onPress} style={style} testID={testID}>
      {body}
    </Pressable>
  ) : (
    <View style={style} testID={testID}>
      {body}
    </View>
  );
}

const s = StyleSheet.create({
  section: {
    ...text.section,
    color: color.text3,
    paddingTop: space[20],
    paddingHorizontal: space[16],
    paddingBottom: space[8],
  },
  group: { borderTopWidth: 1, borderTopColor: color.lineSoft },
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
  tall: { minHeight: size.rowTall },
  iconBox: {
    width: size.iconBox,
    height: size.iconBox,
    borderRadius: radius.md,
    backgroundColor: color.chip,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mid: { flex: 1 },
  title: { ...text.rowTitle, color: color.text },
  sub: { ...text.rowSub, color: color.text2, fontVariant: ['tabular-nums'] },
});
