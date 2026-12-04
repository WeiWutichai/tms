import {
  ApiProblemError,
  NetworkError,
  SessionExpiredError,
  UpgradeRequiredError,
} from '../api/errors';
import type { DriverPositionBatch, DriverPositionBatchResult } from '../api/types';
import { migrate, setMeta } from '../offline/db';
import { fakeClock, fakeNetwork, fakeScheduler, nodeSqlite } from '../offline/testing';
import { fakeBackgroundLocation } from './background';
import { PROFILES, type RawFix } from './policy';
import {
  BATCH_MAX,
  QUEUE_MAX_AGE_MS,
  QUEUE_MAX_ROWS,
  SEND_AFTER_MS,
  STALE_FIX_MS,
  createGpsTracker,
  toPosition,
  type ActiveTrip,
} from './tracker';

/**
 * P2D-ST6-T04 ส่วนแอป: ตัวส่งตำแหน่ง — ฐานจริง (node:sqlite) + นาฬิกา/เครือข่าย/ตำแหน่ง/server ปลอม
 */
const T0 = Date.parse('2026-12-05T08:00:00+07:00');
const TRIP: ActiveTrip = {
  tripId: 'trp_00000000000000000000000000000001',
  nextStop: { lat: 13.36, lng: 100.98 },
};
const NOTICE = { title: 'กำลังส่งตำแหน่ง', body: 'หยุดเองเมื่อจบเที่ยว' };

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
};
const problem = (status: number, code: string) => ({
  type: 'about:blank',
  title: code,
  status,
  code,
});
const applied = (b: DriverPositionBatch): DriverPositionBatchResult => ({
  results: b.positions.map((_, index) => ({ index, status: 'applied', error: null })),
  applied: b.positions.length,
  duplicate: 0,
  rejected: 0,
});

async function setup(o: { online?: boolean; status?: 'on' | 'off' | 'denied' } = {}) {
  const db = nodeSqlite();
  await migrate(db);
  const clock = fakeClock(T0);
  const scheduler = fakeScheduler(clock);
  const network = fakeNetwork(o.online ?? true);
  const loc = fakeBackgroundLocation({ status: o.status ?? 'on' });
  const sent: DriverPositionBatch[] = [];
  const keys: string[] = [];
  const errors: unknown[] = [];
  const expired: unknown[] = [];
  const srv = {
    reply: async (b: DriverPositionBatch): Promise<DriverPositionBatchResult> => applied(b),
  };
  const make = (driverId = 'd1') =>
    createGpsTracker({
      db,
      transport: {
        positions: async (b, k) => {
          sent.push(b);
          keys.push(k);
          return srv.reply(b);
        },
      },
      location: loc,
      clock,
      network,
      scheduler,
      newId: () => globalThis.crypto.randomUUID(),
      notice: NOTICE,
      driverId,
      onSessionExpired: (e) => expired.push(e),
      onError: (e) => errors.push(e),
    });
  const tracker = make();
  await tracker.start();
  await settle();
  /** ระบบส่ง fix (เวลาเครื่องเดินถึงเวลาของ fix) */
  const emit = async (f: RawFix | RawFix[], o: { holdClock?: boolean } = {}) => {
    const list = Array.isArray(f) ? f : [f];
    if (!o.holdClock) clock.set(Math.max(clock.now(), ...list.map((x) => x.atMs)));
    loc.emit(list);
    await settle();
  };
  const rows = () =>
    db.getAllAsync<{ trip_id: string; state: string; body: string; driver_id: string }>(
      'SELECT * FROM positions ORDER BY occurred_ms, seq',
      [],
    );
  const tick = async (ms: number) => {
    clock.advance(ms);
    await scheduler.tick();
    await settle();
  };
  return {
    db,
    clock,
    scheduler,
    network,
    loc,
    sent,
    keys,
    errors,
    expired,
    srv,
    tracker,
    make,
    emit,
    rows,
    tick,
  };
}

