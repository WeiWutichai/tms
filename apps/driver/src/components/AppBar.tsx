import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useT } from '../i18n';
import { color, radius, size, space, text, iconSize } from '../theme';
import { Icon } from './Icon';
import type { IconName } from './icons.gen';

/** สถานะไอคอน sync (ต้นแบบ `sync`): มีรายการค้าง → cloud-upload สี warn + ตัวเลข · ออนไลน์ → cloud ok (ต้นแบบ cloud-check ไม่มีใน lucide 0.460.0) · ออฟไลน์ → cloud-off text3 */
export type SyncState = { pending: number; online: boolean; onPress: () => void };

export function syncLook(x: { pending: number; online: boolean }): { icon: IconName; c: string } {
  if (x.pending) return { icon: 'cloud-upload', c: color.warn };
  return x.online ? { icon: 'cloud', c: color.ok } : { icon: 'cloud-off', c: color.text3 };
}

/**
 * แถบหัว (`AB()` ของต้นแบบ): สูง 56 · พื้นขาว · เส้นล่าง lineSoft · ลำดับ ย้อนกลับ | ชื่อ | ปุ่มข้อความ | กระดิ่ง | sync
 * ชื่อ 18/600 ตัดท้าย · padding-left ของชื่อ 4 (มีปุ่มย้อน) / 16 · ปุ่มไอคอน 48×48
 */
export function AppBar({
  title,
  onBack,
  action,
  bell,
  sync,
}: {
  title: string;
  onBack?: () => void;
  action?: { label: string; onPress: () => void };
  bell?: { count: number; onPress: () => void };
  sync?: SyncState;
}) {
  const { t } = useT();
  const sl = sync ? syncLook(sync) : null;
  return (
    <View style={s.bar} testID="app-bar">
      {onBack ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('common.back')}
          onPress={onBack}
          style={s.iconBtn}
          testID="app-bar-back"
        >
          <Icon n="arrow-left" s={iconSize.xl} color={color.text} />
        </Pressable>
      ) : null}
      <Text
        style={[s.title, { paddingLeft: onBack ? space[4] : space[16] }]}
        numberOfLines={1}
        accessibilityRole="header"
      >
        {title}
      </Text>
      {action ? (
        <Pressable accessibilityRole="button" onPress={action.onPress} style={s.textBtn}>
          <Text style={s.textBtnText}>{action.label}</Text>
        </Pressable>
      ) : null}
      {bell ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('common.notifications')}
          accessibilityValue={bell.count ? { text: String(bell.count) } : undefined}
          onPress={bell.onPress}
          style={s.iconBtn}
          testID="app-bar-bell"
        >
          <Icon n="bell" s={iconSize.lg} color={color.text} />
          {bell.count ? (
            <View style={[s.count, s.bellCount]}>
              <Text style={s.countText}>{bell.count}</Text>
            </View>
          ) : null}
        </Pressable>
      ) : null}
      {sync && sl ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('common.syncQueue')}
          accessibilityValue={sync.pending ? { text: String(sync.pending) } : undefined}
          onPress={sync.onPress}
          style={s.iconBtn}
          testID="app-bar-sync"
        >
          <Icon n={sl.icon} s={iconSize.lg} color={sl.c} />
          {sync.pending ? (
            <View style={[s.count, s.syncCount]}>
              <Text style={s.countText}>{sync.pending}</Text>
            </View>
          ) : null}
        </Pressable>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  bar: {
    height: size.appBar,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[2],
    paddingHorizontal: space[4],
    backgroundColor: color.surface,
    borderBottomWidth: 1,
    borderBottomColor: color.lineSoft,
  },
  iconBtn: {
    width: size.touch,
    height: size.touch,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { ...text.appBar, flex: 1, minWidth: 0, color: color.text, fontVariant: ['tabular-nums'] },
  textBtn: {
    minHeight: size.touch,
    paddingHorizontal: space[12],
    justifyContent: 'center',
    flexShrink: 0,
  },
  textBtnText: { ...text.textButton, color: color.accent },
  count: {
    position: 'absolute',
    top: space[7],
    minWidth: size.count,
    height: size.count,
    paddingHorizontal: space[5],
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bellCount: { right: space[7], backgroundColor: color.err },
  syncCount: { right: space[5], backgroundColor: color.warn },
  countText: { ...text.count, color: color.onAccent, fontVariant: ['tabular-nums'] },
});
