import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { AppRoot as App } from '../../App';
import type { DriverBatchEvent, DriverStopReason, DriverToday, PodField } from '../api/types';
import { fakeLocation } from '../jobs/location';
import { AT_A, driverServer, today, trip } from '../jobs/testing';
import { fakeMedia } from '../media/testing';
import type { OutboxItem } from '../offline/sync';
import { session, testApp } from '../session/testing';

/**
 * P2D-ST4 งานหน้างานในแอป — M12 ขึ้นของ · M14 เวลารอ · M4 POD · M13 ส่งไม่สำเร็จ/บางส่วน · M5 สรุป · M16 จบเที่ยว · S3 กล้อง
 * ชั้น API จริง + outbox จริง (node:sqlite) + server/GPS/กล้อง/เครือข่ายปลอม — เกณฑ์ตรวจรับใน plan/14 P2D-ST4-T01–T05
 */
async function run<T>(f: () => Promise<T>): Promise<T> {
  let out!: T;
  await act(async () => {
    out = await f();
  });
  return out;
}

const REASONS: DriverStopReason[] = [
  {
    id: 'rsn-closed',
    category: 'DELIVERY_FAILED',
    label: 'ไม่มีผู้รับ',
    requiresNote: false,
    requiresPhoto: true,
    autoReschedule: true,
  },
  {
    id: 'rsn-other',
    category: 'DELIVERY_FAILED',
    label: 'อื่น ๆ',
    requiresNote: true,
    requiresPhoto: false,
    autoReschedule: false,
  },
  {
    id: 'rsn-reject',
    category: 'REJECTED_BY_RECEIVER',
    label: 'ผู้รับปฏิเสธรับ',
    requiresNote: false,
    requiresPhoto: false,
    autoReschedule: false,
  },
];

/** เที่ยวที่กำลังวิ่ง: `at` = จุดที่ถึงแล้ว (pickup = ถึงต้นทาง · drop = ขึ้นของแล้ว ถึงปลายทาง) */
function data(o: {
  at: 'pickup' | 'drop';
  success?: PodField[];
  failure?: PodField[];
  odometer?: { startKm: number | null; endKm: number | null };
}): DriverToday {
  const t = trip({ id: 't1', status: 'IN_PROGRESS' });
  const [p, d] = t.stops;
  p!.status = o.at === 'pickup' ? 'ARRIVED' : 'COMPLETED';
  p!.arrivedAt = '2026-12-01T07:30:00+07:00';
  d!.status = o.at === 'drop' ? 'ARRIVED' : 'PENDING';
  if (o.at === 'drop') d!.arrivedAt = '2026-12-01T09:40:00+07:00';
  d!.deliveryOrders[0]!.lines[0]!.qtyPlanned = '100';
  p!.deliveryOrders[0]!.lines[0]!.qtyPlanned = o.at === 'pickup' ? '120' : '100';
  d!.deliveryOrders[0]!.podRequirements = { success: o.success ?? [], failure: o.failure ?? [] };
  t.odometer = o.odometer ?? { startKm: 245180, endKm: null };
  return today({ trips: [t], stopReasons: REASONS });
}

async function boot(
  d: DriverToday,
  o: { cam?: 'granted' | 'blocked'; media?: ReturnType<typeof fakeMedia> } = {},
) {
  const srv = driverServer(d);
  const media = o.media ?? fakeMedia();
  const t = testApp(srv.handler, {
    session: session(),
    permDone: true,
    withEngine: true,
    perms: { cam: o.cam ?? 'granted' },
    location: fakeLocation({ status: 'on', at: AT_A }),
    media,
  });
  await render(<App app={t.app} />);
  await screen.findByTestId('job-card-t1');
  await fireEvent.press(screen.getByTestId('job-card-t1'));
  await screen.findByTestId('screen-job');
  return { t, srv, media };
}

async function outbox(t: ReturnType<typeof testApp>): Promise<OutboxItem[]> {
  return t.app.engine()!.items({ includeSynced: true });
}
const events = async (t: ReturnType<typeof testApp>) =>
  (await outbox(t)).filter((i) => i.kind === 'event').map((i) => i.body as DriverBatchEvent);

/** ถ่ายรูป 1 ใบผ่านจอกล้อง (กล้องปลอม) */
async function shoot(addTestId: string) {
  await fireEvent.press(screen.getByTestId(addTestId));
  await screen.findByTestId('screen-camera');
  await fireEvent.press(screen.getByTestId('camera-shoot'));
  await waitFor(() => expect(screen.queryByTestId('screen-camera')).toBeNull());
}

/** เซ็นชื่อในกรอบ (responder ของ View) */
async function sign(id = 'pod-sig') {
  const pad = screen.getByTestId(id);
  const ev = (x: number, y: number) => ({ nativeEvent: { locationX: x, locationY: y } });
  await fireEvent(pad, 'responderGrant', ev(10, 10));
  await fireEvent(pad, 'responderMove', ev(40, 30));
  await fireEvent(pad, 'responderMove', ev(80, 20));
  await fireEvent(pad, 'responderRelease', ev(80, 20));
}

const blockedWhy = () => screen.getByTestId('toast');

