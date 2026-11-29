# ตารางตกลง System-of-Record (SoR) — connector PEAK

**สถานะ: ร่าง — รอนักบัญชี (X-07)** · ร่างโดย lead 29 พ.ย. 2569 (P1-ST0-T03) จาก `plan/templates/sor-agreement.md`

ที่มา: plan/13 §3 R-01 · plan/05 D-53, D-54, D-55, D-58, D-70, D-80 · docs/01 §8.1 (ความเสี่ยงเอกสารภาษีซ้ำ — `taxDocumentOwner`) · plan/13 R-13 · docs/04 G4 (PEAK) · research/thai-tax-docs-research.md §4.2 · โค้ด `apps/api/src/erp-adapters/peak/peak.definition.ts` (P1-ST5-T01b)

**FACT / ข้อเสนอ:** ทุกช่องที่มีที่มากำกับเป็น FACT จาก docs/plan/โค้ด · ช่อง "รอนักบัญชีตอบ (X-07)" **ยังไม่มีคำตอบ — ห้ามเติมเอง** (CLAUDE.md "ห้ามแต่งกฎภาษีเอง") · ช่อง "ยืนยันหลัง X-03" = ต้องได้สิทธิ์ API + ลองกับบริษัททดสอบ PEAK ก่อน (X-03) · ฉบับนี้เป็นร่างกลางต่อ adapter — ตอนขึ้นใช้กับลูกค้าแต่ละราย ให้คัดลอกเป็น 1 ชุดต่อ connector (ต่อนิติบุคคล) แล้วกรอก §0 และลงนาม §6

## 0. ข้อมูล connector

| รายการ | ค่า |
|---|---|
| บริษัท (tenant) | (กรอกต่อลูกค้า) |
| นิติบุคคล / สาขา (Invoice As) | (กรอกต่อลูกค้า) |
| ระบบบัญชี/ERP (adapter) | PEAK (`peak`) — `api.peakaccount.com/api/v1` (UAT `peakengineapidev.azurewebsites.net`), headers `Client-Token`, `User-Token`, `Time-Stamp`, `Time-Signature` (HMAC-SHA1 ของ Time-Stamp ด้วย connectId) (research §4.2, §4.2.1) · credential ที่ลูกค้ากรอก: `connectId` + `connectKey` (Client Token ขอเองอายุ 24 ชม.) + `User Token` (ได้จากการเชื่อมแอปพลิเคชันใน PEAK ด้วย Application Code) — ยืนยันโมเดลบัญชีหลัง X-03 |
| แพ็กเกจฝั่ง PEAK ที่ต้องมี | Pro Plus ขึ้นไป (research §4.2, docs/04 G4) |
| แพ็กเกจฝั่ง TMS | Growth + feature `conn` (definition `entitlement`) |
| รหัสบริษัทฝั่ง ERP | (กรอกต่อลูกค้า) |
| วันที่เริ่มซิงก์ (`syncFromDate`) | (กรอกต่อลูกค้า) |
| ผู้ตกลงฝั่งลูกค้า (ชื่อ/ตำแหน่ง) | |
| ผู้ตกลงฝั่ง Innovera | |
| วันที่ตกลง | |

## 1. หลักการที่ไม่เปลี่ยนตามการตกลง (FACT)

ใช้ §1 ของแม่แบบข้อ 1–6 (ข้อ 4: เฟสนี้ไม่มีใบลด/เพิ่มหนี้ใน TMS — ใช้ void/replace ของ ST7-T16 ตาม D-54/R-01) และเพิ่มสำหรับ PEAK:

7. **PEAK เป็นเจ้าของเอกสารภาษี** — `taxDocumentOwner = ERP` **ตายตัว** ใน definition (`fixedSystemOfRecord`) ตั้งเป็น TMS ไม่ได้ (R-01 ตามแบบ D-55) · TMS ไม่ออกเลขใบกำกับภาษี/ใบเสร็จ (D-54, D-56)
8. TMS ส่งเอกสารเป็น **ร่าง** เท่านั้น — การอนุมัติ/ออกเลขเอกสารฝั่ง PEAK ทำโดยผู้ใช้ใน PEAK ไม่อนุมัติแทนผู้ใช้ (R-01) · PEAK ไม่มี resource "TaxInvoice" แยก — e-Tax เป็น action ใต้ Invoices/Receipts/CreditNotes และ **TMS ไม่เรียก action นั้น** (research §4.2, R-13)
9. ยอด VAT/WHT ใน TMS เป็น **ประมาณการเพื่อแสดง** (D-54 ST5-T02, ST6-T08) — ยอดภาษีที่มีผลทางกฎหมายคือที่ออกใน PEAK

