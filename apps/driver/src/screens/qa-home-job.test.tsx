import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';
import { AppRoot as App } from '../../App';
import type { DriverBatchEvent } from '../api/types';
import { fakeLocation } from '../jobs/location';
import { AT_A, NEAR_A_1200, driverServer, today, trip } from '../jobs/testing';
import { session, testApp } from '../session/testing';

/** QA P2D-ST3-T03 (adversarial) — ใช้ fake เดียวกับ home.flow.test */
async function run<T>(f: () => Promise<T>): Promise<T> {
  let out!: T;
  await act(async () => {
    out = await f();
  });
  return out;
}

async function boot(
  data = today(),
  o: {
    location?: ReturnType<typeof fakeLocation>;
    device?: { kv: ReturnType<typeof testApp>['kv']; dbs: ReturnType<typeof testApp>['dbs'] };
    srv?: ReturnType<typeof driverServer>;
  } = {},
) {
  const srv = o.srv ?? driverServer(data);
  const t = testApp(srv.handler, {
    session: session(),
    permDone: true,
    withEngine: true,
    location: o.location ?? fakeLocation({ status: 'on', at: AT_A }),
    ...(o.device ? { device: o.device } : {}),
  });
  const r = await render(<App app={t.app} />);
  await screen.findByTestId('screen-home');
  return { t, srv, r };
}

async function outbox(t: ReturnType<typeof testApp>) {
  return (await t.app.engine()!.items({ includeSynced: true })).map((i) => ({
    state: i.state,
    body: i.body as DriverBatchEvent,
  }));
}

describe('QA double tap', () => {
  it('M2 "เริ่มงาน" กดรัว 3 ครั้ง → DEPART เดียว', async () => {
    const { t, srv } = await boot();
    await screen.findByTestId('job-card-t1');
    t.network.set(false);
    srv.state.offline = true;
    const p = screen.getByTestId('home-primary');
    await act(async () => {
      fireEvent.press(p);
      fireEvent.press(p);
      fireEvent.press(p);
    });
    await screen.findByTestId('screen-job');
    await waitFor(async () => expect((await outbox(t)).length).toBeGreaterThan(0));
    const q = await outbox(t);
    expect(q.filter((x) => x.body.type === 'DEPART')).toHaveLength(1);
    expect(q.filter((x) => x.body.type === 'ARRIVE')).toHaveLength(0);
  });

  it('M3 "ถึงต้นทางแล้ว" กดรัว → ARRIVE เดียว', async () => {
    const { t } = await boot(today({ trips: [trip({ id: 't1', status: 'IN_PROGRESS' })] }));
    await fireEvent.press(await screen.findByTestId('job-card-t1'));
    const p = await screen.findByTestId('bottom-bar-primary');
    expect(p).toHaveTextContent('ถึงต้นทางแล้ว');
    await act(async () => {
      fireEvent.press(p);
      fireEvent.press(p);
    });
    await waitFor(() =>
      expect(screen.getByTestId('bottom-bar-primary')).toHaveTextContent('ขึ้นของ'),
    );
    const q = await outbox(t);
    expect(q.filter((x) => x.body.type === 'ARRIVE')).toHaveLength(1);
  });

  it('แผ่นเหตุผล geofence: กดยืนยันรัว → ARRIVE เดียว', async () => {
    const { t } = await boot(today({ trips: [trip({ id: 't1', status: 'IN_PROGRESS' })] }), {
      location: fakeLocation({ status: 'on', at: NEAR_A_1200 }),
    });
    await fireEvent.press(await screen.findByTestId('job-card-t1'));
    await fireEvent.press(await screen.findByTestId('bottom-bar-primary'));
    await fireEvent.press(await screen.findByTestId('reason-rsn-gps'));
    const ok = screen.getByTestId('sheet-ok');
    await act(async () => {
      fireEvent.press(ok);
      fireEvent.press(ok);
    });
    await waitFor(async () => expect((await outbox(t)).length).toBeGreaterThan(0));
    expect((await outbox(t)).filter((x) => x.body.type === 'ARRIVE')).toHaveLength(1);
  });
});

