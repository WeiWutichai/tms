import { Clock } from '../../common/clock';
import { safeName } from '../../common/safe-text';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { AsyncLocalStorage } from 'node:async_hooks';
import { encodeId } from '../../common/ids';
import { requestContext } from '../../common/request-context';
import type { Tx } from '../../db/db.service';
import { StateService } from '../../state/state.service';
import { NotificationService } from './notification.service';
import { renderNotification, type NotificationVars } from './templates';

/** ผู้ขอเอง (ผู้ใช้ที่ login) ไม่ต้องได้แจ้งเตือนของสิ่งที่ตัวเองเพิ่งทำ */
function selfExclude(): string[] {
  const ctx = requestContext.get();
  return ctx?.principalType === 'user' && ctx.actorId ? [ctx.actorId] : [];
}

/** ใบค้างที่เกิดระหว่างงานทีละมาก (นำเข้า / ดึงจาก connector) — เก็บไว้แจ้งรวมครั้งเดียวตอนจบ */
const holdBatch = new AsyncLocalStorage<{ ids: Set<string> }>();
/** ตัวอย่างเลขใบในข้อความรวม */
const BATCH_SAMPLE = 5;
/** review M1 รวมแจ้ง "เอกสารไม่ถูกส่งเข้าระบบบัญชี" ที่ยังไม่อ่านภายในช่วงนี้ (connector + รหัสเดียวกัน) */
export const DOC_NOT_SENT_GROUP_MS = 60 * 60_000;

/**
 * รวมกลุ่มแจ้งเตือนที่ยังไม่อ่าน (แก้ title/body/payload) ผ่าน `tms_notification_regroup` (migration 0174)
 * — role แอปไม่มีสิทธิ์ UPDATE ข้อความตรง ๆ · คืนจำนวนแถวที่แก้ (0 = ถูกอ่านพอดี/ไม่ใช่แถวที่รวมกลุ่มได้)
 */
async function regroup(
  tx: Tx,
  id: string,
  text: { title: string; body: string },
  payload: unknown,
): Promise<number> {
  const r = await tx.$queryRaw<{ n: number }[]>`
    SELECT tms_notification_regroup(${id}::uuid, ${text.title}, ${text.body}, ${JSON.stringify(payload)}::jsonb) AS n`;
  return Number(r[0]?.n ?? 0);
}
let savepointSeq = 0;

/**
 * ต่อ event P0 ของศูนย์แจ้งเตือน (ST9-T08; docs/04 I) — โมดูลต้นทางเรียกใน transaction ของงาน (rollback = ไม่แจ้ง)
 * ผู้รับตามสิทธิ์ของ role (รวม role กำหนดเอง) · การตั้งค่ารับต่อผู้ใช้กรองใน `NotificationService.notify`
 * **แจ้งไม่สำเร็จไม่ย้อนงานหลัก**: ทุกการแจ้งอยู่ใน SAVEPOINT ของตัวเอง — ล้ม (เช่น ผู้รับเกินเพดาน) = ย้อนเฉพาะการแจ้ง + log
 *
 * - ใบค้างใหม่: ฟัง `order.held` จาก StateService (ทางเข้า/นัดส่งใหม่เกิน/คืนคลัง) → ผู้มี `orders:write`
 *   ระหว่าง `batchOrderHolds()` (นำเข้าไฟล์ / ดึงจาก connector) เก็บไว้ แล้ว `flushOrderHolds()` แจ้งรวม "ใบค้างใหม่ N ใบ" ครั้งเดียว
 * - รถร่วมปฏิเสธ (ใบค้าง CARRIER_REJECTED): อยู่ใต้ event รถร่วมปฏิเสธหรือหมดเวลา → ผู้มี `trips:assign`
 *   (ข้อเสนอหมดเวลา 48 ชม. แจ้ง `subcon_offer.expired` จาก ST3-T24 อยู่แล้ว — ไม่แจ้งซ้ำ)
 * - ขออนุมัติ: ค่าใช้จ่ายหน้างานรอยืนยัน → ฝั่งขาย `invoices:draft` · ฝั่งซื้อ `settlements:approve` (ข้อความตามฝั่งที่ผู้รับยืนยันได้)
 * - connector ล่ม: connector → ERROR → ผู้ดูแลการเชื่อมต่อ `settings:write` + ผู้ส่งซ้ำ `integrations:retry`
 * - รถร่วมหมดเวลา / เอกสารใกล้หมด / webhook ถูกปิด: โมดูลเดิมเรียก notify เอง (ST3-T24, ST2-T18, ST7-T04)
 */
