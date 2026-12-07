import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { AppRoot as App } from '../../App';
import { json, problem, type Seen } from '../api/testing';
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

/** แอป 0.0.2 ส่งข้อวิกฤตเป็น NA → server ไม่รับถาวร (`critical_na`) → ค้างในคิวและออกจากระบบไม่ได้ */
describe('M17 รายการที่ระบบไม่รับถาวร', () => {
  type Reply = { status: number; code: string } | null;
  async function stuck(o: { reply?: Reply; online?: boolean } = {}) {
    const srv = driverServer(today());
    const st = {
      reply: (o.reply === undefined
        ? { status: 422, code: 'validation_failed' }
        : o.reply) as Reply,
      discard: 200,
      docsDown: false,
    };
    const handler = (r: Seen) => {
      const reports = (r.body as { dvirReports?: { clientEventId: string }[] } | null)?.dvirReports;
      if (r.path === '/v1/driver/events' && reports)
        return json(207, {
          results: reports.map((x) => ({
            kind: 'dvirReport',
            clientEventId: x.clientEventId,
            status: st.reply ? 'rejected' : 'applied',
            serverId: st.reply ? null : 'dvir-1',
            ...(st.reply ? { error: st.reply } : {}),
          })),
          serverTime: '2026-12-01T01:00:00.000Z',
        });
      if (st.docsDown && r.path === '/v1/documents') return problem(503, 'x');
      const ovs = (r.body as { dvirOverrides?: { clientEventId: string }[] } | null)?.dvirOverrides;
      if (r.path === '/v1/driver/events' && ovs)
        return json(207, {
          results: [
            ...(reports ?? []).map((x) => ({ ...x, kind: 'dvirReport' })),
            ...ovs.map((x) => ({ ...x, kind: 'dvirOverride' })),
          ].map((x) => ({
            kind: x.kind,
            clientEventId: x.clientEventId,
            status: 'rejected',
            serverId: null,
            error: { status: 404, code: 'not_found' },
          })),
          serverTime: '2026-12-01T01:00:00.000Z',
        });
      if (r.path === '/v1/driver/discarded-items' && st.discard !== 200)
        return problem(st.discard, 'x');
      return srv.handler(r);
    };
    const t = testApp(handler, {
      session: session(),
      permDone: true,
      withEngine: true,
      location: fakeLocation({ status: 'on', at: AT_A }),
    });
    await render(<App app={t.app} />);
    await screen.findByTestId('job-card-t1');
    const engine = t.app.engine()!;
    const id = await run(() =>
      engine.recordItem({
        kind: 'dvirReport',
        files: [PHOTOS[0]!],
        body: (x) => ({
          clientEventId: x.clientEventId,
          vehicleId: 'v1',
          inspectionType: 'PRE_TRIP',
          inspectedAt: x.occurredAt,
          odometerKm: 1,
          lat: null,
          lng: null,
          items: [
            { itemCode: 'TYRE', status: 'FAIL', note: 'flat', photoDocumentIds: [] },
            { itemCode: 'BRAKE', status: 'NA', photoDocumentIds: [] },
          ],
        }),
      }),
    );
    await run(() => engine.syncNow());
    await fireEvent.press(screen.getByTestId('app-bar-sync'));
    await screen.findByTestId('screen-queue');
    return { t, srv, st, engine, id };
  }
  const confirm = async (id: string) => {
    await fireEvent.press(await screen.findByTestId(`queue-discard-${id}`));
    await fireEvent.changeText(await screen.findByTestId('reason-note'), 'ตรวจรถใหม่แล้ว');
    await fireEvent.press(screen.getByText('ยืนยันไม่ส่ง'));
  };

  it('ค้างและออกไม่ได้ → ยืนยัน + เหตุผล → server เก็บรายการเดิมครบ (NA ยังเป็น NA) → รูปขึ้น → ออกจากระบบได้', async () => {
    const { t, srv, engine, id } = await stuck();
    expect(await t.app.signOut()).toMatchObject({ ok: false, check: { failed: 1 } });
    const row = await screen.findByTestId(`queue-row-${id}`);
    expect(within(row).getByText(/ระบบไม่รับผลตรวจรถนี้/)).toBeOnTheScreen();
    expect(within(row).getByTestId(`queue-redo-${id}`)).toBeOnTheScreen();
    expect(screen.queryByTestId(`queue-discard-files:${id}`)).toBeNull();
    // ไม่กรอกเหตุผล = ไม่ทำ
    await fireEvent.press(screen.getByTestId(`queue-discard-${id}`));
    await fireEvent.press(await screen.findByText('ยืนยันไม่ส่ง'));
    expect(srv.state.discarded).toHaveLength(0);
    await fireEvent.changeText(screen.getByTestId('reason-note'), 'ตรวจรถใหม่แล้ว');
    await fireEvent.press(screen.getByText('ยืนยันไม่ส่ง'));
    expect(await screen.findByText('นำออกจากคิวแล้ว')).toBeOnTheScreen();
    expect(srv.state.discarded).toHaveLength(1);
    expect(srv.state.discarded[0]).toMatchObject({
      kind: 'dvirReport',
      clientEventId: id,
      reason: 'ตรวจรถใหม่แล้ว',
      errorCode: 'validation_failed',
      errorStatus: 422,
      item: {
        clientEventId: id,
        items: [
          { itemCode: 'TYRE', status: 'FAIL' },
          { itemCode: 'BRAKE', status: 'NA' },
        ],
      },
    });
    expect([...srv.state.documents.values()]).toMatchObject([
      { status: 'ready', body: { clientEventId: id } },
    ]);
    expect(await engine.items({ includeSynced: true })).toEqual([]); // ไม่นับว่าตรวจรถแล้ว
    expect(await engine.status()).toMatchObject({
      failed: 0,
      pending: 0,
      pendingFiles: 0,
      failedFiles: 0,
    });
    await run(() => engine.retryFailed());
    expect(await engine.status()).toMatchObject({ failed: 0, pending: 0 });
    expect(await run(() => t.app.signOut())).toEqual({ ok: true });
  });

  it('server บันทึกไม่ได้ → รายการยังอยู่ในคิว และยังออกไม่ได้', async () => {
    const { t, st, id } = await stuck();
    st.discard = 503;
    await confirm(id);
    expect(await screen.findByText('นำออกไม่สำเร็จ รายการยังอยู่ในคิว')).toBeOnTheScreen();
    expect(await t.app.signOut()).toMatchObject({ ok: false, check: { failed: 1 } });
  });

  it('รอบนี้ server รับแล้ว → ส่งจริง ไม่ทิ้ง', async () => {
    const { srv, st, engine, id } = await stuck();
    st.reply = null;
    await confirm(id);
    await waitFor(async () => expect((await engine.status()).failed).toBe(0));
    expect(srv.state.discarded).toHaveLength(0);
    expect(await engine.items({ includeSynced: true })).toMatchObject([{ state: 'synced' }]);
  });

  it('เรื่องบัญชี (403) = ยังส่งได้ภายหลัง → ไม่มีปุ่ม และ engine ไม่ยอมทิ้ง', async () => {
    const { srv, engine, id } = await stuck({
      reply: { status: 403, code: 'driver_tenant_unavailable' },
    });
    await screen.findByTestId(`queue-retry-${id}`);
    expect(screen.queryByTestId(`queue-discard-${id}`)).toBeNull();
    expect(await run(() => engine.discardFailed({ clientEventId: id, reason: 'abc' }))).toBe(
      'pending',
    );
    expect(srv.state.discarded).toHaveLength(0);
    expect((await engine.status()).failed).toBe(1);
  });

  it('รายการที่แค่ยังไม่ส่ง (ออฟไลน์) → ไม่มีปุ่ม ทิ้งไม่ได้', async () => {
    const { t, srv, engine } = await stuck({ reply: null });
    t.network.set(false);
    srv.state.offline = true;
    const ev = await run(() =>
      engine.recordStopEvent({ tripId: 't1', tripStopId: 't1-d', type: 'ARRIVE' }),
    );
    await screen.findByTestId(`queue-row-${ev}`);
    expect(screen.queryByTestId(`queue-discard-${ev}`)).toBeNull();
    expect(await run(() => engine.discardFailed({ clientEventId: ev, reason: 'abc' }))).toBe(
      'pending',
    );
    expect((await engine.status()).pending).toBe(1);
  });

  it('ขอออกรถที่อ้างใบนั้น: ทิ้งได้หลังใบถูกทิ้งแล้วเท่านั้น', async () => {
    const { t, srv, engine, id } = await stuck();
    const ov = await run(() =>
      engine.recordItem({
        kind: 'dvirOverride',
        body: (x) => ({
          clientEventId: x.clientEventId,
          dvirClientEventId: id,
          reason: 'จำเป็นต้องออกรถ',
          occurredAt: x.occurredAt,
        }),
      }),
    );
    await waitFor(async () => expect((await engine.status()).failed).toBe(2));
    const at = async () =>
      (await queueRows(t.app.workspace()!.db!, 0)).pending.find((r) => r.clientEventId === ov)!
        .canDiscard;
    expect(await at()).toBe(false);
    expect(await run(() => engine.discardFailed({ clientEventId: ov, reason: 'abc' }))).toBe(
      'pending',
    );
    expect(await run(() => engine.discardFailed({ clientEventId: id, reason: 'abc' }))).toBe(
      'discarded',
    );
    expect(await at()).toBe(true);
    expect(await run(() => engine.discardFailed({ clientEventId: ov, reason: 'abc' }))).toBe(
      'discarded',
    );
    expect(srv.state.discarded.map((x) => x.kind)).toEqual(['dvirReport', 'dvirOverride']);
  });

  it('DRV-220: รายการชนิดอื่น / ไฟล์ ที่ server ไม่รับ → ไม่มีปุ่ม ทิ้งไม่ได้ ยังขวางออกจากระบบ', async () => {
    let refuse = 'events';
    const srv = driverServer(today());
    const t = testApp(
      (r) =>
        r.path.endsWith(refuse) && r.method === 'POST'
          ? problem(422, 'validation_failed')
          : srv.handler(r),
      { session: session(), permDone: true, withEngine: true },
    );
    await t.app.boot();
    const engine = t.app.engine()!;
    const ev = () =>
      engine.recordStopEvent({
        tripId: 't1',
        tripStopId: 't1-d',
        type: 'COMPLETE',
        files: [PHOTOS[0]!],
      });
    const ids = [await ev()];
    await engine.syncNow();
    refuse = 'documents';
    ids.push(await ev());
    await engine.syncNow();
    const { pending } = await queueRows(t.app.workspace()!.db!, 0);
    expect(pending.length).toBeGreaterThanOrEqual(3);
    expect(pending.some((r) => r.canDiscard)).toBe(false);
    for (const id of ids)
      expect(await engine.discardFailed({ clientEventId: id, reason: 'abc' })).toBe('pending');
    expect(srv.state.discarded).toHaveLength(0);
    expect((await engine.signOutCheck()).safe).toBe(false);
  });

  it('ใบถูกทิ้งแล้วแต่รูปยังไม่ขึ้น → ยังออกจากระบบไม่ได้ จนรูปขึ้น', async () => {
    const { t, st, engine, id } = await stuck();
    st.docsDown = true;
    expect(await run(() => engine.discardFailed({ clientEventId: id, reason: 'abc' }))).toBe(
      'discarded',
    );
    expect(await t.app.signOut()).toMatchObject({
      ok: false,
      check: { failed: 0, pendingFiles: 1 },
    });
    st.docsDown = false;
    await run(() => engine.retryFailed());
    expect(await run(() => t.app.signOut())).toEqual({ ok: true });
  });
});
