import type { DriverApi, SessionOwner } from '../api/client';
import { ApiProblemError, NetworkError, toProblem } from '../api/errors';
import type { DriverCreateDocument } from '../api/types';
import type { QueuedFile, SyncTransport } from '../offline/sync';

/** PUT เนื้อไฟล์ไปที่ `uploadUrl` (ลิงก์มีลายเซ็น — ไม่ใช้ token) · ของจริง = expo-file-system `File.upload` */
export type PutFile = (
  url: string,
  uri: string,
  mime: string,
) => Promise<{ status: number; body: string }>;

/** ไฟล์ทุกชนิดของแอป (POD / ลายเซ็น / เลขไมล์ / แจ้งปัญหา / ตรวจรถ / ใบเสร็จ — lane อื่นใช้ uploader ตัวเดียวกัน) */
const KINDS: readonly DriverCreateDocument['kind'][] = [
  'POD_PHOTO',
  'POD_SIGNATURE',
  'ODOMETER_PHOTO',
  'ISSUE_PHOTO',
  'DVIR_PHOTO',
  'RECEIPT',
];
const MIMES: readonly DriverCreateDocument['mime'][] = ['image/jpeg', 'image/png', 'image/webp'];

/**
 * อัปโหลดไฟล์ของ outbox (P2D-ST4-T01 · ต่อ `SyncTransport.uploadFile` ของ P2D-ST3-T01) — ไฟล์ส่งหลัง event ที่อ้าง sync แล้วเสมอ
 * 1) `POST /v1/documents` ด้วย `clientDocumentId` (id เดียวกับที่หลักฐานอ้าง) + `clientEventId` + `exif` → ได้แถวเดิมเมื่อส่งซ้ำ
 * 2) status ready = อัปโหลดเสร็จไปแล้ว (เช่น แอปถูกฆ่าหลัง PUT) → จบ · pending → PUT เนื้อไฟล์
 * ผล PUT: 2xx / 409 (เสร็จไปแล้ว) = สำเร็จ · 404 (ลิงก์หมดอายุ) / 5xx = ลองใหม่ (ได้ลิงก์ใหม่) · 400/413/415/422 = ไฟล์ผิด (failed)
 */
export function createUploader(d: {
  api: Pick<DriverApi, 'createDocument'>;
  putFile: PutFile;
  /** คนขับเจ้าของคิว — ส่ง = จองไฟล์ในนามคนนี้เท่านั้น (session เปลี่ยนคน = ไม่ส่ง · review 12 ธ.ค. L-2) */
  owner?: SessionOwner;
}): SyncTransport['uploadFile'] {
  return async (f: QueuedFile) => {
    const meta = (f.meta ?? {}) as {
      filename?: string;
      exif?: DriverCreateDocument['exif'];
    };
    const kind = KINDS.includes(f.kind as DriverCreateDocument['kind'])
      ? (f.kind as DriverCreateDocument['kind'])
      : 'POD_PHOTO';
    const doc = await d.api.createDocument(
      {
        kind,
        mime: MIMES.includes(f.mime as DriverCreateDocument['mime'])
          ? (f.mime as DriverCreateDocument['mime'])
          : 'image/jpeg',
        bytes: f.bytes,
        clientDocumentId: f.clientDocumentId,
        clientEventId: f.clientEventId,
        ...(meta.filename ? { filename: meta.filename } : {}),
        ...(meta.exif && kind !== 'POD_SIGNATURE' ? { exif: meta.exif } : {}),
      },
      d.owner,
    );
    // ready/purged = อัปโหลดเสร็จไปแล้ว · pending แต่ไม่มีลิงก์ = คำตอบผิดรูป → ลองใหม่ (ไม่นับว่าส่งแล้ว)
    if (!doc.id) throw new NetworkError(new Error('document id missing'));
    if (doc.status !== 'pending') return { documentId: doc.id };
    if (!doc.uploadUrl) throw new NetworkError(new Error('upload url missing'));
    let r: { status: number; body: string };
    try {
      r = await d.putFile(doc.uploadUrl, f.uri, f.mime);
    } catch (e) {
      throw new NetworkError(e);
    }
    if ((r.status >= 200 && r.status < 300) || r.status === 409) return { documentId: doc.id };
    if (r.status === 404 || r.status >= 500 || r.status === 408 || r.status === 429)
      throw new NetworkError(new Error(`upload ${r.status}`));
    let body: unknown = null;
    try {
      body = JSON.parse(r.body);
    } catch {
      body = null;
    }
    throw new ApiProblemError(toProblem(r.status, body));
  };
}
