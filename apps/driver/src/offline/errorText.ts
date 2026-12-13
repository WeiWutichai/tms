import type { MessageKey } from '../i18n';
import { th } from '../i18n/th';
import type { SyncError } from './sync';

/**
 * ข้อความของรายการที่ส่งไม่ได้ (M17 / แถวในแท็บเบิกเงิน — UAT 13 ธ.ค. 2569 "ส่งไม่ได้และไม่บอกเหตุผล"):
 * server บอกช่อง + รหัสต่อรายการ (`error.errors[]`) → มีข้อความเจาะจง `itemErr.<code>` = ใช้ข้อความนั้น
 * ไม่มี = ข้อความกลางของ problem (`messageKey`) เหมือนเดิม
 */
export function syncErrorKey(e: SyncError | null | undefined): MessageKey {
  for (const x of e?.errors ?? []) {
    const k = `itemErr.${x.code}`;
    if (k in th) return k as MessageKey;
  }
  return e?.messageKey ?? 'apiErr.generic';
}
