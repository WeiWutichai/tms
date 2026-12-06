import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';
import { AppRoot as App } from '../../App';
import type { DriverBatchEvent } from '../api/types';
import { POLL_TODAY_MS } from '../jobs/context';
import { fakeLocation } from '../jobs/location';
import { AT_A, NEAR_A_1200, driverServer, stop, today, trip } from '../jobs/testing';
import { getMeta } from '../offline/db';
import { session, testApp } from '../session/testing';

/**
 * P2D-ST3-T03 M2 งานวันนี้ · M3 รายละเอียดงาน · S1 · S2 — ชั้น API จริง + outbox จริง (node:sqlite) + server/GPS/เครือข่ายปลอม
 */
async function run<T>(f: () => Promise<T>): Promise<T> {
  let out!: T;
  await act(async () => {
    out = await f();
  });
  return out;
}

async function boot(
  data = today(),
  o: { location?: ReturnType<typeof fakeLocation>; hideContactPhone?: boolean } = {},
) {
  const srv = driverServer(data);
  const t = testApp(srv.handler, {
    session: session(),
    permDone: true,
    withEngine: true,
    location: o.location ?? fakeLocation({ status: 'on', at: AT_A }),
    hideContactPhone: o.hideContactPhone,
  });
  await render(<App app={t.app} />);
  await screen.findByTestId('screen-home');
  return { t, srv };
}

const todayCalls = (t: { seen: { path: string }[] }) =>
  t.seen.filter((r) => r.path === '/v1/driver/today').length;

async function outbox(t: ReturnType<typeof testApp>) {
  return (await t.app.engine()!.items({ includeSynced: true })).map((i) => ({
    state: i.state,
    body: i.body as DriverBatchEvent,
  }));
}