@Injectable()
export class NotificationEvents implements OnModuleInit {
  private readonly logger = new Logger('NotificationEvents');

  constructor(
    private readonly notifications: NotificationService,
    private readonly state: StateService,
    private readonly clock: Clock,
  ) {}

  onModuleInit() {
    this.state.on('order.held', async (tx, e) => {
      if (e.to !== 'ON_HOLD') return;
      const batch = holdBatch.getStore();
      if (batch) return void batch.ids.add(e.docId);
      await this.orderHeld(tx, e.tenantId, e.docId);
    });
  }

  /** รันงานทีละมาก — ใบค้างที่เกิดข้างในไม่แจ้งทีละใบ คืน id ไว้ให้ `flushOrderHolds` */
  async batchOrderHolds<T>(fn: () => Promise<T>): Promise<{ value: T; held: string[] }> {
    const store = { ids: new Set<string>() };
    const value = await holdBatch.run(store, fn);
    return { value, held: [...store.ids] };
  }

  /**
   * แจ้งใบค้างจากงานทีละมาก: เฉพาะใบที่ยัง ON_HOLD (ใบในขั้นตรวจ/savepoint ที่ย้อนทิ้งหลุดไปเอง)
   * 1 ใบ = ข้อความปกติ · หลายใบ = "ใบค้างใหม่ N ใบ" ฉบับเดียว · ใบ CARRIER_REJECTED แจ้งแยกตาม event รถร่วม
   */
  async flushOrderHolds(tx: Tx, tenantId: string, ids: string[]): Promise<void> {
    if (!ids.length) return;
    const rows = await tx.salesOrder.findMany({
      where: { id: { in: ids }, status: 'ON_HOLD' },
      select: { id: true, soNo: true, holdReasonCode: { select: { code: true } } },
      orderBy: { soNo: 'asc' },
    });
    const normal = rows.filter((r) => r.holdReasonCode?.code !== 'CARRIER_REJECTED');
    for (const r of rows.filter((x) => x.holdReasonCode?.code === 'CARRIER_REJECTED'))
      await this.orderHeld(tx, tenantId, r.id);
    if (normal.length === 1) return this.orderHeld(tx, tenantId, normal[0]!.id);
    if (!normal.length) return;
    const counts = new Map<string, number>();
    for (const r of normal) {
      const c = r.holdReasonCode?.code ?? '-';
      counts.set(c, (counts.get(c) ?? 0) + 1);
    }
    await this.safely(tx, 'order.held_batch', () =>
      this.notifications.notify(tx, {
        tenantId,
        to: { permissions: ['orders:write'], exclude: selfExclude() },
        template: 'order.held_batch',
        vars: {
          count: normal.length,
          orderNos: normal
            .slice(0, BATCH_SAMPLE)
            .map((r) => r.soNo ?? encodeId('salesOrder', r.id)),
          reasons: [...counts.entries()].map(([code, n]) => `${code} ${n}`).join(', '),
        },
        link: '/so/hold',
      }),
    );
  }

  async orderHeld(tx: Tx, tenantId: string, orderId: string): Promise<void> {
    const so = await tx.salesOrder.findUnique({
      where: { id: orderId },
      select: {
        soNo: true,
        customerText: true,
        holdNote: true,
        customer: { select: { legalName: true } },
        holdReasonCode: { select: { code: true, labelTh: true } },
      },
    });
    if (!so) return;
    const orderNo = so.soNo ?? encodeId('salesOrder', orderId);
    const customer = so.customer?.legalName ?? so.customerText ?? '-';
    if (so.holdReasonCode?.code === 'CARRIER_REJECTED') {
      // หมดเวลา 48 ชม. → ST3-T24 แจ้ง subcon_offer.expired แล้ว (ข้อเสนอล่าสุดของเที่ยวเป็น EXPIRED)
      const last = await tx.subconOffer.findFirst({
        where: { trip: { deliveryOrders: { some: { salesOrderId: orderId } } } },
        orderBy: { createdAt: 'desc' },
        select: { status: true },
      });
      if (last?.status === 'EXPIRED') return;
      return this.safely(tx, 'subcon_offer.rejected', () =>
        this.notifications.notify(tx, {
          tenantId,
          to: { permissions: ['trips:assign'], exclude: selfExclude() },
          template: 'subcon_offer.rejected',
          vars: { orderNo, customer, note: so.holdNote ?? '-' },
          link: '/so/hold',
          entity: { type: 'order', id: encodeId('salesOrder', orderId) },
        }),
      );
    }
    await this.safely(tx, 'order.held', () =>
      this.notifications.notify(tx, {
        tenantId,
        to: { permissions: ['orders:write'], exclude: selfExclude() },
        template: 'order.held',
        vars: {
          orderNo,
          customer,
          reasonCode: so.holdReasonCode?.code ?? '-',
          reason: so.holdReasonCode?.labelTh ?? '-',
        },
        link: '/so/hold',
        entity: { type: 'order', id: encodeId('salesOrder', orderId) },
      }),
    );
  }

