import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { AppRoot as App } from '../../App';
import { problem, type Seen } from '../api/testing';
import { fakeLocation } from '../jobs/location';
import { AT_A, driverServer, today } from '../jobs/testing';
import { queueRows } from '../offline/queueView';
import { session, testApp } from '../session/testing';

/**
 * P2D-ST3-T04 M17 คิวส่งข้อมูล + S4 ส่งข้อมูลไม่สำเร็จ — outbox จริง (node:sqlite) + server/เครือข่ายปลอม
 * เกณฑ์ตรวจรับ: 3 รูปค้าง → เน็ตกลับ → ส่งเองโดยไม่เปิด M17 · ไม่มีปุ่มลบ (DRV-220) · เวลาที่บันทึก (DRV-221) · ส่งซ้ำรายการที่ส่งไม่ได้
 */
async function run<T>(f: () => Promise<T>): Promise<T> {
  let out!: T;
  await act(async () => {
    out = await f();
  });
  return out;
}

const PHOTOS = [1, 2, 3].map((i) => ({
  kind: 'POD_PHOTO',
  uri: `file:///pod-${i}.jpg`,
  mime: 'image/jpeg',
  bytes: 200_000,
}));

async function boot(o: { reject?: () => boolean } = {}) {
  const srv = driverServer(today());
  const handler = (r: Seen) =>
    r.path === '/v1/driver/events' && o.reject?.()
      ? problem(422, 'validation_failed', {
          errors: [{ field: 'occurredAt', code: 'invalid', message: 'x' }],
        })
      : srv.handler(r);
  const t = testApp(handler, {
    session: session(),
    permDone: true,
    withEngine: true,
    location: fakeLocation({ status: 'on', at: AT_A }),
  });
  await render(<App app={t.app} />);
  await screen.findByTestId('job-card-t1');
  return { t, srv };
}

