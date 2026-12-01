import { useEffect } from 'react';
import {
  BackHandler,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { color, radius, size, space, text } from '../theme';

/** ปุ่มใน dialog (`BTN(l, fn, { red, bold })` ของต้นแบบ) */
export type DialogButton = {
  label: string;
  onPress: () => void;
  danger?: boolean;
  bold?: boolean;
  testID?: string;
};

/**
 * dialog กลางจอ (`f.al` ของต้นแบบ — S5 เซสชันหมดอายุ / ออกจากระบบ / บังคับอัปเดต)
 * scrim เต็มจอ · กล่องขาว มุม 20 ห่างขอบจอ 36 · หัว 17/600 + เนื้อ 15 text2 กึ่งกลาง (padding 20 18 16)
 * ปุ่มเต็มกว้าง สูง ≥ 48 เส้นบน lineSoft · 16 สี accent (หรือ err) น้ำหนัก 600 (bold) / 500
 * กดพื้นหลังไม่ปิด (ต้นแบบไม่มี) · ปุ่มย้อนกลับของ Android: ค่าเริ่ม = กลืน ไม่ปิด (S5 / บังคับอัปเดต ต้องไม่ถูกปัดทิ้ง)
 * `onDismiss` = ปิดได้ด้วยปุ่มย้อนกลับ (dialog อ่านอย่างเดียว เช่น นโยบายความเป็นส่วนตัว) · `scroll` = เนื้อหายาวเลื่อนได้ (สูงไม่เกินครึ่งจอ)
 */
export function AlertDialog({
  visible,
  title,
  body,
  buttons,
  testID = 'dialog',
  onDismiss,
  scroll,
}: {
  visible: boolean;
  title: string;
  body: string;
  buttons: DialogButton[];
  testID?: string;
  onDismiss?: () => void;
  scroll?: boolean;
}) {
  const { height } = useWindowDimensions();
  useEffect(() => {
    if (!visible) return;
    const h = BackHandler.addEventListener('hardwareBackPress', () => {
      onDismiss?.();
      return true;
    });
    return () => h.remove();
  }, [visible, onDismiss]);
  if (!visible) return null;
  return (
    <View style={s.scrim} testID={testID} accessibilityViewIsModal>
      <View style={s.box} accessibilityRole="alert">
        <View style={s.head}>
          <Text style={s.title} accessibilityRole="header">
            {title}
          </Text>
          {scroll ? (
            <ScrollView style={{ maxHeight: height / 2 }} testID={`${testID}-scroll`}>
              <Text style={s.body}>{body}</Text>
            </ScrollView>
          ) : (
            <Text style={s.body}>{body}</Text>
          )}
        </View>
        {buttons.map((b) => (
          <Pressable
            key={b.label}
            testID={b.testID}
            accessibilityRole="button"
            onPress={b.onPress}
            style={s.btn}
          >
            <Text
              style={[
                b.bold ? s.btnBold : s.btnSoft,
                { color: b.danger ? color.err : color.accent },
              ]}
            >
              {b.label}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  scrim: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: color.scrim,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space[36],
    zIndex: 9,
  },
  box: {
    width: '100%',
    backgroundColor: color.surface,
    borderRadius: radius.dialog,
    overflow: 'hidden',
  },
  head: {
    paddingTop: space[20],
    paddingHorizontal: space[18],
    paddingBottom: space[16],
    gap: space[6],
  },
  title: { ...text.dialogTitle, color: color.text, textAlign: 'center' },
  body: { ...text.dialogBody, color: color.text2, textAlign: 'center' },
  btn: {
    width: '100%',
    minHeight: size.touch,
    borderTopWidth: 1,
    borderTopColor: color.lineSoft,
    backgroundColor: color.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnBold: { ...text.dialogBtn },
  btnSoft: { ...text.dialogBtnSoft },
});
