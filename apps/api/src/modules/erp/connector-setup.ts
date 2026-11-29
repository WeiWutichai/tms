import type { Connector } from '@prisma/client';
import type { ConnectorConfigField } from './erp-adapter';

/**
 * P1-ST5-T06 ขั้นตั้งค่า connector บัญชี (ใช้ร่วม FlowAccount / PEAK — ไม่ใช่ marketplace R-09; plan/13 §3)
 *
 *   Console เปิด add-on → ลูกค้าเห็นการ์ด → ใส่ credential → ทดสอบ (sandbox ก่อน production) → ตรวจผังรหัส (ไม่ครบไม่บล็อก finalize —
 *   docs/04 G3 Sync master) → ตั้ง syncFromDate → เปิดใช้
 *
 * ใช้กับ adapter ที่**ประกาศ `entitlement`** เท่านั้น (connector บัญชีจาก catalog — แบบเดียวกับ `ConnectorDefinition.entitlement`)
 * — adapter เดิม (Demo / KRS / AccountSystem) ไม่ประกาศ จึงคงพฤติกรรมเดิมทุกข้อ [DECISION — lead 30 พ.ย. 2569, ย้อนได้]
 * ไม่มีชื่อระบบใดในไฟล์นี้: ตัดสินจากรูปของ adapter (`entitlement` + ช่อง `environment` ที่มีตัวเลือก sandbox/production)
 */
export const ENV_FIELD = 'environment';
export const ENV_SANDBOX = 'sandbox';
export const ENV_PRODUCTION = 'production';

interface SetupShape {
  readonly configFields: readonly ConnectorConfigField[];
  readonly entitlement?: { readonly feature: string } | null;
}

/** adapter นี้ใช้ขั้นตั้งค่า connector บัญชี (syncFromDate ต้องตั้งก่อนเปิดใช้) */
export function usesSetupFlow(a: SetupShape | null | undefined): boolean {
  return !!a?.entitlement;
}

/** adapter มีช่อง `environment` แบบ sandbox / production (credential แยกชุด — เช่น OAuth2 ของ FlowAccount) */
export function hasEnvironments(a: SetupShape | null | undefined): boolean {
  const f = a?.configFields.find((x) => x.key === ENV_FIELD && !x.secret);
  return !!f?.options?.includes(ENV_SANDBOX) && !!f.options.includes(ENV_PRODUCTION);
}

/** ต้องทดสอบ sandbox ผ่านก่อนเปิดใช้ production */
export function sandboxFirst(a: SetupShape | null | undefined): boolean {
  return usesSetupFlow(a) && hasEnvironments(a);
}

/** environment ที่ connector ตั้งไว้ (null = ไม่มีช่องนี้/ไม่ได้ตั้ง) */
export function environmentOf(c: Pick<Connector, 'settings'>): string | null {
  const v = ((c.settings ?? {}) as Record<string, unknown>)[ENV_FIELD];
  return typeof v === 'string' ? v : null;
}

export type SetupBlocker =
  'credentials_missing' | 'sandbox_test_required' | 'sync_from_date_required';

/**
 * สิ่งที่ยังขวางการเปิดใช้ (ว่าง = เปิดใช้ได้ — ยังต้อง healthCheck ผ่านตอนเปิดตามเดิม INT-015)
 * ผังรหัสไม่ครบ **ไม่ขวาง** (คำสั่งส่งเอกสารพักไว้จนผังพร้อม — ST8-T06 · ไม่บล็อก finalize — docs/04 G3)
 */
export function setupBlockers(
  a: SetupShape,
  c: Pick<Connector, 'settings' | 'credentialKeys' | 'syncFromDate' | 'sandboxVerifiedAt'>,
): SetupBlocker[] {
  if (!usesSetupFlow(a)) return [];
  const out: SetupBlocker[] = [];
  const have = new Set(c.credentialKeys);
  if (a.configFields.some((f) => f.secret && f.required && !have.has(f.key)))
    out.push('credentials_missing');
  if (sandboxFirst(a) && environmentOf(c) === ENV_PRODUCTION && !c.sandboxVerifiedAt)
    out.push('sandbox_test_required');
  if (!c.syncFromDate) out.push('sync_from_date_required');
  return out;
}