describe('M2 งานวันนี้', () => {
  it('การ์ดตามต้นแบบ: เลข DO · ป้าย · ลูกค้า · ต้นทาง → ปลายทาง · นัด/จุดส่ง/น้ำหนัก · รถวันนี้ · ส่งแล้ว x/y · ปุ่มเริ่มงาน', async () => {
    await boot();
    const card = await screen.findByTestId('job-card-t1');
    expect(within(card).getByText('DO-t1')).toBeOnTheScreen();
    expect(within(card).getByText('รอเริ่ม')).toBeOnTheScreen();
    expect(within(card).getByText('Siam Plastic')).toBeOnTheScreen();
    expect(within(card).getByText('Bangkok')).toBeOnTheScreen();
    expect(within(card).getByText('Chonburi')).toBeOnTheScreen();
    expect(within(card).getByText('นัด 08:00 น. · 1 จุดส่ง · 8,600 กก.')).toBeOnTheScreen();
    expect(within(screen.getByTestId('home-vehicle')).getByText('70-1234')).toBeOnTheScreen();
    expect(screen.getByText('ส่งแล้ว 0/1')).toBeOnTheScreen();
    expect(screen.getByTestId('home-primary')).toHaveTextContent('เริ่มงาน DO-t1');
    expect(screen.getByTestId('bottom-tabs')).toBeOnTheScreen();
    // DVIR ซ่อนจน P2D-ST7 · งานใหม่รอตอบรับซ่อน (DR-03)
    expect(screen.queryByText(/ตรวจรถ/)).toBeNull();
    expect(screen.queryByText('งานใหม่รอตอบรับ')).toBeNull();
  });

  it('S1 ไม่มีงานวันนี้ (ไม่มีปุ่มหลัก) · GPS ปิดแต่ไม่มีงาน = ไม่มีแถบ S2', async () => {
    await boot(today({ trips: [] }), { location: fakeLocation({ status: 'off' }) });
    expect(await screen.findByTestId('home-empty')).toBeOnTheScreen();
    expect(screen.getByText('ไม่มีงานวันนี้')).toBeOnTheScreen();
    expect(screen.getByText('ฝ่ายจัดรถจะแจ้งเตือนเมื่อมีงานใหม่เข้า')).toBeOnTheScreen();
    expect(screen.queryByTestId('home-primary')).toBeNull();
    expect(screen.queryByTestId('callout-err')).toBeNull();
  });

  it('S2 GPS ปิดขณะมีงาน → แถบ "GPS ปิดอยู่" บน M2 และ M3 · ยังเริ่มงานได้ (DRV-243) · "เปิด GPS" → แถบหาย', async () => {
    const loc = fakeLocation({ status: 'off' });
    const { t } = await boot(today(), { location: loc });
    const co = await screen.findByTestId('callout-err');
    expect(within(co).getByText('GPS ปิดอยู่')).toBeOnTheScreen();
    expect(within(co).getByText('เปิด GPS เพื่อบันทึกการถึงจุดอัตโนมัติ')).toBeOnTheScreen();
    expect(screen.getByTestId('home-primary')).toBeEnabled();
    await fireEvent.press(screen.getByTestId('job-card-t1'));
    expect(await screen.findByTestId('screen-job')).toBeOnTheScreen();
    expect(within(screen.getByTestId('callout-err')).getByText('GPS ปิดอยู่')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('เปิด GPS'));
    await waitFor(() => expect(screen.queryByTestId('callout-err')).toBeNull());
    expect(t.location.enabled()).toBe(1);
  });

  it('ดึงลงรีเฟรช → /today พร้อม If-None-Match (304 ใช้ของเดิม)', async () => {
    const { t } = await boot();
    await screen.findByTestId('job-card-t1');
    const before = todayCalls(t);
    await run(async () => {
      await screen.getByTestId('home-scroll').props.refreshControl.props.onRefresh();
    });
    await waitFor(() => expect(todayCalls(t)).toBe(before + 1));
    const last = t.seen.filter((r) => r.path === '/v1/driver/today').at(-1)!;
    expect(last.headers.get('If-None-Match')).toBe('W/"1"');
    expect(screen.getByTestId('job-card-t1')).toBeOnTheScreen();
  });

  it('ไม่ดึง /today เบื้องหลัง: แอปไม่อยู่หน้าจอ = ไม่ poll · กลับมาหน้าจอ = ดึงครั้งเดียว', async () => {
    const handlers: ((s: AppStateStatus) => void)[] = [];
    const addSpy = jest.spyOn(AppState, 'addEventListener').mockImplementation((_e, h) => {
      handlers.push(h as (s: AppStateStatus) => void);
      return { remove: () => undefined } as ReturnType<typeof AppState.addEventListener>;
    });
    const timers: { fn: () => void; ms: number }[] = [];
    const realSet = global.setInterval;
    const setSpy = jest.spyOn(global, 'setInterval').mockImplementation(((
      fn: () => void,
      ms: number,
    ) => {
      timers.push({ fn, ms });
      return realSet(() => undefined, 1e9);
    }) as typeof setInterval);
    try {
      const { t } = await boot();
      await screen.findByTestId('job-card-t1');
      const poll = timers.find((x) => x.ms === POLL_TODAY_MS)!;
      const base = todayCalls(t);
      await run(async () => {
        for (const h of handlers) h('background');
        poll.fn();
        poll.fn();
      });
      expect(todayCalls(t)).toBe(base);
      await run(async () => {
        for (const h of handlers) h('active');
      });
      await waitFor(() => expect(todayCalls(t)).toBe(base + 1));
      await run(async () => poll.fn());
      await waitFor(() => expect(todayCalls(t)).toBe(base + 2));
    } finally {
      addSpy.mockRestore();
      setSpy.mockRestore();
    }
  });

  it('งานถูกยกเลิก → ขีดฆ่า + ป้าย "ยกเลิกโดยฝ่ายจัดรถ" → กดรับทราบ → หาย (จำในเครื่อง)', async () => {
    const { t } = await boot(
      today({ trips: [trip({ id: 't1' }), trip({ id: 'cx', status: 'CANCELLED' })] }),
    );
    const card = await screen.findByTestId('job-card-cx');
    expect(within(card).getByText('ยกเลิกโดยฝ่ายจัดรถ')).toBeOnTheScreen();
    expect(within(card).getByText('DO-cx')).toHaveStyle({ textDecorationLine: 'line-through' });
    expect(screen.getByText('ส่งแล้ว 0/1')).toBeOnTheScreen(); // ไม่นับงานยกเลิก
    await fireEvent.press(card);
    expect(await screen.findByTestId('dialog-cancelled')).toHaveTextContent(
      'DO-cx ยกเลิกโดยฝ่ายจัดรถ',
      {
        exact: false,
      },
    );
    await fireEvent.press(screen.getByTestId('dialog-cancelled-ack'));
    await waitFor(() => expect(screen.queryByTestId('job-card-cx')).toBeNull());
    expect(await getMeta(t.dbs.get('t1')!, 'jobs.ackCancelled')).toBe('["cx"]');
  });

  it('งานถูกแก้ (DRV-070) → ป้าย "มีการแก้ไข" → M3 callout → รับทราบ', async () => {
    const { srv } = await boot();
    await screen.findByTestId('job-card-t1');
    srv.update(today({ trips: [trip({ id: 't1', plannedStartAt: '2026-12-01T10:00:00+07:00' })] }));
    await run(async () => {
      await screen.getByTestId('home-scroll').props.refreshControl.props.onRefresh();
    });
    const card = await screen.findByTestId('job-card-t1');
    await waitFor(() => expect(within(card).getByText('มีการแก้ไข')).toBeOnTheScreen());
    expect(within(card).getByText('นัด 10:00 น. · 1 จุดส่ง · 8,600 กก.')).toBeOnTheScreen();
    await fireEvent.press(card);
    const co = await screen.findByTestId('callout-warn');
    expect(within(co).getByText('ฝ่ายจัดรถแก้ไขงานนี้')).toBeOnTheScreen();
    await fireEvent.press(within(co).getByText('รับทราบ'));
    await waitFor(() => expect(screen.queryByTestId('callout-warn')).toBeNull());
  });

  it('เปลี่ยนรถ: เลือกรถ → เหตุผล (OVERRIDE) → PATCH /today/vehicle · ออฟไลน์ = ต้องต่อเน็ต (ไม่เข้าคิว)', async () => {
    const { srv } = await boot(
      today({ trips: [trip({ id: 't1', status: 'ASSIGNED', vehicleChangeable: true })] }),
    );
    await fireEvent.press(await screen.findByTestId('home-vehicle'));
    expect(await screen.findByText('เลือกรถวันนี้')).toBeOnTheScreen();
    expect(screen.getByText('10W · รถประจำ')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('veh-veh-2'));
    await fireEvent.press(screen.getByTestId('sheet-ok'));
    expect(await screen.findByText('เหตุผลที่เปลี่ยนรถ')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('sheet-ok')); // ยังไม่เลือกเหตุผล
    expect(await screen.findByTestId('toast')).toHaveTextContent('เลือกเหตุผล', { exact: false });
    await fireEvent.press(screen.getByTestId('reason-rsn-other'));
    await fireEvent.press(screen.getByTestId('sheet-ok')); // "อื่นๆ" ต้องมีหมายเหตุ
    expect(screen.getByTestId('toast')).toHaveTextContent('กรอกหมายเหตุ', { exact: false });
    await fireEvent.changeText(screen.getByTestId('reason-note'), 'Truck in repair');
    srv.state.offline = true;
    await fireEvent.press(screen.getByTestId('sheet-ok'));
    await waitFor(() =>
      expect(screen.getByTestId('toast')).toHaveTextContent('ต้องต่ออินเทอร์เน็ตเพื่อเปลี่ยนรถ', {
        exact: false,
      }),
    );
    expect(srv.state.vehicleBodies).toHaveLength(0);
    srv.state.offline = false;
    await fireEvent.press(screen.getByTestId('sheet-ok'));
    await waitFor(() =>
      expect(srv.state.vehicleBodies).toEqual([
        { vehicleId: 'veh-2', reasonCodeId: 'rsn-other', note: 'Truck in repair' },
      ]),
    );
    expect(await screen.findByText('เปลี่ยนรถเป็น 81-3390')).toBeOnTheScreen();
  });

  it('เที่ยวยังไม่ปล่อยรถ (ASSIGNED) → ปุ่มเริ่มงานเทา + "รอฝ่ายจัดรถปล่อยรถ" · เปลี่ยนรถไม่ได้ = แจ้งเหตุผล', async () => {
    await boot(today({ trips: [trip({ id: 't1', status: 'ASSIGNED' })] }));
    await screen.findByTestId('job-card-t1');
    const p = screen.getByTestId('home-primary');
    expect(p).toBeDisabled();
    await fireEvent.press(p);
    expect(await screen.findByTestId('toast')).toHaveTextContent('รอฝ่ายจัดรถปล่อยรถ', {
      exact: false,
    });
    await fireEvent.press(screen.getByTestId('home-vehicle'));
    expect(screen.getByTestId('toast')).toHaveTextContent(
      'งานที่ปล่อยรถแล้วให้ฝ่ายจัดรถเปลี่ยนให้',
      {
        exact: false,
      },
    );
  });

  it('ไอคอน sync → M17 · กระดิ่ง → M18 · แท็บของฉัน → M9 · แท็บแจ้งปัญหา → M6 · เบิกเงิน → M8', async () => {
    await boot();
    await fireEvent.press(await screen.findByTestId('app-bar-sync'));
    expect(await screen.findByTestId('screen-queue')).toHaveTextContent('คิวส่งข้อมูล', {
      exact: false,
    });
    await fireEvent.press(screen.getByTestId('app-bar-back'));
    await fireEvent.press(await screen.findByTestId('app-bar-bell'));
    expect(await screen.findByTestId('screen-notif')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('app-bar-back'));
    await fireEvent.press(await screen.findByTestId('tab-me'));
    expect(await screen.findByTestId('screen-me')).toHaveTextContent('ของฉัน', { exact: false });
    await fireEvent.press(await screen.findByTestId('tab-adv'));
    expect(await screen.findByTestId('screen-adv')).toBeOnTheScreen();
    await fireEvent.press(await screen.findByTestId('tab-issue'));
    expect(await screen.findByTestId('screen-issue')).toBeOnTheScreen();
  });
});

