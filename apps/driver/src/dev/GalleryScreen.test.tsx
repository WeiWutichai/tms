import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { setLang, t } from '../i18n';
import { gt } from './i18n';
import { galleryEnabled, RootNavigator } from '../navigation/RootNavigator';
import { GalleryScreen } from './GalleryScreen';
import { AppProvider } from '../session/context';
import { testApp } from '../session/testing';

afterEach(() => act(() => setLang('th')));

describe('จอ gallery (dev เท่านั้น — P2D-ST1-T02)', () => {
  it('เปิดได้เฉพาะ dev + EXPO_PUBLIC_DRIVER_GALLERY=1', () => {
    expect(galleryEnabled('1', true)).toBe(true);
    expect(galleryEnabled('1', false)).toBe(false);
    expect(galleryEnabled(undefined, true)).toBe(false);
  });

  it('มีทุก component (C1–C10) เรียงเป็นกลุ่มแบบโหมด gallery ของต้นแบบ', async () => {
    await render(<GalleryScreen />);
    for (let i = 1; i <= 10; i++) expect(screen.getByTestId(`gallery-C${i}`)).toBeOnTheScreen();
    for (const k of ['row.bars', 'row.content', 'row.overlay'] as const)
      expect(screen.getByText(gt(k))).toBeOnTheScreen();
  });

  it('เปลี่ยนภาษาในจอ → ข้อความทั้งจอเปลี่ยนทันที', async () => {
    await render(<GalleryScreen />);
    expect(screen.getAllByText('งาน').length).toBeGreaterThan(0);
    await fireEvent.press(screen.getByTestId('gallery-lang-en'));
    expect(screen.getAllByText('Jobs').length).toBeGreaterThan(0);
    expect(screen.queryByText('งาน')).toBeNull();
  });

  it('เปิดแผ่นเลือก: ยังไม่เลือกรถ = toast เหตุผล · เลือกแล้วยืนยันปิดแผ่น', async () => {
    await render(<GalleryScreen />);
    await fireEvent.press(screen.getByTestId('gallery-open-sheet'));
    await fireEvent(screen.getByTestId('sheet-ok'), 'press');
    expect(screen.getByTestId('toast')).toHaveTextContent(t('common.fillRequired'));
    await fireEvent.press(screen.getByTestId('sheet-opt-1'));
    await fireEvent.press(screen.getByTestId('sheet-ok'));
    expect(screen.queryByTestId('sheet')).toBeNull();
  });

  it('RootNavigator เปิด gallery เป็นจอแรกเมื่อเปิดใช้', async () => {
    await render(
      <AppProvider app={testApp(() => new Response(null, { status: 500 })).app}>
        <RootNavigator gallery />
      </AppProvider>,
    );
    expect(await screen.findByTestId('gallery')).toBeOnTheScreen();
  });
});
