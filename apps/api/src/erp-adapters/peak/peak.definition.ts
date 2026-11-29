import type { ConnectorDefinition } from '../../modules/erp/connector-definition';

/**
 * PEAK (P1-ST5-T01b) — ประกาศใน catalog ล่วงหน้า **ยังเชื่อมต่อไม่ได้** (adapter = P1-ST5-T07–T10 รอ X-03 ระบบทดสอบ UAT)
 *
 * - P1-ST5-T07 (29 พ.ย. 2569): `PeakAdapter` ใช้ credential schema นี้ตรง ๆ (`peak.adapter.ts`) แต่ยังไม่ลงทะเบียน —
 *   definition นี้คงไว้ให้ catalog เป็น COMING_SOON จนกว่าทดสอบ UAT จริงผ่าน (X-03)
 * - credential schema ตามเอกสารสาธารณะของ PEAK (`peak-api.ts` [CT-GUIDE] / [CT] / [UT-GUIDE] / [GO-LIVE]):
 *   `Client-Token` **ไม่ใช่ค่าที่ลูกค้ากรอก** — ได้จาก `POST /ClientToken` ด้วย `connectId` + `connectKey` (รหัสผ่านที่ PEAK ส่งให้) และ
 *   หมดอายุใน 24 ชม. · `User-Token` ระบุกิจการ (ได้จากการเชื่อมแอปพลิเคชันในโปรแกรม PEAK) · UAT / production ใช้ credential แยกกัน
 *   → ช่อง `environment` (ไม่ลับ: `uat` | `production`) + `connectId`, `connectKey`, `userToken` (ลับ)
 *   [DECISION — lead 29 พ.ย. 2569, ย้อนได้] แทน schema เดิมของ T01b (`clientToken`, `userToken`, `connectId`) — ยังไม่มี connector ใดใช้
 *   (COMING_SOON) จึงแก้ได้โดยไม่ต้องย้ายข้อมูล · ทุกค่าเก็บต่อ tenant (แบบ "API Own Use") — ถ้า X-03 ให้ Innovera เป็น Client User
 *   คนเดียวที่ถือ connectId/connectKey แล้วลูกค้าให้แค่ User Token = [OPEN — X-03] ย้าย connectId/connectKey ไประดับแพลตฟอร์ม
 * - capabilities ตาม R-01 / D-55: ใบแจ้งหนี้ → Invoices **ร่าง** (`pushInvoice` — e-Tax เป็น action ใน PEAK ไม่เรียกจาก TMS, R-13) ·
 *   ใบสำคัญจ่าย → Expenses **ร่าง** (`pushSettlement`) · ดึงเลข/สถานะกลับ (`fetchDocument`) · สถานะรับชำระ (`fetchPaymentStatus`)
 * - `taxDocumentOwner = ERP` ตายตัว (R-01) · gating `conn` + `conn_acct` (add-on — P1-ST5-T06 migration 0216) + แพ็กเกจ Growth (docs/02 §3.1)
 * - ชนิดเอกสารปลายทาง / การส่งยอด VAT = [OPEN — นักบัญชี X-07] **ไม่เดา**
 */
export const PEAK_DEFINITION: ConnectorDefinition = Object.freeze({
  key: 'peak',
  displayName: 'PEAK',
  configFields: Object.freeze([
    {
      key: 'environment',
      secret: false,
      required: true,
      kind: 'string',
      maxLength: 20,
      options: ['uat', 'production'],
    },
    { key: 'connectId', secret: true, required: true, kind: 'string', maxLength: 300 },
    { key: 'connectKey', secret: true, required: true, kind: 'string', maxLength: 300 },
    { key: 'userToken', secret: true, required: true, kind: 'string', maxLength: 300 },
  ] as const),
  capabilities: Object.freeze([
    'pushInvoice',
    'pushSettlement',
    'fetchDocument',
    'fetchPaymentStatus',
  ] as const),
  fixedSystemOfRecord: Object.freeze({ taxDocumentOwner: 'ERP' as const }),
  entitlement: Object.freeze({ feature: 'conn_acct' as const, minTier: 'growth' as const }),
  availability: 'COMING_SOON' as const,
  blockedBy: Object.freeze(['X-03', 'X-07']),
});
