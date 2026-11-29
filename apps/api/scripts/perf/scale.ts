/**
 * P1-ST6-T06 ทดสอบขนาด 100 tenant / ~50,000 ใบสั่งต่อเดือน + cron ของเฟส 1 — รันผ่าน `pnpm --filter @tms/api perf scale`
 *
 *   scale-seed  ต่อจาก `perf seed` (tenant แม่แบบ 1 ราย ผ่าน API จริง) → เพิ่ม tenant เป็น 100 ราย + ข้อมูลเฟส 1
 *   scale-run   (1) cron ของเฟส 1 ทุกตัว 2 รอบ (กลางเดือน 30 พ.ย. 10:00 · สิ้นเดือน 1 ธ.ค. 09:00 เวลาไทย) วัดเวลาต่อ cron + รวม
 *               (2) fairness: เวลาปิดยอดต่อ tenant (รายใหญ่ไม่ขวางรายเล็ก) + คิว job round-robin (รายใหญ่ 1,000 งานค้าง)
 *               (3) endpoint เฟส 1 (billing / usage / Console) เทียบ spec/11 §8 NFR-703/704 ผ่าน HTTP จริง (API process แยก)
 *
 * ปริมาณ (ข้อมูลสมมติทั้งหมด — ชื่อขึ้นต้น "ทดสอบขนาด"): ดู SCALE ด้านล่าง
 * ข้อจำกัด (บันทึกในรายงาน plan/sign-offs/p1-st6-t06-scale-local.md): แถวงานของ tenant ที่ clone ยังอ้างลูกค้า/จุดรับส่ง/ประเภทรถ/หน่วย
 * ของ tenant แม่แบบ (FK ไม่ผูก tenant — ไม่มีผลกับ cron/endpoint ที่วัด) · รถ clone ต่อ tenant (เที่ยวผูกรถของ tenant ตัวเอง)
 */
import 'reflect-metadata';
import { spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream, mkdirSync, writeFileSync } from 'node:fs';
import { arch, cpus, platform, release, totalmem } from 'node:os';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { PrismaClient } from '@prisma/client';
import {
  API_PORT,
  BASE,
  PERF_DIR,
  assertPerfDb,
  client,
  load,
  ok,
  readState,
  sleep,
  stats,
  type Call,
} from './lib';

/* eslint-disable @typescript-eslint/no-require-imports */
const { tryDecodeId, encodeId } = require('../../src/common/ids');
/* eslint-enable @typescript-eslint/no-require-imports */

const API_DIR = resolve(__dirname, '../..');
const args = process.argv.slice(2);
const flag = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];

/** ขนาด (แก้ที่นี่ที่เดียว) — รวม ≈ 50,000 ใบสั่ง/เดือน กระจายไม่เท่ากัน */
export const SCALE = {
  tenants: 100,
  /** ใบสั่งต่อเดือนตามกลุ่ม: รายใหญ่ 3 (รวม tenant แม่แบบ) · กลาง 12 · เล็ก 85 (50–280 ตามลำดับ) */
  big: { count: 3, orders: 6000, vehicles: 200, users: 30, plan: 'biz' },
  medium: { count: 12, orders: 1500, vehicles: 60, users: 10, plan: 'std' },
  small: { count: 85, vehicles: 15, users: 3, plan: 'start' },
  /** เดือนที่สร้างข้อมูลงาน (ต.ค. = ย้อนหลัง ปิดงานแล้ว · พ.ย. = เดือนที่ cron ปิดยอด) */
  months: ['2026-10', '2026-11'],
  /** ใบแจ้งหนี้ของลูกค้า tenant = ใบสั่ง / 10 ต่อเดือน · job ประวัติ (DONE) = ใบละ 1 งาน */
  ordersPerInvoice: 10,
} as const;
const smallOrders = (i: number) => 50 + ((i * 37) % 231); // 50..280 เฉลี่ย ≈ 165

type Scenario =
  | 'active'
  | 'overdue'
  | 'trial_selected'
  | 'trial_expired'
  | 'trial'
  | 'service_until'
  | 'cancel_at_end';
interface Plan {
  k: number;
  id: string;
  tier: 'big' | 'medium' | 'small';
  orders: number;
  vehicles: number;
  users: number;
  plan: string;
  scenario: Scenario;
}

/** สถานการณ์ต่อ tenant (k = 0..99, 0 = tenant แม่แบบ) */
function scenarioOf(k: number): Scenario {
  if (k < 70) return 'active';
  if (k < 82) return 'overdue';
  if (k < 86) return 'trial_selected';
  if (k < 90) return 'trial_expired';
  if (k < 96) return 'trial';
  if (k < 98) return 'service_until';
  return 'cancel_at_end';
}
/** รายใหญ่/กลางกระจายไว้ทั้งต้น กลาง ท้ายลำดับการสร้าง (cron วนตาม created_at — รายใหญ่ไม่ได้อยู่หัวแถวเสมอ) */
function tierOf(k: number): Plan['tier'] {
  if (k === 0 || k === 40 || k === 75) return 'big';
  if (k % 8 === 3) return 'medium';
  return 'small';
}

const bkk = (s: string) => new Date(`${s}+07:00`);
const log0 = Date.now();
const log = (m: string) => console.log(`[scale +${((Date.now() - log0) / 1000).toFixed(1)}s] ${m}`);