## 2. สิ่งที่ TMS ส่ง / ไม่ส่ง / ดึงกลับ (ตาม R-01)

### 2.1 ส่ง

| # | ข้อมูลใน TMS | ไปที่ PEAK | capability / งาน | สถานะ | ช่องที่ต้องตอบ |
|---|---|---|---|---|---|
| S1 | ผู้ติดต่อ: ลูกค้า + รถร่วม (จับคู่ด้วยเลขผู้เสียภาษี + รหัสสาขา) | Contacts (research §4.2) | P1-ST5-T07 | วางแผน — ยืนยันหลัง X-03 | — |
| S2 | ค่าบริการ ↔ สินค้า/บริการ | Products / Services (research §4.2) | P1-ST5-T07 ผ่านหน้า master code (ST7-T18) | วางแผน — ยืนยันหลัง X-03 | — |
| S3 | **ใบแจ้งหนี้ของ TMS** (ไม่ใช่ใบกำกับภาษี — TMS ไม่มี `tax_invoice_no`) เลข TMS ในช่องอ้างอิง · แต่ละบรรทัดมี `vat_type` + `wht_rate` ตาม canonical (docs/01 §7.2) | Invoices **สถานะร่าง** | `pushInvoice` · P1-ST5-T08 | ประกาศใน definition — adapter ยังไม่ทำ (`COMING_SOON`, ขวางโดย X-03, X-07) | ชนิดเอกสารปลายทาง = Q1 · การส่งยอด VAT = Q2 · WHT ลูกค้า = Q3 |
| S4 | **ใบสำคัญจ่ายรถร่วม** (หลังบันทึกจ่าย) + WHT ประมาณการที่ตรึงไว้ (ST6-T08) + เลข DO ต่อบรรทัด · เลขบัตรประชาชนรถร่วมบุคคลส่งเฉพาะเมื่อ adapter ประกาศ `personalDataNeeds` (D-80) | Expenses **สถานะร่าง** | `pushSettlement` · P1-ST5-T09 | ประกาศใน definition — adapter ยังไม่ทำ | หมวดค่าใช้จ่าย/WHT = Q4 · 50 ทวิ = Q5 · `personalDataNeeds` = Q6 |

### 2.2 ไม่ส่ง

| # | เรื่อง | เหตุผล (FACT) |
|---|---|---|
| N1 | ใบเสร็จ | TMS ไม่ออกใบเสร็จในเฟสนี้ (D-54, D-56) · definition ไม่มี capability นี้ |
| N2 | ใบลดหนี้ / ใบเพิ่มหนี้ | ไม่มีในเฟสนี้ (R-01) · definition **ไม่มี** `pushCreditNote` · ใบที่ยกเลิก/ออกใหม่ใช้ทาง void/replace เดิม (ST7-T16, ระหว่างรอ ACC-37/D-20) |
| N3 | ใบกำกับภาษี / เลขใบกำกับภาษี | โปรแกรมบัญชีเป็นเจ้าของ (§1 ข้อ 7) |
| N4 | 50 ทวิ | ออกในโปรแกรมบัญชี (แบบ D-58) |
| N5 | e-Tax (action ใต้ Invoices/Receipts/CreditNotes ของ PEAK) | เฟส 2 (R-13) — TMS ไม่เรียก (P1-ST5-T08) |
| N6 | ข้อมูลจาก tenant sandbox (`mode='test'`) | sink `erp` ข้ามคำสั่งของ sandbox + connector สร้างใน sandbox ไม่ได้ (D-61) |
| N7 | ชื่อคนขับ / เลขบัตรประชาชนรถร่วมบุคคล | ส่งเฉพาะเมื่อ adapter ประกาศ `personalDataNeeds` (D-80, docs/01 §7) — definition ตอนนี้ไม่ประกาศ |

### 2.3 ดึงกลับ

| # | ข้อมูล | เก็บที่ TMS | capability / งาน | หมายเหตุ |
|---|---|---|---|---|
| R1 | เลขเอกสารฝั่ง PEAK + สถานะ (ร่าง/อนุมัติ) | `external_mapping` | `fetchDocument` · P1-ST5-T08/T09 | reconcile 4 รอบเดิม (AFTER_PUSH/NIGHTLY/PRE_CLOSE/MANUAL) · ยอดไม่ตรง → MISMATCH (ST8-T12) |
| R2 | สถานะรับชำระ | `payment` (source CONNECTOR) เมื่อเปิด capability | `fetchPaymentStatus` · P1-ST5-T09 — ผ่าน webhook ของ PEAK (inbound webhook ledger เดิม ST7: token ต่อ connector, ตรวจลายเซ็นก่อน, event ซ้ำไม่สร้าง payment ซ้ำ) | D-70 สร้างรายการรับชำระเองได้เมื่อเปิด capability · **ข้อย่อย WHT ที่ลูกค้าหัก = Q7** |

