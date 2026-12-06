import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { DriverNotification, DriverNotificationKind, Prisma } from '@prisma/client';
import { Clock } from '../../common/clock';
import { encodeId, tryDecodeId } from '../../common/ids';
import { ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { DbService, type Tx } from '../../db/db.service';
import { CashAdvancesService } from '../cash-advances/cash-advances.service';
import { TripService } from '../trips/trip.service';
import { addDays, bangkokToday } from '../vehicle-documents/expiry';
import type {
  DriverMonthSummaryDto,
  DriverNotificationDto,
  DriverNotificationListDto,
  DriverNotificationVarsDto,
  TripDriverMessageDto,
} from './driver-notifications.dto';
import { DriverScope } from './driver-scope';
import { DriverPushSender } from './push/push-sender';

/** เที่ยวที่คนขับยังต้องรู้เรื่องแผน (จัดรถแล้ว → กำลังวิ่ง) — จบแล้วไม่แจ้งอะไรอีก */
const LIVE = new Set(['ASSIGNED', 'DISPATCHED', 'IN_PROGRESS']);
const FINISHED = new Set(['COMPLETED', 'COSTED', 'SETTLED']);
const PLAN_KINDS: DriverNotificationKind[] = ['NEW_JOB', 'TRIP_CHANGED', 'TRIP_CANCELLED'];
/**
 * event ของเที่ยวที่ไม่เปลี่ยนแผน/คนขับ (เริ่มวิ่ง จบ คิดต้นทุน ปิดยอด ข้อเสนอรถร่วม) — ไม่ต้องตรวจ (ประหยัด query ของ sync คนขับ)
 * ยกเลิก/จัดรถ/ปล่อยรถ/แก้ไข ยังตรวจทุกครั้ง
 */
const PLAN_NEUTRAL_EVENTS = new Set([
  // ปล่อยรถไม่เปลี่ยนจุด/คนขับ — งานใหม่แจ้งตั้งแต่ trip.assigned (ลด query ตอนปล่อยรถหลายเที่ยวพร้อมกัน)
  'trip.dispatched',
  'trip.started',
  'trip.completed',
  'trip.costed',
  'trip.settled',
  'trip.offered',
  'trip.offer_rejected',
  'trip.offer_expired',
  'trip.offer_withdrawn',
  'trip.rule_overridden',
]);
/** DRV ใบขับขี่: เตือนเมื่อเหลือ ≤ 30 วัน (plan/14 P2D-ST6-T01 "ตาม docs" · ต้นแบบ "หมดใน 25 วัน") */
export const LICENCE_WARN_DAYS = 30;

const field422 = (field: string, code: string, message: string) =>
  new ProblemException('validation_failed', undefined, [{ field, code, message }]);

interface PlanStop {
  id: string;
  sequence: number;
  type: string;
  siteId: string;
  name: string;
  plannedArrival: Date | null;
  windowStart: Date | null;
  windowEnd: Date | null;
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** ลายเซ็นแผนที่คนขับเห็น (จุด ลำดับ เวลา วัน) — ต่างจากครั้งก่อน = "งานถูกแก้ไข" (DRV-230) */
export function planSig(tripDate: Date, stops: PlanStop[]): string {
  return JSON.stringify([
    tripDate.toISOString().slice(0, 10),
    stops.map((s) => [
      s.siteId,
      s.type,
      iso(s.plannedArrival),
      iso(s.windowStart),
      iso(s.windowEnd),
    ]),
  ]);
}

/** เวลานัดของจุด (แผนผู้จัดรถ → ช่วงลูกค้า) */
const stopAt = (s: PlanStop) => s.plannedArrival ?? s.windowStart;

/**
 * P2D-ST6-T02 ข้อความ/แจ้งเตือนถึงคนขับ (M18 — spec/04 §20 · DRV-230/231/232) + คิว push (P2D-ST2-T06)
 *
 * - **อัตโนมัติ (DRV-230)** ใน transaction เดียวกับ event ของเที่ยว: เทียบลายเซ็นแผน (`planSig`) กับข้อความล่าสุดของคนขับคนนั้นในเที่ยวนั้น
 *   ยังไม่เคยแจ้ง/เคยยกเลิก → งานใหม่ · แผนต่าง → งานถูกแก้ไข (เวลา = จุดแรกที่เวลาเปลี่ยน / route = จุด ลำดับ วัน) ·
 *   เที่ยวยกเลิก หรือคนขับถูกเปลี่ยนออก → งานยกเลิก · เที่ยวจบแล้วไม่แจ้ง
 *   [DECISION — lead 6 ธ.ค. 2569, ย้อนได้] แจ้งตั้งแต่ ASSIGNED (เที่ยวขึ้นในแอปตั้งแต่จัดรถ — DriverScope)
 * - ผลอนุมัติ/ตีกลับเคลียร์เงินเบิก → EXPENSE_RESULT · ใบขับขี่เหลือ ≤ 30 วัน → DOC_EXPIRING (สร้างตอนแอปดึง — ไม่มี push)
 * - ผู้จัดรถพิมพ์ถึงคนขับของเที่ยว (`POST /v1/trips/{id}/driver-messages`) → MESSAGE
 * - ทุกแถว (ยกเว้น DOC_EXPIRING) เข้าคิว push (`push_status` QUEUED) — worker ส่ง (`DriverPushDispatcher`)
 */
@Injectable()
export class DriverNotificationsService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly trips: TripService,
    private readonly cash: CashAdvancesService,
    private readonly clock: Clock,
    private readonly scope: DriverScope,
    private readonly push: DriverPushSender,
  ) {}

  onModuleInit(): void {
    this.trips.onTripEvent((tx, type, tripId) =>
      PLAN_NEUTRAL_EVENTS.has(type) ? Promise.resolve() : this.onTripEvent(tx, tripId),
    );
    this.cash.onClearingDecided(async ({ advance, action, reason }) => {
      await this.create(this.db.tx, [
        {
          driverId: advance.driverId,
          kind: 'EXPENSE_RESULT',
          tripId: advance.tripId,
          vars: {
            no: advance.advanceNo,
            decision: action === 'approve' ? 'approved' : 'returned',
            reason: reason.slice(0, 200),
          },
          senderId: requestContext.get()?.actorId ?? null,
        },
      ]);
    });
  }

  // ---------------------------------------------------------------------------------------------
  // สร้าง

  private async create(
    tx: Tx,
    rows: {
      driverId: string;
      kind: DriverNotificationKind;
      tripId?: string | null;
      vars: Record<string, unknown>;
      body?: string | null;
      senderId?: string | null;
      dedupeKey?: string;
      push?: boolean;
    }[],
  ): Promise<void> {
    if (!rows.length) return;
    const tenantId = requestContext.require().tenantId!;
    const now = this.clock.now();
    await tx.driverNotification.createMany({
      data: rows.map((r) => ({
        tenantId,
        driverId: r.driverId,
        kind: r.kind,
        tripId: r.tripId ?? null,
        vars: r.vars as Prisma.InputJsonValue,
        body: r.body ?? null,
        senderId: r.senderId ?? null,
        dedupeKey: r.dedupeKey ?? null,
        pushStatus: r.push === false ? 'NONE' : 'QUEUED',
        pushRunAt: r.push === false ? null : now,
        createdAt: now,
      })),
      skipDuplicates: true,
    });
  }

  /** DRV-230 — เรียกจาก TripService.emit (ทุก event ของเที่ยว) */
  async onTripEvent(tx: Tx, tripId: string): Promise<void> {
    const t = await tx.trip.findUnique({
      where: { id: tripId },
      select: {
        id: true,
        tripNo: true,
        tripDate: true,
        status: true,
        driverId: true,
        reliefDriverId: true,
        plannedStartAt: true,
        stops: {
          where: { removedAt: null },
          orderBy: { sequence: 'asc' },
          select: {
            id: true,
            sequence: true,
            type: true,
            siteId: true,
            plannedArrival: true,
            windowStart: true,
            windowEnd: true,
            site: { select: { name: true } },
          },
        },
      },
    });
    if (!t || FINISHED.has(t.status)) return;
    const stops: PlanStop[] = t.stops.map((s) => ({ ...s, name: s.site.name }));
    const sig = planSig(t.tripDate, stops);
    const current = new Set(
      LIVE.has(t.status) ? [t.driverId, t.reliefDriverId].filter((x): x is string => !!x) : [],
    );
    const prior = await tx.driverNotification.findMany({
      where: { tripId: t.id, kind: { in: PLAN_KINDS } },
      orderBy: [{ createdAt: 'desc' }, { seq: 'desc' }],
      select: { driverId: true, kind: true, vars: true },
    });
    const last = new Map<string, { kind: DriverNotificationKind; vars: Record<string, unknown> }>();
    for (const p of prior)
      if (!last.has(p.driverId))
        last.set(p.driverId, { kind: p.kind, vars: (p.vars ?? {}) as Record<string, unknown> });

    const senderId = requestContext.get()?.actorId ?? null;
    const out: Parameters<DriverNotificationsService['create']>[1] = [];
    for (const d of current) {
      const l = last.get(d);
      if (!l || l.kind === 'TRIP_CANCELLED') {
        const first = stops[0];
        out.push({
          driverId: d,
          kind: 'NEW_JOB',
          tripId: t.id,
          senderId,
          vars: {
            tripNo: t.tripNo,
            from: first?.name ?? null,
            to: stops.length > 1 ? stops[stops.length - 1]!.name : null,
            at: iso((first && stopAt(first)) ?? t.plannedStartAt),
            sig,
          },
        });
      } else if (l.vars.sig !== sig) {
        out.push({
          driverId: d,
          kind: 'TRIP_CHANGED',
          tripId: t.id,
          senderId,
          vars: { tripNo: t.tripNo, ...describeChange(l.vars, t.tripDate, stops), sig },
        });
      }
    }
    for (const [d, l] of last)
      if (!current.has(d) && l.kind !== 'TRIP_CANCELLED')
        out.push({
          driverId: d,
          kind: 'TRIP_CANCELLED',
          tripId: t.id,
          senderId,
          vars: { tripNo: t.tripNo, removed: t.status !== 'CANCELLED' },
        });
    await this.create(tx, out);
  }

  /** ผู้จัดรถพิมพ์ถึงคนขับของเที่ยว (คนขับหลัก + สำรอง) — เที่ยวที่ยังไม่มีคนขับ = 422 */
  async sendTripMessage(tripId: string, text: string): Promise<TripDriverMessageDto[]> {
    const tx = this.db.tx;
    const t = await tx.trip.findFirst({
      where: { id: tripId },
      select: { id: true, tripNo: true, status: true, driverId: true, reliefDriverId: true },
    });
    if (!t) throw new ProblemException('not_found');
    const body = text.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').trim();
    if (!body) throw field422('text', 'required', 'text is required');
    const to = [t.driverId, t.reliefDriverId].filter((x): x is string => !!x);
    if (!to.length) throw field422('tripId', 'no_driver', 'trip has no driver');
    if (FINISHED.has(t.status) || t.status === 'CANCELLED')
      throw new ProblemException('invalid_state_transition', 'trip is closed');
    const before = new Date(this.clock.now().getTime() - 1);
    await this.create(
      tx,
      to.map((d) => ({
        driverId: d,
        kind: 'MESSAGE' as const,
        tripId: t.id,
        body,
        vars: { tripNo: t.tripNo },
        senderId: requestContext.require().actorId ?? null,
      })),
    );
    const rows = await tx.driverNotification.findMany({
      where: { tripId: t.id, kind: 'MESSAGE', createdAt: { gt: before } },
      orderBy: [{ createdAt: 'desc' }, { seq: 'desc' }],
      take: to.length,
    });
    return rows.map(tripMessageDto);
  }

  /** DRV-231 ข้อความถึงคนขับของเที่ยว + สถานะ ส่งแล้ว/ถึงเครื่อง/อ่านแล้ว */
  async listTripMessages(tripId: string): Promise<TripDriverMessageDto[]> {
    const tx = this.db.tx;
    const t = await tx.trip.findFirst({ where: { id: tripId }, select: { id: true } });
    if (!t) throw new ProblemException('not_found');
    const rows = await tx.driverNotification.findMany({
      where: { tripId: t.id },
      orderBy: [{ createdAt: 'desc' }, { seq: 'desc' }],
      take: 200,
    });
    return rows.map(tripMessageDto);
  }

  // ---------------------------------------------------------------------------------------------
  // ฝั่งคนขับ

  /** ใบขับขี่ใกล้หมด (≤ 30 วัน) / หมดแล้ว — สร้างครั้งเดียวต่อวันหมด + ระดับ (D30 / D7 / EXPIRED) */
  private async ensureLicenceNotice(tx: Tx, driverId: string): Promise<void> {
    const d = await tx.driver.findFirst({
      where: { id: driverId },
      select: { licenceExpiresAt: true },
    });
    if (!d?.licenceExpiresAt) return;
    const today = bangkokToday(this.clock.now());
    const expiresOn = d.licenceExpiresAt.toISOString().slice(0, 10);
    if (expiresOn > addDays(today, LICENCE_WARN_DAYS)) return;
    const level = expiresOn < today ? 'EXPIRED' : expiresOn <= addDays(today, 7) ? 'D7' : 'D30';
    await this.create(tx, [
      {
        driverId,
        kind: 'DOC_EXPIRING',
        vars: { expiresOn },
        dedupeKey: `licence:${driverId}:${expiresOn}:${level}`,
        push: false,
      },
    ]);
  }

  private unread(tx: Tx, driverId: string): Promise<number> {
    return tx.driverNotification.count({ where: { driverId, readAt: null } });
  }

  /** M18 — ใหม่สุดก่อน · แถวที่ส่งออกครั้งแรก = ถึงเครื่องแล้ว (DRV-231 delivered) */
  async listMine(limit = 50): Promise<DriverNotificationListDto> {
    const me = this.scope.who();
    const tx = this.db.tx;
    await this.ensureLicenceNotice(tx, me.id);
    const rows = await tx.driverNotification.findMany({
      where: { driverId: me.id },
      orderBy: [{ createdAt: 'desc' }, { seq: 'desc' }],
      take: limit,
    });
    const fresh = rows.filter((r) => !r.deliveredAt).map((r) => r.id);
    if (fresh.length)
      await tx.driverNotification.updateMany({
        where: { id: { in: fresh }, deliveredAt: null },
        data: { deliveredAt: this.clock.now() },
      });
    return { data: rows.map(driverNotificationDto), unread: await this.unread(tx, me.id) };
  }

  async markRead(ids?: string[]): Promise<{ unread: number }> {
    const me = this.scope.who();
    const tx = this.db.tx;
    const now = this.clock.now();
    const uuids = ids?.map((x) => tryDecodeId('driverNotification', x)).filter((x) => !!x);
    await tx.driverNotification.updateMany({
      where: {
        driverId: me.id,
        readAt: null,
        ...(uuids ? { id: { in: uuids as string[] } } : {}),
      },
      data: { readAt: now },
    });
    // อ่านแล้วแต่ยังไม่เคยถูกนับว่าถึงเครื่อง (อ่านจาก push โดยไม่เปิดรายการ) — ตั้ง deliveredAt เฉพาะที่ว่าง (ไม่ทับเวลาเดิม)
    await tx.driverNotification.updateMany({
      where: {
        driverId: me.id,
        deliveredAt: null,
        readAt: { not: null },
        ...(uuids ? { id: { in: uuids as string[] } } : {}),
      },
      data: { deliveredAt: now },
    });
    return { unread: await this.unread(tx, me.id) };
  }

  /** P2D-ST2-T06 token ของเครื่องที่เรียก (null = เลิกรับ) — token เดียวกันบนเครื่องอื่นของบริษัทนี้ถูกล้าง (เครื่องเดิม login ใหม่) */
  async setPushToken(token: string | null): Promise<{ registered: boolean; pushEnabled: boolean }> {
    const me = this.scope.who();
    const tx = this.db.tx;
    const now = this.clock.now();
    if (token)
      await tx.driverDevice.updateMany({
        where: { pushToken: token, id: { not: me.deviceId } },
        data: { pushToken: null, pushTokenUpdatedAt: now },
      });
    const n = await tx.driverDevice.updateMany({
      where: { id: me.deviceId, driverId: me.id },
      data: { pushToken: token, pushTokenUpdatedAt: now },
    });
    if (n.count !== 1) throw new ProblemException('unauthorized');
    return { registered: !!token, pushEnabled: this.push.sender.enabled };
  }

  /** M9 สรุปเดือนนี้ (เวลาไทย) — เที่ยวที่จบในเดือนนี้ที่ตนเป็นคนขับหลัก */
  async monthSummary(driverId: string): Promise<DriverMonthSummaryDto> {
    const tx = this.db.tx;
    const today = bangkokToday(this.clock.now());
    const month = today.slice(0, 7);
    const start = new Date(`${month}-01T00:00:00+07:00`);
    const [y, m] = month.split('-').map(Number) as [number, number];
    const next = new Date(
      `${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}-01T00:00:00+07:00`,
    );
    const trips = await tx.trip.findMany({
      where: {
        driverId,
        status: { in: ['COMPLETED', 'COSTED', 'SETTLED'] },
        completedAt: { gte: start, lt: next },
      },
      select: { id: true, actualDistanceKm: true, plannedDistanceKm: true },
    });
    let km = 0;
    for (const t of trips) km += Number(t.actualDistanceKm ?? t.plannedDistanceKm ?? 0) * 10;
    const stops = trips.length
      ? await tx.tripStop.groupBy({
          by: ['status'],
          where: { tripId: { in: trips.map((t) => t.id) }, removedAt: null },
          _count: { _all: true },
        })
      : [];
    const count = (s: string) => stops.find((x) => x.status === s)?._count._all ?? 0;
    return {
      month,
      trips: trips.length,
      km: (Math.round(km) / 10).toFixed(1),
      stopsDone: count('COMPLETED'),
      stopsFailed: count('FAILED'),
    };
  }

  unreadOf(driverId: string): Promise<number> {
    return this.unread(this.db.tx, driverId);
  }
}

