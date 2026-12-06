import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { AppRoot as App } from '../../App';
import { fakeLocation } from '../jobs/location';
import { AT_A, driverServer, notification, today } from '../jobs/testing';
import { fakePush } from '../push/push';
import { session, testApp } from '../session/testing';

/**
 * P2D-ST6-T02 M18 ข้อความจากฝ่ายจัดรถ + P2D-ST2-T06 push (แอป) — ชั้น API จริง + server/push ปลอม
 * เกณฑ์ตรวจรับ: รายการตามต้นแบบ (งานใหม่ / เปลี่ยนเวลานัด / ยกเลิก / ข้อความ / ผลอนุมัติค่าใช้จ่าย / เอกสารใกล้หมด) + จุดยังไม่อ่าน ·
 * แตะไปงาน · อ่านทั้งหมด · ลงทะเบียน token · ได้ push → ดึงใหม่ · แตะ push → M18 · อ่านตอนออฟไลน์ส่งทีหลัง
 */
async function run<T>(f: () => Promise<T>): Promise<T> {
  let out!: T;
  await act(async () => {
    out = await f();
  });
  return out;
}

const ITEMS = [
  notification({
    id: 'n1',
    kind: 'NEW_JOB',
    tripId: 't1',
    vars: { tripNo: 'TRP-1', from: 'Bangna', to: 'Laem Chabang', at: '2026-12-01T07:00:00.000Z' },
    createdAt: '2026-12-01T03:05:00.000Z',
  }),
  notification({
    id: 'n2',
    kind: 'TRIP_CHANGED',
    tripId: 't1',
    vars: {
      tripNo: 'TRP-1',
      change: 'time',
      stop: 'Chonburi Plant',
      at: '2026-12-01T07:00:00.000Z',
    },
    createdAt: '2026-12-01T02:40:00.000Z',
  }),
  notification({
    id: 'n3',
    kind: 'MESSAGE',
    tripId: 't1',
    body: 'Call customer 30 min before arrival',
    vars: { tripNo: 'TRP-1' },
    createdAt: '2026-12-01T00:15:00.000Z',
    readAt: '2026-12-01T00:20:00.000Z',
  }),
  notification({
    id: 'n4',
    kind: 'EXPENSE_RESULT',
    vars: { no: 'ADV-2611-0021', decision: 'approved', reason: 'ok' },
    createdAt: '2026-11-30T11:20:00.000Z',
    readAt: '2026-11-30T12:00:00.000Z',
  }),
  notification({
    id: 'n5',
    kind: 'DOC_EXPIRING',
    vars: { expiresOn: '2026-12-26' },
    createdAt: '2026-11-30T01:00:00.000Z',
  }),
  notification({
    id: 'n6',
    kind: 'TRIP_CANCELLED',
    tripId: 't9',
    vars: { tripNo: 'TRP-9', removed: false },
    createdAt: '2026-11-29T01:00:00.000Z',
    readAt: '2026-11-29T02:00:00.000Z',
  }),
  notification({
    id: 'n7',
    kind: 'MESSAGE',
    tripId: 't9',
    body: 'Old trip note',
    vars: { tripNo: 'TRP-9' },
    createdAt: '2026-11-28T01:00:00.000Z',
    readAt: '2026-11-28T02:00:00.000Z',
  }),
];

async function boot(o: { push?: ReturnType<typeof fakePush> } = {}) {
  const srv = driverServer(today());
  srv.state.notifications = ITEMS.map((n) => ({ ...n }));
  const t = testApp(srv.handler, {
    session: session(),
    permDone: true,
    withEngine: true,
    location: fakeLocation({ status: 'on', at: AT_A }),
    ...(o.push ? { push: o.push } : {}),
  });
  await render(<App app={t.app} />);
  await screen.findByTestId('job-card-t1');
  return { t, srv };
}

const inboxCalls = (t: { seen: { path: string }[] }) =>
  t.seen.filter((r) => r.path === '/v1/driver/notifications').length;

