import { Injectable } from '@nestjs/common';
import { Prisma, type ActiveStatus, type Vendor } from '@prisma/client';
import { WORK_ORDER_VENDOR_KINDS, type TransitionTable, type VendorKind } from '@tms/domain';
import { AuditService } from '../../audit/audit.service';
import { Clock } from '../../common/clock';
import { encodeId } from '../../common/ids';
import { iEquals } from '../../common/ilike';
import { ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { DbService } from '../../db/db.service';
import { StateService } from '../../state/state.service';
import {
  emitMasterEvent,
  isNoopUpdate,
  likeEscape,
  lockKey,
  masterKeyset,
  nextCode,
  statusFilter,
} from '../master/master-kit';
import { bangkokToday } from '../vehicle-documents/expiry';
import type {
  CreateVendorDto,
  UpdateVendorDto,
  VendorDto,
  VendorListQuery,
  VendorStatsDto,
  VendorSummaryDto,
} from './vendor.dto';

export const VENDOR_CODE_PREFIX = 'VEN';
type VendorEvent = 'activate' | 'deactivate';
export const VENDOR_TRANSITIONS: TransitionTable<ActiveStatus, VendorEvent> = {
  ACTIVE: { deactivate: 'INACTIVE' },
  INACTIVE: { activate: 'ACTIVE' },
};
const ENTITY = 'vendor';

const field422 = (field: string, code: string, message: string) =>
  new ProblemException('validation_failed', undefined, [{ field, code, message }]);

const NO_STATS: VendorStatsDto = {
  purchaseYtd: '0.00',
  workOrders: 0,
  avgRepairDays: null,
  rating: null,
};

export function toVendorDto(v: Vendor, stats: VendorStatsDto = NO_STATS): VendorDto {
  return {
    id: encodeId('vendor', v.id),
    code: v.code,
    name: v.name,
    taxId: v.taxId,
    branchCode: v.branchCode,
    kinds: v.kinds as VendorKind[],
    creditTermDays: v.creditTermDays,
    priceNote: v.priceNote,
    status: v.status === 'ACTIVE' ? 'active' : 'inactive',
    stats,
    version: v.version,
    createdAt: v.createdAt.toISOString(),
    updatedAt: v.updatedAt.toISOString(),
  };
}

function auditView(v: Vendor): Record<string, unknown> {
  return {
    code: v.code,
    name: v.name,
    taxId: v.taxId,
    branchCode: v.branchCode,
    kinds: v.kinds,
    creditTermDays: v.creditTermDays,
    priceNote: v.priceNote,
    status: v.status === 'ACTIVE' ? 'active' : 'inactive',
  };
}

/** ต้นปีปัจจุบันตามเวลาไทย (UTC) */
function bangkokYearStart(now: Date): Date {
  const y = Number(bangkokToday(now).slice(0, 4));
  return new Date(Date.UTC(y, 0, 1) - 7 * 3600_000);
}

/**
 * ผู้ขาย / อู่ซ่อม (PLAN §11.1 · spec/02 §7 · docs/01 §3.8 `vendor`) — ต้นแบบ TMS v4 specVend + cfVend + vPanelG kind `vend`
 * - อ่าน `master:read` · สร้าง/แก้/ปิดใช้ `master:write` (ข้อมูลหลัก — spec "fleet, manager, accounting" ยังไม่มี role fleet)
 * - ชื่อห้ามซ้ำ (ไม่สนตัวพิมพ์) · เลขผู้เสียภาษี + สาขา ห้ามซ้ำ · ไม่มี hard delete — ปิดใช้พร้อมเหตุผล (audit)
 * - สถิติ (ยอดซื้อปีนี้ · ระยะซ่อมเฉลี่ย) คำนวณตอนอ่านจากใบสั่งซ่อม (MD-182 "nightly job" — ปริมาณยังน้อย [DECISION spec/12 §3])
 * - AP / หัก ณ ที่จ่ายค่าซ่อม ยังไม่ทำ (Q-A13 · FLT-Q2 OPEN)
 */
@Injectable()
export class VendorsService {
  constructor(
    private readonly db: DbService,
    private readonly state: StateService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  // ---------- อ่าน ----------

  private where(q: VendorListQuery): Prisma.VendorWhereInput {
    const and: Prisma.VendorWhereInput[] = [];
    const status = statusFilter(q.status);
    if (status) and.push({ status });
    if (q.kind) and.push({ kinds: { has: q.kind } });
    if (q.workshop === 'true') and.push({ kinds: { hasSome: [...WORK_ORDER_VENDOR_KINDS] } });
    const like = (v: string) => ({ contains: likeEscape(v), mode: 'insensitive' as const });
    if (q.name) and.push({ name: like(q.name) });
    if (q.q)
      and.push({
        OR: [{ code: like(q.q) }, { name: like(q.q) }, { taxId: { contains: likeEscape(q.q) } }],
      });
    if (q.updatedAfter) and.push({ updatedAt: { gt: new Date(q.updatedAfter) } });
    return { AND: and };
  }

  /** สถิติต่อผู้ขายจากใบสั่งซ่อม (ยอดซื้อปีนี้ = ใบที่ปิดงานปีนี้ · ระยะซ่อม = เข้าอู่ → ซ่อมเสร็จ) */
  async stats(ids: string[]): Promise<Map<string, VendorStatsDto>> {
    const out = new Map<string, VendorStatsDto>();
    for (const id of ids) out.set(id, { ...NO_STATS });
    if (!ids.length) return out;
    const tx = this.db.tx;
    const from = bangkokYearStart(this.clock.now());
    const rows = await tx.$queryRaw<
      { vendor_id: string; n: bigint; buy: Prisma.Decimal | null; days: number | null }[]
    >`
      SELECT vendor_id::text AS vendor_id,
             count(*) AS n,
             sum(total_amount) FILTER (WHERE status = 'CLOSED' AND closed_at >= ${from}) AS buy,
             avg(EXTRACT(EPOCH FROM (actual_out_at - actual_in_at)) / 86400.0)
               FILTER (WHERE actual_in_at IS NOT NULL AND actual_out_at IS NOT NULL)::float8 AS days
        FROM work_order
       WHERE vendor_id = ANY(${ids}::uuid[])
         AND status NOT IN ('REJECTED', 'CANCELLED')
       GROUP BY vendor_id`;
    // P2-FLEET-T03 ยอดซื้อปีนี้รวมรับน้ำมันเข้าถังบริษัท (ไม่นับที่ยกเลิก) — ไม่นับเป็นจำนวนใบสั่งซ่อม
    const tank = await tx.$queryRaw<{ vendor_id: string; buy: Prisma.Decimal | null }[]>`
      SELECT vendor_id::text AS vendor_id, sum(amount) AS buy
        FROM fuel_tank_movement
       WHERE vendor_id = ANY(${ids}::uuid[]) AND type = 'RECEIVE' AND voided_at IS NULL
         AND occurred_at >= ${from}
       GROUP BY vendor_id`;
    const tankBuy = new Map(tank.map((r) => [r.vendor_id, new Prisma.Decimal(r.buy ?? 0)]));
    for (const [id, buy] of tankBuy)
      if (!rows.some((r) => r.vendor_id === id))
        out.set(id, { ...NO_STATS, purchaseYtd: buy.toFixed(2) });
    for (const r of rows)
      out.set(r.vendor_id, {
        purchaseYtd: new Prisma.Decimal(r.buy ?? 0).plus(tankBuy.get(r.vendor_id) ?? 0).toFixed(2),
        workOrders: Number(r.n),
        avgRepairDays: r.days === null ? null : Math.round(r.days * 10) / 10,
        rating: null,
      });
    return out;
  }

  async list(q: VendorListQuery) {
    const k = masterKeyset(q);
    const rows = await this.db.tx.vendor.findMany({
      where: { AND: [this.where(q), k.where] },
      orderBy: k.orderBy,
      take: k.take,
    });
    const s = await this.stats(rows.slice(0, q.limit ?? 50).map((r) => r.id));
    return k.page(rows, (r) => toVendorDto(r, s.get(r.id)));
  }

  async summary(): Promise<VendorSummaryDto> {
    const tx = this.db.tx;
    const all = await tx.vendor.findMany({ select: { kinds: true, status: true } });
    const byKind = {
      GARAGE: 0,
      TYRE_SHOP: 0,
      PARTS_SHOP: 0,
      FUEL_STATION: 0,
      INSURER: 0,
      TOWING: 0,
      OTHER: 0,
    } as Record<VendorKind, number>;
    for (const v of all) for (const k of v.kinds) byKind[k as VendorKind] += 1;
    const buy = await tx.workOrder.aggregate({
      _sum: { totalAmount: true },
      where: {
        vendorId: { not: null },
        status: 'CLOSED',
        closedAt: { gte: bangkokYearStart(this.clock.now()) },
      },
    });
    const tankBuy = await tx.fuelTankMovement.aggregate({
      _sum: { amount: true },
      where: {
        vendorId: { not: null },
        type: 'RECEIVE',
        voidedAt: null,
        occurredAt: { gte: bangkokYearStart(this.clock.now()) },
      },
    });
    return {
      total: all.length,
      inactive: all.filter((v) => v.status === 'INACTIVE').length,
      garagesAndTyre: all.filter((v) => v.kinds.some((k) => k === 'GARAGE' || k === 'TYRE_SHOP'))
        .length,
      byKind,
      purchaseYtd: (buy._sum.totalAmount ?? new Prisma.Decimal(0))
        .plus(tankBuy._sum.amount ?? 0)
        .toFixed(2),
      avgRating: null,
    };
  }

  async get(id: string): Promise<Vendor> {
    const v = await this.db.tx.vendor.findUnique({ where: { id } });
    if (!v) throw new ProblemException('not_found');
    return v;
  }

  async dto(v: Vendor): Promise<VendorDto> {
    return toVendorDto(v, (await this.stats([v.id])).get(v.id));
  }

  /** ผู้ขายที่ใช้เป็นอู่ภายนอกของใบสั่งซ่อมได้: ใช้งานอยู่ + ประเภทอู่/ร้านยาง/ร้านอะไหล่ (spec/06 FLT-E · MD-180) */
  async forWorkOrder(id: string, field = 'vendorId'): Promise<Vendor> {
    const v = await this.db.tx.vendor.findUnique({ where: { id } });
    if (!v) throw field422(field, 'not_found', 'vendor not found');
    if (v.status !== 'ACTIVE') throw field422(field, 'vendor_inactive', 'vendor is inactive');
    if (!v.kinds.some((k) => (WORK_ORDER_VENDOR_KINDS as readonly string[]).includes(k)))
      throw field422(
        field,
        'vendor_not_workshop',
        'vendor must be a garage, tyre shop or parts shop',
      );
    return v;
  }

  // ---------- เขียน ----------

  private async assertUniqueName(name: string, exceptId?: string) {
    await lockKey(this.db.tx, `vendor.name:${name.toLowerCase()}`);
    const dup = await this.db.tx.vendor.findFirst({
      where: { name: iEquals(name), ...(exceptId ? { id: { not: exceptId } } : {}) },
    });
    if (dup)
      throw new ProblemException(
        'duplicate',
        undefined,
        [{ field: 'name', code: 'duplicate', message: `vendor already exists: ${dup.code}` }],
        { existing: { id: encodeId('vendor', dup.id), code: dup.code, name: dup.name } },
      );
  }

  private async assertUniqueTax(taxId: string, branchCode: string, exceptId?: string) {
    await lockKey(this.db.tx, `vendor.tax:${taxId}:${branchCode}`);
    const dup = await this.db.tx.vendor.findFirst({
      where: { taxId, branchCode, ...(exceptId ? { id: { not: exceptId } } : {}) },
    });
    if (dup)
      throw new ProblemException(
        'duplicate',
        undefined,
        [
          {
            field: 'taxId',
            code: 'duplicate',
            message: `tax ID + branch already used by ${dup.code}`,
          },
        ],
        { existing: { id: encodeId('vendor', dup.id), code: dup.code, name: dup.name } },
      );
  }

  private async assertCodeFree(code: string, exceptId?: string) {
    const taken = await this.db.tx.vendor.findFirst({
      where: { code: iEquals(code), ...(exceptId ? { id: { not: exceptId } } : {}) },
      select: { id: true },
    });
    if (taken)
      throw new ProblemException('duplicate', undefined, [
        { field: 'code', code: 'duplicate', message: 'code already exists' },
      ]);
  }

  async create(input: CreateVendorDto): Promise<Vendor> {
    const tx = this.db.tx;
    const ctx = requestContext.require();
    await this.assertUniqueName(input.name);
    const taxId = input.taxId ?? null;
    const branchCode = taxId ? (input.branchCode ?? '00000') : null;
    if (taxId) await this.assertUniqueTax(taxId, branchCode!);
    await lockKey(tx, 'vendor.code');
    let code = input.code;
    if (code) await this.assertCodeFree(code);
    else code = await nextCode(tx, 'vendor', VENDOR_CODE_PREFIX);
    const v = await tx.vendor.create({
      data: {
        code,
        name: input.name,
        taxId,
        branchCode,
        kinds: input.kinds,
        creditTermDays: input.creditTermDays ?? 30,
        priceNote: input.priceNote ?? null,
        createdBy: ctx.actorId ?? null,
      } as Prisma.VendorUncheckedCreateInput, // tenantId เติมโดย tenantExtension
    });
    await this.audit.record({
      action: 'vendor.created',
      entityType: ENTITY,
      entityId: v.id,
      after: auditView(v),
    });
    await emitMasterEvent(tx, 'vendor.created', ENTITY, v.id, toVendorDto(v));
    return v;
  }

  async update(id: string, input: UpdateVendorDto, expected?: number): Promise<Vendor> {
    const current = await this.get(id);
    if (expected !== undefined && expected !== current.version)
      throw new ProblemException('precondition_failed');
    const data: Prisma.VendorUncheckedUpdateInput = {};
    if (input.name !== undefined) {
      if (input.name.toLowerCase() !== current.name.toLowerCase())
        await this.assertUniqueName(input.name, current.id);
      data.name = input.name;
    }
    if (input.code !== undefined && input.code !== current.code) {
      await lockKey(this.db.tx, 'vendor.code');
      await this.assertCodeFree(input.code, current.id);
      data.code = input.code;
    }
    if (input.kinds !== undefined) data.kinds = input.kinds;
    if (input.creditTermDays !== undefined) data.creditTermDays = input.creditTermDays;
    if (input.priceNote !== undefined) data.priceNote = input.priceNote;
    if (input.taxId !== undefined || input.branchCode !== undefined) {
      const taxId = input.taxId !== undefined ? input.taxId : current.taxId;
      const branchCode = taxId ? (input.branchCode ?? current.branchCode ?? '00000') : null;
      if (taxId && (taxId !== current.taxId || branchCode !== current.branchCode))
        await this.assertUniqueTax(taxId, branchCode!, current.id);
      data.taxId = taxId;
      data.branchCode = branchCode;
    }
    if (isNoopUpdate(current, data as Record<string, unknown>)) return current;
    const v = await this.bumpVersion(current, data);
    const before = auditView(current);
    const after = auditView(v);
    await this.audit.changed('vendor.updated', ENTITY, v.id, before, after);
    const changed = Object.keys(after).filter(
      (k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]),
    );
    if (changed.length)
      await emitMasterEvent(this.db.tx, 'vendor.updated', ENTITY, v.id, toVendorDto(v), {
        changedFields: changed,
      });
    return v;
  }

  /** ปิดใช้ (เหตุผล ≥ 10) / เปิดใช้อีกครั้ง — ใบสั่งซ่อมเดิมที่อ้างผู้ขายนี้ไม่เปลี่ยน (เก็บชื่อ snapshot) */
  async changeStatus(id: string, event: VendorEvent, reason?: string, expected?: number) {
    const tx = this.db.tx;
    const current = await this.get(id);
    if (expected !== undefined && expected !== current.version)
      throw new ProblemException('precondition_failed');
    let updated!: Vendor;
    await this.state.transition(tx, {
      docType: ENTITY,
      docId: id,
      table: VENDOR_TRANSITIONS,
      from: current.status,
      event,
      note: reason ?? null,
      eventType: event === 'deactivate' ? 'vendor.deactivated' : 'vendor.reactivated',
      apply: async (to) => {
        updated = await this.bumpVersion(current, { status: to });
        await this.audit.changed(
          event === 'deactivate' ? 'vendor.deactivated' : 'vendor.reactivated',
          ENTITY,
          id,
          auditView(current),
          auditView(updated),
          reason,
        );
        return toVendorDto(updated) as unknown as Record<string, unknown>;
      },
    });
    return updated;
  }

  private async bumpVersion(
    current: Vendor,
    data: Prisma.VendorUncheckedUpdateInput,
  ): Promise<Vendor> {
    const tx = this.db.tx;
    const r = await tx.vendor.updateMany({
      where: { id: current.id, version: current.version },
      data: { ...data, version: { increment: 1 } },
    });
    if (r.count !== 1) throw new ProblemException('precondition_failed');
    return (await tx.vendor.findUnique({ where: { id: current.id } }))!;
  }
}