describe('M12 ขึ้นของที่ต้นทาง (P2D-ST4-T02)', () => {
  it('แผน 120 ใส่ 118 → ต้องเลือกเหตุผล · สแกนรหัสเดิมซ้ำ → "สแกนแล้ว" ไม่นับเพิ่ม · รูป ≥ 1 · LOADED + payload.lines + DEPART จุดถัดไป (ออฟไลน์ได้)', async () => {
    const { t, media } = await boot(data({ at: 'pickup' }));
    t.network.set(false);
    await fireEvent.press(screen.getByTestId('bottom-bar-primary')); // "ขึ้นของ"
    await screen.findByTestId('screen-load');
    expect(screen.getByText('Bangna DC')).toBeOnTheScreen();
    expect(screen.getByText('ตามใบสั่ง 120 bag')).toBeOnTheScreen();
    // ยังไม่นับ → ปุ่มเทา + เหตุผลของต้นแบบ
    await fireEvent.press(screen.getByTestId('load-submit'));
    expect(blockedWhy()).toHaveTextContent('นับให้ครบตามใบสั่ง หรือสแกนบาร์โค้ด', { exact: false });
    // สแกน: รหัสใหม่นับ +1 · รหัสเดิมซ้ำ = เตือน ไม่นับ (DRV-151)
    await fireEvent.press(screen.getByTestId('load-scan'));
    await screen.findByTestId('scan-box');
    await run(async () => media.scan('PKG-0001'));
    await run(async () => media.scan('PKG-0001'));
    expect(screen.getByTestId('toast')).toHaveTextContent('สแกนแล้ว', { exact: false });
    await fireEvent.press(screen.getByTestId('sheet-ok'));
    expect(screen.getByTestId('load-line-t1-l1-q').props.value).toBe('1');
    expect(screen.getByText('สแกนแล้ว 1 รหัส')).toBeOnTheScreen();
    // พิมพ์ 118 → ต่างแผน → ต้องเลือกเหตุผล
    await fireEvent.changeText(screen.getByTestId('load-line-t1-l1-q'), '118');
    await fireEvent.press(screen.getByTestId('load-submit'));
    expect(blockedWhy()).toHaveTextContent('เลือกเหตุผลที่จำนวนไม่ตรงใบสั่ง', { exact: false });
    await fireEvent.press(screen.getByTestId('load-why-short'));
    await fireEvent.press(screen.getByTestId('load-submit'));
    expect(blockedWhy()).toHaveTextContent('ถ่ายรูปตอนขึ้นของอย่างน้อย 1 รูป', { exact: false });
    await shoot('load-photos-add');
    expect(screen.getAllByTestId('load-photos-thumb')).toHaveLength(1);
    await fireEvent.press(screen.getByTestId('load-submit'));
    await screen.findByTestId('screen-job');
    expect(screen.getByTestId('toast')).toHaveTextContent('บันทึกแล้ว จะส่งเมื่อมีสัญญาณ', {
      exact: false,
    });
    const ev = await events(t);
    const loaded = ev.find((e) => e.type === 'LOADED')!;
    expect(loaded).toMatchObject({
      tripStopId: 't1-p',
      note: 'ของไม่พอ',
      payload: { lines: [{ doLineId: 't1-l1', qtyLoaded: '118' }] },
    });
    expect(loaded.payload!.photoDocumentIds).toHaveLength(1);
    expect(ev.some((e) => e.type === 'DEPART' && e.tripStopId === 't1-d')).toBe(true);
    // รูปเข้าคิวพร้อม event (ไฟล์ id เดียวกับที่ payload อ้าง) — ยังไม่ส่ง (ออฟไลน์)
    const st = await t.app.engine()!.status();
    expect(st.pendingFiles).toBe(1);
    // M3 จุดถัดไป "กำลังไป"
    expect(screen.getByTestId('bottom-bar-primary')).toHaveTextContent('ถึงจุดส่งแล้ว');
  });

  it('S3 ไม่ให้สิทธิ์กล้อง (ปฏิเสธถาวร) → callout "ไม่ได้ให้สิทธิ์กล้อง" + ถ่ายรูปไม่ได้ (ไม่มีทางเลี่ยงด้วยคลังภาพ) · "เปิดการตั้งค่า"', async () => {
    const { t } = await boot(data({ at: 'pickup' }), { cam: 'blocked' });
    await fireEvent.press(screen.getByTestId('bottom-bar-primary'));
    await screen.findByTestId('screen-load');
    const co = await screen.findByTestId('callout-err');
    expect(within(co).getByText('ไม่ได้ให้สิทธิ์กล้อง')).toBeOnTheScreen();
    expect(within(co).getByText('ต้องใช้กล้องถ่ายรูปหลักฐานการส่ง')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('load-photos-add'));
    await waitFor(() =>
      expect(screen.getByTestId('toast')).toHaveTextContent('ไม่ได้ให้สิทธิ์กล้อง', {
        exact: false,
      }),
    );
    expect(screen.getByTestId('toast')).toHaveTextContent('เปิดได้ที่ ของฉัน > สิทธิ์ของแอป', {
      exact: false,
    });
    expect(screen.queryByTestId('screen-camera')).toBeNull();
    await fireEvent.press(within(co).getByText('เปิดการตั้งค่า'));
    await waitFor(() => expect(t.perms.settingsOpened()).toBe(1));
  });
});

