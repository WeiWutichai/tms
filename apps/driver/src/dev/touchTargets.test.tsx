import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet, type Insets } from 'react-native';
import { setLang } from '../i18n';
import { GalleryScreen } from './GalleryScreen';

afterEach(() => act(() => setLang('th')));

/** ความสูงที่กดได้จริง = height/minHeight + hitSlop บน/ล่าง (docs/04 E2.2: เป้าสัมผัส ≥ 48 · DR-05) */
function touchHeight(props: { style?: unknown; hitSlop?: number | Insets | null }): number | null {
  const st = StyleSheet.flatten(props.style as never) as Record<string, unknown> | undefined;
  if (!st || st.position === 'absolute') return null; // พื้นหลังของ sheet ครอบทั้งจอ
  const h = Math.max(Number(st.height ?? 0), Number(st.minHeight ?? 0));
  const hs = props.hitSlop;
  const slop = typeof hs === 'number' ? hs * 2 : (hs?.top ?? 0) + (hs?.bottom ?? 0);
  return h + slop;
}

describe('เป้าสัมผัสทุกปุ่มของ component พื้นฐาน ≥ 48 (review P2D-ST1-T02)', () => {
  it('ทุกปุ่ม/ตัวเลือก/แท็บในจอ gallery (รวม bottom sheet ที่เปิดอยู่)', async () => {
    await render(<GalleryScreen />);
    await fireEvent.press(screen.getByTestId('gallery-open-sheet'));
    const all = (['button', 'radio', 'tab'] as const).flatMap((r) =>
      screen.queryAllByRole(r, { includeHiddenElements: true }),
    );
    expect(all.length).toBeGreaterThan(30);
    const small = all
      .map((el) => ({
        id: el.props.testID ?? el.props.accessibilityLabel ?? el.props.accessibilityRole,
        h: touchHeight(el.props),
      }))
      .filter((x) => x.h !== null && x.h < 48);
    expect(small).toEqual([]);
  });
});