// ═════════════════════════════ seed ═════════════════════════════
async function seed() {
  assertPerfDb();
  const s = readState();
  const owner = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
  const plat = new PrismaClient({
    datasources: { db: { url: process.env.PLATFORM_DATABASE_URL } },
  });
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { createTenantWithDefaults } = require('../../src/modules/tenants/bootstrap');
  /* eslint-enable @typescript-eslint/no-require-imports */
  const already = await owner.tenant.count({ where: { name: { startsWith: 'ทดสอบขนาด' } } });
  if (already) throw new Error('scale-seed: มีข้อมูล scale แล้ว — รัน "perf seed" ใหม่ก่อน');

  // ---------- tenant 100 ราย ----------
  const plans: Plan[] = [];
  let ci = 0;
  for (let k = 0; k < SCALE.tenants; k++) {
    const tier = tierOf(k);
    const scenario = scenarioOf(k);
    const id =
      k === 0
        ? s.tenantId
        : (
            await createTenantWithDefaults(plat, {
              name: `ทดสอบขนาด ${String(k).padStart(3, '0')} จำกัด`,
              status: scenario.startsWith('trial') ? 'TRIALING' : 'ACTIVE',
            })
          ).id;
    const t = tier === 'small' ? SCALE.small : SCALE[tier];
    plans.push({
      k,
      id,
      tier,
      orders: tier === 'small' ? smallOrders(++ci) : (t as typeof SCALE.big).orders,
      vehicles: t.vehicles,
      users: t.users,
      plan: t.plan,
      scenario,
    });
  }
  log(`tenant ${plans.length} ราย`);
  const T0 = s.tenantId;
  await owner.$executeRawUnsafe(
    `UPDATE tenant SET name = 'ทดสอบขนาด 000 (แม่แบบ) จำกัด' WHERE id = $1::uuid`,
    T0,
  );

  // ---------- สถานะ + subscription + แพ็กเกจ + วันสร้าง ----------
  for (const p of plans) {
    const created = new Date(Date.parse('2026-05-01T03:00:00Z') + p.k * 86_400_000);
    await owner.$executeRawUnsafe(
      `UPDATE tenant SET plan_code = $2, created_at = $3, status = $4::tenant_status WHERE id = $1::uuid`,
      p.id,
      p.plan,
      created,
      p.scenario.startsWith('trial') ? 'TRIALING' : 'ACTIVE',
    );
    const trialEnds =
      p.scenario === 'trial_selected' || p.scenario === 'trial_expired'
        ? bkk(`2026-11-${String(18 + (p.k % 10)).padStart(2, '0')}T10:00:00`)
        : p.scenario === 'trial'
          ? bkk('2026-12-15T10:00:00')
          : new Date(created.getTime() + 30 * 86_400_000);
    const trial = p.scenario.startsWith('trial');
    await owner.subscription.update({
      where: { tenantId: p.id },
      data: {
        status: trial ? 'trialing' : 'active',
        // ลูกค้าที่จ่ายแล้วไม่มีวันหมดทดลอง (ไม่งั้น = เลยวันใช้งานได้ถึง ทาง trial — P1-ST3-T09)
        trialEndsAt: trial ? trialEnds : null,
        planSelectedAt: p.scenario === 'trial_selected' || !trial ? created : null,
        currentPeriodStart: trial ? created : bkk('2026-11-01T00:00:00'),
        currentPeriodEnd: trial ? trialEnds : bkk('2026-12-01T00:00:00'),
        cancelAtPeriodEnd: p.scenario === 'cancel_at_end',
        cancelRequestedAt: p.scenario === 'cancel_at_end' ? bkk('2026-11-20T10:00:00') : null,
        cancelReason: p.scenario === 'cancel_at_end' ? 'ข้อมูลทดสอบขนาด' : null,
        serviceUntil: p.scenario === 'service_until' ? new Date('2026-11-25T00:00:00Z') : null,
      },
    });
  }
  log('สถานะ/แพ็กเกจ/subscription');

  // ---------- ผู้ใช้ (owner + ผู้ใช้อื่น) ----------
  for (const p of plans) {
    if (p.k === 0) continue; // tenant แม่แบบมีผู้ใช้ viewer จาก perf seed แล้ว
    const role = await owner.role.findFirstOrThrow({ where: { tenantId: p.id, code: 'owner' } });
    const users = await owner.appUser.createManyAndReturn({
      data: Array.from({ length: p.users }, (_, i) => ({
        tenantId: p.id,
        email: `scale-${p.k}-${i}@perf.test`,
        name: `ผู้ใช้ทดสอบขนาด ${p.k}-${i}`,
        status: 'ACTIVE' as const,
      })),
    });
    await owner.userRole.create({
      data: { tenantId: p.id, userId: users[0]!.id, roleId: role.id },
    });
  }
  const r0 = await owner.role.findFirstOrThrow({ where: { tenantId: T0, code: 'owner' } });
  const u0 = await owner.appUser.create({
    data: {
      tenantId: T0,
      email: 'scale-0-owner@perf.test',
      name: 'เจ้าของแม่แบบ',
      status: 'ACTIVE',
    },
  });
  await owner.userRole.create({ data: { tenantId: T0, userId: u0.id, roleId: r0.id } });
  log('ผู้ใช้');

  // ---------- ใบแจ้งหนี้ค่าบริการ (platform_invoice) ----------
  const inv: object[] = [];
  for (const p of plans) {
    if (p.scenario.startsWith('trial')) continue;
    const total = p.plan === 'biz' ? '16050.00' : p.plan === 'std' ? '5350.00' : '2140.00';
    const sub = (Number(total) / 1.07).toFixed(2);
    const vat = (Number(total) - Number(sub)).toFixed(2);
    for (const m of ['2026-10', '2026-11']) {
      const overdueNow = m === '2026-11' && p.scenario === 'overdue';
      // ค้างชำระ: วันครบกำหนดกระจาย 5 ต.ค. – 25 พ.ย. (เดินถึง past_due / read_only / suspended ตามจำนวนวัน)
      const due = overdueNow
        ? new Date(Date.UTC(2026, 9, 5 + (p.k - 70) * 4))
        : new Date(`${m}-15T00:00:00Z`);
      const issue = new Date(due.getTime() - 10 * 86_400_000);
      inv.push({
        tenantId: p.id,
        number: `INV-SC-${p.k}-${m}`,
        period: m,
        issueDate: issue,
        dueDate: due,
        subtotal: sub,
        vatAmount: vat,
        total,
        status: overdueNow ? 'open' : 'paid',
        paidAmount: overdueNow ? '0' : total,
        paidAt: overdueNow ? null : new Date(due.getTime() - 86_400_000),
        createdAt: new Date(issue.getTime() + 3 * 3600_000),
      });
    }
  }
  await owner.platformInvoice.createMany({ data: inv as any });
  log(`ใบแจ้งหนี้ค่าบริการ ${inv.length} ใบ`);

  // ---------- งาน (bulk clone จากแม่แบบของ perf seed) ----------
  const uuid = (kind: string, id: string): string => tryDecodeId(kind, id);
  const T = {
    so: uuid('salesOrder', s.template.orderId),
    dord: uuid('deliveryOrder', s.template.deliveryOrderId),
    trip: uuid('trip', s.template.tripId),
    inv: uuid('invoice', s.template.invoiceId),
  };
  const vehicles = s.vehicles.map((v) => uuid('vehicle', v));
  const tStart = Date.now();
  await owner.$transaction(
    async (tx) => {
      const x = (sql: string, ...p: unknown[]) => tx.$executeRawUnsafe(sql, ...p);
      await x(`SET LOCAL session_replication_role = replica`);
      await x(`CREATE FUNCTION pg_temp.sid(uuid, uuid, int) RETURNS uuid LANGUAGE sql IMMUTABLE
               AS $$ SELECT md5($1::text || '#s' || $2::text || '#' || $3::text)::uuid $$`);
      // รถ: tenant แม่แบบใช้รถเดิม · tenant อื่น clone รถ V คันแรกของแม่แบบ (ทะเบียนเดิม — unique ต่อ tenant)
      await x(
        `CREATE TEMP TABLE sc_t ON COMMIT DROP AS
         SELECT * FROM jsonb_to_recordset($1::jsonb) AS r(k int, id uuid, orders int, vehicles int, scenario text)`,
        JSON.stringify(
          plans.map((p) => ({
            k: p.k,
            id: p.id,
            orders: p.orders,
            vehicles: p.vehicles,
            scenario: p.scenario,
          })),
        ),
      );
      await x(
        `CREATE TEMP TABLE sc_v ON COMMIT DROP AS
         SELECT t.id AS tenant_id, v.ord,
                CASE WHEN t.id = $2::uuid THEN v.vid ELSE md5(v.vid::text || '#v' || t.id::text)::uuid END AS vehicle_id,
                v.vid AS template_id
           FROM sc_t t CROSS JOIN unnest($1::uuid[]) WITH ORDINALITY AS v(vid, ord)
          WHERE v.ord <= t.vehicles`,
        vehicles,
        T0,
      );
      await x(
        `INSERT INTO vehicle
         SELECT r.* FROM vehicle s JOIN sc_v m ON m.template_id = s.id AND m.tenant_id <> $1::uuid
          CROSS JOIN LATERAL jsonb_populate_record(NULL::vehicle, to_jsonb(s) || jsonb_build_object(
            'id', m.vehicle_id, 'tenant_id', m.tenant_id, 'external_id', NULL)) r`,
        T0,
      );
      // แผนต่อใบสั่ง: tenant × เดือน × n (ต.ค. ปิดงานครบ · พ.ย. 70% ส่งบัญชีแล้ว 10% รอหลักฐาน 10% กำลังวิ่ง 10% วางแผน)
      await x(
        `CREATE TEMP TABLE sc_n ON COMMIT DROP AS
         WITH g AS (
           SELECT t.id AS tenant_id, t.k, mo.m, n, t.vehicles,
                  row_number() OVER () AS gn,
                  (mo.m || '-01')::date AS m0,
                  extract(day FROM ((mo.m || '-01')::date + interval '1 month' - interval '1 day'))::int AS days,
                  t.orders
             FROM sc_t t CROSS JOIN unnest($1::text[]) AS mo(m) CROSS JOIN LATERAL generate_series(1, t.orders) n)
         SELECT g.tenant_id, g.k, g.m, g.n, g.gn,
                CASE WHEN g.m < '2026-11' THEN 'BILLED'
                     ELSE (ARRAY['PLANNED','DISPATCHED','POD_PENDING','BILLED','BILLED','BILLED','BILLED',
                                 'BILLED','BILLED','BILLED'])[1 + g.n % 10] END AS cls,
                v.vehicle_id, vt.plate,
                g.m0 + ((g.n * 7) % g.days) AS d,
                ((g.m0 + ((g.n * 7) % g.days))::timestamp + interval '1 hour' + (g.n % 600) * interval '1 minute')
                  AT TIME ZONE 'Asia/Bangkok' AS at
           FROM g
           JOIN sc_v v ON v.tenant_id = g.tenant_id AND v.ord = 1 + (g.n % g.vehicles)
           JOIN vehicle vt ON vt.id = v.template_id`,
        SCALE.months,
      );
      await x(`ALTER TABLE sc_n ADD COLUMN done boolean, ADD COLUMN released boolean`);
      await x(
        `UPDATE sc_n SET done = cls NOT IN ('PLANNED','DISPATCHED'), released = cls = 'BILLED'`,
      );
      await x('CREATE UNIQUE INDEX ON sc_n (gn)');
      const tag = `'S' || p.k || '-' || replace(p.m, '-', '') || '-' || lpad(p.n::text, 5, '0')`;
      const clone = (table: string, where: string, patch: string, ...p: unknown[]) =>
        x(
          `INSERT INTO "${table}"
           SELECT r.* FROM "${table}" s CROSS JOIN sc_n p
            CROSS JOIN LATERAL jsonb_populate_record(NULL::"${table}", to_jsonb(s) || jsonb_build_object('tenant_id', p.tenant_id) || ${patch}) r
           WHERE ${where}`,
          ...p,
        );
      await clone(
        'sales_order',
        's.id = $1::uuid',
        `jsonb_build_object('id', pg_temp.sid(s.id, p.tenant_id, p.gn::int), 'so_no', 'SO-' || ${tag},
           'external_id', NULL, 'requested_date', p.d,
           'status', CASE p.cls WHEN 'PLANNED' THEN 'PLANNED' WHEN 'DISPATCHED' THEN 'IN_TRANSIT' ELSE 'DELIVERED' END,
           'updated_at', p.at, 'created_at', p.at - INTERVAL '1 day')`,
        T.so,
      );
      for (const t of ['sales_order_stop', 'sales_order_line', 'sales_order_charge'])
        await clone(
          t,
          's.sales_order_id = $1::uuid',
          `jsonb_build_object('id', pg_temp.sid(s.id, p.tenant_id, p.gn::int),
             'sales_order_id', pg_temp.sid(s.sales_order_id, p.tenant_id, p.gn::int))`,
          T.so,
        );
      await clone(
        'trip',
        's.id = $1::uuid',
        `jsonb_build_object('id', pg_temp.sid(s.id, p.tenant_id, p.gn::int), 'trip_no', 'TR-' || ${tag},
           'trip_date', p.d, 'vehicle_id', p.vehicle_id, 'vehicle_plate_snapshot', p.plate,
           'status', CASE p.cls WHEN 'PLANNED' THEN 'ASSIGNED' WHEN 'DISPATCHED' THEN 'IN_PROGRESS' ELSE 'COMPLETED' END,
           'dispatched_at', CASE WHEN p.cls = 'PLANNED' THEN NULL ELSE p.at END,
           'completed_at', CASE WHEN p.done THEN p.at + INTERVAL '4 hours' ELSE NULL END,
           'updated_at', p.at, 'created_at', p.at - INTERVAL '1 day')`,
        T.trip,
      );
      await clone(
        'trip_stop',
        's.trip_id = $1::uuid',
        `jsonb_build_object('id', pg_temp.sid(s.id, p.tenant_id, p.gn::int),
           'trip_id', pg_temp.sid(s.trip_id, p.tenant_id, p.gn::int), 'last_event_id', NULL)
         || CASE WHEN p.done THEN '{}'::jsonb
                 ELSE '{"status":"PENDING","arrived_at":null,"departed_at":null,"outcome":null,"pod":null}'::jsonb END`,
        T.trip,
      );
      await clone(
        'delivery_order',
        's.id = $1::uuid',
        `jsonb_build_object('id', pg_temp.sid(s.id, p.tenant_id, p.gn::int), 'do_no', 'DO-' || ${tag},
           'do_date', p.d, 'sales_order_id', pg_temp.sid(s.sales_order_id, p.tenant_id, p.gn::int),
           'trip_id', pg_temp.sid(s.trip_id, p.tenant_id, p.gn::int),
           'trip_stop_id', pg_temp.sid(s.trip_stop_id, p.tenant_id, p.gn::int),
           'pickup_trip_stop_id', pg_temp.sid(s.pickup_trip_stop_id, p.tenant_id, p.gn::int), 'public_token_hash', NULL,
           'status', CASE p.cls WHEN 'PLANNED' THEN 'PLANNED' WHEN 'DISPATCHED' THEN 'DISPATCHED'
                                WHEN 'POD_PENDING' THEN 'POD_PENDING' ELSE 'BILLED' END,
           'pod_status', CASE WHEN p.cls IN ('PLANNED', 'DISPATCHED', 'POD_PENDING') THEN 'NONE' ELSE s.pod_status END,
           'billing_status', CASE WHEN p.cls = 'BILLED' THEN 'INVOICED' ELSE 'UNBILLED' END,
           'invoiced_at', CASE WHEN p.cls = 'BILLED' THEN p.at + INTERVAL '5 hours' ELSE NULL END,
           'released_at', CASE WHEN p.released THEN p.at + INTERVAL '4 hours' ELSE NULL END,
           'released_by', CASE WHEN p.released THEN s.released_by ELSE NULL END,
           'updated_at', p.at, 'created_at', p.at - INTERVAL '1 day')`,
        T.dord,
      );
      await clone(
        'delivery_order_line',
        's.delivery_order_id = $1::uuid',
        `jsonb_build_object('id', pg_temp.sid(s.id, p.tenant_id, p.gn::int),
           'delivery_order_id', pg_temp.sid(s.delivery_order_id, p.tenant_id, p.gn::int),
           'sales_order_line_id', pg_temp.sid(s.sales_order_line_id, p.tenant_id, p.gn::int))`,
        T.dord,
      );
      await clone(
        'revenue_line',
        's.sales_order_id = $1::uuid',
        `jsonb_build_object('id', pg_temp.sid(s.id, p.tenant_id, p.gn::int),
           'sales_order_id', pg_temp.sid(s.sales_order_id, p.tenant_id, p.gn::int),
           'delivery_order_id', pg_temp.sid(s.delivery_order_id, p.tenant_id, p.gn::int),
           'source_id', pg_temp.sid(s.source_id, p.tenant_id, p.gn::int), 'updated_at', p.at)`,
        T.so,
      );
      // ใบแจ้งหนี้ของลูกค้า tenant: ใบสั่ง/10 ต่อเดือน (ISSUED 40% · PAID 60%) + บรรทัดที่เพิ่มเอง 1 บรรทัด
      await x(
        `CREATE TEMP TABLE sc_i ON COMMIT DROP AS
         SELECT p.tenant_id, p.k, p.m, p.n / ${SCALE.ordersPerInvoice} AS i, p.gn, p.d, p.at,
                CASE WHEN (p.n / ${SCALE.ordersPerInvoice}) % 5 < 2 THEN 'ISSUED' ELSE 'PAID' END AS st
           FROM sc_n p WHERE p.n % ${SCALE.ordersPerInvoice} = 0`,
      );
      await x(
        `INSERT INTO invoice
         SELECT r.* FROM invoice s CROSS JOIN sc_i p
          CROSS JOIN LATERAL jsonb_populate_record(NULL::invoice, to_jsonb(s) || jsonb_build_object(
            'id', pg_temp.sid(s.id, p.tenant_id, p.gn::int), 'tenant_id', p.tenant_id, 'status', p.st,
            'pdf_document_id', NULL,
            'invoice_no', 'INV-S' || p.k || '-' || replace(p.m, '-', '') || '-' || lpad(p.i::text, 5, '0'),
            'issue_date', p.d, 'due_date', p.d + 30, 'issued_at', p.at + INTERVAL '6 hours',
            'paid_amount', CASE p.st WHEN 'PAID' THEN s.total_amount ELSE 0 END,
            'overdue_at', NULL, 'external_id', NULL,
            'updated_at', p.at + INTERVAL '6 hours', 'created_at', p.at + INTERVAL '5 hours')) r
         WHERE s.id = $1::uuid`,
        T.inv,
      );
      await x(
        `INSERT INTO invoice_line
         SELECT r.* FROM invoice_line s CROSS JOIN sc_i p
          CROSS JOIN LATERAL jsonb_populate_record(NULL::invoice_line, to_jsonb(s) || jsonb_build_object(
            'id', pg_temp.sid(s.id, p.tenant_id, p.gn::int), 'tenant_id', p.tenant_id,
            'invoice_id', pg_temp.sid(s.invoice_id, p.tenant_id, p.gn::int), 'line_no', 1,
            'delivery_order_id', NULL, 'revenue_line_id', NULL, 'is_user_added', true, 'do_anchor', false)) r
         WHERE s.id = (SELECT l.id FROM invoice_line l WHERE l.invoice_id = $1::uuid ORDER BY l.line_no LIMIT 1)`,
        T.inv,
      );
      // ประวัติ job (SUCCEEDED): ใบละ 1 งาน (render PDF) — ทำให้คิว round-robin เจอประวัติขนาดจริง
      await x(
        `INSERT INTO job (id, tenant_id, type, status, payload, attempts, max_attempts, run_at, started_at, finished_at,
                          created_at, updated_at)
         SELECT md5('job#' || p.gn)::uuid, p.tenant_id, 'perf.history', 'SUCCEEDED', '{}'::jsonb, 1, 3,
                p.at + INTERVAL '6 hours', p.at + INTERVAL '6 hours', p.at + INTERVAL '6 hours 2 seconds',
                p.at + INTERVAL '6 hours', p.at + INTERVAL '6 hours'
           FROM sc_i p`,
      );
      await x(`SET LOCAL session_replication_role = origin`);
    },
    { timeout: 1_800_000, maxWait: 10_000 },
  );
  log(`bulk งาน ${((Date.now() - tStart) / 1000).toFixed(1)} วิ`);
  // สถิติก่อนนับรถ active (แผนของฟังก์ชันนับต้องเห็นขนาดตารางจริง)
  await owner.$executeRawUnsafe('ANALYZE');
  // รถ active (trigger ถูกข้ามตอน bulk) — นับใหม่ทั้งเดือนด้วยฟังก์ชันเดียวกับ migration 0190
  for (const m of SCALE.months) {
    const t = Date.now();
    const [r] = await owner.$queryRawUnsafe<{ n: number }[]>(
      `SELECT tms_active_vehicle_recount_all($1) AS n`,
      m,
    );
    log(`นับรถ active ${m}: ${r!.n} คู่ (${((Date.now() - t) / 1000).toFixed(1)} วิ)`);
  }
  await owner.$executeRawUnsafe('ANALYZE');
  const counts = await owner.$queryRawUnsafe<{ t: string; n: bigint }[]>(
    `SELECT 'tenant' t, count(*) n FROM tenant UNION ALL SELECT 'sales_order', count(*) FROM sales_order
     UNION ALL SELECT 'delivery_order', count(*) FROM delivery_order UNION ALL SELECT 'trip', count(*) FROM trip
     UNION ALL SELECT 'invoice', count(*) FROM invoice UNION ALL SELECT 'vehicle', count(*) FROM vehicle
     UNION ALL SELECT 'job', count(*) FROM job UNION ALL SELECT 'active_vehicle_usage', count(*) FROM active_vehicle_usage
     UNION ALL SELECT 'platform_invoice', count(*) FROM platform_invoice UNION ALL SELECT 'app_user', count(*) FROM app_user`,
  );
  log(`รวม: ${counts.map((c) => `${c.t} ${c.n}`).join(' · ')}`);
  const perMonth = await owner.$queryRawUnsafe<
    { m: string; n: bigint; tenants: bigint; maxn: bigint }[]
  >(
    `SELECT to_char(created_at AT TIME ZONE 'Asia/Bangkok' + interval '1 day', 'YYYY-MM') m, count(*) n,
            count(DISTINCT tenant_id) tenants, max(c) maxn
       FROM (SELECT tenant_id, created_at, count(*) OVER (PARTITION BY tenant_id, date_trunc('month', created_at + interval '1 day')) c
               FROM delivery_order) x GROUP BY 1 ORDER BY 1`,
  );
  log(
    `DO ต่อเดือน: ${perMonth.map((r) => `${r.m} ${r.n} (${r.tenants} tenant, สูงสุด ${r.maxn})`).join(' · ')}`,
  );
  writeFileSync(resolve(PERF_DIR, 'scale-state.json'), JSON.stringify({ plans }, null, 2));
  await owner.$disconnect();
  await plat.$disconnect();
  log('เสร็จ');
}

