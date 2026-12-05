import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SYSTEM_ROLES, type RoleCode } from '@tms/domain';
import { signAccessToken } from '../src/auth/tokens';
import { tryDecodeId } from '../src/common/ids';
import { EntitlementService } from '../src/modules/entitlements/entitlement.service';
import { NotificationService } from '../src/modules/notifications/notification.service';
import { createTenantWithDefaults } from '../src/modules/tenants/bootstrap';
import { api, bootApp, platform, tokenFor, truncateAll, validTaxId } from './helpers';

/**
 * P2-FLEET-T03 ถังน้ำมันบริษัท — spec/06 FLT-J (FLT-180–185) · spec/10 FuelTank/TankMovement · ต้นแบบ TMS v4 `tank`
 * เกณฑ์: รับเข้า (ความจุ + 2%) + ต้นทุนเฉลี่ย · จ่ายออก → บันทึกน้ำมัน COMPANY_TANK (ไม่คีย์ซ้ำ) · ห้ามจ่ายเกินคงเหลือ ·
 * วัดยอด + ส่วนต่างผิดปกติ + ปรับยอดตามวัด (เหตุผล + audit) · ยกเลิก (ไม่ลบ) · ห้ามบันทึกย้อนก่อนการวัดล่าสุด ·
 * ฟีเจอร์ fleetx · สิทธิ์ · isolation อยู่ใน isolation.test.ts
 */
