import type { DriverSyncBatch, DriverSyncResult, DriverToday } from '../api/types';
import { MIGRATIONS, migrate } from '../offline/db';
import { createSyncEngine, type QueuedFile } from '../offline/sync';
import { fakeClock, fakeNetwork, fakeScheduler, nodeSqlite } from '../offline/testing';
import { today, trip } from '../jobs/testing';
import { offerState, splitOffers } from './accept';
import { dvirGate, dvirToday } from './dvir';
import {
  amountMismatch,
  exceedsTank,
  fromUnits,
  litersTimesPrice,
  moneyNum,
  parseDecimal,
  parseKm,
  units,
} from './money';

/** lane mops — ชั้นข้อมูลของจอปฏิบัติการ (เงิน / outbox ชนิดใหม่ / ตรวจรถวันนี้ / รับงาน) */

describe('เงินเป็น string ทศนิยม (P2D-ST5-T05 — ไม่มี float)', () => {
  it('parseDecimal: จุลภาค/ช่องว่าง/สัญลักษณ์บาท · ≤ 2 ตำแหน่ง · ≤ 0 = null', () => {
    expect(parseDecimal('5,731.01')).toBe('5731.01');
    expect(parseDecimal('฿ 85')).toBe('85');
    expect(parseDecimal('85.')).toBe('85');
    expect(parseDecimal('007.5')).toBe('7.5');
    expect(parseDecimal('1.234')).toBeNull();
    expect(parseDecimal('0')).toBeNull();
    expect(parseDecimal('abc')).toBeNull();
    expect(parseDecimal('')).toBeNull();
  });

  it('หน่วยย่อยไม่ปัดเศษผิด · แสดงแบบ fmtB', () => {
    expect(units('0.1') + units('0.2')).toBe(30);
    expect(fromUnits(units('0.1') + units('0.2'))).toBe('0.30');
    expect(moneyNum('1980.28')).toBe('1,980.28');
    expect(moneyNum('85')).toBe('85.00');
    expect(parseKm('245,180')).toBe(245180);
    expect(parseKm('12.5')).toBeNull();
  });

  it('ยอด ≈ ลิตร × ราคา ± 1.00 (ต้นแบบ OCR: 182.40 × 31.42 = 5,731.01)', () => {
    expect(litersTimesPrice('182.40', '31.42')).toBe('5731.01');
    expect(amountMismatch('182.40', '31.42', '5731.01')).toBe(false);
    expect(amountMismatch('182.40', '31.42', '5732.00')).toBe(false); // 5,731.008 ต่าง 0.992 = ยังตรง
    expect(amountMismatch('182.40', '31.42', '5732.02')).toBe(true);
    expect(amountMismatch('182.40', '31.42', '5000')).toBe(true);
  });

  it('ลิตร ≤ ความจุถัง × 1.05 (plan/14: 450 ลิตร ถัง 200 → ส่งไม่ได้)', () => {
    expect(exceedsTank('450', '200')).toBe(true);
    expect(exceedsTank('210', '200')).toBe(false);
    expect(exceedsTank('210.01', '200')).toBe(true);
    expect(exceedsTank('450', null)).toBe(false); // ไม่รู้ความจุ = ไม่ตรวจ
  });
});

async function engineSetup() {
  const db = nodeSqlite();
  await migrate(db);
  const clock = fakeClock(Date.parse('2026-12-01T03:00:00Z'));
  const network = fakeNetwork(false);
  const batches: DriverSyncBatch[] = [];
  const uploads: QueuedFile[] = [];
  let ids = 0;
  const engine = createSyncEngine({
    db,
    clock,
    network,
    scheduler: fakeScheduler(clock),
    newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    location: { current: async () => ({ lat: 13.7, lng: 100.5, accuracyM: 6 }) },
    transport: {
      async syncBatch(b) {
        batches.push(b);
        const all: [DriverSyncResult['kind'], { clientEventId: string }[] | undefined][] = [
          ['event', b.events],
          ['issue', b.issues],
          ['expense', b.expenses],
          ['dvirReport', b.dvirReports],
          ['dvirOverride', b.dvirOverrides],
          ['tripResponse', b.tripResponses],
        ];
        return {
          serverTime: new Date(clock.now()).toISOString(),
          results: all.flatMap(([kind, xs]) =>
            (xs ?? []).map((x) => ({
              kind,
              clientEventId: x.clientEventId,
              status: 'applied' as const,
              serverId: `s-${x.clientEventId}`,
              ...(kind === 'issue'
                ? { issue: { issueNo: 'ISS-1', workOrderNo: 'WO-1', incidentNo: null } }
                : {}),
            })),
          ),
        };
      },
      async uploadFile(f) {
        uploads.push(f);
        return { documentId: `doc-${f.clientDocumentId}` };
      },
    },
  });
  await engine.start();
  return { db, engine, network, batches, uploads };
}