  /**
   * ST8-T05 ต้นทางยกเลิกใบสั่งที่มี DO แล้ว (TMS ไม่ยกเลิกเอง — docs/01 A.4) → ผู้ดูแลใบสั่ง `orders:write` + ผู้จัดรถ `trips:assign`
   */
  async orderSourceCancelled(
    tx: Tx,
    input: { tenantId: string; orderId: string; source: string },
  ): Promise<void> {
    const so = await tx.salesOrder.findUnique({
      where: { id: input.orderId },
      select: { soNo: true, customerText: true, customer: { select: { legalName: true } } },
    });
    if (!so) return;
    await this.safely(tx, 'order.source_cancelled', () =>
      this.notifications.notify(tx, {
        tenantId: input.tenantId,
        to: { permissions: ['orders:write', 'trips:assign'], exclude: selfExclude() },
        template: 'order.source_cancelled',
        vars: {
          orderNo: so.soNo ?? encodeId('salesOrder', input.orderId),
          customer: so.customer?.legalName ?? so.customerText ?? '-',
          source: input.source,
        },
        link: '/so',
        entity: { type: 'order', id: encodeId('salesOrder', input.orderId) },
      }),
    );
  }

  /** ข้อความตามฝั่งที่ผู้รับยืนยันได้: มีสิทธิ์ทั้งสองฝั่ง = "ฝั่งขายและฝั่งซื้อ" · ฝั่งเดียว = ฝั่งนั้น */
  async fieldChargePending(
    tx: Tx,
    input: { tenantId: string; tripId: string; item: string; sell: boolean; buy: boolean },
  ): Promise<void> {
    const trip = await tx.trip.findUnique({
      where: { id: input.tripId },
      select: { tripNo: true },
    });
    const tripId = encodeId('trip', input.tripId);
    const exclude = selfExclude();
    const ids = async (perm: string, on: boolean) =>
      on
        ? new Set(
            (
              await this.notifications.resolve(tx, input.tenantId, { permissions: [perm], exclude })
            ).map((u) => u.id),
          )
        : new Set<string>();
    const sellers = await ids('invoices:draft', input.sell);
    const buyers = await ids('settlements:approve', input.buy);
    const groups: Record<'SELL' | 'BUY' | 'BOTH', string[]> = { SELL: [], BUY: [], BOTH: [] };
    for (const u of new Set([...sellers, ...buyers]))
      groups[sellers.has(u) && buyers.has(u) ? 'BOTH' : sellers.has(u) ? 'SELL' : 'BUY'].push(u);
    for (const side of ['SELL', 'BUY', 'BOTH'] as const) {
      if (!groups[side].length) continue;
      await this.safely(tx, 'field_charge.pending', () =>
        this.notifications.notify(tx, {
          tenantId: input.tenantId,
          to: { userIds: groups[side] },
          template: 'field_charge.pending',
          vars: { tripNo: trip?.tripNo ?? tripId, item: input.item, side },
          link: `/plan?trip=${tripId}`,
          entity: { type: 'trip', id: tripId },
        }),
      );
    }
  }

  /**
   * P2D-ST5-T01 ใบสั่งซ่อมใหม่ (REPORTED — docs/01 §4.6 "แจ้ง dispatcher/fleet manager") → ผู้จ่ายงาน (`trips:dispatch`)
   * + ผู้อนุมัติใบสั่งซ่อม (`work-orders:approve`) ยกเว้นผู้เปิดใบเอง · หมวด "ขออนุมัติ" · ลิงก์เปิด drawer ของใบ
   */
  async workOrderReported(
    tx: Tx,
    input: {
      tenantId: string;
      workOrderId: string;
      woNo: string;
      plate: string;
      symptom: string;
      driver: string | null;
      urgent: boolean;
    },
  ): Promise<void> {
    const id = encodeId('workOrder', input.workOrderId);
    await this.safely(tx, 'work_order.reported', () =>
      this.notifications.notify(tx, {
        tenantId: input.tenantId,
        to: { permissions: ['trips:dispatch', 'work-orders:approve'], exclude: selfExclude() },
        template: 'work_order.reported',
        vars: {
          woNo: input.woNo,
          plate: input.plate,
          symptom: input.symptom,
          driver: input.driver,
          urgent: input.urgent,
        },
        link: `/fleet/work-orders?wo=${id}`,
        entity: { type: 'work_order', id },
      }),
    );
  }