describe('QA kill/restart กลางเที่ยว', () => {
  it('ออฟไลน์ DEPART+ARRIVE → ปิดแอป → เปิดใหม่ (ยังออฟไลน์) → M2 "ทำงานต่อ" · M3 ปุ่ม "ขึ้นของ" · ไม่ส่งซ้ำ', async () => {
    const { t, srv, r } = await boot();
    await screen.findByTestId('job-card-t1');
    t.network.set(false);
    srv.state.offline = true;
    await fireEvent.press(screen.getByTestId('home-primary'));
    const p = await screen.findByTestId('bottom-bar-primary');
    await waitFor(() => expect(p).toHaveTextContent('ถึงต้นทางแล้ว'));
    await fireEvent.press(screen.getByTestId('bottom-bar-primary'));
    await waitFor(() =>
      expect(screen.getByTestId('bottom-bar-primary')).toHaveTextContent('ขึ้นของ'),
    );
    const device = { kv: t.kv, dbs: t.dbs };
    t.app.engine()?.stop();
    await act(async () => r.unmount());
    // เปิดใหม่ — /today ยังเป็นข้อมูลเดิม (server ยังไม่ได้ event) และยังออฟไลน์
    const r2 = await boot(today(), { device, srv });
    r2.t.network.set(false);
    const card = await screen.findByTestId('job-card-t1');
    expect(within(card).getByText('ถึงแล้ว')).toBeOnTheScreen();
    expect(screen.getByTestId('home-primary')).toHaveTextContent('ทำงานต่อ', { exact: false });
    await fireEvent.press(card);
    await waitFor(() =>
      expect(screen.getByTestId('bottom-bar-primary')).toHaveTextContent('ขึ้นของ'),
    );
    const q = await outbox(r2.t);
    expect(q.map((x) => x.body.type).sort()).toEqual(['ARRIVE', 'DEPART']);
  });
});

describe('QA งานยกเลิก/แก้ระหว่างทำ', () => {
  it('แผ่นเหตุผลเปิดค้าง → ฝ่ายจัดรถยกเลิกงาน (ดึงใหม่) → กดยืนยัน = ไม่ควรบันทึก ARRIVE', async () => {
    const { t, srv } = await boot(today({ trips: [trip({ id: 't1', status: 'IN_PROGRESS' })] }), {
      location: fakeLocation({ status: 'on', at: NEAR_A_1200 }),
    });
    await fireEvent.press(await screen.findByTestId('job-card-t1'));
    await fireEvent.press(await screen.findByTestId('bottom-bar-primary'));
    await fireEvent.press(await screen.findByTestId('reason-rsn-gps'));
    srv.update(today({ trips: [trip({ id: 't1', status: 'CANCELLED' })] }));
    await run(async () => {
      await screen.getByTestId('job-scroll').props.refreshControl.props.onRefresh();
    });
    await screen.findByTestId('callout-err');
    const sheetStill = screen.queryByTestId('sheet-ok');
    if (sheetStill) {
      await fireEvent.press(sheetStill);
      await act(async () => undefined);
    }
    // ข้อเสนอ: แผ่นควรปิดเมื่องานถูกยกเลิก / ไม่บันทึก event ใหม่ของงานที่ยกเลิก
    expect({ sheetStill: !!sheetStill, arrives: (await outbox(t)).length }).toEqual({
      sheetStill: false,
      arrives: 0,
    });
  });

  it('คนขับเปลี่ยนรถเอง → ไม่ควรขึ้นป้าย "มีการแก้ไข" (DRV-070 = ฝ่ายจัดรถแก้)', async () => {
    const srv = driverServer(
      today({ trips: [trip({ id: 't1', status: 'ASSIGNED', vehicleChangeable: true })] }),
    );
    // server ปลอม: เปลี่ยนรถแล้ว /today คืนรถใหม่ใน trip
    const base = srv.handler;
    const handler = (r: Parameters<typeof base>[0]) => {
      if (r.path === '/v1/driver/today/vehicle') {
        const out = base(r);
        srv.update(
          today({
            trips: [
              trip({
                id: 't1',
                status: 'ASSIGNED',
                vehicleChangeable: true,
                vehicle: { id: 'veh-2', plate: '81-3390', vehicleType: '10W' },
              }),
            ],
          }),
        );
        return out;
      }
      return base(r);
    };
    const { t } = await boot(undefined, { srv: { ...srv, handler } });
    void t;
    await fireEvent.press(await screen.findByTestId('home-vehicle'));
    await fireEvent.press(await screen.findByTestId('veh-veh-2'));
    await fireEvent.press(screen.getByTestId('sheet-ok'));
    await fireEvent.press(await screen.findByTestId('reason-rsn-gps'));
    await fireEvent.press(screen.getByTestId('sheet-ok'));
    expect(await screen.findByText('เปลี่ยนรถเป็น 81-3390')).toBeOnTheScreen();
    const card = screen.getByTestId('job-card-t1');
    expect(within(card).queryByText('มีการแก้ไข')).toBeNull();
  });
});

