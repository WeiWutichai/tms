import { useEffect, useState } from 'react';
import type {
  DriverDvirItem,
  DriverExpenseItem,
  DriverIssueItem,
  DriverTripResponseItem,
} from '../api/types';
import type { NewFile, OpsItemInput, OpsKind, OutboxItem, SyncEngine } from '../offline/sync';
import { useApp } from '../session/context';
import type { CapturedPhoto, PhotoKind } from './photo';

/**
 * รายการปฏิบัติการของคนขับใน outbox (lane mops: แจ้งปัญหา / ค่าใช้จ่าย / ตรวจรถ / รับงาน)
 * บันทึกลงเครื่องก่อนเสมอ (ทำงานออฟไลน์ — docs/04 E2.2) · รูปเข้าคิวไฟล์ อ้างใน body ด้วย clientDocumentId
 */
export const OPS_KINDS: readonly OpsKind[] = [
  'issue',
  'expense',
  'dvirReport',
  'dvirOverride',
  'tripResponse',
];

/** รายการชนิดใหม่ทั้งหมดในเครื่อง (รวมที่ส่งแล้ว) — อ่านใหม่เมื่อ outbox เปลี่ยน */
export function useOpsItems(): { items: OutboxItem[]; engine: SyncEngine | null } {
  const { app } = useApp();
  const engine = app.engine();
  const [items, setItems] = useState<OutboxItem[]>([]);
  useEffect(() => {
    if (!engine) return;
    let live = true;
    const load = () =>
      void engine
        .items({ includeSynced: true, limit: 1000 })
        .then((all) => {
          if (live) setItems(all.filter((x) => (OPS_KINDS as string[]).includes(x.kind)));
        })
        .catch((e: unknown) => app.onError(e));
    load();
    const off = engine.onChange(load);
    return () => {
      live = false;
      off();
    };
  }, [engine, app]);
  return { items, engine };
}

/** ไฟล์ของรูปที่ถ่าย (clientDocumentId สร้างก่อนเพื่ออ้างใน body ได้ทันที) */
export function photoFile(p: CapturedPhoto, kind: PhotoKind, id: string): NewFile {
  return {
    clientDocumentId: id,
    kind,
    uri: p.uri,
    mime: p.mime,
    bytes: p.bytes,
    meta: { takenAt: new Date(p.takenAt).toISOString() },
  };
}

/** บันทึกลง outbox แล้วคืนว่าออนไลน์ไหม (toast "บันทึกแล้ว จะส่งเมื่อมีสัญญาณ") · ไม่มีคิว = throw */
export async function recordOps<K extends OpsKind>(
  engine: SyncEngine | null,
  input: OpsItemInput<K>,
): Promise<{ clientEventId: string; online: boolean }> {
  if (!engine) throw new Error('no outbox for this session');
  const clientEventId = await engine.recordItem(input);
  const st = await engine.status();
  return { clientEventId, online: st.online };
}

/** ใช้กับรายการที่ยังมีผล (ไม่นับที่ server ปฏิเสธ / ส่งไม่ได้ถาวร) */
export const live = (x: OutboxItem) => x.state !== 'failed' && x.resultStatus !== 'rejected';

export function issuesOf(items: readonly OutboxItem[]) {
  return items.filter((x) => x.kind === 'issue') as (OutboxItem & { body: DriverIssueItem })[];
}
export function expensesOf(items: readonly OutboxItem[]) {
  return items.filter((x) => x.kind === 'expense') as (OutboxItem & {
    body: DriverExpenseItem;
  })[];
}
export function dvirsOf(items: readonly OutboxItem[]) {
  return items.filter((x) => x.kind === 'dvirReport') as (OutboxItem & { body: DriverDvirItem })[];
}
export function responsesOf(items: readonly OutboxItem[]) {
  return items.filter((x) => x.kind === 'tripResponse' && live(x)) as (OutboxItem & {
    body: DriverTripResponseItem;
  })[];
}

/** วันที่ตามเวลาไทย (YYYY-MM-DD) ของเวลา ISO — เทียบกับ `today` ของ /today */
export function bangkokDay(iso: string): string {
  const d = new Date(Date.parse(iso) + 7 * 3600_000);
  return d.toISOString().slice(0, 10);
}

/** UUIDv4 สำหรับ clientDocumentId (server รับเฉพาะ UUID) — ใช้ของ controller (expo-crypto) ถ้ามี */
export function newUuid(newId?: () => string): string {
  if (newId) return newId();
  const h = [...Array(32)].map(() => Math.floor(Math.random() * 16).toString(16));
  h[12] = '4';
  h[16] = ((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16);
  const x = h.join('');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}