describe('M18 ข้อความจากฝ่ายจัดรถ', () => {
  it('กระดิ่งมีจำนวนยังไม่อ่าน → รายการตามต้นแบบ (หัวข้อ · รายละเอียด · เวลา · จุดยังไม่อ่าน)', async () => {
    await boot();
    const bell = screen.getByTestId('app-bar-bell');
    await waitFor(() => expect(bell).toHaveTextContent('3'));
    await fireEvent.press(bell);
    const s = await screen.findByTestId('screen-notif');
    expect(within(s).getByText('ข้อความ')).toBeOnTheScreen();
    expect(within(s).getByText('อ่านทั้งหมด')).toBeOnTheScreen();
    expect(within(s).queryByTestId('app-bar-sync')).toBeNull(); // ต้นแบบ noSync
    expect(within(s).getByText('งานใหม่ TRP-1')).toBeOnTheScreen();
    expect(within(s).getByText('Bangna → Laem Chabang วันนี้ 14:00 น.')).toBeOnTheScreen();
    expect(within(s).getByText('10:05')).toBeOnTheScreen();
    expect(within(s).getByText('เปลี่ยนเวลานัด TRP-1')).toBeOnTheScreen();
    expect(within(s).getByText('Chonburi Plant เลื่อนเป็น วันนี้ 14:00 น.')).toBeOnTheScreen();
    expect(within(s).getByText('ฝ่ายจัดรถ: Call customer 30 min before arrival')).toBeOnTheScreen();
    expect(within(s).getByText('อนุมัติค่าใช้จ่าย ADV-2611-0021')).toBeOnTheScreen();
    expect(within(s).getByText('เมื่อวาน 18:20')).toBeOnTheScreen();
    expect(within(s).getByText('ใบขับขี่จะหมดอายุใน 25 วัน')).toBeOnTheScreen();
    expect(within(s).getByText('ต่ออายุก่อน 26 ธ.ค. 2569')).toBeOnTheScreen();
    expect(within(s).getByText('งานถูกยกเลิก TRP-9')).toBeOnTheScreen();
    expect(within(s).getByTestId('notif-unread-n1')).toBeOnTheScreen();
    expect(within(s).getByTestId('notif-unread-n5')).toBeOnTheScreen();
    expect(within(s).queryByTestId('notif-unread-n3')).toBeNull();
  });

  it('แตะข้อความงาน → อ่านแล้ว (ส่ง id) + เปิด M3 · อ่านทั้งหมด → ไม่มีจุด · กระดิ่ง 0', async () => {
    const { t, srv } = await boot();
    await fireEvent.press(screen.getByTestId('app-bar-bell'));
    const s = await screen.findByTestId('screen-notif');
    await fireEvent.press(await within(s).findByTestId('notif-n1'));
    expect(await screen.findByTestId('screen-job')).toBeOnTheScreen();
    await waitFor(() =>
      expect(
        t.seen.filter((r) => r.path === '/v1/driver/notifications/read').map((r) => r.body),
      ).toEqual([{ ids: ['n1'] }]),
    );
    await fireEvent.press(screen.getByTestId('app-bar-back'));
    await fireEvent.press(await screen.findByText('อ่านทั้งหมด'));
    await waitFor(() => expect(screen.queryByTestId('notif-unread-n5')).toBeNull());
    expect(srv.state.notifications.every((n) => n.readAt)).toBe(true);
    await fireEvent.press(screen.getByTestId('app-bar-back'));
    expect(screen.getByTestId('app-bar-bell')).not.toHaveTextContent('2');
  });

  it('อ่านตอนออฟไลน์ → เก็บในเครื่อง ส่งเมื่อดึงรอบถัดไป · งานที่ไม่อยู่ในวันนี้ = แจ้งเตือน', async () => {
    const { t, srv } = await boot();
    await fireEvent.press(screen.getByTestId('app-bar-bell'));
    const s = await screen.findByTestId('screen-notif');
    srv.state.offline = true;
    await fireEvent.press(await within(s).findByTestId('notif-n5'));
    await waitFor(() => expect(within(s).queryByTestId('notif-unread-n5')).toBeNull());
    expect(srv.state.notifications.find((n) => n.id === 'n5')!.readAt).toBeNull();
    await fireEvent.press(within(s).getByTestId('notif-n7'));
    expect(await screen.findByText('งานนี้ไม่อยู่ในรายการวันนี้แล้ว')).toBeOnTheScreen();
    srv.state.offline = false;
    await fireEvent.press(screen.getByTestId('app-bar-back'));
    await fireEvent.press(screen.getByTestId('app-bar-bell'));
    await waitFor(() =>
      expect(srv.state.notifications.find((n) => n.id === 'n5')!.readAt).not.toBeNull(),
    );
    expect(t.seen.some((r) => r.path === '/v1/driver/notifications/read')).toBe(true);
  });
});