describe('M14 เวลารอลงของ (P2D-ST4-T05)', () => {
  it('เริ่มลงของ / ลงของเสร็จ = NOTE + marker (DR-15) · ไม่มีปุ่มแก้ไขเวลา · ต่อไป M4', async () => {
    const { t } = await boot(data({ at: 'drop' }));
    await fireEvent.press(screen.getByTestId('bottom-bar-primary')); // "ลงของ"
    await screen.findByTestId('screen-wait');
    expect(screen.getByText('ลงของ · ปลายทาง 1')).toBeOnTheScreen();
    expect(screen.getByText('เวลารอลงของ')).toBeOnTheScreen();
    expect(screen.getByText('กำลังรอ · นับจากเวลาถึงจุด')).toBeOnTheScreen();
    expect(within(screen.getByTestId('wait-row-0')).getByText('09:40 น.')).toBeOnTheScreen();
    expect(screen.queryByText('แก้ไข')).toBeNull();
    await fireEvent.press(screen.getByTestId('wait-primary'));
    await waitFor(() => expect(screen.getByTestId('wait-primary')).toHaveTextContent('ลงของเสร็จ'));
    expect(screen.getByText('กำลังลงของ')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('wait-primary'));
    await waitFor(() =>
      expect(screen.getByTestId('wait-primary')).toHaveTextContent('ยืนยันการส่ง (POD)'),
    );
    const notes = (await events(t)).filter((e) => e.type === 'NOTE');
    expect(notes.map((e) => e.payload?.marker).sort()).toEqual(['WORK_FINISH', 'WORK_START']);
    expect(notes.every((e) => e.tripStopId === 't1-d')).toBe(true);
    await fireEvent.press(screen.getByTestId('wait-primary'));
    await screen.findByTestId('screen-pod');
  });
});

/** M3 → M14 → M4 (ข้ามเวลารอ: เริ่ม/เสร็จ แล้วไป POD) */
async function toPod() {
  await fireEvent.press(screen.getByTestId('bottom-bar-primary'));
  await screen.findByTestId('screen-wait');
  await fireEvent.press(screen.getByTestId('wait-primary'));
  await waitFor(() => expect(screen.getByTestId('wait-primary')).toHaveTextContent('ลงของเสร็จ'));
  await fireEvent.press(screen.getByTestId('wait-primary'));
  await waitFor(() =>
    expect(screen.getByTestId('wait-primary')).toHaveTextContent('ยืนยันการส่ง (POD)'),
  );
  await fireEvent.press(screen.getByTestId('wait-primary'));
  await screen.findByTestId('screen-pod');
}

const PROFILE_A: PodField[] = [
  { key: 'photo', type: 'PHOTO', level: 'REQUIRED', minCount: 2 },
  { key: 'signature', type: 'SIGNATURE', level: 'REQUIRED' },
];

