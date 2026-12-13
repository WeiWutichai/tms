import type { ReactNode } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { BottomSheet } from '../../components/BottomSheet';
import { Callout } from '../../components/Callout';
import { Icon } from '../../components/Icon';
import type { IconName } from '../../components/icons.gen';
import { OutlineButton } from '../../components/OutlineButton';
import { useT } from '../../i18n';
import type { Shot } from '../../media/pipeline';
import { useApp } from '../../session/context';
import { color, iconSize, radius, size, space, text } from '../../theme';
import { hhmm } from './model';

/**
 * ชิ้นส่วนของจองานหน้างาน (P2D-ST4) — ค่าตามต้นแบบ TMS Driver App.dc.html (ld / wt / pd / fl / dn / en)
 */

/** หัวจอ (ld/wt/fl): พื้นขาว padding 14 16 เส้นล่าง · ชื่อ 17/600 + บรรทัดรอง 14 text2 */
export function HeadBlock({
  title,
  sub,
  right,
  children,
}: {
  title: string;
  sub?: string;
  right?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <View style={s.head}>
      <View style={s.headRow}>
        <View style={s.flex}>
          <Text style={s.headTitle}>{title}</Text>
          {sub ? <Text style={s.headSub}>{sub}</Text> : null}
        </View>
        {right}
      </View>
      {children}
    </View>
  );
}

/** หัวขั้น `step(n, done)`: วง 24 (เสร็จ = accent + ถูก 14 / ยัง = chip + เลข 13/600) + ชื่อ 14/600 text2 · padding 20 16 8 */
export function StepHead({
  n,
  done,
  label,
  testID,
}: {
  n: number;
  done: boolean;
  label: string;
  testID?: string;
}) {
  return (
    <View style={s.step} testID={testID} accessibilityState={{ checked: done }}>
      <View style={[s.stepDot, { backgroundColor: done ? color.accent : color.chip }]}>
        {done ? (
          <Icon n="check" s={iconSize.badge} color={color.onAccent} />
        ) : (
          <Text style={s.stepNum}>{n}</Text>
        )}
      </View>
      <Text style={s.stepLabel}>{label}</Text>
    </View>
  );
}

/** กล่องขาว (padding 12 16 · gap 12 · เส้นบน/ล่าง) */
export function Block({ children, testID }: { children: ReactNode; testID?: string }) {
  return (
    <View style={s.block} testID={testID}>
      {children}
    </View>
  );
}

/** รูปย่อ 72 มุม 10 + เวลาที่ถ่าย 12px มุมล่าง (ชิ้นเดียวกับใน `photos()` — ใช้เดี่ยวได้ เช่น รูปหน้าปัดของ M16) */
export function PhotoThumb({ shot, testID }: { shot: Shot; testID?: string }) {
  return (
    <View style={s.thumb} testID={testID}>
      <Image source={{ uri: shot.uri }} style={StyleSheet.absoluteFill} />
      <Text style={s.thumbTime}>{hhmm(shot.takenAt)}</Text>
    </View>
  );
}

/** แถบรูป (`photos()`): รูปย่อ 72 มุม 10 + เวลาที่ถ่าย 12px มุมล่าง · ปุ่มขอบ "ถ่ายรูป" */
export function PhotoStrip({
  shots,
  onAdd,
  addLabel,
  testID,
}: {
  shots: readonly Shot[];
  onAdd: () => void;
  addLabel?: string;
  testID?: string;
}) {
  const { t } = useT();
  return (
    <ScrollView
      horizontal
      contentContainerStyle={s.strip}
      testID={testID}
      keyboardShouldPersistTaps="handled"
    >
      {shots.map((p) => (
        <PhotoThumb key={p.clientDocumentId} shot={p} testID={`${testID ?? 'photo'}-thumb`} />
      ))}
      <OutlineButton
        icon="camera"
        label={addLabel ?? t('photo.add')}
        onPress={onAdd}
        testID={testID ? `${testID}-add` : undefined}
      />
    </ScrollView>
  );
}

/**
 * แถวจำนวน (ld.items / pd.items / fl.items): ชื่อ 16/500 + บรรทัดรอง 14 · ปุ่ม − / + 48 กรอบ line มุม 12 · ตัวเลข 18/600 กว้างอย่างน้อย 44
 * ตัวเลขพิมพ์แก้ได้ (plan/14 P2D-ST4-T02 "+/− และพิมพ์") · `editable=false` = ไม่มีปุ่ม (fl โหมดส่งไม่สำเร็จ)
 */