describe('push (P2D-ST2-T06)', () => {
  it('ลงทะเบียน token ครั้งเดียว + ช่องแจ้งเตือน · ได้ push → ดึงข้อความ/งานใหม่ · แตะ push → M18', async () => {
    const push = fakePush('fcm-tok-1');
    const { t, srv } = await boot({ push });
    await waitFor(() => expect(srv.state.pushTokens).toEqual(['fcm-tok-1']));
    expect(push.channels).toEqual({ jobs: 'งานใหม่', messages: 'ข้อความจากฝ่ายจัดรถ' });

    const before = inboxCalls(t);
    const todayBefore = t.seen.filter((r) => r.path === '/v1/driver/today').length;
    srv.state.notifications.unshift(
      notification({
        id: 'n9',
        kind: 'MESSAGE',
        body: 'New note',
        createdAt: '2026-12-01T03:30:00.000Z',
      }),
    );
    await run(async () => push.receive({ id: 'n9', kind: 'MESSAGE' }));
    await waitFor(() => expect(inboxCalls(t)).toBe(before + 1));
    expect(t.seen.filter((r) => r.path === '/v1/driver/today').length).toBe(todayBefore + 1);
    await waitFor(() => expect(screen.getByTestId('app-bar-bell')).toHaveTextContent('4'));

    await run(async () => push.tap({ id: 'n9', kind: 'MESSAGE' }));
    expect(await screen.findByTestId('screen-notif')).toBeOnTheScreen();
    expect(await screen.findByText('ฝ่ายจัดรถ: New note')).toBeOnTheScreen();
  });

  it('ออกจากระบบ → ล้าง push token ของเครื่องที่ server ก่อน revoke (token: null)', async () => {
    const push = fakePush('fcm-tok-out');
    const { srv, t } = await boot({ push });
    await waitFor(() => expect(srv.state.pushTokens).toEqual(['fcm-tok-out']));
    await fireEvent.press(screen.getByTestId('tab-me'));
    await fireEvent.press(await screen.findByTestId('me-logout'));
    await fireEvent.press(
      within(await screen.findByTestId('dialog-logout')).getByTestId('dialog-logout-ok'),
    );
    expect(await screen.findByTestId('screen-login')).toBeOnTheScreen();
    expect(srv.state.pushTokens).toEqual(['fcm-tok-out', null]);
    const paths = t.seen.map((r) => r.path);
    expect(paths.lastIndexOf('/v1/driver/me/devices/current/push-token')).toBeLessThan(
      paths.lastIndexOf('/v1/oauth/revoke'),
    );
  });

  it('ไม่มี token (ไม่ให้สิทธิ์แจ้งเตือน / build ไม่มี Firebase) → ไม่ส่ง ไม่ error', async () => {
    const push = fakePush(null);
    const { srv, t } = await boot({ push });
    await waitFor(() => expect(inboxCalls(t)).toBeGreaterThan(0));
    expect(srv.state.pushTokens).toEqual([]);
    expect(t.seen.some((r) => r.path.endsWith('/push-token'))).toBe(false);
  });
});
