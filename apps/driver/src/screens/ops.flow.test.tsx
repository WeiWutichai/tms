import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { AppRoot as App } from '../../App';
import type {
  DriverDvirItem,
  DriverExpenseItem,
  DriverIssueItem,
  DriverToday,
  DriverTripResponseItem,
} from '../api/types';
import { fakeLocation } from '../jobs/location';
import { json, type Seen } from '../api/testing';
import { AT_A, driverMe, notification, today, trip } from '../jobs/testing';
import { fakeMedia } from '../media/testing';
import { opsServer } from '../ops/testing';
import { session, testApp } from '../session/testing';

/**
 * lane mops — M6 แจ้งปัญหา · M8 เบิกเงิน · M15 ค่าใช้จ่าย · M7 ตรวจรถ · M11 งานใหม่
 * ชั้น API จริง + outbox จริง (node:sqlite) + server/GPS/เครือข่าย/กล้องปลอม
 */
async function run<T>(f: () => Promise<T>): Promise<T> {
  let out!: T;
  await act(async () => {
    out = await f();
  });
  return out;
}

async function boot(
  data: DriverToday = today(),
  o: { cam?: 'granted' | 'blocked'; notifications?: ReturnType<typeof notification>[] } = {},
) {
  const srv = opsServer(data);
  if (o.notifications) srv.state.notifications = o.notifications;
  const media = fakeMedia();
  const t = testApp(srv.handler, {
    session: session(),
    permDone: true,
    withEngine: true,
    perms: { cam: o.cam ?? 'granted' },
    location: fakeLocation({ status: 'on', at: AT_A }),
    media,
  });
  await render(<App app={t.app} />);
  await screen.findByTestId('screen-home');
  return { t, srv, media };
}

/** ถ่ายรูป 1 ใบผ่านจอกล้องกลาง (P2D-ST4-T01 — กล้องปลอม) */
async function shoot(addTestId: string) {
  await fireEvent.press(screen.getByTestId(addTestId));
  await screen.findByTestId('screen-camera');
  await fireEvent.press(screen.getByTestId('camera-shoot'));
  await waitFor(() => expect(screen.queryByTestId('screen-camera')).toBeNull());
}

/** ชนิดไฟล์ในคิวของรายการชนิดหนึ่ง */
async function fileKinds(t: ReturnType<typeof testApp>) {
  const db = t.app.workspace()!.db!;
  return (
    await db.getAllAsync<{ kind: string }>(`SELECT kind FROM files ORDER BY created_ms`, [])
  ).map((x) => x.kind);
}

function offline(x: { t: ReturnType<typeof testApp>; srv: ReturnType<typeof opsServer> }) {
  x.t.network.set(false);
  x.srv.state.offline = true;
}
async function online(x: { t: ReturnType<typeof testApp>; srv: ReturnType<typeof opsServer> }) {
  x.srv.state.offline = false;
  await run(async () => {
    x.t.network.set(true);
    await x.t.app.engine()!.syncNow();
  });
}

const issues = (srv: ReturnType<typeof opsServer>) =>
  srv.ops.batches.flatMap((b) => b.issues ?? []) as DriverIssueItem[];
const expenses = (srv: ReturnType<typeof opsServer>) =>
  srv.ops.batches.flatMap((b) => b.expenses ?? []) as DriverExpenseItem[];
const dvirs = (srv: ReturnType<typeof opsServer>) =>
  srv.ops.batches.flatMap((b) => b.dvirReports ?? []) as DriverDvirItem[];
const responses = (srv: ReturnType<typeof opsServer>) =>
  srv.ops.batches.flatMap((b) => b.tripResponses ?? []) as DriverTripResponseItem[];

/**
 * กดปุ่มสองครั้งในรอบ render เดียวกัน (handler ตัวเดิม — state `busy` ยังไม่เปลี่ยน) — review 12 ธ.ค. L-4
 * host ของ Pressable รับการกดทาง onClick → onPress ของปุ่ม
 */
async function pressTwice(testID: string) {
  const click = screen.getByTestId(testID).props.onClick as (e: object) => void;
  expect(typeof click).toBe('function');
  await act(async () => {
    click({ nativeEvent: {} });
    click({ nativeEvent: {} });
  });
}

