import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { color, radius, space, text } from '../theme';

/** แสดงข้อความ 3 วินาที (ต้นแบบ say(): clearTimeout เดิมแล้วตั้งใหม่ทุกครั้ง) */
export function useToast(ms = 3000) {
  const [msg, setMsg] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const say = useCallback(
    (m: string) => {
      if (timer.current) clearTimeout(timer.current);
      setMsg(m);
      timer.current = setTimeout(() => setMsg(''), ms);
    },
    [ms],
  );
  return [msg, say] as const;
}

/**
 * toast ของต้นแบบ (TMS Driver App.dc.html `f.toast`): ซ้าย/ขวา 12 · พื้น navy · มุม 12 · padding 12/16 · เงา 0 8 24 rgba(16,20,24,.24)
 * `bottom` = ระยะจากขอบล่างของจอ (ต้นแบบ toastB: 16 + ความสูงแถบปุ่มล่าง)
 */
export function Toast({ message, bottom }: { message: string; bottom: number }) {
  if (!message) return null;
  return (
    <View
      style={[s.box, { bottom }]}
      accessibilityLiveRegion="polite"
      accessibilityRole="alert"
      testID="toast"
    >
      <Text style={s.text}>{message}</Text>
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
    shadowColor: '#101418',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.24,
    shadowRadius: 12,
    elevation: 8,
  },
  text: { ...text.toast, color: color.onAccent },
});