function describeChange(
  prev: Record<string, unknown>,
  tripDate: Date,
  stops: PlanStop[],
): Pick<DriverNotificationVarsDto, 'change' | 'stop' | 'at'> {
  let day: unknown = null;
  let before: unknown[][] = [];
  try {
    [day, before] = JSON.parse(String(prev.sig ?? '[]')) as [string, unknown[][]];
  } catch {
    before = [];
  }
  const sameRoute =
    day === tripDate.toISOString().slice(0, 10) &&
    Array.isArray(before) &&
    before.length === stops.length &&
    stops.every((s, i) => before[i]?.[0] === s.siteId && before[i]?.[1] === s.type);
  if (sameRoute) {
    const i = stops.findIndex(
      (s, k) =>
        before[k]![2] !== iso(s.plannedArrival) ||
        before[k]![3] !== iso(s.windowStart) ||
        before[k]![4] !== iso(s.windowEnd),
    );
    if (i >= 0) return { change: 'time', stop: stops[i]!.name, at: iso(stopAt(stops[i]!)) };
  }
  return { change: 'route' };
}

export function driverNotificationDto(r: DriverNotification): DriverNotificationDto {
  return {
    id: encodeId('driverNotification', r.id),
    kind: r.kind,
    tripId: r.tripId ? encodeId('trip', r.tripId) : null,
    vars: publicVars(r.vars),
    body: r.body,
    createdAt: r.createdAt.toISOString(),
    readAt: r.readAt?.toISOString() ?? null,
  };
}

function publicVars(v: Prisma.JsonValue): DriverNotificationVarsDto {
  const o = { ...((v ?? {}) as Record<string, unknown>) };
  delete o.sig; // ลายเซ็นแผนใช้ภายใน
  return o as DriverNotificationVarsDto;
}

function tripMessageDto(r: DriverNotification): TripDriverMessageDto {
  return {
    id: encodeId('driverNotification', r.id),
    kind: r.kind,
    driverId: encodeId('driver', r.driverId),
    body: r.body,
    vars: publicVars(r.vars),
    automatic: r.kind !== 'MESSAGE',
    createdAt: r.createdAt.toISOString(),
    status: r.readAt ? 'read' : r.deliveredAt ? 'delivered' : 'sent',
    pushStatus: r.pushStatus,
  };
}