  /**
   * P2D-ST5-T03 คนขับแจ้งปัญหาจากแอป (docs/04 E2 M6 "แจ้ง dispatcher") → ผู้จ่ายงาน (`trips:dispatch`) · ในระบบเท่านั้น
   * (template นอกหมวดของศูนย์แจ้งเตือน = ส่งเสมอ — เรื่องหน้างาน) · ลิงก์หน้าวางแผนของเที่ยว (ถ้ามี)
   */
  async driverIssueReported(
    tx: Tx,
    input: {
      tenantId: string;
      issueId: string;
      issueNo: string;
      category: string;
      driver: string;
      tripNo: string | null;
      tripId: string | null;
      text: string | null;
    },
  ): Promise<void> {
    await this.safely(tx, 'driver_issue.reported', () =>
      this.notifications.notify(tx, {
        tenantId: input.tenantId,
        to: { permissions: ['trips:dispatch'] },
        channels: ['in_app'],
        template: 'driver_issue.reported',
        vars: {
          issueNo: input.issueNo,
          category: input.category,
          driver: input.driver,
          tripNo: input.tripNo,
          text: input.text,
        },
        ...(input.tripId ? { link: `/plan?trip=${encodeId('trip', input.tripId)}` } : {}),
        entity: { type: 'driver_issue', id: encodeId('driverIssue', input.issueId) },
      }),
    );
  }

  /** P2D-ST6-T03 คนขับปฏิเสธงาน (M11 · DR-03 "ปฏิเสธ = แจ้ง dispatcher") → ผู้จ่ายงาน · ในระบบเท่านั้น · ลิงก์หน้าวางแผน */
  async driverTripRejected(
    tx: Tx,
    input: {
      tenantId: string;
      tripId: string;
      tripNo: string;
      driver: string;
      reasonCode: string;
      note: string | null;
    },
  ): Promise<void> {
    const id = encodeId('trip', input.tripId);
    await this.safely(tx, 'driver.trip_rejected', () =>
      this.notifications.notify(tx, {
        tenantId: input.tenantId,
        to: { permissions: ['trips:dispatch'] },
        channels: ['in_app'],
        template: 'driver.trip_rejected',
        vars: {
          tripNo: input.tripNo,
          driver: input.driver,
          reasonCode: input.reasonCode,
          note: input.note,
        },
        link: `/plan?trip=${id}`,
        entity: { type: 'trip', id },
      }),
    );
  }

  /** คนขับยืนยันไม่ส่งผลตรวจรถที่ระบบไม่รับ → ผู้จ่ายงาน · ในระบบ · ลิงก์แท็บกิจกรรมของคนขับ */
  async driverDvirDiscarded(
    tx: Tx,
    input: {
      tenantId: string;
      driverId: string;
      driver: string;
      plate: string;
      fails: string[];
      reason: string;
    },
  ): Promise<void> {
    const id = encodeId('driver', input.driverId);
    await this.safely(tx, 'driver.dvir_discarded', () =>
      this.notifications.notify(tx, {
        tenantId: input.tenantId,
        to: { permissions: ['trips:dispatch'] },
        channels: ['in_app'],
        template: 'driver.dvir_discarded',
        vars: {
          driver: input.driver,
          plate: input.plate,
          fails: input.fails,
          reason: input.reason,
        },
        link: `/fleet/drivers?tab=drv&driver=${id}`,
        entity: { type: 'driver', id },
      }),
    );
  }

  /** P2D-ST6-T03 คนขับไม่ตอบรับงานภายในเวลา → ผู้จ่ายงาน (`trips:dispatch`) · ในระบบเท่านั้น (เหมือน driverTripRejected) */
  async driverTripNoResponse(
    tx: Tx,
    input: { tenantId: string; tripId: string; tripNo: string; driver: string; minutes: number },
  ): Promise<void> {
    const id = encodeId('trip', input.tripId);
    await this.safely(tx, 'driver.trip_no_response', () =>
      this.notifications.notify(tx, {
        tenantId: input.tenantId,
        to: { permissions: ['trips:dispatch'] },
        channels: ['in_app'],
        template: 'driver.trip_no_response',
        vars: { tripNo: input.tripNo, driver: input.driver, minutes: input.minutes },
        link: `/plan?trip=${id}`,
        entity: { type: 'trip', id },
      }),
    );
  }

