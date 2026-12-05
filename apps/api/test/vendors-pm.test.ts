import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SYSTEM_ROLES, type RoleCode } from '@tms/domain';
import { Clock } from '../src/common/clock';
import { tryDecodeId } from '../src/common/ids';
import { createTenantWithDefaults } from '../src/modules/tenants/bootstrap';
import { api, bootApp, platform, tokenFor, truncateAll, validTaxId } from './helpers';

/**
 * PLAN §11.1 (PO 5 ธ.ค. 2569) — ผู้ขาย / อู่ซ่อม + แผนซ่อมบำรุงตามระยะ (PM) + ปฏิทิน
 * spec/02 §7 (Vendor) · docs/01 §3.8 (`vendor`, `maintenance_plan`, `maintenance_schedule`, `work_order.vendor_id`)
 * docs/04 B2 ข้อ 3–4 · spec/06 FLT-D (FLT-060/061 + เกณฑ์ตรวจรับ)
 */
describe('ผู้ขาย / อู่ซ่อม + PM', () => {
  let app: NestExpressApplication;
  const db = platform();
  let tenantId: string;
  let otherTenant: string;
  let vt: string;
  let vt2: string;
  let seq = 0;
  const tokens: Partial<Record<RoleCode, string>> = {};
  let otherToken: string;

  async function member(role: RoleCode) {
    const r = await db.role.findFirstOrThrow({ where: { tenantId, code: role } });
    const u = await db.appUser.create({
      data: {
        tenantId,
        email: `vp${++seq}-${role}@vp.test`,
        name: `${role} ${seq}`,
        status: 'ACTIVE',
        locale: 'th',
      },
    });
    await db.userRole.create({ data: { tenantId, userId: u.id, roleId: r.id } });
    tokens[role] = await tokenFor(tenantId, SYSTEM_ROLES[role].permissions.join(' '), u.id);
  }
  const as = (role: RoleCode) => api(app, tokens[role]!);
  const vehicle = async (type = vt) =>
    (
      await as('owner')
        .post('/v1/vehicles')
        .send({
          plate: `84-${String(++seq).padStart(4, '0')}`,
          plateProvince: 'TH-10',
          vehicleTypeId: type,
          ownership: 'OWN',
        })
        .expect(201)
    ).body as { id: string; plate: string };
  const vendor = async (body: object = {}) =>
    (
      await as('owner')
        .post('/v1/vendors')
        .send({ name: `อู่ ${++seq}`, kinds: ['GARAGE'], ...body })
        .expect(201)
    ).body;
  const act = (role: RoleCode, id: string, action: string, body: object = {}) =>
    as(role).post(`/v1/work-orders/${id}/${action}`).send(body);

  beforeAll(async () => {
    await truncateAll();
    app = await bootApp();
    tenantId = (await createTenantWithDefaults(db, { name: 'บริษัท ผู้ขาย PM' })).id;
    otherTenant = (await createTenantWithDefaults(db, { name: 'บริษัท อื่น' })).id;
    otherToken = await tokenFor(otherTenant, SYSTEM_ROLES.owner.permissions.join(' '));
    for (const r of ['owner', 'dispatcher', 'approver', 'viewer', 'accounting'] as const)
      await member(r);
    vt = (
      await as('owner')
        .post('/v1/vehicle-types')
        .send({ name: '10 ล้อ PM', vehicleClass: '10W', payloadKg: 15000, minLicenceClass: 'T2' })
        .expect(201)
    ).body.id;
    vt2 = (
      await as('owner')
        .post('/v1/vehicle-types')
        .send({ name: '6 ล้อ PM', vehicleClass: '6W', payloadKg: 6000, minLicenceClass: 'T2' })
        .expect(201)
    ).body.id;
  });
  afterAll(async () => {
    app.get(Clock).set(null);
    await app.close();
    await db.$disconnect();
  });

  // ---------------- ผู้ขาย ----------------

  it('เพิ่มผู้ขาย: รหัส VEN-0001 · เครดิตเริ่ม 30 วัน · สาขา 00000 เมื่อมีเลขผู้เสียภาษี · audit + ประวัติ', async () => {
    const tax = validTaxId(501);
    const v = (
      await as('owner')
        .post('/v1/vendors')
        .send({
          name: 'อู่ ช.เจริญการช่าง',
          taxId: tax,
          kinds: ['GARAGE'],
          priceNote: 'ค่าแรง 6,500',
        })
        .expect(201)
    ).body;
    expect(v).toMatchObject({
      code: 'VEN-0001',
      name: 'อู่ ช.เจริญการช่าง',
      taxId: tax,
      branchCode: '00000',
      kinds: ['GARAGE'],
      creditTermDays: 30,
      priceNote: 'ค่าแรง 6,500',
      status: 'active',
      stats: { purchaseYtd: '0.00', workOrders: 0, avgRepairDays: null, rating: null },
    });
    expect(v.id).toMatch(/^ven_[0-9a-f]{32}$/);
    // ไม่มีเลขผู้เสียภาษี = ไม่มีสาขา · เงินสด = 0 วัน
    const cash = await vendor({ kinds: ['TYRE_SHOP'], creditTermDays: 0 });
    expect(cash).toMatchObject({
      code: 'VEN-0002',
      taxId: null,
      branchCode: null,
      creditTermDays: 0,
    });
    const h = await as('viewer').get(`/v1/vendors/${v.id}/history`).expect(200);
    expect(h.body.data[0].action).toBe('vendor.created');
  });

  it('กฎตรวจ: ชื่อซ้ำ (ไม่สนตัวพิมพ์) 409 · เลขผู้เสียภาษีผิด 422 · เลข+สาขาซ้ำ 409 · ประเภทว่าง/ไม่รู้จัก 422 · เครดิต > 180 422', async () => {
    await vendor({ name: 'Garage ABC' });
    const dup = await as('owner')
      .post('/v1/vendors')
      .send({ name: 'garage abc', kinds: ['GARAGE'] });
    expect(dup.status).toBe(409);
    expect(dup.body.errors[0]).toMatchObject({ field: 'name', code: 'duplicate' });
    const badTax = await as('owner')
      .post('/v1/vendors')
      .send({ name: 'ร้าน X', taxId: '1234567890123', kinds: ['GARAGE'] });
    expect(badTax.status).toBe(422);
    const tax = validTaxId(502);
    await vendor({ taxId: tax, branchCode: '00001' });
    const dupTax = await as('owner')
      .post('/v1/vendors')
      .send({ name: 'ร้าน Y', taxId: tax, branchCode: '00001', kinds: ['PARTS_SHOP'] });
    expect(dupTax.status).toBe(409);
    expect(dupTax.body.errors[0]).toMatchObject({ field: 'taxId', code: 'duplicate' });
    // สาขาอื่นของนิติบุคคลเดียวกัน = ได้
    await vendor({ taxId: tax, branchCode: '00002' });
    for (const kinds of [[], ['BANK']])
      expect((await as('owner').post('/v1/vendors').send({ name: 'ร้าน Z', kinds })).status).toBe(
        422,
      );
    expect(
      (
        await as('owner')
          .post('/v1/vendors')
          .send({ name: 'ร้าน Z', kinds: ['GARAGE'], creditTermDays: 181 })
      ).status,
    ).toBe(422);
  });

  it('สิทธิ์: viewer อ่านได้ เขียนไม่ได้ · dispatcher (ไม่มี master:write) เพิ่มไม่ได้ · บริษัทอื่นเห็นเป็น 404', async () => {
    const v = await vendor();
    await as('viewer').get(`/v1/vendors/${v.id}`).expect(200);
    await as('viewer')
      .post('/v1/vendors')
      .send({ name: 'ร้าน V', kinds: ['GARAGE'] })
      .expect(403);
    await as('dispatcher')
      .post('/v1/vendors')
      .send({ name: 'ร้าน D', kinds: ['GARAGE'] })
      .expect(403);
    await api(app, otherToken).get(`/v1/vendors/${v.id}`).expect(404);
    const list = await api(app, otherToken).get('/v1/vendors').expect(200);
    expect(list.body.data).toEqual([]);
  });

  it('แก้ไข + If-Match (412) · ปิดใช้ต้องมีเหตุผล ≥ 10 · ไม่มีการลบ (ไม่มี route)', async () => {
    const v = await vendor();
    const u = await as('owner')
      .patch(`/v1/vendors/${v.id}`)
      .set('If-Match', `"${v.version}"`)
      .send({ creditTermDays: 45, kinds: ['GARAGE', 'TYRE_SHOP'] })
      .expect(200);
    expect(u.body).toMatchObject({ creditTermDays: 45, kinds: ['GARAGE', 'TYRE_SHOP'] });
    await as('owner')
      .patch(`/v1/vendors/${v.id}`)
      .set('If-Match', `"${v.version}"`)
      .send({ creditTermDays: 60 })
      .expect(412);
    await as('owner').post(`/v1/vendors/${v.id}/deactivate`).send({ reason: 'สั้น' }).expect(422);
    const off = await as('owner')
      .post(`/v1/vendors/${v.id}/deactivate`)
      .send({ reason: 'เลิกใช้บริการตั้งแต่ ธ.ค. 2569' })
      .expect(200);
    expect(off.body.status).toBe('inactive');
    const h = await as('owner').get(`/v1/vendors/${v.id}/history`).expect(200);
    expect(h.body.data.map((x: { action: string }) => x.action)).toContain('vendor.deactivated');
    expect(
      h.body.data.find((x: { action: string }) => x.action === 'vendor.deactivated').reason,
    ).toBe('เลิกใช้บริการตั้งแต่ ธ.ค. 2569');
    expect((await as('owner').delete(`/v1/vendors/${v.id}`)).status).toBe(404);
    await as('owner').post(`/v1/vendors/${v.id}/activate`).send({}).expect(200);
  });

  it('รายการ: กรองประเภท / workshop=true (อู่ ร้านยาง ร้านอะไหล่) · summary ตัวนับแท็บ + การ์ด', async () => {
    await vendor({ kinds: ['FUEL_STATION'], name: 'ปั๊ม PTT บางนา' });
    await vendor({ kinds: ['INSURER'], name: 'วิริยะประกันภัย' });
    const all = (await as('viewer').get('/v1/vendors?limit=200').expect(200)).body.data as {
      kinds: string[];
    }[];
    const fuel = (await as('viewer').get('/v1/vendors?kind=FUEL_STATION').expect(200)).body.data;
    expect(fuel.map((x: { name: string }) => x.name)).toEqual(['ปั๊ม PTT บางนา']);
    const shops = (await as('viewer').get('/v1/vendors?workshop=true&limit=200').expect(200)).body
      .data as { kinds: string[] }[];
    expect(shops.length).toBeGreaterThan(0);
    expect(
      shops.every((x) => x.kinds.some((k) => ['GARAGE', 'TYRE_SHOP', 'PARTS_SHOP'].includes(k))),
    ).toBe(true);
    const s = (await as('viewer').get('/v1/vendors/summary').expect(200)).body;
    expect(s.total).toBe(all.length);
    expect(s.byKind.FUEL_STATION).toBe(1);
    expect(s.byKind.INSURER).toBe(1);
    expect(s.garagesAndTyre).toBe(
      all.filter((x) => x.kinds.includes('GARAGE') || x.kinds.includes('TYRE_SHOP')).length,
    );
    expect(s.avgRating).toBeNull();
  });

  // ---------------- ใบสั่งซ่อม × ผู้ขาย ----------------

  it('ใบสั่งซ่อมเลือกผู้ขาย: อู่ภายนอก + ชื่อ snapshot · กรองตามผู้ขาย · สถิติผู้ขายหลังปิดงาน', async () => {
    const shop = await vendor({ name: 'อู่ ศรีนครการช่าง' });
    const v = await vehicle();
    const w = (
      await as('dispatcher')
        .post('/v1/work-orders')
        .send({
          vehicleId: v.id,
          workType: 'BREAKDOWN',
          symptom: 'เบรกมีเสียงดัง',
          vendorId: shop.id,
        })
        .expect(201)
    ).body;
    expect(w).toMatchObject({
      workshopType: 'EXTERNAL',
      workshopName: 'อู่ ศรีนครการช่าง',
      vendor: { id: shop.id, code: shop.code, name: 'อู่ ศรีนครการช่าง' },
      maintenancePlan: null,
    });
    const row = await db.workOrder.findUniqueOrThrow({
      where: { id: tryDecodeId('workOrder', w.id)! },
    });
    expect(row.vendorId).toBe(tryDecodeId('vendor', shop.id));
    const byVendor = await as('viewer').get(`/v1/work-orders?vendorId=${shop.id}`).expect(200);
    expect(byVendor.body.data.map((x: { id: string }) => x.id)).toEqual([w.id]);
    // อนุมัติโดยไม่ส่งอู่ = คงผู้ขายเดิม → เริ่มซ่อม → เสร็จ → ปิด (อู่ภายนอกต้องมีใบเสร็จ — ทดสอบไว้ใน work-orders.test)
    const ap = await act('approver', w.id, 'approve', { reason: 'ตรวจแล้วตรงอาการ' }).expect(200);
    expect(ap.body.vendor.id).toBe(shop.id);
    await act('dispatcher', w.id, 'start').expect(200);
    await act('dispatcher', w.id, 'complete').expect(200);
    // ปิดผ่าน DB (ไฟล์ใบเสร็จอยู่นอกขอบเขต test นี้) → ตรวจสถิติจาก work_order
    await db.workOrder.update({
      where: { id: row.id },
      data: {
        status: 'CLOSED',
        totalAmount: '4800.00',
        closedAt: new Date(),
        actualInAt: new Date(Date.now() - 2 * 86_400_000),
        actualOutAt: new Date(),
      },
    });
    const st = (await as('viewer').get(`/v1/vendors/${shop.id}`).expect(200)).body.stats;
    expect(st).toMatchObject({ purchaseYtd: '4800.00', workOrders: 1, avgRepairDays: 2 });
  });

  it('ใบสั่งซ่อม: ผู้ขายปิดใช้ / ไม่ใช่อู่ / อู่ภายใน+ผู้ขาย / อู่ภายนอกไม่เลือกผู้ขาย → 422 · ชื่อพิมพ์เอง (client เดิม) ยังรับ', async () => {
    const v = await vehicle();
    const off = await vendor();
    await as('owner')
      .post(`/v1/vendors/${off.id}/deactivate`)
      .send({ reason: 'เลิกใช้บริการแล้วครับ' })
      .expect(200);
    const pump = await vendor({ kinds: ['FUEL_STATION'] });
    const garage = await vendor();
    const open = (extra: object) =>
      as('dispatcher')
        .post('/v1/work-orders')
        .send({ vehicleId: v.id, workType: 'BREAKDOWN', symptom: 'แอร์ไม่เย็นครับ', ...extra });
    const code = async (extra: object) => {
      const r = await open(extra);
      expect(r.status).toBe(422);
      return r.body.errors[0].code as string;
    };
    expect(await code({ vendorId: off.id })).toBe('vendor_inactive');
    expect(await code({ vendorId: pump.id })).toBe('vendor_not_workshop');
    expect(await code({ vendorId: garage.id, workshopType: 'INTERNAL' })).toBe('internal_workshop');
    expect(await code({ workshopType: 'EXTERNAL' })).toBe('required');
    expect(await code({ vendorId: 'ven_00000000000000000000000000000000' })).toBe('not_found');
    const legacy = (
      await open({ workshopType: 'EXTERNAL', workshopName: 'อู่หน้าปากซอย' }).expect(201)
    ).body;
    expect(legacy).toMatchObject({ workshopName: 'อู่หน้าปากซอย', vendor: null });
    // อนุมัติแล้วเปลี่ยนเป็นผู้ขายในทะเบียน
    const ap = await act('approver', legacy.id, 'approve', {
      reason: 'ส่งอู่ประจำแทน',
      vendorId: garage.id,
    }).expect(200);
    expect(ap.body).toMatchObject({
      workshopType: 'EXTERNAL',
      vendor: { id: garage.id },
      workshopName: garage.name,
    });
  });

  // ---------------- แผน PM ----------------

  it('แผน PM: ต้องมีรอบ กม. หรือวัน · ขอบเขตตาม spec · ชื่อซ้ำในประเภทเดียวกัน 409 · รายการตามประเภทรวมแผนทุกประเภท · ปิดใช้มีเหตุผล', async () => {
    await as('owner')
      .post('/v1/maintenance-plans')
      .send({ name: 'ไม่มีรอบ', vehicleTypeId: vt })
      .expect(422);
    await as('owner')
      .post('/v1/maintenance-plans')
      .send({ name: 'รอบสั้นไป', vehicleTypeId: vt, intervalKm: 100 })
      .expect(422);
    const a = (
      await as('dispatcher')
        .post('/v1/maintenance-plans')
        .send({ name: 'ตรวจเบรก', vehicleTypeId: vt, intervalKm: 40000 })
        .expect(201)
    ).body;
    expect(a).toMatchObject({ leadKm: 1000, leadDays: 7, intervalDays: null, status: 'active' });
    await as('owner')
      .post('/v1/maintenance-plans')
      .send({ name: 'ตรวจเบรก', vehicleTypeId: vt, intervalKm: 30000 })
      .expect(409);
    // ประเภทอื่นชื่อเดียวกันได้
    await as('owner')
      .post('/v1/maintenance-plans')
      .send({ name: 'ตรวจเบรก', vehicleTypeId: vt2, intervalKm: 30000 })
      .expect(201);
    const all = (
      await as('owner')
        .post('/v1/maintenance-plans')
        .send({ name: 'ตรวจสภาพ 6 เดือน', intervalDays: 180, leadDays: 14 })
        .expect(201)
    ).body;
    expect(all.vehicleType).toBeNull();
    const list = (await as('viewer').get(`/v1/maintenance-plans?vehicleTypeId=${vt}`).expect(200))
      .body.data as { id: string }[];
    expect(list.map((x) => x.id)).toEqual(expect.arrayContaining([a.id, all.id]));
    await as('viewer')
      .post('/v1/maintenance-plans')
      .send({ name: 'x', intervalDays: 30 })
      .expect(403);
    const u = await as('owner')
      .patch(`/v1/maintenance-plans/${a.id}`)
      .send({ intervalKm: null, intervalDays: null })
      .expect(422);
    expect(u.body.errors[0].code).toBe('interval_required');
    await as('owner')
      .post(`/v1/maintenance-plans/${a.id}/deactivate`)
      .send({ reason: 'สั้น' })
      .expect(422);
    await as('owner')
      .post(`/v1/maintenance-plans/${a.id}/deactivate`)
      .send({ reason: 'รวมกับงานตรวจสภาพแล้ว' })
      .expect(200);
    const after = (await as('viewer').get(`/v1/maintenance-plans?vehicleTypeId=${vt}`).expect(200))
      .body.data as { id: string }[];
    expect(after.map((x) => x.id)).not.toContain(a.id);
    await as('owner')
      .post(`/v1/maintenance-plans/${all.id}/deactivate`)
      .send({ reason: 'ทดสอบเท่านั้นครับ' })
      .expect(200);
    await api(app, otherToken).get(`/v1/maintenance-plans/${all.id}`).expect(404);
  });

  it('เกณฑ์ตรวจรับ FLT-D: ทุก 20,000 กม./180 วัน ทำล่าสุด 100,000 → ไมล์ 119,200 = ครบกำหนด · เปิดใบจาก PM · ปิดที่ 121,000 → ครบถัดไป 141,000', async () => {
    const vtx = (
      await as('owner')
        .post('/v1/vehicle-types')
        .send({
          name: '10 ล้อ เกณฑ์',
          vehicleClass: '10W',
          payloadKg: 15000,
          minLicenceClass: 'T2',
        })
        .expect(201)
    ).body.id;
    const v = await vehicle(vtx);
    const vid = tryDecodeId('vehicle', v.id)!;
    const plan = (
      await as('owner')
        .post('/v1/maintenance-plans')
        .send({
          name: 'เปลี่ยนน้ำมันเครื่อง',
          vehicleTypeId: vtx,
          intervalKm: 20000,
          intervalDays: 180,
          leadKm: 1000,
          leadDays: 7,
        })
        .expect(201)
    ).body;
    const start = new Date('2026-06-01T03:00:00Z');
    await db.vehicle.update({ where: { id: vid }, data: { createdAt: start } });
    await db.maintenancePlan.update({
      where: { id: tryDecodeId('maintenancePlan', plan.id)! },
      data: { createdAt: start },
    });
    const reading = (km: number, at: string) =>
      db.vehicleOdometerReading.create({
        data: { tenantId, vehicleId: vid, readingKm: km, readAt: new Date(at), source: 'MANUAL' },
      });
    await reading(100000, '2026-06-01T01:00:00Z');
    await reading(109000, '2026-07-03T00:00:00Z');
    await reading(119200, '2026-08-01T01:00:00Z');
    await db.vehicle.update({
      where: { id: vid },
      data: { odometerKm: 119200, odometerUpdatedAt: new Date('2026-08-01T01:00:00Z') },
    });
    app.get(Clock).set(new Date('2026-08-01T05:00:00Z'));
    const due = async () =>
      (
        (await as('viewer').get(`/v1/maintenance-schedules/due?vehicleId=${v.id}`).expect(200)).body
          .data as Record<string, unknown>[]
      ).find((x) => (x.plan as { id: string }).id === plan.id)!;
    const d1 = await due();
    expect(d1).toMatchObject({
      status: 'DUE_SOON',
      lastDoneKm: 100000,
      lastDoneOn: '2026-06-01',
      lastDoneFromWorkOrder: false,
      dueKm: 120000,
      dueDate: '2026-11-28',
      remainingKm: 800,
      dueBy: 'km',
      workOrder: null,
    });
    // กม./วัน เฉลี่ย 30 วัน = (119,200 − 109,000) ÷ 29.04 วัน ≈ 351.2 → อีก 2 วัน
    expect((d1.vehicle as { avgKmPerDay: number }).avgKmPerDay).toBeCloseTo(351.2, 0);
    expect(d1.effectiveDate).toBe('2026-08-03');
    // ตัวกรองภายใน N วัน / สถานะ
    const soon = (
      await as('viewer').get('/v1/maintenance-schedules/due?status=DUE_SOON').expect(200)
    ).body.data as { plan: { id: string } }[];
    expect(soon.some((x) => x.plan.id === plan.id)).toBe(true);

    // ประเภทงานต้องเป็น PM · แผนของประเภทอื่น 422
    const open = (extra: object = {}) =>
      as('dispatcher')
        .post('/v1/work-orders')
        .send({
          vehicleId: v.id,
          workType: 'PM',
          symptom: 'เปลี่ยนน้ำมันเครื่อง',
          maintenancePlanId: plan.id,
          ...extra,
        });
    expect((await open({ workType: 'BREAKDOWN' })).status).toBe(422);
    const other = (
      await as('owner')
        .post('/v1/maintenance-plans')
        .send({ name: 'ของประเภทอื่น', vehicleTypeId: vt2, intervalDays: 90 })
        .expect(201)
    ).body;
    const wrong = await open({ maintenancePlanId: other.id });
    expect(wrong.status).toBe(422);
    expect(wrong.body.errors[0].code).toBe('plan_not_for_vehicle');

    const w1 = (await open().expect(201)).body;
    expect(w1).toMatchObject({ origin: 'PM', workType: 'PM', maintenancePlan: { id: plan.id } });
    const d2 = await due();
    expect(d2).toMatchObject({ status: 'SCHEDULED', workOrder: { id: w1.id, woNo: w1.woNo } });
    const again = await open();
    expect(again.status).toBe(409);
    expect(again.body.errors[0].code).toBe('pm_already_scheduled');
    // ยกเลิกใบ → กลับเป็นครบกำหนด (ไม่มีใบ)
    await act('dispatcher', w1.id, 'cancel', { reason: 'เปิดซ้ำ ผิดวันนัดอู่' }).expect(200);
    expect(await due()).toMatchObject({ status: 'DUE_SOON', workOrder: null });

    // เปิดใหม่พร้อมเลขไมล์ 121,000 → อนุมัติ (อู่ภายใน) → ซ่อม → เสร็จ → ปิด
    const w2 = (await open({ odometerKm: 121000 }).expect(201)).body;
    await act('approver', w2.id, 'approve', {
      reason: 'ตามแผน PM',
      workshopType: 'INTERNAL',
    }).expect(200);
    await act('dispatcher', w2.id, 'start').expect(200);
    await act('dispatcher', w2.id, 'complete').expect(200);
    await act('dispatcher', w2.id, 'close', { totalAmount: '2800.00' }).expect(200);
    const d3 = await due();
    expect(d3).toMatchObject({
      status: 'OK',
      lastDoneKm: 121000,
      lastDoneOn: '2026-08-01',
      lastDoneFromWorkOrder: true,
      dueKm: 141000,
      workOrder: null,
    });
    const sched = await db.maintenanceSchedule.findMany({
      where: { vehicleId: vid },
      orderBy: { createdAt: 'asc' },
    });
    expect(sched.map((s) => s.status)).toEqual(['DONE']);
    expect(Number(sched[0]!.doneKm)).toBe(121000);
    // บริษัทอื่นไม่เห็นรถคันนี้ในรายการครบกำหนด
    const foreign = (await api(app, otherToken).get('/v1/maintenance-schedules/due').expect(200))
      .body.data;
    expect(foreign).toEqual([]);
    app.get(Clock).set(null);
  });

  it('รถร่วม / ปลดระวาง ไม่มี PM · ไม่อนุมัติใบ PM → ปลดใบกลับ PENDING', async () => {
    const v = await vehicle(vt2);
    const plan = (
      await as('owner')
        .post('/v1/maintenance-plans')
        .send({ name: 'ตรวจระบบทำความเย็น', vehicleTypeId: vt2, intervalDays: 90, leadDays: 7 })
        .expect(201)
    ).body;
    const w = (
      await as('dispatcher')
        .post('/v1/work-orders')
        .send({
          vehicleId: v.id,
          workType: 'PM',
          symptom: 'ตรวจระบบทำความเย็น',
          maintenancePlanId: plan.id,
        })
        .expect(201)
    ).body;
    const reasons = (
      await as('owner').get('/v1/reason-codes?category=WORK_ORDER_REJECT&limit=50').expect(200)
    ).body.data as { id: string }[];
    await act('approver', w.id, 'reject', {
      reasonCodeId: reasons[0]!.id,
      note: 'ยังไม่ถึงรอบจริง เลื่อนไปก่อน',
    }).expect(200);
    const s = await db.maintenanceSchedule.findFirstOrThrow({
      where: { vehicleId: tryDecodeId('vehicle', v.id)! },
    });
    expect(s).toMatchObject({ status: 'PENDING', workOrderId: null });
    // ปลดระวาง → ไม่อยู่ในรายการ
    await db.vehicle.update({
      where: { id: tryDecodeId('vehicle', v.id)! },
      data: { status: 'RETIRED', retiredAt: new Date() },
    });
    const due = (
      await as('viewer').get(`/v1/maintenance-schedules/due?vehicleId=${v.id}`).expect(200)
    ).body.data;
    expect(due).toEqual([]);
  });

  it('กม./วัน: ใน 30 วันมีเลขไมล์ไม่ถึง 2 ค่า → ใช้ 2 ค่าล่าสุด · รถไม่มีเลขไมล์กับงานนับ กม. → odometerMissing (ไม่ใช่ OK เงียบ)', async () => {
    const vtx = (
      await as('owner')
        .post('/v1/vehicle-types')
        .send({ name: '6 ล้อ เลขไมล์', vehicleClass: '6W', payloadKg: 6000, minLicenceClass: 'T2' })
        .expect(201)
    ).body.id;
    const plan = (
      await as('owner')
        .post('/v1/maintenance-plans')
        .send({ name: 'เปลี่ยนไส้กรอง', vehicleTypeId: vtx, intervalKm: 10000 })
        .expect(201)
    ).body;
    const noOdo = await vehicle(vtx);
    const sparse = await vehicle(vtx);
    const sid = tryDecodeId('vehicle', sparse.id)!;
    for (const [km, at] of [
      [50000, '2026-10-01T00:00:00Z'],
      [53000, '2026-10-21T00:00:00Z'],
    ] as const)
      await db.vehicleOdometerReading.create({
        data: { tenantId, vehicleId: sid, readingKm: km, readAt: new Date(at), source: 'MANUAL' },
      });
    await db.vehicle.update({ where: { id: sid }, data: { odometerKm: 53000 } });
    app.get(Clock).set(new Date('2026-12-01T05:00:00Z'));
    const list = (await as('viewer').get('/v1/maintenance-schedules/due?withinDays=14').expect(200))
      .body.data as {
      vehicle: { id: string; avgKmPerDay: number | null };
      plan: { id: string };
      odometerMissing: boolean;
    }[];
    const missing = list.find((x) => x.vehicle.id === noOdo.id && x.plan.id === plan.id);
    expect(missing?.odometerMissing).toBe(true);
    const all = (
      await as('viewer').get(`/v1/maintenance-schedules/due?vehicleId=${sparse.id}`).expect(200)
    ).body.data as { vehicle: { avgKmPerDay: number | null }; odometerMissing: boolean }[];
    // (53,000 − 50,000) ÷ 20 วัน = 150 กม./วัน แม้ไม่มีค่าใน 30 วันล่าสุด
    expect(all[0]!.vehicle.avgKmPerDay).toBe(150);
    app.get(Clock).set(null);
  });

  it('สถิติผู้ขายไม่นับใบที่ไม่อนุมัติ/ยกเลิก', async () => {
    const shop = await vendor();
    const v = await vehicle();
    const w = (
      await as('dispatcher')
        .post('/v1/work-orders')
        .send({
          vehicleId: v.id,
          workType: 'BREAKDOWN',
          symptom: 'ไฟหน้าไม่ติด',
          vendorId: shop.id,
        })
        .expect(201)
    ).body;
    expect(
      (await as('viewer').get(`/v1/vendors/${shop.id}`).expect(200)).body.stats.workOrders,
    ).toBe(1);
    await act('dispatcher', w.id, 'cancel', { reason: 'แจ้งซ้ำกับใบก่อนหน้า' }).expect(200);
    expect(
      (await as('viewer').get(`/v1/vendors/${shop.id}`).expect(200)).body.stats.workOrders,
    ).toBe(0);
  });
});
