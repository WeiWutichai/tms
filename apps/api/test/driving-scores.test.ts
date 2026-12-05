import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SYSTEM_ROLES, type RoleCode } from '@tms/domain';
import { encodeId } from '../src/common/ids';
import { DrivingScoresService } from '../src/modules/driving-scores/driving-scores.service';
import { EntitlementService } from '../src/modules/entitlements/entitlement.service';
import { createTenantWithDefaults } from '../src/modules/tenants/bootstrap';
import { api, bootApp, platform, tokenFor, truncateAll } from './helpers';

/**
 * P2-FLEET-DSCORE คะแนนการขับ — spec/06 §13 FLT-M (FLT-240–245) · ต้นแบบ TMS v4 `dscore`
 * เกณฑ์: คำนวณจากจุด GPS จริง (vehicle_position แอปคนขับ) · ขับเร็วเกิน/ขับต่อเนื่องเกิน · สูตร FLT-242 · อันดับ ≥ 300 กม. ·
 * PROVISIONAL → FINAL วันที่ 3 (ไม่ทับ) · ค่าตั้งเปลี่ยนเกณฑ์ · เบรกแรง/จอดติดเครื่อง = null (ไม่แต่งตัวเลข) ·
 * ฟีเจอร์ fleetx · สิทธิ์ driving-scores:read · isolation อยู่ใน isolation.test.ts
 */