describe('M6 แจ้งปัญหา (P2D-ST5-T03)', () => {
  it('review L-4: กด "ส่ง" แจ้งปัญหา (ไม่มีรูป) สองครั้งติดกันก่อนจอ render ใหม่ → เข้าคิวเรื่องเดียว (ไม่เกิดเรื่องซ้ำที่ server กันไม่ได้)', async () => {
    const x = await boot();
    await fireEvent.press(screen.getByTestId('tab-issue'));
    await screen.findByTestId('screen-issue');
    offline(x);
    await fireEvent.press(screen.getByTestId('issue-type-OTHER'));
    await fireEvent.changeText(screen.getByTestId('issue-desc'), 'ทางเข้าปิดซ่อม');
    await pressTwice('issue-send');
    expect(await screen.findByTestId('issue-sent')).toBeOnTheScreen();
    const items = (await x.t.app.engine()!.items({ includeSynced: true })).filter(
      (i) => i.kind === 'issue',
    );
    expect(items).toHaveLength(1);
  });

  it('แท็บ "แจ้งปัญหา" → 5 ประเภทตามต้นแบบ · รถเสีย/อุบัติเหตุ ไม่มีรูป → ส่งไม่ได้ ("ถ่ายรูปอย่างน้อย 1 รูป")', async () => {
    await boot();
    await fireEvent.press(screen.getByTestId('tab-issue'));
    expect(await screen.findByTestId('screen-issue')).toBeOnTheScreen();
    for (const l of ['รถเสีย', 'อุบัติเหตุ', 'ล่าช้า', 'ปัญหาที่ลูกค้า', 'อื่นๆ'])
      expect(screen.getByText(l)).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('issue-send'));
    expect(await screen.findByText('เลือกประเภทปัญหา')).toBeOnTheScreen();
    for (const k of ['ACCIDENT', 'BREAKDOWN']) {
      await fireEvent.press(screen.getByTestId(`issue-type-${k}`));
      expect(screen.getByText('บังคับ')).toBeOnTheScreen();
      await fireEvent.press(screen.getByTestId('issue-send'));
      expect(await screen.findByText('ถ่ายรูปอย่างน้อย 1 รูป')).toBeOnTheScreen();
    }
    expect(screen.queryByTestId('issue-sent')).toBeNull();
  });

  it('ออฟไลน์: รถเสีย + รูป + รายละเอียด → เก็บในคิว (ตำแหน่ง/เที่ยว/จุดแนบอัตโนมัติ) → ต่อเน็ต → server ได้ issues[] + รูปตามหลัง → เลขอ้างอิง ISS/WO', async () => {
    const x = await boot(today({ trips: [trip({ id: 't1', status: 'IN_PROGRESS' })] }));
    await fireEvent.press(screen.getByTestId('tab-issue'));
    await screen.findByTestId('screen-issue');
    offline(x);
    await fireEvent.press(screen.getByTestId('issue-type-BREAKDOWN'));
    await shoot('issue-photos-add');
    await waitFor(() => expect(screen.getAllByTestId('issue-photos-photo')).toHaveLength(1));
    expect(within(screen.getByTestId('issue-photos')).getByText(/^\d\d:\d\d$/)).toBeOnTheScreen();
    await fireEvent.changeText(screen.getByTestId('issue-desc'), 'ยางหลังซ้ายแตก');
    expect(screen.getByTestId('issue-loc')).toHaveTextContent('แนบอัตโนมัติ · แม่นยำ 8 ม.', {
      exact: false,
    });
    await fireEvent.press(screen.getByTestId('issue-send'));
    expect(await screen.findByTestId('issue-sent')).toBeOnTheScreen();
    expect(screen.getByText('ส่งแจ้งปัญหา "รถเสีย" แล้ว')).toBeOnTheScreen();
    expect(screen.getByText('บันทึกแล้ว จะส่งเมื่อมีสัญญาณ')).toBeOnTheScreen();
    expect(screen.getByTestId('issue-ref')).toHaveTextContent('รอส่ง', { exact: false });
    expect(await fileKinds(x.t)).toEqual(['ISSUE_PHOTO']);
    expect(issues(x.srv)).toHaveLength(0);
    await online(x);
    await waitFor(() => expect(issues(x.srv)).toHaveLength(1));
    const b = issues(x.srv)[0]!;
    expect(b).toMatchObject({
      category: 'BREAKDOWN',
      description: 'ยางหลังซ้ายแตก',
      tripId: 't1',
      tripStopId: 't1-p',
      lat: AT_A.lat,
      lng: AT_A.lng,
      accuracyM: 8,
    });
    expect(b.photoDocumentIds).toHaveLength(1);
    expect(b.clientEventId).toMatch(/^[0-9a-f-]{36}$/);
    // ผลจาก server: เลขอ้างอิงเรื่อง + ใบสั่งซ่อม (ต้นแบบ ix.refs)
    await waitFor(() =>
      expect(screen.getByTestId('issue-ref')).toHaveTextContent('ISS-2612-0001', { exact: false }),
    );
    expect(screen.getByText('WO-2612-0012')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('issue-again'));
    expect(await screen.findByTestId('issue-type-OTHER')).toBeOnTheScreen();
  });

  it('ล่าช้า ไม่บังคับรูป · ปุ่มโทรฝ่ายจัดรถใช้ได้แม้ออฟไลน์', async () => {
    const x = await boot();
    await fireEvent.press(screen.getByTestId('tab-issue'));
    await screen.findByTestId('screen-issue');
    offline(x);
    await fireEvent.press(screen.getByText('โทรหาฝ่ายจัดรถ'));
    expect(x.t.urls).toEqual(['tel:021112222']);
    await fireEvent.press(screen.getByTestId('issue-type-DELAY'));
    expect(screen.getByText('ไม่บังคับ')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('issue-send'));
    expect(await screen.findByTestId('issue-sent')).toBeOnTheScreen();
    await online(x);
    await waitFor(() => expect(issues(x.srv).map((i) => i.category)).toEqual(['DELAY']));
    expect(issues(x.srv)[0]!.photoDocumentIds).toEqual([]);
  });

  it('ไม่ได้สิทธิ์กล้อง → "ไม่ได้ให้สิทธิ์กล้อง" (ต้นแบบ addPh)', async () => {
    await boot(today(), { cam: 'blocked' });
    await fireEvent.press(screen.getByTestId('tab-issue'));
    await fireEvent.press(await screen.findByTestId('issue-photos-add'));
    expect(await screen.findByText('ไม่ได้ให้สิทธิ์กล้อง')).toBeOnTheScreen();
    expect(screen.queryByTestId('screen-camera')).toBeNull();
  });
});