/** fix ห่างจุดถัดไป (~60 กม.) — `i` เลื่อนไปทางเหนือ 100 ม./ครั้ง */
const far = (s: number, i = 0, o: Partial<RawFix> = {}): RawFix => ({
  lat: 13.9 + i * 0.0009,
  lng: 100.5,
  accuracyM: 12.4,
  speedMps: 3.4,
  heading: 359.6,
  atMs: T0 + s * 1000,
  ...o,
});
/** fix ใกล้จุดถัดไป (~1.1 กม.) */
const near = (s: number, i = 0): RawFix => ({
  lat: 13.37 - i * 0.0003,
  lng: 100.98,
  accuracyM: 5,
  speedMps: 8,
  heading: 180,
  atMs: T0 + s * 1000,
});

describe('ตัวส่งตำแหน่ง — เฉพาะช่วงมีเที่ยว (DRV-242)', () => {
  it('ไม่มีเที่ยวที่กำลังวิ่ง → ไม่ขอตำแหน่ง ไม่เก็บ ไม่ส่ง', async () => {
    const h = await setup();
    await h.tracker.setTrip(null);
    await h.emit(far(0));
    await h.tick(10 * 60_000);
    expect(h.loc.starts).toEqual([]);
    expect(await h.rows()).toEqual([]);
    expect(h.sent).toEqual([]);
    expect(h.tracker.status().tracking).toBe(false);
  });

  it('มีเที่ยว → เริ่ม foreground service พร้อมการแจ้งเตือน · จบเที่ยว → หยุดทันทีและส่งจุดที่เหลือ', async () => {
    const h = await setup();
    await h.tracker.setTrip(TRIP);
    expect(h.loc.running).toBe(true);
    expect(h.loc.notice).toEqual(NOTICE);
    expect(h.loc.starts).toEqual([PROFILES.far]);
    await h.emit(far(0));
    expect(await h.rows()).toHaveLength(1);
    expect(h.sent).toEqual([]); // ยังไม่ครบ 50 จุด / 2 นาที
    await h.tracker.setTrip(null);
    await h.tick(0);
    expect(h.loc.running).toBe(false);
    expect(h.loc.stops).toBe(1);
    expect(h.sent).toHaveLength(1);
    expect(await h.rows()).toEqual([]);
    // หยุดแล้วระบบไม่ส่ง fix (และถ้าส่งมาก็ไม่เก็บ)
    await h.emit(far(200));
    expect(await h.rows()).toEqual([]);
  });

  it('task ค้างจากรอบก่อน (ระบบคืน task เมื่อเปิดแอปใหม่) → start() หยุดก่อน · fix ที่มาตอนไม่มีเที่ยว = หยุด', async () => {
    const h = await setup();
    h.loc.running = true; // เหมือนระบบยังส่งอยู่
    h.loc.emit([far(0)]);
    await settle();
    expect(h.loc.running).toBe(false);
    expect(await h.rows()).toEqual([]);
  });

  it('ไม่ให้สิทธิ์ตำแหน่ง → ไม่เริ่ม (แอปยังใช้ได้ — DRV-243) · ให้สิทธิ์ภายหลัง + recheck → เริ่ม', async () => {
    const h = await setup({ status: 'denied' });
    await h.tracker.setTrip(TRIP);
    expect(h.loc.running).toBe(false);
    h.loc.setStatus('on');
    await h.tracker.recheck();
    expect(h.loc.running).toBe(true);
  });

  it('แอปอยู่เบื้องหลังตอนเริ่มเที่ยว → รอจนกลับมาหน้าจอ (Android เริ่ม foreground service จากเบื้องหลังไม่ได้)', async () => {
    const h = await setup();
    await h.tracker.setForeground(false);
    await h.tracker.setTrip(TRIP);
    expect(h.loc.running).toBe(false);
    await h.tracker.setForeground(true);
    expect(h.loc.running).toBe(true);
  });

  it('stop() (ออกจากระบบ / S5) → หยุดขอตำแหน่ง + ไม่รับ fix · คิวคงอยู่ในฐาน', async () => {
    const h = await setup({ online: false });
    await h.tracker.setTrip(TRIP);
    await h.emit(far(0));
    await h.tracker.stop();
    expect(h.loc.running).toBe(false);
    expect(h.loc.hasSink()).toBe(false);
    expect(await h.rows()).toHaveLength(1);
  });
});