// ═════════════════════════════ run ═════════════════════════════
interface CronRow {
  tick: string;
  cron: string;
  ms: number;
  result: unknown;
}
const result: Record<string, unknown> = {};

async function crons() {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { NestFactory } = require('@nestjs/core');
  const { AppModule } = require('../../src/app.module');
  const { Clock } = require('../../src/common/clock');
  const { JobQueue } = require('../../src/jobs/job-queue.service');
  const { ServiceUntilService } = require('../../src/modules/tenants/service-until.service');
  const { TenantLifecycleService } = require('../../src/modules/tenants/tenant-lifecycle.service');
  const { DunningService } = require('../../src/modules/platform-invoices/dunning.service');
  const { PlanChangeService } = require('../../src/modules/billing-account/plan-change.service');
  const { PlanMigrationService } = require('../../src/platform/plan-migration.service');
  const { PlatformOverviewService } = require('../../src/platform/platform-overview.service');
  const { UsageFinalizeService } = require('../../src/modules/usage/usage-finalize.service');
  const { QuotaAlertService } = require('../../src/modules/usage/quota-alert.service');
  /* eslint-enable @typescript-eslint/no-require-imports */
  require('@nestjs/common').Logger.overrideLogger(['error']);
  const ctx = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  const clock = ctx.get(Clock);
  const g = <T>(c: new (...a: any[]) => T): T => ctx.get(c);
  const serviceUntil = g(ServiceUntilService) as any;
  const lifecycle = g(TenantLifecycleService) as any;
  const dunning = g(DunningService) as any;
  const planChanges = g(PlanChangeService) as any;
  const planMigrations = g(PlanMigrationService) as any;
  const overview = g(PlatformOverviewService) as any;
  const usage = g(UsageFinalizeService) as any;
  const quota = g(QuotaAlertService) as any;
  const queue = g(JobQueue) as any;

  // เวลาปิดยอดต่อ tenant (fairness) — ห่อ finalize ของ instance เดิม (scheduleDue เรียกผ่าน this.finalize)
  const perTenant: { tenantId: string; period: string; ms: number; order: number }[] = [];
  const origFinalize = usage.finalize.bind(usage);
  usage.finalize = async (tenantId: string, period: string, now: Date) => {
    const t = performance.now();
    try {
      return await origFinalize(tenantId, period, now);
    } finally {
      perTenant.push({ tenantId, period, ms: performance.now() - t, order: perTenant.length + 1 });
    }
  };

  const rows: CronRow[] = [];
  /** ลำดับเดียวกับ worker.ts (เรียกงานจริงของแต่ละ cron ตรง ๆ — ข้ามเงื่อนไขเวลา/วันละครั้งของ scheduleDue ที่เป็นแค่ประตู) */
  const tick = async (name: string, at: Date) => {
    clock.set(at);
    const steps: [string, () => Promise<unknown>][] = [
      ['serviceUntil.expireDue', () => serviceUntil.expireDue(at)],
      ['lifecycle.sweep', () => lifecycle.sweep(at)],
      ['dunning.sweep', () => dunning.sweep(at)],
      ['planChanges.applyDue', () => planChanges.applyDue(at)],
      ['planMigrations.tick', () => planMigrations.tick(at)],
      ['overview.snapshot (KPI)', () => overview.snapshot(at).then((x: any) => ({ hour: x.hour }))],
      ['usage.scheduleDue (finalize)', () => usage.scheduleDue(at)],
      ['usage.rollupDaily', () => usage.rollupDaily(at)],
      ['quotaAlerts.scheduleDue', () => quota.scheduleDue(at)],
    ];
    const t0 = performance.now();
    for (const [cron, fn] of steps) {
      const t = performance.now();
      const r = await fn();
      const ms = performance.now() - t;
      rows.push({ tick: name, cron, ms, result: r ?? null });
      log(`  ${name} · ${cron}: ${(ms / 1000).toFixed(2)} วิ ${JSON.stringify(r ?? null)}`);
    }
    const total = performance.now() - t0;
    rows.push({ tick: name, cron: 'รวม', ms: total, result: null });
    log(`  ${name} · รวม ${(total / 1000).toFixed(1)} วิ`);
  };
  log('▶ cron รอบที่ 1 — กลางรอบ 30 พ.ย. 2569 10:00 (เวลาไทย)');
  await tick('30 พ.ย. 10:00', bkk('2026-11-30T10:00:00'));
  log('▶ cron รอบที่ 2 — สิ้นเดือน 1 ธ.ค. 2569 09:00 (ปิดยอด พ.ย. · เลื่อนรอบบิล · dunning)');
  await tick('1 ธ.ค. 09:00', bkk('2026-12-01T09:00:00'));
  log('▶ cron รอบที่ 3 — รันซ้ำ 1 ธ.ค. 09:10 (idempotent: ไม่มีงานเหลือ)');
  await tick('1 ธ.ค. 09:10 (ซ้ำ)', bkk('2026-12-01T09:10:00'));
  result.crons = rows.map((r) => ({ ...r, ms: Math.round(r.ms) }));

  // ---------- fairness 1: ปิดยอดต่อ tenant ----------
  const plans: Plan[] = JSON.parse(
    require('node:fs').readFileSync(resolve(PERF_DIR, 'scale-state.json'), 'utf8'),
  ).plans;
  const byId = new Map(plans.map((p) => [p.id, p]));
  const fin = perTenant.map((r) => ({ ...r, ...(byId.get(r.tenantId) ?? {}) }));
  const tierStats = (tier: string) =>
    stats(fin.filter((r: any) => r.tier === tier).map((r) => r.ms));
  const finalizedCount = await (
    ctx.get(require('../../src/db/prisma.service').PrismaService) as any
  ).platform
    .$queryRaw`SELECT count(DISTINCT tenant_id)::int AS n FROM usage_record WHERE period = '2026-11' AND metric = 'vehicles.active'`;
  result.finalizeFairness = {
    tenantsFinalized: finalizedCount[0].n,
    calls: fin.length,
    big: tierStats('big'),
    medium: tierStats('medium'),
    small: tierStats('small'),
    order: fin.map((r: any) => ({ k: r.k, tier: r.tier, orders: r.orders, ms: Math.round(r.ms) })),
  };
  log(
    `  ปิดยอดต่อ tenant: ${JSON.stringify({ big: tierStats('big'), small: tierStats('small') })}`,
  );

  // ---------- fairness 2: คิว job round-robin ----------
  queue.register('perf.noop', async () => ({ ok: true }));
  const prisma = (ctx.get(require('../../src/db/prisma.service').PrismaService) as any).platform;
  const big = plans.find((p) => p.tier === 'big' && p.k !== 0)!;
  await prisma.$executeRawUnsafe(
    `INSERT INTO job (id, tenant_id, type, status, payload, run_at)
     SELECT gen_random_uuid(), $1::uuid, 'perf.noop', 'PENDING', jsonb_build_object('i', i), now() - interval '1 minute'
       FROM generate_series(1, 1000) i`,
    big.id,
  );
  await prisma.$executeRawUnsafe(
    `INSERT INTO job (id, tenant_id, type, status, payload, run_at)
     SELECT gen_random_uuid(), id, 'perf.noop', 'PENDING', '{}'::jsonb, now() FROM unnest($1::uuid[]) id`,
    plans.filter((p) => p.id !== big.id).map((p) => p.id),
  );
  const picks: { tenantId: string; ms: number }[] = [];
  const others = new Set(plans.filter((p) => p.id !== big.id).map((p) => p.id));
  const qt0 = performance.now();
  let servedAt: number | null = null;
  for (let i = 0; i < 400 && others.size; i++) {
    const t = performance.now();
    const job = await queue.claim();
    const ms = performance.now() - t;
    if (!job) break;
    picks.push({ tenantId: job.tenantId, ms });
    others.delete(job.tenantId);
    if (!others.size) servedAt = picks.length;
    await prisma.job.update({
      where: { id: job.id },
      data: { status: 'SUCCEEDED', finishedAt: new Date() },
    });
  }
  const bigPicks = picks.filter((p) => p.tenantId === big.id).length;
  result.queueFairness = {
    pendingBig: 1000,
    pendingOthers: plans.length - 1,
    claimsUntilAllOthersServed: servedAt,
    bigPicksMeanwhile: bigPicks,
    unservedOthers: others.size,
    claimMs: stats(picks.map((p) => p.ms)),
    seconds: Math.round((performance.now() - qt0) / 100) / 10,
  };
  log(`  คิว job: ${JSON.stringify(result.queueFairness)}`);
  // คืนคิวให้สะอาด (job ทดสอบที่เหลือ)
  await prisma.$executeRawUnsafe(`DELETE FROM job WHERE type = 'perf.noop'`);
  clock.set(null);
  await ctx.close();
}