describe('outbox รับรายการชนิดใหม่ (DR-24 — issues[] / expenses[] / dvirReports[] / dvirOverrides[] / tripResponses[])', () => {
  it('migration 5: ฐานรุ่น 4 ที่มีรายการค้าง → แถวเดิมอยู่ครบ (ทุกคอลัมน์) + รับ kind ใหม่ได้', async () => {
    const db = nodeSqlite();
    for (const m of MIGRATIONS.slice(0, 4)) await db.execAsync(m);
    await db.execAsync('PRAGMA user_version = 4');
    await expect(
      db.runAsync(
        `INSERT INTO outbox (client_event_id, kind, occurred_at, occurred_ms, body, state, created_ms)
         VALUES ('x', 'issue', 'z', 1, '{}', 'pending', 1)`,
        [],
      ),
    ).rejects.toThrow(); // รุ่น 4 มี CHECK ของ kind
    await db.runAsync(
      `INSERT INTO outbox (client_event_id, kind, trip_id, occurred_at, occurred_ms, body, state, created_ms, clock_offset_ms, driver_id)
       VALUES ('a', 'event', 't', '2026-12-01T00:00:00Z', 1, '{"x":1}', 'pending', 1, 250, 'd1')`,
      [],
    );
    await migrate(db);
    await migrate(db); // รันซ้ำได้
    await db.runAsync(
      `INSERT INTO outbox (client_event_id, kind, occurred_at, occurred_ms, body, state, created_ms)
       VALUES ('b', 'issue', '2026-12-01T00:00:00Z', 2, '{}', 'pending', 2)`,
      [],
    );
    const rows = await db.getAllAsync<Record<string, unknown>>(
      `SELECT client_event_id, kind, trip_id, body, clock_offset_ms, driver_id, result_extra FROM outbox ORDER BY seq`,
      [],
    );
    expect(rows).toEqual([
      {
        client_event_id: 'a',
        kind: 'event',
        trip_id: 't',
        body: '{"x":1}',
        clock_offset_ms: 250,
        driver_id: 'd1',
        result_extra: null,
      },
      {
        client_event_id: 'b',
        kind: 'issue',
        trip_id: null,
        body: '{}',
        clock_offset_ms: null,
        driver_id: null,
        result_extra: null,
      },
    ]);
  });

  it('บันทึกออฟไลน์ → ต่อเน็ต → ส่งใน array ตามชนิด · ไฟล์อ้างด้วย clientDocumentId ที่กำหนด · ส่งหลังรายการ · เก็บผลเฉพาะชนิด', async () => {
    const { engine, network, batches, uploads } = await engineSetup();
    const photoId = '11111111-1111-4111-8111-111111111111';
    const id = await engine.recordItem({
      kind: 'issue',
      files: [
        {
          clientDocumentId: photoId,
          kind: 'ISSUE_PHOTO',
          uri: 'file://a.jpg',
          mime: 'image/jpeg',
          bytes: 100,
        },
      ],
      body: (x) => ({
        clientEventId: x.clientEventId,
        category: 'BREAKDOWN',
        photoDocumentIds: [photoId],
        lat: x.gps?.lat ?? null,
        lng: x.gps?.lng ?? null,
        accuracyM: x.gps?.accuracyM ?? null,
        occurredAt: x.occurredAt,
      }),
    });
    await engine.recordItem({
      kind: 'tripResponse',
      tripId: 't1',
      body: (x) => ({
        clientEventId: x.clientEventId,
        tripId: 't1',
        response: 'ACCEPT',
        occurredAt: x.occurredAt,
      }),
    });
    expect(batches).toHaveLength(0);
    expect((await engine.status()).pending).toBe(2);
    network.set(true);
    await engine.syncNow();
    expect(batches).toHaveLength(1);
    expect(batches[0]!.issues).toEqual([
      expect.objectContaining({
        clientEventId: id,
        category: 'BREAKDOWN',
        photoDocumentIds: [photoId],
        lat: 13.7,
        lng: 100.5,
        accuracyM: 6,
      }),
    ]);
    expect(batches[0]!.tripResponses).toHaveLength(1);
    expect(batches[0]!.events).toBeUndefined();
    expect(uploads.map((u) => [u.clientDocumentId, u.clientEventId, u.kind])).toEqual([
      [photoId, id, 'ISSUE_PHOTO'],
    ]);
    const [item] = (await engine.items({ includeSynced: true })).filter((x) => x.kind === 'issue');
    expect(item!.state).toBe('synced');
    expect(item!.extra).toEqual({
      issue: { issueNo: 'ISS-1', workOrderNo: 'WO-1', incidentNo: null },
    });
  });
});