describe('GPS adaptive ในตัวส่ง', () => {
  it('ใกล้จุด → เปลี่ยนเป็นแม่นยำสูงทุก 15 วิ · จุดห่างกัน ≥ 15 วิ', async () => {
    const h = await setup({ online: false });
    await h.tracker.setTrip(TRIP);
    await h.emit(far(0));
    await h.emit(near(30));
    expect(h.loc.profile).toEqual(PROFILES.near);
    for (let i = 1; i <= 4; i++) await h.emit(near(30 + i * 15, i));
    const times = (await h.rows()).map((r) => JSON.parse(r.body).occurredAt as string);
    expect(times).toHaveLength(6);
    expect(h.tracker.status().mode).toBe('near');
  });

  it('แอปอยู่เบื้องหลัง: เปลี่ยนค่าที่ขอไม่ได้ (ใช้ค่าเดิม) → กลับมาหน้าจอแล้วเปลี่ยน', async () => {
    const h = await setup({ online: false });
    await h.tracker.setTrip(TRIP);
    await h.tracker.setForeground(false);
    await h.emit(near(0));
    expect(h.loc.profile).toEqual(PROFILES.far);
    expect(await h.rows()).toHaveLength(1); // ยังเก็บตามโหมดใหม่
    await h.tracker.setForeground(true);
    expect(h.loc.profile).toEqual(PROFILES.near);
  });

  it('รูปแบบจุดที่ส่ง: occurredAt จากเวลา fix · ความเร็ว กม./ชม. ทศนิยม 1 · ทิศ/ความแม่นยำ จำนวนเต็ม · ค่าผิดช่วง = null', () => {
    expect(toPosition('trp_1', far(0))).toEqual({
      tripId: 'trp_1',
      occurredAt: '2026-12-05T01:00:00.000Z',
      lat: 13.9,
      lng: 100.5,
      speedKmh: 12.2,
      heading: 0,
      accuracyM: 12,
    });
    expect(
      toPosition(
        'trp_1',
        far(0, 0, { speedMps: 70, heading: null, accuracyM: null, lat: 13.123456789 }),
      ),
    ).toMatchObject({ speedKmh: null, heading: null, accuracyM: null, lat: 13.123457 });
  });
});

