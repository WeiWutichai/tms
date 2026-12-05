import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma, type FuelTank, type FuelTankMovement } from '@prisma/client';
import {
  TANK_DEFAULT_TOLERANCE_L,
  TANK_DEFAULT_TOLERANCE_PCT,
  TANK_METER_TOLERANCE_CL,
  TANK_MOVEMENT_TYPES,
  clToLiters,
  decimalFromSatang,
  litersToCl,
  p4ToPrice,
  priceToP4,
  replayTank,
  replayTankAt,
  tankBalanceRange,
  tankMaxCl,
  tankAmountSatang,
  tankVarianceFlagged,
  tankVarianceThresholdCl,
  type TankMovementType,
  type TankReplayRow,
} from '@tms/domain';
import { AuditService } from '../../audit/audit.service';
import { Clock } from '../../common/clock';
import { encodeId, tryDecodeId } from '../../common/ids';
import { ProblemException, type FieldError } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { DbService } from '../../db/db.service';
import { FuelLogsService } from '../fuel-logs/fuel-logs.service';
import { NotificationEvents } from '../notifications/notification-events';
import { lockKey } from '../master/master-kit';
import type {
  CreateFuelTankDto,
  CreateTankDipDto,
  CreateTankDispenseDto,
  CreateTankReceiptDto,
  FuelTankDto,
  FuelTankListDto,
  FuelTankLossListDto,
  FuelTankLossQuery,
  FuelTankMovementDto,
  FuelTankMovementListQuery,
  FuelTankMovementPageDto,
  UpdateFuelTankDto,
} from './fuel-tank.dto';

/** audit entity */
const TANK = 'fuel_tank';
const MOVE = 'fuel_tank_movement';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const INCLUDE = {
  vehicle: { select: { id: true, plate: true, plateProvince: true } },
  driver: { select: { id: true, name: true } },
  fuelLog: { select: { id: true, logNo: true, status: true } },
} satisfies Prisma.FuelTankMovementInclude;
type Full = Prisma.FuelTankMovementGetPayload<{ include: typeof INCLUDE }>;

const field422 = (errors: FieldError[]) =>
  new ProblemException('validation_failed', undefined, errors);
const badState = (code: string, message: string) =>
  new ProblemException('invalid_state_transition', undefined, [{ field: 'id', code, message }]);
const cl = (d: Prisma.Decimal | null): bigint =>
  d === null ? 0n : (litersToCl(d.abs().toFixed(2)) ?? 0n) * (d.isNegative() ? -1n : 1n);
const ltr = (d: Prisma.Decimal | null) => (d === null ? null : d.toFixed(2));
/** เรียงตามเวลาเกิด แล้วเวลาที่บันทึก (รายการเวลาเดียวกัน) */
const ORDER = [
  { occurredAt: 'asc' },
  { createdAt: 'asc' },
  { id: 'asc' },
] satisfies Prisma.FuelTankMovementOrderByWithRelationInput[];
/** ต้นเดือน/ต้นเดือนถัดไป ตามเวลาไทย */
function bangkokMonth(now: Date): { month: string; from: Date; to: Date } {
  const d = new Date(now.getTime() + 7 * 3600_000).toISOString().slice(0, 7);
  const [y, m] = d.split('-').map(Number) as [number, number];
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  return {
    month: d,
    from: new Date(`${d}-01T00:00:00+07:00`),
    to: new Date(`${next}-01T00:00:00+07:00`),
  };
}
const isAfter = (a: FuelTankMovement, b: FuelTankMovement) =>
  a.occurredAt.getTime() > b.occurredAt.getTime() ||
  (a.occurredAt.getTime() === b.occurredAt.getTime() &&
    a.createdAt.getTime() > b.createdAt.getTime());

/**
 * ถังน้ำมันบริษัท (P2-FLEET-T03 — spec/06 FLT-J · spec/10 `FuelTank`/`TankMovement` · ต้นแบบ TMS v4 `tank`)
 * - รับเข้าถัง: ลิตร ≤ ความจุ × 102 % − คงเหลือ · ราคาซื้อ → ต้นทุนเฉลี่ย (FLT-180)
 * - จ่ายออก: รถบริษัท · ลิตร ≤ คงเหลือ (FLT-184) · สร้างบันทึกน้ำมันของรถ (source COMPANY_TANK, ต้นทุนเฉลี่ย) — ไม่คีย์ซ้ำ ·
 *   มิเตอร์หัวจ่าย (ไม่บังคับ) หลัง − ก่อน = ลิตร ± 0.5 · ไม่ต่อเนื่องกับรายการก่อน = เตือน (FLT-185)
 * - วัดยอด: ส่วนต่าง = วัดได้ − ยอดตามระบบ ณ เวลาวัด · เกินเกณฑ์ = ผิดปกติ (FLT-182) · ปรับยอดตามวัด (FLT-183) + เหตุผล + audit
 * - บันทึกย้อนหลังก่อนการวัดล่าสุดไม่ได้ · ยกเลิก (ไม่มีการลบ) ได้เฉพาะรายการที่ไม่มีการวัดหลังจากนั้น + เหตุผล + audit
 */