  /**
   * P2 fleet-alerts (spec/06 FLT-182) วัดยอดถังน้ำมันแล้วส่วนต่างเกินเกณฑ์ → ผู้ปรับยอดตามวัดได้ (`fuel-logs:approve` — manager/owner/admin/
   * บัญชี/ผู้อนุมัติ) ยกเว้นผู้บันทึกเอง · ทันทีใน transaction ของการวัด (rollback = ไม่แจ้ง) · ลิงก์หน้าถังน้ำมัน
   */
  async fuelTankVariance(
    tx: Tx,
    input: {
      tenantId: string;
      movementId: string;
      tank: string;
      movementNo: string;
      measuredL: string;
      bookL: string;
      varianceL: string;
      thresholdL: string;
    },
  ): Promise<void> {
    const id = encodeId('fuelTankMovement', input.movementId);
    await this.safely(tx, 'fuel_tank.variance', () =>
      this.notifications.notify(tx, {
        tenantId: input.tenantId,
        to: { permissions: ['fuel-logs:approve'], exclude: selfExclude() },
        template: 'fuel_tank.variance',
        vars: {
          tank: input.tank,
          movementNo: input.movementNo,
          measuredL: input.measuredL,
          bookL: input.bookL,
          varianceL: input.varianceL,
          thresholdL: input.thresholdL,
        },
        link: '/fleet/fuel-tank',
        entity: { type: 'fuel_tank_movement', id },
      }),
    );
  }

  /**
   * ST6-T06 ใบสำคัญจ่ายรถร่วมเข้า DISPUTED (docs/04 I "dispute") → ผู้เตรียมใบ (`settlements:create`) ยกเว้นผู้ทำเอง ·
   * ไม่ใส่ยอดเงิน (สิทธิ์เห็นราคาซื้อแยก) · ยังไม่มีหน้า settle — ไม่มีลิงก์ในแจ้งเตือน (spec/12 §3 แถว ST6-T07)
   */
  async settlementDisputed(
    tx: Tx,
    input: { tenantId: string; settlementId: string; carrier: string; ref: string; count: number },
  ): Promise<void> {
    await this.safely(tx, 'settlement.disputed', () =>
      this.notifications.notify(tx, {
        tenantId: input.tenantId,
        to: { permissions: ['settlements:create'], exclude: selfExclude() },
        template: 'settlement.disputed',
        vars: { carrier: input.carrier, ref: input.ref, count: input.count },
        entity: { type: 'settlement', id: encodeId('settlement', input.settlementId) },
      }),
    );
  }

  async connectorDown(
    tx: Tx,
    input: { tenantId: string; connectorId: string; label: string; code: string },
  ): Promise<void> {
    await this.safely(tx, 'connector.error', () =>
      this.notifications.notify(tx, {
        tenantId: input.tenantId,
        to: { permissions: ['settings:write', 'integrations:retry'] },
        template: 'connector.error',
        vars: { label: input.label, code: input.code },
        link: '/settings?sec=conn',
        entity: { type: 'connector', id: encodeId('connector', input.connectorId) },
      }),
    );
  }

  /** ST8-T03 connector กลับมาทำงานเอง (ERROR จากปลายทางล่ม → ACTIVE เมื่อปลายทางตอบอีกครั้ง) — ผู้รับเดียวกับ connector ล่ม */
  async connectorRecovered(
    tx: Tx,
    input: { tenantId: string; connectorId: string; label: string },
  ): Promise<void> {
    await this.safely(tx, 'connector.recovered', () =>
      this.notifications.notify(tx, {
        tenantId: input.tenantId,
        to: { permissions: ['settings:write', 'integrations:retry'] },
        template: 'connector.recovered',
        vars: { label: input.label },
        link: '/settings?sec=conn',
        entity: { type: 'connector', id: encodeId('connector', input.connectorId) },
      }),
    );
  }

