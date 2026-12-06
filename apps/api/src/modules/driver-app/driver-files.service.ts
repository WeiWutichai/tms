import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { StoredDocument } from '@prisma/client';
import type { Tx } from '../../db/db.service';
import { StopProjectionService } from '../stops/stop-projection.service';
import type { DriverOpsService } from './driver-ops.service';
import { DRIVER_ACTOR_PREFIX, DRIVER_OPS, pendingFilesOf } from './driver-files';

/**
 * P2D-ST2-T04 ไฟล์จากแอปอัปโหลดเสร็จ (READY) → event ของคนขับคนนั้นที่ยังรอไฟล์ (`attachments_pending > 0`) นับใหม่
 * (docs/01 §3.9 / §5.5 "เมื่อไฟล์มาครบ → ลด `stop_event.attachments_pending` → คำนวณ `pod_status` ใหม่")
 * · ครบ (0) และหลักฐานรอไฟล์ (`pods_state = WAITING`) → บันทึกฉบับที่มีไฟล์ครบ (`StopProjectionService.completeWaitingPods`)
 * · ทำใน transaction ของการอัปโหลด (ผล "ครบ" เห็นทันทีที่แอปได้ 200) · ถือ `lockTrip` ของเที่ยว — ไฟล์สองไฟล์ของ event
 *   เดียวกันอัปโหลดพร้อมกัน ตัวหลังเห็นตัวแรกที่ commit แล้ว (นับไม่ค้าง)
 */
@Injectable()
export class DriverFilesService {
  /**
   * `DriverOpsService` อ่านแบบ lazy (ModuleRef) ไม่ inject ตรง: วง import cash-advances → documents.controller →
   * driver-files.service → driver-ops.service → fuel-logs.service → cash-advances ทำให้ class ยังเป็น undefined ตอน decorator
   * metadata ถูกอ่าน (Nest "can't resolve dependencies of FuelLogsService … index [3]") — ไฟล์นี้ import แค่ type และหา service
   * ด้วย token สตริง `DRIVER_OPS` (app.module: useExisting) ตอนเรียกเท่านั้น
   */
  constructor(
    private readonly projection: StopProjectionService,
    private readonly moduleRef: ModuleRef,
  ) {}

  private get ops(): DriverOpsService {
    return this.moduleRef.get<DriverOpsService>(DRIVER_OPS, { strict: false });
  }

  async onReady(tx: Tx, doc: Pick<StoredDocument, 'createdBy'>): Promise<void> {
    const actor = doc.createdBy;
    if (!actor?.startsWith(DRIVER_ACTOR_PREFIX)) return;
    const driverId = actor.slice(DRIVER_ACTOR_PREFIX.length);
    const waiting = await tx.stopEvent.findMany({
      where: { driverId, attachmentsPending: { gt: 0 } },
      select: { id: true, tripId: true, payload: true, attachmentsPending: true },
      orderBy: { receivedAt: 'asc' },
    });
    for (const e of waiting) {
      if ((await pendingFilesOf(tx, e.payload, actor)) === e.attachmentsPending) continue;
      await this.projection.lockTrip(tx, e.tripId);
      // อ่านใหม่หลังล็อก (คำขออื่นอาจนับไปแล้ว)
      const cur = await tx.stopEvent.findUniqueOrThrow({
        where: { id: e.id },
        select: { attachmentsPending: true, podsState: true },
      });
      const pending = await pendingFilesOf(tx, e.payload, actor);
      if (pending !== cur.attachmentsPending)
        await tx.stopEvent.update({ where: { id: e.id }, data: { attachmentsPending: pending } });
      if (pending === 0 && cur.podsState === 'WAITING')
        await this.projection.completeWaitingPods(tx, e.id);
    }
    // lane mops: รูปแจ้งปัญหา (→ ใบสั่งซ่อม/เคส) · ใบเสร็จค่าใช้จ่าย · รูป DVIR ที่รออยู่
    await this.ops.onFileReady(tx, actor);
  }
}