@Injectable()
export class FuelTanksService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly fuel: FuelLogsService,
    private readonly events: NotificationEvents,
  ) {}

  // ---------- ถัง ----------

  async list(): Promise<FuelTankListDto> {
    const tanks = await this.db.tx.fuelTank.findMany({
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return { data: await Promise.all(tanks.map((t) => this.tankDto(t))) };
  }

  async get(id: string): Promise<FuelTankDto> {
    const t = await this.db.tx.fuelTank.findUnique({ where: { id } });
    if (!t) throw new ProblemException('not_found');
    return this.tankDto(t);
  }

  async create(input: CreateFuelTankDto): Promise<FuelTankDto> {
    const tx = this.db.tx;
    const ctx = requestContext.require();
    const errors: FieldError[] = [];
    const name = input.name.trim();
    if (!name) errors.push({ field: 'name', code: 'required', message: 'name is required' });
    const cap = litersToCl(input.capacityL) ?? 0n;
    if (cap <= 0n)
      errors.push({ field: 'capacityL', code: 'out_of_range', message: 'capacityL must be > 0' });
    const open = input.openingLiters ? (litersToCl(input.openingLiters) ?? 0n) : 0n;
    const openP = input.openingPricePerLiter ? priceToP4(input.openingPricePerLiter) : null;
    if (open > 0n && !(openP && openP > 0n))
      errors.push({
        field: 'openingPricePerLiter',
        code: 'required',
        message: 'openingPricePerLiter is required with openingLiters',
      });
    if (open > 0n && cap > 0n && open > tankMaxCl(cap))
      errors.push({
        field: 'openingLiters',
        code: 'tank_over_capacity',
        message: 'opening liters exceed tank capacity',
      });
    if (errors.length) throw field422(errors);
    await lockKey(tx, 'fuel_tank.name');
    if (await tx.fuelTank.findFirst({ where: { name } }))
      throw field422([{ field: 'name', code: 'duplicate', message: 'tank name already exists' }]);
    const t = await tx.fuelTank.create({
      data: {
        tenantId: ctx.tenantId!,
        name,
        fuelType: input.fuelType ?? null,
        capacityL: input.capacityL,
        toleranceL: input.toleranceL ?? TANK_DEFAULT_TOLERANCE_L,
        tolerancePct: input.tolerancePct ?? TANK_DEFAULT_TOLERANCE_PCT,
        createdBy: ctx.actorId ?? null,
      },
    });
    await this.audit.record({
      action: 'fuel_tank.created',
      entityType: TANK,
      entityId: t.id,
      after: {
        name,
        fuelType: t.fuelType,
        capacityL: t.capacityL.toFixed(2),
        toleranceL: t.toleranceL.toFixed(2),
        tolerancePct: t.tolerancePct.toFixed(2),
      },
    });
    if (open > 0n) {
      const amount = decimalFromSatang(tankAmountSatang(open, openP!));
      await this.insertMovement(t, {
        type: 'OPENING',
        occurredAt: this.clock.now(),
        liters: clToLiters(open),
        pricePerLiter: p4ToPrice(openP!),
        amount,
      });
    }
    return this.tankDto(t);
  }

  async update(
    id: string,
    input: UpdateFuelTankDto,
    expected: number | undefined,
  ): Promise<FuelTankDto> {
    const tx = this.db.tx;
    const t = await this.lockTank(id);
    if (expected !== undefined && expected !== t.version)
      throw new ProblemException('precondition_failed');
    const data: Prisma.FuelTankUpdateInput = {};
    const errors: FieldError[] = [];
    if (input.name !== undefined) {
      const name = input.name.trim();
      if (!name) errors.push({ field: 'name', code: 'required', message: 'name is required' });
      else if (name !== t.name) {
        await lockKey(tx, 'fuel_tank.name');
        if (await tx.fuelTank.findFirst({ where: { name, id: { not: id } } }))
          errors.push({ field: 'name', code: 'duplicate', message: 'tank name already exists' });
        data.name = name;
      }
    }
    if (input.capacityL !== undefined) {
      const cap = litersToCl(input.capacityL) ?? 0n;
      if (cap <= 0n)
        errors.push({ field: 'capacityL', code: 'out_of_range', message: 'capacityL must be > 0' });
      else {
        // ความจุใหม่ต้องรับคงเหลือสูงสุดที่เคยมีได้ (ความจุ × 102 % ≥ คงเหลือทุกจุดของเส้นเวลา)
        const range = tankBalanceRange((await this.rows(id)).map(replayRow));
        if (range.maxCl > tankMaxCl(cap))
          errors.push({
            field: 'capacityL',
            code: 'capacity_below_book',
            message: `capacity is below the tank balance (${clToLiters(range.maxCl)} L)`,
          });
      }
      data.capacityL = input.capacityL;
    }
    if (input.fuelType !== undefined) data.fuelType = input.fuelType;
    if (input.toleranceL !== undefined) data.toleranceL = input.toleranceL;
    if (input.tolerancePct !== undefined) data.tolerancePct = input.tolerancePct;
    if (errors.length) throw field422(errors);
    if (!Object.keys(data).length) return this.tankDto(t);
    const u = await tx.fuelTank.update({
      where: { id },
      data: { ...data, version: { increment: 1 } },
    });
    await this.audit.record({
      action: 'fuel_tank.updated',
      entityType: TANK,
      entityId: id,
      before: {
        name: t.name,
        fuelType: t.fuelType,
        capacityL: t.capacityL.toFixed(2),
        toleranceL: t.toleranceL.toFixed(2),
        tolerancePct: t.tolerancePct.toFixed(2),
      },
      after: {
        name: u.name,
        fuelType: u.fuelType,
        capacityL: u.capacityL.toFixed(2),
        toleranceL: u.toleranceL.toFixed(2),
        tolerancePct: u.tolerancePct.toFixed(2),
      },
    });
    return this.tankDto(u);
  }

  // ---------- รายการ ----------

  async movements(tankId: string, q: FuelTankMovementListQuery): Promise<FuelTankMovementPageDto> {
    const tx = this.db.tx;
    const tank = await tx.fuelTank.findUnique({ where: { id: tankId } });
    if (!tank) throw new ProblemException('not_found');
    const limit = q.limit ?? 50;
    const and: Prisma.FuelTankMovementWhereInput[] = [{ tankId }];
    if (q.type) and.push({ type: { in: q.type.split(',') } });
    if (q.flagged === 'true') and.push({ flagged: true, voidedAt: null });
    if (q.flagged === 'false') and.push({ flagged: false });
    if (q.q?.trim()) {
      const s = q.q.trim();
      and.push({
        OR: [
          { vendorName: { contains: s, mode: 'insensitive' } },
          { vehicle: { plate: { contains: s, mode: 'insensitive' } } },
          { movementNo: { contains: s, mode: 'insensitive' } },
        ],
      });
    }
    if (q.cursor) {
      let c: { k: string; c: string; i: string };
      try {
        c = JSON.parse(Buffer.from(q.cursor, 'base64url').toString('utf8')) as typeof c;
        if (
          Number.isNaN(Date.parse(String(c.k))) ||
          Number.isNaN(Date.parse(String(c.c))) ||
          typeof c.i !== 'string' ||
          !UUID_RE.test(c.i)
        )
          throw new Error();
      } catch {
        throw field422([{ field: 'cursor', code: 'invalid_cursor', message: 'cursor is invalid' }]);
      }
      const k = new Date(c.k);
      const cc = new Date(c.c);
      and.push({
        OR: [
          { occurredAt: { lt: k } },
          { occurredAt: k, createdAt: { lt: cc } },
          { occurredAt: k, createdAt: cc, id: { lt: c.i } },
        ],
      });
    }
    const rows = await tx.fuelTankMovement.findMany({
      where: { AND: and },
      include: INCLUDE,
      orderBy: [{ occurredAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const hasMore = rows.length > limit;
    const slice = hasMore ? rows.slice(0, limit) : rows;
    const last = slice[slice.length - 1];
    const ctx = await this.actionCtx(tankId);
    const names = await this.userNames(
      slice.flatMap((r) => [r.createdBy, r.reconciledBy, r.voidedBy]),
    );
    return {
      data: slice.map((r) => this.dto(r, names, ctx)),
      nextCursor:
        hasMore && last
          ? Buffer.from(
              JSON.stringify({
                k: last.occurredAt.toISOString(),
                c: last.createdAt.toISOString(),
                i: last.id,
              }),
            ).toString('base64url')
          : null,
      hasMore,
    };
  }

  async getMovement(id: string): Promise<FuelTankMovementDto> {
    const r = await this.db.tx.fuelTankMovement.findUnique({ where: { id }, include: INCLUDE });
    if (!r) throw new ProblemException('not_found');
    const ctx = await this.actionCtx(r.tankId);
    const names = await this.userNames([r.createdBy, r.reconciledBy, r.voidedBy]);
    return this.dto(r, names, ctx);
  }

  /** รับน้ำมันเข้าถัง (ต้นแบบ cfTank('in')) */
  async receive(tankId: string, input: CreateTankReceiptDto): Promise<FuelTankMovementDto> {
    const tank = await this.lockTank(tankId);
    const at = this.when(input.receivedAt, 'receivedAt');
    const L = litersToCl(input.liters) ?? 0n;
    const p = priceToP4(input.pricePerLiter) ?? 0n;
    const errors: FieldError[] = [];
    if (L <= 0n)
      errors.push({ field: 'liters', code: 'out_of_range', message: 'liters must be > 0' });
    if (p <= 0n)
      errors.push({
        field: 'pricePerLiter',
        code: 'out_of_range',
        message: 'pricePerLiter must be > 0',
      });
    // ผู้ขายจากทะเบียน (ปั๊มที่ใช้งานอยู่) — ชื่อเก็บเป็น snapshot · vendorName พิมพ์เอง = แบบเดิม (deprecated)
    let vendor: { id: string; name: string } | null = null;
    if (input.vendorId) {
      const vid = tryDecodeId('vendor', input.vendorId);
      const v = vid ? await this.db.tx.vendor.findUnique({ where: { id: vid } }) : null;
      if (!v) errors.push({ field: 'vendorId', code: 'not_found', message: 'vendor not found' });
      else if (v.status !== 'ACTIVE')
        errors.push({ field: 'vendorId', code: 'vendor_inactive', message: 'vendor is inactive' });
      else if (!v.kinds.includes('FUEL_STATION'))
        errors.push({
          field: 'vendorId',
          code: 'vendor_not_fuel_station',
          message: 'vendor must be a fuel station',
        });
      else vendor = { id: v.id, name: v.name };
    } else if (!input.vendorName?.trim())
      errors.push({ field: 'vendorId', code: 'required', message: 'vendorId is required' });
    if (!input.docNo.trim())
      errors.push({ field: 'docNo', code: 'required', message: 'docNo is required' });
    const rows = await this.rows(tankId);
    await this.checkAfterLastDip(rows, at, 'receivedAt', errors);
    // คงเหลือสูงสุดหลังแทรกรายการ ณ เวลารับ ≤ ความจุ × 102 % (รายการย้อนเวลาก็ตรวจทุกจุดหลังจากนั้น)
    const { maxCl } = tankBalanceRange(
      withInsert(
        rows,
        { type: 'RECEIVE', cl: L, p4: p, varianceCl: 0n, reconciled: false, voided: false },
        at,
      ),
    );
    if (L > 0n && maxCl > tankMaxCl(cl(tank.capacityL)))
      errors.push({
        field: 'liters',
        code: 'tank_over_capacity',
        message: `exceeds tank capacity (balance would reach ${clToLiters(maxCl)} L)`,
      });
    if (L > 0n && p > 0n) {
      const sat = tankAmountSatang(L, p);
      if (sat < 1n)
        errors.push({ field: 'liters', code: 'amount_too_small', message: 'amount is below 0.01' });
      checkAmount(sat, errors);
    }
    if (errors.length) throw field422(errors);
    const id = await this.insertMovement(tank, {
      type: 'RECEIVE',
      occurredAt: at,
      liters: input.liters,
      pricePerLiter: p4ToPrice(p),
      amount: decimalFromSatang(tankAmountSatang(L, p)),
      vendorId: vendor?.id ?? null,
      vendorName: vendor?.name ?? input.vendorName!.trim(),
      docNo: input.docNo.trim(),
      note: input.note?.trim() || null,
    });
    return this.getMovement(id);
  }

  /** จ่ายน้ำมันให้รถ (ต้นแบบ cfTank('out')) → บันทึกน้ำมันของรถ (COMPANY_TANK) */
  async dispense(tankId: string, input: CreateTankDispenseDto): Promise<FuelTankMovementDto> {
    const tx = this.db.tx;
    const tank = await this.lockTank(tankId);
    const at = this.when(input.dispensedAt, 'dispensedAt');
    const L = litersToCl(input.liters) ?? 0n;
    const errors: FieldError[] = [];
    if (L <= 0n)
      errors.push({ field: 'liters', code: 'out_of_range', message: 'liters must be > 0' });
    const vehicleId = tryDecodeId('vehicle', input.vehicleId);
    const v = vehicleId
      ? await tx.vehicle.findFirst({ where: { id: vehicleId, deletedAt: null } })
      : null;
    if (!v)
      errors.push({ field: 'vehicleId', code: 'invalid_reference', message: 'vehicle not found' });
    else if (v.ownership !== 'OWN')
      errors.push({
        field: 'vehicleId',
        code: 'vehicle_not_own',
        message: 'company tank dispenses to company vehicles only',
      });
    const driverId = input.driverId ? tryDecodeId('driver', input.driverId) : null;
    if (input.driverId && !driverId)
      errors.push({ field: 'driverId', code: 'invalid_reference', message: 'driver not found' });
    // มิเตอร์หัวจ่าย: ใส่คู่กัน · หลัง − ก่อน = ลิตร ± 0.5
    const mb = input.meterBefore !== undefined ? litersToCl(input.meterBefore) : null;
    const ma = input.meterAfter !== undefined ? litersToCl(input.meterAfter) : null;
    if ((mb === null) !== (ma === null))
      errors.push({
        field: mb === null ? 'meterBefore' : 'meterAfter',
        code: 'required',
        message: 'meterBefore and meterAfter go together',
      });
    else if (mb !== null && ma !== null) {
      const d = ma - mb - L;
      if ((d < 0n ? -d : d) > TANK_METER_TOLERANCE_CL)
        errors.push({
          field: 'meterAfter',
          code: 'tank_meter_mismatch',
          message: 'meterAfter − meterBefore must equal liters (± 0.5)',
        });
    }
    const rows = await this.rows(tankId);
    await this.checkAfterLastDip(rows, at, 'dispensedAt', errors);
    // FLT-184/180: คงเหลือ + ต้นทุนเฉลี่ย ณ เวลาจ่าย · หลังแทรก คงเหลือทุกจุดหลังจากนั้นต้อง ≥ 0
    const { bookCl, avgP4 } = replayTankAt(rows.map(replayRow), at.getTime());
    const { minCl } = tankBalanceRange(
      withInsert(
        rows,
        { type: 'DISPENSE', cl: L, p4: null, varianceCl: 0n, reconciled: false, voided: false },
        at,
      ),
    );
    if (L > 0n && (L > bookCl || minCl < 0n))
      errors.push({
        field: 'liters',
        code: 'tank_insufficient',
        message: `not enough fuel in tank (book ${clToLiters(bookCl)} L at that time)`,
      });
    // ต้นทุนเฉลี่ย ณ เวลาจ่าย → ยอด ≥ 0.01 บาท และราคา/ลิตร (2 ตำแหน่งของ fuel_log) > 0
    const amountSat = L > 0n && avgP4 !== null ? tankAmountSatang(L, avgP4) : 0n;
    const ppl2 =
      avgP4 === null
        ? null
        : new Prisma.Decimal(p4ToPrice(avgP4)).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
    if (!errors.length && L > 0n && (amountSat < 1n || !ppl2 || ppl2.isZero()))
      errors.push({
        field: 'liters',
        code: 'amount_too_small',
        message: 'amount at the average cost is below 0.01',
      });
    if (!errors.length) checkAmount(amountSat, errors);
    if (errors.length) throw field422(errors);
    // FLT-185 มิเตอร์ต่อเนื่องกับรายการจ่ายก่อนหน้า (± 0.5) — เตือน ไม่บล็อก
    const prev = [...rows]
      .reverse()
      .find((r) => r.type === 'DISPENSE' && !r.voidedAt && r.meterAfter !== null);
    let gap = false;
    if (mb !== null && prev) {
      const d = mb - cl(prev.meterAfter);
      gap = (d < 0n ? -d : d) > TANK_METER_TOLERANCE_CL;
    }
    const avg = avgP4!; // คงเหลือ > 0 = มีการรับเข้าแล้ว
    const id = randomUUID();
    await this.insertMovement(tank, {
      id,
      type: 'DISPENSE',
      occurredAt: at,
      liters: input.liters,
      pricePerLiter: p4ToPrice(avg),
      amount: decimalFromSatang(amountSat),
      vehicleId: v!.id,
      driverId,
      odometerKm: input.odometerKm,
      meterBefore: mb === null ? null : clToLiters(mb),
      meterAfter: ma === null ? null : clToLiters(ma),
      meterGap: gap,
      note: input.note?.trim() || null,
    });
    // บันทึกน้ำมันของรถ (ไม่คีย์ซ้ำ — FLT-166) · ราคา/ลิตร ปัด 2 ตำแหน่งตามคอลัมน์ fuel_log
    const logId = await this.fuel.recordFromTank({
      movementId: id,
      vehicleId: v!.id,
      driverId,
      filledAt: at.toISOString(),
      liters: clToLiters(L),
      pricePerLiter: ppl2!.toFixed(2),
      amount: decimalFromSatang(amountSat),
      fuelType: tank.fuelType,
      odometerKm: input.odometerKm,
      isFullTank: input.isFullTank ?? true,
      station: tank.name,
      note: input.note?.trim() || null,
    });
    await tx.fuelTankMovement.update({ where: { id }, data: { fuelLogId: logId } });
    return this.getMovement(id);
  }

  /** บันทึกวัดยอดถัง (ต้นแบบ cfTank('meas')) */
  async dip(tankId: string, input: CreateTankDipDto): Promise<FuelTankMovementDto> {
    const tank = await this.lockTank(tankId);
    const at = this.when(input.measuredAt, 'measuredAt');
    const errors: FieldError[] = [];
    const measured = litersToCl(input.measuredLiters);
    if (measured === null)
      errors.push({
        field: 'measuredLiters',
        code: 'out_of_range',
        message: 'measuredLiters is invalid',
      });
    else if (measured > tankMaxCl(cl(tank.capacityL)))
      errors.push({
        field: 'measuredLiters',
        code: 'tank_over_capacity',
        message: 'measured liters exceed tank capacity (+2%)',
      });
    const rows = await this.rows(tankId);
    await this.checkAfterLastDip(rows, at, 'measuredAt', errors);
    if (errors.length) throw field422(errors);
    const upto = rows.filter((r) => r.occurredAt.getTime() <= at.getTime());
    const { bookCl } = replayTank(upto.map(replayRow));
    const prevDip = [...upto].reverse().find((r) => r.type === 'DIP' && !r.voidedAt);
    const dispensed = upto
      .filter(
        (r) =>
          r.type === 'DISPENSE' &&
          !r.voidedAt &&
          (!prevDip || r.occurredAt.getTime() > prevDip.occurredAt.getTime()),
      )
      .reduce((a, r) => a + cl(r.liters), 0n);
    const variance = measured! - bookCl;
    const threshold = tankVarianceThresholdCl(
      cl(tank.toleranceL),
      tank.tolerancePct.toFixed(2),
      dispensed,
    );
    const flagged = tankVarianceFlagged(variance, threshold);
    const id = await this.insertMovement(tank, {
      type: 'DIP',
      occurredAt: at,
      bookL: clToLiters(bookCl),
      measuredL: clToLiters(measured!),
      varianceL: clToLiters(variance),
      thresholdL: clToLiters(threshold),
      flagged,
      note: input.note?.trim() || null,
    });
    const dto = await this.getMovement(id);
    // FLT-182 ส่วนต่างเกินเกณฑ์ → แจ้ง (แจ้งไม่สำเร็จไม่ย้อนการวัด — savepoint ใน NotificationEvents)
    if (flagged)
      await this.events.fuelTankVariance(this.db.tx, {
        tenantId: tank.tenantId,
        movementId: id,
        tank: tank.name,
        movementNo: dto.movementNo,
        measuredL: clToLiters(measured!),
        bookL: clToLiters(bookCl),
        varianceL: clToLiters(variance),
        thresholdL: clToLiters(threshold),
      });
    return dto;
  }

  /** ปรับยอดตามวัด (FLT-183) — ส่วนต่างเข้ายอดตามระบบ · เฉพาะการวัดล่าสุดที่ยังไม่ยกเลิก */
  async reconcile(
    id: string,
    reason: string,
    expected: number | undefined,
  ): Promise<FuelTankMovementDto> {
    const m0 = await this.db.tx.fuelTankMovement.findUnique({
      where: { id },
      select: { tankId: true },
    });
    if (!m0) throw new ProblemException('not_found');
    await this.lockTank(m0.tankId);
    const m = await this.lockMovement(id, expected);
    const rows = await this.rows(m.tankId);
    const can = actionsOf(m, rows, null);
    if (!can.includes('reconcile'))
      throw badState(
        m.type !== 'DIP' ? 'not_a_dip' : m.reconciled ? 'already_reconciled' : 'not_latest_dip',
        'only the latest open dip reading with a variance can be reconciled',
      );
    // FLT-183 ส่วนต่างเป็นค่าใช้จ่ายน้ำมันสูญหาย (หรือ gain) ของเดือน — มูลค่า = −ส่วนต่าง × ต้นทุนเฉลี่ย ณ เวลาวัด
    // (ปัดครึ่งขึ้น 2 ตำแหน่ง · ยังไม่เคยรับเข้า = ต้นทุน 0) เก็บครั้งเดียวตอนปรับยอด — ไม่คิดใหม่ภายหลัง
    const { avgP4 } = replayTankAt(rows.map(replayRow), m.occurredAt.getTime());
    const loss = tankLoss(cl(m.varianceL), avgP4);
    const ctx = requestContext.require();
    await this.db.tx.fuelTankMovement.update({
      where: { id },
      data: {
        reconciled: true,
        reconciledBy: ctx.actorId ?? 'unknown',
        reconciledAt: this.clock.now(),
        reconcileReason: reason.trim(),
        lossCostPerLiter: loss.costPerLiter,
        lossAmount: loss.amount,
        version: { increment: 1 },
      },
    });
    await this.audit.record({
      action: 'fuel_tank.reconciled',
      entityType: MOVE,
      entityId: id,
      before: { reconciled: false, bookL: ltr(m.bookL) },
      after: {
        reconciled: true,
        measuredL: ltr(m.measuredL),
        varianceL: ltr(m.varianceL),
        lossCostPerLiter: loss.costPerLiter,
        lossAmount: loss.amount,
        lossMonth: bangkokMonth(m.occurredAt).month,
      },
      reason: reason.trim(),
    });
    return this.getMovement(id);
  }

  /** ยกเลิกรายการ (ไม่มีการลบ) — จ่ายออก: บันทึกน้ำมันที่ยังรอตรวจ = แจ้งผิดปกติด้วยเหตุผลเดียวกัน */
  async void(
    id: string,
    reason: string,
    expected: number | undefined,
  ): Promise<FuelTankMovementDto> {
    const m0 = await this.db.tx.fuelTankMovement.findUnique({
      where: { id },
      select: { tankId: true },
    });
    if (!m0) throw new ProblemException('not_found');
    await this.lockTank(m0.tankId);
    const m = await this.lockMovement(id, expected);
    const rows = await this.rows(m.tankId);
    const logs = m.fuelLogId ? await this.fuel.statusOf([m.fuelLogId]) : new Map();
    const can = actionsOf(m, rows, m.fuelLogId ? (logs.get(m.fuelLogId)?.status ?? null) : null);
    if (!can.includes('void'))
      throw badState(
        m.voidedAt
          ? 'already_voided'
          : m.fuelLogId && logs.get(m.fuelLogId)?.status === 'APPROVED'
            ? 'fuel_log_approved'
            : 'later_dip_exists',
        'voided already, its fuel log was approved, or a later dip reading exists (void the dip first)',
      );
    // รับเข้า/ยกมา: ยกเลิกแล้วคงเหลือต้องไม่ติดลบ (จ่ายออกไปแล้ว)
    if (m.type === 'OPENING' || m.type === 'RECEIVE') {
      const after = tankBalanceRange(
        rows.map((r) => replayRow(r.id === id ? { ...r, voidedAt: new Date() } : r)),
      );
      if (after.minCl < 0n)
        throw badState(
          'tank_negative_balance',
          'voiding this receipt would make the tank balance negative at some point',
        );
      // จ่ายออกหลังรับเข้านี้ใช้ต้นทุนเฉลี่ยที่รวมใบนี้แล้ว — ไม่คิดต้นทุนย้อนหลัง จึงยกเลิกไม่ได้
      // [DECISION — lead 5 ธ.ค. 2569 spec/12 §3 แถว P2-FLEET-T03] (ยกเลิกรายการจ่ายเหล่านั้นก่อน)
      if (rows.some((r) => r.type === 'DISPENSE' && !r.voidedAt && isAfter(r, m)))
        throw badState(
          'receipt_cost_used',
          'a later dispense already used the average cost including this receipt',
        );
    }
    const ctx = requestContext.require();
    await this.db.tx.fuelTankMovement.update({
      where: { id },
      data: {
        voidedAt: this.clock.now(),
        voidedBy: ctx.actorId ?? 'unknown',
        voidReason: reason.trim(),
        version: { increment: 1 },
      },
    });
    if (m.fuelLogId) await this.fuel.voidFromTank(m.fuelLogId, reason.trim());
    await this.audit.record({
      action: 'fuel_tank.voided',
      entityType: MOVE,
      entityId: id,
      before: { voided: false },
      after: {
        voided: true,
        type: m.type,
        liters: ltr(m.liters),
        fuelLogId: m.fuelLogId,
        // การวัดที่ปรับยอดแล้ว: ค่าใช้จ่ายน้ำมันสูญหายของเดือนนั้นไม่นับอีก (กลับรายการ)
        ...(m.lossAmount
          ? {
              lossAmountReversed: m.lossAmount.toFixed(2),
              lossMonth: bangkokMonth(m.occurredAt).month,
            }
          : {}),
      },
      reason: reason.trim(),
    });
    return this.getMovement(id);
  }

  /**
   * ค่าใช้จ่ายน้ำมันสูญหาย (หรือ gain) รายเดือน (FLT-183) — การวัดที่ปรับยอดแล้วและไม่ยกเลิก จัดเดือนตามเวลาวัด (เวลาไทย)
   * ต่อถังต่อเดือน · ช่วง from–to (YYYY-MM รวมปลาย) ค่าเริ่ม = เดือนนี้ · ไม่เกิน 24 เดือน
   */
  async losses(q: FuelTankLossQuery): Promise<FuelTankLossListDto> {
    const cur = bangkokMonth(this.clock.now()).month;
    const fromM = q.from ?? q.to ?? cur;
    const toM = q.to ?? (q.from && q.from > cur ? q.from : cur);
    const span = monthIndex(toM) - monthIndex(fromM);
    if (span < 0)
      throw field422([{ field: 'to', code: 'out_of_range', message: 'to must be ≥ from' }]);
    if (span >= 24)
      throw field422([
        { field: 'to', code: 'out_of_range', message: 'range must be at most 24 months' },
      ]);
    const from = new Date(`${fromM}-01T00:00:00+07:00`);
    const to = bangkokMonth(new Date(`${toM}-15T00:00:00+07:00`)).to;
    const where: Prisma.FuelTankMovementWhereInput = {
      type: 'DIP',
      reconciled: true,
      voidedAt: null,
      occurredAt: { gte: from, lt: to },
    };
    if (q.tankId) {
      const tid = tryDecodeId('fuelTank', q.tankId);
      // รูปแบบผิด / ไม่มีอยู่ / ของบริษัทอื่น (RLS) → 422 แบบเดียวกัน
      if (
        !tid ||
        !(await this.db.tx.fuelTank.findUnique({ where: { id: tid }, select: { id: true } }))
      )
        throw field422([{ field: 'tankId', code: 'invalid_reference', message: 'tank not found' }]);
      where.tankId = tid;
    }
    const rows = await this.db.tx.fuelTankMovement.findMany({
      where,
      include: { tank: { select: { name: true } } },
      orderBy: ORDER,
    });
    const groups = new Map<string, typeof rows>();
    for (const r of rows) {
      const k = `${bangkokMonth(r.occurredAt).month}|${r.tankId}`;
      groups.set(k, [...(groups.get(k) ?? []), r]);
    }
    const data = [...groups.entries()]
      .map(([k, g]) => {
        const [month, tankId] = k.split('|') as [string, string];
        return {
          month,
          tankId: encodeId('fuelTank', tankId),
          tankName: g[0]!.tank.name,
          dips: g.length,
          lossLiters: clToLiters(-g.reduce((a, r) => a + cl(r.varianceL), 0n)),
          lossAmount: sumMoney(g.map((r) => r.lossAmount)),
          unvalued: g.filter((r) => r.lossAmount === null).length,
        };
      })
      .sort((a, b) => a.month.localeCompare(b.month) || a.tankName.localeCompare(b.tankName));
    return {
      from: fromM,
      to: toM,
      data,
      totalLossLiters: clToLiters(-rows.reduce((a, r) => a + cl(r.varianceL), 0n)),
      totalLossAmount: sumMoney(rows.map((r) => r.lossAmount)),
    };
  }

  /** badge เมนู "ถังน้ำมันบริษัท" = การวัดที่ส่วนต่างผิดปกติ ยังไม่ปรับยอด/ยกเลิก (ต้นแบบ counts().tank) */
  badgeCount(): Promise<number> {
    return this.db.tx.fuelTankMovement.count({
      where: { type: 'DIP', flagged: true, reconciled: false, voidedAt: null },
    });
  }

  // ---------- helpers ----------

  private when(v: string | undefined, field: string): Date {
    const at = v ? new Date(v) : this.clock.now();
    if (Number.isNaN(at.getTime()))
      throw field422([{ field, code: 'invalid_date', message: `${field} is invalid` }]);
    if (at.getTime() > this.clock.now().getTime() + 5 * 60_000)
      throw field422([{ field, code: 'in_future', message: `${field} cannot be in the future` }]);
    return at;
  }

  /** บันทึกย้อนหลังก่อนการวัดล่าสุดไม่ได้ (spec/06 FLT-J ข้อ 8) */
  private async checkAfterLastDip(
    rows: FuelTankMovement[],
    at: Date,
    field: string,
    errors: FieldError[],
  ): Promise<void> {
    const last = [...rows].reverse().find((r) => r.type === 'DIP' && !r.voidedAt);
    if (last && at.getTime() < last.occurredAt.getTime())
      errors.push({
        field,
        code: 'tank_before_last_dip',
        message: `cannot record before the latest dip reading (${last.occurredAt.toISOString()})`,
      });
  }

  private rows(tankId: string): Promise<FuelTankMovement[]> {
    return this.db.tx.fuelTankMovement.findMany({ where: { tankId }, orderBy: ORDER });
  }

  private async lockTank(id: string): Promise<FuelTank> {
    const [r] = await this.db.tx.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM fuel_tank WHERE id = ${id}::uuid FOR UPDATE`;
    if (!r) throw new ProblemException('not_found');
    return this.db.tx.fuelTank.findUniqueOrThrow({ where: { id } });
  }

  private async lockMovement(id: string, expected: number | undefined): Promise<FuelTankMovement> {
    const [r] = await this.db.tx.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM fuel_tank_movement WHERE id = ${id}::uuid FOR UPDATE`;
    if (!r) throw new ProblemException('not_found');
    const m = await this.db.tx.fuelTankMovement.findUniqueOrThrow({ where: { id } });
    if (expected !== undefined && expected !== m.version)
      throw new ProblemException('precondition_failed');
    return m;
  }

  private async insertMovement(
    tank: FuelTank,
    x: {
      id?: string;
      type: TankMovementType;
      occurredAt: Date;
      liters?: string;
      pricePerLiter?: string;
      amount?: string;
      vendorId?: string | null;
      vendorName?: string;
      docNo?: string;
      vehicleId?: string;
      driverId?: string | null;
      odometerKm?: number;
      meterBefore?: string | null;
      meterAfter?: string | null;
      meterGap?: boolean;
      bookL?: string;
      measuredL?: string;
      varianceL?: string;
      thresholdL?: string;
      flagged?: boolean;
      note?: string | null;
    },
  ): Promise<string> {
    const tx = this.db.tx;
    const ctx = requestContext.require();
    // เลข TK-NNNN ต่อ tenant (ไม่มีการลบ → นับแถว + 1 ภายใต้ lock)
    await lockKey(tx, 'fuel_tank_movement.no');
    const n = (await tx.fuelTankMovement.count()) + 1;
    const movementNo = `TK-${String(n).padStart(4, '0')}`;
    const id = x.id ?? randomUUID();
    await tx.fuelTankMovement.create({
      data: {
        id,
        tenantId: ctx.tenantId!,
        tankId: tank.id,
        movementNo,
        type: x.type,
        occurredAt: x.occurredAt,
        liters: x.liters ?? null,
        pricePerLiter: x.pricePerLiter ?? null,
        amount: x.amount ?? null,
        vendorId: x.vendorId ?? null,
        vendorName: x.vendorName ?? null,
        docNo: x.docNo ?? null,
        vehicleId: x.vehicleId ?? null,
        driverId: x.driverId ?? null,
        odometerKm: x.odometerKm ?? null,
        meterBefore: x.meterBefore ?? null,
        meterAfter: x.meterAfter ?? null,
        meterGap: x.meterGap ?? false,
        bookL: x.bookL ?? null,
        measuredL: x.measuredL ?? null,
        varianceL: x.varianceL ?? null,
        thresholdL: x.thresholdL ?? null,
        flagged: x.flagged ?? false,
        note: x.note ?? null,
        createdBy: ctx.actorId ?? null,
      },
    });
    const action = {
      OPENING: 'fuel_tank.opening_recorded',
      RECEIVE: 'fuel_tank.received',
      DISPENSE: 'fuel_tank.dispensed',
      DIP: 'fuel_tank.dip_recorded',
    }[x.type];
    await this.audit.record({
      action,
      entityType: MOVE,
      entityId: id,
      after: {
        movementNo,
        tankId: tank.id,
        type: x.type,
        occurredAt: x.occurredAt.toISOString(),
        liters: x.liters ?? null,
        pricePerLiter: x.pricePerLiter ?? null,
        amount: x.amount ?? null,
        vendorId: x.vendorId ?? null,
        vendorName: x.vendorName ?? null,
        docNo: x.docNo ?? null,
        vehicleId: x.vehicleId ?? null,
        driverId: x.driverId ?? null,
        odometerKm: x.odometerKm ?? null,
        meterGap: x.meterGap ?? false,
        bookL: x.bookL ?? null,
        measuredL: x.measuredL ?? null,
        varianceL: x.varianceL ?? null,
        thresholdL: x.thresholdL ?? null,
        flagged: x.flagged ?? false,
      },
    });
    return id;
  }

  private async tankDto(t: FuelTank): Promise<FuelTankDto> {
    const rows = await this.rows(t.id);
    const { bookCl, avgP4 } = replayTank(rows.map(replayRow));
    const live = rows.filter((r) => !r.voidedAt);
    const { month, from, to } = bangkokMonth(this.clock.now());
    const inMonth = (r: FuelTankMovement) =>
      r.occurredAt.getTime() >= from.getTime() && r.occurredAt.getTime() < to.getTime();
    const sum = (type: string) =>
      live.filter((r) => r.type === type && inMonth(r)).reduce((a, r) => a + cl(r.liters), 0n);
    const lastDip = [...live].reverse().find((r) => r.type === 'DIP');
    const dips = live.filter((r) => r.type === 'DIP');
    const lossRows = dips.filter((r) => r.reconciled && inMonth(r));
    return {
      id: encodeId('fuelTank', t.id),
      name: t.name,
      fuelType: t.fuelType,
      capacityL: t.capacityL.toFixed(2),
      toleranceL: t.toleranceL.toFixed(2),
      tolerancePct: t.tolerancePct.toFixed(2),
      bookLiters: clToLiters(bookCl),
      avgCostPerLiter: avgP4 === null ? null : p4ToPrice(avgP4),
      lastDip: lastDip
        ? {
            measuredAt: lastDip.occurredAt.toISOString(),
            measuredLiters: ltr(lastDip.measuredL)!,
            varianceLiters: ltr(lastDip.varianceL)!,
            flagged: lastDip.flagged,
          }
        : null,
      month,
      receivedThisMonthL: clToLiters(sum('RECEIVE')),
      dispensedThisMonthL: clToLiters(sum('DISPENSE')),
      lossThisMonthL: clToLiters(-lossRows.reduce((a, r) => a + cl(r.varianceL), 0n)),
      lossThisMonthAmount: sumMoney(lossRows.map((r) => r.lossAmount)),
      flaggedOpen: dips.filter((r) => r.flagged && !r.reconciled).length,
      // จำนวนต่อแท็บ = จำนวนแถวที่รายการแสดง (แถวที่ยกเลิกยังแสดงพร้อมป้าย) · ส่วนต่างผิดปกติไม่นับที่ยกเลิก
      counts: {
        all: rows.length,
        in: rows.filter((r) => r.type === 'RECEIVE' || r.type === 'OPENING').length,
        out: rows.filter((r) => r.type === 'DISPENSE').length,
        meas: rows.filter((r) => r.type === 'DIP').length,
        flag: dips.filter((r) => r.flagged).length,
      },
      version: t.version,
    };
  }

  /** ข้อมูลที่ใช้คิด actions ของรายการในถังเดียวกัน */
  private async actionCtx(tankId: string): Promise<{
    rows: FuelTankMovement[];
    logs: Map<string, { logNo: string; status: string }>;
  }> {
    const rows = await this.rows(tankId);
    const logs = await this.fuel.statusOf(
      rows.map((r) => r.fuelLogId).filter((x): x is string => !!x),
    );
    return { rows, logs };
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

  private dto(
    r: Full,
    names: Map<string, string>,
    ctx: { rows: FuelTankMovement[]; logs: Map<string, { logNo: string; status: string }> },
  ): FuelTankMovementDto {
    const nm = (id: string | null) => (id && names.get(id)) ?? null;
    const status = r.fuelLogId ? (ctx.logs.get(r.fuelLogId)?.status ?? null) : null;
    return {
      id: encodeId('fuelTankMovement', r.id),
      movementNo: r.movementNo,
      tankId: encodeId('fuelTank', r.tankId),
      type: (TANK_MOVEMENT_TYPES as readonly string[]).includes(r.type)
        ? (r.type as TankMovementType)
        : 'RECEIVE',
      occurredAt: r.occurredAt.toISOString(),
      liters: ltr(r.liters),
      pricePerLiter: r.pricePerLiter?.toFixed(4) ?? null,
      amount: r.amount?.toFixed(2) ?? null,
      vendorId: r.vendorId ? encodeId('vendor', r.vendorId) : null,
      vendorName: r.vendorName,
      docNo: r.docNo,
      vehicle: r.vehicle
        ? {
            id: encodeId('vehicle', r.vehicle.id),
            plate: r.vehicle.plate,
            plateProvince: r.vehicle.plateProvince,
          }
        : null,
      driverId: r.driver ? encodeId('driver', r.driver.id) : null,
      driverName: r.driver?.name ?? null,
      odometerKm: r.odometerKm === null ? null : Number(r.odometerKm),
      meterBefore: ltr(r.meterBefore),
      meterAfter: ltr(r.meterAfter),
      meterGap: r.meterGap,
      fuelLog: r.fuelLog
        ? {
            id: encodeId('fuelLog', r.fuelLog.id),
            logNo: r.fuelLog.logNo,
            status: r.fuelLog.status,
          }
        : null,
      bookLiters: ltr(r.bookL),
      measuredLiters: ltr(r.measuredL),
      varianceLiters: ltr(r.varianceL),
      thresholdLiters: ltr(r.thresholdL),
      flagged: r.flagged,
      reconciled: r.reconciled,
      reconciledAt: r.reconciledAt?.toISOString() ?? null,
      reconciledByName: nm(r.reconciledBy),
      reconcileReason: r.reconcileReason,
      lossCostPerLiter: r.lossCostPerLiter?.toFixed(4) ?? null,
      lossAmount: r.lossAmount?.toFixed(2) ?? null,
      note: r.note,
      voided: !!r.voidedAt,
      voidedAt: r.voidedAt?.toISOString() ?? null,
      voidedByName: nm(r.voidedBy),
      voidReason: r.voidReason,
      createdByName: nm(r.createdBy),
      createdAt: r.createdAt.toISOString(),
      actions: actionsOf(r, ctx.rows, status),
      version: r.version,
    };
  }
}

/** แถวสำหรับคำนวณ (มีเวลาเกิด — ใช้กับ replayTankAt) */
function replayRow(r: FuelTankMovement): TankReplayRow {
  return {
    atMs: r.occurredAt.getTime(),
    type: r.type as TankMovementType,
    cl: cl(r.liters),
    p4: r.pricePerLiter ? priceToP4(r.pricePerLiter.toFixed(4)) : null,
    varianceCl: cl(r.varianceL),
    reconciled: r.reconciled,
    voided: !!r.voidedAt,
  };
}

/**
 * สิ่งที่ทำได้กับรายการ (ไม่รวมสิทธิ์):
 * - reconcile: การวัดที่ยังไม่ยกเลิก/ไม่ปรับยอด มีส่วนต่าง และเป็นการวัดล่าสุดของถัง
 * - void: ยังไม่ยกเลิก + ไม่มีการวัด (ที่ยังไม่ยกเลิก) หลังจากรายการนี้ + จ่ายออกที่บันทึกน้ำมันยังไม่ตรวจแล้ว
 */
function actionsOf(
  m: FuelTankMovement,
  rows: FuelTankMovement[],
  fuelLogStatus: string | null,
): ('reconcile' | 'void')[] {
  if (m.voidedAt) return [];
  const laterDip = rows.some(
    (r) => r.id !== m.id && r.type === 'DIP' && !r.voidedAt && isAfter(r, m),
  );
  const out: ('reconcile' | 'void')[] = [];
  if (
    m.type === 'DIP' &&
    !m.reconciled &&
    !laterDip &&
    m.varianceL !== null &&
    !m.varianceL.isZero()
  )
    out.push('reconcile');
  if (!laterDip && fuelLogStatus !== 'APPROVED') out.push('void');
  return out;
}

/** รายการเดิม + รายการใหม่ ณ เวลา `at` (ต่อท้ายรายการที่เกิด ≤ เวลานั้น — ลำดับเดียวกับที่ระบบเรียงเมื่อบันทึกแล้ว) */
function withInsert(
  rows: FuelTankMovement[],
  row: Omit<TankReplayRow, 'atMs'>,
  at: Date,
): TankReplayRow[] {
  const out = rows.map(replayRow);
  const t = at.getTime();
  let i = out.length;
  while (i > 0 && (out[i - 1]!.atMs ?? 0) > t) i--;
  out.splice(i, 0, { ...row, atMs: t });
  return out;
}

/** ยอดเงินต้องไม่เกิน numeric(14,2) */
const MAX_SATANG = 99_999_999_999_999n;
function checkAmount(sat: bigint, errors: FieldError[]): void {
  if (sat > MAX_SATANG)
    errors.push({
      field: 'liters',
      code: 'out_of_range',
      message: 'amount exceeds 999,999,999,999.99',
    });
}

/** มูลค่าส่วนต่างที่ปรับยอด (FLT-183): บวก = สูญหาย (ค่าใช้จ่าย) · ลบ = เกิน (gain) */
export function tankLoss(
  varianceCl: bigint,
  avgP4: bigint | null,
): { costPerLiter: string; amount: string } {
  const p = avgP4 ?? 0n;
  return {
    costPerLiter: p4ToPrice(p),
    amount: decimalFromSatang(tankAmountSatang(-varianceCl, p)),
  };
}

/** รวมเงิน numeric(14,2) แบบจำนวนเต็มสตางค์ (ค่าว่าง = 0 — แถวก่อน 0238) */
function sumMoney(xs: (Prisma.Decimal | null)[]): string {
  let sat = 0n;
  for (const x of xs) if (x) sat += BigInt(x.toFixed(2).replace('.', ''));
  return decimalFromSatang(sat);
}

/** "2026-12" → ลำดับเดือน */
function monthIndex(m: string): number {
  const [y, mm] = m.split('-').map(Number) as [number, number];
  return y * 12 + mm - 1;
}