describe('ส่งเป็นชุด (docs/04 "batch ทุก 2 นาที/50 จุด" — server ≤ 100)', () => {
  it('ส่งทุก 2 นาที: จุดเก่าสุดในคิวรอครบ 2 นาที → ส่งทั้งหมดที่ค้าง', async () => {
    const h = await setup();
    await h.tracker.setTrip(TRIP);
    for (let i = 0; i < 20; i++) await h.emit(near(i * 15, i % 3));
    // จุดแรกเข้าคิวเวลา 0 → ครบ 2 นาทีที่ fix เวลา 120 วิ (9 จุด: 0–120) → รอบถัดไป 135–255
    expect(h.sent.map((b) => b.positions.length)).toEqual([9, 9]);
    expect(h.sent[0]!.positions[0]!.tripId).toBe(TRIP.tripId);
    expect(await h.rows()).toHaveLength(2);
    expect(new Set(h.keys).size).toBe(2); // Idempotency-Key ต่อคำขอ
  });

  it('ครบ 50 จุด → ส่งทันทีไม่รอ 2 นาที (ระบบส่ง fix มาเป็นชุดตอนอยู่เบื้องหลัง)', async () => {
    const h = await setup();
    await h.tracker.setTrip(TRIP);
    await h.emit(near(0), { holdClock: true });
    await h.emit(
      Array.from({ length: 48 }, (_, i) => near(15 + i * 15, i % 3)),
      { holdClock: true },
    );
    expect(h.sent).toEqual([]);
    await h.emit(near(49 * 15), { holdClock: true });
    expect(h.sent.map((b) => b.positions.length)).toEqual([50]);
    // ไม่ครบ 50 และยังไม่ถึง 2 นาที → รอ · timer 2 นาที (ตอนอยู่หน้าจอ) ส่งเอง
    await h.emit(near(50 * 15), { holdClock: true });
    expect(h.sent).toHaveLength(1);
    await h.tick(SEND_AFTER_MS);
    expect(h.sent.map((b) => b.positions.length)).toEqual([50, 1]);
  });

  it('ออฟไลน์: เก็บในเครื่อง (ไม่หาย) → เน็ตกลับมาส่งทั้งหมดเป็นชุดละ ≤ 100 เรียงตามเวลา', async () => {
    const h = await setup({ online: false });
    await h.tracker.setTrip(TRIP);
    for (let i = 0; i < 250; i++) await h.emit(near(i * 15, i % 3));
    expect(await h.rows()).toHaveLength(250);
    expect(h.sent).toEqual([]);
    h.network.set(true);
    await settle();
    expect(h.sent.map((b) => b.positions.length)).toEqual([BATCH_MAX, BATCH_MAX, 50]);
    const all = h.sent.flatMap((b) => b.positions.map((p) => Date.parse(p.occurredAt)));
    expect(all).toEqual([...all].sort((a, b) => a - b));
    expect(await h.rows()).toEqual([]);
  });

  it('แอปถูกฆ่าระหว่างส่ง (แถวค้าง sending) → เปิดใหม่ส่งต่อ', async () => {
    const h = await setup({ online: false });
    await h.tracker.setTrip(TRIP);
    await h.emit(far(0));
    await h.db.runAsync(`UPDATE positions SET state = 'sending'`, []);
    await h.tracker.stop();
    h.network.set(true);
    const again = h.make();
    await again.start();
    await settle();
    expect(h.sent).toHaveLength(1);
    expect(await h.rows()).toEqual([]);
  });

  it('207: applied / duplicate / rejected ออกจากคิว · จุดที่ server ไม่ตอบ คงไว้แล้วลองใหม่', async () => {
    const h = await setup({ online: false });
    await h.tracker.setTrip(TRIP);
    for (let i = 0; i < 4; i++) await h.emit(near(i * 15, i));
    h.srv.reply = async () => ({
      results: [
        { index: 0, status: 'applied', error: null },
        { index: 1, status: 'duplicate', error: null },
        {
          index: 2,
          status: 'rejected',
          error: { code: 'trip_not_in_progress', status: 409, title: 'x' },
        },
      ],
      applied: 1,
      duplicate: 1,
      rejected: 1,
    });
    h.network.set(true);
    await settle();
    const left = await h.rows();
    expect(left).toHaveLength(1);
    expect(left[0]!.state).toBe('pending');
    expect(JSON.parse(left[0]!.body).occurredAt).toBe(new Date(T0 + 45_000).toISOString());
    expect(h.scheduler.pending()[0]).toBe(5_000);
    h.srv.reply = async (b) => applied(b);
    await h.tick(5_000);
    expect(await h.rows()).toEqual([]);
  });

  it('เน็ตหลุด / 5xx → backoff 5 วิ → 30 วิ แล้วส่งได้ (ไม่ซ้ำ ไม่หาย)', async () => {
    const h = await setup({ online: false });
    await h.tracker.setTrip(TRIP);
    await h.emit(far(0));
    h.srv.reply = async () => {
      throw new NetworkError(new Error('down'));
    };
    h.network.set(true);
    await settle();
    expect(h.scheduler.pending()[0]).toBe(5_000);
    h.srv.reply = async () => {
      throw new ApiProblemError(problem(503, 'server_error'));
    };
    await h.tick(5_000);
    expect(h.scheduler.pending()[0]).toBe(30_000);
    h.srv.reply = async (b) => applied(b);
    await h.tick(30_000);
    expect(h.sent).toHaveLength(3);
    expect(await h.rows()).toEqual([]);
  });

  it('จุดของเที่ยวที่ "เริ่มงาน" ยังค้างใน outbox → รอ event ไปก่อน (server รับเฉพาะเที่ยวที่เริ่มแล้ว)', async () => {
    const h = await setup({ online: false });
    await h.db.runAsync(
      `INSERT INTO outbox (client_event_id, kind, trip_id, occurred_at, occurred_ms, body, state, created_ms)
       VALUES ('e1', 'event', ?, 'x', 0, '{}', 'pending', 0)`,
      [TRIP.tripId],
    );
    await h.tracker.setTrip(TRIP);
    await h.emit(far(0));
    h.network.set(true);
    await settle();
    expect(h.sent).toEqual([]);
    await h.db.runAsync(`UPDATE outbox SET state = 'synced'`, []);
    await h.tracker.setTrip(null); // จบเที่ยว → ส่งที่เหลือ
    await settle();
    expect(h.sent).toHaveLength(1);
  });

  it('ส่งเฉพาะจุดของคนขับใน session (DRV-254)', async () => {
    const h = await setup({ online: false });
    await h.db.runAsync(
      `INSERT INTO positions (trip_id, occurred_ms, body, state, driver_id, created_ms)
       VALUES ('trp_x', ?, '{}', 'pending', 'd2', ?)`,
      [T0, T0],
    );
    await h.tracker.setTrip(TRIP);
    await h.emit(far(0));
    h.network.set(true);
    await settle();
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]!.positions.map((p) => p.tripId)).toEqual([TRIP.tripId]);
    expect((await h.rows()).map((r) => r.driver_id)).toEqual(['d2']);
  });
});

