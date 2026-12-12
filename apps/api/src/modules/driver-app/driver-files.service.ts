import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { StoredDocument } from '@prisma/client';
import { AuditService } from '../../audit/audit.service';
import { encodeId } from '../../common/ids';
import type { Tx } from '../../db/db.service';
import { StopProjectionService } from '../stops/stop-projection.service';
import type { DriverOpsService } from './driver-ops.service';
import { DRIVER_ACTOR_PREFIX, DRIVER_OPS, docEventOf, pendingFilesOf } from './driver-files';

/**
 * P2D-ST2-T04 ไฟล์จากแอปอัปโหลดเสร็จ (READY) → event ของคนขับคนนั้นที่ยังรอไฟล์ (`attachments_pending > 0`) นับใหม่
 * (docs/01 §3.9 / §5.5 "เมื่อไฟล์มาครบ → ลด `stop_event.attachments_pending` → คำนวณ `pod_status` ใหม่")
 * · ครบ (0) และหลักฐานรอไฟล์ (`pods_state = WAITING`) → บันทึกฉบับที่มีไฟล์ครบ (`StopProjectionService.completeWaitingPods`)
 * · ทำใน transaction ของการอัปโหลด (ผล "ครบ" เห็นทันทีที่แอปได้ 200) · ถือ `lockTrip` ของเที่ยว — ไฟล์สองไฟล์ของ event
 *   เดียวกันอัปโหลดพร้อมกัน ตัวหลังเห็นตัวแรกที่ commit แล้ว (นับไม่ค้าง)
 */
/** `stored_document.entity_type` ของรูปหน้าปัดที่ผูกกับเลขไมล์ปิดเที่ยว (review 12 ธ.ค. M-3) */
export const ODOMETER_READING_ENTITY = 'vehicle_odometer_reading';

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
    private readonly audit: AuditService,
  ) {}

  private get ops(): DriverOpsService {
    return this.moduleRef.get<DriverOpsService>(DRIVER_OPS, { strict: false });
  }

  async onReady(
    tx: Tx,
    doc: Pick<StoredDocument, 'createdBy'> &
      Partial<Pick<StoredDocument, 'id' | 'kind' | 'mimeType' | 'metadata'>>,
  ): Promise<void> {
    const actor = doc.createdBy;
    if (!actor?.startsWith(DRIVER_ACTOR_PREFIX)) return;
    const driverId = actor.slice(DRIVER_ACTOR_PREFIX.length);
    await this.bindOdometerPhoto(tx, actor, doc);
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

  /**
   * review 12 ธ.ค. M-3: รูปหน้าปัดของเลขไมล์ปิดเที่ยว (M16) — แอปส่งเลขไมล์ก่อน ไฟล์ตามมาทีหลัง (เลขไมล์จึงยังไม่มี `photo_document_id`)
   * ไฟล์ชนิด `ODOMETER_PHOTO` ที่จองด้วย `clientEventId` ของเลขไมล์ (ตอนจองตรวจแล้วว่าเลขไมล์นั้นคนขับคนนี้บันทึก — `documents.controller`)
   * อัปโหลดเสร็จ → ผูกกับเลขไมล์นั้น (เฉพาะที่ยังไม่มีรูป · บันทึกโดยคนขับคนเดียวกับเจ้าของไฟล์) — ใช้ได้กับแอปที่ติดตั้งไปแล้ว (ไม่ต้องส่งช่องใหม่)
   */
  private async bindOdometerPhoto(
    tx: Tx,
    actor: string,
    doc: Partial<Pick<StoredDocument, 'id' | 'kind' | 'mimeType' | 'metadata'>>,
  ): Promise<void> {
    if (!doc.id || doc.kind !== 'ODOMETER_PHOTO' || !doc.mimeType?.startsWith('image/')) return;
    const clientEventId = docEventOf({ metadata: doc.metadata ?? null });
    if (!clientEventId) return;
    const reading = await tx.vehicleOdometerReading.findFirst({
      where: { clientEventId, createdBy: actor, photoDocumentId: null },
      select: { id: true, vehicleId: true, tripId: true },
    });
    if (!reading) return;
    // มีรูปแล้ว (คำขออื่นผูกไปก่อน) = ไม่ทับ
    const bound = await tx.vehicleOdometerReading.updateMany({
      where: { id: reading.id, photoDocumentId: null },
      data: { photoDocumentId: doc.id },
    });
    if (bound.count !== 1) return;
    // ไฟล์เป็นของเลขไมล์นี้ (ยังไม่ผูกกับเอกสารอื่น) — เลขไมล์ไม่ถูกลบ/แก้ทับ (แก้ = แถวใหม่) จึงผูกถาวรได้
    await tx.storedDocument.updateMany({
      where: { id: doc.id, entityId: null },
      data: { entityType: ODOMETER_READING_ENTITY, entityId: reading.id },
    });
    await this.audit.record({
      action: 'vehicle.odometer_photo_attached',
      entityType: 'vehicle',
      entityId: reading.vehicleId,
      after: {
        readingId: encodeId('odometerReading', reading.id),
        tripId: reading.tripId ? encodeId('trip', reading.tripId) : null,
        documentId: encodeId('document', doc.id),
      },
    });
  }
}