## 3. ตารางตกลง (ตั้งค่าใน TMS ตามนี้)

| # | เรื่อง | ค่าใน TMS | ตัวเลือก | ค่าของ PEAK ใน TMS | ตกลง | หมายเหตุ / ผลใน TMS |
|---|---|---|---|---|---|---|
| 1 | ใครเป็นเจ้าของเอกสารภาษี | `taxDocumentOwner` | — | **`ERP` ตายตัว** (definition `fixedSystemOfRecord`) | ERP (รับทราบ ☐) | TMS ออกเฉพาะใบแจ้งหนี้/ใบวางบิล ไม่ออกเลขใบกำกับภาษี (docs/01 §8.1) · ฝ่ายบัญชีลูกค้าออกใบกำกับภาษีใน PEAK |
| 2 | ใครเป็นเจ้าของข้อมูลลูกค้า (หลัก) | `customerOwner` | `TMS` / `ERP` | ไม่มีค่าเริ่มต้น — ต้องเลือก (D-53) | ☐ TMS ☐ ERP | TMS upsert ผู้ติดต่อไป PEAK (S1) · การบังคับใช้กับหน้าลูกค้าใน TMS ยัง [OPEN] (spec/12 §3 แถว ST7-T17) |
| 3a | แก้ราคา | `fieldSync.PRICE` | `AUTO_SYNC` / `REGENERATE` | `AUTO_SYNC` | ☐ auto ☐ regenerate | แก้ Invoices ร่างที่ส่งไปแล้วได้หรือไม่ — ยืนยันหลัง X-03 |
| 3b | แก้วันที่ | `fieldSync.DATES` | `AUTO_SYNC` / `REGENERATE` | `AUTO_SYNC` | ☐ auto ☐ regenerate | ยืนยันหลัง X-03 |
| 3c | แก้ค่าใช้จ่ายเพิ่มเติม | `fieldSync.ACCESSORIAL` | `AUTO_SYNC` / `REGENERATE` | `AUTO_SYNC` | ☐ auto ☐ regenerate | ยืนยันหลัง X-03 |
| 3d | เปลี่ยนลูกค้า | `fieldSync.CUSTOMER` | `REGENERATE` เท่านั้น | `REGENERATE` | REGENERATE | docs/04 G3 |
| 4 | แก้ (แล้วส่งไป ERP) ได้จนรับชำระ | — | — | ใช้เสมอ (docs/04 G3) | รับทราบ ☐ | หลังรับชำระทำในโปรแกรมบัญชีด้วยมือตามข้อ 5 |
| 5 | แก้หลังรับชำระ / หลังงวดบัญชีปิด / หลังผู้ใช้อนุมัติร่างใน PEAK แล้ว | — | ข้อความ | — | | ระบุผู้รับผิดชอบและขั้นตอน (กรอกกับลูกค้า) · วิธีทางบัญชี = Q8 |
| 6 | ใบลดหนี้/เพิ่มหนี้ หรือ replace ทั้งใบ | `pushCreditNote` / `replaceDocument` | — | **ไม่ประกาศทั้งคู่** ใน definition ตอนนี้ | | ไม่มีทั้งคู่ → บัญชีปรับมือ (docs/01 §6.1) · PEAK มี resource CreditNotes (research §4.2) แต่ TMS ไม่ส่งใบลดหนี้ในเฟสนี้ (R-01) · P1-ST5-T08 วางใช้ void/replace ของ ST7-T16 — ประกาศ capability เมื่อทำ adapter (ยืนยันหลัง X-03) |
| 7 | ERP ออกเลขของตัวเอง (ส่งเลขกลับมาเก็บคู่) | ธง `ownsDocumentNumber` | — | ยังไม่ประกาศ (adapter ยังไม่ทำ) | | R-01: ดึงเลขเอกสารกลับเก็บใน `external_mapping` (R1) · TMS ยังออกเลขใบแจ้งหนี้ของตัวเองเสมอ (D-27/D-55) |
| 8 | การรับชำระบันทึกที่ไหน | `fetchPaymentStatus` | — | ประกาศใน definition (D-70) | ☐ ดึงจาก PEAK (webhook) ☐ บันทึกใน TMS ด้วยมือ | ไม่เปิด capability → บันทึกรับชำระใน TMS ด้วยมือ |