export function QtyRow({
  name,
  sub,
  value,
  valueColor,
  onChange,
  max,
  editable = true,
  testID,
}: {
  name: string;
  sub: string;
  value: number;
  valueColor?: string;
  onChange?: (n: number) => void;
  max?: number;
  editable?: boolean;
  testID?: string;
}) {
  const { t } = useT();
  const clamp = (n: number) => Math.max(0, max === undefined ? n : Math.min(max, n));
  return (
    <View style={s.qtyRow} testID={testID}>
      <View style={s.flexMin}>
        <Text style={s.rowTitle}>{name}</Text>
        <Text style={s.rowSub}>{sub}</Text>
      </View>
      {editable ? (
        <View style={s.qtyCtl}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('qty.dec')}
            style={s.qtyBtn}
            onPress={() => onChange?.(clamp(value - 1))}
            testID={testID ? `${testID}-dec` : undefined}
          >
            <Icon n="minus" s={iconSize.md} color={color.text} />
          </Pressable>
          <TextInput
            value={String(value)}
            onChangeText={(v) => {
              const n = Number(v.replace(/[^0-9.]/g, ''));
              if (Number.isFinite(n)) onChange?.(clamp(n));
            }}
            keyboardType="decimal-pad"
            selectTextOnFocus
            style={[s.qtyNum, { color: valueColor ?? color.text }]}
            testID={testID ? `${testID}-q` : undefined}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('qty.inc')}
            style={s.qtyBtn}
            onPress={() => onChange?.(clamp(value + 1))}
            testID={testID ? `${testID}-inc` : undefined}
          >
            <Icon n="plus" s={iconSize.md} color={color.text} />
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

/** แถวสแกน (ld / pd): วงไอคอน 40 + ชื่อ/สถานะ + ปุ่มขอบ "สแกน" */
export function ScanRow({
  icon,
  title,
  sub,
  onScan,
  testID,
}: {
  icon: IconName;
  title: string;
  sub: string;
  onScan: () => void;
  testID?: string;
}) {
  const { t } = useT();
  return (
    <View style={s.row}>
      <View style={s.iconBox}>
        <Icon n={icon} s={iconSize.lg} color={color.text2} />
      </View>
      <View style={s.flex}>
        <Text style={s.rowTitle}>{title}</Text>
        <Text style={s.rowSub}>{sub}</Text>
      </View>
      <OutlineButton label={t('scan.btn')} onPress={onScan} testID={testID} />
    </View>
  );
}

/** แถวสรุป (dn.rows / en.rows): ซ้าย text2 · ขวา 500 (เน้น = 600 + สี) */
export function SumRow({
  k,
  v,
  strong,
  tint,
  testID,
}: {
  k: string;
  v: string;
  strong?: boolean;
  tint?: string;
  testID?: string;
}) {
  return (
    <View style={s.row} testID={testID}>
      <Text style={[s.sumK]}>{k}</Text>
      <Text style={[strong ? s.sumVStrong : s.sumV, { color: tint ?? color.text }]}>{v}</Text>
    </View>
  );
}

/** textarea 3 บรรทัด (fl.note): padding 12 14 กรอบ line มุม 12 16px */
export function TextArea({
  value,
  onChangeText,
  placeholder,
  testID,
  maxLength,
}: {
  value: string;
  onChangeText: (v: string) => void;
  placeholder?: string;
  testID?: string;
  maxLength?: number;
}) {
  return (
    <TextInput
      multiline
      numberOfLines={3}
      value={value}
      onChangeText={onChangeText}
      placeholder={placeholder}
      placeholderTextColor={color.text3}
      maxLength={maxLength}
      style={s.area}
      testID={testID}
    />
  );
}

/** S3 `s_cam` ไม่ให้สิทธิ์กล้อง (CO err ของต้นแบบ) */
export function CamCallout({ onFix }: { onFix: () => void }) {
  const { t } = useT();
  return (
    <Callout
      tone="err"
      icon="camera-off"
      title={t('cam.denied')}
      desc={t('cam.deniedDesc')}
      action={t('cam.openSettings')}
      onAction={onFix}
    />
  );
}

/**
 * sheet สแกน (sheet kind 'scan'): กล่องกล้องดำสูง 200 มุม 16 ขอบข้าง 16 + กรอบเล็ง 200×120 เส้นขาว 3 มุม 12 + "วางบาร์โค้ดให้อยู่ในกรอบ"
 * อ่านได้แต่ละครั้งส่ง `onCode` (จอเป็นคนกันซ้ำ — DRV-151) · ปุ่ม "เสร็จ" ปิด (ต้นแบบ "จำลองการสแกน")
 */
export function ScanSheet({
  visible,
  onCode,
  onClose,
  onBlocked,
}: {
  visible: boolean;
  onCode: (code: string) => void;
  onClose: () => void;
  onBlocked: (why: string) => void;
}) {
  const { t } = useT();
  const { app } = useApp();
  const Camera = app.media?.Camera;
  return (
    <BottomSheet
      visible={visible}
      title={t('scan.title')}
      onClose={onClose}
      onBlocked={onBlocked}
      ok={{ label: t('scan.done'), onPress: onClose }}
    >
      <View style={s.scanBox} testID="scan-box">
        {Camera ? <Camera mode="scan" onBarcode={onCode} style={StyleSheet.absoluteFill} /> : null}
        <View style={s.scanFrame} pointerEvents="none" />
        <Text style={s.scanHint}>{t('scan.hint')}</Text>
      </View>
    </BottomSheet>
  );
}

const s = StyleSheet.create({
  flex: { flex: 1 },
  flexMin: { flex: 1, minWidth: 0 },
  head: {
    backgroundColor: color.surface,
    paddingVertical: space[14],
    paddingHorizontal: space[16],
    borderBottomWidth: 1,
    borderBottomColor: color.lineSoft,
    gap: space[8],
  },
  headRow: { flexDirection: 'row', alignItems: 'center', gap: space[12] },
  headTitle: { ...text.title, color: color.text },
  headSub: { ...text.caption, color: color.text2, fontVariant: ['tabular-nums'] },
  step: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[8],
    paddingTop: space[20],
    paddingHorizontal: space[16],
    paddingBottom: space[8],
  },
  stepDot: {
    width: size.stepNum,
    height: size.stepNum,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepNum: { ...text.badge, color: color.text2, fontVariant: ['tabular-nums'] },
  stepLabel: { ...text.section, color: color.text2 },
  block: {
    backgroundColor: color.surface,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: color.lineSoft,
    paddingVertical: space[12],
    paddingHorizontal: space[16],
    gap: space[12],
  },
  strip: { flexDirection: 'row', alignItems: 'center', gap: space[8], paddingVertical: space[2] },
  thumb: {
    width: size.thumb,
    height: size.thumb,
    borderRadius: radius.sm,
    backgroundColor: color.text2,
    overflow: 'hidden',
    justifyContent: 'flex-end',
    padding: space[5],
  },
  thumbTime: { ...text.thumb, color: color.onAccent, fontVariant: ['tabular-nums'] },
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
  qtyRow: {
    minHeight: size.permRow,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[14],
    paddingVertical: space[10],
    paddingHorizontal: space[16],
    borderBottomWidth: 1,
    borderBottomColor: color.lineSoft,
    backgroundColor: color.surface,
  },
  rowTitle: { ...text.rowTitle, color: color.text },
  rowSub: { ...text.rowSub, color: color.text2, fontVariant: ['tabular-nums'] },
  qtyCtl: { flexDirection: 'row', alignItems: 'center', gap: space[4] },
  qtyBtn: {
    width: size.touch,
    height: size.touch,
    borderWidth: 1,
    borderColor: color.line,
    borderRadius: radius.md,
    backgroundColor: color.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  qtyNum: {
    ...text.qty,
    minWidth: size.qtyNum,
    textAlign: 'center',
    padding: 0,
    fontVariant: ['tabular-nums'],
  },
  iconBox: {
    width: size.iconBox,
    height: size.iconBox,
    borderRadius: radius.md,
    backgroundColor: color.chip,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sumK: { ...text.body, flex: 1, color: color.text2 },
  sumV: { ...text.rowTitle, textAlign: 'right', fontVariant: ['tabular-nums'] },
  sumVStrong: { ...text.button, textAlign: 'right', fontVariant: ['tabular-nums'] },
  area: {
    ...text.body,
    minHeight: text.body.lineHeight * 3 + space[12] * 2,
    paddingVertical: space[12],
    paddingHorizontal: space[14],
    borderWidth: 1,
    borderColor: color.line,
    borderRadius: radius.md,
    color: color.text,
    textAlignVertical: 'top',
  },
  scanBox: {
    marginHorizontal: space[16],
    height: size.scanBox,
    borderRadius: radius.lg,
    backgroundColor: color.text,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  scanFrame: {
    width: size.scanFrame.w,
    height: size.scanFrame.h,
    borderWidth: size.scanFrameLine,
    borderColor: color.onAccent,
    borderRadius: radius.md,
  },
  scanHint: { ...text.caption, position: 'absolute', bottom: space[12], color: color.onAccent },
});