describe('M4 ยืนยันการส่ง + M5 สรุป (P2D-ST4-T03)', () => {
  it('โปรไฟล์ลูกค้า A (รูป ≥ 2 + ลายเซ็นบังคับ) ส่งไม่ครบ → ปุ่มเทาพร้อมขั้นที่ขาด · ครบ → COMPLETE + pods + ไฟล์ · ออฟไลน์ M5 "รอส่ง" · ต่อเน็ต → server ได้ event + ไฟล์ครบ', async () => {
    const { t, srv } = await boot(data({ at: 'drop', success: PROFILE_A }));
    t.network.set(false);
    await toPod();
    expect(screen.getByTestId('pod-progress')).toHaveTextContent('ครบ 1/3');
    const why = async (s: string) => {
      await fireEvent.press(screen.getByTestId('pod-confirm'));
      expect(blockedWhy()).toHaveTextContent(s, { exact: false });
    };
    await why('ถ่ายรูปสินค้าอย่างน้อย 2 รูป');
    await shoot('pod-photos-add');
    await why('ถ่ายรูปสินค้าอย่างน้อย 2 รูป');
    await shoot('pod-photos-add');
    await why('ให้ผู้รับเซ็นชื่อ');
    // ลายเซ็นบังคับ → รูปใบส่งของแทนไม่ได้
    await fireEvent.press(screen.getByTestId('pod-proof-paper'));
    await shoot('pod-paper-add');
    await why('ให้ผู้รับเซ็นชื่อ');
    await fireEvent.press(screen.getByTestId('pod-proof-sig'));
    await sign();
    await why('กรอกชื่อผู้รับ');
    await fireEvent.changeText(screen.getByTestId('pod-name'), 'สมศรี ใจงาม');
    expect(screen.getByTestId('pod-progress')).toHaveTextContent('ครบ 3/3');
    expect(screen.getByTestId('pod-confirm')).toHaveTextContent('ยืนยันส่งแล้ว');
    await fireEvent.press(screen.getByTestId('pod-confirm'));
    await screen.findByTestId('screen-done');
    // M5: ออฟไลน์ = แถบ "บันทึกแล้ว จะส่งเมื่อมีสัญญาณ" + จำนวนรอส่ง
    const co = screen.getByTestId('callout-warn');
    expect(within(co).getByText('บันทึกแล้ว จะส่งเมื่อมีสัญญาณ')).toBeOnTheScreen();
    expect(within(co).getByText(/รอส่ง \d+ รายการ/)).toBeOnTheScreen();
    expect(screen.getByText('ส่งของสำเร็จ')).toBeOnTheScreen();
    expect(screen.getByText('สมศรี ใจงาม')).toBeOnTheScreen();
    expect(screen.getByText('3 รูป')).toBeOnTheScreen(); // รูปสินค้า 2 + รูปใบส่งของ 1 (ถ่ายไว้ก่อนสลับ)
    expect(screen.getByText('1 รายการ · 100 หน่วย')).toBeOnTheScreen();
    expect(screen.getByTestId('done-primary')).toHaveTextContent('จบเที่ยว');
    // ไม่มีปุ่มย้อนกลับไปแก้ (DRV-164)
    expect(screen.queryByLabelText('ย้อนกลับ')).toBeNull();
    const done = (await events(t)).find((e) => e.type === 'COMPLETE')!;
    expect(done.outcome).toBe('DELIVERED');
    const pod = done.pods![0]!;
    expect(pod).toMatchObject({
      deliveryOrderId: 't1-do',
      receiverName: 'สมศรี ใจงาม',
      lines: [{ doLineId: 't1-l1', qtyActual: '100' }],
    });
    expect(pod.photoDocumentIds).toHaveLength(3);
    expect(pod.signatureDocumentId).toMatch(/^[0-9a-f-]{36}$/);
    // ต่อเน็ต → event ก่อน ไฟล์ตามมา (POST /v1/documents ด้วย clientDocumentId เดียวกับที่หลักฐานอ้าง + PUT)
    t.network.set(true);
    await run(() => t.app.engine()!.syncNow());
    await waitFor(async () => expect((await t.app.engine()!.status()).pendingFiles).toBe(0));
    expect(srv.state.events.some((e) => e.clientEventId === done.clientEventId)).toBe(true);
    const ids = [...pod.photoDocumentIds!, pod.signatureDocumentId!];
    for (const id of ids) {
      const d = srv.state.documents.get(id)!;
      expect(d).toMatchObject({ status: 'ready', body: { clientEventId: done.clientEventId } });
      expect(d.bytes).toBeGreaterThan(0);
    }
    expect(srv.state.documents.get(pod.signatureDocumentId!)!.body).toMatchObject({
      kind: 'POD_SIGNATURE',
      mime: 'image/png',
    });
    expect(srv.state.documents.get(pod.photoDocumentIds![0]!)!.body.exif).toMatchObject({
      lat: AT_A.lat,
      lng: AT_A.lng,
    });
  });

  it('checklist ค่าเริ่ม (รูป + ลายเซ็น + ชื่อ) ถึงจุด → POD → ยืนยัน · ข้อของลูกค้า BOOLEAN/SINGLE_CHOICE/PIN/RATING/NOTE/BARCODE บังคับครบก่อนยืนยัน', async () => {
    const { t, media } = await boot(
      data({
        at: 'drop',
        success: [
          { key: 'photo', type: 'PHOTO', level: 'REQUIRED' },
          { key: 'signature', type: 'SIGNATURE', level: 'ENABLED' },
          { key: 'goods_ok', type: 'BOOLEAN', level: 'REQUIRED', label: 'สินค้าไม่เสียหาย' },
          {
            key: 'box',
            type: 'SINGLE_CHOICE',
            level: 'REQUIRED',
            label: 'สภาพกล่อง',
            options: ['ดี', 'บุบ'],
          },
          { key: 'pin', type: 'PIN', level: 'REQUIRED', length: 4 },
          { key: 'rating', type: 'RATING', level: 'ENABLED', max: 5 },
          { key: 'note', type: 'NOTE', level: 'ENABLED' },
          { key: 'barcode', type: 'BARCODE', level: 'REQUIRED' },
        ],
      }),
    );
    await toPod();
    await shoot('pod-photos-add');
    const why = async (s: string) => {
      await fireEvent.press(screen.getByTestId('pod-confirm'));
      expect(blockedWhy()).toHaveTextContent(s, { exact: false });
    };
    await why('ยืนยัน: สินค้าไม่เสียหาย');
    await fireEvent.press(screen.getByTestId('pod-check-goods_ok'));
    await why('ตอบ: สภาพกล่อง');
    await fireEvent.press(screen.getByTestId('pod-choice-box-ดี'));
    await why('กรอกรหัสจากผู้รับให้ครบ');
    await fireEvent.changeText(screen.getByTestId('pod-pin'), '4821');
    await why('สแกนบาร์โค้ดอย่างน้อย 1 รหัส');
    expect(screen.getByText('สแกนและชั่งน้ำหนัก')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('pod-scan'));
    await screen.findByTestId('scan-box');
    await run(async () => media.scan('DO-t1'));
    await fireEvent.press(screen.getByTestId('sheet-ok'));
    await fireEvent.press(screen.getByTestId('pod-rating-4'));
    await fireEvent.changeText(screen.getByTestId('pod-weight'), '8540.5');
    await fireEvent.press(screen.getByTestId('pod-confirm'));
    await screen.findByTestId('screen-done');
    const pod = (await events(t)).find((e) => e.type === 'COMPLETE')!.pods![0]!;
    expect(pod).toMatchObject({
      checks: { goods_ok: true },
      choices: { box: 'ดี' },
      pin: '4821',
      rating: 4,
      barcodes: ['DO-t1'],
      weighedKg: '8540.5',
      receiverName: null,
      signatureDocumentId: null,
    });
  });

  it('M5 "ไปจุดถัดไป" = DEPART จุดถัดไป → M3 · "กลับหน้างานวันนี้" → M2', async () => {
    const d = data({ at: 'drop' });
    const t1 = d.trips[0]!;
    // จุดส่งที่ 2
    t1.stops.push({
      ...t1.stops[1]!,
      id: 't1-d2',
      sequence: 3,
      status: 'PENDING',
      arrivedAt: null,
      site: { ...t1.stops[1]!.site, id: 'site-c', name: 'Rayong DC' },
    });
    const { t } = await boot(d);
    await toPod();
    await fireEvent.press(screen.getByTestId('pod-confirm'));
    await screen.findByTestId('screen-done');
    expect(within(screen.getByTestId('done-next')).getByText('Rayong DC')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('done-primary'));
    await screen.findByTestId('screen-job');
    await waitFor(async () =>
      expect((await events(t)).some((e) => e.type === 'DEPART' && e.tripStopId === 't1-d2')).toBe(
        true,
      ),
    );
  });
});