describe('M8 เบิกเงิน / M15 บันทึกค่าใช้จ่าย (P2D-ST5-T05)', () => {
  const withTank = () =>
    today({
      defaultVehicle: {
        id: 'veh-1',
        plate: '70-1234',
        vehicleType: '10W',
        tankCapacityL: '200.00',
      },
      trips: [
        trip({
          id: 't1',
          status: 'IN_PROGRESS',
          vehicle: { id: 'veh-1', plate: '70-1234', vehicleType: '10W', tankCapacityL: '200.00' },
        }),
      ],
    });

  it('M8: คงเหลือ/ได้รับ/ใช้ไป จาก server · รายการ อนุมัติ/ปฏิเสธ + เหตุผล · "บันทึกค่าใช้จ่าย" → M15', async () => {
    await boot();
    await fireEvent.press(screen.getByTestId('tab-adv'));
    expect(await screen.findByTestId('screen-adv')).toBeOnTheScreen();
    await waitFor(() => expect(screen.getByTestId('adv-remain')).toHaveTextContent('฿1,019.72'));
    expect(screen.getByText('ADV-2611-0021 · TRP-2611-0041')).toBeOnTheScreen();
    expect(screen.getByTestId('adv-received')).toHaveTextContent('฿3,000.00', { exact: false });
    expect(screen.getByTestId('adv-used')).toHaveTextContent('฿1,980.28', { exact: false });
    const fuel = screen.getByTestId('exp-row-fl-1');
    expect(within(fuel).getByText('น้ำมัน')).toBeOnTheScreen();
    expect(within(fuel).getByText('อนุมัติ')).toBeOnTheScreen();
    expect(within(fuel).getByText(/62\.00 ลิตร · ไมล์ 245,010/)).toBeOnTheScreen();
    expect(within(screen.getByTestId('exp-row-fl-2')).getByText('ปฏิเสธ')).toBeOnTheScreen();
    expect(within(screen.getByTestId('exp-row-fl-2')).getByText(/No receipt/)).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('adv-add'));
    expect(await screen.findByTestId('screen-exp')).toBeOnTheScreen();
  });

  it('M15: ไม่มีรูปใบเสร็จ → ส่งไม่ได้ · น้ำมัน 450 ลิตร ถัง 200 → ส่งไม่ได้ · ยอดไม่ตรงลิตร×ราคา → ส่งไม่ได้', async () => {
    await boot(withTank());
    await fireEvent.press(screen.getByTestId('tab-adv'));
    await fireEvent.press(await screen.findByTestId('adv-add'));
    await screen.findByTestId('screen-exp');
    expect(screen.getByText('ถ่ายรูปใบเสร็จก่อน แล้วกรอกรายละเอียดตามใบเสร็จ')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('exp-send'));
    expect(await screen.findByText('ถ่ายรูปใบเสร็จก่อน')).toBeOnTheScreen();
    await shoot('exp-receipt-add');
    await screen.findByTestId('exp-liters');
    expect(screen.getByTestId('exp-date').props.value).toMatch(/^\d{1,2} \S+ \d{4}$/);
    await fireEvent.press(screen.getByTestId('exp-send'));
    expect(await screen.findByText('กรอกยอดรวม')).toBeOnTheScreen();
    await fireEvent.changeText(screen.getByTestId('exp-amount'), '14,139.00');
    await fireEvent.press(screen.getByTestId('exp-send'));
    expect(await screen.findByText('กรอกลิตรและเลขไมล์')).toBeOnTheScreen();
    await fireEvent.changeText(screen.getByTestId('exp-liters'), '450');
    await fireEvent.changeText(screen.getByTestId('exp-ppl'), '31.42');
    await fireEvent.changeText(screen.getByTestId('exp-odo'), '245,300');
    expect(screen.getByTestId('exp-overtank')).toHaveTextContent('ลิตรเกินความจุถัง 200.00 ลิตร');
    await fireEvent.press(screen.getByTestId('exp-send'));
    expect(await screen.findAllByText('ลิตรเกินความจุถัง 200.00 ลิตร')).toHaveLength(2);
    await fireEvent.changeText(screen.getByTestId('exp-liters'), '182.40');
    expect(screen.getByTestId('exp-mismatch')).toHaveTextContent(
      'ลิตร × ราคา/ลิตร = ฿5,731.01 ไม่ตรงกับยอดรวม',
    );
    await fireEvent.press(screen.getByTestId('exp-send'));
    expect(await screen.findAllByText('ลิตร × ราคา/ลิตร = ฿5,731.01 ไม่ตรงกับยอดรวม')).toHaveLength(
      2,
    );
    expect(screen.getByTestId('screen-exp')).toBeOnTheScreen();
  });

  it('review L-4: กด "บันทึก" ค่าใช้จ่ายสองครั้งติดกันก่อนจอ render ใหม่ → บันทึกรายการเดียว ไม่ขึ้น "บันทึกไม่สำเร็จ"', async () => {
    const x = await boot(withTank());
    await fireEvent.press(screen.getByTestId('tab-adv'));
    await fireEvent.press(await screen.findByTestId('adv-add'));
    await screen.findByTestId('screen-exp');
    offline(x);
    await shoot('exp-receipt-add');
    await fireEvent.changeText(await screen.findByTestId('exp-liters'), '182.40');
    await fireEvent.changeText(screen.getByTestId('exp-ppl'), '31.42');
    await fireEvent.changeText(screen.getByTestId('exp-amount'), '5,731.01');
    await fireEvent.changeText(screen.getByTestId('exp-odo'), '245,300');
    await pressTwice('exp-send');
    expect(await screen.findByTestId('screen-adv')).toBeOnTheScreen();
    const items = (await x.t.app.engine()!.items({ includeSynced: true })).filter(
      (i) => i.kind === 'expense',
    );
    expect(items).toHaveLength(1);
    expect(await fileKinds(x.t)).toEqual(['RECEIPT']);
    // ครั้งที่สองไม่ได้ไปชน id ไฟล์ใบเสร็จซ้ำในคิว (เดิม = error + toast บันทึกไม่สำเร็จ ทั้งที่บันทึกแล้ว)
    // (server ปลอมตอบ 404 ให้ endpoint ที่ test นี้ไม่ได้จำลอง — ไม่เกี่ยว)
    expect(x.t.errors.filter((e) => !String(e).includes('not_found'))).toEqual([]);
  });

  it('ออฟไลน์ → M8 "รอส่ง" → ต่อเน็ต → server ได้ expenses[] (เงิน/ลิตรเป็น string ไม่มี float) → อนุมัติในเว็บ → M8 "อนุมัติ"', async () => {
    const x = await boot(withTank());
    await fireEvent.press(screen.getByTestId('tab-adv'));
    await fireEvent.press(await screen.findByTestId('adv-add'));
    await screen.findByTestId('screen-exp');
    offline(x);
    await shoot('exp-receipt-add');
    await fireEvent.changeText(await screen.findByTestId('exp-st'), 'PTT Bangna');
    await fireEvent.changeText(screen.getByTestId('exp-liters'), '182.40');
    await fireEvent.changeText(screen.getByTestId('exp-ppl'), '31.42');
    await fireEvent.changeText(screen.getByTestId('exp-amount'), '5,731.01');
    await fireEvent.changeText(screen.getByTestId('exp-odo'), '245,300');
    await fireEvent.press(screen.getByTestId('exp-send'));
    expect(await screen.findByTestId('screen-adv')).toBeOnTheScreen();
    expect(await screen.findByText('บันทึกน้ำมัน ฿5,731.01')).toBeOnTheScreen();
    expect(screen.getByText('บันทึกแล้ว จะส่งเมื่อมีสัญญาณ')).toBeOnTheScreen();
    await waitFor(() => expect(screen.getAllByText('รอส่ง').length).toBeGreaterThan(0));
    expect(await fileKinds(x.t)).toEqual(['RECEIPT']);
    await online(x);
    await waitFor(() => expect(expenses(x.srv)).toHaveLength(1));
    const e = expenses(x.srv)[0]!;
    expect(e).toMatchObject({
      entryType: 'FUEL',
      amount: '5731.01',
      liters: '182.40',
      pricePerLiter: '31.42',
      odometerKm: 245300,
      stationName: 'PTT Bangna',
      tripId: 't1',
    });
    for (const k of ['amount', 'liters', 'pricePerLiter'] as const)
      expect(typeof e[k]).toBe('string');
    expect(e.receiptDocumentId).toMatch(/^[0-9a-f-]{36}$/);
    // ผู้อนุมัติในเว็บอนุมัติแล้ว → เปิด M8 ใหม่ = "อนุมัติ"
    x.srv.ops.expenses.expenses.unshift({
      id: 'fl-9',
      logNo: 'FL-9',
      clientEventId: e.clientEventId,
      entryType: 'FUEL',
      amount: '5731.01',
      liters: '182.40',
      odometerKm: 245300,
      stationName: 'PTT Bangna',
      occurredAt: e.occurredAt,
      status: 'APPROVED',
      rejectReason: null,
    });
    await fireEvent.press(screen.getByTestId('tab-home'));
    await fireEvent.press(await screen.findByTestId('tab-adv'));
    await waitFor(() =>
      expect(within(screen.getByTestId('exp-row-fl-9')).getByText('อนุมัติ')).toBeOnTheScreen(),
    );
    expect(screen.queryByText('รอส่ง')).toBeNull();
  });
});