describe('ถังน้ำมันบริษัท (P2-FLEET-T03)', () => {
  let app: NestExpressApplication;
  const db = platform();
  let tenantId: string;
  let vt: string;
  let seq = 0;
  const tokens: Partial<Record<RoleCode, string>> = {};
  let tankId: string;
  let own: { id: string; plate: string };
  let sub: { id: string };

  async function member(role: RoleCode) {
    const r = await db.role.findFirstOrThrow({ where: { tenantId, code: role } });
    const u = await db.appUser.create({
      data: {
        tenantId,
        email: `tk${++seq}-${role}@tank.test`,
        name: `${role} ${seq}`,
        status: 'ACTIVE',
        locale: 'th',
      },
    });
    await db.userRole.create({ data: { tenantId, userId: u.id, roleId: r.id } });
    tokens[role] = await tokenFor(tenantId, SYSTEM_ROLES[role].permissions.join(' '), u.id);
  }
  const as = (role: RoleCode) => api(app, tokens[role]!);
  const vehicle = async (ownership: 'OWN' | 'SUBCONTRACT' = 'OWN') => {
    const carrierId =
      ownership === 'SUBCONTRACT'
        ? (
            await as('owner')
              .post('/v1/carriers')
              .send({
                legalName: `นายรถร่วม ถัง ${++seq}`,
                entityType: 'INDIVIDUAL',
                taxId: validTaxId(60 + seq),
              })
              .expect(201)
          ).body.id
        : undefined;
    return (
      await as('owner')
        .post('/v1/vehicles')
        .send({
          plate: `86-${String(++seq).padStart(4, '0')}`,
          plateProvince: 'TH-10',
          vehicleTypeId: vt,
          ownership,
          fuelType: 'DIESEL',
          tankCapacityL: 400,
          ...(carrierId ? { carrierId } : {}),
        })
        .expect(201)
    ).body as { id: string; plate: string };
  };
  const tank = async () => (await as('viewer').get(`/v1/fuel-tanks/${tankId}`).expect(200)).body;
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

  beforeAll(async () => {
    await truncateAll();
    app = await bootApp();
    tenantId = (await createTenantWithDefaults(db, { name: 'บริษัท ถังน้ำมัน' })).id;
    await db.tenantEntitlementOverride.create({
      data: { tenantId, featureKey: 'fleetx', mode: 'grant', reason: 'test add-on' },
    });
    app.get(EntitlementService).invalidate();
    for (const r of ['owner', 'dispatcher', 'accounting', 'viewer'] as const) await member(r);
    vt = (
      await as('owner')
        .post('/v1/vehicle-types')
        .send({ name: '6 ล้อ ถัง', vehicleClass: '6W', payloadKg: 6000, minLicenceClass: 'T2' })
        .expect(201)
    ).body.id;
    own = await vehicle('OWN');
    sub = await vehicle('SUBCONTRACT');
  });
  afterAll(async () => {
    await app.close();
    await db.$disconnect();
  });

  it('ฟีเจอร์แพ็กเกจ fleetx: Growth ไม่มี add-on → 403 feature_not_in_plan', async () => {
    const other = (await createTenantWithDefaults(db, { name: 'บริษัท ไม่มีถัง' })).id;
    const tok = await tokenFor(other, SYSTEM_ROLES.owner.permissions.join(' '));
    const r = await api(app, tok).get('/v1/fuel-tanks');
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('feature_not_in_plan');
  });

  it('ตั้งค่าถัง: owner/ผู้อนุมัติเท่านั้น · ยอดยกมาต้องมีราคา · ชื่อซ้ำ 422 · ค่าเผื่อเริ่ม 20 ลิตร / 0.5%', async () => {
    const body = {
      name: 'ถังน้ำมันบริษัท',
      capacityL: '20000',
      fuelType: 'DIESEL',
      openingLiters: '4600',
      openingPricePerLiter: '31.00',
    };
    await as('dispatcher').post('/v1/fuel-tanks').send(body).expect(403);
    const noPrice = await as('owner')
      .post('/v1/fuel-tanks')
      .send({ ...body, openingPricePerLiter: undefined });
    expect(noPrice.status).toBe(422);
    expect(noPrice.body.errors[0]).toMatchObject({
      field: 'openingPricePerLiter',
      code: 'required',
    });
    const r = await as('owner').post('/v1/fuel-tanks').send(body).expect(201);
    tankId = r.body.id;
    expect(r.body).toMatchObject({
      name: 'ถังน้ำมันบริษัท',
      capacityL: '20000.00',
      bookLiters: '4600.00',
      avgCostPerLiter: '31.0000',
      toleranceL: '20.00',
      tolerancePct: '0.50',
      counts: { all: 1, in: 1, out: 0, meas: 0, flag: 0 },
    });
    const dup = await as('owner')
      .post('/v1/fuel-tanks')
      .send({ name: 'ถังน้ำมันบริษัท', capacityL: '100' });
    expect(dup.status).toBe(422);
    expect(dup.body.errors[0]).toMatchObject({ field: 'name', code: 'duplicate' });
    const list = (await as('viewer').get('/v1/fuel-tanks').expect(200)).body.data;
    expect(list.map((t: { id: string }) => t.id)).toEqual([tankId]);
  });

  it('รับเข้าถัง: ต้นทุนเฉลี่ย moving average (FLT-180) · เกินความจุ + 2% = 422 · viewer 403', async () => {
    const body = {
      liters: '8000',
      pricePerLiter: '31.42',
      vendorName: 'PTT สาขาบางนา',
      docNo: 'IV-001',
    };
    await as('viewer').post(`/v1/fuel-tanks/${tankId}/receipts`).send(body).expect(403);
    const r = await as('dispatcher')
      .post(`/v1/fuel-tanks/${tankId}/receipts`)
      .send(body)
      .expect(201);
    expect(r.body).toMatchObject({
      type: 'RECEIVE',
      movementNo: 'TK-0002',
      liters: '8000.00',
      pricePerLiter: '31.4200',
      amount: '251360.00',
      vendorName: 'PTT สาขาบางนา',
      docNo: 'IV-001',
      actions: ['void'],
    });
    // (4,600 × 31 + 8,000 × 31.42) / 12,600 = 31.26666… → 31.2667
    expect(await tank()).toMatchObject({
      bookLiters: '12600.00',
      avgCostPerLiter: '31.2667',
      receivedThisMonthL: '8000.00',
    });
    // ความจุ 20,000 + 2% = 20,400 − 12,600 = รับได้อีก 7,800
    const over = await as('dispatcher')
      .post(`/v1/fuel-tanks/${tankId}/receipts`)
      .send({ ...body, liters: '7800.01' });
    expect(over.status).toBe(422);
    expect(over.body.errors[0]).toMatchObject({ field: 'liters', code: 'tank_over_capacity' });
    const missing = await as('dispatcher')
      .post(`/v1/fuel-tanks/${tankId}/receipts`)
      .send({ liters: '10', pricePerLiter: '31' });
    expect(missing.status).toBe(422);
  });

  it('จ่ายออก → บันทึกน้ำมันของรถ COMPANY_TANK ต้นทุนเฉลี่ย (ไม่คีย์ซ้ำ) · ห้ามเกินคงเหลือ · รถร่วม 422 · มิเตอร์', async () => {
    const r = await as('dispatcher')
      .post(`/v1/fuel-tanks/${tankId}/dispenses`)
      .send({
        vehicleId: own.id,
        liters: '180',
        odometerKm: 1000,
        meterBefore: '1000',
        meterAfter: '1180',
      })
      .expect(201);
    // 180 × 31.2667 = 5,628.006 → 5,628.01
    expect(r.body).toMatchObject({
      type: 'DISPENSE',
      liters: '180.00',
      pricePerLiter: '31.2667',
      amount: '5628.01',
      vehicle: { id: own.id },
      odometerKm: 1000,
      meterGap: false,
      fuelLog: { status: 'PENDING' },
    });
    const log = (await as('viewer').get(`/v1/fuel-logs/${r.body.fuelLog.id}`).expect(200)).body;
    expect(log).toMatchObject({
      source: 'COMPANY_TANK',
      entryType: 'FUEL',
      status: 'PENDING',
      liters: '180.00',
      pricePerLiter: '31.27',
      amount: '5628.01',
      fuelType: 'DIESEL',
      odometerKm: 1000,
      isFullTank: true,
      station: 'ถังน้ำมันบริษัท',
      vehicle: { id: own.id },
    });
    const logs = (await as('viewer').get('/v1/fuel-logs?source=COMPANY_TANK').expect(200)).body
      .data;
    expect(logs).toHaveLength(1);
    expect((await tank()).bookLiters).toBe('12420.00');

    // มิเตอร์ไม่ต่อเนื่อง (ก่อนหน้า 1,180 → ครั้งนี้เริ่ม 1,300) = เตือน ไม่บล็อก (FLT-185)
    const gap = await as('dispatcher')
      .post(`/v1/fuel-tanks/${tankId}/dispenses`)
      .send({
        vehicleId: own.id,
        liters: '20',
        odometerKm: 1100,
        meterBefore: '1300',
        meterAfter: '1320',
      })
      .expect(201);
    expect(gap.body.meterGap).toBe(true);
    const mismatch = await as('dispatcher').post(`/v1/fuel-tanks/${tankId}/dispenses`).send({
      vehicleId: own.id,
      liters: '20',
      odometerKm: 1200,
      meterBefore: '1320',
      meterAfter: '1345',
    });
    expect(mismatch.status).toBe(422);
    expect(mismatch.body.errors[0]).toMatchObject({ code: 'tank_meter_mismatch' });
    const subR = await as('dispatcher')
      .post(`/v1/fuel-tanks/${tankId}/dispenses`)
      .send({ vehicleId: sub.id, liters: '20', odometerKm: 1 });
    expect(subR.status).toBe(422);
    expect(subR.body.errors[0]).toMatchObject({ field: 'vehicleId', code: 'vehicle_not_own' });
    const tooMuch = await as('dispatcher')
      .post(`/v1/fuel-tanks/${tankId}/dispenses`)
      .send({ vehicleId: own.id, liters: '12400.01', odometerKm: 1300 });
    expect(tooMuch.status).toBe(422);
    expect(tooMuch.body.errors.map((e: { code: string }) => e.code)).toContain('tank_insufficient');
    expect((await tank()).bookLiters).toBe('12400.00');
  });

  it('วัดยอด: ส่วนต่าง = วัดได้ − ระบบ · เกินเกณฑ์ = ผิดปกติ + badge · ปรับยอดตามวัด (เหตุผล + audit) · ห้ามบันทึกย้อนก่อนการวัด', async () => {
    // จ่ายไปแล้ว 200 ลิตร → 0.5% = 1 ลิตร < 20 → เกณฑ์ 20 · วัด 12,350 จากระบบ 12,400 = −50
    const d = await as('dispatcher')
      .post(`/v1/fuel-tanks/${tankId}/dips`)
      .send({ measuredLiters: '12350', note: 'วัดเช้า' })
      .expect(201);
    expect(d.body).toMatchObject({
      type: 'DIP',
      bookLiters: '12400.00',
      measuredLiters: '12350.00',
      varianceLiters: '-50.00',
      thresholdLiters: '20.00',
      flagged: true,
      reconciled: false,
      actions: ['reconcile', 'void'],
    });
    expect(await tank()).toMatchObject({
      bookLiters: '12400.00',
      flaggedOpen: 1,
      counts: { meas: 1, flag: 1 },
      lastDip: { measuredLiters: '12350.00', varianceLiters: '-50.00', flagged: true },
    });
    const badges = (await as('owner').get('/v1/me/badges').expect(200)).body.data;
    expect(badges.find((b: { key: string }) => b.key === 'tank')).toEqual({
      key: 'tank',
      count: 1,
    });
    const flagged = (
      await as('viewer').get(`/v1/fuel-tanks/${tankId}/movements?flagged=true`).expect(200)
    ).body.data;
    expect(flagged.map((m: { id: string }) => m.id)).toEqual([d.body.id]);

    // FLT-182 แจ้งผู้ปรับยอดตามวัดได้ (`fuel-logs:approve`) ทันที — ไม่แจ้งผู้บันทึก/ผู้ดูอย่างเดียว · ไม่มีมูลค่าเงิน
    const notes = await db.notification.findMany({
      where: { tenantId, templateCode: 'fuel_tank.variance', channel: 'in_app' },
    });
    const who = await db.appUser.findMany({
      where: { id: { in: notes.map((n) => n.recipientId) } },
      select: { name: true },
    });
    const roles = who.map((u) => u.name.split(' ')[0]).sort();
    expect(roles).toEqual(expect.arrayContaining(['accounting', 'owner']));
    expect(roles).not.toContain('dispatcher');
    expect(roles).not.toContain('viewer');
    expect(notes[0]).toMatchObject({
      title: 'วัดยอดถังน้ำมันผิดปกติ',
      link: '/fleet/fuel-tank',
      relatedEntityType: 'fuel_tank_movement',
      relatedEntityId: d.body.id,
    });
    expect(notes[0]!.body).toContain('ส่วนต่าง -50.00 ลิตร (เกณฑ์ ±20.00 ลิตร)');

    // บันทึกย้อนก่อนการวัดล่าสุดไม่ได้ (spec/06 FLT-J ข้อ 8)
    const back = await as('dispatcher')
      .post(`/v1/fuel-tanks/${tankId}/receipts`)
      .send({
        liters: '10',
        pricePerLiter: '31',
        vendorName: 'x',
        docNo: 'y',
        receivedAt: ago(60),
      });
    expect(back.status).toBe(422);
    expect(back.body.errors[0]).toMatchObject({
      field: 'receivedAt',
      code: 'tank_before_last_dip',
    });

    // ปรับยอดตามวัด: ผู้บันทึกทั่วไป 403 · เหตุผลสั้น 422 · ok → ยอดระบบ = วัดได้
    await as('dispatcher')
      .post(`/v1/fuel-tank-movements/${d.body.id}/reconcile`)
      .send({ reason: 'ปรับตามที่วัดได้จริง' })
      .expect(403);
    await as('owner')
      .post(`/v1/fuel-tank-movements/${d.body.id}/reconcile`)
      .send({ reason: 'สั้น' })
      .expect(422);
    const stale = await as('owner')
      .post(`/v1/fuel-tank-movements/${d.body.id}/reconcile`)
      .set('If-Match', '"99"')
      .send({ reason: 'ปรับตามที่วัดได้จริง' });
    expect(stale.status).toBe(412);
    const rc = await as('owner')
      .post(`/v1/fuel-tank-movements/${d.body.id}/reconcile`)
      .send({ reason: 'ปรับตามที่วัดได้จริง ตรวจรอยรั่วแล้ว' })
      .expect(200);
    expect(rc.body).toMatchObject({
      reconciled: true,
      reconcileReason: 'ปรับตามที่วัดได้จริง ตรวจรอยรั่วแล้ว',
    });
    expect(rc.body.actions).toEqual(['void']);
    expect(await tank()).toMatchObject({ bookLiters: '12350.00', flaggedOpen: 0 });
    await as('owner')
      .post(`/v1/fuel-tank-movements/${d.body.id}/reconcile`)
      .send({ reason: 'ปรับซ้ำอีกครั้งหนึ่ง' })
      .expect(409);
    const hist = (
      await as('viewer').get(`/v1/fuel-tank-movements/${d.body.id}/history`).expect(200)
    ).body.data;
    expect(hist.map((h: { action: string }) => h.action)).toEqual(
      expect.arrayContaining(['fuel_tank.dip_recorded', 'fuel_tank.reconciled']),
    );
    // ข้อมูลรายการแก้ตรงในฐานไม่ได้ (append-only)
    await expect(
      db.fuelTankMovement.update({
        where: { id: tryDecodeId('fuelTankMovement', d.body.id)! },
        data: { measuredL: '1' },
      }),
    ).rejects.toThrow();
  });

  it('FLT-182 แจ้งเตือนส่วนต่าง: ไม่แจ้งผู้บันทึกเอง · แจ้งล้ม → การวัดยังบันทึก (savepoint)', async () => {
    const t = (
      await as('owner')
        .post('/v1/fuel-tanks')
        .send({ name: 'ถังแจ้งเตือน', capacityL: '1000' })
        .expect(201)
    ).body.id as string;
    const notesOf = (movementId: string) =>
      db.notification.findMany({
        where: { tenantId, templateCode: 'fuel_tank.variance', relatedEntityId: movementId },
      });
    const roleOf = async (ids: string[]) =>
      (await db.appUser.findMany({ where: { id: { in: ids } }, select: { name: true } })).map(
        (u) => u.name.split(' ')[0],
      );
    // บัญชีบันทึกเองด้วย token ผู้ใช้จริง (pt=user — ผู้ขอเองไม่ได้แจ้งเตือน) → บัญชีไม่ได้รับ · owner ได้รับ
    const acc = await db.appUser.findFirstOrThrow({
      where: { tenantId, name: { startsWith: 'accounting ' } },
    });
    const accToken = await signAccessToken({
      sub: acc.id,
      tid: tenantId,
      // scope ของ token เฉพาะที่ใช้วัดยอด (สิทธิ์สำคัญต้องตั้ง 2FA — D-78) · role ในฐานยังมี fuel-logs:approve = เป็นผู้รับได้
      scope: 'fuel-logs:read fuel-logs:write',
      pt: 'user',
      tv: acc.tokenVersion,
    });
    const d1 = await api(app, accToken)
      .post(`/v1/fuel-tanks/${t}/dips`)
      .send({ measuredLiters: '100' });
    expect(d1.status, JSON.stringify(d1.body)).toBe(201);
    expect(d1.body.flagged).toBe(true);
    const r1 = await roleOf((await notesOf(d1.body.id)).map((n) => n.recipientId));
    expect(r1).toContain('owner');
    expect(r1).not.toContain('accounting');
    // ระบบแจ้งเตือนล้ม → ยังบันทึกการวัด
    const spy = vi
      .spyOn(app.get(NotificationService), 'notify')
      .mockRejectedValueOnce(new Error('notify down'));
    try {
      const d2 = await as('owner')
        .post(`/v1/fuel-tanks/${t}/dips`)
        .send({ measuredLiters: '300' })
        .expect(201);
      expect(d2.body).toMatchObject({ type: 'DIP', flagged: true });
      expect(spy).toHaveBeenCalled();
      expect(await notesOf(d2.body.id)).toHaveLength(0);
      const m = await as('viewer').get(`/v1/fuel-tanks/${t}/movements`).expect(200);
      expect(m.body.data.map((x: { id: string }) => x.id)).toContain(d2.body.id);
    } finally {
      spy.mockRestore();
    }
  });

  it('ยกเลิก: มีการวัดหลังรายการ = 409 · ยกเลิกการวัดแล้วยอดคืน · จ่ายออกที่ยังรอตรวจ → บันทึกน้ำมันถูกแจ้งผิดปกติ · ตรวจแล้ว = 409', async () => {
    const moves = (
      await as('viewer').get(`/v1/fuel-tanks/${tankId}/movements?type=DISPENSE`).expect(200)
    ).body.data as { id: string; actions: string[]; fuelLog: { id: string } }[];
    const first = moves[moves.length - 1]!;
    expect(first.actions).toEqual([]);
    await as('owner')
      .post(`/v1/fuel-tank-movements/${first.id}/void`)
      .send({ reason: 'บันทึกผิดคัน ยกเลิก' })
      .expect(409);
    // ยกเลิกการวัด (ที่ปรับยอดแล้ว) → ยอดระบบกลับเป็น 12,400
    const dip = (await as('viewer').get(`/v1/fuel-tanks/${tankId}/movements?type=DIP`).expect(200))
      .body.data[0];
    await as('dispatcher')
      .post(`/v1/fuel-tank-movements/${dip.id}/void`)
      .send({ reason: 'วัดผิดถัง ยกเลิก' })
      .expect(403);
    const vd = await as('owner')
      .post(`/v1/fuel-tank-movements/${dip.id}/void`)
      .send({ reason: 'วัดผิดถัง ยกเลิกการวัด' })
      .expect(200);
    expect(vd.body).toMatchObject({
      voided: true,
      voidReason: 'วัดผิดถัง ยกเลิกการวัด',
      actions: [],
    });
    // แท็บนับแถวที่รายการแสดง (แถวยกเลิกยังแสดงพร้อมป้าย) · ส่วนต่างผิดปกติไม่นับที่ยกเลิก
    expect(await tank()).toMatchObject({ bookLiters: '12400.00', counts: { meas: 1, flag: 0 } });
    // ตอนนี้ยกเลิกจ่ายออกได้ → บันทึกน้ำมันที่รอตรวจ = แจ้งผิดปกติ (ไม่ลงต้นทุนรถ)
    const v1 = await as('owner')
      .post(`/v1/fuel-tank-movements/${first.id}/void`)
      .send({ reason: 'บันทึกผิดคัน ยกเลิก' })
      .expect(200);
    expect(v1.body.fuelLog.status).toBe('REJECTED');
    expect((await tank()).bookLiters).toBe('12580.00');
    const log = (await as('viewer').get(`/v1/fuel-logs/${first.fuelLog.id}`).expect(200)).body;
    expect(log).toMatchObject({ status: 'REJECTED', decisionReason: 'บันทึกผิดคัน ยกเลิก' });

    // จ่ายใหม่ → ฝ่ายบัญชีตรวจแล้ว (ลงต้นทุนรถ) → ยกเลิกไม่ได้
    const d2 = await as('dispatcher')
      .post(`/v1/fuel-tanks/${tankId}/dispenses`)
      .send({ vehicleId: own.id, liters: '100', odometerKm: 1500 })
      .expect(201);
    await as('accounting')
      .post(`/v1/fuel-logs/${d2.body.fuelLog.id}/approve`)
      .send({ reason: 'ตรวจแล้ว ตรงกับถัง' })
      .expect(200);
    const cost = await db.vehicleCost.findFirst({
      where: { sourceType: 'fuel_log', sourceId: tryDecodeId('fuelLog', d2.body.fuelLog.id)! },
    });
    expect(cost?.amount.toFixed(2)).toBe(d2.body.amount);
    const blocked = await as('owner')
      .post(`/v1/fuel-tank-movements/${d2.body.id}/void`)
      .send({ reason: 'ลองยกเลิกหลังตรวจแล้ว' });
    expect(blocked.status).toBe(409);
    expect(blocked.body.errors[0]).toMatchObject({ code: 'fuel_log_approved' });
  });

  it('ยกเลิกรับเข้าที่จ่ายออกไปแล้วจนคงเหลือติดลบ = 409 · ทุกการเปลี่ยนแปลงลง audit', async () => {
    const t2 = (
      await as('owner')
        .post('/v1/fuel-tanks')
        .send({ name: 'ถังเล็ก', capacityL: '500' })
        .expect(201)
    ).body.id as string;
    expect((await as('viewer').get(`/v1/fuel-tanks/${t2}`).expect(200)).body).toMatchObject({
      bookLiters: '0.00',
      avgCostPerLiter: null,
    });
    const empty = await as('dispatcher')
      .post(`/v1/fuel-tanks/${t2}/dispenses`)
      .send({ vehicleId: own.id, liters: '1', odometerKm: 1600 });
    expect(empty.status).toBe(422);
    const rc = await as('dispatcher')
      .post(`/v1/fuel-tanks/${t2}/receipts`)
      .send({ liters: '100', pricePerLiter: '30.5', vendorName: 'ปั๊ม ก', docNo: 'A-1' })
      .expect(201);
    await as('dispatcher')
      .post(`/v1/fuel-tanks/${t2}/dispenses`)
      .send({ vehicleId: own.id, liters: '80', odometerKm: 1700 })
      .expect(201);
    const r = await as('owner')
      .post(`/v1/fuel-tank-movements/${rc.body.id}/void`)
      .send({ reason: 'ใบกำกับผิด ยกเลิก' });
    expect(r.status).toBe(409);
    expect(r.body.errors[0]).toMatchObject({ code: 'tank_negative_balance' });
    const audit = await db.auditLog.findMany({
      where: { tenantId, entityType: { in: ['fuel_tank', 'fuel_tank_movement'] } },
      select: { action: true },
    });
    expect(new Set(audit.map((a) => a.action))).toEqual(
      new Set([
        'fuel_tank.created',
        'fuel_tank.opening_recorded',
        'fuel_tank.received',
        'fuel_tank.dispensed',
        'fuel_tank.dip_recorded',
        'fuel_tank.reconciled',
        'fuel_tank.voided',
      ]),
    );
    // แก้ค่าเผื่อ (หน้าถัง) — If-Match + audit
    const p = await as('owner')
      .patch(`/v1/fuel-tanks/${t2}`)
      .set('If-Match', '"1"')
      .send({ toleranceL: '30', tolerancePct: '1' })
      .expect(200);
    expect(p.body).toMatchObject({ toleranceL: '30.00', tolerancePct: '1.00', version: 2 });
    await as('owner')
      .patch(`/v1/fuel-tanks/${t2}`)
      .set('If-Match', '"1"')
      .send({ name: 'x' })
      .expect(412);
  });
});