// ---------- endpoint ----------
const children: ChildProcess[] = [];
function start(name: string, entry: string) {
  mkdirSync(PERF_DIR, { recursive: true });
  const out = createWriteStream(resolve(PERF_DIR, `scale-${name}.log`));
  const p = spawn(process.execPath, ['-r', '@swc-node/register', entry], {
    cwd: API_DIR,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  p.stdout!.pipe(out);
  p.stderr!.pipe(out);
  children.push(p);
}
async function stopAll() {
  const alive = () => children.filter((p) => p.exitCode === null && p.signalCode === null);
  for (const p of alive()) p.kill('SIGTERM');
  for (let i = 0; i < 50 && alive().length; i++) await sleep(100);
  for (const p of alive()) p.kill('SIGKILL');
}
async function waitApi() {
  for (let i = 0; i < 240; i++) {
    try {
      if ((await fetch(`${BASE}/v1/healthz`)).ok) return;
    } catch {
      /* ยังไม่ขึ้น */
    }
    await sleep(500);
  }
  throw new Error(`API ไม่ขึ้นที่ ${BASE}`);
}
async function sample(call: Call, path: string, n: number, warm = 3) {
  const xs: number[] = [];
  let bytes = 0;
  for (let i = 0; i < warm + n; i++) {
    const t = performance.now();
    const r = await call('GET', path);
    if (r.status === 429) {
      await sleep(1000);
      i--;
      continue;
    }
    ok(r, 200, path);
    if (i >= warm) xs.push(r.ms);
    bytes = r.bytes;
    await sleep(Math.max(0, 80 - (performance.now() - t)));
  }
  return { path, bytes, ...stats(xs) };
}

async function endpoints() {
  const plat = new PrismaClient({
    datasources: { db: { url: process.env.PLATFORM_DATABASE_URL } },
  });
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { signDevToken } = require('../../src/auth/auth.guard');
  const { signPlatformToken } = require('../../src/auth/tokens');
  /* eslint-enable @typescript-eslint/no-require-imports */
  const plans: Plan[] = JSON.parse(
    require('node:fs').readFileSync(resolve(PERF_DIR, 'scale-state.json'), 'utf8'),
  ).plans;
  const staff =
    (await plat.platformUser.findFirst({ where: { email: 'scale-admin@perf.test' } })) ??
    (await plat.platformUser.create({
      data: {
        email: 'scale-admin@perf.test',
        name: 'ผู้ดูแลทดสอบขนาด',
        role: 'SUPER_ADMIN',
        passwordHash: 'x',
        totpSecret: 'x',
      },
    }));
  const consoleCall = client(
    await signPlatformToken({ sub: staff.id, role: 'SUPER_ADMIN', tv: staff.tokenVersion }),
  );
  const tenantCall = async (p: Plan) =>
    client(await signDevToken({ sub: `scale-viewer-${p.k}`, tid: p.id }, '2h'));
  const big = plans.find((p) => p.k === 0)!;
  const medium = plans.find((p) => p.tier === 'medium' && p.scenario === 'active')!;
  const small = plans.find((p) => p.tier === 'small' && p.scenario === 'active')!;
  const ref = (p: Plan) => encodeId('tenant', p.id);

  start('api', 'src/main.ts');
  await waitApi();
  await sleep(1500);
  const N = Number(flag('n') ?? 30);
  const out: any[] = [];
  const add = async (kind: 'list' | 'single', who: string, call: Call, path: string) => {
    const r = await sample(call, path, N);
    out.push({ kind, who, ...r });
    log(
      `  ${kind} ${who} ${path}: p50 ${r.p50} · p95 ${r.p95} · p99 ${r.p99} · max ${r.max} ms (${r.bytes} B)`,
    );
  };
  log(`▶ endpoint (n=${N} ต่อรายการ, ทีละคำขอ) — API :${API_PORT}`);
  for (const [label, p] of [
    ['รายใหญ่', big],
    ['กลาง', medium],
    ['เล็ก', small],
  ] as const) {
    const c = await tenantCall(p);
    await add('single', label, c, '/v1/billing/summary');
    await add('list', label, c, '/v1/billing/invoices');
    await add('single', label, c, '/v1/usage/metrics?period=2026-11');
    await add('list', label, c, '/v1/usage/active-vehicles?period=2026-11');
  }
  await add('list', 'Console', consoleCall, '/v1/platform/tenants?limit=50');
  await add('list', 'Console', consoleCall, '/v1/platform/tenants?limit=200');
  await add('single', 'Console', consoleCall, `/v1/platform/tenants/${ref(big)}`);
  await add('single', 'Console', consoleCall, '/v1/platform/overview');
  await add('list', 'Console', consoleCall, '/v1/platform/dunning/aging');
  await add('list', 'Console', consoleCall, '/v1/platform/billing/estimates?period=2026-11');
  await add('list', 'Console', consoleCall, '/v1/platform/invoices');
  await add(
    'single',
    'Console',
    consoleCall,
    `/v1/platform/tenants/${ref(big)}/usage/metrics?period=2026-11`,
  );
  await add(
    'list',
    'Console',
    consoleCall,
    `/v1/platform/tenants/${ref(big)}/usage/active-vehicles?period=2026-11`,
  );

  // ผสมพร้อมกัน: ผู้ใช้ 10 tenant + Console 2 คน พร้อมกัน 45 วินาที (~30 คำขอ/วินาที)
  const SECS = Number(flag('mixed-secs') ?? 45);
  log(`▶ ผสมพร้อมกัน ${SECS} วิ: 10 tenant + Console 2`);
  const users = await Promise.all(
    plans.filter((_, i) => i % 10 === 0).map(async (p) => ({ p, c: await tenantCall(p) })),
  );
  const paths = ['/v1/billing/summary', '/v1/billing/invoices', '/v1/usage/metrics?period=2026-11'];
  const consolePaths = [
    '/v1/platform/tenants?limit=50',
    '/v1/platform/overview',
    '/v1/platform/dunning/aging',
    '/v1/platform/billing/estimates?period=2026-11',
  ];
  const lat: number[] = [];
  let errors = 0;
  const errorCodes: Record<string, number> = {};
  let limited = 0;
  const until = Date.now() + SECS * 1000;
  const vu = async (call: Call, ps: string[], pace: number) => {
    let i = 0;
    while (Date.now() < until) {
      const t = performance.now();
      const r = await call('GET', ps[i++ % ps.length]!);
      if (r.status === 429) limited++;
      else if (r.status !== 200) {
        errors++;
        const key = `${r.status} ${(r.body as { code?: string } | null)?.code ?? ''}`.trim();
        errorCodes[key] = (errorCodes[key] ?? 0) + 1;
      } else lat.push(r.ms);
      await sleep(Math.max(0, pace - (performance.now() - t)));
    }
  };
  const l0 = load();
  await Promise.all([
    ...users.map((u) => vu(u.c, paths, 400)),
    vu(consoleCall, consolePaths, 250),
    vu(consoleCall, consolePaths.slice().reverse(), 250),
  ]);
  const mixed = {
    seconds: SECS,
    requests: lat.length,
    errors,
    errorCodes,
    rateLimited: limited,
    loadBefore: l0,
    loadAfter: load(),
    ...stats(lat),
  };
  log(`  ผสม: ${JSON.stringify(mixed)}`);
  result.endpoints = out;
  result.mixed = mixed;
  await stopAll();
  await plat.$disconnect();
}

async function run() {
  const dbName = assertPerfDb();
  const db = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
  const pg = await db.$queryRawUnsafe<{ v: string }[]>('SELECT version() AS v');
  const settings = await db.$queryRawUnsafe<{ name: string; setting: string }[]>(
    `SELECT name, setting FROM pg_settings WHERE name IN ('shared_buffers','work_mem','max_connections')`,
  );
  result.meta = {
    task: 'P1-ST6-T06',
    startedAt: new Date().toISOString(),
    database: dbName,
    machine: {
      cpu: cpus()[0]?.model,
      cores: cpus().length,
      memoryGb: Math.round(totalmem() / 2 ** 30),
      os: `${platform()} ${release()} ${arch()}`,
      node: process.version,
      postgres: pg[0]?.v.split(' on ')[0],
      pg: Object.fromEntries(settings.map((s) => [s.name, s.setting])),
    },
    scale: SCALE,
    loadAtStart: load(),
  };
  await db.$disconnect();
  const only = flag('only')?.split(',') ?? ['crons', 'endpoints'];
  try {
    if (only.includes('crons')) await crons();
    if (only.includes('endpoints')) await endpoints();
  } finally {
    await stopAll();
    const file = flag('out') ?? resolve(PERF_DIR, `scale-result-${Date.now()}.json`);
    writeFileSync(file, JSON.stringify(result, null, 2));
    log(`ผล: ${file}`);
  }
}

const cmd = args.find((a) => !a.startsWith('--')) ?? 'run';
(cmd === 'seed' ? seed() : run())
  .then(() => process.exit(0))
  .catch(async (e) => {
    console.error(e);
    await stopAll();
    process.exit(1);
  });
