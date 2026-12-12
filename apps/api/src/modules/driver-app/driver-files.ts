import type { Prisma, StoredDocument } from '@prisma/client';
import { encodeId, tryDecodeId } from '../../common/ids';
import type { Tx } from '../../db/db.service';

/**
 * P2D-ST2-T04 ไฟล์จากแอปคนขับ (docs/01 §5.5 `POST /documents` scope `driver` · docs/04 E2.2 รูปภาพ · spec/04 DRV-063/064)
 *
 * แอปส่ง event ก่อน ไฟล์ตามมาทีหลังเสมอ (outbox: ไฟล์ `queued → uploading → uploaded` หลัง event ที่อ้าง sync แล้ว — P2D-ST3-T01)
 * ตอนบันทึก event แอปจึงยังไม่มี id ของไฟล์ฝั่ง server → หลักฐานส่ง (`pods[]`) อ้างไฟล์ได้สองแบบ
 * - `doc_…` = ไฟล์ที่จองแล้ว (id จาก `POST /v1/documents`)
 * - UUID = `clientDocumentId` ที่แอปจะใช้จองไฟล์นั้น (ยังไม่มีแถวก็ได้)
 * [DECISION — lead 1 ธ.ค. 2569, ย้อนได้] (docs/01 §5.5 ไม่ระบุวิธีอ้างไฟล์ที่ยังไม่อัปโหลด)
 *
 * ไฟล์ที่อ้าง "ยังไม่พร้อม" = ยังไม่มีแถว หรือยัง PENDING → นับใน `stop_event.attachments_pending` (docs/01 §3.9)
 */
export const DRIVER_ACTOR_PREFIX = 'driver:';
/** token ของ DriverOpsService สำหรับผู้ที่อยู่ในวง import (DriverFilesService — ดูคอมเมนต์ที่นั่น) */
export const DRIVER_OPS = 'DRIVER_OPS';
export const driverActor = (driverId: string) => `${DRIVER_ACTOR_PREFIX}${driverId}`;

/** entityType ของ audit ที่เก็บใบตรวจรถเดิมทั้งก้อนซึ่ง server ไม่รับและคนขับยืนยันไม่ส่ง (entityId = clientEventId · มี index) */
export const DRIVER_QUEUE_ITEM = 'driver_queue_item';
/** entityType ของ audit `driver.clock_adjusted` (review 12 ธ.ค. M-4 — entityId = clientEventId ของรายการที่รับด้วยเวลาที่หัก offset นาฬิกาเครื่อง) */
export const DRIVER_CLOCK_ITEM = 'driver_clock_item';
/** `metadata.attachType` ของรูปใบตรวจรถที่ไม่ส่ง — แสดงในเอกสารแนบของคนขับ (เอาออกไม่ได้) */
export const DVIR_DISCARDED_PHOTO = 'DVIR_DISCARDED';

