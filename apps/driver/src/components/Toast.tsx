import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { color, radius, shadow, space, text } from '../theme';

export type ToastMsg = { msg: string; sub: string };

/** แสดงข้อความ 3 วินาที (ต้นแบบ say(m, sub): clearTimeout เดิมแล้วตั้งใหม่ทุกครั้ง) — คืน [ข้อความ, say, บรรทัดรอง] */
export function useToast(ms = 3000) {
  const [state, setState] = useState<ToastMsg>({ msg: '', sub: '' });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const say = useCallback(
    (m: string, sub = '') => {
      if (timer.current) clearTimeout(timer.current);
      setState({ msg: m, sub });
      timer.current = setTimeout(() => setState({ msg: '', sub: '' }), ms);
    },
    [ms],
  );
  return [state.msg, say, state.sub] as const;
}

/**
 * toast ของต้นแบบ (TMS Driver App.dc.html `f.toast`): ซ้าย/ขวา 12 · พื้น navy · มุม 12 · padding 12/16 · gap 2
 * เงา 0 8 24 rgba(16,20,24,.24) · บรรทัดรอง (toastSub) 14px สี #9DB6E3
 * `bottom` = ระยะจากขอบล่างของจอ (ต้นแบบ toastB: 16 + ความสูงแถบปุ่มล่าง)
 */
export function Toast({ message, sub, bottom }: { message: string; sub?: string; bottom: number }) {
  if (!message) return null;
  return (
    <View
      style={[s.box, { bottom }]}
      accessibilityLiveRegion="polite"
      accessibilityRole="alert"
      testID="toast"
    >
      <Text style={s.text}>{message}</Text>
      {sub ? <Text style={s.sub}>{sub}</Text> : null}
    </View>
  );
}

const s = StyleSheet.create({
  box: {
    position: 'absolute',
    left: space[12],
    right: space[12],
    zIndex: 7,
    backgroundColor: color.navy,
    borderRadius: radius.md,
    paddingVertical: space[12],
    paddingHorizontal: space[16],
    gap: space[2],
    ...shadow.toast,
  },
  text: { ...text.toast, color: color.onAccent },
  sub: { ...text.toastSub, color: color.accentFocus },
});