describe('ช่องลายเซ็นล็อกการเลื่อนจอระหว่างเซ็น (UAT 13 ธ.ค. — ลากเฉียง/แนวตั้งแล้วเส้นขาด)', () => {
  const ev = (x: number, y: number, touches = 0) => ({
    nativeEvent: { locationX: x, locationY: y, touches: Array(touches).fill({}) },
  });
  const scrollOn = (id: string) => screen.getByTestId(id).props.scrollEnabled !== false;

  it('M4: แตะในกรอบ → ScrollView แม่เลื่อนไม่ได้ · ลากแนวตั้ง/เฉียงยังเก็บเส้น · ยกนิ้ว → เลื่อนได้อีก + เซ็นแล้ว', async () => {
    await boot(data({ at: 'drop', success: PROFILE_A }));
    await toPod();
    const pad = screen.getByTestId('pod-sig');
    expect(scrollOn('pod-scroll')).toBe(true);
    await fireEvent(pad, 'touchStart', ev(10, 10, 1));
    expect(scrollOn('pod-scroll')).toBe(false);
    // Android: grant คืน true = กัน view ของ native (ScrollView) แย่งนิ้ว
    let blocksNative: unknown;
    await run(async () => {
      blocksNative = pad.props.onResponderGrant(ev(10, 10, 1));
    });
    expect(blocksNative).toBe(true);
    expect(pad.props.onResponderTerminationRequest()).toBe(false);
    await fireEvent(pad, 'responderMove', ev(12, 80, 1)); // แนวตั้ง
    await fireEvent(pad, 'responderMove', ev(60, 140, 1)); // เฉียง
    expect(scrollOn('pod-scroll')).toBe(false);
    await fireEvent(pad, 'responderRelease', ev(60, 140));
    await fireEvent(pad, 'touchEnd', ev(60, 140, 0));
    expect(scrollOn('pod-scroll')).toBe(true);
    expect(screen.getByTestId('pod-sig-clear')).toBeOnTheScreen();
  });

  it('M4: ถูกแย่งนิ้ว (responderTerminate / touchCancel) → ปลดล็อกเสมอ + เก็บเส้นที่ลากแล้ว · ยังมีนิ้วอื่นค้าง = ยังล็อก', async () => {
    await boot(data({ at: 'drop', success: PROFILE_A }));
    await toPod();
    const pad = screen.getByTestId('pod-sig');
    await fireEvent(pad, 'touchStart', ev(10, 10, 1));
    await fireEvent(pad, 'responderGrant', ev(10, 10, 1));
    await fireEvent(pad, 'responderMove', ev(20, 90, 1));
    expect(scrollOn('pod-scroll')).toBe(false);
    await fireEvent(pad, 'responderTerminate', ev(20, 90));
    expect(scrollOn('pod-scroll')).toBe(true);
    expect(screen.getByTestId('pod-sig-clear')).toBeOnTheScreen();
    // touchCancel อย่างเดียว (ไม่เคยได้ responder) ก็ปลด
    await fireEvent(pad, 'touchStart', ev(10, 10, 1));
    expect(scrollOn('pod-scroll')).toBe(false);
    await fireEvent(pad, 'touchCancel', ev(10, 10));
    expect(scrollOn('pod-scroll')).toBe(true);
    // สองนิ้ว: ยกนิ้วแรก (ยังเหลือ 1) = ยังล็อก · ยกนิ้วสุดท้าย = ปลด
    await fireEvent(pad, 'touchStart', ev(10, 10, 2));
    await fireEvent(pad, 'touchEnd', ev(10, 10, 1));
    expect(scrollOn('pod-scroll')).toBe(false);
    await fireEvent(pad, 'touchEnd', ev(10, 10, 0));
    expect(scrollOn('pod-scroll')).toBe(true);
  });

  it('M4: สลับเป็น "รูปใบส่งของ" ระหว่างล็อกค้าง (กรอบถูกถอด) → ปลดล็อก', async () => {
    await boot(data({ at: 'drop' }));
    await toPod();
    await fireEvent(screen.getByTestId('pod-sig'), 'touchStart', ev(10, 10, 1));
    expect(scrollOn('pod-scroll')).toBe(false);
    await fireEvent.press(screen.getByTestId('pod-proof-paper'));
    expect(screen.queryByTestId('pod-sig')).toBeNull();
    expect(scrollOn('pod-scroll')).toBe(true);
  });

  it('M13: ช่องลายเซ็นของชุดไม่สำเร็จล็อก/ปลด ScrollView ของจอเหมือนกัน', async () => {
    await boot(
      data({ at: 'drop', failure: [{ key: 'signature', type: 'SIGNATURE', level: 'REQUIRED' }] }),
    );
    await toPod();
    await fireEvent.press(screen.getByTestId('bottom-bar-secondary'));
    await screen.findByTestId('screen-fail');
    const pad = screen.getByTestId('fail-sig');
    expect(scrollOn('fail-scroll')).toBe(true);
    await fireEvent(pad, 'touchStart', ev(10, 10, 1));
    expect(scrollOn('fail-scroll')).toBe(false);
    await fireEvent(pad, 'responderGrant', ev(10, 10, 1));
    await fireEvent(pad, 'responderMove', ev(30, 120, 1));
    await fireEvent(pad, 'responderTerminate', ev(30, 120));
    expect(scrollOn('fail-scroll')).toBe(true);
  });
});

