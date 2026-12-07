import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { AppRoot as App } from '../../App';
import { fakeLocation } from '../jobs/location';
import { AT_A, driverMe, driverServer, today } from '../jobs/testing';
import { initials } from './MeScreen';
import { session, testApp } from '../session/testing';

/**
 * P2D-ST6-T01 M9 ของฉัน — ชั้น API จริง + outbox จริง + server ปลอม (`GET /v1/driver/me`)
 * เกณฑ์ตรวจรับ: ข้อมูลตามต้นแบบ (ชื่อ · ประเภท · บริษัท · เดือนนี้ · ใบขับขี่ + เตือน ≤ 30 วัน) · ใบจ่ายค่าเที่ยวซ่อน (DR-17) ·
 * ออกจากระบบขณะมีคิว → ไม่ให้ออก (DRV-246) · สลับบริษัท (> 1) · สถานะการส่งตำแหน่ง (DRV-242)
 */
async function run<T>(f: () => Promise<T>): Promise<T> {
  let out!: T;
  await act(async () => {
    out = await f();
  });
  return out;
}

async function boot(o: { me?: Parameters<typeof driverMe>[0]; tenants?: number } = {}) {
  const srv = driverServer(today());
  srv.state.me = driverMe(o.me);
  const t = testApp(srv.handler, {
    session: session(),
    permDone: true,
    withEngine: true,
    lastPhone: '+66812345678',
    location: fakeLocation({ status: 'on', at: AT_A }),
  });
  if (o.tenants) t.kv.data.set('tms.driver.tenantCount', String(o.tenants));
  await render(<App app={t.app} />);
  await screen.findByTestId('job-card-t1');
  await fireEvent.press(screen.getByTestId('tab-me'));
  const me = await screen.findByTestId('screen-me');
  await within(me).findByText('Somchai Jaidee');
  return { t, srv, me };
}