describe('M17 คิวส่งข้อมูล', () => {
  it('ออฟไลน์: รายการค้างตามต้นแบบ (ไอคอน · ชื่อ · บันทึกเมื่อ · ป้ายรอส่ง) + แถบออฟไลน์ · "รอสัญญาณ" กดแล้วแจ้งเหตุผล · ไม่มีปุ่มลบ', async () => {
    const { t, srv } = await boot();
    t.network.set(false);
    srv.state.offline = true;
    const engine = t.app.engine()!;
    await run(() =>
      engine.recordStopEvent({
        tripId: 't1',
        tripStopId: 't1-d',
        type: 'COMPLETE',
        outcome: 'DELIVERED',
        files: PHOTOS,
      }),
    );
    await run(() => engine.recordStopEvent({ tripId: 't1', tripStopId: 't1-d', type: 'ARRIVE' }));
    await fireEvent.press(screen.getByTestId('app-bar-sync'));
    const q = await screen.findByTestId('screen-queue');
    expect(await within(q).findByText('รอส่ง 3 รายการ')).toBeOnTheScreen();
    expect(within(q).getByText('ยืนยันส่ง DO-t1 · Chonburi Plant')).toBeOnTheScreen();
    expect(within(q).getByText('รูปหลักฐาน 3 รูป')).toBeOnTheScreen();
    expect(within(q).getByText('เวลาถึงจุด 08:00 น. · Chonburi Plant')).toBeOnTheScreen();
    // DRV-221 เวลาที่บันทึก (นาฬิกาเครื่องตอนบันทึก) ไม่ใช่เวลาที่ส่ง
    expect(within(q).getAllByText('บันทึกเมื่อ 08:00 น.')).toHaveLength(3);
    expect(within(q).getAllByText('รอส่ง')).toHaveLength(3);
    const co = within(q).getByTestId('callout-warn');
    expect(within(co).getByText('ออฟไลน์')).toBeOnTheScreen();
    expect(
      within(co).getByText('ข้อมูลบันทึกในเครื่องตามเวลาที่ทำจริง และจะส่งอัตโนมัติเมื่อมีสัญญาณ'),
    ).toBeOnTheScreen();
    expect(within(q).getByTestId('queue-net')).toHaveTextContent('ออฟไลน์ · ยังไม่ได้ส่งข้อมูล');
    const bar = screen.getByTestId('queue-retry-all');
    expect(bar).toHaveTextContent('รอสัญญาณ');
    await fireEvent.press(bar);
    expect(await screen.findByText('ยังไม่มีสัญญาณ จะส่งอัตโนมัติเมื่อออนไลน์')).toBeOnTheScreen();
    expect(screen.queryByText(/^ลบ/)).toBeNull(); // DRV-220
  });

  it('เกณฑ์ตรวจรับ: 3 รูปค้าง → เน็ตกลับ → ส่งเองโดยไม่เปิด M17 · เปิด M17 แล้วอยู่ใน "ส่งแล้ววันนี้" + ส่งล่าสุด', async () => {
    const { t, srv } = await boot();
    t.network.set(false);
    srv.state.offline = true;
    const engine = t.app.engine()!;
    await run(() =>
      engine.recordStopEvent({
        tripId: 't1',
        tripStopId: 't1-d',
        type: 'COMPLETE',
        outcome: 'DELIVERED',
        files: PHOTOS,
      }),
    );
    expect(await engine.status()).toMatchObject({ pending: 1, pendingFiles: 3 });
    // ยังอยู่ที่ M2 — ไม่เปิด M17
    srv.state.offline = false;
    await run(async () => {
      t.network.set(true);
      await engine.syncNow();
    });
    await waitFor(async () =>
      expect(await engine.status()).toMatchObject({ pending: 0, pendingFiles: 0, failed: 0 }),
    );
    expect(srv.state.events).toHaveLength(1);
    expect(screen.queryByTestId('screen-queue')).toBeNull();

    await fireEvent.press(screen.getByTestId('app-bar-sync'));
    const q = await screen.findByTestId('screen-queue');
    expect(await within(q).findByTestId('queue-empty')).toHaveTextContent('ส่งข้อมูลครบแล้ว', {
      exact: false,
    });
    expect(within(q).getByText('ส่งแล้ววันนี้')).toBeOnTheScreen();
    expect(within(q).getByText('ยืนยันส่ง DO-t1 · Chonburi Plant')).toBeOnTheScreen();
    expect(within(q).getByText('รูปหลักฐาน 3 รูป')).toBeOnTheScreen();
    expect(within(q).getByTestId('queue-net')).toHaveTextContent('ออนไลน์ · ส่งล่าสุด 08:00 น.');
    expect(screen.queryByTestId('queue-retry-all')).toBeNull();
  });

  it('S4: server ปฏิเสธ → "ส่งไม่ได้" สีแดง + เหตุผล + ลองแล้ว N ครั้ง + "ส่งซ้ำ" → แก้แล้วส่งได้ → "ส่งข้อมูลแล้ว"', async () => {
    let reject = true;
    const { t } = await boot({ reject: () => reject });
    const engine = t.app.engine()!;
    await run(async () => {
      await engine.recordStopEvent({ tripId: 't1', tripStopId: 't1-d', type: 'ARRIVE' });
      await engine.syncNow();
    });
    await waitFor(async () => expect((await engine.status()).failed).toBe(1));
    await fireEvent.press(screen.getByTestId('app-bar-sync'));
    const q = await screen.findByTestId('screen-queue');
    expect(await within(q).findByText('ส่งไม่ได้')).toBeOnTheScreen();
    expect(within(q).getByText(/ลองแล้ว 1 ครั้ง/)).toBeOnTheScreen();
    const [row] = await queueRows(t.app.workspace()!.db!, 0).then((r) => r.pending);
    reject = false;
    await fireEvent.press(within(q).getByTestId(`queue-retry-${row!.key}`));
    expect(await screen.findByText('ส่งข้อมูลแล้ว')).toBeOnTheScreen();
    await waitFor(() => expect(within(q).queryByText('ส่งไม่ได้')).toBeNull());
    expect(within(q).getByText('ส่งแล้ววันนี้')).toBeOnTheScreen();
    expect(await engine.status()).toMatchObject({ failed: 0, pending: 0 });
  });
});
