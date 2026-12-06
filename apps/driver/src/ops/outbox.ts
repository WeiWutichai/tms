import { useEffect, useState } from 'react';
import type {
  DriverDvirItem,
  DriverExpenseItem,
  DriverIssueItem,
  DriverTripResponseItem,
} from '../api/types';
import type { OpsItemInput, OpsKind, OutboxItem, SyncEngine } from '../offline/sync';
import { useApp } from '../session/context';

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