const VEH = { id: 'veh-1', plate: '70-1234', vehicleType: '10W' };

describe('ตรวจรถวันนี้ (M7) — gate ก่อนเริ่มงาน', () => {
  const data = (dvir: DriverToday['dvir']) => today({ dvir });
  const item = (
    id: string,
    at: string,
    o: { state?: 'pending' | 'synced' | 'failed'; crit?: number } = {},
  ) => ({
    clientEventId: id,
    kind: 'dvirReport' as const,
    tripId: null,
    tripStopId: null,
    occurredAt: at,
    state: o.state ?? 'pending',
    attempts: 0,
    error: null,
    resultStatus: o.state === 'synced' ? 'applied' : null,
    serverId: null,
    flags: [],
    body: {
      clientEventId: id,
      vehicleId: VEH.id,
      inspectionType: 'PRE_TRIP' as const,
      inspectedAt: at,
      odometerKm: 1,
      lat: null,
      lng: null,
      items: [],
    },
    extra:
      o.crit !== undefined
        ? { dvir: { result: 'FAIL' as const, criticalDefectCount: o.crit, workOrderNo: 'WO-9' } }
        : null,
  });

  it('ไม่บังคับ = ok · บังคับยังไม่ตรวจ = check · ตรวจในเครื่องแล้ว (ยังไม่ส่ง) = ok', () => {
    expect(dvirGate(dvirToday(today(), [], {}, VEH.id))).toBe('ok');
    const d = data({ required: true, vehicleId: VEH.id, doneToday: false, last: null });
    expect(dvirGate(dvirToday(d, [], {}, VEH.id))).toBe('check');
    const s = dvirToday(d, [item('a', '2026-12-01T00:30:00Z')], {}, VEH.id);
    expect([s.done, dvirGate(s)]).toEqual([true, 'ok']);
  });

  it('ใบของเมื่อวาน / รถคันอื่น ไม่นับ · ตรวจเช้าแล้วเที่ยวบ่ายไม่ต้องตรวจซ้ำ (server doneToday)', () => {
    const d = data({ required: true, vehicleId: VEH.id, doneToday: false, last: null });
    expect(dvirToday(d, [item('a', '2026-11-30T10:00:00Z')], {}, VEH.id).done).toBe(false);
    expect(dvirToday(d, [item('a', '2026-12-01T00:30:00Z')], {}, 'veh-2').done).toBe(false);
    const done = data({
      required: true,
      vehicleId: VEH.id,
      doneToday: true,
      last: {
        clientEventId: 'x',
        inspectedAt: '2026-12-01T00:02:00Z',
        result: 'PASS',
        criticalDefectCount: 0,
        overridden: false,
        workOrderNo: null,
      },
    });
    expect(dvirGate(dvirToday(done, [], {}, VEH.id))).toBe('ok');
  });

  it('ข้อวิกฤตไม่ผ่าน = override (ระบุเหตุผลก่อนออกรถ — DR-04) · ระบุแล้ว = ok · ส่งไม่ได้ (failed) ไม่นับ', () => {
    const d = data({ required: false, vehicleId: VEH.id, doneToday: false, last: null });
    const crit = { a: ['Tyres'] };
    const s = dvirToday(d, [item('a', '2026-12-01T00:30:00Z')], crit, VEH.id);
    expect([s.critical, s.criticalNames, dvirGate(s)]).toEqual([true, ['Tyres'], 'override']);
    // ผลจาก server ชนะชื่อในเครื่อง
    const synced = dvirToday(
      d,
      [item('a', '2026-12-01T00:30:00Z', { state: 'synced', crit: 1 })],
      {},
      VEH.id,
    );
    expect([synced.critical, synced.workOrderNo]).toEqual([true, 'WO-9']);
    const over = {
      ...item('o', '2026-12-01T00:40:00Z'),
      kind: 'dvirOverride' as const,
      body: { clientEventId: 'o', dvirClientEventId: 'a', reason: 'x'.repeat(10), occurredAt: '' },
    };
    expect(dvirGate(dvirToday(d, [item('a', '2026-12-01T00:30:00Z'), over], crit, VEH.id))).toBe(
      'ok',
    );
    const failed = item('a', '2026-12-01T00:30:00Z', { state: 'failed' });
    expect(dvirToday(d, [failed], crit, VEH.id).done).toBe(false);
  });
});