describe('ถังน้ำมันบริษัท — เส้นเวลา/ขอบเขต (review P2-FLEET-T03)', () => {
  let app: NestExpressApplication;
  const db = platform();
  let tenantId: string;
  let owner: string;
  let veh: string;
  let n = 0;
  const min = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
  const as = () => api(app, owner);
  const newTank = async (capacityL = '1000') =>
    (
      await as()
        .post('/v1/fuel-tanks')
        .send({ name: `ถังทดสอบ ${++n}`, capacityL })
        .expect(201)
    ).body.id as string;
  const receive = (t: string, liters: string, price: string, at?: string) =>
    as()
      .post(`/v1/fuel-tanks/${t}/receipts`)
      .send({
        liters,
        pricePerLiter: price,
        vendorName: 'ปั๊ม',
        docNo: `D-${++n}`,
        ...(at ? { receivedAt: at } : {}),
      });
  const dispense = (t: string, liters: string, at?: string) =>
    as()
      .post(`/v1/fuel-tanks/${t}/dispenses`)
      .send({ vehicleId: veh, liters, odometerKm: 1000 + ++n, ...(at ? { dispensedAt: at } : {}) });
  const asApp = (sql: string) =>
    db.$transaction([db.$executeRawUnsafe('SET LOCAL ROLE tms_app'), db.$executeRawUnsafe(sql)]);

  beforeAll(async () => {
    app = await bootApp();
    tenantId = (await createTenantWithDefaults(db, { name: 'บริษัท ถังเส้นเวลา' })).id;
    await db.tenantEntitlementOverride.create({
      data: { tenantId, featureKey: 'fleetx', mode: 'grant', reason: 'test add-on' },
    });
    app.get(EntitlementService).invalidate();
    owner = await tokenFor(tenantId, SYSTEM_ROLES.owner.permissions.join(' '));
    const vt = (
      await as()
        .post('/v1/vehicle-types')
        .send({
          name: '6 ล้อ เส้นเวลา',
          vehicleClass: '6W',
          payloadKg: 6000,
          minLicenceClass: 'T2',
        })
        .expect(201)
    ).body.id;
    veh = (
      await as()
        .post('/v1/vehicles')
        .send({ plate: '87-0001', plateProvince: 'TH-10', vehicleTypeId: vt, ownership: 'OWN' })
        .expect(201)
    ).body.id;
  });
  afterAll(async () => {
    await app.close();
    await db.$disconnect();
  });

  it('จ่ายย้อนเวลา: คงเหลือ ณ เวลานั้นพอ แต่ทำให้จุดหลังจากนั้นติดลบ → 422 · ต้นทุน = ค่าเฉลี่ย ณ เวลาจ่าย', async () => {
    const t = await newTank();
    await receive(t, '500', '30', min(60)).expect(201);
    await dispense(t, '400').expect(201);
    // ณ 30 นาทีก่อน คงเหลือ 500 ≥ 200 แต่หลังจากนั้น 500 − 200 − 400 = −100
    const r = await dispense(t, '200', min(30));
    expect(r.status).toBe(422);
    expect(r.body.errors[0]).toMatchObject({ field: 'liters', code: 'tank_insufficient' });
    // ราคาเฉลี่ย ณ เวลาจ่าย: รับ 100 @ 30 (60 นาทีก่อน) + 100 @ 40 (ตอนนี้) → จ่ายย้อน 20 นาทีก่อน = 30.0000
    const t2 = await newTank();
    await receive(t2, '100', '30', min(60)).expect(201);
    await receive(t2, '100', '40').expect(201);
    const d = await dispense(t2, '50', min(20)).expect(201);
    expect(d.body).toMatchObject({ pricePerLiter: '30.0000', amount: '1500.00' });
  });

  it('รับย้อนเวลา: คงเหลือสูงสุดหลังแทรกเกินความจุ + 2% → 422 (แม้คงเหลือล่าสุดยังรับได้)', async () => {
    const t = await newTank('1000');
    await receive(t, '900', '30', min(60)).expect(201);
    await dispense(t, '800', min(30)).expect(201);
    // ตอนนี้คงเหลือ 100 (+200 = 300 รับได้) แต่ 45 นาทีก่อนจะเป็น 1,100 > 1,020
    const r = await receive(t, '200', '30', min(45));
    expect(r.status).toBe(422);
    expect(r.body.errors[0]).toMatchObject({ code: 'tank_over_capacity' });
    await receive(t, '200', '30').expect(201);
    // ความจุใหม่ต่ำกว่าคงเหลือสูงสุดที่เคยมี → 422 capacity_below_book
    const p = await as().patch(`/v1/fuel-tanks/${t}`).send({ capacityL: '800' });
    expect(p.status).toBe(422);
    expect(p.body.errors[0]).toMatchObject({ code: 'capacity_below_book' });
    // วัดได้เกินความจุ + 2% → 422
    const dip = await as().post(`/v1/fuel-tanks/${t}/dips`).send({ measuredLiters: '1020.01' });
    expect(dip.status).toBe(422);
    expect(dip.body.errors[0]).toMatchObject({ code: 'tank_over_capacity' });
  });

  it('ยกเลิกรับเข้าที่จ่ายออกหลังจากนั้นใช้ต้นทุนแล้ว → 409 receipt_cost_used (ไม่คิดต้นทุนย้อนหลัง)', async () => {
    const t = await newTank();
    await receive(t, '100', '30', min(60)).expect(201);
    const r2 = await receive(t, '100', '40', min(50)).expect(201);
    await dispense(t, '50', min(40)).expect(201);
    const v = await as()
      .post(`/v1/fuel-tank-movements/${r2.body.id}/void`)
      .send({ reason: 'ใบกำกับผิด ยกเลิก' });
    expect(v.status).toBe(409);
    expect(v.body.errors[0]).toMatchObject({ code: 'receipt_cost_used' });
  });

  it('รับเข้าเลือกผู้ขายจากทะเบียน (ปั๊มที่ใช้งานอยู่) → ชื่อ snapshot + ยอดซื้อปีนี้ของผู้ขายรวมรับเข้าถัง (ไม่นับที่ยกเลิก)', async () => {
    const pump = (
      await as()
        .post('/v1/vendors')
        .send({ name: 'PTT ทดสอบถัง', kinds: ['FUEL_STATION'] })
        .expect(201)
    ).body;
    const garage = (
      await as()
        .post('/v1/vendors')
        .send({ name: 'อู่ ทดสอบถัง', kinds: ['GARAGE'] })
        .expect(201)
    ).body;
    const t = await newTank();
    const body = { liters: '100', pricePerLiter: '30', docNo: 'V-1' };
    const r = await as()
      .post(`/v1/fuel-tanks/${t}/receipts`)
      .send({ ...body, vendorId: pump.id })
      .expect(201);
    expect(r.body).toMatchObject({
      vendorId: pump.id,
      vendorName: 'PTT ทดสอบถัง',
      amount: '3000.00',
    });
    const bad = await as()
      .post(`/v1/fuel-tanks/${t}/receipts`)
      .send({ ...body, vendorId: garage.id });
    expect(bad.status).toBe(422);
    expect(bad.body.errors[0]).toMatchObject({
      field: 'vendorId',
      code: 'vendor_not_fuel_station',
    });
    const none = await as().post(`/v1/fuel-tanks/${t}/receipts`).send(body);
    expect(none.status).toBe(422);
    expect(none.body.errors[0]).toMatchObject({ field: 'vendorId', code: 'required' });
    const r2 = await as()
      .post(`/v1/fuel-tanks/${t}/receipts`)
      .send({ ...body, vendorId: pump.id })
      .expect(201);
    await as()
      .post(`/v1/fuel-tank-movements/${r2.body.id}/void`)
      .send({ reason: 'ใบกำกับซ้ำ ยกเลิก' })
      .expect(200);
    const v = (await as().get(`/v1/vendors/${pump.id}`).expect(200)).body;
    expect(v.stats).toMatchObject({ purchaseYtd: '3000.00', workOrders: 0 });
    const sum = (await as().get('/v1/vendors/summary').expect(200)).body;
    expect(sum.purchaseYtd).toBe('3000.00');
    // vendor_id แก้ตรงในฐานไม่ได้ (append-only)
    await expect(
      db.fuelTankMovement.update({
        where: { id: tryDecodeId('fuelTankMovement', r.body.id)! },
        data: { vendorId: null },
      }),
    ).rejects.toThrow();
  });

  it('จ่ายพร้อมกัน 2 × 600 จาก 1,000 → สำเร็จ 1 ได้ 422 1', async () => {
    const t = await newTank();
    await receive(t, '1000', '30').expect(201);
    const res = await Promise.all([dispense(t, '600'), dispense(t, '600')]);
    expect(res.map((r) => r.status).sort()).toEqual([201, 422]);
    expect((await as().get(`/v1/fuel-tanks/${t}`).expect(200)).body.bookLiters).toBe('400.00');
  });

  it('ขอบเขตเงิน: ราคา/ลิตรเกิน 4 หลัก 422 · ยอดจ่าย < 0.01 → 422 amount_too_small (ไม่ปัดเป็น 1 สตางค์)', async () => {
    const t = await newTank('100000');
    expect((await receive(t, '1', '12345')).status).toBe(422);
    await receive(t, '100', '0.004').expect(201);
    const r = await dispense(t, '1');
    expect(r.status).toBe(422);
    expect(r.body.errors[0]).toMatchObject({ code: 'amount_too_small' });
  });

  it('บันทึกย้อนเวลาที่อยู่หลังการวัดล่าสุดได้ · role แอปลบถัง/รายการไม่ได้ (REVOKE DELETE)', async () => {
    const t = await newTank();
    await receive(t, '500', '30', min(60)).expect(201);
    await as()
      .post(`/v1/fuel-tanks/${t}/dips`)
      .send({ measuredLiters: '500', measuredAt: min(30) })
      .expect(201);
    await receive(t, '100', '30', min(10)).expect(201);
    expect((await receive(t, '100', '30', min(40))).status).toBe(422);
    for (const sql of ['DELETE FROM fuel_tank_movement', 'DELETE FROM fuel_tank'])
      await expect(asApp(sql), sql).rejects.toThrow(/permission denied/);
  });

  it('FLT-183 ปรับยอดตามวัด → ค่าใช้จ่ายน้ำมันสูญหาย (หรือ gain) ของเดือน = −ส่วนต่าง × ต้นทุนเฉลี่ย ณ เวลาวัด · ยกเลิก = ไม่นับ', async () => {
    const bkk = (iso: string) => new Date(Date.parse(iso) + 7 * 3600_000).toISOString().slice(0, 7);
    const t = await newTank();
    await receive(t, '300', '30', min(90)).expect(201);
    await receive(t, '100', '34', min(80)).expect(201);
    await dispense(t, '100', min(70)).expect(201);
    // ยอดระบบ 300 · ต้นทุนเฉลี่ย (300×30 + 100×34) ÷ 400 = 31.0000 · วัดได้ 289.50 → ส่วนต่าง −10.50
    const dip = await as()
      .post(`/v1/fuel-tanks/${t}/dips`)
      .send({ measuredLiters: '289.50', measuredAt: min(60) })
      .expect(201);
    expect(dip.body).toMatchObject({ varianceLiters: '-10.50', lossAmount: null });
    // รับเข้าหลังการวัดด้วยราคาอื่น — มูลค่าส่วนต่างยังใช้ต้นทุน ณ เวลาวัด
    await receive(t, '100', '50').expect(201);
    const rc = await as()
      .post(`/v1/fuel-tank-movements/${dip.body.id}/reconcile`)
      .send({ reason: 'ปรับยอดตามวัด น้ำมันระเหย/รั่ว' })
      .expect(200);
    expect(rc.body).toMatchObject({ lossCostPerLiter: '31.0000', lossAmount: '325.50' });
    const month = bkk(dip.body.occurredAt);
    const tk = (await as().get(`/v1/fuel-tanks/${t}`).expect(200)).body;
    if (tk.month === month)
      expect(tk).toMatchObject({ lossThisMonthL: '10.50', lossThisMonthAmount: '325.50' });
    // ปรับซ้ำไม่ได้ (409) → ไม่เกิดค่าใช้จ่ายซ้ำ · มูลค่าแก้ตรงในฐานไม่ได้
    await as()
      .post(`/v1/fuel-tank-movements/${dip.body.id}/reconcile`)
      .send({ reason: 'ปรับซ้ำอีกครั้งหนึ่ง' })
      .expect(409);
    await expect(
      db.fuelTankMovement.update({
        where: { id: tryDecodeId('fuelTankMovement', dip.body.id)! },
        data: { lossAmount: '1.00' },
      }),
    ).rejects.toThrow();

    // gain: วัดได้มากกว่าระบบ → มูลค่าติดลบ (ปัดครึ่งขึ้น: 0.37 × 30.3333 = 11.2233 → −11.22)
    const t2 = await newTank();
    await receive(t2, '200', '30', min(50)).expect(201);
    await receive(t2, '100', '31', min(45)).expect(201);
    const g = await as()
      .post(`/v1/fuel-tanks/${t2}/dips`)
      .send({ measuredLiters: '300.37', measuredAt: min(40) })
      .expect(201);
    const gr = await as()
      .post(`/v1/fuel-tank-movements/${g.body.id}/reconcile`)
      .send({ reason: 'ปรับยอดตามวัด อุณหภูมิสูง' })
      .expect(200);
    expect(gr.body).toMatchObject({ lossCostPerLiter: '30.3333', lossAmount: '-11.22' });

    // รายงานรายเดือน
    const one = (
      await as().get(`/v1/fuel-tanks/losses?from=${month}&to=${month}&tankId=${t}`).expect(200)
    ).body;
    expect(one).toMatchObject({
      from: month,
      to: month,
      data: [{ month, tankId: t, dips: 1, lossLiters: '10.50', lossAmount: '325.50', unvalued: 0 }],
      totalLossLiters: '10.50',
      totalLossAmount: '325.50',
    });
    if (bkk(g.body.occurredAt) === month) {
      const all = (await as().get(`/v1/fuel-tanks/losses?from=${month}&to=${month}`).expect(200))
        .body;
      expect(all.totalLossAmount).toBe('314.28');
      expect(all.totalLossLiters).toBe('10.13');
      expect(all.data).toHaveLength(2);
    }
    // ยกเลิกการวัดที่ปรับยอดแล้ว → ไม่นับในเดือนนั้น (กลับรายการ) + audit มียอดที่กลับ
    await as()
      .post(`/v1/fuel-tank-movements/${dip.body.id}/void`)
      .send({ reason: 'วัดผิดถัง ยกเลิกการวัด' })
      .expect(200);
    const after = (
      await as().get(`/v1/fuel-tanks/losses?from=${month}&to=${month}&tankId=${t}`).expect(200)
    ).body;
    expect(after).toMatchObject({ data: [], totalLossLiters: '0.00', totalLossAmount: '0.00' });
    const tk2 = (await as().get(`/v1/fuel-tanks/${t}`).expect(200)).body;
    if (tk2.month === month) expect(tk2.lossThisMonthAmount).toBe('0.00');
    const hist = (await as().get(`/v1/fuel-tank-movements/${dip.body.id}/history`).expect(200)).body
      .data as { action: string; after: Record<string, unknown> }[];
    expect(hist.find((h) => h.action === 'fuel_tank.reconciled')?.after).toMatchObject({
      lossAmount: '325.50',
      lossMonth: month,
    });
    expect(hist.find((h) => h.action === 'fuel_tank.voided')?.after).toMatchObject({
      lossAmountReversed: '325.50',
      lossMonth: month,
    });

    // ช่วงเดือนไม่ถูกต้อง → 422
    for (const q of ['from=2026-13', 'from=2026-05&to=2026-04', 'from=2024-01&to=2026-01'])
      await as().get(`/v1/fuel-tanks/losses?${q}`).expect(422);
    // tankId รูปแบบผิด / ไม่มีอยู่ / ของบริษัทอื่น → 422 invalid_reference เหมือนกัน
    const other = (await createTenantWithDefaults(db, { name: 'บริษัท ถังอื่น' })).id;
    await db.tenantEntitlementOverride.create({
      data: { tenantId: other, featureKey: 'fleetx', mode: 'grant', reason: 'test add-on' },
    });
    app.get(EntitlementService).invalidate();
    const otherTank = (
      await api(app, await tokenFor(other, SYSTEM_ROLES.owner.permissions.join(' ')))
        .post('/v1/fuel-tanks')
        .send({ name: 'ถังบริษัทอื่น', capacityL: '1000' })
        .expect(201)
    ).body.id as string;
    const missing = t.slice(0, -4) + (t.endsWith('aaaa') ? 'bbbb' : 'aaaa');
    for (const id of ['xyz', otherTank, missing]) {
      const r = await as().get(`/v1/fuel-tanks/losses?tankId=${encodeURIComponent(id)}`);
      expect(r.status, id).toBe(422);
      expect(r.body.errors[0]).toMatchObject({ field: 'tankId', code: 'invalid_reference' });
    }
  });
});