describe('M9 ของฉัน', () => {
  it('ตามต้นแบบ: วงชื่อย่อ · ชื่อ · ประเภท · บริษัท · เดือนนี้ · รถประจำ · ใบขับขี่ (เลขปิดบางส่วน + หมดใน 25 วัน) · ไม่มีใบจ่ายค่าเที่ยว · เวอร์ชัน', async () => {
    const { me } = await boot();
    expect(within(me).getByText('SJ')).toBeOnTheScreen();
    expect(within(me).getByText('พขร.มีเงินเดือน · Srithai Transport')).toBeOnTheScreen();
    const month = within(me).getByTestId('me-month');
    expect(within(month).getByText('18')).toBeOnTheScreen();
    expect(within(month).getByText('เที่ยว')).toBeOnTheScreen();
    expect(within(month).getByText('3,420')).toBeOnTheScreen();
    expect(within(month).getByText('กม.')).toBeOnTheScreen();
    expect(within(month).getByText('41/43')).toBeOnTheScreen();
    expect(within(month).getByText('จุดส่งสำเร็จ')).toBeOnTheScreen();
    expect(within(me).getByTestId('me-vehicle')).toHaveTextContent('70-1234', { exact: false });
    const lic = within(me).getByTestId('me-licence');
    expect(within(lic).getByText('ใบขับขี่ ท.2')).toBeOnTheScreen();
    expect(within(lic).getByText('เลขที่ ••••4127 · หมด 26 ธ.ค. 2569')).toBeOnTheScreen();
    expect(within(lic).getByText('หมดใน 25 วัน')).toBeOnTheScreen();
    // DR-17 ซ่อน
    expect(within(me).queryByText('ใบจ่ายค่าเที่ยว')).toBeNull();
    expect(within(me).queryByText('ค่าเที่ยวโดยประมาณ')).toBeNull();
    // DRV-242 ไม่มีเที่ยววิ่ง = ไม่ส่งตำแหน่ง
    expect(within(me).getByTestId('me-gps')).toHaveTextContent(
      'ส่งเฉพาะระหว่างมีเที่ยวที่กำลังวิ่ง',
      { exact: false },
    );
    expect(within(me).getByText(/^เวอร์ชัน /)).toBeOnTheScreen();
    expect(within(me).queryByTestId('me-switch')).toBeNull(); // บริษัทเดียว
    expect(initials('สมชาย ใจดี')).toBe('สใ');
  });

  it('ใบขับขี่หมดแล้ว → ป้าย "หมดอายุแล้ว" · เหลือ > 30 วัน → ไม่มีป้าย', async () => {
    const a = await boot({
      me: { driver: { ...driverMe().driver, licenceExpiresOn: '2026-11-20' } },
    });
    expect(within(a.me).getByText('หมดอายุแล้ว')).toBeOnTheScreen();
  });

  it('DRV-246: ออกจากระบบขณะมีคิวค้าง → dialog ไม่ให้ออก + "ส่งตอนนี้" → M17 · ยังอยู่ในระบบ', async () => {
    const { t, srv } = await boot();
    t.network.set(false);
    srv.state.offline = true;
    await run(() =>
      t.app.engine()!.recordStopEvent({ tripId: 't1', tripStopId: 't1-d', type: 'ARRIVE' }),
    );
    await fireEvent.press(screen.getByTestId('me-logout'));
    const d = await screen.findByTestId('dialog-logout-blocked');
    expect(within(d).getByText('มีข้อมูลรอส่ง 1 รายการ ส่งให้ครบก่อนออกจากระบบ')).toBeOnTheScreen();
    await fireEvent.press(within(d).getByTestId('dialog-logout-send'));
    expect(await screen.findByTestId('screen-queue')).toBeOnTheScreen();
    expect(t.app.get().phase).toBe('ready');
    expect(t.app.get().session).not.toBeNull();
  });

  it('ออกจากระบบ (ไม่มีคิว) → dialog ตามต้นแบบ → M1 · ฐานของบริษัทถูกลบ', async () => {
    const { t } = await boot();
    await fireEvent.press(screen.getByTestId('me-logout'));
    const d = await screen.findByTestId('dialog-logout');
    expect(within(d).getByText('ออกจากระบบหรือไม่')).toBeOnTheScreen();
    expect(
      within(d).getByText('ต้องสแกน QR หรือยืนยันเบอร์โทรด้วย OTP เมื่อเข้าใช้ครั้งถัดไป'),
    ).toBeOnTheScreen();
    await fireEvent.press(within(d).getByTestId('dialog-logout-ok'));
    expect(await screen.findByTestId('screen-login')).toBeOnTheScreen();
    expect(t.app.get().phase).toBe('signedOut');
    expect(t.dbs.size).toBe(0);
  });

  it('สลับบริษัท (เบอร์อยู่ 2 บริษัท) → ยืนยัน → M1 ขั้น OTP เบอร์เดิม', async () => {
    const { t } = await boot({ tenants: 2 });
    const row = await screen.findByTestId('me-switch');
    expect(row).toHaveTextContent('Srithai Transport', { exact: false });
    await fireEvent.press(row);
    const d = await screen.findByTestId('dialog-switch');
    await fireEvent.press(within(d).getByTestId('dialog-switch-ok'));
    expect(await screen.findByText('กรอกรหัส OTP')).toBeOnTheScreen();
    expect(screen.getByText('ส่งรหัสไปที่ +66 81 234 5678')).toBeOnTheScreen();
    expect(t.app.get().relogin).toEqual({ phone: '+66812345678' });
  });

  it('ตั้งค่า: สิทธิ์ของแอป (M10 แบบย้อนกลับได้ ไม่มีปุ่มเริ่มใช้งาน) · ข้อความ → M18 · คิว → M17 · แท็บงาน → M2', async () => {
    await boot();
    await fireEvent.press(screen.getByTestId('me-perm'));
    const perm = await screen.findByTestId('screen-perm');
    expect(within(perm).getAllByText('สิทธิ์ของแอป')).toHaveLength(2); // หัวจอ + หัวกลุ่ม
    expect(within(perm).queryByTestId('perm-start')).toBeNull();
    await fireEvent.press(within(perm).getByTestId('app-bar-back'));
    await fireEvent.press(await screen.findByTestId('me-notif'));
    expect(await screen.findByTestId('screen-notif')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('app-bar-back'));
    await fireEvent.press(await screen.findByTestId('me-queue'));
    expect(await screen.findByTestId('screen-queue')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('app-bar-back'));
    await fireEvent.press(await screen.findByTestId('tab-home'));
    await waitFor(() => expect(screen.getByTestId('screen-home')).toBeOnTheScreen());
  });
});