describe('M3 รายละเอียดงาน — ทุกปุ่มทำงานออฟไลน์', () => {
  it('ออฟไลน์: เริ่มงาน (DEPART) → ถึงต้นทาง (ARRIVE ในรัศมี) → ต่อเน็ต → server ได้ 2 event เรียงถูก', async () => {
    const { t, srv } = await boot();
    await screen.findByTestId('job-card-t1');
    t.network.set(false);
    srv.state.offline = true;
    await fireEvent.press(screen.getByTestId('home-primary'));
    expect(await screen.findByTestId('screen-job')).toBeOnTheScreen();
    expect(await screen.findByText('เริ่มงาน DO-t1')).toBeOnTheScreen();
    expect(screen.getByText('บันทึกแล้ว จะส่งเมื่อมีสัญญาณ')).toBeOnTheScreen();
    const primary = await screen.findByTestId('bottom-bar-primary');
    expect(primary).toHaveTextContent('ถึงต้นทางแล้ว');
    expect(screen.getByTestId('job-geo')).toHaveTextContent('อยู่ในพื้นที่จุดหมาย');
    await fireEvent.press(primary);
    await waitFor(() =>
      expect(screen.getByTestId('bottom-bar-primary')).toHaveTextContent('ขึ้นของ'),
    );
    expect(screen.queryByTestId('sheet')).toBeNull(); // ในรัศมี ไม่ต้องใส่เหตุผล
    expect(screen.getByText(/^ถึง Bangna DC \d\d:\d\d น\.$/)).toBeOnTheScreen();
    expect(within(screen.getByTestId('app-bar-sync')).getByText('2')).toBeOnTheScreen();
    const q = await outbox(t);
    expect(q.map((x) => [x.state, x.body.type, x.body.tripStopId])).toEqual([
      ['pending', 'ARRIVE', 't1-p'],
      ['pending', 'DEPART', 't1-p'],
    ]);
    // DEPART บันทึกทันทีพร้อมพิกัดแบบเร็ว
    const dep = q[1]!.body;
    expect([dep.lat, dep.lng]).toEqual([AT_A.lat, AT_A.lng]);
    const arrive = q[0]!.body;
    expect([arrive.lat, arrive.lng, arrive.accuracyM, arrive.reasonCodeId]).toEqual([
      AT_A.lat,
      AT_A.lng,
      8,
      undefined,
    ]);
    expect(srv.state.events).toHaveLength(0);
    // ต่อเน็ต → ส่งเรียงตาม occurredAt
    srv.state.offline = false;
    await run(async () => {
      t.network.set(true);
      await t.app.engine()!.syncNow();
    });
    await waitFor(() => expect(srv.state.events.map((e) => e.type)).toEqual(['DEPART', 'ARRIVE']));
    expect(srv.state.events.every((e) => e.tripStopId === 't1-p')).toBe(true);
    // ส่งแล้ว: ยังแสดงขั้นถัดไป (ไม่ย้อน แม้ /today ยังไม่เห็น)
    expect(screen.getByTestId('bottom-bar-primary')).toHaveTextContent('ขึ้นของ');
  });

  it('นอกรัศมี 1.2 กม. → แผ่นเหตุผล "คุณอยู่ห่างจุด 1.2 กม." บังคับเลือก → event มีเหตุผล + พิกัดจริง', async () => {
    const { t } = await boot(today({ trips: [trip({ id: 't1', status: 'IN_PROGRESS' })] }), {
      location: fakeLocation({ status: 'on', at: NEAR_A_1200 }),
    });
    await fireEvent.press(await screen.findByTestId('job-card-t1'));
    expect(await screen.findByTestId('job-geo')).toHaveTextContent('ห่างจุดหมาย 1.2 กม.');
    const p = screen.getByTestId('bottom-bar-primary');
    expect(p).toHaveTextContent('ถึงต้นทางแล้ว');
    await fireEvent.press(p);
    expect(await screen.findByText('คุณอยู่ห่างจุด 1.2 กม. ยืนยันหรือไม่')).toBeOnTheScreen();
    expect(screen.getByText('ระบบจะบันทึกพิกัดจริงพร้อมเหตุผลให้ฝ่ายจัดรถตรวจ')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('sheet-ok'));
    expect(await screen.findByTestId('toast')).toHaveTextContent('เลือกเหตุผล', { exact: false });
    expect(await outbox(t)).toHaveLength(0);
    await fireEvent.press(screen.getByTestId('reason-rsn-gps'));
    await fireEvent.press(screen.getByTestId('sheet-ok'));
    await waitFor(() =>
      expect(screen.getByTestId('bottom-bar-primary')).toHaveTextContent('ขึ้นของ'),
    );
    const [e] = await outbox(t);
    expect([e!.body.type, e!.body.reasonCodeId, e!.body.lat, e!.body.lng]).toEqual([
      'ARRIVE',
      'rsn-gps',
      NEAR_A_1200.lat,
      NEAR_A_1200.lng,
    ]);
    expect(screen.getByText(/นอกพื้นที่: GPS drift$/)).toBeOnTheScreen();
  });

  it('ปิด GPS → ถึงจุดยังกดได้ แต่ต้องใส่เหตุผล (DRV-243) · event ไม่มีพิกัด', async () => {
    const { t } = await boot(today({ trips: [trip({ id: 't1', status: 'IN_PROGRESS' })] }), {
      location: fakeLocation({ status: 'denied' }),
    });
    await fireEvent.press(await screen.findByTestId('job-card-t1'));
    expect(await screen.findByTestId('job-geo')).toHaveTextContent('ไม่ทราบตำแหน่ง');
    await fireEvent.press(screen.getByTestId('bottom-bar-primary'));
    expect(await screen.findByText('ไม่ทราบตำแหน่งของคุณ ยืนยันหรือไม่')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('reason-rsn-gps'));
    await fireEvent.press(screen.getByTestId('sheet-ok'));
    await waitFor(async () => expect(await outbox(t)).toHaveLength(1));
    const [e] = await outbox(t);
    expect([e!.body.lat, e!.body.lng, e!.body.reasonCodeId]).toEqual([null, null, 'rsn-gps']);
  });

  it('สถานที่ไม่มีพิกัด → กดถึงจุดได้ไม่ต้องเหตุผล · นำทางด้วยที่อยู่ข้อความ', async () => {
    const base = trip({ id: 't1', status: 'IN_PROGRESS' });
    const p0 = base.stops[0]!;
    const noGeo = {
      ...base,
      stops: [{ ...p0, site: { ...p0.site, lat: null, lng: null } }, base.stops[1]!],
    };
    const { t } = await boot(today({ trips: [noGeo] }), {
      location: fakeLocation({ status: 'on', at: NEAR_A_1200 }),
    });
    await fireEvent.press(await screen.findByTestId('job-card-t1'));
    expect(await screen.findByTestId('job-geo')).toHaveTextContent('จุดหมายยังไม่มีพิกัด');
    await fireEvent.press(screen.getByTestId('job-nav'));
    expect(t.urls.at(-1)).toBe(
      'https://www.google.com/maps/dir/?api=1&destination=88%2F12%20Bangna%20Bangkok&travelmode=driving',
    );
    await fireEvent.press(screen.getByTestId('bottom-bar-primary'));
    await waitFor(async () => expect(await outbox(t)).toHaveLength(1));
    expect(screen.queryByTestId('sheet')).toBeNull();
    expect((await outbox(t))[0]!.body.reasonCodeId).toBeUndefined();
  });

  it('จุดปัจจุบัน: นำทาง (พิกัด) · โทร (dialer) · ผู้ติดต่อ + เบอร์ · สินค้า + จำนวนแผน · หมายเหตุ · stepper', async () => {
    const { t } = await boot();
    await fireEvent.press(await screen.findByTestId('job-card-t1'));
    await screen.findByTestId('screen-job');
    const cur = screen.getByTestId('stop-t1-p');
    expect(within(cur).getByText('ต้นทาง')).toBeOnTheScreen();
    expect(within(cur).getByText('Bangna DC')).toBeOnTheScreen();
    expect(within(cur).getByText('88/12 Bangna Bangkok')).toBeOnTheScreen();
    expect(within(cur).getByText('Khun Prayut')).toBeOnTheScreen();
    expect(within(cur).getByText('081-224-5510')).toBeOnTheScreen();
    expect(within(cur).getByText('PP 1102K')).toBeOnTheScreen();
    expect(within(cur).getByText('120 bag')).toBeOnTheScreen();
    expect(within(cur).getByText('Gate 3')).toBeOnTheScreen();
    const next = screen.getByTestId('stop-t1-d');
    expect(within(next).getByText('ปลายทาง 1')).toBeOnTheScreen();
    expect(within(next).getByText('รอ')).toBeOnTheScreen();
    expect(within(next).queryByText('นำทาง')).toBeNull(); // ขยายเฉพาะจุดปัจจุบัน
    expect(screen.getByText('TRP-t1 · 1 จุดส่ง · 8,600 กก.')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('job-nav'));
    await fireEvent.press(screen.getByTestId('job-call'));
    expect(t.urls).toEqual([
      'https://www.google.com/maps/dir/?api=1&destination=13.7%2C100.5&travelmode=driving',
      'tel:0812245510',
    ]);
    expect(screen.getByTestId('bottom-bar-primary')).toHaveTextContent('เริ่มงาน');
  });

  it('DRV-114 บริษัทซ่อนเบอร์ → ไม่แสดงเบอร์ แต่ปุ่มโทรยังโทรได้', async () => {
    const { t } = await boot(today(), { hideContactPhone: true });
    await fireEvent.press(await screen.findByTestId('job-card-t1'));
    await screen.findByTestId('screen-job');
    expect(screen.queryByTestId('job-contact-phone')).toBeNull();
    expect(screen.getByText('Khun Prayut')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('job-call'));
    expect(t.urls).toEqual(['tel:0812245510']);
  });

  it('งานถูกยกเลิกระหว่างอยู่ใน M3 → callout ยกเลิก ไม่มีปุ่มหลัก', async () => {
    const { srv } = await boot();
    await fireEvent.press(await screen.findByTestId('job-card-t1'));
    await screen.findByTestId('screen-job');
    srv.update(today({ trips: [trip({ id: 't1', status: 'CANCELLED' })] }));
    await run(async () => {
      await screen.getByTestId('job-scroll').props.refreshControl.props.onRefresh();
    });
    expect(await screen.findByTestId('callout-err')).toHaveTextContent('ยกเลิกโดยฝ่ายจัดรถ', {
      exact: false,
    });
    expect(screen.queryByTestId('bottom-bar-primary')).toBeNull();
  });

  it('ส่งไม่สำเร็จ/ส่งบางส่วน จาก server แสดงในป้ายและวงจุด · ทุกจุดจบ = จบเที่ยว', async () => {
    const t1 = trip({
      id: 't1',
      status: 'IN_PROGRESS',
      stops: [
        stop({ id: 'a', sequence: 1, type: 'PICKUP', status: 'COMPLETED' }),
        stop({ id: 'b', sequence: 2, status: 'COMPLETED', outcome: 'PARTIAL' }),
      ],
    });
    await boot(today({ trips: [t1] }));
    await fireEvent.press(await screen.findByTestId('job-card-t1'));
    expect(await screen.findByText('ส่งบางส่วน')).toBeOnTheScreen();
    expect(screen.getByText('ขึ้นของแล้ว')).toBeOnTheScreen();
    expect(screen.getByTestId('bottom-bar-primary')).toHaveTextContent('จบเที่ยว');
  });
});