/** clientDocumentId ที่ใช้อ้างใน `pods[]` ได้ = UUID (แอปสร้างด้วย UUIDv4) */
export const CLIENT_DOC_REF = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** ช่องอ้างไฟล์ใน `pods[]` ของแอป: id ของ server (`doc_…`) หรือ clientDocumentId (UUID) */
export const DRIVER_DOC_REF =
  /^(doc_[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export interface PodFileRefs {
  photoDocumentIds?: string[];
  fileDocumentIds?: string[];
  signatureDocumentId?: string | null;
}

/** ไฟล์ทุกตัวที่หลักฐานส่งอ้าง พร้อมชื่อช่องตามตำแหน่งใน body · `pod` = ลำดับของหลักฐาน (DO) ที่อ้าง */
export function podFileRefs(
  pods: readonly PodFileRefs[],
): { ref: string; field: string; pod: number }[] {
  return pods.flatMap((p, i) => [
    ...(p.photoDocumentIds ?? []).map((ref, k) => ({
      ref,
      field: `pods.${i}.photoDocumentIds.${k}`,
      pod: i,
    })),
    ...(p.fileDocumentIds ?? []).map((ref, k) => ({
      ref,
      field: `pods.${i}.fileDocumentIds.${k}`,
      pod: i,
    })),
    ...(p.signatureDocumentId
      ? [{ ref: p.signatureDocumentId, field: `pods.${i}.signatureDocumentId`, pod: i }]
      : []),
  ]);
}

export type RefDoc = Pick<
  StoredDocument,
  'id' | 'status' | 'kind' | 'createdBy' | 'clientDocumentId' | 'metadata'
>;
const REF_SELECT = {
  id: true,
  status: true,
  kind: true,
  createdBy: true,
  clientDocumentId: true,
  metadata: true,
} as const satisfies Prisma.StoredDocumentSelect;

/** แถวของไฟล์ที่อ้าง (ref → แถว · ไม่มี = null) — อ่านครั้งเดียวทั้งชุด (RLS = บริษัทนี้เท่านั้น) */
export async function loadRefDocs(
  tx: Tx,
  refs: readonly string[],
): Promise<Map<string, RefDoc | null>> {
  const out = new Map<string, RefDoc | null>();
  const serverIds = new Map<string, string>();
  const clientIds: string[] = [];
  for (const ref of refs) {
    if (ref.startsWith('doc_')) {
      const id = tryDecodeId('document', ref);
      if (id) serverIds.set(ref, id);
    } else if (CLIENT_DOC_REF.test(ref)) clientIds.push(ref);
    out.set(ref, null);
  }
  if (!serverIds.size && !clientIds.length) return out;
  const rows = await tx.storedDocument.findMany({
    where: {
      OR: [
        ...(serverIds.size ? [{ id: { in: [...serverIds.values()] } }] : []),
        ...(clientIds.length ? [{ clientDocumentId: { in: clientIds } }] : []),
      ],
    },
    select: REF_SELECT,
  });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const byClient = new Map(
    rows.filter((r) => r.clientDocumentId).map((r) => [r.clientDocumentId!, r]),
  );
  for (const ref of out.keys())
    out.set(
      ref,
      serverIds.has(ref) ? (byId.get(serverIds.get(ref)!) ?? null) : (byClient.get(ref) ?? null),
    );
  return out;
}

/** ไฟล์ของ event ที่อ้างด้วย clientEventId ตอนจอง (`metadata.clientEventId`) */
export const docEventOf = (d: Pick<StoredDocument, 'metadata'>): string | null => {
  const m = d.metadata as { clientEventId?: unknown } | null;
  return typeof m?.clientEventId === 'string' ? m.clientEventId : null;
};

/** ไฟล์ยังไม่มา: ไม่มีแถว (อ้างด้วย clientDocumentId) หรือจองแล้วแต่ยังอัปโหลดไม่เสร็จ */
export const isPendingRef = (ref: string, d: RefDoc | null | undefined) =>
  d ? d.status === 'PENDING' : CLIENT_DOC_REF.test(ref);

/**
 * หลักฐานส่งจาก payload ของ event → ช่องไฟล์อ้างด้วย id ของ server (`doc_…`) เฉพาะไฟล์ที่มาแล้ว · ไฟล์ที่ยังไม่มา = ตัดออก + นับ
 * ไฟล์ที่อ้างด้วย clientDocumentId แต่เป็นของคนอื่น (ตรวจตอนรับ event แล้ว — ไม่ควรเกิด) = ตัดออก ไม่นับ (ไม่มีวันมา)
 * · ไฟล์เดียวที่หลาย DO ของ event เดียวกันใช้ร่วม (DRV-160 — หลักฐานชุดเดียวต่อจุด) นับเป็นไฟล์เดียว
 */
export async function resolvePodFiles<T extends PodFileRefs>(
  tx: Tx,
  pods: readonly T[],
  actor: string | null,
): Promise<{ pods: T[]; pending: number }> {
  const refs = podFileRefs(pods).map((r) => r.ref);
  if (!refs.length) return { pods: [...pods], pending: 0 };
  const docs = await loadRefDocs(tx, refs);
  const waiting = new Set<string>();
  const map = (ref: string): string | null => {
    const d = docs.get(ref);
    if (isPendingRef(ref, d)) {
      waiting.add(d?.id ?? ref.toLowerCase());
      return null;
    }
    if (ref.startsWith('doc_')) return ref; // มีแล้ว (READY/PURGED) — PodService ตรวจชนิด/สถานะตามเดิม
    if (!d || d.createdBy !== actor) return null;
    return encodeId('document', d.id);
  };
  const list = (xs: string[] | undefined) =>
    xs === undefined ? undefined : xs.map(map).filter((x): x is string => !!x);
  const out = pods.map((p) => {
    const sig = p.signatureDocumentId ? map(p.signatureDocumentId) : p.signatureDocumentId;
    return {
      ...p,
      ...(p.photoDocumentIds !== undefined ? { photoDocumentIds: list(p.photoDocumentIds) } : {}),
      ...(p.fileDocumentIds !== undefined ? { fileDocumentIds: list(p.fileDocumentIds) } : {}),
      ...(p.signatureDocumentId !== undefined ? { signatureDocumentId: sig } : {}),
    };
  });
  return { pods: out, pending: waiting.size };
}

/** จำนวนไฟล์ที่ payload.pods ของ event อ้างแต่ยังไม่มา (docs/01 §3.9 `attachments_pending`) */
export async function pendingFilesOf(
  tx: Tx,
  payload: unknown,
  actor: string | null,
): Promise<number> {
  const pods = ((payload as { pods?: PodFileRefs[] } | null)?.pods ?? []) as PodFileRefs[];
  return (await resolvePodFiles(tx, pods, actor)).pending;
}

/** ค้างเกินนี้ = ธงให้ผู้จัดรถ (plan/14 P2D-ST2-T04 "ไฟล์ค้าง > 24 ชม.") */
export const ATTACHMENTS_OVERDUE_MS = 24 * 3_600_000;
/** หลักฐานยังรอไฟล์ได้ (PENDING / WAITING) — APPLIED/FAILED แล้วไม่นับเป็นธงไฟล์ค้าง (review) */
export const OVERDUE_PODS_STATES = ['PENDING', 'WAITING'];
export const attachmentsOverdue = (
  e: { attachmentsPending: number; receivedAt: Date; podsState: string | null },
  now: Date,
): boolean =>
  e.attachmentsPending > 0 &&
  OVERDUE_PODS_STATES.includes(e.podsState ?? '') &&
  now.getTime() - e.receivedAt.getTime() > ATTACHMENTS_OVERDUE_MS;

/**
 * review P2D-ST2-T04 (QA BUG-1/2): ล็อกงานไฟล์ของคนขับหนึ่งคน — sync (รับ event/ไล่ projection ที่ resolve ไฟล์) และอัปโหลดเสร็จ
 * (`PUT content` → นับใหม่) ทำทีละรายการต่อคนขับ: ตัวที่มาทีหลังเห็นผลที่ commit แล้วของอีกตัว (ไม่ค้าง WAITING / pending ค่าเก่า)
 * · ลำดับล็อกทั้งสองฝั่ง: คนขับ → (แถวไฟล์) → เที่ยว — ล็อกนี้ต้องมาก่อนล็อกอื่นเสมอ
 * · ใช้ tenant ที่ส่งมาตรง ๆ (ทาง `PUT content` ไม่มี tenant ใน request context ตอนเรียก)
 */
export async function lockDriverFiles(tx: Tx, tenantId: string, driverId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(7, hashtext(${`${tenantId}:driver.files:${driverId}`}))`;
}
