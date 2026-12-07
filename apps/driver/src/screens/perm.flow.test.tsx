import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { AppRoot as App } from '../../App';
import { json } from '../api/testing';
import { ackKey, PRIVACY_NOTICE_VERSION } from '../session/prefs';
import { permBlocker } from './PermScreen';
import { session, testApp, T0 } from '../session/testing';

/** P2D-ST3-T02 M10 สิทธิ์และ PDPA — สิทธิ์ของเครื่องปลอม (fakePermissions) */
async function open(o: Parameters<typeof testApp>[1] = {}) {
  const t = testApp(() => json(200, {}), { session: session(), ...o });
  await render(<App app={t.app} />);
  await screen.findByTestId('screen-perm');
  return t;
}

describe('M10 สิทธิ์และ PDPA', () => {
  it('ข้อความตามต้นแบบ · ยังไม่ผ่าน M10 = ไม่เห็น M2', async () => {
    await open();
    expect(screen.getByText('ตั้งค่าก่อนเริ่มงาน')).toBeOnTheScreen();
    expect(
      screen.getByText(
        'ตั้งค่าครั้งเดียวต่อเครื่อง เพื่อบันทึกเวลาถึงจุด ถ่ายรูปหลักฐาน และรับงานใหม่',
      ),
    ).toBeOnTheScreen();
    for (const s of [
      'สิทธิ์ของแอป',
      'ตำแหน่ง · จำเป็น',
      'บันทึกเวลาถึงจุดและเส้นทางระหว่างปฏิบัติงาน',
      'กล้อง · จำเป็น',
      'ถ่ายรูปสินค้า ใบส่งของ และใบเสร็จ',
      'การแจ้งเตือน',
      'รับงานใหม่และข้อความจากฝ่ายจัดรถ',
      'ความเป็นส่วนตัว (PDPA)',
      'อ่านนโยบายความเป็นส่วนตัว',
      'เริ่มใช้งาน',
    ])
      expect(screen.getByText(s)).toBeOnTheScreen();
    expect(screen.getAllByText('อนุญาต')).toHaveLength(3);
    expect(screen.queryByTestId('screen-home')).toBeNull();
    // กด "เริ่มใช้งาน" ก่อนตอบ = บอกเหตุผล ไม่ไป M2
    await fireEvent.press(screen.getByTestId('perm-start'));
    expect(screen.getByTestId('toast')).toHaveTextContent('ตอบเรื่องสิทธิ์ตำแหน่งก่อน');
    expect(screen.queryByTestId('screen-home')).toBeNull();
  });

  it('ขอทีละตัว: ให้ตำแหน่ง · ไม่ให้กล้อง → "เปิดในการตั้งค่า" · ติ๊ก PDPA → M2 + บันทึกเวอร์ชันประกาศ', async () => {
    const t = await open({ answers: { cam: 'blocked', noti: 'denied' } });
    await fireEvent.press(screen.getByTestId('perm-allow-loc'));
    expect(await screen.findByTestId('perm-ok-loc')).toHaveTextContent('อนุญาตแล้ว');
    expect(t.perms.requested).toEqual(['loc']); // ขอเฉพาะตัวที่กด
    await fireEvent.press(screen.getByTestId('perm-start'));
    expect(screen.getByTestId('toast')).toHaveTextContent('ตอบเรื่องสิทธิ์กล้องก่อน');
    await fireEvent.press(screen.getByTestId('perm-allow-cam'));
    expect(await screen.findByTestId('perm-settings-cam')).toHaveTextContent('เปิดในการตั้งค่า');
    // ปฏิเสธถาวร → เปิดหน้าตั้งค่าของเครื่อง (ไม่ถามซ้ำ)
    await fireEvent.press(screen.getByTestId('perm-settings-cam'));
    expect(t.perms.settingsOpened()).toBe(1);
    expect(t.perms.requested).toEqual(['loc', 'cam']);
    await fireEvent.press(screen.getByTestId('perm-start'));
    expect(screen.getByTestId('toast')).toHaveTextContent('ยอมรับการเก็บข้อมูลก่อน');
    await fireEvent.press(screen.getByTestId('perm-pdpa'));
    expect(screen.getByTestId('perm-pdpa')).toBeChecked();
    expect(screen.getByTestId('perm-start')).toBeEnabled();
    await fireEvent.press(screen.getByTestId('perm-start'));
    expect(await screen.findByTestId('screen-home')).toBeOnTheScreen();
    expect(JSON.parse(t.kv.data.get(ackKey({ tenantId: 't1', driverId: 'd1' }))!)).toMatchObject({
      templateVersion: PRIVACY_NOTICE_VERSION,
      noticeVersion: null,
      ackAt: new Date(T0).toISOString(),
      answers: { loc: 'granted', cam: 'denied' },
    });
  });

  it('ไม่ให้ตำแหน่งยังเริ่มงานได้ (DRV-243) — การแจ้งเตือนไม่บังคับ', async () => {
    await open({ answers: { loc: 'denied' } });
    await fireEvent.press(screen.getByTestId('perm-allow-loc'));
    expect(await screen.findByTestId('perm-settings-loc')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('perm-allow-cam'));
    await fireEvent.press(screen.getByTestId('perm-pdpa'));
    await fireEvent.press(screen.getByTestId('perm-start'));
    expect(await screen.findByTestId('screen-home')).toBeOnTheScreen();
  });

  it('สิทธิ์ที่ให้ไว้แล้วในเครื่อง แสดง "อนุญาตแล้ว" ตั้งแต่เปิดจอ', async () => {
    await open({ perms: { loc: 'granted', cam: 'granted', noti: 'granted' } });
    await waitFor(() => expect(screen.getAllByText('อนุญาตแล้ว')).toHaveLength(3));
  });

  it('นโยบายความเป็นส่วนตัว = ร่าง รอทนาย พร้อมชื่อบริษัทของ session', async () => {
    await open();
    await fireEvent.press(screen.getByTestId('perm-policy'));
    expect(screen.getByText('นโยบายความเป็นส่วนตัว (ร่าง — รอทนาย)')).toBeOnTheScreen();
    expect(screen.getByTestId('policy-dialog')).toHaveTextContent(
      /^.*Tenant One เป็นผู้ควบคุมข้อมูล/,
    );
    await fireEvent.press(screen.getByText('ปิด'));
    expect(screen.queryByTestId('policy-dialog')).toBeNull();
  });

  it('กติกาปุ่มเริ่มใช้งาน', () => {
    const a = { loc: 'granted', cam: 'granted', noti: 'undetermined' } as const;
    expect(permBlocker(a, true)).toBeNull();
    expect(permBlocker({ ...a, loc: 'blocked' }, true)).toBeNull();
    expect(permBlocker({ ...a, cam: 'undetermined' }, true)).toBe('perm.needCam');
    expect(permBlocker(a, false)).toBe('perm.needPdpa');
  });
});