describe('คะแนนการขับ (P2-FLEET-DSCORE)', () => {
  let app: NestExpressApplication;
  let svc: DrivingScoresService;
  const db = platform();
  let tenantId: string;
  let seq = 0;
  const tokens: Partial<Record<RoleCode, string>> = {};
  let drvA: string;
  let drvB: string;
  let drvC: string;
  let drvD: string;
  let tripNoDriver: string;

  const as = (role: RoleCode) => api(app, tokens[role]!);
  const KM_PER_DEG = 111.19;
  /** 10 พ.ย. 2569 08:00 น. ไทย */
  const NOV10 = Date.UTC(2026, 10, 10, 1, 0, 0);

  async function driver(name: string) {
    const n = ++seq;
    return (
      await db.driver.create({
        data: {
          tenantId,
          code: `DRV-S${n}`,
          name,
          phone: `08${String(50_000_000 + n).padStart(8, '0')}`,
          phoneNorm: `08${String(50_000_000 + n).padStart(8, '0')}`,
          employmentType: 'EMPLOYEE_SALARIED',
        },
      })
    ).id;
  }
  async function vehicle() {
    const n = ++seq;
    const vt = await db.vehicleType.create({
      data: { tenantId, code: `DSV-${n}`, nameTh: `ประเภท ${n}`, vehicleClass: '6W' },
    });
    return await db.vehicle.create({
      select: { id: true, plate: true, vehicleTypeId: true },
      data: {
        tenantId,
        plate: `71-${1000 + n}`,
        plateProvince: 'TH-10',
        plateKey: `71${1000 + n}|TH-10`,
        plateNorm: `71${1000 + n}`,
        vehicleTypeId: vt.id,
        ownership: 'OWN',
      },
    });
  }
  /** เที่ยว IN_PROGRESS/COMPLETED ของคนขับ + จุด GPS ทุก 60 วินาที ตามช่วงความเร็ว (กม./ชม., นาที, ความเร็วของเครื่อง) */
  async function tripWithTrack(
    driverId: string | null,
    start: number,
    legs: { kmh: number; minutes: number; device?: number }[],
  ) {
    const v = await vehicle();
    const vehicleId = v.id;
    const t = await db.trip.create({
      data: {
        tenantId,
        vehiclePlateSnapshot: v.plate,
        vehicleTypeId: v.vehicleTypeId,
        driverNameSnapshot: 'คนขับ',
        tripNo: `TRP-DS-${++seq}`,
        tripDate: new Date(new Date(start + 7 * 3600_000).toISOString().slice(0, 10)),
        status: 'COMPLETED',
        driverId,
        vehicleId,
        dispatchedAt: new Date(start - 60_000),
        completedAt: new Date(start + 24 * 3600_000),
      },
    });
    const rows: {
      tenantId: string;
      vehicleId: string;
      tripId: string;
      source: string;
      lat: string;
      lng: string;
      speedKmh: string;
      accuracyM: number;
      occurredAt: Date;
    }[] = [];
    let at = start;
    let lat = 13;
    for (const leg of legs) {
      for (let i = 0; i < leg.minutes; i++) {
        rows.push({
          tenantId,
          vehicleId,
          tripId: t.id,
          source: 'driver_app',
          lat: lat.toFixed(6),
          lng: '100.500000',
          speedKmh: String(leg.device ?? leg.kmh),
          accuracyM: 10,
          occurredAt: new Date(at),
        });
        at += 60_000;
        lat += leg.kmh / 60 / KM_PER_DEG;
      }
    }
    rows.push({ ...rows[rows.length - 1]!, lat: lat.toFixed(6), occurredAt: new Date(at) });
    await db.vehiclePosition.createMany({ data: rows });
    return t.id;
  }

  beforeAll(async () => {
    await truncateAll();
    app = await bootApp();
    svc = app.get(DrivingScoresService);
    tenantId = (await createTenantWithDefaults(db, { name: 'บริษัท คะแนนการขับ' })).id;
    await db.tenantEntitlementOverride.create({
      data: { tenantId, featureKey: 'fleetx', mode: 'grant', reason: 'test add-on' },
    });
    app.get(EntitlementService).invalidate();
    for (const r of ['owner', 'manager', 'dispatcher', 'viewer'] as const)
      tokens[r] = await tokenFor(tenantId, SYSTEM_ROLES[r].permissions.join(' '));

    drvA = await driver('สมชาย ขับดี');
    drvB = await driver('สมศักดิ์ ระยะสั้น');
    drvC = await driver('สมหมาย เร็วจัด');
    drvD = await driver('สมปอง สำรอง');
    // เที่ยวที่ไม่มีคนขับหลัก (FLT-241): 120 กม. เร็วเกิน 1 ช่วง → กลุ่ม "ไม่ทราบคนขับ" ไม่นับเข้าคะแนนใคร
    tripNoDriver = await tripWithTrack(null, NOV10 + 4 * 86_400_000, [
      { kmh: 60, minutes: 60 },
      { kmh: 60, minutes: 3, device: 95 },
      { kmh: 60, minutes: 57 },
    ]);
    // A: 4 ชม. 20 นาที (เร็วเกิน 2 ช่วง ช่วงละ 3 นาที) → พัก 15 นาที → ขับต่อ 2 ชม. 30 นาที ≈ 410 กม.
    await tripWithTrack(drvA, NOV10, [
      { kmh: 60, minutes: 60 },
      { kmh: 60, minutes: 3, device: 95 },
      { kmh: 60, minutes: 60 },
      { kmh: 60, minutes: 3, device: 92 },
      { kmh: 60, minutes: 134 },
      { kmh: 0, minutes: 15 },
      { kmh: 60, minutes: 150 },
    ]);
    // B: 50 กม./ชม. 4 ชม. = 200 กม. ไม่ผิดเกณฑ์ → มีคะแนนแต่ไม่อยู่ในอันดับ (เกณฑ์ตรวจรับ)
    await tripWithTrack(drvB, NOV10 + 86_400_000, [{ kmh: 50, minutes: 240 }]);
    // C: 2 เที่ยว ๆ ละ 160 กม. เร็วเกิน 4 ช่วง → 320 กม. คะแนนต่ำกว่า A
    for (const d of [2, 3])
      await tripWithTrack(drvC, NOV10 + d * 86_400_000, [
        { kmh: 80, minutes: 30 },
        { kmh: 80, minutes: 5, device: 110 },
        { kmh: 80, minutes: 30 },
        { kmh: 80, minutes: 5, device: 95 },
        { kmh: 80, minutes: 50 },
      ]);
  });
  afterAll(async () => {
    await app.close();
    await db.$disconnect();
  });

  it('ฟีเจอร์ fleetx: แพ็กเกจที่ไม่มี → 403 feature_not_in_plan', async () => {
    const other = (await createTenantWithDefaults(db, { name: 'บริษัท ไม่มี fleet เต็ม' })).id;
    const tok = await tokenFor(other, SYSTEM_ROLES.owner.permissions.join(' '));
    const r = await api(app, tok).get('/v1/driving-scores');
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('feature_not_in_plan');
  });

  it('สิทธิ์: owner/manager อ่านได้ · dispatcher/viewer 403 (ข้อมูลส่วนบุคคล FLT-245)', async () => {
    await as('manager').get('/v1/driving-scores').expect(200);
    await as('dispatcher').get('/v1/driving-scores').expect(403);
    await as('viewer').get('/v1/driving-scores').expect(403);
  });

  it('ยังไม่คำนวณ = รายการว่าง สถานะ null · เดือนผิดรูปแบบ 422', async () => {
    const r = (await as('owner').get('/v1/driving-scores?month=2026-11').expect(200)).body;
    expect(r).toMatchObject({ month: '2026-11', status: null, data: [], minRankKm: 300 });
    const bad = await as('owner').get('/v1/driving-scores?month=2026-13');
    expect(bad.status).toBe(422);
  });

  it('job กลางเดือน: คำนวณจากจุด GPS จริง → ขับเร็ว/ขับต่อเนื่อง/คะแนน/อันดับ (PROVISIONAL)', async () => {
    const now = new Date(Date.UTC(2026, 10, 20, 0, 0)); // 20 พ.ย. 07:00 น. ไทย
    const run = await svc.runForTenant(tenantId, now);
    expect(run.months[0]).toMatchObject({ month: '2026-11', final: false, drivers: 3 });
    const r = (await as('owner').get('/v1/driving-scores?month=2026-11').expect(200)).body;
    expect(r.status).toBe('PROVISIONAL');
    expect(r.data.map((x: { driver: { name: string } }) => x.driver.name)).toEqual([
      'สมหมาย เร็วจัด',
      'สมชาย ขับดี',
      'สมศักดิ์ ระยะสั้น',
    ]);
    const [c, a, b] = r.data;
    expect(Number(a.km)).toBeGreaterThan(405);
    expect(Number(a.km)).toBeLessThan(415);
    expect(a).toMatchObject({
      speedingEvents: 2,
      continuousEvents: 1,
      trips: 1,
      status: 'PROVISIONAL',
      source: 'driver_app',
      rank: 2,
      tier: 'good',
      harshBrakeEvents: null,
      harshAccelEvents: null,
      idlingMinutes: null,
      driver: { id: encodeId('driver', drvA) },
    });
    // 100 − 5 × (2 × 100 / ~410) − 10 × 1 ≈ 87.6 → 88
    expect(a.score).toBe(88);
    expect(a.penalties.continuous).toBe(10);
    expect(a.penalties.speeding).toBeCloseTo(2.4, 1);
    expect(c).toMatchObject({ speedingEvents: 4, continuousEvents: 0, trips: 2, rank: 1 });
    expect(c.score).toBe(94);
    expect(b).toMatchObject({ speedingEvents: 0, continuousEvents: 0, score: 100, rank: null });
    expect(Number(b.km)).toBeCloseTo(200, 0);
    expect(b.drivingHours).toBe(4);
    expect(b.avgHoursPerDay).toBe(4);
    expect(r.counts).toEqual({ all: 3, good: 3, normal: 0, poor: 0 });
    expect(r.summary).toMatchObject({
      drivers: 3,
      avgScore: 94,
      speedingEvents: 6,
      continuousEvents: 1,
      idlingHours: null,
    });
    // กรองคนขับ (แท็บคะแนนใน drawer คนขับ)
    const one = (
      await as('owner')
        .get(`/v1/driving-scores?month=2026-11&driver=${encodeId('driver', drvB)}`)
        .expect(200)
    ).body;
    expect(one.data).toHaveLength(1);
    expect(one.data[0].rank).toBeNull();
    expect(one.counts.all).toBe(3);
  });

  it('FLT-241 ไม่ทราบคนขับ: เที่ยวที่ไม่มีคนขับหลักแยกเป็นกลุ่ม ไม่มีคะแนน/อันดับ ไม่รวมในสรุป · มีคนขับภายหลัง = ย้ายไปคนนั้น', async () => {
    let r = (await as('owner').get('/v1/driving-scores?month=2026-11').expect(200)).body;
    expect(r.data).toHaveLength(3);
    expect(r.unknownDriver).toMatchObject({
      status: 'PROVISIONAL',
      trips: 1,
      speedingEvents: 1,
      continuousEvents: 0,
      drivingHours: 2,
    });
    expect(Number(r.unknownDriver.km)).toBeCloseTo(120, 0);
    expect(r.summary.drivers).toBe(3);
    expect(r.summary.speedingEvents).toBe(6);
    const row = await db.drivingScoreMonthly.findFirst({ where: { tenantId, driverId: null } });
    expect(row?.score).toBeNull();
    // ฐานข้อมูล: แถวไม่ทราบคนขับห้ามมีคะแนน · 1 แถวต่อเดือน
    await expect(
      db.drivingScoreMonthly.update({ where: { id: row!.id }, data: { score: 50 } }),
    ).rejects.toThrow(/unknown_no_score/);
    await expect(
      db.drivingScoreMonthly.create({
        data: { ...row!, id: undefined, params: {} },
      }),
    ).rejects.toThrow(/Unique constraint failed/);
    // กรองคนขับ → ไม่มีกลุ่มนี้
    const one = (
      await as('owner')
        .get(`/v1/driving-scores?month=2026-11&driver=${encodeId('driver', drvA)}`)
        .expect(200)
    ).body;
    expect(one.unknownDriver).toBeNull();
    // GET :id ของแถวไม่ทราบคนขับ = 404 (ไม่ใช่คะแนนของใคร)
    await as('owner')
      .get(`/v1/driving-scores/${encodeId('drivingScore', row!.id)}`)
      .expect(404);

    // ระบุคนขับหลักภายหลัง → รอบถัดไปนับให้คนนั้น · กลุ่มไม่ทราบคนขับเป็นศูนย์ (ซ่อน)
    await db.trip.update({ where: { id: tripNoDriver }, data: { driverId: drvD } });
    await svc.runForTenant(tenantId, new Date(Date.UTC(2026, 10, 20, 1, 0)));
    r = (await as('owner').get('/v1/driving-scores?month=2026-11').expect(200)).body;
    expect(r.unknownDriver).toBeNull();
    const d = r.data.find(
      (x: { driver: { id: string } }) => x.driver.id === encodeId('driver', drvD),
    );
    expect(d).toMatchObject({ speedingEvents: 1, trips: 1 });
    expect(d.score).not.toBeNull();
    // ถอดคนขับออกอีกครั้ง → กลับเป็นไม่ทราบคนขับ · แถวของ D เป็นศูนย์ (ซ่อน)
    await db.trip.update({ where: { id: tripNoDriver }, data: { driverId: null } });
    await svc.runForTenant(tenantId, new Date(Date.UTC(2026, 10, 20, 2, 0)));
    r = (await as('owner').get('/v1/driving-scores?month=2026-11').expect(200)).body;
    expect(r.data).toHaveLength(3);
    expect(r.unknownDriver).toMatchObject({ trips: 1, speedingEvents: 1 });
  });

  it('เดือนที่มีแค่กลุ่มไม่ทราบคนขับ → สถานะ/เวลาคำนวณของเดือนมาจากแถวนั้น (review)', async () => {
    const at = new Date('2026-08-05T00:00:00Z');
    await db.drivingScoreMonthly.create({
      data: {
        tenantId,
        driverId: null,
        month: new Date('2026-08-01'),
        status: 'FINAL',
        km: '80.00',
        drivingMinutes: 90,
        drivingDays: 1,
        dailyExceeded: 0,
        speedingEvents: 0,
        continuousEvents: 0,
        trips: 1,
        points: 90,
        score: null,
        params: {},
        computedAt: at,
        finalizedAt: at,
      },
    });
    const r = (await as('owner').get('/v1/driving-scores?month=2026-08').expect(200)).body;
    expect(r.data).toEqual([]);
    expect(r.status).toBe('FINAL');
    expect(r.computedAt).toBe(at.toISOString());
    expect(r.unknownDriver).toMatchObject({ status: 'FINAL', trips: 1 });
  });

  it('ค่าตั้ง drivingScore.* เปลี่ยนเกณฑ์ในรอบคำนวณถัดไป (เดือนที่ยังไม่ปิด)', async () => {
    await as('owner')
      .patch('/v1/settings')
      .send({ values: { 'drivingScore.speedLimitKmh': 100, 'drivingScore.minRankKm': 150 } })
      .expect(200);
    await svc.runForTenant(tenantId, new Date(Date.UTC(2026, 10, 21, 0, 0)));
    const r = (await as('owner').get('/v1/driving-scores?month=2026-11').expect(200)).body;
    const c = r.data.find((x: { driver: { name: string } }) => x.driver.name === 'สมหมาย เร็วจัด');
    expect(c.speedingEvents).toBe(2); // เกิน 100 เฉพาะช่วง 110 (95 ไม่เกิน)
    expect(c.params.speedLimitKmh).toBe(100);
    const b = r.data.find(
      (x: { driver: { name: string } }) => x.driver.name === 'สมศักดิ์ ระยะสั้น',
    );
    expect(b.rank).not.toBeNull();
    await as('owner')
      .patch('/v1/settings')
      .send({ values: { 'drivingScore.speedLimitKmh': 80, 'drivingScore.minRankKm': 300 } })
      .expect(200);
  });

  it('วันที่ 3 ของเดือนถัดไป → FINAL · จุดที่มาช้าหลังปิดไม่เปลี่ยนคะแนน · ฐานข้อมูลห้ามแก้แถว FINAL', async () => {
    // วันที่ 2 ธ.ค. ยังไม่ปิด
    await svc.runForTenant(tenantId, new Date(Date.UTC(2026, 11, 1, 20, 0)));
    let r = (await as('owner').get('/v1/driving-scores?month=2026-11').expect(200)).body;
    expect(r.status).toBe('PROVISIONAL');
    // 3 ธ.ค. 03:00 น. ไทย แต่คนขับ B ล้ม → ไม่ปิดเดือน (ทุกแถวยัง PROVISIONAL) · รอบถัดไปคำนวณใหม่แล้วจึงปิด (review)
    const spy = vi.spyOn(svc, 'computeDriver').mockImplementation(async function (
      this: DrivingScoresService,
      tx,
      o,
    ) {
      if (o.driverId === drvB) throw new Error('จำลองล้ม');
      return DrivingScoresService.prototype.computeDriver.call(svc, tx, o);
    });
    const failedRun = await svc.runForTenant(tenantId, new Date(Date.UTC(2026, 11, 2, 20, 0)));
    spy.mockRestore();
    expect(failedRun.months.find((m) => m.month === '2026-11')).toMatchObject({
      final: true,
      failed: 1,
      drivers: 2,
    });
    r = (await as('owner').get('/v1/driving-scores?month=2026-11').expect(200)).body;
    expect(r.status).toBe('PROVISIONAL');
    expect(r.data.every((x: { status: string }) => x.status === 'PROVISIONAL')).toBe(true);
    const out = await svc.runForTenant(tenantId, new Date(Date.UTC(2026, 11, 2, 21, 0)));
    expect(out.months.find((m) => m.month === '2026-11')).toMatchObject({ final: true });
    r = (await as('owner').get('/v1/driving-scores?month=2026-11').expect(200)).body;
    expect(r.status).toBe('FINAL');
    const before = r.data.map((x: { score: number }) => x.score);
    expect(r.data.every((x: { finalizedAt: string | null }) => !!x.finalizedAt)).toBe(true);
    expect(r.unknownDriver?.status).toBe('FINAL');
    // จุดใหม่ของ B ในเดือน พ.ย. (มาช้า) + รันอีกวัน → เดือนที่ปิดไม่ถูกคำนวณทับ
    await tripWithTrack(drvB, NOV10 + 5 * 86_400_000, [{ kmh: 120, minutes: 30 }]);
    await svc.runForTenant(tenantId, new Date(Date.UTC(2026, 11, 4, 20, 0)));
    r = (await as('owner').get('/v1/driving-scores?month=2026-11').expect(200)).body;
    expect(r.data.map((x: { score: number }) => x.score)).toEqual(before);
    await expect(
      db.drivingScoreMonthly.updateMany({
        where: { tenantId, status: 'FINAL' },
        data: { score: 1 },
      }),
    ).rejects.toThrow(/final/);
  });

  it('GET :id = แนวโน้ม 3 เดือน + คะแนนเดือนก่อน', async () => {
    await db.drivingScoreMonthly.create({
      data: {
        tenantId,
        driverId: drvC,
        month: new Date('2026-10-01'),
        status: 'FINAL',
        km: '900.00',
        drivingMinutes: 900,
        drivingDays: 10,
        dailyExceeded: 0,
        speedingEvents: 0,
        continuousEvents: 0,
        trips: 5,
        points: 900,
        score: 81,
        params: {},
        computedAt: new Date('2026-11-03T00:00:00Z'),
        finalizedAt: new Date('2026-11-03T00:00:00Z'),
      },
    });
    const list = (await as('owner').get('/v1/driving-scores?month=2026-11').expect(200)).body;
    const c = list.data.find(
      (x: { driver: { name: string } }) => x.driver.name === 'สมหมาย เร็วจัด',
    );
    expect(c.prevScore).toBe(81);
    const one = (await as('manager').get(`/v1/driving-scores/${c.id}`).expect(200)).body;
    expect(one.trend).toEqual([
      { month: '2026-09', score: null },
      { month: '2026-10', score: 81 },
      { month: '2026-11', score: c.score },
    ]);
    expect(one.rank).toBe(c.rank);
    await as('owner')
      .get(`/v1/driving-scores/dscr_${'0'.repeat(32)}`)
      .expect(404);
  });

  it('scheduleDue: ตั้งแต่ 02:00 น. ไทย 1 job/วัน เฉพาะ tenant ที่มี fleetx', async () => {
    // เวลาใกล้ปัจจุบัน (job.created_at เป็นเวลาจริงของฐาน — scheduleDue ใช้ clock หา job 3 วันล่าสุด)
    const day = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
    const bkk = (h: number, m: number) =>
      new Date(`${day}T${String(h).padStart(2, '0')}:${m}:00+07:00`);
    expect(await svc.scheduleDue(bkk(1, 30))).toBe(0); // 01:30 น. ไทย
    const at = new Date(Math.max(Date.now(), bkk(2, 30).getTime()));
    expect(await svc.scheduleDue(at)).toBe(1);
    expect(await svc.scheduleDue(at)).toBe(0);
    const jobs = await db.job.findMany({ where: { type: 'driving-score.daily' } });
    expect(jobs.map((j) => [j.tenantId, j.payload])).toEqual([[tenantId, { date: day }]]);
  });
  it('ย้อนเติม: ข้ามเดือนที่ต้นเดือนเก่ากว่าระยะเก็บจุด GPS · หลังรอบแรกไม่คำนวณเดือนที่ไม่มีข้อมูลซ้ำทุกวัน (review)', async () => {
    // รอบแรก (ยังไม่มี job สำเร็จ) 5 ก.พ. 2570: ม.ค. ยังไม่มีแถว → คำนวณ · ธ.ค. มีแถว PROVISIONAL ค้าง → คำนวณ + ปิด ·
    // พ.ย. ต้นเดือนเก่ากว่า 90 วัน = ข้าม (จุดดิบถูกลบแล้ว — ไม่ครบ)
    const first = await svc.runForTenant(tenantId, new Date(Date.UTC(2027, 1, 5, 0, 0)));
    expect(first.months.map((m) => m.month)).toEqual(['2027-02', '2027-01', '2026-12']);
    await db.job.create({
      data: { tenantId, type: 'driving-score.daily', status: 'SUCCEEDED', payload: {} },
    });
    // รอบถัดไป: ม.ค. ไม่มีข้อมูล (ไม่คำนวณซ้ำทุกวัน) · ธ.ค. ปิดแล้ว → คำนวณเฉพาะเดือนนี้
    const next = await svc.runForTenant(tenantId, new Date(Date.UTC(2027, 1, 6, 0, 0)));
    expect(next.months.map((m) => m.month)).toEqual(['2027-02']);
  });
});
