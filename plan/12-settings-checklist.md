# ST9-T12 Checklist ค่าตั้งองค์กร (K5) + ภาษา + PDF

ที่มา: docs/04 I "ตั้งค่าองค์กร" (P0), K5 "ทุก setting ตั้งได้จาก UI", K10, spec/01 §13 · ตรวจเมื่อ 19 พ.ย. 2569 (branch `st9/t12-completeness`)
ตรวจอัตโนมัติ: `apps/api/test/settings-checklist.test.ts` — key ใหม่ใน `apps/api/src/modules/settings/registry.ts` ที่ไม่อยู่ในตาราง §1 = test แดง; สถานะ `UI` ต้องมีโค้ดใน `apps/web/src` ที่ใช้ key นั้น

**FACT / ข้อเสนอ:** ตาราง §1–§2 เป็น FACT จากโค้ด ณ วันที่ตรวจ · คอลัมน์ "ต่อไป" เป็นข้อเสนอ

สถานะ: `UI` = ตั้งได้จากหน้าจอ · `API-only` = ตั้งได้ผ่าน `PATCH /v1/settings` เท่านั้น เพราะ**ต้นแบบไม่มีช่อง** (ห้ามออกแบบเอง — CLAUDE.md; รอ Claude Design ตาม spec/12 §3) · `ไม่มี` = ยังไม่มีทั้ง API และ UI

## 1. ค่าใน registry `tenant_setting` (`GET/PATCH /v1/settings`)