describe('QA GPS toggling', () => {
  it('GPS ปิด → เปิด GPS → ถึงจุดในรัศมีไม่ต้องเหตุผล · พิกัดแนบ', async () => {
    const loc = fakeLocation({ status: 'off', at: AT_A });
    const { t } = await boot(today({ trips: [trip({ id: 't1', status: 'IN_PROGRESS' })] }), {
      location: loc,
    });
    await fireEvent.press(await screen.findByTestId('job-card-t1'));
    expect(await screen.findByTestId('job-geo')).toHaveTextContent('ไม่ทราบตำแหน่ง');
    await fireEvent.press(screen.getByText('เปิด GPS'));
    await waitFor(() =>
      expect(screen.getByTestId('job-geo')).toHaveTextContent('อยู่ในพื้นที่จุดหมาย'),
    );
    await fireEvent.press(screen.getByTestId('bottom-bar-primary'));
    await waitFor(async () => expect(await outbox(t)).toHaveLength(1));
    expect(screen.queryByTestId('sheet')).toBeNull();
    expect((await outbox(t))[0]!.body.lat).toBe(AT_A.lat);
  });

  it('GPS ปิดระหว่างทาง (หลังเปิดจอ) → กดถึงจุด → ต้องใส่เหตุผล', async () => {
    const loc = fakeLocation({ status: 'on', at: AT_A });
    const { t } = await boot(today({ trips: [trip({ id: 't1', status: 'IN_PROGRESS' })] }), {
      location: loc,
    });
    await fireEvent.press(await screen.findByTestId('job-card-t1'));
    await screen.findByTestId('job-geo');
    loc.set({ status: 'off' });
    await fireEvent.press(screen.getByTestId('bottom-bar-primary'));
    expect(await screen.findByText('ไม่ทราบตำแหน่งของคุณ ยืนยันหรือไม่')).toBeOnTheScreen();
    expect(await outbox(t)).toHaveLength(0);
  });
});

describe('QA ไม่ดึง /today เบื้องหลัง', () => {
  it('แอปอยู่เบื้องหลัง + เน็ตหลุดแล้วกลับ → ไม่ควรเรียก /today', async () => {
    const handlers: ((s: AppStateStatus) => void)[] = [];
    const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation((_e, h) => {
      handlers.push(h as (s: AppStateStatus) => void);
      return { remove: () => undefined } as ReturnType<typeof AppState.addEventListener>;
    });
    try {
      const { t } = await boot();
      await screen.findByTestId('job-card-t1');
      await run(async () => {
        for (const h of handlers) h('background');
      });
      await run(async () => {
        t.network.set(false);
      });
      await run(async () => undefined);
      const base = t.seen.filter((r) => r.path === '/v1/driver/today').length;
      await run(async () => {
        t.network.set(true);
      });
      await run(async () => new Promise((r) => setTimeout(r, 50)));
      expect(t.seen.filter((r) => r.path === '/v1/driver/today').length).toBe(base);
    } finally {
      spy.mockRestore();
    }
  });
});