describe('รับ/ปฏิเสธงาน (M11 — DR-03)', () => {
  const t1 = trip({
    id: 't1',
    acceptance: { required: true, status: 'PENDING', respondBy: '2026-12-01T07:30:00+07:00' },
  });
  const resp = (response: 'ACCEPT' | 'REJECT', at: string) => ({
    clientEventId: at,
    kind: 'tripResponse' as const,
    tripId: 't1',
    tripStopId: null,
    occurredAt: at,
    state: 'pending' as const,
    attempts: 0,
    error: null,
    resultStatus: null,
    serverId: null,
    flags: [],
    body: { clientEventId: at, tripId: 't1', response, occurredAt: at },
    extra: null,
  });

  it('ค่าตั้ง requireAcceptance = false (ค่าเริ่ม) → ไม่มีผลข้างเคียงแม้ server ส่ง acceptance มา', () => {
    const d = today({ trips: [t1], appSettings: { requireAcceptance: false } });
    expect(offerState(d, t1, [])).toBe('none');
    expect(splitOffers(d, [])).toEqual({ offers: new Set(), hidden: new Set() });
    expect(offerState(today({ trips: [t1] }), t1, [])).toBe('none');
  });

  it('เปิด: รอตอบ = offer · ตอบในเครื่องแล้วถือตามที่ตอบ (ล่าสุด) · server ตอบแล้ว', () => {
    const d = today({ trips: [t1], appSettings: { requireAcceptance: true } });
    expect(offerState(d, t1, [])).toBe('offer');
    expect(offerState(d, t1, [resp('ACCEPT', '2026-12-01T00:01:00Z')])).toBe('accepted');
    expect(
      offerState(d, t1, [
        resp('REJECT', '2026-12-01T00:02:00Z'),
        resp('ACCEPT', '2026-12-01T00:01:00Z'),
      ]),
    ).toBe('rejected');
    const acc = { ...t1, acceptance: { ...t1.acceptance!, status: 'ACCEPTED' as const } };
    expect(offerState(d, acc, [])).toBe('accepted');
    expect(
      splitOffers(today({ trips: [t1], appSettings: { requireAcceptance: true } }), []),
    ).toEqual({
      offers: new Set(['t1']),
      hidden: new Set(),
    });
  });
});

describe('วันที่/เวลาไทยของจอปฏิบัติการ', () => {
  const { t } = require('../i18n') as typeof import('../i18n');
  const { thaiDate, whenText } =
    require('../screens/ops/parts') as typeof import('../screens/ops/parts');
  const now = Date.parse('2026-12-01T10:00:00+07:00');
  it('thaiDate = วัน เดือนย่อ พ.ศ. · whenText = วันนี้ / เมื่อวาน / วันที่', () => {
    expect(thaiDate(t, now)).toBe('1 ธ.ค. 2569');
    expect(whenText(t, '2026-12-01T07:02:00+07:00', now)).toBe('วันนี้ 07:02 น.');
    expect(whenText(t, '2026-11-30T18:40:00+07:00', now)).toBe('เมื่อวาน 18:40 น.');
    expect(whenText(t, '2026-11-02T10:00:00+07:00', now)).toBe('2 พ.ย. 10:00 น.');
  });
});
