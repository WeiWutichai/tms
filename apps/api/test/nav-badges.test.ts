import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tryDecodeId } from '../src/common/ids';
import { requestContext } from '../src/common/request-context';
import { DbService, type Tx } from '../src/db/db.service';
import { EntitlementService } from '../src/modules/entitlements/entitlement.service';
import { OrderIntakeService } from '../src/modules/orders/order-intake.service';
import { createTenantWithDefaults } from '../src/modules/tenants/bootstrap';
import { bangkokToday } from '../src/modules/vehicle-documents/expiry';
import { api, bootApp, platform, tokenFor, truncateAll, validTaxId } from './helpers';

/**
 * D-81 · D68-89 badge งานค้างบน sidebar (docs/03 §1/§4; ต้นแบบ TMS v4 `counts()`) — `GET /v1/me/badges`
 * นับตามนิยามแท็บ/การ์ดของหน้า · เฉพาะเมนูที่ผู้เรียกมีสิทธิ์ + ฟีเจอร์แพ็กเกจเปิด · แยกบริษัท (RLS)
 */
describe('nav badges (D68-89)', () => {
  let app: NestExpressApplication;
  const db = platform();
  let tA: string;
  let tB: string;
  let adminA: string;
  let adminB: string;
  const today = bangkokToday();
  const day = (n: number) =>
    new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const ADDR = { line1: '1 ถ.ทดสอบ', district: 'เมือง', province: 'ชลบุรี', postcode: '20000' };

  beforeAll(async () => {
    await truncateAll();
    app = await bootApp();
    tA = (await createTenantWithDefaults(db, { name: 'บริษัท ก' })).id;
    tB = (await createTenantWithDefaults(db, { name: 'บริษัท ข' })).id;
    await db.tenant.updateMany({ where: { id: { in: [tA, tB] } }, data: { planCode: 'std' } });
    // นิติบุคคลผู้ออกเอกสาร (routing ของ SO ต้องมี)
    const c = await db.company.create({
      data: { tenantId: tA, legalName: 'บริษัท ก จำกัด', taxId: validTaxId(8001) },
    });
    await db.branch.create({
      data: {
        tenantId: tA,
        companyId: c.id,
        branchCode: '00000',
        branchLabel: 'สำนักงานใหญ่',
        address: ADDR,
        isDefaultIssuer: true,
      },
    });
    adminA = await tokenFor(tA);
    adminB = await tokenFor(tB);
  });
  afterAll(async () => {
    await app.close();
    await db.$disconnect();
  });

  const badges = async (token: string) =>
    Object.fromEntries(
      (
        (await api(app, token).get('/v1/me/badges').expect(200)).body.data as {
          key: string;
          count: number;
        }[]
      ).map((b) => [b.key, b.count]),
    );

  it('ผู้ดูแล: ทุกเมนูที่มี badge (เริ่มต้น 0) · นับ SO ค้าง / Rate card รออนุมัติ / เอกสารรถใกล้หมด · บริษัทอื่นไม่เห็น', async () => {
    expect(await badges(adminA)).toEqual({
      plan: 0,
      track: 0,
      exc: 0,
      so: 0,
      bill: 0,
      pay: 0,
      settle: 0,
      adv: 0,
      sub: 0,
      erp: 0,
      fdoc: 0,
      wo: 0,
      acc: 0,
      dvr: 0,
      rate: 0,
    });

    // SO จากต้นทางที่ยังไม่จับคู่ลูกค้า → ค้าง CUSTOMER_UNMAPPED (แท็บ "ยังไม่จับคู่ลูกค้า")
    await app.get(DbService).withTenant(tA, (tx: Tx) =>
      requestContext.run(
        { requestId: randomUUID(), tenantId: tA, actorId: 'user-test', locale: 'th', tx },
        () =>
          app.get(OrderIntakeService).upsertOrder(
            {
              source: 'API',
              externalId: 'EXT-SO-1',
              customer: { externalId: 'NO-SUCH-CUST', text: 'ร้านไม่รู้จัก' },
              requestedDate: today,
              stops: [
                { type: 'PICKUP', siteText: 'คลังต้นทาง' },
                { type: 'DELIVERY', siteText: 'ปลายทาง' },
              ],
            },
            tx,
          ),
      ),
    );

    // Rate card ร่าง (รออนุมัติ)
    const site = async (name: string) =>
      (
        await api(app, adminA)
          .post('/v1/customer-sites')
          .send({ name, kind: 'DROPOFF', address: ADDR })
          .expect(201)
      ).body.id as string;
    const [a, b] = [await site('ต้นทาง ก'), await site('ปลายทาง ก')];
    const cust = (
      await api(app, adminA)
        .post('/v1/customers')
        .send({ legalName: 'บจก. ลูกค้า ก', taxId: validTaxId(8101) })
        .expect(201)
    ).body.id as string;
    const vt = (
      (await api(app, adminA).get('/v1/vehicle-types?limit=50').expect(200)).body.data as {
        id: string;
        code: string;
      }[]
    ).find((x) => x.code === '6W')!.id;
    await api(app, adminA)
      .post('/v1/rate-cards')
      .send({
        customerId: cust,
        originId: a,
        destinationId: b,
        vehicleTypeId: vt,
        validFrom: day(-1),
        pricingModel: 'PER_TRIP',
        sellRate: '5000',
      })
      .expect(201);

    // เอกสารรถ: หมดใน 10 วัน (นับ) · หมดใน 90 วัน (ไม่นับ)
    const v = (
      await api(app, adminA)
        .post('/v1/vehicles')
        .send({ plate: '70-1234', plateProvince: 'TH-20', vehicleTypeId: vt, ownership: 'OWN' })
        .expect(201)
    ).body.id as string;
    for (const [docType, n] of [
      ['INSURANCE', 10],
      ['COMPULSORY_ACT', 90],
    ] as const)
      await db.vehicleDocument.create({
        data: {
          tenantId: tA,
          vehicleId: tryDecodeId('vehicle', v)!,
          docType,
          startsOn: new Date(`${day(-300)}T00:00:00Z`),
          expiresOn: new Date(`${day(n)}T00:00:00Z`),
        },
      });

    // ST8-T12 คิวเชื่อมระบบบัญชี: นับเฉพาะเนื้อหาเอกสารไม่ตรงที่ยังเปิด (MONEY/FIELD) — ไม่นับที่ยอมรับแล้ว / INFO / ยอดรับชำระ
    const con = await db.connector.create({
      data: { tenantId: tA, adapterKey: 'demo', status: 'PAUSED', taxDocumentOwner: 'TMS' },
    });
    const rec = (diff: object, severity: 'MONEY' | 'FIELD' | 'INFO', ack = false) =>
      db.reconcileResult.create({
        data: {
          tenantId: tA,
          connectorId: con.id,
          entityType: 'INVOICE',
          localId: randomUUID(),
          runAt: new Date(),
          source: 'NIGHTLY',
          localSnapshot: {},
          remoteSnapshot: {},
          diff,
          diffHash: randomUUID().replace(/-/g, '').padEnd(64, '0'),
          result: severity === 'INFO' ? 'ERP_UNREACHABLE' : 'MISMATCH',
          severity,
          lastSeenAt: new Date(),
          ...(ack
            ? { acknowledgedAt: new Date(), acknowledgedBy: 'u', ackReason: 'ยอมรับแล้วทดสอบ' }
            : {}),
        },
      });
    await rec({ check: 'DOCUMENT', code: 'content_mismatch' }, 'MONEY');
    await rec({ check: 'DOCUMENT', code: 'content_mismatch' }, 'FIELD', true);
    await rec({ check: 'DOCUMENT', code: 'erp_unreachable' }, 'INFO');
    await rec({ check: 'PAYMENT_STATUS', code: 'remote_less_than_tms' }, 'MONEY');

    // PO #86 (24 พ.ย. 2569): + แท็บล้มเหลวของคิว (ต้องมีคนทำ) ของ connector ที่ยังเชื่อม — ไม่นับรอคิว / connector ที่ยกเลิกแล้ว
    const off = await db.connector.create({
      data: {
        tenantId: tA,
        adapterKey: 'demo',
        status: 'DISCONNECTED',
        disconnectedAt: new Date(),
        taxDocumentOwner: 'TMS',
      },
    });
    const cmd = (targetId: string, status: 'FAILED_FINAL' | 'PENDING') => {
      const localId = randomUUID();
      return db.integrationOutbox.create({
        data: {
          tenantId: tA,
          kind: 'ADAPTER',
          sink: 'erp',
          targetId,
          operation: 'PUSH_INVOICE',
          entityType: 'invoice',
          localId,
          serializeKey: `erp:${targetId}:t:${localId}`,
          idempotencyKey: `badge-${localId}`,
          status,
          errorClass: status === 'FAILED_FINAL' ? 'VALIDATION' : null,
          lastError: status === 'FAILED_FINAL' ? { code: 'invalid_payload' } : undefined,
        },
      });
    };
    await cmd(con.id, 'FAILED_FINAL');
    await cmd(con.id, 'PENDING');
    await cmd(off.id, 'FAILED_FINAL');

    const got = await badges(adminA);
    expect(got).toMatchObject({ so: 1, rate: 1, fdoc: 1, exc: 0, pay: 0, erp: 2 });
    // ใบเดียวมีทั้งสองเหตุ (ลูกค้า + สถานที่) → แท็บ SO นับทั้งสองแท็บ แต่ badge นับใบเดียว
    const sum = (await api(app, adminA).get('/v1/orders/summary').expect(200)).body;
    expect([sum.locationUnmapped, sum.customerUnmapped]).toEqual([1, 1]);
    // บริษัทอื่นไม่เห็น (RLS)
    expect(await badges(adminB)).toMatchObject({ so: 0, rate: 0, fdoc: 0, erp: 0 });
  });

  it('review q86 M1: badge erp นับแท็บล้มเหลวของทุก connector ที่ยังเชื่อม (หลายขอบเขตนิติบุคคล) — ไม่ใช่เฉพาะตัวที่หน้าแสดง', async () => {
    const before = (await badges(adminA)).erp!;
    const company = await db.company.findFirstOrThrow({ where: { tenantId: tA } });
    // connector ที่ 2 ที่ยังเชื่อม (ขอบเขตนิติบุคคล — ตัวแรกเป็นขอบเขต "ทุกนิติบุคคล")
    const second = await db.connector.create({
      data: {
        tenantId: tA,
        companyId: company.id,
        adapterKey: 'demo',
        status: 'ERROR',
        taxDocumentOwner: 'TMS',
      },
    });
    const live = await db.connector.count({
      where: { tenantId: tA, status: { not: 'DISCONNECTED' } },
    });
    expect(live).toBe(2);
    for (const status of ['FAILED_FINAL', 'FAILED_FINAL', 'PENDING'] as const) {
      const localId = randomUUID();
      await db.integrationOutbox.create({
        data: {
          tenantId: tA,
          kind: 'ADAPTER',
          sink: 'erp',
          targetId: second.id,
          operation: 'PUSH_INVOICE',
          entityType: 'invoice',
          localId,
          serializeKey: `erp:${second.id}:t:${localId}`,
          idempotencyKey: `badge2-${localId}`,
          status,
          errorClass: status === 'FAILED_FINAL' ? 'TRANSIENT' : null,
          lastError: status === 'FAILED_FINAL' ? { code: 'unreachable' } : undefined,
        },
      });
    }
    // ล้มเหลว 2 ของ connector ที่ 2 บวกเพิ่ม (รอคิวไม่นับ) — ของ connector แรกยังนับอยู่
    expect((await badges(adminA)).erp).toBe(before + 2);
    expect(before).toBeGreaterThanOrEqual(2);
  });

  it('เฉพาะเมนูที่มีสิทธิ์: orders:read → so อย่างเดียว · master:read → fdoc + rate · ไม่มีสิทธิ์ใดเลย = ว่าง', async () => {
    expect(Object.keys(await badges(await tokenFor(tA, 'orders:read', 'u-o')))).toEqual(['so']);
    expect(Object.keys(await badges(await tokenFor(tA, 'master:read', 'u-m')))).toEqual([
      'fdoc',
      'rate',
    ]);
    expect(
      Object.keys(await badges(await tokenFor(tA, 'invoices:read settlements:read', 'u-i'))),
    ).toEqual(['bill', 'pay', 'settle']);
    // P2D-ST5-T04 เงินเบิกคนขับ = cash-advances:read (ฟีเจอร์ settle เดียวกับ Settlement)
    expect(Object.keys(await badges(await tokenFor(tA, 'cash-advances:read', 'u-a')))).toEqual([
      'adv',
    ]);
    expect(Object.keys(await badges(await tokenFor(tA, 'integrations:read', 'u-n')))).toEqual([
      'erp',
    ]);
    // จ่ายงานรถร่วม (24 พ.ย. 2569) = trips:read เหมือนกระดาน/ข้อยกเว้น
    expect(Object.keys(await badges(await tokenFor(tA, 'trips:read', 'u-t')))).toEqual([
      'plan',
      'track', // P2D-ST6-T05 ติดตามรถ (แพ็กเกจมี track)
      'exc',
      'sub',
    ]);
    expect(await badges(await tokenFor(tA, 'reports.ops:read', 'u-r'))).toEqual({});
  });

  it('ฟีเจอร์แพ็กเกจปิด (Starter: ไม่มี fleet · settle/sub เป็นฟีเจอร์พื้นฐาน R-07) → ไม่มี badge ของเมนูนั้น · ไม่ login → 401', async () => {
    await db.tenant.update({ where: { id: tB }, data: { planCode: 'start' } });
    app.get(EntitlementService).invalidate(tB);
    const keys = Object.keys(await badges(adminB));
    expect(keys).not.toContain('fdoc');
    expect(keys).not.toContain('track'); // Starter ไม่มีโมดูลติดตามรถ
    expect(keys).toContain('settle');
    expect(keys).toContain('adv');
    expect(keys).toContain('sub');
    expect(keys).toContain('so');
    await api(app).get('/v1/me/badges').expect(401);
  });
});