describe('ผลจาก server ระดับคำขอ (เหมือนคำขออื่นของแอปคนขับ)', () => {
  async function failWith(e: Error) {
    const h = await setup({ online: false });
    await h.tracker.setTrip(TRIP);
    await h.emit(far(0));
    h.srv.reply = async () => {
      throw e;
    };
    h.network.set(true);
    await settle();
    return h;
  }

  it('426 บังคับอัปเดต → หยุดเก็บและส่ง (คิวคงไว้)', async () => {
    const h = await failWith(new UpgradeRequiredError(problem(426, 'upgrade_required')));
    expect(h.tracker.status().paused).toBe('upgradeRequired');
    expect(h.loc.running).toBe(false);
    expect(await h.rows()).toHaveLength(1);
    await h.tick(10 * 60_000);
    expect(h.sent).toHaveLength(1);
  });

  it('401 refresh ไม่ผ่าน (S5) → หยุด + แจ้ง controller', async () => {
    const h = await failWith(new SessionExpiredError(problem(401, 'invalid_grant')));
    expect(h.tracker.status().paused).toBe('sessionExpired');
    expect(h.expired).toHaveLength(1);
    expect(h.loc.running).toBe(false);
  });

  it('403 บริษัทปิดแอปคนขับ (add-on) → หยุดเก็บตำแหน่ง', async () => {
    const h = await failWith(new ApiProblemError(problem(403, 'driver_app_not_enabled')));
    expect(h.tracker.status().paused).toBe('featureOff');
    expect(h.loc.running).toBe(false);
    await h.emit(far(300));
    expect(await h.rows()).toHaveLength(1);
  });

  it('403 อื่น → หยุดส่งชั่วคราว (ยังเก็บ) แล้วลองใหม่ตาม backoff', async () => {
    const h = await failWith(new ApiProblemError(problem(403, 'permission_denied')));
    expect(h.tracker.status().paused).toBe('blocked');
    expect(h.loc.running).toBe(true);
    h.srv.reply = async (b) => applied(b);
    await h.tick(5_000);
    expect(h.tracker.status().paused).toBeNull();
    expect(await h.rows()).toEqual([]);
  });

  it('422 ทั้งชุด (ไม่ควรเกิด) → แบ่งหาจุดเสียแล้วทิ้งเฉพาะจุดนั้น', async () => {
    const h = await setup({ online: false });
    await h.tracker.setTrip(TRIP);
    for (let i = 0; i < 3; i++) await h.emit(near(i * 15, i));
    const bad = new Date(T0 + 15_000).toISOString();
    h.srv.reply = async (b) => {
      if (b.positions.some((p) => p.occurredAt === bad))
        throw new ApiProblemError(problem(422, 'validation_failed'));
      return applied(b);
    };
    h.network.set(true);
    await settle();
    expect(await h.rows()).toEqual([]);
    const ok = h.sent.filter((b) => !b.positions.some((p) => p.occurredAt === bad));
    expect(ok.flatMap((b) => b.positions)).toHaveLength(2);
  });
});