describe('M13 ส่งไม่สำเร็จ / บางส่วน (P2D-ST4-T04)', () => {
  it('ส่ง 80/100 → M4 "บันทึกส่งบางส่วน" → M13 เหตุผลปฏิเสธรับ → COMPLETE PARTIAL + บรรทัดส่งได้ 80 (คืน 20) + เหตุผลต่อบรรทัด', async () => {
    const { t } = await boot(data({ at: 'drop' }));
    await toPod();
    await fireEvent.changeText(screen.getByTestId('pod-line-t1-l1-q'), '80');
    expect(screen.getByText('ส่งน้อยกว่าแผน จะบันทึกเป็นส่งบางส่วนในขั้นถัดไป')).toBeOnTheScreen();
    await fireEvent.changeText(screen.getByTestId('pod-name'), 'Khun Wilai');
    expect(screen.getByTestId('pod-confirm')).toHaveTextContent('บันทึกส่งบางส่วน');
    await fireEvent.press(screen.getByTestId('pod-confirm'));
    await screen.findByTestId('screen-fail');
    expect(screen.getByText('ส่งได้ 80 · คืน 20 bag')).toBeOnTheScreen();
    // โหมดบางส่วน: เหตุผลหมวดปฏิเสธรับเท่านั้น (D68-90)
    expect(screen.queryByTestId('fail-reason-rsn-closed')).toBeNull();
    await fireEvent.press(screen.getByTestId('fail-submit'));
    expect(blockedWhy()).toHaveTextContent('เลือกเหตุผล', { exact: false });
    await fireEvent.press(screen.getByTestId('fail-reason-rsn-reject'));
    await fireEvent.press(screen.getByTestId('fail-submit'));
    await screen.findByTestId('screen-done');
    expect(screen.getByText('ส่งบางส่วน')).toBeOnTheScreen();
    expect(screen.getByText('80 หน่วย')).toBeOnTheScreen();
    const e = (await events(t)).find((x) => x.type === 'COMPLETE')!;
    expect(e).toMatchObject({ outcome: 'PARTIAL', reasonCodeId: 'rsn-reject' });
    expect(e.pods![0]).toMatchObject({
      receiverName: 'Khun Wilai',
      lines: [{ doLineId: 't1-l1', qtyActual: '80', rejectReasonCodeId: 'rsn-reject' }],
    });
  });

  it('ส่งไม่สำเร็จ + เหตุผลที่ตั้งนัดส่งใหม่อัตโนมัติ + "นัดส่งใหม่ (ของยังอยู่บนรถ)" → FAIL UNDELIVERED_RETAIN · เหตุผลบังคับรูป · M16 แสดงของค้างบนรถ', async () => {
    const { t } = await boot(data({ at: 'drop' }));
    await toPod();
    await fireEvent.press(screen.getByTestId('bottom-bar-secondary')); // ส่งไม่สำเร็จ
    await screen.findByTestId('screen-fail');
    expect(screen.getByText('ส่งได้ 0 · คืน 100 bag')).toBeOnTheScreen();
    expect(screen.queryByTestId('fail-line-t1-l1-inc')).toBeNull();
    await fireEvent.press(screen.getByTestId('fail-reason-rsn-closed'));
    expect(screen.getByText('รูปหลักฐาน (บังคับ)')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('fail-submit'));
    expect(blockedWhy()).toHaveTextContent('ถ่ายรูปหลักฐานอย่างน้อย 1 รูป', { exact: false });
    await shoot('fail-photos-add');
    await fireEvent.press(screen.getByTestId('fail-day-1'));
    await fireEvent.press(screen.getByTestId('fail-submit'));
    await screen.findByTestId('screen-done');
    expect(screen.getByText('ส่งไม่สำเร็จ')).toBeOnTheScreen();
    const e = (await events(t)).find((x) => x.type === 'FAIL')!;
    expect(e).toMatchObject({
      outcome: 'UNDELIVERED_RETAIN',
      reasonCodeId: 'rsn-closed',
      // วันที่ 2 ของตัวเลือก (+2 วันจากวันนี้ของเครื่อง)
      note: `นัดส่งใหม่ ${new Date(Date.now() + 2 * 86_400_000).getDate()} ${'ม.ค.,ก.พ.,มี.ค.,เม.ย.,พ.ค.,มิ.ย.,ก.ค.,ส.ค.,ก.ย.,ต.ค.,พ.ย.,ธ.ค.'.split(',')[new Date(Date.now() + 2 * 86_400_000).getMonth()]}`,
    });
    expect(e.pods![0]!.photoDocumentIds).toHaveLength(1);
    // เหตุผลที่ต้องหมายเหตุ = ช่องระบุเหตุผล · คืนคลัง = FAILED
    await fireEvent.press(screen.getByTestId('done-primary')); // จบเที่ยว
    await screen.findByTestId('screen-end');
    expect(within(screen.getByTestId('end-retained')).getByText('1 จุด')).toBeOnTheScreen();
    expect(within(screen.getByTestId('end-drops')).getByText('0/1 สำเร็จ')).toBeOnTheScreen();
  });

  it('เหตุผล "อื่น ๆ" ต้องระบุเหตุผล · คืนคลังต้นทาง = FAILED (ฝ่ายจัดรถตัดสิน)', async () => {
    const { t } = await boot(data({ at: 'drop' }));
    await toPod();
    await fireEvent.press(screen.getByTestId('bottom-bar-secondary'));
    await screen.findByTestId('screen-fail');
    await fireEvent.press(screen.getByTestId('fail-reason-rsn-other'));
    await fireEvent.press(screen.getByTestId('fail-submit'));
    expect(blockedWhy()).toHaveTextContent('ระบุเหตุผล', { exact: false });
    await fireEvent.changeText(screen.getByTestId('fail-reason-note'), 'ถนนปิด');
    await fireEvent.press(screen.getByTestId('fail-after-ret'));
    await fireEvent.press(screen.getByTestId('fail-submit'));
    await screen.findByTestId('screen-done');
    const e = (await events(t)).find((x) => x.type === 'FAIL')!;
    expect(e).toMatchObject({
      outcome: 'FAILED',
      reasonCodeId: 'rsn-other',
      note: 'ถนนปิด · คืนคลังต้นทาง',
    });
  });
});

