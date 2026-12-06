import { randomUUID } from 'node:crypto';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { Prisma, type CashAdvance, type CashAdvanceExpense, type FuelLog } from '@prisma/client';
import {
  FUEL_ANOMALIES,
  fuelAnomalies,
  kmPerLiter,
  weightedKmPerLiter,
  withKmplAnomaly,
  type FuelAnomaly,
  type FuelEntryType,
  type FuelSource,
  type FuelStatus,
} from '@tms/domain';
import { AuditService } from '../../audit/audit.service';
import { sameHuman } from '../../common/actors';
import { Clock } from '../../common/clock';
import { encodeId, tryDecodeId } from '../../common/ids';
import { ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { DbService } from '../../db/db.service';
import { CashAdvancesService } from '../cash-advances/cash-advances.service';
import { readyDocumentDto } from '../documents/documents.controller';
import { DRIVER_DOC_REF, driverActor, loadRefDocs } from '../driver-app/driver-files';
import { lockKey } from '../master/master-kit';
import { issueNumber } from '../sequences/sequences.service';
import { VehiclesService } from '../vehicles/vehicles.service';
import type {
  CreateFuelLogDto,
  DriverExpenseInput,
  FuelLogDto,
  FuelLogListQuery,
  FuelLogPageDto,
  FuelLogSummaryDto,
} from './fuel-log.dto';

/** audit entity (อยู่ในรายการที่ retention ไม่ลบ — AUDIT_PROTECTED_ENTITY_TYPES) */
const ENTITY = 'fuel_log';
/** `vehicle_cost.source_type` ของรายการนี้ (partial unique — 1 แถวต่อบันทึก) */
const COST_SOURCE = 'fuel_log';
const RECEIPT_KIND = 'RECEIPT';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** หมวดค่าใช้จ่ายของเงินเบิกที่เป็นค่าใช้จ่ายเดินรถ → สร้างบันทึกน้ำมัน/ค่าใช้จ่ายตอนอนุมัติเคลียร์ (เบี้ยเลี้ยง/อื่น ไม่ใช่ต้นทุนรถ) */
const ADVANCE_VEHICLE_CATEGORIES: readonly string[] = ['FUEL', 'TOLL', 'PARKING', 'FINE'];

const INCLUDE = {
  vehicle: {
    select: { id: true, plate: true, plateProvince: true, ownership: true, fuelType: true },
  },
  driver: { select: { id: true, name: true } },
  trip: { select: { id: true, tripNo: true } },
  receiptDocument: true,
  cashAdvance: { select: { id: true, advanceNo: true } },
} satisfies Prisma.FuelLogInclude;
type Full = Prisma.FuelLogGetPayload<{ include: typeof INCLUDE }>;

const field422 = (field: string, code: string, message: string) =>
  new ProblemException('validation_failed', undefined, [{ field, code, message }]);
const vehicleRequired = () =>
  field422(
    'expenses',
    'vehicle_required',
    'fuel/toll/parking/fine expenses need a vehicle — link the advance to a trip or set the driver default vehicle',
  );
const badState = (status: string) =>
  new ProblemException('invalid_state_transition', undefined, undefined, { status });
const num = (d: Prisma.Decimal | null) => (d === null ? null : Number(d));
/** วันที่เวลาไทย YYYY-MM-DD */
const bangkokDay = (d: Date) => new Date(d.getTime() + 7 * 3600_000).toISOString().slice(0, 10);

/**
 * น้ำมัน/ค่าใช้จ่ายเดินรถ หลังบ้าน (P2D-ST5-T06 — docs/04 B2 ส่วน 6, E2 M8, E2.3 · docs/01 §3.8 `fuel_log` · ต้นแบบ v4 `fuel`)
 * - บันทึก (มือ / แอปคนขับ) → "รอตรวจ" · กม./ลิตร เต็มถัง → เต็มถัง · ตรวจผิดปกติ (flag ไม่บล็อก)
 * - ตรวจแล้ว (อนุมัติ) → `vehicle_cost` 1 แถว (รถบริษัท) + เลขไมล์ลงประวัติ FUEL_LOG — ไม่คีย์ซ้ำ (K4)
 * - แจ้งผิดปกติ (ตีกลับ) → ไม่มีต้นทุน · ทั้งสองต้องมีเหตุผล + audit · ผู้บันทึกตัดสินรายการของตนไม่ได้
 * - ผูกเงินเบิก → ค่าใช้จ่ายของเงินเบิก (source FUEL_LOG) สถานะตามรายการนี้ → ยอดคงเหลือลดเมื่ออนุมัติ
 * - อนุมัติเคลียร์เงินเบิก → อนุมัติบันทึกที่ผูกไว้ + รายการเคลียร์หมวดน้ำมัน/ทางด่วน/จอด/ปรับ → fuel_log (CASH_ADVANCE) + vehicle_cost
 * - ยอดตามที่กรอก — ไม่แยก VAT/ภาษีซื้อ (plan/14 · X-07) · ไม่มีการลบ
 */
@Injectable()
export class FuelLogsService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly advances: CashAdvancesService,
    private readonly vehicles: VehiclesService,
  ) {}

  onModuleInit(): void {
    this.advances.onClearingApproved((x) => this.onAdvanceApproved(x));
    this.advances.onClearingCheck((x) => this.checkAdvanceVehicle(x.advance, x.categories));
  }

  // ---------- read ----------

  async list(q: FuelLogListQuery, origin: string): Promise<FuelLogPageDto> {
    const limit = q.limit ?? 50;
    const and: Prisma.FuelLogWhereInput[] = [];
    const none = randomUUID();
    if (q.entryType) and.push({ entryType: { in: q.entryType.split(',') } });
    if (q.status) and.push({ status: { in: q.status.split(',') } });
    if (q.source) and.push({ source: { in: q.source.split(',') } });
    if (q.anomaly === 'true') and.push({ OR: [{ anomalyFlag: true }, { status: 'REJECTED' }] });
    if (q.anomaly === 'false') and.push({ anomalyFlag: false, status: { not: 'REJECTED' } });
    if (q.plate?.trim())
      and.push({ vehicle: { plate: { contains: q.plate.trim(), mode: 'insensitive' } } });
    if (q.driver?.trim())
      and.push({ driver: { name: { contains: q.driver.trim(), mode: 'insensitive' } } });
    if (q.station?.trim())
      and.push({ station: { contains: q.station.trim(), mode: 'insensitive' } });
    if (q.vehicleId) and.push({ vehicleId: tryDecodeId('vehicle', q.vehicleId) ?? none });
    if (q.driverId) and.push({ driverId: tryDecodeId('driver', q.driverId) ?? none });
    if (q.advance === 'true') and.push({ cashAdvanceId: { not: null } });
    if (q.advance === 'false') and.push({ cashAdvanceId: null });
    if (q.filledFrom) and.push({ filledAt: { gte: new Date(q.filledFrom) } });
    if (q.filledTo) and.push({ filledAt: { lt: new Date(q.filledTo) } });
    if (q.cashAdvanceId)
      and.push({ cashAdvanceId: tryDecodeId('cashAdvance', q.cashAdvanceId) ?? none });
    if (q.cursor) {
      let c: { k: string; i: string };
      try {
        c = JSON.parse(Buffer.from(q.cursor, 'base64url').toString('utf8')) as typeof c;
        if (Number.isNaN(Date.parse(String(c.k))) || typeof c.i !== 'string' || !UUID_RE.test(c.i))
          throw new Error();
      } catch {
        throw field422('cursor', 'invalid_cursor', 'cursor is invalid');
      }
      const k = new Date(c.k);
      and.push({ OR: [{ filledAt: { lt: k } }, { filledAt: k, id: { lt: c.i } }] });
    }
    const rows = await this.db.tx.fuelLog.findMany({
      where: { AND: and },
      include: INCLUDE,
      orderBy: [{ filledAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const hasMore = rows.length > limit;
    const slice = hasMore ? rows.slice(0, limit) : rows;
    const last = slice[slice.length - 1];
    const names = await this.userNames(slice.flatMap((r) => [r.createdBy, r.decidedBy]));
    const self = await this.selfSet(slice);
    return {
      data: slice.map((r) => this.dto(r, origin, names, self.has(r.id))),
      nextCursor:
        hasMore && last
          ? Buffer.from(JSON.stringify({ k: last.filledAt.toISOString(), i: last.id })).toString(
              'base64url',
            )
          : null,
      hasMore,
    };
  }

  async get(id: string, origin: string): Promise<FuelLogDto> {
    const r = await this.db.tx.fuelLog.findUnique({ where: { id }, include: INCLUDE });
    if (!r) throw new ProblemException('not_found');
    const names = await this.userNames([r.createdBy, r.decidedBy]);
    const self = await this.selfSet([r]);
    return this.dto(r, origin, names, self.has(r.id));
  }

  /**
   * KPI ของหน้า (ต้นแบบ kpisF('fuel')) — "เดือนนี้" = เดือนปัจจุบันตามเวลาไทย · ไม่นับรายการที่แจ้งผิดปกติ
   * กม./ลิตรเฉลี่ย = Σ ระยะ ÷ Σ ลิตร ของรอบเต็มถัง (ถ่วงน้ำหนัก — ต้นแบบเฉลี่ยอัตราตรง ๆ) · รายการผิดปกติ = ช่วงเดียวกับการ์ดอื่น
   * (ต้นแบบนับทุกช่วง) [review lead 1 ธ.ค. 2569 — spec/12 §3 แถว P2D-ST5-T06]
   */
  async summary(): Promise<FuelLogSummaryDto> {
    const tx = this.db.tx;
    const today = bangkokDay(this.clock.now());
    const [y, m] = today.split('-').map(Number) as [number, number];
    const start = new Date(`${today.slice(0, 7)}-01T00:00:00+07:00`);
    const nextMonth = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
    const end = new Date(`${nextMonth}-01T00:00:00+07:00`);
    const month = { filledAt: { gte: start, lt: end }, status: { not: 'REJECTED' } };
    const [liters, amount, kmpl, anomalyCount, groups] = await Promise.all([
      tx.fuelLog.aggregate({ where: { ...month, entryType: 'FUEL' }, _sum: { liters: true } }),
      tx.fuelLog.aggregate({ where: month, _sum: { amount: true } }),
      tx.fuelLog.aggregate({
        where: { ...month, cycleLiters: { not: null } },
        _sum: { cycleDistanceKm: true, cycleLiters: true },
      }),
      tx.fuelLog.count({
        where: {
          filledAt: { gte: start, lt: end },
          OR: [{ anomalyFlag: true }, { status: 'REJECTED' }],
        },
      }),
      tx.fuelLog.groupBy({ by: ['entryType'], _count: { _all: true } }),
    ]);
    const c = (t: string) => groups.find((g) => g.entryType === t)?._count._all ?? 0;
    const avg = weightedKmPerLiter(
      Number(kmpl._sum.cycleDistanceKm ?? 0),
      Number(kmpl._sum.cycleLiters ?? 0),
    );
    return {
      month: today.slice(0, 7),
      from: start.toISOString(),
      to: end.toISOString(),
      litersThisMonth: (liters._sum.liters ?? new Prisma.Decimal(0)).toFixed(2),
      amountThisMonth: (amount._sum.amount ?? new Prisma.Decimal(0)).toFixed(2),
      avgKmPerLiter: avg === null ? null : avg.toFixed(2),
      anomalyCount,
      counts: {
        FUEL: c('FUEL'),
        TOLL: c('TOLL'),
        FINE_PARKING: c('FINE') + c('PARKING'),
        OTHER: c('OTHER'),
      },
    };
  }

  // ---------- บันทึก ----------

  /** บันทึกด้วยมือ (เว็บ/Open API) — source MANUAL · ใบเสร็จไม่บังคับ (ต้นแบบมี "ยังไม่แนบ") */
  async create(input: CreateFuelLogDto, origin: string): Promise<FuelLogDto> {
    const vehicleId = tryDecodeId('vehicle', input.vehicleId);
    const driverId = input.driverId ? tryDecodeId('driver', input.driverId) : null;
    if (input.driverId && !driverId)
      throw field422('driverId', 'invalid_reference', 'driver not found');
    const tripId = input.tripId ? tryDecodeId('trip', input.tripId) : null;
    if (input.tripId && !tripId) throw field422('tripId', 'invalid_reference', 'trip not found');
    const docId = input.receiptDocumentId ? tryDecodeId('document', input.receiptDocumentId) : null;
    if (input.receiptDocumentId && !docId)
      throw field422('receiptDocumentId', 'not_found', 'document not found');
    const advId = input.cashAdvanceId ? tryDecodeId('cashAdvance', input.cashAdvanceId) : null;
    if (input.cashAdvanceId && !advId)
      throw field422('cashAdvanceId', 'invalid_reference', 'cash advance not found');
    const id = await this.insert({
      vehicleId: vehicleId ?? randomUUID(),
      driverId,
      tripId,
      entryType: input.entryType,
      filledAt: input.filledAt,
      liters: input.liters ?? null,
      pricePerLiter: input.pricePerLiter ?? null,
      amount: input.amount,
      fuelType: input.fuelType ?? null,
      odometerKm: input.odometerKm ?? null,
      isFullTank: input.isFullTank ?? false,
      station: input.station?.trim() || null,
      stationLat: null,
      stationLng: null,
      receiptDocumentId: docId,
      cashAdvanceId: advId,
      advanceMode: 'explicit',
      note: input.note?.trim() || null,
      source: 'MANUAL',
      clientEventId: null,
    });
    return this.get(id, origin);
  }

  /**
   * ค่าใช้จ่ายจากแอปคนขับ (docs/01 §5.5 `POST /driver/expenses` · แอป M15 — P2D-ST5-T05)
   * - idempotent ด้วย `clientEventId` (ส่งซ้ำได้รายการเดิม) · ใบเสร็จบังคับ (docs/04 E2 M8)
   * - ใบเสร็จอ้างด้วย `doc_…` หรือ `clientDocumentId` (UUID) ที่ยังไม่อัปโหลด (แอปออฟไลน์ — ไฟล์ส่งหลังรายการ) → เก็บใน
   *   `receipt_client_document_id` แล้วผูกเมื่อไฟล์ READY (`bindDriverReceipt`) · ไฟล์ต้องเป็นของคนขับคนนี้
   * - น้ำมัน (plan/14 P2D-ST5-T05): ลิตร + เลขไมล์บังคับ · ลิตร ≤ ความจุถัง × 1.05 (`liters_exceed_tank`) ·
   *   |ลิตร × ราคา/ลิตร − ยอด| ≤ 1.00 (`amount_mismatch`) — เฉพาะช่องทางแอป (บันทึกมือในเว็บ = ธงผิดปกติเหมือนเดิม)
   * - รถ = รถของเที่ยว (ถ้าระบุ) ไม่งั้นรถประจำของคนขับ · ไม่มี = 422 `vehicle_required`
   * - `cash_advance_id` = เงินเบิกที่เปิดอยู่ของคนขับ (เบิกแล้ว/รอเคลียร์ — เที่ยวเดียวกันก่อน แล้วล่าสุด) ถ้ามี
   */
  async recordFromDriver(
    driverId: string,
    input: DriverExpenseInput,
    origin: string,
  ): Promise<FuelLogDto> {
    const id = await this.recordFromDriverId(driverId, input);
    return this.get(id, origin);
  }

  /** เหมือน `recordFromDriver` แต่คืน id (uuid) + `out.created` (false = ส่งซ้ำ) — ให้ sync batch ของแอปใช้ */
  async recordFromDriverId(
    driverId: string,
    input: DriverExpenseInput,
    out: { created?: boolean } = {},
  ): Promise<string> {
    const tx = this.db.tx;
    if (!UUID_RE.test(driverId)) throw new ProblemException('not_found');
    const cev = String(input.clientEventId ?? '').trim();
    if (!cev || cev.length > 100)
      throw field422('clientEventId', 'required', 'clientEventId is required (≤ 100 chars)');
    // ส่งซ้ำพร้อมกัน (ออฟไลน์ sync) เข้าคิวต่อคนขับ + event — ไม่ชน unique (กัน P2002 ที่ทำให้ transaction ล้ม)
    await lockKey(tx, `fuel_log.cev:${driverId}:${cev}`);
    const dup = await tx.fuelLog.findFirst({ where: { driverId, clientEventId: cev } });
    if (dup) {
      out.created = false;
      return dup.id;
    }
    const driver = await tx.driver.findFirst({ where: { id: driverId, deletedAt: null } });
    if (!driver) throw new ProblemException('not_found');
    // id ภายนอก (trp_… / doc_…) → uuid · ผิดรูป = 422 (ไม่ใช่ 500)
    const tripId = input.tripId ? tryDecodeId('trip', input.tripId) : null;
    if (input.tripId && !tripId) throw field422('tripId', 'invalid_reference', 'trip not found');
    const ref = input.receiptDocumentId ? String(input.receiptDocumentId) : '';
    if (!ref) throw field422('receiptDocumentId', 'required', 'receipt photo is required');
    if (!DRIVER_DOC_REF.test(ref))
      throw field422('receiptDocumentId', 'not_found', 'document not found');
    const doc = (await loadRefDocs(tx, [ref])).get(ref) ?? null;
    if (doc && doc.createdBy !== driverActor(driverId))
      throw field422('receiptDocumentId', 'not_found', 'document not found');
    if (!doc && ref.startsWith('doc_'))
      throw field422('receiptDocumentId', 'not_found', 'document not found');
    // พร้อมแล้ว = ผูกตอนบันทึก · ยังไม่มา/ยังอัปโหลดไม่เสร็จ = ผูกเมื่อ READY
    const readyDoc = doc && doc.status === 'READY' ? doc.id : null;
    let vehicleId = driver.defaultVehicleId;
    if (tripId) {
      const trip = await tx.trip.findUnique({ where: { id: tripId } });
      if (!trip || (trip.driverId !== driverId && trip.reliefDriverId !== driverId))
        throw field422('tripId', 'invalid_reference', 'trip not found');
      vehicleId = trip.vehicleId ?? vehicleId;
    }
    if (!vehicleId) throw field422('vehicleId', 'vehicle_required', 'no vehicle for this expense');
    if (input.entryType === 'FUEL') {
      if (input.liters === null || input.liters === undefined)
        throw field422('liters', 'required', 'liters is required for fuel');
      if (input.odometerKm === null || input.odometerKm === undefined)
        throw field422('odometerKm', 'required', 'odometerKm is required for fuel');
      const v = await tx.vehicle.findFirst({
        where: { id: vehicleId },
        select: { tankCapacityL: true },
      });
      if (
        v?.tankCapacityL &&
        new Prisma.Decimal(input.liters).greaterThan(
          new Prisma.Decimal(v.tankCapacityL).mul('1.05'),
        )
      )
        throw field422(
          'liters',
          'liters_exceed_tank',
          `liters must not exceed tank capacity × 1.05 (${v.tankCapacityL} L)`,
        );
      if (input.pricePerLiter !== null && input.pricePerLiter !== undefined) {
        const calc = new Prisma.Decimal(input.liters).mul(input.pricePerLiter);
        if (calc.minus(input.amount).abs().greaterThan(1))
          throw field422(
            'amount',
            'amount_mismatch',
            'amount must equal liters × pricePerLiter (± 1.00)',
          );
      }
    }
    const id = await this.insert({
      vehicleId,
      driverId,
      tripId,
      entryType: input.entryType,
      filledAt: input.occurredAt,
      liters: input.liters ?? null,
      pricePerLiter: input.pricePerLiter ?? null,
      amount: input.amount,
      fuelType: null,
      odometerKm: input.odometerKm ?? null,
      isFullTank: input.isFullTank ?? false,
      station: input.stationName?.trim() || null,
      stationLat: input.gps?.lat ?? null,
      stationLng: input.gps?.lng ?? null,
      receiptDocumentId: readyDoc,
      receiptClientRef: readyDoc ? null : ref,
      cashAdvanceId: null,
      advanceMode: 'auto',
      note: input.note?.trim() || null,
      source: 'DRIVER_APP',
      clientEventId: cev,
    });
    out.created = true;
    return id;
  }

  /**
   * P2D-ST5-T05 ใบเสร็จจากแอปที่อัปโหลดเสร็จทีหลัง → ผูกกับบันทึกที่รออยู่ (`receipt_client_document_id`) + ค่าใช้จ่ายของเงินเบิกที่ผูกไว้
   * เรียกจากงานไฟล์ของแอป (DriverFilesService.onReady) · คืนจำนวนบันทึกที่ผูก
   */
  async bindDriverReceipts(
    driverId: string,
    resolve: (refs: string[]) => Promise<Map<string, { id: string; status: string; kind: string }>>,
  ): Promise<number> {
    const tx = this.db.tx;
    const waiting = await tx.fuelLog.findMany({
      where: { driverId, receiptDocumentId: null, receiptClientRef: { not: null } },
      select: { id: true, receiptClientRef: true },
    });
    if (!waiting.length) return 0;
    const docs = await resolve(waiting.map((w) => w.receiptClientRef!));
    let n = 0;
    for (const w of waiting) {
      const d = docs.get(w.receiptClientRef!);
      if (!d || d.status !== 'READY' || d.kind !== RECEIPT_KIND) continue;
      const bound = await tx.storedDocument.updateMany({
        where: { id: d.id, entityId: null },
        data: { entityType: ENTITY, entityId: w.id },
      });
      if (bound.count !== 1) continue;
      await tx.fuelLog.update({
        where: { id: w.id },
        data: { receiptDocumentId: d.id, receiptClientRef: null, version: { increment: 1 } },
      });
      await tx.cashAdvanceExpense.updateMany({
        where: { source: 'FUEL_LOG', sourceRefId: w.id, receiptDocumentId: null },
        data: { receiptDocumentId: d.id },
      });
      await this.audit.record({
        action: 'fuel_log.receipt_attached',
        entityType: ENTITY,
        entityId: w.id,
        after: { receiptDocumentId: d.id },
      });
      n++;
    }
    return n;
  }

  /**
   * จ่ายน้ำมันจากถังบริษัท (P2-FLEET-T03 — spec/06 FLT-166/180) → บันทึกน้ำมันของรถ source COMPANY_TANK "รอตรวจ"
   * ราคา/ลิตร = ต้นทุนเฉลี่ยถัง (ปัด 2 ตำแหน่งตามคอลัมน์) · ยอด = ลิตร × ต้นทุนเฉลี่ย 4 ตำแหน่ง (คิดโดยผู้เรียก) ·
   * ไม่ผูกเงินเบิก · ตรวจผิดปกติเหมือนบันทึกอื่น (ลิตรเกินถังรถ/เลขไมล์ถอยหลัง/ชนิดน้ำมันไม่ตรง/กม.ต่อลิตร)
   * @returns id ของบันทึก (uuid)
   */
  async recordFromTank(x: {
    movementId: string;
    vehicleId: string;
    driverId: string | null;
    filledAt: string;
    liters: string;
    pricePerLiter: string;
    amount: string;
    fuelType: string | null;
    odometerKm: number;
    isFullTank: boolean;
    station: string;
    note: string | null;
  }): Promise<string> {
    return this.insert({
      vehicleId: x.vehicleId,
      driverId: x.driverId,
      tripId: null,
      entryType: 'FUEL',
      filledAt: x.filledAt,
      liters: x.liters,
      pricePerLiter: x.pricePerLiter,
      amount: x.amount,
      fuelType: x.fuelType,
      odometerKm: x.odometerKm,
      isFullTank: x.isFullTank,
      station: x.station,
      stationLat: null,
      stationLng: null,
      receiptDocumentId: null,
      cashAdvanceId: null,
      advanceMode: 'explicit',
      note: x.note,
      source: 'COMPANY_TANK',
      clientEventId: null,
      externalRef: x.movementId,
    });
  }

  /**
   * ยกเลิกรายการจ่ายจากถัง (P2-FLEET-T03) → บันทึกน้ำมันที่ยัง "รอตรวจ" = แจ้งผิดปกติ (ไม่ลงต้นทุนรถ) ด้วยเหตุผลเดียวกัน
   * ตรวจแล้ว (ลงต้นทุนรถแล้ว) = 409 — ต้นทุนรถเป็น ledger แก้ย้อนไม่ได้ · แจ้งผิดปกติแล้ว = ไม่ต้องทำอะไร
   * ผู้ยกเลิกรายการจ่ายไม่ติด maker-checker ของการตรวจบันทึกน้ำมัน (เป็นการยกเลิกที่ต้นทาง — สิทธิ์ `fuel-logs:approve`)
   */
  async voidFromTank(fuelLogId: string, reason: string): Promise<void> {
    const peek = await this.db.tx.fuelLog.findUnique({
      where: { id: fuelLogId },
      select: { vehicleId: true },
    });
    if (!peek) return;
    await lockKey(this.db.tx, `fuel_log.vehicle:${peek.vehicleId}`);
    const log = await this.lock(fuelLogId, undefined);
    if (log.status === 'REJECTED') return;
    if (log.status !== 'PENDING') throw badState(log.status);
    await this.reject(log, reason);
  }

  /** สถานะบันทึกน้ำมัน (ใช้คิดว่ารายการจ่ายจากถังยกเลิกได้ไหม) */
  async statusOf(ids: string[]): Promise<Map<string, { logNo: string; status: string }>> {
    if (!ids.length) return new Map();
    const rows = await this.db.tx.fuelLog.findMany({
      where: { id: { in: ids } },
      select: { id: true, logNo: true, status: true },
    });
    return new Map(rows.map((r) => [r.id, { logNo: r.logNo, status: r.status }]));
  }

  private async insert(x: {
    vehicleId: string;
    driverId: string | null;
    tripId: string | null;
    entryType: FuelEntryType;
    filledAt: string;
    liters: string | null;
    pricePerLiter: string | null;
    amount: string;
    fuelType: string | null;
    odometerKm: number | null;
    isFullTank: boolean;
    station: string | null;
    stationLat: number | null;
    stationLng: number | null;
    receiptDocumentId: string | null;
    /** แอปคนขับ: ใบเสร็จที่ยังไม่อัปโหลด (ผูกเมื่อ READY) */
    receiptClientRef?: string | null;
    cashAdvanceId: string | null;
    /** explicit = ใช้ cashAdvanceId ที่ส่งมา · auto = หาเงินเบิกที่เปิดอยู่ของคนขับ */
    advanceMode: 'explicit' | 'auto';
    note: string | null;
    source: FuelSource;
    clientEventId: string | null;
    /** COMPANY_TANK = id รายการจ่ายจากถัง (unique ต่อ source) */
    externalRef?: string | null;
  }): Promise<string> {
    const tx = this.db.tx;
    const ctx = requestContext.require();
    const errors: { field: string; code: string; message: string }[] = [];
    const err = (field: string, code: string, message: string) =>
      errors.push({ field, code, message });
    const filledAt = new Date(x.filledAt);
    if (Number.isNaN(filledAt.getTime())) err('filledAt', 'invalid_date', 'filledAt is invalid');
    else if (filledAt.getTime() > this.clock.now().getTime() + 5 * 60_000)
      err('filledAt', 'in_future', 'filledAt cannot be in the future');
    if (!/^\d{1,12}(\.\d{1,2})?$/.test(x.amount) || Number(x.amount) <= 0)
      err('amount', 'out_of_range', 'amount must be > 0');
    const isFuel = x.entryType === 'FUEL';
    if (!isFuel) {
      // รายการที่ไม่ใช่น้ำมันใช้แค่ amount (docs/01)
      if (x.liters !== null) err('liters', 'not_applicable', 'liters is only for FUEL');
      if (x.pricePerLiter !== null)
        err('pricePerLiter', 'not_applicable', 'pricePerLiter is only for FUEL');
      if (x.fuelType !== null) err('fuelType', 'not_applicable', 'fuelType is only for FUEL');
      if (x.isFullTank) err('isFullTank', 'not_applicable', 'isFullTank is only for FUEL');
    }
    if (x.liters !== null && !(Number(x.liters) > 0))
      err('liters', 'out_of_range', 'liters must be > 0');
    if (x.pricePerLiter !== null && !(Number(x.pricePerLiter) > 0))
      err('pricePerLiter', 'out_of_range', 'pricePerLiter must be > 0');
    if (isFuel && x.isFullTank && x.liters === null)
      err('liters', 'required', 'liters is required for a full tank');
    const vehicle = await tx.vehicle.findFirst({ where: { id: x.vehicleId, deletedAt: null } });
    if (!vehicle) err('vehicleId', 'invalid_reference', 'vehicle not found');
    let driverId = x.driverId;
    if (driverId) {
      const d = await tx.driver.findFirst({ where: { id: driverId, deletedAt: null } });
      if (!d) err('driverId', 'invalid_reference', 'driver not found');
    }
    if (x.tripId) {
      const t = await tx.trip.findUnique({ where: { id: x.tripId } });
      if (!t) err('tripId', 'invalid_reference', 'trip not found');
      else if (t.vehicleId && t.vehicleId !== x.vehicleId && t.trailerId !== x.vehicleId)
        err('tripId', 'trip_vehicle_mismatch', 'trip does not use this vehicle');
    }
    // เงินเบิก: ของคนขับคนเดียวกัน + ยังรับค่าใช้จ่ายได้ (เบิกแล้ว/รอเคลียร์)
    let advance: CashAdvance | null = null;
    if (x.advanceMode === 'explicit' && x.cashAdvanceId) {
      advance = await tx.cashAdvance.findUnique({ where: { id: x.cashAdvanceId } });
      if (!advance) err('cashAdvanceId', 'invalid_reference', 'cash advance not found');
      else if (advance.status === 'SUBMITTED')
        // รออนุมัติ = ผู้อนุมัติกำลังตรวจชุดนี้ — เพิ่มรายการใหม่ไม่ได้ (ตีกลับก่อน) [review lead 1 ธ.ค. 2569]
        err('cashAdvanceId', 'advance_submitted', 'cash advance is pending approval');
      else if (!['PAID', 'CLEARING'].includes(advance.status))
        err('cashAdvanceId', 'advance_closed', 'cash advance is already cleared or cancelled');
      else if (driverId && driverId !== advance.driverId)
        err('cashAdvanceId', 'advance_driver_mismatch', 'cash advance belongs to another driver');
      else driverId = advance.driverId;
    } else if (x.advanceMode === 'auto' && driverId) {
      const open = await tx.cashAdvance.findMany({
        where: { driverId, status: { in: ['PAID', 'CLEARING'] } },
        orderBy: [{ advanceDate: 'desc' }, { createdAt: 'desc' }],
      });
      advance = open.find((a) => x.tripId && a.tripId === x.tripId) ?? open[0] ?? null;
    }
    if (x.receiptDocumentId) await this.checkReceipt(x.receiptDocumentId, err);
    if (errors.length) throw new ProblemException('validation_failed', undefined, errors);

    // กม./ลิตร + ผิดปกติ — lock ต่อรถ (บันทึกพร้อมกันของรถคันเดียวกันเข้าคิว)
    await lockKey(tx, `fuel_log.vehicle:${x.vehicleId}`);
    const v = vehicle!;
    const liters = x.liters === null ? null : Number(x.liters);
    const cyc =
      isFuel && x.isFullTank && x.odometerKm !== null && liters !== null
        ? await this.cycle(v.id, filledAt, x.odometerKm, liters, null)
        : null;
    const kmpl = cyc?.kmpl ?? null;
    const avgKmpl = await this.vehicleAvg(v.id, null);
    const floor = x.odometerKm !== null ? await this.vehicles.odometerFloor(v.id, filledAt) : null;
    const anomalies = fuelAnomalies({
      entryType: x.entryType,
      liters,
      tankCapacityL: v.tankCapacityL,
      odometerKm: x.odometerKm,
      odometerFloorKm: floor,
      fuelType: x.fuelType,
      vehicleFuelType: v.fuelType,
      kmPerLiter: kmpl,
      vehicleAvgKmPerLiter: avgKmpl,
    });

    const id = randomUUID();
    const logNo = await this.issueLogNo(ctx.tenantId!);
    await tx.fuelLog.create({
      data: {
        id,
        tenantId: ctx.tenantId!,
        logNo,
        vehicleId: v.id,
        driverId,
        tripId: x.tripId,
        entryType: x.entryType,
        filledAt,
        liters: x.liters,
        pricePerLiter: x.pricePerLiter,
        amount: x.amount,
        fuelType: x.fuelType,
        odometerKm: x.odometerKm,
        isFullTank: x.isFullTank,
        station: x.station,
        stationLat: x.stationLat,
        stationLng: x.stationLng,
        source: x.source,
        clientEventId: x.clientEventId,
        receiptClientRef: x.receiptClientRef ?? null,
        externalRef: x.externalRef ?? null,
        cashAdvanceId: advance?.id ?? null,
        kmPerLiterCalc: kmpl,
        cycleDistanceKm: cyc?.distance ?? null,
        cycleLiters: cyc?.liters ?? null,
        vehicleAvgKmPerLiter: avgKmpl,
        anomalyFlag: anomalies.length > 0,
        anomalyReason: anomalies.length ? anomalies.join(',') : null,
        note: x.note,
        createdBy: ctx.actorId ?? null,
      },
    });
    if (x.receiptDocumentId) await this.bindReceipt(x.receiptDocumentId, id);
    // บันทึกย้อนหลัง: รอบเต็มถังถัดไปต้องคิดลิตร/ระยะใหม่
    if (isFuel) await this.recomputeNextFull(v.id, filledAt);
    if (advance)
      // ค่าใช้จ่ายของเงินเบิก (รอตรวจ) — ยอดคงเหลือลดเมื่อรายการนี้ตรวจแล้ว
      await this.advances.linkExpense({
        cashAdvanceId: advance.id,
        source: 'FUEL_LOG',
        sourceRefId: id,
        category: x.entryType,
        amount: x.amount,
        receiptDocumentId: x.receiptDocumentId,
        receiptOwnedBySource: true,
      });
    await this.audit.record({
      action: 'fuel_log.created',
      entityType: ENTITY,
      entityId: id,
      after: {
        logNo,
        source: x.source,
        entryType: x.entryType,
        vehicleId: v.id,
        driverId,
        tripId: x.tripId,
        filledAt: filledAt.toISOString(),
        liters: x.liters,
        pricePerLiter: x.pricePerLiter,
        amount: x.amount,
        odometerKm: x.odometerKm,
        isFullTank: x.isFullTank,
        cashAdvanceId: advance?.id ?? null,
        kmPerLiter: kmpl,
        anomalies,
        receiptDocumentId: x.receiptDocumentId,
        status: 'PENDING',
      },
    });
    return id;
  }

  // ---------- ตรวจแล้ว / แจ้งผิดปกติ ----------

  async decide(
    id: string,
    action: 'approve' | 'reject',
    reason: string,
    expected: number | undefined,
    origin: string,
  ): Promise<FuelLogDto> {
    const ctx = requestContext.require();
    // ลำดับล็อกเดียวกับการบันทึก (insert): key ต่อรถ → เงินเบิก → บันทึกน้ำมัน — กัน deadlock
    const peek = await this.db.tx.fuelLog.findUnique({
      where: { id },
      select: { cashAdvanceId: true, vehicleId: true },
    });
    if (!peek) throw new ProblemException('not_found');
    await lockKey(this.db.tx, `fuel_log.vehicle:${peek.vehicleId}`);
    if (peek.cashAdvanceId)
      await this.db.tx
        .$queryRaw`SELECT id FROM cash_advance WHERE id = ${peek.cashAdvanceId}::uuid FOR UPDATE`;
    const log = await this.lock(id, expected);
    if (log.status !== 'PENDING') throw badState(log.status);
    // รายการจากการอนุมัติเคลียร์เงินเบิกถูกตัดสินที่เงินเบิกแล้ว (สร้างเป็น "ตรวจแล้ว" เสมอ)
    if (await sameHuman(this.db.tx, log.createdBy, ctx.actorId))
      throw new ProblemException('self_approval_forbidden');
    if (action === 'approve') await this.approve(log, reason, true);
    else await this.reject(log, reason);
    return this.get(id, origin);
  }

  private async approve(log: FuelLog, reason: string, syncAdvance: boolean): Promise<void> {
    const tx = this.db.tx;
    const ctx = requestContext.require();
    const now = this.clock.now();
    await tx.fuelLog.update({
      where: { id: log.id },
      data: {
        status: 'APPROVED',
        decidedBy: ctx.actorId ?? 'unknown',
        decidedAt: now,
        decisionReason: reason,
        version: { increment: 1 },
      },
    });
    const costId = await this.postCost(log);
    let odometerRecorded = false;
    // เลขไมล์ลงประวัติเฉพาะรถบริษัทที่ยังไม่ถูกลบ (รถร่วม/ลบแล้ว = ไม่ลง แต่ยังอนุมัติได้)
    const veh = await tx.vehicle.findUnique({
      where: { id: log.vehicleId },
      select: { ownership: true, deletedAt: true },
    });
    if (log.odometerKm !== null && veh?.ownership === 'OWN' && !veh.deletedAt)
      odometerRecorded = await this.vehicles.recordFromFuelLog(
        log.vehicleId,
        Number(log.odometerKm),
        log.filledAt,
        log.logNo,
      );
    if (syncAdvance && log.cashAdvanceId)
      await this.advances.setLinkedExpenseStatus('FUEL_LOG', log.id, 'APPROVED', reason);
    await this.audit.record({
      action: 'fuel_log.approved',
      entityType: ENTITY,
      entityId: log.id,
      before: { status: log.status },
      after: { status: 'APPROVED', vehicleCostId: costId, odometerRecorded },
      reason,
    });
  }

  private async reject(log: FuelLog, reason: string): Promise<void> {
    const tx = this.db.tx;
    const ctx = requestContext.require();
    await tx.fuelLog.update({
      where: { id: log.id },
      data: {
        status: 'REJECTED',
        decidedBy: ctx.actorId ?? 'unknown',
        decidedAt: this.clock.now(),
        decisionReason: reason,
        version: { increment: 1 },
      },
    });
    if (log.cashAdvanceId)
      await this.advances.setLinkedExpenseStatus('FUEL_LOG', log.id, 'REJECTED', reason);
    // รายการที่ตีกลับไม่นับในรอบเต็มถัง → คิดรอบถัดไปใหม่
    if (log.entryType === 'FUEL') await this.recomputeNextFull(log.vehicleId, log.filledAt);
    await this.audit.record({
      action: 'fuel_log.rejected',
      entityType: ENTITY,
      entityId: log.id,
      before: { status: log.status },
      after: { status: 'REJECTED' },
      reason,
    });
  }

  /**
   * ต้นทุนรถ 1 แถวต่อบันทึก (docs/01 §3.8 · หมวด = ประเภทรายการ) — รถบริษัทเท่านั้น (แบบเอกสารรถ ST2-T17;
   * รถร่วมไม่ใช่ต้นทุนของเรา) · วันที่ = วันที่เติม (เวลาไทย) · มีแล้ว = ไม่สร้างซ้ำ (partial unique)
   */
  private async postCost(log: FuelLog): Promise<string | null> {
    const tx = this.db.tx;
    const v = await tx.vehicle.findUnique({ where: { id: log.vehicleId } });
    if (!v || v.ownership !== 'OWN') return null;
    const exists = await tx.vehicleCost.findFirst({
      where: { sourceType: COST_SOURCE, sourceId: log.id },
    });
    if (exists) return exists.id;
    const ctx = requestContext.require();
    const c = await tx.vehicleCost.create({
      data: {
        tenantId: ctx.tenantId!,
        vehicleId: log.vehicleId,
        category: log.entryType,
        amount: log.amount,
        occurredOn: new Date(`${bangkokDay(log.filledAt)}T00:00:00Z`),
        sourceType: COST_SOURCE,
        sourceId: log.id,
        note: [log.logNo, log.station].filter(Boolean).join(' · '),
        createdBy: ctx.actorId ?? null,
      },
    });
    return c.id;
  }

  // ---------- เงินเบิก: อนุมัติเคลียร์ ----------

  /**
   * อนุมัติเคลียร์เงินเบิก (ใน transaction เดียวกัน — ก่อนเงินเบิกเปลี่ยนเป็นเคลียร์แล้ว):
   * (1) บันทึกน้ำมันที่ผูกไว้และยังรอตรวจ → ตรวจแล้ว (ต้นทุนรถ + เลขไมล์) + ค่าใช้จ่ายของเงินเบิก → อนุมัติ
   * (2) รายการเคลียร์ที่กรอกในเว็บ หมวดน้ำมัน/ทางด่วน/จอด/ปรับ → fuel_log source CASH_ADVANCE (ตรวจแล้ว) + ต้นทุนรถ
   *     — รถ = รถของเที่ยวที่เบิก ไม่งั้นรถประจำคนขับ · ไม่มีรถ = 422 `vehicle_required` (ตรวจตอนส่งเคลียร์ด้วย)
   * - maker-checker: ผู้อนุมัติเคลียร์ต้องไม่ใช่ผู้บันทึกน้ำมันที่ผูกไว้ (403 — ไม่ข้ามเงียบ)
   */
  private async onAdvanceApproved(x: {
    advance: CashAdvance;
    pending: CashAdvanceExpense[];
    reason: string;
  }): Promise<void> {
    const tx = this.db.tx;
    for (const e of x.pending) {
      if (e.source !== 'FUEL_LOG' || !e.sourceRefId) continue;
      if (!(await tx.fuelLog.findUnique({ where: { id: e.sourceRefId }, select: { id: true } })))
        continue;
      const log = await this.lock(e.sourceRefId, undefined);
      if (log.status !== 'PENDING') continue;
      if (await sameHuman(tx, log.createdBy, requestContext.require().actorId))
        throw new ProblemException('self_approval_forbidden');
      await this.approve(log, x.reason, true);
    }
    const manual = x.pending.filter(
      (e) => e.source === 'MANUAL' && ADVANCE_VEHICLE_CATEGORIES.includes(e.category),
    );
    if (!manual.length) return;
    const vehicleId = await this.advanceVehicle(x.advance);
    if (!vehicleId) throw vehicleRequired();
    const ctx = requestContext.require();
    // วันที่ของค่าใช้จ่าย = วันที่เบิก (รายการเคลียร์ไม่มีวัน/เวลาเติม) — เที่ยงวันเวลาไทย
    const noon = new Date(`${x.advance.advanceDate.toISOString().slice(0, 10)}T12:00:00+07:00`);
    const now = this.clock.now();
    // ไม่ให้อยู่ในอนาคต (เบิกวันนี้ก่อนเที่ยง) — min(เที่ยงวันที่เบิก, ตอนนี้)
    const filledAt = noon.getTime() > now.getTime() ? now : noon;
    for (const e of manual) {
      const dup = await tx.fuelLog.findFirst({
        where: { source: 'CASH_ADVANCE', externalRef: e.id },
      });
      if (dup) continue;
      const id = randomUUID();
      const logNo = await this.issueLogNo(ctx.tenantId!);
      const log = await tx.fuelLog.create({
        data: {
          id,
          tenantId: ctx.tenantId!,
          logNo,
          vehicleId,
          driverId: x.advance.driverId,
          tripId: x.advance.tripId,
          entryType: e.category,
          filledAt,
          amount: e.amount,
          source: 'CASH_ADVANCE',
          externalRef: e.id,
          // ไฟล์ยังเป็นของรายการเคลียร์ (อ้างอิงเท่านั้น)
          receiptDocumentId: e.receiptDocumentId,
          cashAdvanceId: x.advance.id,
          status: 'APPROVED',
          decidedBy: ctx.actorId ?? 'unknown',
          decidedAt: this.clock.now(),
          decisionReason: x.reason,
          createdBy: ctx.actorId ?? null,
        },
      });
      const costId = await this.postCost(log);
      await this.audit.record({
        action: 'fuel_log.created',
        entityType: ENTITY,
        entityId: id,
        after: {
          logNo,
          source: 'CASH_ADVANCE',
          entryType: e.category,
          vehicleId,
          amount: e.amount.toFixed(2),
          cashAdvanceId: x.advance.id,
          cashAdvanceExpenseId: encodeId('cashAdvanceExpense', e.id),
          status: 'APPROVED',
          vehicleCostId: costId,
        },
        reason: x.reason,
      });
    }
  }

  /** รถของเงินเบิก: รถของเที่ยวที่เบิก ไม่งั้นรถประจำคนขับ */
  private async advanceVehicle(a: CashAdvance): Promise<string | null> {
    const tx = this.db.tx;
    if (a.tripId) {
      const v = (await tx.trip.findUnique({ where: { id: a.tripId } }))?.vehicleId;
      if (v) return v;
    }
    return (await tx.driver.findUnique({ where: { id: a.driverId } }))?.defaultVehicleId ?? null;
  }

  /**
   * ส่ง/อนุมัติเคลียร์ที่มีรายการหมวดน้ำมัน/ทางด่วน/จอด/ปรับ ต้องหารถได้ (ต้นทุนรถต้องลงคันใดคันหนึ่ง — ไม่ข้ามเงียบ)
   * [review lead 1 ธ.ค. 2569 — ทางระมัดระวัง]
   */
  private async checkAdvanceVehicle(a: CashAdvance, categories: string[]): Promise<void> {
    if (!categories.some((c) => ADVANCE_VEHICLE_CATEGORIES.includes(c))) return;
    if (!(await this.advanceVehicle(a))) throw vehicleRequired();
  }

  /**
   * รอบเต็มถัง → เต็มถังที่จบที่ (filledAt, odometerKm): เต็มถังครั้งก่อน (ไม่ถูกตีกลับ) + ลิตรที่เติมหลังจากนั้นจนถึงครั้งนี้
   * `selfId` = แถวที่กำลังคิดใหม่ (ลิตรของตัวเองนับจาก `liters`) · คิดไม่ได้ = null
   */
  private async cycle(
    vehicleId: string,
    filledAt: Date,
    odometerKm: number,
    liters: number,
    selfId: string | null,
  ): Promise<{ distance: number; liters: number; kmpl: number } | null> {
    const tx = this.db.tx;
    const prev = await tx.fuelLog.findFirst({
      where: {
        vehicleId,
        entryType: 'FUEL',
        isFullTank: true,
        odometerKm: { not: null },
        status: { not: 'REJECTED' },
        filledAt: { lt: filledAt },
        ...(selfId ? { id: { not: selfId } } : {}),
      },
      orderBy: [{ filledAt: 'desc' }, { id: 'desc' }],
    });
    if (!prev) return null;
    const between = await tx.fuelLog.aggregate({
      where: {
        vehicleId,
        entryType: 'FUEL',
        status: { not: 'REJECTED' },
        filledAt: { gt: prev.filledAt, lt: filledAt },
        ...(selfId ? { id: { not: selfId } } : {}),
      },
      _sum: { liters: true },
    });
    const total = Number(between._sum.liters ?? 0) + liters;
    const kmpl = kmPerLiter(Number(prev.odometerKm), odometerKm, total);
    if (kmpl === null) return null;
    return {
      distance: Math.round((odometerKm - Number(prev.odometerKm)) * 10) / 10,
      liters: Math.round(total * 100) / 100,
      kmpl,
    };
  }

  /** ค่าเฉลี่ย กม./ลิตร ของรถ (ถ่วงน้ำหนัก Σ ระยะ ÷ Σ ลิตร ของรอบที่ไม่ถูกตีกลับ) — ไม่รวม `exceptId` */
  private async vehicleAvg(vehicleId: string, exceptId: string | null): Promise<number | null> {
    const r = await this.db.tx.fuelLog.aggregate({
      where: {
        vehicleId,
        status: { not: 'REJECTED' },
        cycleLiters: { not: null },
        ...(exceptId ? { id: { not: exceptId } } : {}),
      },
      _sum: { cycleDistanceKm: true, cycleLiters: true },
    });
    return weightedKmPerLiter(Number(r._sum.cycleDistanceKm ?? 0), Number(r._sum.cycleLiters ?? 0));
  }

  /**
   * บันทึกย้อนหลัง / ตีกลับรายการน้ำมัน → รอบเต็มถังถัดไป (หลัง `after`) คิดลิตร/ระยะ/กม.ต่อลิตรใหม่
   * รหัส KMPL_LOW/HIGH คิดใหม่เทียบค่าเฉลี่ย ณ ตอนบันทึกของแถวนั้น (ค่าที่แสดง = ค่าที่ใช้ตัดสิน) · ค่าคำนวณ ไม่ลง audit
   */
  private async recomputeNextFull(vehicleId: string, after: Date): Promise<void> {
    const tx = this.db.tx;
    const next = await tx.fuelLog.findFirst({
      where: {
        vehicleId,
        entryType: 'FUEL',
        isFullTank: true,
        odometerKm: { not: null },
        liters: { not: null },
        status: { not: 'REJECTED' },
        filledAt: { gt: after },
      },
      orderBy: [{ filledAt: 'asc' }, { id: 'asc' }],
    });
    if (!next) return;
    const cyc = await this.cycle(
      vehicleId,
      next.filledAt,
      Number(next.odometerKm),
      Number(next.liters),
      next.id,
    );
    const current = (next.anomalyReason ?? '')
      .split(',')
      .filter((a): a is FuelAnomaly => (FUEL_ANOMALIES as readonly string[]).includes(a));
    const codes = withKmplAnomaly(current, cyc?.kmpl ?? null, num(next.vehicleAvgKmPerLiter));
    await tx.fuelLog.update({
      where: { id: next.id },
      data: {
        kmPerLiterCalc: cyc?.kmpl ?? null,
        cycleDistanceKm: cyc?.distance ?? null,
        cycleLiters: cyc?.liters ?? null,
        anomalyFlag: codes.length > 0,
        anomalyReason: codes.length ? codes.join(',') : null,
      },
    });
  }

  // ---------- helpers ----------

  /** เลข FX — ชุดเลขสร้างตอนตั้ง tenant (bootstrap) · tenant ที่ยังไม่มีชุดนี้ สร้างให้ตอนใช้ครั้งแรก (แบบ ADV) */
  private async issueLogNo(tenantId: string): Promise<string> {
    const tx = this.db.tx;
    await tx.documentSeries.upsert({
      where: { tenantId_docType: { tenantId, docType: 'FX' } },
      create: { tenantId, docType: 'FX', prefix: 'FX-', resetPolicy: 'MONTHLY', perBranch: false },
      update: {},
    });
    return issueNumber(tx, tenantId, { docType: 'FX' });
  }

  /** ไฟล์ใบเสร็จ: มีอยู่, อัปโหลดเสร็จ, ชนิด RECEIPT, ยังไม่ผูกกับรายการอื่น */
  private async checkReceipt(
    docId: string,
    err: (field: string, code: string, message: string) => void,
  ): Promise<void> {
    const doc = await this.db.tx.storedDocument.findUnique({ where: { id: docId } });
    if (!doc) return err('receiptDocumentId', 'not_found', 'document not found');
    if (doc.status !== 'READY')
      return err('receiptDocumentId', 'not_uploaded', 'document upload is not complete');
    if (doc.kind !== RECEIPT_KIND)
      return err('receiptDocumentId', 'invalid_kind', `document kind must be ${RECEIPT_KIND}`);
    if (doc.entityId !== null)
      return err('receiptDocumentId', 'document_in_use', 'document belongs to another record');
  }

  private async bindReceipt(docId: string, id: string): Promise<void> {
    const tx = this.db.tx;
    const bound = await tx.storedDocument.updateMany({
      where: { id: docId, entityId: null },
      data: { entityType: ENTITY, entityId: id },
    });
    if (bound.count !== 1)
      throw field422('receiptDocumentId', 'document_in_use', 'document belongs to another record');
    await tx.fuelLog.update({ where: { id }, data: { receiptDocumentId: docId } });
  }

  /** ล็อกแถว (FOR UPDATE) + ตรวจ If-Match */
  private async lock(id: string, expected: number | undefined): Promise<FuelLog> {
    const tx = this.db.tx;
    const [r] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM fuel_log WHERE id = ${id}::uuid FOR UPDATE`;
    if (!r) throw new ProblemException('not_found');
    const log = await tx.fuelLog.findUniqueOrThrow({ where: { id } });
    if (expected !== undefined && expected !== log.version)
      throw new ProblemException('precondition_failed');
    return log;
  }

  /** รายการที่ผู้เรียกเป็นผู้บันทึก (maker-checker — ซ่อนปุ่มตรวจในหน้าเว็บ) */
  private async selfSet(rows: FuelLog[]): Promise<Set<string>> {
    const actor = requestContext.get()?.actorId ?? null;
    const out = new Set<string>();
    for (const r of rows)
      if (r.status === 'PENDING' && (await sameHuman(this.db.tx, r.createdBy, actor)))
        out.add(r.id);
    return out;
  }

  private async userNames(ids: (string | null)[]): Promise<Map<string, string>> {
    const uuids = [...new Set(ids.filter((x): x is string => !!x && UUID_RE.test(x)))];
    if (!uuids.length) return new Map();
    const users = await this.db.tx.appUser.findMany({
      where: { id: { in: uuids } },
      select: { id: true, name: true },
    });
    return new Map(users.map((u) => [u.id, u.name]));
  }

  private dto(r: Full, origin: string, names: Map<string, string>, self: boolean): FuelLogDto {
    const nm = (id: string | null) => (id && names.get(id)) ?? null;
    const doc = r.receiptDocument ? readyDocumentDto(r.receiptDocument, origin) : null;
    return {
      id: encodeId('fuelLog', r.id),
      logNo: r.logNo,
      entryType: r.entryType as FuelEntryType,
      status: r.status as FuelStatus,
      source: r.source as FuelSource,
      vehicle: {
        id: encodeId('vehicle', r.vehicle.id),
        plate: r.vehicle.plate,
        plateProvince: r.vehicle.plateProvince,
        ownership: r.vehicle.ownership,
      },
      driverId: r.driver ? encodeId('driver', r.driver.id) : null,
      driverName: r.driver?.name ?? null,
      tripId: r.trip ? encodeId('trip', r.trip.id) : null,
      tripNo: r.trip?.tripNo ?? null,
      filledAt: r.filledAt.toISOString(),
      liters: r.liters?.toFixed(2) ?? null,
      pricePerLiter: r.pricePerLiter?.toFixed(2) ?? null,
      amount: r.amount.toFixed(2),
      fuelType: r.fuelType,
      odometerKm: num(r.odometerKm),
      isFullTank: r.isFullTank,
      station: r.station,
      kmPerLiter: r.kmPerLiterCalc?.toFixed(2) ?? null,
      vehicleAvgKmPerLiter: r.vehicleAvgKmPerLiter?.toFixed(2) ?? null,
      anomalyFlag: r.anomalyFlag,
      anomalies: (r.anomalyReason ?? '')
        .split(',')
        .filter((a): a is FuelAnomaly => (FUEL_ANOMALIES as readonly string[]).includes(a)),
      receipt: doc
        ? {
            id: doc.id,
            mime: doc.mime,
            filename: doc.filename,
            bytes: doc.bytes,
            downloadUrl: doc.downloadUrl ?? null,
          }
        : null,
      cashAdvanceId: r.cashAdvance ? encodeId('cashAdvance', r.cashAdvance.id) : null,
      cashAdvanceNo: r.cashAdvance?.advanceNo ?? null,
      note: r.note,
      createdByName: nm(r.createdBy),
      createdAt: r.createdAt.toISOString(),
      decidedAt: r.decidedAt?.toISOString() ?? null,
      decidedByName: nm(r.decidedBy),
      decisionReason: r.decisionReason,
      createdBySelf: self,
      version: r.version,
    };
  }
}