describe('review 5 ธ.ค.: server ปิดเที่ยว · นาฬิกา · service ตาย · คิว', () => {
  it('MAJOR อยู่เบื้องหลังแล้ว server ปิด/ยกเลิก/ย้ายคนขับ (207 rejected trip_not_in_progress) → หยุดเก็บทันที · /today ใหม่กว่ายัง IN_PROGRESS → เก็บต่อ', async () => {
    const h = await setup();
    await h.tracker.setTrip({ ...TRIP, serverInProgress: true, asOf: T0 });
    await h.tracker.setForeground(false);
    h.srv.reply = async (b) => ({
      results: b.positions.map((_, index) => ({
        index,
        status: 'rejected' as const,
        error: { code: 'trip_not_in_progress', status: 409, title: 'x' },
      })),
      applied: 0,
      duplicate: 0,
      rejected: b.positions.length,
    });
    for (let i = 0; i <= 8; i++) await h.emit(near(i * 15, i % 3)); // ครบ 2 นาที → ส่ง
    expect(h.sent).toHaveLength(1);
    expect(h.loc.running).toBe(false);
    expect(h.tracker.status().tracking).toBe(false);
    expect(await h.rows()).toEqual([]); // rejected = ไม่วนส่ง
    // /today ชุดเดิม (cache) ไม่ปลด
    await h.tracker.setForeground(true);
    await h.tracker.setTrip({ ...TRIP, serverInProgress: true, asOf: T0 });
    expect(h.loc.running).toBe(false);
    // ข้อมูลใหม่กว่าตอนถูกปฏิเสธ แต่ server ไม่ได้บอก IN_PROGRESS (แค่ "เริ่มงาน" ในเครื่อง) → ยังไม่เก็บ
    await h.tracker.setTrip({ ...TRIP, serverInProgress: false, asOf: h.clock.now() + 1 });
    expect(h.loc.running).toBe(false);
    await h.tracker.setTrip({ ...TRIP, serverInProgress: true, asOf: h.clock.now() + 1 });
    expect(h.loc.running).toBe(true);
  });

  it('not_found (ย้ายคนขับ) ก็หยุดเหมือนกัน · ของเที่ยวอื่นไม่กระทบเที่ยวปัจจุบัน', async () => {
    const h = await setup({ online: false });
    await h.db.runAsync(
      `INSERT INTO positions (trip_id, occurred_ms, body, state, driver_id, created_ms)
       VALUES ('trp_old', ?, '{"tripId":"trp_old"}', 'pending', 'd1', ?)`,
      [T0, T0],
    );
    await h.tracker.setTrip(TRIP);
    await h.emit(far(0));
    h.srv.reply = async (b) => ({
      results: b.positions.map((p, index) => ({
        index,
        status: p.tripId === 'trp_old' ? ('rejected' as const) : ('applied' as const),
        error: p.tripId === 'trp_old' ? { code: 'not_found', status: 404, title: 'x' } : null,
      })),
      applied: 1,
      duplicate: 0,
      rejected: 1,
    });
    h.network.set(true);
    await settle();
    expect(h.loc.running).toBe(true);
    h.srv.reply = async (b) => ({
      results: b.positions.map((_, index) => ({
        index,
        status: 'rejected' as const,
        error: { code: 'not_found', status: 404, title: 'x' },
      })),
      applied: 0,
      duplicate: 0,
      rejected: b.positions.length,
    });
    await h.emit(far(130, 2));
    await h.tracker.flush({ all: true });
    expect(h.loc.running).toBe(false);
  });

  it('in_future (นาฬิกาเครื่องเร็ว) → ลบ ไม่วนส่ง + แจ้ง log', async () => {
    const h = await setup({ online: false });
    await h.tracker.setTrip(TRIP);
    await h.emit(far(0));
    h.srv.reply = async () => ({
      results: [
        {
          index: 0,
          status: 'rejected',
          error: {
            code: 'validation_failed',
            status: 422,
            title: 'x',
            errors: [{ field: 'positions.0.occurredAt', code: 'in_future', message: 'x' }],
          } as never,
        },
      ],
      applied: 0,
      duplicate: 0,
      rejected: 1,
    });
    h.network.set(true);
    await settle();
    expect(await h.rows()).toEqual([]);
    expect(h.errors.some((e) => String(e).includes('in_future'))).toBe(true);
    await h.tick(10 * 60_000);
    expect(h.sent).toHaveLength(1);
    expect(h.loc.running).toBe(true);
  });

  it('ปรับ occurredAt ด้วย offset นาฬิกาที่ outbox วัดจาก serverTime (เวลาเครื่อง − เวลา server)', async () => {
    const h = await setup({ online: false });
    await setMeta(h.db, 'clockOffsetMs', String(10 * 60_000)); // เครื่องเร็ว 10 นาที
    await h.tracker.setTrip(TRIP);
    await h.emit(far(0));
    const body = JSON.parse((await h.rows())[0]!.body);
    expect(body.occurredAt).toBe(new Date(T0 - 10 * 60_000).toISOString());
  });

  it('start สำเร็จแต่ service ไม่ขึ้น → ไม่นับว่ากำลังขอ · กลับมาหน้าจอลองใหม่', async () => {
    const h = await setup();
    h.loc.silentFail = true;
    await h.tracker.setTrip(TRIP);
    expect(h.tracker.status().tracking).toBe(false);
    h.loc.silentFail = false;
    await h.tracker.setForeground(true);
    expect(h.loc.running).toBe(true);
    expect(h.tracker.status().tracking).toBe(true);
  });

  it('service ถูกฆ่าเงียบ ๆ (ไม่มี fix ≥ 5 นาที) → กลับมาหน้าจอเริ่มใหม่', async () => {
    const h = await setup();
    await h.tracker.setTrip(TRIP);
    h.loc.kill();
    await h.tracker.setForeground(false);
    h.clock.advance(STALE_FIX_MS);
    await h.tracker.setForeground(true);
    expect(h.loc.running).toBe(true);
    expect(h.loc.starts).toHaveLength(2);
  });

  it('flush once (ก่อนออกจากระบบ) = ชุดเดียว ≤ 100', async () => {
    const h = await setup({ online: false });
    await h.tracker.setTrip(TRIP);
    for (let i = 0; i < 150; i++) await h.emit(near(i * 15, i % 3));
    h.network.set(false);
    await h.tracker.stop(); // ไม่ให้ network subscribe ส่งเอง
    const t2 = h.make();
    await t2.start(); // ออฟไลน์ → ยังไม่ส่ง
    await settle();
    expect(h.sent).toEqual([]);
    h.network.isOnline = async () => true;
    await t2.flush({ all: true, once: true });
    expect(h.sent.map((b) => b.positions.length)).toEqual([BATCH_MAX]);
    expect(await h.rows()).toHaveLength(50);
  });

  it('คิวเกิน 7 วัน / เกิน 10,000 จุด → ลบจุดเก่าสุด (ตอนส่ง)', async () => {
    const h = await setup({ online: false });
    await h.db.runAsync(
      `INSERT INTO positions (trip_id, occurred_ms, body, state, driver_id, created_ms)
       VALUES ('trp_a', ?, '{}', 'pending', 'd1', ?)`,
      [T0 - QUEUE_MAX_AGE_MS - 1, T0],
    );
    await h.db.execAsync(`
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${QUEUE_MAX_ROWS + 5})
      INSERT INTO positions (trip_id, occurred_ms, body, state, driver_id, created_ms)
      SELECT 'trp_b', ${T0} + i, '{}', 'pending', 'd1', ${T0} FROM n`);
    h.network.isOnline = async () => false;
    await h.tracker.flush({ all: true });
    const left = await h.db.getFirstAsync<{ n: number; mn: number }>(
      `SELECT COUNT(*) AS n, MIN(occurred_ms) AS mn FROM positions`,
      [],
    );
    expect(left!.n).toBe(QUEUE_MAX_ROWS);
    expect(left!.mn).toBe(T0 + 6); // ลบจุดเกิน 7 วัน 1 + เก่าสุด 5
  });
});
