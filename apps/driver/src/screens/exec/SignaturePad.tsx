import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
} from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { useT } from '../../i18n';
import { color, radius, size, space, text } from '../../theme';

/** เส้นลายเซ็นหนาเท่ากับเส้นของกล่องสแกน (3) */
const STROKE = size.scanFrameLine;

export interface SignaturePadHandle {
  /** Svg ของลายเซ็น (ส่งให้ MediaGateway.signaturePng) + ขนาดที่วาด */
  svg(): unknown;
  size(): { width: number; height: number };
}

/**
 * ช่องลายเซ็น (pd.isSig): กรอบสูง 160 กรอบ line มุม 12 พื้นขาว · ยังไม่เซ็น = "ให้ผู้รับเซ็นชื่อในกรอบนี้" ตรงกลาง สี text3
 * เซ็นแล้ว = ปุ่มข้อความ "ล้าง" มุมขวาบน · วาดด้วย react-native-svg (ส่งออก PNG ตอนยืนยัน — DRV-064 "ลายเซ็นบนจอ → PNG")
 */
export const SignaturePad = forwardRef<
  SignaturePadHandle,
  {
    onChange: (signed: boolean) => void;
    /**
     * นิ้วอยู่ในกรอบ (true ตั้งแต่แตะ → false เมื่อยก/ถูกยกเลิก/ถูกแย่ง/กรอบหายไป) — จอแม่ใช้ปิด `scrollEnabled` ของ ScrollView
     * ระหว่างเซ็น: บน Android ScrollView ของ native แย่งนิ้วเมื่อลากแนวตั้ง/เฉียง โดยไม่ถาม `onResponderTerminationRequest`
     */
    onSigning?: (active: boolean) => void;
    testID?: string;
  }
>(function SignaturePad({ onChange, onSigning, testID }, ref) {
  const { t } = useT();
  const [paths, setPaths] = useState<string[]>([]);
  const cur = useRef<string>('');
  const svg = useRef<unknown>(null);
  const box = useRef({ width: 0, height: 0 });
  const [live, setLive] = useState('');
  useImperativeHandle(ref, () => ({ svg: () => svg.current, size: () => box.current }), []);
  // แจ้งจอแม่เฉพาะตอนสถานะเปลี่ยน (แตะ/ยกมาได้หลายทาง: touch + responder) — ปลดล็อกเสมอแม้กรอบถูกถอดกลางคัน
  const active = useRef(false);
  const signingCb = useRef(onSigning);
  signingCb.current = onSigning;
  const setActive = (on: boolean) => {
    if (active.current === on) return;
    active.current = on;
    signingCb.current?.(on);
  };
  const setActiveRef = useRef(setActive);
  setActiveRef.current = setActive;
  useEffect(() => () => setActiveRef.current(false), []);
  // responder ของ View โดยตรง (ไม่ใช้ PanResponder — ใช้แค่ตำแหน่งในกรอบ)
  const pan = useMemo(() => {
    const at = (e: GestureResponderEvent) =>
      `${e.nativeEvent.locationX.toFixed(1)},${e.nativeEvent.locationY.toFixed(1)}`;
    const lock = (on: boolean) => setActiveRef.current(on);
    /** จบเส้น (ยกนิ้ว หรือถูกระบบแย่งนิ้วไป) — เก็บเส้นที่ลากมาแล้ว และปลดล็อกการเลื่อนเสมอ */
    const finish = () => {
      lock(false);
      const p = cur.current;
      cur.current = '';
      setLive('');
      if (!p.includes('L')) return; // แตะจุดเดียว ไม่นับเป็นลายเซ็น
      setPaths((x) => [...x, p]);
      onChange(true);
    };
    return {
      // touch ธรรมดา (มาก่อนและไม่ขึ้นกับ responder): ล็อกตั้งแต่นิ้วแตะ ปลดเมื่อนิ้วสุดท้ายยก/ถูกยกเลิก
      onTouchStart: () => lock(true),
      onTouchEnd: (e: GestureResponderEvent) => {
        if ((e.nativeEvent?.touches?.length ?? 0) === 0) lock(false);
      },
      onTouchCancel: () => lock(false),
      onStartShouldSetResponder: () => true,
      onMoveShouldSetResponder: () => true,
      // เลื่อนจอไม่แย่งนิ้วระหว่างเซ็น
      onResponderTerminationRequest: () => false,
      onResponderGrant: (e: GestureResponderEvent) => {
        lock(true);
        cur.current = `M${at(e)}`;
        setLive(cur.current);
        // Android: คืน true = กัน view ของ native (ScrollView แม่) แย่งนิ้ว (requestDisallowInterceptTouchEvent) —
        // แบบเดียวกับค่าเริ่มต้นของ PanResponder (onShouldBlockNativeResponder)
        return true;
      },
      onResponderMove: (e: GestureResponderEvent) => {
        cur.current += ` L${at(e)}`;
        setLive(cur.current);
      },
      onResponderRelease: finish,
      onResponderTerminate: finish,
    };
  }, [onChange]);
  const signed = paths.length > 0;
  return (
    <View
      style={s.box}
      testID={testID}
      onLayout={(e: LayoutChangeEvent) => {
        box.current = { width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height };
      }}
      {...pan}
    >
      <Svg ref={(r) => void (svg.current = r)} style={StyleSheet.absoluteFill}>
        {[...paths, ...(live ? [live] : [])].map((d, i) => (
          <Path
            key={i}
            d={d}
            stroke={color.text}
            strokeWidth={STROKE}
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ))}
      </Svg>
      {!signed && !live ? (
        <Text style={s.hint} pointerEvents="none">
          {t('pod.sigHint')}
        </Text>
      ) : null}
      {signed ? (
        <Pressable
          accessibilityRole="button"
          style={s.clear}
          onPress={() => {
            setPaths([]);
            onChange(false);
          }}
          testID={testID ? `${testID}-clear` : undefined}
        >
          <Text style={s.clearText}>{t('pod.clear')}</Text>
        </Pressable>
      ) : null}
    </View>
  );
});

const s = StyleSheet.create({
  box: {
    height: size.sigBox,
    borderWidth: 1,
    borderColor: color.line,
    borderRadius: radius.md,
    backgroundColor: color.surface,
    overflow: 'hidden',
    justifyContent: 'center',
  },
  hint: { ...text.body, textAlign: 'center', color: color.text3 },
  clear: {
    position: 'absolute',
    top: space[2],
    right: space[2],
    minHeight: size.touch,
    paddingHorizontal: space[12],
    justifyContent: 'center',
  },
  clearText: { ...text.textButton, color: color.accent },
});