  /**
   * D-81 · D68-61 รอบกระทบยอดพบส่วนต่างใหม่ (docs/01 §6.5 "severity `MONEY` แจ้งหัวหน้าบัญชีทันที (email + LINE) และสรุป 08:00")
   * → ผู้ดูแลรับชำระ `payments:record` (owner/admin/manager/บัญชี — คนแก้ต้นเหตุ: บันทึก/กลับรายการรับชำระ) 1 ฉบับต่อรอบต่อ connector
   * · ส่วนต่างเดิมที่ยังเปิดไม่นับ (diff_hash — `recordPaymentMismatch` คืน created=false) → รอบถัดไปไม่แจ้งซ้ำ · ไม่ใส่ยอดเงิน
   * · LINE ทีมภายใน = P1 (docs/04 I) — ตอนนี้ในระบบ + อีเมล
   */
  async reconcileMismatch(
    tx: Tx,
    input: {
      tenantId: string;
      connectorId: string;
      label: string;
      invoiceNos: string[];
      count: number;
    },
  ): Promise<void> {
    if (input.count <= 0) return;
    await this.safely(tx, 'reconcile.mismatch_found', () =>
      this.notifications.notify(tx, {
        tenantId: input.tenantId,
        to: { permissions: ['payments:record'] },
        template: 'reconcile.mismatch_found',
        vars: {
          label: input.label,
          count: input.count,
          invoiceNos: input.invoiceNos.slice(0, BATCH_SAMPLE),
        },
        // หน้ารับชำระ — ผู้รับ (payments:record เช่น role บัญชี) ไม่มี settings:read จึงเปิดหน้าตั้งค่าการเชื่อมต่อไม่ได้
        link: '/pay',
        entity: { type: 'connector', id: encodeId('connector', input.connectorId) },
      }),
    );
  }

  /**
   * ST8-T11 (review b) อ่านเอกสารจากระบบบัญชีไม่สำเร็จ (ERP_UNREACHABLE) **2 รอบติด** (docs/01 §6.5 "แจ้งผู้ดูแลทั้งสองฝั่ง")
   * → ผู้ดูแลการเชื่อมต่อฝั่ง TMS (ผู้รับเดียวกับ connector ล่ม) ครั้งเดียวต่อส่วนต่าง · ฝั่ง ERP แจ้งไม่ได้ (ไม่มีช่องทางถึงผู้ดูแลฝั่งนั้น)
   */
  async reconcileUnreachable(
    tx: Tx,
    input: { tenantId: string; connectorId: string; label: string; invoiceNo: string | null },
  ): Promise<void> {
    await this.safely(tx, 'connector.reconcile_unreachable', () =>
      this.notifications.notify(tx, {
        tenantId: input.tenantId,
        to: { permissions: ['settings:write', 'integrations:retry'] },
        template: 'connector.reconcile_unreachable',
        vars: { label: input.label, invoiceNo: input.invoiceNo ?? '-' },
        link: '/settings?sec=conn',
        entity: { type: 'connector', id: encodeId('connector', input.connectorId) },
      }),
    );
  }