describe('M15 คนขับไม่มีรถประจำและไม่มีเที่ยว (UAT 13 ธ.ค. — ส่งไม่ได้และไม่บอกเหตุผล)', () => {
  const NO_VEH = 'ยังไม่มีรถที่ผูกกับคุณ แจ้งฝ่ายจัดรถให้กำหนดรถประจำ หรือบันทึกระหว่างมีเที่ยว';
  const noVehicle = () => today({ trips: [], defaultVehicle: null });
  /** server จริงตอบแบบนี้ (apps/api test/driver-ops.test.ts): 207 rejected + errors[{ field, code }] */
  async function bootNoVeh(
    data = noVehicle(),
    o: { plate?: string | null; refuse?: boolean } = {},
  ) {
    const srv = opsServer(data);
    const me = driverMe();
    srv.state.me = { ...me, driver: { ...me.driver, defaultVehiclePlate: o.plate ?? null } };
    const st = { refuse: o.refuse !== false, status: 422 };
    const handler = (r: Seen) => {
      const ex = (r.body as { expenses?: { clientEventId: string }[] } | null)?.expenses;
      if (!srv.state.offline && st.refuse && r.path === '/v1/driver/events' && ex?.length)
        return json(207, {
          results: ex.map((x, i) => ({
            kind: 'expense',
            clientEventId: x.clientEventId,
            status: 'rejected',
            serverId: null,
            error: {
              code: st.status === 422 ? 'validation_failed' : 'driver_tenant_unavailable',
              status: st.status,
              title: 'x',
              ...(st.status === 422
                ? {
                    errors: [
                      { field: `expenses.${i}.vehicleId`, code: 'vehicle_required', message: 'x' },
                    ],
                  }
                : {}),
            },
          })),
          serverTime: '2026-12-01T01:00:00.000Z',
        });
      return srv.handler(r);
    };
    const media = fakeMedia();
    const t = testApp(handler, {
      session: session(),
      permDone: true,
      withEngine: true,
      perms: { cam: 'granted' },
      location: fakeLocation({ status: 'on', at: AT_A }),
      media,
    });
    await render(<App app={t.app} />);
    await screen.findByTestId('screen-home');
    return { t, srv, st };
  }
  const toExp = async () => {
    await fireEvent.press(screen.getByTestId('tab-adv'));
    await fireEvent.press(await screen.findByTestId('adv-add'));
    await screen.findByTestId('screen-exp');
  };
  /** กดส่ง (ออนไลน์) แล้วรอรอบส่งของคิวจบ */
  const send = async (x: { t: ReturnType<typeof testApp> }) => {
    await fireEvent.press(screen.getByTestId('exp-send'));
    await run(() => x.t.app.engine()!.syncNow());
  };
  const fillToll = async () => {
    await fireEvent.press(screen.getByTestId('exp-type-TOLL'));
    await shoot('exp-receipt-add');
    await fireEvent.changeText(await screen.findByTestId('exp-amount'), '85');
  };

  it('ออนไลน์และรู้ว่าไม่มีรถ → บอกก่อนกรอก (callout) + ปุ่มส่งกดไม่ได้พร้อมเหตุผล · ไม่มีอะไรเข้าคิว', async () => {
    const x = await bootNoVeh();
    await toExp();
    expect(await screen.findByText('ยังไม่มีรถที่ผูกกับคุณ')).toBeOnTheScreen();
    expect(
      screen.getByText('แจ้งฝ่ายจัดรถให้กำหนดรถประจำ หรือบันทึกค่าใช้จ่ายระหว่างมีเที่ยว'),
    ).toBeOnTheScreen();
    await fillToll();
    await fireEvent.press(screen.getByTestId('exp-send'));
    expect(await screen.findByText(NO_VEH)).toBeOnTheScreen();
    expect(screen.getByTestId('screen-exp')).toBeOnTheScreen();
    expect(await x.t.app.engine()!.items({ includeSynced: true })).toEqual([]);
  });

  it('มีรถประจำ / มีเที่ยวที่กำลังทำซึ่งมีรถ → ไม่เตือน ส่งได้ตามเดิม', async () => {
    const x = await bootNoVeh(noVehicle(), { plate: '70-1234', refuse: false });
    await toExp();
    await fillToll();
    expect(screen.queryByText('ยังไม่มีรถที่ผูกกับคุณ')).toBeNull();
    await send(x);
    expect(await screen.findByTestId('screen-adv')).toBeOnTheScreen();
  });

  it('ไม่มีรถประจำแต่มีเที่ยวที่กำลังทำ (รถของเที่ยว) → ไม่เตือน ส่งได้ (ผูกกับเที่ยว)', async () => {
    const x = await bootNoVeh(
      today({
        defaultVehicle: null,
        trips: [
          trip({
            id: 't1',
            status: 'IN_PROGRESS',
            vehicle: { id: 'veh-1', plate: '70-1234', vehicleType: '10W', tankCapacityL: null },
          }),
        ],
      }),
      { refuse: false },
    );
    await toExp();
    await fillToll();
    expect(screen.queryByText('ยังไม่มีรถที่ผูกกับคุณ')).toBeNull();
    await send(x);
    expect(await screen.findByTestId('screen-adv')).toBeOnTheScreen();
    await waitFor(() => expect(expenses(x.srv)).toHaveLength(1));
    expect(expenses(x.srv)[0]).toMatchObject({ tripId: 't1' });
  });

  it('ออฟไลน์ (ไม่รู้) → บันทึกได้ตามเดิม → server ปฏิเสธ `vehicle_required` → แท็บเบิกเงิน + คิวส่งข้อมูลบอกเหตุผลเจาะจง (รวมแถวรูป) → "ไม่ส่งรายการนี้" + ยืนยัน → server เก็บรายการ + ใบเสร็จขึ้น → คิวว่าง', async () => {
    const x = await bootNoVeh();
    await toExp();
    offline(x);
    // โปรไฟล์ล่าสุดดึงไม่ได้ (ออฟไลน์) → ไม่เดา: ไม่เตือน ไม่บล็อก
    await run(async () => {
      await fireEvent.press(screen.getByTestId('app-bar-back'));
    });
    await fireEvent.press(await screen.findByTestId('adv-add'));
    await screen.findByTestId('screen-exp');
    expect(screen.queryByText('ยังไม่มีรถที่ผูกกับคุณ')).toBeNull();
    await fillToll();
    await fireEvent.press(screen.getByTestId('exp-send'));
    expect(await screen.findByTestId('screen-adv')).toBeOnTheScreen();
    const engine = x.t.app.engine()!;
    const [item] = await engine.items({ includeSynced: true });
    const id = item!.clientEventId;
    await online(x);
    await waitFor(async () => expect((await engine.status()).failed).toBe(1));
    // เหตุผลที่ server ปฏิเสธถูกเก็บกับรายการ (ช่อง + รหัส ไม่เก็บข้อความ)
    expect((await engine.items())[0]!.error).toMatchObject({
      code: 'validation_failed',
      status: 422,
      errors: [{ field: 'expenses.0.vehicleId', code: 'vehicle_required' }],
    });
    // แท็บเบิกเงิน: ป้าย "ส่งไม่ได้" + เหตุผล
    const advRow = await screen.findByTestId(`exp-row-${id}`);
    expect(within(advRow).getByText('ส่งไม่ได้')).toBeOnTheScreen();
    expect(within(advRow).getByTestId(`exp-row-why-${id}`)).toHaveTextContent(NO_VEH);
    // คิวส่งข้อมูล: รายการ + แถวรูปใบเสร็จ บอกเหตุผลเดียวกัน (ไม่ใช่ "ข้อมูลไม่ถูกต้อง" / "ทำรายการไม่สำเร็จ")
    await fireEvent.press(screen.getByTestId('app-bar-sync'));
    await screen.findByTestId('screen-queue');
    const row = await screen.findByTestId(`queue-row-${id}`);
    expect(within(row).getByText(new RegExp(`^${NO_VEH} · ลองแล้ว \\d+ ครั้ง$`))).toBeOnTheScreen();
    const fileRow = screen.getByTestId(`queue-row-files:${id}`);
    expect(within(fileRow).getByText(new RegExp(`^${NO_VEH}`))).toBeOnTheScreen();
    expect(screen.queryByText(/ทำรายการไม่สำเร็จ/)).toBeNull();
    expect(screen.queryByTestId(`queue-discard-files:${id}`)).toBeNull();
    expect(await run(() => x.t.app.signOut())).toMatchObject({
      ok: false,
      check: { failed: 1 },
    });
    // ทิ้ง: ต้องยืนยัน + เหตุผล
    await fireEvent.press(screen.getByTestId(`queue-discard-${id}`));
    await fireEvent.press(await screen.findByText('ยืนยันไม่ส่ง'));
    expect(x.srv.state.discarded).toHaveLength(0);
    await fireEvent.changeText(screen.getByTestId('reason-note'), 'จะบันทึกใหม่ตอนมีเที่ยว');
    await fireEvent.press(screen.getByText('ยืนยันไม่ส่ง'));
    expect(await screen.findByText('นำออกจากคิวแล้ว')).toBeOnTheScreen();
    await run(() => engine.syncNow());
    expect(x.srv.state.discarded).toMatchObject([
      {
        kind: 'expense',
        clientEventId: id,
        reason: 'จะบันทึกใหม่ตอนมีเที่ยว',
        errorCode: 'validation_failed',
        errorStatus: 422,
        item: { clientEventId: id, entryType: 'TOLL', amount: '85' },
      },
    ]);
    // ใบเสร็จที่ผูกกับรายการ: อัปโหลดเป็นหลักฐานแล้วออกจากคิว (ไม่ค้าง "ส่งไม่ได้")
    await waitFor(async () =>
      expect(await engine.status()).toMatchObject({
        failed: 0,
        pending: 0,
        pendingFiles: 0,
        failedFiles: 0,
      }),
    );
    expect([...x.srv.state.documents.values()]).toMatchObject([
      { status: 'ready', body: { kind: 'RECEIPT', clientEventId: id } },
    ]);
    expect(await engine.items({ includeSynced: true })).toEqual([]);
    expect(await run(() => x.t.app.signOut())).toEqual({ ok: true });
  });

  it('ฝ่ายจัดรถกำหนดรถประจำแล้ว → "ส่งซ้ำ" ผ่าน (ไม่ต้องทิ้ง) · ปฏิเสธด้วยเรื่องบัญชี (403) = ไม่มีปุ่มทิ้ง', async () => {
    const x = await bootNoVeh(noVehicle(), { plate: '70-1234' });
    x.st.status = 403;
    await toExp();
    await fillToll();
    await send(x);
    await screen.findByTestId('screen-adv');
    const engine = x.t.app.engine()!;
    await waitFor(async () => expect((await engine.status()).failed).toBe(1));
    const id = (await engine.items())[0]!.clientEventId;
    await fireEvent.press(screen.getByTestId('app-bar-sync'));
    await screen.findByTestId(`queue-retry-${id}`);
    expect(screen.queryByTestId(`queue-discard-${id}`)).toBeNull();
    expect(await run(() => engine.discardFailed({ clientEventId: id, reason: 'abc' }))).toBe(
      'pending',
    );
    expect(x.srv.state.discarded).toHaveLength(0);
    x.st.refuse = false;
    await fireEvent.press(screen.getByTestId(`queue-retry-${id}`));
    await run(() => engine.syncNow());
    await waitFor(() => expect(expenses(x.srv)).toHaveLength(1));
    await waitFor(async () =>
      expect(await engine.status()).toMatchObject({ failed: 0, pending: 0, failedFiles: 0 }),
    );
  });
});

