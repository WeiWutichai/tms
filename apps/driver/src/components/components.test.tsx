/// <reference types="node" />
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setLang, t } from '../i18n';
import { gt } from '../dev/i18n';
import { color, size, tone } from '../theme';
import { AppBar, syncLook } from './AppBar';
import { BottomBar, primaryLook, toastBottom } from './BottomBar';
import { BottomSheet, SheetOption, SheetOptions } from './BottomSheet';
import { BottomTabs, TABS } from './BottomTabs';
import { Callout, calloutIcon } from './Callout';
import { ListGroup, ListRow, SectionLabel } from './ListRow';
import { Segmented } from './Segmented';
import { BADGES, COMPOSED_BADGES, StatusBadge, type BadgeKey } from './StatusBadge';
import { TextField } from './TextField';
import { Toast, useToast } from './Toast';

const proto = readFileSync(
  join(__dirname, '../../../../design/prototype/TMS Driver App.dc.html'),
  'utf8',
);
/** อ่าน object literal แบบง่ายของต้นแบบ (`BM = {...};`) เป็น JSON */
function protoObj(name: string): Record<string, [string, string]> {
  const m = proto.match(new RegExp(`\\b${name} = (\\{[^;]*\\});`))!;
  return JSON.parse(m[1]!.replace(/'/g, '"').replace(/([{,]\s*)(\w+):/g, '$1"$2":'));
}

afterEach(() => act(() => setLang('th')));

describe('แถบหัว (AB)', () => {
  it('ชื่อ + ปุ่มย้อนกลับ/กระดิ่ง/sync พร้อมตัวเลข · สูง 56', async () => {
    const back = jest.fn();
    const bell = jest.fn();
    const sync = jest.fn();
    await render(
      <AppBar
        title="DO-2611-00060"
        onBack={back}
        bell={{ count: 2, onPress: bell }}
        sync={{ pending: 3, online: true, onPress: sync }}
      />,
    );
    expect(screen.getByTestId('app-bar')).toHaveStyle({ height: 56 });
    expect(screen.getByText('DO-2611-00060')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText(t('common.back')));
    await fireEvent.press(screen.getByLabelText(t('common.notifications')));
    await fireEvent.press(screen.getByLabelText(t('common.syncQueue')));
    expect([back, bell, sync].map((f) => f.mock.calls.length)).toEqual([1, 1, 1]);
    expect(screen.getByText('2')).toBeOnTheScreen();
    expect(screen.getByText('3')).toBeOnTheScreen();
    expect(screen.getByTestId('icon-cloud-upload')).toBeOnTheScreen();
  });

  it('ไม่มีปุ่มย้อน = ชื่อชิดซ้าย 16 · ไม่ส่ง bell/sync = ไม่แสดง', async () => {
    await render(<AppBar title={t('tab.home')} />);
    expect(screen.queryByTestId('app-bar-back')).toBeNull();
    expect(screen.queryByTestId('app-bar-bell')).toBeNull();
    expect(screen.queryByTestId('app-bar-sync')).toBeNull();
    expect(screen.getByText(t('tab.home'))).toHaveStyle({ paddingLeft: 16 });
  });

  it('ไอคอน sync ตามต้นแบบ: ค้าง → cloud-upload warn · ออนไลน์ → ok · ออฟไลน์ → cloud-off text3', () => {
    expect(syncLook({ pending: 2, online: false })).toEqual({
      icon: 'cloud-upload',
      c: color.warn,
    });
    expect(syncLook({ pending: 0, online: true }).c).toBe(color.ok);
    expect(syncLook({ pending: 0, online: false })).toEqual({ icon: 'cloud-off', c: color.text3 });
  });
});

describe('แถบปุ่มล่าง + P()', () => {
  it('สีตาม P(): กดได้ accent / danger err / กดไม่ได้ lineSoft + text3', () => {
    expect(primaryLook(true)).toEqual({ bg: '#2257C4', fg: '#FFFFFF' });
    expect(primaryLook(true, true)).toEqual({ bg: '#B3322A', fg: '#FFFFFF' });
    expect(primaryLook(false, true)).toEqual({ bg: '#E4E6E0', fg: '#59606B' });
  });

  it('กดตอนยังไม่พร้อม = แจ้งเหตุผล ไม่ทำงาน · เหตุผลเริ่มต้น "กรอกข้อมูลให้ครบ"', async () => {
    const go = jest.fn();
    const blocked = jest.fn();
    const { rerender } = await render(
      <BottomBar
        primary={{ label: 'A', onPress: go, ok: false, why: 'เลือกเหตุผล' }}
        onBlocked={blocked}
      />,
    );
    const btn = screen.getByTestId('bottom-bar-primary');
    expect(btn).toBeDisabled();
    expect(btn).toHaveStyle({ backgroundColor: color.lineSoft, height: size.primary });
    await fireEvent(btn, 'press');
    expect(blocked).toHaveBeenLastCalledWith('เลือกเหตุผล');
    expect(go).not.toHaveBeenCalled();
    await rerender(
      <BottomBar primary={{ label: 'A', onPress: go, ok: false }} onBlocked={blocked} />,
    );
    await fireEvent(screen.getByTestId('bottom-bar-primary'), 'press');
    expect(blocked).toHaveBeenLastCalledWith('กรอกข้อมูลให้ครบ');
  });

  it('ปุ่มหลักสูง 56 (DR-05) + ปุ่มรอง (สีแดงเมื่อ danger) · padding ล่าง 28 / 12 เมื่อมีแท็บ', async () => {
    const go = jest.fn();
    const no = jest.fn();
    const { rerender } = await render(
      <BottomBar
        primary={{ label: gt('demo.accept'), onPress: go }}
        secondary={{ label: gt('demo.decline'), onPress: no, danger: true }}
        onBlocked={jest.fn()}
      />,
    );
    expect(screen.getByTestId('bottom-bar-primary')).toHaveStyle({
      height: 56,
      backgroundColor: color.accent,
    });
    await fireEvent.press(screen.getByTestId('bottom-bar-primary'));
    await fireEvent.press(screen.getByTestId('bottom-bar-secondary'));
    expect([go.mock.calls.length, no.mock.calls.length]).toEqual([1, 1]);
    expect(screen.getByText(gt('demo.decline'))).toHaveStyle({ color: color.err });
    expect(screen.getByTestId('bottom-bar')).toHaveStyle({ paddingBottom: 28 });
    await rerender(
      <BottomBar primary={{ label: 'A', onPress: go }} onBlocked={jest.fn()} withTabs />,
    );
    expect(screen.getByTestId('bottom-bar')).toHaveStyle({ paddingBottom: 12 });
  });
});

describe('ตำแหน่ง toast (toastB ของต้นแบบ)', () => {
  it('สูตรเดียวกับต้นแบบ แต่ใช้ปุ่มหลักจาก token (56): ต้นแบบ 52 → 80/128 · ของจริง 84/132', () => {
    expect(toastBottom({ bar: 'pri' })).toBe(16 + size.primary + 28);
    expect(toastBottom({ bar: 'pri' }) - (size.primary - 52)).toBe(16 + 80);
    expect(toastBottom({ bar: 'pri+sec' }) - (size.primary - 52)).toBe(16 + 128);
    expect(toastBottom({ tabs: true })).toBe(16 + 86);
    expect(toastBottom({})).toBe(16 + 24);
    expect(toastBottom({ bar: 'pri', inset: 40 })).toBe(toastBottom({ bar: 'pri' }) + 12);
  });
});

describe('แท็บล่าง 4 ปุ่ม', () => {
  it('ข้อความ/ไอคอนตาม TABS ของต้นแบบ · แท็บที่เลือก accent + พื้นมน', async () => {
    const on = jest.fn();
    await render(<BottomTabs current="adv" onChange={on} />);
    expect(TABS.map((x) => t(x.label))).toEqual(['งาน', 'แจ้งปัญหา', 'เบิกเงิน', 'ของฉัน']);
    expect(proto).toContain(
      "TABS = [['home', 'งาน', 'clipboard-list'], ['issue', 'แจ้งปัญหา', 'triangle-alert'], ['adv', 'เบิกเงิน', 'wallet'], ['me', 'ของฉัน', 'user-round']]",
    );
    expect(screen.getByTestId('tab-adv')).toBeSelected();
    expect(screen.getByTestId('tab-home')).not.toBeSelected();
    expect(screen.getByText('เบิกเงิน')).toHaveStyle({ color: color.accent });
    expect(screen.getByText('งาน')).toHaveStyle({ color: color.text2 });
    await fireEvent.press(screen.getByTestId('tab-me'));
    expect(on).toHaveBeenCalledWith('me');
  });
});

describe('แถวรายการ / callout / ป้ายสถานะ', () => {
  it('แถว: ชื่อ + บรรทัดรอง + ตัวเลข + ลูกศร · กดได้', async () => {
    const go = jest.fn();
    await render(
      <ListGroup>
        <SectionLabel>{gt('demo.settings')}</SectionLabel>
        <ListRow title={t('common.syncQueue')} count={3} chevron onPress={go} testID="row" />
        <ListRow icon="id-card" title={gt('demo.license')} sub={gt('demo.licenseSub')} />
      </ListGroup>,
    );
    expect(screen.getByText('3')).toBeOnTheScreen();
    expect(screen.getByTestId('icon-chevron-right')).toBeOnTheScreen();
    expect(screen.getByTestId('icon-id-card')).toBeOnTheScreen();
    expect(screen.getByText(gt('demo.settings'))).toHaveStyle({ color: color.text3 });
    await fireEvent.press(screen.getByTestId('row'));
    expect(go).toHaveBeenCalled();
  });

  it('callout: สี/ไอคอนตามโทน (CO) + ปุ่มข้อความ', async () => {
    expect([
      calloutIcon('err'),
      calloutIcon('warn'),
      calloutIcon('info'),
      calloutIcon('ok'),
    ]).toEqual(['circle-alert', 'triangle-alert', 'info', 'info']);
    const go = jest.fn();
    await render(<Callout tone="err" title="T" desc="D" action="เปิด GPS" onAction={go} />);
    expect(screen.getByTestId('callout-err')).toHaveStyle({
      backgroundColor: tone.err.bg,
      borderRadius: 12,
    });
    expect(screen.getByText('T')).toHaveStyle({ color: tone.err.c });
    await fireEvent.press(screen.getByText('เปิด GPS'));
    expect(go).toHaveBeenCalled();
  });

  it('ป้ายสถานะครบตาม BM ของต้นแบบ: ข้อความ โทน และไอคอนเดียวกัน', async () => {
    const BM = protoObj('BM');
    const ours = Object.entries(BADGES)
      .filter(([k]) => !COMPOSED_BADGES.includes(k as BadgeKey))
      .map(([, b]) => [t(b.label, { n: 25 }), [b.tone, b.icon]]);
    expect(Object.fromEntries(ours)).toEqual(BM);
    await render(<StatusBadge k="failed" />);
    expect(screen.getByTestId('badge-failed')).toHaveStyle({
      backgroundColor: tone.err.bg,
      height: 26,
    });
    expect(screen.getByText('ส่งไม่สำเร็จ')).toHaveStyle({ color: tone.err.c });
    expect(screen.getByTestId('icon-circle-x')).toBeOnTheScreen();
  });
});

describe('segmented / ช่องกรอก / toast', () => {
  it('segmented: ตัวเลือกที่เลือกพื้นขาว สี accent หรือสีเฉพาะ', async () => {
    const on = jest.fn();
    await render(
      <Segmented
        options={[
          ['ok', 'ปกติ'],
          ['bad', 'ผิดปกติ'],
        ]}
        value="bad"
        onChange={on}
        colors={{ bad: color.err }}
        testID="seg"
      />,
    );
    expect(screen.getByTestId('seg-bad')).toBeSelected();
    expect(screen.getByTestId('seg-bad')).toHaveStyle({
      backgroundColor: color.surface,
      minHeight: 42,
    });
    expect(screen.getByText('ผิดปกติ')).toHaveStyle({ color: color.err });
    expect(screen.getByText('ปกติ')).toHaveStyle({ color: color.text2 });
    await fireEvent.press(screen.getByTestId('seg-ok'));
    expect(on).toHaveBeenCalledWith('ok');
  });

  it('ช่องกรอก: ป้าย + ช่องหน้า + ข้อความช่วย · โฟกัสแล้วกรอบ accent + วง accentFocus', async () => {
    const ch = jest.fn();
    await render(
      <TextField
        testID="f"
        label={t('login.phone')}
        prefix="+66"
        hint={t('login.phoneHint')}
        value=""
        onChangeText={ch}
      />,
    );
    expect(screen.getByLabelText(t('login.phone'))).toBeOnTheScreen();
    expect(screen.getByText('+66')).toBeOnTheScreen();
    expect(screen.getByText(t('login.phoneHint'))).toBeOnTheScreen();
    expect(screen.queryByTestId('f-ring')).toBeNull();
    await fireEvent(screen.getByTestId('f'), 'focus');
    expect(screen.getByTestId('f-ring')).toHaveStyle({
      borderColor: color.accentFocus,
      borderWidth: 3,
    });
    await fireEvent.changeText(screen.getByTestId('f'), '81');
    expect(ch).toHaveBeenCalledWith('81');
    await fireEvent(screen.getByTestId('f'), 'blur');
    expect(screen.queryByTestId('f-ring')).toBeNull();
  });

  it('toast: ข้อความ + บรรทัดรอง หายใน 3 วินาที', async () => {
    jest.useFakeTimers();
    let sayRef: (m: string, s?: string) => void = () => {};
    function H() {
      const [m, say, sub] = useToast();
      sayRef = say;
      return <Toast message={m} sub={sub} bottom={16} />;
    }
    await render(<H />);
    await act(() => sayRef(gt('demo.accept'), t('sync.savedOffline')));
    expect(screen.getByTestId('toast')).toHaveTextContent(
      `${gt('demo.accept')}${t('sync.savedOffline')}`,
    );
    expect(screen.getByText(t('sync.savedOffline'))).toHaveStyle({ color: color.accentFocus });
    await act(() => jest.advanceTimersByTime(3000));
    expect(screen.queryByTestId('toast')).toBeNull();
    jest.useRealTimers();
  });
});

describe('bottom sheet', () => {
  it('ปิดอยู่ไม่แสดง · เปิดแล้วเลือก/ยืนยัน/ยกเลิก/แตะพื้นหลังปิด · ยังไม่เลือก = แจ้งเหตุผล', async () => {
    const close = jest.fn();
    const ok = jest.fn();
    const blocked = jest.fn();
    const sel = jest.fn();
    const el = (visible: boolean, can: boolean) => (
      <BottomSheet
        visible={visible}
        title={gt('demo.sheetTitle')}
        sub={gt('demo.sheetSub')}
        ok={{ label: gt('demo.sheetOk'), ok: can, onPress: ok }}
        onClose={close}
        onBlocked={blocked}
      >
        <SheetOptions>
          <SheetOption label="A" desc="a" selected={can} onPress={sel} testID="opt" />
        </SheetOptions>
      </BottomSheet>
    );
    const { rerender } = await render(el(false, false));
    expect(screen.queryByTestId('sheet')).toBeNull();
    await rerender(el(true, false));
    expect(screen.getByText(gt('demo.sheetTitle'))).toBeOnTheScreen();
    expect(screen.getByText(gt('demo.sheetSub'))).toBeOnTheScreen();
    await fireEvent(screen.getByTestId('sheet-ok'), 'press');
    expect(blocked).toHaveBeenCalledWith(t('common.fillRequired'));
    await fireEvent.press(screen.getByTestId('opt'));
    expect(sel).toHaveBeenCalled();
    await rerender(el(true, true));
    expect(screen.getByTestId('opt')).toBeSelected();
    await fireEvent.press(screen.getByTestId('sheet-ok'));
    expect(ok).toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('sheet-cancel'));
    // แผ่นเป็น accessibilityViewIsModal → พื้นหลังถูกซ่อนจาก screen reader แต่ยังแตะได้
    await fireEvent.press(screen.getByTestId('sheet-scrim', { includeHiddenElements: true }));
    expect(close).toHaveBeenCalledTimes(2);
  });
});

describe('ข้อความ component เปลี่ยนตามภาษาทันที', () => {
  it('แท็บล่าง TH → EN', async () => {
    await render(<BottomTabs current="home" onChange={jest.fn()} />);
    expect(screen.getByText('งาน')).toBeOnTheScreen();
    await act(() => setLang('en'));
    expect(screen.getByText('Jobs')).toBeOnTheScreen();
    expect(screen.queryByText('งาน')).toBeNull();
  });
});
