import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Svg, { Path } from 'react-native-svg';
import { useT } from '../../i18n';
import { color, radius, size, space, text } from '../../theme';

/** เส้นลายเซ็นหนาเท่ากับเส้นของกล่องสแกน (3) */
const STROKE = size.scanFrameLine;
/** เส้นกรอบของช่อง — พื้นที่วาด (และตำแหน่ง x/y ของ gesture) เริ่มถัดจากเส้นกรอบ */
const BORDER = 1;
/** นิ้วที่ลงบนปุ่ม "ล้าง" แล้วขยับไม่เกินนี้ (dp) = กดปุ่ม */
const TAP_SLOP = 12;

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
     * กำลังเซ็น (true ตั้งแต่นิ้วแตะ → false เมื่อยก/ถูกยกเลิก/ล้มเหลว/กรอบหายไป) — จอแม่ใช้ปิด `scrollEnabled` ของ ScrollView
     * ระหว่างเซ็น เป็นตัวกันชั้นที่สอง (ตัวหลักคือ gesture ของ native ด้านล่าง)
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
  // แจ้งจอแม่เฉพาะตอนสถานะเปลี่ยน — ปลดล็อกเสมอแม้กรอบถูกถอดกลางคัน
  const active = useRef(false);
  const signingCb = useRef(onSigning);
  signingCb.current = onSigning;
  const changeCb = useRef(onChange);
  changeCb.current = onChange;
  const setActive = (on: boolean) => {
    if (active.current === on) return;
    active.current = on;
    signingCb.current?.(on);
  };
  const setActiveRef = useRef(setActive);
  setActiveRef.current = setActive;
  useEffect(() => () => setActiveRef.current(false), []);
  /** ล้างลายเซ็น (ปุ่ม "ล้าง") — เรียกซ้ำไม่มีผล */
  const signedRef = useRef(false);
  signedRef.current = paths.length > 0;
  const clear = () => {
    if (!signedRef.current) return;
    signedRef.current = false;
    setPaths([]);
    changeCb.current(false);
  };
  const clearRef = useRef(clear);
  clearRef.current = clear;
  /** กรอบของปุ่ม "ล้าง" ในพิกัดของพื้นที่วาด (null = ยังไม่มีปุ่ม) + นิ้วที่ลงบนปุ่ม (far = ลากออกไปแล้ว) */
  const clearRect = useRef<{ x: number; y: number; width: number; height: number } | null>(null);
  const onClear = useRef<{ x: number; y: number; far: boolean } | null>(null);
  /**
   * วาดด้วย Pan ของ react-native-gesture-handler (ตัดสินบน UI thread ของ native) — responder ของ JS แพ้ ScrollView แม่
   * เมื่อลากเร็ว (เส้น 120 ms: ScrollView ของ Android แย่งนิ้วก่อน JS ทันตอบ — เครื่องจริง 14 ธ.ค. 2569)
   * - `minDistance: 0` = ACTIVE ตั้งแต่ MOVE แรก ก่อน ScrollView เห็น MOVE นั้น (ScrollView ต้องขยับเกิน touch slop จึงจะแย่ง)
   *   พอ ACTIVE ราก GestureHandlerRootView ดักนิ้วไว้เอง view ของ native ข้างใต้ถูกยกเลิก และ responder ของ JS ถูกยกเลิก
   * - `maxPointers: 1` นิ้วที่สองลง = ยกเลิก · `shouldCancelWhenOutside: false` ลากออกนอกกรอบไม่ตัดเส้น
   * - `runOnJS` callback อยู่บน JS thread (ไม่มี reanimated) · config ต้องคงที่ (เปลี่ยน = ส่ง config ให้ native ใหม่)
   * ตำแหน่ง x/y ของ event เทียบกับ view ลูกของ GestureDetector (= พื้นที่วาดของ Svg)
   * ปุ่ม "ล้าง" ซ้อนอยู่บนพื้นที่วาด: นิ้วที่ลงบนปุ่มอาจเข้า Pan ด้วย (ตัวเลือกเป้าของ native ดูเฉพาะ view ที่มีพื้นหลัง/view ใบ)
   * และนิ้วจริงขยับเล็กน้อยเสมอ → Pan เป็น ACTIVE → Pressable ถูกยกเลิก — เส้นที่เริ่มบนปุ่มจึงไม่วาด และยกนิ้วในระยะ TAP_SLOP = ล้าง
   */
  const config = useMemo(() => {
    type P = { x: number; y: number };
    const at = (e: P) => `${e.x.toFixed(1)},${e.y.toFixed(1)}`;
    return {
      minDistance: 0,
      maxPointers: 1,
      shouldCancelWhenOutside: false,
      runOnJS: true,
      testID,
      // นิ้วแตะ (BEGAN)
      onBegin: (e: P) => {
        setActiveRef.current(true);
        const r = clearRect.current;
        if (
          signedRef.current &&
          r &&
          e.x >= r.x &&
          e.x <= r.x + r.width &&
          e.y >= r.y &&
          e.y <= r.y + r.height
        ) {
          onClear.current = { x: e.x, y: e.y, far: false };
          return;
        }
        cur.current = `M${at(e)}`;
        setLive(cur.current);
      },
      onUpdate: (e: P) => {
        const c = onClear.current;
        if (c) {
          if (Math.hypot(e.x - c.x, e.y - c.y) > TAP_SLOP) c.far = true;
          return; // เส้นที่เริ่มบนปุ่ม "ล้าง" ไม่วาด
        }
        if (!cur.current) return; // event ที่มาหลังจบเส้น
        cur.current += ` L${at(e)}`;
        setLive(cur.current);
      },
      /** จบทุกทาง (ยกนิ้ว = END · แตะเฉย ๆ = FAILED · นิ้วที่สอง/ถูกแย่ง/ถูกปิด = CANCELLED) — เก็บเส้นที่ลากมาแล้ว และปลดล็อกเสมอ */
      onFinalize: (e: { canceled: boolean }) => {
        setActiveRef.current(false);
        const c = onClear.current;
        onClear.current = null;
        if (c) {
          // ยกนิ้วโดยไม่ได้ลากออกไป = กดปุ่ม (Pan เป็น ACTIVE แล้ว responder ของ JS ถูกยกเลิก — Pressable ไม่ได้ onPress)
          // แตะนิ่งสนิท (ไม่มี MOVE) จบด้วย FAILED: Pan ไม่ได้แย่งนิ้ว Pressable ได้ onPress เองตามปกติ
          if (!e.canceled && !c.far) clearRef.current();
          return;
        }
        const p = cur.current;
        cur.current = '';
        setLive('');
        if (!p.includes('L')) return; // แตะจุดเดียว ไม่นับเป็นลายเซ็น
        setPaths((x) => [...x, p]);
        changeCb.current(true);
      },
    };
  }, [testID]);
  const pan = usePanGesture(config);
  const signed = paths.length > 0;
  return (
    <View
      style={s.box}
      testID={testID}
      onLayout={(e: LayoutChangeEvent) => {
        box.current = { width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height };
      }}
    >
      <GestureDetector gesture={pan}>
        <View style={StyleSheet.absoluteFill} collapsable={false}>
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
        </View>
      </GestureDetector>
      {!signed && !live ? (
        <Text style={s.hint} pointerEvents="none">
          {t('pod.sigHint')}
        </Text>
      ) : null}
      {/* ปุ่ม "ล้าง" เป็นพี่น้องที่อยู่เหนือพื้นที่วาด (ไม่อยู่ใต้ GestureDetector) */}
      {signed ? (
        <Pressable
          accessibilityRole="button"
          style={s.clear}
          onPress={clear}
          onLayout={(e: LayoutChangeEvent) => {
            const l = e.nativeEvent.layout;
            clearRect.current = {
              x: l.x - BORDER,
              y: l.y - BORDER,
              width: l.width,
              height: l.height,
            };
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
    borderWidth: BORDER,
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