describe('M7 ตรวจรถก่อนออก (P2D-ST7-T02)', () => {
  const required = (o: Partial<DriverToday> = {}) =>
    today({
      dvir: { required: true, vehicleId: 'veh-1', doneToday: false, last: null },
      trips: [
        trip({ id: 't1', plannedStartAt: '2026-12-01T08:00:00+07:00' }),
        trip({ id: 't2', plannedStartAt: '2026-12-01T14:00:00+07:00' }),
      ],
      ...o,
    });

  it('ไม่บังคับ (ค่าเริ่ม) → ไม่มีการ์ด/ไม่กั้นเริ่มงาน', async () => {
    await boot();
    await screen.findByTestId('job-card-t1');
    expect(screen.queryByText('ยังไม่ได้ตรวจรถวันนี้')).toBeNull();
    expect(screen.getByTestId('home-primary')).toHaveTextContent('เริ่มงาน DO-t1');
  });

  it('บังคับ: การ์ดใน M2 + เริ่มงาน → M7 · ครบทุกข้อ + เลขไมล์ → ออฟไลน์ → เริ่มงานต่อ (DEPART) · เที่ยวบ่ายไม่ต้องตรวจซ้ำ', async () => {
    const x = await boot(required());
    await screen.findByTestId('job-card-t1');
    expect(screen.getByTestId('callout-warn')).toHaveTextContent('ยังไม่ได้ตรวจรถวันนี้', {
      exact: false,
    });
    expect(screen.getByTestId('home-vehicle-sub')).toHaveTextContent('10W · ยังไม่ได้ตรวจรถวันนี้');
    await fireEvent.press(screen.getByTestId('home-primary'));
    expect(await screen.findByTestId('screen-dvir')).toBeOnTheScreen();
    expect(screen.getByText('ตรวจรถก่อนเริ่มงานแรกของวัน')).toBeOnTheScreen();
    await screen.findByTestId('dvir-item-TIRES');
    expect(screen.getByText('รายการตรวจ 3 ข้อ')).toBeOnTheScreen();
    expect(screen.getAllByText('ข้อวิกฤต')).toHaveLength(2);
    // เวลาสัมพัทธ์ขึ้นกับวันที่เครื่อง ("เมื่อวาน" / "30 พ.ย.")
    expect(screen.getByText(/^ครั้งก่อน 244,872 กม\. · .*18:40 น\.$/)).toBeOnTheScreen();
    offline(x);
    await fireEvent.press(screen.getByTestId('dvir-primary'));
    expect(await screen.findByText('ตรวจให้ครบ 3 ข้อ (เหลือ 3)')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('dvir-all-ok'));
    expect(screen.getByTestId('dvir-prog')).toHaveTextContent('ตรวจแล้ว 3/3');
    await fireEvent.press(screen.getByTestId('dvir-primary'));
    expect(await screen.findByText('กรอกเลขไมล์เริ่มต้น')).toBeOnTheScreen();
    await fireEvent.changeText(screen.getByTestId('dvir-odo'), '245,180');
    await fireEvent.press(screen.getByTestId('dvir-primary'));
    // ตรวจผ่าน → เริ่มงานที่กดมา → M3
    expect(await screen.findByTestId('screen-job')).toBeOnTheScreen();
    expect(await screen.findByText('เริ่มงาน DO-t1')).toBeOnTheScreen();
    await online(x);
    await waitFor(() => expect(dvirs(x.srv)).toHaveLength(1));
    expect(dvirs(x.srv)[0]).toMatchObject({
      vehicleId: 'veh-1',
      inspectionType: 'PRE_TRIP',
      odometerKm: 245180,
      tripId: 't1',
      items: [
        { itemCode: 'TIRES', status: 'PASS', photoDocumentIds: [] },
        { itemCode: 'LIGHTS', status: 'PASS', photoDocumentIds: [] },
        { itemCode: 'HORN', status: 'PASS', photoDocumentIds: [] },
      ],
    });
    expect(x.srv.state.events.map((e) => e.type)).toEqual(['DEPART']);
    // ตรวจเช้าแล้ว: เที่ยวบ่าย (t2) ไม่ต้องตรวจซ้ำ
    await fireEvent.press(screen.getByTestId('app-bar-back'));
    await fireEvent.press(await screen.findByTestId('job-card-t2'));
    expect(await screen.findByTestId('bottom-bar-primary')).toHaveTextContent('เริ่มงาน');
    expect(screen.queryByText('ตรวจรถก่อนเริ่มงาน')).toBeNull();
    await fireEvent.press(screen.getByTestId('app-bar-back'));
    expect(screen.queryByTestId('callout-warn')).toBeNull();
    expect(screen.getByTestId('home-vehicle-sub')).toHaveTextContent(/ตรวจรถแล้ว \d\d:\d\d น\./);
  });

  it('ผิดปกติ → รูป + หมายเหตุบังคับ · ข้อวิกฤต → callout แดง (DR-04 ไม่บล็อก) → แจ้งฝ่ายจัดรถ → ออกรถโดยระบุเหตุผล ≥ 10 ตัว → dvirOverrides[] + DEPART', async () => {
    const x = await boot(required());
    await screen.findByTestId('job-card-t1');
    await fireEvent.press(screen.getByTestId('home-primary'));
    await screen.findByTestId('dvir-item-TIRES');
    await fireEvent.press(screen.getByTestId('dvir-seg-TIRES-FAIL'));
    expect(screen.getByTestId('callout-err')).toHaveTextContent(
      'Tyres ผิดปกติ ควรให้ฝ่ายจัดรถตรวจก่อน ออกรถได้เมื่อระบุเหตุผล',
      { exact: false },
    );
    expect(screen.queryByText('ห้ามออกรถ')).toBeNull();
    await fireEvent.changeText(screen.getByTestId('dvir-odo'), '245180');
    expect(screen.getByTestId('dvir-primary')).toHaveTextContent('แจ้งฝ่ายจัดรถ');
    await fireEvent.press(screen.getByTestId('dvir-primary'));
    // ข้อวิกฤตอื่นยังไม่ตรวจ → ส่งไม่ได้ (server ไม่รับ NA ของข้อวิกฤต — critical_na ทำให้ใบค้างในคิว)
    expect(await screen.findByText('ตรวจข้อวิกฤตให้ครบ (เหลือ 1)')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('dvir-seg-LIGHTS-PASS'));
    await fireEvent.press(screen.getByTestId('dvir-primary'));
    expect(await screen.findByText('ถ่ายรูปและเขียนหมายเหตุข้อที่ผิดปกติ')).toBeOnTheScreen();
    await shoot('dvir-photos-TIRES-add');
    await fireEvent.changeText(screen.getByTestId('dvir-note-TIRES'), 'ยางแบน');
    await fireEvent.press(screen.getByTestId('dvir-primary'));
    // ส่งแล้ว: callout info + WO จาก server · ปุ่มออกรถโดยระบุเหตุผล
    await waitFor(() => expect(screen.getByTestId('callout-info')).toBeOnTheScreen());
    await waitFor(() =>
      expect(screen.getByTestId('callout-info')).toHaveTextContent('สร้างใบสั่งซ่อม WO-2612-0013', {
        exact: false,
      }),
    );
    const d = dvirs(x.srv)[0]!;
    expect(d.items.map((i) => [i.itemCode, i.status])).toEqual([
      ['TIRES', 'FAIL'],
      ['LIGHTS', 'PASS'],
      ['HORN', 'NA'],
    ]);
    expect(d.items[0]).toMatchObject({ note: 'ยางแบน' });
    expect(d.items[0]!.photoDocumentIds).toHaveLength(1);
    expect(screen.getByTestId('dvir-primary')).toHaveTextContent('ออกรถโดยระบุเหตุผล');
    await fireEvent.press(screen.getByTestId('dvir-primary'));
    await fireEvent.changeText(await screen.findByTestId('dvir-reason'), 'สั้นไป');
    await fireEvent.press(screen.getByTestId('sheet-ok'));
    expect(x.srv.ops.batches.flatMap((b) => b.dvirOverrides ?? [])).toHaveLength(0);
    await fireEvent.changeText(screen.getByTestId('dvir-reason'), 'ฝ่ายจัดรถอนุญาตทางโทรศัพท์');
    await fireEvent.press(screen.getByTestId('sheet-ok'));
    expect(await screen.findByTestId('screen-job')).toBeOnTheScreen();
    await waitFor(() =>
      expect(x.srv.ops.batches.flatMap((b) => b.dvirOverrides ?? [])).toEqual([
        expect.objectContaining({
          dvirClientEventId: d.clientEventId,
          reason: 'ฝ่ายจัดรถอนุญาตทางโทรศัพท์',
        }),
      ]),
    );
    await waitFor(() => expect(x.srv.state.events.map((e) => e.type)).toEqual(['DEPART']));
  });

  it('บริษัทปิดทำงานออฟไลน์: ตรวจรถออฟไลน์บันทึกได้ แต่เริ่มงานไม่ได้ → M3 บอกเหตุผลชัด ยังไม่เริ่มงาน', async () => {
    const x = await boot(required({ appSettings: { offlineEnabled: false } }));
    await screen.findByTestId('job-card-t1');
    await fireEvent.press(screen.getByTestId('home-primary'));
    await screen.findByTestId('dvir-item-TIRES');
    offline(x);
    await fireEvent.press(screen.getByTestId('dvir-all-ok'));
    await fireEvent.changeText(screen.getByTestId('dvir-odo'), '245180');
    await fireEvent.press(screen.getByTestId('dvir-primary'));
    expect(await screen.findByTestId('screen-job')).toBeOnTheScreen();
    expect(
      await screen.findByText('ไม่มีอินเทอร์เน็ต บริษัทให้รับหรือเริ่มงานเมื่อออนไลน์เท่านั้น'),
    ).toBeOnTheScreen();
    expect(screen.getByTestId('bottom-bar-primary')).toHaveTextContent('เริ่มงาน');
    const kinds = (await x.t.app.engine()!.items()).map((i) => i.kind);
    expect(kinds).toEqual(['dvirReport']);
  });

  it('ออฟไลน์และไม่เคยโหลดรายการตรวจ → แจ้ง "โหลดรายการตรวจไม่ได้" · เคยโหลดแล้ว → ตรวจออฟไลน์ได้ด้วยชุดในเครื่อง', async () => {
    const x = await boot(required());
    await screen.findByTestId('job-card-t1');
    offline(x);
    await fireEvent.press(screen.getByTestId('home-primary'));
    expect(await screen.findByText('โหลดรายการตรวจไม่ได้')).toBeOnTheScreen();
    expect(screen.queryByTestId('dvir-primary')).toBeNull();
    // ต่อเน็ต → ลองใหม่ → โหลดได้ (เก็บในเครื่อง) → ออกจากจอ → ออฟไลน์อีกครั้ง → ยังตรวจได้
    x.srv.state.offline = false;
    await fireEvent.press(screen.getByText('ลองใหม่'));
    await screen.findByTestId('dvir-item-TIRES');
    await fireEvent.press(screen.getByTestId('app-bar-back'));
    x.srv.state.offline = true;
    await fireEvent.press(await screen.findByTestId('home-primary'));
    expect(await screen.findByTestId('dvir-item-TIRES')).toBeOnTheScreen();
    expect(x.srv.ops.templateCalls).toBe(1);
  });
});

