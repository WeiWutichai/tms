# billing-account

5 endpoint · ทุกคำขอส่ง `Authorization: Bearer <API key>` — ดู [ยืนยันตัวตน](authentication.md) และ [แนวทางการใช้ API](conventions.md)

| Endpoint | scope |
|---|---|
| [`GET /v1/billing/summary`](#get-billing-summary) | `billing:read` |
| [`GET /v1/billing/invoices`](#get-billing-invoices) | `billing:read` |
| [`GET /v1/billing/invoices/{id}/pdf`](#get-billing-invoices-id-pdf) | `billing:read` |
| [`GET /v1/billing/contact`](#get-billing-contact) | `billing:read` |
| [`GET /v1/billing/plan-options`](#get-billing-plan-options) | `billing:read` |

## แพ็กเกจปัจจุบัน การใช้งานเดือนนี้ ประมาณการบิล ตารางโมดูล และช่องทางชำระ {#get-billing-summary}

`GET /v1/billing/summary`

scope: `billing:read` · operationId: `BillingAccount_summary`

ราคาตามเวอร์ชันของบริษัท (grandfather — `plan.keptPrice`) · รถ active ตามเวลาไทย · ประมาณการ = `estimateMonthlyBill` ของ @tms/domain (ยอดก่อน VAT · VAT เป็นประมาณการ ไม่ใช่เอกสารภาษี) · โมดูล = ฟีเจอร์ที่ขายในเฟส 1 พร้อมสถานะ included / addon / grant / addon_available / locked / revoked

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `BillingSummaryDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`billing:read`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/billing/summary" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/billing/summary');
```

## เอกสารจากผู้ให้บริการระบบ (ใบแจ้งหนี้/ใบกำกับค่าบริการ TMS ของบริษัท) {#get-billing-invoices}

`GET /v1/billing/invoices`

scope: `billing:read` · operationId: `BillingAccount_invoices`

ฝ่ายการเงินของผู้ให้บริการออกเอกสารจากระบบบัญชีของตัวเองแล้วบันทึกเข้ามา (R-03) · ไม่รวมใบที่ยกเลิก · ใหม่ก่อน · สูงสุด 120 ใบ

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `BillingDocumentListDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`billing:read`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/billing/invoices" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/billing/invoices');
```

## ดาวน์โหลด PDF ของเอกสารจากผู้ให้บริการระบบ {#get-billing-invoices-id-pdf}

`GET /v1/billing/invoices/{id}/pdf`

scope: `billing:read` · operationId: `BillingAccount_pdf`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` | application/pdf |   |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`billing:read`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบ (รวมข้อมูลของบริษัทอื่น — ไม่บอกว่ามีอยู่) — [not_found](errors.md#not_found) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/billing/invoices/<id>/pdf" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/billing/invoices/{id}/pdf', {
  params: { path: { id: "…" } },
});
```

## ข้อมูลผู้ซื้อบนเอกสารค่าบริการ + อีเมลรับเอกสาร {#get-billing-contact}

`GET /v1/billing/contact`

scope: `billing:read` · operationId: `BillingAccount_contact`

ยังไม่เคยบันทึก (`isDefault`) = ค่าเริ่มจากนิติบุคคลแรกของบริษัท + อีเมลเจ้าของ · ETag = version

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `BillingContactDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`billing:read`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/billing/contact" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/billing/contact');
```

## ตัวเลือกใน dialog "เปลี่ยนแพ็กเกจ" — ทุกแพ็กเกจพร้อมผลของการเปลี่ยน {#get-billing-plan-options}

`GET /v1/billing/plan-options`

scope: `billing:read` · operationId: `BillingAccount_planOptions`

อัปเกรด = มีผลทันที + ประมาณการแบ่งตามวัน (`proration` — วันที่ d ของเดือน: แพ็กเกจเดิม d−1 วัน, แพ็กเกจใหม่ วันที่ d ถึงสิ้นเดือน) · ดาวน์เกรด = มีผลต้นรอบบิลถัดไป + ฟีเจอร์/โควตาที่จะเสีย (`lostFeatures`) + รายการที่เกินโควตาใหม่ (`overQuota`) · ทดลองใช้ = เลือกแพ็กเกจมีผลทันที ยังไม่คิดเงิน · ยอดทั้งหมดเป็นประมาณการก่อน VAT (ไม่ใช่เอกสารภาษี)

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `PlanOptionsDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`billing:read`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/billing/plan-options" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/billing/plan-options');
```

## Schema ของ response {#schemas}

### BillingContactDto {#schema-BillingContactDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `name` | ใช่ | `string` |   |   | `บริษัท ขนส่งตัวอย่าง จำกัด` |
| `taxId` | ใช่ | `string` |   |   | `0105561234567` |
| `branchCode` | ใช่ | `string` |   | สาขา 5 หลัก (00000 = สำนักงานใหญ่) | `00000` |
| `address` | ใช่ | `string` |   |   |   |
| `emails` | ใช่ | `array<string>` |   | อีเมลรับเอกสารค่าบริการ (1–5) |   |
| `isDefault` | ใช่ | `boolean` |   | ยังไม่เคยบันทึก — ค่าเริ่มจากนิติบุคคลของบริษัท |   |
| `updatedAt` | ใช่ | `string (date-time)` | null ได้ |   |   |

### BillingDocumentListDto {#schema-BillingDocumentListDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `data` | ใช่ | `array<BillingDocumentDto>` |   |   |   |

### BillingSummaryDto {#schema-BillingSummaryDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `status` | ใช่ | `string` |   | สถานะบริษัท (ตัวพิมพ์เล็ก — ตาราง 1.6) | `trialing` |
| `plan` | ใช่ | `BillingPlanDto` |   |   |   |
| `billingCycle` | ใช่ | `string` | ค่า: `monthly`, `annual` |   |   |
| `committedVehicles` | ใช่ | `number` | null ได้ |   |   |
| `trialEndsAt` | ใช่ | `string (date-time)` | null ได้ |   |   |
| `trialDaysLeft` | ใช่ | `number` | null ได้ | ทดลองใช้: เหลือกี่วัน (วันที่ไทย) |   |
| `currentPeriodEnd` | ใช่ | `string (date-time)` | null ได้ | สิ้นรอบปัจจุบัน (ต่ออายุ) |   |
| `cancelAtPeriodEnd` | ใช่ | `boolean` |   | ขอยกเลิกเมื่อครบรอบแล้ว |   |
| `pendingPlan` | ใช่ | `PendingPlanDto` | null ได้ | P1- ดาวน์เกรดที่รอมีผลต้นรอบบิลถัดไป |   |
| `planSelected` | ใช่ | `boolean` |   | P1- ทดลองใช้และเลือกแพ็กเกจแล้ว — ครบทดลองใช้แล้วเริ่มรอบบิล (รอชำระงวดแรก) |   |
| `serviceUntil` | ใช่ | `string (date)` | null ได้ | P1- ใช้งานได้ถึง (วันที่ไทย รวมวันนั้น — ทีมงานตั้ง หรือวันหมดทดลองใช้) · เลยวันนี้ = เข้าระบบไม่ได้ · null = ไม่จำกัด |   |
| `serviceUntilSet` | ใช่ | `boolean` |   | P1- วันใช้งานได้ถึงมาจากทีมงานตั้ง (false = วันหมดทดลองใช้/ไม่จำกัด) |   |
| `serviceDaysLeft` | ใช่ | `number` | null ได้ | P1- เหลือกี่วันถึงวันใช้งานได้ถึง (วันนั้น = 0) |   |
| `serviceWarnDays` | ใช่ | `number` |   | P1- เตือนล่วงหน้ากี่วัน (ค่าตั้ง `service.expiryWarnDays` · 0 = ไม่เตือน) |   |
| `usage` | ใช่ | `BillingUsageDto` |   |   |   |
| `estimate` | ใช่ | `BillingEstimateDto` |   | ประมาณการบิลเดือนนี้ (ยอดก่อน VAT) |   |
| `modules` | ใช่ | `array<BillingModuleDto>` |   | ตารางโมดูล (ฟีเจอร์ที่ขายในเฟส 1 — ไม่รวมหมวดโควตา) |   |
| `paymentMethods` | ใช่ | `array<string>` |   | ช่องทางชำระที่เปิด (ค่าตั้ง `billing.paymentMethods` — R-04: เฟส 1 = transfer) | `["transfer"]` |
| `canManage` | ใช่ | `boolean` |   | ผู้เรียกมีสิทธิ์ `billing:write` (จัดการแพ็กเกจ/ชำระเงิน/ข้อมูลผู้ซื้อ) |   |

### PlanOptionsDto {#schema-PlanOptionsDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `currentPlanCode` | ใช่ | `string` |   |   | `std` |
| `status` | ใช่ | `string` |   |   | `active` |
| `billingCycle` | ใช่ | `string` | ค่า: `monthly`, `annual` |   |   |
| `trial` | ใช่ | `boolean` |   | ทดลองใช้/รอยืนยัน — เลือกแพ็กเกจมีผลทันที ยังไม่คิดเงิน |   |
| `planSelected` | ใช่ | `boolean` |   | ทดลองใช้และเลือกแพ็กเกจแล้ว (เริ่มรอบบิลเมื่อครบทดลองใช้) |   |
| `billableVehicles` | ใช่ | `string` |   | รถ active ที่คิดเงินเดือนนี้ (รถร่วมตาม weight) | `12` |
| `blockedReason` | ใช่ | `string` | null ได้ | เปลี่ยนเองไม่ได้: status (สถานะบริษัท) · annual (สัญญารายปี) · cancel_pending (ขอยกเลิกอยู่) · null = ได้ |   |
| `pendingPlan` | ใช่ | `PendingPlanDto` | null ได้ | ดาวน์เกรดที่รอมีผล |   |
| `periodEnd` | ใช่ | `string (date-time)` | null ได้ | สิ้นรอบที่จ่ายแล้ว (ยกเลิก/ดาวน์เกรดมีผลเวลานี้) |   |
| `retentionDays` | ใช่ | `number` |   | เก็บข้อมูลหลังยกเลิก (retention.operationalDays) | `90` |
| `plans` | ใช่ | `array<PlanOptionDto>` |   |   |   |