describe('M13 ต้องครบหลักฐานที่ลูกค้าบังคับ (review MAJOR 3/4)', () => {
  it('สลับเป็น "ส่งบางส่วน" โดยหลักฐานชุดสำเร็จยังไม่ครบ → บันทึกไม่ได้ + บอกให้กลับไปกรอกที่ M4', async () => {
    const { t } = await boot(data({ at: 'drop', success: PROFILE_A }));
    await toPod();
    await fireEvent.press(screen.getByTestId('bottom-bar-secondary'));
    await screen.findByTestId('screen-fail');
    await fireEvent.press(screen.getByTestId('fail-mode-part'));
    await fireEvent.press(screen.getByTestId('fail-reason-rsn-reject'));
    await fireEvent.press(screen.getByTestId('fail-submit'));
    expect(blockedWhy()).toHaveTextContent(
      'ถ่ายรูปสินค้าอย่างน้อย 2 รูป · กลับไปกรอกที่หน้ายืนยันการส่ง',
      {
        exact: false,
      },
    );
    expect((await events(t)).some((e) => e.type === 'COMPLETE')).toBe(false);
  });

  it('ส่งไม่สำเร็จ: ชุดไม่สำเร็จบังคับลายเซ็น + ข้อยืนยัน → ต้องครบก่อนบันทึก · pods มีลายเซ็น/ชื่อ/ข้อยืนยัน', async () => {
    const { t } = await boot(
      data({
        at: 'drop',
        failure: [
          { key: 'signature', type: 'SIGNATURE', level: 'REQUIRED' },
          { key: 'refused', type: 'BOOLEAN', level: 'REQUIRED', label: 'ผู้รับปฏิเสธต่อหน้า' },
        ],
      }),
    );
    await toPod();
    await fireEvent.press(screen.getByTestId('bottom-bar-secondary'));
    await screen.findByTestId('screen-fail');
    await fireEvent.press(screen.getByTestId('fail-reason-rsn-reject'));
    const why = async (s2: string) => {
      await fireEvent.press(screen.getByTestId('fail-submit'));
      expect(blockedWhy()).toHaveTextContent(s2, { exact: false });
    };
    await why('ให้ผู้รับเซ็นชื่อ');
    await sign('fail-sig');
    await why('กรอกชื่อผู้รับ');
    await fireEvent.changeText(screen.getByTestId('fail-name'), 'Khun Wilai');
    await why('ยืนยัน: ผู้รับปฏิเสธต่อหน้า');
    await fireEvent.press(screen.getByTestId('fail-check-refused'));
    await fireEvent.press(screen.getByTestId('fail-submit'));
    await screen.findByTestId('screen-done');
    const e = (await events(t)).find((x) => x.type === 'FAIL')!;
    expect(e.pods![0]).toMatchObject({ receiverName: 'Khun Wilai', checks: { refused: true } });
    expect(e.pods![0]!.signatureDocumentId).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('M16 จบเที่ยว (P2D-ST4-T05)', () => {
  async function toEnd(d: DriverToday) {
    const r = await boot(d);
    await fireEvent.press(screen.getByTestId('bottom-bar-primary'));
    await screen.findByTestId('screen-end');
    return r;
  }
  const finished = (
    o: Parameters<typeof data>[0]['odometer'] = { startKm: 245180, endKm: null },
  ) => {
    const d = data({ at: 'drop', odometer: o });
    d.trips[0]!.stops[1]!.status = 'COMPLETED';
    d.trips[0]!.stops[1]!.outcome = 'DELIVERED';
    return d;
  };

  it('เลขไมล์ปิดต่ำกว่าเริ่ม → ส่งไม่ได้ · ถูกต้อง → odometerReadings[] (+ รูปหน้าปัด) ใน outbox · ไม่มี event เปลี่ยนสถานะเที่ยว · กลับ M2 + toast', async () => {
    const { t, srv, media } = await toEnd(finished());
    expect(within(screen.getByTestId('end-odo-start')).getByText('245,180 กม.')).toBeOnTheScreen();
    expect(within(screen.getByTestId('end-drops')).getByText('1/1 สำเร็จ')).toBeOnTheScreen();
    await fireEvent.changeText(screen.getByTestId('end-odo'), '245100');
    await fireEvent.press(screen.getByTestId('end-primary'));
    expect(blockedWhy()).toHaveTextContent('กรอกเลขไมล์ปิดให้มากกว่าเลขไมล์เริ่ม', {
      exact: false,
    });
    expect(await outbox(t)).toHaveLength(0);
    await fireEvent.changeText(screen.getByTestId('end-odo'), '245366');
    expect(screen.getByTestId('end-dist')).toHaveTextContent('ระยะทาง 186 กม.');
    expect(screen.queryByTestId('end-odo-photo-done')).toBeNull();
    await shoot('end-odo-photo');
    // UAT 13 ธ.ค.: ถ่ายแล้วเห็นรูปย่อ + เวลา + "ถ่ายรูปหน้าปัดแล้ว" ค้างบนจอ (ไม่ใช่แค่ toast) · ปุ่มกล้องยังกดถ่ายใหม่ได้
    expect(
      within(screen.getByTestId('end-odo-photo-done')).getByText('ถ่ายรูปหน้าปัดแล้ว'),
    ).toBeOnTheScreen();
    expect(screen.getAllByTestId('end-odo-photo-thumb')).toHaveLength(1);
    expect(screen.getByTestId('end-odo-photo')).toBeEnabled();
    // review L-1: ต้นฉบับเต็มความละเอียดจากกล้อง (ไม่มีลายน้ำ) ถูกสั่งลบหลังประมวลผล
    expect(media.discarded).toEqual(['file:///cache/raw-1.jpg']);
    await fireEvent.press(screen.getByTestId('end-primary'));
    await screen.findByTestId('screen-home');
    expect(screen.getByTestId('toast')).toHaveTextContent('ปิดใบคุมรถ TRP-t1 · 186 กม.', {
      exact: false,
    });
    const items = await outbox(t);
    expect(items.map((i) => i.kind)).toEqual(['odometerReading']);
    expect(items[0]!.body).toMatchObject({ tripId: 't1', vehicleId: 'veh-1', readingKm: 245366 });
    await run(() => t.app.engine()!.syncNow());
    await waitFor(async () => expect((await t.app.engine()!.status()).pendingFiles).toBe(0));
    expect(srv.state.odometers).toHaveLength(1);
    expect([...srv.state.documents.values()][0]!.body).toMatchObject({
      kind: 'ODOMETER_PHOTO',
      clientEventId: items[0]!.clientEventId,
    });
  });

  it('เลขไมล์เท่ากับเลขไมล์เริ่มบันทึกได้ (DR-16 ≥) · บันทึกแล้ว = แสดงค่าเดิม กลับหน้างานวันนี้', async () => {
    const { t } = await toEnd(finished({ startKm: 245180, endKm: 245180 }));
    expect(screen.getByText('บันทึกเลขไมล์ปิดแล้ว')).toBeOnTheScreen();
    expect(screen.getByTestId('end-primary')).toHaveTextContent('กลับหน้างานวันนี้');
    await fireEvent.press(screen.getByTestId('end-primary'));
    await screen.findByTestId('screen-home');
    expect(await outbox(t)).toHaveLength(0);
  });
});

describe('กล้องในแอป (P2D-ST4-T01 · DRV-166)', () => {
  it('ไม่เลือกจากคลังภาพ เว้นแต่บริษัทเปิด allowGalleryPhotos · รูปจากคลังใช้เวลา EXIF เดิม · ย้อนกลับ = ไม่ได้รูป', async () => {
    const off = await boot(data({ at: 'pickup' }));
    await fireEvent.press(screen.getByTestId('bottom-bar-primary'));
    await screen.findByTestId('screen-load');
    await fireEvent.press(screen.getByTestId('load-photos-add'));
    await screen.findByTestId('screen-camera');
    expect(screen.queryByText('เลือกจากคลังภาพ')).toBeNull();
    await fireEvent.press(screen.getByLabelText('ย้อนกลับ'));
    await screen.findByTestId('screen-load');
    expect(screen.queryAllByTestId('load-photos-thumb')).toHaveLength(0);
    off.t.app.engine()?.stop();
  });

  it('allowGalleryPhotos = true → ปุ่มรอง "เลือกจากคลังภาพ"', async () => {
    const d = data({ at: 'pickup' });
    d.appSettings = { allowGalleryPhotos: true };
    const media = fakeMedia({
      gallery: {
        uri: 'file:///gallery/1.jpg',
        width: 3000,
        height: 4000,
        takenAt: new Date('2026-12-01T06:00:00+07:00'),
      },
    });
    await boot(d, { media });
    await fireEvent.press(screen.getByTestId('bottom-bar-primary'));
    await screen.findByTestId('screen-load');
    await fireEvent.press(screen.getByTestId('load-photos-add'));
    await screen.findByTestId('screen-camera');
    await fireEvent.press(screen.getByText('เลือกจากคลังภาพ'));
    await waitFor(() => expect(screen.queryByTestId('screen-camera')).toBeNull());
    expect(screen.getAllByTestId('load-photos-thumb')).toHaveLength(1);
    expect(screen.getByText('06:00')).toBeOnTheScreen();
    // ด้านยาว (สูง 4000) ย่อเหลือ 1600
    expect(media.stamps[0]).toMatchObject({ width: 1200, height: 1600 });
    // คลังภาพ: ไม่ใส่พิกัดตอนนี้ + ป้าย "จากคลังภาพ" ในลายน้ำ (review MINOR 6)
    expect(media.stamps[0]!.lines).toEqual([expect.any(String), 'GPS —', 'จากคลังภาพ']);
    // review L-1: สำเนาต้นฉบับที่ตัวเลือกคลังภาพวางไว้ ถูกสั่งลบหลังประมวลผล
    expect(media.discarded).toEqual(['file:///gallery/1.jpg']);
  });
});