describe('M11 งานใหม่ รับ/ปฏิเสธงาน (P2D-ST6-T03)', () => {
  const offer = (requireAcceptance: boolean) =>
    today({
      appSettings: { requireAcceptance },
      trips: [
        trip({ id: 't1' }),
        trip({
          id: 't9',
          plannedStartAt: '2026-12-01T14:00:00+07:00',
          acceptance: { required: true, status: 'PENDING', respondBy: '2026-12-01T14:52:00+07:00' },
        }),
      ],
    });

  it('ค่าตั้ง false → ไม่มีจอนี้และไม่มีผลข้างเคียง (งานแสดงตามปกติ)', async () => {
    await boot(offer(false));
    expect(await screen.findByTestId('job-card-t9')).toBeOnTheScreen();
    expect(screen.queryByText('งานใหม่รอตอบรับ')).toBeNull();
    expect(screen.queryByTestId('offer-card-t9')).toBeNull();
  });

  it('ค่าตั้ง true → "งานใหม่รอตอบรับ" (ไม่อยู่ในงานวันนี้) → M11 → รับงาน (ออฟไลน์) → เป็นงานปกติ → server ได้ ACCEPT', async () => {
    const x = await boot(offer(true));
    const card = await screen.findByTestId('offer-card-t9');
    expect(screen.getByText('งานใหม่รอตอบรับ')).toBeOnTheScreen();
    expect(within(card).getByText('รอตอบรับ')).toBeOnTheScreen();
    expect(within(card).getByText(/ตอบภายใน 14:52/)).toBeOnTheScreen();
    expect(screen.queryByTestId('job-card-t9')).toBeNull();
    await fireEvent.press(card);
    expect(await screen.findByTestId('screen-newjob')).toBeOnTheScreen();
    expect(screen.getByText('ตอบภายใน 14:52')).toBeOnTheScreen();
    expect(screen.getByText('วันนี้ 14:00 น.')).toBeOnTheScreen();
    expect(screen.getByText('ฝ่ายจัดรถ · 02-111-2222')).toBeOnTheScreen();
    offline(x);
    await fireEvent.press(screen.getByTestId('nj-accept'));
    expect(await screen.findByTestId('job-card-t9')).toBeOnTheScreen();
    expect(screen.getByText('รับงาน DO-t9')).toBeOnTheScreen();
    expect(screen.queryByTestId('offer-card-t9')).toBeNull();
    await online(x);
    await waitFor(() =>
      expect(responses(x.srv)).toEqual([
        expect.objectContaining({ tripId: 't9', response: 'ACCEPT' }),
      ]),
    );
  });

  it('M18: แจ้งเตือน "งานใหม่" ของเที่ยวที่รอตอบรับ → เปิด M11 (ต้นแบบ n.go = newjob) · ตอบแล้ว → เปิด M3', async () => {
    const n = notification({
      id: 'n9',
      kind: 'NEW_JOB',
      tripId: 't9',
      vars: { tripNo: 'TRP-t9', from: 'Bangna', to: 'Chonburi', at: '2026-12-01T07:00:00.000Z' },
      createdAt: '2026-12-01T03:05:00.000Z',
    });
    await boot(offer(true), { notifications: [n] });
    await screen.findByTestId('offer-card-t9');
    await fireEvent.press(screen.getByTestId('app-bar-bell'));
    await fireEvent.press(await screen.findByTestId('notif-n9'));
    expect(await screen.findByTestId('screen-newjob')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('nj-accept'));
    await screen.findByTestId('job-card-t9');
    await fireEvent.press(screen.getByTestId('app-bar-bell'));
    await fireEvent.press(await screen.findByTestId('notif-n9'));
    expect(await screen.findByTestId('screen-job')).toBeOnTheScreen();
  });

  it('ปฏิเสธ → เหตุผลบังคับ → ไม่แสดงงาน → server ได้ REJECT + เหตุผล + หมายเหตุ', async () => {
    const x = await boot(offer(true));
    await fireEvent.press(await screen.findByTestId('offer-card-t9'));
    await screen.findByTestId('screen-newjob');
    await fireEvent.press(screen.getByText('ปฏิเสธ'));
    expect(await screen.findByText('ปฏิเสธงาน DO-t9')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('sheet-ok'));
    expect(await screen.findByText('เลือกเหตุผล')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('nj-reason-TOO_FAR'));
    await fireEvent.changeText(screen.getByTestId('nj-note'), 'อยู่ระยอง');
    await fireEvent.press(screen.getByTestId('sheet-ok'));
    expect(await screen.findByTestId('screen-home')).toBeOnTheScreen();
    expect(await screen.findByText('ปฏิเสธงาน DO-t9 · อยู่ไกลจุดรับเกินไป')).toBeOnTheScreen();
    expect(screen.queryByTestId('offer-card-t9')).toBeNull();
    expect(screen.queryByTestId('job-card-t9')).toBeNull();
    await waitFor(() =>
      expect(responses(x.srv)).toEqual([
        expect.objectContaining({
          tripId: 't9',
          response: 'REJECT',
          reasonCode: 'TOO_FAR',
          note: 'อยู่ระยอง',
        }),
      ]),
    );
  });
});