| # | ค่าตั้ง (docs/04 I) | key | หน้าจอ (ตั้งค่า → …) | สถานะ | หมายเหตุ / spec/12 §3 |
|---|---|---|---|---|---|
| 1 | ชื่อองค์กร | `org.name` | องค์กร → ชื่อองค์กร | UI | เก็บที่ `tenant.name` |
| 2 | timezone | `org.timezone` | องค์กร → Timezone | UI | ค่าเดียว Asia/Bangkok (ค่าเริ่มต้นไทย) |
| 3 | พ.ศ./ค.ศ. | `org.yearStyle` | องค์กร → รูปแบบปีในเอกสาร | UI | ค่าเริ่ม พ.ศ. (D-30) |
| 4 | VAT default | `tax.vatDefault` | ภาษี → VAT ค่าเริ่มต้น | UI | กฎภาษีไม่เปลี่ยน — ตรวจแค่ว่าตั้งได้ |
| 5 | โหมด tax point | `tax.invoiceModePolicy` | ภาษี → โหมดออกใบกำกับภาษี | UI | |
| 6 | WHT default (1%) | `tax.wht1Enabled` | ภาษี → หัก ณ ที่จ่าย 1% | UI | |
| 7 | WHT default (3%) | `tax.wht3Enabled` | ภาษี → หัก ณ ที่จ่าย 3% | UI | |
| 8 | แยก/รวมเอกสาร VAT | `tax.separateVatDocs` | ภาษี → แยก/รวมเอกสาร VAT | UI | [DECISION — PO 24 พ.ย. 2569 ประกอบจากโครงสร้างต้นแบบ] ทำ UI แล้ว (D-83, PR #206/#205) · เดิม: แถว "ตั้งค่า: รอบวางบิลเริ่มต้น, free time ค่ารอ, แยก/รวมเอกสาร VAT" [OPEN] |
| 9 | รอบวางบิล (ค่าเริ่มต้นลูกค้าใหม่) | `billing.cycleDefault` | ภาษี → ค่าเริ่มต้นการวางบิล | UI | [DECISION — PO 24 พ.ย. 2569 ประกอบจากโครงสร้างต้นแบบ] ทำ UI แล้ว (D-83, PR #206/#205) · เดิม: แถวเดียวกับ #8 |
| 10 | free time ค่ารอ (ค่าเริ่มต้น) | `billing.freeTimeMinutes` | ภาษี → ค่าเริ่มต้นการวางบิล | UI | [DECISION — PO 24 พ.ย. 2569 ประกอบจากโครงสร้างต้นแบบ] ทำ UI แล้ว (D-83, PR #206/#205) · เดิม: แถวเดียวกับ #8 |
| 11 | ออกบิลในนาม (ค่าเริ่มต้น) | `routing.invoiceAsCompanyId` | ภาษี → ค่าเริ่มต้นการวางบิล | UI | [DECISION — PO 24 พ.ย. 2569 ประกอบจากโครงสร้างต้นแบบ] ทำ UI แล้ว (D-83, PR #206/#205) · เดิม: แถว "ออกบิลในนาม / จ้างในนาม" [OPEN]; tenant นิติบุคคลเดียวไม่ต้องตั้ง |
| 12 | จ้างในนาม (ค่าเริ่มต้น) | `routing.tenderAsCompanyId` | ภาษี → ค่าเริ่มต้นการวางบิล | UI | [DECISION — PO 24 พ.ย. 2569 ประกอบจากโครงสร้างต้นแบบ] ทำ UI แล้ว (D-83, PR #206/#205) · เดิม: แถวเดียวกับ #11 |
| 13 | รถร่วมไม่ตอบภายใน N ชม. | `dispatch.subconResponseHours` | การจ่ายงานและติดตาม | UI | [DECISION — PO 24 พ.ย. 2569 ประกอบจากโครงสร้างต้นแบบ] ทำ UI แล้ว (D-83, PR #206/#205) · เดิม: แถว "หมดเวลาข้อเสนองาน" (ST3-T24) |
| 14 | นัดส่งใหม่อัตโนมัติสูงสุด | `dispatch.maxAutoReschedules` | การจ่ายงานและติดตาม | UI | [DECISION — PO 24 พ.ย. 2569 ประกอบจากโครงสร้างต้นแบบ] ทำ UI แล้ว (D-83, PR #206/#205) · เดิม: แถว "นัดส่งใหม่อัตโนมัติ" (ST4-T12) |
| 15 | POD checklist default | `pod.checklist` | POD checklist (หัวข้อเพิ่ม — [DECISION] ST4-T05) | UI | ลูกค้า override ที่ drawer ลูกค้า |
| 16 | เบอร์บริษัทบนหน้าติดตาม | `tracking.contactPhone` | การจ่ายงานและติดตาม | UI | [DECISION — PO 24 พ.ย. 2569 ประกอบจากโครงสร้างต้นแบบ] ทำ UI แล้ว (D-83, PR #206/#205) · เดิม: แถว ST9-T12 ใหม่ |
| 17 | แสดง POD บนหน้าติดตาม | `tracking.showPod` | การจ่ายงานและติดตาม | UI | [DECISION — PO 24 พ.ย. 2569 ประกอบจากโครงสร้างต้นแบบ] ทำ UI แล้ว (D-83, PR #206/#205) · เดิม: แถว ST9-T12 ใหม่ |
| 18 | อายุลิงก์ติดตาม (วัน) | `tracking.linkDays` | การจ่ายงานและติดตาม | UI | [DECISION — PO 24 พ.ย. 2569 ประกอบจากโครงสร้างต้นแบบ] ทำ UI แล้ว (D-83, PR #206/#205) · เดิม: แถว ST9-T12 ใหม่ |
| 19 | บังคับ 2FA ทุกคน | `security.require2faAll` | ความปลอดภัย → บังคับ 2FA สำหรับผู้ใช้ทุกคน | UI | ลดความปลอดภัย = step-up |
| 20 | ออกจากระบบอัตโนมัติ | `security.autoLogout` | ความปลอดภัย → ออกจากระบบอัตโนมัติ… | UI | |
| 21 | Session timeout | `security.idleTimeoutMinutes` | ความปลอดภัย → Session timeout | UI | 30 นาที / 1 ชม. / 8 ชม. |
| 22 | ระยะเก็บ audit log (ปี) | `retention.auditLogYears` | — | API-only | ST9-T14 — ต้นแบบไม่มีช่อง; ลดค่า = step-up · ขั้นต่ำ 5 ปี |
| 23 | ระยะเก็บ integration log (เดือน) | `retention.integrationLogMonths` | — | API-only | ST9-T14 — ต้นแบบไม่มีช่อง; ลดค่า = step-up · ขั้นต่ำ 24 เดือน · job ยังไม่ลบ (archive = [OPEN — PO] ST7-T22) |
| 24 | ระยะเก็บประวัติ login (เดือน) | `retention.loginLogMonths` | — | API-only | ST9-T14 — ต้นแบบไม่มีช่อง; ลดค่า = step-up · ขั้นต่ำ 12 เดือน |
| 25 | ระยะเก็บไฟล์ POD (ปี) | `retention.podFileYears` | — | API-only | ST9-T14 — ต้นแบบไม่มีช่อง; ลดค่า = step-up · ขั้นต่ำ 2 ปี · job ยังไม่ลบ ([OPEN — PO/นักบัญชี] ม.87/3) |
| 26 | ระยะเก็บ GPS log (วัน) | `retention.gpsLogDays` | — | API-only | ST9-T14 — ต้นแบบไม่มีช่อง; ลดค่า = step-up · ขั้นต่ำ 90 วัน |
| 27 | ระยะเก็บเอกสารที่ออกเลขแล้ว + PDF ณ วันออก (ปี) | `retention.financeDocumentYears` | — | API-only | ST9-T15 — ต้นแบบไม่มีช่อง; ขั้นต่ำ 5 ปี ค่าเริ่ม 7 ปี (docs/04 J); ลดค่า = step-up · ไม่มี job ลบเอกสารกลุ่มนี้ (ฐานข้อมูลปฏิเสธ DELETE) |
| 27 | วงเงิน step-up อนุมัติใบสำคัญจ่ายรถร่วม (บาท) | `settlement.approvalStepUpAmount` | — | API-only | ST6-T07 — ต้นแบบไม่มีช่อง; ค่าเริ่ม 100,000 · null = ไม่บังคับ · เพิ่มค่า/ปิด = step-up |
| 28 | ต้องให้รถร่วมตรวจใบสำคัญจ่ายก่อนอนุมัติ | `settlement.carrierReviewRequired` | — | API-only | ST6-T05 — ต้นแบบไม่มีช่อง; ค่าเริ่ม ปิด · เปิด = ร่างอนุมัติตรงไม่ได้ (409 `settlement_review_required`) · ปิดจากที่เปิด = step-up |
| 29 | ขั้นต่ำหัก ณ ที่จ่าย (บาท, ประมาณการ) | `tax.whtMinimumAmount` | — | API-only | ST5-T02 · ค่าเริ่ม 0 = หักทุกยอด (ตรงกับ AccountSystem, D-54) · ฐานนับขั้นต่ำ 1,000 รอนักบัญชี [OPEN #62] · ต้นแบบไม่มีช่อง |
| 30 | ให้ผู้ทำร่างออกเอกสารใบแจ้งหนี้เองได้ | `billing.allowSelfFinalize` | — | API-only | ST5-T09 — ต้นแบบไม่มีช่อง; ค่าเริ่ม ปิด (แบ่งหน้าที่ตาม docs/04 A3) · เปลี่ยนได้เฉพาะ owner (OWNER_ONLY_SETTINGS) + step-up + audit |
| 31 | ส่วนต่างที่บัญชีตัดยอดเองได้ต่อการรับชำระ (บาท) | `payments.maxDifferenceAmount` | — | API-only | ST5-T13 review M1 (spec/05 BIL-059) — ต้นแบบไม่มีช่อง; ค่าเริ่ม 10 · เกินต้องมี `payments:reverse` (ผู้จัดการ) · เพิ่มค่า = step-up |
| 32 | ให้ผู้อนุมัติใบสำคัญจ่ายบันทึกจ่ายใบนั้นเองได้ (ปิดกฎแบ่งหน้าที่) | `settlement.allowApproverMarkPaid` | — | API-only | D-60 (ST6-T09) — ต้นแบบไม่มีช่อง; ค่าเริ่ม ปิด (ผู้อนุมัติจ่ายเอง = 403 `settlement_self_payment`) · **แก้ได้เฉพาะ owner** · เปิด = step-up · audit `tenant_setting.updated` + `sodWaived` ใน `settlement.paid` |
| 33 | DO ส่งแล้วยังไม่วางบิลเกินกี่วัน (รายงาน + แจ้งผู้วางบิล) | `billing.unbilledAlertDays` | — | API-only | ST9-T06 — ต้นแบบไม่มีช่อง; ค่าเริ่ม 7 วัน (1–365) · ใช้กับรายงาน รายงาน → "DO ยังไม่วางบิล" (`GET /v1/reports/unbilled-delivery-orders` — `minDays` ทับได้) และแจ้งผู้วางบิล 08:00 [DECISION spec/12 §3 แถว ST9-T06] |
| 34 | อายุใบ (วัน) ที่การแทนที่ใบในระบบบัญชีต้องมีผู้อนุมัติ (ระบบบัญชีที่บอกสถานะลงบัญชีไม่ได้ เช่น KRS) | `billing.erpReplaceApprovalDays` | — | API-only | ST8-T13 (docs/01 A.2/A.6 "กฎอายุ N วัน") — ต้นแบบไม่มีช่อง; ค่าเริ่ม 0 = ใบที่ออกก่อนวันนี้ต้องอนุมัติทุกใบ (docs ไม่ระบุ N — [OPEN — PO] spec/12 §3) · ใบที่กด "ลงบัญชีแล้ว" ต้องอนุมัติเสมอ · เพิ่มค่า = step-up |
| 35 | แจ้งเตือนเอกสารรถ/ใบขับขี่ใกล้หมดอายุ (ประเภทเอกสาร × 60/30/7 วัน × ช่องทาง) | `reminders.expiryAlerts` | แจ้งเตือนเอกสารรถ | UI | ST2-T18 · [DECISION — PO 24 พ.ย. 2569 ประกอบจากโครงสร้างต้นแบบ] ทำ UI แล้ว (D-83, PR #206/#205) — ไม่มีคอลัมน์ LINE (ยังไม่มีช่องทาง LINE ของพนักงาน) · ดู spec/12 §3 แถว ST2-T18 |
| 36 | โลโก้องค์กร (PDF ใบแจ้งหนี้/ใบวางบิล/ใบสำคัญจ่าย + หน้าติดตามของผู้รับ) | `org.logoDocumentId` | องค์กร → เปลี่ยนโลโก้ | UI | P1-ST6-T04 (docs/04 I "โลโก้" · D68-93) — PNG/SVG ≤ 2 MB ผ่าน `POST /v1/documents` kind `LOGO` (SVG ถูกล้าง) · ค่า = `doc_…` ที่ READY ของบริษัทนี้ (อื่น = 422) · ใบที่มีเลขตรึงโลโก้ ณ วันออกใน `print_options.logoDocumentId` [DECISION spec/12 §3 แถว P1-ST6-T04] |
| 37 | ทำงานออฟไลน์ได้ (docs `offline_enabled`, E1) | `driverApp.offlineEnabled` | แอปคนขับ | UI | P2D-ST2-T05 · [DECISION — lead 1 ธ.ค. 2569, ย้อนได้] ประกอบจากโครงสร้างหน้าตั้งค่าต้นแบบ v4 (DR-20, D-83) · แอปอ่านผ่าน `GET /v1/driver/today` `appSettings` |
| 38 | ออฟไลน์เกินกี่ชั่วโมงจึงเตือน (DR-22) | `driverApp.offlineMaxHours` | แอปคนขับ | UI | P2D-ST2-T05 · [DECISION — lead 1 ธ.ค. 2569, ย้อนได้] ประกอบจากโครงสร้างหน้าตั้งค่าต้นแบบ v4 (DR-20, D-83) · แอปอ่านผ่าน `GET /v1/driver/today` `appSettings` |
| 39 | เบอร์ฝ่ายจัดรถในแอป (docs `dispatcher_phone`) | `driverApp.dispatcherPhone` | แอปคนขับ | UI | P2D-ST2-T05 · [DECISION — lead 1 ธ.ค. 2569, ย้อนได้] ประกอบจากโครงสร้างหน้าตั้งค่าต้นแบบ v4 (DR-20, D-83) · แอปอ่านผ่าน `GET /v1/driver/today` `appSettings` |
| 40 | ซ่อนเบอร์ผู้ติดต่อสถานที่ในแอป (DRV-114) | `driverApp.hideContactPhone` | แอปคนขับ | UI | P2D-ST2-T05 · [DECISION — lead 1 ธ.ค. 2569, ย้อนได้] ประกอบจากโครงสร้างหน้าตั้งค่าต้นแบบ v4 (DR-20, D-83) · แอปอ่านผ่าน `GET /v1/driver/today` `appSettings` |
| 41 | จำเครื่องกี่วัน (docs `driver_device_trust_days`) | `driverApp.deviceTrustDays` | แอปคนขับ | UI | P2D-ST2-T05 · [DECISION — lead 1 ธ.ค. 2569, ย้อนได้] ประกอบจากโครงสร้างหน้าตั้งค่าต้นแบบ v4 (DR-20, D-83) · แอปอ่านผ่าน `GET /v1/driver/today` `appSettings` |
| 42 | คนขับรถร่วมเข้าแอปได้ (DR-19) | `driverApp.allowCarrierDrivers` | แอปคนขับ | UI | P2D-ST2-T05 · [DECISION — lead 1 ธ.ค. 2569, ย้อนได้] ประกอบจากโครงสร้างหน้าตั้งค่าต้นแบบ v4 (DR-20, D-83) · แอปอ่านผ่าน `GET /v1/driver/today` `appSettings` |
| 43 | ต้องกดรับงานก่อนเริ่มเที่ยว (DR-03) | `driverApp.requireAcceptance` | แอปคนขับ | UI | P2D-ST2-T05 · [DECISION — lead 1 ธ.ค. 2569, ย้อนได้] ประกอบจากโครงสร้างหน้าตั้งค่าต้นแบบ v4 (DR-20, D-83) · แอปอ่านผ่าน `GET /v1/driver/today` `appSettings` |
| 44 | รัศมี "ถึงจุด" เริ่มต้น (เมตร) | `driverApp.geofenceDefaultM` | แอปคนขับ | UI | P2D-ST2-T05 · [DECISION — lead 1 ธ.ค. 2569, ย้อนได้] ประกอบจากโครงสร้างหน้าตั้งค่าต้นแบบ v4 (DR-20, D-83) · แอปอ่านผ่าน `GET /v1/driver/today` `appSettings` |
| 45 | กด "ถึงจุด" นอกรัศมีได้พร้อมเหตุผล | `driverApp.allowArriveOutsideGeofence` | แอปคนขับ | UI | P2D-ST2-T05 · [DECISION — lead 1 ธ.ค. 2569, ย้อนได้] ประกอบจากโครงสร้างหน้าตั้งค่าต้นแบบ v4 (DR-20, D-83) · แอปอ่านผ่าน `GET /v1/driver/today` `appSettings` |
| 46 | ขอเบิกเงินเพิ่มจากแอป (DR-21) | `driverApp.allowAdvanceRequest` | แอปคนขับ | UI | P2D-ST2-T05 · [DECISION — lead 1 ธ.ค. 2569, ย้อนได้] ประกอบจากโครงสร้างหน้าตั้งค่าต้นแบบ v4 (DR-20, D-83) · แอปอ่านผ่าน `GET /v1/driver/today` `appSettings` |
| 47 | แนบรูปจากคลังภาพ (DRV-166) | `driverApp.allowGalleryPhotos` | แอปคนขับ | UI | P2D-ST2-T05 · [DECISION — lead 1 ธ.ค. 2569, ย้อนได้] ประกอบจากโครงสร้างหน้าตั้งค่าต้นแบบ v4 (DR-20, D-83) · แอปอ่านผ่าน `GET /v1/driver/today` `appSettings` |
| 48 | รุ่นแอปต่ำสุด | `driverApp.minAppVersion` | แอปคนขับ | UI | P2D-ST2-T05 · [DECISION — lead 1 ธ.ค. 2569, ย้อนได้] ประกอบจากโครงสร้างหน้าตั้งค่าต้นแบบ v4 (DR-20, D-83) · แอปอ่านผ่าน `GET /v1/driver/today` `appSettings` |
| 49 | ประกาศความเป็นส่วนตัว: ชื่อผู้ควบคุมข้อมูล (DRV-241) | `driverApp.privacyControllerName` | แอปคนขับ | UI | P2D-ST2-T05 · [DECISION — lead 1 ธ.ค. 2569, ย้อนได้] ประกอบจากโครงสร้างหน้าตั้งค่าต้นแบบ v4 (DR-20, D-83) · แอปอ่านผ่าน `GET /v1/driver/today` `appSettings` |
| 50 | ประกาศความเป็นส่วนตัว: ชื่อ DPO (DRV-241) | `driverApp.privacyDpoName` | แอปคนขับ | UI | P2D-ST2-T05 · [DECISION — lead 1 ธ.ค. 2569, ย้อนได้] ประกอบจากโครงสร้างหน้าตั้งค่าต้นแบบ v4 (DR-20, D-83) · แอปอ่านผ่าน `GET /v1/driver/today` `appSettings` |
| 51 | ประกาศความเป็นส่วนตัว: ช่องทางติดต่อ DPO (DRV-241) | `driverApp.privacyDpoContact` | แอปคนขับ | UI | P2D-ST2-T05 · [DECISION — lead 1 ธ.ค. 2569, ย้อนได้] ประกอบจากโครงสร้างหน้าตั้งค่าต้นแบบ v4 (DR-20, D-83) · แอปอ่านผ่าน `GET /v1/driver/today` `appSettings` |
| 52 | ประกาศความเป็นส่วนตัว: ระยะเวลาเก็บ (DRV-241) | `driverApp.privacyRetention` | แอปคนขับ | UI | P2D-ST2-T05 · [DECISION — lead 1 ธ.ค. 2569, ย้อนได้] ประกอบจากโครงสร้างหน้าตั้งค่าต้นแบบ v4 (DR-20, D-83) · แอปอ่านผ่าน `GET /v1/driver/today` `appSettings` |
| 53 | บังคับตรวจรถก่อนออก DVIR (docs `dvir_required`, E2 M7) | `dvir.required` | — | API-only | P2D-ST7-T01 · ต้นแบบยังไม่มีช่องในหน้าตั้งค่า — ตั้งผ่าน `PATCH /v1/settings` · แอปอ่านผ่าน `GET /v1/driver/dvir/template` |
| 54 | checklist ตรวจรถต่อประเภทรถ (docs `dvir_template`) | `dvir.template` | — | API-only | P2D-ST7-T01 · ต้นแบบยังไม่มีหน้าแก้ checklist — ตั้งผ่าน `PATCH /v1/settings` · ไม่ตั้ง = ชุดของระบบ 10 ข้อ |
| 55 | คะแนนการขับ: เพดานความเร็ว (FLT-240) | `drivingScore.speedLimitKmh` | คะแนนการขับขี่ → เกณฑ์เหตุการณ์ | UI | P2-FLEET-DSCORE · [DECISION — lead 5 ธ.ค. 2569, ย้อนได้] ต้นแบบไม่มีช่อง → ประกอบหัวข้อ "คะแนนการขับขี่" ในหน้าตั้งค่าจากโครงหัวข้อ "การจ่ายงานและติดตาม" (follow-up 5 ธ.ค. 2569 · spec/12 §3 แถว P2-FLEET-DSCORE) · มีผลรอบคำนวณถัดไป (02:00) ของเดือนที่ยังไม่ปิด |
| 56 | คะแนนการขับ: ขับเร็วเกินต่อเนื่องอย่างน้อย (วินาที) | `drivingScore.speedingMinSeconds` | คะแนนการขับขี่ → เกณฑ์เหตุการณ์ | UI | P2-FLEET-DSCORE · [DECISION — lead 5 ธ.ค. 2569, ย้อนได้] ต้นแบบไม่มีช่อง → ประกอบหัวข้อ "คะแนนการขับขี่" ในหน้าตั้งค่าจากโครงหัวข้อ "การจ่ายงานและติดตาม" (follow-up 5 ธ.ค. 2569 · spec/12 §3 แถว P2-FLEET-DSCORE) · มีผลรอบคำนวณถัดไป (02:00) ของเดือนที่ยังไม่ปิด |
| 57 | คะแนนการขับ: ขับต่อเนื่องได้ไม่เกิน (นาที) | `drivingScore.continuousMaxMinutes` | คะแนนการขับขี่ → เกณฑ์เหตุการณ์ | UI | P2-FLEET-DSCORE · [DECISION — lead 5 ธ.ค. 2569, ย้อนได้] ต้นแบบไม่มีช่อง → ประกอบหัวข้อ "คะแนนการขับขี่" ในหน้าตั้งค่าจากโครงหัวข้อ "การจ่ายงานและติดตาม" (follow-up 5 ธ.ค. 2569 · spec/12 §3 แถว P2-FLEET-DSCORE) · มีผลรอบคำนวณถัดไป (02:00) ของเดือนที่ยังไม่ปิด |
| 58 | คะแนนการขับ: พักต่อเนื่องอย่างน้อย (นาที) | `drivingScore.restMinMinutes` | คะแนนการขับขี่ → เกณฑ์เหตุการณ์ | UI | P2-FLEET-DSCORE · [DECISION — lead 5 ธ.ค. 2569, ย้อนได้] ต้นแบบไม่มีช่อง → ประกอบหัวข้อ "คะแนนการขับขี่" ในหน้าตั้งค่าจากโครงหัวข้อ "การจ่ายงานและติดตาม" (follow-up 5 ธ.ค. 2569 · spec/12 §3 แถว P2-FLEET-DSCORE) · มีผลรอบคำนวณถัดไป (02:00) ของเดือนที่ยังไม่ปิด |
| 59 | คะแนนการขับ: ชั่วโมงขับต่อวันไม่เกิน | `drivingScore.dailyMaxHours` | คะแนนการขับขี่ → เกณฑ์เหตุการณ์ | UI | P2-FLEET-DSCORE · [DECISION — lead 5 ธ.ค. 2569, ย้อนได้] ต้นแบบไม่มีช่อง → ประกอบหัวข้อ "คะแนนการขับขี่" ในหน้าตั้งค่าจากโครงหัวข้อ "การจ่ายงานและติดตาม" (follow-up 5 ธ.ค. 2569 · spec/12 §3 แถว P2-FLEET-DSCORE) · มีผลรอบคำนวณถัดไป (02:00) ของเดือนที่ยังไม่ปิด |
| 60 | คะแนนการขับ: น้ำหนักหักขับเร็วเกิน (FLT-242) | `drivingScore.weightSpeeding` | คะแนนการขับขี่ → การคิดคะแนน | UI | P2-FLEET-DSCORE · [DECISION — lead 5 ธ.ค. 2569, ย้อนได้] ต้นแบบไม่มีช่อง → ประกอบหัวข้อ "คะแนนการขับขี่" ในหน้าตั้งค่าจากโครงหัวข้อ "การจ่ายงานและติดตาม" (follow-up 5 ธ.ค. 2569 · spec/12 §3 แถว P2-FLEET-DSCORE) · มีผลรอบคำนวณถัดไป (02:00) ของเดือนที่ยังไม่ปิด |
| 61 | คะแนนการขับ: น้ำหนักหักขับต่อเนื่องเกิน (FLT-242) | `drivingScore.weightContinuous` | คะแนนการขับขี่ → การคิดคะแนน | UI | P2-FLEET-DSCORE · [DECISION — lead 5 ธ.ค. 2569, ย้อนได้] ต้นแบบไม่มีช่อง → ประกอบหัวข้อ "คะแนนการขับขี่" ในหน้าตั้งค่าจากโครงหัวข้อ "การจ่ายงานและติดตาม" (follow-up 5 ธ.ค. 2569 · spec/12 §3 แถว P2-FLEET-DSCORE) · มีผลรอบคำนวณถัดไป (02:00) ของเดือนที่ยังไม่ปิด |
| 62 | คะแนนการขับ: ระยะขั้นต่ำเพื่อจัดอันดับ (กม.) | `drivingScore.minRankKm` | คะแนนการขับขี่ → การคิดคะแนน | UI | P2-FLEET-DSCORE · [DECISION — lead 5 ธ.ค. 2569, ย้อนได้] ต้นแบบไม่มีช่อง → ประกอบหัวข้อ "คะแนนการขับขี่" ในหน้าตั้งค่าจากโครงหัวข้อ "การจ่ายงานและติดตาม" (follow-up 5 ธ.ค. 2569 · spec/12 §3 แถว P2-FLEET-DSCORE) · มีผลรอบคำนวณถัดไป (02:00) ของเดือนที่ยังไม่ปิด |

## 2. ค่าตั้งองค์กรที่เป็น resource แยก (ไม่อยู่ใน registry)

| ค่าตั้ง (docs/04 I / spec/01 §13) | API | หน้าจอ | สถานะ |
|---|---|---|---|
| นิติบุคคล / สาขา (เลขผู้เสียภาษี ที่อยู่ สาขาออกใบกำกับเอง) | `/v1/companies`, `/v1/branches` | นิติบุคคลและสาขา | UI |
| prefix + รอบรีเซ็ตเลขเอกสาร | `/v1/document-sequences` | เลขที่เอกสาร | UI (กฎเลขเอกสารไม่เปลี่ยน) |
| ผู้ใช้ / บทบาท / เชิญ | `/v1/users`, `/v1/roles`, `/v1/users/invitations` | ผู้ใช้และสิทธิ์ | UI |
| เหตุผล (reason codes) | `/v1/reason-codes` | เหตุผล | UI |
| การแจ้งเตือน (ของผู้ใช้เอง) | `/v1/me/notification-preferences` | การแจ้งเตือน | UI |
| **โลโก้** (spec/01 §13.1 PNG/SVG ≤ 2 MB บน A4/หน้าติดตาม) | ไม่มี | องค์กร → ปุ่ม "เปลี่ยนโลโก้" (ต้นแบบมี, ตอนนี้กดไม่ได้) | ไม่มี — ต้องทำ API (ไฟล์ ST1-T08 มีแล้ว) + ใช้บน PDF → เสนอเป็นผู้สมัครเพิ่ม (PLAN ภาคผนวก) |
| IP allowlist | — | ต้นแบบมี | P1 (spec/01 §13.6) — ไม่ทำในเฟส 0 |
| ภาษาเริ่มต้นขององค์กร | — | — | D-11: เฟส 0 ไทยอย่างเดียว — ไม่ต้องมี |
| Setup checklist (K5: องค์กร → สาขา → เลขเอกสาร → ภาษี → import → เชิญทีม → connector, % บนหน้าแรก) | `/v1/setup` (ST1-T21) | หน้าแรก → setup checklist | มี |
| จด VAT ไหม (spec/01 §13.4) | `company.vatRegistered` | นิติบุคคลและสาขา (สวิตช์ "ใช้ออกใบกำกับ") | มี |
| วันที่จด VAT (spec/01 §13.4) | ไม่มีฟิลด์ | — | ไม่มี — ต้นแบบไม่มีช่อง (กฎภาษีไม่แตะ; spec/12 §3 แถว ST9-T12) |
| ชื่อทางการค้า / โทร / อีเมล / เว็บไซต์ (spec/01 §13.1) | ไม่มีฟิลด์ใน `company` | — | ไม่มี — ต้นแบบไม่มีช่อง (spec/12 §3 แถว ST9-T12) |
| บังคับ 2FA **ราย role** (spec/01 §13.6 "เลือก role") | บังคับคงที่ owner/admin/accounting + `security.require2faAll` | ความปลอดภัย (มีแค่ "บังคับทุกคน") | ไม่มี — docs/spec ขัดกับต้นแบบ → spec/12 §3 แถว ST9-T12 |
| อายุ refresh token 1–30 วัน (spec/01 §13.6 ค่าเริ่ม 30 วัน) | ไม่มีค่าตั้ง — คงที่ 7 วัน (`REFRESH_TTL_MS`, `apps/api/src/auth/auth.service.ts`) | — | ไม่มี — docs/spec ขัดกับต้นแบบ → spec/12 §3 แถว ST9-T12 |
| รายการ session ที่ใช้งาน + ออกจากระบบทุกอุปกรณ์ (spec/01 §13.6, P0) | ไม่มี API รายการ session | — | ไม่มี — ต้นแบบไม่มีหน้า (spec/12 §3 แถว ST9-T12) |
| กฎผู้รับแจ้งเตือนระดับบริษัท `NotificationRule` (spec/01 §13.5) | — (ผู้รับตามสิทธิ์ role; ผู้ใช้ตั้งของตัวเองได้) | — | ผู้สมัครเพิ่ม #29 |

**สรุป:** (P2D-ST2-T05 เพิ่ม 16 key `driverApp.*` แถว 37–52 — UI ทั้งหมดที่ ตั้งค่า → แอปคนขับ) · 27 key ใน registry → UI 11 / API-only 16 (ทุกตัวไม่มีช่องในต้นแบบ — รวม retention.* 5 key ของ ST9-T14 + 1 key ของ ST9-T15) · resource แยก 5/5 มี UI + setup checklist + จด VAT · ขาด: โลโก้ (#31), วันที่จด VAT, ชื่อทางการค้า/ติดต่อ, 2FA ราย role, อายุ refresh token, รายการ session, NotificationRule (#29) · ค่าเริ่มต้นไทยพร้อมใช้ (K5): ทุก key มี default (Asia/Bangkok, พ.ศ., VAT 7%, WHT เปิด, รอบรายเดือน ฯลฯ) จึงใช้งานได้โดยไม่ต้องให้ Innovera ตั้ง — ค่าที่เป็น API-only ปรับได้ผ่าน Open API ระหว่างรอดีไซน์

## 3. ภาษา (D-11 ทับ "TH/EN ครบ" ของ backlog)

- backlog ST9-T12 เขียน "ข้อความ TH/EN ครบทุกหน้า" แต่ D-11 (plan/05, ตัดสิน 10 พ.ย. 2569) = **ไทย + โครง i18n; EN/中文 เติมภายหลัง** → ยึด D-11: ตรวจว่า**ไทยครบ** และ EN **ตกกลับเป็นไทย** (ไม่แสดงชื่อ key)
- ตรวจอัตโนมัติ: `apps/web/scripts/lint-i18n.mjs` (`pnpm lint`) + `apps/web/src/i18n/completeness.test.tsx` (`pnpm test`)
  - key ใน `t('…')` / `'…' as MessageKey` / template `` `pre.${x}` `` / `enumLabel(t,'pre.')` ต้องมีใน `th.ts` · ห้ามข้อความไทย hard-code
  - error code ทุกตัวของ API (`apps/api/src/common/problem.ts`) ต้องมี `problem.<code>` — **พบขาด 27 ตัว แก้แล้ว** (ข้อความ = `PROBLEMS[code].th`)
  - ค่า enum ใน OpenAPI ที่หน้าจอแสดงเป็นป้าย (สถานะ SO/DO/เที่ยว, รอบวางบิล, ประเภทรถ ฯลฯ 20 ชุด) มีป้ายไทยครบ
  - EN: ทุก key เมื่อเลือก EN ได้ข้อความจริง (EN 1,100 / 4,046 key, ที่เหลือแสดงไทย)

## 4. PDF ทุกชนิดเป็นไทย

- ชนิดที่ระบบออกในตอนนี้: ใบคุมรถ / ใบงานประจำวัน (ST3-T20) — เอกสารภาษี (ใบแจ้งหนี้/ใบกำกับ/50 ทวิ) ยังไม่ถึง (ST5–ST6)
- `apps/api/test/pdf-thai.test.ts`: ข้อความไทยทุกบรรทัดใช้ Sarabun ที่ฝังมา, ใน PDF มีแต่ฟอนต์ Sarabun และ ToUnicode ของอักษรไทย (ค้น/คัดลอกได้), ทั้ง พ.ศ./ค.ศ. · โมดูลใหม่ที่เรียก `PdfRenderer.pdf` ต้องเพิ่มชนิดใน `KINDS` (test บังคับ)
- ข้อควรระวังที่พบ: อักขระนอกชุด Sarabun (เช่น `→`) ตกไปฟอนต์เครื่อง → template ต้องเลี่ยง (เอกสารตัวอย่าง engine `sample-template.ts` มี `→` อยู่ — ไม่ใช่เอกสารลูกค้า, golden เดิมไม่แก้)