## 4. คำถามถึงนักบัญชี (X-07 — ผ่าน `plan/06`) — **รอนักบัญชีตอบ (X-07)**

| # | คำถาม | ข้อเท็จจริงประกอบ (ไม่ใช่คำตอบ) | คำตอบ |
|---|---|---|---|
| Q1 | ใบแจ้งหนี้ของ TMS ควรสร้างเป็นเอกสารชนิดใดใน PEAK (เช่น Invoices ร่าง หรือ BillingNotes) | R-01 · research §4.2: resource Invoices, Receipts, CreditNotes, BillingNotes; ไม่มี TaxInvoice แยก; import ใบแจ้งหนี้ด้วย .xlsx template | รอนักบัญชีตอบ (X-07) |
| Q2 | TMS ควรส่งยอด VAT ที่คำนวณแล้ว หรือส่งเฉพาะ `vat_type` ต่อบรรทัดให้ PEAK คำนวณเอง · ถ้าต่างกันระดับสตางค์ ยึดฝั่งใด | R-01 ข้อเสนอ: ให้ปลายทางคำนวณแล้ว reconcile · TMS คำนวณแบบประมาณการ (D-54) | รอนักบัญชีตอบ (X-07) |
| Q3 | บรรทัดที่ลูกค้าหัก ณ ที่จ่าย (`wht_rate`) ต้องระบุใน Invoices ของ PEAK อย่างไร | canonical มี `wht_rate` ต่อบรรทัด (docs/01 §7.2) | รอนักบัญชีตอบ (X-07) |
| Q4 | ค่าใช้จ่ายรถร่วม: หมวด/ผังบัญชี และการบันทึก WHT ประมาณการใน Expenses ร่าง | ERP เป็นเจ้าของผังบัญชี (docs/04 K17) · WHT ประมาณการ ST6-T08 | รอนักบัญชีตอบ (X-07) |
| Q5 | 50 ทวิ ของรถร่วมออกจาก Expenses ที่ TMS ส่งได้ตรงหรือต้องทำเพิ่มใน PEAK | D-58 (50 ทวิ ออกในโปรแกรมบัญชี) · research §4.2: PEAK ทำ text file ภ.ง.ด.3/53 สำหรับ RD Prep ได้ | รอนักบัญชีตอบ (X-07) |
| Q6 | PEAK ต้องใช้เลขบัตรประชาชนของรถร่วมบุคคลธรรมดาเพื่อออก 50 ทวิ/ภ.ง.ด.3 หรือไม่ (ถ้าใช่ adapter ต้องประกาศ `personalDataNeeds` — D-80) | D-80 | รอนักบัญชีตอบ (X-07) |
| Q7 | สถานะ paid ที่ดึงกลับ: ยอดรับสุทธิหลัง WHT บันทึกอย่างไรใน TMS | D-70 ข้อย่อย WHT ยังเปิด | รอนักบัญชีตอบ (X-07) |
| Q8 | ใบที่ผู้ใช้อนุมัติใน PEAK แล้ว แต่ TMS ยกเลิก/ออกใหม่ — ฝั่ง PEAK ต้องทำเอกสารอะไร | ST7-T16 void/replace · ACC-37/D-20 ยังรอ | รอนักบัญชีตอบ (X-07) |

## 5. รายการตรวจก่อนเปิดใช้

- [ ] คำถาม Q1–Q8 มีคำตอบจากนักบัญชี และ adapter (P1-ST5-T08/T09) ทำตามคำตอบ
- [ ] ค่าข้อ 2–3 ใน TMS ตรงกับตาราง §3 (ดู `GET /v1/connectors/{id}` ช่อง `systemOfRecord`)
- [ ] ฝ่ายบัญชีลูกค้ารู้ว่าใบกำกับภาษีออกจาก PEAK และ TMS ไม่แสดงเลขใบกำกับภาษี
- [ ] mapping รหัสสินค้า/บริการครบ (ST7-T18) · `syncFromDate` ตั้งแล้ว
- [ ] ทดลองกับบริษัททดสอบ PEAK แล้ว (X-03) — ร่างเท่านั้น ไม่อนุมัติแทนผู้ใช้ · conformance (P1-ST5-T10) เขียว · webhook ลายเซ็นผิดถูกปฏิเสธ

## 6. ลงนาม

| ฝ่าย | ชื่อ | ตำแหน่ง | ลายมือชื่อ | วันที่ |
|---|---|---|---|---|
| นักบัญชี (ตอบ §4) | | | | |
| ลูกค้า | | | | |
| ผู้ดูแล PEAK ของลูกค้า | | | | |
| Innovera | | | | |