  /**
   * ST8-T11 reconcile พบส่วนต่างของเนื้อหาใบแจ้งหนี้**ใหม่** (docs/01 §6.5) → ผู้ดูแลรับชำระ `payments:record` (ชุดเดียวกับ D68-61)
   * · severity MONEY (รายการหาย/เกิน/ยอด) = ในระบบ + อีเมล ทันที · FIELD = ในระบบอย่างเดียว (ขึ้นสรุปเช้า 08:00 — docs/01 §6.5)
   * · ส่วนต่างเดิม (diff_hash เท่าเดิม) ไม่ถึงที่นี่ — ผู้เรียกแจ้งเฉพาะ `created`
   * · กันท่วม (รอบรายวันอ่านหลายร้อยใบ): ผู้รับที่มีแจ้งเตือนเดียวกันของ connector นี้ **ยังไม่อ่าน** ภายใน `DOC_NOT_SENT_GROUP_MS`
   *   → รวมเข้าแถวเดิม (เพิ่มจำนวน + ตัวอย่างเลขไม่เกิน 5 · ไม่ส่งอีเมลซ้ำ) — ยกเว้นแถวเดิมไม่มี MONEY แต่ครั้งนี้มี (แจ้งใหม่พร้อมอีเมล)
   * · ไม่ใส่ยอดเงิน · ลิงก์หน้า MISMATCH แท็บ "ไม่ตรง" (ST8-T12)
   */
  async documentMismatch(
    tx: Tx,
    input: {
      tenantId: string;
      connectorId: string;
      label: string;
      invoiceId: string;
      invoiceNo: string | null;
      severity: 'MONEY' | 'FIELD';
    },
  ): Promise<void> {
    const template = 'reconcile.document_mismatch_found' as const;
    const connectorRef = encodeId('connector', input.connectorId);
    const invoiceRef = encodeId('invoice', input.invoiceId);
    const no = input.invoiceNo ?? invoiceRef;
    const money = input.severity === 'MONEY';
    await this.safely(tx, template, async () => {
      // review 7: รวมกลุ่มต่อ connector ทีละ transaction (คำสั่งอ่านขนานกันไม่สร้างแถวซ้อน) · เวลาจาก Clock
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(9, hashtext(${`${template}:${input.connectorId}`}))`;
      const to = await this.notifications.resolve(tx, input.tenantId, {
        permissions: ['payments:record'],
      });
      if (!to.length) return;
      const since = new Date(this.clock.now().getTime() - DOC_NOT_SENT_GROUP_MS);
      const open = await tx.notification.findMany({
        where: {
          tenantId: input.tenantId,
          templateCode: template,
          channel: 'in_app',
          readAt: null,
          createdAt: { gte: since },
          recipientId: { in: to.map((u) => u.id) },
          payload: { path: ['connectorId'], equals: connectorRef },
        },
        orderBy: { createdAt: 'desc' },
      });
      const grouped = new Set<string>();
      for (const row of open) {
        if (grouped.has(row.recipientId)) continue;
        const prev = row.payload as unknown as NotificationVars[typeof template];
        if (money && !prev.money) continue;
        const vars: NotificationVars[typeof template] = {
          ...prev,
          invoiceNos: [...(prev.invoiceNos ?? []), no].slice(-BATCH_SAMPLE),
          count: (prev.count ?? 1) + 1,
        };
        const text = renderNotification(template, row.locale, vars);
        // migration 0174: role แอปแก้ข้อความแจ้งเตือนตรง ๆ ไม่ได้ (ST1-T23) — รวมกลุ่มผ่านฟังก์ชันแคบ
        // (tenant ของ transaction · in_app ที่ยังไม่อ่าน · template ที่รวมกลุ่มได้) ใน transaction เดียวกับงานที่ทำให้เกิดเหตุ
        const done = await regroup(tx, row.id, text, vars);
        if (done === 1) grouped.add(row.recipientId);
      }
      const fresh = to.filter((u) => !grouped.has(u.id)).map((u) => u.id);
      if (!fresh.length) return;
      await this.notifications.notify(tx, {
        tenantId: input.tenantId,
        to: { userIds: fresh },
        template,
        vars: { label: input.label, connectorId: connectorRef, count: 1, invoiceNos: [no], money },
        channels: money ? ['in_app', 'email'] : ['in_app'],
        link: '/erp?tab=mm',
        entity: { type: 'invoice', id: invoiceRef },
      });
    });
  }

  /**
   * D-81 · D68-57 (+ เงื่อนไข D68-09) เอกสารไม่ถูกส่งเข้าระบบบัญชี (docs/01 §6.3: CAPABILITY "SKIPPED + แจ้งบัญชี" · FAILED_FINAL
   * รวม `erp_mapping_incomplete`) → ฝ่ายบัญชี `payments:record` (ผู้รับชุดเดียวกับ D68-61) · หมวด "การเชื่อมต่อขัดข้อง" · ไม่ใส่ยอดเงิน
   * · review M1 กันท่วม: ผู้รับที่มีแจ้งเตือนเดียวกัน (connector + รหัส) **ยังไม่อ่าน** ภายใน `DOC_NOT_SENT_GROUP_MS` → รวมเข้าแถวเดิม
   *   (เพิ่มจำนวน + ตัวอย่างเลขไม่เกิน 5) ไม่สร้างใหม่และไม่ส่งอีเมลซ้ำ · ผู้รับที่อ่านแล้ว/ไม่มี = แจ้งใหม่ตามปกติ
   * · `count` = จำนวนเอกสารของเหตุการณ์นี้ (ยกเลิกการเชื่อม = จำนวนคำสั่งค้าง ฉบับเดียว)
   * · ลิงก์ไปหน้าของเอกสาร (ใบแจ้งหนี้ → หน้าวางบิล, ใบสำคัญจ่าย → หน้าจ่ายรถร่วม)
   */
  async documentNotSent(
    tx: Tx,
    input: {
      tenantId: string;
      connectorId: string;
      entityType: string;
      localId: string | null;
      documentNo: string | null;
      label: string;
      outcome: 'FAILED_FINAL' | 'SKIPPED';
      code: string;
      errorClass: string | null;
      count?: number;
    },
  ): Promise<void> {
    const settlement = input.entityType === 'settlement';
    const kind = input.entityType === 'invoice' ? 'invoice' : settlement ? 'settlement' : null;
    const ref = kind && input.localId ? encodeId(kind, input.localId) : null;
    const connectorRef = encodeId('connector', input.connectorId);
    const no = input.documentNo ?? ref;
    const count = Math.max(1, input.count ?? 1);
    const template = 'connector.document_not_sent' as const;
    await this.safely(tx, template, async () => {
      const to = await this.notifications.resolve(tx, input.tenantId, {
        permissions: ['payments:record'],
      });
      if (!to.length) return;
      const since = new Date(Date.now() - DOC_NOT_SENT_GROUP_MS);
      const open = await tx.notification.findMany({
        where: {
          tenantId: input.tenantId,
          templateCode: template,
          channel: 'in_app',
          readAt: null,
          createdAt: { gte: since },
          recipientId: { in: to.map((u) => u.id) },
          AND: [
            { payload: { path: ['connectorId'], equals: connectorRef } },
            { payload: { path: ['code'], equals: input.code } },
          ],
        },
        orderBy: { createdAt: 'desc' },
      });
      const grouped = new Set<string>();
      for (const row of open) {
        if (grouped.has(row.recipientId)) continue;
        const prev = row.payload as unknown as NotificationVars[typeof template];
        const nos = [...(prev.documentNos ?? []), ...(no ? [no] : [])].slice(-BATCH_SAMPLE);
        const vars: NotificationVars[typeof template] = {
          ...prev,
          documentNos: nos,
          count: (prev.count ?? 1) + count,
          // ผลต่างกันในกลุ่มเดียว (เช่น AMBIGUOUS ปน) — ใช้คำแนะนำที่ระวังกว่า
          errorClass: prev.errorClass === 'AMBIGUOUS' ? prev.errorClass : input.errorClass,
        };
        const text = renderNotification(template, row.locale, vars);
        // migration 0174: role แอปแก้ข้อความแจ้งเตือนตรง ๆ ไม่ได้ (ST1-T23) — รวมกลุ่มผ่านฟังก์ชันแคบ
        // (tenant ของ transaction · in_app ที่ยังไม่อ่าน · template ที่รวมกลุ่มได้) ใน transaction เดียวกับงานที่ทำให้เกิดเหตุ
        const done = await regroup(tx, row.id, text, vars);
        // ถูกอ่านพอดี = แจ้งใหม่แทน
        if (done === 1) grouped.add(row.recipientId);
      }
      const fresh = to.filter((u) => !grouped.has(u.id)).map((u) => u.id);
      if (!fresh.length) return;
      await this.notifications.notify(tx, {
        tenantId: input.tenantId,
        to: { userIds: fresh },
        template,
        vars: {
          label: input.label,
          connectorId: connectorRef,
          documentNos: no ? [no] : [],
          count,
          outcome: input.outcome,
          code: input.code,
          errorClass: input.errorClass,
        },
        link: settlement ? '/settle' : '/bill',
        ...(kind && ref && count === 1 ? { entity: { type: kind, id: ref } } : {}),
      });
    });
  }

  /**
   * ST7-T20 ทีม Innovera เปลี่ยน connector (credential/สถานะ) จาก Platform Console → แจ้ง owner ทุกคน ในระบบ + อีเมล
   * (สอดคล้องกับเข้าใช้งานแทน — docs/04 A6 "อีเมลแจ้ง tenant owner ทุกครั้ง") [DECISION spec/12 §3]
   */
  async connectorChangedByPlatform(
    tx: Tx,
    input: {
      tenantId: string;
      connectorId: string;
      label: string;
      action: 'created' | 'credentials' | 'resumed' | 'paused' | 'error' | 'recovered';
      reason: string;
    },
  ): Promise<void> {
    await this.safely(tx, 'connector.platform_changed', () =>
      this.notifications.notify(tx, {
        tenantId: input.tenantId,
        to: { roles: ['owner'] },
        template: 'connector.platform_changed',
        vars: { label: input.label, action: input.action, reason: safeName(input.reason, 300) },
        link: '/settings?sec=conn',
        entity: { type: 'connector', id: encodeId('connector', input.connectorId) },
      }),
    );
  }

  /** แจ้งใน SAVEPOINT — ล้มแล้วย้อนเฉพาะการแจ้ง (transaction ของงานหลักใช้ต่อได้) + log */
  private async safely(tx: Tx, what: string, fn: () => Promise<unknown>): Promise<void> {
    const sp = `tms_notify_${++savepointSeq}`;
    await tx.$executeRawUnsafe(`SAVEPOINT ${sp}`);
    try {
      await fn();
      await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${sp}`);
    } catch (e) {
      await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${sp}`);
      await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${sp}`);
      this.logger.warn(`notify ${what} skipped (business change kept): ${String(e)}`);
    }
  }
}
